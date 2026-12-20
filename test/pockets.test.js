require('./fake-security')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'switcher-pockets-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS']) delete process.env[k]

const pockets = require('../lib/pockets')
const profiles = require('../lib/profiles')
const credstore = require('../lib/credstore')
const logins = require('../lib/logins')
const chatpins = require('../lib/chatpins')
const tracker = require('../lib/tracker')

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
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
const hasRt = (f) => { try { return /refreshToken/.test(fs.readFileSync(f, 'utf8')) } catch { return false } }
function saveMain(root, name, creds, email) {
  const dir = path.join(root, 'profiles')
  fs.mkdirSync(dir, { recursive: true })
  const identity = { oauthAccount: { emailAddress: email, accountUuid: 'u-' + name } }
  fs.writeFileSync(path.join(dir, name + '.enc'), require('../lib/secrets').protect(Buffer.from(JSON.stringify({ credentials: creds, identity, capturedAt: new Date().toISOString() }))))
  fs.writeFileSync(path.join(dir, name + '.meta.json'), JSON.stringify({ email, accountUuid: 'u-' + name, capturedAt: new Date().toISOString(), loginExpiresAt: profiles.loginExpiresAt(creds) }))
}
function note(root, pid, name, pocket, sessionId) {
  const dir = path.join(root, 'pinning', '.inuse')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, pid + '.json'), JSON.stringify({ v: 1, name, pid, sessionId: sessionId || null, cwd: HOME, startedAt: Date.now(), pocket }))
}

async function main() {
  const LIVE = [process.pid, process.ppid]
  const alive = (pid) => LIVE.includes(pid)
  const o = { pidAlive: alive, active: null }

  console.log('-- passes --')
  {
    const full = { ...login('at-1', 'rt-1'), mcpOAuth: { x: 1 } }
    full.claudeAiOauth.refreshTokenExpiresAt = Date.now() + 30 * DAY
    const p = pockets.passOf(full)
    check('a pass is the login without its refresh token', p && p.accessToken === 'at-1' && !('refreshToken' in p) && !('refreshTokenExpiresAt' in p) &&
      p.subscriptionType === 'max' && p.rateLimitTier === 't' && full.claudeAiOauth.refreshToken === 'rt-1')
    check('no access token: no pass', pockets.passOf({ claudeAiOauth: { refreshToken: 'x' } }) === null && pockets.passOf(null) === null)

    const root = freshRoot()
    const END_W = Date.now() + 25 * DAY
    saveMain(root, 'Work', login('at-W', 'rt-W', 0, END_W), 'w@example.com')
    const got = pockets.writePass(root, 'Work', o)
    const file = pockets.passFile(root, 'Work')
    check('a saved main login gives the cache its pass, with no refresh token in the file', got && got.accessToken === 'at-W' &&
      readJson(file).claudeAiOauth.accessToken === 'at-W' && !hasRt(file))
    fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true })
    credstore.write(null, login('at-L', 'rt-L', 0, END_W))
    check('the active account\'s pass comes from the live login', pockets.passFor(root, 'Work', { ...o, active: 'Work' }).accessToken === 'at-L')
    fs.mkdirSync(path.join(root, 'pinning', 'Home'), { recursive: true })
    credstore.write(path.join(root, 'pinning', 'Home'), login('at-H', 'rt-H'))
    fs.writeFileSync(path.join(root, 'pinning', 'Home.json'), JSON.stringify({ v: 1, expiresAt: Date.now() + 20 * DAY }))
    check('an account with only a pinning login: its pass', pockets.passFor(root, 'Home', o).accessToken === 'at-H')
    check('no login at all: no pass', pockets.passFor(root, 'Nobody', o) === null && pockets.writePass(root, 'Nobody', o) === null)
    pockets.writePass(root, 'Work', { ...o, pass: { accessToken: 'at-later', expiresAt: Date.now() + 9 * HOUR } })
    pockets.writePass(root, 'Work', { ...o, pass: { accessToken: 'at-sooner', expiresAt: Date.now() + 2 * HOUR } })
    check('a pass ending sooner never replaces one ending later', pockets.cachedPass(root, 'Work').accessToken === 'at-later')
    pockets.writePass(root, 'Work', { ...o, pass: { accessToken: 'at-x', refreshToken: 'rt-x', expiresAt: Date.now() + 10 * HOUR } })
    check('a login handed in as a pass still goes in without its refresh token', pockets.cachedPass(root, 'Work').accessToken === 'at-x' && !hasRt(file))

    console.log('-- pins.tsv --')
    chatpins.set(root, '11111111-aaaa', 'Work', 't')
    chatpins.set(root, '22222222-bbbb', 'Gone', 't')
    chatpins.writeWrapperFile(root, [], () => null)
    const lines = fs.readFileSync(chatpins.wrapperFile(root), 'utf8').trim().split('\n')
    check('a pass line per account with a pass, and pins for accounts with only a pass', lines.length === 2 &&
      lines[0] === ['pass', 'Work', String(Math.floor(pockets.cachedPass(root, 'Work').expiresAt)), file].join('\t') && lines[1] === 'chat\t11111111-aaaa\tWork', lines.join(' | '))
  }

  console.log('-- pockets: made, moved, listed --')
  {
    const root = freshRoot()
    saveMain(root, 'Work', login('at-W', 'rt-W'), 'w@example.com')
    saveMain(root, 'Home', login('at-H', 'rt-H'), 'h@example.com')
    const pid = process.pid
    const pocket = await pockets.create(root, pid, 'Work', o)
    const cred = path.join(pocket || 'x', '.credentials.json')
    check('create: a pocket under pinning/.pockets with the account\'s pass and a record', pocket === pockets.pocketPath(root, pid) &&
      readJson(cred).claudeAiOauth.accessToken === 'at-W' && readJson(pockets.recordFile(root, pid)).account === 'Work')
    check('no refresh token in the pocket', !hasRt(cred))
    check('no pass lasting 15 minutes: no pocket', await pockets.create(root, process.ppid, 'Nobody', o) === null)
    note(root, pid, 'Work', pocket, 'chat-1')
    const j = readJson(cred); j.mcpOAuth = { srv: { accessToken: 'mcp' } }; fs.writeFileSync(cred, JSON.stringify(j))
    const ls = pockets.list(root, o)
    check('list: the chat\'s pocket and its account', ls.length === 1 && ls[0].id === String(pid) && ls[0].account === 'Work' && ls[0].sessionId === 'chat-1' && ls[0].terminal === false)
    check('forChat finds it', pockets.forChat(root, 'chat-1', o).length === 1 && pockets.forChat(root, 'other', o).length === 0)
    check('listInUse counts it on the pocket\'s account, with its pocket', (() => { const u = logins.listInUse(root, 'Work', o); return u.length === 1 && u[0].pocket === pocket })())
    const r = await pockets.move(root, [String(pid)], 'Home', o)
    const after = readJson(cred)
    check('move: the other account\'s pass is in the pocket and its record', r.ok && r.moved[0] === String(pid) && r.from[0] === 'Work' &&
      after.claudeAiOauth.accessToken === 'at-H' && readJson(pockets.recordFile(root, pid)).account === 'Home', JSON.stringify(r))
    check('move: every other section Claude Code wrote is kept', after.mcpOAuth && after.mcpOAuth.srv.accessToken === 'mcp')
    check('move: still no refresh token', !hasRt(cred))
    check('listInUse follows the move', logins.listInUse(root, 'Home', o).length === 1 && logins.listInUse(root, 'Work', o).length === 0)
    check('a move to the account it is on: same', (await pockets.move(root, [String(pid)], 'Home', o)).reason === 'same')
    check('a move of a pocket that does not exist: no-pocket', (await pockets.move(root, ['12345'], 'Work', o)).reason === 'no-pocket')
    check('a move to an account with no pass lasting 15 minutes: not-ready', (await pockets.move(root, [String(pid)], 'Nobody', o)).reason === 'not-ready')
    saveMain(root, 'Soon', login('at-S', 'rt-S', 10 * 60e3), 's@example.com')
    check('a pass ending within 15 minutes: not-ready', (await pockets.move(root, [String(pid)], 'Soon', o)).reason === 'not-ready')
    fs.mkdirSync(path.join(pocket, '.storage-write.lock'))
    const locked = await pockets.move(root, [String(pid)], 'Work', { ...o, waitMs: 200 })
    check('the pocket\'s write lock is held by Claude Code: locked, nothing written', locked.reason === 'locked' && readJson(cred).claudeAiOauth.accessToken === 'at-H' &&
      readJson(pockets.recordFile(root, pid)).account === 'Home', JSON.stringify(locked))
    fs.rmdirSync(path.join(pocket, '.storage-write.lock'))

    console.log('-- removal stays inside .pockets --')
    const outside = path.join(HOME, 'outside-' + n)
    fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep')
    const dir = pockets.pocketsDir(root)
    fs.symlinkSync(outside, path.join(dir, '99999901'), process.platform === 'win32' ? 'junction' : 'dir')
    fs.mkdirSync(path.join(dir, '99999902')); fs.writeFileSync(path.join(dir, '99999902', '.credentials.json'), '{}')
    fs.writeFileSync(path.join(dir, '99999902.json'), JSON.stringify({ v: 1, account: 'Work', at: 1 }))
    fs.mkdirSync(path.join(dir, 'notapocket')); fs.writeFileSync(path.join(dir, 'notapocket', 'x'), 'x')
    fs.mkdirSync(path.join(dir, '99999903')); fs.writeFileSync(path.join(dir, '99999903.json'), JSON.stringify({ v: 1, account: 'Work', at: 1, pid: process.ppid }))
    pockets.list(root, o)
    check('an ended chat\'s pocket and record are removed', !fs.existsSync(path.join(dir, '99999902')) && !fs.existsSync(path.join(dir, '99999902.json')))
    check('a link in .pockets is removed as a link: what it points at is untouched', !fs.existsSync(path.join(dir, '99999901')) && fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8') === 'keep')
    check('anything not named by digits is left alone', fs.existsSync(path.join(dir, 'notapocket', 'x')))
    check('a pocket whose record names a live process is kept', fs.existsSync(path.join(dir, '99999903')))
    check('the live chat\'s pocket is kept', fs.existsSync(pocket))
    check('removePocket refuses a name that is not digits', pockets.removePocket(root, '..') === false && pockets.removePocket(root, 'notapocket') === false &&
      fs.existsSync(path.join(dir, 'notapocket')) && fs.existsSync(path.join(root, 'pinning')))
  }

  console.log('-- macOS: the pocket\'s own Keychain item --')
  {
    const root = freshRoot()
    const pocket = pockets.pocketPath(root, 4242)
    fs.mkdirSync(pocket, { recursive: true })
    const mac = { platform: 'darwin' }
    await pockets._test.fillPocket(pocket, login('at-M', 'rt-M').claudeAiOauth, mac)
    const item = credstore.read(pocket, { platform: 'darwin', env: {} })
    check('the pass is in the item Claude Code names after the pocket\'s path, with no refresh token', item && item.claudeAiOauth.accessToken === 'at-M' && !('refreshToken' in item.claudeAiOauth) &&
      credstore.service(pocket, { platform: 'darwin', env: {} }).startsWith('Claude Code-credentials-'))
    const ph = path.join(pocket, '.credentials.json')
    const t1 = fs.existsSync(ph) && fs.statSync(ph).mtimeMs
    check('a placeholder file ({}) beside it', fs.existsSync(ph) && fs.readFileSync(ph, 'utf8') === '{}')
    fs.utimesSync(ph, new Date(Date.now() - 60000), new Date(Date.now() - 60000))
    await pockets._test.fillPocket(pocket, login('at-M2', 'rt-M2').claudeAiOauth, mac)
    check('each write bumps the placeholder\'s time', fs.statSync(ph).mtimeMs > Date.now() - 10000 && !!t1 &&
      credstore.read(pocket, { platform: 'darwin', env: {} }).claudeAiOauth.accessToken === 'at-M2')
  }

  console.log('-- renewals --')
  const transport = tracker._test.transport
  const realRefresh = transport.refresh
  const calls = []
  let k = 0
  transport.refresh = async (rt) => { calls.push(rt); k++; return { status: 200, body: JSON.stringify({ access_token: 'at-new' + k, refresh_token: 'rt-new' + k, expires_in: 28800 }) } }
  try {
    const root = freshRoot()
    saveMain(root, 'Work', login('at-W', 'rt-W', 8 * HOUR), 'w@example.com')
    pockets.writePass(root, 'Work', o)
    fs.writeFileSync(path.join(pockets.passesDir(root), 'Work.seen'), JSON.stringify({ v: 1, tag: require('crypto').createHash('sha256').update('at-W').digest('hex').slice(0, 16), at: Date.now() - 16 * HOUR }))
    const p1 = await pockets.create(root, process.pid, 'Work', o)
    const p2 = await pockets.create(root, process.ppid, 'Work', o)
    note(root, process.pid, 'Work', p1); note(root, process.ppid, 'Work', p2)
    const c1 = path.join(p1, '.credentials.json')
    const j = readJson(c1); j.mcpOAuth = { m: 1 }; fs.writeFileSync(c1, JSON.stringify(j))
    fs.writeFileSync(path.join(HOME, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'other@example.com', accountUuid: 'u-other' } }))
    credstore.write(null, login('at-O', 'rt-O'))
    const rows = await pockets.keepFresh(root, o)
    const saved = profiles.readPayload(root, 'Work').credentials.claudeAiOauth
    check('past 60 % of its lifetime: renewed with its saved refresh token', calls.length === 1 && calls[0] === 'rt-W' && rows[0].renewed === true, JSON.stringify(rows))
    check('the new full login is written back to the store', saved.accessToken === 'at-new1' && saved.refreshToken === 'rt-new1')
    check('the new pass is in the cache and every pocket on the account', pockets.cachedPass(root, 'Work').accessToken === 'at-new1' &&
      readJson(c1).claudeAiOauth.accessToken === 'at-new1' && readJson(path.join(p2, '.credentials.json')).claudeAiOauth.accessToken === 'at-new1')
    check('and the refill kept the pocket\'s other sections, with no refresh token anywhere', readJson(c1).mcpOAuth.m === 1 && !hasRt(c1) &&
      !hasRt(path.join(p2, '.credentials.json')) && !hasRt(pockets.passFile(root, 'Work')))
    const again = await pockets.keepFresh(root, o)
    check('a fresh pass is not renewed again', calls.length === 1 && !again[0].renewed)

    const root2 = freshRoot()
    const claudeDir = path.join(HOME, '.claude')
    const END_A = Date.now() + 20 * DAY
    saveMain(root2, 'Act', login('at-A0', 'rt-A0', 0, END_A), 'act@example.com')
    credstore.write(null, login('at-A', 'rt-A', 10 * 60e3, END_A))
    const pa = await pockets.create(root2, process.pid, 'Act', { ...o, active: 'Act', pass: { accessToken: 'at-A', expiresAt: Date.now() + HOUR } })
    note(root2, process.pid, 'Act', pa)
    const lock = path.join(claudeDir, '.oauth_refresh.lock')
    fs.mkdirSync(lock)
    const n0 = calls.length
    const held = await pockets.keepFresh(root2, { ...o, active: 'Act' })
    check('a chat holds Claude Code\'s renewal lock: the Switcher backs off', calls.length === n0 && held[0].skipped === 'claude-renewing' &&
      credstore.read(null).claudeAiOauth.refreshToken === 'rt-A', JSON.stringify(held))
    fs.rmdirSync(lock)
    const legacy = claudeDir + '.lock'
    fs.mkdirSync(legacy)
    const held2 = await pockets.keepFresh(root2, { ...o, active: 'Act' })
    check('the same for the older lock beside the folder', calls.length === n0 && held2[0].skipped === 'claude-renewing')
    fs.rmdirSync(legacy)
    let seenLocks = null
    transport.refresh = async (rt) => { seenLocks = fs.existsSync(lock) && fs.existsSync(legacy); calls.push(rt); return { status: 200, body: JSON.stringify({ access_token: 'at-A2', refresh_token: 'rt-A2', expires_in: 28800 }) } }
    const done = await pockets.keepFresh(root2, { ...o, active: 'Act' })
    const live = credstore.read(null).claudeAiOauth
    check('under 15 minutes left and no chat renewing: renewed under both of Claude Code\'s locks', done[0].renewed === true && seenLocks === true &&
      calls[calls.length - 1] === 'rt-A', JSON.stringify(done))
    check('the live login holds the new full login; the locks are let go', live.accessToken === 'at-A2' && live.refreshToken === 'rt-A2' && !fs.existsSync(lock) && !fs.existsSync(legacy))
    check('and the active account\'s pocket has the new pass', readJson(path.join(pa, '.credentials.json')).claudeAiOauth.accessToken === 'at-A2' && !hasRt(path.join(pa, '.credentials.json')))
    credstore.write(null, login('at-B', 'rt-B', 10 * 60e3, END_A))
    const before = calls.length
    const real = credstore.read
    let swapped = false
    credstore.read = function (dir, so) { const v = real.apply(this, arguments); if (!dir && fs.existsSync(lock) && !swapped) { swapped = true; credstore.write(null, login('at-C', 'rt-C', 8 * HOUR, END_A)); return real.apply(this, arguments) } return v }
    const raced = await pockets.keepFresh(root2, { ...o, active: 'Act' })
    credstore.read = real
    check('renewed by a chat meanwhile (read again under the lock): not renewed twice', calls.length === before && raced[0].skipped === 'renewed-meanwhile' &&
      credstore.read(null).claudeAiOauth.refreshToken === 'rt-C', JSON.stringify(raced))
  } finally { transport.refresh = realRefresh }

  console.log('-- the wrappers --')
  await wrapperChecks()

  console.log('-- the pass cache\'s shortcut compares the pass\'s plain fields too (review finding 5) --')
  {
    const root = freshRoot()
    const creds = login('at-F', 'rt-F')
    saveMain(root, 'fay', creds, 'fay@example.invalid')
    profiles.readPayload(root, 'fay')
    pockets.writePass(root, 'fay', { pass: creds })
    const quick = pockets.loginForQuick(root, 'fay', { active: null })
    check('with nothing changed the cached pass is used (no unlock)', quick && !quick.creds.claudeAiOauth.refreshToken && quick.creds.claudeAiOauth.subscriptionType === 'max', JSON.stringify(quick && quick.source))
    const changed = { claudeAiOauth: { ...creds.claudeAiOauth, subscriptionType: 'pro', rateLimitTier: 't2', scopes: ['user:inference', 'user:profile'] } }
    saveMain(root, 'fay', changed, 'fay@example.invalid')
    profiles.readPayload(root, 'fay')
    const facts = profiles.recordFacts(root, 'fay')
    check('the kept facts hold the plain fields, and never a token', facts && facts.subscriptionType === 'pro' && facts.rateLimitTier === 't2' && facts.scopes.length === 2 &&
      !JSON.stringify(facts).includes('at-F') && !JSON.stringify(facts).includes('rt-F'), JSON.stringify(facts))
    const after = pockets.loginForQuick(root, 'fay', { active: null })
    check('a cached pass with other plain fields is not handed back: the record\'s pass is', after && after.creds.claudeAiOauth.subscriptionType === 'pro' && after.creds.claudeAiOauth.rateLimitTier === 't2',
      JSON.stringify(after && { sub: after.creds.claudeAiOauth.subscriptionType, tier: after.creds.claudeAiOauth.rateLimitTier }))
    pockets.writePassQuick(root, 'fay', { active: null })
    const cached = pockets.cachedPass(root, 'fay')
    check('and the cache takes the new fields', cached && cached.subscriptionType === 'pro' && cached.scopes.length === 2 && !cached.refreshToken, JSON.stringify(cached && cached.subscriptionType))
    check('then the shortcut is used again', (() => { const q = pockets.loginForQuick(root, 'fay', { active: null }); return q && !q.creds.claudeAiOauth.refreshToken && q.creds.claudeAiOauth.subscriptionType === 'pro' })())
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  fs.rmSync(HOME, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

async function wrapperChecks() {
  const root = freshRoot()
  const ID = '33333333-cccc'
  const fake = path.join(HOME, 'fake-claude.js')
  fs.writeFileSync(fake, "const fs=require('fs'),p=require('path');const s=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR||null;let cred=null;try{cred=JSON.parse(fs.readFileSync(p.join(s,'.credentials.json'),'utf8'))}catch{}" +
    "let notes=[];try{const d=process.env.FAKE_INUSE;notes=fs.readdirSync(d).map((n)=>JSON.parse(fs.readFileSync(d+'/'+n,'utf8')))}catch{}" +
    "let rec=null;try{rec=JSON.parse(fs.readFileSync(s+'.json','utf8'))}catch{}" +
    "process.stdout.write(JSON.stringify({store:s,cred,notes,rec,key:process.env.CLAUDE_CODE_OAUTH_TOKEN||null,args:process.argv.slice(2)}))")
  const inuse = path.join(root, 'pinning', '.inuse')
  const env = Object.assign({}, process.env, { CLAUDESWITCHER_PINS: chatpins.wrapperFile(root), FAKE_INUSE: inuse, CLAUDE_CODE_OAUTH_TOKEN: 'sk-x', CLAUDE_SECURESTORAGE_CONFIG_DIR: 'asked' })
  const dirOf = (name) => path.join(root, 'pinning', name)
  fs.mkdirSync(dirOf('Home'), { recursive: true })
  fs.writeFileSync(path.join(dirOf('Home'), '.credentials.json'), JSON.stringify(login('at-pinning', 'rt-pinning')))
  const passFileOf = (name) => pockets.passFile(root, name)
  let P = (x) => x
  const posixRoot = process.platform === 'win32' ? String(cp.spawnSync('sh', ['-c', 'pwd -P'], { cwd: root, encoding: 'utf8' }).stdout || '').trim() || root : root
  const toPosix = (x) => posixRoot + x.slice(root.length).replace(/\\/g, '/')
  const nativeRoot = posixRoot !== root ? String(cp.spawnSync('sh', ['-c', 'X="$(pwd -P)" "$1" -e "process.stdout.write(process.env.X)"', 'sh', process.execPath], { cwd: root, encoding: 'utf8' }).stdout || '').trim() : ''
  const underNative = (x) => !!nativeRoot && x.replace(/\\/g, '/').toLowerCase().startsWith(nativeRoot.replace(/\\/g, '/').toLowerCase() + '/')
  const fromPosix = (x) => typeof x !== 'string' || posixRoot === root ? x
    : x.startsWith(posixRoot) ? root + x.slice(posixRoot.length).replace(/\//g, path.sep)
      : underNative(x) ? root + x.slice(nativeRoot.length).replace(/\//g, path.sep) : x
  function writePins(o) {
    const lines = []
    if (o.pass) lines.push(['pass', 'Home', String(o.pass), P(o.passFile || passFileOf('Home'))].join('\t'))
    if (o.login) lines.push(['login', 'Home', String(o.login), P(dirOf('Home'))].join('\t'))
    lines.push('chat\t' + ID + '\tHome')
    fs.writeFileSync(chatpins.wrapperFile(root), lines.join('\n') + '\n')
  }
  function setPass(text) { fs.mkdirSync(pockets.passesDir(root), { recursive: true }); fs.writeFileSync(passFileOf('Home'), text) }
  const goodPass = JSON.stringify({ claudeAiOauth: pockets.passOf(login('at-pass', 'rt-pass')) })

  const runners = []
  const exe = path.join(__dirname, '..', 'wrapper', 'claude-wrapper.exe')
  if (process.platform === 'win32') runners.push({ label: 'Windows wrapper', cmd: exe, pre: [], removes: true })
  const shOk = cp.spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' })
  if (shOk.status === 0 && shOk.stdout.trim() === 'ok') runners.push({ label: 'Shell wrapper', cmd: 'sh', pre: [path.join(__dirname, '..', 'wrapper', 'claude-wrapper.sh')], removes: false, posix: process.platform === 'win32' })
  else console.log('  (no sh here: the shell wrapper is checked where there is one)')
  for (const R of runners) {
    P = R.posix ? toPosix : (x) => x
    const renv = R.posix ? Object.assign({}, env, { CLAUDESWITCHER_PINS: toPosix(chatpins.wrapperFile(root)) }) : env
    const run = () => {
      fs.rmSync(inuse, { recursive: true, force: true })
      const r = cp.spawnSync(R.cmd, R.pre.concat([process.execPath, fake, '--resume=' + ID]), { env: renv, cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
      let out
      try { out = JSON.parse(r.stdout) } catch { return { bad: r.stdout + r.stderr } }
      out.store = out.store && out.store !== 'asked' ? path.normalize(fromPosix(out.store)) : out.store
      for (const nt of out.notes || []) nt.pocket = fromPosix(nt.pocket)
      return out
    }
    const L = R.label
    setPass(goodPass)
    writePins({ pass: Date.now() + 8 * HOUR, login: Date.now() + 20 * DAY })
    const a = run()
    const pk = a.store
    check(L + ': a pinned chat with a pass gets a pocket of its own under pinning/.pockets', pk && pockets.isPocketPath(root, pk) && a.key === null, JSON.stringify(a).slice(0, 300))
    check(L + ': the pocket holds the pass, never a refresh token', a.cred && a.cred.claudeAiOauth.accessToken === 'at-pass' && !JSON.stringify(a.cred).includes('refreshToken'))
    check(L + ': the pocket\'s record names the account', a.rec && a.rec.v === 1 && a.rec.account === 'Home')
    check(L + ': the in-use note names the pocket', a.notes && a.notes.length === 1 && a.notes[0].pocket === pk && a.notes[0].name === 'Home' && !a.notes[0].seat, JSON.stringify(a.notes) + ' ' + pk)
    if (R.removes) check(L + ': the pocket and its record are removed when the chat ends', pk && !fs.existsSync(pk) && !fs.existsSync(pk + '.json') && fs.existsSync(pockets.pocketsDir(root)))

    setPass(JSON.stringify(login('at-full', 'rt-full')))
    const b = run()
    check(L + ': a "pass" holding a refresh token is never put in a pocket: the older way instead', b.store && !pockets.isPocketPath(root, b.store) &&
      b.cred && b.cred.claudeAiOauth.accessToken === 'at-pinning', JSON.stringify(b).slice(0, 300))
    setPass(goodPass)
    writePins({ pass: Date.now() + 10 * 60e3, login: Date.now() + 20 * DAY })
    const c = run()
    check(L + ': a pass ending within 15 minutes: the older way', c.store && !pockets.isPocketPath(root, c.store) && c.cred && c.cred.claudeAiOauth.accessToken === 'at-pinning')
    writePins({ pass: Date.now() + 8 * HOUR, passFile: path.join(root, 'elsewhere.json'), login: Date.now() + 20 * DAY })
    const d = run()
    check(L + ': a pass file outside pinning/.passes is never used', d.store && !pockets.isPocketPath(root, d.store) && d.cred && d.cred.claudeAiOauth.accessToken === 'at-pinning')
    fs.rmSync(passFileOf('Home'))
    writePins({ pass: Date.now() + 8 * HOUR })
    const e = run()
    check(L + ': a pass line whose file is gone, and no pinning login: as Claude Code asked', e.store === 'asked' && e.key === 'sk-x' && e.notes.length === 0, JSON.stringify(e).slice(0, 300))
    setPass(goodPass)
    writePins({ pass: Date.now() + 8 * HOUR })
    const f = run()
    check(L + ': a pass and no pinning login: a pocket', f.store && pockets.isPocketPath(root, f.store) && f.cred && f.cred.claudeAiOauth.accessToken === 'at-pass')
  }
  if (!runners.length) check('no wrapper to run here', true)

  const sh = runners.find((x) => x.label === 'Shell wrapper')
  if (sh) {
    const bin = path.join(HOME, 'fake-mac-bin')
    const sec = path.join(HOME, 'fake-mac-sec')
    fs.mkdirSync(bin, { recursive: true })
    fs.mkdirSync(sec, { recursive: true })
    const script = (name, body) => { fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n'); fs.chmodSync(path.join(bin, name), 0o755) }
    script('uname', 'echo Darwin')
    script('shasum', 'sha256sum')
    script('security', [
      'S="$FAKE_SEC_DIR"',
      'printf "%s\\n" "$*" >> "$S/argv.log"',
      'svcof() { s=""; p=""; for a in "$@"; do [ "$p" = "-s" ] && s="$a"; p="$a"; done; printf "%s" "$s" | tr " " _; }',
      'case "$1" in',
      '  -i) IFS= read -r line; printf "%s\\n" "$line" >> "$S/stdin.log"',
      '      s=$(printf "%s" "$line" | sed "s/.* -s \\"\\([^\\"]*\\)\\".*/\\1/" | tr " " _)',
      '      x=$(printf "%s" "$line" | sed "s/.* -X \\"\\([^\\"]*\\)\\".*/\\1/")',
      '      printf "%s" "$x" > "$S/item-$s"; exit 0 ;;',
      '  delete-generic-password) rm -f "$S/item-$(svcof "$@")"; exit 0 ;;',
      '  find-generic-password) [ -n "$FAKE_SEC_FIND_FAIL" ] && exit 44; [ -f "$S/item-$(svcof "$@")" ] && exit 0; exit 44 ;;',
      'esac',
      'exit 1',
    ].join('\n'))
    script('osascript', [
      'S="$FAKE_SEC_DIR"',
      'printf "%s\\n" "$*" >> "$S/argv.log"',
      'cat > "$S/osa-stdin.json"',
      '[ -n "$FAKE_OSA_FAIL" ] && { echo \'{"ok":false,"step":"bridge"}\'; exit 0; }',
      's=$(sed "s/.*\\"service\\":\\"\\([^\\"]*\\)\\".*/\\1/" "$S/osa-stdin.json" | tr " " _)',
      'v=$(sed "s/.*\\"value\\":\\"\\([^\\"]*\\)\\".*/\\1/" "$S/osa-stdin.json")',
      'printf "%s" "$v" | base64 -d | od -A n -v -t x1 | tr -d " \\n" > "$S/item-$s"',
      'echo \'{"ok":true,"step":"add","status":0}\'',
    ].join('\n'))
    P = toPosix
    setPass(goodPass)
    writePins({ pass: Date.now() + 8 * HOUR })
    fs.rmSync(inuse, { recursive: true, force: true })
    const posixBin = process.platform === 'win32' ? String(cp.spawnSync('sh', ['-c', 'pwd -P'], { cwd: bin, encoding: 'utf8' }).stdout || '').trim() : bin
    const menv = Object.assign({}, env, { CLAUDESWITCHER_PINS: toPosix(chatpins.wrapperFile(root)), FAKE_SEC_DIR: sec, USER: 'dana' })
    const r = cp.spawnSync('sh', ['-c', 'PATH="$1:$PATH"; shift; exec sh "$@"', 'sh', posixBin].concat(sh.pre, [process.execPath, fake, '--resume=' + ID]), { env: menv, cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
    let out = null
    try { out = JSON.parse(r.stdout) } catch { out = null }
    const items = fs.readdirSync(sec).filter((n) => n.startsWith('item-'))
    const argv = (() => { try { return fs.readFileSync(path.join(sec, 'argv.log'), 'utf8') } catch { return '' } })()
    const stored = items.length === 1 ? Buffer.from(fs.readFileSync(path.join(sec, items[0]), 'utf8'), 'hex').toString('utf8') : ''
    const posixPocket = out && out.notes && out.notes[0] && out.notes[0].pocket
    const want = posixPocket ? 'item-Claude_Code-credentials-' + require('crypto').createHash('sha256').update(posixPocket).digest('hex').slice(0, 8) : ''
    check('Shell wrapper, macOS: a pinned chat gets a pocket whose own Keychain item holds the pass, named from its path',
      !!out && items.length === 1 && items[0] === want && stored === goodPass && out.cred && Object.keys(out.cred).length === 0, JSON.stringify({ out, items, want, err: r.stderr }).slice(0, 400))
    check('Shell wrapper, macOS: the pass never appears on a security command line', argv.length > 0 && !argv.includes('at-pass') && !argv.includes(Buffer.from('at-pass').toString('hex')) && argv.includes('-i'), argv)
    const longPass = JSON.stringify({ claudeAiOauth: { ...pockets.passOf(login('at-pass', 'rt-pass')), pad: 'x'.repeat(2000) } })
    const longB64 = Buffer.from(longPass).toString('base64')
    setPass(longPass)
    fs.rmSync(sec, { recursive: true, force: true }); fs.mkdirSync(sec)
    const runSh = (extra) => (fs.rmSync(inuse, { recursive: true, force: true }), cp.spawnSync('sh', ['-c', 'PATH="$1:$PATH"; shift; exec sh "$@"', 'sh', posixBin].concat(sh.pre, [process.execPath, fake, '--resume=' + ID]),
      { env: Object.assign({}, menv, extra || {}), cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 }))
    const r1 = runSh()
    let o1 = null
    try { o1 = JSON.parse(r1.stdout) } catch { o1 = null }
    const items1 = fs.readdirSync(sec).filter((n) => n.startsWith('item-'))
    const argv1 = (() => { try { return fs.readFileSync(path.join(sec, 'argv.log'), 'utf8') } catch { return '' } })()
    const stored1 = items1.length === 1 ? Buffer.from(fs.readFileSync(path.join(sec, items1[0]), 'utf8'), 'hex').toString('utf8') : ''
    const pk1 = o1 && o1.notes && o1.notes[0] && o1.notes[0].pocket
    const want1 = pk1 ? 'item-Claude_Code-credentials-' + require('crypto').createHash('sha256').update(pk1).digest('hex').slice(0, 8) : ''
    check('Shell wrapper, macOS: a pass over 1900 bytes reaches the pocket\'s Keychain item through osascript',
      !!o1 && items1.length === 1 && items1[0] === want1 && stored1 === longPass && o1.cred && Object.keys(o1.cred).length === 0, JSON.stringify({ o1, items1, want1, err: r1.stderr }).slice(0, 400))
    check('Shell wrapper, macOS: that long pass is on no command line (security or osascript), in no form',
      argv1.includes('-l JavaScript -e ObjC.import') && argv1.includes('}' + ' write\n') &&
      !argv1.includes('at-pass') && !argv1.includes(Buffer.from('at-pass').toString('hex')) && !argv1.includes(longB64.slice(0, 40)) && !argv1.includes('xxxxxxxx'), argv1.slice(0, 300))
    const shText = fs.readFileSync(path.join(__dirname, '..', 'wrapper', 'claude-wrapper.sh'), 'utf8')
    const m = /cat <<'JXA_END'\r?\n([\s\S]*?)\r?\nJXA_END\r?\n/.exec(shText)
    check('Shell wrapper: its osascript script is lib/keychain.js\'s JXA', !!m && m[1] === require('../lib/keychain.js')._test.JXA)
    fs.rmSync(sec, { recursive: true, force: true }); fs.mkdirSync(sec)
    const r2 = runSh({ FAKE_OSA_FAIL: '1' })
    let o2 = null
    try { o2 = JSON.parse(r2.stdout) } catch { o2 = null }
    const argv2 = (() => { try { return fs.readFileSync(path.join(sec, 'argv.log'), 'utf8') } catch { return '' } })()
    check('Shell wrapper, macOS: a long pass osascript can\'t write gets no pocket, leaves no item and never reaches a command line',
      !!o2 && o2.store === 'asked' && !fs.readdirSync(sec).some((n) => n.startsWith('item-')) && argv2.includes('JavaScript') && !argv2.includes('at-pass'), JSON.stringify(o2).slice(0, 200))
    setPass(goodPass)
    fs.rmSync(sec, { recursive: true, force: true }); fs.mkdirSync(sec)
    const r3 = cp.spawnSync('sh', ['-c', 'PATH="$1:$PATH"; shift; exec sh "$@"', 'sh', posixBin].concat(sh.pre, [process.execPath, fake, '--resume=' + ID]),
      { env: Object.assign({}, menv, { FAKE_SEC_FIND_FAIL: '1' }), cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
    let o3 = null
    try { o3 = JSON.parse(r3.stdout) } catch { o3 = null }
    const wrote3 = (() => { try { return fs.readFileSync(path.join(sec, 'stdin.log'), 'utf8') } catch { return '' } })()
    check('Shell wrapper, macOS: a pocket that fails part way leaves no Keychain item behind', !!o3 && o3.store === 'asked' && wrote3.length > 0 &&
      !fs.readdirSync(sec).some((n) => n.startsWith('item-')), JSON.stringify({ o3, items: fs.readdirSync(sec) }).slice(0, 300))
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
