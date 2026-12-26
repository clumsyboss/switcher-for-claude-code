require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'signins-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS']) delete process.env[k]
if (path.resolve(os.homedir()) !== path.resolve(HOME)) { console.error('home is not the temp folder; stopping'); process.exit(1) }

const pockets = require('../lib/pockets')
const profiles = require('../lib/profiles')
const credstore = require('../lib/credstore')
const logins = require('../lib/logins')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
async function step(what, fn) {
  try { const r = await fn(); check(what, r === true, r === true ? '' : String(r)) } catch (e) { check(what, false, 'threw: ' + ((e && e.message) || e)) }
}
const place = require('./login-place')
const HOUR = 3600e3
const DAY = 24 * HOUR
const WIN = { platform: 'win32', env: {} }
const MAC = { platform: 'darwin', env: {} }
let n = 0
let ends = 0
function freshRoot() { const r = path.join(HOME, 'root' + (++n)); fs.mkdirSync(path.join(r, 'pinning', '.inuse'), { recursive: true }); return r }
function login(at, rt, ms, end) {
  const o = { accessToken: at, refreshToken: rt, expiresAt: Date.now() + (ms || 8 * HOUR), scopes: ['user:inference'], subscriptionType: 'max' }
  o.refreshTokenExpiresAt = end || Date.now() + 30 * DAY - (++ends) * 3 * HOUR
  return { claudeAiOauth: o }
}
const pass = (at, ms) => ({ claudeAiOauth: { accessToken: at, expiresAt: Date.now() + (ms || 6 * HOUR) } })
const acct = (name) => ({ emailAddress: name + '@example.com', accountUuid: 'u-' + name, organizationUuid: 'o-' + name })
function saveMain(root, name, creds) {
  const dir = path.join(root, 'profiles')
  fs.mkdirSync(dir, { recursive: true })
  const identity = { oauthAccount: acct(name) }
  fs.writeFileSync(path.join(dir, name + '.enc'), require('../lib/secrets').protect(Buffer.from(JSON.stringify({ credentials: creds, identity, capturedAt: new Date().toISOString() }))))
  fs.writeFileSync(path.join(dir, name + '.meta.json'), JSON.stringify({ email: name + '@example.com', accountUuid: 'u-' + name, orgUuid: 'o-' + name, capturedAt: new Date().toISOString(), loginExpiresAt: profiles.loginExpiresAt(creds) }))
}
const claudeJson = () => path.join(HOME, '.claude.json')
function line(oa, atMs) {
  fs.writeFileSync(claudeJson(), JSON.stringify({ numStartups: 3, oauthAccount: oa }))
  if (atMs) { const t = new Date(atMs); fs.utimesSync(claudeJson(), t, t) }
}
function setTime(file, ms) { const t = new Date(ms); fs.utimesSync(file, t, t) }
function pocket(root, id, account, creds, extra, so) {
  const pk = path.join(root, 'pinning', '.pockets', String(id))
  fs.mkdirSync(pk, { recursive: true })
  credstore.write(pk, creds, so || WIN)
  fs.writeFileSync(path.join(root, 'pinning', '.pockets', id + '.json'), JSON.stringify({ v: 1, account, at: Date.now(), pid: Number(id), ...(extra || {}) }))
  fs.writeFileSync(path.join(root, 'pinning', '.inuse', id + '.json'), JSON.stringify({ v: 1, name: account, pid: Number(id), sessionId: 'chat-' + id, startedAt: Date.now() - HOUR, pocket: pk }))
  return pk
}
const alive = (...dead) => (pid) => !dead.includes(pid)
const tryRescue = async (...a) => { try { return await pockets.rescue(...a) } catch { return null } }
const signins = (root) => { try { return pockets.signIns(root) } catch { return [] } }
const keptLogin = (root, so) => { const s = signins(root); return s.length ? credstore.read(s[0].dir, so || {}) : null }
const held = (pk, so) => { try { return credstore.read(pk, so || WIN).claudeAiOauth } catch { return null } }
function noTokenBeside(root, rt) {
  const base = path.join(root, 'pinning', '.signins')
  const bad = []
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f !== '.credentials.json' && fs.readFileSync(p, 'utf8').includes(rt)) bad.push(p) } }
  try { walk(base) } catch {  }
  return bad
}

async function main() {
  console.log('-- a full login in a pocket is copied out, read back equal, and the pocket keeps only its pass --')
  {
    const r = freshRoot()
    const L = login('at-L', 'rt-L')
    const pk = pocket(r, 4301, 'A', { ...L, mcpOAuth: { srv: { accessToken: 'mcp-at' } } })
    const logs = []
    await step('rescue copies the login into a sign-in folder of the Switcher\'s own', async () => {
      const got = await pockets.rescue(r, '4301', { ...WIN, pidAlive: alive(), log: (m) => logs.push(m) })
      return !!got && fs.existsSync(got.dir) && path.dirname(got.dir) === path.join(r, 'pinning', '.signins') || JSON.stringify(got)
    })
    const k = keptLogin(r)
    check('the copy reads back equal to the login', !!k && JSON.stringify(k.claudeAiOauth) === JSON.stringify(L.claudeAiOauth), JSON.stringify(k))
    check('only the login goes: the chat\'s other sections (an MCP sign-in) stay in its pocket', !!k && !k.mcpOAuth && !!credstore.read(pk, WIN).mcpOAuth)
    const h = held(pk)
    check('the pocket keeps that same login\'s pass, without its refresh token', !!h && h.accessToken === 'at-L' && !('refreshToken' in h) && !('refreshTokenExpiresAt' in h), JSON.stringify(h))
    check('no refresh token beside the login, nor in the log', noTokenBeside(r, 'rt-L').length === 0 && !logs.join(' ').includes('rt-L'), noTokenBeside(r, 'rt-L').join(','))
    await step('a pocket holding a pass only: nothing to rescue', async () => (await pockets.rescue(r, '4301', WIN)) === null && signins(r).length === 1)
  }

  console.log('-- refill, move, followLive and the cleanup of ended chats never drop it --')
  {
    const r = freshRoot()
    const pk = pocket(r, 4311, 'A', login('at-L1', 'rt-L1'))
    const f = await pockets.refill(r, 'A', { ...WIN, active: null, pidAlive: alive(), pass: pass('at-A') })
    check('refill: the pocket gets its account\'s pass, and says so', held(pk).accessToken === 'at-A' && !('refreshToken' in held(pk)) && f.fullLogin.includes('4311'), JSON.stringify(f))
    check('refill: the login is kept', (keptLogin(r) || {}).claudeAiOauth && keptLogin(r).claudeAiOauth.refreshToken === 'rt-L1')
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4312, 'A', login('at-L2', 'rt-L2'))
    pockets.writePass(r, 'B', { active: null, pass: pass('at-B') })
    const m = await pockets.move(r, ['4312'], 'B', { ...WIN, active: null, pidAlive: alive(), lock: async () => () => {} })
    check('move: the pocket goes to the other account', m.ok === true && held(pk).accessToken === 'at-B', JSON.stringify(m))
    check('move: the login is kept', (keptLogin(r) || {}).claudeAiOauth && keptLogin(r).claudeAiOauth.refreshToken === 'rt-L2')
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4313, 'A', login('at-L3', 'rt-L3'), { follow: true })
    pockets.writePass(r, 'B', { active: null, pass: pass('at-B') })
    const fl = await pockets.followLive(r, { ...WIN, active: 'B', pidAlive: alive(), lock: async () => () => {} })
    check('followLive: the chat that isn\'t pinned moves to the live account', fl.moved.includes('4313') && held(pk).accessToken === 'at-B', JSON.stringify(fl))
    check('followLive: the login is kept', (keptLogin(r) || {}).claudeAiOauth && keptLogin(r).claudeAiOauth.refreshToken === 'rt-L3')
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4314, 'A', login('at-L4', 'rt-L4'))
    pockets.list(r, { ...WIN, pidAlive: alive(4314) })
    check('an ended chat\'s pocket is removed', !fs.existsSync(pk))
    check('and its login is kept', (keptLogin(r) || {}).claudeAiOauth && keptLogin(r).claudeAiOauth.refreshToken === 'rt-L4')
  }
  {
    const r = freshRoot()
    const pk = pocket(r, '4294967301', 'A', login('at-L5', 'rt-L5'))
    await step('a terminal\'s pocket: copied out before terminals.removePocket', async () => pockets.rescueBeforeRemove(r, '4294967301', WIN) === true)
    require('../lib/terminals').removePocket(r, '4294967301')
    check('the terminal\'s pocket is gone and its login is kept', !fs.existsSync(pk) && (keptLogin(r) || {}).claudeAiOauth && keptLogin(r).claudeAiOauth.refreshToken === 'rt-L5')
  }
  {
    const r = freshRoot()
    pocket(r, 4316, 'A', login('at-L6', 'rt-L6'))
    pockets.writePass(r, 'A', { active: null, pass: pass('at-A') })
    const made = await pockets.create(r, '4316', 'A', { ...WIN, active: null })
    check('a new pocket made where an old one held a login: the old login is kept first', !!made && held(made).accessToken === 'at-A' && (keptLogin(r) || {}).claudeAiOauth && keptLogin(r).claudeAiOauth.refreshToken === 'rt-L6')
  }

  console.log('-- a rescue that can\'t be made leaves the pocket as it is --')
  {
    const r = freshRoot()
    const pk = pocket(r, 4321, 'A', login('at-L', 'rt-L'))
    fs.writeFileSync(path.join(r, 'pinning', '.signins'), 'not a folder')
    let code = null
    try { await pockets.rescue(r, '4321', WIN) } catch (e) { code = e.code }
    check('rescue says it couldn\'t', code === 'RESCUE', String(code))
    check('the pocket still holds the full login', held(pk).refreshToken === 'rt-L')
    const f = await pockets.refill(r, 'A', { ...WIN, active: null, pidAlive: alive(), pass: pass('at-A') })
    check('refill leaves it too, and counts it as not filled', held(pk).refreshToken === 'rt-L' && f.failed.includes('4321') && !f.filled.includes('4321'), JSON.stringify(f))
    pockets.writePass(r, 'B', { active: null, pass: pass('at-B') })
    const m = await pockets.move(r, ['4321'], 'B', { ...WIN, active: null, pidAlive: alive(), lock: async () => () => {} })
    check('a move leaves it too', m.ok === false && held(pk).refreshToken === 'rt-L', JSON.stringify(m))
    pockets.list(r, { ...WIN, pidAlive: alive(4321) })
    check('an ended chat\'s pocket whose login can\'t be copied out stays', fs.existsSync(pk) && held(pk).refreshToken === 'rt-L')
    fs.rmSync(path.join(r, 'pinning', '.signins'), { force: true })
    if (fs.existsSync(pk)) fs.mkdirSync(path.join(pk, '.oauth_refresh.lock'))
    code = null
    try { await pockets.rescue(r, '4321', WIN) } catch (e) { code = e.code }
    check('while Claude Code renews it there, it is left for later', code === 'LOCKED' && held(pk).refreshToken === 'rt-L', String(code))
    fs.rmSync(path.join(pk, '.oauth_refresh.lock'), { recursive: true, force: true })
    pockets.list(r, { ...WIN, pidAlive: alive(4321) })
    check('once it can be, the pocket goes and its login is kept', !fs.existsSync(pk) && (keptLogin(r) || {}).claudeAiOauth && keptLogin(r).claudeAiOauth.refreshToken === 'rt-L')
  }

  console.log('-- a pocket that can\'t be read is never written over --')
  {
    const r = freshRoot()
    const pk = pocket(r, 4325, 'A', login('at-L', 'rt-L'))
    const realRead = credstore.read
    credstore.read = (dir, so) => { if (dir && path.resolve(String(dir)) === path.resolve(pk)) throw new Error('the Keychain is busy'); return realRead(dir, so) }
    let f = null
    try { f = await pockets.refill(r, 'A', { ...WIN, active: null, pidAlive: alive(), pass: pass('at-A') }) } finally { credstore.read = realRead }
    check('a pocket whose read fails (a busy Keychain) is not written over: counted as not filled', held(pk).refreshToken === 'rt-L' &&
      !!f && f.failed.includes('4325') && !f.filled.includes('4325'), JSON.stringify(f))
    const half = '{"claudeAiOauth":{"accessToken":"at-L","refreshTo'
    fs.writeFileSync(path.join(pk, '.credentials.json'), half)
    const f2 = await pockets.refill(r, 'A', { ...WIN, active: null, pidAlive: alive(), pass: pass('at-A') })
    check('a login file that doesn\'t read whole is not written over either', fs.readFileSync(path.join(pk, '.credentials.json'), 'utf8') === half &&
      f2.failed.includes('4325'), JSON.stringify(f2))
    fs.writeFileSync(path.join(pk, '.credentials.json'), '')
    const f3 = await pockets.refill(r, 'A', { ...WIN, active: null, pidAlive: alive(), pass: pass('at-A') })
    check('an empty login file is filled as before', f3.filled.includes('4325') && held(pk).accessToken === 'at-A', JSON.stringify(f3))
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4326, 'A', pass('at-A'), null, MAC)
    fs.writeFileSync(path.join(pk, '.credentials.json'), '{}')
    const was = Object.getOwnPropertyDescriptor(process, 'platform')
    let ok = null
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try { ok = pockets.removePocket(r, '4326') } catch (e) { ok = 'threw: ' + e.message } finally { Object.defineProperty(process, 'platform', was) }
    check('mac: removePocket without opts removes the pocket and its Keychain item', ok === true && !fs.existsSync(pk) && !credstore.exists(pk, MAC), String(ok))
  }

  console.log('-- who signed in --')
  const whoOf = (r) => { const s = signins(r)[0]; return s ? { how: s.note.how || null, owner: s.note.owner || null, email: s.oauthAccount && s.oauthAccount.emailAddress } : null }
  {
    const r = freshRoot()
    const C = login('at-C', 'rt-C')
    saveMain(r, 'carol', C)
    pocket(r, 4331, 'A', C)
    await tryRescue(r, '4331', WIN)
    const w = whoOf(r)
    check('by the saved login it is (loginOwner)', !!w && w.how === 'owner' && w.owner === 'carol' && w.email === 'carol@example.com', JSON.stringify(w))
  }
  {
    const r = freshRoot()
    const end = Date.now() + 30 * DAY
    saveMain(r, 'dora', login('at-D', 'rt-D', 8 * HOUR, end))
    const N = login('at-NEW', 'rt-NEW', 8 * HOUR, end)
    const pk = pocket(r, 4330, 'A', N)
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('old'), t - 60000)
    await tryRescue(r, '4330', WIN)
    const w = whoOf(r)
    check('a sign-in whose end date is a saved login\'s, but not its refresh token: not taken for that account', !!w && w.how !== 'owner' && w.owner === null, JSON.stringify(w))
    check('loginOwner still knows it by its end date elsewhere, and not with byToken', profiles.loginOwner(r, N, null) === 'dora' && profiles.loginOwner(r, N, null, { byToken: true }) === null)
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4332, 'A', login('at-L', 'rt-L'))
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('yara'), t + 1000)
    await tryRescue(r, '4332', WIN)
    const w = whoOf(r)
    check('by the line Claude Code wrote just after the login', !!w && w.how === 'line' && w.email === 'yara@example.com', JSON.stringify(w))
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4333, 'A', login('at-L', 'rt-L'))
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('old'), t - 60000)
    await tryRescue(r, '4333', WIN)
    const w = whoOf(r)
    check('a line written before the login changed names nobody: not known', !!w && w.how === null && !w.email, JSON.stringify(w))
    await step('a kept sign-in is listed as not known yet', async () => pockets.signIns(r).length === 1 && pockets.signIns(r)[0].oauthAccount === null)
  }
  {
    const r = freshRoot()
    saveMain(r, 'zoe', login('at-Z', 'rt-Z'))
    const pk = pocket(r, 4334, 'A', login('at-L', 'rt-L'))
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    fs.writeFileSync(path.join(r, 'pinning', '.inuse', '4399.json'), JSON.stringify({ v: 1, name: 'zoe', pid: 4399, sessionId: 'chat-z', startedAt: t + 500 }))
    line(acct('zoe'), t + 1000)
    await tryRescue(r, '4334', { ...WIN, pidAlive: alive() })
    const w = whoOf(r)
    check('a line naming a saved account a chat of which started since is not believed', !!w && w.how === null, JSON.stringify(w))
  }
  {
    const r = freshRoot()
    const A = login('at-A', 'rt-A')
    saveMain(r, 'A', A)
    credstore.write(null, A)
    place.setChangedAt(null, Date.now() - 10 * 60e3)
    const pk = pocket(r, 4335, 'A', login('at-L', 'rt-L'))
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('yara'), t + 1000)
    const pb = profiles.putBackIdentity(r)
    const now = JSON.parse(fs.readFileSync(claudeJson(), 'utf8')).oauthAccount
    check('putBackIdentity puts the live account back', !!pb && pb.name === 'A' && now.accountUuid === 'u-A', JSON.stringify(pb))
    await tryRescue(r, '4335', WIN)
    const w = whoOf(r)
    check('by the line putBackIdentity replaced, remembered: not the line it wrote', !!w && w.how === 'line' && w.email === 'yara@example.com', JSON.stringify(w))
    check('and the line it wrote is never taken for who signed in', w && w.email !== 'A@example.com')
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4336, 'A', login('at-L', 'rt-L'))
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('wade'), t + 2000)
    let found = []
    try { found = pockets.lookForSignIns(r, { ...WIN, pidAlive: alive() }) } catch { found = null }
    check('the look finds the pocket that holds a full login', Array.isArray(found) && found.includes('4336'), JSON.stringify(found))
    line(acct('someone-else'), Date.now())
    await tryRescue(r, '4336', WIN)
    const w = whoOf(r)
    check('the line it kept names who signed in, though the line changed since', !!w && w.email === 'wade@example.com', JSON.stringify(w))
    let again = null
    try { again = pockets.lookForSignIns(r, { ...WIN, pidAlive: alive() }) } catch { again = null }
    check('a pocket with a pass only is not found again', Array.isArray(again) && again.length === 0, JSON.stringify(again))
  }
  {
    const r = freshRoot()
    pocket(r, 4338, 'A', login('at-L', 'rt-L'))
    const look = () => { try { return pockets.lookForSignIns(r, { ...WIN, pidAlive: alive() }) } catch { return null } }
    const first = look()
    const second = look()
    check('a full login not copied out yet is found again at the next look', Array.isArray(first) && first.includes('4338') && Array.isArray(second) && second.includes('4338'), JSON.stringify([first, second]))
    await tryRescue(r, '4338', WIN)
    const third = look()
    const fourth = look()
    check('once copied out (a pass there), it is not found again', Array.isArray(third) && !third.includes('4338') && Array.isArray(fourth) && fourth.length === 0, JSON.stringify([third, fourth]))
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4337, 'A', login('at-L', 'rt-L'))
    const t = Date.now() - 5000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('old'), t - 60000)
    await tryRescue(r, '4337', WIN)
    line(acct('vera'), t + 3000)
    let got = null
    try { got = pockets.identifySignIn(r, signins(r)[0].key, WIN) } catch { got = null }
    check('looked at again, the line written since names who signed in', !!got && got.oauthAccount.emailAddress === 'vera@example.com' && whoOf(r).email === 'vera@example.com', JSON.stringify(got))
  }

  console.log('-- taken as "Sign in again" takes a sign-in --')
  {
    const r = freshRoot()
    saveMain(r, 'A', login('at-A0', 'rt-A0'))
    const pk = pocket(r, 4341, 'B', login('at-NEW', 'rt-NEW'))
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('A'), t + 1000)
    await tryRescue(r, '4341', WIN)
    const s = signins(r)[0]
    const found = s && profiles.findSameAccount(r, { accountUuid: s.oauthAccount.accountUuid, email: s.oauthAccount.emailAddress, orgUuid: s.oauthAccount.organizationUuid }, null)
    check('a saved account is found by who signed in', found === 'A', String(found))
    const a = s ? await logins.adoptNewLogin(r, 'A', s.dir, { mode: 'main-only', lock: async () => () => {} }) : null
    const saved = profiles.readPayload(r, 'A').credentials.claudeAiOauth
    check('its new login is saved as its main login', !!a && a.ok && saved.refreshToken === 'rt-NEW', JSON.stringify(a))
    await step('the sign-in folder goes once taken', async () => pockets.dropSignIn(r, s.key) === true && signins(r).length === 0 && !fs.existsSync(s.dir))
  }
  {
    const r = freshRoot()
    const pk = pocket(r, 4342, 'A', login('at-NEW2', 'rt-NEW2'))
    const t = Date.now() - 20000
    setTime(path.join(pk, '.credentials.json'), t)
    line(acct('nina'), t + 1000)
    await tryRescue(r, '4342', WIN)
    const s = signins(r)[0]
    const known = s && profiles.findSameAccount(r, { accountUuid: 'u-nina', email: 'nina@example.com', orgUuid: 'o-nina' }, null)
    check('someone not saved yet: no saved account', !!s && known === null)
    let ok = false
    try { profiles.importFromDir(r, 'nina', s.dir, { move: true, confirmedEmail: 'nina@example.com' }); ok = true } catch (e) { ok = e.message }
    check('added as its own account, the login moved out of the folder', ok === true && profiles.readPayload(r, 'nina').credentials.claudeAiOauth.refreshToken === 'rt-NEW2' && !credstore.exists(s.dir), String(ok))
  }
  {
    const r = freshRoot()
    saveMain(r, 'A', login('at-A', 'rt-A'))
    pocket(r, 4343, 'A', login('at-A', 'rt-A'))
    await tryRescue(r, '4343', WIN)
    const s = signins(r)[0]
    await step('a copy of the login a saved account already holds is "held" (nothing to take)', async () => s.note.owner === 'A' && pockets.signInHeld(r, s.key, 'A') === true)
  }
  {
    const r = freshRoot()
    pocket(r, 4344, 'A', login('at-L', 'rt-L', 8 * HOUR, Date.now() + DAY))
    await tryRescue(r, '4344', WIN)
    await step('not known: the folder is kept with the login safe in it', async () => pockets.signIns(r).length === 1 && credstore.read(pockets.signIns(r)[0].dir, {}).claudeAiOauth.refreshToken === 'rt-L')
    const s = signins(r)[0]
    if (s) { const note = path.join(r, 'pinning', '.signins', s.key + '.json'); const j = JSON.parse(fs.readFileSync(note, 'utf8')); j.end = Date.now() - 1000; fs.writeFileSync(note, JSON.stringify(j)) }
    await step('one whose login has ended is removed', async () => pockets.signIns(r).length === 0 && !!s && !fs.existsSync(s.dir))
  }

  console.log('-- macOS: the pocket\'s login and the copy are Keychain items --')
  {
    const r = freshRoot()
    const pk = pocket(r, 4351, 'A', login('at-M', 'rt-M'), null, MAC)
    fs.writeFileSync(path.join(pk, '.credentials.json'), '{}')
    let found = null
    try { found = pockets.lookForSignIns(r, { ...MAC, pidAlive: alive() }) } catch { found = null }
    check('mac: the look finds it by its Keychain item\'s date', Array.isArray(found) && found.includes('4351'), JSON.stringify(found))
    const f = await pockets.refill(r, 'A', { ...MAC, active: null, pidAlive: alive(), pass: pass('at-A') })
    const s = signins(r)[0]
    const copy = s ? credstore.read(s.dir, { platform: 'darwin' }) : null
    check('mac: the copy is in the sign-in folder\'s own Keychain item', !!copy && copy.claudeAiOauth.refreshToken === 'rt-M' && !fs.existsSync(path.join(s.dir, '.credentials.json')) &&
      credstore.service(s.dir, { platform: 'darwin' }) !== credstore.service(pk, MAC), JSON.stringify(f))
    const h = credstore.read(pk, MAC).claudeAiOauth
    check('mac: the pocket\'s item holds the account\'s pass only', h.accessToken === 'at-A' && !('refreshToken' in h))
    await step('mac: dropping the sign-in removes its Keychain item', async () => pockets.dropSignIn(r, s.key, { platform: 'darwin' }) && !credstore.exists(s.dir, { platform: 'darwin' }))
    const pk2 = pocket(r, 4352, 'A', login('at-M2', 'rt-M2'), null, MAC)
    pockets.list(r, { ...MAC, pidAlive: alive(4352) })
    const s2 = signins(r)[0]
    check('mac: an ended chat\'s pocket goes, its item too, and its login is kept', !fs.existsSync(pk2) && !credstore.exists(pk2, MAC) && !!s2 &&
      credstore.read(s2.dir, { platform: 'darwin' }).claudeAiOauth.refreshToken === 'rt-M2')
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
