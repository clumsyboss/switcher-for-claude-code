require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'qol-qp-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS']) delete process.env[k]
if (path.resolve(os.homedir()) !== path.resolve(HOME)) { console.error('home is not the temp folder; stopping'); process.exit(1) }

const pockets = require('../lib/pockets')
const credstore = require('../lib/credstore')
const locks = require('../lib/locks')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
async function step(what, fn) {
  try { const r = await fn(); check(what, r === true, r === true ? '' : String(r)) } catch (e) { check(what, false, 'threw: ' + ((e && e.message) || e)) }
}
const HOUR = 3600e3
const DAY_MS = 24 * HOUR
const WIN = { platform: 'win32', env: {} }
const MAC = { platform: 'darwin', env: {} }
let n = 0
function freshRoot() { const r = path.join(HOME, 'root' + (++n)); fs.mkdirSync(path.join(r, 'pinning', '.inuse'), { recursive: true }); fs.mkdirSync(path.join(r, 'pinning', '.pockets'), { recursive: true }); return r }
const pass = (at) => ({ accessToken: at, expiresAt: Date.now() + 6 * HOUR, scopes: ['user:inference'] })
const mcp = (server, at, rt, ms) => ({ serverName: server, serverUrl: 'https://' + server + '.example.com/mcp', clientId: 'cid-' + server,
  ...(at ? { accessToken: at } : {}), ...(rt ? { refreshToken: rt } : {}), ...(ms !== undefined ? { expiresAt: Date.now() + ms } : {}) })
function setLive(creds, so) { credstore.write(null, creds, so || WIN) }
function live(so) { try { return credstore.read(null, so || WIN) } catch { return null } }
function pocket(root, id, account, creds, extra, so) {
  const pk = path.join(root, 'pinning', '.pockets', String(id))
  fs.mkdirSync(pk, { recursive: true })
  credstore.write(pk, creds, so || WIN)
  fs.writeFileSync(path.join(root, 'pinning', '.pockets', id + '.json'), JSON.stringify({ v: 1, account, at: Date.now() - HOUR, pid: Number(id), ...(extra || {}) }))
  return pk
}
const dead = () => false
const mcpOf = (l, k) => (l && l.mcpOAuth && l.mcpOAuth[k]) || {}
const backups = (root) => { try { return fs.readdirSync(path.join(root, 'backups')).filter((f) => f.startsWith('live-login-before-mcp-')) } catch { return [] } }

async function main() {
  console.log('MCP sign-ins made inside a chat go to the shared login before its pocket goes')
  {
    const r = freshRoot()
    const liveOauth = { ...pass('live-at'), refreshToken: 'live-rt-FAKE' }
    setLive({ claudeAiOauth: liveOauth, mcpOAuth: { 'linear|1': mcp('linear', 'lin-at', 'lin-rt', HOUR) } })
    const pk = pocket(r, 4501, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-at', 'gh-rt-FAKE', HOUR) } }, { follow: true })
    const said = []
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead, log: (s) => said.push(s) })
    const l = live()
    check('the ended chat\'s pocket is removed', !fs.existsSync(pk))
    check('its MCP sign-in is in the shared login now', !!(l && l.mcpOAuth && l.mcpOAuth['github|abc'] && l.mcpOAuth['github|abc'].refreshToken === 'gh-rt-FAKE'))
    check('the shared login\'s own MCP sign-in stays', !!(l && l.mcpOAuth && l.mcpOAuth['linear|1'] && l.mcpOAuth['linear|1'].refreshToken === 'lin-rt'))
    check('the shared login\'s account login is not touched', !!(l && JSON.stringify(l.claudeAiOauth) === JSON.stringify(liveOauth)))
    check('a sealed copy of the shared login was made first', backups(r).length === 1 &&
      !fs.readFileSync(path.join(r, 'backups', backups(r)[0])).toString('latin1').includes('live-rt-FAKE'))
    check('said in the log, without a token', said.some((s) => /1 MCP sign-in made in its chat kept in the shared login/.test(s)) && !said.some((s) => /gh-rt-FAKE|gh-at/.test(s)))
    check('the stop-gap now counts it', pockets.liveMcpSignIns(WIN) === 2)
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at'), mcpOAuth: { 'github|abc': mcp('github', 'gh-new', 'gh-rt-new', 5 * HOUR) } })
    const pk = pocket(r, 4502, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-old', 'gh-rt-old', HOUR) } }, { follow: true })
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead })
    const l = live()
    check('an older sign-in than the shared login\'s is not written over it', !fs.existsSync(pk) && mcpOf(l, 'github|abc').refreshToken === 'gh-rt-new' && backups(r).length === 0)
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at'), mcpOAuth: { 'github|abc': mcp('github', 'gh-old', 'gh-rt-old', HOUR) } })
    pocket(r, 4503, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-new', 'gh-rt-new', 5 * HOUR) } }, { follow: true })
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead })
    check('a newer sign-in updates the shared login\'s entry', mcpOf(live(), 'github|abc').refreshToken === 'gh-rt-new')
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at') })
    const pk = pocket(r, 4504, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github') } }, { follow: true })
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead })
    check('an unfinished MCP sign-in (no token) is not merged, and its pocket goes', !fs.existsSync(pk) && !(live().mcpOAuth) && backups(r).length === 0)
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at') })
    const pk = pocket(r, 4505, 'B', { claudeAiOauth: pass('pass-B'), mcpOAuth: { 'notion|x': mcp('notion', 'no-at', null, HOUR) } })
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead })
    check('a pinned pocket gets the same merge (an access token alone counts)', !fs.existsSync(pk) && mcpOf(live(), 'notion|x').accessToken === 'no-at')
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at') })
    const pk = pocket(r, 4506, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-at', 'gh-rt', HOUR) } }, { follow: true })
    const release = locks.tryAcquire(r, 'account-A', 120000)
    const said = []
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead, log: (s) => said.push(s) })
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead, log: (s) => said.push(s) })
    check('while the shared login\'s lock is held, the pocket is kept and nothing is written', !!release && fs.existsSync(pk) && !(live().mcpOAuth))
    check('said once, not at every sweep', said.filter((s) => /could not be kept in the shared login yet/.test(s)).length === 1)
    release()
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead })
    check('tried again later: merged, and the pocket goes', !fs.existsSync(pk) && mcpOf(live(), 'github|abc').refreshToken === 'gh-rt')
  }
  {
    const r = freshRoot()
    fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(HOME, '.claude', '.credentials.json'), '{"claudeAiOauth":{"accessToken":"live-at","refreshToken":"live-')
    const pk = pocket(r, 4507, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-at', 'gh-rt', HOUR) } }, { follow: true })
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead })
    check('a shared login file that doesn\'t read whole is not written: the pocket is kept',
      fs.existsSync(pk) && fs.readFileSync(path.join(HOME, '.claude', '.credentials.json'), 'utf8').endsWith('"live-'))
    fs.rmSync(path.join(HOME, '.claude', '.credentials.json'))
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at') })
    pocket(r, 4508, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-at', 'gh-rt', HOUR) } }, { follow: true })
    const ok = pockets.rescueBeforeRemove(r, '4508', { ...WIN, active: 'A' })
    check('a terminal\'s close merges first too', ok === true && mcpOf(live(), 'github|abc').refreshToken === 'gh-rt')
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at') })
    const pk = pocket(r, 4509, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-at', 'gh-rt', HOUR) } }, { follow: true })
    await step('a fill writes the new pass, keeps the MCP sign-in in the pocket, and merges it into the shared login', async () => {
      await pockets._test.fillPocket(pk, { claudeAiOauth: pass('pass-A2') }, { ...WIN, root: r, id: '4509', active: 'A' })
      const p = credstore.read(pk, WIN)
      const l = live()
      return (p.claudeAiOauth.accessToken === 'pass-A2' && p.mcpOAuth['github|abc'].refreshToken === 'gh-rt' && !!l.mcpOAuth && l.mcpOAuth['github|abc'].refreshToken === 'gh-rt') || JSON.stringify({ p: !!p.mcpOAuth, l: !!l.mcpOAuth })
    })
  }
  {
    const r = freshRoot()
    setLive({ claudeAiOauth: pass('live-at-mac') }, MAC)
    const pk = pocket(r, 4510, 'A', { claudeAiOauth: pass('pass-A'), mcpOAuth: { 'github|abc': mcp('github', 'gh-at', 'gh-rt-mac', HOUR) } }, { follow: true }, MAC)
    pockets.list(r, { ...MAC, active: 'A', pidAlive: dead })
    const l = live(MAC)
    check('mac: merged into the shared login\'s Keychain item, the pocket and its item go', !!(l && l.mcpOAuth && l.mcpOAuth['github|abc'].refreshToken === 'gh-rt-mac') &&
      l.claudeAiOauth.accessToken === 'live-at-mac' && !fs.existsSync(pk) && !credstore.exists(pk, MAC))
  }

  console.log('The stop-gap counts only MCP sign-ins that hold a token')
  {
    setLive({ claudeAiOauth: pass('live-at'), mcpOAuth: { 'unfinished|1': mcp('unfinished') } })
    check('an unfinished MCP sign-in (client details only) is not counted', pockets.liveMcpSignIns(WIN) === 0)
    setLive({ claudeAiOauth: pass('live-at'), mcpOAuth: { 'unfinished|1': mcp('unfinished'), 'github|abc': mcp('github', 'gh-at', 'gh-rt', HOUR) } })
    check('one that holds a token is', pockets.liveMcpSignIns(WIN) === 1)
  }

  console.log('A cut-short login file in a pocket is kept')
  {
    const r = freshRoot()
    const pk = path.join(r, 'pinning', '.pockets', '4520')
    fs.mkdirSync(pk)
    fs.writeFileSync(path.join(pk, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"at-B","refreshToken":"rt-B-FAKE","expiresAt":17')
    fs.writeFileSync(path.join(r, 'pinning', '.pockets', '4520.json'), JSON.stringify({ v: 1, account: 'A', at: Date.now() - HOUR, pid: 4520 }))
    const said = []
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead, log: (s) => said.push(s) })
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead, log: (s) => said.push(s) })
    check('an ended chat\'s pocket whose login file doesn\'t read whole is not removed', fs.existsSync(path.join(pk, '.credentials.json')) &&
      fs.readFileSync(path.join(pk, '.credentials.json'), 'utf8').includes('rt-B-FAKE'))
    const lines = said.filter((s) => /can't be read/.test(s))
    check('said once in the log, without its contents', lines.length === 1 && !/rt-B-FAKE|at-B/.test(lines[0]))
    try { fs.writeFileSync(path.join(pk, '.credentials.json'), '') } catch {  }
    pockets.list(r, { ...WIN, active: 'A', pidAlive: dead })
    check('an empty one still goes', !fs.existsSync(pk))
  }

  console.log('Who signed in: never a line written before the sign-in')
  {
    const r = freshRoot()
    const t0 = Date.now() - 20000
    const oa = (x) => ({ emailAddress: x + '@example.com', accountUuid: 'u-' + x, organizationUuid: 'o-' + x })
    const creds = { claudeAiOauth: { accessToken: 'at-x', refreshToken: 'rt-x-FAKE', expiresAt: Date.now() + 8 * HOUR, refreshTokenExpiresAt: Date.now() + 30 * 24 * HOUR } }
    const cj = path.join(HOME, '.claude.json')
    pockets.noteLine(r, oa('someone-else'), t0 - 3000, 'seen')
    fs.writeFileSync(cj, JSON.stringify({ oauthAccount: oa('the-signer') }))
    fs.utimesSync(cj, new Date(t0 + 1000), new Date(t0 + 1000))
    const who = pockets.signInIdentity(r, creds, { from: t0, to: t0 }, { ...WIN, pocketId: '4530' })
    check('a line 3 s before (another program\'s) loses to the one written just after', !!who && who.oauthAccount.emailAddress === 'the-signer@example.com', JSON.stringify(who))
    fs.writeFileSync(cj, JSON.stringify({ numStartups: 1 }))
    fs.utimesSync(cj, new Date(t0 - 4000), new Date(t0 - 4000))
    const who2 = pockets.signInIdentity(r, creds, { from: t0, to: t0 }, { ...WIN, pocketId: '4530' })
    check('only a line from before: not taken (can\'t tell, so no account is named)', who2 === null, JSON.stringify(who2))
    fs.rmSync(cj, { force: true })
  }

  await wrapperChecks()

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
}

async function wrapperChecks() {
  const cp = require('child_process')
  const chatpins = require('../lib/chatpins')
  console.log('The wrappers leave a pocket holding MCP sign-ins, and never delete an old one of the same pid')
  const root = freshRoot()
  fs.mkdirSync(pockets.passesDir(root), { recursive: true })
  fs.writeFileSync(pockets.passFile(root, 'Home'), JSON.stringify({ claudeAiOauth: pass('at-live') }))
  const posixRoot = process.platform === 'win32' ? String(cp.spawnSync('sh', ['-c', 'pwd -P'], { cwd: root, encoding: 'utf8' }).stdout || '').trim() || root : root
  const toPosix = (x) => posixRoot + x.slice(root.length).replace(/\\/g, '/')
  const nativeRoot = posixRoot !== root ? String(cp.spawnSync('sh', ['-c', 'X="$(pwd -P)" "$1" -e "process.stdout.write(process.env.X)"', 'sh', process.execPath], { cwd: root, encoding: 'utf8' }).stdout || '').trim() : ''
  const underNative = (x) => !!nativeRoot && x.replace(/\\/g, '/').toLowerCase().startsWith(nativeRoot.replace(/\\/g, '/').toLowerCase() + '/')
  const fromPosix = (x) => typeof x !== 'string' || posixRoot === root ? x
    : x.startsWith(posixRoot) ? root + x.slice(posixRoot.length).replace(/\//g, path.sep)
      : underNative(x) ? root + x.slice(nativeRoot.length).replace(/\//g, path.sep) : x
  const writePins = (P) => fs.writeFileSync(chatpins.wrapperFile(root), ['pass', 'Home', String(Date.now() + 8 * HOUR), P(pockets.passFile(root, 'Home'))].join('\t') + '\nlive\tHome\n')
  const base = Object.assign({}, process.env)
  for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete base[k]
  const fakeMcp = path.join(HOME, 'fake-mcp.js')
  fs.writeFileSync(fakeMcp, "const fs=require('fs'),p=require('path');const s=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR||null;" +
    "if(s){const f=p.join(s,'.credentials.json');const c=JSON.parse(fs.readFileSync(f,'utf8'));c.mcpOAuth={'github|abc':{serverName:'github',accessToken:'gh-at-exe',expiresAt:Date.now()+3600e3}};fs.writeFileSync(f,JSON.stringify(c))}" +
    "process.stdout.write(JSON.stringify({store:s}))")
  if (process.platform === 'win32') {
    writePins((x) => x)
    const exe = path.join(__dirname, '..', 'wrapper', 'claude-wrapper.exe')
    const env = Object.assign({}, base, { CLAUDESWITCHER_PINS: chatpins.wrapperFile(root) })
    const r = cp.spawnSync(exe, [process.execPath, fakeMcp, '--resume=66666666-ffff'], { env, cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
    let st = null
    try { st = JSON.parse(r.stdout).store } catch { st = null }
    check('Windows wrapper: a chat that signed in to an MCP server ends: its pocket and record are left for the switcher',
      !!st && pockets.isPocketPath(root, st) && fs.existsSync(path.join(st, '.credentials.json')) && fs.existsSync(st + '.json'), JSON.stringify({ out: r.stdout, err: r.stderr }).slice(0, 300))
    setLive({ claudeAiOauth: pass('live-at') })
    try { const j = JSON.parse(fs.readFileSync(st + '.json', 'utf8')); j.at = Date.now() - 10 * 60e3; fs.writeFileSync(st + '.json', JSON.stringify(j)) } catch {  }
    pockets.list(root, { ...WIN, active: 'Home' })
    check('then the switcher keeps that sign-in in the shared login and removes the pocket', !!st && !fs.existsSync(st) && mcpOf(live(), 'github|abc').accessToken === 'gh-at-exe')
  }
  const shOk = cp.spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' })
  if (shOk.status !== 0 || shOk.stdout.trim() !== 'ok') { console.log('  (no sh here: the shell wrapper is checked where there is one)'); return }
  const P = process.platform === 'win32' ? toPosix : (x) => x
  writePins(P)
  const shWrapper = path.join(__dirname, '..', 'wrapper', 'claude-wrapper.sh')
  const fake = path.join(HOME, 'fake-where.js')
  fs.writeFileSync(fake, "process.stdout.write(JSON.stringify({store:process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR||null}))")
  const script = 'p="$1/pinning/.pockets/$$"; mkdir -p "$p" && printf %s "$2" > "$p/.credentials.json" && printf %s "$3" > "$p.json"; shift 3; exec sh "$@"'
  const env = Object.assign({}, base, { CLAUDESWITCHER_PINS: P(chatpins.wrapperFile(root)) })
  const old = JSON.stringify({ claudeAiOauth: { accessToken: 'at-old', refreshToken: 'rt-old-FAKE', expiresAt: Date.now() + HOUR } })
  const r = cp.spawnSync('sh', ['-c', script, 'sh', P(root), old, JSON.stringify({ v: 1, account: 'Home', at: Date.now() - DAY_MS }), shWrapper, process.execPath, fake, '--resume=77777777-aaaa'],
    { env, cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
  let out = null
  try { out = JSON.parse(r.stdout) } catch { out = null }
  const left = fs.readdirSync(pockets.pocketsDir(root)).filter((f) => /^\d+$/.test(f)).map((f) => path.join(pockets.pocketsDir(root), f))
  const oldOne = left.find((d) => { try { return fs.readFileSync(path.join(d, '.credentials.json'), 'utf8').includes('rt-old-FAKE') } catch { return false } })
  check('Shell wrapper: an old pocket of the same pid is left as it is, with its login', !!oldOne && fs.existsSync(oldOne + '.json'), JSON.stringify({ out: r.stdout, err: r.stderr, left }).slice(0, 300))
  const c = cp.spawnSync('sh', [shWrapper, process.execPath, fake, '--resume=88888888-bbbb'], { env, cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
  let ctl = null
  try { ctl = JSON.parse(c.stdout) } catch { ctl = null }
  check('Shell wrapper: without one, a chat here gets a pocket (the check below means something)', !!ctl && !!ctl.store && pockets.isPocketPath(root, fromPosix(ctl.store)), JSON.stringify({ out: c.stdout, err: c.stderr }).slice(0, 300))
  check('Shell wrapper: and that chat gets no pocket (it starts as Claude Code asked)', !!out && (out.store === null || !pockets.isPocketPath(root, fromPosix(out.store))), JSON.stringify({ out: r.stdout, err: r.stderr, st: r.status }).slice(0, 400))
}

main().catch((e) => { console.error(e); process.exit(1) })
