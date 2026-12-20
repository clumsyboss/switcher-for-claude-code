require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'rev-faults-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS']) delete process.env[k]

const pockets = require('../lib/pockets')
const profiles = require('../lib/profiles')
const credstore = require('../lib/credstore')
const logins = require('../lib/logins')
const tracker = require('../lib/tracker')
const switchLib = require('../lib/switch')
const onelogin = require('../lib/onelogin')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const HOUR = 3600e3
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
function note(root, pid, name, pocket) {
  const dir = path.join(root, 'pinning', '.inuse')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, pid + '.json'), JSON.stringify({ v: 1, name, pid, sessionId: 's' + pid, cwd: HOME, startedAt: Date.now(), pocket }))
}

async function main() {
  const LIVE = [process.pid, process.ppid]
  const o = { pidAlive: (pid) => LIVE.includes(pid) }
  const transport = tracker._test.transport
  const realRefresh = transport.refresh
  try {
    console.log('-- R1: a switch while the Switcher renews the live login --')
    {
      const root = freshRoot()
      const endA = Date.now() + 300 * 24 * HOUR
      const endB = Date.now() + 200 * 24 * HOUR
      saveMain(root, 'A', login('at-A', 'rt-A', 10 * 60e3, endA), 'a@example.com')
      saveMain(root, 'B', login('at-B', 'rt-B', 8 * HOUR, endB), 'b@example.com')
      credstore.write(null, login('at-A', 'rt-A', 10 * 60e3, endA))
      line('A')
      pockets.writePass(root, 'A', { ...o, pass: { accessToken: 'at-A', expiresAt: Date.now() + 10 * 60e3 } })
      let switching = null
      transport.refresh = async (rt) => {
        switching = switchLib.switchAccount(root, 'B', {}).catch((e) => ({ error: e.code || e.message }))
        await new Promise((r) => setTimeout(r, 50))
        return { status: 200, body: JSON.stringify({ access_token: 'at-A2', refresh_token: 'rt-A2', expires_in: 28800 }) }
      }
      const rows = await pockets.keepFresh(root, o)
      const switched = await switching
      const live = credstore.read(null).claudeAiOauth
      console.log('     switch:', JSON.stringify(switched), ' keepFresh:', JSON.stringify(rows.map((r) => [r.account, r.renewed, r.skipped])))
      check('the switch to B is not undone: the live login is B\'s after both', live.refreshToken === 'rt-B', 'live RT is ' + live.refreshToken)
      const savedA = profiles.readPayload(root, 'A').credentials.claudeAiOauth.refreshToken
      check('A\'s one working refresh token is saved somewhere the Switcher knows as A\'s', savedA === 'rt-A2' || live.refreshToken === 'rt-A2' && profiles.activeProfile(root) === 'A',
        'A.enc holds ' + savedA + ', live holds ' + live.refreshToken + ', activeProfile=' + profiles.activeProfile(root))
    }

    console.log('-- R1b: the same, logins without an end date, then a switch back to A --')
    {
      const root = freshRoot()
      saveMain(root, 'A', login('at-A', 'rt-A', 10 * 60e3), 'a@example.com')
      saveMain(root, 'B', login('at-B', 'rt-B', 8 * HOUR), 'b@example.com')
      credstore.write(null, login('at-A', 'rt-A', 10 * 60e3))
      line('A')
      pockets.writePass(root, 'A', { ...o, pass: { accessToken: 'at-A', expiresAt: Date.now() + 10 * 60e3 } })
      let switching = null
      transport.refresh = async () => {
        switching = switchLib.switchAccount(root, 'B', {}).catch(() => null)
        await new Promise((r) => setTimeout(r, 50))
        return { status: 200, body: JSON.stringify({ access_token: 'at-A2', refresh_token: 'rt-A2', expires_in: 28800 }) }
      }
      await pockets.keepFresh(root, o)
      await switching
      console.log('     after: live', credstore.read(null).claudeAiOauth.refreshToken, ' activeProfile', profiles.activeProfile(root))
      const back = await switchLib.switchAccount(root, 'A', {}).catch((e) => ({ error: e.code || e.message }))
      console.log('     switch back to A:', JSON.stringify(back))
      const rtB = profiles.readPayload(root, 'B').credentials.claudeAiOauth.refreshToken
      const live = credstore.read(null).claudeAiOauth.refreshToken
      check('B\'s saved login is still B\'s (rt-B)', rtB === 'rt-B', 'B.enc holds ' + rtB)
      check('A ends up on its newest refresh token (rt-A2)', live === 'rt-A2', 'live holds ' + live)
    }

    console.log('-- R1c: the live login is replaced by something that takes no lock (a sign-in as B) while A is renewed --')
    {
      const root = freshRoot()
      const endA = Date.now() + 300 * 24 * HOUR
      const endB = Date.now() + 200 * 24 * HOUR
      saveMain(root, 'A', login('at-A', 'rt-A', 10 * 60e3, endA), 'a@example.com')
      saveMain(root, 'B', login('at-B', 'rt-B', 8 * HOUR, endB), 'b@example.com')
      credstore.write(null, login('at-A', 'rt-A', 10 * 60e3, endA))
      line('A')
      pockets.writePass(root, 'A', { ...o, pass: { accessToken: 'at-A', expiresAt: Date.now() + 10 * 60e3 } })
      transport.refresh = async () => {
        credstore.write(null, login('at-B', 'rt-B', 8 * HOUR, endB)); line('B')
        return { status: 200, body: JSON.stringify({ access_token: 'at-A2', refresh_token: 'rt-A2', expires_in: 28800 }) }
      }
      const rows = await pockets.keepFresh(root, o)
      console.log('     keepFresh:', JSON.stringify(rows))
      check('the sign-in is not written over: the live login stays B\'s', credstore.read(null).claudeAiOauth.refreshToken === 'rt-B')
      check('and A\'s new login is kept as A\'s saved login', profiles.readPayload(root, 'A').credentials.claudeAiOauth.refreshToken === 'rt-A2')
    }

    console.log('-- R2: a pinning-only account gets its login back as main while keepFresh renews that login --')
    {
      const root = freshRoot()
      const end = Date.now() + 300 * 24 * HOUR
      saveMain(root, 'P', login('at-old', 'rt-old', -HOUR, end), 'p@example.com')
      try { profiles.dropMainLogin(root, 'P') } catch (e) { console.log('     dropMainLogin: ' + e.message) }
      const dir = logins.dirFor(root, 'P')
      fs.mkdirSync(dir, { recursive: true })
      credstore.write(dir, login('at-P1', 'rt-P1', 30 * 60e3, end))
      fs.writeFileSync(logins.metaFile(root, 'P'), JSON.stringify({ v: 1, email: 'p@example.com', accountUuid: 'u-P', addedAt: new Date().toISOString(), loginExpiresAt: end }))
      saveMain(root, 'Live', login('at-L', 'rt-L', 8 * HOUR), 'live@example.com')
      credstore.write(null, login('at-L', 'rt-L', 8 * HOUR)); line('Live')
      pockets.writePass(root, 'P', { ...o, pass: { accessToken: 'at-P1', expiresAt: Date.now() + 30 * 60e3 } })
      console.log('     loginFor P:', JSON.stringify((pockets._test.loginFor(root, 'P', o) || {}).source), ' pinningOnly:', profiles.pinningOnly(root, 'P'))
      let toMaining = null
      transport.refresh = async (rt) => {
        toMaining = onelogin.toMain(root, 'P', { ...o }).catch((e) => ({ error: e.message }))
        await new Promise((r) => setTimeout(r, 50))
        return { status: 200, body: JSON.stringify({ access_token: 'at-P2', refresh_token: 'rt-P2', expires_in: 28800 }) }
      }
      const rows = await pockets.keepFresh(root, o)
      const tm = await toMaining
      console.log('     toMain:', JSON.stringify(tm), ' keepFresh:', JSON.stringify(rows.filter((r) => r.account === 'P')))
      let mainRt = null
      try { mainRt = profiles.readPayload(root, 'P').credentials.claudeAiOauth.refreshToken } catch {  }
      let folderRt = null
      try { folderRt = credstore.read(dir).claudeAiOauth.refreshToken } catch {  }
      check('after both, P\'s main login is its newest refresh token (rt-P2)', mainRt === 'rt-P2', 'main=' + mainRt + ' folder=' + folderRt + ' meta=' + fs.existsSync(logins.metaFile(root, 'P')))
    }

    console.log('-- R2b: a chat holds Claude Code\'s renewal lock in a pinning folder: toMain and retire wait --')
    {
      const root = freshRoot()
      const end = Date.now() + 300 * 24 * HOUR
      saveMain(root, 'Q', login('at-old', 'rt-old', -HOUR, end - 9 * 24 * HOUR), 'q@example.com')
      profiles.dropMainLogin(root, 'Q')
      const dir = logins.dirFor(root, 'Q')
      fs.mkdirSync(dir, { recursive: true })
      credstore.write(dir, login('at-Q1', 'rt-Q1', 8 * HOUR, end))
      fs.writeFileSync(logins.metaFile(root, 'Q'), JSON.stringify({ v: 1, email: 'q@example.com', accountUuid: 'u-Q', addedAt: new Date().toISOString(), loginExpiresAt: end }))
      saveMain(root, 'Live', login('at-L', 'rt-L', 8 * HOUR), 'live@example.com')
      credstore.write(null, login('at-L', 'rt-L', 8 * HOUR)); line('Live')
      const lock = path.join(dir, '.oauth_refresh.lock')
      fs.mkdirSync(lock)
      const tm = await onelogin.toMain(root, 'Q', { ...o })
      check('toMain refuses (busy) while the lock is fresh, and the folder stays', tm.ok === false && tm.reason === 'busy' && credstore.read(dir).claudeAiOauth.refreshToken === 'rt-Q1', JSON.stringify(tm))
      saveMain(root, 'R', login('at-R', 'rt-R', 8 * HOUR, end), 'r@example.com')
      const rdir = logins.dirFor(root, 'R')
      fs.mkdirSync(rdir, { recursive: true })
      credstore.write(rdir, login('at-R1', 'rt-R1', 8 * HOUR, end - 5 * 24 * HOUR))
      fs.writeFileSync(logins.metaFile(root, 'R'), JSON.stringify({ v: 1, email: 'r@example.com', accountUuid: 'u-R', addedAt: new Date().toISOString(), loginExpiresAt: end - 5 * 24 * HOUR }))
      fs.mkdirSync(rdir + '.lock')
      const rt = await onelogin.retire(root, 'R', { ...o })
      check('retire refuses (busy) while the older lock beside the folder is fresh', rt.ok === false && rt.reason === 'busy' && credstore.read(rdir).claudeAiOauth.refreshToken === 'rt-R1', JSON.stringify(rt))
      fs.rmdirSync(rdir + '.lock')
      fs.rmdirSync(lock)
      const tm2 = await onelogin.toMain(root, 'Q', { ...o })
      check('once the lock is gone, toMain goes ahead', tm2.ok === true, JSON.stringify(tm2))
    }

    console.log('-- R3: the live login changes to an account not saved, before ~/.claude.json names it (a /login) --')
    {
      const root = freshRoot()
      saveMain(root, 'A', login('at-A', 'rt-A', 8 * HOUR), 'a@example.com')
      credstore.write(null, login('at-A', 'rt-A', 8 * HOUR)); line('A')
      pockets.writePass(root, 'A', o)
      const pa = await pockets.create(root, process.pid, 'A', o)
      note(root, process.pid, 'A', pa)
      credstore.write(null, login('at-C', 'rt-C', 8 * HOUR + 60e3))
      console.log('     activeProfile now:', profiles.activeProfile(root))
      await pockets.refill(root, 'A', o)
      line('C')
      await pockets.refill(root, 'A', o)
      const inPocket = JSON.parse(fs.readFileSync(path.join(pa, '.credentials.json'), 'utf8')).claudeAiOauth.accessToken
      check('A\'s pocket never gets another account\'s pass', inPocket === 'at-A', 'pocket holds ' + inPocket)
      check('A\'s pass cache never holds another account\'s pass', pockets.cachedPass(root, 'A').accessToken === 'at-A', 'cache holds ' + pockets.cachedPass(root, 'A').accessToken)
    }
    console.log('-- R4: the renewed live login cannot be written (file busy, Keychain locked) --')
    {
      const root = freshRoot()
      saveMain(root, 'A', login('at-A', 'rt-A', 10 * 60e3), 'a@example.com')
      credstore.write(null, login('at-A', 'rt-A', 10 * 60e3)); line('A')
      pockets.writePass(root, 'A', { ...o, pass: { accessToken: 'at-A', expiresAt: Date.now() + 10 * 60e3 } })
      const realWrite = credstore.write
      transport.refresh = async () => {
        credstore.write = function (dir) { if (!dir) { const e = new Error('EBUSY: resource busy'); e.code = 'EBUSY'; throw e } return realWrite.apply(this, arguments) }
        return { status: 200, body: JSON.stringify({ access_token: 'at-A2', refresh_token: 'rt-A2', expires_in: 28800 }) }
      }
      const rows = await pockets.keepFresh(root, o)
      credstore.write = realWrite
      const kept = JSON.stringify(fs.readdirSync(root, { recursive: true })).includes('recover') || fs.readdirSync(root, { recursive: true }).some((f) => /recover|renewed/i.test(String(f)))
      console.log('     keepFresh:', JSON.stringify(rows), ' files:', JSON.stringify(fs.readdirSync(root, { recursive: true })))
      check('the new refresh token (rt-A2) is kept somewhere when it cannot be written live', kept || credstore.read(null).claudeAiOauth.refreshToken === 'rt-A2')
      transport.refresh = async () => { throw new Error('no second renewal expected') }
      await pockets.keepFresh(root, o)
      check('and the next round writes it back live', credstore.read(null).claudeAiOauth.refreshToken === 'rt-A2', 'live holds ' + credstore.read(null).claudeAiOauth.refreshToken)
    }
    console.log('-- R5: pins.tsv\'s pass line after keepFresh renews the pass --')
    {
      const root = freshRoot()
      const chatpins = require('../lib/chatpins')
      saveMain(root, 'W', login('at-W', 'rt-W', 50 * 60e3), 'w@example.com')
      credstore.write(null, login('at-L', 'rt-L')); line('L')
      pockets.writePass(root, 'W', o)
      chatpins.set(root, '11111111-1111-1111-1111-111111111111', 'W')
      chatpins.writeWrapperFile(root, [], () => null)
      const before = fs.readFileSync(chatpins.wrapperFile(root), 'utf8').split('\n').find((l) => l.startsWith('pass'))
      transport.refresh = async () => ({ status: 200, body: JSON.stringify({ access_token: 'at-W2', refresh_token: 'rt-W2', expires_in: 28800 }) })
      const rows = await pockets.keepFresh(root, o)
      const after = fs.readFileSync(chatpins.wrapperFile(root), 'utf8').split('\n').find((l) => l.startsWith('pass'))
      console.log('     keepFresh:', JSON.stringify(rows.map((r) => [r.account, r.renewed])), '\n     before:', before && before.split('\t')[2], ' after:', after && after.split('\t')[2], ' cache now ends', pockets.cachedPass(root, 'W').expiresAt)
      check('the wrapper\'s pass line follows the renewed pass', after && Number(after.split('\t')[2]) === pockets.cachedPass(root, 'W').expiresAt)
    }
    console.log('-- S1, N1, N2: margins, a whole pass per pocket, a rollback keeps the record\'s pid --')
    {
      check('the active account is renewed before its pass gets too short to hand out', pockets.ACTIVE_MARGIN_MS > pockets.READY_MARGIN_MS)
      const root = freshRoot()
      saveMain(root, 'X', login('at-X', 'rt-X', 8 * HOUR), 'x@example.com')
      saveMain(root, 'Y', login('at-Y', 'rt-Y', 8 * HOUR), 'y@example.com')
      credstore.write(null, login('at-L', 'rt-L')); line('L')
      const px = await pockets.create(root, process.pid, 'X', { ...o, pid: process.pid })
      const py = await pockets.create(root, process.ppid, 'X', { ...o, pid: process.ppid })
      note(root, process.pid, 'X', px)
      note(root, process.ppid, 'X', py)
      const cx = path.join(px, '.credentials.json')
      const j = JSON.parse(fs.readFileSync(cx, 'utf8')); j.claudeAiOauth.onlyX = 'x'; fs.writeFileSync(cx, JSON.stringify(j))
      await pockets._test.fillPocket(px, pockets.passFor(root, 'Y', o), o)
      check('a pocket\'s login section is the new pass, nothing of the account before', !('onlyX' in JSON.parse(fs.readFileSync(cx, 'utf8')).claudeAiOauth))
      await pockets._test.fillPocket(px, pockets.passFor(root, 'X', o), o)
      const ids = [path.basename(px), path.basename(py)].sort((a, b) => (a === path.basename(px) ? -1 : 1))
      fs.mkdirSync(path.join(py, '.storage-write.lock'))
      const mv = await pockets.move(root, ids, 'Y', { ...o, waitMs: 200 })
      fs.rmdirSync(path.join(py, '.storage-write.lock'))
      const rec = JSON.parse(fs.readFileSync(pockets.recordFile(root, path.basename(px)), 'utf8'))
      check('a move turned back keeps the pocket\'s record whole (its account and its pid)', mv.ok === false && rec.account === 'X' && rec.pid === process.pid, JSON.stringify(mv) + ' ' + JSON.stringify(rec))
    }
    console.log('-- a terminal\'s pocket: its id is no pid, its record has none --')
    {
      const terminals = require('../lib/terminals')
      const root = freshRoot()
      saveMain(root, 'T', login('at-T', 'rt-T', 8 * HOUR), 't@example.com')
      credstore.write(null, login('at-L', 'rt-L')); line('L')
      const running = new Set([process.pid])
      const oo = { pidAlive: (pid) => running.has(pid) }
      const id = terminals.newPocketId(root)
      const made = await pockets.create(root, id, 'T', {})
      check('a terminal\'s 10-digit id makes a pocket', made === terminals.pocketPath(root, id) && fs.existsSync(made), String(made))
      const ids = () => pockets.list(root, oo).map((s) => s.id)
      pockets.list(root, oo)
      check('just made, before its note is written: kept', fs.existsSync(made) && fs.existsSync(pockets.recordFile(root, id)))
      const rf = pockets.recordFile(root, id)
      const old = JSON.parse(fs.readFileSync(rf, 'utf8')); old.at = Date.now() - 10 * 60e3; fs.writeFileSync(rf, JSON.stringify(old))
      note(root, process.pid, 'T', made)
      check('while its terminal runs, list() keeps it and lists it', ids().includes(id) && fs.existsSync(made))
      check('and it gets the account\'s new passes', pockets._test.pocketsOn(root, 'T', oo).some((x) => x.id === id))
      running.delete(process.pid)
      pockets.list(root, oo)
      check('once its terminal has ended, it is swept with its record', !fs.existsSync(made) && !fs.existsSync(rf))
    }
    console.log('-- B1: a refill of the account a chat leaves, racing its move, never puts the old pass back --')
    {
      const pass = (tok, ms) => ({ claudeAiOauth: { accessToken: tok, expiresAt: Date.now() + ms, scopes: ['x'], subscriptionType: 'max' } })
      const counts = {}
      for (let i = 0; i < 20; i++) {
        const r = freshRoot()
        const pk = path.join(r, 'pinning', '.pockets', '4242')
        fs.mkdirSync(pk, { recursive: true })
        fs.mkdirSync(path.join(r, 'pinning', '.passes'), { recursive: true })
        fs.mkdirSync(path.join(r, 'pinning', '.inuse'), { recursive: true })
        credstore.write(pk, pass('FAKE-A-old', 2 * HOUR), { platform: 'win32', env: {} })
        fs.writeFileSync(path.join(r, 'pinning', '.pockets', '4242.json'), JSON.stringify({ v: 1, account: 'A', at: Date.now(), pid: 4242 }))
        fs.writeFileSync(path.join(r, 'pinning', '.passes', 'B.json'), JSON.stringify(pass('FAKE-B', 5 * HOUR)))
        fs.writeFileSync(path.join(r, 'pinning', '.inuse', '4242.json'), JSON.stringify({ v: 1, name: 'A', pid: 4242, sessionId: 'chat-0001', pocket: pk }))
        const oo = { active: null, platform: 'win32', pidAlive: () => true, lock: async () => () => {} }
        const lock = path.join(pk, '.storage-write.lock')
        fs.mkdirSync(lock)
        const rf = pockets.refill(r, 'A', { ...oo, pass: pass('FAKE-A-new', 8 * HOUR) })
        const mv = pockets.move(r, ['4242'], 'B', oo)
        setTimeout(() => fs.rmdirSync(lock), 40 + (i % 5) * 10)
        const [, m] = await Promise.all([rf, mv])
        const rec = JSON.parse(fs.readFileSync(path.join(r, 'pinning', '.pockets', '4242.json'), 'utf8'))
        const holds = credstore.read(pk, { platform: 'win32', env: {} }).claudeAiOauth.accessToken
        const k = 'moveOk=' + m.ok + ' record=' + rec.account + ' holds=' + holds + ' pid=' + rec.pid
        counts[k] = (counts[k] || 0) + 1
      }
      check("20 races: every move reports success, its record says B, the pocket holds B's pass, the pid is kept",
        Object.keys(counts).length === 1 && counts['moveOk=true record=B holds=FAKE-B pid=4242'] === 20, JSON.stringify(counts))
    }

    console.log("-- B6: a pocket holding a sign-in from inside its chat, or a pass that is not the account's, is filled --")
    {
      const r = freshRoot()
      const pk = path.join(r, 'pinning', '.pockets', '4243')
      fs.mkdirSync(pk, { recursive: true })
      fs.mkdirSync(path.join(r, 'pinning', '.inuse'), { recursive: true })
      credstore.write(pk, login('at-OTHER', 'rt-OTHER', 12 * HOUR), { platform: 'win32', env: {} })
      fs.writeFileSync(path.join(r, 'pinning', '.pockets', '4243.json'), JSON.stringify({ v: 1, account: 'A', at: Date.now(), pid: 4243 }))
      fs.writeFileSync(path.join(r, 'pinning', '.inuse', '4243.json'), JSON.stringify({ v: 1, name: 'A', pid: 4243, sessionId: 'chat-0002', pocket: pk }))
      const oo = { active: null, platform: 'win32', pidAlive: () => true }
      const f = await pockets.refill(r, 'A', { ...oo, pass: { claudeAiOauth: { accessToken: 'at-A', expiresAt: Date.now() + 6 * HOUR } } })
      const held = credstore.read(pk, { platform: 'win32', env: {} }).claudeAiOauth
      check("a full login from a sign-in inside the chat is replaced by the account's pass, and told", held.accessToken === 'at-A' && !('refreshToken' in held) && f.fullLogin.includes('4243'), JSON.stringify(f))
      credstore.write(pk, { claudeAiOauth: { accessToken: 'at-X', expiresAt: Date.now() + 20 * HOUR } }, { platform: 'win32', env: {} })
      const g = await pockets.refill(r, 'A', oo)
      check("a pass ending later that is not the account's is replaced", credstore.read(pk, { platform: 'win32', env: {} }).claudeAiOauth.accessToken === 'at-A' && g.filled.includes('4243'), JSON.stringify(g))
      const h = await pockets.refill(r, 'A', oo)
      check("the account's own newest pass is left as it is", h.filled.length === 0 && h.failed.length === 0, JSON.stringify(h))
    }
    console.log('-- B2: a forgotten account leaves no pass, and a pass of another Claude account is never kept over a new one --')
    {
      const r = freshRoot()
      const meta = (uuid) => { fs.mkdirSync(path.join(r, 'profiles'), { recursive: true }); fs.writeFileSync(path.join(r, 'profiles', 'work.meta.json'), JSON.stringify({ accountUuid: uuid })) }
      const p = (tok, ms) => ({ claudeAiOauth: { accessToken: tok, expiresAt: Date.now() + ms } })
      meta('uuid-X')
      pockets.writePass(r, 'work', { active: null, pass: p('FAKE-X', 7 * HOUR) })
      check('a pass is cached for the account', pockets.cachedPass(r, 'work').accessToken === 'FAKE-X')
      check('a sooner-ending pass of the same Claude account never replaces it', pockets.writePass(r, 'work', { active: null, pass: p('FAKE-X2', 3 * HOUR) }).accessToken === 'FAKE-X')
      meta('uuid-Y')
      check("a pass of the Claude account the name holds now replaces another account's, though it ends sooner", pockets.writePass(r, 'work', { active: null, pass: p('FAKE-Y', 3 * HOUR) }).accessToken === 'FAKE-Y' && pockets.cachedPass(r, 'work').accessToken === 'FAKE-Y')
      pockets.forget(r, 'work')
      check('Forget removes the cached pass and its .seen', !fs.existsSync(pockets.passFile(r, 'work')) && !fs.existsSync(pockets.passFile(r, 'work').replace(/\.json$/, '.seen')) && pockets.wrapperPass(r, 'work') === null)
    }
    console.log('-- RS2-F1: a chat still running on a forgotten account never gets the pass of someone saved later under its name --')
    {
      const r = freshRoot()
      const oo = { pidAlive: (pid) => pid === process.pid, platform: 'win32', active: null }
      const save = (tok, email, uuid) => {
        saveMain(r, 'work', login(tok, 'rt-' + tok), email)
        const mf = path.join(r, 'profiles', 'work.meta.json')
        fs.writeFileSync(mf, JSON.stringify({ ...JSON.parse(fs.readFileSync(mf, 'utf8')), accountUuid: uuid }))
      }
      save('at-A', 'a@example.com', 'uuid-A')
      const id = String(process.pid)
      const made = await pockets.create(r, id, 'work', { ...oo, pid: process.pid })
      note(r, process.pid, 'work', made)
      const rec0 = JSON.parse(fs.readFileSync(pockets.recordFile(r, id), 'utf8'))
      check('a pocket record says who its account is', made && rec0.who && rec0.who.accountUuid === 'uuid-A', JSON.stringify(rec0))
      profiles.remove(r, 'work')
      check('Forget of the pass cache also ends its pockets\' tie to the name', pockets.forget(r, 'work') === true &&
        JSON.parse(fs.readFileSync(pockets.recordFile(r, id), 'utf8')).forgotten === true)
      check('the chat still runs in its pocket, on no account', pockets.list(r, oo).some((s) => s.id === id && s.account === null && s.formerly === 'work'))
      save('at-B', 'b@example.com', 'uuid-B')
      const inUseOf = () => logins.listInUse(r, undefined, oo).filter((u) => u.pid === process.pid)
      check('RF-2: the in-use list has the forgotten account\'s chat on no account, never under the name',
        inUseOf().length === 1 && inUseOf()[0].name === null && inUseOf()[0].startedOn === 'work' && logins.listInUse(r, 'work', oo).length === 0, JSON.stringify(inUseOf()))
      const f = await pockets.refill(r, 'work', oo)
      check('a different Claude account saved later under the name never fills the old pocket', f.filled.length === 0 &&
        pockets._test.pocketPass(made, oo).accessToken === 'at-A', JSON.stringify(f))
      fs.writeFileSync(pockets.recordFile(r, id), JSON.stringify({ ...rec0 }))
      const g = await pockets.refill(r, 'work', oo)
      check('a record naming someone else than the name holds now is never filled', g.filled.length === 0 &&
        pockets._test.pocketPass(made, oo).accessToken === 'at-A', JSON.stringify(g))
      check('RF-2: a record naming someone else than the name holds now is on no account in the in-use list too', inUseOf()[0].name === null, JSON.stringify(inUseOf()))
      check('a move puts the pocket on an account again', (await pockets.move(r, [id], 'work', oo)).ok === true &&
        pockets._test.pocketPass(made, oo).accessToken === 'at-B' && pockets.list(r, oo).find((s) => s.id === id).account === 'work')
      check('RF-2: and the in-use list follows it there', inUseOf()[0].name === 'work' && logins.listInUse(r, 'work', oo).length === 1, JSON.stringify(inUseOf()))
      fs.writeFileSync(pockets.recordFile(r, id), JSON.stringify({ v: 1, account: 'work', at: Date.now(), pid: process.pid }))
      credstore.write(made, { claudeAiOauth: { accessToken: 'at-old', expiresAt: Date.now() + HOUR } }, { platform: 'win32', env: {} })
      const h = await pockets.refill(r, 'work', oo)
      check('a wrapper-made record is filled and keeps who it was filled for', h.filled.includes(id) &&
        JSON.parse(fs.readFileSync(pockets.recordFile(r, id), 'utf8')).who.accountUuid === 'uuid-B', JSON.stringify(h))
    }
  } finally { transport.refresh = realRefresh }
  console.log(passed + ' passed, ' + failed + ' failed')
  fs.rmSync(HOME, { recursive: true, force: true })
  process.exitCode = failed ? 1 : 0
}
main().catch((e) => { console.log('crashed: ' + (e && e.stack)); process.exitCode = 1 })
