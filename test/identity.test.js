require('./fake-security')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-identity-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
if (path.resolve(os.homedir()) !== path.resolve(HOME)) { console.log('STOP: the home folder is not the fake one'); process.exit(1) }
const ROOT = path.join(HOME, '.claude-switcher')

const profiles = require('../lib/profiles.js')
const credstore = require('../lib/credstore.js')
const tracker = require('../lib/tracker.js')
const switchLib = require('../lib/switch.js')
const keychain = require('../lib/keychain.js')
const secrets = require('../lib/secrets.js')
const store = require('../lib/store.js')
const logins = require('../lib/logins.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const refreshed = []
tracker._test.transport.refresh = async (rt) => { refreshed.push(rt); return { status: 400, body: '{"error":"invalid_grant"}' } }
tracker._test.transport.fetchUsage = async () => null

const now = Date.now()
const DAY = 86400000
const place = require('./login-place')
const cj = path.join(HOME, '.claude.json')
const id = (u, e, org) => ({ oauthAccount: { accountUuid: u, emailAddress: e, ...(org ? { organizationUuid: 'org-' + org, organizationName: org } : {}) }, userID: 'x' })
const cred = (t, endDays, expiresInMs) => ({ claudeAiOauth: { accessToken: 'FAKE-a-' + t, refreshToken: 'FAKE-r-' + t,
  expiresAt: now + (expiresInMs === undefined ? 8 * 3600000 : expiresInMs), refreshTokenExpiresAt: now + endDays * DAY } })
const setLive = (c, who) => {
  fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true })
  credstore.write(null, c)
  if (who) fs.writeFileSync(cj, JSON.stringify(who))
  profiles.liveCredentials(undefined, true)
}
const backdateLogin = (ms) => place.setChangedAt(null, Date.now() - ms)
const backdate = (file, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(file, t, t) }
const savedRt = (n) => profiles.readPayload(ROOT, n).credentials.claudeAiOauth.refreshToken
const wipe = () => { fs.rmSync(ROOT, { recursive: true, force: true }); store.ensureRoot(ROOT) }

async function rejects(p) { try { await p; return null } catch (e) { return e } }

async function main() {
  store.ensureRoot(ROOT)

  console.log('\n-- A1: the account in use is never renewed in the background, also after a pinned chat wrote another account\'s line --')
  setLive(cred('A0', 10, 20 * 60000), id('uuid-A', 'a@example.test'))
  profiles.capture(ROOT, 'A')
  setLive(cred('B', 20), id('uuid-B', 'b@example.test'))
  profiles.capture(ROOT, 'B')
  setLive(cred('A0', 10, 20 * 60000), id('uuid-A', 'a@example.test'))
  const renewedA = cred('A1', 10)
  renewedA.claudeAiOauth.refreshTokenExpiresAt = now + 10 * DAY + 4
  setLive(renewedA)
  fs.writeFileSync(cj, JSON.stringify(id('uuid-B', 'b@example.test')))
  check('the login still names A as the account in use', profiles.activeProfile(ROOT) === 'A', String(profiles.activeProfile(ROOT)))
  refreshed.length = 0
  const r1 = await tracker.renew(ROOT, 'A')
  check('renew(A) skips it as live', r1 && r1.skipped === 'live', JSON.stringify(r1))
  check('no refresh token of A was sent anywhere', refreshed.length === 0, refreshed.join(','))
  check('A is not marked "sign in again"', !profiles.readMeta(ROOT, 'A').needsLogin)
  check('tracker.liveNow says A is live, B is not', tracker.liveNow(ROOT, 'A', profiles.readMeta(ROOT, 'A'), { refreshToken: 'FAKE-r-A0' }) === true &&
    tracker.liveNow(ROOT, 'B', { email: 'zz@example.test' }, { refreshToken: 'FAKE-r-B' }) === false)
  const p1 = await tracker.poll(ROOT, 'A', { force: true })
  check('a usage read of A is skipped as live too', p1 && p1.skipped === 'live', JSON.stringify(p1))

  console.log('\n-- A2: a switch never saves the live login under an account it isn\'t --')
  wipe()
  setLive(cred('A', 10), id('uuid-A', 'a@example.test')); profiles.capture(ROOT, 'A')
  setLive(cred('B', 20), id('uuid-B', 'b@example.test')); profiles.capture(ROOT, 'B')
  setLive(cred('C', 30), id('uuid-C', 'c@example.test'))
  fs.writeFileSync(cj, JSON.stringify(id('uuid-B', 'b@example.test')))
  backdateLogin(60000)
  check('the line names B (activeProfile)', profiles.activeProfile(ROOT) === 'B')
  check('but the live login is not surely B\'s (activeProfileSure)', profiles.activeProfileSure(ROOT) === null)
  let err = await rejects(switchLib.switchAccount(ROOT, 'A', { by: 'command' }))
  check('a switch that would save it refuses: UNSAVED', err && err.code === 'UNSAVED', err && err.code)
  check('B still holds its own login', savedRt('B') === 'FAKE-r-B', savedRt('B'))
  const heard = []
  const res = await switchLib.switchAccount(ROOT, 'A', { by: 'command', withoutSaving: true, log: (t) => heard.push(t) })
  check('switching without saving goes ahead', res.switched === true && res.from === null, JSON.stringify(res))
  check('and B still holds its own login', savedRt('B') === 'FAKE-r-B', savedRt('B'))
  check('the log says why it wasn\'t saved, with no email in it', heard.some((t) => /may not be "B"'s/.test(t)) && !heard.some((t) => /@/.test(t)), heard.join(' | '))
  const ren = cred('A2', 10); ren.claudeAiOauth.refreshTokenExpiresAt = now + 10 * DAY + 3
  setLive(ren)
  check('a renewal in place still names A surely', profiles.activeProfileSure(ROOT) === 'A')
  await switchLib.switchAccount(ROOT, 'B', { by: 'command' })
  check('and a switch away saves the renewed login as A', savedRt('A') === 'FAKE-r-A2', savedRt('A'))
  wipe()
  const noEnd = (t) => ({ claudeAiOauth: { accessToken: 'FAKE-a-' + t, refreshToken: 'FAKE-r-' + t, expiresAt: now + 3600000 } })
  setLive(noEnd('A'), id('uuid-A', 'a@example.test')); profiles.capture(ROOT, 'A')
  setLive(noEnd('B'), id('uuid-B', 'b@example.test')); profiles.capture(ROOT, 'B')
  setLive(noEnd('A'), id('uuid-A', 'a@example.test'))
  backdate(cj, 120000)
  setLive(noEnd('A3'))
  backdateLogin(60000)
  check('no end dates: a renewal made in place a while ago names A surely', profiles.activeProfileSure(ROOT) === 'A')
  fs.mkdirSync(logins.inUseDir(ROOT), { recursive: true })
  fs.writeFileSync(path.join(logins.inUseDir(ROOT), process.pid + '.json'), JSON.stringify({ pid: process.pid, name: 'A', startedAt: Date.now() }))
  check('no end dates, a chat of A started since: not sure', profiles.activeProfileSure(ROOT) === null)
  fs.rmSync(path.join(logins.inUseDir(ROOT), process.pid + '.json'))
  const line = switchLib.identityPutBackLine({ name: 'A', from: { email: 'b@example.test', accountUuid: 'uuid-B' }, fromName: 'B' })
  check('C7: the put-back log line names the saved account, never its email or uuid', /"B"/.test(line) && !/@|uuid-B/.test(line), line)

  console.log('\n-- A3: one email in two organizations is two accounts --')
  wipe()
  const both = (org) => id('user-uuid-1', 'me@example.test', org)
  setLive(cred('P', 25), both('Personal')); profiles.capture(ROOT, 'personal')
  setLive(cred('T', 26), both('TeamCo'))
  check('the Team login is not "personal" (findSameAccount)', profiles.findSameAccount(ROOT, profiles.currentIdentity(), null) === null)
  check('nor the account in use', profiles.activeProfile(ROOT) === null, String(profiles.activeProfile(ROOT)))
  let saveErr = null
  try { profiles.capture(ROOT, 'team') } catch (e) { saveErr = e }
  check('it saves as its own account', !saveErr && profiles.exists(ROOT, 'team'), saveErr && saveErr.message)
  check('"personal" keeps its own login', savedRt('personal') === 'FAKE-r-P')
  check('its sidecar keeps its organization', profiles.readMeta(ROOT, 'team').orgUuid === 'org-TeamCo')
  check('the two are no duplicates', profiles.duplicates(ROOT).length === 0, JSON.stringify(profiles.duplicates(ROOT)))
  let mis = null
  try { profiles.capture(ROOT, 'personal') } catch (e) { mis = e }
  check('the Team login is never saved over "personal"', mis && mis.code === 'EACCOUNTMISMATCH' && savedRt('personal') === 'FAKE-r-P')
  check('the same organization is still one account', profiles.sameAccount({ accountUuid: 'u', orgUuid: 'o' }, { accountUuid: 'u', orgUuid: 'o' }) &&
    profiles.sameAccount({ accountUuid: 'u', orgUuid: 'o' }, { accountUuid: 'u' }) && !profiles.sameAccount({ email: 'X@e.t', orgUuid: 'o1' }, { email: 'x@e.t', orgUuid: 'o2' }))
  const m = profiles.readMeta(ROOT, 'personal'); delete m.orgUuid; profiles.writeMeta(ROOT, 'personal', m)
  check('an older sidecar gets its organization from the record', profiles.savedWho(ROOT, 'personal').orgUuid === 'org-Personal' &&
    profiles.readMeta(ROOT, 'personal').orgUuid === 'org-Personal')
  check('the tracker doesn\'t take "personal" for live while the Team login is', !tracker.isLive(profiles.readMeta(ROOT, 'personal'), { refreshToken: 'FAKE-r-P' },
    { email: 'me@example.test', accountUuid: 'user-uuid-1', orgUuid: 'org-TeamCo', refreshToken: 'FAKE-r-T' }))

  console.log('\n-- A4: a login too long for security\'s stdin is never put on its command line --')
  const seen = []
  let probeOk = false
  keychain._test.setRunner((args, input, timeout, bin) => {
    seen.push({ bin: bin || keychain.SECURITY_BIN, args, input })
    if (bin === keychain.OSASCRIPT_BIN) return { status: 0, stdout: args[args.length - 1] === 'probe' ? JSON.stringify({ ok: probeOk }) : '{"ok":true,"step":"add","status":0}', stderr: '' }
    if (args[0] === 'find-generic-password' && args.includes(keychain._test.PROBE_SERVICE)) return { status: 0, stdout: keychain._test.PROBE_VALUE + '\n', stderr: '' }
    if (args[0] === 'find-generic-password') return { status: 44, stdout: '', stderr: 'The specified item could not be found in the keychain.' }
    return { status: 0, stdout: '', stderr: '' }
  })
  const SECRET = 'FAKE-r-' + 'S'.repeat(40)
  const long = JSON.stringify({ claudeAiOauth: { refreshToken: SECRET }, mcpOAuth: { srv: { accessToken: 'FAKE-mcp-' + 'm'.repeat(3000) } } })
  const onArgv = () => seen.some((s) => s.args.some((a) => a.includes(SECRET) || a.includes(Buffer.from(SECRET).toString('hex')) ||
    a.includes(Buffer.from(long).toString('base64').slice(0, 40)) || a.includes('FAKE-mcp')))
  let tooLong = null
  try { keychain.set('Claude Code-credentials', 'me', long) } catch (e) { tooLong = e }
  check('where osascript can\'t write it: refused, kind too-long', tooLong && tooLong.kind === 'too-long', tooLong && tooLong.message)
  check('and nothing but the check ran (its throwaway item only)', seen[0].bin === keychain.OSASCRIPT_BIN && seen[0].args[seen[0].args.length - 1] === 'probe' &&
    JSON.parse(seen[0].input).service === keychain._test.PROBE_SERVICE && seen.slice(1).every((x) => x.args.includes(keychain._test.PROBE_SERVICE)), JSON.stringify(seen.map((s) => s.args.slice(-1))))
  check('canSet says so beforehand', keychain.canSet('Claude Code-credentials', 'me', long) === false && keychain.fits('Claude Code-credentials', 'me', '{}'))
  probeOk = true
  keychain._test.setRunner((args, input, timeout, bin) => {
    seen.push({ bin: bin || keychain.SECURITY_BIN, args, input })
    if (bin === keychain.OSASCRIPT_BIN) return { status: 0, stdout: args[args.length - 1] === 'probe' ? JSON.stringify({ ok: probeOk }) : '{"ok":true,"step":"add","status":0}', stderr: '' }
    if (args[0] === 'find-generic-password' && args.includes(keychain._test.PROBE_SERVICE)) return { status: 0, stdout: keychain._test.PROBE_VALUE + '\n', stderr: '' }
    if (args[0] === 'find-generic-password') return { status: 44, stdout: '', stderr: 'The specified item could not be found in the keychain.' }
    return { status: 0, stdout: '', stderr: '' }
  })
  seen.length = 0
  let longErr = null
  try { keychain.set('Claude Code-credentials', 'me', long) } catch (e) { longErr = e }
  check('where it can: written', !longErr, longErr && longErr.message)
  const write = seen.find((s) => s.bin === keychain.OSASCRIPT_BIN && s.args[s.args.length - 1] === 'write')
  check('through osascript, the value on its stdin only', !!write && JSON.parse(write.input).value === Buffer.from(long).toString('base64') &&
    JSON.parse(write.input).service === 'Claude Code-credentials' && JSON.parse(write.input).account === 'me')
  check('the old value read first; the item not removed ahead of the script', seen.findIndex((s) => s.args[0] === 'find-generic-password' && s.args.includes('-w') &&
    s.args.includes('Claude Code-credentials')) < seen.indexOf(write) && !seen.some((s) => s.args[0] === 'delete-generic-password' && s.args.includes('Claude Code-credentials')))
  check('the script removes the old item through /usr/bin/security, then adds, and puts the old value back if the add fails',
    /NSTask\.launchedTaskWithLaunchPathArguments\('\/usr\/bin\/security', \$\(\['delete-generic-password'/.test(keychain._test.JXA) &&
    keychain._test.JXA.indexOf('delete-generic-password') < keychain._test.JXA.indexOf('st = add(value)') && keychain._test.JXA.includes('add(old)'))
  check('no argument of any program run holds the login', !onArgv(), JSON.stringify(seen.map((s) => s.args.map((a) => a.slice(0, 30)))))
  check('the script names /usr/bin/security as the one program that may read it', keychain._test.JXA.includes("'/usr/bin/security'") && keychain._test.JXA.includes('kSecAttrAccess'))
  seen.length = 0
  keychain.set('Claude Code-credentials', 'me', JSON.stringify({ claudeAiOauth: { refreshToken: 'FAKE-r-Y' } }))
  check('a short one goes through security\'s stdin only', seen.length === 1 && seen[0].args.length === 1 && seen[0].args[0] === '-i' && /-X "/.test(seen[0].input))
  keychain._test.setRunner(null)
  require('./fake-security').install()
  const cs = { platform: 'darwin', home: HOME, env: { USER: 'me' } }
  let csErr = null
  try { credstore.write(path.join(HOME, 'long-dir'), JSON.parse(long), cs) } catch (e) { csErr = e }
  check('a long login is written to the Keychain and read back (credstore)', !csErr && credstore.read(path.join(HOME, 'long-dir'), cs).claudeAiOauth.refreshToken === SECRET, csErr && csErr.message)

  console.log('\n-- RS1-3: a login whose renewal could not be written back is never renewed --')
  {
    const pockets = require('../lib/pockets.js')
    const fakeSec = require('./fake-security')
    const proot = path.join(HOME, 'renew-root')
    fs.mkdirSync(path.join(proot, 'pinning'), { recursive: true })
    const dir = logins.dirFor(proot, 'Big')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(proot, 'pinning', 'Big.json'), JSON.stringify({ email: 'big@example.test', accountUuid: 'uuid-big', expiresAt: now + 20 * DAY }))
    const big = { claudeAiOauth: { accessToken: 'FAKE-a-big', refreshToken: 'FAKE-r-big', expiresAt: now + 5 * 60000, scopes: ['user:inference'] },
      mcpOAuth: { srv: { accessToken: 'FAKE-mcp-' + 'm'.repeat(3000) } } }
    credstore.write(dir, big, cs)
    const sent = []
    const realRefresh = tracker._test.transport.refresh
    tracker._test.transport.refresh = async (rt) => { sent.push(rt); return { status: 200, body: JSON.stringify({ access_token: 'FAKE-a-big2', refresh_token: 'FAKE-r-big2', expires_in: 28800, scope: 'user:inference' }) } }
    keychain._test.setRunner((args, input, timeout, bin) => (bin === keychain.OSASCRIPT_BIN && args[args.length - 1] === 'probe'
      ? { status: 0, stdout: '{"ok":false}', stderr: '' } : fakeSec.run(args, input, timeout, bin)))
    let r1
    try { r1 = await pockets._test.renewInPlace(proot, 'Big', dir, { ...cs, margin: 15 * 60000 }) } finally { fakeSec.install() }
    check('skipped as too long, before any request', r1 && r1.skipped === 'too-long' && sent.length === 0, JSON.stringify(r1))
    check('the login there is untouched', credstore.read(dir, cs).claudeAiOauth.refreshToken === 'FAKE-r-big')
    const r2 = await pockets._test.renewInPlace(proot, 'Big', dir, { ...cs, margin: 15 * 60000 })
    check('where osascript can write it: renewed and written back', r2 && r2.renewed && sent.length === 1 && credstore.read(dir, cs).claudeAiOauth.refreshToken === 'FAKE-r-big2' &&
      !!credstore.read(dir, cs).mcpOAuth, JSON.stringify(r2))
    tracker._test.transport.refresh = realRefresh
  }

  console.log('\n-- RF-1: a long login that can\'t be written never leaves the Keychain without a login --')
  {
    const fakeSec = require('./fake-security')
    fakeSec.install()
    const dir = path.join(HOME, 'rf1-dir')
    const oldLogin = { claudeAiOauth: { accessToken: 'FAKE-a-old', refreshToken: 'FAKE-r-old', expiresAt: now + 3600000 }, mcpOAuth: { s: { accessToken: 'FAKE-mcp-' + 'o'.repeat(2500) } } }
    const newLogin = { claudeAiOauth: { accessToken: 'FAKE-a-new', refreshToken: 'FAKE-r-new', expiresAt: now + 3600000 }, mcpOAuth: { s: { accessToken: 'FAKE-mcp-' + 'n'.repeat(2500) } } }
    for (const [what, mode] of [['the add fails and the script can\'t put it back', 'add-norestore'], ['osascript is stopped after the removal', 'crash'], ['the add fails (the script puts it back)', 'add']]) {
      credstore.write(dir, oldLogin, cs)
      fakeSec.osaState.fail = mode
      let err = null
      try { credstore.write(dir, newLogin, cs) } catch (e) { err = e } finally { fakeSec.osaState.fail = null }
      const there = credstore.read(dir, cs)
      check(what + ': the write fails and the old login is still there', !!err && there && there.claudeAiOauth.refreshToken === 'FAKE-r-old', (err && err.message) + ' ' + JSON.stringify(there && there.claudeAiOauth))
    }
    const sroot = path.join(HOME, 'rf1-root')
    store.ensureRoot(sroot)
    const shome = path.join(HOME, 'rf1-home')
    fs.mkdirSync(path.join(shome, '.claude'), { recursive: true })
    const sopts = { platform: 'darwin', home: shome, env: { USER: 'me' } }
    fs.writeFileSync(path.join(shome, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'next@example.test', accountUuid: 'u-next', organizationUuid: 'o-next' } }))
    credstore.write(null, newLogin, sopts)
    profiles.capture(sroot, 'next', sopts)
    fs.writeFileSync(path.join(shome, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'old@example.test', accountUuid: 'u-old' } }))
    credstore.write(null, oldLogin, sopts)
    fakeSec.osaState.fail = 'add-norestore'
    let serr = null
    try { profiles.apply(sroot, 'next', sopts) } catch (e) { serr = e } finally { fakeSec.osaState.fail = null }
    const live = credstore.read(null, sopts)
    check('a switch whose long write fails leaves the previous live login in place', !!serr && live && live.claudeAiOauth.refreshToken === 'FAKE-r-old' &&
      JSON.parse(fs.readFileSync(path.join(shome, '.claude.json'), 'utf8')).oauthAccount.emailAddress === 'old@example.test', (serr && serr.message) + ' ' + JSON.stringify(live && live.claudeAiOauth))
    keychain._test.setRunner((args, input, timeout, bin) => (args[0] === 'find-generic-password' && args.includes(keychain._test.PROBE_SERVICE)
      ? { status: 44, stdout: '', stderr: 'The specified item could not be found in the keychain.' } : fakeSec.run(args, input, timeout, bin)))
    const cannot = keychain.canSet('Claude Code-credentials', 'me', JSON.stringify(newLogin))
    fakeSec.install()
    check('the long-write check says no when security can\'t read its throwaway item back', cannot === false)
    check('and leaves no throwaway item behind', !fakeSec.items.has(keychain._test.PROBE_SERVICE + '\0me'))
  }

  console.log('\n-- A6: a lost key is not replaced while archived or backed-up logins need it --')
  const extra = path.join(HOME, 'guard-root')
  const bare = path.join(HOME, 'guard-home')
  fs.mkdirSync(bare, { recursive: true })
  const counts = () => require('child_process').spawnSync(process.execPath, ['-e', 'process.stdout.write(String(require(process.argv[1]).sealedFilesExist([process.argv[2]])))',
    path.join(__dirname, '..', 'lib', 'secrets.js'), extra], { env: { ...process.env, HOME: bare, USERPROFILE: bare }, encoding: 'utf8', timeout: 20000 }).stdout
  for (const sub of ['archive', 'backups', 'pinning']) {
    fs.rmSync(extra, { recursive: true, force: true })
    fs.mkdirSync(path.join(extra, sub), { recursive: true })
    const file = sub === 'archive' ? 'logins-1.password.key' : sub === 'pinning' ? 'A.exchange.enc' : 'A-2026.enc'
    fs.writeFileSync(path.join(extra, sub, file), Buffer.concat([secrets.MAGIC, Buffer.from([1, 2, 3])]))
    check('a sealed file in ' + sub + '/ counts', counts() === 'true')
  }
  fs.rmSync(extra, { recursive: true, force: true })
  fs.mkdirSync(path.join(extra, 'archive'), { recursive: true })
  fs.writeFileSync(path.join(extra, 'archive', 'logins-1.password.dpapi'), Buffer.from('not ours'))
  check('a DPAPI password does not', counts() === 'false')

  console.log('\n-- A7: an imported account keeps its login\'s end date and plan --')
  wipe()
  const transfer = require('../lib/transfer.js')
  const a = { name: 'imp', payload: { credentials: { claudeAiOauth: { accessToken: 'FAKE-a-imp-123', refreshToken: 'FAKE-r-imp-123', expiresAt: now + 3600000,
    refreshTokenExpiresAt: now + 12 * DAY, subscriptionType: 'max' } }, identity: id('uuid-I', 'i@example.test', 'ImpOrg') }, meta: {} }
  const read = { accounts: [require('../lib/movefile.js').validateAccount(a, {}).account], invalid: [], exportedAt: new Date().toISOString() }
  const out = await transfer.importAccounts(ROOT, read, { waitMs: 1000 })
  const im = profiles.readMeta(ROOT, 'imp')
  check('imported', out.added.includes('imp'), JSON.stringify(out))
  check('with its end date, plan and organization', im.loginExpiresAt === now + 12 * DAY && im.plan === 'Max' && im.orgUuid === 'org-ImpOrg', JSON.stringify(im))

  console.log('\n-- S1b: a pinning login of the same email in another organization is another account --')
  wipe()
  setLive(cred('T', 20), id('uuid-T', 't@example.test', 'Home'))
  profiles.capture(ROOT, 'T')
  const signIn = (tag, org) => {
    const dir = fs.mkdtempSync(path.join(HOME, 'signin-'))
    credstore.write(dir, cred(tag, 25))
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify(id('uuid-T', 't@example.test', org)))
    return dir
  }
  const other = await logins.importPinning(ROOT, 'T', signIn('T-team', 'Team'), { waitMs: 1000 })
  check('refused as another account, nothing kept', !other.ok && other.reason === 'different-account' && !logins.readMeta(ROOT, 'T'), JSON.stringify(other))
  const same = await logins.importPinning(ROOT, 'T', signIn('T-home', 'Home'), { waitMs: 1000 })
  check('the same organization is taken, and its organization kept', same.ok && logins.readMeta(ROOT, 'T').orgUuid === 'org-Home', JSON.stringify(same))

  console.log('\n-- S1b: an account from a move file gets a name Windows programs can use --')
  wipe()
  const mv = require('../lib/movefile.js')
  const entry = (n, u) => mv.validateAccount({ name: n, payload: { credentials: cred('mv-' + u, 12), identity: id('uuid-' + u, u + '@example.test') }, meta: {} }, store).account
  const unsafe = (n) => n.endsWith('.') || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(n)
  const names = ['acme.', 'con', 'NUL.txt', 'com1', 'ok-name', 'x'.repeat(31) + '.']
  const readIt = { accounts: names.map((n, i) => entry(n, 'u' + i)), invalid: [], exportedAt: new Date().toISOString() }
  check('the file\'s names pass the old check (so they reach the import)', readIt.accounts.length === names.length)
  const imp = await transfer.importAccounts(ROOT, readIt, { waitMs: 1000 })
  const saved = profiles.list(ROOT).map((p) => p.name)
  check("every account is added", imp.added.length === names.length, JSON.stringify(imp))
  check('none under a name ending in "." or a device name', saved.every((n) => !unsafe(n) && store.validName(n)), JSON.stringify(saved))
  check('a safe name is kept as it is', saved.includes('ok-name'))
  check('the renames are reported, and the card keeps the old name as its label',
    imp.renamed.length === 5 && imp.renamed.every((r) => store.displayOf(ROOT, r.to).label === r.from), JSON.stringify(imp.renamed))
  check('"acme." becomes "acme", "con" becomes "con-account", "NUL.txt" "NUL-account.txt"',
    saved.includes('acme') && saved.includes('con-account') && saved.includes('NUL-account.txt'), JSON.stringify(saved))
  wipe()
  const r2 = await transfer.importAccounts(ROOT, { accounts: [entry('acme', 'p1'), entry('acme.', 'p2')], invalid: [], exportedAt: new Date().toISOString() }, { waitMs: 1000 })
  check('no two accounts share a name', r2.added.length === 2 && r2.added.includes('acme') && r2.added.includes('acme-2'), JSON.stringify(r2))
  wipe()
  const file5 = [entry('acme', 'p1'), entry('acme.', 'p2')]
  const planned = transfer.importNames(ROOT, file5)
  check('planned for the whole file: "acme." is to be "acme-2", as the import saves it', planned.get('acme') === 'acme' && planned.get('acme.') === 'acme-2', JSON.stringify([...planned]))
  const r5 = await transfer.importAccounts(ROOT, { accounts: file5, invalid: [], exportedAt: new Date().toISOString() }, { waitMs: 1000 })
  check('and the import saves under exactly those', r5.renamed.length === 1 && r5.renamed[0].from === 'acme.' && r5.renamed[0].to === planned.get('acme.'), JSON.stringify(r5))
  fs.renameSync(path.join(profiles.profilesDir(ROOT), 'acme.enc'), path.join(profiles.profilesDir(ROOT), 'acme..enc'))
  check('a name an account here has already is kept', profiles.exists(ROOT, 'acme.') && transfer.importName(ROOT, 'acme.', new Set()) === 'acme.')
  check('the plan for it is to replace that account\'s login, not add another', transfer.planFor(ROOT, entry('acme.', 'p1'), '2000-01-01T00:00:00Z').action !== 'add')

  console.log('\n-- looking at saved accounts again does not decrypt them again --')
  wipe()
  setLive(cred('N', 20), id(null, 'n@example.test'))
  profiles.capture(ROOT, 'N')
  setLive(cred('M', 20), id('uuid-M', 'm@example.test'))
  profiles.capture(ROOT, 'M')
  const realUnprotect = secrets.unprotect
  let decrypts = 0
  secrets.unprotect = function () { decrypts++; return realUnprotect.apply(this, arguments) }
  try {
    for (let i = 0; i < 5; i++) { profiles.duplicates(ROOT); profiles.savedWho(ROOT, 'N'); profiles.findSameAccount(ROOT, { email: 'n@example.test' }, null) }
    check('five rounds of duplicates, savedWho and findSameAccount decrypt the uuid-less record at most once', decrypts <= 1, decrypts + ' decrypts')
    check('and still know who it is', profiles.savedWho(ROOT, 'N').email === 'n@example.test' &&
      profiles.findSameAccount(ROOT, { email: 'n@example.test' }, null) === 'N')
    tracker.snapshot(ROOT)
    decrypts = 0
    for (let i = 0; i < 5; i++) tracker.snapshot(ROOT)
    check('five more usage tables decrypt no record again (none changed)', decrypts === 0, decrypts + ' decrypts')
    decrypts = 0
    setLive(cred('N2', 20), id('uuid-N', 'n@example.test'))
    profiles.capture(ROOT, 'N')
    decrypts = 0
    check('a record saved again is read again (its uuid is known now)', profiles.savedWho(ROOT, 'N').accountUuid === 'uuid-N')
  } finally { secrets.unprotect = realUnprotect }

  console.log('\n-- RS1-4: the one-off fill of an older sidecar takes the account\'s lock and keeps a renewal\'s end date --')
  {
    const locks = require('../lib/locks.js')
    wipe()
    setLive(cred('O', 20), id('uuid-O', 'o@example.test', 'One'))
    profiles.capture(ROOT, 'O')
    const strip = () => { const m = profiles.readMeta(ROOT, 'O'); delete m.orgUuid; profiles.writeMeta(ROOT, 'O', m) }
    strip()
    const release = locks.tryAcquire(ROOT, tracker.accountLock('O'), 60000)
    const w = profiles.savedWho(ROOT, 'O')
    check('while the account is locked: the ids are still told', w.accountUuid === 'uuid-O' && w.orgUuid === 'org-One', JSON.stringify(w))
    check('but the sidecar is not written', !('orgUuid' in profiles.readMeta(ROOT, 'O')))
    const m = profiles.readMeta(ROOT, 'O'); m.loginExpiresAt = 123456789; profiles.writeMeta(ROOT, 'O', m)
    release()
    profiles.savedWho(ROOT, 'O')
    const after = profiles.readMeta(ROOT, 'O')
    check('once free, the fill is written, keeping the renewal\'s end date', after.orgUuid === 'org-One' && after.loginExpiresAt === 123456789, JSON.stringify(after))
  }
}

main()
  .catch((e) => { failed++; console.log('  FAIL crashed: ' + (e && e.stack)) })
  .finally(() => {
    fs.rmSync(HOME, { recursive: true, force: true })
    console.log('\n' + passed + ' passed, ' + failed + ' failed')
    assert.strictEqual(failed, 0, 'identity tests failed')
  })
