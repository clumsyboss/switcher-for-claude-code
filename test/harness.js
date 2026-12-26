require('./fake-security')
const Module = require('module')
const fs = require('fs')
const os = require('os')
const path = require('path')

const TEST_ROOT = path.join(os.tmpdir(), 'cs-test-' + Date.now())

const FAKE_HOME = TEST_ROOT + '-home'
fs.mkdirSync(FAKE_HOME, { recursive: true })
process.env.USERPROFILE = FAKE_HOME
process.env.HOME = FAKE_HOME
delete process.env.CLAUDE_CONFIG_DIR

const q = { input: [], quick: [], info: [], warn: [], error: [], open: [], save: [] }
const infoButtons = []
const warnButtons = []
const errorButtons = []
const progressShown = []
const shift = (a, name) => {
  if (!a.length) throw new Error('harness: no queued response for ' + name)
  return a.shift()
}

let settings = { claudeCode: {}, claudeswitcher: { root: TEST_ROOT } }
const terminals = []
const closeTerminalFns = new Set()
const activeTerminalFns = new Set()
const setActiveTerminal = (t) => { vscode.window.activeTerminal = t; for (const fn of [...activeTerminalFns]) fn(t) }
const closeTerminal = (t) => { for (const fn of [...closeTerminalFns]) fn(t) }
const executed = []
const registered = {}
const messages = []
const bars = []
const panels = []
let viewProvider = null
let panelSerializer = null

function mockWebview() {
  const w = {
    html: '', options: null, cspSource: 'vscode-resource://test', posted: [], handler: null,
    asWebviewUri: (u) => 'vscode-resource://test' + u.fsPath.replace(/\\/g, '/'),
    postMessage: async (m) => { w.posted.push(m); return true },
    onDidReceiveMessage: (fn) => { w.handler = fn; return { dispose() {} } },
  }
  return w
}

const clipboard = { text: null }
const externalOpened = []
const FAKE_APPROOT = path.join(TEST_ROOT + '-vscode', 'resources', 'app')

const vscode = {
  env: { appRoot: FAKE_APPROOT, clipboard: { writeText: async (t) => { clipboard.text = t } },
    openExternal: async (u) => { externalOpened.push(String(u)); return true } },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Global: 1 },
  ViewColumn: { Active: -1 },
  ThemeColor: class { constructor(id) { this.id = id } },
  ThemeIcon: class { constructor(id) { this.id = id } },
  MarkdownString: class { constructor(v) { this.value = v } },
  Uri: { file: (p) => ({ fsPath: p, toString() { return 'file://' + p } }), parse: (s) => ({ toString() { return String(s) } }) },
  window: {
    createOutputChannel: () => ({
      appendLine: (l) => messages.push('OUT: ' + l), show() {}, dispose() {},
    }),
    createStatusBarItem: () => {
      const s = {}
      bars.push(s)
      return {
        show() { s.shown = true },
        hide() { s.shown = false }, dispose() {},
        set text(v) { s.text = v },
        get text() { return s.text },
        set tooltip(v) { s.tooltip = v && v.value ? v.value : v; s.trusted = v && v.isTrusted },
        get tooltip() { return s.tooltip },
        set color(v) { s.color = v },
        get color() { return s.color },
        set backgroundColor(v) { s.bg = v },
        get backgroundColor() { return s.bg },
        set command(v) { s.command = v },
        get command() { return s.command },
        set name(v) { s.name = v },
      }
    },
    createWebviewPanel: (id, title, column, options) => {
      const p = {
        id, title, options, visible: true, webview: mockWebview(), revealed: 0, disposeFns: [],
        reveal() { p.revealed++ },
        onDidChangeViewState: () => ({ dispose() {} }),
        onDidDispose: (fn) => { p.disposeFns.push(fn); return { dispose() {} } },
        dispose() { p.visible = false; p.disposeFns.forEach((f) => f()) },
      }
      panels.push(p)
      return p
    },
    registerWebviewViewProvider: (id, provider) => { viewProvider = { id, provider }; return { dispose() {} } },
    registerWebviewPanelSerializer: (id, serializer) => { panelSerializer = { id, serializer }; return { dispose() {} } },
    showOpenDialog: async () => shift(q.open, 'showOpenDialog'),
    showSaveDialog: async () => shift(q.save, 'showSaveDialog'),
    onDidChangeWindowState: () => ({ dispose() {} }),
    activeTerminal: undefined,
    onDidChangeActiveTerminal: (fn) => { activeTerminalFns.add(fn); return { dispose() { activeTerminalFns.delete(fn) } } },
    onDidCloseTerminal: (fn) => { closeTerminalFns.add(fn); return { dispose() { closeTerminalFns.delete(fn) } } },
    showTextDocument: async () => ({}),
    createTerminal: (opts) => {
      const t = { opts, sent: [], processId: Promise.resolve(process.ppid), show() {}, sendText(s) { t.sent.push(s) }, dispose() { t.disposed = true } }
      terminals.push(t)
      return t
    },
    showInputBox: async () => shift(q.input, 'showInputBox'),
    showQuickPick: async (items) => {
      const want = shift(q.quick, 'showQuickPick')
      if (want === null) return undefined
      const list = await items
      return list.find((i) => (i.name || i) === want || (i.label || '').includes(want)) || want
    },
    showInformationMessage: async (m, ...b) => { messages.push('INFO: ' + m); infoButtons.push({ m, b: b.filter((x) => typeof x === 'string') }); return q.info.length ? q.info.shift() : undefined },
    showWarningMessage: async (m, ...b) => { messages.push('WARN: ' + m); warnButtons.push({ m, b: b.filter((x) => typeof x === 'string') }); return q.warn.length ? q.warn.shift() : undefined },
    showErrorMessage: async (m, ...b) => { messages.push('ERROR: ' + m); errorButtons.push({ m, b: b.filter((x) => typeof x === 'string') }); return q.error.length ? q.error.shift() : undefined },
    withProgress: async (o, fn) => {
      const rec = { title: o && o.title, lines: [] }
      progressShown.push(rec)
      return fn({ report(m) { if (m && m.message) rec.lines.push(m.message) } }, { isCancellationRequested: false })
    },
  },
  commands: {
    registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} } },
    executeCommand: async (id, ...args) => {
      if (id === 'awaydesk.remoteAccess') throw new Error('command \'' + id + '\' not found')
      executed.push({ id, args })
    },
  },
  workspace: {
    getConfiguration: (section) => ({
      get: (key) => (settings[section] || {})[key],
      update: async (key, val) => { settings[section] = { ...(settings[section] || {}), [key]: val } },
      inspect: () => undefined,
    }),
    workspaceFolders: [],
    onDidChangeConfiguration: () => ({ dispose() {} }),
    openTextDocument: async (uri) => ({ uri }),
  },
}

const origLoad = Module._load
Module._load = function (req, parent, isMain) {
  if (req === 'vscode') return vscode
  return origLoad.call(this, req, parent, isMain)
}

const ext = require('../extension.js')
require('../lib/chatlink')._setForTests({ run: () => [] })
const store = require('../lib/store.js')
const liveLib = require('../lib/live.js')
const profiles = require('../lib/profiles.js')
const usageLib = require('../lib/usage.js')
const windowsLib = require('../lib/windows.js')
const trackerLib = require('../lib/tracker.js')
const editionLib = require('../lib/edition.js')
const moveLib = require('../lib/movefile.js')

const claudeLib = require('../lib/claude.js')
let authMock = { ok: false, error: 'mocked' }
claudeLib.authStatus = () => authMock
claudeLib.resolveBin = () => 'C:\\fake\\claude.exe'
ext._test.setLoginPollMs(20)
const updateAsks = []
ext._test.setUpdateRequest(async (o) => { updateAsks.push(o); return { status: 0, error: 'no network in tests' } })
const queueAsker = async (spec, list) => spec.kind === 'pick'
  ? vscode.window.showQuickPick(list, { placeHolder: spec.placeholder })
  : spec.kind === 'confirm' && spec.buttons
    ? vscode.window[spec.tone === 'info' ? 'showInformationMessage' : 'showWarningMessage'](
      spec.title + (spec.message ? ' | ' + spec.message : ''), { modal: true }, ...spec.buttons)
    : spec.kind === 'confirm'
      ? ((await vscode.window.showInformationMessage(spec.title + (spec.message ? ' | ' + spec.message : ''), spec.confirmLabel)) === spec.confirmLabel || undefined)
      : vscode.window.showInputBox({ prompt: spec.prompt, value: spec.value, password: spec.password })
ext._test.setAsker(queueAsker)
ext._test.setNoticesInPage(false)

const chatPinsLib = require('../lib/chatpins.js')
const healthCheckLib = require('../lib/health.js')
const loginsLib = require('../lib/logins.js')
const DAY = 86400000

const signinQ = []
const signins = []
function writeSignin(dir, who) {
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: who.email, organizationName: 'Acme', accountUuid: who.uuid } }))
  credstore.write(dir, { claudeAiOauth: { accessToken: 'AT-' + who.rt, refreshToken: who.rt,
    expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + who.days * DAY } })
}
ext._test.setSigninStart((o) => {
  let finish
  const done = new Promise((r) => { finish = r })
  const h = { o, codes: [], cancelled: false, done, url: Promise.resolve('https://example.invalid/x'),
    sendCode(c) { h.codes.push(c) },
    cancel() { h.cancelled = true; finish({ ok: false, reason: 'cancelled' }) } }
  h.as = (who) => { writeSignin(o.configDir, who); finish({ ok: true, email: who.email, accountUuid: who.uuid }) }
  h.fail = (reason) => finish({ ok: false, reason })
  signins.push(h)
  const next = signinQ.shift()
  if (next && next.fail) setTimeout(() => h.fail(next.fail), 5)
  else if (next && !next.hold) setTimeout(() => h.as(next), 5)
  return h
})

function givePinning(name, email, uuid, rt, days) {
  const dir = loginsLib.dirFor(TEST_ROOT, name)
  fs.mkdirSync(dir, { recursive: true })
  const expiresAt = Date.now() + days * DAY
  credstore.write(dir, { claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: expiresAt } })
  fs.writeFileSync(loginsLib.metaFile(TEST_ROOT, name), JSON.stringify({ v: 1, expiresAt, email, accountUuid: uuid }))
  return expiresAt
}
function dropPinning(name) {
  const dir = loginsLib.dirFor(TEST_ROOT, name)
  credstore.remove(dir)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(loginsLib.metaFile(TEST_ROOT, name), { force: true })
}
const daysOf = (t) => Math.round((t - Date.now()) / DAY * 10) / 10

let nextFetch = { ok: false, reason: 'mocked offline' }
let fetchCount = 0
liveLib.fetchUsage = async () => {
  fetchCount++
  return nextFetch.raw ? liveLib.interpret(nextFetch.raw) : nextFetch
}
const trackerCalls = []
trackerLib._test.transport.refresh = async (rt) => {
  trackerCalls.push('refresh:' + rt)
  return { status: 200, body: JSON.stringify({ access_token: 'AT-' + rt + '-new', refresh_token: rt + '-new', expires_in: 28800 }) }
}
trackerLib._test.transport.fetchUsage = async (token) => {
  trackerCalls.push('usage:' + token)
  return { ok: true, utilization: { limits: [
    { kind: 'session', percent: 12, resets_at: new Date(Date.now() + 3600e3).toISOString() },
    { kind: 'weekly_all', percent: 34, resets_at: new Date(Date.now() + 86400e3).toISOString() },
  ] } }
}

let pass = 0, fail = 0
if (process.env.HARNESS_SHOW_OUT) {
  const push = messages.push.bind(messages)
  messages.push = (...a) => { for (const m of a) console.log('    | ' + (Date.now() % 1e7) + ' ' + String(m).slice(0, 300)); return push(...a) }
  const dp = require('../lib/dpapi.js')
  for (const k of ['protect', 'unprotect']) {
    const f = dp[k]
    dp[k] = function (...args) {
      const t = Date.now()
      const done = (e) => console.log('    | ' + (Date.now() % 1e7) + ' dpapi.' + k + ' ' + (Date.now() - t) + ' ms ' +
        (e ? 'FAILED ' + ((e && e.code) || '') + ' ' + String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 160) : 'ok'))
      let r
      try { r = f.apply(this, args) } catch (e) { done(e); throw e }
      if (r && typeof r.then === 'function') return r.then((v) => { done(null); return v }, (e) => { done(e); throw e })
      done(null)
      return r
    }
  }
}
if (process.env.HARNESS_STOP_AT) {
  const said = console.log.bind(console)
  console.log = (...a) => {
    if (typeof a[0] === 'string' && a[0].startsWith('\n-- ') && a[0].includes(process.env.HARNESS_STOP_AT)) {
      said('\n===== stopped at "' + process.env.HARNESS_STOP_AT + '": ' + pass + ' passed, ' + fail + ' failed =====')
      process.exit(fail ? 1 : 0)
    }
    return said(...a)
  }
}
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label) }
  else { fail++; console.log('  FAIL  ' + label + (extra ? '  <- ' + extra : '')) }
}
const tick = () => new Promise((r) => setTimeout(r, 30))
const nextKeychainSecond = () => { require('../lib/fsx').sleepSync(process.platform === 'darwin' ? 1005 - (Date.now() % 1000) : 20) }
const cmdOf = (t) => (t && t.opts && Array.isArray(t.opts.shellArgs) ? t.opts.shellArgs.join(' ') : '')
const iso = (ms) => new Date(Date.now() + ms).toISOString()

const CLAUDE_DIR = path.join(FAKE_HOME, '.claude')
const credstore = require('../lib/credstore.js')
const readLive = () => credstore.read(null)
function setLiveChangedAt(ms) {
  if (credstore.usesKeychain()) return require('./fake-security').setChangedAt(credstore.service(null), credstore.account(), ms)
  const t = new Date(ms)
  fs.utimesSync(credstore.filePath(null), t, t)
}
function writeLive(obj, opts) {
  const r = credstore.write(null, obj, opts)
  profiles.liveCredentials(undefined, true)
  return r
}
const LIVE_CFG = path.join(FAKE_HOME, '.claude.json')
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

function signInLive(email, uuid, rt, expiresInMs) {
  fs.mkdirSync(CLAUDE_DIR, { recursive: true })
  writeLive({
    claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + expiresInMs },
  })
  const prev = fs.existsSync(LIVE_CFG) ? readJson(LIVE_CFG) : {}
  fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...prev,
    oauthAccount: { emailAddress: email, organizationName: 'Acme', accountUuid: uuid } }))
}

function finishStagedLogin(name, email, uuid, rt) {
  const dir = path.join(TEST_ROOT, 'accounts', name)
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: email, organizationName: 'Acme', accountUuid: uuid } }))
  fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3 } }))
  return dir
}

async function main() {
  console.log('test root:', TEST_ROOT)

  console.log('\n-- activate: older per-window / machine-wide setups are migrated --')
  store.ensureRoot(TEST_ROOT)
  store.setMode(TEST_ROOT, 'window')
  settings.claudeCode.environmentVariables = [
    { name: 'CLAUDE_CONFIG_DIR', value: 'C:\\old\\per-window' }, { name: 'KEEP_ME', value: 'yes' }]
  signInLive('work@example.com', 'uuid-w', 'RT-WORK', 30 * 60e3)
  const mainState = new Map()
  const ctx = { subscriptions: [], globalState: { get: (k) => mainState.get(k), update: async (k, v) => { mainState.set(k, v) } },
    extensionPath: path.join(__dirname, '..'), globalStorageUri: { fsPath: path.join(TEST_ROOT, 'SomeEditor', 'User', 'globalStorage', 'publisher.switcher') } }
  q.warn.push('Clear It')
  ext._test.setTrackerAuto(false)
  ext._test.setLoginAuto(false)
  ext.activate(ctx)
  await tick()
  check('root directory created', fs.existsSync(TEST_ROOT))
  {
    const ed = require('../lib/editors.js').read(TEST_ROOT)
    check('activation records this editor\'s User folder and the switcher\'s folder, for the uninstall script',
      ed.length === 1 && ed[0].user === path.join(TEST_ROOT, 'SomeEditor', 'User') && require('../lib/editors.js').same(ed[0].ext, path.join(__dirname, '..')), JSON.stringify(ed))
  }
  check('a machine-wide CLAUDE_CONFIG_DIR is only cleared after asking (M7)',
    messages.some((m) => m.startsWith('WARN: Claude Code is set to use CLAUDE_CONFIG_DIR=')))
  const manifestIds = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
    .contributes.commands.map((c) => c.command.replace('claudeswitcher.', ''))
  check('the experimental build registers every command in the manifest',
    Object.keys(registered).map((i) => i.replace('claudeswitcher.', '')).sort().join(',') ===
      manifestIds.slice().sort().join(','), Object.keys(registered).join(','))
  check('none of the removed commands exist',
    ['switchAccount', 'newChatAs', 'newTerminalAs', 'usePerWindowAccounts', 'useMachineWideAccount',
      'backup', 'restore', 'renameAccount', 'setAccountIcon', 'globalImport', 'removeAccount']
      .every((c) => !registered['claudeswitcher.' + c]))
  check('an old per-window mode is put back on the global switcher', store.getMode(TEST_ROOT) === 'login')
  check('a machine-wide CLAUDE_CONFIG_DIR is cleared (it would override pins)',
    !settings.claudeCode.environmentVariables.some((e) => e.name === 'CLAUDE_CONFIG_DIR'))
  check('other Claude Code variables are kept', settings.claudeCode.environmentVariables.some((e) => e.name === 'KEEP_ME'))
  check('the sidebar view is registered', viewProvider && viewProvider.id === 'claudeswitcher.accountsView')

  console.log('\n-- status bar before the live login is saved --')
  check('names the live login', (bars[0].text || '').includes('work@example.com'), bars[0].text)
  check('warns it is not saved', !!bars[0].bg && /warning/i.test(bars[0].bg.id))
  check('clicking it opens the switcher (the page; the command itself is a quick switch list)', !!bars[0].command && bars[0].command.command === 'claudeswitcher.globalSwitch' && bars[0].command.arguments[0] === 'page')
  check('its hover says the switch is for every unpinned window, with no page link',
    /every window that isn't pinned/.test(String(bars[0].tooltip)) && !String(bars[0].tooltip).includes('command:'))
  check('five items: account, usage, main days, pinning days and, in experimental, context', bars.length === 5, bars.length)
  check('a new install gets the first-run checklist', ext._test.pageState().checklist === true)

  console.log('\n-- Add Account: save the login you are signed in to --')
  q.quick.push('Save the account'); q.input.push('work'); q.info.push(undefined)
  await registered['claudeswitcher.globalAdd']()
  check('saved as a profile', profiles.exists(TEST_ROOT, 'work'))
  check('it is now the live account', profiles.activeProfile(TEST_ROOT) === 'work')
  check('status bar shows it, no warning', (bars[0].text || '').includes('work') && !bars[0].bg, bars[0].text)
  usageLib.writeLiveCache(TEST_ROOT, null, { limits: [] }, Date.now() + 29.5 * 86400000)
  ext._test.refreshAll()
  check('the account item is just its name: the days have their own item', /work$/.test(bars[0].text || ''), bars[0].text)
  check('the days item reads 29d', bars[2].text === '29d' && bars[2].shown && !bars[2].color, bars[2].text)
  check('its hover: Main login: 29 days left.', String(bars[2].tooltip) === 'Main login: 29 days left.', bars[2].tooltip)
  check('no pinning login, no pin days', !bars[3].shown)
  check('the account hover still has the date', /Login: sign in again by .+ \(29 days left\)\./.test(String(bars[0].tooltip)))
  usageLib.writeLiveCache(TEST_ROOT, null, { limits: [] }, Date.now() + 3.5 * 86400000)
  ext._test.refreshAll()
  check('under 5 days the days are amber', bars[2].text === '3d' && bars[2].color && /warning/i.test(bars[2].color.id), bars[2].text)
  usageLib.writeLiveCache(TEST_ROOT, null, { limits: [] }, Date.now() - 60e3)
  ext._test.refreshAll()
  check('an ended login says so, in red', bars[2].text === 'ended' && bars[2].color && /error/i.test(bars[2].color.id) &&
    /Login expired on/.test(String(bars[0].tooltip)), bars[2].text)
  fs.rmSync(usageLib.cachePathForKey(TEST_ROOT, usageLib.accountKey(null)), { force: true })
  ext._test.refreshAll()

  console.log('\n-- Add Account: sign a new account in, in the page --')
  signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D', days: 20.5 })
  q.quick.push('Sign in to another account'); q.input.push('dana')
  q.warn.push({ value: 'No thank you', checked: true })
  await registered['claudeswitcher.globalAdd']()
  let si = signins[signins.length - 1]
  check('the sign-in ran in a throwaway folder inside the switcher',
    si && path.dirname(si.o.configDir) === path.join(TEST_ROOT, 'accounts') && path.basename(si.o.configDir).startsWith('.signin-'), si && si.o.configDir)
  check('with Claude Code\'s .exe', si && si.o.bin === 'C:\\fake\\claude.exe')
  check('a new account has no email to fill in', si && !si.o.email)
  check('the live login is untouched while signing in', readLive().claudeAiOauth.refreshToken === 'RT-WORK')
  check('completed login added under the name typed', profiles.exists(TEST_ROOT, 'dana'))
  check('the throwaway folder is gone', !fs.existsSync(si.o.configDir))
  check('the pop-up says it was added, with no second login offered',
    messages.some((m) => m.startsWith('WARN: Your account has been successfully added')))
  check('the sign-in pop-up is closed', !ext._test.openAsks().some((a) => a.spec.kind === 'signin'))
  check('no second login is offered, so its "Don\'t ask again" pref is untouched', ext._test.pageState().prefs.askSecondLogin === true)
  check('its login end date is known', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 20.5) < 0.1)

  console.log('\n-- the sign-in pop-up: link, Copy, code, Cancel --')
  signinQ.push({ hold: true })
  q.quick.push('Sign in to another account'); q.input.push('')
  const held = registered['claudeswitcher.globalAdd']()
  await tick(); await tick()
  si = signins[signins.length - 1]
  let ask = ext._test.openAsks().find((a) => a.spec.kind === 'signin')
  check('a signin pop-up is open, with the link', ask && ask.spec.url === 'https://example.invalid/x' && ask.spec.stage === 'waiting', ask && JSON.stringify(ask.spec))
  await ext._test.onPageMessage({ type: 'copy', text: ask.spec.url })
  check('Copy puts the link on the clipboard', clipboard.text === 'https://example.invalid/x')
  await ext._test.onPageMessage({ type: 'signinCode', id: ask.id, code: '  pasted-code  ' })
  check('a pasted code goes to the sign-in, trimmed', si.codes.length === 1 && si.codes[0] === 'pasted-code')
  ask = ext._test.openAsks().find((a) => a.spec.kind === 'signin')
  check('and the pop-up shows it is checking', ask && ask.spec.stage === 'checking')
  si.fail('exited')
  await tick(); await tick()
  ask = ext._test.openAsks().find((a) => a.spec.kind === 'signin')
  check('a wrong code starts again, with a message', signins[signins.length - 1] !== si && ask && /didn't work/.test(ask.spec.error || ''))
  si = signins[signins.length - 1]
  await ext._test.onPageMessage({ type: 'answer', id: ask.id, cancel: true })
  await held
  check('Cancel stops the sign-in', si.cancelled)
  check('and leaves no throwaway folder', !fs.existsSync(si.o.configDir))
  check('no account was added', profiles.list(TEST_ROOT).length === 2)
  signinQ.push({ fail: 'timed out' })
  q.quick.push('Sign in to another account'); q.input.push('')
  await registered['claudeswitcher.globalAdd']()
  check('a sign-in that times out says so', messages.some((m) => /took too long/.test(m)))

  console.log('\n-- signing in to an account you already have renews it --')
  signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D2', days: 30.5 })
  q.quick.push('Sign in to another account'); q.input.push('second-dev')
  await registered['claudeswitcher.globalAdd']()
  check('not saved twice under a new name', !profiles.exists(TEST_ROOT, 'second-dev') && profiles.list(TEST_ROOT).length === 2)
  check('the new login is dana\'s main one', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 30.5) < 0.1)
  let pin = loginsLib.readMeta(TEST_ROOT, 'dana')
  check('the previous one is kept for pinning', pin && Math.abs(daysOf(pin.expiresAt) - 20.5) < 0.1, JSON.stringify(pin))
  check('"Account added for pinning!", with the real days',
    messages.some((m) => m.startsWith('WARN: Account added for pinning! | ') && /from 20 days to ~30 days/.test(m)))
  check('the wrapper list knows the pinning login', !!loginsLib.wrapperLogin(TEST_ROOT, 'dana'))

  console.log('\n-- Add account for pinning --')
  signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D3', days: 40.5 })
  q.warn.push({ value: 'Done', checked: true })
  await ext._test.onPageMessage({ type: 'addPinning', name: 'dana' })
  await tick()
  si = signins[signins.length - 1]
  check('no name pop-up; the sign-in has dana\'s email filled in', si.o.email === 'dana@example.com')
  check('congratulations', messages.some((m) => m.startsWith('WARN: Account added for pinning! | Congratulations! dana can now pin')))
  check('ticked: the new login becomes main', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 40.5) < 0.1)
  pin = loginsLib.readMeta(TEST_ROOT, 'dana')
  check('and the old main keeps pinning going', pin && Math.abs(daysOf(pin.expiresAt) - 30.5) < 0.1, JSON.stringify(pin))
  signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D4', days: 50.5 })
  q.warn.push({ value: 'Done', checked: false })
  await ext._test.onPageMessage({ type: 'addPinning', name: 'dana' })
  await tick()
  check('unticked: main stays', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 40.5) < 0.1)
  pin = loginsLib.readMeta(TEST_ROOT, 'dana')
  check('and the new login is for pinning', pin && Math.abs(daysOf(pin.expiresAt) - 50.5) < 0.1, JSON.stringify(pin))
  signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D5', days: 60.5 })
  q.warn.push({ value: null, closed: true, checked: false })
  await ext._test.onPageMessage({ type: 'addPinning', name: 'dana' })
  await tick()
  check('unticked and closed with ✕: main stays', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 40.5) < 0.1)
  pin = loginsLib.readMeta(TEST_ROOT, 'dana')
  check('and the new login is for pinning', pin && Math.abs(daysOf(pin.expiresAt) - 60.5) < 0.1, JSON.stringify(pin))
  signinQ.push({ email: 'finn@example.com', uuid: 'uuid-f', rt: 'RT-F', days: 30.5 })
  q.warn.push({ value: 'Done', text: 'Finn' })
  await ext._test.onPageMessage({ type: 'addPinning', name: 'dana' })
  check('a different account becomes a card of its own', profiles.exists(TEST_ROOT, 'finn') &&
    ext._test.pageState().accounts.some((a) => a.name === 'finn' && a.label === 'Finn'))
  check('dana\'s pinning login is unchanged', Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'dana').expiresAt) - 60.5) < 0.1)
  check('finn got no pinning login', !loginsLib.readMeta(TEST_ROOT, 'finn'))
  check('the pop-up says what happened', messages.some((m) => m.startsWith('WARN: A second account was added | You signed in as finn@example.com')))
  await ext._test.onPageMessage({ type: 'setting', key: 'askSecondLogin', value: true })
  check('the offer can be turned on again from the settings', ext._test.pageState().prefs.askSecondLogin === true)
  chatPinsLib.set(TEST_ROOT, 'f0f0f0f0-1111', 'finn', 'Finn chat')
  const pinsHeld = require('../lib/locks.js').tryAcquire(TEST_ROOT, 'chat-pins', 10000)
  ext._test.forgetTimings(400, 200)
  q.warn.push('Forget')
  const fMsgs = messages.length
  await ext._test.onPageMessage({ type: 'forget', name: 'finn' })
  check('Forget removes an account', !profiles.exists(TEST_ROOT, 'finn'))
  check('Forget with the chat pins busy says what is left, and that it tries again',
    messages.slice(fMsgs).some((m) => /^WARN: Forgot "Finn", but couldn't remove its chat pins yet .*tries again in a minute/.test(m)) &&
    !messages.slice(fMsgs).some((m) => /^INFO: Forgot "?Finn"?\./.test(m)), messages.slice(fMsgs).join(' / '))
  pinsHeld()
  for (let i = 0; i < 40 && chatPinsLib.read(TEST_ROOT).some((p) => p.name === 'finn'); i++) await new Promise((r) => setTimeout(r, 50))
  check('and the chat pins are removed when tried again', !chatPinsLib.read(TEST_ROOT).some((p) => p.name === 'finn'))
  {
    const finnBlob = path.join(TEST_ROOT, 'profiles', 'finn.enc')
    fs.copyFileSync(path.join(TEST_ROOT, 'profiles', 'dana.enc'), finnBlob)
    chatPinsLib.set(TEST_ROOT, 'f1f1f1f1-2222', 'finn', 'Old finn chat')
    const held = require('../lib/locks.js').tryAcquire(TEST_ROOT, 'chat-pins', 10000)
    q.warn.push('Forget')
    await ext._test.onPageMessage({ type: 'forget', name: 'finn' })
    fs.copyFileSync(path.join(TEST_ROOT, 'profiles', 'dana.enc'), finnBlob)
    held()
    chatPinsLib.set(TEST_ROOT, 'f2f2f2f2-3333', 'finn', 'New finn chat')
    for (let i = 0; i < 40 && chatPinsLib.read(TEST_ROOT).some((p) => p.id === 'f1f1f1f1-2222'); i++) await new Promise((r) => setTimeout(r, 50))
    const pinsNow = chatPinsLib.read(TEST_ROOT)
    check('RF-3: a retry after the name was saved again still removes the forgotten account\'s chat pins, and keeps the new one\'s',
      !pinsNow.some((p) => p.id === 'f1f1f1f1-2222') && pinsNow.some((p) => p.id === 'f2f2f2f2-3333' && p.name === 'finn'), JSON.stringify(pinsNow))
    chatPinsLib.remove(TEST_ROOT, 'f2f2f2f2-3333')
    profiles.remove(TEST_ROOT, 'finn')
    await ext._test.syncPins()
  }
  ext._test.forgetTimings(60000, undefined)

  console.log('\n-- a login interrupted by a reload is rescued on startup --')
  store.addAccount(TEST_ROOT, 'late')
  finishStagedLogin('late', 'late@example.com', null, 'RT-L')
  const rescued = ext._test.syncStagedLogins()
  check('startup sync adds it', rescued.includes('late') && profiles.exists(TEST_ROOT, 'late'), JSON.stringify(rescued))
  check('running it again changes nothing', ext._test.syncStagedLogins().length === 0)
  store.addAccount(TEST_ROOT, 'halfway')
  fs.writeFileSync(path.join(TEST_ROOT, 'accounts', 'halfway', '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'RT-H' } }))
  ext._test.syncStagedLogins()
  check('a half-written login waits for its identity', !profiles.exists(TEST_ROOT, 'halfway'))

  console.log('\n-- switching keeps every chat where it was --')
  fs.mkdirSync(path.join(CLAUDE_DIR, 'projects', 'C--repo'), { recursive: true })
  fs.writeFileSync(path.join(CLAUDE_DIR, 'projects', 'C--repo', 'chat.jsonl'), 'precious\n')
  q.info.push('Not Now')
  await ext._test.onPageMessage({ type: 'switch', name: 'dana' })
  check('the live login is now dana', readLive().claudeAiOauth.refreshToken === 'RT-D3')
  check('identity swapped', readJson(LIVE_CFG).oauthAccount.emailAddress === 'dana@example.com')
  check('the chat is exactly where it was', fs.readFileSync(path.join(CLAUDE_DIR, 'projects', 'C--repo', 'chat.jsonl'), 'utf8') === 'precious\n')
  check('the account switched away from was re-saved first',
    profiles.readPayload(TEST_ROOT, 'work').credentials.claudeAiOauth.refreshToken === 'RT-WORK')
  await registered['claudeswitcher.globalSwitch']('page')
  check('clicking the account in the status bar opens the Accounts page (no list at the top)', panels.length === 1)
  await registered['claudeswitcher.globalSwitch']('page')
  check('and clicking it again brings the same page to the front', panels.length === 1 && panels[0].revealed >= 1)
  panels[0].dispose()

  console.log('\n-- usage meter --')
  const cfg = readJson(LIVE_CFG)
  cfg.cachedUsageUtilization = {
    fetchedAtMs: Date.now() - 120000,
    utilization: {
      limits: [
        { kind: 'session', percent: 36, resets_at: iso(3600e3) },
        { kind: 'weekly_all', percent: 57, resets_at: iso(2 * 86400e3) },
        { kind: 'weekly_scoped', percent: 53, resets_at: iso(2 * 86400e3), scope: { model: { display_name: 'Fable' } } },
      ],
      extra_usage: { is_enabled: true, used_credits: 3670, monthly_limit: 12500, utilization: 29.36, decimal_places: 2 },
    },
  }
  fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
  ext._test.refreshAll()
  check('reads 5h session · F fable · W weekly (S47)', bars[1].text === '$(pulse) 5h 36% · F 53% · W 57%', bars[1].text)
  check('tooltip names the scoped model', String(bars[1].tooltip).includes('| Fable |'))
  check('tooltip includes extra usage in dollars', String(bars[1].tooltip).includes('$36.70 of $125.00'))
  check('no warning colour below 80%', !bars[1].bg)
  cfg.cachedUsageUtilization.utilization.limits[0].percent = 97
  fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
  q.warn.push(undefined)
  await registered['claudeswitcher.refreshUsage']()
  check('turns red at 97%', !!bars[1].bg && /error/i.test(bars[1].bg.id))

  console.log('\n-- live usage refresh --')
  nextFetch = { ok: true, utilization: { limits: [
    { kind: 'session', percent: 11, resets_at: iso(3600e3) },
    { kind: 'weekly_all', percent: 22, resets_at: iso(86400e3) },
    { kind: 'weekly_scoped', percent: 33, resets_at: iso(86400e3), scope: { model: { display_name: 'Fable' } } },
  ] } }
  await registered['claudeswitcher.refreshUsage']()
  check('bar shows the LIVE numbers', bars[1].text === '$(pulse) 5h 11% · F 33% · W 22%', bars[1].text)
  check('cached under our own dir, not in .claude.json', fs.existsSync(usageLib.cachePath(TEST_ROOT, null)) &&
    readJson(LIVE_CFG).cachedUsageUtilization.utilization.limits[0].percent === 97)
  nextFetch = { ok: false, reason: 'mocked 401' }
  q.warn.push(undefined)
  await registered['claudeswitcher.refreshUsage']()
  check('a failed refresh keeps the figures', bars[1].text === '$(pulse) 5h 11% · F 33% · W 22%', bars[1].text)
  nextFetch = { raw: { status: 200, body: '{}', headers: {} } }
  q.warn.push(undefined)
  await registered['claudeswitcher.refreshUsage']()
  check('a 200 with no usage in it keeps them too', bars[1].text === '$(pulse) 5h 11% · F 33% · W 22%')
  nextFetch = { raw: { status: 429, body: '', headers: { 'retry-after': '120' } } }
  q.warn.push(undefined)
  const sent = fetchCount
  await registered['claudeswitcher.refreshUsage']()
  check('a 429 is reported with the wait', messages.some((m) => m.includes('rate-limiting') && m.includes('2 min')))
  q.info.push(undefined)
  await registered['claudeswitcher.refreshUsage']()
  check('and clicking again during the pause sends nothing', fetchCount === sent + 1, String(fetchCount - sent))
  nextFetch = { ok: false, reason: 'mocked offline' }

  console.log('\n-- all-accounts tracker, in the usage meter\'s hover --')
  await ext._test.trackerTick()
  const acctBar = bars[1]
  check('the meter still shows this window\'s account', /^\$\(pulse\) 5h \d+% · F \d+% · W \d+%$/.test(acctBar.text || ''), acctBar.text)
  check('a saved login that is due was renewed in the background', trackerCalls.includes('refresh:RT-WORK'), trackerCalls.join(','))
  check('and its usage read with the renewed token', trackerCalls.includes('usage:AT-RT-WORK-new'), trackerCalls.join(','))
  check('the live account was never renewed', !trackerCalls.some((c) => c.startsWith('refresh:RT-D')))
  const rawTip = String(acctBar.tooltip || '')
  const GAP = '  ​'
  check('a gap of about 10px after the 5-hour and Weekly columns, kept from Markdown\'s trimming',
    rawTip.includes('| 5-hour' + GAP + ' | Weekly' + GAP + ' | Fable |') &&
    rawTip.split('\n').slice(2).every((row) => row.split(' | ').slice(2, 4).every((c) => c.endsWith(GAP))))
  const tip = rawTip.split(GAP).join('')
  check('the hover lists every saved account', ['work', 'dana', 'late'].every((n) => tip.includes(n)), tip)
  check('with exactly: 5-hour, weekly and Fable', tip.includes('| | Account | 5-hour | Weekly | Fable |'))
  check('5-hour and weekly show the time left in brackets', /\| 12% \((1h|59m|60m)\) \| 34% \((1d|23h 5\dm)\) \|/.test(tip), tip)
  check('Fable is just a percentage', /\*\*dana\*\* \| 11% \(\d+[hm]\) \| 22% \(\d+[dh]\) \| 33% \|/.test(tip), tip)
  check('the account this window uses is ticked', /\| \$\(check\) \| \*\*dana\*\*/.test(tip), tip)
  check('names are switch links that say the switch is for every unpinned window',
    tip.includes('command:claudeswitcher.switchTo?') &&
    tip.includes('Click to update every account.  \nClick a name to switch to that account globally.  \n_(pinned folders are unaffected)_'))
  check('no page link and no legend', !tip.includes('openAccounts') && !/most room|=/.test(tip.replace(/\(command:[^)]*\)/g, '')))
  check('no em dashes', !/\u2014/.test(tip))
  check('clicking the meter updates every account', acctBar.command === 'claudeswitcher.refreshAllAccounts')
  const startLink = (n) => 'command:claudeswitcher.startSession?' + encodeURIComponent(JSON.stringify([n]))
  check('a ▶ to start a 5-hour session sits next to an account with no session running', rawTip.includes(startLink('late')), rawTip)
  check('but not next to the live account, nor one whose session is already running',
    !rawTip.includes(startLink('dana')) && !rawTip.includes(startLink('work')))
  check('and the hover allows that command', bars[1].trusted && bars[1].trusted.enabledCommands.includes('claudeswitcher.startSession'))
  const renewsBefore = trackerCalls.filter((c) => c.startsWith('refresh:')).length
  const before = trackerCalls.length
  await registered['claudeswitcher.refreshAllAccounts']()
  check('an update re-reads accounts whose figures were fresh', trackerCalls.slice(before).some((c) => c.startsWith('usage:')))
  check('but never renews a login that is not due', trackerCalls.filter((c) => c.startsWith('refresh:')).length === renewsBefore)
  await registered['claudeswitcher.switchTo']('no-such-account')
  await registered['claudeswitcher.switchTo']({ not: 'a name' })
  check('links to unknown or malformed names do nothing', readLive().claudeAiOauth.refreshToken === 'RT-D3')
  settings.claudeswitcher.trackAllAccounts = false
  ext._test.refreshAll()
  const offTip = String(acctBar.tooltip || '')
  check('with tracking off, the hover shows just this window\'s account', offTip.includes('dana') && !offTip.includes('work'), offTip)
  settings.claudeswitcher.trackAllAccounts = true
  ext._test.refreshAll()

  console.log('\n-- the Accounts page: a tab --')
  await registered['claudeswitcher.openAccounts']()
  const panel = panels[panels.length - 1]
  const html = panel.webview.html
  check('opens as an editor tab', panels.length === 2 && panel.title === 'Claude Accounts')
  check('scripts are enabled only for the extension\'s own files',
    panel.options.enableScripts === true && panel.options.localResourceRoots.every((r) => r.fsPath.startsWith(path.resolve(__dirname, '..')) || r.fsPath.includes('out')))
  check('its security policy allows nothing from the network', /default-src 'none'/.test(html) && !/https?:\/\//.test(html))
  check('scripts run only with this page\'s nonce', /script-src 'nonce-[A-Za-z0-9]+'/.test(html) &&
    (html.match(/<script nonce=/g) || []).length === 2)
  check('the page is the tab layout', html.includes('layout-tab'))
  check('the tab has an icon for light themes and one for dark', panel.iconPath && panel.iconPath.light && panel.iconPath.dark &&
    fs.existsSync(panel.iconPath.light.fsPath) && fs.existsSync(panel.iconPath.dark.fsPath) &&
    panel.iconPath.light.fsPath !== panel.iconPath.dark.fsPath)
  check('no codicon font when VS Code has none to offer', !html.includes('@font-face'))
  await panel.webview.handler({ type: 'ready' })
  let st = panel.webview.posted[panel.webview.posted.length - 1]
  check('ready -> the page gets its state', st && st.type === 'state' && Array.isArray(st.state.accounts))
  const names = st.state.accounts.map((a) => a.name).sort().join(',')
  check('one card per saved account', names === 'dana,late,work', names)
  check('the live account is marked', st.state.accounts.find((a) => a.name === 'dana').active === true)
  check('a saved account carries its 5h and weekly figures', st.state.accounts.find((a) => a.name === 'work').session.percent === 12)
  check('the state never carries a token', !/RT-|AT-|accessToken|refreshToken/.test(JSON.stringify(st.state)))

  console.log('\n-- the Accounts page: every action is checked first --')
  const postedBefore = panel.webview.posted.length
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', icon: 'briefcase' })
  check('edit renames', store.displayOf(TEST_ROOT, 'work').label === 'Work / Acme')
  check('and sets the icon', store.displayOf(TEST_ROOT, 'work').icon === 'briefcase')
  check('and the page gets the new state', panel.webview.posted.length > postedBefore &&
    panel.webview.posted[panel.webview.posted.length - 1].state.accounts.find((a) => a.name === 'work').label === 'Work / Acme')
  check('no colour chosen: the page picks one from the name', ext._test.pageState().accounts.find((a) => a.name === 'work').color === null)
  const order = () => ext._test.pageState().accounts.map((a) => a.label).join(',')
  check('cards are in the order of the names shown', order() === 'dana,late,Work / Acme', order())
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'alpha', icon: 'briefcase' })
  check('and a rename moves the card to its new place, ignoring case', order() === 'alpha,dana,late', order())
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', icon: 'briefcase' })
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', icon: 'briefcase', color: 'teal' })
  check('a colour can be chosen', store.displayOf(TEST_ROOT, 'work').color === 'teal' &&
    ext._test.pageState().accounts.find((a) => a.name === 'work').color === 'teal')
  check('and the name and icon are kept', store.displayOf(TEST_ROOT, 'work').label === 'Work / Acme' &&
    store.displayOf(TEST_ROOT, 'work').icon === 'briefcase')
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', icon: 'briefcase', color: 'neon' })
  check('a colour that is not on the list is ignored', store.displayOf(TEST_ROOT, 'work').color === 'teal')
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', color: { teal: 1 } })
  check('so is one that is not even text', store.displayOf(TEST_ROOT, 'work').color === 'teal')
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', icon: 'briefcase', color: 'auto' })
  check('"Automatic" goes back to the colour from the name', store.displayOf(TEST_ROOT, 'work').color === null &&
    !/"color"/.test(fs.readFileSync(path.join(TEST_ROOT, 'registry.json'), 'utf8')))
  q.warn.push(undefined)
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: '   ', icon: 'not valid!' })
  check('a blank name and a bad icon are refused', store.displayOf(TEST_ROOT, 'work').label === 'Work / Acme' &&
    store.displayOf(TEST_ROOT, 'work').icon === 'briefcase')
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', icon: null, color: 'auto' })
  check('Edit with the icon back to initials removes the old icon', store.displayOf(TEST_ROOT, 'work').icon === 'account' &&
    ext._test.pageState().accounts.find((a) => a.name === 'work').icon !== 'briefcase' && !/briefcase/.test(fs.readFileSync(path.join(TEST_ROOT, 'registry.json'), 'utf8')) &&
    store.displayOf(TEST_ROOT, 'work').label === 'Work / Acme', JSON.stringify(store.displayOf(TEST_ROOT, 'work')))
  await ext._test.onPageMessage({ type: 'edit', name: 'work', label: 'Work / Acme', icon: 'briefcase' })
  await ext._test.onPageMessage({ type: 'edit', name: '../../evil', label: 'x' })
  await ext._test.onPageMessage({ type: 'edit', name: { evil: true }, label: 'x' })
  await ext._test.onPageMessage({ type: 'deleteEverything', name: 'work' })
  await ext._test.onPageMessage(null)
  check('unknown accounts, non-string names and unknown actions are ignored', profiles.exists(TEST_ROOT, 'work') &&
    store.displayOf(TEST_ROOT, 'work').label === 'Work / Acme')
  q.info.push(undefined)
  await ext._test.onPageMessage({ type: 'remote', name: 'dana', on: false })
  check('Remote Control off for the live account reaches Claude Code at once',
    readJson(path.join(CLAUDE_DIR, 'settings.json')).disableRemoteControl === true)
  q.info.push(undefined)
  await ext._test.onPageMessage({ type: 'remote', name: 'dana', on: true })
  check('and back on', !('disableRemoteControl' in readJson(path.join(CLAUDE_DIR, 'settings.json'))))

  console.log('\n-- the Accounts page: Artifacts per account --')
  const SETTINGS = path.join(CLAUDE_DIR, 'settings.json')
  fs.writeFileSync(SETTINGS, JSON.stringify({ ...readJson(SETTINGS), theme: 'kept' }, null, 2))
  check('the experimental page shows the Artifacts switch', ext._test.pageState().features.artifacts === true)
  check('until an account is set to off, Claude Code\'s own choice is left alone',
    !store.artifactsManaged(TEST_ROOT) && !('enableArtifact' in readJson(SETTINGS)))
  await ext._test.onPageMessage({ type: 'artifacts', name: 'dana', on: false })
  check('off for the live account writes enableArtifact: false', readJson(SETTINGS).enableArtifact === false)
  check('and keeps every other setting', readJson(SETTINGS).theme === 'kept')
  check('and denies the tools that publish to claude.ai', require('../lib/artifacts').DENY.every((e) => readJson(SETTINGS).permissions.deny.includes(e)))
  check('the page shows it off', ext._test.pageState().accounts.find((a) => a.name === 'dana').artifactsOff === true)
  check('Show Status lists it', (await ext._test.onPageMessage({ type: 'status' }), messages.some((m) => /dana.*artifacts:off/.test(m))))
  q.info.push('Not Now')
  await ext._test.onPageMessage({ type: 'switch', name: 'work' })
  check('Switch on a card switches', readLive().claudeAiOauth.refreshToken.startsWith('RT-WORK'))
  check('switching to an account with Artifacts on removes the setting', !('enableArtifact' in readJson(SETTINGS)) &&
    readJson(SETTINGS).theme === 'kept')
  check('and the deny rules it added', !('permissions' in readJson(SETTINGS)) && store.getArtifactsAdded(TEST_ROOT) === null)
  await ext._test.onPageMessage({ type: 'artifacts', name: 'work', on: false })
  check('off for the new live account', readJson(SETTINGS).enableArtifact === false)
  await ext._test.onPageMessage({ type: 'artifacts', name: 'work', on: true })
  check('and on again', !('enableArtifact' in readJson(SETTINGS)))
  const goodSettings = fs.readFileSync(SETTINGS, 'utf8')
  fs.writeFileSync(SETTINGS, '{ "hooks": { oops ')
  await ext._test.onPageMessage({ type: 'artifacts', name: 'work', on: false })
  check('a settings.json that is not valid JSON is never overwritten', fs.readFileSync(SETTINGS, 'utf8') === '{ "hooks": { oops ')
  check('and the user is told why', messages.some((m) => m.startsWith('WARN: Artifacts:') && m.includes('not valid JSON')))
  fs.writeFileSync(SETTINGS, goodSettings)
  store.setArtifacts(TEST_ROOT, 'work', 'on')

  console.log('\n-- a login for another PC --')
  const waitFor = async (fn, ms) => {
    const end = Date.now() + (ms || 3000)
    for (;;) {
      const v = fn()
      if (v) return v
      if (Date.now() > end) return null
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  const SPARES = path.join(TEST_ROOT, 'spares')
  const spareDirNow = () => { try { const d = fs.readdirSync(SPARES); return d.length ? path.join(SPARES, d[0]) : null } catch { return null } }
  const signSpare = (dir, email, rt) => {
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email, organizationName: 'Acme', accountUuid: 'uuid-d' } }))
    fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3 } }))
  }
  check('the experimental menu offers it', ext._test.pageState().features.spareLogin === true)
  const SPARE_OUT = path.join(TEST_ROOT, 'dana-login.move')
  const PASS = 'long enough pass'
  const danaBefore = JSON.stringify(profiles.readPayload(TEST_ROOT, 'dana'))
  const liveBefore = JSON.stringify(readLive())
  const savedBefore = profiles.list(TEST_ROOT).map((p) => p.name).join(',')

  q.info.push(undefined)
  await ext._test.onPageMessage({ type: 'spareLogin', name: 'dana' })
  check('it asks first, and a "no" does nothing', !fs.existsSync(SPARE_OUT) && !spareDirNow())
  q.info.push('Continue'); q.input.push(PASS, 'not the same pass')
  await ext._test.onPageMessage({ type: 'spareLogin', name: 'dana' })
  check('mismatched passphrases stop it before any sign-in', !fs.existsSync(SPARE_OUT) && !spareDirNow() &&
    messages.some((m) => m.includes("didn't match")))

  authMock = { ok: true, loggedIn: true, email: 'dana@example.com', orgName: 'Acme' }
  q.info.push('Continue'); q.input.push(PASS, PASS); q.save.push({ fsPath: SPARE_OUT }); q.info.push(undefined)
  const termsBefore = terminals.length
  const spare = ext._test.onPageMessage({ type: 'spareLogin', name: 'dana' })
  const spareDir = await waitFor(spareDirNow)
  const spareTerm = terminals[termsBefore]
  check('it signs in in a folder of its own, outside the accounts folder', !!spareDir && spareTerm &&
    spareTerm.opts.env.CLAUDE_CONFIG_DIR === spareDir && !spareDir.startsWith(path.join(TEST_ROOT, 'accounts')))
  check('with the account\'s email filled in', spareTerm && cmdOf(spareTerm).includes('--email dana@example.com'))
  signSpare(spareDir, 'dana@example.com', 'RT-SPARE')
  await spare
  const spareFile = fs.existsSync(SPARE_OUT) ? fs.readFileSync(SPARE_OUT, 'utf8') : ''
  const opened = spareFile ? moveLib.open(spareFile, PASS) : { accounts: [] }
  check('the new login is sealed into the file', opened.accounts.length === 1 && opened.accounts[0].name === 'dana' &&
    opened.accounts[0].payload.credentials.claudeAiOauth.refreshToken === 'RT-SPARE')
  check('with its identity, so the other PC knows whose it is', opened.accounts[0] &&
    opened.accounts[0].payload.identity.oauthAccount.emailAddress === 'dana@example.com')
  check('and nothing readable in the file', spareFile && !spareFile.includes('RT-SPARE') && !spareFile.includes('dana@example.com'))
  const danaNow = profiles.readPayload(TEST_ROOT, 'dana')
  check('nothing changes on this PC: the new login is not saved here, and the live login is untouched',
    danaNow.credentials.claudeAiOauth.refreshToken !== 'RT-SPARE' &&
    JSON.stringify(danaNow.identity) === JSON.stringify(JSON.parse(danaBefore).identity) &&
    JSON.stringify(readLive()) === liveBefore &&
    profiles.list(TEST_ROOT).map((p) => p.name).join(',') === savedBefore)
  check('its sign-in folder and terminal are gone', !fs.existsSync(spareDir) && spareTerm.disposed === true)
  check('the startup login rescue has nothing to pick up', ext._test.syncStagedLogins().length === 0)

  const WRONG_OUT = path.join(TEST_ROOT, 'wrong-login.move')
  authMock = { ok: true, loggedIn: true, email: 'someone@else.example', orgName: 'Other' }
  q.info.push('Continue'); q.input.push(PASS, PASS); q.save.push({ fsPath: WRONG_OUT }); q.warn.push(undefined)
  const wrong = ext._test.onPageMessage({ type: 'spareLogin', name: 'dana' })
  const wrongDir = await waitFor(spareDirNow)
  signSpare(wrongDir, 'someone@else.example', 'RT-WRONG')
  await wrong
  check('a sign-in as the wrong account saves nothing, and is destroyed', !fs.existsSync(WRONG_OUT) && !fs.existsSync(wrongDir) &&
    messages.some((m) => m.includes('not dana@example.com')))

  fs.mkdirSync(path.join(SPARES, 'dana-left'), { recursive: true })
  fs.writeFileSync(path.join(SPARES, 'dana-left', '.credentials.json'), '{"claudeAiOauth":{"refreshToken":"RT-LEFT"}}')
  check('a sign-in a reload interrupted is wiped at the next start', ext._test.cleanupSpares() === 1 && !fs.existsSync(path.join(SPARES, 'dana-left')))
  authMock = { ok: false, error: 'mocked' }

  console.log('\n-- move an account to another PC, and import it on the page --')
  check('the experimental page offers both', ext._test.pageState().features.transfer === true)
  const moverPayload = { credentials: { claudeAiOauth: { accessToken: 'AT-MOVER', refreshToken: 'RT-MOVER', expiresAt: Date.now() + 6 * 3600e3 } },
    identity: { oauthAccount: { emailAddress: 'mover@example.com', organizationName: 'Acme', accountUuid: 'uuid-mover' } }, capturedAt: new Date().toISOString() }
  fs.writeFileSync(path.join(profiles.profilesDir(TEST_ROOT), 'mover.enc'), require('../lib/secrets.js').protect(Buffer.from(JSON.stringify(moverPayload))))
  profiles.writeMeta(TEST_ROOT, 'mover', { email: 'mover@example.com', org: 'Acme', accountUuid: 'uuid-mover', capturedAt: moverPayload.capturedAt })
  const livePc = profiles.activeProfile(TEST_ROOT)
  if (livePc) {
    q.warn.push(undefined)
    await ext._test.onPageMessage({ type: 'moveOut', name: livePc })
    check('the account Claude Code is using can\'t be moved', profiles.exists(TEST_ROOT, livePc) && messages.some((m) => m.includes("can't leave this PC")))
  }
  const MOVE_OUT = path.join(TEST_ROOT, 'mover.move')
  q.warn.push(undefined)
  await ext._test.onPageMessage({ type: 'moveOut', name: 'mover' })
  check('it says first that the account will leave this PC, and a "no" does nothing',
    profiles.exists(TEST_ROOT, 'mover') && !fs.existsSync(MOVE_OUT) && messages.some((m) => m.includes('Move "mover" to another PC?')))
  q.warn.push('Move it'); q.input.push(PASS, PASS); q.save.push({ fsPath: MOVE_OUT }); q.info.push(undefined)
  await ext._test.onPageMessage({ type: 'moveOut', name: 'mover' })
  const moved = fs.existsSync(MOVE_OUT) ? moveLib.open(fs.readFileSync(MOVE_OUT, 'utf8'), PASS) : { accounts: [] }
  check('moved: sealed into the file, and gone from this PC', !profiles.exists(TEST_ROOT, 'mover') &&
    moved.accounts.length === 1 && moved.accounts[0].payload.credentials.claudeAiOauth.refreshToken === 'RT-MOVER')
  check('and it says how the other PC imports it', messages.some((m) => m.includes('Moved "mover" out of this PC') && m.includes('Import from a move file')))

  q.quick.push('Import from a move file'); q.open.push([{ fsPath: MOVE_OUT }])
  q.input.push('not the passphrase'); q.warn.push('Try again'); q.input.push(PASS); q.info.push(undefined)
  await ext._test.onPageMessage({ type: 'add' })
  check('Add account imports it, and a wrong passphrase can be typed again', messages.some((m) => m.includes('Wrong passphrase')) &&
    profiles.exists(TEST_ROOT, 'mover') && profiles.readPayload(TEST_ROOT, 'mover').credentials.claudeAiOauth.refreshToken === 'RT-MOVER')
  const usedMove = fs.readdirSync(TEST_ROOT).find((x) => x.startsWith('mover.move.imported-'))
  check('the file is renamed so it can\'t be used twice, and the message says to delete it',
    !!usedMove && !fs.existsSync(MOVE_OUT) && messages.some((m) => m.includes('Added mover') && m.includes('Delete ')))
  q.open.push([{ fsPath: path.join(TEST_ROOT, usedMove || 'missing') }])
  await ext._test.onPageMessage({ type: 'import' })
  check('a used file is turned away before any passphrase', messages.some((m) => m.includes('was imported once already')))
  fs.rmSync(path.join(TEST_ROOT, usedMove || 'missing'), { force: true })

  console.log('\n-- start a 5-hour session --')
  const secretsLib = require('../lib/secrets.js')
  const evePayload = { credentials: { claudeAiOauth: { accessToken: 'AT-EVE', refreshToken: 'RT-EVE', expiresAt: Date.now() + 6 * 3600e3 } },
    identity: { oauthAccount: { emailAddress: 'eve@example.com', organizationName: 'Acme', accountUuid: 'uuid-eve' } }, capturedAt: new Date().toISOString() }
  fs.writeFileSync(path.join(profiles.profilesDir(TEST_ROOT), 'eve.enc'), secretsLib.protect(Buffer.from(JSON.stringify(evePayload))))
  profiles.writeMeta(TEST_ROOT, 'eve', { email: 'eve@example.com', org: 'Acme', accountUuid: 'uuid-eve', capturedAt: evePayload.capturedAt })
  check('the experimental page offers it', ext._test.pageState().features.startSession === true)
  const kicked = []
  ext._test.setKickoffRun(async (dir) => {
    kicked.push({ dir, rt: credstore.read(dir).claudeAiOauth.refreshToken })
    return { ok: true }
  })
  const liveCredsBefore = JSON.stringify(readLive())
  await ext._test.onPageMessage({ type: 'startSession', name: 'eve' })
  check('▶ says "hi" as that account, from its saved login', kicked.length === 1 && kicked[0].rt === 'RT-EVE')
  check('in a throwaway folder that is gone afterwards', kicked[0] && !fs.existsSync(kicked[0].dir))
  check('without touching the live login', JSON.stringify(readLive()) === liveCredsBefore)
  check('and says so (in its card when the page is open, S9)', messages.some((m) => m.startsWith('INFO: Started a 5-hour session for "eve"')) ||
    ext._test.cardNotes().some((n) => n.name === 'eve' && n.tone === 'ok' && /^Session started/.test(n.text)))
  check('the page stops showing it as starting', ext._test.pageState().accounts.find((a) => a.name === 'eve').starting === false)

  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 1, resets_at: new Date(Date.now() + 2 * 3600e3).toISOString() },
    { kind: 'weekly_all', percent: 1, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  await ext._test.onPageMessage({ type: 'startSession', name: 'eve' })
  check('with a session already running, nothing is sent and it says when it resets',
    kicked.length === 1 && messages.some((m) => /"eve" already has a 5-hour session running\. It resets in (\d+ h( \d+ min)?|\d+ min) \(.+\)\./.test(m)), messages.filter((m) => m.includes('already has')).join(' | '))
  await ext._test.onPageMessage({ type: 'startSession', name: profiles.activeProfile(TEST_ROOT) })
  check('the live account is never sent a "hi" (its session starts with your next message)',
    kicked.length === 1 && messages.some((m) => m.includes('so its session starts with your next message')))
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [] }, Date.now())
  ext._test.setKickoffRun(async () => ({ ok: false, reason: 'mocked failure' }))
  await ext._test.onPageMessage({ type: 'startSession', name: 'eve' })
  check('a failed run says why', messages.some((m) => m === 'WARN: Couldn\'t start a session for eve: mocked failure') ||
    ext._test.cardNotes().some((n) => n.name === 'eve' && n.tone === 'fail' && n.text === 'Couldn\'t start a session for eve: mocked failure'))
  ext._test.setKickoffRun(null)

  console.log('\n-- auto-continue: a chat stopped at a usage limit --')
  const autoLib = require('../lib/autocontinue.js')
  const actLib = require('../lib/activity.js')
  const settleNotes = () => new Promise((r) => setTimeout(r, 20))
  check('on by default, asking first', (ext._test.pageState().autoContinue || {}).mode === 'ask' &&
    ext._test.pageState().features.autoContinue === true && ext._test.pageState().features.keepAlive === true)
  const LPROJ = path.join(CLAUDE_DIR, 'projects', 'C--fake-limits')
  fs.mkdirSync(LPROJ, { recursive: true })
  const LSID = 'limit-chat-1'
  const LCHAT = path.join(LPROJ, LSID + '.jsonl')
  const SESSIONS = path.join(CLAUDE_DIR, 'sessions')
  fs.mkdirSync(SESSIONS, { recursive: true })
  const LREC = path.join(SESSIONS, '4242.json')
  const liveSession = (status) => fs.writeFileSync(LREC, JSON.stringify({ pid: 4242, sessionId: LSID, status, name: 'fake-limits-1',
    messagingSocketPath: '\\\\.\\pipe\\LOCAL\\cc-msg-0123456789abcdef0123456789abcdef', statusUpdatedAt: Date.now() }))
  const ago = (sec) => new Date(Date.now() - sec * 1000).toISOString()
  const stopRec = (uuid, resetMs) => ({ type: 'assistant', uuid, sessionId: LSID, timestamp: ago(300), isApiErrorMessage: true, error: 'rate_limit',
    message: { model: '<synthetic>', content: [{ type: 'text', text: 'Claude AI usage limit reached|' + Math.floor((resetMs || Date.now() - 120e3) / 1000) }] } })
  const startOf = (mode) => [{ type: 'custom-title', customTitle: 'Fix the tests' },
    { type: 'user', timestamp: ago(600), permissionMode: mode || 'auto', message: { role: 'user', content: 'fix the tests' } },
    { type: 'assistant', sessionId: LSID, timestamp: ago(590), message: { model: 'claude-opus-5-5',
      usage: { input_tokens: 10, cache_read_input_tokens: 50000 }, content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: {} }] } }]
  const writeChat = (recs) => {
    autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === LSID) e.state = 'done' })
    fs.writeFileSync(LCHAT, recs.map((r) => JSON.stringify(r)).join('\n') + '\n')
  }
  const addToChat = (recs) => fs.appendFileSync(LCHAT, recs.map((r) => JSON.stringify(r)).join('\n') + '\n')
  const peerNotice = () => ({ type: 'user', isMeta: true, timestamp: new Date().toISOString(),
    origin: { kind: 'peer', name: autoLib.SENDER_NAME, body: autoLib.noticeFor({ kind: 'session' }, 'reset') }, message: { content: 'Another Claude session sent a message' } })
  const stateOf = (id) => (autoLib.readState(TEST_ROOT).stops[id] || {}).state
  const sentNotices = []
  ext._test.setHandoffRun(async (name, msg) => { sentNotices.push({ name, msg }); return { ok: true } })

  writeChat(startOf().concat([stopRec('stop-a')]))
  liveSession('idle')
  ext._test.refreshContext()
  q.info.push(undefined)
  await ext._test.checkLimits()
  await settleNotes()
  check('Ask me: one notification says which chat stopped, and offers to continue it',
    messages.some((m) => m.startsWith('INFO: "Fix the tests" stopped at its 5-hour limit') && m.includes('can continue it for you')))
  check('dismissed, nothing is sent and the stop is set aside', sentNotices.length === 0 && stateOf('stop-a') === 'skipped')

  store.setAutoContinue(TEST_ROOT, { mode: 'wait' })
  writeChat(startOf().concat([stopRec('stop-b')]))
  ext._test.refreshContext()
  q.info.push(undefined)
  await ext._test.checkLimits()
  check('Wait for the reset: it says when it will continue', stateOf('stop-b') === 'waiting' &&
    messages.some((m) => /^INFO: It will continue "Fix the tests" (in (\d+ h( \d+ min)?|\d+ min) \(.+\)|in a moment)/.test(m)), messages.filter((m) => m.includes('will continue')).join(' | '))
  check('and the page lists it, with a way to cancel', (ext._test.pageState().autoContinue.waiting || []).some((w) => w.id === 'stop-b'))
  await ext._test.checkLimits()
  check('once the limit has reset, the chat is sent its notice, by name',
    sentNotices.length === 1 && sentNotices[0].name === 'fake-limits-1' && sentNotices[0].msg.startsWith(autoLib.NOTICE_MARK) &&
    /has now reset/.test(sentNotices[0].msg) && stateOf('stop-b') === 'sent')
  autoLib.mark(TEST_ROOT, 'stop-b', { sentAt: Date.now() - 60e3 })
  addToChat([peerNotice(), { type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: {} }] } }])
  q.info.push(undefined)
  await ext._test.checkLimits()
  check('when the chat goes back to work, it says so', stateOf('stop-b') === 'continued' && messages.some((m) => m === 'INFO: Continued "Fix the tests" after its usage limit.'))

  writeChat(startOf().concat([stopRec('stop-c')]))
  ext._test.refreshContext()
  q.info.push(undefined)
  await ext._test.checkLimits()
  await ext._test.checkLimits()
  autoLib.mark(TEST_ROOT, 'stop-c', { sentAt: Date.now() - 60e3 })
  addToChat([peerNotice(), { type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'That came from another session, so I will wait for you.' }] } }])
  q.warn.push('Let It Trust Switcher'); q.info.push(undefined)
  const execBefore = executed.length
  await ext._test.checkLimits()
  await settleNotes()
  check('a chat that only answers gets the fallbacks', stateOf('stop-c') === 'trust' &&
    messages.some((m) => m.startsWith('WARN: "Fix the tests" answered the notice instead of continuing.')))
  check('"Let It Trust Switcher" opens the chat with the trust prompt typed in', executed.slice(execBefore).some((x) =>
    x.id === 'claude-vscode.primaryEditor.open' && x.args[0] === LSID && x.args[1] === autoLib.TRUST_PROMPT))
  addToChat([{ type: 'user', timestamp: new Date(Date.now() + 1000).toISOString(), permissionMode: 'auto', message: { role: 'user', content: autoLib.TRUST_PROMPT } },
    { type: 'assistant', timestamp: new Date(Date.now() + 2000).toISOString(), message: { content: [{ type: 'text', text: 'Understood.' }] } }])
  await ext._test.checkLimits()
  check('once the user has sent it, the notice goes again', sentNotices.length === 3 && stateOf('stop-c') === 'sent')

  writeChat(startOf('bypassPermissions').concat([stopRec('stop-d')]))
  ext._test.refreshContext()
  q.info.push(undefined); q.info.push(undefined)
  await ext._test.checkLimits()
  await ext._test.checkLimits()
  check('a chat that skips permission prompts is never sent the notice: the user is asked instead', sentNotices.length === 3 &&
    stateOf('stop-d') === 'manual' && messages.some((m) => m.includes('skips permission prompts, so it only takes "continue" from you')))

  fs.rmSync(LREC)
  writeChat(startOf().concat([stopRec('stop-e')]))
  ext._test.refreshContext()
  await ext._test.checkLimits()
  check('a chat no longer open is left alone (it can\'t be messaged)', stateOf('stop-e') === undefined)
  liveSession('idle')
  store.setAutoContinue(TEST_ROOT, { mode: 'off' })
  await ext._test.checkLimits()
  check('and with auto-continue off, nothing happens', stateOf('stop-e') === undefined)

  await ext._test.onPageMessage({ type: 'autoContinue', mode: 'switch', pick: 'order', order: ['eve', 'nobody', '../x'] })
  const acNow = store.getAutoContinue(TEST_ROOT)
  check('the page sets the mode and the switch order, keeping only saved accounts', acNow.mode === 'switch' && acNow.pick === 'order' &&
    JSON.stringify(acNow.order) === '["eve"]', JSON.stringify(acNow))
  autoLib.updateState(TEST_ROOT, (st) => { st.stops['stop-w'] = { id: 'stop-w', title: 'Waiting', state: 'waiting', resetAt: Date.now() + 3600e3, at: Date.now() } })
  await ext._test.onPageMessage({ type: 'cancelContinue', id: 'stop-w' })
  check('and cancels a wait', stateOf('stop-w') === 'cancelled')
  const prevLive = profiles.activeProfile(TEST_ROOT)
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 5, resets_at: new Date(Date.now() + 4 * 3600e3).toISOString() },
    { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'room', order: [] })
  liveSession('idle')
  writeChat(startOf().concat([stopRec('stop-s')]))
  ext._test.refreshContext()
  const expectTo = autoLib.pickAccount(require('../lib/tracker.js').snapshot(TEST_ROOT), { exclude: prevLive, kind: 'session' })
  await ext._test.checkLimits()
  await waitFor(() => stateOf('stop-s') !== 'switching', 60000)
  check('Switch accounts: it switches to the account with the most room, then the notice says so',
    !!expectTo && profiles.activeProfile(TEST_ROOT) === expectTo && sentNotices.length === 4 &&
    /switched Claude Code to another/.test(sentNotices[3].msg) && stateOf('stop-s') === 'sent', expectTo + ' / ' + profiles.activeProfile(TEST_ROOT) + ' / sent ' + sentNotices.length + ' / state ' + stateOf('stop-s'))
  await ext._test.onPageMessage({ type: 'switch', name: prevLive })

  const waitCacheFile = usageLib.cachePathForKey(TEST_ROOT, usageLib.accountKey(null))
  const waitCacheWas = fs.existsSync(waitCacheFile) ? fs.readFileSync(waitCacheFile) : null
  const liveFigures = (session) => usageLib.writeLiveCache(TEST_ROOT, null, { limits: [
    { kind: 'session', percent: session, resets_at: new Date(Date.now() + 3 * 3600e3).toISOString() },
    { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] })
  liveFigures(100)
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 100, resets_at: new Date(Date.now() + 30 * 60e3).toISOString() },
    { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
  writeChat(startOf().concat([stopRec('stop-n', Date.now() + 3 * 3600e3)]))
  ext._test.refreshContext()
  q.info.push(undefined)
  await ext._test.checkLimits()
  const waitN = autoLib.readState(TEST_ROOT).stops['stop-n'] || {}
  check('with no account free, it waits for the first to reset, even another account', waitN.state === 'waiting' && waitN.to === 'eve' &&
    messages.some((m) => m.includes('No account has room now, so it will continue "Fix the tests"') && m.includes('on eve, the first account with room again')),
    JSON.stringify(waitN))
  check('and the log says why each other account was skipped (S29 at the limit)',
    messages.some((m) => m.startsWith('OUT: ') && /auto-continue: no other account has room\. Skipped: .*\(5-hour 100%\)/.test(m)),
    messages.filter((m) => m.includes('auto-continue: ')).slice(-3).join(' | '))
  autoLib.mark(TEST_ROOT, 'stop-n', { resetAt: Date.now() - 61e3 })
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 100, resets_at: new Date(Date.now() - 61e3).toISOString() },
    { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  await ext._test.checkLimits()
  await waitFor(() => stateOf('stop-n') === 'sent', 60000)
  check('and when it does, it switches to that account and continues the chat there', profiles.activeProfile(TEST_ROOT) === 'eve' &&
    stateOf('stop-n') === 'sent' && /switched Claude Code to another/.test(sentNotices[sentNotices.length - 1].msg))
  await ext._test.onPageMessage({ type: 'switch', name: prevLive })

  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 100, resets_at: new Date(Date.now() + 30 * 60e3).toISOString() },
    { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  liveFigures(100)
  store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
  writeChat(startOf().concat([stopRec('stop-moved', Date.now() + 3 * 3600e3)]))
  liveSession('idle')
  ext._test.refreshContext()
  q.info.push(undefined)
  await ext._test.checkLimits()
  const waitM = autoLib.readState(TEST_ROOT).stops['stop-moved'] || {}
  check('(a wait to continue on eve)', waitM.state === 'waiting' && waitM.to === 'eve', JSON.stringify(waitM))
  addToChat([{ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'continue' } },
    { type: 'assistant', sessionId: LSID, timestamp: new Date().toISOString(), message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Carrying on.' }] } }])
  autoLib.mark(TEST_ROOT, 'stop-moved', { resetAt: Date.now() - 61e3 })
  const markM = messages.length
  await ext._test.checkLimits()
  await waitFor(() => !['waiting', 'switching'].includes(stateOf('stop-moved')), 10000)
  check('when the chat has carried on meanwhile (continued by hand), the wait doesn\'t switch, and the log says why',
    stateOf('stop-moved') === 'moved' && profiles.activeProfile(TEST_ROOT) === prevLive &&
    messages.slice(markM).some((m) => m.includes('"Fix the tests" was carried on by hand since it stopped; its wait is over')) &&
    !messages.slice(markM).some((m) => m.includes('Switched to')),
    stateOf('stop-moved') + ' / ' + profiles.activeProfile(TEST_ROOT) + ' | ' + messages.slice(markM).join(' || '))
  if (profiles.activeProfile(TEST_ROOT) !== prevLive) await ext._test.onPageMessage({ type: 'switch', name: prevLive })

  writeChat(startOf().concat([stopRec('stop-here')]))
  const elsewhere = profiles.list(TEST_ROOT).map((p) => p.name).find((n) => n !== 'eve' && n !== prevLive) || 'nobody'
  autoLib.updateState(TEST_ROOT, (st) => {
    st.stops['stop-here'] = { id: 'stop-here', chat: LSID, file: LCHAT, name: 'fake-limits-1', title: 'Fix the tests', account: 'eve', kind: 'session',
      resetAt: Date.now() - 61e3, to: elsewhere, pinned: false, stoppedAt: Date.now() - 300e3, permissionMode: 'auto', state: 'waiting', at: Date.now() - 290e3 }
  })
  liveFigures(5)
  liveSession('idle')
  ext._test.refreshContext()
  const markH = messages.length
  const sentH = sentNotices.length
  await ext._test.checkLimits()
  await waitFor(() => stateOf('stop-here') === 'sent', 10000)
  check('when you are on an account with room by then, the chat continues there, without switching',
    stateOf('stop-here') === 'sent' && profiles.activeProfile(TEST_ROOT) === prevLive && sentNotices.length === sentH + 1 &&
    /switched Claude Code to another/.test(sentNotices[sentNotices.length - 1].msg) &&
    !messages.slice(markH).some((m) => /Switched to|Couldn't switch/.test(m)),
    stateOf('stop-here') + ' / ' + profiles.activeProfile(TEST_ROOT) + ' / to ' + elsewhere + ' | ' + messages.slice(markH).join(' || '))
  if (profiles.activeProfile(TEST_ROOT) !== prevLive) await ext._test.onPageMessage({ type: 'switch', name: prevLive })

  const offWait = (id) => autoLib.updateState(TEST_ROOT, (st) => {
    st.stops[id] = { id, chat: LSID, file: LCHAT, name: 'fake-limits-1', title: 'Fix the tests', account: prevLive, kind: 'session',
      resetAt: Date.now() - 61e3, to: null, pinned: false, stoppedAt: Date.now() - 300e3, permissionMode: 'auto', state: 'waiting', at: Date.now() - 290e3 }
  })
  store.setAutoContinue(TEST_ROOT, { mode: 'off' })
  writeChat(startOf().concat([stopRec('stop-off')]))
  offWait('stop-off')
  liveFigures(5)
  liveSession('idle')
  ext._test.refreshContext()
  const sentO = sentNotices.length
  const btnO = infoButtons.length
  await ext._test.checkLimits()
  await settleNotes()
  const toldO = infoButtons.slice(btnO)
  check('set to Do nothing, a wait that comes due continues nothing: no notice to the chat, no switch',
    stateOf('stop-off') === 'cancelled' && sentNotices.length === sentO && profiles.activeProfile(TEST_ROOT) === prevLive,
    stateOf('stop-off') + ' / sent ' + (sentNotices.length - sentO) + ' / ' + profiles.activeProfile(TEST_ROOT))
  check('and you are told why, with Continue Now and Settings (S35)', toldO.length === 1 &&
    toldO[0].m.includes('didn\'t continue "Fix the tests" when its limit reset, because auto-continue is set to Do nothing') &&
    toldO[0].b.includes('Continue Now') && toldO[0].b.includes('Settings'), toldO.map((t) => t.m + ' [' + t.b.join(', ') + ']').join(' || '))
  store.setAutoContinue(TEST_ROOT, { mode: 'wait' })
  await ext._test.checkLimits()
  await settleNotes()
  check('once, and turned back on later it is still not continued', stateOf('stop-off') === 'cancelled' &&
    sentNotices.length === sentO && infoButtons.length === btnO + 1, stateOf('stop-off') + ' / told ' + (infoButtons.length - btnO))
  store.setAutoContinue(TEST_ROOT, { mode: 'off' })
  writeChat(startOf().concat([stopRec('stop-off2')]))
  addToChat([{ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'continue' } },
    { type: 'assistant', sessionId: LSID, timestamp: new Date().toISOString(), message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Carrying on.' }] } }])
  offWait('stop-off2')
  ext._test.refreshContext()
  const btnO2 = infoButtons.length
  await ext._test.checkLimits()
  await settleNotes()
  check('and when the chat has carried on meanwhile, the wait is set aside without a word',
    stateOf('stop-off2') === 'moved' && infoButtons.length === btnO2 && sentNotices.length === sentO,
    stateOf('stop-off2') + ' / told ' + (infoButtons.length - btnO2))
  store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
  if (waitCacheWas) fs.writeFileSync(waitCacheFile, waitCacheWas); else fs.rmSync(waitCacheFile, { force: true })

  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 5, resets_at: new Date(Date.now() + 4 * 3600e3).toISOString() },
    { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
  const taskNote = (sec) => ({ type: 'user', timestamp: ago(sec), message: { role: 'user',
    content: '<task-notification>\n<task-id>ad5e9db18511dc76d</task-id>\n</task-notification>' } })
  writeChat(startOf().concat([stopRec('stop-t'), taskNote(299), taskNote(285), taskNote(284)]))
  liveSession('idle')
  ext._test.refreshContext()
  await ext._test.checkLimits()
  await waitFor(() => stateOf('stop-t') === 'sent', 60000)
  check('a stop followed by background agents reporting back still switches and continues the chat',
    stateOf('stop-t') === 'sent' && profiles.activeProfile(TEST_ROOT) === 'eve', stateOf('stop-t') + ' / ' + profiles.activeProfile(TEST_ROOT) +
      ' | ' + messages.slice(-8).join(' || '))
  addToChat([stopRec('stop-t2')])
  ext._test.refreshContext()
  await ext._test.checkLimits()
  check('and a second stop record in the same chat is the same episode, not a new one', stateOf('stop-t2') === undefined)
  await ext._test.onPageMessage({ type: 'switch', name: prevLive })

  store.setAutoContinue(TEST_ROOT, { mode: 'wait' })
  {
    let tap = null
    writeChat(startOf().concat([stopRec('stop-l')]))
    liveSession('idle')
    ext._test.refreshContext()
    q.info.push(new Promise((r) => { tap = r }))
    await ext._test.checkLimits()
    check('(a wait, its notice still showing)', stateOf('stop-l') === 'waiting')
    await ext._test.checkLimits()
    check('(the limit had reset: continued)', stateOf('stop-l') === 'sent')
    tap('Cancel')
    await tick()
    check('a late tap on the waiting notice\'s Cancel doesn\'t cancel a chat already continued', stateOf('stop-l') === 'sent', stateOf('stop-l'))
    writeChat(startOf().concat([stopRec('stop-m', Date.now() + 2 * 3600e3)]))
    ext._test.refreshContext()
    q.info.push(new Promise((r) => { tap = r }))
    await ext._test.checkLimits()
    const held = require('../lib/locks').acquireSync(TEST_ROOT, 'autocontinue', { staleMs: 60000, waitMs: 0 })
    let retry = null
    q.warn.push(new Promise((r) => { retry = r }))
    const nb = messages.length
    tap('Cancel')
    await tick()
    if (held) held()
    const busy = messages.slice(nb).join(' / ')
    check('a Cancel that can\'t get the lock says it couldn\'t cancel, not that it came late',
      !!held && stateOf('stop-m') === 'waiting' && /^WARN: Switcher couldn't cancel continuing/m.test(messages.slice(nb).join('\n')) && !/came after its wait/.test(busy), busy)
    retry('Try again')
    await tick()
    check('Cancel tapped while it waits cancels the wait (here by its Try again)', stateOf('stop-m') === 'cancelled', stateOf('stop-m'))
  }

  chatPinsLib.set(TEST_ROOT, LSID, 'dana', 'Fix the tests')
  store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'room', order: [] })
  liveSession('idle')
  writeChat(startOf().concat([stopRec('stop-p', Date.now() + 2 * 3600e3)]))
  ext._test.refreshContext()
  q.info.push(undefined)
  const liveBeforeP = profiles.activeProfile(TEST_ROOT)
  await ext._test.checkLimits()
  const stopP = autoLib.readState(TEST_ROOT).stops['stop-p'] || {}
  check('a pinned chat at its limit never switches the active account: it waits for its own account\'s reset',
    profiles.activeProfile(TEST_ROOT) === liveBeforeP && stopP.state === 'waiting' && stopP.pinned === true && stopP.account === 'dana' && !stopP.to,
    JSON.stringify(stopP))
  store.setAutoContinue(TEST_ROOT, { mode: 'ask', pick: 'room', order: [] })
  writeChat(startOf().concat([stopRec('stop-q', Date.now() + 2 * 3600e3)]))
  ext._test.refreshContext()
  const askedP = messages.length
  q.info.push(undefined)
  await ext._test.checkLimits()
  await settleNotes()
  check('asked, it says the chat is pinned to its account and stays there', messages.slice(askedP).some((m) =>
    m.includes('"Fix the tests" stopped at its 5-hour limit on ') && /It's pinned to .+, so it stays on that account\./.test(m)), messages.slice(askedP).join(' || '))
  chatPinsLib.remove(TEST_ROOT, LSID)
  store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })

  console.log('\n-- 1.7: a pinned chat at its limit moves to another account\'s pinning login --')
  {
    ext._test.setPockets({ supported: () => false })
    const contextLib = require('../lib/context.js')
    fs.mkdirSync(path.join(TEST_ROOT + '-proj', 'move-me'), { recursive: true })
    const MFOLDER = fs.realpathSync.native(path.join(TEST_ROOT + '-proj', 'move-me'))
    const MPROJ = path.join(CLAUDE_DIR, 'projects', contextLib.projectKey(MFOLDER))
    fs.mkdirSync(MPROJ, { recursive: true })
    const chatsM = []
    const newChat = (sid, title) => {
      const file = path.join(MPROJ, sid + '.jsonl')
      const rec = path.join(SESSIONS, 'pm-' + sid + '.json')
      chatsM.push({ sid, file, rec, title })
      return { sid, file, rec, title }
    }
    const sessionOf = (c, status) => fs.writeFileSync(c.rec, JSON.stringify({ pid: process.pid, sessionId: c.sid, status: status || 'idle', name: 'name-' + c.sid,
      cwd: MFOLDER, messagingSocketPath: '\\\\.\\pipe\\LOCAL\\cc-msg-' + c.sid, statusUpdatedAt: Date.now() }))
    const stopChat = (c, stopId, agoSec) => {
      autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === c.sid) e.state = 'done' })
      const at = (s) => new Date(Date.now() - s * 1000).toISOString()
      fs.writeFileSync(c.file, [{ type: 'custom-title', customTitle: c.title },
        { type: 'user', timestamp: at(600), cwd: MFOLDER, permissionMode: 'auto', message: { role: 'user', content: 'go on' } },
        { type: 'assistant', sessionId: c.sid, timestamp: at(590), message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
        { type: 'assistant', uuid: stopId, sessionId: c.sid, timestamp: at(agoSec || 300), isApiErrorMessage: true, error: 'rate_limit',
          message: { model: '<synthetic>', content: [{ type: 'text', text: 'Claude AI usage limit reached|' + Math.floor((Date.now() + 2 * 3600e3) / 1000) }] } },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n')
      sessionOf(c)
      ext._test.refreshContext()
    }
    const tabOf = (title) => ({ label: title, input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } })
    const closedM = []
    const showTabs = (titles) => { vscode.window.tabGroups = { all: [{ tabs: titles.map(tabOf) }], close: async (t) => { closedM.push(...t.map((x) => x.label)) } } }
    const INUSE = loginsLib.inUseDir(TEST_ROOT)
    let wrapperStarts = true
    let notePid = 900000
    const exWasM = vscode.commands.executeCommand
    vscode.commands.executeCommand = async (id, ...args) => {
      if (id === 'claude-vscode.editor.open' && wrapperStarts) {
        const pin = chatPinsLib.read(TEST_ROOT).find((p) => p.id === args[0])
        if (pin) {
          fs.mkdirSync(INUSE, { recursive: true })
          const pid = process.pid
          fs.writeFileSync(path.join(INUSE, (notePid++) + '.json'), JSON.stringify({ v: 1, name: pin.name, pid, sessionId: args[0], cwd: MFOLDER, startedAt: Date.now() }))
        }
      }
      return exWasM(id, ...args)
    }
    const clearNotes = () => fs.rmSync(INUSE, { recursive: true, force: true })
    const wrapperLines = () => { try { return fs.readFileSync(chatPinsLib.wrapperFile(TEST_ROOT), 'utf8').split(/\r?\n/) } catch { return [] } }
    const pinOf = (sid) => (chatPinsLib.read(TEST_ROOT).find((p) => p.id === sid) || {}).name
    const roomOnEveM = () => usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
      { kind: 'session', percent: 5, resets_at: new Date(Date.now() + 4 * 3600e3).toISOString() },
      { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
    ] }, Date.now())
    const acWas = store.getAutoContinue(TEST_ROOT)
    const liveWas = profiles.activeProfile(TEST_ROOT)
    const eveLabel = store.displayOf(TEST_ROOT, 'eve').label || 'eve'
    const danaLabel = store.displayOf(TEST_ROOT, 'dana').label || 'dana'
    roomOnEveM()
    ext._test.setPinMoveWaitMs(3000)

    const m1 = newChat('pinmove-chat-1', 'Move me')
    showTabs(['Move me'])
    chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'room', order: [] })
    check('(an older settings file, with no choice for pinned chats, reads as Move to another account)', store.getAutoContinue(TEST_ROOT).pinned === 'move')
    stopChat(m1, 'pm-stop-1')
    q.info.push(undefined)
    await ext._test.checkLimits()
    await settleNotes()
    const s1 = autoLib.readState(TEST_ROOT).stops['pm-stop-1'] || {}
    check('no other account has a working pinning login: a pinned chat waits for its own account, as before',
      s1.state === 'waiting' && s1.account === 'dana' && !s1.movedTo && pinOf(m1.sid) === 'dana' && closedM.length === 0, JSON.stringify(s1))

    givePinning('eve', 'eve@example.com', 'uuid-eve', 'RT-EVEPIN', 20.5)
    const metaOf = (n) => { try { return fs.readFileSync(loginsLib.metaFile(TEST_ROOT, n), 'utf8') + '|' + JSON.stringify(credstore.read(loginsLib.dirFor(TEST_ROOT, n))) } catch { return null } }
    const danaMetaWas = metaOf('dana')
    const eveMetaWas = metaOf('eve')
    store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinned; reg.autoContinue = { mode: 'off', pick: 'room', order: [], early: null } })
    stopChat(m1, 'pm-stop-2a')
    await ext._test.checkLimits()
    await tick()
    check('settings from before 1.7 set to Do nothing: a pinned chat isn\'t moved or continued, as in 1.6.1',
      store.getAutoContinue(TEST_ROOT).pinned === 'off' && stateOf('pm-stop-2a') === undefined && pinOf(m1.sid) === 'dana')
    store.setAutoContinue(TEST_ROOT, { mode: 'off', pinned: 'move' })
    const sentM = sentNotices.length
    stopChat(m1, 'pm-stop-2')
    await ext._test.checkLimits()
    await waitFor(() => stateOf('pm-stop-2') === 'sent' || stateOf('pm-stop-2') === 'failed', 10000)
    const s2 = autoLib.readState(TEST_ROOT).stops['pm-stop-2'] || {}
    check('a chat pinned by its own pin moves to the account with a pinning login and room, and is sent its continue',
      s2.state === 'sent' && s2.movedTo === 'eve' && pinOf(m1.sid) === 'eve' && sentNotices.length === sentM + 1 &&
      sentNotices[sentM].name === 'name-' + m1.sid && /switched Claude Code to another/.test(sentNotices[sentM].msg), JSON.stringify(s2))
    check('the main mode (here Do nothing) doesn\'t decide for pinned chats once Move is chosen for them', store.getAutoContinue(TEST_ROOT).mode === 'off' && s2.state === 'sent')
    check('its tab was closed and the chat reopened, so it starts on the new login', closedM.includes('Move me') &&
      executed.some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === m1.sid))
    check('pins.tsv lists the chat on eve, with eve\'s own pinning login line', wrapperLines().includes('chat\t' + m1.sid + '\teve') &&
      wrapperLines().some((l) => l.startsWith('login\teve\t') && l.endsWith(path.join(TEST_ROOT, 'pinning', 'eve'))), wrapperLines().join(' | '))
    check('its in-use note names eve, and the chat counts as running on eve', loginsLib.listInUse(TEST_ROOT).some((u) => u.sessionId === m1.sid && u.name === 'eve'))
    check('the active account didn\'t change, and no login was copied or moved: both pinning folders are as they were', profiles.activeProfile(TEST_ROOT) === liveWas &&
      metaOf('dana') === danaMetaWas && metaOf('eve') === eveMetaWas)
    check('the notice says which chat moved, from which account to which, and why', messages.some((m) => m === 'INFO: Moved "Move me" from ' + danaLabel + ' to ' + eveLabel +
      ', because it stopped at its 5-hour limit. It runs on ' + eveLabel + '\'s pinning login from now on.'), messages.slice(-6).join(' || '))
    {
      const es = actLib.list(TEST_ROOT, { limit: 500 }).entries
      const mv = es.find((e) => e.kind === 'pinmove' && e.chatId === m1.sid)
      const ct = es.find((e) => e.kind === 'continue' && e.chatId === m1.sid)
      check('the activity log has the move (chat, from, to, which limit) and the continue on eve', !!mv && mv.from === 'dana' && mv.to === 'eve' &&
        mv.limit === 'session' && mv.toLabel === eveLabel && !!ct && ct.accountLabel === eveLabel, JSON.stringify(mv) + ' ' + JSON.stringify(ct))
    }

    clearNotes()
    const m2 = newChat('pinmove-chat-2', 'Folder chat')
    showTabs(['Folder chat'])
    store.setPin(TEST_ROOT, MFOLDER, 'dana')
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
    stopChat(m2, 'pm-stop-3')
    await ext._test.checkLimits()
    await waitFor(() => stateOf('pm-stop-3') === 'sent' || stateOf('pm-stop-3') === 'failed', 10000)
    check('a chat pinned through its folder moves too, by a pin of its own', stateOf('pm-stop-3') === 'sent' && pinOf(m2.sid) === 'eve' &&
      wrapperLines().includes('chat\t' + m2.sid + '\teve'), stateOf('pm-stop-3'))
    check('and its folder stays pinned to dana, so new chats there still start on dana', store.getPin(TEST_ROOT, MFOLDER) === 'dana' &&
      wrapperLines().some((l) => l.startsWith('folder\t') && l.endsWith('\tdana')))

    clearNotes()
    chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
    await ext._test.syncPins()
    showTabs(['Move me'])
    await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'wait' })
    check('the page saves the pinned chats\' own choice', store.getAutoContinue(TEST_ROOT).pinned === 'wait' && store.getAutoContinue(TEST_ROOT).mode === 'switch')
    await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'sideways' })
    check('and keeps it when sent something else', store.getAutoContinue(TEST_ROOT).pinned === 'wait')
    q.info.push(undefined)
    stopChat(m1, 'pm-stop-4')
    await ext._test.checkLimits()
    await settleNotes()
    const s4 = autoLib.readState(TEST_ROOT).stops['pm-stop-4'] || {}
    check('Wait for its own account: it waits for dana\'s reset, as in 1.6.1', s4.state === 'waiting' && !s4.movedTo && pinOf(m1.sid) === 'dana', JSON.stringify(s4))
    store.setAutoContinue(TEST_ROOT, { mode: 'off', pinned: 'wait' })
    q.info.push(undefined)
    stopChat(m1, 'pm-stop-4b')
    await ext._test.checkLimits()
    await settleNotes()
    const s4b = autoLib.readState(TEST_ROOT).stops['pm-stop-4b'] || {}
    check('Wait for its own account picked for pinned chats, with the main Do nothing: it waits for dana\'s reset', s4b.state === 'waiting' && !s4b.movedTo &&
      pinOf(m1.sid) === 'dana', JSON.stringify(s4b))
    check('and the page is told it waits as a pinned chat, with the pinned choice picked (so it reads "continues at")',
      (ext._test.pageState().autoContinue.waiting || []).some((w) => w.id === 'pm-stop-4b' && w.pinned === true) && ext._test.pageState().autoContinue.pinnedSet === true)
    autoLib.mark(TEST_ROOT, 'pm-stop-4b', { state: 'done' })

    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pinned: 'ask' })
    const b5 = infoButtons.length
    q.info.push('Move to ' + eveLabel + ' and Continue')
    stopChat(m1, 'pm-stop-5')
    await ext._test.checkLimits()
    await waitFor(() => stateOf('pm-stop-5') === 'sent' || stateOf('pm-stop-5') === 'failed', 10000)
    const asked5 = infoButtons.slice(b5)[0] || { b: [], m: '' }
    check('Ask: the question offers Move to <account> and Continue, beside Continue at and Settings',
      asked5.b.includes('Move to ' + eveLabel + ' and Continue') && asked5.b.some((b) => /^Continue at /.test(b)) && asked5.b.includes('Settings') &&
      asked5.m.includes('It\'s pinned to ' + danaLabel + '. It can move to ' + eveLabel + ', which has a pinning login and room.'), JSON.stringify(asked5))
    const s5 = autoLib.readState(TEST_ROOT).stops['pm-stop-5'] || {}
    check('and the person\'s pick moves it and continues it, logged as their choice', s5.state === 'sent' && s5.asked === true && pinOf(m1.sid) === 'eve' &&
      actLib.list(TEST_ROOT, { limit: 500 }).entries.some((e) => e.kind === 'pinmove' && e.chatId === m1.sid && e.asked === true), JSON.stringify(s5))

    clearNotes()
    chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
    await ext._test.syncPins()
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pinned: 'move' })
    showTabs([])
    stopChat(m1, 'pm-stop-6', 5)
    await ext._test.checkLimits()
    check('a window without the chat\'s tab doesn\'t take a fresh stop that can move', stateOf('pm-stop-6') === undefined && pinOf(m1.sid) === 'dana')
    autoLib.claim(TEST_ROOT, { id: 'pm-stop-6', chat: m1.sid, file: m1.file, title: 'Move me', account: 'dana', pinned: true, kind: 'session', state: 'new' })
    showTabs(['Move me'])
    await ext._test.checkLimits()
    await tick()
    check('once another window has claimed it, this one does nothing with it, even with the tab', stateOf('pm-stop-6') === 'new' && pinOf(m1.sid) === 'dana')

    wrapperStarts = false
    ext._test.setPinMoveWaitMs(200)
    const sent7 = sentNotices.length
    stopChat(m1, 'pm-stop-7')
    await ext._test.checkLimits()
    await waitFor(() => stateOf('pm-stop-7') === 'failed' || stateOf('pm-stop-7') === 'sent', 10000)
    check('a moved chat that doesn\'t come back on the new login is not sent its continue, and the person is told',
      stateOf('pm-stop-7') === 'failed' && sentNotices.length === sent7 && pinOf(m1.sid) === 'eve' &&
      messages.some((m) => m === 'WARN: Couldn\'t continue "Move me" automatically: it didn\'t start again on ' + eveLabel + '\'s pinning login.'))
    wrapperStarts = true

    clearNotes()
    chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
    await ext._test.syncPins()
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pinned: 'ask' })
    let late = null
    q.info.push(new Promise((r) => { late = r }))
    stopChat(m1, 'pm-stop-8')
    await ext._test.checkLimits()
    fs.appendFileSync(m1.file, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: 't9', name: 'Bash', input: {} }] } }) + '\n')
    late('Move to ' + eveLabel + ' and Continue')
    await waitFor(() => stateOf('pm-stop-8') === 'moved', 5000)
    check('Ask answered after the chat carried on by itself: not moved, said in the log only (S57)', stateOf('pm-stop-8') === 'moved' && pinOf(m1.sid) === 'dana' &&
      messages.some((m) => m.startsWith('OUT: ') && m.endsWith('auto-continue: "Move me" carried on before its move to "eve"; not moved')) &&
      !messages.some((m) => /^(INFO|WARN): "Move me" has carried on since it stopped/.test(m)))

    clearNotes()
    let late9 = null
    q.info.push(new Promise((r) => { late9 = r }))
    stopChat(m1, 'pm-stop-9')
    await ext._test.checkLimits()
    chatPinsLib.remove(TEST_ROOT, m1.sid)
    store.setPin(TEST_ROOT, MFOLDER, null)
    late9('Move to ' + eveLabel + ' and Continue')
    await waitFor(() => stateOf('pm-stop-9') === 'failed' || stateOf('pm-stop-9') === 'sent', 5000)
    check('Move answered after the chat was unpinned: nothing pinned, said in the log only (S57)', stateOf('pm-stop-9') === 'failed' && pinOf(m1.sid) === undefined &&
      messages.some((m) => m.startsWith('OUT: ') && m.endsWith('auto-continue: not moving "Move me" to "eve": no longer pinned to "dana"')) &&
      !messages.some((m) => /^(INFO|WARN): "Move me" isn't pinned to /.test(m)),
    stateOf('pm-stop-9') + ' / ' + pinOf(m1.sid))
    chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
    await ext._test.syncPins()

    {
      const cpM = require('child_process')
      const gone = cpM.spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
      await new Promise((r) => gone.on('exit', r))
      stopChat(m1, 'pm-stop-10')
      autoLib.claim(TEST_ROOT, { id: 'pm-stop-10', chat: m1.sid, file: m1.file, title: 'Move me', account: 'dana', pinned: true, kind: 'session', state: 'new' })
      autoLib.mark(TEST_ROOT, 'pm-stop-10', { state: 'moving', to: 'eve', movingBy: gone.pid, movingAt: Date.now() })
      const cutWords = 'WARN: Couldn\'t continue "Move me" automatically: its move to ' + eveLabel + ' didn\'t finish.'
      const cut0 = messages.filter((m) => m === cutWords).length
      await ext._test.checkLimits()
      await ext._test.checkLimits()
      check('a move left at "moving" by a window that closed becomes failed, and the person is told once',
        stateOf('pm-stop-10') === 'failed' && messages.filter((m) => m === cutWords).length === cut0 + 1, stateOf('pm-stop-10'))
      stopChat(m1, 'pm-stop-10b')
      autoLib.claim(TEST_ROOT, { id: 'pm-stop-10b', chat: m1.sid, file: m1.file, title: 'Move me', account: 'dana', pinned: true, kind: 'session', state: 'new' })
      autoLib.mark(TEST_ROOT, 'pm-stop-10b', { state: 'moving', to: 'eve', movingBy: process.pid, movingAt: Date.now() - 10e3 })
      await ext._test.checkLimits()
      check('a move under way in a window that is still open is left to it', stateOf('pm-stop-10b') === 'moving')
      autoLib.mark(TEST_ROOT, 'pm-stop-10b', { movingAt: Date.now() - 3 * 60e3 })
      await ext._test.checkLimits()
      check('and one moving for over two minutes is taken as cut off', stateOf('pm-stop-10b') === 'failed')
    }

    store.setAutoContinue(TEST_ROOT, { mode: 'off', pinned: 'ask' })
    stopChat(m1, 'pm-stop-11')
    autoLib.claim(TEST_ROOT, { id: 'pm-stop-11', chat: m1.sid, file: m1.file, title: 'Move me', account: 'dana', pinned: true, kind: 'session',
      state: 'waiting', resetAt: Date.now() - 2 * 60e3, stoppedAt: Date.now() - 300e3 })
    await ext._test.checkLimits()
    await waitFor(() => stateOf('pm-stop-11') === 'sent' || stateOf('pm-stop-11') === 'cancelled', 5000)
    check('a pinned chat waiting by its own choice (Ask, then Continue at) still continues while the main mode is Do nothing',
      stateOf('pm-stop-11') === 'sent', stateOf('pm-stop-11'))

    {
      const eveCreds = profiles.readPayload(TEST_ROOT, 'eve').credentials
      profiles.dropMainLogin(TEST_ROOT, 'eve')
      const calls0 = trackerCalls.length
      const polled = await trackerLib.poll(TEST_ROOT, 'eve', { force: true })
      check('a pinning-only account\'s usage is read through its pinning login', polled && polled.polled === true &&
        trackerCalls.slice(calls0).includes('usage:AT-RT-EVEPIN'), JSON.stringify(polled) + ' ' + trackerCalls.slice(calls0).join(','))
      usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
        { kind: 'session', percent: 1, resets_at: new Date(Date.now() + 4 * 3600e3).toISOString() },
        { kind: 'weekly_all', percent: 1, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
      ] }, Date.now())
      const eveRow = ext._test.snapshotRows().find((r) => r.name === 'eve') || {}
      check('its row has usage figures, isn\'t marked as needing a sign-in, and says pinning only', eveRow.pinningOnly === true && !eveRow.needsLogin &&
        !!eveRow.session && autoLib.hasRoom(eveRow, 'session'), JSON.stringify(eveRow))
      const m3 = newChat('pinmove-chat-3', 'Not pinned')
      showTabs(['Not pinned'])
      store.setAutoContinue(TEST_ROOT, { mode: 'ask', pick: 'order', order: ['eve'], pinned: 'move' })
      const b12 = infoButtons.length
      q.info.push(undefined)
      stopChat(m3, 'pm-stop-12')
      await ext._test.checkLimits()
      await settleNotes()
      const asked12 = infoButtons.slice(b12)[0] || { b: [], m: '' }
      check('a stopped chat that isn\'t pinned is never offered a switch to it', !!asked12.m && !asked12.b.some((b) => b.includes(eveLabel)) &&
        (autoLib.readState(TEST_ROOT).stops['pm-stop-12'] || {}).to !== 'eve', JSON.stringify(asked12))
      const live12 = profiles.activeProfile(TEST_ROOT)
      const liveUuid = profiles.readMeta(TEST_ROOT, live12).accountUuid
      const liveCache = usageLib.readRawCacheForKey(TEST_ROOT, liveUuid)
      usageLib.writeCacheForKey(TEST_ROOT, liveUuid, { limits: [
        { kind: 'session', percent: 100, resets_at: new Date(Date.now() + 3600e3).toISOString() },
        { kind: 'weekly_all', percent: 40, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
      ] }, Date.now())
      store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
      stopChat(m3, 'pm-stop-13')
      autoLib.claim(TEST_ROOT, { id: 'pm-stop-13', chat: m3.sid, file: m3.file, title: 'Not pinned', account: live12, pinned: false, kind: 'session',
        state: 'waiting', resetAt: Date.now() - 2 * 60e3, to: 'eve', noRoom: true, stoppedAt: Date.now() - 300e3 })
      const m13 = messages.length
      await ext._test.checkLimits()
      await waitFor(() => ['sent', 'failed'].includes(stateOf('pm-stop-13')), 10000)
      check('a wait planned for an account that became pinning only is picked again when due: not switched to it, and continued',
        profiles.activeProfile(TEST_ROOT) === live12 && stateOf('pm-stop-13') === 'sent' &&
        !messages.slice(m13).some((m) => /pinning only|Couldn't switch/.test(m)), stateOf('pm-stop-13') + ' / ' + messages.slice(m13).join(' || '))
      if (liveCache && liveCache.utilization) usageLib.writeCacheForKey(TEST_ROOT, liveUuid, liveCache.utilization, Date.now())
      clearNotes()
      showTabs(['Move me'])
      store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'], pinned: 'move' })
      stopChat(m1, 'pm-stop-14')
      await ext._test.checkLimits()
      await waitFor(() => stateOf('pm-stop-14') === 'sent' || stateOf('pm-stop-14') === 'failed', 10000)
      check('a stopped pinned chat moves to it', stateOf('pm-stop-14') === 'sent' && pinOf(m1.sid) === 'eve' &&
        (autoLib.readState(TEST_ROOT).stops['pm-stop-14'] || {}).movedTo === 'eve', stateOf('pm-stop-14'))
      profiles.restoreMainLogin(TEST_ROOT, 'eve', eveCreds)
    }

    {
      const others = profiles.list(TEST_ROOT).map((p) => p.name).filter((n) => n !== 'dana' && n !== 'eve' && (profiles.readMeta(TEST_ROOT, n) || {}).accountUuid)
      const [px, py] = others
      const uuidOf = (n) => profiles.readMeta(TEST_ROOT, n).accountUuid
      const usage = (n, s, w) => usageLib.writeCacheForKey(TEST_ROOT, uuidOf(n), { limits: [
        { kind: 'session', percent: s, resets_at: new Date(Date.now() + 4 * 3600e3).toISOString() },
        { kind: 'weekly_all', percent: w, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
      ] }, Date.now())
      const pinnedWas = { x: fs.existsSync(loginsLib.metaFile(TEST_ROOT, px)), y: fs.existsSync(loginsLib.metaFile(TEST_ROOT, py)) }
      const cacheWas = ['eve', px, py].map((n) => { const f = usageLib.cachePathForKey(TEST_ROOT, uuidOf(n)); return [f, fs.existsSync(f) ? fs.readFileSync(f) : null] })
      givePinning(px, px + '@example.com', uuidOf(px), 'RT-PX', 20.5)
      givePinning(py, py + '@example.com', uuidOf(py), 'RT-PY', 20.5)
      usage('eve', 10, 95)
      usage(px, 20, 20)
      usage(py, 30, 30)
      clearNotes()
      chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
      await ext._test.syncPins()
      showTabs(['Move me'])
      store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'room', order: [px], pinned: 'move' })
      ext._test.forgetPageAnswers()
      const ready = ext._test.pageState().autoContinue.pinnedReady || []
      check('the page is told which accounts can take a pinned chat (a pinning login of their own)', ['eve', px, py].every((n) => ready.includes(n)),
        JSON.stringify(ready))
      await ext._test.onPageMessage({ type: 'autoContinue', pinnedPick: 'order', pinnedOrder: ['eve', px, py, '../x', 'nobody'] })
      const acP = store.getAutoContinue(TEST_ROOT)
      check('the page saves the pinned chats\' own choice and order, apart from the main ones', acP.pinnedPick === 'order' && acP.pick === 'room' &&
        JSON.stringify(acP.pinnedOrder.slice(0, 3)) === JSON.stringify(['eve', px, py]) && !acP.pinnedOrder.includes('nobody') && JSON.stringify(acP.order) === JSON.stringify([px]),
      JSON.stringify(acP))
      check('(eve, at 95% of its week, would never be switched to for a chat that isn\'t pinned)',
        !autoLib.hasRoom(ext._test.snapshotRows().find((r) => r.name === 'eve'), 'session'))
      stopChat(m1, 'pm-order-1')
      await ext._test.checkLimits()
      await waitFor(() => ['sent', 'failed'].includes(stateOf('pm-order-1')), 10000)
      const o1 = autoLib.readState(TEST_ROOT).stops['pm-order-1'] || {}
      check('a pinned chat at its limit moves to the first account in its own order, using what is left on one at 95% of its week',
        o1.state === 'sent' && o1.movedTo === 'eve' && pinOf(m1.sid) === 'eve', JSON.stringify(o1))
      clearNotes()
      stopChat(m1, 'pm-order-2')
      await ext._test.checkLimits()
      await waitFor(() => ['sent', 'failed'].includes(stateOf('pm-order-2')), 10000)
      const o2 = autoLib.readState(TEST_ROOT).stops['pm-order-2'] || {}
      check('stopped again there, it moves on to the next in its order, not back to the one it left',
        o2.state === 'sent' && o2.account === 'eve' && o2.movedTo === px && pinOf(m1.sid) === px, JSON.stringify(o2))
      clearNotes()
      chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
      await ext._test.syncPins()
      autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid) delete e.movedTo })
      await ext._test.onPageMessage({ type: 'autoContinue', pinnedOrder: [py, 'eve', px] })
      stopChat(m1, 'pm-order-3')
      await ext._test.checkLimits()
      await waitFor(() => ['sent', 'failed'].includes(stateOf('pm-order-3')), 10000)
      check('with another order, it moves to the first of that one', (autoLib.readState(TEST_ROOT).stops['pm-order-3'] || {}).movedTo === py && pinOf(m1.sid) === py,
        JSON.stringify(autoLib.readState(TEST_ROOT).stops['pm-order-3']))
      clearNotes()
      chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
      await ext._test.syncPins()
      autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid) delete e.movedTo })
      await ext._test.onPageMessage({ type: 'autoContinue', pinnedPick: 'least' })
      stopChat(m1, 'pm-order-4')
      await ext._test.checkLimits()
      await waitFor(() => ['sent', 'failed'].includes(stateOf('pm-order-4')), 10000)
      check('set to the least limit left, it moves to the account closest to used up that still has some', (autoLib.readState(TEST_ROOT).stops['pm-order-4'] || {}).movedTo === 'eve',
        JSON.stringify(autoLib.readState(TEST_ROOT).stops['pm-order-4']))
      autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid) delete e.movedTo })

      {
        const offRound = async (id, patch) => {
          clearNotes()
          chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
          await ext._test.syncPins()
          autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid) delete e.movedTo })
          await ext._test.onPageMessage(Object.assign({ type: 'autoContinue' }, patch))
          stopChat(m1, id)
          await ext._test.checkLimits()
          await waitFor(() => ['sent', 'failed', 'waiting'].includes(stateOf(id)), 10000)
          await settleNotes()
          return autoLib.readState(TEST_ROOT).stops[id] || {}
        }
        const off1 = await offRound('pm-off-order-1', { pinnedPick: 'order', pinnedOrder: ['eve', px, py], pinnedOff: ['eve'] })
        check('the page saves the accounts switched off for pinned chats, apart from the order',
          JSON.stringify(store.getAutoContinue(TEST_ROOT).pinnedOff) === '["eve"]' && JSON.stringify(store.getAutoContinue(TEST_ROOT).pinnedOrder.slice(0, 3)) === JSON.stringify(['eve', px, py]))
        check('in my order with the first account switched off, a pinned chat at its limit moves to the second',
          off1.state === 'sent' && off1.movedTo === px && pinOf(m1.sid) === px, JSON.stringify(off1))
        const off2 = await offRound('pm-off-order-2', { pinnedOff: ['eve', px] })
        check('with the first two switched off, it moves to the third', off2.state === 'sent' && off2.movedTo === py && pinOf(m1.sid) === py, JSON.stringify(off2))
        const off3 = await offRound('pm-off-room', { pinnedPick: 'room', pinnedOff: [px] })
        check('the most limit: the account with the most is px, but switched off, so it moves to py', off3.movedTo === py && pinOf(m1.sid) === py, JSON.stringify(off3))
        const off4 = await offRound('pm-off-least', { pinnedPick: 'least', pinnedOff: ['eve'] })
        check('the least limit left: eve (closest to used up) is switched off, so it moves to py, the next closest', off4.movedTo === py && pinOf(m1.sid) === py, JSON.stringify(off4))
        const off5 = await offRound('pm-off-all', { pinnedPick: 'order', pinnedOff: ['eve', px, py] })
        check('all switched off: the pinned chat acts as if no account had room and waits for its own account\'s reset',
          off5.state === 'waiting' && !off5.movedTo && pinOf(m1.sid) === 'dana', JSON.stringify(off5))
        autoLib.updateState(TEST_ROOT, (st) => { if (st.stops['pm-off-all']) st.stops['pm-off-all'].state = 'cancelled' })
        chatPinsLib.set(TEST_ROOT, m1.sid, 'eve', 'Move me')
        await ext._test.syncPins()
        check('a chat pinned by hand to an account switched off stays there', pinOf(m1.sid) === 'eve' && store.getAutoContinue(TEST_ROOT).pinnedOff.includes('eve'))
        await ext._test.onPageMessage({ type: 'autoContinue', pinnedPick: 'least', pinnedOff: [] })
        check('switching them all on again empties the list', JSON.stringify(store.getAutoContinue(TEST_ROOT).pinnedOff) === '[]')
        chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
        await ext._test.syncPins()
        autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid) delete e.movedTo })

        const eveCache = usageLib.cachePathForKey(TEST_ROOT, 'uuid-eve')
        const eveCacheWas = fs.existsSync(eveCache) ? fs.readFileSync(eveCache) : null
        store.setLabels(TEST_ROOT, 'account', py, ['Fable'])
        store.setLabels(TEST_ROOT, 'chat', m1.sid, ['fable'])
        const lab1 = await offRound('pm-label-1', { pinnedPick: 'order', pinnedOrder: ['eve', px, py], pinnedOff: [] })
        check('labels: a labelled chat at its limit moves only to an account sharing its label, before the order',
          lab1.state === 'sent' && lab1.movedTo === py && pinOf(m1.sid) === py, JSON.stringify(lab1))
        store.setLabels(TEST_ROOT, 'chat', m1.sid, ['Nobody has this'])
        const lab2 = await offRound('pm-label-2', {})
        check('labels: a labelled chat with no account sharing its label waits, never spilling over to accounts with no label',
          lab2.state === 'waiting' && !lab2.movedTo && pinOf(m1.sid) === 'dana', JSON.stringify(lab2))
        autoLib.updateState(TEST_ROOT, (st) => { if (st.stops['pm-label-2']) st.stops['pm-label-2'].state = 'cancelled' })
        store.setLabels(TEST_ROOT, 'chat', m1.sid, [])
        const lab3 = await offRound('pm-label-3', {})
        check('labels: a chat with no label never moves to an account with labels (eve, the first in the order, takes it)',
          lab3.state === 'sent' && lab3.movedTo === 'eve' && pinOf(m1.sid) === 'eve', JSON.stringify(lab3))

        clearNotes()
        roomOnEveM()
        chatPinsLib.set(TEST_ROOT, m1.sid, py, 'Move me')
        await ext._test.syncPins()
        store.setLabels(TEST_ROOT, 'chat', m1.sid, ['Fable'])
        fs.mkdirSync(INUSE, { recursive: true })
        fs.writeFileSync(path.join(INUSE, (notePid++) + '.json'), JSON.stringify({ v: 1, name: py, pid: process.pid, sessionId: m1.sid, cwd: MFOLDER, startedAt: Date.now() }))
        const popUps = () => infoButtons.filter((x) => / now belongs? on another account because of this label change\.$/.test(x.m))
        const before = popUps().length
        q.info.push('Move at the limit')
        await ext._test.onPageMessage({ type: 'setLabels', kind: 'account', key: py, labels: ['Opus'] })
        const pop = popUps()[before]
        check('labels: a change that leaves a running pinned chat on an account it may not use names it, with the two buttons',
          !!pop && /^".+" now belongs on another account because of this label change\.$/.test(pop.m) && JSON.stringify(pop.b) === '["Move now","Move at the limit"]',
          JSON.stringify(pop))
        check('labels: Move at the limit leaves it where it is (its next move follows the labels)', pinOf(m1.sid) === py)
        store.setLabels(TEST_ROOT, 'account', 'eve', ['fable'])
        q.info.push('Move now')
        await ext._test.onPageMessage({ type: 'setLabels', kind: 'chat', key: m1.sid, labels: ['Fable'] })
        await waitFor(() => pinOf(m1.sid) === 'eve', 10000)
        check('labels: Move now moves it by hand to the account its labels allow', popUps().length === before + 2 && pinOf(m1.sid) === 'eve', pinOf(m1.sid))
        clearNotes()
        fs.mkdirSync(INUSE, { recursive: true })
        fs.writeFileSync(path.join(INUSE, (notePid++) + '.json'), JSON.stringify({ v: 1, name: 'eve', pid: process.pid, sessionId: m1.sid, cwd: MFOLDER, startedAt: Date.now() }))
        q.info.push('Move now')
        await ext._test.onPageMessage({ type: 'setLabels', kind: 'account', key: 'eve', labels: ['Fable'] })
        check('labels: a change that leaves every running chat where it may be asks nothing', popUps().length === before + 2)
        q.info.length = 0
        for (const n of [py, 'eve']) store.setLabels(TEST_ROOT, 'account', n, [])
        store.setLabels(TEST_ROOT, 'chat', m1.sid, [])
        clearNotes()
        {
          const sid = '33333333-3333-4333-8333-333333333333'
          const lfolder = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cs-labels-'))
          store.setLabels(TEST_ROOT, 'folder', lfolder, ['Fable'])
          store.setLabels(TEST_ROOT, 'account', py, ['Fable'])
          chatPinsLib.set(TEST_ROOT, sid, py, 'Folder labelled')
          await ext._test.syncPins()
          fs.mkdirSync(INUSE, { recursive: true })
          fs.writeFileSync(path.join(INUSE, (notePid++) + '.json'), JSON.stringify({ v: 1, name: py, pid: process.pid, sessionId: sid, cwd: lfolder, startedAt: Date.now() }))
          q.info.push('Move now')
          await ext._test.onPageMessage({ type: 'setLabels', kind: 'account', key: py, labels: ['Opus'] })
          await new Promise((r) => setTimeout(r, 200))
          const lands = pinOf(sid)
          check('labels: a running chat not listed yet, labelled only through its folder, is never sent to an account with no label by Move now',
            lands === py, 'pinned to ' + lands)
          q.info.length = 0
          clearNotes()
          chatPinsLib.remove(TEST_ROOT, sid)
          store.setLabels(TEST_ROOT, 'account', py, [])
          store.setLabels(TEST_ROOT, 'folder', lfolder, [])
          await ext._test.syncPins()
          fs.rmSync(lfolder, { recursive: true, force: true })
        }
        {
          const sid = '44444444-4444-4444-8444-444444444444'
          const real = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cs-labels-real-'))
          const link = real + '-link'
          fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir')
          store.setLabels(TEST_ROOT, 'folder', link, ['Fable'])
          store.setLabels(TEST_ROOT, 'account', py, ['Fable'])
          chatPinsLib.set(TEST_ROOT, sid, py, 'Linked folder labelled')
          await ext._test.syncPins()
          fs.mkdirSync(INUSE, { recursive: true })
          fs.writeFileSync(path.join(INUSE, (notePid++) + '.json'), JSON.stringify({ v: 1, name: py, pid: process.pid, sessionId: sid, cwd: link, startedAt: Date.now() }))
          q.info.push('Move now')
          await ext._test.onPageMessage({ type: 'setLabels', kind: 'account', key: py, labels: ['Opus'] })
          await new Promise((r) => setTimeout(r, 200))
          const lands = pinOf(sid)
          check('labels: the same with the chat started in its folder through a link: still never sent to an account with no label',
            lands === py, 'pinned to ' + lands)
          q.info.length = 0
          clearNotes()
          chatPinsLib.remove(TEST_ROOT, sid)
          store.setLabels(TEST_ROOT, 'account', py, [])
          store.setLabels(TEST_ROOT, 'folder', link, [])
          await ext._test.syncPins()
          fs.rmSync(link, { recursive: true, force: true })
          fs.rmSync(real, { recursive: true, force: true })
        }
        if (eveCacheWas) fs.writeFileSync(eveCache, eveCacheWas); else fs.rmSync(eveCache, { force: true })
        autoLib.updateState(TEST_ROOT, (st) => { for (const k of Object.keys(st.stops)) if (/^pm-label-/.test(k)) delete st.stops[k] })
        chatPinsLib.set(TEST_ROOT, m1.sid, 'dana', 'Move me')
        await ext._test.syncPins()
        autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid) delete e.movedTo })
      }

      {
        const danaCache = usageLib.cachePathForKey(TEST_ROOT, uuidOf('dana'))
        const danaCacheWas = fs.existsSync(danaCache) ? fs.readFileSync(danaCache) : null
        const moveFresh = () => autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat) { delete e.movedTo; if (e.early) e.at -= 3600e3 } })
        const pinTo = async (c, n) => { chatPinsLib.set(TEST_ROOT, c.sid, n, c.title); await ext._test.syncPins() }
        const working = (c, status) => {
          const at = (s) => new Date(Date.now() - s * 1000).toISOString()
          fs.writeFileSync(c.file, [{ type: 'custom-title', customTitle: c.title },
            { type: 'user', timestamp: at(120), cwd: MFOLDER, permissionMode: 'auto', message: { role: 'user', content: 'go on' } },
            { type: 'assistant', sessionId: c.sid, timestamp: at(60), message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'text', text: 'Working on it.' }] } },
          ].map((r) => JSON.stringify(r)).join('\n') + '\n')
          sessionOf(c, status)
          ext._test.refreshContext()
        }

        clearNotes()
        await pinTo(m1, 'dana')
        showTabs(['Move me'])
        await ext._test.onPageMessage({ type: 'autoContinue', mode: 'switch', pinned: 'off', pinnedPick: 'room' })
        check('the page saves Do nothing for pinned chats', store.getAutoContinue(TEST_ROOT).pinned === 'off' && store.getAutoContinue(TEST_ROOT).mode === 'switch')
        const sentOff = sentNotices.length
        stopChat(m1, 'pm-off-1')
        await ext._test.checkLimits()
        await tick()
        check('Do nothing for pinned chats: one at its limit is left stopped (not moved, not continued, not waiting), while the main mode is Switch',
          stateOf('pm-off-1') === undefined && pinOf(m1.sid) === 'dana' && sentNotices.length === sentOff, stateOf('pm-off-1'))

        store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedEarly; delete reg.autoContinuePinnedWeekly; delete reg.autoContinueWeekly })
        await ext._test.onPageMessage({ type: 'autoContinue', early: 70, weekly: 97 })
        let acE = ext._test.pageState().autoContinue
        check('until picked, the pinned share is at the limit (not the main 70%) and the pinned weekly share follows the main one (the page is told)', acE.pinnedEarly === null && acE.pinnedEarlySet === false &&
          acE.weekly === 97 && acE.weeklySet === true && acE.pinnedWeekly === 97 && acE.pinnedWeeklySet === false, JSON.stringify(acE))
        await ext._test.onPageMessage({ type: 'autoContinue', pinnedEarly: 85, pinnedWeekly: 95, weekly: 120 })
        acE = ext._test.pageState().autoContinue
        check('the page saves the pinned chats\' own share and weekly share, and refuses a weekly share out of range', acE.pinnedEarly === 85 && acE.pinnedEarlySet === true &&
          acE.pinnedWeekly === 95 && acE.pinnedWeeklySet === true && acE.weekly === 97 && acE.early === 70, JSON.stringify(acE))

        usage('dana', 86, 30)
        clearNotes()
        moveFresh()
        working(m1, 'idle')
        await pinTo(m1, 'dana')
        showTabs(['Move me'])
        await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'move', pinnedPick: 'least' })
        store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedEarly })
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('with no "when" picked for pinned chats, none moves early, though the main share is 70% and dana is at 86%',
          pinOf(m1.sid) === 'dana' && store.getAutoContinue(TEST_ROOT).early === 70 && store.getAutoContinue(TEST_ROOT).pinnedEarly === null, pinOf(m1.sid))
        await ext._test.onPageMessage({ type: 'autoContinue', pinnedEarly: 85 })
        const sentE = sentNotices.length
        const closedE = closedM.length
        await ext._test.pinnedEarlyCheck()
        await waitFor(() => pinOf(m1.sid) !== 'dana', 5000)
        const e1 = Object.values(autoLib.readState(TEST_ROOT).stops).find((e) => e.chat === m1.sid && e.early) || {}
        check('an idle pinned chat moves early, at once, when its account reaches the pinned share: to the least limit left that is well under the shares (not eve at 95% of its week)',
          pinOf(m1.sid) === py && e1.movedTo === py && e1.account === 'dana' && closedM.slice(closedE).includes('Move me') &&
          executed.some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === m1.sid), JSON.stringify(e1) + ' pin ' + pinOf(m1.sid))
        check('no "continue" is sent for an early move (the chat had not stopped)', sentNotices.length === sentE)
        const pyLabel = store.displayOf(TEST_ROOT, py).label || py
        check('the person is told which chat moved early, where, and why', messages.some((m) => m === 'INFO: Moved "Move me" from ' + danaLabel + ' to ' + pyLabel +
          ' early: ' + danaLabel + ' reached 86% of its 5-hour limit. It runs on ' + pyLabel + '\'s pinning login from now on.'), messages.slice(-4).join(' || '))
        {
          const mv = actLib.list(TEST_ROOT, { limit: 500 }).entries.find((e) => e.kind === 'pinmove' && e.chatId === m1.sid && e.early === true)
          check('the activity log has the early move with the share that triggered it', !!mv && mv.from === 'dana' && mv.to === py && mv.limit === 'session' &&
            mv.fromUsed === 86 && mv.threshold === 85 && !mv.asked, JSON.stringify(mv))
        }

        clearNotes()
        await pinTo(m1, 'dana')
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('at most one early move per chat every ten minutes', pinOf(m1.sid) === 'dana')

        clearNotes()
        const ageEarly = () => autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid && e.early) e.at -= 11 * 60e3 })
        ageEarly()
        await ext._test.onPageMessage({ type: 'autoContinue', pinnedOff: [py] })
        await ext._test.pinnedEarlyCheck()
        await waitFor(() => pinOf(m1.sid) !== 'dana', 5000)
        check('an idle pinned chat moving early skips the account switched off (py, the least limit left): it goes to px', pinOf(m1.sid) === px, pinOf(m1.sid))
        clearNotes()
        await pinTo(m1, 'dana')
        ageEarly()
        await ext._test.onPageMessage({ type: 'autoContinue', pinnedOff: ['eve', px, py] })
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('with every account switched off, no pinned chat moves early', pinOf(m1.sid) === 'dana', pinOf(m1.sid))
        await ext._test.onPageMessage({ type: 'autoContinue', pinnedOff: [] })

        clearNotes()
        autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (e.chat === m1.sid && e.early) e.at -= 11 * 60e3 })
        await pinTo(m1, py)
        usage('dana', 5, 5)
        usage(py, 90, 30)
        await ext._test.onPageMessage({ type: 'autoContinue', pinnedPick: 'order', pinnedOrder: ['dana', 'eve', px, py] })
        await ext._test.pinnedEarlyCheck()
        await waitFor(() => pinOf(m1.sid) !== py, 5000)
        check('after the ten minutes it can move early again, never back to the account it moved away from, nor to one near its weekly share',
          pinOf(m1.sid) === px, pinOf(m1.sid))

        clearNotes()
        moveFresh()
        await pinTo(m1, 'dana')
        usage('dana', 86, 30)
        usage(px, 80, 20)
        usage(py, 76, 30)
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('no account well under the share (px at 80%, py at 76%, the share 85%): it stays', pinOf(m1.sid) === 'dana')
        usage(px, 20, 20)
        usage(py, 30, 30)

        for (const p of ['wait', 'off']) {
          await ext._test.onPageMessage({ type: 'autoContinue', pinned: p })
          await ext._test.pinnedEarlyCheck()
          await tick()
          check('set to ' + (p === 'wait' ? 'Wait for its own account' : 'Do nothing') + ', a pinned chat never moves early', pinOf(m1.sid) === 'dana')
        }
        await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'move', pinnedEarly: null })
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('with the pinned "when" at the limit, no early move, even with the main share set', pinOf(m1.sid) === 'dana' && store.getAutoContinue(TEST_ROOT).early === 70)

        await ext._test.onPageMessage({ type: 'autoContinue', pinnedEarly: 85, pinnedPick: 'room' })
        clearNotes()
        moveFresh()
        working(m1, 'busy')
        const closedB = closedM.length
        const exB = executed.length
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('a replying pinned chat is pinned to the new account at once, but not reopened while it replies', pinOf(m1.sid) === px &&
          !closedM.slice(closedB).includes('Move me') && !executed.slice(exB).some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === m1.sid) &&
          ext._test.pageState().chatPins.find((p) => p.id === m1.sid).waiting === true, pinOf(m1.sid))
        const pxLabel = store.displayOf(TEST_ROOT, px).label || px
        check('and the person is told it moves when this reply finishes', messages.some((m) => m === 'INFO: ' + danaLabel + ' reached 86% of its 5-hour limit, so "Move me" moves to ' +
          pxLabel + ' when this reply finishes. It runs on ' + pxLabel + '\'s pinning login from then on.'), messages.slice(-3).join(' || '))
        working(m1, 'idle')
        await ext._test.fastTick()
        await waitFor(() => executed.slice(exB).some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === m1.sid), 5000)
        check('once the reply finished, it reopens on the new account, still with no "continue"', closedM.slice(closedB).includes('Move me') &&
          executed.slice(exB).some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === m1.sid) && sentNotices.length === sentE)

        clearNotes()
        moveFresh()
        await pinTo(m1, 'dana')
        working(m1, 'busy')
        fs.mkdirSync(INUSE, { recursive: true })
        const oldNote = path.join(INUSE, (notePid++) + '.json')
        fs.writeFileSync(oldNote, JSON.stringify({ v: 1, name: 'dana', pid: process.pid, sessionId: m1.sid, cwd: MFOLDER, startedAt: Date.now() }))
        const exL = executed.length
        const sentL = sentNotices.length
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('(a replying chat moved early: pinned to px at once, waiting for its reply)', pinOf(m1.sid) === px, pinOf(m1.sid))
        await new Promise((r) => setTimeout(r, 20))
        stopChat(m1, 'pm-early-stop', 0.005)
        await ext._test.checkLimits()
        await tick()
        check('its reply stopped at dana\'s limit before the reopen: nothing is done for it yet (no wait, no move, nothing sent)',
          stateOf('pm-early-stop') === undefined && pinOf(m1.sid) === px && sentNotices.length === sentL, stateOf('pm-early-stop'))
        fs.rmSync(oldNote, { force: true })
        await ext._test.fastTick()
        await waitFor(() => executed.slice(exL).some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === m1.sid), 5000)
        await ext._test.checkLimits()
        await waitFor(() => ['sent', 'failed'].includes(stateOf('pm-early-stop')), 8000)
        const sL = autoLib.readState(TEST_ROOT).stops['pm-early-stop'] || {}
        check('after its reopen on px, the stop is put down to dana (where it stopped), not moved a second time, and continued once on px',
          sL.state === 'sent' && sL.account === 'dana' && sL.movedTo === px && pinOf(m1.sid) === px && sentNotices.length === sentL + 1, JSON.stringify(sL) + ' pin ' + pinOf(m1.sid))
        {
          const ents = actLib.list(TEST_ROOT, { limit: 500 }).entries
          const c = ents.find((e) => e.kind === 'continue' && e.chatId === m1.sid)
          const st = ents.find((e) => e.kind === 'stop' && e.chatId === m1.sid)
          check('the log says it stopped on dana and continued on px, with no second move', !!c && c.how === 'switched' && c.outcome === 'sent' && c.accountLabel === pxLabel &&
            !!st && st.accountLabel === danaLabel && !ents.some((e) => e.kind === 'pinmove' && e.chatId === m1.sid && !e.early && e.from === px),
          JSON.stringify(c) + ' ' + JSON.stringify(st))
        }
        await ext._test.checkLimits()
        await tick()
        check('and it is continued only once', sentNotices.length === sentL + 1 && pinOf(m1.sid) === px)
        autoLib.mark(TEST_ROOT, 'pm-early-stop', { state: 'done' })
        working(m1, 'idle')

        const m5 = newChat('pinmove-chat-5', 'Second chat')
        clearNotes()
        moveFresh()
        working(m1, 'idle')
        working(m5, 'idle')
        await pinTo(m1, 'dana')
        await pinTo(m5, 'dana')
        showTabs(['Move me', 'Second chat'])
        usageLib.writeCacheForKey(TEST_ROOT, uuidOf('dana'), { limits: [
          { kind: 'session', percent: 88, resets_at: new Date(Date.now() + 3 * 3600e3).toISOString() },
          { kind: 'weekly_all', percent: 30, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
        ] }, Date.now())
        await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'ask' })
        const bA = infoButtons.length
        q.info.push('Move Now')
        await ext._test.pinnedEarlyCheck()
        await waitFor(() => pinOf(m1.sid) === px && pinOf(m5.sid) === px, 5000)
        const asks = infoButtons.slice(bA).filter((x) => x.b.includes('Move Now'))
        check('Ask: one question for the account, listing its pinned chats', asks.length === 1 && ['"Move me" and "Second chat"', '"Second chat" and "Move me"'].some((two) =>
          asks[0].m === danaLabel + ' reached 88% of its 5-hour limit. Move its pinned chats ' + two + ' to ' + pxLabel + ' now, so work doesn\'t stop?') &&
          asks[0].b.includes('Not Now'), JSON.stringify(asks))
        check('and Move Now moves them both, logged as the person\'s choice', pinOf(m1.sid) === px && pinOf(m5.sid) === px &&
          actLib.list(TEST_ROOT, { limit: 500 }).entries.filter((e) => e.kind === 'pinmove' && e.early && e.asked === true).length === 2)
        clearNotes()
        moveFresh()
        await pinTo(m1, 'dana')
        const bB = infoButtons.length
        await ext._test.pinnedEarlyCheck()
        await tick()
        check('the same account window is not asked about again', infoButtons.length === bB && pinOf(m1.sid) === 'dana')

        clearNotes()
        moveFresh()
        await pinTo(m1, 'dana')
        await pinTo(m5, 'dana')
        usageLib.writeCacheForKey(TEST_ROOT, uuidOf('dana'), { limits: [
          { kind: 'session', percent: 89, resets_at: new Date(Date.now() + 3.5 * 3600e3).toISOString() },
          { kind: 'weekly_all', percent: 30, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
        ] }, Date.now())
        const realPid = process.pid
        const asPid = (pid) => Object.defineProperty(process, 'pid', { value: pid, configurable: true, writable: true })
        const bW = infoButtons.length
        try {
          asPid(realPid + 777777)
          showTabs(['Second chat'])
          q.info.push('Not Now')
          await ext._test.pinnedEarlyCheck()
          await tick()
        } finally { asPid(realPid) }
        showTabs(['Move me'])
        q.info.push('Move Now')
        await ext._test.pinnedEarlyCheck()
        await waitFor(() => pinOf(m1.sid) === px, 5000)
        await waitFor(() => messages.some((m) => m.startsWith('INFO: Moved "Move me" from ' + danaLabel) && m.includes('89%')), 5000)
        const asksW = infoButtons.slice(bW).filter((x) => x.b.includes('Move Now'))
        check('Ask, two windows: the other window asks about the chat it shows, and this window still asks about its own (one question each)',
          asksW.length === 2 && asksW[0].m.includes('"Second chat"') && !asksW[0].m.includes('"Move me"') && asksW[1].m.includes('"Move me"') &&
          !asksW[1].m.includes('"Second chat"') && pinOf(m1.sid) === px && pinOf(m5.sid) === 'dana', JSON.stringify(asksW.map((x) => x.m)))
        await pinTo(m1, 'dana')
        moveFresh()
        clearNotes()
        const bW2 = infoButtons.length
        try {
          asPid(realPid + 888888)
          showTabs(['Move me', 'Second chat'])
          await ext._test.pinnedEarlyCheck()
          await tick()
        } finally { asPid(realPid) }
        check('a chat asked about in one window is never asked about in another in the same account window', !infoButtons.slice(bW2).some((x) => x.b.includes('Move Now')) &&
          pinOf(m5.sid) === 'dana' && pinOf(m1.sid) === 'dana', JSON.stringify(infoButtons.slice(bW2).map((x) => x.m)) + ' m1 ' + pinOf(m1.sid) + ' m5 ' + pinOf(m5.sid))
        showTabs(['Move me'])

        moveFresh()
        clearNotes()
        working(m1, 'idle')
        usageLib.writeCacheForKey(TEST_ROOT, uuidOf('dana'), { limits: [
          { kind: 'session', percent: 89, resets_at: new Date(Date.now() + 3.7 * 3600e3).toISOString() },
          { kind: 'weekly_all', percent: 30, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
        ] }, Date.now())
        let answer = null
        q.info.push(new Promise((r) => { answer = r }))
        const bLate = infoButtons.length
        await ext._test.pinnedEarlyCheck()
        await waitFor(() => infoButtons.slice(bLate).some((x) => x.b.includes('Move Now')), 3000)
        const askedLate = infoButtons.slice(bLate).some((x) => x.b.includes('Move Now'))
        stopChat(m1, 'pm-late-stop', 1)
        if (answer) answer('Move Now')
        if (!askedLate) q.info.splice(0, q.info.length)
        await tick()
        await tick()
        check('Move Now answered after the chat stopped at its limit: it is not moved early', askedLate && pinOf(m1.sid) === 'dana', pinOf(m1.sid))
        working(m1, 'idle')

        ext._test.setPockets(null)
        console.log('\n-- seats: a pinned chat moves between pinning logins without a restart --')
        {
          const seatsMap = new Map()
          const realSeats = require('../lib/seats.js')
          const noteOf = (x) => { fs.mkdirSync(INUSE, { recursive: true }); fs.writeFileSync(x.note, JSON.stringify({ v: 1, name: x.account, pid: process.pid, sessionId: x.sessionId, cwd: MFOLDER, startedAt: x.startedAt })) }
          const fake = { moves: [], fail: null, failTimes: Infinity, hold: null, mixup: false, on: true, asked: 0,
            supported: () => fake.on,
            list: () => { fake.asked++; return [...seatsMap.values()].map((x) => ({ ...x })) },
            forChat: (r, sid) => { fake.asked++; const x = [...seatsMap.values()].find((s) => s.sessionId === sid); return x ? { ...x } : null },
            allForChat: (r, sid) => { fake.asked++; return [...seatsMap.values()].filter((s) => s.sessionId === sid).map((x) => ({ ...x })) },
            move: async (r, ids, to, opts) => {
              fake.moves.push({ ids: [...ids], to })
              if (fake.hold) await fake.hold
              if (fake.fail && fake.failTimes > 0) { fake.failTimes--; return { ok: false, reason: fake.fail } }
              for (const id of ids) { const x = seatsMap.get(id); if (x) { x.account = to; noteOf(x) } }
              if (fake.mixup) {
                const rec = { v: 1, at: Date.now(), from: ['dana'], to, problems: [{ folder: to, holds: 'dana' }] }
                fs.writeFileSync(path.join(TEST_ROOT, 'pinning', '.seat-mixup'), JSON.stringify(rec))
                if (opts && opts.onProblem) setTimeout(() => opts.onProblem(rec), 10)
              }
              return { ok: true, moved: [...ids] }
            },
            takeMixup: (r) => realSeats.takeMixup(r),
            readMixup: (r) => realSeats.readMixup(r),
            mixupLine: (rec) => realSeats.mixupLine(rec),
          }
          const seatFor = (sid, account, keep) => {
            if (!keep) for (const [id, x] of seatsMap) if (x.sessionId === sid) seatsMap.delete(id)
            const id = 'seat-' + sid + '-' + seatsMap.size + '-' + Date.now()
            const x = { id, seat: path.join(TEST_ROOT, 'pinning', '.seats', id), pid: process.pid, sessionId: sid, cwd: MFOLDER,
              startedAt: Date.now(), startedOn: account, account, note: path.join(INUSE, (notePid++) + '.json') }
            seatsMap.set(id, x)
            noteOf(x)
          }
          const dropSeat = (sid) => { for (const [id, x] of seatsMap) if (x.sessionId === sid) seatsMap.delete(id) }
          const exWasS = vscode.commands.executeCommand
          vscode.commands.executeCommand = async (id, ...args) => {
            if (id === 'claude-vscode.editor.open') {
              const pin = chatPinsLib.read(TEST_ROOT).find((p) => p.id === args[0])
              if (pin && seatsMap.size && [...seatsMap.values()].some((x) => x.sessionId === args[0])) seatFor(args[0], pin.name)
            }
            return exWasS(id, ...args)
          }
          ext._test.setSeats(fake)
          ext._test.setSeatRetryMs(30)
          const labelOfN = (n) => store.displayOf(TEST_ROOT, n).label || n
          const opened = (sid, from) => executed.slice(from).some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === sid)
          const acts = () => actLib.list(TEST_ROOT, { limit: 500 }).entries
          try {
            store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedEarly })
            store.setAutoContinue(TEST_ROOT, { mode: 'switch', pinned: 'move' })
            usage('dana', 89, 30)
            moveFresh()
            clearNotes()
            await pinTo(m1, 'dana')
            seatFor(m1.sid, 'dana')
            showTabs([])
            check('a chat with a seat runs on the account its seat points at', ext._test.runningOn().get(m1.sid) === 'dana')
            const sentL = sentNotices.length
            const execL = executed.length
            const closedL = closedM.length
            const movesL = fake.moves.length
            stopChat(m1, 'pm-live-1')
            await ext._test.checkLimits()
            await waitFor(() => stateOf('pm-live-1') === 'sent' || stateOf('pm-live-1') === 'failed', 5000)
            const l1 = autoLib.readState(TEST_ROOT).stops['pm-live-1'] || {}
            const toL = (fake.moves[movesL] || {}).to
            check('at its limit, a chat with a live seat is moved by turning its seat, with no tab of it in this window',
              fake.moves.length === movesL + 1 && !!toL && toL !== 'dana' && l1.state === 'sent' && l1.movedTo === toL && l1.live === true, JSON.stringify(l1))
            check('its pin follows and it now runs on that account, read from its seat', pinOf(m1.sid) === toL && ext._test.runningOn().get(m1.sid) === toL &&
              wrapperLines().includes('chat\t' + m1.sid + '\t' + toL))
            check('it is not reopened: no tab closed, nothing opened', closedM.length === closedL && !opened(m1.sid, execL))
            check('and it is sent exactly one "continue", at once', sentNotices.length === sentL + 1 && sentNotices[sentL].name === 'name-' + m1.sid)
            check('the notice says it carried on without restarting', messages.some((m) => m === 'INFO: Moved "Move me" from ' + danaLabel + ' to ' + labelOfN(toL) +
              ', because it stopped at its 5-hour limit. It carried on without restarting.'), messages.slice(-4).join(' || '))
            {
              const mv = acts().find((e) => e.kind === 'pinmove' && e.chatId === m1.sid && e.live === true && !e.early)
              check('the activity log has the move, marked as made without a restart', !!mv && mv.from === 'dana' && mv.to === toL, JSON.stringify(mv))
            }

            moveFresh()
            clearNotes()
            await pinTo(m1, 'dana')
            seatFor(m1.sid, 'dana')
            showTabs(['Move me'])
            fake.fail = 'renewing'
            const movesF = fake.moves.length
            const closedF = closedM.length
            const execF = executed.length
            stopChat(m1, 'pm-live-2')
            await ext._test.checkLimits()
            await waitFor(() => stateOf('pm-live-2') === 'sent' || stateOf('pm-live-2') === 'failed', 5000)
            const l2 = autoLib.readState(TEST_ROOT).stops['pm-live-2'] || {}
            check('a seat that can\'t be turned: tried again 3 times, then the chat is moved by reopening it, as in 1.7.0, and continued',
              fake.moves.length === movesF + 4 && l2.state === 'sent' && !l2.live && !!l2.movedTo && pinOf(m1.sid) === l2.movedTo &&
              closedM.slice(closedF).includes('Move me') && opened(m1.sid, execF), JSON.stringify(l2))
            check('and its activity entry doesn\'t say it carried on without restarting',
              acts().some((e) => e.kind === 'pinmove' && e.chatId === m1.sid && e.to === l2.movedTo && !e.live && !e.early))
            fake.fail = null

            moveFresh()
            clearNotes()
            await pinTo(m1, 'dana')
            dropSeat(m1.sid)
            showTabs(['Move me'])
            const movesN = fake.moves.length
            const closedN = closedM.length
            stopChat(m1, 'pm-live-3')
            await ext._test.checkLimits()
            await waitFor(() => stateOf('pm-live-3') === 'sent' || stateOf('pm-live-3') === 'failed', 5000)
            check('a chat without a seat is moved by reopening it, as in 1.7.0', fake.moves.length === movesN && stateOf('pm-live-3') === 'sent' &&
              closedM.slice(closedN).includes('Move me'), stateOf('pm-live-3'))
            moveFresh()
            clearNotes()
            await pinTo(m1, 'dana')
            showTabs([])
            stopChat(m1, 'pm-live-3b', 5)
            await ext._test.checkLimits()
            check('a fresh stop of a chat without a seat is left to the window that shows its tab', stateOf('pm-live-3b') === undefined && pinOf(m1.sid) === 'dana')
            autoLib.updateState(TEST_ROOT, (st) => { delete st.stops['pm-live-3b'] })

            seatFor(m1.sid, 'dana')
            fake.on = false
            {
              const askedW = fake.asked
              const movesW = fake.moves.length
              stopChat(m1, 'pm-live-3c', 5)
              await ext._test.checkLimits()
              check('where seats aren\'t supported, a seat is never read, and a chat with no tab here is left to its tab\'s window',
                fake.asked === askedW && fake.moves.length === movesW && stateOf('pm-live-3c') === undefined, String(stateOf('pm-live-3c')))
              autoLib.updateState(TEST_ROOT, (st) => { delete st.stops['pm-live-3c'] })
            }
            fake.on = true
            dropSeat(m1.sid)
            clearNotes()

            working(m1, 'idle')
            moveFresh()
            clearNotes()
            await pinTo(m1, 'dana')
            seatFor(m1.sid, 'dana')
            showTabs([])
            usage('dana', 89, 30)
            await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'move', pinnedEarly: 85 })
            working(m1, 'busy')
            const sentE2 = sentNotices.length
            const execE2 = executed.length
            const closedE2 = closedM.length
            const movesE2 = fake.moves.length
            await ext._test.pinnedEarlyCheck()
            await waitFor(() => pinOf(m1.sid) !== 'dana', 3000)
            const toE = (fake.moves[movesE2] || {}).to
            const e2 = Object.values(autoLib.readState(TEST_ROOT).stops).filter((e) => e.chat === m1.sid && e.early && e.movedTo === toE).pop() || {}
            check('early, a replying chat with a live seat moves at once (no waiting for the reply to end), with no tab here',
              !!toE && toE !== 'dana' && pinOf(m1.sid) === toE && ext._test.runningOn().get(m1.sid) === toE && e2.live === true, JSON.stringify(e2))
            check('nothing is sent to it and nothing is reopened', sentNotices.length === sentE2 && closedM.length === closedE2 && !opened(m1.sid, execE2))
            check('the notice says it carried on without restarting', messages.some((m) => m === 'INFO: Moved "Move me" from ' + danaLabel + ' to ' + labelOfN(toE) +
              ' early: ' + danaLabel + ' reached 89% of its 5-hour limit. It carried on without restarting.'), messages.slice(-4).join(' || '))
            check('and no "moves when this reply finishes" notice', !messages.slice(-4).some((m) => m.includes('when this reply finishes')))
            {
              const mv = acts().find((e) => e.kind === 'pinmove' && e.chatId === m1.sid && e.early === true && e.live === true && e.to === toE)
              check('the activity log has the early move, marked as made without a restart', !!mv && mv.from === 'dana' && mv.fromUsed === 89, JSON.stringify(mv))
            }
            await ext._test.pinnedEarlyCheck()
            check('the ten-minute cool-down holds: no second move', fake.moves.length === movesE2 + 1)

            const movesS = fake.moves.length
            const sentS = sentNotices.length
            await new Promise((r) => setTimeout(r, 1100))
            stopChat(m1, 'pm-live-4', 1)
            await ext._test.checkLimits()
            await waitFor(() => stateOf('pm-live-4') === 'sent' || stateOf('pm-live-4') === 'failed', 5000)
            const l4 = autoLib.readState(TEST_ROOT).stops['pm-live-4'] || {}
            check('a stop just after a live early move is dana\'s: continued once on the account it moved to, not moved again',
              l4.state === 'sent' && l4.account === 'dana' && l4.movedTo === toE && fake.moves.length === movesS && sentNotices.length === sentS + 1, JSON.stringify(l4))
            autoLib.updateState(TEST_ROOT, (st) => {
              for (const e of Object.values(st.stops)) {
                if (e.chat !== m1.sid) continue
                e.state = 'done'
                if (e.early) { e.at -= 2 * 60e3; if (e.reopenedAt) e.reopenedAt -= 2 * 60e3 }
              }
            })
            stopChat(m1, 'pm-live-5', 1)
            await ext._test.checkLimits()
            await waitFor(() => !!stateOf('pm-live-5') && stateOf('pm-live-5') !== 'new' && stateOf('pm-live-5') !== 'moving' && stateOf('pm-live-5') !== 'sending', 5000)
            const l5 = autoLib.readState(TEST_ROOT).stops['pm-live-5'] || {}
            check('a stop after the turn has settled is the new account\'s own stop, and the chat moves on from there, never back',
              l5.account === toE && (!l5.movedTo || (l5.movedTo !== 'dana' && l5.movedTo !== toE)), JSON.stringify(l5))

            const fresh = async (opts) => {
              autoLib.updateState(TEST_ROOT, (st) => {
                for (const [k, e] of Object.entries(st.stops)) {
                  if (e.chat === m1.sid) { e.state = 'done'; delete e.movedTo; if (e.early) e.at -= 3600e3 }
                  if (k.startsWith('handback:')) delete st.stops[k]
                }
              })
              clearNotes()
              working(m1, 'idle')
              await pinTo(m1, 'dana')
              seatFor(m1.sid, 'dana')
              if (opts && opts.two) seatFor(m1.sid, 'dana', true)
              showTabs([])
              usage('dana', 89, 30)
              roomOnEveM()
              fake.fail = null
              fake.failTimes = Infinity
            }
            const settled = (id) => waitFor(() => ['sent', 'failed', 'moved'].includes(stateOf(id)), 5000)
            const stopNow = autoLib.readState

            await fresh()
            fake.fail = 'renewing'
            const movesH = fake.moves.length
            const msgH = messages.length
            stopChat(m1, 'pm-live-6')
            await ext._test.checkLimits()
            await waitFor(() => !!stopNow(TEST_ROOT).stops['handback:pm-live-6'] || stateOf('pm-live-6') === 'failed', 5000)
            check('a seat that can\'t be turned is tried again 3 times by the same window', fake.moves.length === movesH + 4, String(fake.moves.length - movesH))
            {
              const st6 = stopNow(TEST_ROOT).stops
              check('then, with no tab of it here, the stop is handed back: not marked failed, still pinned to dana, no "Couldn\'t move" notice',
                !st6['pm-live-6'] && !!st6['handback:pm-live-6'] && pinOf(m1.sid) === 'dana' && !messages.slice(msgH).some((m) => m.includes('Couldn\'t move')),
                JSON.stringify(st6['pm-live-6'] || null) + ' ' + messages.slice(msgH).join(' || '))
            }
            showTabs(['Move me'])
            const closedH = closedM.length
            await ext._test.checkLimits()
            await settled('pm-live-6')
            {
              const l6 = stopNow(TEST_ROOT).stops['pm-live-6'] || {}
              check('the window that shows its tab takes it at once and moves it by reopening, as in 1.7.0, without trying the seat again',
                l6.state === 'sent' && !l6.live && !!l6.movedTo && pinOf(m1.sid) === l6.movedTo && closedM.slice(closedH).includes('Move me') && fake.moves.length === movesH + 4,
                JSON.stringify(l6))
            }

            await fresh()
            fake.fail = 'renewing'
            fake.failTimes = 2
            const movesR = fake.moves.length
            const closedR = closedM.length
            stopChat(m1, 'pm-live-7')
            await ext._test.checkLimits()
            await settled('pm-live-7')
            {
              const l7 = stopNow(TEST_ROOT).stops['pm-live-7'] || {}
              check('a renewal that passes: the seat is turned on a later try and the chat carries on without a reopen',
                l7.state === 'sent' && l7.live === true && fake.moves.length === movesR + 3 && closedM.length === closedR, JSON.stringify(l7))
            }

            await fresh()
            fake.fail = 'same'
            const movesSm = fake.moves.length
            const closedSm = closedM.length
            stopChat(m1, 'pm-live-8')
            await ext._test.checkLimits()
            await settled('pm-live-8')
            {
              const l8 = stopNow(TEST_ROOT).stops['pm-live-8'] || {}
              check('a seat already on the target counts as moved live: no reopen, one "continue"',
                l8.state === 'sent' && l8.live === true && fake.moves.length === movesSm + 1 && closedM.length === closedSm, JSON.stringify(l8))
            }

            await fresh({ two: true })
            const movesTw = fake.moves.length
            const askedTw = fake.asked
            stopChat(m1, 'pm-live-9')
            await ext._test.checkLimits()
            await settled('pm-live-9')
            {
              const l9 = stopNow(TEST_ROOT).stops['pm-live-9'] || {}
              const mv = fake.moves[movesTw] || { ids: [] }
              check('a chat open in two processes has both its seats moved together', l9.state === 'sent' && l9.live === true && fake.moves.length === movesTw + 1 &&
                mv.ids.length === 2, JSON.stringify(mv))
              check('one check reads the seats once, plus once right before the turn', fake.asked - askedTw <= 2, String(fake.asked - askedTw))
            }
            {
              const askedR = fake.asked
              ext._test.runningOn()
              check('where a chat runs is read from the in-use notes alone (they already count seats)', fake.asked === askedR)
            }

            await fresh()
            const gcWas = vscode.workspace.getConfiguration
            vscode.workspace.getConfiguration = (sec) => {
              const c = gcWas(sec)
              if (sec !== 'claudeCode') return c
              const o = Object.create(c)
              o.get = (k) => (k === 'claudeProcessWrapper' ? undefined : c.get(k))
              o.update = async () => { throw new Error('made-up failure') }
              return o
            }
            const movesP = fake.moves.length
            try {
              stopChat(m1, 'pm-live-10')
              await ext._test.checkLimits()
              await settled('pm-live-10')
            } finally { vscode.workspace.getConfiguration = gcWas }
            {
              const toP = (fake.moves[movesP] || {}).to
              check('a live move whose pin couldn\'t be saved says so, and how to set it right', !!toP && pinOf(m1.sid) === 'dana' &&
                messages.includes('WARN: Moved "Move me" to ' + labelOfN(toP) + ', but couldn\'t save that it is pinned there now. Pin it to ' + labelOfN(toP) + ' again on the Accounts page.'),
                messages.slice(-3).join(' || '))
            }

            await fresh()
            fake.mixup = true
            const movesX = fake.moves.length
            const msgX = messages.length
            stopChat(m1, 'pm-live-11')
            await ext._test.checkLimits()
            await settled('pm-live-11')
            await waitFor(() => messages.slice(msgX).some((m) => m.includes('After moving a chat')), 3000)
            fake.mixup = false
            {
              const toX = (fake.moves[movesX] || {}).to
              const line = 'After moving a chat from "dana" to "' + toX + '": the pinning folder of "' + toX + '" holds the login of "dana". Nothing was moved back.'
              check('a wrong login found after a live move: one warning, and an Activity log entry with its sentence',
                messages.slice(msgX).filter((m) => m.startsWith('WARN: ' + line)).length === 1 && acts().some((e) => e.kind === 'seatmixup' && e.line === line),
                messages.slice(msgX).join(' || '))
              check('and its record is forgotten once told', !fs.existsSync(path.join(TEST_ROOT, 'pinning', '.seat-mixup')))
            }
            {
              fs.writeFileSync(path.join(TEST_ROOT, 'pinning', '.seat-mixup'), JSON.stringify({ v: 1, at: Date.now() + 7, from: ['dana'], to: 'eve', problems: [{ folder: 'dana', holds: null }] }))
              const msgS = messages.length
              ext._test.seatMixupCheck()
              ext._test.seatMixupCheck()
              const line = 'After moving a chat from "dana" to "eve": the pinning folder of "dana" holds no login. Nothing was moved back.'
              check('on start, a record nobody was told about is told once, in a warning and the Activity log, and forgotten',
                messages.slice(msgS).filter((m) => m.startsWith('WARN: ' + line)).length === 1 && acts().filter((e) => e.kind === 'seatmixup' && e.line === line).length === 1 &&
                !fs.existsSync(path.join(TEST_ROOT, 'pinning', '.seat-mixup')), messages.slice(msgS).join(' || '))
            }

            await fresh()
            const movesU = fake.moves.length
            stopChat(m1, 'pm-live-12', 1)
            autoLib.updateState(TEST_ROOT, (st) => {
              st.stops['early:' + m1.sid + ':uw'] = { chat: m1.sid, title: 'Move me', account: 'dana', to: 'eve', kind: 'session', early: true, state: 'early', at: Date.now() - 500, by: 999999 }
            })
            await ext._test.checkLimits()
            check('an early move under way (no target turned yet): its stop is not taken for a move at the limit',
              stateOf('pm-live-12') === undefined && fake.moves.length === movesU, String(stateOf('pm-live-12')))
            autoLib.updateState(TEST_ROOT, (st) => { delete st.stops['early:' + m1.sid + ':uw']; delete st.stops['pm-live-12'] })

            await fresh()
            await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'move', pinnedEarly: 85 })
            working(m1, 'busy')
            let letGo
            fake.hold = new Promise((r) => { letGo = r })
            const movesT = fake.moves.length
            const earlyRun = ext._test.pinnedEarlyCheck()
            await waitFor(() => fake.moves.length === movesT + 1, 3000)
            stopChat(m1, 'pm-live-13', 0.001)
            await ext._test.checkLimits()
            const st13 = stateOf('pm-live-13')
            const moves13 = fake.moves.length
            fake.hold = null
            letGo()
            await earlyRun
            check('while an early move turns the seat, a stop meanwhile is not handled as a fresh one (no second move)',
              moves13 === movesT + 1 && st13 === undefined, st13 + ' ' + (moves13 - movesT))
            autoLib.updateState(TEST_ROOT, (st) => { delete st.stops['pm-live-13'] })
            working(m1, 'idle')

            await pinTo(m1, 'dana')
            seatFor(m1.sid, 'dana')
            showTabs([m1.title])
            working(m1, 'busy')
            {
              const movesH = fake.moves.length
              const execH = executed.length
              const closedH = closedM.length
              await ext._test.onPageMessage({ type: 'movePin', id: m1.sid, to: toL })
              check('a move by hand of a chat with a seat turns its seat to the new account at once, even mid-reply',
                fake.moves.length === movesH + 1 && fake.moves[movesH].to === toL && ext._test.runningOn().get(m1.sid) === toL, JSON.stringify(fake.moves.slice(movesH)))
              check('its pin follows, and it is not reopened (no tab closed, nothing opened, nothing waiting)',
                pinOf(m1.sid) === toL && closedM.length === closedH && !opened(m1.sid, execH))
              check('the notice says it carried on without restarting', messages.some((m) => m === 'INFO: "Move me" moved to ' + labelOfN(toL) + '. It carried on without restarting.'), messages.slice(-3).join(' || '))
            }
            await pinTo(m1, 'dana')
            seatFor(m1.sid, 'dana')
            fake.fail = 'renewing'
            fake.failTimes = 1
            {
              const movesH = fake.moves.length
              await ext._test.onPageMessage({ type: 'movePin', id: m1.sid, to: toL })
              check('a move by hand whose seat can\'t be turned falls back to pin and reopen, as before',
                fake.moves.length === movesH + 1 && pinOf(m1.sid) === toL && ext._test.runningOn().get(m1.sid) === 'dana')
            }
            fake.fail = null
            fake.failTimes = Infinity
            working(m1, 'idle')
          } finally {
            ext._test.setSeats(null)
            ext._test.setSeatRetryMs(0)
            fake.hold = null
            fake.mixup = false
            fake.failTimes = Infinity
            vscode.commands.executeCommand = exWasS
            fake.fail = null
            dropSeat(m1.sid)
            working(m1, 'idle')
            showTabs(['Move me'])
            await pinTo(m1, 'dana')
            store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedEarly })
            moveFresh()
            clearNotes()
          }
        }

        console.log('\n-- pockets: a pinned chat moves live through its pocket, seats and the reopen as fallbacks --')
        {
          const locksLib = require('../lib/locks.js')
          const pocketsMap = new Map()
          const seatsMapP = new Map()
          const noteOfP = (x) => { fs.mkdirSync(INUSE, { recursive: true }); fs.writeFileSync(x.note, JSON.stringify({ v: 1, name: x.account, pid: process.pid, sessionId: x.sessionId, cwd: MFOLDER, startedAt: x.startedAt, ...(x.pocket ? { pocket: x.pocket } : {}) })) }
          const pf = { moves: [], fail: null, failTimes: Infinity, on: true, refills: [], fresh: 0,
            supported: () => pf.on,
            list: () => [...pocketsMap.values()].map((x) => ({ ...x })),
            forChat: (r, sid) => [...pocketsMap.values()].filter((x) => x.sessionId === sid).map((x) => ({ ...x })),
            move: async (r, ids, to) => {
              pf.moves.push({ ids: [...ids], to })
              if (pf.fail && pf.failTimes > 0) { pf.failTimes--; return { ok: false, reason: pf.fail } }
              for (const id of ids) { const x = pocketsMap.get(id); if (x) { x.account = to; noteOfP(x) } }
              return { ok: true, moved: [...ids] }
            },
            refill: async (r, account) => { pf.refills.push(account); return { ok: true } },
            keepFresh: async () => { pf.fresh++; return { renewed: [], refilled: [] } },
          }
          const sf = { moves: [], fail: null,
            supported: () => true,
            list: () => [...seatsMapP.values()].map((x) => ({ ...x })),
            forChat: (r, sid) => { const x = [...seatsMapP.values()].find((s) => s.sessionId === sid); return x ? { ...x } : null },
            allForChat: (r, sid) => [...seatsMapP.values()].filter((s) => s.sessionId === sid).map((x) => ({ ...x })),
            move: async (r, ids, to) => {
              sf.moves.push({ ids: [...ids], to })
              if (sf.fail) return { ok: false, reason: sf.fail }
              for (const id of ids) { const x = seatsMapP.get(id); if (x) { x.account = to; noteOfP(x) } }
              return { ok: true, moved: [...ids] }
            },
            takeMixup: () => null, mixupLine: () => '',
          }
          const pocketFor = (sid, account, keep) => {
            if (!keep) for (const [id, x] of pocketsMap) if (x.sessionId === sid) pocketsMap.delete(id)
            const pid = notePid++
            const id = String(pid)
            const x = { id, pocket: path.join(TEST_ROOT, 'pinning', '.pockets', id), pid, sessionId: sid, cwd: MFOLDER,
              startedAt: Date.now(), startedOn: account, account, terminal: false, note: path.join(INUSE, pid + '.json') }
            pocketsMap.set(id, x)
            noteOfP(x)
          }
          const seatForP = (sid, account) => {
            const id = 'pseat-' + sid + '-' + seatsMapP.size + '-' + Date.now()
            const x = { id, seat: path.join(TEST_ROOT, 'pinning', '.seats', id), pid: process.pid, sessionId: sid, cwd: MFOLDER,
              startedAt: Date.now(), startedOn: account, account, note: path.join(INUSE, (notePid++) + '.json') }
            seatsMapP.set(id, x)
            noteOfP(x)
          }
          const dropAll = () => { pocketsMap.clear(); seatsMapP.clear() }
          const exWasP = vscode.commands.executeCommand
          vscode.commands.executeCommand = async (id, ...args) => {
            if (id === 'claude-vscode.editor.open') {
              const pin = chatPinsLib.read(TEST_ROOT).find((p) => p.id === args[0])
              if (pin && [...pocketsMap.values(), ...seatsMapP.values()].some((x) => x.sessionId === args[0])) { dropAll(); pocketFor(args[0], pin.name) }
            }
            return exWasP(id, ...args)
          }
          const PASSES = path.join(TEST_ROOT, 'pinning', '.passes')
          const writePass = (n, minutes) => {
            fs.mkdirSync(PASSES, { recursive: true })
            fs.writeFileSync(path.join(PASSES, n + '.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'pass-' + n, expiresAt: Date.now() + minutes * 60e3, scopes: ['user:inference'] } }))
          }
          ext._test.setPockets(pf)
          ext._test.setSeats(sf)
          ext._test.setSeatRetryMs(30)
          const labelOfP = (n) => store.displayOf(TEST_ROOT, n).label || n
          const openedP = (sid, from) => executed.slice(from).some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === sid)
          const actsP = () => actLib.list(TEST_ROOT, { limit: 500 }).entries
          const freshP = async () => {
            autoLib.updateState(TEST_ROOT, (st) => {
              for (const [k, e] of Object.entries(st.stops)) {
                if (e.chat === m1.sid) { e.state = 'done'; delete e.movedTo; if (e.early) e.at -= 3600e3 }
                if (k.startsWith('handback:')) delete st.stops[k]
              }
            })
            dropAll()
            clearNotes()
            working(m1, 'idle')
            await pinTo(m1, 'dana')
            usage('dana', 89, 30)
          }
          try {
            store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedEarly })
            store.setAutoContinue(TEST_ROOT, { mode: 'switch', pinned: 'move' })

            {
              const names = profiles.list(TEST_ROOT).map((p) => p.name)
              const noLogin = names.find((n) => !loginsLib.hasLogin(TEST_ROOT, n))
              if (noLogin) fs.rmSync(path.join(PASSES, noLogin + '.json'), { force: true })
              const bare = names.find((n) => !ext._test.pinningWorks(n))
              check('pockets: an account with neither a pass nor a working pinning login can\'t take a pinned chat', !!bare, names.join(','))
              if (bare) {
                writePass(bare, 60)
                check('pockets: a pass in the cache lasting an hour lets it take one', ext._test.pinningWorks(bare) === true)
                writePass(bare, 10)
                check('pockets: a pass with only 10 minutes left does not', ext._test.pinningWorks(bare) === false)
                pf.on = false
                writePass(bare, 60)
                check('pockets: where pockets aren\'t supported, a pass doesn\'t count', ext._test.pinningWorks(bare) === false)
                pf.on = true
                fs.rmSync(path.join(PASSES, bare + '.json'), { force: true })
              }
            }

            {
              const names = profiles.list(TEST_ROOT).map((p) => p.name)
              const acct = names.find((n) => !loginsLib.hasLogin(TEST_ROOT, n) && !fs.existsSync(loginsLib.dirFor(TEST_ROOT, n)) &&
                !(profiles.readMeta(TEST_ROOT, n) || {}).needsLogin && (profiles.readMeta(TEST_ROOT, n) || {}).pinningOnly !== true)
              check('(after install, set up: an account with no pinning login)', !!acct, names.join(','))
              if (acct) {
                writePass(acct, 60)
                ext._test.forgetPageAnswers()
                check('after install: the pinned chats\' order lists an account with a pass and no pinning login as ready',
                  ((ext._test.pageState().autoContinue || {}).pinnedReady || []).includes(acct))
                const AFOLDER = path.join(TEST_ROOT + '-proj', 'after-install')
                fs.mkdirSync(AFOLDER, { recursive: true })
                const APROJ = path.join(CLAUDE_DIR, 'projects', contextLib.projectKey(AFOLDER))
                fs.mkdirSync(APROJ, { recursive: true })
                const ASID = '7c9d0e1f-2222-4333-8444-955566667777'
                fs.writeFileSync(path.join(APROJ, ASID + '.jsonl'), JSON.stringify({ type: 'ai-title', aiTitle: 'Tidy the release notes', sessionId: ASID }) + '\n')
                const foldersWas = vscode.workspace.workspaceFolders
                vscode.workspace.workspaceFolders = [{ uri: { fsPath: AFOLDER } }]
                const asked = messages.length
                const warnLeft = q.warn.length
                q.quick.push('Tidy the release notes'); q.quick.push(acct); q.info.push('Pin')
                try { await registered['claudeswitcher.pinChat']() } finally { vscode.workspace.workspaceFolders = foldersWas }
                const said = messages.slice(asked)
                check('after install: Pin a chat to it makes the pin', pinOf(ASID) === acct, said.join(' || '))
                check('after install: with no offer of a pinning login, and its login not moved to pinning',
                  !said.some((m) => /needs a pinning login|Use this login for pinning|Add account for pinning/.test(m)) && q.warn.length === warnLeft &&
                  !loginsLib.hasLogin(TEST_ROOT, acct) && (profiles.readMeta(TEST_ROOT, acct) || {}).pinningOnly !== true, said.join(' || '))
                store.setPin(TEST_ROOT, AFOLDER, acct)
                const st = ext._test.pageState()
                check('after install: the page shows its chat pin and its folder pin ready',
                  (st.chatPins.find((p) => p.id === ASID) || {}).ready === true && (st.pins.find((p) => p.name === acct) || {}).ready === true,
                  JSON.stringify({ chats: st.chatPins.filter((p) => p.name === acct), folders: st.pins.filter((p) => p.name === acct) }))
                store.setPin(TEST_ROOT, AFOLDER, null)
                chatPinsLib.remove(TEST_ROOT, ASID)
                await ext._test.syncPins()
                fs.rmSync(path.join(PASSES, acct + '.json'), { force: true })
                q.quick.length = 0; q.info.length = 0
              }
            }

            await freshP()
            pocketFor(m1.sid, 'dana')
            showTabs([])
            check('pockets: a chat in a pocket runs on the account its pocket\'s record names', ext._test.runningOn().get(m1.sid) === 'dana')
            {
              const sent0 = sentNotices.length
              const exec0 = executed.length
              const closed0 = closedM.length
              const pm0 = pf.moves.length
              const sm0 = sf.moves.length
              stopChat(m1, 'pk-1')
              await ext._test.checkLimits()
              await waitFor(() => stateOf('pk-1') === 'sent' || stateOf('pk-1') === 'failed', 5000)
              const e = autoLib.readState(TEST_ROOT).stops['pk-1'] || {}
              const to = (pf.moves[pm0] || {}).to
              check('pockets: at its limit, a chat in a pocket moves through pockets.move, with no tab of it here and no seat turned',
                pf.moves.length === pm0 + 1 && sf.moves.length === sm0 && !!to && to !== 'dana' && e.state === 'sent' && e.movedTo === to && e.live === true, JSON.stringify(e))
              check('pockets: its pin follows and it runs on that account now', pinOf(m1.sid) === to && ext._test.runningOn().get(m1.sid) === to)
              check('pockets: it is not reopened', closedM.length === closed0 && !openedP(m1.sid, exec0))
              check('pockets: and it gets exactly one "continue"', sentNotices.length === sent0 + 1 && sentNotices[sent0].name === 'name-' + m1.sid)
              check('pockets: the notice says it carried on without restarting', messages.some((m) => m === 'INFO: Moved "Move me" from ' + danaLabel + ' to ' + labelOfP(to) +
                ', because it stopped at its 5-hour limit. It carried on without restarting.'), messages.slice(-4).join(' || '))
            }

            await freshP()
            seatForP(m1.sid, 'dana')
            showTabs([])
            {
              const pm0 = pf.moves.length
              const sm0 = sf.moves.length
              const closed0 = closedM.length
              stopChat(m1, 'pk-2')
              await ext._test.checkLimits()
              await waitFor(() => stateOf('pk-2') === 'sent' || stateOf('pk-2') === 'failed', 5000)
              const e = autoLib.readState(TEST_ROOT).stops['pk-2'] || {}
              check('pockets: a chat with a seat and no pocket falls back to its seat: turned, no reopen, continued',
                pf.moves.length === pm0 && sf.moves.length === sm0 + 1 && e.state === 'sent' && e.live === true && closedM.length === closed0, JSON.stringify(e))
            }

            await freshP()
            pocketFor(m1.sid, 'dana')
            showTabs(['Move me'])
            pf.fail = 'not-ready'
            {
              const pm0 = pf.moves.length
              const closed0 = closedM.length
              const exec0 = executed.length
              stopChat(m1, 'pk-3')
              await ext._test.checkLimits()
              await waitFor(() => stateOf('pk-3') === 'sent' || stateOf('pk-3') === 'failed', 5000)
              const e = autoLib.readState(TEST_ROOT).stops['pk-3'] || {}
              check('pockets: a pocket that can\'t be moved (not-ready) is not tried again; the chat is reopened and continued',
                pf.moves.length === pm0 + 1 && e.state === 'sent' && !e.live && !!e.movedTo && pinOf(m1.sid) === e.movedTo &&
                closedM.slice(closed0).includes('Move me') && openedP(m1.sid, exec0), JSON.stringify(e) + ' ' + (pf.moves.length - pm0))
            }
            pf.fail = null

            await freshP()
            pocketFor(m1.sid, 'dana')
            showTabs([])
            pf.fail = 'locked'
            pf.failTimes = 2
            {
              const pm0 = pf.moves.length
              stopChat(m1, 'pk-4')
              await ext._test.checkLimits()
              await waitFor(() => stateOf('pk-4') === 'sent' || stateOf('pk-4') === 'failed', 5000)
              const e = autoLib.readState(TEST_ROOT).stops['pk-4'] || {}
              check('pockets: a pocket locked by another window is tried again, then moved live', pf.moves.length === pm0 + 3 && e.state === 'sent' && e.live === true, JSON.stringify(e))
            }
            pf.fail = null
            pf.failTimes = Infinity

            await freshP()
            pocketFor(m1.sid, 'dana')
            seatForP(m1.sid, 'dana')
            showTabs(['Move me'])
            sf.fail = 'error'
            {
              const pm0 = pf.moves.length
              const closed0 = closedM.length
              stopChat(m1, 'pk-5')
              await ext._test.checkLimits()
              await waitFor(() => stateOf('pk-5') === 'sent' || stateOf('pk-5') === 'failed', 5000)
              const e = autoLib.readState(TEST_ROOT).stops['pk-5'] || {}
              const mv = pf.moves.slice(pm0)
              check('pockets: all or none: a pocket moved before a seat that couldn\'t be turned is put back, and the chat is reopened',
                mv.length === 2 && mv[0].to !== 'dana' && mv[1].to === 'dana' && e.state === 'sent' && !e.live && closedM.slice(closed0).includes('Move me'), JSON.stringify(mv) + ' ' + JSON.stringify(e))
            }
            sf.fail = null

            await freshP()
            pocketFor(m1.sid, 'dana')
            showTabs([])
            await ext._test.onPageMessage({ type: 'autoContinue', pinned: 'move', pinnedEarly: 85 })
            working(m1, 'busy')
            {
              const pm0 = pf.moves.length
              const sent0 = sentNotices.length
              const exec0 = executed.length
              await ext._test.pinnedEarlyCheck()
              await waitFor(() => pinOf(m1.sid) !== 'dana', 3000)
              const to = (pf.moves[pm0] || {}).to
              const e = Object.values(autoLib.readState(TEST_ROOT).stops).filter((x) => x.chat === m1.sid && x.early && x.movedTo === to).pop() || {}
              check('pockets: early, a replying chat in a pocket moves at once through pockets.move, with no tab here',
                pf.moves.length === pm0 + 1 && !!to && to !== 'dana' && pinOf(m1.sid) === to && ext._test.runningOn().get(m1.sid) === to && e.live === true, JSON.stringify(e))
              check('pockets: nothing is sent to it and nothing is reopened', sentNotices.length === sent0 && !openedP(m1.sid, exec0))
            }
            store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedEarly })
            working(m1, 'idle')

            await freshP()
            pocketFor(m1.sid, 'dana')
            showTabs([m1.title])
            working(m1, 'busy')
            {
              const to = profiles.list(TEST_ROOT).map((p) => p.name).find((n) => n !== 'dana' && ext._test.pinningWorks(n))
              const pm0 = pf.moves.length
              const exec0 = executed.length
              const closed0 = closedM.length
              await ext._test.onPageMessage({ type: 'movePin', id: m1.sid, to })
              check('pockets: a move by hand of a chat in a pocket goes through pockets.move at once, even mid-reply',
                !!to && pf.moves.length === pm0 + 1 && pf.moves[pm0].to === to && ext._test.runningOn().get(m1.sid) === to && pinOf(m1.sid) === to, JSON.stringify(pf.moves.slice(pm0)))
              check('pockets: and it is not reopened', closedM.length === closed0 && !openedP(m1.sid, exec0))
              await freshP()
              pocketFor(m1.sid, 'dana')
              working(m1, 'busy')
              pf.fail = 'error'
              const pm1 = pf.moves.length
              await ext._test.onPageMessage({ type: 'movePin', id: m1.sid, to })
              check('pockets: a move by hand whose pocket can\'t be moved falls back to pin and reopen, as before',
                pf.moves.length === pm1 + 1 && pinOf(m1.sid) === to && ext._test.runningOn().get(m1.sid) === 'dana')
              pf.fail = null
            }
            working(m1, 'idle')

            {
              const LOCK = locksLib.lockPath(TEST_ROOT, 'pockets-fresh')
              const versionWas = ext._test.setVersion(null)
              ext._test.pocketsFreshStop()
              fs.rmSync(LOCK, { force: true })
              const f0 = pf.fresh
              const r1 = await ext._test.pocketsFreshTick()
              check('pockets: keepFresh runs in the window that takes the lock', pf.fresh === f0 + 1 && !!r1 && (fs.existsSync(LOCK) ? readJson(LOCK) : {}).pid === process.pid)
              await ext._test.pocketsFreshTick()
              check('pockets: and keeps the lock for its next round', pf.fresh === f0 + 2)
              ext._test.pocketsFreshStop()
              check('pockets: a window that stops lets the lock go', !fs.existsSync(LOCK))
              fs.mkdirSync(path.dirname(LOCK), { recursive: true })
              fs.writeFileSync(LOCK, JSON.stringify({ pid: process.ppid, token: 'other', at: Date.now() }))
              const r2 = await ext._test.pocketsFreshTick()
              check('pockets: while another window holds the lock, keepFresh doesn\'t run here', r2 === null && pf.fresh === f0 + 2)
              fs.rmSync(LOCK, { force: true })
              await ext._test.pocketsFreshTick()
              fs.writeFileSync(LOCK, JSON.stringify({ pid: process.ppid, token: 'other', at: Date.now() }))
              const f3 = pf.fresh
              const r3 = await ext._test.pocketsFreshTick()
              check('pockets: a window whose lock was taken over stops running keepFresh', r3 === null && pf.fresh === f3)
              fs.rmSync(LOCK, { force: true })
              ext._test.pocketsFreshStop()

              const BUILD = LOCK + '.build'
              ext._test.setVersion('1.7.1')
              await ext._test.pocketsFreshTick()
              check('pockets: the window that takes the lock writes its build beside it',
                (fs.existsSync(BUILD) ? readJson(BUILD) : {}).build === '1.7.1' && readJson(BUILD).pid === process.pid)
              ext._test.pocketsFreshStop()
              fs.writeFileSync(LOCK, JSON.stringify({ pid: process.ppid, token: 'older', at: Date.now() }))
              fs.writeFileSync(BUILD, JSON.stringify({ pid: process.ppid, build: '1.7.0' }))
              const f4 = pf.fresh
              const r4 = await ext._test.pocketsFreshTick()
              check('pockets: a window on a newer build takes the job over from one on an older build',
                !!r4 && pf.fresh === f4 + 1 && readJson(LOCK).pid === process.pid && readJson(LOCK).build === '1.7.1' && readJson(BUILD).build === '1.7.1')
              ext._test.pocketsFreshStop()
              fs.writeFileSync(LOCK, JSON.stringify({ build: '1.7.0', shared: 1, pid: process.ppid, token: 'older-in', at: Date.now() }))
              const r4b = await ext._test.pocketsFreshTick()
              check('pockets: and from one whose older build is written in its lock', !!r4b && readJson(LOCK).pid === process.pid)
              ext._test.pocketsFreshStop()
              fs.writeFileSync(LOCK, JSON.stringify({ pid: process.ppid, token: 'before', at: Date.now() }))
              fs.rmSync(BUILD, { force: true })
              const r5 = await ext._test.pocketsFreshTick()
              check('pockets: and from a build before builds were written beside the lock', !!r5 && readJson(LOCK).pid === process.pid)
              ext._test.pocketsFreshStop()
              fs.writeFileSync(LOCK, JSON.stringify({ build: '1.7.1', shared: 1, pid: process.ppid, token: 'same', at: Date.now() }))
              fs.writeFileSync(BUILD, JSON.stringify({ pid: process.ppid, build: '1.7.1' }))
              const r6 = await ext._test.pocketsFreshTick()
              check('pockets: never from a window on the same build', r6 === null && readJson(LOCK).token === 'same')
              fs.rmSync(BUILD, { force: true })
              const r6b = await ext._test.pocketsFreshTick()
              fs.writeFileSync(BUILD, JSON.stringify({ pid: 999999, build: '1.6.9' }))
              const r6c = await ext._test.pocketsFreshTick()
              check('pockets: nor when the build file beside a same-build lock is missing or another holder\'s',
                r6b === null && r6c === null && readJson(LOCK).token === 'same', JSON.stringify(readJson(LOCK)))
              fs.writeFileSync(LOCK, JSON.stringify({ build: '1.8.0', shared: 1, pid: process.ppid, token: 'same', at: Date.now() }))
              fs.writeFileSync(BUILD, JSON.stringify({ pid: process.ppid, build: '1.8.0' }))
              const msgB = messages.length
              q.info.push(undefined)
              const r7 = await ext._test.pocketsFreshTick()
              await ext._test.pocketsFreshTick()
              check('pockets: a window on an older build leaves the job and says so once, without asking for a reload (S66)',
                r7 === null && readJson(LOCK).token === 'same' &&
                messages.slice(msgB).filter((m) => m.includes('keeps running the older version until it next opens; nothing needs doing now')).length === 1 &&
                !messages.slice(msgB).some((m) => /Reload this window/.test(m)), messages.slice(msgB).join(' | '))
              fs.rmSync(LOCK, { force: true })
              fs.rmSync(BUILD, { force: true })
              ext._test.setVersion(versionWas)
            }

            {
              await ext._test.loginChangeTick()
              const active = profiles.activeProfile(TEST_ROOT)
              pf.refills.length = 0
              setLiveChangedAt(Date.now() + 7000)
              await ext._test.loginChangeTick()
              check('pockets: a change of the live login refills the active account\'s pockets', !!active && pf.refills.includes(active), JSON.stringify(pf.refills))
              pf.refills.length = 0
              await ext._test.loginChangeTick()
              check('pockets: no change, no refill', pf.refills.length === 0, JSON.stringify(pf.refills))
              const other = profiles.list(TEST_ROOT).map((p) => p.name).find((n) => n !== active && !profiles.pinningOnly(TEST_ROOT, n))
              const msgSw = messages.length
              await ext._test.onPageMessage({ type: 'switch', name: other })
              await waitFor(() => pf.refills.includes(other) && pf.refills.includes(active), 3000)
              check('pockets: a switch refills the old and the new active account', !!other && profiles.activeProfile(TEST_ROOT) === other &&
                pf.refills.includes(other) && pf.refills.includes(active), JSON.stringify(pf.refills) + ' ' + other)
              await ext._test.onPageMessage({ type: 'switch', name: active })
              await ext._test.loginChangeTick()
              await waitFor(() => messages.slice(msgSw).filter((m) => m.includes('Now signed in as')).length >= 2, 3000)
              for (let i = messages.length - 1; i >= msgSw; i--) if (messages[i].includes('Now signed in as')) messages.splice(i, 1)
            }
          } finally {
            ext._test.setPockets(null)
            ext._test.setSeats(null)
            ext._test.setSeatRetryMs(0)
            ext._test.pocketsFreshStop()
            vscode.commands.executeCommand = exWasP
            dropAll()
            fs.rmSync(PASSES, { recursive: true, force: true })
            working(m1, 'idle')
            showTabs(['Move me'])
            await pinTo(m1, 'dana')
            store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedEarly })
            moveFresh()
            clearNotes()
          }
        }

        if (danaCacheWas) fs.writeFileSync(danaCache, danaCacheWas); else fs.rmSync(danaCache, { force: true })
        store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinned; delete reg.autoContinuePinnedEarly; delete reg.autoContinuePinnedWeekly; delete reg.autoContinueWeekly })
        moveFresh()
      }
      for (const [n, had] of [[px, pinnedWas.x], [py, pinnedWas.y]]) {
        if (!had) dropPinning(n)
      }
      for (const [f, was] of cacheWas) { if (was) fs.writeFileSync(f, was); else fs.rmSync(f, { force: true }) }
      store.updateRegistry(TEST_ROOT, (reg) => { delete reg.autoContinuePinnedPick; delete reg.autoContinuePinnedOrder; delete reg.autoContinuePinnedOff })
    }

    vscode.commands.executeCommand = exWasM
    delete vscode.window.tabGroups
    clearNotes()
    for (const c of chatsM) { chatPinsLib.remove(TEST_ROOT, c.sid); fs.rmSync(c.rec, { force: true }); fs.rmSync(c.file, { force: true }) }
    autoLib.updateState(TEST_ROOT, (st) => { for (const e of Object.values(st.stops)) if (chatsM.some((c) => c.sid === e.chat)) e.state = 'done' })
    store.setPin(TEST_ROOT, MFOLDER, null)
    dropPinning('eve')
    await ext._test.syncPins()
    ext._test.setPinMoveWaitMs(null)
    store.setAutoContinue(TEST_ROOT, acWas)
    ext._test.refreshContext()
  }

  {
    const clock = (ms) => { const d = new Date(ms + 4 * 3600e3); const h = d.getUTCHours()
      return (h % 12 || 12) + (d.getUTCMinutes() ? ':' + String(d.getUTCMinutes()).padStart(2, '0') : '') + (h < 12 ? 'am' : 'pm') }
    const fiveHourStop = (uuid, agoSec, resetMin) => {
      const at = Date.now() - agoSec * 1000
      return { ...stopRec(uuid), timestamp: new Date(at).toISOString(), message: { model: '<synthetic>', content: [{ type: 'text',
        text: 'You\'ve hit your 5-hour limit · resets ' + clock(at + resetMin * 60e3) + ' (Asia/Dubai)' }] } }
    }
    const roomOnEve = () => usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
      { kind: 'session', percent: 5, resets_at: new Date(Date.now() + 4 * 3600e3).toISOString() },
      { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
    ] }, Date.now())
    roomOnEve()
    const liveBefore = profiles.activeProfile(TEST_ROOT)
    liveSession('idle')
    writeChat(startOf().concat([fiveHourStop('stop-old', 10.5 * 3600, 39)]))
    ext._test.refreshContext()
    const sentBefore = sentNotices.length
    const m0 = messages.length
    const b0 = infoButtons.length
    q.info.push(undefined)
    await ext._test.checkLimits()
    await ext._test.checkLimits()
    await settleNotes()
    const asked = infoButtons.slice(b0)
    check('a stop 10.5 hours old, mode Switch accounts, an account with room: no switch and no notice sent',
      profiles.activeProfile(TEST_ROOT) === liveBefore && sentNotices.length === sentBefore, profiles.activeProfile(TEST_ROOT) + ' / sent ' + (sentNotices.length - sentBefore))
    check('it is asked about once, saying since when it has been stopped, and that its limit has reset',
      asked.length === 1 && /^"Fix the tests" has been stopped at its 5-hour limit .*since .+\. That limit has reset since, so Switcher for Claude Code can continue it where it is\./.test(asked[0].m),
      asked.map((a) => a.m).join(' || ') + ' | ' + messages.slice(m0).join(' || '))
    check('and the offer is to continue it where it is, not to switch', asked.length === 1 && asked[0].b.includes('Continue Here') &&
      !asked[0].b.some((b) => /^Switch to/.test(b)), JSON.stringify(asked[0] && asked[0].b))
    check('(dismissed, it is set aside)', stateOf('stop-old') === 'skipped')

    writeChat(startOf().concat([fiveHourStop('stop-old2', 10.5 * 3600, 39)]))
    ext._test.refreshContext()
    q.info.push('Continue Here')
    await ext._test.checkLimits()
    await waitFor(() => stateOf('stop-old2') === 'sent', 10000)
    check('Continue Here sends the chat its notice, without switching', stateOf('stop-old2') === 'sent' &&
      profiles.activeProfile(TEST_ROOT) === liveBefore && /has now reset/.test(sentNotices[sentNotices.length - 1].msg))

    store.setAutoContinue(TEST_ROOT, { mode: 'off' })
    writeChat(startOf().concat([fiveHourStop('stop-old3', 20 * 60, 140)]))
    ext._test.refreshContext()
    const b1 = infoButtons.length
    await ext._test.checkLimits()
    check('with auto-continue off, an old stop gets nothing, not even a question', stateOf('stop-old3') === undefined && infoButtons.length === b1)
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
    const sent3 = sentNotices.length
    q.info.push(undefined)
    await ext._test.checkLimits()
    await settleNotes()
    const asked3 = infoButtons.slice(b1)
    check('turned from Off to Switch accounts with an old stop present: no switch, one question',
      profiles.activeProfile(TEST_ROOT) === liveBefore && sentNotices.length === sent3 && asked3.length === 1 &&
      /has been stopped at its 5-hour limit .*since /.test(asked3[0].m) && asked3[0].b.some((b) => /^Switch to .* and Continue$/.test(b)) &&
      asked3[0].b.some((b) => /^Continue at /.test(b)), JSON.stringify(asked3))

    writeChat(startOf().concat([fiveHourStop('stop-fresh', 120, 39)]))
    ext._test.refreshContext()
    roomOnEve()
    await ext._test.checkLimits()
    await waitFor(() => stateOf('stop-fresh') === 'sent', 60000)
    check('the same stop found 2 minutes after it was written switches and continues as before',
      profiles.activeProfile(TEST_ROOT) === 'eve' && stateOf('stop-fresh') === 'sent' &&
      /the 5-hour session limit/.test(sentNotices[sentNotices.length - 1].msg), stateOf('stop-fresh') + ' / ' + profiles.activeProfile(TEST_ROOT))
    check('the switch says which chat it was for and when that chat stopped, instead of "Now signed in as"',
      infoButtons.some((a) => /^Switched to .+ to continue "Fix the tests", which stopped at its 5-hour limit at \d{1,2}:\d{2}/.test(a.m)) &&
      !messages.slice(-12).some((m) => m.includes('Now signed in as')), messages.slice(-12).join(' || '))
    const lastLive = () => store.getLiveLog(TEST_ROOT).at(-1) || {}
    check('the switch history and the log say auto-continue asked for it', lastLive().name === 'eve' && lastLive().by === 'autocontinue' &&
      messages.some((m) => m.includes('switch to "eve": autocontinue')), JSON.stringify(lastLive()))
    await ext._test.onPageMessage({ type: 'switch', name: prevLive })
    check('and a switch from the page says the page', lastLive().name === prevLive && lastLive().by === 'page' &&
      messages.some((m) => m.includes('switch to "' + prevLive + '": page')), JSON.stringify(lastLive()))
  }

  console.log('\n-- 1.5: the page\'s own order, its settings, extra usage, "has room again" --')
  {
    const ps = () => ext._test.pageState()
    const names15 = () => ps().accounts.map((a) => a.name)
    const az = names15()
    const last = az[az.length - 1]
    await ext._test.onPageMessage({ type: 'setting', key: 'accountOrder', value: [last, 'nobody', last, 42] })
    check('the saved order keeps only saved accounts, each once', JSON.stringify(ext._test.prefOf('accountOrder')) === JSON.stringify([last]),
      JSON.stringify(ext._test.prefOf('accountOrder')))
    check('cards follow it; the rest go last, by name', JSON.stringify(names15()) === JSON.stringify([last].concat(az.slice(0, -1))), names15().join(','))
    await ext._test.onPageMessage({ type: 'setting', key: 'accountOrder', value: 'eve' })
    check('an order that is not a list is ignored', JSON.stringify(ext._test.prefOf('accountOrder')) === JSON.stringify([last]))
    profiles.writeMeta(TEST_ROOT, 'zz15', { email: 'zz15@example.com', capturedAt: new Date().toISOString() })
    fs.writeFileSync(path.join(profiles.profilesDir(TEST_ROOT), 'zz15.enc'), 'x')
    check('a new account goes last', names15().at(-1) === 'zz15' && names15()[0] === last, names15().join(','))
    await ext._test.onPageMessage({ type: 'setting', key: 'accountOrder', value: ['zz15', last] })
    check('and can be moved first', names15()[0] === 'zz15')
    profiles.remove(TEST_ROOT, 'zz15')
    check('a forgotten account drops out of the order', JSON.stringify(ext._test.prefOf('accountOrder')) === JSON.stringify([last]) &&
      !names15().includes('zz15'), names15().join(','))
    const extSrc = fs.readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8')
    check('the switch list, the quick switch list and the pin list follow the order too', (extSrc.match(/inOrder\(profilesLib\.list\(root\(\)\)\)/g) || []).length === 4 &&
      !/\.sort\(byLabel\)/.test(extSrc))

    for (const k of ['listView', 'groupByOrg']) {
      check(k + ' is off at first', ps().prefs[k] === false)
      await ext._test.onPageMessage({ type: 'setting', key: k, value: true })
      check(k + ' is saved', ps().prefs[k] === true)
      await ext._test.onPageMessage({ type: 'setting', key: k, value: 'yes' })
      check(k + ': only true or false', ps().prefs[k] === true)
      await ext._test.onPageMessage({ type: 'setting', key: k, value: false })
    }
    check('the plan setting is gone', !('plan' in ps().prefs))
    check('dismissed notes are empty at first', JSON.stringify(ps().prefs.dismissedNotes) === '{}')
    await ext._test.onPageMessage({ type: 'setting', key: 'dismissedNotes', value: { 'eve:hint': 'wk:2026-11-30T10:00:00Z', 'eve:extra': 'mo:2026-11', 'nobody:hint': 'x',
      'eve:other': 'y', 'eve:fake': 5, [last + ':extra']: 'z'.repeat(500) } })
    check('dismissed notes keep saved accounts\' hint and extra only', JSON.stringify(ps().prefs.dismissedNotes) ===
      JSON.stringify({ 'eve:hint': 'wk:2026-11-30T10:00:00Z', 'eve:extra': 'mo:2026-11' }), JSON.stringify(ps().prefs.dismissedNotes))
    await ext._test.onPageMessage({ type: 'setting', key: 'dismissedNotes', value: ['eve:hint'] })
    check('and a list is not a map', Object.keys(ps().prefs.dismissedNotes).length === 2)
    {
      const dir = profiles.profilesDir(TEST_ROOT), away = dir + '-away'
      const orderBefore = JSON.stringify(ext._test.prefOf('accountOrder')), notesBefore = JSON.stringify(ps().prefs.dismissedNotes)
      fs.renameSync(dir, away)
      try {
        await ext._test.onPageMessage({ type: 'setting', key: 'accountOrder', value: [] })
        await ext._test.onPageMessage({ type: 'setting', key: 'dismissedNotes', value: {} })
      } finally { fs.renameSync(away, dir) }
      check('an empty account list does not wipe the saved order or notes',
        JSON.stringify(ext._test.prefOf('accountOrder')) === orderBefore && JSON.stringify(ps().prefs.dismissedNotes) === notesBefore && orderBefore !== '[]' && notesBefore !== '{}',
        orderBefore + ' ' + notesBefore)
    }
    await ext._test.onPageMessage({ type: 'setting', key: 'dismissedNotes', value: {} })
    await ext._test.onPageMessage({ type: 'setting', key: 'accountOrder', value: [] })
    check('no "This chat" row in 1.5.0', !('thisChat' in ps()))
    check('dialogs carry no Beta tags', !/betaButtons|\bbeta: /.test(extSrc))

    const soon = (ms) => new Date(Date.now() + ms).toISOString()
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [{ kind: 'session', percent: 20, resets_at: soon(3600e3) }],
      extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, currency: 'USD', decimal_places: 2 } }, Date.now())
    const eveExtra = () => ps().accounts.find((a) => a.name === 'eve').extra
    check('extra usage reaches the card in whole money', JSON.stringify(eveExtra()) === JSON.stringify({ used: 12.34, limit: 50, currency: '$' }), JSON.stringify(eveExtra()))
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [], extra_usage: { is_enabled: false, monthly_limit: 4000, used_credits: 0 } }, Date.now())
    check('and none when it is off', eveExtra() === null)
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [], extra_usage: { is_enabled: true, monthly_limit: 12500, used_credits: 3670, currency: 'EUR', decimal_places: 2 } }, Date.now())
    check('the currency the API gives, on the card and in the hover', eveExtra().currency === '€' &&
      usageLib.extraText(usageLib.shape({ utilization: { limits: [], extra_usage: { is_enabled: true, monthly_limit: 12500, used_credits: 3670, currency: 'EUR', decimal_places: 2 } } })) === '€36.70 of €125.00')
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [], extra_usage: { is_enabled: true, monthly_limit: 50000, used_credits: 1234, currency: 'JPY' } }, Date.now())
    check('a currency without minor units counts whole units', JSON.stringify(eveExtra()) === JSON.stringify({ used: 1234, limit: 50000, currency: '¥' }), JSON.stringify(eveExtra()))
    const eveAt = Date.now() - 10 * 60e3
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [{ kind: 'session', percent: 20, resets_at: soon(3600e3) }] }, eveAt)
    check('each card has its own reading time', ps().accounts.find((a) => a.name === 'eve').fetchedAtMs === eveAt)

    const eveLabel = ps().accounts.find((a) => a.name === 'eve').label
    const roomMsgs = (from) => messages.slice(from).filter((m) => m.includes(eveLabel + ' has room again'))
    const t0 = Math.floor(Date.now() / 1000) * 1000
    const usedUp = (resetAgoMs) => usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
      { kind: 'session', percent: 100, resets_at: new Date(t0 - resetAgoMs).toISOString() }, { kind: 'weekly_all', percent: 40, resets_at: soon(86400e3) }] },
      t0 - Math.max(resetAgoMs, 0) - 30 * 60e3)
    ext._test.roomReset()
    const activeNow = profiles.activeProfile(TEST_ROOT)
    check('(eve is not the active account here)', activeNow !== 'eve', activeNow)
    usedUp(-30 * 60e3)
    const mk = messages.length
    const calls = trackerCalls.length
    await ext._test.roomBackCheck()
    check('used up, before its reset: no notice and no reading', roomMsgs(mk).length === 0 && trackerCalls.length === calls)
    usedUp(5 * 60e3)
    settings.claudeswitcher = { ...(settings.claudeswitcher || {}), trackAllAccounts: false }
    await ext._test.roomBackCheck()
    check('tracking off: no notice', roomMsgs(mk).length === 0 && trackerCalls.length === calls)
    settings.claudeswitcher.trackAllAccounts = true
    ext._test.roomReset()
    usedUp(5 * 60e3)
    await ext._test.roomBackCheck()
    check('past its reset, it reads the account once and says it has room again', roomMsgs(mk).length === 1 &&
      trackerCalls.slice(calls).filter((c) => c === 'usage:AT-EVE').length === 1, messages.slice(mk).join(' || '))
    await ext._test.roomBackCheck()
    await ext._test.roomBackCheck()
    check('once per reset', roomMsgs(mk).length === 1)
    check('"has room again" shown is logged once, with the account', actLib.list(TEST_ROOT, { limit: 500 }).entries.filter((e) => e.kind === 'roomagain').length === 1)
    ext._test.roomReset()
    usedUp(5 * 60e3)
    await ext._test.roomBackCheck()
    check('not again for the same reset, even from a fresh window', roomMsgs(mk).length === 1)
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [] }, Date.now())
  }

  console.log('\n-- 1.7: every auto-continue setting the page sends is stored and read back, end to end --')
  {
    const pjs = fs.readFileSync(path.join(__dirname, '..', 'media', 'accounts.js'), 'utf8')
    const node = (tag) => ({ tag, attrs: {}, kids: [], on: {}, className: '', textContent: '', nodeType: 1, style: { setProperty() {} },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v) },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null },
      addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f) },
      append(...k) { this.kids.push(...k) }, replaceChildren(...k) { this.kids = k }, querySelector() { return null } })
    const fh = (tag, props, ...kids) => {
      const el = node(tag)
      for (const [k, v] of Object.entries(props || {})) {
        if (v === null || v === undefined || v === false) continue
        if (k === 'class') el.className = v
        else if (k === 'text') el.textContent = v
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
        else if (k !== 'style') el.setAttribute(k, v === true ? '' : v)
      }
      for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : { nodeType: 3, textContent: String(kid), kids: [] })
      return el
    }
    const all = (n) => [n].concat(...(n.kids || []).map(all))
    const text = (n) => !n ? '' : (n.textContent || '') + (n.kids || []).map(text).join('')
    const fire = (n, t) => (n.on[t] || []).forEach((f) => f({ currentTarget: n, detail: 0 }))
    const env = { state: null, sent: [], dialog: null, h: fh, icon: (n) => node('svg-' + n), toggleMenu() {}, closeMenu() {}, closeEdit() {},
      uid: () => 'u17', showDialog(el) { env.dialog = el }, send(type, data) { env.sent.push(Object.assign({ type }, data)) } }
    const dialogDone = () => {
      const pick = all(env.dialog || node('div')).find((x) => x.tag === 'button' && text(x).startsWith('The account with the most limit'))
      if (!pick) throw new Error('no switch dialog')
      fire(pick, 'click')
      const done = all(env.dialog).find((x) => x.tag === 'button' && text(x) === 'Done')
      if (!done) throw new Error('no Done button')
      fire(done, 'click')
    }
    let pg = null
    try {
      const a0 = pjs.indexOf('const AC_MODES = [')
      const a1 = pjs.indexOf('function waitStrip(')
      pg = new Function('env', 'with (env) { ' + pjs.slice(a0, a1) + '\nreturn { modeMenu, pickMenu, pinnedMenu, pinnedPickMenu, whenMenu } }')(env)
    } catch (e) { pg = null }
    check('the page\'s auto-continue code runs on the stand-in', !!pg)
    const saved = {}
    const KEYS = ['autoContinue', 'autoContinuePinned', 'autoContinuePinnedPick', 'autoContinuePinnedOrder', 'autoContinuePinnedOff', 'autoContinueWeekly', 'autoContinuePinnedEarly', 'autoContinuePinnedWeekly']
    store.updateRegistry(TEST_ROOT, (reg) => { for (const k of KEYS) { if (k in reg) saved[k] = JSON.parse(JSON.stringify(reg[k])); delete reg[k] } })
    const seen = new Set()
    const bad = []
    const act = async (label, f, quiet) => {
      env.state = { features: { autoContinue: true }, autoContinue: ext._test.pageState().autoContinue }
      env.sent = []
      try { f(env.state.autoContinue) } catch (e) { bad.push(label + ': ' + e.message) }
      if (!env.sent.length && !quiet) bad.push(label + ': the page sent nothing')
      for (const m of env.sent) {
        await ext._test.onPageMessage(m)
        const ac = ext._test.pageState().autoContinue
        for (const [k, v] of Object.entries(m)) {
          if (k === 'type') continue
          seen.add(k)
          if (JSON.stringify(ac[k]) !== JSON.stringify(v)) bad.push(label + ': sent ' + k + ' ' + JSON.stringify(v) + ', read back ' + JSON.stringify(ac[k]))
          if ((k + 'Set') in ac && ac[k + 'Set'] !== true) bad.push(label + ': ' + k + 'Set is not true')
        }
      }
      return env.sent
    }
    const item = (menu, words) => all(menu).find((x) => x.getAttribute && /^menuitem/.test(x.getAttribute('role') || '') && text(x).startsWith(words))
    const click = (menu, words) => { const b = item(menu, words); if (!b) throw new Error('no "' + words + '" item'); fire(b, 'click') }
    const slide = (menu, i, v) => {
      const s = all(menu).filter((x) => x.tag === 'input' && x.getAttribute('type') === 'range')[i]
      if (!s) throw new Error('no slider ' + i)
      s.value = String(v); fire(s, 'input'); fire(s, 'change')
    }
    const names17 = ext._test.pageState().accounts.map((a) => a.name)
    if (pg) {
      await act('main "when": hits its limit', () => click(pg.whenMenu(), 'Hits its limit'), ext._test.pageState().autoContinue.early === null)
      for (const m of ['wait', 'off', 'switch', 'ask']) {
        await act('main "what": ' + m, () => {
          click(pg.modeMenu(), { wait: 'Auto-continue on the same', off: 'Do nothing', switch: 'Auto-continue on a different', ask: 'Ask me' }[m])
          if (m === 'switch') dialogDone()
        })
      }
      await act('main "when": a share', () => click(pg.whenMenu(), 'Reaches a share of its limit'))
      await act('main "when": the share moved', () => slide(pg.whenMenu(), 0, 70))
      await act('main weekly share, first pick equal to what is shown', () => slide(pg.whenMenu(), 1, 95))
      await act('main weekly share', () => slide(pg.whenMenu(), 1, 97))
      await act('main "what": switch, at a share', () => { click(pg.modeMenu(), 'Switch to a different'); dialogDone() })
      await act('main "using": most limit', (ac) => { env.state.autoContinue = Object.assign({}, ac, { pick: 'order' }); click(pg.pickMenu(), 'The account with the most limit') })
      for (const p of ['wait', 'off', 'ask', 'move']) {
        await act('pinned "what": ' + p + ', at its limit', () => {
          env.state.autoContinue = Object.assign({}, env.state.autoContinue, { pinnedEarly: null })
          click(pg.pinnedMenu(), { move: 'Move to another', ask: 'Ask me', wait: 'Wait for its own', off: 'Do nothing' }[p])
        })
      }
      await act('pinned "using": least limit left', () => click(pg.pinnedPickMenu(), 'The account with the least limit left'))
      await act('pinned "using": most limit', () => click(pg.pinnedPickMenu(), 'The account with the most limit'))
      await act('pinned "when": a share, first pick following the main one', () => click(pg.whenMenu(true), 'Reaches a share of its limit'))
      await act('pinned "when": the share moved', () => slide(pg.whenMenu(true), 0, 60))
      await act('pinned weekly share', () => slide(pg.whenMenu(true), 1, 92))
      await act('pinned "when": hits its limit', () => click(pg.whenMenu(true), 'Hits its limit'))
      await act('pinned "what": Do nothing', () => click(pg.pinnedMenu(), 'Do nothing'))
      await act('pinned "when": a share while Do nothing', () => click(pg.whenMenu(true), 'Reaches a share of its limit'))
      await act('the order dialog', () => env.send('autoContinue', { pick: 'order', order: names17.slice(0, 2) }))
      await act('the pinned order dialog', () => env.send('autoContinue', { pinnedPick: 'order', pinnedOrder: names17.slice(0, 2), pinnedOff: names17.slice(2, 3) }))
      store.setAutoContinue(TEST_ROOT, { pinnedOff: [] })
    }
    const ac17 = ext._test.pageState().autoContinue
    check('every auto-continue message the page sends is stored and read back as sent (each "...Set" true)', !!pg && bad.length === 0, bad.join('; '))
    const PAGE_KEYS = ['mode', 'pick', 'order', 'early', 'weekly', 'pinned', 'pinnedPick', 'pinnedOrder', 'pinnedOff', 'pinnedEarly', 'pinnedWeekly']
    check('that covered every key the page sends: ' + PAGE_KEYS.join(', '), PAGE_KEYS.every((k) => seen.has(k)), PAGE_KEYS.filter((k) => !seen.has(k)).join(', '))
    const literal = [...pjs.matchAll(/send\('autoContinue', (?:Object\.assign\()?\{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/(?:^|,)\s*(\w+)\s*:/g)].map((x) => x[1]))
    check('and the page sends no other key', literal.length > 5 && literal.every((k) => PAGE_KEYS.includes(k)), literal.filter((k) => !PAGE_KEYS.includes(k)).join(', '))
    check('the last state reads as the page left it: pinned share 80 and Move (from Do nothing), pinned weekly 92, weekly 97, main share 70, Switch, my order',
      ac17.pinnedEarly === 80 && ac17.pinned === 'move' && ac17.pinnedWeekly === 92 && ac17.weekly === 97 && ac17.early === 70 && ac17.mode === 'switch' &&
      ac17.pick === 'order' && ac17.pinnedPick === 'order' && JSON.stringify(ac17.pinnedOrder) === JSON.stringify(names17.slice(0, 2)), JSON.stringify(ac17))
    store.updateRegistry(TEST_ROOT, (reg) => { for (const k of KEYS) { delete reg[k]; if (k in saved) reg[k] = saved[k] } })
  }

  console.log('\n-- switching early, before the limit stops anything --')
  const inHours = (h) => new Date(Date.now() + h * 3600e3).toISOString()
  const liveUsage = (session, weekly) => usageLib.writeLiveCache(TEST_ROOT, null, { limits: [
    { kind: 'session', percent: session, resets_at: inHours(2) }, { kind: 'weekly_all', percent: weekly, resets_at: inHours(90) }] })
  const eveUsage = (session, weekly) => usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: session, resets_at: inHours(4) }, { kind: 'weekly_all', percent: weekly, resets_at: inHours(100) }] }, Date.now())
  const freshEarly = () => autoLib.updateState(TEST_ROOT, (st) => { st.early = {} })
  const msgsFrom = (n) => messages.slice(n)
  await ext._test.onPageMessage({ type: 'autoContinue', mode: 'switch', pick: 'order', order: ['eve'], early: 80 })
  check('the page sets the share to switch at', store.getAutoContinue(TEST_ROOT).early === 80)
  await ext._test.onPageMessage({ type: 'autoContinue', early: 95 })
  check('and only between 50% and 90%', store.getAutoContinue(TEST_ROOT).early === 80)

  liveUsage(85, 20); eveUsage(10, 20); freshEarly()
  let mark = messages.length
  ext._test.earlySwitchCheck()
  await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
  check('at 85% of its 5-hour limit (the share is 80%), it switches to the next account',
    profiles.activeProfile(TEST_ROOT) === 'eve', profiles.activeProfile(TEST_ROOT))
  await waitFor(() => msgsFrom(mark).some((m) => m.includes('Switched to eve')), 3000)
  check('and says so, with a way back, without the usual "Now signed in" message',
    msgsFrom(mark).some((m) => m.startsWith('INFO: Switched to eve: ') && m.includes('reached 85% of its 5-hour limit') && m.includes('Work carries on')) &&
    !msgsFrom(mark).some((m) => m.includes('Now signed in as')), msgsFrom(mark).join(' | '))
  check('and the switch history and the log say the early switch asked for it', (store.getLiveLog(TEST_ROOT).at(-1) || {}).by === 'early' &&
    msgsFrom(mark).some((m) => m.includes('switch to "eve": early')), JSON.stringify(store.getLiveLog(TEST_ROOT).at(-1)))
  await ext._test.onPageMessage({ type: 'switch', name: prevLive })
  liveUsage(86, 20)
  mark = messages.length
  ext._test.earlySwitchCheck()
  await new Promise((r) => setTimeout(r, 300))
  check('switched back by hand, it doesn\'t switch again in that same 5-hour window', profiles.activeProfile(TEST_ROOT) === prevLive &&
    !msgsFrom(mark).some((m) => m.includes('Switched to')), profiles.activeProfile(TEST_ROOT) + ' / ' + prevLive + ' / ' + msgsFrom(mark).join(' | '))

  {
    const J = JSON.stringify
    const swLib = require('../lib/switch.js')
    const realSwitch = swLib.switchAccount
    const heldPath = path.join(FAKE_HOME, '.claude.json')
    let holds = 0
    const asked = []
    swLib.switchAccount = async (root, name, o) => {
      if (holds <= 0) return realSwitch(root, name, o)
      holds--
      o.onHeld({ file: '~/.claude.json', path: heldPath, retryMs: 5 })
      await new Promise((r) => setTimeout(r, 30))
      const cause = Object.assign(new Error('EHELD'), { code: 'EHELD', file: heldPath, previousKept: true })
      throw Object.assign(new Error('Another program is holding ~/.claude.json open, so it can\'t be changed right now.'), { code: 'HELD', cause })
    }
    ext._test.setHolderName(async (f) => { asked.push(f); return 'Code.exe (31436)' })
    try {
      liveUsage(85, 20); eveUsage(10, 20); freshEarly(); holds = 1
      mark = messages.length
      let wb = warnButtons.length
      let pg = progressShown.length
      ext._test.earlySwitchCheck()
      await waitFor(() => msgsFrom(mark).some((m) => m.includes('Couldn\'t switch to')), 5000)
      await new Promise((r) => setTimeout(r, 50))
      const told = warnButtons.slice(wb)
      check('a failed early switch: one notice with the cause, naming who holds the file, and "Try again" (S34, S50)',
        profiles.activeProfile(TEST_ROOT) === prevLive && told.length === 1 && told[0].m.startsWith('Couldn\'t switch to "eve" early. ') &&
        told[0].m.includes('Code.exe (31436) is holding ~/.claude.json open, so the switch couldn\'t go ahead. Your previous login is still in place.') &&
        J(told[0].b) === J(['Try again']) && J(asked) === J([heldPath]), J(told) + ' / ' + J(asked))
      check('and nothing else is said about it: no "Switch failed", no separate held warning',
        !msgsFrom(mark).some((m) => /^(ERROR|WARN|INFO): (Switch failed|Another program is holding)/.test(m)), msgsFrom(mark).join(' | '))
      const shownNow = progressShown.slice(pg)
      check('one progress notice for that switch, whose line says what it waits for, holder named (S51, S58)',
        shownNow.length === 1 && shownNow[0].title === 'Switching to eve…' && shownNow[0].lines.includes('Waiting for another program to let go of ~/.claude.json…') &&
        shownNow[0].lines.at(-1) === 'Waiting for Code.exe (31436) to let go of ~/.claude.json…', J(shownNow))
      freshEarly(); holds = 1
      mark = messages.length
      wb = warnButtons.length
      q.warn.push('Try again')
      ext._test.earlySwitchCheck()
      await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 10000)
      await waitFor(() => msgsFrom(mark).some((m) => m.startsWith('INFO: Switched to eve: ')), 3000)
      check('"Try again" switches early after all', profiles.activeProfile(TEST_ROOT) === 'eve' && warnButtons.length - wb === 1 &&
        msgsFrom(mark).some((m) => m.startsWith('INFO: Switched to eve: ')), msgsFrom(mark).join(' | '))
      pg = progressShown.length
      mark = messages.length
      await ext._test.onPageMessage({ type: 'switch', name: prevLive })
      check('a switch by hand shows one progress notice, then "Now signed in as" (S58)', profiles.activeProfile(TEST_ROOT) === prevLive &&
        progressShown.length - pg === 1 && /^Switching to .+…$/.test(progressShown[pg].title) && msgsFrom(mark).filter((m) => m.startsWith('INFO: Now signed in as')).length === 1,
        J(progressShown.slice(pg)) + ' / ' + msgsFrom(mark).join(' | '))
      holds = 1
      mark = messages.length
      const eb = errorButtons.length
      await ext._test.onPageMessage({ type: 'switch', name: 'eve' })
      const err = errorButtons.slice(eb)
      check('a switch by hand that a held file stops: one notice naming the holder, with "Try again" and "Show log" (S50)',
        profiles.activeProfile(TEST_ROOT) === prevLive && err.length === 1 && err[0].m.startsWith('Switch failed: Code.exe (31436) is holding ~/.claude.json open') &&
        J(err[0].b) === J(['Try again', 'Show log']) && !msgsFrom(mark).some((m) => /^WARN: Another program is holding/.test(m)), J(err) + ' / ' + msgsFrom(mark).join(' | '))
    } finally {
      swLib.switchAccount = realSwitch
      ext._test.setHolderName(null)
    }
    freshEarly()
  }

  {
    const qpWas = vscode.window.showQuickPick
    let qpItems = null
    vscode.window.showQuickPick = async (items) => { qpItems = await items; return qpItems.find((i) => i.name === 'eve') }
    try { await registered['claudeswitcher.globalSwitch']() } finally { vscode.window.showQuickPick = qpWas }
    check('S60: Switch Account is a quick pick with each account\'s figures, and picking one switches',
      !!qpItems && qpItems.some((i) => i.name === 'eve' && /5h \d+% · W \d+%/.test(i.description)) && profiles.activeProfile(TEST_ROOT) === 'eve',
      JSON.stringify(qpItems && qpItems.map((i) => i.label + ' | ' + i.description)))
    await ext._test.onPageMessage({ type: 'switch', name: prevLive })
    const notesAt = ext._test.cardNotes().length
    await ext._test.updateAccount('eve')
    const note = ext._test.cardNotes().slice(notesAt).find((n) => n.name === 'eve')
    check('S16, S10: a card\'s "Update usage" reads it and says what it found in a card note', !!note && note.tone === 'ok' && /^Updated: 5h \d+%, W \d+%/.test(note.text), JSON.stringify(note))
    await ext._test.onPageMessage({ type: 'setKeepAlive', name: 'eve', on: true })
    const kaNotes = ext._test.cardNotes().length
    ext._test.keepAliveOutcome('eve', false, 'mocked failure')
    check('keep alive: one failure doesn\'t pause it', !ext._test.keepAlivePaused('eve'))
    ext._test.keepAliveOutcome('eve', false, 'mocked failure')
    const paused = ext._test.keepAlivePaused('eve')
    const kaNote = ext._test.cardNotes().slice(kaNotes).find((n) => n.name === 'eve')
    check('keep alive: two failures in a row pause it, said once in the card and the log (P2)', !!paused && /mocked failure/.test(paused.reason) &&
      !!kaNote && kaNote.tone === 'fail' && /^Keep alive paused after 2 failures/.test(kaNote.text) &&
      messages.some((m) => m.startsWith('OUT: ') && m.includes('keep alive for "eve" paused after 2 failures in a row')), JSON.stringify({ paused, kaNote }))
    check('and the page gets the pause', JSON.stringify((ext._test.pageState().accounts.find((a) => a.name === 'eve') || {}).keepAlive || {}).includes('"paused":{"reason"'))
    await ext._test.onPageMessage({ type: 'setKeepAlive', name: 'eve', on: false })
    await ext._test.onPageMessage({ type: 'setKeepAlive', name: 'eve', on: true })
    check('turned off and on again, it resumes', !ext._test.keepAlivePaused('eve'))
    await ext._test.onPageMessage({ type: 'setKeepAlive', name: 'eve', on: false })
    const readingsT = require('../lib/readings.js')
    readingsT.record(TEST_ROOT, 'eve', { ok: false, status: 403 }, Date.now() - 60e3)
    readingsT.record(TEST_ROOT, 'eve', { ok: false, status: 403 }, Date.now())
    const wn = warnButtons.length
    ext._test.tellNoAccess()
    ext._test.tellNoAccess()
    const na = warnButtons.slice(wn).filter((w) => /may have lost access/.test(w.m))
    check('P4: "No access" is said in one notice, once, with "Open Accounts"', na.length === 1 && /^eve may have lost access/.test(na[0].m) && na[0].b.includes('Open Accounts'), JSON.stringify(na))
    readingsT.record(TEST_ROOT, 'eve', { ok: true }, Date.now())
  }

  {
    const readingsQ = require('../lib/readings.js')
    const locksQ = require('../lib/locks.js')
    const JQ = JSON.stringify
    const denyEve = () => {
      readingsQ.record(TEST_ROOT, 'eve', { ok: false, status: 403 }, Date.now() - 1000)
      readingsQ.record(TEST_ROOT, 'eve', { ok: false, status: 403 }, Date.now())
      readingsQ.claimUntold(TEST_ROOT)
    }
    const noteFor = (from, name) => ext._test.cardNotes().slice(from).find((n) => n.name === name) || null

    const asked = []
    ext._test.setAsker(async (spec) => { asked.push(spec.kind); return undefined })
    const qpWas = vscode.window.showQuickPick
    let qpItems = null
    let qpOpts = null
    vscode.window.showQuickPick = async (items, opts) => { qpItems = await items; qpOpts = opts; return qpItems.find((i) => i.name === 'eve') }
    denyEve()
    const infoAt = infoButtons.length
    try { await registered['claudeswitcher.globalSwitch']() } finally { vscode.window.showQuickPick = qpWas; ext._test.setAsker(queueAsker) }
    const liveItem = qpItems && qpItems.find((i) => i.name === prevLive)
    check('QB3 1: Switch Account is VS Code\'s own quick pick (type to filter, matched on the figures and email too), not the page',
      !!qpItems && asked.length === 0 && !!qpOpts && qpOpts.matchOnDescription === true, JQ({ asked, qpOpts }))
    check('QB3 1: the live account is marked in it', !!liveItem && /^\$\(check\) /.test(liveItem.label) && /^live · /.test(liveItem.description), JQ(liveItem))
    check('QB3 1: a "No access" account is listed, but picking it is refused in plain words', profiles.activeProfile(TEST_ROOT) === prevLive &&
      (qpItems || []).some((i) => i.name === 'eve' && /no access/.test(i.description)) && infoButtons.slice(infoAt).some((b) => /^eve has no access now/.test(b.m)),
    JQ(infoButtons.slice(infoAt)))
    {
      const hoverAt = infoButtons.length
      let res = null
      try { res = await registered['claudeswitcher.switchTo']('eve') } catch (e) { res = { threw: String(e && e.message) } }
      check('QP 10: a hover link to a "No access" account is refused in the same plain words, and nothing switches',
        profiles.activeProfile(TEST_ROOT) === prevLive && !!res && res.ok === false &&
        infoButtons.slice(hoverAt).some((b) => /^eve has no access now: the subscription or seat may have ended/.test(b.m) && b.b.includes('Open Accounts')),
        JQ({ res, said: infoButtons.slice(hoverAt) }))
    }
    readingsQ.record(TEST_ROOT, 'eve', { ok: true })

    ext._test.clearUsagePauses()
    ext._test.setLiveUsageRun(async () => ({ ok: false, status: 0, reason: 'network error' }))
    readingsQ.record(TEST_ROOT, prevLive, { ok: false, status: 0, reason: 'network error' }, Date.now() - 30 * 60e3)
    let at = ext._test.cardNotes().length
    await ext._test.updateAccount(prevLive)
    let note = noteFor(at, prevLive)
    check('QB3 2: the live account\'s reading fails the same way as before: "Couldn\'t update", not "Updated"',
      !!note && note.tone === 'fail' && note.text === 'Couldn\'t update: Anthropic didn\'t answer; the Switcher tries again later.', JQ(note))
    const heldLive = locksQ.tryAcquire(TEST_ROOT, 'live-usage', 30000)
    at = ext._test.cardNotes().length
    try { await ext._test.updateAccount(prevLive) } finally { if (heldLive) heldLive() }
    note = noteFor(at, prevLive)
    check('QB3 2: another window reading it: "Not updated: another window is reading it now."', !!heldLive && !!note && note.text === 'Not updated: another window is reading it now.', JQ(note))
    eveUsage(10, 20)
    const eveKey = 'uuid-eve'
    const heldEve = eveKey ? locksQ.tryAcquire(TEST_ROOT, 'usage-' + eveKey, 30000) : null
    at = ext._test.cardNotes().length
    try { await ext._test.updateAccount('eve') } finally { if (heldEve) heldEve() }
    note = noteFor(at, 'eve')
    check('QB3 2: a saved account another window is reading isn\'t "Updated" either', !!heldEve && !!note && note.text === 'Not updated: another window is reading it now.', JQ(note) + ' / ' + eveKey)
    at = ext._test.cardNotes().length
    const startedAll = Date.now()
    ext._test.setLiveUsageRun(async () => ({ ok: true, utilization: { limits: [{ kind: 'session', percent: 65, resets_at: inHours(3) }, { kind: 'weekly_all', percent: 33, resets_at: inHours(90) }] } }))
    await ext._test.updateAccount(prevLive)
    note = noteFor(at, prevLive)
    check('QB3 2: a real new reading: the green "Updated: 5h 65%, W 33%", and the failure is gone', !!note && note.tone === 'ok' && note.text === 'Updated: 5h 65%, W 33%' &&
      !readingsQ.readAll(TEST_ROOT)[prevLive] && startedAll > 0, JQ(note))

    ext._test.setLiveUsageRun(async () => ({ ok: false, skipped: 'token-expired', reason: 'the sign-in has expired, and using Claude once will refresh it' }))
    fs.rmSync(usageLib.cachePath(TEST_ROOT, null), { force: true })
    await ext._test.pollLiveUsage()
    check('QB3 5: an expired token on the idle live account is not recorded (no "Couldn\'t be read", no "Needs attention")', !readingsQ.readAll(TEST_ROOT)[prevLive],
      JQ(readingsQ.readAll(TEST_ROOT)[prevLive]))
    at = ext._test.cardNotes().length
    await ext._test.updateAccount(prevLive)
    note = noteFor(at, prevLive)
    check('QB3 5: and its "Update usage" says what happened', !!note && note.text === 'Not updated: the sign-in is renewed by Claude Code the next time it is used.', JQ(note))

    readingsQ.record(TEST_ROOT, prevLive, { ok: false, status: 0, reason: 'network error' }, Date.now() - 10 * 60e3)
    const cfgBefore = fs.readFileSync(LIVE_CFG, 'utf8')
    const cfgNow = JSON.parse(cfgBefore)
    cfgNow.cachedUsageUtilization = { fetchedAtMs: Date.now(), accountUuid: (cfgNow.oauthAccount || {}).accountUuid,
      utilization: { limits: [{ kind: 'session', percent: 30, resets_at: inHours(3) }] } }
    fs.writeFileSync(LIVE_CFG, JSON.stringify(cfgNow))
    let liveReads = 0
    ext._test.setLiveUsageRun(async () => { liveReads++; return { ok: false, status: 0, reason: 'network error' } })
    try { await ext._test.pollLiveUsage() } finally { fs.writeFileSync(LIVE_CFG, cfgBefore) }
    check('QB3 6: a fresh reading in Claude Code\'s own cache counts as a good one and clears the failure', liveReads === 0 && !readingsQ.readAll(TEST_ROOT)[prevLive],
      liveReads + ' / ' + JQ(readingsQ.readAll(TEST_ROOT)[prevLive]))
    ext._test.setLiveUsageRun(null)

    await ext._test.onPageMessage({ type: 'autoContinue', mode: 'switch' })
    eveUsage(10, 20)
    const eveNext = () => (ext._test.pageState().accounts.find((a) => a.name === 'eve') || {})
    const key0 = eveNext().nextKey
    await ext._test.onPageMessage({ type: 'dismissNext', name: 'eve', key: key0 })
    const hidden = eveNext().next
    eveUsage(95, 20)
    eveNext()
    await tick()
    eveUsage(10, 20)
    const back = eveNext()
    check('QB3 3: closed, then another account (here none) was next, then eve again: the strip is back',
      !!key0 && hidden && hidden.main === false && back.next && back.next.main === true && back.nextKey === key0, JQ({ key0, hidden, back: back.next }))

    let kaRuns = 0
    ext._test.setKickoffRun(async () => { kaRuns++; return { ok: false, reason: 'claude exited with 1' } })
    await ext._test.onPageMessage({ type: 'setKeepAlive', name: 'eve', on: true })
    const kaAt = ext._test.cardNotes().length
    ext._test.keepAliveOutcome('eve', false, 'claude exited with 1')
    ext._test.keepAliveOutcome('eve', false, 'claude exited with 1')
    const kaNote = noteFor(kaAt, 'eve')
    await new Promise((r) => setTimeout(r, 5))
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [{ kind: 'session', percent: 0, resets_at: new Date(Date.now() - 60e3).toISOString() },
      { kind: 'weekly_all', percent: 20, resets_at: inHours(100) }] }, Date.now())
    await ext._test.keepAliveTick()
    check('QB3 4: paused after failed runs, a good reading doesn\'t lift it, and nothing is tried again',
      !!ext._test.keepAlivePaused('eve') && kaRuns === 0 && !!kaNote && /after you next use this account\.$/.test(kaNote.text), kaRuns + ' / ' + JQ(kaNote))
    eveUsage(15, 20)
    await ext._test.keepAliveTick()
    check('QB3 4: it lifts once a 5-hour session is open on it again (and waits for that one to end)', !ext._test.keepAlivePaused('eve') && kaRuns === 0 &&
      messages.some((m) => m.startsWith('OUT: ') && m.includes('keep alive for "eve" resumed: a 5-hour session is open on it again')))
    await ext._test.onPageMessage({ type: 'setKeepAlive', name: 'eve', on: false })
    ext._test.setKickoffRun(null)

    const tipOf = (t) => String(t && t.value !== undefined ? t.value : t)
    const pinnedTip = typeof ext._test.usageTooltip === 'function' ? tipOf(ext._test.usageTooltip({ name: 'eve', pinned: true }, null)) : ''
    check('QB3 10: a window pinned to eve: "eve runs this window" with eve\'s figures', /^eve runs this window · 5-hour 15%/.test(pinnedTip), pinnedTip.split('\n')[0])
    const unsavedTip = typeof ext._test.usageTooltip === 'function'
      ? tipOf(ext._test.usageTooltip({ name: null, pinned: false }, { session: { percent: 7, resets_at: inHours(2) }, fetchedAtMs: Date.now() })) : ''
    check('QB3 10: an unsaved live login names no saved account', /^This login is live · 5-hour 7%/.test(unsavedTip), unsavedTip.split('\n')[0])

    {
      const swLib = require('../lib/switch.js')
      const realSwitch = swLib.switchAccount
      let calls = 0
      swLib.switchAccount = async () => { calls++; denyEve(); throw new Error('mocked: the switch failed') }
      try {
        liveUsage(85, 20); eveUsage(10, 20); freshEarly()
        mark = messages.length
        q.warn.push('Try again')
        ext._test.earlySwitchCheck()
        await waitFor(() => msgsFrom(mark).some((m) => m.includes('No other account has room to take the chats early now')), 5000)
        await new Promise((r) => setTimeout(r, 100))
        check('QB3 11: eve lost access before "Try again" was clicked: not tried again, and it says why',
          calls === 1 && profiles.activeProfile(TEST_ROOT) === prevLive &&
          msgsFrom(mark).some((m) => m.includes('No other account has room to take the chats early now, so nothing was switched. Skipped: ') && m.includes('eve (no access)')),
          calls + ' / ' + msgsFrom(mark).join(' | '))
      } finally {
        swLib.switchAccount = realSwitch
        q.warn.length = 0
        readingsQ.record(TEST_ROOT, 'eve', { ok: true })
        freshEarly()
      }
    }
  }

  await ext._test.onPageMessage({ type: 'autoContinue', mode: 'ask' })
  freshEarly(); q.info.push('Not Now')
  mark = messages.length
  ext._test.earlySwitchCheck()
  await new Promise((r) => setTimeout(r, 300))
  check('"Ask me" asks first, and "Not Now" leaves the account as it is', profiles.activeProfile(TEST_ROOT) === prevLive &&
    msgsFrom(mark).some((m) => m.includes('Switch to eve now, so work doesn\'t stop?')), profiles.activeProfile(TEST_ROOT) + ' / ' + msgsFrom(mark).join(' | '))
  mark = messages.length
  ext._test.earlySwitchCheck()
  check('and it isn\'t asked again in that window', !msgsFrom(mark).some((m) => m.includes('Switch to eve now')))
  liveUsage(86, 20)
  autoLib.updateState(TEST_ROOT, (st) => { st.early = { lastAt: Date.now() - 3600e3, handled: { [prevLive + '@' + inHours(2)]: Date.now() - 3600e3 } } })
  mark = messages.length
  ext._test.earlySwitchCheck()
  await new Promise((r) => setTimeout(r, 300))
  check('a window an older build recorded as handled is not asked about again after the update', !msgsFrom(mark).some((m) => m.includes('Switch to eve now')),
    msgsFrom(mark).join(' | '))

  await ext._test.onPageMessage({ type: 'autoContinue', mode: 'switch' })
  liveUsage(20, 96); freshEarly()
  mark = messages.length
  ext._test.earlySwitchCheck()
  await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
  check('95% of the weekly limit switches too, however low the 5-hour use', profiles.activeProfile(TEST_ROOT) === 'eve' &&
    msgsFrom(mark).some((m) => m.includes('reached 96% of its weekly limit')), profiles.activeProfile(TEST_ROOT) + ' / ' + msgsFrom(mark).join(' | '))
  await ext._test.onPageMessage({ type: 'switch', name: prevLive })

  liveUsage(85, 20); eveUsage(75, 20); freshEarly()
  ext._test.earlySwitchCheck()
  await new Promise((r) => setTimeout(r, 300))
  check('no switch to an account that isn\'t well under the share (75% against 80%)', profiles.activeProfile(TEST_ROOT) === prevLive)
  eveUsage(10, 92); freshEarly()
  ext._test.earlySwitchCheck()
  await new Promise((r) => setTimeout(r, 300))
  check('nor to one at 90% of its week or more', profiles.activeProfile(TEST_ROOT) === prevLive)
  await ext._test.onPageMessage({ type: 'autoContinue', early: null })
  eveUsage(10, 20); freshEarly()
  ext._test.earlySwitchCheck()
  await new Promise((r) => setTimeout(r, 300))
  check('and with the share off ("hits its limit"), it never switches early', profiles.activeProfile(TEST_ROOT) === prevLive &&
    store.getAutoContinue(TEST_ROOT).early === null)

  await ext._test.onPageMessage({ type: 'autoContinue', early: 80 })
  writeChat(startOf())
  const isolateChats = (keep) => {
    const projRoot = path.join(CLAUDE_DIR, 'projects')
    const files = []
    for (const d of fs.readdirSync(projRoot)) {
      try { for (const f of fs.readdirSync(path.join(projRoot, d))) if (f.endsWith('.jsonl') && path.join(projRoot, d, f) !== keep) files.push(path.join(projRoot, d, f)) } catch {  }
    }
    const times = files.map((f) => fs.statSync(f))
    const back = (Date.now() - 2 * 3600e3) / 1000
    for (const f of files) fs.utimesSync(f, back, back)
    const aside = {}
    autoLib.updateState(TEST_ROOT, (st) => { for (const [id, e] of Object.entries(st.stops)) if (e && (e.state === 'waiting' || e.state === 'asked')) { aside[id] = e.state; e.state = 'done' } })
    return () => {
      autoLib.updateState(TEST_ROOT, (st) => { for (const [id, state] of Object.entries(aside)) if (st.stops[id]) st.stops[id].state = state })
      files.forEach((f, i) => { try { fs.utimesSync(f, times[i].atime, times[i].mtime) } catch {  } })
    }
  }
  const restoreChats = isolateChats(LCHAT)
  ext._test.refreshContext()
  const modelUsage = (fable, opus) => usageLib.writeLiveCache(TEST_ROOT, null, { limits: [{ kind: 'session', percent: 40, resets_at: inHours(2) },
    { kind: 'weekly_all', percent: 60, resets_at: inHours(90) },
    { kind: 'weekly_scoped', percent: fable, resets_at: inHours(80), scope: { model: { display_name: 'Fable' } } },
    { kind: 'weekly_scoped', percent: opus, resets_at: inHours(80), scope: { model: { display_name: 'Opus' } } }] })
  modelUsage(95, 20); eveUsage(10, 20); freshEarly()
  mark = messages.length
  ext._test.earlySwitchCheck()
  await new Promise((r) => setTimeout(r, 300))
  check('FL: an Opus chat is not switched away for a full Fable limit (Fable 95%, 5-hour 40%)', profiles.activeProfile(TEST_ROOT) === prevLive &&
    !msgsFrom(mark).some((m) => m.includes('Fable weekly limit')), JSON.stringify(ext._test.liveChatModels()) + ' / ' + profiles.activeProfile(TEST_ROOT) + ' / ' + msgsFrom(mark).join(' | '))
  modelUsage(95, 96); freshEarly()
  mark = messages.length
  ext._test.earlySwitchCheck()
  await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
  check('FL: the weekly limit of the model the chat uses (Opus 96%, 5-hour 40%) switches early, and the log names it',
    profiles.activeProfile(TEST_ROOT) === 'eve' && msgsFrom(mark).some((m) => m.includes('reached 96% of its Opus weekly limit')), profiles.activeProfile(TEST_ROOT) + ' / ' + msgsFrom(mark).join(' | '))
  await ext._test.onPageMessage({ type: 'switch', name: prevLive })
  {
    const restoreAll = isolateChats(null)
    ext._test.refreshContext()
    const inUse = ext._test.liveChatModels()
    modelUsage(20, 96); eveUsage(10, 20); freshEarly()
    mark = messages.length
    ext._test.earlySwitchCheck()
    await new Promise((r) => setTimeout(r, 300))
    check('FL2: with no chat running in the last hour, Opus at 96% doesn\'t switch early (no chat uses it)', inUse.length === 0 &&
      profiles.activeProfile(TEST_ROOT) === prevLive && !msgsFrom(mark).some((m) => m.includes('Opus weekly limit')),
      JSON.stringify(inUse) + ' / ' + profiles.activeProfile(TEST_ROOT) + ' / ' + msgsFrom(mark).join(' | '))
    liveUsage(85, 20); eveUsage(85, 20); freshEarly()
    mark = messages.length
    ext._test.earlySwitchCheck()
    await new Promise((r) => setTimeout(r, 300))
    check('FL2: and with no account to go to, no "no account has room for the chats" line when no chat runs', profiles.activeProfile(TEST_ROOT) === prevLive &&
      !msgsFrom(mark).some((m) => m.includes('no account has room')), msgsFrom(mark).join(' | '))
    autoLib.updateState(TEST_ROOT, (st) => { st.stops['fl2-wait'] = { id: 'fl2-wait', chat: 'fl2-waiting-chat', title: 'Waiting', kind: 'model', model: 'fable',
      chatModel: 'claude-fable-5-2', account: 'someone-else', state: 'waiting', resetAt: Date.now() + 3600e3, at: Date.now() } })
    const withWait = ext._test.liveChatModels()
    modelUsage(96, 20); eveUsage(10, 20); freshEarly()
    mark = messages.length
    ext._test.earlySwitchCheck()
    await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
    check('FL2: a chat waiting for its Fable limit counts as a Fable chat: Fable at 96% switches early, and the log names it',
      JSON.stringify(withWait) === '["fable"]' && profiles.activeProfile(TEST_ROOT) === 'eve' && msgsFrom(mark).some((m) => m.includes('reached 96% of its Fable weekly limit')),
      JSON.stringify(withWait) + ' / ' + profiles.activeProfile(TEST_ROOT) + ' / ' + msgsFrom(mark).join(' | '))
    await ext._test.onPageMessage({ type: 'switch', name: prevLive })
    mark = messages.length
    ext._test.noRoomOnce('fl2-pinned:' + Date.now(), prevLive, prevLive + ' reached 96% of its Fable weekly limit (pinned chat "A chat")', { resetsAt: inHours(50) }, true)
    ext._test.noRoomOnce('fl2-live:' + Date.now(), prevLive, prevLive + ' reached 96% of its Fable weekly limit', { resetsAt: inHours(50) })
    check('FL2: a pinned chat\'s "no room" line says "pinned move:", the live account\'s "early switch:"',
      msgsFrom(mark).some((m) => m.includes('pinned move: ' + prevLive + ' reached 96% of its Fable weekly limit (pinned chat "A chat"); no account has room for it')) &&
      msgsFrom(mark).some((m) => m.includes('early switch: ' + prevLive + ' reached 96% of its Fable weekly limit; no account has room for the chats on it')) &&
      !msgsFrom(mark).some((m) => m.includes('early switch: ' + prevLive + ' reached 96% of its Fable weekly limit (pinned chat')), msgsFrom(mark).join(' | '))
    autoLib.updateState(TEST_ROOT, (st) => {
      delete st.stops['fl2-wait']
      for (const id of Object.keys(st.stops)) if (id.startsWith('noroom:fl2-')) delete st.stops[id]
    })
    restoreAll()
  }
  restoreChats()
  ext._test.refreshContext()
  await ext._test.onPageMessage({ type: 'autoContinue', early: null })

  console.log('\n-- 1.7.1: one notice per stop, and stops that no longer hold their chat (C1, C2, C4, C8) --')
  {
    const putStop = (id, fields) => autoLib.updateState(TEST_ROOT, (st) => {
      st.stops[id] = { id, chat: LSID, file: LCHAT, name: 'fake-limits-1', title: 'Fix the tests', kind: 'session', account: prevLive, at: Date.now(), ...fields }
    })
    store.setAutoContinue(TEST_ROOT, { mode: 'wait', pick: 'room', order: [] })
    liveSession('idle')
    writeChat(startOf().concat([stopRec('c1-a')]))
    ext._test.refreshContext()
    putStop('c1-a', { state: 'waiting', resetAt: Date.now() - 120e3 })
    putStop('c1-b', { state: 'waiting', resetAt: Date.now() - 120e3 })
    const sentBefore = sentNotices.length
    ext._test.setHandoffRun(async (name, msg) => {
      sentNotices.push({ name, msg })
      autoLib.updateState(TEST_ROOT, (st) => { const o = st.stops[st.stops['c1-a'].state === 'sending' ? 'c1-b' : 'c1-a']; o.state = 'sending'; o.stepAt = Date.now(); o.stepBy = process.pid })
      return { ok: true }
    })
    await ext._test.checkLimits()
    check('a stop another window is sending is never sent a second time by this one', sentNotices.length === sentBefore + 1 &&
      [stateOf('c1-a'), stateOf('c1-b')].sort().join(',') === 'sending,sent', stateOf('c1-a') + ',' + stateOf('c1-b') + ' sent ' + (sentNotices.length - sentBefore))
    ext._test.setHandoffRun(async (name, msg, o) => { sentNotices.push({ name, msg, o }); return { ok: true } })

    writeChat(startOf().concat([stopRec('c2-old'), { type: 'user', timestamp: ago(200), permissionMode: 'auto', message: { role: 'user', content: 'continue' } },
      { type: 'assistant', sessionId: LSID, timestamp: ago(190), message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'tool_use', id: 'tu9', name: 'Bash', input: {} }] } },
      { ...stopRec('c2-new'), timestamp: ago(60) }]))
    ext._test.refreshContext()
    putStop('c2-old', { state: 'asked', at: Date.now() - 3600e3 })
    q.info.push(undefined)
    await ext._test.checkLimits()
    check('an unanswered question the person has written past no longer hides the chat\'s next stop', stateOf('c2-new') === 'waiting', String(stateOf('c2-new')))
    writeChat(startOf().concat([stopRec('c2-cut'), { ...stopRec('c2-cut2'), timestamp: ago(30) }]))
    ext._test.refreshContext()
    putStop('c2-cut', { state: 'sending', stepAt: Date.now() - 10e3, stepBy: 2 ** 30 })
    q.warn.push(undefined); q.info.push(undefined)
    await ext._test.checkLimits()
    await settleNotes()
    check('a send whose window closed part way is let go, with Continue Now', stateOf('c2-cut') === 'failed' &&
      messages.some((m) => m.startsWith('WARN: Couldn\'t continue "Fix the tests" automatically: it was cut off part way.')))
    await ext._test.checkLimits()
    check('and the chat\'s later stop is handled', ['waiting', 'sent'].includes(stateOf('c2-cut2')), String(stateOf('c2-cut2')))
    writeChat(startOf().concat([{ ...stopRec('c2-old161'), timestamp: ago(40) }]))
    ext._test.refreshContext()
    putStop('c2-old161', { state: 'sending', at: Date.now() - 5 * 3600e3, by: process.ppid })
    const warnsBefore161 = messages.filter((m) => m.includes('it was cut off part way')).length
    await ext._test.checkLimits()
    await settleNotes()
    check('a send by a window on an older build (no stepAt), claimed hours ago, is not called cut off while its window runs',
      stateOf('c2-old161') === 'sending' && messages.filter((m) => m.includes('it was cut off part way')).length === warnsBefore161, String(stateOf('c2-old161')))
    putStop('c2-old161', { state: 'sent', at: Date.now() - 5 * 3600e3, by: process.ppid })
    writeChat(startOf().concat([{ ...stopRec('c7-busy'), timestamp: ago(35) }]))
    ext._test.refreshContext()
    putStop('c7-busy', { state: 'waiting', resetAt: Date.now() - 61e3, to: null, pinned: false, stoppedAt: Date.now() - 300e3, permissionMode: 'auto', at: Date.now() - 290e3 })
    let heldFor7 = null
    ext._test.setHandoffRun(async (name, msg, o) => {
      sentNotices.push({ name, msg, o })
      const rel = require('../lib/locks.js').tryAcquire(TEST_ROOT, 'autocontinue', 60000)
      setTimeout(() => { if (rel) rel(); heldFor7 = !!rel }, 4000)
      return { ok: true }
    })
    q.info.push(undefined)
    await ext._test.checkLimits()
    await settleNotes()
    check('a notice sent while the shared lock was busy past its wait is still marked sent (not left to be called cut off)',
      heldFor7 === true && stateOf('c7-busy') === 'sent', heldFor7 + ' ' + String(stateOf('c7-busy')))
    ext._test.setHandoffRun(async (name, msg, o) => { sentNotices.push({ name, msg, o }); return { ok: true } })

    const trustRecs = (extra) => startOf().concat([stopRec('c8'), peerNotice(),
      { type: 'assistant', timestamp: ago(100), message: { content: [{ type: 'text', text: 'That came from another session.' }] } },
      { type: 'user', timestamp: ago(50), permissionMode: 'auto', message: { role: 'user', content: autoLib.TRUST_PROMPT } },
      { type: 'assistant', timestamp: ago(45), message: { content: [{ type: 'text', text: 'Understood.' }] } }], extra || [])
    writeChat(trustRecs())
    putStop('c8', { state: 'trust', trustAt: Date.now() - 60e3 })
    liveSession('busy')
    const sentTrust = sentNotices.length
    await ext._test.checkLimits()
    check('not into a chat that is busy (looked at again at the next check)', stateOf('c8') === 'trust' && sentNotices.length === sentTrust)
    liveSession('idle')
    writeChat(trustRecs([{ type: 'assistant', timestamp: ago(40), message: { content: [{ type: 'tool_use', id: 'tu8', name: 'Bash', input: {} }] } }]))
    putStop('c8', { state: 'trust', trustAt: Date.now() - 60e3 })
    await ext._test.checkLimits()
    check('not into a chat that went back to its task by itself after the trust prompt', stateOf('c8') === 'moved' && sentNotices.length === sentTrust)

    const passDir = path.join(TEST_ROOT, 'pinning', '.passes')
    fs.mkdirSync(passDir, { recursive: true })
    fs.writeFileSync(path.join(passDir, 'eve.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'AT-EVE-PASS', expiresAt: Date.now() + 3600e3, scopes: ['user:inference'] } }))
    ext._test.setPockets({ supported: () => true, list: () => [], forChat: () => [] })
    let during = null
    ext._test.setHandoffRun(async (name, msg, o) => {
      sentNotices.push({ name, msg, o })
      const c = o && o.configDir ? require('../lib/credstore.js').read(o.configDir) : null
      during = { account: o && o.account, token: c && c.claudeAiOauth.accessToken, rt: c && c.claudeAiOauth.refreshToken }
      return { ok: true }
    })
    writeChat(startOf().concat([stopRec('c4')]))
    putStop('c4', { state: 'waiting', resetAt: Date.now() - 120e3, pinned: true, account: 'eve' })
    await ext._test.checkLimits()
    check('the notice for a chat on another account is sent as that account, with its pass and no refresh token',
      stateOf('c4') === 'sent' && !!during && during.account === 'eve' && during.token === 'AT-EVE-PASS' && !during.rt, JSON.stringify(during))
    check('and its folder is gone afterwards', !!sentNotices[sentNotices.length - 1].o.configDir && !fs.existsSync(sentNotices[sentNotices.length - 1].o.configDir))
    writeChat(startOf().concat([stopRec('c4-live')]))
    putStop('c4-live', { state: 'waiting', resetAt: Date.now() - 120e3 })
    await ext._test.checkLimits()
    check('a chat on the live account is sent as before, through the live login', stateOf('c4-live') === 'sent' && !sentNotices[sentNotices.length - 1].o.configDir)
    ext._test.setPockets(null)
    fs.rmSync(path.join(passDir, 'eve.json'), { force: true })
    ext._test.setHandoffRun(async (name, msg) => { sentNotices.push({ name, msg }); return { ok: true } })
    writeChat(startOf())
    store.setAutoContinue(TEST_ROOT, { mode: 'ask', pick: 'room', order: [] })
  }

  console.log('\n-- the live account\'s usage, every 2 minutes --')
  const liveCacheFile = usageLib.cachePath(TEST_ROOT, null)
  const liveKey = usageLib.accountKey(null)
  let reads = 0
  ext._test.clearUsagePauses()
  ext._test.setLiveUsageRun(async () => { reads++; return { ok: true, utilization: { limits: [{ kind: 'session', percent: 12, resets_at: inHours(3) }] } } })
  fs.rmSync(liveCacheFile, { force: true })
  await ext._test.pollLiveUsage()
  check('read when 2 minutes old (or never read)', reads === 1 && (usageLib.readLiveCache(TEST_ROOT, null) || {}).session.percent === 12)
  await ext._test.pollLiveUsage()
  check('and not again while it is fresh: one read per interval for every window together', reads === 1)
  fs.rmSync(liveCacheFile, { force: true })
  const liveCfgBefore = fs.readFileSync(LIVE_CFG, 'utf8')
  const liveCfgNow = JSON.parse(liveCfgBefore)
  liveCfgNow.cachedUsageUtilization = { fetchedAtMs: Date.now(), accountUuid: (liveCfgNow.oauthAccount || {}).accountUuid,
    utilization: { limits: [{ kind: 'session', percent: 30, resets_at: inHours(3) }] } }
  fs.writeFileSync(LIVE_CFG, JSON.stringify(liveCfgNow))
  await ext._test.pollLiveUsage()
  check('nor when Claude Code has just read it itself', reads === 1)
  fs.writeFileSync(LIVE_CFG, liveCfgBefore)
  ext._test.setLiveUsageRun(async () => { reads++; return { ok: false, rateLimited: true, retryAfterMs: 60000 } })
  await ext._test.pollLiveUsage()
  await ext._test.pollLiveUsage()
  check('a "too many requests" pauses it, for every window', reads === 2 && usageLib.pausedUntil(TEST_ROOT, liveKey) > Date.now())
  ext._test.setLiveUsageRun(async (dir) => { if (!dir) reads++; return { ok: false, rateLimited: true, retryAfterMs: 60000 } })
  await ext._test.refreshLiveQuietly()
  check('the Update button keeps the pause every window shares (no reading during it)', reads === 2)
  usageLib.pauseUntil(TEST_ROOT, liveKey, 0)
  await ext._test.refreshLiveQuietly()
  check('and a "too many requests" it earns is shared with every window', reads === 3 && usageLib.pausedUntil(TEST_ROOT, liveKey) > Date.now(),
    'reads ' + reads + ', paused ' + (usageLib.pausedUntil(TEST_ROOT, liveKey) > Date.now()))
  usageLib.pauseUntil(TEST_ROOT, liveKey, 0)
  await ext._test.refreshLiveQuietly()
  check('and this window keeps its own pause from that answer, with the shared one taken away', reads === 3, 'reads ' + reads)
  {
    const cfgWas = fs.readFileSync(LIVE_CFG, 'utf8')
    ext._test.setLiveUsageRun(async () => {
      reads++
      const c = JSON.parse(cfgWas)
      c.oauthAccount = { ...(c.oauthAccount || {}), accountUuid: 'uuid-switched-meanwhile' }
      fs.writeFileSync(LIVE_CFG, JSON.stringify(c))
      return { ok: true, utilization: { limits: [{ kind: 'session', percent: 88, resets_at: inHours(3) }] } }
    })
    fs.rmSync(liveCacheFile, { force: true })
    await ext._test.pollLiveUsage()
    const wrong = usageLib.cachePathForKey(TEST_ROOT, 'uuid-switched-meanwhile')
    check('a reading out during a switch is dropped, not saved under the account switched to', reads === 4 && !fs.existsSync(wrong) && !fs.existsSync(liveCacheFile),
      'reads ' + reads + ', saved under the new account ' + fs.existsSync(wrong) + ', under the old ' + fs.existsSync(liveCacheFile))
    fs.writeFileSync(LIVE_CFG, cfgWas)
    fs.rmSync(wrong, { force: true })
  }
  usageLib.pauseUntil(TEST_ROOT, liveKey, 0)
  ext._test.clearUsagePauses()
  ext._test.setLiveUsageRun(null)
  fs.rmSync(liveCacheFile, { force: true })
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [] }, Date.now())
  store.setAutoContinue(TEST_ROOT, { mode: 'ask', pick: 'room', order: [] })
  ext._test.setHandoffRun(null)
  fs.rmSync(LPROJ, { recursive: true, force: true })
  fs.rmSync(LREC, { force: true })
  ext._test.refreshContext()

  console.log('\n-- 1.5.4: the activity log --')
  const acts = () => actLib.list(TEST_ROOT, { limit: 500 }).entries
  const actSince = (t) => acts().filter((e) => e.at >= t - 1000)
  const actAfter = (t) => acts().filter((e) => e.at >= t)
  const lbl = (n) => store.displayOf(TEST_ROOT, n).label
  const logHome = profiles.activeProfile(TEST_ROOT)
  fs.mkdirSync(LPROJ, { recursive: true })
  fs.mkdirSync(SESSIONS, { recursive: true })
  ext._test.setHandoffRun(async (name, msg) => { sentNotices.push({ name, msg }); return { ok: true } })
  actLib.clear(TEST_ROOT)
  {
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'room', order: [], early: null })
    liveFigures(100); eveUsage(12, 20); liveSession('idle')
    let t0 = Date.now()
    writeChat(startOf().concat([stopRec('log-s1')]))
    ext._test.refreshContext()
    await ext._test.checkLimits()
    await waitFor(() => stateOf('log-s1') === 'sent', 60000)
    const es = actSince(t0)
    const stopE = es.find((e) => e.kind === 'stop')
    check('a chat stopped at a limit is logged once, with its chat, account, limit and reset time, and a way to open it',
      es.filter((e) => e.kind === 'stop').length === 1 && stopE.chat === 'Fix the tests' && stopE.limit === 'session' && typeof stopE.resetAt === 'number' && stopE.chatId === LSID && !stopE.asked && !stopE.lateMs, JSON.stringify(stopE))
    const swE = es.find((e) => e.kind === 'switch' && e.by === 'autocontinue')
    check('Auto-continue\'s switch says the chat, the limit, the reset, how much room the account had and the rule that chose it',
      !!swE && swE.from === logHome && swE.to === 'eve' && swE.chat === 'Fix the tests' && swE.limit === 'session' && typeof swE.resetAt === 'number' &&
      swE.toUsed === 20 && swE.pick === 'room' && !swE.asked && !swE.waited && swE.toLabel === lbl('eve'), JSON.stringify(swE))
    const coE = es.find((e) => e.kind === 'continue')
    check('and the notice to the chat: when, on which account, since when it was stopped; not chosen by the person',
      !!coE && coE.how === 'switched' && coE.accountLabel === lbl('eve') && typeof coE.stoppedAt === 'number' && !coE.asked && coE.outcome === 'sent', JSON.stringify(coE))
    autoLib.mark(TEST_ROOT, 'log-s1', { sentAt: Date.now() - 60e3 })
    addToChat([peerNotice(), { type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: 'tu-log1', name: 'Bash', input: {} }] } }])
    q.info.push(undefined)
    await ext._test.checkLimits()
    check('what the chat did with the notice is filled in on the same entry', actSince(t0).filter((e) => e.kind === 'continue').length === 1 &&
      actSince(t0).find((e) => e.kind === 'continue').outcome === 'continued')
    await ext._test.onPageMessage({ type: 'switch', name: logHome })
    const pg = actSince(t0).find((e) => e.kind === 'switch' && e.by === 'page')
    check('a switch on the page is logged as yours, from and to', !!pg && pg.from === 'eve' && pg.to === logHome && pg.fromLabel === lbl('eve'), JSON.stringify(pg))

    store.setAutoContinue(TEST_ROOT, { mode: 'ask' })
    t0 = Date.now()
    writeChat(startOf().concat([stopRec('log-a1')]))
    ext._test.refreshContext()
    q.info.push('Switch to ' + lbl('eve') + ' and Continue')
    await ext._test.checkLimits()
    await waitFor(() => stateOf('log-a1') === 'sent', 60000)
    const ea = actSince(t0)
    check('Ask mode: the stop says it asked', ea.find((e) => e.kind === 'stop').asked === true)
    check('Ask mode: pressing "Switch to X and Continue" is logged as the person\'s choice, not automatic',
      ea.find((e) => e.kind === 'switch' && e.by === 'autocontinue').asked === true && ea.find((e) => e.kind === 'continue').asked === true,
      JSON.stringify(ea.map((e) => [e.kind, e.by, e.asked])))
    await ext._test.onPageMessage({ type: 'switch', name: logHome })
    t0 = Date.now()
    writeChat(startOf().concat([stopRec('log-a2')]))
    ext._test.refreshContext()
    q.info.push(undefined)
    await ext._test.checkLimits()
    await tick()
    check('Ask mode, the question closed with no choice: "left stopped, you didn\'t pick"', actSince(t0).some((e) => e.kind === 'waitend' && e.how === 'declined' && e.chatId === LSID))

    store.setAutoContinue(TEST_ROOT, { mode: 'wait' })
    t0 = Date.now()
    writeChat(startOf().concat([stopRec('log-w1', Date.now() + 3 * 3600e3)]))
    ext._test.refreshContext()
    q.info.push(undefined)
    await ext._test.checkLimits()
    const wE = actSince(t0).find((e) => e.kind === 'wait')
    check('a wait is logged with the chat, account and time, set by the Switcher', !!wE && wE.chat === 'Fix the tests' && typeof wE.resetAt === 'number' && !wE.asked && !wE.toLabel, JSON.stringify(wE))
    await ext._test.onPageMessage({ type: 'cancelContinue', id: 'log-w1' })
    check('cancelling it is logged', actSince(t0).some((e) => e.kind === 'waitend' && e.how === 'cancelled'))
    writeChat(startOf().concat([stopRec('log-w2', Date.now() + 3 * 3600e3)]))
    ext._test.refreshContext()
    q.info.push(undefined)
    await ext._test.checkLimits()
    autoLib.mark(TEST_ROOT, 'log-w2', { resetAt: Date.now() - 61e3 })
    store.setAutoContinue(TEST_ROOT, { mode: 'off' })
    await ext._test.checkLimits()
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'] })
    check('a wait that came due with auto-continue off is logged as not continued', actSince(t0).some((e) => e.kind === 'waitend' && e.how === 'off'))

    liveFigures(100)
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [{ kind: 'session', percent: 100, resets_at: inHours(0.5) }, { kind: 'weekly_all', percent: 10, resets_at: inHours(100) }] }, Date.now())
    t0 = Date.now()
    writeChat(startOf().concat([stopRec('log-n', Date.now() + 3 * 3600e3)]))
    ext._test.refreshContext()
    q.info.push(undefined)
    await ext._test.checkLimits()
    check('no room anywhere: the wait names the account that gets room first', actSince(t0).some((e) => e.kind === 'wait' && e.toLabel === lbl('eve')))
    autoLib.mark(TEST_ROOT, 'log-n', { resetAt: Date.now() - 61e3 })
    usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [{ kind: 'session', percent: 100, resets_at: new Date(Date.now() - 61e3).toISOString() }, { kind: 'weekly_all', percent: 10, resets_at: inHours(100) }] }, Date.now())
    await ext._test.checkLimits()
    await waitFor(() => stateOf('log-n') === 'sent', 60000)
    const wsw = actSince(t0).find((e) => e.kind === 'switch' && e.by === 'autocontinue')
    check('and the switch that follows says it waited, and that your list chose', !!wsw && wsw.waited === true && wsw.pick === 'order' && wsw.to === 'eve', JSON.stringify(wsw))
    await ext._test.onPageMessage({ type: 'switch', name: logHome })

    store.setAutoContinue(TEST_ROOT, { mode: 'wait' })
    t0 = Date.now()
    writeChat(startOf().concat([stopRec('log-m', Date.now() + 3 * 3600e3)]))
    ext._test.refreshContext()
    q.info.push(undefined)
    await ext._test.checkLimits()
    autoLib.mark(TEST_ROOT, 'log-m', { resetAt: Date.now() - 61e3 })
    addToChat([{ type: 'user', timestamp: new Date().toISOString(), permissionMode: 'auto', message: { role: 'user', content: 'carry on' } }])
    await ext._test.checkLimits()
    check('a chat that carried on by itself is logged as such', actSince(t0).some((e) => e.kind === 'waitend' && e.how === 'moved'))

    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'], early: 80 })
    liveUsage(85, 20); eveUsage(10, 20); freshEarly()
    t0 = Date.now()
    ext._test.earlySwitchCheck()
    await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
    const eE = actSince(t0).find((e) => e.kind === 'switch' && e.by === 'early')
    check('an early switch says the account\'s use, the share the person set, and the target\'s room; nobody asked',
      !!eE && eE.limit === 'session' && eE.fromUsed === 85 && eE.threshold === 80 && eE.toUsed === 10 && !eE.asked && eE.from === logHome, JSON.stringify(eE))
    await ext._test.onPageMessage({ type: 'switch', name: logHome })
    const wShare = store.getAutoContinue(TEST_ROOT).weekly
    liveUsage(20, Math.min(100, wShare + 1)); eveUsage(10, 20); freshEarly()
    t0 = Date.now()
    ext._test.earlySwitchCheck()
    await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
    const eW = actSince(t0).find((e) => e.kind === 'switch' && e.by === 'early')
    check('an early switch at the weekly share records that share as well (S32)', wShare < 100 && !!eW && eW.limit === 'weekly' &&
      eW.fromUsed === wShare + 1 && eW.threshold === wShare, wShare + ' ' + JSON.stringify(eW))
    await ext._test.onPageMessage({ type: 'switch', name: logHome })
    liveUsage(85, 20)
    store.setAutoContinue(TEST_ROOT, { mode: 'ask' })
    liveUsage(86, 20); freshEarly()
    t0 = Date.now()
    q.info.push('Switch Now', 'Switch Back')
    ext._test.earlySwitchCheck()
    await waitFor(() => actSince(t0).some((e) => e.by === 'switchback'), 60000)
    const e2 = actSince(t0).find((e) => e.kind === 'switch' && e.by === 'early')
    check('Ask mode: pressing Switch Now is logged as the person\'s choice, not automatic', !!e2 && e2.asked === true, JSON.stringify(e2))
    check('and Switch Back is logged as the person\'s own switch back', actSince(t0).some((e) => e.kind === 'switch' && e.by === 'switchback' && e.to === logHome))
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'], early: null })

    t0 = Date.now()
    await require('../lib/switch.js').switchAccount(TEST_ROOT, 'eve', {})
    const hb = actSince(t0).find((e) => e.kind === 'switch' && e.by === 'hub')
    check('a switch by another program (Awaydesk) is logged with from and to', !!hb && hb.from === logHome && hb.to === 'eve' && hb.toLabel === lbl('eve'), JSON.stringify(hb))
    await ext._test.onPageMessage({ type: 'switch', name: logHome })
    t0 = Date.now()
    profiles.apply(TEST_ROOT, 'eve')
    ext._test.refreshContext()
    ext._test.refreshContext()
    check('a change from outside is noticed and logged once, as noticed and not done by the Switcher',
      actSince(t0).filter((e) => e.kind === 'switch' && e.by === 'seen' && e.to === 'eve').length === 1)
    await ext._test.onPageMessage({ type: 'switch', name: logHome })

    {
      const cfgFile = profiles.paths().claudeJson
      const lineWho = () => ((JSON.parse(fs.readFileSync(cfgFile, 'utf8')).oauthAccount) || {}).accountUuid || null
      const homeWho = profiles.savedWho(TEST_ROOT, logHome).accountUuid
      const eveId = profiles.identityOf(profiles.readPayload(TEST_ROOT, 'eve')).oauthAccount
      const pinnedChatStarts = () => {
        const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
        cfg.oauthAccount = Object.assign({}, eveId, { profileFetchedAt: Date.now() })
        fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2))
      }
      const settled = () => setLiveChangedAt(Date.now() - 60e3)
      settled()
      const liveRtBefore = (credstore.read(null).claudeAiOauth || {}).refreshToken
      pinnedChatStarts()
      t0 = Date.now()
      ext._test.refreshContext()
      ext._test.refreshContext()
      check('a pinned chat writes its account into ~/.claude.json: the active account is still the live login\'s',
        lineWho() === eveId.accountUuid && profiles.activeProfile(TEST_ROOT) === logHome, String(profiles.activeProfile(TEST_ROOT)))
      check('and no switch is seen from that line alone', actAfter(t0).filter((e) => e.kind === 'switch' && e.by === 'seen').length === 0,
        JSON.stringify(actAfter(t0).filter((e) => e.kind === 'switch')))
      await ext._test.loginChangeTick()
      check('the line is put back to the live account\'s own', lineWho() === homeWho && homeWho !== eveId.accountUuid, String(lineWho()))
      pinnedChatStarts()
      await ext._test.onPageMessage({ type: 'switch', name: 'eve' })
      await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
      const homeSaved = (profiles.readPayload(TEST_ROOT, logHome).credentials.claudeAiOauth || {}).refreshToken
      check('a switch while the line names the other account works, and the leaving login is kept as its own',
        profiles.activeProfile(TEST_ROOT) === 'eve' && lineWho() === eveId.accountUuid && homeSaved === liveRtBefore,
        JSON.stringify([profiles.activeProfile(TEST_ROOT), homeSaved === liveRtBefore]))
      await ext._test.onPageMessage({ type: 'switch', name: logHome })
      await waitFor(() => profiles.activeProfile(TEST_ROOT) === logHome, 60000)

      const credsWas = credstore.read(null)
      const cfgWas = fs.readFileSync(cfgFile, 'utf8')
      ext._test.refreshContext()
      t0 = Date.now()
      const fresh = JSON.parse(JSON.stringify(credsWas))
      fresh.claudeAiOauth.refreshToken = 'RT-FRESH-SIGNIN'
      fresh.claudeAiOauth.accessToken = 'AT-FRESH-SIGNIN'
      fresh.claudeAiOauth.refreshTokenExpiresAt = Date.now() + 30 * 86400e3 + 12345
      writeLive(fresh)
      pinnedChatStarts()
      ext._test.refreshContext()
      check('a real sign-in to a login no account holds is still seen, as before',
        profiles.activeProfile(TEST_ROOT) === 'eve' && actAfter(t0).filter((e) => e.kind === 'switch' && e.by === 'seen' && e.to === 'eve').length === 1,
        JSON.stringify(actAfter(t0).filter((e) => e.kind === 'switch')))
      t0 = Date.now()
      const cfgNow = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
      cfgNow.oauthAccount = profiles.identityOf(profiles.readPayload(TEST_ROOT, logHome)).oauthAccount
      fs.writeFileSync(cfgFile, JSON.stringify(cfgNow, null, 2))
      ext._test.refreshContext()
      ext._test.refreshContext()
      check('a pinned chat\'s line over a login no account holds is not seen as a switch either',
        actAfter(t0).filter((e) => e.kind === 'switch' && e.by === 'seen' && e.to === logHome).length === 0, JSON.stringify(actAfter(t0).filter((e) => e.kind === 'switch')))
      pinnedChatStarts()
      settled()
      check('and its line is never put back', profiles.putBackIdentity(TEST_ROOT) === null && lineWho() === eveId.accountUuid)
      writeLive(credsWas)
      fs.writeFileSync(cfgFile, cfgWas)
      ext._test.refreshContext()
    }

    t0 = Date.now()
    const phoneRec = (text, secs) => ({ type: 'user', isMeta: true, uuid: 'ph-' + secs, timestamp: ago(secs), origin: { kind: 'peer', name: 'Awaydesk',
      body: text + '\n\n(Typed by the user on their phone and sent through Awaydesk, their own app on this PC.)' }, message: { content: 'Another Claude session sent a message' } })
    writeChat(startOf())
    addToChat([phoneRec('Did the tests pass after your last change?', 120)])
    ext._test.resetPhoneScan(); ext._test.refreshContext()
    ext._test.resetPhoneScan(); ext._test.refreshContext()
    let ph = actSince(t0 - 3 * 60e3).filter((e) => e.kind === 'phone')
    check('a message from the phone is logged once, with the chat and its first words', ph.length === 1 && ph[0].count === 1 && ph[0].chat === 'Fix the tests' &&
      ph[0].preview === 'Did the tests pass after your last change?' && ph[0].chatId === LSID, JSON.stringify(ph))
    addToChat([phoneRec('Looks good', 60)])
    ext._test.refreshContext()
    ph = actSince(t0 - 3 * 60e3).filter((e) => e.kind === 'phone')
    check('the next one to that chat joins it: two messages, the first one\'s words', ph.length === 1 && ph[0].count === 2 && ph[0].preview.startsWith('Did the tests'), JSON.stringify(ph))
    addToChat([{ type: 'user', isMeta: true, uuid: 'ph-sw', timestamp: ago(30), origin: { kind: 'peer', name: 'Switcher for Claude Code', body: autoLib.noticeFor({ kind: 'session' }, 'reset') }, message: { content: 'x' } }])
    ext._test.refreshContext()
    check('the Switcher\'s own notice to the chat is not counted as the phone', actSince(t0 - 3 * 60e3).filter((e) => e.kind === 'phone')[0].count === 2)

    const execMark = executed.length
    await ext._test.onPageMessage({ type: 'openChat', id: LSID })
    check('Open chat on an entry opens that chat in the editor', executed.slice(execMark).some((x) => x.id === 'claude-vscode.primaryEditor.open' && x.args[0] === LSID))
    await ext._test.onPageMessage({ type: 'openChat', id: '../../x y' })
    check('and an id that is not a chat id opens nothing', executed.slice(execMark).length === 1)
    const failMark = messages.length
    const exWas = vscode.commands.executeCommand
    vscode.commands.executeCommand = async () => { throw new Error('no such chat') }
    await ext._test.onPageMessage({ type: 'openChat', id: LSID })
    await tick()
    vscode.commands.executeCommand = exWas
    check('a chat that can\'t be opened is said plainly', messages.slice(failMark).some((m) => m.startsWith('WARN: Couldn\'t open that chat')))

    const pgst = ext._test.pageState()
    check('the page state carries how many entries are unseen', typeof pgst.logUnseen === 'number' && pgst.logUnseen > 0, String(pgst.logUnseen))
    const logPanel = panels[panels.length - 1]
    const postedBefore = logPanel.webview.posted.length
    await logPanel.webview.handler({ type: 'logOpen' })
    const sentLog = logPanel.webview.posted.slice(postedBefore).find((m) => m.type === 'log')
    check('opening the log sends the entries, newest first, and marks them looked at', !!sentLog && sentLog.entries.length > 5 && sentLog.entries[0].at >= sentLog.entries[1].at &&
      ext._test.pageState().logUnseen === 0 && !sentLog.entries.some((e) => 'k' in e || 'c' in e))
    await logPanel.webview.handler({ type: 'logMore', before: sentLog.entries[sentLog.entries.length - 1].id })
    check('and logMore sends the next older ones', logPanel.webview.posted.slice(postedBefore).some((m) => m.type === 'log' && m.older === true))
    check('no token, key, email address or path is in the log file after all of it',
      !/RT-|AT-|accessToken|refreshToken|sk-ant|@example\.com|[A-Za-z]:\\\\/.test(fs.readFileSync(actLib.filePath(TEST_ROOT), 'utf8')))

    vscode.window.state = { focused: true }
    actLib.clear(TEST_ROOT)
    t0 = Date.now()
    actLib.record(TEST_ROOT, { kind: 'keepalive', accountLabel: 'x', ok: true, at: t0 - 2 * 3600e3 }, { key: 'away-ka' })
    actLib.record(TEST_ROOT, { kind: 'roomagain', accountLabel: 'x', at: t0 - 2 * 3600e3 }, { key: 'away-ra' })
    actLib.record(TEST_ROOT, { kind: 'stop', chat: 'Away chat', accountLabel: 'x', limit: 'session', at: t0 - 2 * 3600e3 }, { key: 'away-st' })
    fs.writeFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), JSON.stringify({ lastFocused: t0 - 3 * 3600e3, told: null }))
    const awayMark = messages.length
    ext._test.awayTick()
    await tick()
    const aw = messages.slice(awayMark).filter((m) => m.includes('While you were away'))
    check('coming back after 3 hours: one notice with the summary, in the editor when no page is on screen',
      aw.length === 1 && /^INFO: While you were away \(3 h\): 1 chat stopped at limits: “Away chat”/.test(aw[0]), aw.join(' | '))
    check('small things (keep alive, room again) are left out of it', !/Keep alive|room again/.test(aw[0] || ''))
    check('and it offers the full log', infoButtons.some((b) => b.m.startsWith('While you were away') && b.b.includes('See the full log') && b.b.includes('Dismiss')))
    ext._test.awayTick()
    await tick()
    check('a second window coming back, or the next minute, says nothing more: once for the whole PC', messages.slice(awayMark).filter((m) => m.includes('While you were away')).length === 1)
    ext._test.setNoticesInPage(true)
    fs.writeFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), JSON.stringify({ lastFocused: Date.now() - 3 * 3600e3, told: null }))
    const pm = logPanel.webview.posted.length
    ext._test.awayTick()
    await tick()
    const awayMsg = logPanel.webview.posted.slice(pm).find((m) => m.type === 'away')
    ext._test.setNoticesInPage(false)
    check('with a page on screen, it goes to the page: entries since the absence, small things left out',
      !!awayMsg && awayMsg.away.entries.some((e) => e.kind === 'stop') && !awayMsg.away.entries.some((e) => e.kind === 'keepalive' || e.kind === 'roomagain') &&
      typeof awayMsg.away.from === 'number', JSON.stringify(awayMsg && awayMsg.away.entries.length))

    const postedAll = () => panels.reduce((n, p) => n + p.webview.posted.length, 0)
    const postedSince = (n) => panels.flatMap((p) => p.webview.posted).slice(n)

    store.setAutoContinue(TEST_ROOT, { mode: 'wait' })
    liveFigures(100); liveSession('idle')
    const homeWas = profiles.activeProfile(TEST_ROOT)
    t0 = Date.now()
    writeChat(startOf().concat([stopRec('log-pw')]))
    autoLib.claim(TEST_ROOT, { id: 'log-pw', chat: LSID, file: LCHAT, name: 'fake-limits-1', title: 'Fix the tests', account: 'eve', kind: 'session',
      resetAt: Date.now() - 120e3, pinned: true, stoppedAt: Date.now() - 300e3, old: false, stillRunning: false, permissionMode: null, state: 'waiting' })
    ext._test.refreshContext()
    await ext._test.checkLimits()
    await waitFor(() => stateOf('log-pw') === 'sent', 60000)
    const pw = actSince(t0).find((e) => e.kind === 'continue' && e.how === 'reset')
    check('a chat pinned to another account that waited for that account\'s reset names its own account, not the one in use',
      !!pw && homeWas !== 'eve' && pw.accountLabel === lbl('eve') && profiles.activeProfile(TEST_ROOT) === homeWas, JSON.stringify(pw))

    t0 = Date.now()
    writeChat(startOf())
    addToChat([phoneRec('Is it done?', 130)])
    ext._test.resetPhoneScan(); ext._test.refreshContext()
    const phones = () => acts().filter((e) => e.kind === 'phone').length
    const had = phones()
    await ext._test.onPageMessage({ type: 'logClear' })
    require('../lib/fsx.js').sleepSync(30)
    addToChat([{ type: 'assistant', timestamp: ago(1), message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 }, content: [{ type: 'text', text: 'ok' }] } }])
    ext._test.refreshContext()
    check('after Clear the log, a phone message still in the chat file is not written back when the chat goes on', had === 1 && phones() === 0, had + ' then ' + phones())

    vscode.window.state = { focused: true }
    actLib.record(TEST_ROOT, { kind: 'stop', chat: 'Fix', accountLabel: 'x', limit: 'session', at: Date.now() - 2 * 3600e3 }, { key: 'wire-away-1' })
    fs.writeFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), JSON.stringify({ lastFocused: Date.now() - 3 * 3600e3, told: null }))
    let mk = postedAll()
    q.info.push('See the full log')
    ext._test.awayTick()
    await tick(); await tick()
    const opened = postedSince(mk).filter((m) => m.type === 'away')
    check('the page opened from the notice is told to go straight to the log screen (open: true) with the summary\'s entries',
      opened.length >= 1 && opened.every((m) => m.open === true) && opened[0].away.entries.some((e) => e.kind === 'stop'), JSON.stringify(opened.map((m) => [m.type, m.open])))
    mk = postedAll()
    fs.writeFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), JSON.stringify({ lastFocused: Date.now() - 3 * 3600e3, told: null }))
    ext._test.setNoticesInPage(true)
    ext._test.awayTick()
    await tick()
    ext._test.setNoticesInPage(false)
    const onPage = postedSince(mk).filter((m) => m.type === 'away')
    check('with the page already on screen, the summary still goes to it as a card (no open flag)', onPage.length >= 1 && onPage.every((m) => !m.open))

    const stampOf = () => JSON.parse(fs.readFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), 'utf8'))
    const longAgo = Date.now() - 3 * 3600e3
    fs.writeFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), JSON.stringify({ lastFocused: longAgo, told: null }))
    vscode.window.state = { focused: true, active: false }
    let am = messages.length
    ext._test.awayTick()
    await tick()
    check('a window in front but not active (the PC locked) does not count as someone there: no summary, the stamp is not refreshed',
      stampOf().lastFocused === longAgo && !messages.slice(am).some((m) => m.includes('While you were away')))
    vscode.window.state = { focused: true, active: true }
    q.info.push(undefined)
    ext._test.awayTick()
    await tick()
    check('and when the person is active again, the summary comes', messages.slice(am).some((m) => m.includes('While you were away')) && stampOf().lastFocused > longAgo)
    fs.writeFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), JSON.stringify({ lastFocused: longAgo, told: null }))
    vscode.window.state = { focused: true }
    ext._test.awayTick()
    check('an editor that does not say whether the person is active (no "active") is read by focus alone, as before', stampOf().lastFocused > longAgo)
    vscode.window.state = { focused: false, active: true }
    fs.writeFileSync(path.join(TEST_ROOT, actLib.AWAY_FILE), JSON.stringify({ lastFocused: longAgo, told: null }))
    ext._test.awayTick()
    check('a window not in front never counts', stampOf().lastFocused === longAgo)
    vscode.window.state = { focused: true }

    ext._test.setNoticesInPage(true)
    const lp = panels[panels.length - 1]
    await lp.webview.handler({ type: 'logOpen' })
    store.setAutoContinue(TEST_ROOT, { mode: 'wait' })
    mk = postedAll()
    writeChat(startOf().concat([stopRec('log-dot1', Date.now() + 3 * 3600e3)]))
    ext._test.refreshContext()
    q.info.push(undefined)
    await ext._test.checkLimits()
    check('an entry that arrives while the log screen is open is shown there and is not counted for the dot',
      postedSince(mk).some((m) => m.type === 'log') && ext._test.pageState().logUnseen === 0, 'unseen ' + ext._test.pageState().logUnseen)
    await lp.webview.handler({ type: 'logClose' })
    mk = postedAll()
    await ext._test.onPageMessage({ type: 'cancelContinue', id: 'log-dot1' })
    check('once the log screen is closed the page is not sent the log again with each entry, and the entry counts for the dot',
      !postedSince(mk).some((m) => m.type === 'log') && ext._test.pageState().logUnseen === 1, 'unseen ' + ext._test.pageState().logUnseen)
    ext._test.setNoticesInPage(false)

    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'], early: 80 })
    liveUsage(10, 97); eveUsage(5, 30); freshEarly()
    t0 = Date.now()
    ext._test.earlySwitchCheck()
    await waitFor(() => profiles.activeProfile(TEST_ROOT) === 'eve', 60000)
    const we = actSince(t0).find((e) => e.kind === 'switch' && e.by === 'early')
    check('an early switch for the weekly limit gives the new account\'s weekly figure (not its 5-hour one)', !!we && we.limit === 'weekly' && we.toUsed === 30, JSON.stringify(we))
    await ext._test.onPageMessage({ type: 'switch', name: homeWas })
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'], early: null })

    {
      const cp = require('child_process')
      const locksLib = require('../lib/locks.js')
      const fsx = require('../lib/fsx.js')
      const sw = require('../lib/switch.js')
      const kid = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], { stdio: 'ignore' })
      const lf = locksLib.lockPath(TEST_ROOT, 'activity')
      fs.mkdirSync(path.dirname(lf), { recursive: true })
      fs.writeFileSync(lf, JSON.stringify({ pid: kid.pid, token: 'x', at: Date.now() }))
      fs.rmSync(lf, { force: true })
      const tb = Date.now()
      await sw.switchAccount(TEST_ROOT, 'eve', {})
      const base = Date.now() - tb
      await sw.switchAccount(TEST_ROOT, homeWas, {})
      fs.writeFileSync(lf, JSON.stringify({ pid: kid.pid, token: 'x', at: Date.now() }))
      let liveWhenLogged = null
      const realRecord = actLib.record
      actLib.record = (...a) => { liveWhenLogged = (store.getLiveLog(TEST_ROOT).slice(-1)[0] || {}).name; return realRecord(...a) }
      fsx.sleepSync(5)
      t0 = Date.now()
      const t1 = Date.now()
      const res = await sw.switchAccount(TEST_ROOT, 'eve', {})
      const took = Date.now() - t1
      actLib.record = realRecord
      check('with the log\'s lock held by another program, a switch still completes quickly (the log waits well under a second)', res.switched === true && took < base + 900, took + ' ms against ' + base + ' ms with the lock free')
      check('the switch\'s entry is written after the registry has recorded the switch', liveWhenLogged === 'eve', String(liveWhenLogged))
      check('the entry waits in memory while the lock is busy', !acts().some((e) => e.at >= t1 && e.kind === 'switch' && e.by === 'hub'))
      fs.rmSync(lf, { force: true })
      kid.kill()
      fsx.sleepSync(2100)
      check('and is written when the lock is free: the log\'s next write or the timer (flush) puts it in', actLib.flush(TEST_ROOT) === true && acts().some((e) => e.at >= t1 && e.kind === 'switch' && e.by === 'hub' && e.to === 'eve'))
      await ext._test.onPageMessage({ type: 'switch', name: homeWas })
    }

    vscode.window.state = undefined
    store.setAutoContinue(TEST_ROOT, { mode: 'switch', pick: 'order', order: ['eve'], early: null })
    ext._test.setHandoffRun(null)
    fs.rmSync(LPROJ, { recursive: true, force: true })
    fs.rmSync(LREC, { force: true })
  }

  console.log('\n-- keep alive --')
  check('off for every account at first', ext._test.pageState().accounts.every((a) => a.keepAlive && a.keepAlive.on === false && a.keepAlive.paused === null))
  await ext._test.onPageMessage({ type: 'keepAlive', name: 'eve', on: true })
  check('the menu turns it on for one account', store.getKeepAlive(TEST_ROOT, 'eve') &&
    ext._test.pageState().accounts.find((a) => a.name === 'eve').keepAlive.on === true)
  const kept = []
  ext._test.setKickoffRun(async (dir) => { kept.push(dir); return { ok: true } })
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 64, resets_at: new Date(Date.now() - 60e3).toISOString() },
    { kind: 'weekly_all', percent: 30, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  await ext._test.keepAliveTick()
  check('when its 5-hour window has ended, it gets a "hi" to start the next one', kept.length === 1)
  await ext._test.keepAliveTick()
  check('only once, however often it checks', kept.length === 1)
  check('keep alive is logged once, with the account and that it worked', actLib.list(TEST_ROOT, { limit: 500 }).entries.filter((e) => e.kind === 'keepalive' && e.ok === true && e.accountLabel === 'eve').length === 1)
  autoLib.updateState(TEST_ROOT, (st) => { st.keepAlive.eve = 0 })
  await ext._test.keepAliveTick()
  check('no second "hi" on the same reading (readings paused), only after a newer one', kept.length === 1)
  autoLib.updateState(TEST_ROOT, (st) => { st.keepAlive.eve = 0; st.keepAlive['reading:eve'] = 0 })
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [
    { kind: 'session', percent: 3, resets_at: new Date(Date.now() + 4 * 3600e3).toISOString() },
    { kind: 'weekly_all', percent: 30, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString() },
  ] }, Date.now())
  await ext._test.keepAliveTick()
  check('never while a session is running', kept.length === 1)
  await ext._test.onPageMessage({ type: 'keepAlive', name: 'eve', on: false })
  check('and it turns off again', !store.getKeepAlive(TEST_ROOT, 'eve'))
  usageLib.writeCacheForKey(TEST_ROOT, 'uuid-eve', { limits: [] }, Date.now())
  ext._test.setKickoffRun(null)
  profiles.remove(TEST_ROOT, 'eve')
  q.warn.push(undefined)
  await ext._test.onPageMessage({ type: 'forget', name: 'late' })
  check('Forget asks first (dismissed: nothing forgotten)', profiles.exists(TEST_ROOT, 'late'))
  q.warn.push('Forget'); q.info.push(undefined)
  await ext._test.onPageMessage({ type: 'forget', name: 'late' })
  check('and forgets once confirmed', !profiles.exists(TEST_ROOT, 'late'))
  await ext._test.onPageMessage({ type: 'status' })
  check('Show status writes the report', messages.some((m) => m.includes('=== Claude accounts ===')))

  console.log('\n-- the Accounts page: the sidebar version --')
  const view = { visible: true, webview: mockWebview(), onDidChangeVisibility: () => ({ dispose() {} }), onDidDispose: () => ({ dispose() {} }) }
  viewProvider.provider.resolveWebviewView(view)
  check('the sidebar gets the same page in its compact layout', view.webview.html.includes('layout-sidebar') &&
    /default-src 'none'/.test(view.webview.html))
  await view.webview.handler({ type: 'ready' })
  check('and its own copy of the state', view.webview.posted.some((m) => m.type === 'state'))
  const tabPostsBefore = panel.webview.posted.length
  ext._test.refreshAll()
  check('both versions update together', view.webview.posted.length > 1 && panel.webview.posted.length > tabPostsBefore)
  await view.webview.handler({ type: 'openTab' })
  check('"Open as a tab" from the sidebar reveals the tab', panel.revealed > 0)
  settings.claudeswitcher.accountsView = 'sidebar'
  executed.length = 0
  await registered['claudeswitcher.openAccounts']()
  check('with the setting on "sidebar", Open Accounts shows the sidebar', executed.some((e) => e.id === 'workbench.view.extension.claudeAccounts'))
  settings.claudeswitcher.accountsView = 'tab'
  panel.dispose()
  await registered['claudeswitcher.openAccounts']()
  check('a closed tab is recreated on the next open', panels.length === 3 && panels[2].visible)
  fs.mkdirSync(path.join(FAKE_APPROOT, 'out', 'media'), { recursive: true })
  fs.writeFileSync(path.join(FAKE_APPROOT, 'out', 'media', 'codicon.ttf'), 'fake font')
  panels[2].dispose()
  await registered['claudeswitcher.openAccounts']()
  check('VS Code\'s own codicon font is used when present, from its own folder',
    panels[3].webview.html.includes('@font-face') && panels[3].webview.html.includes('codicon.ttf') &&
    panels[3].options.localResourceRoots.some((r) => r.fsPath.endsWith(path.join('out', 'media'))))
  panels[3].dispose()

  {
    ext._test.setAsker(null)
    view.visible = false
    const asking = ext._test.uiAsk({ kind: 'confirm', title: 'Forget X?', buttons: ['Forget'] })
    await tick()
    panels[panels.length - 1].dispose()
    const v = await Promise.race([asking, new Promise((r) => setTimeout(() => r('still waiting'), 300))])
    check('closing the tab with the sidebar only hidden is Cancel (the question doesn\'t wait unseen)', v === undefined, String(v))
    view.visible = true
    ext._test.uiAsk({ kind: 'confirm', title: 'Keep me', buttons: ['Yes'] })
    await tick()
    panels[panels.length - 1].dispose()
    const kept = ext._test.openAsks().find((a) => a.spec.title === 'Keep me')
    check('with the sidebar showing, the question stays there', !!kept)
    if (kept) await view.webview.handler({ type: 'answer', id: kept.id, cancel: true })
    ext._test.setNoticesInPage(true)
    const noting = ext._test.notify('warn', 'Sign in again soon', 'Sign in again', 'Not now')
    const before = view.webview.posted.length
    await view.webview.handler({ type: 'ready' })
    const again = view.webview.posted.slice(before).find((m) => m.type === 'note' && m.text === 'Sign in again soon')
    check('a notice with buttons still open is posted again when the page is drawn afresh', !!again && again.buttons.join() === 'Sign in again,Not now')
    if (again) await view.webview.handler({ type: 'note', id: again.id, label: 'Not now' })
    check('and answering it there answers it', (await noting) === 'Not now')
    ext._test.setNoticesInPage(false)
    ext._test.setAsker(queueAsker)
    ext._test.forgetPageAnswers()
    const pr = ext._test.pageState().pinReady
    const want = profiles.list(TEST_ROOT).map((p) => p.name).filter((n) => ext._test.pinningWorks(n)).sort()
    check('the page is told which accounts can take a pinned chat now, whatever auto-continue is set to', Array.isArray(pr) && JSON.stringify([...pr].sort()) === JSON.stringify(want), JSON.stringify(pr))
  }

  check('the Accounts tab is registered to come back after a reload', panelSerializer && panelSerializer.id === 'claudeswitcher.accounts')
  const restored = vscode.window.createWebviewPanel('claudeswitcher.accounts', 'Claude Accounts', -1, {})
  await panelSerializer.serializer.deserializeWebviewPanel(restored, undefined)
  check('a restored tab is filled in again, with its icon and the current state',
    restored.webview.html.includes('<html') && !!restored.iconPath && restored.webview.posted.some((m) => m.type === 'state'))
  const tabsBefore = panels.length
  await registered['claudeswitcher.openAccounts']()
  check('and Open Accounts then shows that tab rather than opening a second one', panels.length === tabsBefore && restored.revealed > 0)
  const extra = vscode.window.createWebviewPanel('claudeswitcher.accounts', 'Claude Accounts', -1, {})
  await panelSerializer.serializer.deserializeWebviewPanel(extra, undefined)
  check('a second restored copy is closed: one Accounts tab at a time', !extra.visible && restored.visible)
  restored.dispose()
  await registered['claudeswitcher.openAccounts']()
  check('once the restored tab is closed, Open Accounts makes a new one', panels.length === tabsBefore + 2 && panels.at(-1).visible)
  panels.at(-1).dispose()

  console.log('\n-- folder pins --')
  const PIN_FOLDER = path.join(TEST_ROOT, 'work-repo')
  const OTHER = path.join(TEST_ROOT, 'other-repo')
  fs.mkdirSync(PIN_FOLDER, { recursive: true })
  fs.mkdirSync(OTHER, { recursive: true })
  vscode.workspace.workspaceFolders = [{ uri: { fsPath: PIN_FOLDER } }]
  const activateFresh = (pkg) => {
    for (const id of Object.keys(registered)) delete registered[id]
    const c = { subscriptions: [], extension: pkg ? { packageJSON: pkg } : undefined }
    const barAt = bars.length
    ext.activate(c)
    return { c, accountBar: bars[barAt] }
  }
  const disposeAll = (c) => { for (const d of c.subscriptions) { try { d.dispose() } catch {  } } }

  const wrapperList = () => { try { return fs.readFileSync(chatPinsLib.wrapperFile(TEST_ROOT), 'utf8') } catch { return '' } }
  const pinnedFolderLine = (folder, name) => wrapperList().split('\n').some((l) => {
    const [kind, f, n] = l.split('\t')
    return kind === 'folder' && n === name && chatPinsLib.samePath(f, store.pinKey(folder))
  })

  store.setPin(TEST_ROOT, PIN_FOLDER, 'dana')
  await loginsLib.remove(TEST_ROOT, 'dana')
  const danaPass = path.join(TEST_ROOT, 'pinning', '.passes', 'dana.json')
  fs.rmSync(danaPass, { force: true })
  let msgAt = messages.length
  let run = activateFresh()
  check('a pin whose account has no pinning login but a working login: the pass is cached at the start, no warning',
    fs.existsSync(danaPass) && ext._test.pinningWorks('dana') &&
    !messages.slice(msgAt).some((m) => /no pinning login|needs signing in again/.test(m)), messages.slice(msgAt).join(' | '))
  disposeAll(run.c)
  const danaCreds = profiles.readPayload(TEST_ROOT, 'dana').credentials
  profiles.updateCredentials(TEST_ROOT, 'dana', { claudeAiOauth: { ...danaCreds.claudeAiOauth, accessToken: 'AT-D-OLD', expiresAt: Date.now() - 3600e3 } })
  fs.rmSync(danaPass, { force: true })
  q.warn.push(undefined)
  msgAt = messages.length
  run = activateFresh()
  for (let i = 0; i < 150 && pinnedFolderLine(PIN_FOLDER, 'dana'); i++) await tick()
  check('a pin whose account has no working login leaves the window on the global account',
    !ext._test.pageState().window.pinnedTo && !pinnedFolderLine(PIN_FOLDER, 'dana'), JSON.stringify(ext._test.pageState().window) + ' ' + wrapperList())
  check('the page says it needs a pinning login', ext._test.pageState().window.needsPinning === ext._test.pageState().accounts.find((a) => a.name === 'dana').label)
  check('and the window says the login needs signing in again (under pockets, not "add a pinning login")',
    messages.slice(msgAt).some((m) => m.includes('whose login needs signing in again')) &&
    !messages.slice(msgAt).some((m) => m.includes('which has no pinning login')), messages.slice(msgAt).join(' | '))
  profiles.updateCredentials(TEST_ROOT, 'dana', danaCreds)
  fs.rmSync(danaPass, { force: true })

  {
    const cj = path.join(FAKE_HOME, '.claude.json')
    const cjWas = fs.existsSync(cj) ? fs.readFileSync(cj, 'utf8') : null
    const idFile = (n) => path.join(store.configDir(TEST_ROOT, n), '.claude.json')
    const idsWas = {}
    for (const [n, org] of [['dana', 'org-d'], ['work', 'org-w']]) {
      idsWas[n] = fs.existsSync(idFile(n)) ? fs.readFileSync(idFile(n), 'utf8') : null
      const j = idsWas[n] ? JSON.parse(idsWas[n]) : {}
      j.oauthAccount = { ...(j.oauthAccount || {}), accountUuid: 'uuid-am-' + n, organizationUuid: org }
      fs.mkdirSync(path.dirname(idFile(n)), { recursive: true })
      fs.writeFileSync(idFile(n), JSON.stringify(j))
    }
    const base = cjWas ? JSON.parse(cjWas) : {}
    fs.writeFileSync(cj, JSON.stringify({ ...base, keepMe: 1 }, null, 2))
    const pairDW = 'login:uuid-am-dana:org-d>login:uuid-am-work:org-w'
    const pairWD = 'login:uuid-am-work:org-w>login:uuid-am-dana:org-d'
    const am = () => (JSON.parse(fs.readFileSync(cj, 'utf8')).approvedAccountMoves || {})
    settings.claudeswitcher = { ...(settings.claudeswitcher || {}) }
    delete settings.claudeswitcher.approveAccountMoves
    {
      const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
      const page = fs.readFileSync(path.join(__dirname, '..', 'media', 'accounts.js'), 'utf8')
      check('approved moves: on by default, in the settings list and on the page alike',
        pkg.contributes.configuration.properties['claudeswitcher.approveAccountMoves'].default === true && /approveMoves: true,/.test(page))
    }
    let r = await ext._test.approveMovesSync()
    check('approved moves: on by default, both directions are in ~/.claude.json, the rest kept, a copy made first',
      r && r.written && am()[pairDW] === true && am()[pairWD] === true && JSON.parse(fs.readFileSync(cj, 'utf8')).keepMe === 1 &&
      fs.readdirSync(path.join(TEST_ROOT, 'backups')).some((f) => f.startsWith('claude.json.before-approve-moves-')), JSON.stringify(r))
    msgAt = messages.length
    ext._test.tellUnapprovedMoves(['dana'], 'work')
    check('approved moves: no word about a move Claude Code will not ask about', messages.length === msgAt)
    settings.claudeswitcher.approveAccountMoves = false
    r = await ext._test.approveMovesSync()
    check('approved moves: turned off, the pairs it added go', r && r.written && !(pairDW in am()) && !(pairWD in am()))
    r = await ext._test.approveMovesSync()
    check('approved moves: turned off, nothing is written again', r && !r.written && !(pairDW in am()))
    check('approved moves: no offer to turn it back on', !('offerApproveMoves' in ext._test) && !('offerApproveMovesAtStart' in ext._test))
    msgAt = messages.length
    ext._test.tellUnapprovedMoves(['dana', 'dana'], 'work')
    {
      const told = messages.slice(msgAt).filter((m) => /^(INFO|WARN|ERROR): /.test(m))
      check('approved moves: a move Claude Code will stop is told once, in the VS Code panel\'s words, with Allow without asking',
        told.length === 1 && /^INFO: A chat moved to "[^"]+"\. Claude Code may stop it there \("Nothing was sent" in the VS Code panel\)\. Allow without asking lets chats move between your accounts\.$/.test(told[0]) &&
        JSON.stringify(infoButtons.at(-1).b) === '["Allow without asking"]', told.join(' | '))
    }

    if (cjWas === null) fs.rmSync(cj, { force: true }); else fs.writeFileSync(cj, cjWas)
    for (const n of Object.keys(idsWas)) { if (idsWas[n] === null) fs.rmSync(idFile(n), { force: true }); else fs.writeFileSync(idFile(n), idsWas[n]) }
    delete settings.claudeswitcher.approveAccountMoves
  }

  {
    ext._test.setPockets({ supported: () => true, list: () => [
      { id: '4000000001', sessionId: 'chat-term', terminal: true, startedOn: 'dana', account: 'work' },
      { id: '4000000002', sessionId: 'chat-wrap', terminal: false, startedOn: 'dana', account: 'dana' }] })
    ext._test.terminalsOnReset()
    const L = { accounts: { dana: ['fast'], work: ['slow'] }, chats: { 'chat-own': ['mine'] }, folders: { [OTHER]: ['folder'] } }
    const proj = require('../lib/context.js').projectKey(OTHER)
    check('a terminal chat takes the labels of the account it was opened on, not those of the account it runs on now',
      JSON.stringify(ext._test.chatLabelsOf({ id: 'chat-term', project: proj }, L)) === '["fast"]')
    check('a chat with labels of its own keeps them, and a chat not in a terminal keeps the labels of its folder',
      JSON.stringify(ext._test.chatLabelsOf({ id: 'chat-own', project: proj }, L)) === '["mine"]' &&
      JSON.stringify(ext._test.chatLabelsOf({ id: 'chat-wrap', project: proj }, L)) === '["folder"]')
    L.accounts.dana = []
    ext._test.terminalsOnReset()
    check('a terminal chat whose account has no labels keeps the labels of its folder',
      JSON.stringify(ext._test.chatLabelsOf({ id: 'chat-term', project: proj }, L)) === '["folder"]')
    ext._test.setPockets(null)
    ext._test.terminalsOnReset()
  }
  check('the window\'s own environment is never changed by a pin', !process.env.CLAUDE_CONFIG_DIR)
  check('the page no longer knows about pin keys', !JSON.stringify(ext._test.pageState()).includes('pinKey') &&
    !('needsKey' in ext._test.pageState().window))
  disposeAll(run.c)

  terminals.length = 0
  signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D5', days: 35.5 })
  q.warn.push({ value: 'Done' })
  await ext._test.onPageMessage({ type: 'addPinning', name: 'dana' })
  await tick()
  check('a pinning login is added without a terminal', terminals.length === 0 && loginsLib.hasLogin(TEST_ROOT, 'dana'))

  {
    const inUseHere = (n) => loginsLib.listInUse(TEST_ROOT, n).some((u) => u.pid === process.ppid)
    ext._test.setPockets({ supported: () => false })
    terminals.length = 0
    const r1 = await ext._test.openTerminalAs('dana')
    const t1 = terminals[0]
    const env1 = (t1 && t1.opts.env) || {}
    check('open in a terminal, with a pinning login: claude starts on it, as a pinned chat does',
      r1 === 'pinning' && terminals.length === 1 && env1.CLAUDE_SECURESTORAGE_CONFIG_DIR === loginsLib.dirFor(TEST_ROOT, 'dana') &&
      env1.CLAUDE_CONFIG_DIR === null && env1.CLAUDE_CODE_OAUTH_TOKEN === null && env1.CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR === null &&
      t1.opts.shellPath === 'C:\\fake\\claude.exe', JSON.stringify(t1 && t1.opts))
    await tick()
    check('while it runs, it counts as a chat on that pinning login', inUseHere('dana'))
    closeTerminal(t1)
    check('and no longer once the terminal is closed', !inUseHere('dana'))

    const other = profiles.list(TEST_ROOT).map((p) => p.name || p).find((n) => n !== 'dana' && !loginsLib.hasLogin(TEST_ROOT, n))
    const realActive = profiles.activeProfile
    profiles.activeProfile = () => other
    terminals.length = 0
    let r2
    try { r2 = await ext._test.openTerminalAs(other) } finally { profiles.activeProfile = realActive }
    const env2 = (terminals[0] && terminals[0].opts.env) || {}
    check('the active account without a pinning login: claude on the live login, no login variable set',
      !!other && r2 === 'active' && terminals.length === 1 && env2.CLAUDE_SECURESTORAGE_CONFIG_DIR === null && env2.CLAUDE_CONFIG_DIR === null, String(other) + ' ' + r2)
    await tick()
    check('and it is not marked as using a pinning login', !inUseHere(other))

    terminals.length = 0
    const infoL = infoButtons.length
    const r3 = await ext._test.openTerminalAs(other)
    check('an account with no pinning login that isn\'t active: no terminal, and it says why with a way forward',
      r3 === 'none' && terminals.length === 0 && infoButtons.slice(infoL).some((x) => /has no pinning login, so a terminal can't run as it/.test(x.m) &&
        x.b.includes('Add Account for Pinning')), JSON.stringify(infoButtons.slice(infoL)))
    ext._test.setPockets(null)

    {
      const pocketsT = path.join(TEST_ROOT, 'pinning', '.pockets')
      const made = []
      const fakeP = {
        refuse: null,
        supported: () => true,
        create: async (r, id, account) => {
          made.push({ id, account })
          if (fakeP.refuse === 'not-ready') return null
          fs.mkdirSync(path.join(r, 'pinning', '.pockets', id), { recursive: true })
          if (fakeP.refuse === 'throws') throw new Error('disk full')
          fs.writeFileSync(path.join(r, 'pinning', '.pockets', id, '.credentials.json'),
            JSON.stringify({ claudeAiOauth: { accessToken: 'AT-' + account, expiresAt: Date.now() + 36e5 } }))
          fs.writeFileSync(path.join(r, 'pinning', '.pockets', id + '.json'), JSON.stringify({ v: 1, account, at: Date.now() }))
          return path.join(r, 'pinning', '.pockets', id)
        },
        list: (r) => fs.readdirSync(path.join(r, 'pinning', '.pockets')).filter((f) => /^\d+\.json$/.test(f))
          .map((f) => ({ id: f.replace('.json', ''), ...JSON.parse(fs.readFileSync(path.join(r, 'pinning', '.pockets', f), 'utf8')) })),
        move: async (r, ids, to) => {
          for (const id of ids) {
            const f = path.join(r, 'pinning', '.pockets', id + '.json')
            fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), account: to }))
          }
          return { ok: true }
        },
      }
      ext._test.setTerminalPockets(fakeP)
      const inUseFile = path.join(TEST_ROOT, 'pinning', '.inuse', process.ppid + '.json')
      const pinOfT = (sid) => chatPinsLib.read(TEST_ROOT).find((p) => p.id === sid)
      const sidOf = (t) => { const a = t.opts.shellArgs; return a.includes('--session-id') ? a[a.indexOf('--session-id') + 1] : null }
      const openAs = async (name, activeName) => {
        const was = profiles.activeProfile
        profiles.activeProfile = () => activeName
        terminals.length = 0
        try { return await ext._test.openTerminalAs(name) } finally { profiles.activeProfile = was }
      }
      const r4 = await openAs('dana', other)
      await tick()
      const t4 = terminals[0]
      const sid4 = t4 && sidOf(t4)
      const dir4 = made[0] && path.join(pocketsT, made[0].id)
      check('open in a terminal as another account: its chat gets a pocket of its own, made for that account',
        r4 === 'pocket' && made.length === 1 && made[0].account === 'dana' && /^\d{6,20}$/.test(made[0].id) && fs.existsSync(path.join(dir4, '.credentials.json')), JSON.stringify(made))
      check('claude starts in that pocket: no login variable but the pocket, the pinning folder is not used',
        !!t4 && t4.opts.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === dir4 && t4.opts.env.CLAUDE_CONFIG_DIR === null && t4.opts.env.CLAUDE_CODE_OAUTH_TOKEN === null)
      check('with a chat id of its own (--session-id, a new UUID)',
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sid4 || ''), String(sid4))
      check('the chat is a pinned chat on that account, marked as a terminal chat',
        !!pinOfT(sid4) && pinOfT(sid4).name === 'dana' && pinOfT(sid4).terminal === true, JSON.stringify(pinOfT(sid4)))
      const row4 = ext._test.pageState().chatPins.find((c) => c.id === sid4)
      check('the Pinned list gets it marked as a terminal chat, and not as needing a pinning login', !!row4 && row4.terminal === true && row4.ready === true, JSON.stringify(row4))
      const note4 = (() => { try { return JSON.parse(fs.readFileSync(inUseFile, 'utf8')) } catch { return null } })()
      check('its in-use note carries the pocket, the chat id and the terminal mark',
        !!note4 && note4.name === 'dana' && note4.pocket === dir4 && note4.pocketId === made[0].id && note4.sessionId === sid4 && note4.terminal === true, JSON.stringify(note4))
      check('while it runs it counts as that chat on that account', loginsLib.listInUse(TEST_ROOT, 'dana').some((u) => u.pid === process.ppid && u.sessionId === sid4) &&
        ext._test.runningOn().get(sid4) === 'dana')
      {
        const lab = (n) => store.displayOf(TEST_ROOT, n).label
        const folderN = t4.opts.name.split(' · ').pop()
        const outLines = () => messages.filter((m) => m.startsWith('OUT: ')).map((m) => m.slice(5))
        check('the terminal is named Claude, the account label and the folder', typeof t4.opts.name === 'string' && /^Claude · .+ · .+$/.test(t4.opts.name) && t4.opts.name.startsWith('Claude · ' + lab('dana') + ' · '), t4.opts.name)
        check('until the chat file names it, its title is Terminal, the folder and the time it opened (not "New terminal chat")',
          /^Terminal · .+ · \d\d:\d\d$/.test(pinOfT(sid4).title || ''), JSON.stringify(pinOfT(sid4)))
        check('the log says it opened, as the label, in the folder', outLines().some((l) => l.includes('terminal chat "' + pinOfT(sid4).title + '": opened as ' + lab('dana') + ' in ')))
        executed.length = 0
        const pk = ext._test.pocketList().filter((x) => x.id === made[0].id)
        setActiveTerminal(undefined)
        await ext._test.movePockets(pk, other, '5-hour limit')
        check('a move of its chat does not touch the terminal while it is not the active one', !executed.some((e) => e.id === 'workbench.action.terminal.renameWithArg'))
        check('the log says the move in plain words, with the label and the reason',
          outLines().some((l) => new RegExp('\\] terminal chat "' + pinOfT(sid4).title + '": moved to ' + lab(other).replace(/[.*+?^$()|[\]\\]/g, '\\$&') + ' at \\d\\d:\\d\\d \\(5-hour limit\\)$').test(l)), outLines().filter((l) => l.includes('moved to')).join(' | '))
        setActiveTerminal(t4)
        check('it is renamed the moment it next becomes active, to the new account',
          executed.some((e) => e.id === 'workbench.action.terminal.renameWithArg' && e.args[0] && e.args[0].name === 'Claude · ' + lab(other) + ' · ' + folderN), JSON.stringify(executed))
        executed.length = 0
        await ext._test.movePockets(ext._test.pocketList().filter((x) => x.id === made[0].id), 'dana', 'by hand')
        check('a move while it is the active terminal renames it at once',
          executed.filter((e) => e.id === 'workbench.action.terminal.renameWithArg').length === 1 && executed[0].args[0].name === 'Claude · ' + lab('dana') + ' · ' + folderN, JSON.stringify(executed))
        const nMoves = outLines().filter((l) => l.includes('moved to')).length
        await ext._test.movePockets(ext._test.pocketList().filter((x) => x.id === made[0].id), 'dana', 'by hand')
        check('no move, no new line and no new rename', outLines().filter((l) => l.includes('moved to')).length === nMoves && executed.length === 1)
        setActiveTerminal(undefined)
      }
      chatPinsLib.set(TEST_ROOT, sid4, other, 'New terminal chat')
      check('a move of its pin keeps it marked as a terminal chat', pinOfT(sid4).terminal === true && pinOfT(sid4).name === other)
      chatPinsLib.set(TEST_ROOT, sid4, 'dana', 'New terminal chat')
      const sibling = path.join(pocketsT, '123456789012')
      fs.mkdirSync(sibling, { recursive: true })
      fs.writeFileSync(path.join(sibling, '.credentials.json'), '{}')
      fs.writeFileSync(sibling + '.json', '{}')
      fs.writeFileSync(path.join(pocketsT, 'not-a-pocket.txt'), 'x')
      closeTerminal(t4)
      check('the log says it closed, with how long it ran', messages.some((m) => /^OUT: .*terminal chat ".*": closed \(ran (less than a minute|\d+ min)\)$/.test(m)))
      check('when the terminal closes its pocket and its record go', !fs.existsSync(dir4) && !fs.existsSync(dir4 + '.json'))
      check('and its in-use note', !fs.existsSync(inUseFile))
      for (let i = 0; i < 40 && pinOfT(sid4); i++) await tick()
      check('a chat that was never used leaves no pin behind', !pinOfT(sid4))
      check('nothing outside the pocket was removed: another pocket, its record and a stray file are all still there',
        fs.existsSync(path.join(sibling, '.credentials.json')) && fs.existsSync(sibling + '.json') && fs.existsSync(path.join(pocketsT, 'not-a-pocket.txt')) &&
        fs.existsSync(loginsLib.dirFor(TEST_ROOT, 'dana')))
      fs.rmSync(sibling, { recursive: true, force: true }); fs.rmSync(sibling + '.json', { force: true }); fs.rmSync(path.join(pocketsT, 'not-a-pocket.txt'), { force: true })

      made.length = 0
      await openAs('dana', other)
      await tick()
      const t5 = terminals[0]
      const sid5 = sidOf(t5)
      fs.mkdirSync(path.join(CLAUDE_DIR, 'projects', 'C--repo'), { recursive: true })
      const chatFile5 = path.join(CLAUDE_DIR, 'projects', 'C--repo', sid5 + '.jsonl')
      fs.writeFileSync(chatFile5, '{"type":"user","message":{"role":"user","content":"hello"}}\n')
      closeTerminal(t5)
      check('a chat that was used stays in the Pinned list after its terminal closes, still marked, and its pocket is gone',
        !!pinOfT(sid5) && pinOfT(sid5).terminal === true && !fs.existsSync(path.join(pocketsT, made[0].id)))
      chatPinsLib.remove(TEST_ROOT, sid5)
      fs.rmSync(chatFile5, { force: true })

      made.length = 0
      const pinsBefore = chatPinsLib.read(TEST_ROOT).length
      const r6 = await openAs(other, other)
      await tick()
      const t6 = terminals[0]
      check('the active account in a terminal stays plain claude on the live login: no pocket asked for, no chat id, no pin',
        r6 === 'active' && made.length === 0 && !sidOf(t6) && t6.opts.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === null && chatPinsLib.read(TEST_ROOT).length === pinsBefore)
      const r7 = await openAs('dana', 'dana')
      await tick()
      check('and the active account with a pinning login is as before: on its pinning login, no pocket',
        r7 === 'pinning' && made.length === 0 && !sidOf(terminals[0]) && terminals[0].opts.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === loginsLib.dirFor(TEST_ROOT, 'dana'))
      closeTerminal(terminals[0])

      fakeP.refuse = 'not-ready'
      made.length = 0
      const r8 = await openAs('dana', other)
      check('no pass to put in a pocket: the terminal falls back to the pinning login, with no pocket and no pin',
        r8 === 'pinning' && made.length === 1 && !sidOf(terminals[0]) && terminals[0].opts.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === loginsLib.dirFor(TEST_ROOT, 'dana') &&
        chatPinsLib.read(TEST_ROOT).length === pinsBefore && !fs.existsSync(path.join(pocketsT, made[0].id)))
      closeTerminal(terminals[0])
      fakeP.refuse = 'throws'
      made.length = 0
      const r9 = await openAs('dana', other)
      check('a pocket that can\'t be made (it throws half way) is removed, and the terminal falls back to the pinning login',
        r9 === 'pinning' && made.length === 1 && !fs.existsSync(path.join(pocketsT, made[0].id)) && !sidOf(terminals[0]))
      closeTerminal(terminals[0])
      fakeP.refuse = 'not-ready'
      const infoP = infoButtons.length
      const r10 = await openAs(other, 'dana')
      check('no pocket and no pinning login: nothing starts, and it says the account has no login ready, offering "Switch, then Open" (S44)',
        r10 === 'none' && terminals.length === 0 && infoButtons.slice(infoP).some((x) => /can't run in a terminal right now: it has no login ready to hand to a chat/.test(x.m) &&
          x.b.includes('Switch, then Open') && !/open the terminal again/.test(x.m)), JSON.stringify(infoButtons.slice(infoP)))
      ext._test.setTerminalPockets(null)
    }
  }
  check('it shorter than main: no "keep main login active?" box, main unchanged',
    Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 40.5) < 0.1)
  const dpin = (ext._test.pageState().accounts.find((a) => a.name === 'dana') || {}).pinning
  check('the page shows it on the account, with its end date', dpin && Math.abs(daysOf(dpin.expiresAt) - 35.5) < 0.1, JSON.stringify(dpin))
  check('no token reaches the page', !JSON.stringify(ext._test.pageState()).includes('RT-D'))

  run = activateFresh()
  check('with a pinning login, the folder is pinned', ext._test.pageState().window.pinnedTo === 'dana')
  check('the wrapper\'s list has it, so its chats start on the pinning login', pinnedFolderLine(PIN_FOLDER, 'dana'))
  check('and Claude Code\'s wrapper setting is on', chatPinsLib.samePath(settings.claudeCode.claudeProcessWrapper, path.join(TEST_ROOT, 'bin', chatPinsLib.wrapperName())))
  check('still without touching this window\'s environment', !process.env.CLAUDE_CONFIG_DIR)
  check('the status bar shows the pin', /\$\(pin\)/.test(run.accountBar.text || ''), run.accountBar.text)
  check('clicking it manages the pin', run.accountBar.command === 'claudeswitcher.pinFolder')
  q.quick.push('Unpin this folder')
  await registered['claudeswitcher.pinFolder']()
  check('Pin Folder offers "Unpin this folder", which works at once', !store.getPin(TEST_ROOT, PIN_FOLDER) && !pinnedFolderLine(PIN_FOLDER, 'dana'))
  check('and says so', messages.some((m) => m.includes('is unpinned')))
  check('with nothing pinned, the wrapper setting is on only for chats that follow the live account', !!settings.claudeCode.claudeProcessWrapper === !!chatPinsLib.liveOf(TEST_ROOT),
    String(settings.claudeCode.claudeProcessWrapper) + ' / live ' + chatPinsLib.liveOf(TEST_ROOT))
  disposeAll(run.c)

  run = activateFresh()
  check('unpinned, the window is on the global account', !ext._test.pageState().window.pinnedTo)
  executed.length = 0
  q.quick.push('Another folder'); q.open.push([{ fsPath: OTHER }]); q.quick.push('dana')
  await registered['claudeswitcher.pinFolder']()
  check('"Another folder…" pins it', store.getPin(TEST_ROOT, OTHER) === 'dana' && pinnedFolderLine(OTHER, 'dana'))
  check('with no new window: any window on it follows the pin', !executed.some((e) => e.id === 'vscode.openFolder'))
  await ext._test.onPageMessage({ type: 'unpin', folder: store.pinKey(OTHER) })
  check('Unpin on the page removes it, from the wrapper\'s list too', !store.getPin(TEST_ROOT, OTHER) && !pinnedFolderLine(OTHER, 'dana'))

  const wdir = windowsLib.prepare(TEST_ROOT, 'dana')
  fs.writeFileSync(path.join(wdir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'AT-W', refreshToken: 'RT-W' } }))
  store.setPin(TEST_ROOT, OTHER, 'dana')
  q.info.push('Forget')
  await ext._test.onPageMessage({ type: 'forgetWindowLogin', name: 'dana' })
  check('an old window login can be forgotten', !fs.existsSync(wdir))
  check('and pins stay, since they use the pinning login', store.getPin(TEST_ROOT, OTHER) === 'dana')
  check('the shared history it linked to is untouched',
    fs.readFileSync(path.join(CLAUDE_DIR, 'projects', 'C--repo', 'chat.jsonl'), 'utf8') === 'precious\n')
  store.setPin(TEST_ROOT, OTHER, null)
  disposeAll(run.c)

  console.log('\n-- the release (main) build --')
  store.setPin(TEST_ROOT, PIN_FOLDER, 'dana')
  fs.rmSync(chatPinsLib.wrapperFile(TEST_ROOT), { force: true })
  run = activateFresh({ claudeswitcher: { edition: 'main' } })
  const ids = Object.keys(registered).map((i) => i.replace('claudeswitcher.', '')).sort()
  check('registers exactly the release set', ids.join(',') === [...editionLib.MAIN_COMMANDS].sort().join(','), ids.join(','))
  check('and folder pins work in the release too', ext._test.pageState().window.pinnedTo === 'dana' && pinnedFolderLine(PIN_FOLDER, 'dana'))
  store.setPin(TEST_ROOT, PIN_FOLDER, null)
  check('the release page has the Artifacts switch too', ext._test.pageState().features.artifacts === true)
  await ext._test.onPageMessage({ type: 'artifacts', name: 'work', on: false })
  check('and it works there', store.getArtifacts(TEST_ROOT, 'work') === 'off')
  const relFeatures = ext._test.pageState().features
  check('since 1.2.0 the release has "login for another PC", ▶ "start a 5-hour session" and chat context',
    relFeatures.spareLogin === true && relFeatures.startSession === true && relFeatures.context === true)
  check('and since 1.3.0, moving accounts between PCs', relFeatures.transfer === true)
  check('and since 1.7.1, move labels (on the page, and kept to by moves)', relFeatures.labels === true && !!ext._test.pageState().labels)
  check('and ▶\'s command, for the usage hover\'s links', !!registered['claudeswitcher.startSession'])
  await ext._test.onPageMessage({ type: 'artifacts', name: 'work', on: true })
  disposeAll(run.c)
  delete process.env.CLAUDE_CONFIG_DIR
  vscode.workspace.workspaceFolders = []
  ext._test.stopLoginWatchers()

  console.log('\n-- an older copy, from before the Marketplace id, still installed --')
  const warnsBefore = messages.length
  vscode.extensions = { getExtension: (id) => (id === 'local.claude-account-switcher' ? { id } : undefined) }
  run = activateFresh({ claudeswitcher: { edition: 'main' } })
  check('this one registers nothing and sets no pin, so the two never clash', Object.keys(registered).length === 0)
  check('and offers to uninstall the old one', messages.slice(warnsBefore).some((m) => m.includes('installed twice') && m.includes('local.claude-account-switcher')))
  delete vscode.extensions
  disposeAll(run.c)

  console.log('\n-- name validation --')
  check('rejects path traversal', !store.validName('../evil'))
  check('rejects spaces', !store.validName('my account'))
  check('accepts normal name', store.validName('work-2'))
  check('refuses a name ending in ".settings" (that is another account\'s pinned-chat settings file)',
    !store.validName('jane.settings') && !store.validName('Jane.SETTINGS') && store.validName('jane.settings2') && store.validName('settings'))
  check('rejects a blank label', !store.validLabel('   '))
  check('rejects an icon with spaces', !store.validIcon('my icon'))

  console.log('\n-- a machine-wide CLAUDE_CONFIG_DIR is never cleared without asking (M7) --')
  settings.claudeCode.environmentVariables = [{ name: 'CLAUDE_CONFIG_DIR', value: '/deliberately/elsewhere' }]
  run = activateFresh()
  await tick()
  check('without an answer it stays', settings.claudeCode.environmentVariables.some((e) => e.name === 'CLAUDE_CONFIG_DIR'))
  disposeAll(run.c)
  const remembered = new Map()
  const withState = (answer) => {
    for (const id of Object.keys(registered)) delete registered[id]
    const c = { subscriptions: [], globalState: { get: (k) => remembered.get(k), update: async (k, v) => { remembered.set(k, v) } } }
    if (answer) q.warn.push(answer)
    ext.activate(c)
    return c
  }
  let c7 = withState('Keep It')
  await tick()
  disposeAll(c7)
  const asked = messages.filter((m) => m.includes('CLAUDE_CONFIG_DIR=/deliberately/elsewhere')).length
  c7 = withState(null)
  await tick()
  check('"Keep It" is remembered: not asked again, and still set',
    messages.filter((m) => m.includes('CLAUDE_CONFIG_DIR=/deliberately/elsewhere')).length === asked &&
    settings.claudeCode.environmentVariables.some((e) => e.name === 'CLAUDE_CONFIG_DIR'))
  disposeAll(c7)
  settings.claudeCode.environmentVariables = []

  console.log('\n-- files that can hold secrets stay private (audit #5) --')
  if (process.platform !== 'win32') {
    fs.chmodSync(LIVE_CFG, 0o644)
    q.warn.push('Make Private')
    await ext._test.offerPrivateFiles(null, true)
    check('a ~/.claude.json other users can read is reported, and made private when asked',
      (fs.statSync(LIVE_CFG).mode & 0o777) === 0o600, (fs.statSync(LIVE_CFG).mode & 0o777).toString(8))
    const deadPid = require('child_process').spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout
    const staleCopy = LIVE_CFG + '.tmp-' + deadPid + '-abcdef12'
    fs.writeFileSync(staleCopy, '{"mcpServers":{"secret":{}}}')
    ext._test.removeStaleTemps()
    check('a temp copy a crashed write left behind is removed at startup', !fs.existsSync(staleCopy))
    const pinTemp = path.join(TEST_ROOT, 'pinning', 'pockets', '77', '.credentials.json.tmp-' + deadPid + '-abcdef12')
    fs.mkdirSync(path.dirname(pinTemp), { recursive: true })
    fs.writeFileSync(pinTemp, '{"claudeAiOauth":{}}')
    ext._test.removeStaleTemps()
    check('and one in the folder of a pocket too (E5)', !fs.existsSync(pinTemp))
    fs.rmSync(path.dirname(pinTemp), { recursive: true, force: true })
  }

  console.log('\n-- Remote Control set by hand is left alone (audit #6) --')
  const userSettings = path.join(CLAUDE_DIR, 'settings.json')
  for (const p of profiles.list(TEST_ROOT)) store.setRemote(TEST_ROOT, p.name, 'on')
  fs.writeFileSync(userSettings, JSON.stringify({ disableRemoteControl: true, theme: 'dark' }, null, 2))
  run = activateFresh()
  await tick()
  check('a window starting up keeps it', JSON.parse(fs.readFileSync(userSettings, 'utf8')).disableRemoteControl === true)
  disposeAll(run.c)

  console.log('\n-- hovers show outside text as text (M8) --')
  const evil = 'Team\n\n![x](https://evil.example/b.png) [Re-auth](https://evil.example)'
  store.setDisplay(TEST_ROOT, profiles.activeProfile(TEST_ROOT) || 'work', { label: 'ok' })
  const cfgNow = JSON.parse(fs.readFileSync(LIVE_CFG, 'utf8'))
  fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...cfgNow, oauthAccount: { ...cfgNow.oauthAccount, organizationName: evil } }))
  ext._test.refreshAll()
  const accountTip = String(run.accountBar.tooltip || '')
  check('an org name can\'t add an image or a link to the account hover',
    !/!\[x\]\(https/.test(accountTip) && !/\[Re-auth\]\(https/.test(accountTip) && accountTip.includes('Re-auth'), accountTip.slice(0, 200))
  fs.writeFileSync(LIVE_CFG, JSON.stringify(cfgNow))

  {
    const remembered = new Map()
    const activate14 = () => {
      for (const id of Object.keys(registered)) delete registered[id]
      const c = { subscriptions: [], extension: { packageJSON: { version: '1.4.0' } },
        globalState: { get: (k) => remembered.get(k), update: async (k, v) => { remembered.set(k, v) } } }
      const barAt = bars.length
      ext.activate(c)
      return { c, barAt, accountBar: bars[barAt], usageBar: bars[barAt + 1] }
    }
    const done14 = (c) => { for (const d of c.subscriptions) { try { d.dispose() } catch {  } } }
    delete process.env.CLAUDE_CONFIG_DIR
    vscode.workspace.workspaceFolders = []
    let run14 = activate14()
    const names = profiles.list(TEST_ROOT).map((p) => p.name)
    const live = profiles.activeProfile(TEST_ROOT)
    const other = names.find((n) => n !== live && n !== 'dana') || names.find((n) => n !== live)

    console.log('\n-- 1.4: the ⚙ settings --')
    const prefs = ext._test.pageState().prefs
    check('defaults: context off, the rest on, Accounts in a tab', prefs.context === false && prefs.tint === true &&
      prefs.cardToggles === true && prefs.statusUsage === true && prefs.statusLoginDays === true && prefs.confirmOrgSwitch === true &&
      prefs.trackAll === true && prefs.accountsView === 'tab', JSON.stringify(prefs))
    await ext._test.onPageMessage({ type: 'setting', key: 'tint', value: false })
    check('a switch on the page is saved as a VS Code setting', settings.claudeswitcher['cards.tint'] === false)
    check('and the page shows it', ext._test.pageState().prefs.tint === false)
    await ext._test.onPageMessage({ type: 'setting', key: 'accountsView', value: 'sidebar' })
    await ext._test.onPageMessage({ type: 'setting', key: 'accountsView', value: 'banana' })
    await ext._test.onPageMessage({ type: 'setting', key: 'root', value: 'C:\\evil' })
    await ext._test.onPageMessage({ type: 'setting', key: 'tint', value: 'yes' })
    check('only listed settings, with values of the right kind', settings.claudeswitcher.accountsView === 'sidebar' &&
      settings.claudeswitcher.root === TEST_ROOT && settings.claudeswitcher['cards.tint'] === false)
    check('the compact view is off by default', prefs.compact === false, JSON.stringify(prefs))
    await ext._test.onPageMessage({ type: 'setting', key: 'compact', value: true })
    check('the compact view is an accepted setting, kept for every window', remembered.get('claudeswitcher.compactView') === true &&
      ext._test.pageState().prefs.compact === true)
    await ext._test.onPageMessage({ type: 'setting', key: 'compact', value: 'no' })
    await ext._test.onPageMessage({ type: 'setting', key: 'compact', value: 0 })
    check('and anything but true or false is refused', remembered.get('claudeswitcher.compactView') === true && ext._test.pageState().prefs.compact === true)
    await ext._test.onPageMessage({ type: 'setting', key: 'compact', value: false })
    check('it can be turned off again', remembered.get('claudeswitcher.compactView') === false && ext._test.pageState().prefs.compact === false)
    check('the login validity lines are on by default', prefs.validity === true && !remembered.has('claudeswitcher.validityStroke'), JSON.stringify(prefs))
    await ext._test.onPageMessage({ type: 'setting', key: 'validity', value: false })
    check('turning them off is kept for every window and reaches the page', remembered.get('claudeswitcher.validityStroke') === false &&
      ext._test.pageState().prefs.validity === false)
    await ext._test.onPageMessage({ type: 'setting', key: 'validity', value: 'no' })
    await ext._test.onPageMessage({ type: 'setting', key: 'validity', value: 0 })
    check('anything but true or false is refused', remembered.get('claudeswitcher.validityStroke') === false && ext._test.pageState().prefs.validity === false)
    await ext._test.onPageMessage({ type: 'setting', key: 'validity', value: true })
    check('and they come back on', remembered.get('claudeswitcher.validityStroke') === true && ext._test.pageState().prefs.validity === true)
    await ext._test.onPageMessage({ type: 'setting', key: 'statusUsage', value: false })
    ext._test.refreshAll()
    check('Usage figures off hides the usage meter', run14.usageBar && run14.usageBar.shown === false)
    await ext._test.onPageMessage({ type: 'setting', key: 'statusUsage', value: true })
    ext._test.refreshAll()
    check('and on shows it again', run14.usageBar.shown === true)
    await ext._test.onPageMessage({ type: 'setting', key: 'statusLoginDays', value: false })
    ext._test.refreshAll()
    check('Days left on the login off: no "(29D)" after the name', !/\(\d+D\)|\(expired\)/.test(run14.accountBar.text || ''), run14.accountBar.text)
    for (const k of ['cards.tint', 'accountsView', 'statusBar.usage', 'statusBar.loginDays']) delete settings.claudeswitcher[k]

    console.log('\n-- 1.4: the welcome and what\'s new --')
    const w = ext._test.pageState().welcome
    check('someone updating (accounts saved, nothing seen yet) gets what\'s new for 1.4.0', w && w.kind === 'update' && w.version === '1.4.0' && w.items.length > 0)
    fs.rmSync(path.join(TEST_ROOT, 'updates.json'), { force: true })
    check('while the welcome dialog shows what\'s new, the "Updated to" notice waits', !!ext._test.pageState().whatsNew)
    await ext._test.onPageMessage({ type: 'welcomeDone', kind: 'update' })
    await tick()
    check('once seen, it isn\'t shown again (in any window)', remembered.get('claudeswitcher.seenVersion') === '1.4.0' && ext._test.pageState().welcome === null)
    check('and "Updated to" doesn\'t follow it: one what\'s new, not two', ext._test.pageState().whatsNew === null)

    console.log('\n-- 1.5.1: an update is available --')
    {
      const updFile = path.join(TEST_ROOT, 'updates.json')
      fs.rmSync(updFile, { force: true })
      ext._test.clearUpdateMemory()
      const asks = []
      ext._test.setUpdateRequest(async (o) => {
        asks.push(o)
        return { status: 200, headers: { etag: 'W/"h1"' }, body: JSON.stringify({ tag_name: 'v1.4.9', published_at: new Date(Date.now() - 2 * DAY).toISOString(),
          html_url: 'https://evil.example/page', body: '<img src=x onerror=alert(1)><b>Fixes</b> and **more**, see [this](https://evil.example/x).\n\n## Rest' }) }
      })
      await ext._test.updateTick()
      check('the check asks once, through the fake, and keeps the answer in the Switcher\'s folder', asks.length === 1 && fs.existsSync(updFile))
      const u = ext._test.pageState().update
      check('the page gets the notice, with the notes as plain text', u && u.version === '1.4.9' && u.current === '1.4.0' &&
        u.notes === 'Fixes and more, see this.' && u.url === 'https://github.com/clumsyboss/switcher-for-claude-code/releases/tag/v1.4.9', JSON.stringify(u))
      check('the status bar item gets a small mark', /\$\(arrow-circle-up\)$/.test(run14.accountBar.text || ''), run14.accountBar.text)
      check('and a line in its hover', String(run14.accountBar.tooltip || '').includes('Switcher 1.4.9 is available (you have 1.4.0)'))
      await ext._test.updateTick()
      check('a second look the same day asks nothing', asks.length === 1)

      await ext._test.onPageMessage({ type: 'updateChoice', choice: 'notes' })
      check('What\'s new opens the release page built from the version', externalOpened.slice(-1)[0] === u.url)
      const ranAt = executed.length
      const msgAt = messages.length
      await ext._test.onPageMessage({ type: 'updateChoice', choice: 'update' })
      const ran = executed.slice(ranAt)
      check('Update asks the editor to install from its store, by the extension\'s id', ran[0] && ran[0].id === 'workbench.extensions.installExtension' &&
        ran[0].args[0] === 'clumsyboss.account-switcher-claude-code' && ran[0].args.length === 1, JSON.stringify(ran))
      check('nothing is reloaded or restarted by the Switcher', !ran.some((r) => /reload|restart/i.test(r.id)))
      check('and the user is told what happened', messages.slice(msgAt).some((m) => /Switcher 1\.4\.9 is installed/.test(m)), messages.slice(msgAt).join(' | '))

      await ext._test.onPageMessage({ type: 'updateChoice', choice: 'later' })
      check('Later: no notice and no mark', ext._test.pageState().update === null && !/arrow-circle-up/.test(run14.accountBar.text || ''))
      const savedLater = JSON.parse(fs.readFileSync(updFile, 'utf8')).later
      check('kept for every window, in the Switcher\'s folder, for 7 days', savedLater && savedLater.version === '1.4.9' &&
        Math.abs(savedLater.until - (Date.now() + 7 * DAY)) < 60000, JSON.stringify(savedLater))

      fs.writeFileSync(updFile, JSON.stringify({ checkedAt: Date.now(), later: savedLater, latest: { version: '1.4.10', publishedAt: Date.now() - 2 * DAY, notes: '' } }))
      ext._test.refreshUpdateNotice()
      check('a newer version shows again (1.4.10 over 1.4.9)', ext._test.pageState().update && ext._test.pageState().update.version === '1.4.10')

      const listFile = path.join(TEST_ROOT, 'ext-list', 'extensions.json')
      fs.mkdirSync(path.dirname(listFile), { recursive: true })
      const listed = (v, pinned) => fs.writeFileSync(listFile, JSON.stringify([{ identifier: { id: 'clumsyboss.account-switcher-claude-code' }, version: v,
        metadata: pinned ? { source: 'vsix', pinned: true } : { source: 'gallery' } }]))
      ext._test.setExtensionsList(listFile)
      listed('1.4.10', false)
      ext._test.refreshUpdateNotice()
      const rs = ext._test.pageState().update
      check('the editor already has 1.4.10 on disk: only the quiet restart line, no mark, no hover line', rs && rs.restart === true &&
        rs.version === '1.4.10' && !/arrow-circle-up/.test(run14.accountBar.text || '') &&
        !String(run14.accountBar.tooltip || '').includes('is available'), JSON.stringify(rs))
      const ranRs = executed.length
      await ext._test.onPageMessage({ type: 'updateChoice', choice: 'update' })
      check('and nothing to install from it', executed.length === ranRs)
      listed('1.4.0', true)
      fs.writeFileSync(updFile, JSON.stringify({ checkedAt: Date.now(), latest: { version: '1.4.11', publishedAt: Date.now() - 3600e3, notes: '' } }))
      ext._test.refreshUpdateNotice()
      check('a pinned copy (installed from a file) is told within the first day', ext._test.pageState().update &&
        ext._test.pageState().update.version === '1.4.11' && !ext._test.pageState().update.restart)
      listed('1.4.0', false)
      ext._test.refreshUpdateNotice()
      check('one the editor updates by itself waits a day', ext._test.pageState().update === null)
      ext._test.setExtensionsList(null)
      settings.claudeswitcher.checkForUpdates = false
      fs.rmSync(updFile, { force: true })
      const before = asks.length
      await ext._test.updateTick()
      check('the setting off: no request, no notice, no mark', asks.length === before && ext._test.pageState().update === null &&
        !/arrow-circle-up/.test(run14.accountBar.text || ''))
      delete settings.claudeswitcher.checkForUpdates
      ext._test.setUpdateRequest(async (o) => { updateAsks.push(o); return { status: 0, error: 'no network in tests' } })

      console.log('\n-- 1.5.1: what\'s new, once after an update --')
      fs.rmSync(updFile, { force: true })
      const wn = ext._test.pageState().whatsNew
      check('an update shows "Updated to" with this version\'s headlines from the changelog', wn && wn.version === '1.4.0' &&
        Array.isArray(wn.items) && wn.items.length >= 1 && wn.items.length <= 4, JSON.stringify(wn))
      await ext._test.onPageMessage({ type: 'whatsNewChoice', choice: 'all' })
      check('See all changes opens the bundled changelog', executed.slice(-1)[0].id === 'markdown.showPreview' &&
        /CHANGELOG\.md$/.test(executed.slice(-1)[0].args[0].fsPath))
      await ext._test.onPageMessage({ type: 'whatsNewChoice', choice: 'close' })
      check('closed, it is gone for that version, for the whole PC', ext._test.pageState().whatsNew === null &&
        JSON.parse(fs.readFileSync(updFile, 'utf8')).seen === '1.4.0')
    }

    console.log('\n-- the 1.5.4 page\'s phone button is gone --')
    {
      const ranBefore = executed.length
      await ext._test.onPageMessage({ type: 'phoneOpen' })
      await ext._test.onPageMessage({ type: 'phoneAction' })
      check('its messages run nothing', executed.length === ranBefore)
      check('the page state carries remote, and no phone', !('phone' in ext._test.pageState()) && 'remote' in ext._test.pageState())
    }

    console.log('\n-- Remote access: the wiring to Awaydesk --')
    await remoteWiring(remembered)

    console.log('\n-- 1.4: switching to another organization --')
    const card = (n) => ext._test.pageState().accounts.find((a) => a.name === n)
    const setOrg = (n, org) => {
      const f = path.join(store.configDir(TEST_ROOT, n), '.claude.json')
      let j = {}
      try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch {  }
      j.oauthAccount = { ...(j.oauthAccount || {}), organizationUuid: org }
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify(j))
    }
    setOrg(live, 'org-one'); setOrg(other, 'org-two')
    check('the page knows each account\'s organization', card(live).orgId === 'org-one' && card(other).orgId === 'org-two')
    const warnsAt = messages.length
    q.warn.push(undefined)
    await ext._test.onPageMessage({ type: 'switch', name: other })
    check('a switch to another organization asks first, and Cancel keeps the account',
      messages.slice(warnsAt).some((m) => m.includes('is in another organization')) && profiles.activeProfile(TEST_ROOT) === live)
    await ext._test.onPageMessage({ type: 'switch', name: other, confirmed: true, dontAsk: true })
    await tick()
    check('confirmed in the page\'s own dialog, with Don\'t ask again: switched, and it won\'t ask again',
      profiles.activeProfile(TEST_ROOT) === other && settings.claudeswitcher.confirmOrganizationSwitch === false)
    await ext._test.onPageMessage({ type: 'switch', name: live, confirmed: true })
    await tick()
    delete settings.claudeswitcher.confirmOrganizationSwitch

    console.log('\n-- 1.4: folder pins without a reload --')
    const FOLDER14 = path.join(TEST_ROOT, 'site-14')
    fs.mkdirSync(FOLDER14, { recursive: true })
    vscode.workspace.workspaceFolders = [{ uri: { fsPath: FOLDER14 } }]
    done14(run14.c)
    run14 = activate14()
    check('an unpinned window starts on the global account', !ext._test.pageState().window.pinnedTo)
    executed.length = 0
    ext._test.setPockets({ supported: () => false })
    await loginsLib.remove(TEST_ROOT, 'dana')
    signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D6', days: 33.5 })
    q.quick.push('This folder'); q.quick.push('dana'); q.warn.push({ value: 'Add account for pinning' }, { value: 'Continue' })
    await registered['claudeswitcher.pinFolder']()
    check('pinning to an account with no pinning login adds one first, with no name pop-up', loginsLib.hasLogin(TEST_ROOT, 'dana') &&
      signins[signins.length - 1].o.email === 'dana@example.com')
    check('then it takes effect at once: new chats here start on its pinning login', ext._test.pageState().window.pinnedTo === 'dana')
    check('the wrapper list has dana\'s login line with its end date', wrapperList().split('\n').some((l) => {
      const [k, n, at, dir] = l.split('\t')
      return k === 'login' && n === 'dana' && Math.abs(daysOf(Number(at)) - 33.5) < 0.1 && chatPinsLib.samePath(dir, loginsLib.dirFor(TEST_ROOT, 'dana'))
    }))
    check('with no reload', !executed.some((e) => e.id === 'workbench.action.reloadWindow'))
    check('and the status bar shows the pin', /\$\(pin\)/.test(run14.accountBar.text || ''), run14.accountBar.text)
    check('the pin days item shows the pinning login', bars[run14.barAt + 3].shown && bars[run14.barAt + 3].text === '· $(pin) 33d' &&
      /Pinning login: 33 days left\./.test(String(bars[run14.barAt + 3].tooltip)), bars[run14.barAt + 3].text)
    q.quick.push('Unpin this folder')
    await registered['claudeswitcher.pinFolder']()
    check('unpinning takes effect at once too', !ext._test.pageState().window.pinnedTo && !store.getPin(TEST_ROOT, FOLDER14))
    await loginsLib.remove(TEST_ROOT, 'dana')
    signinQ.push({ hold: true })
    q.quick.push('This folder'); q.quick.push('dana'); q.warn.push({ value: 'Add account for pinning' })
    const declined = registered['claudeswitcher.pinFolder']()
    await tick(); await tick()
    const sAsk = ext._test.openAsks().find((a) => a.spec.kind === 'signin')
    if (sAsk) await ext._test.onPageMessage({ type: 'answer', id: sAsk.id, cancel: true })
    await declined
    check('closing the sign-in pins nothing', sAsk && !store.getPin(TEST_ROOT, FOLDER14))
    check('the status bar is back on the global account', !/\$\(pin\)/.test(run14.accountBar.text || ''), run14.accountBar.text)
    givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-D7', 33.5)
    ext._test.setPockets(null)

    console.log('\n-- 1.4: questions are asked in the Accounts page, never the top bar --')
    {
      ext._test.setAsker(null)
      const quickBefore = q.quick.length
      const inputBefore = q.input.length
      const opened = panels.length
      const adding = registered['claudeswitcher.globalAdd']()
      await tick()
      const page = panels[panels.length - 1]
      check('a question opens the Accounts page', panels.length === opened + 1 && page && page.visible)
      await page.webview.handler({ type: 'ready' })
      const ask1 = page.webview.posted.filter((m) => m.type === 'ask').pop()
      check('and asks there, as a list of choices', ask1 && ask1.spec.kind === 'pick' && ask1.spec.items.length >= 2 &&
        ask1.spec.items.some((i) => /Sign in to another account/.test(i.label)), JSON.stringify(ask1 && ask1.spec))
      check('with the icons as the page\'s own, not VS Code\'s $(…) codes', ask1 && ask1.spec.items.every((i) => !/\$\(/.test(i.label)))
      const signIn = ask1.spec.items.find((i) => /Sign in to another account/.test(i.label))
      await page.webview.handler({ type: 'answer', id: ask1.id, index: signIn.i })
      await tick()
      const ask2 = page.webview.posted.filter((m) => m.type === 'ask').pop()
      check('the next question follows in the page: the new account\'s look', ask2 && ask2.id !== ask1.id && ask2.spec.kind === 'account')
      check('and the answered one is closed', page.webview.posted.some((m) => m.type === 'askDone' && m.id === ask1.id))
      await page.webview.handler({ type: 'answer', id: ask2.id, value: 'bad name!', color: 'auto', icon: null })
      await tick()
      const ask3 = page.webview.posted.filter((m) => m.type === 'ask').pop()
      check('then the sign-in pop-up, in the page, also with no icon picked', ask3 && ask3.spec.kind === 'signin', JSON.stringify(ask3 && ask3.spec))
      check('and the sign-in says it started in the log', messages.some((m) => m.startsWith('OUT: ') && m.endsWith('] sign-in: starting (add)')))
      await page.webview.handler({ type: 'answer', id: ask3.id, cancel: true })
      await adding
      check('Cancel ends it, with nothing added', !profiles.exists(TEST_ROOT, 'bad name!'))
      await page.webview.handler({ type: 'answer', id: 9999, index: 0 })
      check('an answer to no question is ignored', true)
      ext._test.setNoticesInPage(true)
      const noting = ext._test.notify('warn', 'Something to know', 'Do It', 'Later')
      const note = page.webview.posted.filter((m) => m.type === 'note').pop()
      check('a notice shows in the open page, not in VS Code\'s corner', note && note.text === 'Something to know' && note.tone === 'warn' &&
        note.buttons.join() === 'Do It,Later' && !messages.some((m) => m.includes('Something to know')), JSON.stringify(note))
      await page.webview.handler({ type: 'note', id: note.id, label: 'Do It' })
      check('and its button answers it', (await noting) === 'Do It')
      const noting2 = ext._test.notify('warn', 'A question to close', 'Yes', 'No')
      const note2 = page.webview.posted.filter((m) => m.type === 'note').pop()
      await page.webview.handler({ type: 'note', id: note2.id, label: null })
      check('a notice closed with its X answers nothing, and is ended', (await noting2) === undefined &&
        page.webview.posted.some((m) => m.type === 'noteDone' && m.id === note2.id))
      const before2 = page.webview.posted.length
      await page.webview.handler({ type: 'ready' })
      check('and is not shown again when the page opens again', !page.webview.posted.slice(before2).some((m) => m.type === 'note' && (m.id === note2.id || m.id === note.id)))
      const asking = ext._test.notify('warn', 'Really?', { modal: true, detail: 'It matters.' }, 'Yes')
      await tick()
      const askM = page.webview.posted.filter((m) => m.type === 'ask').pop()
      check('what was a VS Code dialog is asked in the page, with its buttons', askM && askM.spec.kind === 'confirm' &&
        askM.spec.buttons.join() === 'Yes' && askM.spec.message === 'It matters.', JSON.stringify(askM && askM.spec))
      await page.webview.handler({ type: 'answer', id: askM.id, value: 'Nope' })
      check('an answer that isn\'t one of its buttons is Cancel', (await asking) === undefined)
      const closing = ext._test.uiAsk({ kind: 'confirm', title: 'Added', check: { label: 'Box', checked: true }, buttons: ['Done'], cancel: false })
      await tick()
      const askC = page.webview.posted.filter((m) => m.type === 'ask').pop()
      await page.webview.handler({ type: 'answer', id: askC.id, closed: true, checked: false })
      const closedV = await closing
      check('closing a pop-up with no Cancel keeps its unticked box', closedV && closedV.closed === true && closedV.value === null && closedV.checked === false, JSON.stringify(closedV))
      const closing2 = ext._test.uiAsk({ kind: 'confirm', title: 'Sure?', check: { label: 'Box', checked: true }, buttons: ['Yes'] })
      await tick()
      const askC2 = page.webview.posted.filter((m) => m.type === 'ask').pop()
      await page.webview.handler({ type: 'answer', id: askC2.id, closed: true, checked: false })
      check('one with a Cancel: closing it is still Cancel', (await closing2) === undefined)
      ext._test.setNoticesInPage(false)
      const corner = ext._test.notify('info', 'Page or not')
      check('notices go to VS Code\'s corner when they can\'t show in the page', messages.some((m) => m === 'INFO: Page or not'))
      await corner
      const pinning = registered['claudeswitcher.pinFolder']()
      await tick()
      const askP = page.webview.posted.filter((m) => m.type === 'ask').pop()
      await page.webview.handler({ type: 'answer', id: askP.id, index: 999 })
      await pinning
      check('a choice that isn\'t on the list is Cancel', !store.getPin(TEST_ROOT, vscode.workspace.workspaceFolders.length ? vscode.workspace.workspaceFolders[0].uri.fsPath : 'none'))
      const pinning2 = registered['claudeswitcher.pinFolder']()
      await tick()
      page.dispose()
      await pinning2
      check('closing the page with a question open is Cancel too', true)
      check('the top bar was never used', q.quick.length === quickBefore && q.input.length === inputBefore)
      const nn = [ext._test.newAccountName('Acme Inc.'), ext._test.newAccountName('Aux'), ext._test.newAccountName('', 'nul@example.com'),
        ext._test.newAccountName('COM3'), ext._test.newAccountName('...')]
      check('a new account\'s name never ends in a dot and is never a Windows device name', nn.join() === 'acme-inc,aux-account,nul-account,com3-account,account', nn.join())
      ext._test.setAsker(queueAsker)
    }

    console.log('\n-- 1.4: chat pins --')
    check('every chat Claude Code starts here can find the pins', process.env[chatPinsLib.ENV] === chatPinsLib.wrapperFile(TEST_ROOT))
    const wrapperFile = path.join(TEST_ROOT, 'bin', chatPinsLib.wrapperName())
    check('the wrapper is installed in the switcher\'s own folder', fs.existsSync(wrapperFile))
    check('and Claude Code\'s wrapper setting stays off while nothing is pinned', !settings.claudeCode.claudeProcessWrapper)
    const CHAT = '6b8cbf67-1111-4222-8333-944455556666'
    const projDir = path.join(CLAUDE_DIR, 'projects', chatPinsLib.projectSlug(FOLDER14))
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(path.join(projDir, CHAT + '.jsonl'), JSON.stringify({ type: 'ai-title', aiTitle: 'Fix the login tests', sessionId: CHAT }) + '\n')
    executed.length = 0
    const longTitle = 'CLAUDE_CONFIG_DIR environment variable'
    fs.writeFileSync(path.join(projDir, CHAT + '.jsonl'), JSON.stringify({ type: 'ai-title', aiTitle: longTitle, sessionId: CHAT }) + '\n')
    const closedTabs = []
    const chatTab = { label: 'CLAUDE_CONFIG_DIR enviro\u2026', input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }
    const otherTab = { label: 'CLAUDE_CONFIG_DIR', input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }
    vscode.window.tabGroups = { all: [{ tabs: [chatTab, otherTab] }], close: async (tabs) => { closedTabs.push(...tabs) } }
    const pinRecFile = (n) => path.join(CLAUDE_DIR, 'sessions', 'pins-' + (n || 1) + '.json')
    const liveRec = (id, status, n, extra) => { fs.mkdirSync(path.dirname(pinRecFile(n)), { recursive: true }); fs.writeFileSync(pinRecFile(n), JSON.stringify({ pid: process.pid, sessionId: id, status, statusUpdatedAt: Date.now(), ...(extra || {}) })) }
    const endRec = (n) => fs.rmSync(pinRecFile(n), { force: true })
    liveRec(CHAT, 'idle')
    ext._test.setPockets({ supported: () => false })
    await loginsLib.remove(TEST_ROOT, 'dana')
    signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D8', days: 33.5 })
    q.quick.push(longTitle); q.quick.push('dana'); q.warn.push({ value: 'Add account for pinning' }, { value: 'Continue' }); q.info.push('Cancel')
    await registered['claudeswitcher.pinChat']()
    check('a chat pinned to an account with no pinning login adds one first', loginsLib.hasLogin(TEST_ROOT, 'dana'))
    ext._test.setPockets(null)
    check('nothing is pinned until the user confirms (Cancel pins nothing)', chatPinsLib.read(TEST_ROOT).length === 0 && closedTabs.length === 0)
    const askedBefore = messages.length
    q.quick.push(longTitle); q.quick.push('dana'); q.info.push('Pin and reopen')
    await registered['claudeswitcher.pinChat']()
    check('an open chat is offered "Pin and reopen"', messages.slice(askedBefore).some((m) => m.includes('Pin "' + longTitle + '" to')))
    check('the question says it uses a separate login', messages.slice(askedBefore).some((m) =>
      m.includes('Pin "' + longTitle + '" to') && m.includes('pinning login, a separate login')))
    check('its tab is found by Claude Code\'s shortened title, and only that one is closed',
      closedTabs.length === 1 && closedTabs[0] === chatTab, JSON.stringify(closedTabs.map((t) => t.label)))
    delete vscode.window.tabGroups
    endRec()
    const pinned = chatPinsLib.read(TEST_ROOT)
    check('Pin Chat lists the folder\'s chats and pins the one picked', pinned.length === 1 && pinned[0].id === CHAT && pinned[0].name === 'dana')
    check('the wrapper\'s list has the chat, so it starts on dana\'s pinning login',
      wrapperList().split('\n').some((l) => l === 'chat\t' + CHAT + '\tdana' || l === 'chat\t' + CHAT + '\tdana\r'))
    check('Claude Code\'s wrapper setting is turned on, pointing at the installed wrapper', chatPinsLib.samePath(settings.claudeCode.claudeProcessWrapper, wrapperFile))
    check('then opens the chat again, so it starts on the pinned account', executed.some((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === CHAT))
    const chatRows = ext._test.pageState().chatPins
    check('the page lists the pinned chat', chatRows.length === 1 && chatRows[0].title === longTitle && chatRows[0].name === 'dana')
    q.info.push('Unpin')
    await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
    check('Unpin on the page removes it', chatPinsLib.read(TEST_ROOT).length === 0)
    check('and with nothing pinned the wrapper setting is on only for chats that follow the live account', !!settings.claudeCode.claudeProcessWrapper === !!chatPinsLib.liveOf(TEST_ROOT),
      String(settings.claudeCode.claudeProcessWrapper) + ' / live ' + chatPinsLib.liveOf(TEST_ROOT))
    settings.claudeCode.claudeProcessWrapper = 'C:\\tools\\their-wrapper.exe'
    q.quick.push(longTitle); q.quick.push('dana'); q.info.push('Pin')
    await registered['claudeswitcher.pinChat']()
    check('someone else\'s wrapper is never replaced, and the pin isn\'t kept', settings.claudeCode.claudeProcessWrapper === 'C:\\tools\\their-wrapper.exe' &&
      chatPinsLib.read(TEST_ROOT).length === 0 && messages.some((m) => m.includes('already set to another program')))
    delete settings.claudeCode.claudeProcessWrapper
    await ext._test.onPageMessage({ type: 'unpinChat', id: '../../not-an-id' })
    check('the page can only unpin real chat ids', true)

    console.log('\n-- a short chat with no title yet: its first prompt is its title, as on its tab --')
    const HI = '7c9dd078-2222-4333-8444-a55566667777'
    const hiFile = path.join(projDir, HI + '.jsonl')
    fs.writeFileSync(hiFile, JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, sessionId: HI }) + '\n')
    const newest = new Date(Date.now() + 60000)
    fs.utimesSync(hiFile, newest, newest)
    const hiTab = { label: 'hi', input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }
    const closedHi = []
    vscode.window.tabGroups = { all: [{ tabs: [hiTab] }], close: async (tabs) => { closedHi.push(...tabs) } }
    liveRec(HI, 'idle', 2)
    executed.length = 0
    let askedHi = messages.length
    q.quick.push('hi'); q.quick.push('dana'); q.info.push('Pin and reopen')
    await registered['claudeswitcher.pinChat']()
    check('the question names it by its first prompt', messages.slice(askedHi).some((m) => m.includes('Pin "hi" to')), messages.slice(askedHi).join(' / '))
    check('its open tab is found and closed, and the chat reopened', closedHi.length === 1 && closedHi[0] === hiTab &&
      executed.some((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === HI))
    q.info.push('Unpin and reopen')
    await ext._test.onPageMessage({ type: 'unpinChat', id: HI })
    check('unpinned from the page', !chatPinsLib.read(TEST_ROOT).some((p) => p.id === HI))
    vscode.window.tabGroups = { all: [{ tabs: [hiTab, { label: 'hi', input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }] }], close: async (tabs) => { closedHi.push(...tabs) } }
    closedHi.length = 0
    executed.length = 0
    askedHi = messages.length
    q.quick.push('hi'); q.quick.push('dana'); q.info.push('Pin and reopen')
    await registered['claudeswitcher.pinChat']()
    check('two open chats with that title: "Pin and reopen" is not offered', !chatPinsLib.read(TEST_ROOT).some((p) => p.id === HI && p.name === 'dana') &&
      messages.slice(askedHi).some((m) => m.includes('Pin "hi" to') && m.includes('can\'t be sure which open tab is it')), messages.slice(askedHi).join(' / '))
    askedHi = messages.length
    q.quick.push('hi'); q.quick.push('dana'); q.info.push('Pin')
    await registered['claudeswitcher.pinChat']()
    check('two open chats with that title: no tab is closed, nothing reopened, and it says how to reopen it', closedHi.length === 0 &&
      !executed.some((e) => e.id === 'claude-vscode.editor.open') && messages.slice(askedHi).some((m) => m.includes('"hi" is pinned to') && m.includes('Reopen it by hand')),
      messages.slice(askedHi).join(' / '))
    check('and no "reopened" message', !messages.slice(askedHi).some((m) => m.includes('reopened on it')))
    check('the pin is kept', chatPinsLib.read(TEST_ROOT).some((p) => p.id === HI && p.name === 'dana'))
    fs.appendFileSync(hiFile, JSON.stringify({ type: 'last-prompt', lastPrompt: 'What account are you on?', sessionId: HI }) + '\n')
    const renamedTab = { label: 'What account are you on?', input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }
    vscode.window.tabGroups = { all: [{ tabs: [hiTab, renamedTab] }], close: async (tabs) => { closedHi.push(...tabs) } }
    closedHi.length = 0
    executed.length = 0
    await ext._test.onPageMessage({ type: 'reopenNow', id: HI })
    check('a chat its latest prompt renamed is found by that name and reopened (not another chat called "hi")',
      closedHi.length === 1 && closedHi[0] === renamedTab && executed.some((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === HI),
      JSON.stringify(closedHi.map((t) => t.label)))
    q.info.push('Unpin and reopen')
    await ext._test.onPageMessage({ type: 'unpinChat', id: HI })
    check('and unpinned again', !chatPinsLib.read(TEST_ROOT).some((p) => p.id === HI))
    delete vscode.window.tabGroups
    endRec(2)
    fs.rmSync(hiFile)

    console.log('\n-- 1.4: moving a pin, a chat that is replying, Reopen now --')
    const SESS = path.join(CLAUDE_DIR, 'sessions')
    fs.mkdirSync(SESS, { recursive: true })
    const busyFile = path.join(SESS, 'busy-1.json')
    const setBusy = (id, on) => { if (on) fs.writeFileSync(busyFile, JSON.stringify({ pid: process.pid, sessionId: id, status: 'busy', statusUpdatedAt: Date.now() })); else fs.rmSync(busyFile, { force: true }) }
    const setIdle = (id) => fs.writeFileSync(busyFile, JSON.stringify({ pid: process.pid, sessionId: id, status: 'idle', statusUpdatedAt: Date.now() }))
    signinQ.push({ email: 'finn@example.com', uuid: 'uuid-f', rt: 'RT-F', days: 30.5 })
    q.quick.push('Sign in to another account'); q.input.push({ value: 'Finn', color: 'green', icon: 'rocket' })
    q.warn.push({ value: 'No thank you', checked: false })
    await registered['claudeswitcher.globalAdd']()
    const finnCard = ext._test.pageState().accounts.find((a) => a.name === 'finn')
    check('a new account takes the look picked before the sign-in', finnCard && finnCard.label === 'Finn' && finnCard.color === 'green' && finnCard.icon === 'rocket',
      JSON.stringify(finnCard && [finnCard.label, finnCard.color, finnCard.icon]))
    check('and the offer is kept on', ext._test.pageState().prefs.askSecondLogin === true)
    givePinning('finn', 'finn@example.com', 'uuid-f', 'RT-FP', 25.5)
    chatPinsLib.set(TEST_ROOT, CHAT, 'dana', longTitle)
    await ext._test.onPageMessage({ type: 'movePin', id: CHAT, to: 'work' })
    check('a pin moves to any account whose login works, the active one too', chatPinsLib.read(TEST_ROOT)[0].name === 'work')
    executed.length = 0
    await ext._test.onPageMessage({ type: 'movePin', id: CHAT, to: 'finn' })
    check('Move to finn moves the pin', chatPinsLib.read(TEST_ROOT)[0].name === 'finn')
    check('a chat not open in a tab is not reopened', !executed.some((e) => e.id === 'claude-vscode.editor.open'))
    vscode.window.tabGroups = { all: [{ tabs: [chatTab] }], close: async () => {} }
    setBusy(CHAT, true)
    await ext._test.onPageMessage({ type: 'movePin', id: CHAT, to: 'dana' })
    let row = ext._test.pageState().chatPins.find((p) => p.id === CHAT)
    check('a chat that is replying waits: "Moves to dana when this reply finishes"', row && row.waiting === true && row.name === 'dana')
    check('and is not reopened yet', !executed.some((e) => e.id === 'claude-vscode.editor.open'))
    await ext._test.loginWatch()
    check('the login watch leaves it while it is still replying', ext._test.pageState().chatPins.find((p) => p.id === CHAT).waiting === true)
    setIdle(CHAT)
    await ext._test.fastTick()
    check('once the reply finished, it reopens on its account at the next 5-second check', executed.some((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === CHAT) &&
      ext._test.pageState().chatPins.find((p) => p.id === CHAT).waiting === false)
    executed.length = 0
    setBusy(CHAT, true)
    await ext._test.onPageMessage({ type: 'movePin', id: CHAT, to: 'finn' })
    await ext._test.onPageMessage({ type: 'reopenNow', id: CHAT })
    check('Reopen now reopens at once, mid-reply', executed.some((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === CHAT) &&
      ext._test.pageState().chatPins.find((p) => p.id === CHAT).waiting === false)
    setIdle(CHAT)
    delete vscode.window.tabGroups

    console.log('\n-- 1.5.0: unpinning a chat asks first and reopens it, as pinning does --')
    {
      const pinOf = () => { const p = chatPinsLib.read(TEST_ROOT).find((x) => x.id === CHAT); return p ? p.name : null }
      const opened = () => executed.filter((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === CHAT).length
      const repinFinn = async () => { chatPinsLib.set(TEST_ROOT, CHAT, 'finn', longTitle); await ext._test.syncPins() }
      const activeLabel = store.displayOf(TEST_ROOT, profiles.activeProfile(TEST_ROOT)).label
      const closedU = []
      vscode.window.tabGroups = { all: [{ tabs: [chatTab] }], close: async (t) => { closedU.push(...t) } }
      check('(set up: pinned to finn)', pinOf() === 'finn')
      executed.length = 0
      let before = messages.length
      q.info.push('Cancel')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      const asked = messages.slice(before).find((m) => m.includes('Unpin "' + longTitle + '"?'))
      check('Unpin asks first, naming the chat and where it goes back to', !!asked && asked.includes('It goes back to ' + activeLabel), messages.slice(before).join(' / '))
      check('cancel leaves the pin, the tab and the chat alone', pinOf() === 'finn' && closedU.length === 0 && opened() === 0)

      before = messages.length
      q.info.push('Unpin and reopen')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('its tab is open here: "Unpin and reopen", unpinned, its tab closed and the chat reopened',
        pinOf() === null && closedU.length === 1 && closedU[0] === chatTab && opened() === 1)
      check('and it says it reopened on the active account', messages.slice(before).some((m) => m.includes('is unpinned and reopened on ' + activeLabel)),
        messages.slice(before).join(' / '))
      check('the wrapper\'s list no longer has it', !wrapperList().split(/\r?\n/).includes('chat\t' + CHAT + '\tfinn'))

      await repinFinn()
      executed.length = 0; closedU.length = 0
      setBusy(CHAT, true)
      before = messages.length
      q.info.push('Unpin and reopen')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('a chat that is replying is unpinned at once, but not reopened mid-reply', pinOf() === null && opened() === 0 && closedU.length === 0)
      check('it says it reopens when the reply finishes, and offers Reopen now', messages.slice(before).some((m) => m.includes('reopens on ' + activeLabel + ' when this reply finishes')),
        messages.slice(before).join(' / '))
      await ext._test.fastTick()
      check('still replying: still not reopened', opened() === 0)
      setIdle(CHAT)
      before = messages.length
      await ext._test.fastTick()
      check('once the reply finished, it reopens on the active account', opened() === 1 && closedU.length === 1 &&
        messages.slice(before).some((m) => m.includes('finished its reply and reopened on ' + activeLabel)), messages.slice(before).join(' / '))

      delete vscode.window.tabGroups
      setBusy(CHAT, false)
      await repinFinn()
      executed.length = 0
      before = messages.length
      q.info.push('Unpin')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('its tab isn\'t open here: "Unpin", and nothing is reopened', pinOf() === null && opened() === 0 &&
        messages.slice(before).some((m) => m.includes('Unpin "' + longTitle + '"?') && m.includes('the next time you open it')))
      check('it says where it opens next time', messages.slice(before).some((m) => m.includes('is unpinned. It opens on ' + activeLabel + ' the next time')))

      await repinFinn()
      q.quick.push(longTitle); q.quick.push('Unpin this chat'); q.info.push('Cancel')
      await registered['claudeswitcher.pinChat']()
      check('the pin picker\'s Unpin this chat asks too, and cancel keeps the pin', pinOf() === 'finn')
      q.quick.push(longTitle); q.quick.push('Unpin this chat'); q.info.push('Unpin')
      await registered['claudeswitcher.pinChat']()
      check('confirmed, it unpins', pinOf() === null)

      const OTHER = '6b8cbf67-9999-4aaa-8bbb-dddddddddddd'
      const sameTab = { label: chatTab.label, input: chatTab.input }
      await repinFinn()
      vscode.window.tabGroups = { all: [{ tabs: [sameTab] }], close: async (t) => { closedU.push(...t) } }
      liveRec(OTHER, 'busy', 3, { name: longTitle + ' (branch)' })
      executed.length = 0; closedU.length = 0
      before = messages.length
      q.info.push('Unpin and reopen')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('S1: the pinned chat isn\'t running and another chat\'s tab shows its name: "Unpin and reopen" is not offered',
        pinOf() === 'finn' && messages.slice(before).some((m) => m.includes('Unpin "' + longTitle + '"?') && m.includes('the next time you open it')),
        messages.slice(before).join(' / '))
      q.info.push('Unpin')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('S1: unpinned, the other chat\'s tab never closed, nothing reopened', pinOf() === null && closedU.length === 0 &&
        !executed.some((e) => e.id === 'claude-vscode.editor.open'))
      await repinFinn()
      setIdle(CHAT)
      executed.length = 0; closedU.length = 0
      before = messages.length
      q.info.push('Unpin')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('S1: a second running chat with the same name: asked with "Unpin", not sure which tab is it',
        messages.slice(before).some((m) => m.includes('Unpin "' + longTitle + '"?') && m.includes('can\'t be sure which open tab is it')), messages.slice(before).join(' / '))
      check('S1: unpinned, no tab closed, nothing reopened, and it says to reopen it by hand, in the phone\'s words', pinOf() === null && closedU.length === 0 &&
        opened() === 0 && messages.slice(before).some((m) => m.includes('is unpinned, but VS Code couldn\'t be sure which open tab is it') && m.includes('Reopen it by hand')),
        messages.slice(before).join(' / '))
      endRec(3)
      await repinFinn()
      vscode.window.tabGroups = { all: [{ tabs: [chatTab, sameTab] }], close: async (t) => { closedU.push(...t) } }
      executed.length = 0; closedU.length = 0
      before = messages.length
      q.info.push('Unpin')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('S1: two open tabs with its name: unpinned, neither closed, nothing reopened', pinOf() === null && closedU.length === 0 && opened() === 0 &&
        messages.slice(before).some((m) => m.includes('Reopen it by hand')), messages.slice(before).join(' / '))
      delete vscode.window.tabGroups
      await repinFinn()
      before = messages.length
      q.info.push('Unpin')
      await ext._test.onPageMessage({ type: 'unpinChat', id: CHAT })
      check('S1: running in another window: the question says it keeps its login until it is reopened', pinOf() === null &&
        messages.slice(before).some((m) => m.includes('not in a tab here') && m.includes('until you reopen it')), messages.slice(before).join(' / '))
      setBusy(CHAT, false)
    }

    console.log('\n-- 1.5: pin and unpin a chat from the phone --')
    {
      const reqLib = require('../lib/requests.js')
      const reqDir = reqLib.dir(TEST_ROOT)
      const reqFiles = () => { try { return fs.readdirSync(reqDir).sort() } catch { return [] } }
      const pinOf = () => { const p = chatPinsLib.read(TEST_ROOT).find((x) => x.id === CHAT); return p ? p.name : null }
      const opened = () => executed.filter((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === CHAT).length
      const backdate = (id, ms) => {
        const f = reqLib.requestFile(TEST_ROOT, id)
        const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.at = Date.now() - ms; fs.writeFileSync(f, JSON.stringify(j))
      }
      const closed = []
      const reqTabs = (tabs) => { vscode.window.tabGroups = { all: [{ tabs }], close: async (t) => { closed.push(...t) } } }
      const recFile = (n) => path.join(SESS, 'phone-' + n + '.json')
      const setRec = (id, status, extra, n) => fs.writeFileSync(recFile(n || 1), JSON.stringify({ pid: process.pid, sessionId: id, status, statusUpdatedAt: Date.now(), ...(extra || {}) }))
      const dropRec = (n) => fs.rmSync(recFile(n || 1), { force: true })
      const activeLabel = store.displayOf(TEST_ROOT, profiles.activeProfile(TEST_ROOT)).label
      chatPinsLib.remove(TEST_ROOT, CHAT)
      await ext._test.syncPins()

      reqTabs([chatTab])
      setRec(CHAT, 'idle')
      executed.length = 0
      let before = messages.length
      let rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana', device: 'Phone' })
      check('the phone\'s request is accepted', rq.ok === true, JSON.stringify(rq))
      await ext._test.requestsTick()
      let res = reqLib.result(TEST_ROOT, rq.id)
      check('a request for a chat whose tab is open here is taken at once; idle, it is pinned and reopened',
        res && res.ok === true && res.state === 'reopened' && pinOf() === 'dana' && opened() === 1, JSON.stringify(res))
      check('the result says so in plain words', res && res.text.includes('"' + longTitle + '" is pinned to') && res.text.includes('reopened on it'), res && res.text)
      check('the wrapper\'s list has the pin', wrapperList().split(/\r?\n/).includes('chat\t' + CHAT + '\tdana'))
      check('the window tells the user it came from the phone', messages.slice(before).some((m) => m.includes('Pinned "' + longTitle + '" to') && m.includes('from another device.')),
        messages.slice(before).join(' / '))
      check('the request and its claim are gone, only the result is left', reqFiles().filter((f) => !f.startsWith('.alive-')).join() === rq.id + '.result.json', reqFiles().join())

      executed.length = 0
      setRec(CHAT, 'busy')
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'finn' })
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('a chat that is replying: "waiting", pin written, not reopened yet', res && res.state === 'waiting' && pinOf() === 'finn' && opened() === 0, JSON.stringify(res))
      check('the page shows it waiting', ext._test.pageState().chatPins.find((p) => p.id === CHAT).waiting === true)
      setRec(CHAT, 'idle')
      await ext._test.fastTick()
      check('once the reply finished, it reopens on its new account', opened() === 1 && ext._test.pageState().chatPins.find((p) => p.id === CHAT).waiting === false)
      check('the 5-second tick leaves this window\'s heartbeat for the hub', reqLib.alive(TEST_ROOT).some((w) => w.pid === process.pid))

      executed.length = 0
      closed.length = 0
      setRec(CHAT, 'waiting', { waitingFor: 'approve Edit' })
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana' })
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('a chat waiting on an approval counts as busy: "waiting", its tab not closed', res && res.state === 'waiting' && pinOf() === 'dana' && opened() === 0 && closed.length === 0,
        JSON.stringify(res))
      await ext._test.fastTick()
      check('and it is still not reopened while the approval waits', opened() === 0 && closed.length === 0)
      setRec(CHAT, 'idle')
      await ext._test.fastTick()
      check('once answered and idle, it reopens', opened() === 1 && closed.length === 1)
      executed.length = 0
      closed.length = 0
      setRec(CHAT, 'waiting', { waitingFor: 'input needed' })
      rq = reqLib.submit(TEST_ROOT, { kind: 'unpinChat', sessionId: CHAT })
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('unpin of a chat waiting on a question: unpinned, reopened only when it finishes', res && res.state === 'unpinned' && pinOf() === null && opened() === 0 &&
        closed.length === 0 && res.text.includes('when its current reply finishes'), JSON.stringify(res))
      setRec(CHAT, 'idle')
      await ext._test.fastTick()
      check('and then it reopens', opened() === 1 && closed.length === 1)
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'finn' })
      await ext._test.requestsTick()
      check('(pinned to finn again for what follows)', pinOf() === 'finn' && reqLib.result(TEST_ROOT, rq.id).state === 'reopened')

      executed.length = 0
      closed.length = 0
      setRec(CHAT, 'idle')
      setRec('6b8cbf67-9999-4aaa-8bbb-cccccccccccc', 'busy', { name: 'CLAUDE_CONFIG_DIR enviro and the made-up rest' }, 2)
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana' })
      await ext._test.requestsTick()
      check('a tab another running chat\'s name also matches is not taken as this chat\'s', reqLib.result(TEST_ROOT, rq.id) === null && closed.length === 0)
      backdate(rq.id, reqLib.CLAIM_ANY_MS + 1000)
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('after 10 seconds it is pinned, not reopened: "needs-reopen", the other chat\'s tab never closed',
        res && res.state === 'needs-reopen' && pinOf() === 'dana' && opened() === 0 && closed.length === 0 && res.text.includes('Reopen it by hand'), JSON.stringify(res))
      setRec('6b8cbf67-9999-4aaa-8bbb-cccccccccccc', 'idle', { name: 'CLAUDE_CONFIG_DIR enviro and the made-up rest' }, 2)
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'finn' })
      backdate(rq.id, reqLib.CLAIM_ANY_MS + 1000)
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('the same with the other chat idle: still not closed', res && res.state === 'needs-reopen' && opened() === 0 && closed.length === 0, JSON.stringify(res))
      dropRec(2)

      executed.length = 0
      reqTabs([chatTab, { label: chatTab.label, input: chatTab.input }])
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana' })
      await ext._test.requestsTick()
      check('two open tabs share its title: not sure which is it, so not taken at once', reqLib.result(TEST_ROOT, rq.id) === null)
      backdate(rq.id, reqLib.CLAIM_ANY_MS + 1000)
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('after 10 seconds: "needs-reopen", pinned, reopened by hand', res && res.state === 'needs-reopen' && pinOf() === 'dana' && opened() === 0 &&
        res.text.includes('Reopen it by hand'), JSON.stringify(res))

      delete vscode.window.tabGroups
      executed.length = 0
      chatPinsLib.remove(TEST_ROOT, CHAT)
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana' })
      backdate(rq.id, reqLib.CLAIM_ANY_MS + 1000)
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('running but shown in no tab here: after 10 seconds pinned, "needs-reopen"', res && res.state === 'needs-reopen' && pinOf() === 'dana' && opened() === 0, JSON.stringify(res))

      dropRec()
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'finn' })
      await ext._test.requestsTick()
      check('a chat no tab here shows is left alone at first', reqLib.result(TEST_ROOT, rq.id) === null && fs.existsSync(reqLib.requestFile(TEST_ROOT, rq.id)) && pinOf() === 'dana')
      backdate(rq.id, reqLib.CLAIM_ANY_MS + 1000)
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('after 10 seconds unclaimed, this window takes it: "pinned", no reopen', res && res.state === 'pinned' && pinOf() === 'finn' && opened() === 0, JSON.stringify(res))
      check('and the phone is told it moves the next time it opens', res && res.text.includes('the next time it opens'), res && res.text)

      reqTabs([chatTab])
      rq = reqLib.submit(TEST_ROOT, { kind: 'unpinChat', sessionId: CHAT })
      const other = process.ppid
      check('another window claims it first (the rename only one can win)', !!reqLib.claim(TEST_ROOT, rq.id, other) && !reqLib.claim(TEST_ROOT, rq.id, process.pid))
      await ext._test.requestsTick()
      check('so this window does nothing with it', pinOf() === 'finn' && reqLib.result(TEST_ROOT, rq.id) === null && opened() === 0)
      fs.rmSync(reqLib.claimFile(TEST_ROOT, rq.id, other), { force: true })

      setRec(CHAT, 'idle')
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana' })
      await Promise.all([ext._test.requestsTick(), ext._test.requestsTick()])
      check('two checks at once handle it once', opened() === 1 && reqLib.result(TEST_ROOT, rq.id).state === 'reopened')

      executed.length = 0
      before = messages.length
      rq = reqLib.submit(TEST_ROOT, { kind: 'unpinChat', sessionId: CHAT })
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('Unpin from the phone: unpinned and reopened', res && res.ok === true && res.state === 'unpinned' && pinOf() === null && opened() === 1 &&
        res.text.includes('reopened on ' + activeLabel + '.'), JSON.stringify(res))
      check('and the window says "Unpinned ... from another device."', messages.slice(before).some((m) => m.includes('Unpinned "' + longTitle + '" from another device.')))
      check('the wrapper\'s list drops it', !wrapperList().includes(CHAT))
      rq = reqLib.submit(TEST_ROOT, { kind: 'unpinChat', sessionId: CHAT })
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('Unpin of a chat that isn\'t pinned says so', res && res.ok === true && res.text.includes('wasn\'t pinned'), JSON.stringify(res))

      const seven = []
      for (let i = 0; i < 7; i++) seven.push(reqLib.submit(TEST_ROOT, { kind: 'unpinChat', sessionId: CHAT }).id)
      await ext._test.requestsTick()
      const answered = () => seven.filter((id) => reqLib.result(TEST_ROOT, id)).length
      check('seven requests at once: five are handled in one tick', answered() === 5, String(answered()))
      await ext._test.requestsTick()
      check('and the other two at the next', answered() === 7, String(answered()))

      const madeUpFolder = path.join(TEST_ROOT, 'made-up-project')
      store.setPin(TEST_ROOT, madeUpFolder, 'finn')
      setRec(CHAT, 'idle', { cwd: madeUpFolder })
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana' })
      await ext._test.requestsTick()
      executed.length = 0
      rq = reqLib.submit(TEST_ROOT, { kind: 'unpinChat', sessionId: CHAT })
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      const finnLabel = store.displayOf(TEST_ROOT, 'finn').label
      check('unpin in a pinned folder names the folder\'s account it reopens on', res && res.state === 'unpinned' && opened() === 1 &&
        res.text.includes('reopened on ' + finnLabel + ' (its folder\'s account)'), JSON.stringify(res))
      check('and the account it falls back to is the folder\'s', ext._test.fallbackAccount(CHAT).name === 'finn')
      store.setPin(TEST_ROOT, madeUpFolder, null)
      await ext._test.syncPins()
      check('without the folder pin it is the active account', ext._test.fallbackAccount(CHAT).name === profiles.activeProfile(TEST_ROOT))
      setRec(CHAT, 'idle')

      executed.length = 0
      const refused = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'work' })
      check('submit refuses an account with no pinning login', refused.ok === false && refused.reason === 'no-pinning-login', JSON.stringify(refused))
      const badId = 'abcdef0123456789'
      fs.writeFileSync(reqLib.requestFile(TEST_ROOT, badId), JSON.stringify({ v: 1, id: badId, kind: 'pinChat', sessionId: CHAT, account: 'nobody', from: 'hub', at: Date.now() }))
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, badId)
      check('a request for an account that isn\'t saved is answered ok:false, and nothing is pinned', res && res.ok === false && pinOf() === null && opened() === 0 &&
        res.text.includes('no saved account'), JSON.stringify(res))

      delete vscode.window.tabGroups
      rq = reqLib.submit(TEST_ROOT, { kind: 'pinChat', sessionId: CHAT, account: 'dana' })
      backdate(rq.id, reqLib.EXPIRE_MS + 1000)
      reqLib.sweep(TEST_ROOT)
      await ext._test.requestsTick()
      res = reqLib.result(TEST_ROOT, rq.id)
      check('an expired request is answered "expired" and never acted on', res && res.ok === false && res.state === 'expired' && pinOf() === null, JSON.stringify(res))
      dropRec()
      fs.rmSync(reqDir, { recursive: true, force: true })
    }
    chatPinsLib.remove(TEST_ROOT, CHAT)

    console.log('\n-- 1.4: Sign in again on the card --')
    signinQ.push({ email: 'finn@example.com', uuid: 'uuid-f', rt: 'RT-F2', days: 0.5 })
    await ext._test.onPageMessage({ type: 'relogin', name: 'finn' })
    si = signins[signins.length - 1]
    check('Sign in again fills in the account\'s email', si.o.email === 'finn@example.com')
    check('the new login is main', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'finn').loginExpiresAt) - 0.5) < 0.1)
    check('the previous main went to pinning, as it lasts longer', Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'finn').expiresAt) - 30.5) < 0.1)
    check('and the notice says so', messages.some((m) => /^INFO: Finn is signed in again\..*previous login now keeps its pinned chats/.test(m)))
    signinQ.push({ email: 'zed@example.com', uuid: 'uuid-z', rt: 'RT-Z', days: 30 })
    q.warn.push(undefined)
    await ext._test.onPageMessage({ type: 'relogin', name: 'finn' })
    check('signing in as someone else changes nothing, and says so', messages.some((m) => m.startsWith('WARN: That\'s a different account')) &&
      !profiles.exists(TEST_ROOT, 'zed') && Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'finn').loginExpiresAt) - 0.5) < 0.1)
    check('no sign-in folder is left behind', !fs.readdirSync(path.join(TEST_ROOT, 'accounts')).some((n) => n.startsWith('.signin-')))
    signinQ.push({ email: 'yan@example.com', uuid: 'uuid-y', rt: 'RT-Y', days: 30.5 })
    q.warn.push({ value: 'Add it as its own account' }, { value: 'Done' })
    await ext._test.onPageMessage({ type: 'relogin', name: 'finn' })
    check('Sign in again as an account not saved: "Add it as its own account" adds it', profiles.exists(TEST_ROOT, 'yan') &&
      Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'finn').loginExpiresAt) - 0.5) < 0.1)
    check('and leaves no sign-in folder', !fs.readdirSync(path.join(TEST_ROOT, 'accounts')).some((n) => n.startsWith('.signin-')))
    q.warn.length = 0
    profiles.remove(TEST_ROOT, 'yan')

    console.log('\n-- 1.4: the last-day exchange --')
    store.setPin(TEST_ROOT, OTHER, 'finn')
    const INUSE = loginsLib.inUseDir(TEST_ROOT)
    fs.mkdirSync(INUSE, { recursive: true })
    fs.writeFileSync(path.join(INUSE, process.pid + '.json'), JSON.stringify({ pid: process.pid, name: 'finn', sessionId: 'chat-on-finn' }))
    setBusy('chat-on-finn', true)
    await ext._test.loginWatch()
    check('no exchange while a chat on the account is replying', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'finn').loginExpiresAt) - 0.5) < 0.1)
    setBusy('chat-on-finn', false)
    fs.rmSync(path.join(INUSE, process.pid + '.json'), { force: true })
    q.info.push('Not now')
    await ext._test.loginWatch()
    await tick()
    check('then the logins swap: main has the long one', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'finn').loginExpiresAt) - 30.5) < 0.1)
    check('and pinning the short one', Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'finn').expiresAt) - 0.5) < 0.1)
    check('with a notice afterwards', messages.some((m) => /^INFO: Finn's main login was on its last day, so it quietly swapped places/.test(m)))
    check('the last-day swap is logged with the account', actLib.list(TEST_ROOT, { limit: 500 }).entries.some((e) => e.kind === 'lastday' && e.accountLabel === 'Finn'))
    check('the wrapper list has the new pinning end date', wrapperList().split('\n').some((l) => {
      const [k, n, at] = l.split('\t')
      return k === 'login' && n === 'finn' && Math.abs(daysOf(Number(at)) - 0.5) < 0.1
    }))

    store.setPin(TEST_ROOT, OTHER, null)

    console.log('\n-- 1.4: reminders --')
    givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-D9', 2.5)
    store.setPin(TEST_ROOT, OTHER, 'dana')
    let before = messages.length
    await ext._test.loginWatch()
    await tick()
    check('with pockets, a pinning login with pins gets no reminder', !messages.slice(before).some((m) => /dana's pinning login ends in/.test(m)))
    ext._test.setPockets({ supported: () => false })
    before = messages.length
    q.info.push('Not now')
    await ext._test.loginWatch()
    await tick()
    const remind = (from) => messages.slice(from).filter((m) => /dana's pinning login ends in 2 days/.test(m))
    check('3 days before a pinning login with pins ends: a reminder', remind(before).length === 1 && remind(before)[0].startsWith('INFO: '))
    before = messages.length
    await ext._test.loginWatch()
    await tick()
    check('Not now: not again the same day', remind(before).length === 0)
    const unsnooze = () => { const st = loginsLib.readReminderState(TEST_ROOT); st.snoozed = {}; loginsLib.writeReminderState(TEST_ROOT, st) }
    unsnooze()
    before = messages.length
    q.info.push('Don\'t ask again')
    await ext._test.loginWatch()
    await tick()
    check('a day later it comes back', remind(before).length === 1)
    unsnooze()
    before = messages.length
    await ext._test.loginWatch()
    await tick()
    check('Don\'t ask again: never again for that login', remind(before).length === 0)
    givePinning('finn', 'finn@example.com', 'uuid-f', 'RT-FP2', 2.5)
    before = messages.length
    await ext._test.loginWatch()
    await tick()
    check('a pinning login with nothing pinned gets no reminder', !messages.slice(before).some((m) => /Finn's pinning login/.test(m)))
    store.setPin(TEST_ROOT, OTHER, null)

    ext._test.setPockets(null)
    console.log('\n-- 1.4: 1.3 window logins become pinning logins --')
    await loginsLib.remove(TEST_ROOT, 'finn')
    const fwdir = windowsLib.prepare(TEST_ROOT, 'finn')
    fs.writeFileSync(path.join(fwdir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'finn@example.com', accountUuid: 'uuid-f' } }))
    credstore.write(fwdir, { claudeAiOauth: { accessToken: 'AT-EW', refreshToken: 'RT-FW', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + 12.5 * DAY } })
    check('the window folder\'s sessions/ is the shared one (a link)', windowsLib.isLink(path.join(fwdir, 'sessions')))
    const sharedRec = path.join(fs.realpathSync(path.join(fwdir, 'sessions')), process.pid + '.json')
    fs.writeFileSync(sharedRec, JSON.stringify({ pid: process.pid, sessionId: 'x' }))
    fs.mkdirSync(path.join(fwdir, 'ide'), { recursive: true })
    const lockFile = path.join(fwdir, 'ide', '45678.lock')
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, workspaceFolders: [] }))
    await ext._test.startupLogins()
    check('a window login whose window is still open (a live lock in its ide/) is left for later', fs.existsSync(fwdir) && !loginsLib.readMeta(TEST_ROOT, 'finn'))
    fs.rmSync(lockFile, { force: true })
    fs.writeFileSync(path.join(fwdir, 'ide', process.pid + '.lock'), JSON.stringify({ workspaceFolders: [] }))
    await ext._test.startupLogins()
    check('a chat running elsewhere (in the shared sessions) doesn\'t hold it back', !fs.existsSync(fwdir) && !!loginsLib.readMeta(TEST_ROOT, 'finn'))
    fs.rmSync(sharedRec, { force: true })
    const em = loginsLib.readMeta(TEST_ROOT, 'finn')
    check('otherwise it becomes the account\'s pinning login', em && Math.abs(daysOf(em.expiresAt) - 12.5) < 0.1 && loginsLib.hasLogin(TEST_ROOT, 'finn'), JSON.stringify(em))
    check('and its window folder is gone', !fs.existsSync(fwdir))

    console.log('\n-- a sign-in folder still in use is removed once its program has closed --')
    const sdir = path.join(TEST_ROOT, 'accounts', '.signin-harness1')
    fs.mkdirSync(sdir, { recursive: true })
    credstore.write(sdir, { claudeAiOauth: { accessToken: 'AT-SI', refreshToken: 'RT-SI', expiresAt: Date.now() + 3600e3 } })
    const holder = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 900)'], { cwd: sdir, stdio: 'ignore' })
    const holderGone = new Promise((r) => holder.on('exit', r))
    await new Promise((r) => setTimeout(r, 250))
    ext._test.setSigninDropRetryMs([1200, 1500])
    ext._test.dropSigninDir(sdir)
    check('its login goes at once', !credstore.exists(sdir))
    if (process.platform === 'win32') check('on Windows the folder waits while the program runs in it', fs.existsSync(sdir))
    await holderGone
    await new Promise((r) => setTimeout(r, 1500))
    check('and is removed once the program has closed', !fs.existsSync(sdir))
    ext._test.setSigninDropRetryMs(null)

    console.log('\n-- 1.4: Remote Control and Artifacts in pinned chats --')
    const setFile = path.join(TEST_ROOT, 'pinning', 'finn.settings.json')
    await ext._test.onPageMessage({ type: 'remote', name: 'finn', on: false })
    check('Remote Control off writes the pinned chats\' settings file', fs.existsSync(setFile) && readJson(setFile).disableRemoteControl === true)
    await ext._test.onPageMessage({ type: 'artifacts', name: 'finn', on: false })
    check('Artifacts off adds to it', readJson(setFile).enableArtifact === false && readJson(setFile).disableRemoteControl === true)
    check('with the deny rules for publishing to claude.ai', JSON.stringify(readJson(setFile).permissions) === JSON.stringify({ deny: require('../lib/artifacts').DENY }))
    await ext._test.onPageMessage({ type: 'remote', name: 'finn', on: true })
    await ext._test.onPageMessage({ type: 'artifacts', name: 'finn', on: true })
    check('it never turns anything on, and is removed when nothing is off', !fs.existsSync(setFile))
    fs.writeFileSync(path.join(TEST_ROOT, 'pinning', 'gone.settings.json'), '{"disableRemoteControl":true}')
    ext._test.writePinnedSettings('finn')
    check('nothing restricted: still no file', !fs.existsSync(setFile))

    console.log('\n-- 1.4: Check everything --')
    givePinning('finn', 'finn@example.com', 'uuid-f', 'RT-FP3', 0.5)
    const checking = ext._test.checkAll()
    let cAsk = null
    for (let i = 0; i < 300 && !(cAsk && cAsk.spec.done); i++) { await tick(); cAsk = ext._test.openAsks().find((a) => a.spec.kind === 'checks') }
    check('Check everything shows its results in a checks pop-up', cAsk && cAsk.spec.done && cAsk.spec.items.length > 2, cAsk && JSON.stringify(cAsk.spec).slice(0, 300))
    const items = (cAsk && cAsk.spec.items) || []
    check('it has a row for each account\'s main login', ext._test.pageState().accounts.filter((a) => typeof a.loginExpiresAt === 'number').every((a) => items.some((x) => x.label === a.label + ': main login')),
      items.map((x) => x.label + '=' + x.status).join('; '))
    check('the pin wrapper has rows', items.some((x) => /^Pin wrapper: /.test(x.label)))
    const finnRow = items.findIndex((x) => x.label === 'Finn: pinning login')
    check('a pinning login running out has a fix', finnRow >= 0 && items[finnRow].status !== 'ok' && items[finnRow].fix === 'Sign in again',
      finnRow >= 0 ? JSON.stringify(items[finnRow]) : 'no row')
    signinQ.push({ email: 'finn@example.com', uuid: 'uuid-f', rt: 'RT-F3', days: 20.5 })
    q.warn.push({ value: 'Done' })
    if (cAsk) await ext._test.onPageMessage({ type: 'answer', id: cAsk.id, value: 'fix', index: finnRow })
    await checking
    await tick()
    check('its fix signs a pinning login in', Math.abs(daysOf((loginsLib.readMeta(TEST_ROOT, 'finn') || {}).expiresAt) - 20.5) < 0.1)

    console.log('\n-- 1.4: main ended while a chat was replying --')
    store.setPin(TEST_ROOT, OTHER, 'finn')
    profiles.updateCredentials(TEST_ROOT, 'finn', { claudeAiOauth: { accessToken: 'AT-FE', refreshToken: 'RT-FE', expiresAt: Date.now() - 7200e3, refreshTokenExpiresAt: Date.now() - 3600e3 } })
    fs.mkdirSync(INUSE, { recursive: true })
    fs.writeFileSync(path.join(INUSE, process.pid + '.json'), JSON.stringify({ pid: process.pid, name: 'finn', sessionId: 'chat-on-finn2' }))
    setBusy('chat-on-finn2', true)
    before = messages.length
    q.warn.push('Not now')
    await ext._test.loginWatch()
    await tick()
    const endedNotice = (from) => messages.slice(from).filter((m) => /^WARN: Finn's main login has ended\. Its pinning login takes over as soon as no chat on Finn is replying/.test(m))
    check('main ended while a chat replies: a notice that the pinning login takes over when no chat is replying', endedNotice(before).length === 1, messages.slice(before).join(' / '))
    check('one notice, not two: no "main login has ended" reminder as well', !messages.slice(before).some((m) => /Finn's main login has ended\. Sign in again/.test(m)))
    check('nothing swapped yet', loginsLib.hasLogin(TEST_ROOT, 'finn') && Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'finn').expiresAt) - 20.5) < 0.1)
    before = messages.length
    await ext._test.loginWatch()
    await tick()
    check('and it isn\'t said again', endedNotice(before).length === 0 && !messages.slice(before).some((m) => /Finn's main login has ended/.test(m)))
    fs.writeFileSync(busyFile, JSON.stringify({ pid: 99999999, sessionId: 'chat-on-finn2', status: 'busy', statusUpdatedAt: Date.now() }))
    fs.rmSync(path.join(INUSE, process.pid + '.json'), { force: true })
    before = messages.length
    q.info.push('Not now')
    await ext._test.loginWatch()
    await tick()
    check('a "busy" session file whose process has ended doesn\'t hold it up', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'finn').loginExpiresAt) - 20.5) < 0.1)
    check('it went through the exchange: the ended main is in the pinning slot, marked retired',
      loginsLib.hasLogin(TEST_ROOT, 'finn') && (loginsLib.readMeta(TEST_ROOT, 'finn') || {}).retired === true)
    check('a retired login is no pinning login: the wrapper ignores it', loginsLib.info(TEST_ROOT, 'finn') === null && loginsLib.wrapperLogin(TEST_ROOT, 'finn') === null)
    check('the page shows the account needs a pinning login', !(ext._test.pageState().accounts.find((a) => a.name === 'finn') || {}).pinning)
    check('the notice says so in plain words', messages.slice(before).some((m) => /^INFO: Finn's main login had ended, so its pinning login is now the main login, good for about 20 days\. Finn needs a new pinning login: until you add one/.test(m)),
      messages.slice(before).join(' / '))
    check('no notice about an ended pinning login', !messages.slice(before).some((m) => /Finn's pinning login has ended/.test(m)))
    before = messages.length
    await ext._test.loginWatch()
    await tick()
    check('and no reminder about the retired login later', !messages.slice(before).some((m) => /Finn's (pinning|main) login/.test(m)), messages.slice(before).join(' / '))
    fs.rmSync(busyFile, { force: true })
    store.setPin(TEST_ROOT, OTHER, null)

    console.log('\n-- 1.4: the first-run checklist --')
    await ext._test.onPageMessage({ type: 'checklistDone' })
    check('Done hides it for good', ext._test.pageState().checklist === false)

    console.log('\n-- 1.4: Claude Code\'s own /login --')
    ext._test.setIdentityDelayMs(10)
    await ext._test.loginChangeTick()
    const liveWho = () => (readJson(LIVE_CFG).oauthAccount || {}).emailAddress
    const whoBefore = liveWho()
    const activeBefore = profiles.activeProfile(TEST_ROOT)
    const DANA_PIN = loginsLib.dirFor(TEST_ROOT, 'dana')
    const chatLogin = (dir, email, uuid, rt, days) => {
      nextKeychainSecond()
      const login = { claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + days * DAY } }
      if (dir) credstore.write(dir, login); else writeLive(login)
      const cfg = readJson(LIVE_CFG)
      cfg.oauthAccount = { emailAddress: email, accountUuid: uuid, organizationName: 'Acme' }
      fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
    }
    givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-DP0', 2.5)
    await ext._test.loginChangeTick()
    before = messages.length
    chatLogin(DANA_PIN, 'dana@example.com', 'uuid-d', 'RT-DP1', 50.5)
    await ext._test.loginChangeTick()
    check('/login in a pinned chat as the same account: the new pinning login is kept',
      Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'dana').expiresAt) - 50.5) < 0.1 && credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-DP1')
    check('and says so', messages.slice(before).some((m) => /^INFO: A chat pinned to dana signed in to dana again/.test(m)), messages.slice(before).join(' / '))
    check('the account in use is put back in ~/.claude.json', liveWho() === whoBefore && profiles.activeProfile(TEST_ROOT) === activeBefore, liveWho())
    before = messages.length
    await ext._test.loginChangeTick()
    check('looked at once only', messages.length === before)
    store.setPin(TEST_ROOT, OTHER, 'dana')
    await ext._test.syncPins()
    await ext._test.loginChangeTick()
    {
      const m = loginsLib.readMeta(TEST_ROOT, 'dana')
      m.signedInAt = Date.now() - 6 * 3600e3
      fs.writeFileSync(loginsLib.metaFile(TEST_ROOT, 'dana'), JSON.stringify(m))
    }
    const rnMeta = loginsLib.readMeta(TEST_ROOT, 'dana')
    const rnEnd = rnMeta.expiresAt + 37
    const rnIdentity = JSON.stringify(readJson(LIVE_CFG).oauthAccount)
    before = messages.length
    nextKeychainSecond()
    credstore.write(DANA_PIN, { claudeAiOauth: { accessToken: 'AT-DP1r', refreshToken: 'RT-DP1r', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: rnEnd } })
    {
      const cfg = readJson(LIVE_CFG)
      cfg.oauthAccount = { ...cfg.oauthAccount, organizationName: 'Dana Merged Org', displayName: 'Dana' }
      fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
    }
    await ext._test.loginChangeTick()
    await tick()
    const rnAfter = loginsLib.readMeta(TEST_ROOT, 'dana') || {}
    check('a pinned chat renewing its pinning login (end 37 ms later) is not a /login: nothing held, nothing asked',
      !loginsLib.foreignOf(TEST_ROOT, 'dana') && !messages.slice(before).some((m) => /^(WARN|INFO):/.test(m)), messages.slice(before).join(' / '))
    check('its meta follows the new end date quietly, signed-in time and the rest unchanged',
      rnAfter.expiresAt === rnEnd && rnAfter.signedInAt === rnMeta.signedInAt && rnAfter.accountUuid === rnMeta.accountUuid && rnAfter.email === rnMeta.email,
      JSON.stringify(rnAfter))
    check('the wrapper\'s list keeps dana\'s login line, with the new end date',
      wrapperList().split('\n').some((l) => { const f = l.split('\t'); return f[0] === 'login' && f[1] === 'dana' && f[2] === String(Math.floor(rnEnd)) }), wrapperList())
    check('the fields the renewal merged into ~/.claude.json are put back to the active account\'s', JSON.stringify(readJson(LIVE_CFG).oauthAccount) === rnIdentity,
      JSON.stringify(readJson(LIVE_CFG).oauthAccount))
    before = messages.length
    await ext._test.loginChangeTick()
    check('and nothing more the next time', messages.length === before && credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-DP1r')
    store.setPin(TEST_ROOT, OTHER, null)
    await ext._test.syncPins()
    q.warn.push('Add it as its own account', { value: 'Done', text: 'Zed' })
    chatLogin(DANA_PIN, 'zed@example.com', 'uuid-z', 'RT-ZP', 30.5)
    await ext._test.loginChangeTick()
    check('/login in a pinned chat as someone else: it is taken out of dana\'s pinning folder',
      !loginsLib.readMeta(TEST_ROOT, 'dana') && !loginsLib.hasLogin(TEST_ROOT, 'dana'))
    check('with a warning', messages.some((m) => /^WARN: A chat pinned to dana signed in as zed@example.com, which isn't dana/.test(m)))
    check('"Add it as its own account" adds it', profiles.exists(TEST_ROOT, 'zed') && ext._test.pageState().accounts.some((a) => a.name === 'zed' && a.label === 'Zed'))
    check('dana now needs a pinning login', (ext._test.pageState().accounts.find((a) => a.name === 'dana') || {}).pinning === null)
    check('the account in use is put back again', liveWho() === whoBefore, liveWho())
    check('no sign-in folder is left over', !fs.readdirSync(path.join(TEST_ROOT, 'accounts')).some((n) => n.startsWith('.signin-')))

    const M1CHAT = '6b8cbf67-2222-4333-8444-955566667777'
    const m1Title = 'Refactor the billing module'
    givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-DP3', 20.5)
    store.setPin(TEST_ROOT, OTHER, 'dana')
    chatPinsLib.set(TEST_ROOT, M1CHAT, 'dana', m1Title)
    await ext._test.syncPins()
    await ext._test.loginChangeTick()
    const danaLine = () => wrapperList().split('\n').some((l) => l.split('\t')[0] === 'login' && l.split('\t')[1] === 'dana')
    check('(before: the wrapper list has dana\'s login line)', danaLine())
    fs.mkdirSync(INUSE, { recursive: true })
    fs.writeFileSync(path.join(INUSE, process.pid + '.json'), JSON.stringify({ pid: process.pid, name: 'dana', sessionId: M1CHAT }))
    vscode.window.tabGroups = { all: [{ tabs: [{ label: m1Title, input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }] }], close: async () => {} }
    setBusy(M1CHAT, true)
    executed.length = 0
    before = messages.length
    q.warn.push('Discard it')
    chatLogin(DANA_PIN, 'zed@example.com', 'uuid-z', 'RT-ZP2', 30.5)
    await ext._test.loginChangeTick()
    await tick()
    check('another account\'s /login: the login is not moved while its chat runs', credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-ZP2')
    check('but it is no pinning login: dana\'s login line is out of the wrapper list at once', !danaLine(), wrapperList())
    check('and dana needs a pinning login', (ext._test.pageState().accounts.find((a) => a.name === 'dana') || {}).pinning === null)
    check('the chat on it waits for its reply: "reopens on the active account when this reply finishes"',
      messages.slice(before).some((m) => /^INFO: "Refactor the billing module" runs on a login that isn't dana's, so it reopens on the active account when this reply finishes/.test(m)) &&
      !executed.some((e) => e.id === 'claude-vscode.editor.open'), messages.slice(before).join(' / '))
    check('the choice waits for it', ext._test.takeoutsPending().includes('dana'))
    await ext._test.fastTick()
    check('still replying: nothing moves', credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-ZP2' && !executed.some((e) => e.id === 'claude-vscode.editor.open'))
    credstore.write(DANA_PIN, { claudeAiOauth: { accessToken: 'AT-x', refreshToken: 'RT-ZP2b', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: credstore.read(DANA_PIN).claudeAiOauth.refreshTokenExpiresAt } })
    before = messages.length
    await ext._test.loginChangeTick()
    check('its chat renewing it is not a new /login', messages.length === before && !danaLine())
    const heldEnd = loginsLib.foreignOf(TEST_ROOT, 'dana').expiresAt
    nextKeychainSecond()
    credstore.write(DANA_PIN, { claudeAiOauth: { accessToken: 'AT-y', refreshToken: 'RT-ZP2c', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: heldEnd + 25 } })
    {
      const cfg = readJson(LIVE_CFG)
      cfg.oauthAccount = { ...cfg.oauthAccount }
      fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
    }
    before = messages.length
    await ext._test.loginChangeTick()
    await tick()
    check('its chat renewing it with an end date a few ms later: still held, no new question, its end date followed',
      messages.slice(before).filter((m) => /^(WARN|INFO):/.test(m)).length === 0 && !danaLine() && (loginsLib.foreignOf(TEST_ROOT, 'dana') || {}).expiresAt === heldEnd + 25,
      messages.slice(before).join(' / '))
    setBusy(M1CHAT, false)
    await ext._test.fastTick()
    check('the reply finished: the chat reopens (on the active account)', executed.some((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === M1CHAT))
    check('while its old process runs, the login stays', credstore.read(DANA_PIN) && credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-ZP2c')
    fs.rmSync(path.join(INUSE, process.pid + '.json'), { force: true })
    await ext._test.fastTick()
    await tick()
    check('then "Discard it" deletes it', !loginsLib.hasLogin(TEST_ROOT, 'dana') && !loginsLib.readMeta(TEST_ROOT, 'dana') && !ext._test.takeoutsPending().includes('dana'))
    q.info.length = 0
    delete vscode.window.tabGroups
    chatPinsLib.remove(TEST_ROOT, M1CHAT)

    const activeNow = profiles.activeProfile(TEST_ROOT)
    const activeWho = profiles.savedWho(TEST_ROOT, activeNow)
    givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-DP4', 20.5)
    await ext._test.loginChangeTick()
    before = messages.length
    q.warn.push(undefined)
    chatLogin(DANA_PIN, activeWho.email, activeWho.accountUuid, 'RT-AP', 33.5)
    await ext._test.loginChangeTick()
    await tick()
    check('/login in a pinned chat as the active account: a different account from dana, so not dana\'s pinning login',
      activeNow !== 'dana' && (ext._test.pageState().accounts.find((a) => a.name === 'dana') || {}).pinning === null && !danaLine(), activeNow)
    check('with the warning, offering it to the active account', messages.slice(before).some((m) => /^WARN: A chat pinned to dana signed in as .*: use it as .*'s pinning login\?/.test(m)), messages.slice(before).join(' / '))
    check('ignored: the login stays with its chat', credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-AP' && !ext._test.takeoutsPending().includes('dana'))
    check('the account in use is still the active one', profiles.activeProfile(TEST_ROOT) === activeNow)

    before = messages.length
    q.warn.push(undefined)
    await ext._test.startupLogins()
    await tick()
    check('after a reload, the held login asks again with its choices',
      messages.slice(before).filter((m) => /^WARN: A chat pinned to dana signed in as .*: use it as .*'s pinning login\?/.test(m)).length === 1, messages.slice(before).join(' / '))
    check('ignored again: still held, still no pinning login', credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-AP' && !!loginsLib.foreignOf(TEST_ROOT, 'dana') && !danaLine())
    before = messages.length
    await ext._test.startupLogins()
    await tick()
    check('asked once per window, not on every check', !messages.slice(before).some((m) => /signed in as .*which isn't dana/.test(m)))
    const heldMeta = loginsLib.readMeta(TEST_ROOT, 'dana')
    heldMeta.foreign.since = heldMeta.foreign.since + 1
    fs.writeFileSync(loginsLib.metaFile(TEST_ROOT, 'dana'), JSON.stringify(heldMeta))
    before = messages.length
    q.warn.push('Discard it')
    q.info.push('Not now')
    await ext._test.startupLogins()
    await tick()
    await tick()
    check('answered after a reload: "Discard it" deletes it (no chat runs on it now)',
      !loginsLib.hasLogin(TEST_ROOT, 'dana') && !loginsLib.readMeta(TEST_ROOT, 'dana') && !ext._test.takeoutsPending().includes('dana'), messages.slice(before).join(' / '))
    q.info.length = 0

    const lfEnd = givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-LF', 12.5)
    {
      const lm = loginsLib.readMeta(TEST_ROOT, 'dana')
      lm.foreign = { expiresAt: lfEnd, oauthAccount: { emailAddress: activeWho.email, accountUuid: activeWho.accountUuid }, since: Date.now() }
      lm.expiresAt = null
      fs.writeFileSync(loginsLib.metaFile(TEST_ROOT, 'dana'), JSON.stringify(lm))
    }
    await ext._test.loginChangeTick()
    before = messages.length
    q.warn.push('Keep it as dana\'s pinning login')
    q.info.push('OK')
    await ext._test.startupLogins()
    await tick()
    await tick()
    const lfAsk = messages.slice(before).filter((m) => /^WARN: /.test(m))
    check('a held login left over from 1.4.0/1.4.1 that reads as the active account: asked to keep it as dana\'s, not to give it to the active account',
      lfAsk.length === 1 && /Keep it as dana's pinning login\?/.test(lfAsk[0]) && !/use it as|Add .* as an account of its own/.test(lfAsk[0]), lfAsk.join(' / '))
    const lfMeta = loginsLib.readMeta(TEST_ROOT, 'dana') || {}
    check('"Keep it" makes it dana\'s pinning login again, with dana\'s own identity',
      !loginsLib.foreignOf(TEST_ROOT, 'dana') && lfMeta.expiresAt === lfEnd && lfMeta.accountUuid === 'uuid-d' && lfMeta.email === 'dana@example.com' &&
      credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-LF', JSON.stringify(lfMeta))
    check('and the wrapper\'s list has dana\'s login line again', danaLine(), wrapperList())
    q.info.length = 0
    q.warn.length = 0

    const F3CHAT = '7d9e0a11-3333-4444-8555-a66677778888'
    const f3Title = 'Write the release notes'
    const zedLogin = { claudeAiOauth: { accessToken: 'AT-ZP3', refreshToken: 'RT-ZP3', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + 30.5 * DAY } }
    credstore.write(DANA_PIN, zedLogin)
    await loginsLib.holdForeign(TEST_ROOT, 'dana', { expiresAt: profiles.loginExpiresAt(zedLogin), oauthAccount: { emailAddress: 'zed@example.com', accountUuid: 'uuid-z' } })
    await ext._test.loginChangeTick()
    chatPinsLib.set(TEST_ROOT, F3CHAT, 'dana', f3Title)
    fs.mkdirSync(INUSE, { recursive: true })
    const f3Marker = path.join(INUSE, process.pid + '.json')
    fs.writeFileSync(f3Marker, JSON.stringify({ pid: process.pid, name: 'dana', sessionId: F3CHAT }))
    vscode.window.tabGroups = { all: [{ tabs: [{ label: f3Title, input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }] }], close: async () => {} }
    setBusy(F3CHAT, true)
    executed.length = 0
    before = messages.length
    signinQ.push({ email: 'dana@example.com', uuid: 'uuid-d', rt: 'RT-D6', days: 3.5 })
    q.warn.push({ value: 'Done', checked: false })
    const f3Open = () => executed.some((e) => e.id === 'claude-vscode.editor.open' && e.args[0] === F3CHAT)
    const adding = ext._test.onPageMessage({ type: 'addPinning', name: 'dana' })
    await tick()
    await tick()
    check('Add account for pinning while a chat runs on a held login: the new login waits, the held one stays',
      credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-ZP3' && !!loginsLib.foreignOf(TEST_ROOT, 'dana'))
    check('and says so', messages.slice(before).some((m) => /^INFO: dana's new pinning login goes in once the chats on the login zed@example\.com have reopened/.test(m)),
      messages.slice(before).join(' / '))
    check('its chat waits for its reply', !f3Open())
    setBusy(F3CHAT, false)
    await ext._test.fastTick()
    check('the reply finished: the chat reopens', f3Open())
    check('while its old process runs, still nothing is written', credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-ZP3')
    fs.rmSync(f3Marker, { force: true })
    await ext._test.fastTick()
    await adding
    await tick()
    check('then the held login goes and the new pinning login goes in', credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-D6' &&
      !loginsLib.foreignOf(TEST_ROOT, 'dana') && Math.abs(daysOf((loginsLib.readMeta(TEST_ROOT, 'dana') || {}).expiresAt) - 3.5) < 0.1)
    check('with no "needs a new pinning login" notice in between', !messages.slice(before).some((m) => /was discarded/.test(m)), messages.slice(before).join(' / '))
    q.info.length = 0
    delete vscode.window.tabGroups
    chatPinsLib.remove(TEST_ROOT, F3CHAT)
    givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-AP', 33.5)
    await ext._test.loginChangeTick()

    before = messages.length
    nextKeychainSecond()
    credstore.write(DANA_PIN, { claudeAiOauth: { accessToken: 'AT-DP5', refreshToken: 'RT-DP5', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + 44.5 * DAY } })
    const old = new Date(Date.now() - 60000)
    fs.utimesSync(LIVE_CFG, old, old)
    await ext._test.loginChangeTick()
    check('"can\'t tell who signed in": kept as dana\'s pinning login', Math.abs(daysOf((loginsLib.readMeta(TEST_ROOT, 'dana') || {}).expiresAt) - 44.5) < 0.1 && danaLine())
    check('and logged', messages.slice(before).some((m) => /didn't change within .* taken as the same account/.test(m)), messages.slice(before).join(' / '))
    store.setPin(TEST_ROOT, OTHER, null)

    givePinning('dana', 'dana@example.com', 'uuid-d', 'RT-DP2', 2.5)
    store.setPin(TEST_ROOT, OTHER, 'dana')
    profiles.updateCredentials(TEST_ROOT, 'dana', { claudeAiOauth: { accessToken: 'AT-DM', refreshToken: 'RT-DM', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + 40.5 * DAY } })
    await ext._test.loginChangeTick()
    before = messages.length
    chatLogin(null, 'dana@example.com', 'uuid-d', 'RT-DL', 45.5)
    await ext._test.loginChangeTick()
    check('plain /login as a saved account: kept as its main login', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 45.5) < 0.1 &&
      profiles.readPayload(TEST_ROOT, 'dana').credentials.claudeAiOauth.refreshToken === 'RT-DL')
    check('the previous main keeps its pins going', Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'dana').expiresAt) - 40.5) < 0.1 &&
      credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-DM')
    check('and says so', messages.slice(before).some((m) => /^INFO: Claude Code signed in as dana\. Switcher kept that fresh login.*previous login now keeps/.test(m)), messages.slice(before).join(' / '))
    before = messages.length
    await ext._test.loginChangeTick()
    check('nothing more the next time', messages.length === before)
    check('(dana is the active account now)', profiles.activeProfile(TEST_ROOT) === 'dana')
    before = messages.length
    chatLogin(null, 'dana@example.com', 'uuid-d', 'RT-DL2', 55.5)
    await ext._test.loginChangeTick()
    check('plain /login on the active account: main is renewed', Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt) - 55.5) < 0.1 &&
      profiles.readPayload(TEST_ROOT, 'dana').credentials.claudeAiOauth.refreshToken === 'RT-DL2')
    check('its old saved copy (maybe out of date) is not moved to pinning', credstore.read(DANA_PIN).claudeAiOauth.refreshToken === 'RT-DM' &&
      Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'dana').expiresAt) - 40.5) < 0.1)
    check('and the notice says nothing about a previous login', messages.slice(before).some((m) => /^INFO: Claude Code signed in as dana\. Switcher kept that fresh login/.test(m)) &&
      !messages.slice(before).some((m) => /previous login now keeps/.test(m)), messages.slice(before).join(' / '))
    {
      const liveNow = credstore.read(null).claudeAiOauth
      const savedBefore = profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt
      before = messages.length
      nextKeychainSecond()
      writeLive({ claudeAiOauth: { ...liveNow, accessToken: 'AT-DL2r', refreshToken: 'RT-DL2r', refreshTokenExpiresAt: liveNow.refreshTokenExpiresAt + 37 } })
      await ext._test.loginChangeTick()
      check('Claude Code renewing the main login (end date 37 ms later) is not a /login: no notice, nothing saved over',
        !messages.slice(before).some((m) => /^(INFO|WARN):/.test(m)) && profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt === savedBefore, messages.slice(before).join(' / '))
    }
    {
      const liveWas = credstore.read(null)
      const cfgWas = readJson(LIVE_CFG)
      const workRt = () => ((profiles.readPayload(TEST_ROOT, 'work').credentials || {}).claudeAiOauth || {}).refreshToken
      const workWas = workRt()
      const aged = (file, ms) => { const t = (Date.now() - ms) / 1000; fs.utimesSync(file, t, t) }
      const workEnd = profiles.readMeta(TEST_ROOT, 'work').loginExpiresAt
      const zDays = typeof workEnd === 'number' ? Math.max(70.5, Math.ceil((workEnd - Date.now()) / DAY) + 30.5) : 70.5
      const diag = () => {
        const s = profiles.liveSnapshot()
        return JSON.stringify({ named: profiles.findSameAccount(TEST_ROOT, s, null), line: profiles.lineNamesLive(TEST_ROOT, s, 'work'), workEnd, liveEnd: profiles.loginExpiresAt(s.credentials) })
      }
      const pinnedChatLog = /^OUT: .*\/login: the line may be a pinned chat's; not saved \(it names "work"\)/
      chatLogin(null, 'quinn@example.com', 'uuid-q', 'RT-Z1', zDays)
      await ext._test.loginChangeTick()
      const note = path.join(loginsLib.inUseDir(TEST_ROOT), '910001.json')
      fs.mkdirSync(path.dirname(note), { recursive: true })
      fs.writeFileSync(note, JSON.stringify({ v: 1, name: 'work', pid: process.pid, sessionId: null, cwd: null, startedAt: Date.now() }))
      {
        const cfg = readJson(LIVE_CFG)
        cfg.oauthAccount = { emailAddress: 'work@example.com', accountUuid: 'uuid-w', organizationName: 'Acme' }
        fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
      }
      setLiveChangedAt(Date.now() - 60e3)
      aged(LIVE_CFG, 30e3)
      before = messages.length
      await ext._test.loginChangeTick()
      check('a pinned chat of work starting just after a /login no saved account holds: not saved as work\'s, and the log says why',
        workRt() === workWas && messages.slice(before).some((m) => pinnedChatLog.test(m)), workRt() + ' / ' + diag() + ' / ' + messages.slice(before).join(' / '))
      fs.writeFileSync(note, JSON.stringify({ v: 1, name: 'work', pid: process.pid, sessionId: null, cwd: null, startedAt: Date.now() - 2 * 3600e3 }))
      before = messages.length
      nextKeychainSecond()
      const zNow = credstore.read(null).claudeAiOauth
      writeLive({ claudeAiOauth: { ...zNow, accessToken: 'AT-Z2', refreshToken: 'RT-Z2', refreshTokenExpiresAt: zNow.refreshTokenExpiresAt + 37 } })
      await ext._test.loginChangeTick()
      check('an unsaved live login renewed after a pinned chat wrote work\'s account: not saved as work\'s (looked at again a moment later)',
        workRt() === workWas && !messages.slice(before).some((m) => /^INFO: Claude Code signed in/.test(m)), workRt() + ' / ' + diag() + ' / ' + messages.slice(before).join(' / '))
      setLiveChangedAt(Date.now() - 20e3)
      await ext._test.loginChangeTick()
      check('nor once that moment has passed, and the log says why', workRt() === workWas &&
        messages.slice(before).some((m) => pinnedChatLog.test(m)), workRt() + ' / ' + diag() + ' / ' + messages.slice(before).join(' / '))
      fs.rmSync(note, { force: true })
      nextKeychainSecond()
      writeLive(liveWas)
      fs.writeFileSync(LIVE_CFG, JSON.stringify(cfgWas))
      await ext._test.loginChangeTick()
    }
    store.setPin(TEST_ROOT, OTHER, null)

    console.log('\n-- 1.4.2: two accounts signed in back to back, and changes while a pinned renewal waits --')
    {
      const breeDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cs-bree-'))
      writeSignin(breeDir, { email: 'bree@example.com', uuid: 'uuid-b', rt: 'RT-B', days: 30 })
      profiles.importFromDir(TEST_ROOT, 'bree', breeDir)
      const danaEnd = profiles.readMeta(TEST_ROOT, 'dana').loginExpiresAt
      profiles.updateCredentials(TEST_ROOT, 'bree', { claudeAiOauth: { accessToken: 'AT-B', refreshToken: 'RT-B', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: danaEnd + 40e3 } })
      await ext._test.loginChangeTick()
      const liveEnd = credstore.read(null).claudeAiOauth.refreshTokenExpiresAt
      check('(set up: dana is active, its live end drifted, bree\'s saved end 40 s after dana\'s)', profiles.activeProfile(TEST_ROOT) === 'dana' &&
        liveEnd !== danaEnd && loginsLib.sameLoginEnd(liveEnd, danaEnd) && loginsLib.sameLoginEnd(liveEnd, profiles.readMeta(TEST_ROOT, 'bree').loginExpiresAt))
      const liveUuid = () => (readJson(LIVE_CFG).oauthAccount || {}).accountUuid
      const WORK_PIN = loginsLib.dirFor(TEST_ROOT, 'work')
      const workEnd = givePinning('work', 'work@example.com', 'uuid-w', 'RT-WP', 20.5)
      await ext._test.loginChangeTick()
      before = messages.length
      nextKeychainSecond()
      credstore.write(WORK_PIN, { claudeAiOauth: { accessToken: 'AT-WPr', refreshToken: 'RT-WPr', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: workEnd + 25 } })
      {
        const cfg = readJson(LIVE_CFG)
        cfg.oauthAccount = { ...cfg.oauthAccount, displayName: 'Work' }
        fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
      }
      await ext._test.loginChangeTick()
      await tick()
      check('a pinned renewal with two accounts\' ends within 2 minutes: ~/.claude.json is put back to dana (the active account), not bree',
        liveUuid() === 'uuid-d' && !readJson(LIVE_CFG).oauthAccount.displayName && profiles.activeProfile(TEST_ROOT) === 'dana' &&
        loginsLib.readMeta(TEST_ROOT, 'work').expiresAt === workEnd + 25, JSON.stringify(readJson(LIVE_CFG).oauthAccount) + ' / ' + messages.slice(before).join(' / '))
      await ext._test.onPageMessage({ type: 'switch', name: 'work' })
      check('a switch away then saves the live login under dana, not bree',
        profiles.readPayload(TEST_ROOT, 'dana').credentials.claudeAiOauth.refreshToken === 'RT-DL2r' &&
        profiles.readPayload(TEST_ROOT, 'bree').credentials.claudeAiOauth.refreshToken === 'RT-B',
        profiles.readPayload(TEST_ROOT, 'dana').credentials.claudeAiOauth.refreshToken + ' / ' + profiles.readPayload(TEST_ROOT, 'bree').credentials.claudeAiOauth.refreshToken)
      await ext._test.onPageMessage({ type: 'switch', name: 'dana' })
      await ext._test.loginChangeTick()

      ext._test.setIdentityDelayMs(5000)
      const renewWork = async (rt, plus) => {
        const end = loginsLib.readMeta(TEST_ROOT, 'work').expiresAt
        nextKeychainSecond()
        credstore.write(WORK_PIN, { claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: end + plus } })
        const t = ext._test.loginChangeTick()
        for (let i = 0; i < 200 && loginsLib.readMeta(TEST_ROOT, 'work').expiresAt !== end + plus; i++) await new Promise((r) => setTimeout(r, 10))
        return { t, end: end + plus }
      }
      before = messages.length
      const r1 = await renewWork('RT-WPr2', 11)
      chatLogin(null, 'bree@example.com', 'uuid-b', 'RT-BL', 60.5)
      await r1.t
      check('a /login as another account elsewhere while a pinned renewal waits is not undone', loginsLib.readMeta(TEST_ROOT, 'work').expiresAt === r1.end &&
        liveUuid() === 'uuid-b', JSON.stringify(readJson(LIVE_CFG).oauthAccount) + ' / ' + messages.slice(before).join(' / '))
      await ext._test.loginChangeTick()
      check('and its login is saved as bree\'s, not dana\'s', profiles.readPayload(TEST_ROOT, 'bree').credentials.claudeAiOauth.refreshToken === 'RT-BL' &&
        profiles.readPayload(TEST_ROOT, 'dana').credentials.claudeAiOauth.refreshToken === 'RT-DL2r')
      await ext._test.onPageMessage({ type: 'switch', name: 'dana' })
      await ext._test.loginChangeTick()
      {
        const p = profiles.readPayload(TEST_ROOT, 'work')
        profiles.updateCredentials(TEST_ROOT, 'work', { claudeAiOauth: { ...p.credentials.claudeAiOauth, refreshTokenExpiresAt: Date.now() + 9.5 * DAY } })
      }
      before = messages.length
      const r2 = await renewWork('RT-WPr3', 13)
      {
        const p = profiles.readPayload(TEST_ROOT, 'work')
        writeLive(p.credentials)
        const cfg = readJson(LIVE_CFG)
        Object.assign(cfg, p.identity)
        fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
      }
      await r2.t
      check('a switch from another window while a pinned renewal waits is not undone', loginsLib.readMeta(TEST_ROOT, 'work').expiresAt === r2.end &&
        liveUuid() === 'uuid-w' && profiles.activeProfile(TEST_ROOT) === 'work', JSON.stringify(readJson(LIVE_CFG).oauthAccount) + ' / ' + messages.slice(before).join(' / '))
      await ext._test.loginChangeTick()
      await ext._test.onPageMessage({ type: 'switch', name: 'dana' })
      await ext._test.loginChangeTick()
      {
        const danaRt = profiles.readPayload(TEST_ROOT, 'dana').credentials.claudeAiOauth.refreshToken
        before = messages.length
        const r3 = await renewWork('RT-WPr4', 17)
        chatLogin(null, 'work@example.com', 'uuid-w', 'RT-WL1', 40.5)
        await r3.t
        check('a /login as the pinned account elsewhere while its pinned renewal waits is not undone', loginsLib.readMeta(TEST_ROOT, 'work').expiresAt === r3.end &&
          liveUuid() === 'uuid-w', JSON.stringify(readJson(LIVE_CFG).oauthAccount) + ' / ' + messages.slice(before).join(' / '))
        await ext._test.loginChangeTick()
        check('and its login is saved as work\'s, not dana\'s, and work shows as the account in use',
          profiles.readPayload(TEST_ROOT, 'work').credentials.claudeAiOauth.refreshToken === 'RT-WL1' &&
          profiles.readPayload(TEST_ROOT, 'dana').credentials.claudeAiOauth.refreshToken === danaRt &&
          profiles.activeProfile(TEST_ROOT) === 'work' && liveUuid() === 'uuid-w' &&
          !messages.slice(before).some((m) => /signed in as Dana/i.test(m)), messages.slice(before).join(' / '))
        await ext._test.onPageMessage({ type: 'switch', name: 'dana' })
        await ext._test.loginChangeTick()
      }
      ext._test.setIdentityDelayMs(10)

      {
        givePinning('work', 'work@example.com', 'uuid-w', 'RT-WPold', 3.5)
        const pm = profiles.readMeta(TEST_ROOT, 'work')
        pm.signedInAt = Date.now() - 5 * DAY
        profiles.writeMeta(TEST_ROOT, 'work', pm)
        const movedSignedIn = pm.signedInAt
        await ext._test.loginChangeTick()
        before = messages.length
        chatLogin(null, 'work@example.com', 'uuid-w', 'RT-WL2', 50.5)
        await ext._test.loginChangeTick()
        const mm = loginsLib.readMeta(TEST_ROOT, 'work') || {}
        check('a login moved into pinning by a /login keeps its own sign-in time',
          credstore.read(WORK_PIN).claudeAiOauth.refreshToken === 'RT-WL1' && mm.signedInAt === movedSignedIn &&
          Math.abs(profiles.readMeta(TEST_ROOT, 'work').signedInAt - Date.now()) < 60e3, JSON.stringify(mm) + ' / ' + messages.slice(before).join(' / '))
        await ext._test.onPageMessage({ type: 'switch', name: 'dana' })
        await ext._test.loginChangeTick()
        before = messages.length
        const end = loginsLib.readMeta(TEST_ROOT, 'work').expiresAt
        nextKeychainSecond()
        credstore.write(WORK_PIN, { claudeAiOauth: { accessToken: 'AT-WL1r', refreshToken: 'RT-WL1r', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: end + 30 } })
        {
          const cfg = readJson(LIVE_CFG)
          cfg.oauthAccount = { ...cfg.oauthAccount, displayName: 'Work' }
          fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
        }
        await ext._test.loginChangeTick()
        await tick()
        const after = loginsLib.readMeta(TEST_ROOT, 'work') || {}
        check('and its renewal minutes after the move is followed quietly, not held as the active account\'s',
          !after.foreign && after.expiresAt === end + 30 && liveUuid() === 'uuid-d' && !messages.slice(before).some((m) => /^WARN:/.test(m)),
          JSON.stringify(after) + ' / ' + messages.slice(before).join(' / '))
      }

      const freshEnd = givePinning('work', 'work@example.com', 'uuid-w', 'RT-WP3', 25.5)
      {
        const m = loginsLib.readMeta(TEST_ROOT, 'work')
        m.signedInAt = Date.now() - 30e3
        fs.writeFileSync(loginsLib.metaFile(TEST_ROOT, 'work'), JSON.stringify(m))
      }
      await ext._test.loginChangeTick()
      before = messages.length
      q.warn.push(undefined)
      nextKeychainSecond()
      credstore.write(WORK_PIN, { claudeAiOauth: { accessToken: 'AT-BP', refreshToken: 'RT-BP', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: freshEnd + 50e3 } })
      {
        const cfg = readJson(LIVE_CFG)
        cfg.oauthAccount = { emailAddress: 'bree@example.com', accountUuid: 'uuid-b', organizationName: 'Acme' }
        fs.writeFileSync(LIVE_CFG, JSON.stringify(cfg))
      }
      await ext._test.loginChangeTick()
      await tick()
      check('a /login as another account within 2 minutes of the pinning sign-in is not taken for a renewal: held, and asked',
        ((loginsLib.foreignOf(TEST_ROOT, 'work') || {}).oauthAccount || {}).accountUuid === 'uuid-b' &&
        messages.slice(before).some((m) => /^WARN: A chat pinned to .* signed in as bree@example\.com/.test(m)), messages.slice(before).join(' / '))
      check('and the active account is put back in ~/.claude.json', liveUuid() === 'uuid-d')
      dropPinning('work')
      await ext._test.loginChangeTick()

      const workLabel = (ext._test.pageState().accounts.find((a) => a.name === 'work') || {}).label
      const oldEnd = givePinning('work', 'work@example.com', 'uuid-w', 'RT-WL', 12.5)
      const oldSignedIn = Date.now() - 17.5 * DAY
      const writeHold = (m) => fs.writeFileSync(loginsLib.metaFile(TEST_ROOT, 'work'), JSON.stringify(m))
      writeHold({ ...loginsLib.readMeta(TEST_ROOT, 'work'), signedInAt: oldSignedIn, expiresAt: null,
        foreign: { expiresAt: oldEnd, oauthAccount: { emailAddress: 'bree@example.com', accountUuid: 'uuid-b' }, since: Date.now() - 2 * DAY } })
      await ext._test.loginChangeTick()
      before = messages.length
      q.warn.push('Keep it as ' + workLabel + '\'s pinning login')
      q.info.push('OK')
      await ext._test.startupLogins()
      await tick()
      await tick()
      const sw = messages.slice(before).filter((m) => /^WARN: /.test(m))
      check('a leftover hold after a switch: still asked to keep it as work\'s, not to give it to bree',
        sw.length === 1 && /Keep it as .*'s pinning login\?/.test(sw[0]) && !/use it as/.test(sw[0]), sw.join(' / '))
      const kept = loginsLib.readMeta(TEST_ROOT, 'work') || {}
      check('"Keep it" keeps the login\'s own sign-in time', !kept.foreign && kept.expiresAt === oldEnd && kept.accountUuid === 'uuid-w' && kept.signedInAt === oldSignedIn,
        JSON.stringify(kept))
      q.info.length = 0
      q.warn.length = 0
      nextKeychainSecond()
      credstore.write(WORK_PIN, { claudeAiOauth: { accessToken: 'AT-BG', refreshToken: 'RT-BG', expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + 30 * DAY } })
      writeHold({ ...loginsLib.readMeta(TEST_ROOT, 'work'), signedInAt: Date.now() - 10 * DAY, expiresAt: null,
        foreign: { expiresAt: Date.now() + 30 * DAY, oauthAccount: { emailAddress: 'bree@example.com', accountUuid: 'uuid-b' }, since: Date.now() } })
      await ext._test.loginChangeTick()
      before = messages.length
      q.warn.push(undefined)
      await ext._test.startupLogins()
      await tick()
      const gw = messages.slice(before).filter((m) => /^WARN: /.test(m))
      check('a leftover hold of a real sign-in as bree is still offered to bree', gw.length === 1 && /use it as .*'s pinning login\?/.test(gw[0]), gw.join(' / '))
      q.warn.length = 0
      const leftover = async (end, since, signedInAt, who) => {
        nextKeychainSecond()
        credstore.write(WORK_PIN, { claudeAiOauth: { accessToken: 'AT-LO', refreshToken: 'RT-LO' + since, expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: end } })
        writeHold({ ...loginsLib.readMeta(TEST_ROOT, 'work'), signedInAt, expiresAt: null, foreign: { expiresAt: end, oauthAccount: who, since } })
        await ext._test.loginChangeTick()
        before = messages.length
        q.warn.push(undefined)
        await ext._test.startupLogins()
        await tick()
        q.warn.length = 0
        return messages.slice(before).filter((m) => /^WARN: /.test(m))
      }
      const BREE = { emailAddress: 'bree@example.com', accountUuid: 'uuid-b' }
      const DANA = { emailAddress: 'dana@example.com', accountUuid: 'uuid-d' }
      const KEEP = /Keep it as .*'s pinning login\?/, USE = /use it as .*'s pinning login\?/
      const s8 = Date.now() - 10 * DAY
      let lw = await leftover(s8 + 30 * DAY, s8 + 8 * 3600e3, s8, BREE)
      check('a leftover hold 8 hours after the sign-in, after a switch: asked to keep it as work\'s', lw.length === 1 && KEEP.test(lw[0]) && !USE.test(lw[0]), lw.join(' / '))
      lw = await leftover(s8 + 30 * DAY + 5, s8 + 8 * 3600e3 + 5, s8, DANA)
      check('a leftover hold 8 hours after the sign-in, no switch: asked to keep it as work\'s', lw.length === 1 && KEEP.test(lw[0]) && !USE.test(lw[0]), lw.join(' / '))
      lw = await leftover(Date.now() + 12.5 * DAY, Date.now() - 2 * DAY, Date.now() - 5 * DAY, DANA)
      check('a leftover hold of a login moved into pinning (sign-in time = move time), no switch: asked to keep it as work\'s',
        lw.length === 1 && KEEP.test(lw[0]) && !USE.test(lw[0]), lw.join(' / '))
      lw = await leftover(Date.now() + 30 * DAY, Date.now() - 1000, Date.now() - 10 * DAY, DANA)
      check('a leftover hold of a real sign-in as the active account still asks the old question', lw.length === 1 && USE.test(lw[0]), lw.join(' / '))
      dropPinning('work')
      profiles.remove(TEST_ROOT, 'bree')
      fs.rmSync(breeDir, { recursive: true, force: true })
      await ext._test.loginChangeTick()
    }

    console.log('\n-- 1.4: Forget removes the pinning login and its settings --')
    await ext._test.onPageMessage({ type: 'remote', name: 'finn', on: false })
    q.warn.length = 0
    q.warn.push('Forget')
    await ext._test.onPageMessage({ type: 'forget', name: 'finn' })
    check('the account is gone', !profiles.exists(TEST_ROOT, 'finn'), messages.slice(-2).join(' / '))
    check('the confirm said it deletes the pinning login, and what loses its pin (S36)', messages.some((m) => /^WARN: Forget Finn\? This deletes its saved login and its pinning login\.( Its .* lose(s)? their pin.*\.)? Your chats/.test(m)), messages.join(' / ').slice(-600))
    check('the 1.3 window login command is gone', !registered['claudeswitcher.windowLogin'])
    check('with its pinning login and its settings file', !loginsLib.readMeta(TEST_ROOT, 'finn') && !loginsLib.hasLogin(TEST_ROOT, 'finn') && !fs.existsSync(setFile))

    done14(run14.c)
    delete process.env.CLAUDE_CONFIG_DIR
    vscode.workspace.workspaceFolders = []
  }

  console.log('\n-- an account\'s only login becomes its pinning login (Use this login for pinning) --')
  {
    const liveWas = readLive()
    const cfgWas = fs.existsSync(LIVE_CFG) ? fs.readFileSync(LIVE_CFG, 'utf8') : null
    const mine = ['mp-a', 'mp-b', 'mp-c', 'mp-d']
    const saveLive = (name, email, uuid, rt, days) => {
      nextKeychainSecond()
      writeLive({ claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3600e3, refreshTokenExpiresAt: Date.now() + days * DAY } })
      const prev = fs.existsSync(LIVE_CFG) ? readJson(LIVE_CFG) : {}
      fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...prev, oauthAccount: { emailAddress: email, organizationName: 'Acme', accountUuid: uuid } }))
      profiles.capture(TEST_ROOT, name)
    }
    const savedRt = (name) => { const c = profiles.readPayload(TEST_ROOT, name).credentials; return c && c.claudeAiOauth ? c.claudeAiOauth.refreshToken : null }
    const pinRt = (name) => { const c = credstore.read(loginsLib.dirFor(TEST_ROOT, name)); return c && c.claudeAiOauth ? c.claudeAiOauth.refreshToken : null }
    const card = (name) => ext._test.pageState().accounts.find((a) => a.name === name)
    try {
      ext._test.setMoveVerifyMs(0)
      q.warn.length = 0
      saveLive('mp-a', 'alex@example.com', 'uuid-ma', 'RT-MA', 20.5)
      saveLive('mp-c', 'casey@example.com', 'uuid-mc', 'RT-MC', 25.5)
      saveLive('mp-b', 'blair@example.com', 'uuid-mb', 'RT-MB', 30.5)
      ext._test.refreshAll()
      check('the page data says an account is not pinning only before the move', card('mp-a') && card('mp-a').pinningOnly === false)

      let before = messages.length
      q.warn.push({ value: 'Cancel' })
      await ext._test.onPageMessage({ type: 'mainToPinning', name: 'mp-a' })
      check('Cancel on the confirm moves nothing', savedRt('mp-a') === 'RT-MA' && !pinRt('mp-a') && !profiles.pinningOnly(TEST_ROOT, 'mp-a'))
      before = messages.length
      q.warn.push({ value: 'Use for pinning' })
      await ext._test.onPageMessage({ type: 'mainToPinning', name: 'mp-a' })
      const asked = messages.slice(before).filter((m) => m.startsWith('WARN: Use this login for pinning? | '))
      check('the confirm says the login moves to pinning and the account can\'t be active until signed in again',
        asked.length === 1 && /'s login moves to pinning: chats and folders can be pinned to it without a second sign-in\. .* can't be the active account until you sign it in again\.$/.test(asked[0]), asked.join(' / '))
      check('the move: the login is in the pinning slot and no longer saved as main (one holder)',
        pinRt('mp-a') === 'RT-MA' && savedRt('mp-a') === null && profiles.pinningOnly(TEST_ROOT, 'mp-a'))
      check('its pinning login lasts as long as the login did', Math.abs(daysOf(loginsLib.readMeta(TEST_ROOT, 'mp-a').expiresAt) - 20.5) < 0.1)
      check('the live login is untouched', readLive().claudeAiOauth.refreshToken === 'RT-MB' && profiles.activeProfile(TEST_ROOT) === 'mp-b')
      const mpFolder = path.join(TEST_ROOT, 'mp-folder')
      store.setPin(TEST_ROOT, mpFolder, 'mp-a')
      await ext._test.syncPins()
      check('pinned to, the wrapper list has its pinning login', wrapperList().split('\n').some((l) => l.split('\t')[0] === 'login' && l.split('\t')[1] === 'mp-a'))
      store.setPin(TEST_ROOT, mpFolder, null)
      await ext._test.syncPins()
      check('a notice says it is pinning only now', messages.slice(before).some((m) => /^INFO: .* is now used for pinning only\. Chats and folders pinned to it run on its login for about 20 days\. Sign it in again to switch to it\.$/.test(m)))
      const ca = card('mp-a')
      check('the page data: pinning only, with its pinning login and no main end date', ca && ca.pinningOnly === true && ca.pinning && ca.loginExpiresAt === null, JSON.stringify(ca && { p: ca.pinningOnly, pin: ca.pinning, m: ca.loginExpiresAt }))
      const row = trackerLib.snapshot(TEST_ROOT).find((r) => r.name === 'mp-a')
      check('the tracker\'s row says pinning only', row && row.pinningOnly === true)
      const inPicker = (items) => (items.find((i) => i.name === 'mp-a') || {}).description || ''
      check('the command-palette pickers mark it "pinning only", as the hover does', /^pinning only {2}· {2}/.test(inPicker(ext._test.globalItems())) &&
        /^pinning only {2}· {2}/.test(inPicker(ext._test.accountItems(null))) && !/pinning only/.test((ext._test.globalItems().find((i) => i.name === 'mp-b') || {}).description || ''),
      inPicker(ext._test.globalItems()) + ' / ' + inPicker(ext._test.accountItems(null)))

      before = messages.length
      await ext._test.onPageMessage({ type: 'switch', name: 'mp-a', confirmed: true })
      check('a switch to it is refused, and says it needs a sign-in first', readLive().claudeAiOauth.refreshToken === 'RT-MB' &&
        messages.slice(before).some((m) => /^INFO: .* is used for pinning only, so it can't be the active account until it is signed in again\.$/.test(m)))
      const lim = (p) => ({ percent: p, resetsAt: iso(3600e3) })
      check('"most room" never names it', trackerLib.mostRoom([{ name: 'mp-a', pinningOnly: true, session: lim(1), weekly: lim(1) },
        { name: 'x', session: lim(60), weekly: lim(60) }]).name === 'x')
      const waiting = {}
      const rb = require('../lib/cards.js').roomBack([{ name: 'mp-a', pinningOnly: true, rawSession: { percent: 100, resets_at: iso(-60e3) }, fetchedAtMs: Date.now() }], waiting, {}, Date.now())
      check('"has room again" never offers it', rb.fire.length === 0 && !('mp-a' in waiting))
      before = messages.length
      await ext._test.onPageMessage({ type: 'mainToPinning', name: 'mp-a' })
      check('asked again: nothing to do, no pop-up', !messages.slice(before).some((m) => /^WARN: /.test(m)) && pinRt('mp-a') === 'RT-MA')

      before = messages.length
      await ext._test.loginWatch()
      await tick()
      check('the login watch leaves it as it is', pinRt('mp-a') === 'RT-MA' && savedRt('mp-a') === null &&
        !messages.slice(before).some((m) => /mp-a.*main login|Alex.*main login/i.test(m)), messages.slice(before).join(' / '))

      const liveB = readLive()
      const asB = () => fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...readJson(LIVE_CFG), oauthAccount: { emailAddress: 'blair@example.com', organizationName: 'Acme', accountUuid: 'uuid-mb' } }))
      const slotWas = credstore.read(loginsLib.dirFor(TEST_ROOT, 'mp-a'))
      const wroteOver = (from) => messages.slice(from).filter((m) => /wrote it over Claude Code's login/.test(m))
      store.recordLive(TEST_ROOT, 'mp-b', undefined, 'seen')

      before = messages.length
      nextKeychainSecond()
      writeLive({ claudeAiOauth: { ...slotWas.claudeAiOauth, accessToken: 'AT-MBF', refreshToken: 'RT-MBF', expiresAt: slotWas.claudeAiOauth.expiresAt + 60e3,
        refreshTokenExpiresAt: slotWas.claudeAiOauth.refreshTokenExpiresAt + 60e3 } })
      await ext._test.loginChangeTick()
      check('Demo B: a fresh sign-in a minute after the moved login\'s is not taken for it: the slot left alone, the new login live, no notice',
        savedRt('mp-b') !== null && pinRt('mp-a') === 'RT-MA' && savedRt('mp-a') === null && readLive().claudeAiOauth.refreshToken === 'RT-MBF' &&
        wroteOver(before).length === 0, String(savedRt('mp-b')) + ' / ' + messages.slice(before).join(' / '))
      profiles.updateCredentials(TEST_ROOT, 'mp-b', liveB)
      nextKeychainSecond()
      writeLive(liveB)
      await ext._test.loginChangeTick()

      const renewedA = { claudeAiOauth: { ...slotWas.claudeAiOauth, accessToken: 'AT-MAW', refreshToken: 'RT-MAW', expiresAt: slotWas.claudeAiOauth.expiresAt + 3600e3 } }
      before = messages.length
      nextKeychainSecond()
      writeLive(renewedA)
      await ext._test.loginChangeTick()
      const told = wroteOver(before)
      check('Demo A: nothing moved (the slot keeps its copy, the renewed one stays live)', pinRt('mp-a') === 'RT-MA' && readLive().claudeAiOauth.refreshToken === 'RT-MAW' &&
        readJson(LIVE_CFG).oauthAccount.accountUuid === 'uuid-mb', String(pinRt('mp-a')))
      check('Demo A: saved as neither account\'s main login', savedRt('mp-a') === null && profiles.pinningOnly(TEST_ROOT, 'mp-a') && savedRt('mp-b') === 'RT-MB', String(savedRt('mp-b')))
      check('Demo A: one notice, in words, with a way out', told.length === 1 &&
        /^WARN: A chat still on mp-a's pinning login renewed it and wrote it over Claude Code's login, so chats may be signed out until you set it right: choose Sign in mp-a for pinning, and run \/login once as mp-b in a chat that isn't pinned\. Switcher changed nothing\.$/.test(told[0]), told.join(' / '))
      const toldBtn = warnButtons.filter((w) => /wrote it over Claude Code's login/.test(w.m)).pop()
      check('Demo A: the notice\'s button is the one its words name', !!toldBtn && toldBtn.b.length === 1 && toldBtn.b[0] === 'Sign in mp-a for pinning' &&
        toldBtn.m.includes('choose ' + toldBtn.b[0] + ','), JSON.stringify(toldBtn))
      before = messages.length
      nextKeychainSecond()
      writeLive({ claudeAiOauth: { ...renewedA.claudeAiOauth, accessToken: 'AT-MAW2', refreshToken: 'RT-MAW2' } })
      await ext._test.loginChangeTick()
      check('Demo A: renewed again, or another window: nothing more done or said', pinRt('mp-a') === 'RT-MA' && savedRt('mp-b') === 'RT-MB' &&
        savedRt('mp-a') === null && wroteOver(before).length === 0)
      {
        const slotNew = { claudeAiOauth: { ...slotWas.claudeAiOauth, accessToken: 'AT-MAN', refreshToken: 'RT-MAN', refreshTokenExpiresAt: Date.now() + 30 * 86400e3 } }
        credstore.write(loginsLib.dirFor(TEST_ROOT, 'mp-a'), slotNew)
        const mbMeta = profiles.readMeta(TEST_ROOT, 'mp-b')
        profiles.writeMeta(TEST_ROOT, 'mp-b', { ...mbMeta, loginExpiresAt: slotWas.claudeAiOauth.refreshTokenExpiresAt - 86400e3 })
        nextKeychainSecond()
        writeLive({ claudeAiOauth: { ...renewedA.claudeAiOauth, accessToken: 'AT-MAW3', refreshToken: 'RT-MAW3', expiresAt: renewedA.claudeAiOauth.expiresAt + 7200e3 } })
        before = messages.length
        await ext._test.loginChangeTick()
        check('M-A: mp-a signed in again for pinning, then renewed live again: still saved as neither account\'s main login, nothing more said',
          savedRt('mp-b') === 'RT-MB' && savedRt('mp-a') === null && wroteOver(before).length === 0, String(savedRt('mp-b')) + ' / ' + messages.slice(before).join(' / '))
        credstore.write(loginsLib.dirFor(TEST_ROOT, 'mp-a'), slotWas)
        profiles.writeMeta(TEST_ROOT, 'mp-b', mbMeta)
      }
      nextKeychainSecond()
      writeLive(slotWas)
      fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...readJson(LIVE_CFG), oauthAccount: { emailAddress: 'alex@example.com', organizationName: 'Acme', accountUuid: 'uuid-ma' } }))
      await ext._test.loginChangeTick()
      check('its pinning login written back live under its own identity: not saved as its main login, nothing moved, told again once', savedRt('mp-a') === null &&
        profiles.pinningOnly(TEST_ROOT, 'mp-a') && pinRt('mp-a') === 'RT-MA' && readLive().claudeAiOauth.refreshToken === 'RT-MA' && wroteOver(before).length === 1,
      messages.slice(before).join(' / '))
      nextKeychainSecond()
      writeLive(renewedA)
      asB()
      await ext._test.loginChangeTick()

      if (ext._test.pinningWorks('mp-b')) {
        before = messages.length
        const warnLeft = q.warn.length
        await ext._test.onPageMessage({ type: 'mainToPinning', name: 'mp-b' })
        check('pockets: an account with a pass ready is not moved to pinning (nothing asked, its login stays main)',
          q.warn.length === warnLeft && !messages.slice(before).some((m) => /Use this login for pinning\?/.test(m)) && savedRt('mp-b') === 'RT-MB' && !pinRt('mp-b'),
          messages.slice(before).join(' / '))
      }
      ext._test.setPockets({ supported: () => false })
      before = messages.length
      q.warn.push({ value: 'Use this login for pinning' })
      const okC = await ext._test.ensurePinning('mp-c')
      const offer = messages.slice(before).filter((m) => / needs a pinning login \| /.test(m))
      check('the pin flow offers "Use this login for pinning" beside a second sign-in', offer.length === 1 &&
        /Use .*'s login for pinning \(then .* can't be the active account until you sign it in again\), or add a second login for pinning with one more sign-in\.$/.test(offer[0]), offer.join(' / '))
      check('chosen: the login moves, with no second confirm, and the pin carries on', okC === true && pinRt('mp-c') === 'RT-MC' && savedRt('mp-c') === null &&
        !messages.slice(before).some((m) => m.startsWith('WARN: Use this login for pinning?')))

      const orgFiles = {}
      const confirmOrgWas = settings.claudeswitcher.confirmOrganizationSwitch
      settings.claudeswitcher.confirmOrganizationSwitch = true
      for (const p of profiles.list(TEST_ROOT)) {
        const f = path.join(store.configDir(TEST_ROOT, p.name), '.claude.json')
        orgFiles[f] = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null
        let j = {}
        try { j = JSON.parse(orgFiles[f] || '{}') } catch {  }
        j.oauthAccount = { ...(j.oauthAccount || {}), organizationUuid: p.name === 'mp-b' ? 'org-mp-b' : 'org-others' }
        fs.mkdirSync(path.dirname(f), { recursive: true })
        fs.writeFileSync(f, JSON.stringify(j))
      }
      before = messages.length
      q.warn.push({ value: 'Use for pinning' }, undefined)
      await ext._test.onPageMessage({ type: 'mainToPinning', name: 'mp-b' })
      check('the switch away before the move asks about the other organization, and Cancel switches and moves nothing',
        messages.slice(before).some((m) => m.includes('is in another organization')) && profiles.activeProfile(TEST_ROOT) === 'mp-b' &&
        savedRt('mp-b') === 'RT-MB' && !pinRt('mp-b'), messages.slice(before).join(' / '))
      settings.claudeswitcher.confirmOrganizationSwitch = confirmOrgWas
      for (const [f, text] of Object.entries(orgFiles)) { if (text === null) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, text) }

      before = messages.length
      q.warn.push({ value: 'Use for pinning' }, 'Switch Without Saving')
      await ext._test.onPageMessage({ type: 'mainToPinning', name: 'mp-b' })
      check('the switch away asks before replacing a live login that may not be the account\'s, unsaved',
        messages.slice(before).some((m) => /may not be .*: a chat pinned to it started since/.test(m)), messages.slice(before).join(' / '))
      const askB = messages.slice(before).find((m) => m.startsWith('WARN: Use this login for pinning? | '))
      const nowActive = profiles.activeProfile(TEST_ROOT)
      check('the active account: the confirm says unpinned chats switch first', !!askB && /It is the active account now, so chats that aren't pinned switch to .* first\.$/.test(askB), askB)
      check('it switched to another account that can be switched to (not a pinning-only one)', nowActive && nowActive !== 'mp-b' && !profiles.pinningOnly(TEST_ROOT, nowActive), nowActive)
      check('then moved: one holder, the slot', pinRt('mp-b') === 'RT-MB' && savedRt('mp-b') === null && readLive().claudeAiOauth.refreshToken !== 'RT-MB')
      check('the switch away did not save the written-back pinning login of another account as the account it left', pinRt('mp-b') !== 'RT-MAW' &&
        pinRt('mp-a') === 'RT-MA')

      saveLive('mp-d', 'drew@example.com', 'uuid-md', 'RT-MD', 15.5)
      const others = profiles.list(TEST_ROOT).filter((p) => p.name !== 'mp-d' && !p.needsLogin && !p.pinningOnly).map((p) => p.name)
      for (const n of others) { const m = profiles.readMeta(TEST_ROOT, n); m.needsLogin = true; profiles.writeMeta(TEST_ROOT, n, m) }
      before = messages.length
      q.warn.push({ value: 'Cancel' })
      await ext._test.onPageMessage({ type: 'mainToPinning', name: 'mp-d' })
      const noneD = messages.slice(before).filter((m) => / is the active account \| /.test(m))
      check('the active account with no other to switch to: says so and offers Add account for pinning', noneD.length === 1 &&
        /there is no other account to switch to, so its login can't move to pinning\. Add a second login for pinning instead, with one more sign-in\.$/.test(noneD[0]), noneD.join(' / '))
      check('and nothing moved', savedRt('mp-d') === 'RT-MD' && !pinRt('mp-d') && profiles.activeProfile(TEST_ROOT) === 'mp-d')
      before = messages.length
      signinQ.push({ fail: 'timed out' })
      const okD = await ext._test.ensurePinning('mp-d')
      check('the pin flow then goes straight to the second sign-in, with no offer to move', okD === false &&
        !messages.slice(before).some((m) => / needs a pinning login \| /.test(m)) && savedRt('mp-d') === 'RT-MD')
      for (const n of others) { const m = profiles.readMeta(TEST_ROOT, n); delete m.needsLogin; profiles.writeMeta(TEST_ROOT, n, m) }
      ext._test.setPockets(null)

      signinQ.push({ email: 'alex@example.com', uuid: 'uuid-ma', rt: 'RT-MA2', days: 30.5 })
      await ext._test.onPageMessage({ type: 'relogin', name: 'mp-a' })
      await tick()
      check('Sign in again: a normal account again, with the new login as main', !profiles.pinningOnly(TEST_ROOT, 'mp-a') && savedRt('mp-a') === 'RT-MA2' &&
        Math.abs(daysOf(profiles.readMeta(TEST_ROOT, 'mp-a').loginExpiresAt) - 30.5) < 0.1 && card('mp-a').pinningOnly === false)
      check('and the moved login is still its pinning login', pinRt('mp-a') === 'RT-MA')
    } finally {
      ext._test.setPockets(null)
      ext._test.setMoveVerifyMs(undefined)
      q.warn.length = 0
      for (const n of mine) { profiles.remove(TEST_ROOT, n); try { await loginsLib.remove(TEST_ROOT, n) } catch {  } }
      nextKeychainSecond()
      if (liveWas) writeLive(liveWas)
      if (cfgWas !== null) fs.writeFileSync(LIVE_CFG, cfgWas)
      await ext._test.loginChangeTick()
      ext._test.refreshAll()
    }
  }

  console.log('\n-- following pockets: the live line, a switch, pin and unpin without a reopen, the terminals\' claude, sign-ins inside a chat --')
  {
    const pk = require('../lib/pockets.js')
    const HOUR = 3600e3
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const lab = (n) => store.displayOf(TEST_ROOT, n).label || n
    const outSince = (i) => messages.slice(i).filter((m) => m.startsWith('OUT: ')).map((m) => m.slice(5))
    const held = (p) => { try { return (credstore.read(p, { env: {} }) || {}).claudeAiOauth || null } catch { return null } }
    const passOnly = (p) => { const h = held(p); return !!h && !('refreshToken' in h) && !('refreshTokenExpiresAt' in h) }
    const rec = (id) => { try { return readJson(pk.recordFile(TEST_ROOT, id)) } catch { return null } }
    const savedRt = (name) => { try { const c = profiles.readPayload(TEST_ROOT, name).credentials; return c && c.claudeAiOauth ? c.claudeAiOauth.refreshToken : null } catch { return null } }
    const opened = (sid, from) => executed.slice(from).some((x) => x.id === 'claude-vscode.editor.open' && x.args[0] === sid)
    const fullLogin = (rt, days) => ({ claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 8 * HOUR,
      refreshTokenExpiresAt: Date.now() + days * DAY, scopes: ['user:inference'] } })
    const INUSE_F = loginsLib.inUseDir(TEST_ROOT)
    const FL1 = path.join(TEST_ROOT + '-proj', 'follow-here')
    const FL2 = path.join(TEST_ROOT + '-proj', 'follow-pinned-folder')
    const SESSION4 = path.join(CLAUDE_DIR, 'sessions', 'follow-4.json')
    const chatFile = (folder, sid, title) => {
      const d = path.join(CLAUDE_DIR, 'projects', chatPinsLib.projectSlug(folder))
      fs.mkdirSync(d, { recursive: true })
      fs.writeFileSync(path.join(d, sid + '.jsonl'), JSON.stringify({ type: 'user', cwd: folder, sessionId: sid }) + '\n' +
        JSON.stringify({ type: 'ai-title', aiTitle: title, sessionId: sid }) + '\n')
    }
    const ids = []
    const pocketF = async (id, account, sid, follow, cwd) => {
      const p = await pk.create(TEST_ROOT, id, account, { pid: process.pid })
      if (!p) return null
      ids.push(id)
      if (follow) fs.writeFileSync(pk.recordFile(TEST_ROOT, id), JSON.stringify({ ...rec(id), follow: true }))
      fs.mkdirSync(INUSE_F, { recursive: true })
      fs.writeFileSync(path.join(INUSE_F, id + '.json'), JSON.stringify({ v: 1, name: account, pid: process.pid, sessionId: sid, cwd,
        startedAt: Date.now() - HOUR, pocket: p, ...(follow ? { follow: true } : {}) }))
      return p
    }
    const saveLiveF = (name, email, uuid, rt, days) => {
      nextKeychainSecond()
      writeLive({ claudeAiOauth: { accessToken: 'AT-' + rt, refreshToken: rt, expiresAt: Date.now() + 3 * HOUR, refreshTokenExpiresAt: Date.now() + days * DAY } })
      const prev = fs.existsSync(LIVE_CFG) ? readJson(LIVE_CFG) : {}
      fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...prev, oauthAccount: { emailAddress: email, organizationName: 'Acme', accountUuid: uuid } }))
      profiles.capture(TEST_ROOT, name)
    }
    const activeWas = profiles.activeProfile(TEST_ROOT)
    const liveWas = readLive()
    const cfgWas = fs.existsSync(LIVE_CFG) ? fs.readFileSync(LIVE_CFG, 'utf8') : null
    const chatPinsFileWas = fs.existsSync(chatPinsLib.file(TEST_ROOT)) ? fs.readFileSync(chatPinsLib.file(TEST_ROOT), 'utf8') : null
    const folderPinsWas = { ...store.getPins(TEST_ROOT) }
    const wrapperWas = settings.claudeCode.claudeProcessWrapper
    const foldersWas = vscode.workspace.workspaceFolders
    const mine = ['fl-a', 'fl-b']
    let added = null
    let ctxF = null
    const keptKeys = []
    const envColl = { vars: new Map(), clears: 0,
      replace(k, v) { envColl.vars.set(k, { how: 'replace', value: v }) },
      append(k, v) { envColl.vars.set(k, { how: 'append', value: v }) },
      prepend(k, v) { envColl.vars.set(k, { how: 'prepend', value: v }) },
      get(k) { return envColl.vars.get(k) },
      forEach(fn) { for (const [k, v] of envColl.vars) fn(k, v, envColl) },
      delete(k) { envColl.vars.delete(k) },
      clear() { envColl.vars.clear(); envColl.clears++ },
    }
    try {
      q.warn.length = 0; q.info.length = 0; q.quick.length = 0
      saveLiveF('fl-a', 'flora@example.com', 'uuid-fa', 'RT-FA', 22.5)
      saveLiveF('fl-b', 'flynn@example.com', 'uuid-fb', 'RT-FB', 25.5)
      for (const p of chatPinsLib.read(TEST_ROOT)) chatPinsLib.remove(TEST_ROOT, p.id)
      for (const f of Object.keys(folderPinsWas)) store.setPin(TEST_ROOT, f, null)
      settings.claudeCode.claudeProcessWrapper = undefined
      pk.writePass(TEST_ROOT, 'fl-a')
      pk.writePass(TEST_ROOT, 'fl-b')
      for (const id of Object.keys(registered)) delete registered[id]
      ctxF = { subscriptions: [], environmentVariableCollection: envColl, extensionPath: path.join(__dirname, '..') }
      ext.activate(ctxF)
      await tick()
      await ext._test.loginChangeTick()
      check('(set up: fl-b is the active account, both have a pass)', profiles.activeProfile(TEST_ROOT) === 'fl-b' && ext._test.pinningWorks('fl-a') && ext._test.pinningWorks('fl-b'))

      await waitFor(() => wrapperList().split(/\r?\n/).includes('live\tfl-b'), 15000)
      await ext._test.syncPins()
      {
        const lines = wrapperList().split(/\r?\n/).filter(Boolean)
        const passL = lines.find((l) => l.startsWith('pass\tfl-b\t'))
        const parts = passL ? passL.split('\t') : []
        check('syncPins with nothing pinned: the wrappers\' list names the live account, and has its pass line',
          lines.includes('live\tfl-b') && !!passL && Number(parts[2]) > Date.now() + 15 * 60e3 && fs.existsSync(parts[3] || '') &&
          !lines.some((l) => /^(chat|folder)\t/.test(l)), lines.join(' | '))
        check('and Claude Code\'s wrapper setting is on, the Switcher\'s wrapper, though nothing is pinned',
          !!settings.claudeCode.claudeProcessWrapper && chatPinsLib.samePath(settings.claudeCode.claudeProcessWrapper, path.join(TEST_ROOT, 'bin', chatPinsLib.wrapperName())),
          String(settings.claudeCode.claudeProcessWrapper))
      }

      {
        const liveNow = readLive()
        const before = messages.length
        const mcpLine = (l) => l.includes('run on the shared login, not in a login folder of their own') && l.includes('sign-ins to 2 MCP servers')
        try {
          nextKeychainSecond()
          writeLive({ ...liveNow, mcpOAuth: { 'srv-a|1': { serverName: 'srv-a', accessToken: 'MCP-AT-1' }, 'srv-b|2': { serverName: 'srv-b', accessToken: 'MCP-AT-2' } } })
          await ext._test.loginChangeTick()
          await ext._test.syncPins()
          await ext._test.syncPins()
          const lines = wrapperList().split(/\r?\n/).filter(Boolean)
          check('MCP sign-ins on the live login: the wrappers\' list names no live account (chats run on the shared login, as before)',
            !lines.some((l) => l.startsWith('live\t')), lines.join(' | '))
          check('and the log says why, once, in plain words (never what the sign-ins hold)', outSince(before).filter(mcpLine).length === 1 &&
            !outSince(before).some((l) => l.includes('MCP-AT')), outSince(before).filter((l) => l.includes('MCP')).join(' | '))
        } finally {
          nextKeychainSecond()
          writeLive(liveNow)
        }
        await ext._test.loginChangeTick()
        await ext._test.syncPins()
        check('without them again: the live line is back, and the log says so once', wrapperList().split(/\r?\n/).includes('live\tfl-b') &&
          outSince(before).filter((l) => l.includes('holds no MCP servers\' sign-ins now')).length === 1, outSince(before).filter((l) => l.includes('MCP')).join(' | '))
      }

      {
        const wp = settings.claudeCode.claudeProcessWrapper
        const aside = wp + '.aside'
        const before = messages.length
        fs.renameSync(wp, aside)
        try {
          ext._test.wrapperCheckReset()
          await ext._test.syncPins()
          await ext._test.syncPins()
          await waitFor(() => !wrapperList().split(/\r?\n/).some((l) => l.startsWith('live\t')), 5000)
          check('a wrapper that fails its self-test: no live line in the wrappers\' list', !wrapperList().split(/\r?\n/).some((l) => l.startsWith('live\t')), wrapperList())
          check('and the log says why, once', outSince(before).filter((l) => l.includes('didn\'t pass its self-test')).length === 1, outSince(before).filter((l) => l.includes('self-test')).join(' | '))
        } finally { fs.renameSync(aside, wp) }
        ext._test.wrapperCheckReset()
        await ext._test.syncPins()
        const noLiveYet = !wrapperList().split(/\r?\n/).includes('live\tfl-b')
        await waitFor(() => wrapperList().split(/\r?\n/).includes('live\tfl-b'), 5000)
        check('a wrapper that passes it: no live line added before it has answered, then the live line again', noLiveYet && wrapperList().split(/\r?\n/).includes('live\tfl-b'))
      }

      {
        const wp = path.join(TEST_ROOT, 'bin', chatPinsLib.wrapperName())
        const aside = wp + '.aside'
        const PIN = 'f1a00000-1111-4222-8333-9444555500fe'
        const setTo = () => settings.claudeCode.claudeProcessWrapper
        const isOn = () => !!setTo() && chatPinsLib.samePath(setTo(), wp)
        const goneSaid = (m) => m.startsWith('WARN: Pins are paused on this computer')
        const installWas = chatPinsLib.installWrapper
        chatPinsLib.set(TEST_ROOT, PIN, 'fl-a', 'A kept pin')
        try {
          await ext._test.syncPins()
          check('(set up: the wrapper setting is on, with a pin)', isOn() && !ext._test.wrapperGoneNow())
          let before = messages.length
          fs.renameSync(wp, aside)
          try {
            await ext._test.wrapperLook()
            check('the wrapper gone for one look (an update moves it aside for a moment): nothing changes', isOn())
            await ext._test.wrapperLook()
            check('gone for two: Claude Code\'s wrapper setting is taken away, so chats start', !setTo() && ext._test.wrapperGoneNow(), String(setTo()))
            check('the pin is kept', chatPinsLib.read(TEST_ROOT).some((p) => p.id === PIN && p.name === 'fl-a'))
            const paused = ext._test.pageState().pinsPaused
            check('the page says pins are paused', !!paused && /^Pins are paused/.test(paused.title) && /Your pins are kept|your pins are kept/.test(paused.text), JSON.stringify(paused))
            check('terminals: claude typed there no longer goes through the Switcher', !envColl.get('PATH'), JSON.stringify([...envColl.vars.keys()]))
            await ext._test.wrapperLook()
            await ext._test.syncPins()
            check('it is said once, and the setting stays away', messages.slice(before).filter(goneSaid).length === 1 && !setTo(), messages.slice(before).join(' || '))
            settings.claudeCode.claudeProcessWrapper = 'C:\\tools\\their-wrapper.exe'
            await ext._test.syncPins()
            await ext._test.wrapperLook()
            check('someone else\'s wrapper setting is still never touched', setTo() === 'C:\\tools\\their-wrapper.exe')
            before = messages.length
            settings.claudeCode.claudeProcessWrapper = wp
            await ext._test.wrapperLook()
            check('put back by another window while the wrapper is gone: taken away at the next look', !setTo() && ext._test.wrapperGoneNow(), String(setTo()))
            check('without saying it again', !messages.slice(before).some(goneSaid), messages.slice(before).join(' || '))
          } finally { settings.claudeCode.claudeProcessWrapper = undefined; fs.renameSync(aside, wp) }
          await ext._test.wrapperLook()
          check('the wrapper back: the setting is on again, by itself', isOn() && !ext._test.wrapperGoneNow(), String(setTo()))
          check('and the page no longer says pins are paused', ext._test.pageState().pinsPaused === null)

          fs.renameSync(wp, aside)
          try {
            chatPinsLib.installWrapper = () => { throw new Error('UNKNOWN: unknown error, open') }
            await ext._test.setUpWrapper()
            check('a window that can\'t install the wrapper takes a setting left on it away', !setTo(), String(setTo()))
          } finally { chatPinsLib.installWrapper = installWas; fs.renameSync(aside, wp) }
          await ext._test.setUpWrapper()
          check('installed again: the setting is on again', isOn(), String(setTo()))

          fs.renameSync(wp, aside)
          try {
            fs.writeFileSync(wp, 'not a program', { mode: 0o644 })
            ext._test.wrapperCheckReset()
            await ext._test.syncPins()
            await waitFor(() => !setTo(), 8000)
            check('a wrapper the system refuses to start: the setting is taken away too', !setTo() && ext._test.wrapperGoneNow(), String(setTo()))
            await ext._test.wrapperLook()
            check('and stays away while it is refused', !setTo())
            settings.claudeCode.claudeProcessWrapper = wp
            await ext._test.wrapperLook()
            check('put back by another window while it is refused: taken away too', !setTo() && ext._test.wrapperGoneNow(), String(setTo()))
          } finally { fs.rmSync(wp, { force: true }); fs.renameSync(aside, wp) }
          ext._test.wrapperCheckReset()
          await ext._test.wrapperLook()
          check('and it is on again once the system starts it', isOn(), String(setTo()))

          const testWas = healthCheckLib.selfTest
          try {
            healthCheckLib.selfTest = async () => ({ ok: true, version: '1.4.0', reason: null })
            ext._test.wrapperCheckReset()
            await ext._test.syncPins()
            await waitFor(() => !setTo(), 8000)
            check('a wrapper left by Switcher 1.6 is not used: the setting is taken away', !setTo() && ext._test.wrapperGoneNow(), String(setTo()))
            check('its pins are kept too', chatPinsLib.read(TEST_ROOT).some((p) => p.id === PIN && p.name === 'fl-a'))
            healthCheckLib.selfTest = async () => ({ ok: true, version: '1.11.1', reason: null })
            ext._test.wrapperCheckReset()
            await ext._test.wrapperLook()
            check('one from 1.7.0 reads them, and is used', isOn() && !ext._test.wrapperGoneNow(), String(setTo()))
            let slow = null
            healthCheckLib.selfTest = () => new Promise((resolve) => { slow = resolve })
            ext._test.wrapperCheckReset()
            await ext._test.syncPins()
            await waitFor(() => !!slow, 8000)
            healthCheckLib.selfTest = async () => ({ ok: false, version: null, reason: 'error: EACCES' })
            ext._test.wrapperCheckReset()
            await ext._test.syncPins()
            await waitFor(() => !setTo(), 8000)
            slow({ ok: true, version: '1.11.2', reason: null })
            await tick()
            await ext._test.syncPins()
            check('a late answer about the wrapper there before does not count', !setTo() && ext._test.wrapperGoneNow(), String(setTo()))
            healthCheckLib.selfTest = async () => ({ ok: true, version: '1.11.2', reason: null })
            ext._test.wrapperCheckReset()
            await ext._test.wrapperLook()
            check('(put back: the setting is on again)', isOn() && !ext._test.wrapperGoneNow(), String(setTo()))
          } finally { healthCheckLib.selfTest = testWas }
        } finally {
          chatPinsLib.installWrapper = installWas
          chatPinsLib.remove(TEST_ROOT, PIN)
          await ext._test.syncPins()
          await waitFor(() => wrapperList().split(/\r?\n/).includes('live\tfl-b'), 5000)
        }
      }

      {
        const before = messages.length
        ext._test.foreignWarnedReset()
        settings.claudeCode.claudeProcessWrapper = 'C:\\tools\\their-wrapper.exe'
        const pinsNeed = (m) => m.startsWith('WARN: Pins need Claude Code\'s "Claude Process Wrapper" setting')
        try {
          await ext._test.syncPins()
          check('someone else\'s wrapper setting with only the live line: no "Pins need" notice', !messages.slice(before).some(pinsNeed), messages.slice(before).join(' || '))
          chatPinsLib.set(TEST_ROOT, 'f1a00000-1111-4222-8333-9444555500ff', 'fl-a', 'A real pin')
          await ext._test.syncPins()
          check('with a real pin: the notice, once', messages.slice(before).filter(pinsNeed).length === 1, messages.slice(before).join(' || '))
        } finally {
          chatPinsLib.remove(TEST_ROOT, 'f1a00000-1111-4222-8333-9444555500ff')
          settings.claudeCode.claudeProcessWrapper = undefined
          await ext._test.syncPins()
        }
      }

      {
        const shimDir = path.join(TEST_ROOT, 'bin', 'term')
        const shimFile = path.join(shimDir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
        const pathVar = envColl.get('PATH')
        const pinsVar = envColl.get(chatPinsLib.ENV)
        check('terminals: the shim\'s folder is put first on PATH', !!pathVar && pathVar.how === 'prepend' && pathVar.value === shimDir + path.delimiter, JSON.stringify(pathVar))
        check('terminals: and CLAUDESWITCHER_PINS names the wrappers\' list', !!pinsVar && pinsVar.how === 'replace' && pinsVar.value === chatPinsLib.wrapperFile(TEST_ROOT), JSON.stringify(pinsVar))
        const text = fs.existsSync(shimFile) ? fs.readFileSync(shimFile, 'utf8') : ''
        const wrapVar = envColl.get('CLAUDESWITCHER_WRAPPER')
        const claudeVar = envColl.get('CLAUDESWITCHER_CLAUDE')
        check('terminals: the shim runs the installed wrapper with the real claude', process.platform === 'win32'
          ? !!wrapVar && wrapVar.value === settings.claudeCode.claudeProcessWrapper && !!claudeVar && claudeVar.value === 'C:\\fake\\claude.exe' &&
            !text.includes('C:\\fake\\claude.exe') && text.includes('%CLAUDESWITCHER_WRAPPER%')
          : text.includes(settings.claudeCode.claudeProcessWrapper) && text.includes('C:\\fake\\claude.exe'), JSON.stringify([wrapVar, claudeVar]))
        const clears = envColl.clears
        settings.claudeCode.claudeProcessWrapper = 'C:\\tools\\their-wrapper.exe'
        await ext._test.syncPins()
        check('terminals: with the wrapper setting someone else\'s, the terminals\' environment is cleared and the shim removed',
          envColl.vars.size === 0 && envColl.clears === clears + 1 && !fs.existsSync(shimFile), JSON.stringify([...envColl.vars.keys()]))
        settings.claudeCode.claudeProcessWrapper = undefined
        await ext._test.syncPins()
        check('terminals: and put back once it is cleared (the Switcher\'s again)', !!envColl.get('PATH') && envColl.get('PATH').value === shimDir + path.delimiter &&
          !!envColl.get(chatPinsLib.ENV) && fs.existsSync(shimFile) && !!settings.claudeCode.claudeProcessWrapper)
      }

      const S1 = 'f1a00000-1111-4222-8333-944455550001'
      const S2 = 'f1a00000-1111-4222-8333-944455550002'
      const S3 = 'f1a00000-1111-4222-8333-944455550003'
      const S4 = 'f1a00000-1111-4222-8333-944455550004'
      const S5 = 'f1a00000-1111-4222-8333-944455550005'
      fs.mkdirSync(FL1, { recursive: true }); fs.mkdirSync(FL2, { recursive: true })
      chatFile(FL1, S1, 'Follow me one'); chatFile(FL1, S2, 'Follow me two'); chatFile(FL1, S3, 'Pinned and staying')
      chatFile(FL1, S4, 'No pocket here'); chatFile(FL2, S5, 'Pinned in a pinned folder')
      const [F1, F2, P1, P2] = ['9100000001', '9100000002', '9100000003', '9100000005']
      const F1p = await pocketF(F1, 'fl-b', S1, true, FL1)
      const F2p = await pocketF(F2, 'fl-b', S2, true, FL1)
      const P1p = await pocketF(P1, 'fl-b', S3, false, FL1)
      const P2p = await pocketF(P2, 'fl-a', S5, false, FL2)
      chatPinsLib.set(TEST_ROOT, S3, 'fl-b', 'Pinned and staying')
      chatPinsLib.set(TEST_ROOT, S5, 'fl-a', 'Pinned in a pinned folder')
      chatPinsLib.set(TEST_ROOT, S4, 'fl-b', 'No pocket here')
      store.setPin(TEST_ROOT, FL2, 'fl-b')
      await ext._test.syncPins()
      check('(set up: four pockets, two following fl-b, two pinned)', !!(F1p && F2p && P1p && P2p) &&
        ext._test.pocketList().filter((x) => ids.includes(x.id)).map((x) => x.id + ':' + x.account + ':' + x.follow).sort().join(',') ===
          [F1 + ':fl-b:true', F2 + ':fl-b:true', P1 + ':fl-b:false', P2 + ':fl-a:false'].join(','),
        JSON.stringify(ext._test.pocketList().map((x) => [x.id, x.account, x.follow])))
      check('a chat that isn\'t pinned is not counted as running on a pinning login; a pinned one is',
        !ext._test.runningOn().has(S1) && ext._test.runningOn().get(S3) === 'fl-b')

      const msgSw = messages.length
      await ext._test.onPageMessage({ type: 'switch', name: 'fl-a', confirmed: true })
      const switchedAt = Date.now()
      await waitFor(() => (rec(F1) || {}).account === 'fl-a' && (rec(F2) || {}).account === 'fl-a' && outSince(msgSw).some((l) => l.includes('moved to "fl-a"')), 5000)
      await ext._test.loginChangeTick()
      check('a switch: fl-a is the active account', profiles.activeProfile(TEST_ROOT) === 'fl-a')
      check('a switch: the pockets that follow move to the new active account, still following, with its pass (no refresh token)',
        [F1, F2].every((id) => rec(id).account === 'fl-a' && rec(id).follow === true) && [F1p, F2p].every((p) => held(p).accessToken === 'AT-RT-FA' && passOnly(p)),
        JSON.stringify([rec(F1), rec(F2), (held(F1p) || {}).accessToken]))
      check('a switch: the pinned pockets stay on their accounts, not following',
        rec(P1).account === 'fl-b' && rec(P1).follow === undefined && held(P1p).accessToken === 'AT-RT-FB' &&
        rec(P2).account === 'fl-a' && rec(P2).follow === undefined && held(P2p).accessToken === 'AT-RT-FA', JSON.stringify([rec(P1), rec(P2)]))
      {
        const moved = outSince(msgSw).filter((l) => /pinned moved to/.test(l))
        check('a switch: one plain line in the log says how many login folders moved (a chat can run in several)', moved.length === 1 &&
          moved[0].endsWith('] pockets: 2 login folders of chats that aren\'t pinned moved to "fl-a" after the switch to ' + lab('fl-a') + ', without restarting'), moved.join(' | '))
      }
      check('a switch: the wrappers\' list names the new live account', chatPinsLib.liveOf(TEST_ROOT) === 'fl-a')

      {
        const notes = [P1, P2].map((id) => path.join(INUSE_F, id + '.json'))
        const kept = notes.map((f) => fs.readFileSync(f, 'utf8'))
        const r2 = rec(F2)
        let before = null
        try {
          for (const f of notes) fs.rmSync(f)
          before = { mixed: ext._test.claudeCacheMixed(), busy: [...ext._test.busyAccounts()] }
          fs.writeFileSync(pk.recordFile(TEST_ROOT, F2), JSON.stringify({ ...r2, account: 'fl-b', who: undefined }))
          check('a chat that follows but hasn\'t moved yet: Claude Code\'s cache counts as mixed, and the account it is on as busy',
            !before.mixed && !before.busy.includes('fl-b') && ext._test.claudeCacheMixed() === true && ext._test.busyAccounts().has('fl-b'), JSON.stringify(before))
        } finally {
          fs.writeFileSync(pk.recordFile(TEST_ROOT, F2), JSON.stringify(r2))
          notes.forEach((f, i) => fs.writeFileSync(f, kept[i]))
        }
      }

      vscode.workspace.workspaceFolders = [{ uri: { fsPath: FL1 } }]
      {
        const exec0 = executed.length
        const before = messages.length
        q.quick.push('Follow me one'); q.quick.push('fl-b'); q.info.push('Pin')
        await registered['claudeswitcher.pinChat']()
        check('pin a chat that follows: its pocket moves to the account at once, and its record no longer follows',
          rec(F1).account === 'fl-b' && rec(F1).follow === undefined && held(F1p).accessToken === 'AT-RT-FB' && passOnly(F1p), JSON.stringify(rec(F1)))
        check('pin a chat that follows: it is pinned and not reopened', (chatPinsLib.read(TEST_ROOT).find((p) => p.id === S1) || {}).name === 'fl-b' && !opened(S1, exec0))
        check('pin a chat that follows: it says it moved without restarting',
          messages.slice(before).includes('INFO: "Follow me one" is pinned to ' + lab('fl-b') + '. It moved there without restarting.'), messages.slice(before).join(' || '))
        check('and the other chat that follows stays where it is', rec(F2).account === 'fl-a' && rec(F2).follow === true)
      }

      {
        const exec0 = executed.length
        const before = messages.length
        q.info.push('Unpin')
        await ext._test.onPageMessage({ type: 'unpinChat', id: S1 })
        check('unpin a chat in a pinned pocket: it follows the live account again, with its pass',
          rec(F1).account === 'fl-a' && rec(F1).follow === true && held(F1p).accessToken === 'AT-RT-FA' && passOnly(F1p), JSON.stringify(rec(F1)))
        check('unpin a chat in a pinned pocket: unpinned, not reopened, and it says it carried on',
          !chatPinsLib.read(TEST_ROOT).some((p) => p.id === S1) && !opened(S1, exec0) &&
          messages.slice(before).includes('INFO: "Follow me one" is unpinned and moved to ' + lab('fl-a') + '. It carried on without restarting.'), messages.slice(before).join(' || '))
      }

      {
        const exec0 = executed.length
        const before = messages.length
        q.info.push('Unpin')
        await ext._test.onPageMessage({ type: 'unpinChat', id: S5 })
        check('unpin a chat whose folder is pinned: its pocket goes to the folder\'s account, without follow',
          rec(P2).account === 'fl-b' && rec(P2).follow === undefined && held(P2p).accessToken === 'AT-RT-FB' && passOnly(P2p), JSON.stringify(rec(P2)))
        check('and it is not reopened, and says so', !opened(S5, exec0) &&
          messages.slice(before).includes('INFO: "Pinned in a pinned folder" is unpinned and moved to ' + lab('fl-b') + '. It carried on without restarting.'), messages.slice(before).join(' || '))
      }

      {
        const closedF = []
        vscode.window.tabGroups = { all: [{ tabs: [{ label: 'No pocket here', input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } }] }], close: async (t) => { closedF.push(...t) } }
        fs.mkdirSync(path.dirname(SESSION4), { recursive: true })
        fs.writeFileSync(SESSION4, JSON.stringify({ pid: process.pid, sessionId: S4, status: 'idle', statusUpdatedAt: Date.now() }))
        const exec0 = executed.length
        const before = messages.length
        q.info.push('Unpin and reopen')
        await ext._test.onPageMessage({ type: 'unpinChat', id: S4 })
        check('unpin a chat with no pocket: it is reopened, as before (its tab closed, the chat opened again)',
          !chatPinsLib.read(TEST_ROOT).some((p) => p.id === S4) && opened(S4, exec0) && closedF.length === 1 &&
          messages.slice(before).some((m) => m.includes('"No pocket here" is unpinned and reopened on ' + lab('fl-a'))), messages.slice(before).join(' || '))
        delete vscode.window.tabGroups
        fs.rmSync(SESSION4, { force: true })
      }

      {
        const old = new Date(Date.now() - 10 * 60e3)
        fs.utimesSync(LIVE_CFG, old, old)
        const before = messages.length
        nextKeychainSecond()
        credstore.write(F1p, fullLogin('RT-NOONE', 29.3), { env: {} })
        await ext._test.pocketSignInsNow()
        const kept = pk.signIns(TEST_ROOT).filter((s) => s.note && String(s.note.pocket) === F1)
        if (kept[0]) keptKeys.push(kept[0].key)
        check('a sign-in inside a chat, as someone not told yet: copied out and kept, the pocket holding only a pass, nothing said yet',
          kept.length === 1 && !kept[0].oauthAccount && passOnly(F1p) && !messages.slice(before).some((m) => m.includes('signed in from inside')),
          JSON.stringify(kept.map((s) => s.note)) + ' ' + messages.slice(before).join(' || '))
        if (kept[0]) pk.markSignIn(TEST_ROOT, kept[0].key, { changedAt: Date.now() - HOUR })
        await ext._test.pocketSignInsNow()
        await ext._test.pocketSignInsNow()
        const text = 'WARN: A chat was signed in from inside the chat, but the Switcher couldn\'t tell which account it was. ' +
          'That login is kept safe and isn\'t used. To use that account here, add it with Add Account.'
        const told = messages.slice(before).filter((m) => m === text)
        check('still not known a few minutes later: told once across two looks, with Add Account', told.length === 1 &&
          warnButtons.filter((w) => 'WARN: ' + w.m === text).slice(-1).every((w) => w.b.join() === 'Add Account'), messages.slice(before).join(' || '))
        check('and the login is kept (not used), and logged once', !!kept[0] && pk.signIns(TEST_ROOT).some((s) => s.key === kept[0].key) &&
          outSince(before).filter((l) => l.includes(kept[0].key + ': who signed in couldn\'t be told')).length === 1, outSince(before).filter((l) => l.includes('sign-in')).join(' | '))
      }

      await sleep(Math.max(0, switchedAt + 5600 - Date.now()))
      {
        const before = messages.length
        nextKeychainSecond()
        credstore.write(P1p, fullLogin('RT-FB2', 27.25), { env: {} })
        fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...readJson(LIVE_CFG), oauthAccount: { emailAddress: 'flynn@example.com', organizationName: 'Acme', accountUuid: 'uuid-fb' } }))
        const text = 'INFO: ' + lab('fl-b') + ' was signed in again from inside a chat. Its new login is saved. That chat stays on ' + lab('fl-b') + ', the account it is pinned to.'
        const question = 'INFO: A chat was signed in from inside it as flynn@example.com. Save it as ' + lab('fl-b') + '\'s new login?'
        q.info.push('Save')
        await ext._test.loginChangeTick()
        await waitFor(() => messages.slice(before).includes(text), 8000)
        await ext._test.pocketSignInsNow()
        await ext._test.loginChangeTick()
        check('a sign-in named only by ~/.claude.json\'s line: asked once first, with its email, Save and Not now',
          messages.slice(before).filter((m) => m === question).length === 1 && infoButtons.filter((b) => 'INFO: ' + b.m === question).every((b) => b.b.join() === 'Save,Not now'),
          messages.slice(before).join(' || '))
        check('a saved account signed in inside its pinned chat: its new login is saved, said once',
          messages.slice(before).filter((m) => m === text).length === 1 && savedRt('fl-b') === 'RT-FB2', messages.slice(before).join(' || '))
        check('its pocket holds a pass again (no refresh token), still pinned there, and nothing of it is left kept',
          passOnly(P1p) && rec(P1).account === 'fl-b' && rec(P1).follow === undefined && !pk.signIns(TEST_ROOT).some((s) => s.note && String(s.note.pocket) === P1))
      }

      await sleep(5600)
      {
        const before = messages.length
        nextKeychainSecond()
        credstore.write(F2p, fullLogin('RT-FG', 26.75), { env: {} })
        fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...readJson(LIVE_CFG), oauthAccount: { emailAddress: 'gale@example.com', organizationName: 'Acme', accountUuid: 'uuid-fg' } }))
        const question = 'INFO: A chat was signed in from inside it as gale@example.com, an account not saved here. Save it as a new account?'
        q.info.push('Save')
        await ext._test.loginChangeTick()
        await waitFor(() => messages.slice(before).some((m) => m.startsWith('INFO: A chat was signed in from inside the chat as gale@example.com.')), 8000)
        check('someone not saved, named by the line: asked once first whether to add it', messages.slice(before).filter((m) => m === question).length === 1,
          messages.slice(before).join(' || '))
        await ext._test.pocketSignInsNow()
        added = profiles.findSameAccount(TEST_ROOT, { email: 'gale@example.com', accountUuid: 'uuid-fg' }, null)
        await waitFor(() => (held(F2p) || {}).accessToken === 'AT-RT-FA', 3000)
        const text = 'INFO: A chat was signed in from inside the chat as gale@example.com. It\'s added as ' + lab(added) +
          '. That chat isn\'t pinned, so it runs on ' + lab('fl-a') + ', the active account.'
        check('someone not saved signs in inside a chat that isn\'t pinned: added as an account with that login, said once',
          !!added && savedRt(added) === 'RT-FG' && messages.slice(before).filter((m) => m === text).length === 1, added + ' ' + messages.slice(before).join(' || '))
        check('that chat\'s pocket follows the active account again, with its pass (no refresh token)',
          rec(F2).account === 'fl-a' && rec(F2).follow === true && held(F2p).accessToken === 'AT-RT-FA' && passOnly(F2p), JSON.stringify(rec(F2)))
      }

      await sleep(5600)
      {
        const before = messages.length
        nextKeychainSecond()
        credstore.write(F1p, fullLogin('RT-NELL', 25.1), { env: {} })
        fs.writeFileSync(LIVE_CFG, JSON.stringify({ ...readJson(LIVE_CFG), oauthAccount: { emailAddress: 'nell@example.com', organizationName: 'Acme', accountUuid: 'uuid-fn' } }))
        const question = 'INFO: A chat was signed in from inside it as nell@example.com, an account not saved here. Save it as a new account?'
        q.info.push('Not now')
        await ext._test.loginChangeTick()
        await waitFor(() => messages.slice(before).includes(question), 8000)
        await sleep(300)
        await ext._test.pocketSignInsNow()
        await ext._test.pocketSignInsNow()
        const kept = pk.signIns(TEST_ROOT).filter((s) => s.oauthAccount && s.oauthAccount.emailAddress === 'nell@example.com')
        if (kept[0]) keptKeys.push(kept[0].key)
        check('Not now: asked once, nothing added, the login kept (not used), the chat on a pass',
          messages.slice(before).filter((m) => m === question).length === 1 && !profiles.findSameAccount(TEST_ROOT, { email: 'nell@example.com', accountUuid: 'uuid-fn' }, null) &&
          kept.length === 1 && credstore.read(kept[0].dir, { env: {} }).claudeAiOauth.refreshToken === 'RT-NELL' && passOnly(F1p),
          messages.slice(before).join(' || ') + ' / kept ' + kept.length)
      }
      {
        const question = 'INFO: A chat was signed in from inside it as nell@example.com, an account not saved here. Save it as a new account?'
        const nell = () => pk.signIns(TEST_ROOT).filter((s) => s.oauthAccount && s.oauthAccount.emailAddress === 'nell@example.com')
        const before = messages.length
        await ext._test.pocketSignInsNow()
        await ext._test.pocketSignInsNow()
        check('QP2 4: after Not now, not asked again in the same window', !messages.slice(before).includes(question), messages.slice(before).join(' || '))
        q.info.push('Not now')
        if (ext._test.pocketSignInsAtStart) ext._test.pocketSignInsAtStart()
        await sleep(400)
        await ext._test.pocketSignInsNow()
        await waitFor(() => messages.slice(before).includes(question), 3000)
        await sleep(200)
        const asked = infoButtons.filter((b) => 'INFO: ' + b.m === question).slice(-1)[0]
        check('QP2 4: at the next window start it is asked again, once, with Save, Not now and Remove',
          messages.slice(before).filter((m) => m === question).length === 1 && !!asked && asked.b.join() === 'Save,Not now,Remove', messages.slice(before).join(' || '))
        const mid = messages.length
        await ext._test.pocketSignInsNow()
        await ext._test.pocketSignInsNow()
        check('QP2 4: and not a third time in that window; the login still kept', !messages.slice(mid).includes(question) && nell().length === 1)
        const mid2 = messages.length
        q.info.length = 0; q.warn.length = 0
        q.info.push('Remove'); q.warn.push(undefined)
        if (ext._test.pocketSignInsAtStart) ext._test.pocketSignInsAtStart()
        await sleep(400)
        await ext._test.pocketSignInsNow()
        await waitFor(() => messages.slice(mid2).some((m) => m.startsWith('WARN: Remove the sign-in as nell@example.com')), 3000)
        await sleep(200)
        check('QP2 4: Remove asks to be sure first; cancelled, the login is kept', nell().length === 1, messages.slice(mid2).join(' || '))
        const mid3 = messages.length
        q.info.length = 0; q.warn.length = 0
        q.info.push('Remove'); q.warn.push('Remove')
        if (ext._test.pocketSignInsAtStart) ext._test.pocketSignInsAtStart()
        await sleep(400)
        await ext._test.pocketSignInsNow()
        await waitFor(() => nell().length === 0, 3000)
        check('QP2 4: Remove, and sure: the sign-in is removed, and asked about no more', nell().length === 0 &&
          messages.slice(mid3).filter((m) => m === question).length === 1 && outSince(mid3).some((l) => l.includes('removed, as the person chose')), messages.slice(mid3).join(' || '))
        q.info.length = 0; q.warn.length = 0
      }
      await sleep(Math.max(0, switchedAt + 15500 - Date.now()))
      await ext._test.loginChangeTick()
      check('after the sign-ins, ~/.claude.json names the active account again', (readJson(LIVE_CFG).oauthAccount || {}).emailAddress === 'flora@example.com',
        JSON.stringify(readJson(LIVE_CFG).oauthAccount))

      {
        const before = messages.length
        signinQ.push({ email: 'flynn@example.com', uuid: 'uuid-fb', rt: 'RT-FB3', days: 24.5 })
        await ext._test.onPageMessage({ type: 'relogin', name: 'fl-b' })
        await tick()
        check('Sign in again is as before: the new login saved for the account, and its notice', savedRt('fl-b') === 'RT-FB3' &&
          messages.slice(before).some((m) => m.startsWith('INFO: ' + lab('fl-b') + ' is signed in again. Its main login is good for about ')), messages.slice(before).join(' || '))
      }

      {
        const auto = require('../lib/autocontinue.js')
        const from = profiles.activeProfile(TEST_ROOT)
        const to = from === 'fl-a' ? 'fl-b' : 'fl-a'
        const stopId = 'follow-stop-1'
        auto.updateState(TEST_ROOT, (s) => { s.stops[stopId] = { id: stopId, chat: S2, title: 'Follow me two', account: from, kind: 'session', state: 'new', at: Date.now() } })
        let followDone = false
        ext._test.setPockets({ ...pk, followLive: async (...a) => { await sleep(3000); const r = await pk.followLive(...a); followDone = true; return r } })
        let seen = null
        try {
          const run = ext._test.switchAndContinue({ id: stopId, chat: S2, title: 'Follow me two', kind: 'session' }, to)
          const watch = (async () => {
            for (let i = 0; i < 600 && !seen; i++) {
              const st = (auto.readState(TEST_ROOT).stops[stopId] || {}).state
              if (st && !['new', 'switching'].includes(st)) seen = { st, followDone, account: (rec(F2) || {}).account }
              else await sleep(25)
            }
          })()
          await run
          await watch
        } finally {
          ext._test.setPockets(null)
          auto.updateState(TEST_ROOT, (s) => { delete s.stops[stopId] })
        }
        check('auto-continue after a switch: the "continue" waits until the chats that aren\'t pinned have moved to the new account',
          profiles.activeProfile(TEST_ROOT) === to && !!seen && seen.followDone === true && seen.account === to, JSON.stringify(seen))
      }

      for (const always of [false, true]) {
        const auto = require('../lib/autocontinue.js')
        const from = profiles.activeProfile(TEST_ROOT)
        const to = from === 'fl-a' ? 'fl-b' : 'fl-a'
        const stopId = 'follow-stop-busy-' + always
        const before = messages.length
        auto.updateState(TEST_ROOT, (s) => { s.stops[stopId] = { id: stopId, chat: S2, title: 'Follow me two', account: from, kind: 'session', state: 'new', at: Date.now() } })
        let calls = 0
        ext._test.setPockets({ ...pk, followLive: async (...a) => {
          calls++
          if (always || calls === 1) return { active: to, moved: [], failed: [], notReady: [], busy: true }
          return pk.followLive(...a)
        } })
        if (ext._test.setMoveRetry) ext._test.setMoveRetry({ totalMs: 2500, gapMs: 300 })
        const states = []
        let seen = null
        try {
          const run = ext._test.switchAndContinue({ id: stopId, chat: S2, title: 'Follow me two', kind: 'session' }, to)
          let over = false
          const watch = (async () => {
            while (!over) {
              const st = (auto.readState(TEST_ROOT).stops[stopId] || {}).state
              if (st && states[states.length - 1] !== st) states.push(st)
              if (st && !['new', 'switching', 'failed'].includes(st) && !seen) seen = { st, account: (rec(F2) || {}).account }
              await sleep(25)
            }
          })()
          await run
          await sleep(100)
          over = true
          await watch
        } finally {
          ext._test.setPockets(null)
          if (ext._test.setMoveRetry) ext._test.setMoveRetry(null)
          auto.updateState(TEST_ROOT, (s) => { delete s.stops[stopId] })
        }
        if (!always) {
          check('QP2 5: the move answered busy: it is tried again, and the "continue" goes only once the chat is on the new account',
            profiles.activeProfile(TEST_ROOT) === to && calls >= 2 && !!seen && seen.account === to, JSON.stringify({ calls, seen, states }))
        } else {
          const told = 'WARN: Couldn\'t continue "Follow me two" automatically: it hasn\'t moved to ' + lab(to) + ' yet.'
          check('QP2 5: the move stays busy: nothing is sent into the chat still on the full account, it is marked failed, and the person is told once',
            profiles.activeProfile(TEST_ROOT) === to && !seen && states[states.length - 1] === 'failed' && (rec(F2) || {}).account === from &&
            messages.slice(before).filter((m) => m === told).length === 1, JSON.stringify({ calls, seen, states }) + ' ' + messages.slice(before).join(' || '))
          await ext._test.loginChangeTick()
        }
      }
    } finally {
      q.warn.length = 0; q.info.length = 0; q.quick.length = 0
      delete vscode.window.tabGroups
      fs.rmSync(SESSION4, { force: true })
      for (const id of ids) {
        fs.rmSync(path.join(INUSE_F, id + '.json'), { force: true })
        try { pk.removePocket(TEST_ROOT, id, {}) } catch {  }
      }
      for (const s of pk.signIns(TEST_ROOT)) if (keptKeys.includes(s.key) || (s.note && ids.includes(String(s.note.pocket)))) pk.dropSignIn(TEST_ROOT, s.key)
      if (activeWas && profiles.exists(TEST_ROOT, activeWas) && profiles.activeProfile(TEST_ROOT) !== activeWas) {
        try { await ext._test.onPageMessage({ type: 'switch', name: activeWas, confirmed: true }) } catch {  }
      }
      if (chatPinsFileWas !== null) fs.writeFileSync(chatPinsLib.file(TEST_ROOT), chatPinsFileWas)
      else fs.rmSync(chatPinsLib.file(TEST_ROOT), { force: true })
      store.setPin(TEST_ROOT, FL2, null)
      for (const [f, n] of Object.entries(folderPinsWas)) store.setPin(TEST_ROOT, f, n)
      for (const n of [...mine, added].filter(Boolean)) {
        try { pk.forget(TEST_ROOT, n) } catch {  }
        profiles.remove(TEST_ROOT, n)
        try { await loginsLib.remove(TEST_ROOT, n) } catch {  }
      }
      nextKeychainSecond()
      if (liveWas) writeLive(liveWas)
      if (cfgWas !== null) fs.writeFileSync(LIVE_CFG, cfgWas)
      settings.claudeCode.claudeProcessWrapper = wrapperWas
      vscode.workspace.workspaceFolders = foldersWas
      await ext._test.loginChangeTick()
      await ext._test.syncPins()
      settings.claudeCode.claudeProcessWrapper = wrapperWas
      if (ctxF) for (const d of ctxF.subscriptions) { try { d.dispose() } catch {  } }
      ext._test.refreshAll()
    }
  }

  console.log('\n-- the unlock helper\'s lines in the log --')
  {
    const shapes = [/^ready in \d+ ms; unlocks go through it$/, /^not used: no worker threads in this host; /, /^not used: Atomics\.wait is not allowed on this thread; /,
      /^paused for \d+ minutes after \d+ failed starts; /, /^not used for now: its worker ended; /, /^not used for now: its worker did not take a request; /,
      /^not used for now: no answer within \d+ ms; started again, /]
    const tail = /each unlock runs PowerShell once \(slower\)( until it is started again| meanwhile| until it answers| until it is ready)?$/
    const lines = messages.filter((m) => m.startsWith('OUT: ') && m.includes('] unlock helper: ')).map((m) => m.slice(m.indexOf('] unlock helper: ') + 17))
    if (process.platform === 'win32') {
      check('the log says once that the unlock helper is ready, with the time it took', lines.filter((l) => /^ready in \d+ ms/.test(l)).length === 1, JSON.stringify(lines))
    } else {
      check('off Windows the unlock helper writes nothing in the log', lines.length === 0, JSON.stringify(lines))
    }
    check('its lines are few (never one per unlock) and hold nothing but what they say', lines.length <= 6 &&
      lines.every((l) => shapes.some((s) => s.test(l)) && (/^ready in/.test(l) || tail.test(l))), JSON.stringify(lines))
  }

  console.log('\n-- a window closing writes the activity log entries it still holds --')
  {
    const cp = require('child_process')
    const locksLib = require('../lib/locks.js')
    const logRoot = store.getRoot(vscode)
    const lf = locksLib.lockPath(logRoot, 'activity')
    fs.mkdirSync(path.dirname(lf), { recursive: true })
    const kid = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], { stdio: 'ignore' })
    fs.writeFileSync(lf, JSON.stringify({ pid: kid.pid, token: 'x', at: Date.now() }))
    const mark = 'closing-' + Date.now()
    const id = actLib.record(logRoot, { kind: 'lastday', accountLabel: mark }, { key: mark })
    const has = () => actLib.list(logRoot, { limit: 500 }).entries.some((e) => e.accountLabel === mark)
    check('with the lock busy the entry is held, not written', id === null && !has())
    fs.rmSync(lf, { force: true })
    kid.kill()
    const took0 = Date.now()
    await ext.deactivate()
    check('deactivate writes it, right after a miss (the two second pause does not stop it)', has() && Date.now() - took0 < 1500)
    const kid2 = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], { stdio: 'ignore' })
    fs.writeFileSync(lf, JSON.stringify({ pid: kid2.pid, token: 'x', at: Date.now() }))
    actLib.record(logRoot, { kind: 'lastday', accountLabel: mark + 'b' }, { key: mark + 'b' })
    const t1 = Date.now()
    let threw = null
    try { await ext.deactivate() } catch (e) { threw = e }
    const took = Date.now() - t1
    check('with the lock still busy, deactivate gives up after about a second and never throws', !threw && took < 2500, took + ' ms ' + (threw && threw.message))
    fs.rmSync(lf, { force: true })
    kid2.kill()
  }

  console.log('\n===== ' + pass + ' passed, ' + fail + ' failed =====')
  fs.rmSync(TEST_ROOT, { recursive: true, force: true })
  fs.rmSync(FAKE_HOME, { recursive: true, force: true })
  fs.rmSync(TEST_ROOT + '-vscode', { recursive: true, force: true })
  process.exit(fail ? 1 : 0)
}

async function remoteWiring(remembered) {
  const contract = require('../lib/remote-contract')
  const { createEngine, resolveVectors, answerMatches } = require('./remote-engine')
  const V = resolveVectors(JSON.parse(fs.readFileSync(path.join(__dirname, 'remote-vectors.json'), 'utf8')))
  const cmd = registered[contract.COMMANDS.switcher]
  check('the hidden command is registered', typeof cmd === 'function')
  const engine = createEngine({ state: V.states['ready-devices'], now: () => V.now, push: (st) => cmd(contract.request('changed', { state: st })) })
  const exWas = vscode.commands.executeCommand
  const whereWas = settings.claudeswitcher.accountsView
  let answering = true
  vscode.commands.executeCommand = async (id, ...args) => {
    executed.push({ id, args })
    if (id === contract.COMMANDS.awaydesk) {
      if (!answering) throw new Error('command \'' + id + '\' not found')
      return engine.handle(args[0])
    }
    return undefined
  }
  vscode.extensions = { getExtension: (id) => (id === 'clumsyboss.awaydesk' ? { id } : undefined), onDidChange: () => ({ dispose() {} }) }
  settings.claudeswitcher.accountsView = 'tab'
  remembered.delete('claudeswitcher.remoteOpenedOnInstall')
  ext._test.resetRemote()
  ext._test.setRemotePlatform('win32')
  try {
    const opened = await cmd(contract.request('open', { reason: 'command' }))
    check('open: the Accounts page is shown', opened && opened.opened === true && panels.some((p) => p.visible && p.webview.handler))
    const tab = [...panels].reverse().find((p) => p.visible && p.webview.handler)
    const posts = (n) => tab.webview.posted.slice(n)
    check('the pop-up is not asked for before the page is ready', !tab.webview.posted.some((m) => m.type === 'remote' && m.open))
    let n = tab.webview.posted.length
    await tab.webview.handler({ type: 'ready' })
    const afterReady = posts(n)
    const firstRemote = afterReady.findIndex((m) => m.type === 'remote')
    check('ready: the remote state goes to the page always, before the whole state', firstRemote >= 0 && firstRemote < afterReady.findIndex((m) => m.type === 'state'))
    check('then the page is told to open the pop-up, once', afterReady.filter((m) => m.type === 'remote' && m.open === 'command').length === 1, JSON.stringify(afterReady.map((m) => m.type + (m.open || ''))))
    const r = afterReady.filter((m) => m.type === 'remote').pop().remote
    check('the remote state: Awaydesk\'s state with the engine and the words', r.engine === 'ready' && r.platform === 'windows' && r.devices.length === 2 && /^Connected /.test(r.devices[0].when))
    check('and the whole state carries it too', ext._test.pageState().remote && ext._test.pageState().remote.engine === 'ready')
    n = tab.webview.posted.length
    await tab.webview.handler({ type: 'ready' })
    check('a second ready posts it again, though nothing changed', posts(n).some((m) => m.type === 'remote') && !posts(n).some((m) => m.open))

    for (const v of V.switcher) {
      await ext._test.freshRemoteOpen(!!(v.given && v.given.openedOnInstall))
      const a = await cmd(JSON.parse(JSON.stringify(v.request)))
      check('the Switcher answers "' + v.name + '" as the examples say', answerMatches(a, v.answer, v.free), JSON.stringify(a))
    }
    await ext._test.freshRemoteOpen(false)
    await cmd(contract.request('open', { reason: 'installed' }))
    check('open for "installed" is marked done for this PC', remembered.get('claudeswitcher.remoteOpenedOnInstall') === true)

    let clockAt = V.now
    ext._test.setRemoteClock(() => clockAt)
    await ext._test.freshRemoteOpen(true)
    const openCmd = () => cmd(contract.request('open', { reason: 'command' }))
    n = tab.webview.posted.length
    check('open from a command: granted', (await openCmd()).opened === true)
    await tab.webview.handler({ type: 'ready' })
    clockAt += 4999
    check('a second open within 5 seconds: refused, nothing moves', (await openCmd()).opened === false &&
      posts(n).filter((m) => m.type === 'remote' && m.open).length === 1)
    clockAt += 1
    await tab.webview.handler({ type: 'remoteOpen' })
    check('while the pop-up is open: refused', (await openCmd()).opened === false)
    await tab.webview.handler({ type: 'remoteClose' })
    check('after it closed, 5 seconds on: granted again', (await openCmd()).opened === true)
    await ext._test.freshRemoteOpen(true)
    ext._test.setRemoteClock(null)

    n = tab.webview.posted.length
    const statesBefore = tab.webview.posted.filter((m) => m.type === 'state').length
    await tab.webview.handler({ type: 'remoteOpen' })
    check('remoteOpen: Awaydesk is told to watch', engine.watching() === true)
    check('and the page gets the remote state, not the whole state', posts(n).some((m) => m.type === 'remote') && tab.webview.posted.filter((m) => m.type === 'state').length === statesBefore)
    const actsBefore = engine.acts().length
    await tab.webview.handler({ type: 'remoteRemove', id: 'dev-1' })
    await tab.webview.handler({ type: 'remoteAccess', on: false })
    await tab.webview.handler({ type: 'remoteDisable', deleteRecord: false })
    const acts = engine.log.filter((x) => x && x.op === 'act').slice(actsBefore)
    check('the page\'s messages reach Awaydesk as { op: act, action, args }', JSON.stringify(acts.map((x) => [x.action, x.args])) ===
      JSON.stringify([['remove', { id: 'dev-1' }], ['access', { on: false }], ['disable', { deleteRecord: false }]]), JSON.stringify(acts))
    const logBefore = engine.log.length
    for (const m of [{ type: 'remoteRemove', id: 5 }, { type: 'remoteRemove', id: 'dev-2', name: 'x' }, { type: 'remoteAccess', on: 'off' }, { type: 'remoteStart', extra: 1 },
      { type: 'remoteDisable' }, { type: 'remoteReset', id: 'x'.repeat(100000) }, { type: 'remoteFormat' }, { type: 'remoteRemove', id: 'dev-404' }]) await tab.webview.handler(m)
    check('wrong types, extra fields, huge strings and unknown messages reach nothing', engine.log.length === logBefore, JSON.stringify(engine.log.slice(logBefore)))
    n = tab.webview.posted.length
    const statesAsked = engine.ops().filter((op) => op === 'state').length
    engine.finish()
    for (let i = 0; i < 5; i++) await new Promise((res) => setImmediate(res))
    await ext._test.remote().idle()
    check('Awaydesk\'s push (changed): the Switcher asks for the state and the page gets that as a remote message',
      engine.ops().filter((op) => op === 'state').length > statesAsked && posts(n).some((m) => m.type === 'remote' && m.remote.stage === 'disabled'))
    await tab.webview.handler({ type: 'remoteClose' })
    check('remoteClose ends the watch', engine.watching() === false)

    const visFns = []
    const goneFns = []
    const side = { visible: true, webview: mockWebview(),
      onDidChangeVisibility: (fn) => { visFns.push(fn); return { dispose() {} } }, onDidDispose: (fn) => { goneFns.push(fn); return { dispose() {} } } }
    viewProvider.provider.resolveWebviewView(side)
    await side.webview.handler({ type: 'ready' })
    await side.webview.handler({ type: 'remoteOpen' })
    check('the sidebar opens it: watching', engine.watching() === true)
    side.visible = false
    visFns.forEach((f) => f())
    await new Promise((res) => setImmediate(res))
    check('the sidebar hidden: the watch ends', engine.watching() === false)
    side.visible = true
    visFns.forEach((f) => f())
    for (let i = 0; i < 5; i++) await new Promise((res) => setImmediate(res))
    check('the sidebar shown again with its pop-up still open: watched again', engine.watching() === true)
    await side.webview.handler({ type: 'remoteOpen' })
    goneFns.forEach((f) => f())
    await new Promise((res) => setImmediate(res))
    check('the sidebar closed: the watch ends', engine.watching() === false)

    vscode.extensions = { getExtension: () => undefined, onDidChange: () => ({ dispose() {} }) }
    ext._test.resetRemote()
    ext._test.setRemotePlatform('linux')
    ext._test.setRemoteWindow('wsl')
    await tab.webview.handler({ type: 'remoteOpen' })
    const inWsl = ext._test.pageState().remote
    check('a WSL window: getExtension sees nothing, Awaydesk\'s hello answers: ready on Windows', inWsl.engine === 'ready' && inWsl.platform === 'windows' && engine.watching() === true,
      JSON.stringify({ engine: inWsl.engine, platform: inWsl.platform }))
    await tab.webview.handler({ type: 'remoteClose' })
    ext._test.setRemoteWindow(undefined)

    delete vscode.extensions
    answering = false
    ext._test.resetRemote()
    ext._test.setRemotePlatform('darwin')
    const ranBefore = executed.length
    await tab.webview.handler({ type: 'remoteOpen' })
    await tab.webview.handler({ type: 'remoteStart' })
    const ran = executed.slice(ranBefore)
    check('on a Mac without Awaydesk only hello is asked, nothing installed, and the state says platform other',
      ran.every((e) => e.id === contract.COMMANDS.awaydesk && e.args[0].op === 'hello') && ext._test.pageState().remote.platform === 'other', JSON.stringify(ran))
    ext._test.setRemotePlatform('win32')
    check('on Windows without Awaydesk the state draws Welcome', ext._test.pageState().remote.engine === 'missing' && ext._test.pageState().remote.stage === 'new')
  } finally {
    ext._test.setRemoteWindow(undefined)
    vscode.commands.executeCommand = exWas
    delete vscode.extensions
    if (whereWas === undefined) delete settings.claudeswitcher.accountsView
    else settings.claudeswitcher.accountsView = whereWas
    ext._test.resetRemote()
    ext._test.setRemotePlatform(null)
  }
}

main().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(1) })
