require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'rev2-faults-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
fs.mkdirSync(path.join(HOME, '.claude'))
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS']) delete process.env[k]

const pockets = require('../lib/pockets')
const profiles = require('../lib/profiles')
const credstore = require('../lib/credstore')
const tracker = require('../lib/tracker')
const switchLib = require('../lib/switch')
const chatpins = require('../lib/chatpins')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const HOUR = 3600e3
const DAY = 24 * HOUR
let n = 0
function freshRoot() { const r = path.join(HOME, 'root' + (++n)); fs.mkdirSync(path.join(r, 'pinning'), { recursive: true }); return r }
function login(at, rt, ms, end) {
  const o = { accessToken: at, refreshToken: rt, expiresAt: Date.now() + (ms || 8 * HOUR), scopes: ['user:inference'], subscriptionType: 'max', rateLimitTier: 't' }
  if (end) o.refreshTokenExpiresAt = end
  return { claudeAiOauth: o }
}
function saveMain(root, name, creds, email) {
  const dir = path.join(root, 'profiles')
  fs.mkdirSync(dir, { recursive: true })
  const identity = { oauthAccount: { emailAddress: email, accountUuid: 'u-' + name } }
  fs.writeFileSync(path.join(dir, name + '.enc'), require('../lib/secrets').protect(Buffer.from(JSON.stringify({ credentials: creds, identity, capturedAt: new Date().toISOString() }))))
  fs.writeFileSync(path.join(dir, name + '.meta.json'), JSON.stringify({ email, accountUuid: 'u-' + name, capturedAt: new Date().toISOString(), loginExpiresAt: profiles.loginExpiresAt(creds) }))
}
function line(name) {
  fs.writeFileSync(path.join(HOME, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: name.toLowerCase() + '@example.com', accountUuid: 'u-' + name } }))
}
function liveIs(creds) { credstore.write(null, creds); profiles.liveCredentials(undefined, true) }
const claudeJson = () => path.join(HOME, '.claude.json')
const place = require('./login-place')
function age(file, ms) { const t = (Date.now() - ms) / 1000; if (fs.existsSync(file)) fs.utimesSync(file, t, t) }
function ageLive(ms) { place.setChangedAt(null, Date.now() - ms) }
function settled() { ageLive(60e3) }
const storedRt = (root, name) => ((profiles.readPayload(root, name).credentials || {}).claudeAiOauth || {}).refreshToken
const recoveries = (root) => { try { return fs.readdirSync(path.join(root, 'recovery')) } catch { return [] } }
const passLineOf = (root, name) => { try { return fs.readFileSync(chatpins.wrapperFile(root), 'utf8').split('\n').find((x) => x.startsWith('pass\t' + name + '\t')) || null } catch { return null } }

async function main() {
  const LIVE = [process.pid, process.ppid]
  const o = { pidAlive: (pid) => LIVE.includes(pid) }
  const transport = tracker._test.transport
  const realRefresh = transport.refresh
  const realWrite = credstore.write
  const offline = async () => ({ status: 400, body: JSON.stringify({ error: 'invalid_grant', error_description: 'test: no network' }) })
  try {
    console.log('-- RA: the renewed live login could not be written (M3), then a switch before the next round --')
    {
      const root = freshRoot()
      const endA = Date.now() + 300 * DAY
      const endB = Date.now() + 200 * DAY
      saveMain(root, 'A', login('at-A', 'rt-A', 10 * 60e3, endA), 'a@example.com')
      saveMain(root, 'B', login('at-B', 'rt-B', 8 * HOUR, endB), 'b@example.com')
      liveIs(login('at-A', 'rt-A', 10 * 60e3, endA)); line('A')
      pockets.writePass(root, 'A', { ...o, pass: { accessToken: 'at-A', expiresAt: Date.now() + 10 * 60e3 } })
      transport.refresh = async () => {
        credstore.write = function (dir) { if (!dir) { const e = new Error('EBUSY: resource busy'); e.code = 'EBUSY'; throw e } return realWrite.apply(this, arguments) }
        return { status: 200, body: JSON.stringify({ access_token: 'at-A2', refresh_token: 'rt-A2', expires_in: 28800 }) }
      }
      const r1 = await pockets.keepFresh(root, o)
      credstore.write = realWrite
      console.log('     round 1:', JSON.stringify(r1.map((r) => [r.account, r.renewed, r.skipped, r.failed])), ' A saved:', storedRt(root, 'A'), ' live:', credstore.read(null).claudeAiOauth.refreshToken)
      check('after the failed write, A\'s saved login is the renewed one (rt-A2)', storedRt(root, 'A') === 'rt-A2', 'A saved ' + storedRt(root, 'A'))
      const logs = []
      const sw = await switchLib.switchAccount(root, 'B', { log: (m) => logs.push(m) }).catch((e) => ({ error: e.code || e.message }))
      console.log('     switch:', JSON.stringify(sw), ' A saved:', storedRt(root, 'A'), ' live:', credstore.read(null).claudeAiOauth.refreshToken)
      check('the switch keeps A\'s newer saved login (rt-A2), not the live one it leaves', storedRt(root, 'A') === 'rt-A2', 'A saved ' + storedRt(root, 'A'))
      check('and logs it', logs.some((m) => /saved login of "A" ends later than the live one.*kept/.test(m)), logs.join(' / '))
      transport.refresh = async (rt) => rt === 'rt-A2' ? { status: 200, body: JSON.stringify({ access_token: 'at-A3', refresh_token: 'rt-A3', expires_in: 28800 }) }
        : { status: 400, body: JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token already used' }) }
      const r2 = await pockets.keepFresh(root, o)
      console.log('     round 2:', JSON.stringify(r2.map((r) => [r.account, r.renewed, r.skipped, r.failed])))
      const held = ['rt-A2', 'rt-A3'].includes(storedRt(root, 'A')) || ['rt-A2', 'rt-A3'].includes(credstore.read(null).claudeAiOauth.refreshToken) || recoveries(root).length > 0
      check('A\'s one working login (rt-A2) is still held somewhere after the switch and the next round', held,
        'A saved ' + storedRt(root, 'A') + ' (dead), live ' + credstore.read(null).claudeAiOauth.refreshToken + ', recovery files ' + recoveries(root).length + ', A meta ' + JSON.stringify(profiles.readMeta(root, 'A').needsLogin || null))
    }

    console.log('-- RA2: a capture never replaces a newer saved login of the same account --')
    {
      const root = freshRoot()
      const end = Date.now() + 300 * DAY
      saveMain(root, 'A', login('at-A2', 'rt-A2', 8 * HOUR, end), 'a@example.com')
      liveIs(login('at-A', 'rt-A', 10 * 60e3, end)); line('A')
      const c = profiles.capture(root, 'A')
      check('an older live login (ends sooner, another refresh token) leaves the saved one', storedRt(root, 'A') === 'rt-A2' && c.kept === true, 'A saved ' + storedRt(root, 'A'))
      check('who it is still follows the line', profiles.readMeta(root, 'A').email === 'a@example.com' && profiles.identityOf(profiles.readPayload(root, 'A')).oauthAccount.accountUuid === 'u-A')
      credstore.write(null, login('at-A9', 'rt-A9', 9 * HOUR, end))
      const c2 = profiles.capture(root, 'A')
      check('a genuinely newer live login (ends later) still replaces it', storedRt(root, 'A') === 'rt-A9' && !c2.kept, 'A saved ' + storedRt(root, 'A'))
      saveMain(root, 'A', login('at-A8', 'rt-A8', 10 * HOUR, end), 'a@example.com')
      const m = profiles.readMeta(root, 'A'); m.needsLogin = true; profiles.writeMeta(root, 'A', m)
      profiles.capture(root, 'A')
      check('a newer saved login known to need a sign-in is replaced', storedRt(root, 'A') === 'rt-A9', 'A saved ' + storedRt(root, 'A'))
    }

    console.log('-- RA3: the write-back drops its note only once the login is held somewhere --')
    {
      const root = freshRoot()
      const endA = Date.now() + 300 * DAY
      saveMain(root, 'A', login('at-A', 'rt-A', 10 * 60e3, endA), 'a@example.com')
      saveMain(root, 'B', login('at-B', 'rt-B', 8 * HOUR, Date.now() + 200 * DAY), 'b@example.com')
      liveIs(login('at-A', 'rt-A', 10 * 60e3, endA)); line('A')
      pockets.writePass(root, 'A', { ...o, pass: { accessToken: 'at-A', expiresAt: Date.now() + 10 * 60e3 } })
      transport.refresh = async () => {
        credstore.write = function (dir) { if (!dir) { const e = new Error('EBUSY: resource busy'); e.code = 'EBUSY'; throw e } return realWrite.apply(this, arguments) }
        return { status: 200, body: JSON.stringify({ access_token: 'at-A2', refresh_token: 'rt-A2', expires_in: 28800 }) }
      }
      await pockets.keepFresh(root, o)
      credstore.write = realWrite
      credstore.write(null, login('at-B', 'rt-B', 8 * HOUR)); line('B')
      profiles.updateCredentials(root, 'A', login('at-A', 'rt-A', 10 * 60e3, endA))
      transport.refresh = offline
      await pockets.keepFresh(root, o)
      check('the place moved on and the saved login doesn\'t hold it: the note stays, and it is kept for recovery again',
        pockets._test.unwritten.has('A') && (recoveries(root).length > 0 || tracker.hasPending(root, 'A')), 'note ' + pockets._test.unwritten.has('A') + ', recovery files ' + recoveries(root).length)
      tracker.applyRecoveries(root)
      check('recovery then saves it as A\'s login', storedRt(root, 'A') === 'rt-A2', 'A saved ' + storedRt(root, 'A'))
      await pockets.keepFresh(root, o)
      check('and the next round drops the note, the saved login holding it', !pockets._test.unwritten.has('A'))
    }

    console.log('-- RB: an unsaved live login, then a pinned chat of Y writes Y into ~/.claude.json (item 5) --')
    {
      const root = freshRoot()
      saveMain(root, 'X', login('at-X', 'rt-X', 8 * HOUR, Date.now() + 100 * DAY), 'x@example.com')
      saveMain(root, 'Y', login('at-Y', 'rt-Y', 8 * HOUR, Date.now() + 120 * DAY), 'y@example.com')
      const endZ = Date.now() + 365 * DAY
      liveIs(login('at-Z', 'rt-Z', 8 * HOUR, endZ)); line('Z')
      let snap = profiles.liveSnapshot()
      check('claudeLoginCheck\'s first look names no account (Z isn\'t saved)', profiles.findSameAccount(root, snap, null) === null)
      settled(); line('Y'); age(claudeJson(), 30e3)
      check('putBackIdentity leaves the line on Y (the live login is no saved account\'s)', profiles.putBackIdentity(root) === null)
      credstore.write(null, login('at-Z2', 'rt-Z2', 8 * HOUR, endZ))
      snap = profiles.liveSnapshot()
      const named = profiles.findSameAccount(root, snap, null)
      const verdict = profiles.lineNamesLive(root, snap, named, o)
      check('a live login no saved account holds is never taken as Y\'s from the line a pinned chat wrote (just now: looked at again)',
        named !== 'Y' || verdict === 'wait', 'findSameAccount names ' + named + ', the line ' + verdict)
      ageLive(20e3)
      const later = profiles.lineNamesLive(root, snap, named, o)
      check('nor once the moment has passed', named !== 'Y' || later === 'no', 'the line ' + later)
      const name = (later === 'yes' || later === 'own') ? named : null
      const end = profiles.loginExpiresAt(snap.credentials)
      const savedEnd = profiles.readMeta(root, 'Y').loginExpiresAt
      const prev = profiles.readPayload(root, 'Y').credentials
      const passesGuards = name === 'Y' && !!snap.refreshToken && !!end && !(end <= savedEnd) && prev.claudeAiOauth.refreshToken !== snap.refreshToken
      if (passesGuards) profiles.updateCredentials(root, 'Y', snap.credentials)
      check('Y\'s saved login stays Y\'s (rt-Y)', storedRt(root, 'Y') === 'rt-Y', 'Y saved ' + storedRt(root, 'Y'))
      const l = pockets._test.loginFor(root, 'Y', { active: null })
      check('Y\'s pockets would get Y\'s pass, not Z\'s', !l || pockets.passOf(l.creds).accessToken === 'at-Y', 'pass for Y: ' + (l && pockets.passOf(l.creds).accessToken))
      credstore.write(null, login('at-Y5', 'rt-Y5', 8 * HOUR, Date.now() + 360 * DAY)); ageLive(2e3); line('Y')
      snap = profiles.liveSnapshot()
      check('a /login as Y (line written after the login, no chat of Y started since) is believed', profiles.lineNamesLive(root, snap, 'Y', o) === 'yes')
      const inuse = path.join(root, 'pinning', '.inuse')
      fs.mkdirSync(inuse, { recursive: true })
      fs.writeFileSync(path.join(inuse, process.pid + '.json'), JSON.stringify({ v: 1, name: 'Y', pid: process.pid, sessionId: null, cwd: HOME, startedAt: Date.now() }))
      check('nor with a chat of Y started since', profiles.lineNamesLive(root, snap, 'Y', o) === 'no')
      fs.rmSync(path.join(inuse, process.pid + '.json'), { force: true })
    }

    console.log('-- RD: a switch to X by another window, then a chat still on Y writes Y\'s line: never a sign-in for Y --')
    {
      const root = freshRoot()
      const endX = Date.now() + 100 * DAY
      saveMain(root, 'X', login('at-X', 'rt-X', 8 * HOUR, endX), 'x@example.com')
      saveMain(root, 'Y', login('at-Y', 'rt-Y', 8 * HOUR, Date.now() + 90 * DAY), 'y@example.com')
      liveIs(login('at-X', 'rt-X', 8 * HOUR, endX)); ageLive(4e3); line('Y')
      const snap = profiles.liveSnapshot()
      const named = profiles.findSameAccount(root, snap, null)
      check('the line names Y (as in the case seen)', named === 'Y', 'findSameAccount names ' + named)
      check('the live login is X\'s own saved login, so it is never believed as Y\'s sign-in', profiles.lineNamesLive(root, snap, 'Y', o) === 'no',
        'the line ' + profiles.lineNamesLive(root, snap, 'Y', o))
      ageLive(40e3)
      check('nor at a later look', profiles.lineNamesLive(root, snap, 'Y', o) === 'no')
      check('X\'s own login is still "own" for X', profiles.lineNamesLive(root, snap, 'X', o) === 'own')
    }

    console.log('-- RC: an account whose pass is cached after the last sync gets no pass line (M5) --')
    {
      const root = freshRoot()
      transport.refresh = offline
      saveMain(root, 'W', login('at-W', 'rt-W', 8 * HOUR), 'w@example.com')
      liveIs(login('at-L', 'rt-L')); line('L')
      chatpins.set(root, '22222222-2222-2222-2222-222222222222', 'W')
      chatpins.writeWrapperFile(root, [], () => null)
      pockets.writePass(root, 'W', o)
      check('pins.tsv gets W\'s pass line once W has a pass in the cache', !!passLineOf(root, 'W'), 'no pass line until the next full sync; cache ends ' + (pockets.cachedPass(root, 'W') || {}).expiresAt)
      saveMain(root, 'V', login('at-V', 'rt-V', 8 * HOUR), 'v@example.com')
      pockets.writePass(root, 'V', o)
      check('an account no pin names gets no pass line', !passLineOf(root, 'V'))
      const want = passLineOf(root, 'W')
      const stale = want.split('\t'); stale[2] = String(Number(stale[2]) - 3600e3)
      fs.writeFileSync(chatpins.wrapperFile(root), stale.join('\t') + '\n')
      const r = await pockets.keepFresh(root, o)
      check('a stale pass line is put right by the next round', passLineOf(root, 'W') === want && (r.find((x) => x.account === 'W') || {}).passLine === 'fixed',
        'line ' + JSON.stringify(passLineOf(root, 'W')) + ' want ' + JSON.stringify(want))
    }
    console.log('-- after install: a pinned account whose pass was never cached (found 2026-12-08 on the real install) --')
    {
      const root = freshRoot()
      saveMain(root, 'P', login('at-P', 'rt-P', 8 * HOUR), 'p@example.com')
      saveMain(root, 'Q', login('at-Q', 'rt-Q', 8 * HOUR), 'q@example.com')
      const qm = JSON.parse(fs.readFileSync(path.join(root, 'profiles', 'Q.meta.json'), 'utf8')); qm.needsLogin = true
      fs.writeFileSync(path.join(root, 'profiles', 'Q.meta.json'), JSON.stringify(qm))
      chatpins.set(root, '11111111-2222-3333-4444-555555555555', 'P')
      chatpins.writeWrapperFile(root, [], () => null)
      check('(set up: no pass for P, and its pinned chat is not listed for the wrapper)', !pockets.cachedPass(root, 'P') &&
        !fs.readFileSync(chatpins.wrapperFile(root), 'utf8').includes('\tP\n'))
      const rows = await pockets.keepFresh(root, o)
      check('the next round caches a pass for every saved account whose login works', !!pockets.cachedPass(root, 'P'), JSON.stringify(rows))
      check('but not for one that needs a new sign-in', !pockets.cachedPass(root, 'Q'))
      check('and adds P\'s pass line, telling the caller to list its pins again', !!passLineOf(root, 'P') && (rows.find((x) => x.account === 'P') || {}).passLine === 'fixed')
      chatpins.writeWrapperFile(root, [], () => null)
      check('the next full list names P\'s pinned chat again', fs.readFileSync(chatpins.wrapperFile(root), 'utf8').includes('chat\t11111111-2222-3333-4444-555555555555\tP'))
      const onelogin = require('../lib/onelogin')
      const logins = require('../lib/logins')
      const secrets = require('../lib/secrets')
      const ro = { pidAlive: o.pidAlive, active: 'L', N: 1 << 12, keeper: { kind: 'key', protect: (b) => secrets.protect(b), unprotect: (b) => secrets.unprotect(b) } }
      const setP = await logins.setPinningLogin(root, 'P', login('at-PP', 'rt-PP', 8 * HOUR, Date.now() + 100 * DAY), { emailAddress: 'p@example.com', accountUuid: 'u-P' }, ro)
      check('(set up: P has a pinning login)', setP.ok && logins.hasLogin(root, 'P', ro), JSON.stringify(setP))
      const out = await onelogin.round(root, { ...ro, ready: () => false })
      check('a second login is never retired while its account\'s pass isn\'t ready (round says no-pass)',
        out.some((x) => x.name === 'P' && x.action === 'retire' && !x.ok && x.reason === 'no-pass') && logins.hasLogin(root, 'P', ro), JSON.stringify(out))
      const out2 = await onelogin.round(root, { ...ro, ready: () => true })
      check('once it is ready, the round retires it', out2.some((x) => x.name === 'P' && x.ok) && !logins.hasLogin(root, 'P', ro), JSON.stringify(out2))
    }
  } finally {
    transport.refresh = realRefresh
    credstore.write = realWrite
  }
  console.log(passed + ' passed, ' + failed + ' failed')
  try { fs.rmSync(HOME, { recursive: true, force: true }) } catch {  }
  process.exitCode = failed ? 1 : 0
}

main().catch((e) => { console.log('crashed: ' + (e && e.stack)); process.exitCode = 1 })
