require('./fake-security')
const Module = require('module')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.join(os.tmpdir(), 'cs-perf-' + Date.now())
const HOME = ROOT + '-home'
fs.mkdirSync(HOME, { recursive: true })
process.env.HOME = HOME
process.env.USERPROFILE = HOME
delete process.env.CLAUDE_CONFIG_DIR
delete process.env.CLAUDESWITCHER_PINS
if (path.resolve(os.homedir()) !== path.resolve(HOME)) { console.error('perf: home is not the throwaway folder'); process.exit(1) }

const UNLOCK_MS = Number(process.env.PERF_UNLOCK_MS) || 120
const REPORT_ONLY = process.env.PERF_REPORT === '1'

const HELPER_START_MS = Number(process.env.PERF_HELPER_START_MS) || 300
const dpapi = require('../lib/dpapi')
const secrets = require('../lib/secrets')
dpapi._test.cfg.platform = 'win32'
dpapi._test.cfg.helper = { command: process.execPath, args: [path.join(__dirname, 'fake-dpapi-helper.js'), 'start=' + HELPER_START_MS] }
const FMARK = Buffer.from('FKD1')
const flip = (b) => Buffer.from(b.map((x) => x ^ 0x33))
const blockFor = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const seal = { unlocks: 0, oneOff: 0, worst: 0, stretch: 0, turnSeen: -1, slow: 0 }
dpapi._test.cfg.runOnce = (op, b64) => {
  seal.oneOff++
  blockFor(UNLOCK_MS)
  const b = Buffer.from(b64, 'base64')
  if (op === 'P') return Buffer.concat([FMARK, flip(b)]).toString('base64')
  return flip(b.subarray(4)).toString('base64')
}
let turn = 0
setInterval(() => { turn++ }, 1).unref()
const held = (f) => {
  const t = process.hrtime.bigint()
  try { return f() } finally {
    const ms = Number(process.hrtime.bigint() - t) / 1e6
    if (ms >= 50) seal.slow++
    if (seal.turnSeen !== turn) { seal.turnSeen = turn; seal.stretch = 0 }
    seal.stretch += ms
    seal.worst = Math.max(seal.worst, seal.stretch)
  }
}
secrets.protect = (buf) => held(() => dpapi.protect(buf))
secrets.unprotect = (blob) => { seal.unlocks++; return held(() => dpapi.unprotect(blob)) }

const FS_COUNTED = ['readFileSync', 'statSync', 'lstatSync', 'realpathSync', 'readdirSync', 'existsSync']
const fsCalls = Object.fromEntries(FS_COUNTED.map((k) => [k, 0]))
const fsTime = { ms: 0 }
const fsWho = process.env.PERF_FS_WHO === '1' ? {} : null
function noteWho(k, p) {
  if (process.env.PERF_FS_ONLY && !(k + ' ' + path.basename(String(p || ''))).includes(process.env.PERF_FS_ONLY)) return
  const frames = String(new Error().stack).split('\n').slice(3).filter((l) => !l.includes('perf.test.js')).slice(0, Number(process.env.PERF_FS_DEPTH) || 2)
    .map((l) => l.trim().replace(/^at /, '').replace(/\(?[A-Za-z]:.*[\\/]/, '').replace(/\)$/, ''))
  const key = k + ' ' + path.basename(String(p || '')).replace(/acct\d+/, 'acctNN') + ' <- ' + frames.join(' <- ')
  fsWho[key] = (fsWho[key] || 0) + 1
}
function printWho(label) {
  if (!fsWho) return
  const top = Object.entries(fsWho).sort((a, b) => b[1] - a[1]).slice(0, 25)
  console.log('  [' + label + ']'); for (const [k, n] of top) console.log('     ' + String(n).padStart(5) + '  ' + k)
  for (const k of Object.keys(fsWho)) delete fsWho[k]
}
for (const k of FS_COUNTED) {
  const orig = fs[k]
  const counted = function () {
    fsCalls[k]++; if (fsWho) noteWho(k, arguments[0])
    const t = process.hrtime.bigint()
    try { return orig.apply(this, arguments) } finally { const d = Number(process.hrtime.bigint() - t) / 1e6; fsTime.ms += d; fsTime[k] = (fsTime[k] || 0) + d }
  }
  if (orig.native) { const nat = orig.native; counted.native = function () { fsCalls[k]++; return nat.apply(this, arguments) } }
  fs[k] = counted
}
const fsSnapshot = () => ({ ...fsCalls, ms: fsTime.ms })

let settings = { claudeCode: {}, claudeswitcher: { root: ROOT } }
const registered = {}
const noop = () => ({ dispose() {} })
const bar = () => ({ show() {}, hide() {}, dispose() {} })
const vscode = {
  env: { appRoot: path.join(ROOT + '-vscode', 'resources', 'app'), clipboard: { writeText: async () => {} }, openExternal: async () => true },
  StatusBarAlignment: { Left: 1, Right: 2 }, ProgressLocation: { Notification: 15 }, ConfigurationTarget: { Global: 1 }, ViewColumn: { Active: -1 },
  ThemeColor: class { constructor(id) { this.id = id } }, ThemeIcon: class { constructor(id) { this.id = id } },
  MarkdownString: class { constructor(v) { this.value = v } },
  Uri: { file: (p) => ({ fsPath: p, toString() { return 'file://' + p } }), parse: (s) => ({ toString() { return String(s) } }) },
  window: {
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
    createStatusBarItem: bar,
    createWebviewPanel: () => ({ webview: { postMessage: async () => true, onDidReceiveMessage: noop, asWebviewUri: (u) => u }, reveal() {}, onDidChangeViewState: noop, onDidDispose: noop, dispose() {} }),
    registerWebviewViewProvider: noop, registerWebviewPanelSerializer: noop,
    onDidChangeWindowState: noop, onDidCloseTerminal: noop,
    showTextDocument: async () => ({}),
    createTerminal: () => ({ processId: Promise.resolve(process.ppid), show() {}, sendText() {}, dispose() {} }),
    showInputBox: async () => undefined, showQuickPick: async () => undefined,
    showInformationMessage: async () => undefined, showWarningMessage: async () => undefined, showErrorMessage: async () => undefined,
    withProgress: async (_o, fn) => fn({ report() {} }, { isCancellationRequested: false }),
    terminals: [],
  },
  commands: {
    registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} } },
    executeCommand: async () => undefined,
  },
  workspace: {
    getConfiguration: (section) => ({
      get: (key) => (settings[section] || {})[key],
      update: async (key, val) => { settings[section] = { ...(settings[section] || {}), [key]: val } },
      inspect: () => undefined,
    }),
    workspaceFolders: [], onDidChangeConfiguration: noop, openTextDocument: async (uri) => ({ uri }),
  },
}
const origLoad = Module._load
Module._load = function (req, parent, isMain) { return req === 'vscode' ? vscode : origLoad.call(this, req, parent, isMain) }

const ext = require('../extension.js')
require('../lib/chatlink')._setForTests({ run: () => [] })
const store = require('../lib/store.js')
const profiles = require('../lib/profiles.js')
const credstore = require('../lib/credstore.js')
const chatPins = require('../lib/chatpins.js')
const trackerLib = require('../lib/tracker.js')
const liveLib = require('../lib/live.js')
const claudeLib = require('../lib/claude.js')

claudeLib.authStatus = () => ({ ok: false, error: 'mocked' })
claudeLib.resolveBin = () => 'C:\\fake\\claude.exe'
ext._test.setUpdateRequest(async () => ({ status: 0, error: 'no network in tests' }))
liveLib.fetchUsage = async () => ({ ok: false, reason: 'mocked offline' })
trackerLib._test.transport.refresh = async (rt) => ({ status: 200, body: JSON.stringify({ access_token: 'AT-' + rt + '-new', refresh_token: rt + '-new', expires_in: 28800 }) })
trackerLib._test.transport.fetchUsage = async () => ({ ok: true, utilization: { limits: [
  { kind: 'session', percent: 12, resets_at: new Date(Date.now() + 3600e3).toISOString() },
  { kind: 'weekly_all', percent: 34, resets_at: new Date(Date.now() + 86400e3).toISOString() },
] } })

let pass = 0, fail = 0
function check(label, cond, extra) {
  if (REPORT_ONLY) return
  if (cond) { pass++; console.log('  PASS  ' + label) } else { fail++; console.log('  FAIL  ' + label + (extra ? '  <- ' + extra : '')) }
}

function watchLoop() {
  let last = Date.now(), worst = 0
  const t = setInterval(() => { const now = Date.now(); worst = Math.max(worst, now - last - 5); last = now }, 5)
  return () => { clearInterval(t); return Math.max(worst, Date.now() - last - 5) }
}
async function measure(label, fn) {
  const s0 = seal.unlocks, o0 = seal.oneOff, w0 = seal.slow
  const f0 = fsSnapshot()
  seal.worst = 0
  const stop = watchLoop()
  const t = Date.now()
  await fn()
  const ms = Date.now() - t
  const stall = stop()
  if (process.env.PERF_TRACE && global.__fsCounts) {
    const top = Object.entries(global.__fsCounts).sort((a, b) => b[1].ms - a[1].ms).slice(0, 6).map(([k, v]) => k + ' ' + v.n + 'x ' + v.ms.toFixed(0) + 'ms').join(', ')
    console.log('  [' + label + '] slept ' + global.__slept + ' ms; ' + top)
    for (const k of Object.keys(global.__fsCounts)) delete global.__fsCounts[k]
    global.__slept = 0
  }
  const fsn = Object.fromEntries(FS_COUNTED.map((k) => [k, fsCalls[k] - f0[k]]))
  fsn.ms = fsTime.ms - f0.ms
  printWho(label)
  return { label, unlocks: seal.unlocks - s0, oneOff: seal.oneOff - o0, held: seal.worst, slow: seal.slow - w0, ms, stall, fs: fsn }
}
const settle = (ms) => new Promise((r) => setTimeout(r, ms || 50))

const N = 21
const DAY = 86400000
const names = Array.from({ length: N }, (_, i) => 'acct' + String(i + 1).padStart(2, '0'))
const credsOf = (i) => ({ claudeAiOauth: { accessToken: 'AT-' + i, refreshToken: 'RT-' + i, expiresAt: Date.now() + 8 * 3600e3,
  refreshTokenExpiresAt: Date.now() + (20 + i) * DAY, subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x', scopes: ['user:inference'] } })
const identityOf = (i) => ({ oauthAccount: { accountUuid: 'uuid-' + i, emailAddress: 'person' + i + '@example.com',
  organizationUuid: 'org-' + i, organizationName: 'Org ' + i, organizationType: 'claude_max' }, userID: 'user-' + i })

async function main() {
  console.log('perf: ' + N + ' saved accounts, a fake unlock takes ' + UNLOCK_MS + ' ms')
  store.ensureRoot(ROOT)
  fs.mkdirSync(profiles.profilesDir(ROOT), { recursive: true })
  for (let i = 0; i < N; i++) {
    const c = credsOf(i), id = identityOf(i), o = id.oauthAccount
    const capturedAt = new Date().toISOString()
    fs.writeFileSync(path.join(profiles.profilesDir(ROOT), names[i] + '.enc'), secrets.protect(Buffer.from(JSON.stringify({ credentials: c, identity: id, capturedAt }))))
    fs.writeFileSync(path.join(profiles.profilesDir(ROOT), names[i] + '.meta.json'), JSON.stringify({ email: o.emailAddress, org: o.organizationName,
      subscription: null, plan: profiles.planOf(o, c), loginExpiresAt: c.claudeAiOauth.refreshTokenExpiresAt, capturedAt, accountUuid: o.accountUuid, orgUuid: o.organizationUuid }))
  }
  fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true })
  credstore.write(null, credsOf(0))
  fs.writeFileSync(path.join(HOME, '.claude.json'), JSON.stringify(identityOf(0)))
  store.setActive(ROOT, names[0])
  chatPins.set(ROOT, '11111111-1111-4111-8111-111111111111', names[3], 'Chat A')
  chatPins.set(ROOT, '22222222-2222-4222-8222-222222222222', names[5], 'Chat B')
  await settle(300)

  ext._test.setTrackerAuto(false)
  ext._test.setLoginAuto(false)
  ext._test.setNoticesInPage(false)
  ext._test.setAsker(async () => undefined)
  const state = new Map()
  dpapi.stop()
  const rows = []
  rows.push(await measure('window start', async () => {
    ext.activate({ subscriptions: [], globalState: { get: (k) => state.get(k), update: async (k, v) => { state.set(k, v) } },
      extensionPath: path.join(__dirname, '..'), globalStorageUri: { fsPath: path.join(ROOT, 'Editor', 'User', 'globalStorage', 'x') } })
    ext._test.setTimedRounds(false)
    await settle(HELPER_START_MS + 300)
  }))
  rows.push(await measure('first rounds after the start', async () => {
    await ext._test.pocketsFreshTick()
    await ext._test.trackerTick({ forcePoll: true })
    ext._test.pageState()
    await settle(300)
  }))
  await settle(2200)

  rows.push(await measure('pass round, nothing changed', () => ext._test.pocketsFreshTick()))
  rows.push(await measure('pass round again, nothing changed', () => ext._test.pocketsFreshTick()))
  rows.push(await measure('page refresh', async () => { ext._test.pageState(); ext._test.refreshAll(); await settle() }))
  rows.push(await measure('limit round (every 15 s)', async () => { await ext._test.checkLimits(); ext._test.keepAliveTick(); ext._test.roomBackCheck(); await settle() }))
  rows.push(await measure('usage cycle (every account read)', () => ext._test.trackerTick({ forcePoll: true })))
  rows.push(await measure('usage cycle (what is due)', () => ext._test.trackerTick()))
  rows.push(await measure('unpin a chat', async () => {
    await chatPins.removeAsync(ROOT, '22222222-2222-4222-8222-222222222222'); await ext._test.syncPins(); ext._test.refreshAll(); await settle()
  }))
  rows.push(await measure('pin a chat', async () => {
    await chatPins.setAsync(ROOT, '22222222-2222-4222-8222-222222222222', names[7], 'Chat B'); await ext._test.syncPins(); ext._test.refreshAll(); await settle()
  }))
  rows.push(await measure('switch to another account', async () => { await registered['claudeswitcher.switchTo'](names[9]); await settle(200) }))
  rows.push(await measure('pass round after the switch', () => ext._test.pocketsFreshTick()))
  rows.push(await measure('identity checks (active, sure, same account)', async () => {
    profiles.activeProfile(ROOT); profiles.activeProfileSure(ROOT); profiles.findSameAccount(ROOT, { accountUuid: 'uuid-4', email: 'person4@example.com', orgUuid: 'org-4' })
  }))
  rows.push(await measure('a renewal\'s write (seal, then read back)', async () => {
    const c = credsOf(4); c.claudeAiOauth.accessToken = 'AT-4-renewed'; c.claudeAiOauth.refreshToken = 'RT-4-renewed'
    profiles.updateCredentials(ROOT, names[4], c)
  }))

  console.log('\n  ' + 'scenario'.padEnd(46) + 'unlocks  one-off  ms     unlocks held the thread  longest stall (any cause)')
  for (const r of rows) console.log('  ' + r.label.padEnd(46) + String(r.unlocks).padEnd(9) + String(r.oneOff).padEnd(9) + String(r.ms).padEnd(7) + (r.held.toFixed(1) + ' ms').padEnd(25) + r.stall + ' ms')
  console.log('\n  ' + 'scenario'.padEnd(46) + FS_COUNTED.map((k) => k.replace('Sync', '').padEnd(10)).join('') + 'all       time in them')
  for (const r of rows) console.log('  ' + r.label.padEnd(46) + FS_COUNTED.map((k) => String(r.fs[k]).padEnd(10)).join('') + String(FS_COUNTED.reduce((a, k) => a + r.fs[k], 0)).padEnd(10) + r.fs.ms.toFixed(0) + ' ms')

  console.log('  average time per call, whole run: ' + FS_COUNTED.map((k) => k.replace('Sync', '') + ' ' + (fsCalls[k] ? (1000 * (fsTime[k] || 0) / fsCalls[k]).toFixed(0) : '-') + ' us').join(', '))
  const byLabel = (l) => rows.find((r) => r.label === l)
  const n = (l) => byLabel(l).unlocks
  check('a pass round with nothing changed unlocks nothing', n('pass round again, nothing changed') === 0, JSON.stringify(byLabel('pass round again, nothing changed')))
  check('a page refresh unlocks nothing', n('page refresh') === 0)
  check('unpin and pin unlock nothing', n('unpin a chat') + n('pin a chat') === 0)
  check('identity checks unlock nothing', n('identity checks (active, sure, same account)') === 0)
  check('the usage round that is due unlocks nothing', n('usage cycle (what is due)') === 0)
  check('a usage cycle reading every account unlocks each saved login once at most', n('usage cycle (every account read)') <= N)
  check('a switch unlocks at most 3 saved logins (the old and new account), not one per saved account', n('switch to another account') <= 3, String(n('switch to another account')))
  check('the pass round after a switch unlocks only what the switch wrote', n('pass round after the switch') <= 2)
  check('a window start unlocks each saved login once at most (the facts warm-up, after the helper is ready)', n('window start') <= N, String(n('window start')))
  check('no one-off run anywhere: every seal and unlock went through the helper', rows.every((r) => r.oneOff === 0), rows.filter((r) => r.oneOff).map((r) => r.label + ': ' + r.oneOff).join('; '))
  const after = rows.filter((r) => r.label !== 'window start')
  check('after the start, unlocks never hold the thread 50 ms in one go (pass and usage rounds, page, pin, unpin, switch, identity, renewal write)',
    after.every((r) => r.held < 50), after.map((r) => r.label + ': ' + r.held.toFixed(1)).join('; '))
  check('at the window start, the only unlock that waits (50 ms or more) is the first, for the helper\'s own start',
    byLabel('window start').slow <= 1, byLabel('window start').slow + ' slow, held ' + byLabel('window start').held.toFixed(1) + ' ms')

  const reads = (l) => byLabel(l).fs.readFileSync
  const all = (l) => FS_COUNTED.reduce((a, k) => a + byLabel(l).fs[k], 0)
  check('a pass round with nothing changed opens few files (no sidecar again)', reads('pass round again, nothing changed') <= 150, String(reads('pass round again, nothing changed')))
  check('a page refresh opens few files, and looks up no real path again and again', reads('page refresh') <= 260 && byLabel('page refresh').fs.realpathSync <= 10,
    reads('page refresh') + ' reads, ' + byLabel('page refresh').fs.realpathSync + ' real paths')
  check('a due usage round opens few files', reads('usage cycle (what is due)') <= 260, String(reads('usage cycle (what is due)')))
  check('a pass round makes under 700 small file calls in all (was 1411)', all('pass round again, nothing changed') < 700, String(all('pass round again, nothing changed')))
  const MAX_HELD = Number(process.env.PERF_MAX_HELD_MS) || 150
  const timed = (name, ok, detail) => {
    if (process.env.CI && !process.env.PERF_MAX_HELD_MS) console.log('  INFO  (CI: reported, not checked) ' + name + (ok ? '' : ' [over]') + '  <- ' + detail)
    else check(name, ok, detail)
  }
  for (const l of ['pass round again, nothing changed', 'page refresh', 'usage cycle (what is due)']) {
    timed(l + ': the thread is never held ' + MAX_HELD + ' ms (was about 500 to 950)', byLabel(l).stall < MAX_HELD, byLabel(l).stall + ' ms')
  }
  timed('window start: held under ' + (HELPER_START_MS + 700) + ' ms, the helper\'s start included (was about 1700)', byLabel('window start').stall < HELPER_START_MS + 700, byLabel('window start').stall + ' ms')

  dpapi.stop()
  let slow0 = seal.slow
  profiles.readPayload(ROOT, names[2])
  check('(control) with the helper stopped, the first unlock waits for its start', seal.slow === slow0 + 1, String(seal.slow - slow0))
  dpapi.stop()
  await registered['claudeswitcher.openAccounts']()
  check('opening the page starts the stopped helper, off the thread', !!dpapi._test.running())
  await settle(HELPER_START_MS + 300)
  slow0 = seal.slow
  profiles.readPayload(ROOT, names[2])
  check('so the first unlock after it (a page action) does not wait', seal.slow === slow0, String(seal.slow - slow0))
  dpapi.stop()
  const s0 = seal.slow
  const sw = await measure('switch with the helper stopped', async () => { await registered['claudeswitcher.switchTo'](names[11]); await settle(200) })
  console.log('  ' + sw.label.padEnd(46) + String(sw.unlocks).padEnd(9) + String(sw.oneOff).padEnd(9) + String(sw.ms).padEnd(7) + (sw.held.toFixed(1) + ' ms').padEnd(25) + sw.stall + ' ms')
  check('a switch with the helper stopped waits for its start without holding the thread: no unlock waits 50 ms', sw.unlocks >= 1 && seal.slow === s0 && sw.oneOff === 0,
    JSON.stringify({ unlocks: sw.unlocks, slow: seal.slow - s0, oneOff: sw.oneOff, held: sw.held }))

  dpapi.stop()
  dpapi._test.cfg.noDoor = true
  const noDoor = await measure('a renewal\'s write, no synchronous door', async () => {
    const c = credsOf(6); c.claudeAiOauth.accessToken = 'AT-6-renewed'; c.claudeAiOauth.refreshToken = 'RT-6-renewed'
    profiles.updateCredentials(ROOT, names[6], c)
  })
  console.log('  ' + noDoor.label.padEnd(46) + String(noDoor.unlocks).padEnd(9) + String(noDoor.oneOff).padEnd(9) + String(noDoor.ms).padEnd(7) + noDoor.held.toFixed(1) + ' ms')
  check('without Atomics.wait the one-off run is used (read, seal, read back), and the write still lands', noDoor.oneOff === 3 && profiles.readPayload(ROOT, names[6]).credentials.claudeAiOauth.refreshToken === 'RT-6-renewed',
    JSON.stringify(noDoor))
  dpapi._test.cfg.noDoor = false

  const projDir = path.join(HOME, '.claude', 'projects', '-z-perf-chats')
  fs.mkdirSync(projDir, { recursive: true })
  const pad = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(2000) }] } })
  const replyLine = (i) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(),
    message: { model: i % 2 ? 'claude-fable-5-2' : 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'text', text: 'ok' }] } }) + '\n'
  const chatFiles = []
  for (let i = 0; i < 30; i++) {
    const f = path.join(projDir, 'perf-chat-' + i + '.jsonl')
    fs.writeFileSync(f, (pad + '\n').repeat(150) + replyLine(i))
    const t = (Date.now() - (i + 1) * 60e3) / 1000
    fs.utimesSync(f, t, t)
    chatFiles.push(f)
  }
  const fdFile = new Map()
  const chatRead = new Map()
  const realOpen = fs.openSync, realRead = fs.readSync
  fs.openSync = function (p) { const fd = realOpen.apply(this, arguments); if (String(p).startsWith(projDir)) fdFile.set(fd, String(p)); else fdFile.delete(fd); return fd }
  fs.readSync = function (fd) { const n = realRead.apply(this, arguments); const f = fdFile.get(fd); if (f) chatRead.set(f, (chatRead.get(f) || 0) + n); return n }
  const chatRows = []
  const readNow = async (label, fn) => { chatRead.clear(); const r = await measure(label, fn); r.chatBytes = new Map(chatRead); chatRows.push(r); return r }
  await readNow('context refresh, 30 chats running (first look)', async () => { ext._test.refreshContext(); await settle() })
  const same = await readNow('context refresh, nothing changed', async () => { ext._test.refreshContext(); await settle() })
  const wrote = []
  for (const f of chatFiles) { const line = replyLine(chatFiles.indexOf(f) + 1); wrote.push(line.length); fs.appendFileSync(f, line) }
  const grew = await readNow('context refresh, each chat wrote a reply', async () => { ext._test.refreshContext(); await settle() })
  const models = await readNow('the models in use (30 chats)', async () => { ext._test.liveChatModels() })
  fs.openSync = realOpen; fs.readSync = realRead
  for (const r of chatRows) {
    const total = [...r.chatBytes.values()].reduce((a, b) => a + b, 0)
    console.log('  ' + r.label.padEnd(52) + (r.ms + ' ms').padEnd(9) + ('stall ' + r.stall + ' ms').padEnd(16) + (Math.round(total / 1024) + ' KB of chat files read').padEnd(30) +
      FS_COUNTED.map((k) => k.replace('Sync', '') + ' ' + r.fs[k]).join(', '))
  }
  check('FL2: 30 chats running, a context refresh with nothing changed reads no chat file again', [...same.chatBytes.values()].every((b) => b === 0), JSON.stringify([...same.chatBytes.values()]))
  const full = [...grew.chatBytes.values()].filter((b) => b > 64 * 1024 + 4096)
  const onlyNew = [...grew.chatBytes.entries()].filter(([f, b]) => b <= wrote[chatFiles.indexOf(f)] + 64)
  check('FL2: after each wrote a reply, at most 12 are read in full as before; the others at most 64 KB, most only what they wrote',
    full.length <= 12 && onlyNew.length >= 10 && grew.chatBytes.size === 30, full.length + ' in full, ' + onlyNew.length + ' only what is new, ' + grew.chatBytes.size + ' read')
  check('FL2: the models of all 30 are known: 15 Fable, 15 Opus (none left out past the 8 listed)',
    (() => { const m = ext._test.liveChatModels(); return m.length === 30 && m.filter((x) => /fable/.test(x)).length === 15 })(), JSON.stringify(ext._test.liveChatModels()))
  check('FL2: the models in use read no chat file and make few small file calls', models.chatBytes.size === 0 && FS_COUNTED.reduce((a, k) => a + models.fs[k], 0) <= 120,
    JSON.stringify(models.fs))
  timed('FL2: a context refresh with 30 chats running, each with a new reply, holds the thread under ' + MAX_HELD + ' ms', grew.stall < MAX_HELD, grew.stall + ' ms')

  ext.deactivate && ext.deactivate()
  if (!REPORT_ONLY) console.log('\nperf: ' + pass + ' passed, ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error(e && e.stack); process.exit(1) })
