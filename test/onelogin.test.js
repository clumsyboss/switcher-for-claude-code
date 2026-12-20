require('./fake-security')

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const secrets = require('../lib/secrets.js')
const KEY = crypto.randomBytes(32)
const realProtect = secrets.protect
const realUnprotect = secrets.unprotect
secrets.protect = (buf) => realProtect(buf, { key: KEY })
secrets.unprotect = (blob) => realUnprotect(blob, { key: KEY })

const credstore = require('../lib/credstore.js')
const profiles = require('../lib/profiles.js')
const logins = require('../lib/logins.js')
const archive = require('../lib/archive.js')
const onelogin = require('../lib/onelogin.js')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-onelogin-'))
const HOME = path.join(TMP, 'home')
const ROOT = path.join(TMP, 'switcher')
process.env.USERPROFILE = HOME
process.env.HOME = HOME
const KEEPER = { kind: 'key', protect: (b) => secrets.protect(b), unprotect: (b) => secrets.unprotect(b) }
const OPTS = { home: HOME, env: { USER: 'someone' }, keeper: KEEPER, N: 1 << 12, verifyDelayMs: 0, pidAlive: () => true }
const P = profiles.paths(OPTS)

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const H = 3600e3
const D = 24 * H
const NOW = Date.now()
function login(tag, endsIn) {
  return { claudeAiOauth: { accessToken: 'AT-' + tag, refreshToken: 'RT-' + tag, expiresAt: NOW + 8 * H,
    refreshTokenExpiresAt: NOW + endsIn, scopes: ['user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' },
    mcpOAuth: { 'srv|1': { accessToken: 'mcp-' + tag } } }
}
const rt = (c) => c && c.claudeAiOauth && c.claudeAiOauth.refreshToken
const account = (email) => ({ emailAddress: email, accountUuid: 'uuid-' + email, organizationName: 'Org', organizationUuid: 'org-' + email })

function signInLive(email, creds) {
  fs.mkdirSync(P.claudeDir, { recursive: true })
  credstore.write(null, creds, OPTS)
  fs.writeFileSync(P.claudeJson, JSON.stringify({ oauthAccount: account(email), userID: 'uid-' + email }, null, 2))
}
function saveAccount(name, email, creds) {
  const before = fs.existsSync(P.claudeJson) ? fs.readFileSync(P.claudeJson) : null
  const live = credstore.read(null, OPTS)
  signInLive(email, creds)
  profiles.capture(ROOT, name, OPTS)
  if (before) fs.writeFileSync(P.claudeJson, before)
  if (live) credstore.write(null, live, OPTS)
}
let signIns = 0
function signInDir(email, creds) {
  const dir = path.join(TMP, 'signin-' + (++signIns))
  fs.mkdirSync(dir, { recursive: true })
  credstore.write(dir, creds, OPTS)
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: account(email), userID: 'x' }))
  return dir
}
const pinned = (name) => credstore.read(logins.dirFor(ROOT, name), OPTS)
const savedCreds = (name) => profiles.readPayload(ROOT, name).credentials
let pids = 50000
function chatOn(name, extra) {
  const dir = logins.inUseDir(ROOT)
  fs.mkdirSync(dir, { recursive: true })
  const pid = ++pids
  const file = path.join(dir, pid + '.json')
  fs.writeFileSync(file, JSON.stringify({ pid, name, sessionId: 's-' + pid, ...(extra || {}) }))
  return () => fs.rmSync(file, { force: true })
}
async function twoLogins(name, tag) {
  saveAccount(name, name + '@example.com', login(tag, 20 * D))
  const r = await logins.importPinning(ROOT, name, signInDir(name + '@example.com', login(tag + 'P', 25 * D)), OPTS)
  if (!r.ok) throw new Error('setup: ' + JSON.stringify(r))
}
const archivedFiles = () => { try { return fs.readdirSync(archive.archiveDir(ROOT)).filter((f) => f.endsWith('.sealed')) } catch { return [] } }

async function main() {
  signInLive('live@example.com', login('LIVE', 30 * D))
  profiles.capture(ROOT, 'live', OPTS)
  let r

  console.log('\n-- the archive --')
  {
    const content = { why: 'test', pinning: [{ name: 'a', meta: { email: 'a@example.com' }, credentials: login('A1', 9 * D) }] }
    const s = archive.seal(ROOT, content, OPTS)
    const back = archive.open(s.file, OPTS)
    check('seal: read back with the kept password, the same logins', JSON.stringify(back.pinning) === JSON.stringify(content.pinning) && back.v === 1)
    const raw = fs.readFileSync(s.file, 'utf8')
    check('seal: no token in the sealed file or its password file', !/RT-A1|AT-A1/.test(raw) && !/RT-A1/.test(fs.readFileSync(archive.passwordFile(s.file, OPTS), 'latin1')))
    const before = fs.readdirSync(archive.archiveDir(ROOT)).length
    let err = null
    try { archive.seal(ROOT, content, { ...OPTS, corruptForTest: (f) => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.tag = Buffer.alloc(16).toString('base64'); fs.writeFileSync(f, JSON.stringify(j)) } }) } catch (e) { err = e }
    check('seal: a copy that does not read back throws and leaves no file', !!err && fs.readdirSync(archive.archiveDir(ROOT)).length === before)
    if (process.platform === 'win32') {
      const w = archive.seal(ROOT, { why: 'dpapi', pinning: [] }, { N: 1 << 12 })
      check('seal on Windows: the password is kept with DPAPI beside it and reads back', w.file && fs.existsSync(w.file.replace(/\.sealed$/, '.password.dpapi')) && archive.open(w.file).why === 'dpapi')
      fs.rmSync(w.file); fs.rmSync(w.file.replace(/\.sealed$/, '.password.dpapi'))
    }
    const pw = 'hand-made-password'
    const salt = crypto.randomBytes(16); const iv = crypto.randomBytes(12)
    const key = crypto.scryptSync(pw, salt, 32, { N: 1 << 12, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
    const c = crypto.createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([c.update(JSON.stringify({ v: 1, madeAt: '2026-12-08T10:15:23.014Z', main: [], pinning: [{ name: 'hand', meta: {}, credentials: login('HAND', 9 * D) }] }), 'utf8'), c.final()])
    const hand = path.join(archive.archiveDir(ROOT), 'logins-2026-12-08T10-15-23-014Z.sealed')
    fs.writeFileSync(hand, JSON.stringify({ v: 1, kdf: 'scrypt', N: 1 << 12, r: 8, p: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }))
    fs.writeFileSync(hand.replace(/\.sealed$/, '.password.key'), KEEPER.protect(Buffer.from(pw, 'utf8')))
    check('a hand-made archive of the same kind opens', rt(archive.open(hand, OPTS).pinning[0].credentials) === 'RT-HAND')
    for (const f of fs.readdirSync(archive.archiveDir(ROOT))) fs.rmSync(path.join(archive.archiveDir(ROOT), f))
  }

  console.log('\n-- retiring the second login --')
  {
    await twoLogins('two', 'TWO')
    const sealedBefore = pinned('two')
    r = await onelogin.retire(ROOT, 'two', OPTS)
    check('retire: done, an archive named', r.ok && r.action === 'retired' && !!r.archived, JSON.stringify(r))
    check('retire: the pinning folder and its meta are gone', !logins.hasLogin(ROOT, 'two', OPTS) && !logins.readMeta(ROOT, 'two') && !fs.existsSync(logins.dirFor(ROOT, 'two')))
    check('retire: the main login untouched', rt(savedCreds('two')) === 'RT-TWO')
    const back = archive.open(path.join(archive.archiveDir(ROOT), r.archived), OPTS)
    check('retire: the archive holds exactly the retired login, every section', JSON.stringify(back.pinning[0].credentials) === JSON.stringify(sealedBefore) && back.pinning[0].name === 'two')

    await twoLogins('busy', 'BUSY')
    const end = chatOn('busy')
    r = await onelogin.retire(ROOT, 'busy', OPTS)
    check('a login a chat uses is never retired: refused, nothing sealed or marked', !r.ok && r.reason === 'in-use' && rt(pinned('busy')) === 'RT-BUSYP' && !logins.readMeta(ROOT, 'busy').retired && archivedFiles().length === 1, JSON.stringify(r))
    end()
    const endPocket = chatOn('busy', { pocket: path.join(ROOT, 'pinning', '.pockets', '1') })
    r = await onelogin.retire(ROOT, 'busy', OPTS)
    check('a chat in a pocket runs on a pass: it does not hold the login back', r.ok, JSON.stringify(r))
    endPocket()

    await twoLogins('late', 'LATE')
    let endLate = null
    r = await onelogin.retire(ROOT, 'late', { ...OPTS, afterMark: () => { endLate = chatOn('late') } })
    check('a chat that started just before the mark keeps the login: marked retired, folder kept', !r.ok && r.reason === 'in-use' && r.marked && rt(pinned('late')) === 'RT-LATEP' && logins.info(ROOT, 'late') === null)
    endLate()
    r = await onelogin.retire(ROOT, 'late', OPTS)
    const files = archivedFiles().length
    check('once it ended, the next round removes it without sealing it again', r.ok && !logins.hasLogin(ROOT, 'late', OPTS) && r.archived === null && files === 3, files + ' ' + JSON.stringify(r))

    await twoLogins('bad', 'BAD')
    r = await onelogin.retire(ROOT, 'bad', { ...OPTS, corruptForTest: (f) => fs.writeFileSync(f, '{}') })
    check('nothing is removed before it is sealed and read back: a seal that fails leaves the login and its meta', !r.ok && r.reason === 'error' && rt(pinned('bad')) === 'RT-BADP' && !logins.readMeta(ROOT, 'bad').retired)

    for (const at of ['sealed', 'marked', 'removed']) {
      const n = 'crash-' + at
      await twoLogins(n, 'C' + at.toUpperCase())
      let threw = false
      try { await onelogin.retire(ROOT, n, { ...OPTS, crashAt: at }) } catch { threw = true }
      const old = !!logins.info(ROOT, n) && logins.hasLogin(ROOT, n, OPTS)
      const gone = logins.info(ROOT, n) === null
      check('a crash after "' + at + '": the old state (still working) or the new one (never used again)', threw && (at === 'sealed' ? old : gone))
      r = await onelogin.retire(ROOT, n, OPTS)
      check('after the crash at "' + at + '", the next round finishes', (r.ok || (at === 'removed' && r.reason === 'no-pinning')) && !logins.hasLogin(ROOT, n, OPTS) && !logins.readMeta(ROOT, n), JSON.stringify(r))
    }

    saveAccount('nomain', 'nomain@example.com', login('NM', 20 * D))
    await logins.importPinning(ROOT, 'nomain', signInDir('nomain@example.com', login('NMP', 25 * D)), OPTS)
    const meta = profiles.readMeta(ROOT, 'nomain'); meta.needsLogin = true; profiles.writeMeta(ROOT, 'nomain', meta)
    r = await onelogin.retire(ROOT, 'nomain', OPTS)
    check('an account whose main login was refused keeps its pinning login (no-main)', !r.ok && r.reason === 'no-main' && rt(pinned('nomain')) === 'RT-NMP')
    check('the round plans it to become main instead', onelogin.planFor(ROOT, 'nomain', OPTS, NOW) === 'to-main')
  }

  console.log('\n-- pinning only: the login back as main --')
  {
    saveAccount('po', 'po@example.com', login('PO', 20 * D))
    r = await logins.mainToPinning(ROOT, 'po', OPTS)
    check('setup: pinning only', r.ok && profiles.pinningOnly(ROOT, 'po'), JSON.stringify(r))
    const end = chatOn('po')
    r = await onelogin.toMain(ROOT, 'po', OPTS)
    check('to main: refused while a chat runs on it', !r.ok && r.reason === 'in-use' && profiles.pinningOnly(ROOT, 'po'))
    end()
    r = await onelogin.toMain(ROOT, 'po', OPTS)
    check('to main: done', r.ok && r.action === 'to-main', JSON.stringify(r))
    check('to main: the saved login is it, no longer pinning only, the folder gone (one holder)',
      rt(savedCreds('po')) === 'RT-PO' && !profiles.pinningOnly(ROOT, 'po') && !logins.hasLogin(ROOT, 'po', OPTS) && !logins.readMeta(ROOT, 'po'))
    check('to main: who it is is back, so it can be switched to', !!profiles.identityOf(profiles.readPayload(ROOT, 'po')).oauthAccount)
    check('to main: sealed first', archive.open(path.join(archive.archiveDir(ROOT), r.archived), OPTS).pinning[0].credentials.claudeAiOauth.refreshToken === 'RT-PO')

    r = await onelogin.toMain(ROOT, 'nomain', OPTS)
    check('to main: a refused main login is replaced, and sealed with it', r.ok && rt(savedCreds('nomain')) === 'RT-NMP' && !profiles.readMeta(ROOT, 'nomain').needsLogin &&
      rt(archive.open(path.join(archive.archiveDir(ROOT), r.archived), OPTS).main[0].payload.credentials) === 'RT-NM')

    for (const at of ['sealed', 'journal', 'marked', 'main-written', 'removed']) {
      const n = 'pc-' + at.replace('-', '')
      saveAccount(n, n + '@example.com', login('PC' + at, 20 * D))
      await logins.mainToPinning(ROOT, n, OPTS)
      let threw = false
      try { await onelogin.toMain(ROOT, n, { ...OPTS, crashAt: at }) } catch { threw = true }
      const oldState = profiles.pinningOnly(ROOT, n) && rt(pinned(n)) === 'RT-PC' + at && savedCreds(n) === null
      const newState = !profiles.pinningOnly(ROOT, n) && rt(savedCreds(n)) === 'RT-PC' + at
      check('to main, a crash after "' + at + '": one holder at least, and the login is the old or the new one', threw && (oldState || newState))
      const rec = await onelogin.recover(ROOT, OPTS)
      const after = !profiles.pinningOnly(ROOT, n) && rt(savedCreds(n)) === 'RT-PC' + at && !logins.hasLogin(ROOT, n, OPTS)
      const before = profiles.pinningOnly(ROOT, n) && rt(pinned(n)) === 'RT-PC' + at && !!logins.info(ROOT, n)
      check('to main, after "' + at + '": recover leaves exactly the old state or the new one', (before || after) && !fs.existsSync(onelogin._test.tomainFile(ROOT, n)), JSON.stringify(rec))
    }
  }

  console.log('\n-- the round --')
  {
    await twoLogins('r1', 'R1'); await twoLogins('r2', 'R2'); await twoLogins('r3', 'R3')
    saveAccount('r4', 'r4@example.com', login('R4', 20 * D)); await logins.mainToPinning(ROOT, 'r4', OPTS)
    const done = await onelogin.round(ROOT, { ...OPTS, max: 2 })
    check('the round does a few accounts at a time', done.filter((x) => x.ok).length === 2, JSON.stringify(done))
    let rest = []
    for (let i = 0; i < 5; i++) rest = rest.concat(await onelogin.round(ROOT, OPTS))
    check('later rounds do the rest: one login per account', ['r1', 'r2', 'r3', 'r4'].every((n) => !logins.hasLogin(ROOT, n, OPTS) && rt(savedCreds(n))), JSON.stringify(rest))
  }

  console.log('\n-- restoring archived pinning logins --')
  {
    const list = onelogin.archived(ROOT, OPTS)
    const two = list.find((x) => x.name === 'two')
    check('archived: lists a retired login with when it was taken and whether it ended', two && two.restorable && two.takenAt && two.ended === false && two.email === 'two@example.com', JSON.stringify(two))
    const po = list.find((x) => x.name === 'po')
    check('archived: never one that is an account\'s main login now', po && !po.restorable && po.why === 'is-main')
    const sealed = archive.open(path.join(archive.archiveDir(ROOT), two.id.split('#')[0]), OPTS).pinning[Number(two.id.split('#')[1])].credentials
    r = await onelogin.restore(ROOT, [two.id], OPTS)
    check('restore: put back', r[0].ok, JSON.stringify(r))
    check('restore puts back exactly what was sealed', JSON.stringify(pinned('two')) === JSON.stringify(sealed) && logins.info(ROOT, 'two').expiresAt === NOW + 25 * D)
    check('restore: the round leaves a restored login alone', onelogin.planFor(ROOT, 'two', OPTS, NOW) === null)
    const again = onelogin.archived(ROOT, OPTS).find((x) => x.name === 'two')
    check('archived: only for accounts with no pinning login now', again && !again.restorable && again.why === 'has-pinning')
    r = await onelogin.restore(ROOT, [two.id], OPTS)
    check('restore again: refused, it has a pinning login', !r[0].ok && r[0].reason === 'has-pinning')
    r = await onelogin.restore(ROOT, [po.id], OPTS)
    check('restore of a main login: refused, nothing written', !r[0].ok && r[0].reason === 'is-main' && !logins.hasLogin(ROOT, 'po', OPTS))
  }

  console.log('\n-- S1b: the round only retires on a login that works --')
  {
    const liveBefore = credstore.read(null, OPTS)
    const lineBefore = fs.readFileSync(P.claudeJson)
    saveAccount('lx', 'lx@example.com', login('LX', 20 * D))
    await logins.importPinning(ROOT, 'lx', signInDir('lx@example.com', login('LXP', 25 * D)), OPTS)
    const m = profiles.readMeta(ROOT, 'lx'); m.needsLogin = true; profiles.writeMeta(ROOT, 'lx', m)
    credstore.write(null, login('STRANGER', 29 * D), OPTS)
    fs.writeFileSync(P.claudeJson, JSON.stringify({ oauthAccount: account('lx@example.com'), userID: 'uid-lx' }, null, 2))
    check('a line naming the account over another login is no working main login', onelogin.mainWorks(ROOT, 'lx', OPTS, NOW) === false)
    check('the round leaves it alone (to-main is refused while it may be in use)', onelogin.planFor(ROOT, 'lx', OPTS, NOW) === null)
    r = await onelogin.retire(ROOT, 'lx', OPTS)
    check('retire refuses: its pinning login is its only working one', !r.ok && r.reason === 'no-main' && rt(pinned('lx')) === 'RT-LXP', JSON.stringify(r))
    credstore.write(null, liveBefore, OPTS)
    fs.writeFileSync(P.claudeJson, lineBefore)

    credstore.write(null, login('ENDED', -1 * H), OPTS)
    check('the account in use whose live login ended has no working main login', onelogin.mainWorks(ROOT, 'lx', { ...OPTS, active: 'lx' }, NOW) === false)
    credstore.write(null, liveBefore, OPTS)

    await twoLogins('rz', 'RZ')
    let endRz = null
    r = await onelogin.retire(ROOT, 'rz', { ...OPTS, afterMark: () => { endRz = chatOn('rz') } })
    check('setup: marked retired, kept for its chat', !r.ok && r.marked, JSON.stringify(r))
    endRz()
    const mz = profiles.readMeta(ROOT, 'rz'); mz.needsLogin = true; profiles.writeMeta(ROOT, 'rz', mz)
    check('a retired login is planned to be tidied away', onelogin.planFor(ROOT, 'rz', OPTS, NOW) === 'retire')
    r = await onelogin.retire(ROOT, 'rz', OPTS)
    check('a retired login is tidied away even once main stopped working (not stuck forever)', r.ok && !logins.hasLogin(ROOT, 'rz', OPTS) && !logins.readMeta(ROOT, 'rz'), JSON.stringify(r))
    check('and it can be put back from the archive', onelogin.archived(ROOT, OPTS).some((x) => x.name === 'rz' && x.restorable))

    saveAccount('ez', 'ez@example.com', login('EZ', 20 * D))
    await logins.importPinning(ROOT, 'ez', signInDir('ez@example.com', login('EZP', 25 * D)), OPTS)
    const me = profiles.readMeta(ROOT, 'ez'); me.needsLogin = true; profiles.writeMeta(ROOT, 'ez', me)
    check('an ended pinning login with no working main: no plan', onelogin.planFor(ROOT, 'ez', OPTS, NOW + 26 * D) === null && onelogin.planFor(ROOT, 'ez', OPTS, NOW) === 'to-main')

    await twoLogins('rn', 'RN')
    const done = await onelogin.round(ROOT, { ...OPTS, max: 10 })
    const rn = done.find((x) => x.name === 'rn')
    check('the round reports a retirement as action "retire"', rn && rn.ok && rn.action === 'retire' && !!rn.archived, JSON.stringify(done))
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  fs.rmSync(TMP, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
