const vscode = require('vscode')
const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('./lib/store')
const fsx = require('./lib/fsx')
const claude = require('./lib/claude')
const envBridge = require('./lib/env')
const usageLib = require('./lib/usage')
const remoteAccess = require('./lib/remote-access')
const profilesLib = require('./lib/profiles')
const liveLib = require('./lib/live')
const secretsLib = require('./lib/secrets')
const shell = require('./lib/shell')
const credstore = require('./lib/credstore')
const trackerLib = require('./lib/tracker')
const locksLib = require('./lib/locks')
const windowsLib = require('./lib/windows')
const editionLib = require('./lib/edition')
const explainLib = require('./lib/explain')
const readingsLib = require('./lib/readings')
const editorsLib = require('./lib/editors')
const moveLib = require('./lib/movefile')
const transferLib = require('./lib/transfer')
const autoLib = require('./lib/autocontinue')
const kickoffLib = require('./lib/kickoff')
const switchLib = require('./lib/switch')
const preferencesLib = require('./lib/preferences')
const artifactsLib = require('./lib/artifacts')
const contextLib = require('./lib/context')
const pageLib = require('./ui/page')
const welcomeLib = require('./lib/welcome')
const chatPins = require('./lib/chatpins')
const loginsLib = require('./lib/logins')
const chatlinkLib = require('./lib/chatlink')
const oneloginLib = require('./lib/onelogin')
const signinLib = require('./lib/signin')
const healthLib = require('./lib/health')
const requestsLib = require('./lib/requests')
const cardsLib = require('./lib/cards')
const updatesLib = require('./lib/updates')
const remoteLib = require('./lib/remoteaccess')
const remoteContract = require('./lib/remote-contract')
const activityLib = require('./lib/activity')
const terminalsLib = require('./lib/terminals')

const DEFAULT_NAME = store.DEFAULT_NAME
const VIEW_ID = 'claudeswitcher.accountsView'
const PANEL_TYPE = 'claudeswitcher.accounts'
const CONTAINER_ID = 'claudeAccounts'

let edition = editionLib.EXPERIMENTAL
let version = null

let statusBar
let usageBar
let daysBar
let pinDaysBar
let usageTimer
let output

function log(msg) {
  if (output) output.appendLine('[' + new Date().toISOString() + '] ' + msg)
}

function root() { return store.getRoot(vscode) }

function labelOf(name) { return (name && store.displayOf(root(), name).label) || name }

function logAct(entry, opts) {
  try {
    const id = activityLib.record(root(), entry, opts)
    if (id) logChanged()
    return id
  } catch (e) { log('activity log: ' + (e && e.message)); return null }
}

function logFlush() {
  try { if (activityLib.flush(root())) logChanged() } catch (e) { log('activity log: ' + (e && e.message)) }
}

function logFlushAtClose() {
  try { activityLib.flush(root(), activityLib.EXIT_WAIT_MS) } catch (e) { log('activity log: ' + (e && e.message)) }
}

function logActUpdate(key, patch) {
  try { if (key && activityLib.update(root(), key, patch)) logChanged() } catch (e) { log('activity log: ' + (e && e.message)) }
}

let logOpenInPage = false
function sendLog(older, before) {
  try {
    const r = activityLib.list(root(), before === undefined ? {} : { before })
    for (const w of pageWebviews()) w.postMessage({ type: 'log', entries: r.entries, more: r.more, older: !!older }).then(() => {}, () => {})
  } catch (e) { log('activity log: ' + (e && e.message)) }
}
function logChanged() {
  if (logOpenInPage && pageOnScreen()) {
    sendLog(false)
    try { activityLib.markSeen(root()) } catch (e) { log('activity log: ' + (e && e.message)) }
  }
  postState()
}

function usedPercent(name, which) {
  const row = snapshotRows().find((r) => r.name === name)
  if (!row) return undefined
  const p = (l) => (l && typeof l.percent === 'number' ? l.percent : null)
  const s = p(row.session)
  const w = which === 'session' ? null : p(row.weekly)
  const m = which === 'weekly' ? (w === null ? -1 : w) : Math.max(s === null ? -1 : s, w === null ? -1 : w)
  return m < 0 ? undefined : Math.round(m)
}

function byLabel(a, b) {
  return String(labelOf(a.name)).localeCompare(String(labelOf(b.name)), undefined, { numeric: true, sensitivity: 'base' })
}

function inOrder(list) { return cardsLib.ordered(list, prefOf('accountOrder'), byLabel) }

function windowPinnedDir() {
  const v = process.env.CLAUDE_CONFIG_DIR
  return v && v.trim() ? v.trim() : null
}

function firstFolder() {
  const f = vscode.workspace.workspaceFolders
  return f && f.length ? f[0].uri.fsPath : null
}

let pinState = null

function pinnedHere() {
  return !!(pinState && pinState.ready && (pinState.source === 'pin' || pinState.source === 'launch'))
}

function applyPin() {
  const folder = firstFolder()
  const launched = windowPinnedDir()
  if (launched) {
    pinState = { source: 'launch', dir: launched, name: windowsLib.nameForDir(root(), launched), ready: true, folder }
    return
  }
  let name = null
  try { name = folder ? store.getPin(root(), folder) : null } catch (e) { pinState = { error: e && e.message }; return }
  if (!name) { pinState = null; return }
  const ready = pinningWorks(name) || passReadyNow(name)
  pinState = { source: 'pin', name, ready, folder, problem: ready ? null : 'no-pinning' }
}

const PINNING_MARGIN_MS = 60 * 60 * 1000

function pinningOf(name) {
  try {
    const i = name ? loginsLib.info(root(), name) : null
    return i && i.expiresAt ? { expiresAt: i.expiresAt } : null
  } catch { return null }
}

function pinningReady(name) {
  const p = pinningOf(name)
  return !!(p && p.expiresAt > Date.now() + PINNING_MARGIN_MS)
}

function repin() {
  applyPin()
  if (pinState) log('folder pin: ' + JSON.stringify({ source: pinState.source, name: pinState.name, ready: pinState.ready }))
  syncPins().catch((e) => log('pins: ' + (e && e.message)))
  refreshAll()
}

function runningOn() {
  const out = new Map()
  try { for (const u of loginsLib.listInUse(root())) if (u.sessionId && u.name) out.set(u.sessionId, u.name) } catch {  }
  for (const p of pocketList()) {
    if (p.follow) continue
    if (p.sessionId && p.account) out.set(p.sessionId, p.account)
    else if (p.sessionId && p.account === null) out.delete(p.sessionId)
  }
  return out
}

function pinTick() {
  let running = null
  let seats = null
  return {
    get running() { return running || (running = runningOn()) },
    get seats() { return seats || (seats = seatList()) },
  }
}

let seatsModule
let seatsOverride = null
function seatsLib() {
  if (!seatsOverride && seatsModule === undefined) {
    try { seatsModule = require('./lib/seats') } catch (e) {
      seatsModule = null
      if (!e || e.code !== 'MODULE_NOT_FOUND') log('seats: ' + (e && e.message))
    }
  }
  const m = seatsOverride || seatsModule
  try { return m && m.supported(process.platform) ? m : null } catch { return null }
}

let pocketsModule
let pocketsOverride = null
function pocketsLib() {
  if (!pocketsOverride && pocketsModule === undefined) {
    try { pocketsModule = require('./lib/pockets') } catch (e) {
      pocketsModule = null
      if (!e || e.code !== 'MODULE_NOT_FOUND') log('pockets: ' + (e && e.message))
    }
  }
  const m = pocketsOverride || pocketsModule
  try { return m && m.supported(process.platform) ? m : null } catch { return null }
}

const isPocket = (x) => !!x && x.kind === 'pocket'
const asPocket = (x) => ({ ...x, kind: 'pocket' })

function pocketList() {
  const p = pocketsLib()
  if (!p) return []
  try { return (p.list(root()) || []).filter(Boolean).map(asPocket) } catch (e) { log('pockets: ' + (e && e.message)); return [] }
}

function pocketsOfChat(chatId) {
  const p = pocketsLib()
  if (!p) return []
  try { return (p.forChat(root(), chatId) || []).filter(Boolean).map(asPocket) } catch (e) { log('pockets: ' + (e && e.message)); return [] }
}

function terminalPockets() { return pocketsLib() }

function seatList() {
  const out = pocketList()
  const s = seatsLib()
  if (!s) return out
  try { return out.concat(s.list(root()) || []) } catch (e) { log('seats: ' + (e && e.message)); return out }
}

async function linkChatsNow() {
  if (!chatlinkLib.pending()) return
  try { await chatlinkLib.refresh() } catch {  }
}

function pinnedAway(list) {
  let pins
  try { pins = new Map(chatPins.read(root()).map((p) => [p.id, p])) } catch { return [] }
  if (!pins.size) return []
  const by = new Map()
  for (const p of list || pocketList()) {
    const pin = p.sessionId ? pins.get(p.sessionId) : null
    if (!pin || !(p.follow || (p.linked && p.account !== pin.name))) continue
    if (!by.has(p.sessionId)) by.set(p.sessionId, { pin, pockets: [] })
    by.get(p.sessionId).pockets.push(p)
  }
  return [...by.values()]
}

function pinnedPocketIds() {
  let pins
  try { pins = new Map(chatPins.read(root()).map((p) => [p.id, p.name])) } catch { return [] }
  if (!pins.size) return []
  const works = new Map()
  const ok = (name) => { if (!works.has(name)) works.set(name, pinningWorks(name)); return works.get(name) }
  return pocketList().filter((p) => p.sessionId && pins.has(p.sessionId) && ok(pins.get(p.sessionId))).map((p) => p.id)
}

let settlingPins = null
const settleSaid = new Map()
function settlePinnedPockets() {
  if (settlingPins) return settlingPins
  settlingPins = (async () => {
    for (const { pin, pockets } of pinnedAway()) {
      const title = liveTitle(pin.id, pin.title) || pin.title || pin.id
      const how = pockets.some((x) => x.linked) ? ' (found it by its process)' : ''
      if (!pinningWorks(pin.name)) {
        if (settleSaid.get(pin.id) !== 'no-login:' + pin.name) {
          settleSaid.set(pin.id, 'no-login:' + pin.name)
          log('chat pins: "' + title + '" is pinned to "' + pin.name + '", which has no pass or pinning login ready yet; it moves there, without a restart, once it has one')
        }
        continue
      }
      const r = await movePockets(pockets, pin.name, 'pinned')
      if (r.ok) {
        settleSaid.delete(pin.id)
        waitingChats.delete(pin.id)
        log('chat pins: pinned "' + title + '" to "' + pin.name + '" without a restart' + how)
      } else if (settleSaid.get(pin.id) !== r.reason + ':' + pin.name) {
        settleSaid.set(pin.id, r.reason + ':' + pin.name)
        log('chat pins: couldn\'t move "' + title + '" to "' + pin.name + '" without a restart (' + r.reason + '); tried again in the next round')
      }
    }
  })().catch((e) => log('chat pins: ' + (e && e.message))).finally(() => { settlingPins = null })
  return settlingPins
}

function seatOf(chatId, tick) {
  if (!chatId) return null
  if (tick) {
    const all = tick.seats.filter((x) => x && x.sessionId === chatId)
    return all.length ? all : null
  }
  const all = pocketsOfChat(chatId)
  const s = seatsLib()
  if (s) {
    try { all.push(...(s.allForChat ? s.allForChat(root(), chatId) : [s.forChat(root(), chatId)].filter(Boolean))) } catch (e) { log('seats: ' + (e && e.message)) }
  }
  return all.length ? all : null
}

async function turnSeat(handles, to, why) {
  if (!handles || !handles.length) return { ok: false, reason: 'no-seat' }
  const pockets = handles.filter(isPocket)
  const seats = handles.filter((x) => !isPocket(x))
  if (!pockets.length) return turnSeats(seats, to)
  const r = await movePockets(pockets, to, why)
  if (!r.ok || !seats.length) return r
  const t = await turnSeats(seats, to)
  if (!t.ok) {
    for (const from of new Set(pockets.map((x) => x.account).filter((a) => a && a !== to))) {
      const back = await movePockets(pockets.filter((x) => x.account === from), from, 'put back')
      if (!back.ok) log('pockets: couldn\'t put a pocket back on "' + from + '" after its seat couldn\'t be turned (' + back.reason + ')')
    }
  }
  return t
}

async function movePockets(pockets, to, why) {
  const p = pocketsLib()
  if (!p || !pockets.length) return { ok: false, reason: 'no-pocket' }
  try {
    const r = await p.move(root(), pockets.map((x) => x.id), to, { log: (m) => log('pockets: ' + m) })
    if (r && r.ok) { tellUnapprovedMoves(pockets.map((x) => x.account), to); syncTerminalChats(why) }
    if (r && (r.ok || r.reason === 'same')) return { ok: true }
    return { ok: false, reason: (r && r.reason) || 'error', detail: r && r.detail }
  } catch (e) {
    return { ok: false, reason: 'error', detail: e && e.message }
  }
}

async function turnSeats(seats, to) {
  const s = seatsLib()
  if (!s || !seats || !seats.length) return { ok: false, reason: 'no-seat' }
  try {
    const r = await s.move(root(), seats.map((x) => x.id), to, {
      log: (m) => log('seats: ' + m),
      onProblem: () => seatMixupCheck(),
    })
    if (r && r.ok) tellUnapprovedMoves(seats.map((x) => x.account), to)
    if (r && (r.ok || r.reason === 'same')) return { ok: true }
    return { ok: false, reason: (r && r.reason) || 'error', detail: r && r.detail }
  } catch (e) {
    return { ok: false, reason: 'error', detail: e && e.message }
  }
}

const SEAT_RETRY_REASONS = ['renewing', 'locked']
const SEAT_RETRIES = 3
let seatRetryMs = 20 * 1000

async function turnSeatRetrying(chatId, to, first, goOn, why) {
  let seats = first
  let r = await turnSeat(seats, to, why)
  for (let i = 0; i < SEAT_RETRIES && !r.ok && SEAT_RETRY_REASONS.includes(r.reason); i++) {
    await new Promise((res) => setTimeout(res, seatRetryMs))
    if (!goOn()) return { ok: false, reason: 'given-up' }
    seats = seatOf(chatId)
    if (!seats) return { ok: false, reason: 'no-seat' }
    r = await turnSeat(seats, to, why)
  }
  return r
}

function seatMixupCheck() {
  const s = seatsLib()
  if (!s || !s.takeMixup) return
  let r = null
  try { r = s.takeMixup(root()) } catch { r = null }
  if (!r) return
  const line = s.mixupLine(r)
  log('seats: told: ' + line)
  logAct({ kind: 'seatmixup', line }, { key: 'seatmixup:' + (r.at || Date.now()) })
  notify('warn', line + ' Don\'t sign in or out on these two accounts; send the Switcher\'s Output lines.')
}

function claudeCacheMixed() {
  const active = profilesLib.activeProfile(root())
  try { if (loginsLib.listInUse(root()).some((u) => u.name && u.name !== active)) return true } catch {  }
  return followingElsewhere(active).size > 0
}

function followingElsewhere(active) {
  const out = new Set()
  for (const p of pocketList()) if (p.follow && p.account && p.account !== active) out.add(p.account)
  return out
}

function accountCtx() {
  return { pins: store.getPins(root()), chatPins: chatPins.read(root()), liveLog: store.getLiveLog(root()), running: runningOn() }
}

function currentAccount() {
  const chat = focusedChatPin()
  if (chat) return { dir: null, name: chat, pinned: true, byKey: true, chat: true }
  if (pinnedHere()) return { dir: pinState.source === 'launch' ? pinState.dir : null, name: pinState.name, pinned: true, byKey: pinState.source === 'pin' }
  const launched = windowPinnedDir()
  if (launched) return { dir: launched, name: windowsLib.nameForDir(root(), launched), pinned: true }
  return { dir: null, name: profilesLib.activeProfile(root()), pinned: false }
}

function trustedTip(lines, commands) {
  const md = new vscode.MarkdownString(lines.filter((x) => x !== null && x !== undefined).join('\n\n'))
  md.supportThemeIcons = true
  md.isTrusted = { enabledCommands: commands }
  return md
}

function loginExpiryOf(name, dir, inUse) {
  const live = inUse ? usageLib.readLiveLoginExpiry(root(), dir) : null
  if (live) return live
  const m = name ? profilesLib.readMeta(root(), name) : {}
  return typeof m.loginExpiresAt === 'number' ? m.loginExpiresAt : null
}

function loginSuffix(expiresAt) {
  if (!prefOf('statusLoginDays')) return ''
  const t = usageLib.loginDaysText(expiresAt)
  return t ? ' (' + t + ')' : ''
}

function loginLine(expiresAt) {
  if (typeof expiresAt !== 'number') return null
  const days = Math.floor((expiresAt - Date.now()) / 86400000)
  const when = new Date(expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  return expiresAt < Date.now() ? '⚠ Login expired on ' + when + '. Sign in again from the Accounts page.'
    : 'Login: sign in again by ' + when + ' (' + (days === 0 ? 'today' : days === 1 ? '1 day left' : days + ' days left') + ').'
}

function updateMark() { return updateNotice && !updateNotice.restart ? ' $(arrow-circle-up)' : '' }
function updateLine() {
  return updateNotice && !updateNotice.restart ? '$(arrow-circle-up) Switcher ' + updateNotice.version + ' is available (you have ' + updateNotice.current + '). Open the Accounts page to update.' : null
}

function updateStatusBar() {
  if (!statusBar) return

  if (pinnedHere()) {
    const name = pinState.name
    const disp = name ? store.displayOf(root(), name) : { label: 'pinned', icon: 'account' }
    const meta = name ? profilesLib.readMeta(root(), name) || {} : {}
    statusBar.command = 'claudeswitcher.pinFolder'
    const pin = pinState.source === 'pin' && name ? pinningOf(name) : null
    const until = pin ? pin.expiresAt : loginExpiryOf(name, pinState.dir, true)
    statusBar.text = '$(pin) ' + disp.label + updateMark()
    statusBar.backgroundColor = undefined
    statusBar.tooltip = trustedTip([
      '**This window is pinned to ' + mdEscape(disp.label) + '**',
      meta.email ? 'Email: ' + mdEscape(meta.email) : null,
      pin ? 'Pinning login: ' + daysWords(pin.expiresAt) + '.' : loginLine(until),
      pinState.folder ? 'Folder: ' + mdEscape(pinState.folder) : null,
      'Chats in this folder run as ' + mdEscape(disp.label) + ', on its pinning login, so they never sign your other chats out. ' +
        'They keep your usual settings, skills and history. The global switcher doesn\'t change this folder.',
      updateLine(),
      '', 'Click to change or remove this folder\'s pin.',
    ], [])
    statusBar.show()
    return
  }

  const active = profilesLib.activeProfile(root())
  const id = profilesLib.currentIdentity()
  const disp = active ? store.displayOf(root(), active) : null
  const label = (disp && disp.label) || active || (id && id.email) || 'not saved'
  const launched = windowPinnedDir()
  statusBar.command = { command: 'claudeswitcher.globalSwitch', title: 'Open Accounts', arguments: ['page'] }
  const until = loginExpiryOf(active, null, true)
  statusBar.text = store.iconText((disp && disp.icon) || 'account') + ' ' + label + updateMark()
  statusBar.backgroundColor = active ? undefined : new vscode.ThemeColor('statusBarItem.warningBackground')
  statusBar.tooltip = trustedTip([
    '**Claude account: ' + mdEscape(label) + '**',
    id && id.email ? 'Email: ' + mdEscape(id.email) : null,
    id && id.org ? 'Org: ' + mdEscape(id.org) : null,
    loginLine(until),
    'Every window that isn\'t pinned uses this account. Your chats stay right where they are when you switch.',
    active ? null : '⚠ This login isn\'t saved yet. Open the Claude Accounts page and choose "Save it" so you can come back to it later.',
    active && store.getRemote(root(), active) === 'off' ? 'Remote Control: **off** for this account.' : null,
    active && store.getArtifacts(root(), active) === 'off' ? 'Artifacts: **off** for this account.' : null,
    launched ? '⚠ This window was launched with CLAUDE_CONFIG_DIR=' + mdEscape(launched) + ', so it does not follow the switcher.' : null,
    store.registryError(root()) ? '⚠ ' + mdEscape(store.registryError(root())) : null,
    updateLine(),
    '', 'Click to switch accounts for every window that isn\'t pinned.',
  ], [])
  statusBar.show()
}

function usageShort(usage) {
  if (!usage) return null
  const p = (l) => (l && typeof l.percent === 'number' ? Math.round(l.percent) + '%' : null)
  const sc = Array.isArray(usage.scoped) ? usage.scoped[0] : null
  const model = sc && sc.scope && sc.scope.model && sc.scope.model.display_name
  const cells = [
    usage.session && p(usage.session) ? '5h ' + p(usage.session) : null,
    sc && p(sc) ? String(model || 'S').charAt(0).toUpperCase() + ' ' + p(sc) : null,
    usage.weekly && p(usage.weekly) ? 'W ' + p(usage.weekly) : null,
  ].filter(Boolean)
  return cells.length ? cells.join(' · ') : null
}

function daysShort(expiresAt) {
  const ms = expiresAt - Date.now()
  if (ms <= 0) return 'ended'
  return ms < DAY_MS ? Math.max(1, Math.floor(ms / 3600000)) + 'h' : Math.floor(ms / DAY_MS) + 'd'
}

function daysColour(expiresAt) {
  if (expiresAt <= Date.now()) return new vscode.ThemeColor('errorForeground')
  return expiresAt - Date.now() < 5 * DAY_MS ? new vscode.ThemeColor('editorWarning.foreground') : undefined
}

function updateDaysBar() {
  if (!daysBar || !pinDaysBar) return
  const cur = currentAccount()
  const name = cur.name
  const main = name && !cur.dir ? mainEndOf(name) : loginExpiryOf(name, cur.dir, true)
  const pin = name ? pinningOf(name) : null
  if (!prefOf('statusLoginDays') || typeof main !== 'number') { daysBar.hide(); pinDaysBar.hide(); return }
  const tip = ['Main login: ' + (main <= Date.now() ? 'ended.' : daysPhrase(main) + ' left.'),
    pin ? 'Pinning login: ' + (pin.expiresAt <= Date.now() ? 'ended.' : daysPhrase(pin.expiresAt) + ' left.') : null].filter(Boolean).join(' ')
  daysBar.text = daysShort(main)
  daysBar.color = daysColour(main)
  daysBar.tooltip = tip
  daysBar.show()
  if (!pin) { pinDaysBar.hide(); return }
  pinDaysBar.text = '· $(pin) ' + daysShort(pin.expiresAt)
  pinDaysBar.color = daysColour(pin.expiresAt)
  pinDaysBar.tooltip = tip
  pinDaysBar.show()
}

function focusedChatPin() {
  try {
    const g = vscode.window.tabGroups && vscode.window.tabGroups.activeTabGroup
    const t = g && g.activeTab
    const view = t && t.input && t.input.viewType
    if (typeof view !== 'string' || !/claudeVSCodePanel$/.test(view)) return null
    const p = chatPins.read(root()).find((x) => chatPins.tabMatches(t.label, x.title))
    return p && pinningWorks(p.name) ? p.name : null
  } catch { return null }
}

function usageIcon() {
  const v = vscode.workspace.getConfiguration('claudeswitcher').get('usageIcon')
  return v && store.validIcon(v) ? v : 'pulse'
}

function updateUsageBar() {
  if (!usageBar) return
  if (!prefOf('statusUsage')) { usageBar.hide(); return }
  const cur = currentAccount()
  const usage = cur.byKey ? usageOfAccount(cur.name) : usageLib.readBest(root(), cur.dir, { skipClaude: !cur.dir && claudeCacheMixed() })
  const text = usageShort(usage)
  const top = text ? usageLib.peak(usage) : 0
  usageBar.text = updatingAll ? '$(sync~spin) Updating…' : store.iconText(usageIcon()) + ' ' + (text ? text + (usage.stale ? ' (old)' : '') : '--')
  usageBar.backgroundColor = top >= 95
    ? new vscode.ThemeColor('statusBarItem.errorBackground')
    : top >= 80 ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined
  usageBar.tooltip = usageTooltip(cur, usage)
  usageBar.show()
  updateDaysBar()
}

function refreshAll() {
  updateStatusBar()
  updateUsageBar()
  updateContextBar()
  postState()
}

let contextBar = null
let contextCache = { chats: [], at: 0 }

const phoneScanned = new Map()

function scanPhone() {
  try {
    for (const c of contextCache.chats) {
      let m
      try { m = fs.statSync(c.file).mtimeMs } catch { continue }
      if (phoneScanned.get(c.file) === m) continue
      phoneScanned.set(c.file, m)
      for (const rec of contextLib.tailRecords(c.file)) {
        const p = activityLib.phoneIn(rec)
        if (!p || Date.now() - p.at > activityLib.KEEP_MS || activityLib.hasKey(root(), activityLib.phoneKey(c.id, p.key))) continue
        if (activityLib.recordPhone(root(), { chatId: c.id, chat: c.title, at: p.at, key: p.key, words: p.words })) logChanged()
      }
    }
  } catch (e) { log('activity log (phone): ' + (e && e.message)) }
}

let seenLoginKey

function liveLoginKey(creds) {
  const end = profilesLib.loginExpiresAt(creds)
  if (end) return 'end:' + end
  const rt = oauthRt(creds)
  return rt ? 'rt:' + require('crypto').createHash('sha256').update(rt).digest('hex').slice(0, 16) : null
}

function refreshContext() {
  if (!editionLib.hasFeature(edition, 'context')) return
  try {
    try {
      const prev = store.getLiveLog(root()).slice(-1)[0]
      const now = profilesLib.activeProfile(root())
      let owner = null
      let loginKey = null
      try {
        const c = profilesLib.liveCredentials(); owner = profilesLib.loginOwner(root(), c, now); loginKey = liveLoginKey(c)
        const p = pocketsLib()
        if (p && typeof p.noteLiveMcp === 'function') p.noteLiveMcp(c)
      } catch { loginKey = seenLoginKey }
      const loginChanged = seenLoginKey !== undefined && loginKey !== seenLoginKey
      seenLoginKey = loginKey
      if ((owner === now || (owner === null && loginChanged)) && store.recordLive(root(), now, undefined, 'seen')) {
        const at = (store.getLiveLog(root()).slice(-1)[0] || {}).at
        logAct({ kind: 'switch', by: 'seen', from: prev && prev.name, fromLabel: prev && labelOf(prev.name), to: now, toLabel: labelOf(now) },
          { key: 'seen:' + (prev ? prev.name : '') + '>' + now + ':' + at })
      }
    } catch {  }
    contextCache = { chats: contextLib.withFill(contextLib.recentChats({})), at: Date.now() }
    logFlush()
    scanPhone()
  } catch (e) { log('context: ' + (e && e.message)) }
  updateContextBar()
  postState()
}

function themeKind() {
  const k = vscode.window.activeColorTheme && vscode.window.activeColorTheme.kind
  return k === 1 || k === 4 ? 'light' : 'dark'
}

let compactAnim = null
let compactingIds = new Set()
let compactTick = 0
function checkCompacting() {
  if (!contextBar) return
  compactTick++
  const mine = contextLib.currentChat(contextCache.chats, firstFolder())
  const now = new Set()
  for (const c of contextCache.chats) {
    if (c !== mine && compactTick % 10 !== 0) {
      if (compactingIds.has(c.id)) now.add(c.id)
      continue
    }
    try { if (contextLib.isCompacting(c)) now.add(c.id) } catch {  }
  }
  const changed = now.size !== compactingIds.size || [...now].some((id) => !compactingIds.has(id))
  const finished = [...compactingIds].some((id) => !now.has(id))
  compactingIds = now
  if (changed) { updateContextBar(); postState() }
  if (finished && !compactAnim) { refreshContext(); return }
  const cur = contextLib.currentChat(contextCache.chats, firstFolder())
  const on = !!(cur && compactingIds.has(cur.id))
  if (on && !compactAnim) {
    let i = 0
    compactAnim = setInterval(() => { contextBar.text = contextLib.fillFrame(i++, 5) }, 100)
  } else if (!on && compactAnim) {
    clearInterval(compactAnim)
    compactAnim = null
    refreshContext()
  }
}

function updateContextBar() {
  if (!contextBar) return
  const chats = contextCache.chats
  const cur = contextLib.currentChat(chats, firstFolder())
  if (!cur) { contextBar.hide(); return }
  if (!compactAnim) contextBar.text = contextLib.brailleBar(cur.pct, 5)
  contextBar.color = new vscode.ThemeColor(cur.pct >= 95 ? 'charts.red' : cur.pct >= 80 ? 'charts.yellow' : 'charts.green')
  contextBar.tooltip = contextTooltip(cur, chats)
  contextBar.show()
}

function contextTooltip(cur, chats) {
  const theme = themeKind()
  const entry = (c, rows) => '**' + mdEscape(c.title) + '** · ' + c.pct + '%  \n![](' +
    contextLib.svgDataUri(contextLib.gridSvg(c.pct, { cols: 20, rows, size: 10, gap: 3, theme, shuffle: compactingIds.has(c.id) })) + ')'
  const parts = [entry(cur, 5)]
  for (const c of chats) if (c !== cur) parts.push(entry(c, 2))
  const md = new vscode.MarkdownString(parts.slice(0, 7).join('\n\n'))
  md.supportThemeIcons = true
  return md
}

function contextByAccount() {
  if (!editionLib.hasFeature(edition, 'context')) return {}
  const ctx = accountCtx()
  const out = {}
  for (const c of contextCache.chats) {
    const name = contextLib.accountOf(c, ctx)
    if (name && !out[name]) out[name] = { pct: c.pct, compacting: compactingIds.has(c.id) }
  }
  return out
}

function orgOf(name) {
  try { const w = profilesLib.savedWho(root(), name); if (w.orgUuid) return w.orgUuid } catch {  }
  try {
    const j = JSON.parse(fs.readFileSync(path.join(store.configDir(root(), name), '.claude.json'), 'utf8'))
    return (j && j.oauthAccount && j.oauthAccount.organizationUuid) || null
  } catch { return null }
}

const PREFS = {
  tint: { key: 'cards.tint', def: true },
  context: { key: 'cards.context', def: false },
  cardToggles: { key: 'cards.toggles', def: true },
  statusUsage: { key: 'statusBar.usage', def: true },
  statusLoginDays: { key: 'statusBar.loginDays', def: true },
  confirmOrgSwitch: { key: 'confirmOrganizationSwitch', def: true },
  approveMoves: { key: 'approveAccountMoves', def: true },
  trackAll: { key: 'trackAllAccounts', def: true },
  accountsView: { key: 'accountsView', def: 'tab', values: ['tab', 'sidebar'] },
  askSecondLogin: { state: 'claudeswitcher.askSecondLogin', def: true },
  compact: { state: 'claudeswitcher.compactView', def: false },
  validity: { state: 'claudeswitcher.validityStroke', def: true },
  listView: { state: 'claudeswitcher.listView', def: false },
  groupByOrg: { state: 'claudeswitcher.groupByOrg', def: false },
  accountOrder: { state: 'claudeswitcher.accountOrder', def: [], clean: (v) => cardsLib.cleanOrder(v, accountNames()) },
  dismissedNotes: { state: 'claudeswitcher.dismissedNotes', def: {}, clean: (v) => cardsLib.cleanNotes(v, accountNames()) },
}

function accountNames() { try { return profilesLib.list(root()).map((p) => p.name) } catch { return [] } }

function prefOf(name) {
  const p = PREFS[name]
  if (p.state) {
    const v = extContext && extContext.globalState ? extContext.globalState.get(p.state) : undefined
    if (p.clean) { const c = v === undefined ? null : p.clean(v); return c === null ? p.def : c }
    return typeof v === 'boolean' ? v : p.def
  }
  const v = vscode.workspace.getConfiguration('claudeswitcher').get(p.key)
  if (p.values) return p.values.includes(v) ? v : p.def
  return typeof v === 'boolean' ? v : p.def
}

function allPrefs() {
  const out = {}
  for (const name of Object.keys(PREFS)) out[name] = prefOf(name)
  return out
}

function setPref(name, value) {
  const p = Object.prototype.hasOwnProperty.call(PREFS, name) ? PREFS[name] : null
  if (!p) return Promise.resolve()
  if (p.clean) {
    if (!accountNames().length) return Promise.resolve()
    const c = p.clean(value)
    if (c === null) return Promise.resolve()
    value = c
  } else if (p.values ? !p.values.includes(value) : typeof value !== 'boolean') return Promise.resolve()
  if (p.state) return extContext && extContext.globalState ? Promise.resolve(extContext.globalState.update(p.state, value)) : Promise.resolve()
  return vscode.workspace.getConfiguration('claudeswitcher').update(p.key, value, vscode.ConfigurationTarget.Global)
}

const PRESERVED_THINKING_URL = 'https://platform.claude.com/docs/en/build-with-claude/preserved-thinking'

function setConfirmOrgSwitch(on) { return setPref('confirmOrgSwitch', !!on) }

function confirmOrgSwitchOn() { return prefOf('confirmOrgSwitch') }

async function confirmOrgSwitch(name) {
  if (!confirmOrgSwitchOn()) return true
  const active = profilesLib.activeProfile(root())
  if (!name || name === active) return true
  const id = active ? null : profilesLib.currentIdentity()
  const from = active ? orgOf(active) : (id && id.orgUuid)
  const to = orgOf(name)
  if (!from || !to || from === to) return true
  const pick = await notify('warn', labelOf(name) + ' is in another organization',
    { modal: true, detail: 'Chats that continue there can’t use Claude’s earlier thinking or cache, so the whole chat is read again and uses more tokens.' },
    'Learn More', 'Switch')
  if (pick === 'Learn More') {
    vscode.env.openExternal(vscode.Uri.parse(PRESERVED_THINKING_URL))
    return false
  }
  return pick === 'Switch'
}

function trackingEnabled() {
  return vscode.workspace.getConfiguration('claudeswitcher').get('trackAllAccounts') !== false
}

function mdEscape(t) { return String(t).replace(/[\r\n]+/g, ' ').replace(/[|\\[\]*_`<>!()#~]/g, (c) => '\\' + c) }

function useCell(l, withTime) {
  if (!l) return 'n/a'
  if (l.resetSince) return '0% (reset)'
  const left = withTime ? usageLib.untilTime(l.resetsAt) : null
  return l.percent + '%' + (left ? ' (' + left + ')' : '')
}

function usageOfAccount(name) {
  const r = snapshotRows().find((x) => x.name === name)
  if (!r) return null
  return { session: r.session || null, weekly: r.weekly || null, scoped: r.scoped ? [r.scoped] : [], fetchedAtMs: r.fetchedAtMs || null, stale: !!r.stale, staleWhy: r.staleWhy || null }
}

function snapshotRows() {
  try { return trackingEnabled() ? trackerLib.snapshot(root(), { skipClaudeCache: claudeCacheMixed() }) : [] } catch (e) {
    log('tracker snapshot: ' + e.message)
    return []
  }
}

function staleLine(cur, usage) {
  const who = mdEscape(labelOf(cur.name) || 'This account')
  const why = 'a chat runs on another account\'s pinning login, so Claude Code\'s own figures can\'t be told apart, and the Switcher hasn\'t read newer ones ' +
    '(usage tracking is off, or Anthropic asked it to wait).'
  if (usage && usage.stale && usage.fetchedAtMs && usage.staleWhy === 'failing') return '_' + who + '\'s figures are from ' + clockText(usage.fetchedAtMs) + ': its readings have failed since._'
  if (usage && usage.stale && usage.fetchedAtMs) return '_' + who + '\'s figures are from ' + clockText(usage.fetchedAtMs) + ': ' + why + '_'
  if (!usage && !cur.dir && !cur.byKey && claudeCacheMixed()) return '_No current figures for ' + who + ': ' + why + '_'
  return null
}

function rowOfUsage(name, usage) {
  const now = Date.now()
  const top = usage && usage.scoped && usage.scoped[0]
  const scoped = top ? usageLib.effective(top, now) : null
  return { name, active: true, needsLogin: false,
    session: usage ? usageLib.effective(usage.session, now) : null,
    weekly: usage ? usageLib.effective(usage.weekly, now) : null,
    scoped: scoped ? { ...scoped, model: usageLib.modelName(top) } : null,
    fetchedAtMs: (usage && usage.fetchedAtMs) || null }
}

function usageTooltip(cur, usage) {
  let rows = inOrder(snapshotRows()).sort((a, b) => b.active - a.active)
  if (!rows.length) rows = [rowOfUsage(cur.name, usage)]
  const named = rows.find((r) => r.scoped && r.scoped.model && r.scoped.model !== 'scoped')
  const model = named ? named.scoped.model : 'Fable'

  const GAP = '  ​'
  const table = [
    '| | Account | 5-hour' + GAP + ' | Weekly' + GAP + ' | ' + mdEscape(model) + ' |',
    '|---|---|--:|--:|--:|',
  ]
  for (const r of rows) {
    const label = mdEscape(labelOf(r.name) || r.name || 'This login')
    let name
    if (r.needsLogin) name = label + ' · login expired'
    else if (r.active || !r.name) name = '**' + label + '**'
    else if (r.pinningOnly) name = label + ' · pinning only'
    else {
      name = '[' + label + '](command:claudeswitcher.switchTo?' + encodeURIComponent(JSON.stringify([r.name])) +
        ' "Switch every window that isn\'t pinned to ' + label + '")'
      if (canStartSession(r)) {
        name += ' [$(play)](command:claudeswitcher.startSession?' + encodeURIComponent(JSON.stringify([r.name])) +
          ' "Start a 5-hour session for ' + label + '")'
      }
    }
    const cells = r.needsLogin ? ['sign in again' + GAP, '–' + GAP, '–']
      : [(r.noSession ? 'none' : useCell(r.session, true)) + GAP, useCell(r.weekly, true) + GAP, useCell(r.scoped, false)]
    table.push('| ' + (r.name && r.name === cur.name ? '$(check)' : '') + ' | ' + name + ' | ' + cells.join(' | ') + ' |')
  }

  const extra = usageLib.extraText(usage)
  const ownRow = (cur.name && rows.find((r) => r.name === cur.name)) || (usage ? rowOfUsage(cur.name, usage) : null)
  return trustedTip([
    mdEscape(explainLib.liveLine(cur.name ? labelOf(cur.name) : null, ownRow, Date.now(), { pinned: !!cur.pinned })),
    table.join('\n'),
    staleLine(cur, usage),
    extra ? 'Extra usage for ' + mdEscape(labelOf(cur.name) || 'this account') + ': ' + extra + ' this month.' : null,
    'Click to update every account.  \nClick a name to switch to that account globally.  \n_(pinned folders are unaffected)_',
    'Auto-continue: ' + (autoContinueOn() ? explainLib.sharesText(store.getAutoContinue(root()), model) : 'off'),
  ], ['claudeswitcher.switchTo', 'claudeswitcher.startSession'])
}

let trackerRunning = false
let trackerManual = false

const startingSessions = new Set()
let kickoffRun = null

function sessionRunning(limit) {
  if (!limit || limit.resetSince || !limit.resetsAt) return false
  return Date.parse(limit.resetsAt) > Date.now()
}

function canStartSession(row) {
  return editionLib.hasFeature(edition, 'startSession') && !!row && !!row.name && !row.active && !row.needsLogin && !row.pinningOnly &&
    !row.noSession && !sessionRunning(row.session) && !startingSessions.has(row.name)
}

let cardNoteSeq = 0
const cardNotesSent = []
function sendCardNote(name, text, tone) {
  const msg = { type: 'cardNote', name, text: String(text || '').slice(0, 300), tone: tone === 'fail' ? 'fail' : 'ok', id: 'n' + Date.now().toString(36) + '-' + (++cardNoteSeq) }
  cardNotesSent.push(msg)
  if (cardNotesSent.length > 50) cardNotesSent.shift()
  const targets = []
  if (panel && panel.visible) targets.push(panel.webview)
  if (view && view.visible) targets.push(view.webview)
  for (const w of targets) w.postMessage(msg).then(() => {}, () => {})
  return targets.length > 0
}

function noteOrNotify(name, text, tone) {
  if (sendCardNote(name, text, tone)) return
  notify(tone === 'fail' ? 'warn' : 'info', text)
}

const updatingOne = new Set()
async function updateAccount(nameArg) {
  const name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg) ? nameArg : null
  if (!name || updatingOne.has(name)) return
  updatingOne.add(name)
  const started = Date.now()
  let fail = null
  let skipped = null
  try {
    if (name === profilesLib.activeProfile(root())) {
      const live = (await refreshLiveQuietly()).live || {}
      if (live.failed) fail = live.failed
      else if (live.skipped) skipped = live.skipped
    } else {
      const r = await trackerLib.poll(root(), name, { force: true })
      if (r.skipped === 'needs-login' || r.skipped === 'token-expired') fail = 'it needs signing in again.'
      else if (r.skipped === 'paused' || r.failed === 'rate-limited') fail = explainLib.readFailText('rate')
      else if (r.skipped === 'busy') skipped = 'another window is reading it now.'
      else if (r.skipped === 'live') skipped = 'it became the live account just now; its figures come with the live account\'s next reading.'
      else if (r.skipped === 'moving') skipped = 'its login is being moved just now.'
      else if (r.skipped) skipped = 'it couldn\'t be read just now.'
      else if (r.failed) fail = explainLib.plainError(r.reason)
    }
  } catch (e) {
    log('update usage of "' + name + '": ' + (e && e.message))
    fail = explainLib.plainError(e)
  } finally { updatingOne.delete(name) }
  const row = snapshotRows().find((r) => r.name === name)
  if (!fail && row && row.readFail && readingsLib.triedAt(row.readFail) >= started) fail = explainLib.readFailText(row.readFail.kind)
  if (!fail && !skipped && !(row && (row.fetchedAtMs || 0) >= started)) skipped = 'no new figures came back.'
  const n = explainLib.updatedNote(row, fail, skipped)
  refreshAll()
  sendCardNote(name, n.text, n.tone)
}

function updatedNotes(started, live) {
  const liveName = profilesLib.activeProfile(root())
  for (const r of snapshotRows()) {
    if (r.readFail && readingsLib.triedAt(r.readFail) >= started) sendCardNote(r.name, 'Couldn\'t update: ' + explainLib.readFailText(r.readFail.kind), 'fail')
    else if ((r.fetchedAtMs || 0) >= started) { const n = explainLib.updatedNote(r); sendCardNote(r.name, n.text, n.tone) }
    else if (r.name === liveName && live && (live.failed || live.skipped)) { const n = explainLib.updatedNote(r, live.failed, live.skipped); sendCardNote(r.name, n.text, n.tone) }
  }
}

function recordLiveReading(res) {
  recordReadingOf(profilesLib.activeProfile(root()), res)
}

function recordReadingOf(name, res) {
  if (!name || !res) return
  try { logReadingChange(name, readingsLib.record(root(), name, res), res) } catch {  }
}

function liveFailClearedByClaude() {
  const name = profilesLib.activeProfile(root())
  if (!name) return
  const e = readingsLib.readAll(root())[name]
  if (!e || claudeCacheMixed()) return
  const c = usageLib.readUsage(null)
  if (c && (c.fetchedAtMs || 0) > readingsLib.triedAt(e)) recordReadingOf(name, { ok: true })
}

function logReadingChange(name, seen, res) {
  if (!seen || !readingsLib.worthLogging(seen.before, seen.after)) return
  if (!seen.after) log('usage of "' + name + '" can be read again')
  else log('usage of "' + name + '" couldn\'t be read (' + seen.after.kind + (readingsLib.noAccessOf(seen.after) ? ', no access' : '') + '): ' + ((res && res.reason) || 'no reason given'))
}

function tellNoAccess() {
  let names = []
  try { names = readingsLib.claimUntold(root()).filter((n) => profilesLib.exists(root(), n)) } catch { return }
  if (!names.length) return
  for (const n of names) logAct({ kind: 'noaccess', accountLabel: labelOf(n) }, { key: 'noaccess:' + n + ':' + Date.now() })
  notify('warn', explainLib.batchText(names.map(labelOf), 'may have lost access: its subscription or seat may have ended. It is left out of switching until it can be read again.',
    'may have lost access (the subscription or seat may have ended)') + (names.length > 1 ? '. They are left out of switching until they can be read again.' : ''), 'Open Accounts')
    .then((v) => { if (v === 'Open Accounts') openAccounts() }, () => {})
}

async function startSessionFor(nameArg) {
  if (!editionLib.hasFeature(edition, 'startSession')) return
  const name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg) ? nameArg : null
  if (!name || startingSessions.has(name)) return
  const label = labelOf(name)
  if (name === profilesLib.activeProfile(root())) {
    notify('info', '"' + label + '" is the account Claude Code is using, so its session starts with your next message.')
    return
  }
  const row = snapshotRows().find((r) => r.name === name)
  if (row && sessionRunning(row.session)) {
    notify('info', '"' + label + '" already has a 5-hour session running. It resets ' +
      (explainLib.resetWhen(Date.parse(row.session.resetsAt)) || 'in a moment') + '.')
    return
  }

  startingSessions.add(name)
  refreshAll()
  try {
    const res = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Starting a 5-hour session for "' + label + '"…' },
      () => kickoffLib.startSession(root(), name, { renew: trackerLib.renew, run: kickoffRun || undefined }))
    if (!res || !res.ok) {
      log('start session for "' + name + '" failed: ' + (res && res.reason))
      noteOrNotify(name, "Couldn't start a session for " + label + ': ' + explainLib.plainError((res && res.reason) || ''), 'fail')
      return
    }
    log('started a 5-hour session for "' + name + '"')
    try { await trackerLib.poll(root(), name, { force: true }) } catch (e) { log('usage after start: ' + (e && e.message)) }
    const after = snapshotRows().find((r) => r.name === name)
    const left = after && sessionRunning(after.session) ? usageLib.untilTime(after.session.resetsAt) : null
    const resets = after && sessionRunning(after.session) ? Date.parse(after.session.resetsAt) : NaN
    if (!sendCardNote(name, Number.isFinite(resets) ? 'Session started: resets ' + clockText(resets) : 'Session started: its usage catches up in a moment', 'ok')) {
      notify('info', 'Started a 5-hour session for "' + label + '".' +
        (left ? ' It resets in ' + left + '.' : ' Its usage will catch up in a moment.'))
    }
  } finally {
    startingSessions.delete(name)
    refreshAll()
  }
}

let handoffRun = null
let keepAliveRun = null
let limitChecking = false
const keepAliveBusy = new Set()
const LIMIT_WORDS = { session: '5-hour limit', weekly: 'weekly limit', model: 'weekly model limit' }
const ACTIVE_STOP = ['new', 'asked', 'waiting', 'switching', 'moving', 'sending', 'sent', 'trust']

function autoContinueOn() { return editionLib.hasFeature(edition, 'autoContinue') }

function clockText(ms) {
  const d = new Date(ms)
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + t
}

const sameProject = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

function chatIsHere(chat) {
  const f = firstFolder()
  return !!f && contextLib.folderKeys(f).some((k) => sameProject(k, chat.project))
}

function chatPin(chat, tick) {
  const running = (tick ? tick.running : runningOn()).get(chat.id)
  if (running) return running
  return pinnedTo(chat)
}

function pinnedTo(chat) {
  const own = chatPins.read(root()).find((p) => p.id === chat.id)
  if (own) return own.name
  for (const [folder, name] of Object.entries(store.getPins(root()))) {
    if (contextLib.folderKeys(folder).some((k) => sameProject(k, chat.project))) return name
  }
  return null
}

function openChat(sessionId, prompt) {
  vscode.commands.executeCommand('claude-vscode.primaryEditor.open', sessionId, prompt).then(() => {}, (e) => {
    log('open chat: ' + (e && e.message))
    notify('warn', "Couldn't open the chat in Claude Code. Open it yourself and type \"continue\".")
  })
}

const ROOM_SEEN_KEY = 'claudeswitcher.roomBackSeen'
const roomWaiting = {}
const roomPolled = new Set()
let roomChecking = false
const ROOM_READ_AFTER_MS = 60 * 1000

const roomTold = new Set()

function pageOnScreen() { return !!(noticesInPage && ((panel && panel.visible) || (view && view.visible))) }

async function roomBackCheck() {
  if (roomChecking) return
  if (!trackingEnabled()) { for (const k of Object.keys(roomWaiting)) delete roomWaiting[k]; return }
  roomChecking = true
  try {
    const gs = extContext && extContext.globalState
    const seenNow = () => { const v = gs && gs.get(ROOM_SEEN_KEY); return v && typeof v === 'object' ? v : {} }
    const seenFor = () => (pageOnScreen() ? {} : seenNow())
    let res = cardsLib.roomBack(snapshotRows(), roomWaiting, seenFor(), Date.now())
    let read = false
    for (const name of res.due) {
      const until = roomWaiting[name]
      const k = name + ':' + until
      if (!until || roomPolled.has(k) || Date.now() < until + ROOM_READ_AFTER_MS || trackerRunning) continue
      roomPolled.add(k)
      try {
        const r = await trackerLib.poll(root(), name, { after: until + ROOM_READ_AFTER_MS })
        if (r && (r.polled || r.skipped === 'fresh')) read = true
        else if (r && (r.skipped === 'busy' || r.skipped === 'paused')) roomPolled.delete(k)
      } catch (e) { log('room again: read ' + name + ': ' + (e && e.message)) }
    }
    if (read) { res = cardsLib.roomBack(snapshotRows(), roomWaiting, seenFor(), Date.now()); refreshAll() }
    const inPage = pageOnScreen()
    const fire = res.fire.filter((f) => !roomTold.has(f.name + ':' + f.until))
    const canTell = inPage || (panel && panel.visible) || (view && view.visible) || (vscode.window.state && vscode.window.state.focused)
    if (!fire.length || !canTell) return
    const active = profilesLib.activeProfile(root())
    const seen = Object.assign({}, seenNow())
    const names = new Set(accountNames())
    for (const k of Object.keys(seen)) if (!names.has(k)) delete seen[k]
    const tell = fire.filter((f) => f.name !== active && names.has(f.name) && (inPage || seen[f.name] !== f.until))
    for (const f of fire) { seen[f.name] = f.until; roomTold.add(f.name + ':' + f.until) }
    if (gs) await gs.update(ROOM_SEEN_KEY, seen)
    for (const f of tell) {
      log('room again: ' + f.name)
      logAct({ kind: 'roomagain', accountLabel: labelOf(f.name) }, { key: 'roomagain:' + f.name + ':' + f.until })
    }
    if (tell.length) {
      const first = tell[0].name
      const btn = 'Switch to ' + labelOf(first)
      notify('info', explainLib.batchText(tell.map((f) => labelOf(f.name)), 'has room again.', 'have room again') + (tell.length > 1 ? '.' : ''), btn).then(async (v) => {
        if (v === btn && await confirmOrgSwitch(first)) await switchTo(first, { by: 'roomback' })
      }, () => {})
    }
  } catch (e) {
    log('room again: ' + (e && e.message))
  } finally {
    roomChecking = false
  }
}

async function checkLimits() {
  if (!autoContinueOn() || limitChecking) return
  limitChecking = true
  try {
    const settings = store.getAutoContinue(root())
    const now = Date.now()
    for (const id of Object.keys(autoLib.readState(root()).stops)) {
      const e = autoLib.readState(root()).stops[id]
      if (!e || typeof e !== 'object') continue
      if (e.state === 'waiting' && e.file && autoLib.promptSince(e.file, id, e.stoppedAt)) { writtenPast(id, e); continue }
      if (e.state === 'waiting' && e.resetAt && now >= e.resetAt + autoLib.AFTER_RESET_MS) {
        if (e.pinned ? pinnedLeftStopped(settings) : settings.mode === 'off') { dropWait(id, e); continue }
        const live = profilesLib.activeProfile(root())
        if (e.to && e.to !== live) {
          const rows = snapshotRows()
          if (autoLib.hasRoom(rows.find((r) => r.name === live), e.kind, settings.weekly, liveChatModels(e.model || e.chatModel || null))) {
            log('auto-continue: "' + e.title + '" continues on "' + live + '", which has room, instead of switching to "' + e.to + '"')
            await deliverNotice(id, live === e.account ? 'reset' : 'switched', { from: 'waiting' })
          } else {
            const to = switchTarget(rows, e, settings)
            if (to === live) await deliverNotice(id, live === e.account ? 'reset' : 'switched', { from: 'waiting' })
            else if (to) await switchAndContinue({ ...e, id }, to)
            else noSwitchTarget(id, e)
          }
        }
        else await deliverNotice(id, 'reset', { from: 'waiting' })
      }
      else if (moveWasCutOff(id, e, now)) moveCutOff(id, e)
      else if (stepCutOff(e, now)) stepCutOffDone(id, e)
      else if (e.state === 'sent' && now - (e.sentAt || 0) > 45000) followUp(id, e)
      else if (e.state === 'trust' && autoLib.trusted(e.file, e.trustAt)) await deliverNotice(id, 'reset', { again: true, from: 'trust' })
    }
    if (settings.mode === 'off' && pinnedLeftStopped(settings)) return
    const tick = pinTick()
    for (const c of contextCache.chats) {
      const stop = autoLib.limitStop(c.file)
      if (!stop || now - (stop.at || now) > autoLib.MAX_WAIT_MS) continue
      const known = autoLib.readState(root()).stops
      if (known[stop.id]) continue
      if (Object.values(known).some((e) => stopHolds(e, c.id, now))) continue
      if (Object.values(known).some((e) => earlyUnderWay(e, c.id, now))) continue
      const early = earlyMoveOf(c, stop, known, now)
      if (early) {
        if (settings.pinned === 'off') continue
        if (!early.reopenedAt && tick.running.get(c.id) !== early.movedTo) continue
        if (!chatIsHere(c) && !seatOf(c.id, tick) && phoneReopenable(c.id, liveTitle(c.id, c.title)) !== 'ok' && now - (stop.at || now) < 30000) continue
        const info = contextLib.sessionInfo(c.id)
        if (!info || info.status !== 'idle' || !info.inbox || !info.name) continue
        continueAfterEarlyMove(c, stop, info, early)
        continue
      }
      const plan = pinMovePlan(c, stop, settings, now, tick)
      if (plan.pinned && settings.pinned === 'off') continue
      if (settings.mode === 'off' && !plan.to && !(plan.pinned && settings.pinned === 'wait')) continue
      const since = Math.max(stop.at || now, (handedBack(known, stop.id) || {}).at || 0)
      if (!(plan.to ? plan.here : chatIsHere(c)) && now - since < 30000) continue
      const info = contextLib.sessionInfo(c.id)
      if (!info || info.status !== 'idle' || !info.inbox || !info.name) continue
      handleStop(c, stop, info, settings, now, plan)
    }
  } catch (e) {
    log('auto-continue: ' + (e && e.message))
  } finally {
    limitChecking = false
  }
}

function pinnedLeftStopped(settings) {
  return settings.pinned === 'off' || (settings.mode === 'off' && settings.pinned === 'wait' && !settings.pinnedSet)
}

function earlyMoveOf(chat, stop, stops, now) {
  const at = stop.at || now
  const to = pinnedTo(chat)
  let found = null
  for (const [id, e] of Object.entries(stops)) {
    if (!e || e.chat !== chat.id || e.early !== true || !e.movedTo || (e.movedTo !== to && !e.turning) || e.state === 'failed') continue
    if (now - (e.at || 0) >= autoLib.MAX_WAIT_MS || at < (e.at || 0) || (e.reopenedAt && at >= e.reopenedAt)) continue
    if (!found || e.at > found.at) found = { ...e, id }
  }
  return found
}

function markEarlyReopened(chatId) {
  const now = Date.now()
  autoLib.updateState(root(), (s) => {
    for (const e of Object.values(s.stops)) {
      if (e && e.chat === chatId && e.early === true && !e.reopenedAt && e.state !== 'failed' && now - (e.at || 0) < autoLib.MAX_WAIT_MS) e.reopenedAt = now
    }
  })
}

async function continueAfterEarlyMove(chat, stop, info, early) {
  const to = early.movedTo
  const resetAt = autoLib.resetFor(stop, snapshotRows().find((r) => r.name === early.account))
  const entry = { id: stop.id, chat: chat.id, file: chat.file, name: info.name, title: chat.title, account: early.account, kind: stop.kind,
    resetAt, pinned: true, stoppedAt: stop.at || null, old: false, stillRunning: false, to, movedTo: to,
    permissionMode: stop.permissionMode || null, state: 'new' }
  if (!autoLib.claim(root(), entry)) return
  logAct({ kind: 'stop', chatId: chat.id, chat: chat.title, accountLabel: labelOf(early.account), limit: stop.kind, resetAt, asked: false }, { key: 'stop:' + entry.id })
  log('auto-continue: "' + chat.title + '" stopped at its ' + LIMIT_WORDS[stop.kind] + ' on "' + early.account + '" before its early move to "' + to +
    '" took effect; it continues on "' + to + '"')
  if (!(await runsAgainOn(chat.id, to))) {
    autoLib.mark(root(), entry.id, { state: 'failed' })
    logAct({ kind: 'continue', chatId: chat.id, chat: chat.title, how: 'switched', accountLabel: labelOf(to),
      stoppedAt: entry.stoppedAt || undefined, asked: false, outcome: 'failed' }, { key: 'continue:' + entry.id + ':failed:' + Date.now() })
    postState()
    log('auto-continue: "' + chat.title + '" didn\'t start again on "' + to + '"\'s pinning login; no notice sent')
    notify('warn', 'Couldn\'t continue "' + chat.title + '" automatically: it didn\'t start again on ' + labelOf(to) + '\'s pinning login.', 'Continue Now')
      .then((p) => { if (p) openChat(chat.id, 'continue') }, () => {})
    return
  }
  await deliverNotice(entry.id, 'switched', { from: 'new' })
}

function moveLabels() {
  if (!editionLib.hasFeature(edition, 'labels')) return { accounts: {}, chats: {}, folders: {} }
  try { return store.getLabels(root()) } catch (e) { log('move labels: ' + (e && e.message)); return { accounts: {}, chats: {}, folders: {} } }
}

function chatLabelsOf(chat, labels) {
  const l = labels || moveLabels()
  if (!chat) return []
  if (l.chats[chat.id]) return l.chats[chat.id]
  const on = terminalOpenedOn(chat.id)
  if (on && Array.isArray(l.accounts[on]) && l.accounts[on].length) return l.accounts[on]
  if (!chat.project) return []
  for (const [folder, list] of Object.entries(l.folders)) {
    if (contextLib.folderKeys(folder).some((k) => sameProject(k, chat.project))) return list
  }
  return []
}

let terminalsOnCache = { at: 0, map: new Map() }

function terminalOpenedOn(chatId) {
  if (!chatId) return null
  const t = Date.now()
  if (t - terminalsOnCache.at > 2000) {
    const map = new Map()
    for (const p of pocketList()) if (p.terminal && p.sessionId && p.startedOn && !map.has(p.sessionId)) map.set(p.sessionId, p.startedOn)
    terminalsOnCache = { at: t, map }
  }
  return terminalsOnCache.map.get(chatId) || null
}

function chatsOffLabels(labels) {
  const l = labels || moveLabels()
  const out = []
  let cwds = null
  for (const [id, from] of runningOn()) {
    let chat = (contextCache.chats || []).find((c) => c.id === id)
    if (!chat) {
      const cwd = (cwds || (cwds = runningCwds())).get(id)
      chat = cwd ? { id, project: contextLib.folderKeys(cwd)[0] } : { id }
    }
    if (!pinnedTo(chat)) continue
    if (autoLib.labelsFit(l.accounts[from], chatLabelsOf(chat, l))) continue
    const pin = chatPins.read(root()).find((p) => p.id === id)
    out.push({ id, from, chat, title: liveTitle(id, chat.title || (pin && pin.title)) || chat.title || (pin && pin.title) || 'A chat' })
  }
  return out
}

function runningCwds() {
  const out = new Map()
  try { for (const u of loginsLib.listInUse(root())) if (u.sessionId && u.cwd) out.set(u.sessionId, u.cwd) } catch {  }
  for (const p of pocketList()) if (p.sessionId && p.cwd && !out.has(p.sessionId)) out.set(p.sessionId, p.cwd)
  return out
}

function quotedList(titles) {
  const q = titles.map((t) => '"' + t + '"')
  return q.length < 2 ? q.join('') : q.slice(0, -1).join(', ') + ' and ' + q[q.length - 1]
}

async function labelsChanged() {
  const off = chatsOffLabels()
  if (!off.length) return
  const text = quotedList(off.map((c) => c.title)) + (off.length === 1 ? ' now belongs' : ' now belong') + ' on another account because of this label change.'
  const pick = await notify('info', text, 'Move now', 'Move at the limit')
  if (pick !== 'Move now') { log('move labels: ' + off.length + ' chat(s) follow the labels at their next move'); return }
  await moveOffLabels(chatsOffLabels())
}

async function moveOffLabels(list) {
  const st = store.getAutoContinue(root())
  const labels = moveLabels()
  const rows = snapshotRows()
  const stuck = []
  for (const c of list) {
    const to = autoLib.pickPinnedMove(rows, { exclude: c.from, kind: 'session', model: c.chat.model || null, pick: st.pinnedPick, order: st.pinnedOrder,
      off: st.pinnedOff, ready: pinningWorks, labels: labels.accounts, chatLabels: chatLabelsOf(c.chat, labels) })
    if (!to) { stuck.push(c.title); continue }
    if ((await moveByHandLive(c.id, to, c.title, 'labels')).ok) {
      notify('info', '"' + c.title + '" moved to ' + labelOf(to) + '. It carried on without restarting.')
      continue
    }
    const r = await applyChatPin(c.id, to, c.title, { reopen: true, quiet: true, safe: true })
    if (!r.ok) { pinNotSaved(c.title, to); continue }
    const label = labelOf(to)
    notify('info', {
      pinned: '"' + c.title + '" is pinned to ' + label + '. It moves to ' + label + ' the next time it opens.',
      waiting: '"' + c.title + '" is pinned to ' + label + '. It moves when its current reply finishes.',
      reopened: '"' + c.title + '" is pinned to ' + label + ' and reopened on it.',
      'needs-reopen': pinUnsureText('"' + c.title + '"', label),
    }[r.state] || '"' + c.title + '" is pinned to ' + label + ' now.')
  }
  if (stuck.length) {
    notify('info', 'No account its labels allow has room for ' + quotedList(stuck) + ' now, so ' + (stuck.length === 1 ? 'it stays' : 'they stay') +
      ' where ' + (stuck.length === 1 ? 'it is' : 'they are') + ' until ' + (stuck.length === 1 ? 'its' : 'their') + ' next limit.')
  }
}

async function setLabelsFromPage(m) {
  const kind = m && m.kind
  const ok = kind === 'account' ? store.validName(m.key) && profilesLib.exists(root(), m.key)
    : kind === 'chat' ? chatPins.validId(m.key) && chatPins.read(root()).some((p) => p.id === m.key)
      : kind === 'folder' ? typeof m.key === 'string' && !!store.getPin(root(), m.key) : false
  if (!ok || !Array.isArray(m.labels)) return
  try { store.setLabels(root(), kind, m.key, m.labels) } catch (e) { log('move labels: ' + (e && e.message)); return }
  refreshAll()
  await labelsChanged()
}

function pinningWorks(name) {
  return !!name && profilesLib.exists(root(), name) && (passReady(name) || (pinningReady(name) && loginsLib.hasLogin(root(), name)))
}

const PASS_MARGIN_MS = 15 * 60 * 1000

function passReady(name) {
  if (!name || !pocketsLib()) return false
  const j = fsx.readJsonLoose(path.join(root(), 'pinning', '.passes', name + '.json'), null)
  const o = j && (j.claudeAiOauth || j)
  const end = o && Number(o.expiresAt)
  return !!(o && o.accessToken && Number.isFinite(end) && end > Date.now() + PASS_MARGIN_MS)
}

function passReadyNow(name) {
  if (passReady(name)) return true
  const pk = name && profilesLib.exists(root(), name) ? pocketsLib() : null
  if (!pk || typeof pk.writePass !== 'function') return false
  try { pk.writePass(root(), name) } catch (e) { log('pockets: ' + (e && e.message)) }
  return passReady(name)
}

function pinMovePlan(chat, stop, settings, now, tick) {
  const pinned = chatPin(chat, tick)
  if (!pinned || settings.pinned === 'wait' || settings.pinned === 'off' || pinnedTo(chat) !== pinned) return { pinned, to: null, here: false }
  const stops = autoLib.readState(root()).stops
  const avoid = autoLib.movedAwayFrom(stops, chat.id, now)
  const labels = moveLabels()
  const to = autoLib.pickPinnedMove(snapshotRows(), { exclude: pinned, kind: stop.kind, model: stop.model || chat.model || null, pick: settings.pinnedPick,
    order: settings.pinnedOrder, off: settings.pinnedOff, avoid, ready: pinningWorks, labels: labels.accounts, chatLabels: chatLabelsOf(chat, labels) })
  if (to && !handedBack(stops, stop.id) && seatOf(chat.id, tick)) return { pinned, to, here: true, seat: true }
  return { pinned, to, here: !!to && phoneReopenable(chat.id, liveTitle(chat.id, chat.title)) === 'ok' }
}

function handedBack(stops, stopId) {
  const e = stops && stops['handback:' + stopId]
  return e && e.state === 'handed-back' ? e : null
}

function handBack(entry, why) {
  const done = autoLib.updateState(root(), (s) => {
    const cur = s.stops[entry.id]
    if (!cur || cur.state !== 'moving' || cur.movingBy !== process.pid) return false
    delete s.stops[entry.id]
    s.stops['handback:' + entry.id] = { state: 'handed-back', stopId: entry.id, why, at: Date.now(), by: process.pid }
    return true
  })
  if (done === true) log('auto-continue: "' + entry.title + '" couldn\'t move to "' + entry.to + '" without a restart (' + why + ') and this window isn\'t sure of its tab; left to the window that shows it')
  postState()
}

function earlyUnderWay(e, chatId, now) {
  return !!e && e.chat === chatId && e.early === true && e.state === 'early' && !e.movedTo && now - (e.at || 0) < 30000
}

function handleStop(chat, stop, info, settings, now, planned) {
  const account = contextLib.accountOf(chat, accountCtx())
  const rows = snapshotRows()
  const plan = planned || pinMovePlan(chat, stop, settings, now)
  const pinned = plan.pinned
  const moveTo = plan.to && plan.here ? plan.to : null
  if (settings.mode === 'off' && !moveTo && !(pinned && settings.pinned === 'wait')) return
  if (pinned && settings.pinned === 'off') return
  const old = !autoLib.isFresh(stop, now)
  const noticeReset = old ? autoLib.parseReset(stop.text, stop.at) : null
  const resetAt = noticeReset || autoLib.resetFor(stop, rows.find((r) => r.name === (pinned || account)))
  const entry = { id: stop.id, chat: chat.id, file: chat.file, name: info.name, title: chat.title, account: pinned || account,
    kind: stop.kind, model: stop.model || null, chatModel: chat.model || null, resetAt, pinned: !!pinned, stoppedAt: stop.at || null, old,
    stillRunning: !!pinned && pinnedTo(chat) !== pinned, permissionMode: stop.permissionMode || null, state: 'new' }
  if (!autoLib.claim(root(), entry)) return
  const askedMode = old || (moveTo ? settings.pinned === 'ask' : settings.mode === 'ask')
  logAct({ kind: 'stop', chatId: chat.id, chat: chat.title, accountLabel: entry.account ? labelOf(entry.account) : undefined, limit: stop.kind, resetAt,
    lateMs: old && stop.at ? now - stop.at : undefined, asked: askedMode }, { key: 'stop:' + entry.id })
  log('auto-continue: "' + chat.title + '" stopped at its ' + LIMIT_WORDS[stop.kind] + (entry.account ? ' on "' + entry.account + '"' : '') +
    (old ? ' at ' + (stop.at ? new Date(stop.at).toISOString() : 'an unknown time') + ', too long ago to handle without asking' : ''))
  const canWait = !!resetAt && resetAt - Date.now() <= autoLib.MAX_WAIT_MS
  const switchRows = rows.filter((r) => !r.pinningOnly)
  const models = pinned ? null : liveChatModels(stop.model || chat.model || null)
  const own = stop.model || chat.model || null
  const to = pinned ? null : autoLib.pickAccount(switchRows, { exclude: entry.account, kind: stop.kind, model: own, models, pick: settings.pick, order: settings.order, weekly: settings.weekly })
  if (!pinned) {
    const skipped = explainLib.skippedText(switchRows.filter((r) => r.name !== entry.account), { chosen: to, weekly: settings.weekly, labelOf })
    log('auto-continue: ' + (to ? 'next is "' + to + '"' : 'no other account has room') + (skipped ? '. ' + skipped : ''))
  }
  if (old) { askAbout(entry, to, canWait && resetAt > Date.now(), { reset: !!resetAt && resetAt <= Date.now(), move: moveTo }); return }
  if (moveTo) {
    if (settings.pinned === 'ask') askAbout(entry, null, canWait, { move: moveTo })
    else moveAndContinue(entry, moveTo)
    return
  }
  if (settings.mode === 'ask') { askAbout(entry, to, canWait); return }
  if (settings.mode === 'switch' && !pinned) {
    if (to) { switchAndContinue(entry, to); return }
    const next = autoLib.nextAvailable(switchRows, { exclude: entry.account, stoppedAt: resetAt, kind: stop.kind, model: own, models, pick: settings.pick, order: settings.order, weekly: settings.weekly })
    if (next && next.at - Date.now() <= autoLib.MAX_WAIT_MS) {
      const other = next.name !== entry.account ? next.name : null
      autoLib.mark(root(), entry.id, { resetAt: next.at, to: other, noRoom: true })
      waitForReset({ ...entry, resetAt: next.at, to: other, noRoom: true }, 'No account has room now, so it')
      return
    }
  }
  if (canWait) { waitForReset(entry, 'It'); return }
  autoLib.mark(root(), entry.id, { state: 'skipped' })
  logAct({ kind: 'waitend', chatId: entry.chat, chat: entry.title, how: 'skipped', resetAt }, { key: 'waitend:' + entry.id + ':skipped' })
  notify('info', '"' + entry.title + '" stopped at its ' + LIMIT_WORDS[stop.kind] +
    ', which resets too far ahead to wait for, and no other account has room.')
}

function askAbout(entry, to, canWait, opts) {
  const o = opts || {}
  autoLib.mark(root(), entry.id, { state: 'asked' })
  const SWITCH = to && !o.reset ? 'Switch to ' + labelOf(to) + ' and Continue' : null
  const MOVE = o.move && !o.reset ? 'Move to ' + labelOf(o.move) + ' and Continue' : null
  const WAIT = canWait && !o.reset ? 'Continue at ' + clockText(entry.resetAt) : null
  const HERE = o.reset ? 'Continue Here' : null
  const on = entry.account ? ' on ' + labelOf(entry.account) : ''
  const what = (entry.old
    ? '"' + entry.title + '" has been stopped at its ' + LIMIT_WORDS[entry.kind] + on +
      (entry.stoppedAt ? ' since ' + clockText(entry.stoppedAt) : ' for a while') +
      (o.reset ? '. That limit has reset since, so Switcher for Claude Code can continue it where it is.'
        : '. Switcher for Claude Code can continue it for you.')
    : '"' + entry.title + '" stopped at its ' + LIMIT_WORDS[entry.kind] + on + '. Switcher for Claude Code can continue it for you.') +
    (entry.pinned ? (entry.stillRunning ? ' It still runs on ' + labelOf(entry.account) + '\'s pinning login until it\'s reopened, so it stays on that account.'
      : MOVE ? ' It\'s pinned to ' + labelOf(entry.account) + '. It can move to ' + labelOf(o.move) + ', which has a pinning login and room.'
        : ' It\'s pinned to ' + labelOf(entry.account) + ', so it stays on that account.') : '')
  notify('info', what, ...[HERE, MOVE, SWITCH, WAIT, 'Settings'].filter(Boolean)).then((pick) => {
    if (pick && pick !== 'Settings' && entry.file && autoLib.promptSince(entry.file, entry.id, entry.stoppedAt)) { writtenPast(entry.id, { ...entry, state: 'asked' }); return }
    if (pick && pick === HERE) { autoLib.mark(root(), entry.id, { asked: true }); deliverNotice(entry.id, 'reset', { from: 'asked' }) }
    else if (pick && pick === MOVE) moveAndContinue({ ...entry, asked: true }, o.move)
    else if (pick && pick === SWITCH) switchAndContinue({ ...entry, asked: true }, to)
    else if (pick && pick === WAIT) waitForReset({ ...entry, asked: true }, 'It')
    else {
      autoLib.mark(root(), entry.id, { state: 'skipped' })
      logAct({ kind: 'waitend', chatId: entry.chat, chat: entry.title, how: 'declined', resetAt: entry.resetAt }, { key: 'waitend:' + entry.id + ':declined' })
      if (pick === 'Settings') openAccounts()
    }
  }, () => {})
}

function waitForReset(entry, subject) {
  autoLib.mark(root(), entry.id, entry.asked ? { state: 'waiting', asked: true } : { state: 'waiting' })
  logAct({ kind: 'wait', chatId: entry.chat, chat: entry.title, accountLabel: entry.account ? labelOf(entry.account) : undefined, resetAt: entry.resetAt,
    toLabel: entry.to ? labelOf(entry.to) : undefined, asked: !!entry.asked }, { key: 'wait:' + entry.id + ':' + entry.resetAt })
  postState()
  notify('info', subject + ' will continue "' + entry.title + '" ' + (explainLib.resetWhen(entry.resetAt) || 'when the limit resets') +
    (entry.to ? ' on ' + labelOf(entry.to) + ', the first account with room again.' : ', when the limit resets.'), 'Cancel').then((pick) => {
    if (pick === 'Cancel') cancelWait(entry)
  }, () => {})
}

function writtenPast(id, e) {
  const mine = autoLib.updateState(root(), (s) => {
    const cur = s.stops[id]
    if (!cur || cur.state !== e.state) return false
    s.stops[id] = { ...cur, state: 'moved' }
    return true
  })
  if (mine !== true) return
  logAct({ kind: 'waitend', chatId: e.chat, chat: e.title, how: 'moved', resetAt: e.resetAt }, { key: 'waitend:' + id + ':moved' })
  log('auto-continue: "' + e.title + '" was carried on by hand since it stopped; its ' + (e.state === 'asked' ? 'question' : 'wait') + ' is over')
  postState()
}

function dropWait(id, e) {
  const carried = !!e.file && !autoLib.limitStop(e.file)
  const mine = autoLib.updateState(root(), (s) => {
    const cur = s.stops[id]
    if (!cur || cur.state !== 'waiting' || cur.resetAt !== e.resetAt) return false
    s.stops[id] = { ...cur, state: carried ? 'moved' : 'cancelled' }
    return true
  })
  if (!mine) return
  logAct({ kind: 'waitend', chatId: e.chat, chat: e.title, how: carried ? 'moved' : 'off', resetAt: e.resetAt }, { key: 'waitend:' + id + ':' + (carried ? 'moved' : 'off') })
  postState()
  log('auto-continue: "' + e.title + '" was due to continue' + (e.to ? ' on "' + e.to + '"' : '') +
    ', but auto-continue is set to Do nothing' + (carried ? ' (and it has carried on since)' : '') + '; not continued')
  if (carried) return
  notify('info', 'Switcher for Claude Code didn\'t continue "' + e.title + '" when its limit reset, because auto-continue is set to Do nothing.',
    'Continue Now', 'Settings').then((p) => {
    if (p === 'Continue Now') openChat(e.chat, 'continue')
    else if (p === 'Settings') openAccounts()
  }, () => {})
}

function switchTarget(rows, e, settings) {
  const can = (n) => !!n && profilesLib.exists(root(), n) && !profilesLib.pinningOnly(root(), n)
  if (can(e.to)) return e.to
  const picked = autoLib.pickAccount(rows.filter((r) => !r.pinningOnly && can(r.name)),
    { exclude: e.account, kind: e.kind, model: e.model || e.chatModel || null, models: liveChatModels(e.model || e.chatModel || null), pick: settings.pick, order: settings.order, weekly: settings.weekly })
  return picked || (can(e.account) ? e.account : null)
}

function noSwitchTarget(id, e) {
  const mine = autoLib.updateState(root(), (s) => {
    const cur = s.stops[id]
    if (!cur || cur.state !== 'waiting' || cur.resetAt !== e.resetAt) return false
    s.stops[id] = { ...cur, state: 'failed' }
    return true
  })
  if (!mine) return
  log('auto-continue: "' + e.title + '" was due to switch to "' + e.to + '", which can\'t be switched to any more, and no other account can take it')
  postState()
  notify('warn', 'Couldn\'t continue "' + e.title + '" automatically: no account it can switch to has room.', 'Continue Now')
    .then((p) => { if (p) openChat(e.chat, 'continue') }, () => {})
}

function cancelWait(entry) {
  const cancelled = autoLib.updateState(root(), (s) => {
    const cur = s.stops[entry.id]
    if (!cur || cur.state !== 'waiting' || cur.resetAt !== entry.resetAt) return false
    s.stops[entry.id] = { ...cur, state: 'cancelled' }
    return true
  })
  if (cancelled) {
    logAct({ kind: 'waitend', chatId: entry.chat, chat: entry.title, how: 'cancelled', resetAt: entry.resetAt }, { key: 'waitend:' + entry.id + ':cancelled' })
    postState()
    return
  }
  if (cancelled === false) { log('auto-continue: Cancel on "' + entry.title + '" came after its wait was over; nothing to cancel'); return }
  log('auto-continue: Cancel on "' + entry.title + '": auto-continue was busy; not cancelled')
  notify('warn', 'Switcher couldn\'t cancel continuing "' + entry.title + '" just now (busy).', 'Try again').then((pick) => {
    if (pick === 'Try again') cancelWait(entry)
  }, () => {})
}

let followAfterSwitch = null
const FOLLOW_WAIT_MS = 30 * 1000
async function followAfterSwitchDone() {
  const p = followAfterSwitch
  if (!p) return true
  let timer = null
  const done = await Promise.race([p.then(() => true, () => true), new Promise((r) => { timer = setTimeout(() => r(false), FOLLOW_WAIT_MS) })])
  clearTimeout(timer)
  return done
}

async function switchAndContinue(entry, to) {
  const mine = autoLib.updateState(root(), (s) => {
    const cur = s.stops[entry.id]
    if (!cur || !['new', 'asked', 'waiting'].includes(cur.state)) return false
    const step = { stepAt: Date.now(), stepBy: process.pid }
    s.stops[entry.id] = entry.asked ? { ...cur, state: 'switching', to, asked: true, ...step } : { ...cur, state: 'switching', to, ...step }
    return true
  })
  if (!mine) return
  if (entry.file && !autoLib.limitStop(entry.file)) {
    autoLib.mark(root(), entry.id, { state: 'moved' })
    logAct({ kind: 'waitend', chatId: entry.chat, chat: entry.title, how: 'moved', resetAt: entry.resetAt }, { key: 'waitend:' + entry.id + ':moved' })
    postState()
    log('auto-continue: "' + entry.title + '" carried on before the switch to "' + to + '"; not switched')
    return
  }
  const facts = { chat: entry.title, limit: entry.kind, resetAt: entry.resetAt, toUsed: usedPercent(to), pick: store.getAutoContinue(root()).pick,
    waited: !!entry.noRoom, asked: !!entry.asked }
  let res = null
  try { res = await switchTo(to, { quiet: true, failQuietly: true, by: 'autocontinue', activity: facts }) } catch (e) {
    log('auto-continue switch: ' + (e && e.message))
    res = { ok: false, why: explainLib.plainError(e) }
  }
  if (profilesLib.activeProfile(root()) !== to) {
    autoLib.mark(root(), entry.id, { state: 'failed' })
    const why = (res && res.why) || null
    log('auto-continue: "' + entry.title + '" not continued: the switch to "' + to + '" failed' + (why ? ': ' + why : ''))
    notify('warn', explainLib.autoSwitchFailText('continue', labelOf(to), why, { chat: entry.title }), 'Try again').then((p) => {
      if (p !== 'Try again') return
      const own = entry.model || entry.chatModel || null
      const re = repickAtClick(to, { exclude: entry.account, kind: entry.kind, model: own, models: liveChatModels(own) })
      if (!re.to) { notify('info', 'No account has room for "' + entry.title + '" now, so it wasn\'t continued.' + (re.skipped ? ' ' + re.skipped + '.' : '')); return }
      if (re.changed) log('auto-continue: "' + to + '" can\'t take "' + entry.title + '" now; trying "' + re.to + '" instead')
      const again = autoLib.updateState(root(), (st) => {
        const cur = st.stops[entry.id]
        if (!cur || cur.state !== 'failed') return false
        st.stops[entry.id] = { ...cur, state: 'asked', asked: true }
        return true
      })
      if (again) switchAndContinue({ ...entry, asked: true }, re.to)
    }, () => {})
    return
  }
  notify('info', 'Switched to ' + labelOf(to) + ' to continue "' + entry.title + '", which stopped at its ' +
    (LIMIT_WORDS[entry.kind] || 'usage limit') + (entry.stoppedAt ? ' at ' + clockText(entry.stoppedAt) : '') + '.')
  if (!(await followAfterSwitchDone())) log('auto-continue: the chats that aren\'t pinned were still moving to "' + to + '" after ' + (FOLLOW_WAIT_MS / 1000) + ' s')
  if (!(await chatMovedTo(entry, to))) {
    if (!autoLib.mark(root(), entry.id, { state: 'failed' })) return
    log('auto-continue: "' + entry.title + '" not continued: its login folder hasn\'t moved to "' + to + '" yet (the move answered busy, not ready or failed)')
    logAct({ kind: 'continue', chatId: entry.chat, chat: entry.title, how: 'switched', accountLabel: labelOf(to), stoppedAt: entry.stoppedAt || undefined,
      asked: !!entry.asked, outcome: 'failed' }, { key: 'continue:' + entry.id + ':failed:' + Date.now() })
    postState()
    notify('warn', 'Couldn\'t continue "' + entry.title + '" automatically: it hasn\'t moved to ' + labelOf(to) + ' yet.', 'Continue Now')
      .then((p) => { if (p) openChat(entry.chat, 'continue') }, () => {})
    return
  }
  await new Promise((r) => setTimeout(r, 2000))
  await deliverNotice(entry.id, 'switched', { from: 'switching' })
}

let moveRetry = { totalMs: 60 * 1000, gapMs: 5000 }

async function chatMovedTo(entry, to) {
  const until = Date.now() + moveRetry.totalMs
  for (;;) {
    const away = pocketsOfChat(entry.chat).filter((x) => x.account !== to)
    if (!away.length) return true
    if (away.some((x) => !x.follow) || Date.now() >= until) return false
    await new Promise((r) => setTimeout(r, moveRetry.gapMs))
    if (profilesLib.activeProfile(root()) !== to) return false
    await followLiveNow(null, false)
  }
}

let pinMoveWaitMs = 60 * 1000

async function moveAndContinue(entry, to) {
  const by = { movingBy: process.pid, movingAt: Date.now() }
  const mine = autoLib.updateState(root(), (s) => {
    const cur = s.stops[entry.id]
    if (!cur || !['new', 'asked', 'waiting'].includes(cur.state)) return false
    s.stops[entry.id] = entry.asked ? { ...cur, state: 'moving', to, asked: true, ...by } : { ...cur, state: 'moving', to, ...by }
    return true
  })
  if (!mine) return
  movesHere.add(entry.id)
  try { await moveSteps(entry, to) } finally { movesHere.delete(entry.id) }
}

const movesHere = new Set()
const MOVE_CUT_OFF_MS = 2 * 60 * 1000

function moveWasCutOff(id, e, now) {
  if (e.state !== 'moving' || movesHere.has(id)) return false
  const pid = Number(e.movingBy || e.by)
  const gone = Number.isInteger(pid) && pid > 0 && pid !== process.pid && !fsx.pidAlive(pid)
  return gone || now - (e.movingAt || e.at || 0) > MOVE_CUT_OFF_MS
}

function moveCutOff(id, e) {
  const mine = autoLib.updateState(root(), (s) => {
    const cur = s.stops[id]
    if (!cur || cur.state !== 'moving' || cur.movingAt !== e.movingAt || cur.movingBy !== e.movingBy) return false
    s.stops[id] = { ...cur, state: 'failed' }
    return true
  })
  if (!mine) return
  log('auto-continue: the move of "' + e.title + '" to "' + e.to + '" was cut off (its window closed or it took too long); not continued')
  logAct({ kind: 'continue', chatId: e.chat, chat: e.title, how: 'switched', accountLabel: e.to ? labelOf(e.to) : undefined,
    stoppedAt: e.stoppedAt || undefined, asked: !!e.asked, outcome: 'failed' }, { key: 'continue:' + id + ':failed:cutoff' })
  postState()
  notify('warn', 'Couldn\'t continue "' + e.title + '" automatically: its move to ' + labelOf(e.to) + ' didn\'t finish.', 'Continue Now')
    .then((p) => { if (p) openChat(e.chat, 'continue') }, () => {})
}

async function moveSteps(entry, to) {
  const chat = '"' + entry.title + '"'
  const from = entry.account
  const carriedOn = () => {
    autoLib.mark(root(), entry.id, { state: 'moved' })
    logAct({ kind: 'waitend', chatId: entry.chat, chat: entry.title, how: 'moved', resetAt: entry.resetAt }, { key: 'waitend:' + entry.id + ':moved' })
    postState()
    log('auto-continue: "' + entry.title + '" carried on before its move to "' + to + '"; not moved')
  }
  if (entry.file && !autoLib.limitStop(entry.file)) { carriedOn(); return }
  const fail = (why) => {
    autoLib.mark(root(), entry.id, { state: 'failed' })
    log('auto-continue: not moving "' + entry.title + '" to "' + to + '": ' + why)
    postState()
  }
  const chatNow = (contextCache.chats || []).find((c) => c.id === entry.chat)
  const pinnedNow = chatNow ? pinnedTo(chatNow) : ((chatPins.read(root()).find((p) => p.id === entry.chat) || {}).name || null)
  if (pinnedNow !== from) {
    fail('no longer pinned to "' + from + '"')
    return
  }
  const title = liveTitle(entry.chat, entry.title)
  const room = autoLib.hasPinRoom(snapshotRows().find((r) => r.name === to), entry.kind, entry.model || entry.chatModel)
  const seat = pinningWorks(to) && room && !handedBack(autoLib.readState(root()).stops, entry.id) ? seatOf(entry.chat) : null
  if (seat) {
    const goOn = () => keepMoving(entry.id) && !!(entry.file ? autoLib.limitStop(entry.file) : true)
    const turned = await turnSeatRetrying(entry.chat, to, seat, goOn, LIMIT_WORDS[entry.kind] || 'limit')
    if (turned.ok) { await movedLiveAtLimit(entry, to, title); return }
    if (turned.reason === 'given-up') {
      if (!stillMoving(entry.id)) return
      carriedOn()
      return
    }
    log('auto-continue: "' + entry.title + '" couldn\'t move to "' + to + '" without a restart (' + turned.reason +
      (turned.detail ? ': ' + turned.detail : '') + '); moving it by reopening it instead')
    if (phoneReopenable(entry.chat, title) !== 'ok') { handBack({ ...entry, to }, turned.reason); return }
  }
  if (!pinningWorks(to) || !room || phoneReopenable(entry.chat, title) !== 'ok') {
    fail(!pinningWorks(to) ? 'no working pinning login' : !room ? 'no room' : 'not sure of its tab here')
    notify('warn', 'Couldn\'t move ' + chat + ' to ' + labelOf(to) + ', so it wasn\'t continued.', 'Open Chat')
      .then((p) => { if (p) openChat(entry.chat, 'continue') }, () => {})
    return
  }
  const r = await applyChatPin(entry.chat, to, title, { reopen: true, safe: true, quiet: true })
  if (!r.ok) {
    fail('the pin couldn\'t be written')
    notify('warn', 'Couldn\'t move ' + chat + ' to ' + labelOf(to) + ', so it wasn\'t continued.', 'Open Chat')
      .then((p) => { if (p) openChat(entry.chat, 'continue') }, () => {})
    return
  }
  autoLib.mark(root(), entry.id, { movedTo: to })
  logAct({ kind: 'pinmove', chatId: entry.chat, chat: entry.title, from, fromLabel: labelOf(from), to, toLabel: labelOf(to),
    limit: entry.kind, resetAt: entry.resetAt || undefined, asked: !!entry.asked }, { key: 'pinmove:' + entry.id })
  log('auto-continue: moved "' + entry.title + '" from "' + from + '" to "' + to + '" (' + entry.kind + ' limit), ' + r.state)
  if (r.state !== 'reopened') {
    fail('pinned, but not reopened (' + r.state + ')')
    notify('info', pinUnsureText(chat, labelOf(to)))
    return
  }
  const otherOrg = !!orgOf(from) && !!orgOf(to) && orgOf(from) !== orgOf(to)
  notify('info', 'Moved ' + chat + ' from ' + labelOf(from) + ' to ' + labelOf(to) + ', because it stopped at its ' +
    (LIMIT_WORDS[entry.kind] || 'usage limit') + '. It runs on ' + labelOf(to) + '\'s pinning login from now on' +
    (otherOrg ? ', in another organization, so the whole chat is read again' : '') + '.')
  if (!(await runsAgainOn(entry.chat, to))) {
    if (!stillMoving(entry.id)) return
    autoLib.mark(root(), entry.id, { state: 'failed' })
    logAct({ kind: 'continue', chatId: entry.chat, chat: entry.title, how: 'switched', accountLabel: labelOf(to),
      stoppedAt: entry.stoppedAt || undefined, asked: !!entry.asked, outcome: 'failed' }, { key: 'continue:' + entry.id + ':failed:' + Date.now() })
    postState()
    log('auto-continue: "' + entry.title + '" didn\'t start again on "' + to + '"\'s pinning login; no notice sent')
    notify('warn', 'Couldn\'t continue ' + chat + ' automatically: it didn\'t start again on ' + labelOf(to) + '\'s pinning login.', 'Continue Now')
      .then((p) => { if (p) openChat(entry.chat, 'continue') }, () => {})
    return
  }
  await deliverNotice(entry.id, 'switched', { from: 'moving' })
}

async function movedLiveAtLimit(entry, to, title) {
  const from = entry.account
  const chat = '"' + entry.title + '"'
  const r = await applyChatPin(entry.chat, to, title, { reopen: false, quiet: true })
  if (!r.ok) {
    log('auto-continue: "' + entry.title + '" runs on "' + to + '" now, but its pin couldn\'t be written; it stays pinned to "' + from + '"')
    pinNotSaved(entry.title, to)
  }
  autoLib.mark(root(), entry.id, { movedTo: to, live: true })
  logAct({ kind: 'pinmove', chatId: entry.chat, chat: entry.title, from, fromLabel: labelOf(from), to, toLabel: labelOf(to),
    limit: entry.kind, resetAt: entry.resetAt || undefined, asked: !!entry.asked, live: true }, { key: 'pinmove:' + entry.id })
  log('auto-continue: moved "' + entry.title + '" from "' + from + '" to "' + to + '" (' + entry.kind + ' limit) without a restart')
  const otherOrg = !!orgOf(from) && !!orgOf(to) && orgOf(from) !== orgOf(to)
  notify('info', 'Moved ' + chat + ' from ' + labelOf(from) + ' to ' + labelOf(to) + ', because it stopped at its ' +
    (LIMIT_WORDS[entry.kind] || 'usage limit') + '. It carried on without restarting' +
    (otherOrg ? ', in another organization, so the whole chat is read again' : '') + '.')
  await deliverNotice(entry.id, 'switched', { from: 'moving' })
}

function pinNotSaved(title, to) {
  notify('warn', 'Moved "' + title + '" to ' + labelOf(to) + ', but couldn\'t save that it is pinned there now. Pin it to ' +
    labelOf(to) + ' again on the Accounts page.')
}

function keepMoving(id) {
  return autoLib.updateState(root(), (s) => {
    const cur = s.stops[id]
    if (!cur || cur.state !== 'moving' || cur.movingBy !== process.pid) return false
    cur.movingAt = Date.now()
    return true
  }) === true
}

function stillMoving(id) {
  const cur = autoLib.readState(root()).stops[id]
  return !!cur && cur.state === 'moving' && cur.movingBy === process.pid
}

async function runsAgainOn(id, name) {
  const until = Date.now() + pinMoveWaitMs
  for (;;) {
    const info = runningOn().get(id) === name ? contextLib.sessionInfo(id) : null
    if (info && info.status === 'idle' && info.inbox && info.name) return true
    if (Date.now() >= until) return false
    await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(20, pinMoveWaitMs / 20))))
  }
}

async function deliverNotice(id, how, opts) {
  const o = opts || {}
  const e = autoLib.readState(root()).stops[id]
  if (!e || !o.from || e.state !== o.from || !['new', 'asked', 'waiting', 'switching', 'moving', 'trust'].includes(e.state)) return
  const markFrom = (patch) => autoLib.updateState(root(), (s) => {
    if (!s.stops[id] || s.stops[id].state !== o.from) return false
    s.stops[id] = { ...s.stops[id], ...patch }
    return true
  }) === true
  if (o.again) {
    const now = contextLib.sessionInfo(e.chat)
    if (now && now.status === 'busy') return
    if (autoLib.workedSince(e.file, e.trustAt || 0)) {
      if (!markFrom({ state: 'moved' })) return
      logAct({ kind: 'waitend', chatId: e.chat, chat: e.title, how: 'moved', resetAt: e.resetAt }, { key: 'waitend:' + id + ':moved' })
      log('auto-continue: "' + e.title + '" went back to work after the trust prompt; no notice sent again')
      postState()
      return
    }
  } else {
    const stop = autoLib.limitStop(e.file)
    if (!stop || (stop.id !== id && autoLib.promptSince(e.file, id, e.stoppedAt))) {
      if (!markFrom({ state: 'moved' })) return
      logAct({ kind: 'waitend', chatId: e.chat, chat: e.title, how: 'moved', resetAt: e.resetAt }, { key: 'waitend:' + id + ':moved' })
      postState()
      return
    }
  }
  const whose = e.movedTo ? e.movedTo : how === 'reset' && e.account && (e.pinned || !e.to) ? e.account : profilesLib.activeProfile(root())
  const logContinue = (outcome, key) => logAct({ kind: 'continue', chatId: e.chat, chat: e.title, how, accountLabel: labelOf(whose),
    stoppedAt: e.stoppedAt || undefined, asked: !!(e.asked || o.asked), outcome }, { key })
  const info = contextLib.sessionInfo(e.chat)
  if (!info || !info.inbox || !info.name) {
    if (!markFrom({ state: 'closed' })) return
    logContinue('closed', 'continue:' + id + ':closed')
    postState()
    notify('info', '"' + e.title + '" was closed, so it couldn\'t be continued.', 'Open Chat')
      .then((p) => { if (p) openChat(e.chat, 'continue') }, () => {})
    return
  }
  if (!markFrom({ state: 'sending', stepAt: Date.now(), stepBy: process.pid })) return
  const finish = (patch) => autoLib.updateState(root(), (s) => {
    const cur = s.stops[id]
    if (!cur || cur.state !== 'sending' || cur.stepBy !== process.pid) return false
    s.stops[id] = { ...cur, ...patch }
    return true
  })
  if (!autoLib.canReceive(e.permissionMode)) {
    if (finish({ state: 'manual' }) !== true) return
    logContinue('manual', 'continue:' + id + ':manual:' + Date.now())
    postState()
    notify('info', (how === 'switched' ? '' : 'The limit has reset. ') + '"' + e.title + '" skips permission prompts, so it only takes "continue" from you.', 'Open Chat')
      .then((p) => { if (p) openChat(e.chat, 'continue') }, () => {})
    return
  }
  const sender = senderFor(whose)
  let res
  try {
    res = await (handoffRun || autoLib.send)(info.name, autoLib.noticeFor({ kind: e.kind }, how), sender ? { configDir: sender.dir, account: whose } : {})
  } finally { if (sender) sender.done() }
  const sentAt = Date.now()
  const logKey = 'continue:' + id + ':' + how + ':' + sentAt
  let done = null
  for (let i = 0; i < FINISH_TRIES; i++) {
    done = finish(res && res.ok ? { state: 'sent', sentAt, name: info.name, logKey } : { state: 'failed' })
    if (done !== null) break
    await new Promise((r) => setTimeout(r, FINISH_RETRY_MS))
  }
  if (done !== true) {
    log('auto-continue: the notice to "' + e.title + '" ended after its send was let go' + (res && res.ok ? ' (it was sent)' : ''))
    return
  }
  if (res && res.ok) {
    logContinue('sent', logKey)
    log('auto-continue: sent "' + e.title + '" its notice (' + how + ')' + (sender ? ' as "' + whose + '"' : ''))
  } else {
    logContinue('failed', 'continue:' + id + ':failed:' + Date.now())
    log('auto-continue: sending failed: ' + (res && res.reason))
    notify('warn', "Couldn't continue \"" + e.title + '" automatically: ' + ((res && res.reason) || 'the notice wasn\'t sent') + '.',
      'Continue Now').then((p) => { if (p) openChat(e.chat, 'continue') }, () => {})
  }
  postState()
}

function senderFor(name) {
  if (!name || name === profilesLib.activeProfile(root()) || !passReady(name)) return null
  try {
    const j = fsx.readJsonLoose(path.join(root(), 'pinning', '.passes', name + '.json'), null)
    const oauth = j && (j.claudeAiOauth || j)
    const meta = profilesLib.readMeta(root(), name)
    const dir = autoLib.senderFolder(root(), name, oauth, { accountUuid: meta.accountUuid || undefined, emailAddress: meta.email || undefined })
    return { dir, done: () => { if (!kickoffLib.destroy(dir)) log('auto-continue: a sender folder is left for the next clean-up') } }
  } catch (err) {
    log('auto-continue: couldn\'t send as "' + name + '" (' + (err && err.message) + '); sending as the live account')
    return null
  }
}

const STEP_CUT_OFF_MS = 3 * 60 * 1000
const FINISH_TRIES = 8
const FINISH_RETRY_MS = 1500

function stepCutOff(e, now) {
  if (!e || !['new', 'sending', 'switching'].includes(e.state)) return false
  const pid = Number(e.stepBy || e.by)
  const gone = Number.isInteger(pid) && pid > 0 && pid !== process.pid && !fsx.pidAlive(pid)
  if (gone) return true
  if (e.state === 'new' || e.stepAt) return now - (e.stepAt || e.at || 0) > STEP_CUT_OFF_MS
  const k = e.chat + '|' + e.state + '|' + (e.at || 0) + '|' + (e.by || '')
  if (!legacyStepSeen.has(k)) {
    if (legacyStepSeen.size > 200) legacyStepSeen.clear()
    legacyStepSeen.set(k, now)
  }
  return now - legacyStepSeen.get(k) > LEGACY_STEP_CUT_OFF_MS
}
const legacyStepSeen = new Map()
const LEGACY_STEP_CUT_OFF_MS = 30 * 60 * 1000

function stepCutOffDone(id, e) {
  const mine = autoLib.updateState(root(), (s) => {
    const cur = s.stops[id]
    if (!cur || cur.state !== e.state || (cur.stepAt || 0) !== (e.stepAt || 0) || !stepCutOff(cur, Date.now())) return false
    s.stops[id] = { ...cur, state: 'failed' }
    return true
  })
  if (mine !== true) return
  log('auto-continue: continuing "' + e.title + '" was cut off at "' + e.state + '" (its window closed or it took too long)')
  postState()
  if (e.state === 'new') return
  logAct({ kind: 'continue', chatId: e.chat, chat: e.title, how: e.state === 'switching' ? 'switched' : 'reset', accountLabel: e.to ? labelOf(e.to) : undefined,
    stoppedAt: e.stoppedAt || undefined, asked: !!e.asked, outcome: 'failed' }, { key: 'continue:' + id + ':failed:cutoff' })
  notify('warn', 'Couldn\'t continue "' + e.title + '" automatically: it was cut off part way.', 'Continue Now')
    .then((p) => { if (p) openChat(e.chat, 'continue') }, () => {})
}

function stopHolds(e, chatId, now) {
  if (!e || typeof e !== 'object' || e.chat !== chatId || !ACTIVE_STOP.includes(e.state) || now - (e.at || 0) >= autoLib.MAX_WAIT_MS) return false
  if (stepCutOff(e, now)) return false
  if (['new', 'asked', 'waiting', 'trust'].includes(e.state) && e.file && e.id && autoLib.promptSince(e.file, e.id, e.stoppedAt)) return false
  return true
}

function followUp(id, e) {
  const outcome = autoLib.afterNotice(e.file)
  const info = contextLib.sessionInfo(e.chat)
  if (outcome === 'pending') {
    if (info && info.status === 'busy') return
    if (Date.now() - (e.sentAt || 0) < 5 * 60e3) return
    autoLib.mark(root(), id, { state: 'failed' })
    logActUpdate(e.logKey, { outcome: 'failed' })
    notify('warn', '"' + e.title + '" didn\'t pick up the notice to continue.', 'Continue Now')
      .then((p) => { if (p) openChat(e.chat, 'continue') }, () => {})
    return
  }
  if (outcome === 'replied' && info && info.status === 'busy') return
  autoLib.mark(root(), id, { state: outcome })
  logActUpdate(e.logKey, { outcome })
  if (outcome === 'continued') {
    log('auto-continue: "' + e.title + '" continued')
    notify('info', 'Continued "' + e.title + '" after its usage limit.')
  } else if (outcome === 'replied') {
    notify('warn', '"' + e.title + '" answered the notice instead of continuing. ' +
      'Some chats wait for you to say so first: tell it once to accept Switcher\'s notices, and it continues by itself from then on.',
    'Continue Now', 'Let It Trust Switcher').then((p) => {
      if (p === 'Continue Now') openChat(e.chat, 'continue')
      else if (p === 'Let It Trust Switcher') {
        autoLib.mark(root(), id, { state: 'trust', trustAt: Date.now() })
        openChat(e.chat, autoLib.TRUST_PROMPT)
        notify('info', 'Send the message typed into the chat. Switcher for Claude Code then sends its notice again.')
      }
    }, () => {})
  }
}

async function keepAliveTick() {
  if (!editionLib.hasFeature(edition, 'keepAlive')) return
  const names = store.keepAliveNames(root())
  if (!names.length) return
  const rows = snapshotRows()
  for (const name of names) {
    const row = rows.find((r) => r.name === name)
    if (!row || row.needsLogin || row.pinningOnly || row.noAccess || !row.session || keepAliveBusy.has(name) || startingSessions.has(name)) continue
    const paused = keepAlivePaused(name)
    if (paused) {
      const why = autoLib.keepAliveLifts(paused, row, Date.now())
      if (!why) continue
      autoLib.updateState(root(), (s) => { delete s.keepAlive['paused:' + name]; delete s.keepAlive['fails:' + name] })
      log('keep alive for "' + name + '" resumed: ' + why)
    }
    if (sessionRunning(row.session) || (row.weekly && !row.weekly.resetSince && row.weekly.percent >= 100)) continue
    const due = autoLib.updateState(root(), (s) => {
      if (Date.now() - (s.keepAlive[name] || 0) < 10 * 60e3) return false
      if ((s.keepAlive['reading:' + name] || 0) >= (row.fetchedAtMs || 0) && row.fetchedAtMs) return false
      s.keepAlive[name] = Date.now()
      return true
    })
    if (!due) continue
    keepAliveBusy.add(name)
    try {
      const live = name === profilesLib.activeProfile(root())
      const res = live
        ? await kickoffLib.runLive(keepAliveRun || undefined)
        : await kickoffLib.startSession(root(), name, { renew: trackerLib.renew, run: kickoffRun || undefined })
      log('keep alive: ' + (res && res.ok ? 'started the next 5-hour session for "' + name + '"' : '"' + name + '" failed: ' + (res && res.reason)))
      keepAliveOutcome(name, !!(res && res.ok), res && res.reason)
      logAct({ kind: 'keepalive', accountLabel: labelOf(name), ok: !!(res && res.ok) }, { key: 'keepalive:' + name + ':' + Date.now() })
      if (res && res.ok) {
        autoLib.updateState(root(), (s) => { s.keepAlive['reading:' + name] = row.fetchedAtMs || 0 })
        if (live) await refreshLiveQuietly()
        else { try { await trackerLib.poll(root(), name, { force: true }) } catch (e) { log('usage after keep alive: ' + (e && e.message)) } }
      }
    } catch (e) {
      log('keep alive "' + name + '": ' + (e && e.message))
      keepAliveOutcome(name, false, e && e.message)
      logAct({ kind: 'keepalive', accountLabel: labelOf(name), ok: false }, { key: 'keepalive:' + name + ':' + Date.now() })
    } finally {
      keepAliveBusy.delete(name)
      refreshAll()
    }
  }
}

function setKeepAliveFor(name, on) {
  if (!editionLib.hasFeature(edition, 'keepAlive') || typeof name !== 'string' || !profilesLib.exists(root(), name)) return
  store.setKeepAlive(root(), name, on)
  autoLib.updateState(root(), (s) => { delete s.keepAlive['paused:' + name]; delete s.keepAlive['fails:' + name] })
}

function changeGroup(op, group, name) {
  if ((op === 'add' || op === 'remove') && (typeof name !== 'string' || !profilesLib.exists(root(), name))) return
  try {
    if (op === 'delete') for (const n of store.groupedNames(root())) if (!profilesLib.exists(root(), n)) store.dropFromGroups(root(), n)
    if (!store.changeGroups(root(), op, group, name) && op === 'delete') notify('info', 'The group still has accounts in it. Remove them first.')
  } catch (e) { notify('warn', explainLib.plainError(e)) }
}

function keepAlivePaused(name, ka) {
  const p = (ka || autoLib.readState(root()).keepAlive)['paused:' + name]
  return p && typeof p === 'object' && Number.isFinite(p.since) ? { reason: String(p.reason || '').slice(0, 200), since: p.since, reading: p.reading === true } : null
}

function keepAliveOutcome(name, ok, reason) {
  const denied = !ok && /\b40[13]\b|forbidden|unauthori[sz]ed|lost access|no access|subscription/i.test(String(reason || ''))
  if (denied) { try { readingsLib.record(root(), name, { ok: false, status: 403, reason }) } catch {  } }
  let reading = denied
  if (!ok && !reading) { try { reading = !!readingsLib.readAll(root())[name] } catch {  } }
  let pausedNow = null
  autoLib.updateState(root(), (s) => {
    if (ok) { delete s.keepAlive['fails:' + name]; delete s.keepAlive['paused:' + name]; return }
    const n = (Number(s.keepAlive['fails:' + name]) || 0) + 1
    s.keepAlive['fails:' + name] = n
    if (n >= 2 && !s.keepAlive['paused:' + name]) {
      pausedNow = { reason: denied ? explainLib.readFailText('forbidden') : explainLib.plainError(reason || ''), since: Date.now(), reading }
      s.keepAlive['paused:' + name] = pausedNow
    }
  })
  if (pausedNow) {
    log('keep alive for "' + name + '" paused after 2 failures in a row: ' + (reason || 'no reason given'))
    sendCardNote(name, 'Keep alive paused after 2 failures: ' + pausedNow.reason + (reading
      ? ' It resumes when you turn it on again or when a reading works.'
      : ' It resumes when you turn it on again, or after you next use this account.'), 'fail')
  }
}

function keepAliveOf(name, row, ka) {
  const st = ka || autoLib.readState(root()).keepAlive
  const on = store.getKeepAlive(root(), name)
  const lastAt = Number.isFinite(st[name]) ? st[name] : null
  const resets = row && row.session && row.session.resetsAt && sessionRunning(row.session) ? Date.parse(row.session.resetsAt) : NaN
  return { on, paused: on ? keepAlivePaused(name, st) : null, lastAt, nextAt: on && Number.isFinite(resets) ? resets : null }
}

const LIVE_EVERY_MS = 2 * 60 * 1000
const LIVE_MIXED_EVERY_MS = 2 * 60 * 1000
let liveUsageRun = null
let livePolling = false
async function pollLiveUsage() {
  if (!trackingEnabled() || livePolling) return
  livePolling = true
  try {
    const key = usageLib.accountKey(null)
    const fresh = () => {
      const ours = usageLib.readLiveCache(root(), null)
      const mixed = claudeCacheMixed()
      const claudes = mixed ? null : usageLib.readUsage(null)
      const newest = Math.max((ours && ours.fetchedAtMs) || 0, (claudes && claudes.fetchedAtMs) || 0)
      return Date.now() - newest < (mixed ? LIVE_MIXED_EVERY_MS : LIVE_EVERY_MS) - 5000
    }
    if (usageLib.pausedUntil(root(), key) > Date.now()) return
    if (fresh()) { liveFailClearedByClaude(); return }
    const release = locksLib.tryAcquire(root(), 'live-usage', 30000)
    if (!release) return
    try {
      if (fresh()) return
      const res = await (liveUsageRun || liveLib.fetchUsage)(null)
      if (usageLib.accountKey(null) !== key) log('live usage (every 2 minutes): the account changed during the reading; not kept')
      else recordLiveReading(res)
      if (usageLib.accountKey(null) !== key) {  } else if (res && res.ok) usageLib.writeCacheForKey(root(), key, res.utilization, Date.now(), res.loginExpiresAt)
      else if (res && res.rateLimited) usageLib.pauseUntil(root(), key, Date.now() + (res.retryAfterMs || DEFAULT_USAGE_PAUSE_MS))
      else log('live usage (every 2 minutes): ' + (res && res.reason))
    } finally { release() }
    updateUsageBar()
    postState()
  } catch (e) {
    log('live usage (every 2 minutes) failed: ' + (e && e.message))
  } finally {
    livePolling = false
  }
}

let earlyBusy = false
let staleEarlyLogged = null

let timedRoundsOn = true
const timed = (fn) => (...args) => { if (timedRoundsOn) return fn(...args) }
function earlySwitchCheck() {
  if (!autoContinueOn() || earlyBusy) return
  const st = store.getAutoContinue(root())
  if (!st.early || (st.mode !== 'switch' && st.mode !== 'ask')) return
  const live = profilesLib.activeProfile(root())
  if (!live) return
  const rows = snapshotRows()
  const row = rows.find((r) => r.name === live)
  const models = liveChatModels()
  const share = autoLib.earlyHit(row, st.early, st.weekly, models)
  const hit = share || autoLib.paceHit(row, { horizonMs: LIVE_EVERY_MS + PACE_SLACK_MS, weekly: st.weekly, models })
  if (!hit) {
    const old = row && row.stale ? explainLib.staleEarlyText(labelOf(live), row, st, models) : null
    const key = old ? live + '@' + row.fetchedAtMs : null
    if (old && key !== staleEarlyLogged) { staleEarlyLogged = key; log('early switch: ' + old) }
    return
  }
  const why = hit.why
  const lim = hit.lim
  const to = autoLib.pickEarly(rows.filter((r) => !r.pinningOnly), { exclude: live, kind: why, pick: st.pick, order: st.order, early: st.early, weekly: st.weekly, models })
  const what = share ? labelOf(live) + ' reached ' + Math.round(lim.percent) + '% of its ' + limitWords(why, lim)
    : paceWhat(live, lim, why)
  const others = rows.filter((r) => r.name !== live && !r.pinningOnly)
  const strict = { weekly: st.weekly, early: st.early, models }
  const skipped = explainLib.skippedText(others, { ...strict, chosen: to, labelOf })
  if (!to) {
    const block = explainLib.blockingLimit(others, strict)
    const blocking = explainLib.blockingShort(others, strict)
    if (models.length) noRoomOnce('early:' + autoLib.earlyKey(live, why, lim), live, what, lim, false, { why, rows, st, skipped, block, blocking })
    return
  }
  const windowKey = autoLib.earlyKey(live, why, lim)
  const mine = autoLib.updateState(root(), (s) => {
    const e = s.early || {}
    const handled = Object.fromEntries(Object.entries(e.handled || {}).filter(([, at]) => Date.now() - at < 8 * 86400e3))
    if (Date.now() - (e.lastAt || 0) < autoLib.EARLY_COOLDOWN_MS || autoLib.earlyHandled(handled, live, why, lim)) return false
    const plainKey = live + '@' + windowStamp(lim && lim.resetsAt)
    const oldKey = live + '@' + ((lim && lim.resetsAt) || 'unknown')
    s.early = { lastAt: Date.now(), handled: { ...handled, [windowKey]: Date.now(), [plainKey]: Date.now(), [oldKey]: Date.now() } }
    return true
  })
  if (!mine) return
  log('early switch: ' + what + '; next is "' + to + '"' + (skipped ? '. ' + skipped : ''))
  const facts = { limit: why, fromUsed: Math.round(lim.percent), threshold: why === 'session' ? st.early : (Number.isFinite(st.weekly) ? st.weekly : autoLib.EARLY_WEEKLY),
    toUsed: why === 'model' ? modelUsedOf(to, lim.model) : usedPercent(to, why === 'weekly' ? 'weekly' : 'session') }
  if (st.mode === 'ask') {
    notify('info', what + '. Switch to ' + labelOf(to) + ' now, so work doesn\'t stop?', 'Switch Now', 'Not Now')
      .then((p) => { if (p === 'Switch Now') earlySwitch(live, to, what, { ...facts, asked: true }) }, () => {})
    return
  }
  earlySwitch(live, to, what, facts)
}

function repickAtClick(to, o) {
  const st = store.getAutoContinue(root())
  const rows = snapshotRows().filter((r) => !r.pinningOnly)
  const opts = { pick: st.pick, order: st.order, weekly: st.weekly, ...o }
  const re = autoLib.repick(rows, to, opts)
  const skipped = re.to ? null : explainLib.skippedText(rows.filter((r) => r.name !== o.exclude), { weekly: st.weekly, early: o.early, models: o.models, labelOf })
  return { ...re, skipped }
}

async function earlySwitch(from, to, what, facts) {
  earlyBusy = true
  try {
    let res = null
    try { res = await switchTo(to, { quiet: true, failQuietly: true, by: 'early', activity: facts }) } catch (e) {
      log('early switch: ' + (e && e.message))
      res = { ok: false, why: explainLib.plainError(e) }
    }
    if (profilesLib.activeProfile(root()) !== to) {
      const why = (res && res.why) || null
      log('early switch to "' + to + '" failed' + (why ? ': ' + why : ''))
      notify('warn', explainLib.autoSwitchFailText('early', labelOf(to), why, { what }), 'Try again').then((p) => {
        if (p !== 'Try again' || profilesLib.activeProfile(root()) !== from || earlyBusy) return
        const st = store.getAutoContinue(root())
        const re = repickAtClick(to, { exclude: from, kind: facts && facts.limit, early: st.early, models: liveChatModels() })
        if (!re.to) { notify('info', 'No other account has room to take the chats early now, so nothing was switched.' + (re.skipped ? ' ' + re.skipped + '.' : '')); return }
        if (re.changed) log('early switch: "' + to + '" has no room to spare now; trying "' + re.to + '" instead')
        earlySwitch(from, re.to, what, facts)
      }, () => {})
      return
    }
    await followAfterSwitchDone()
    notify('info', 'Switched to ' + labelOf(to) + ': ' + what + '. Work carries on from the next message.',
      'Switch Back').then(async (p) => { if (p === 'Switch Back' && (await confirmOrgSwitch(from))) switchTo(from, { by: 'switchback' }) }, () => {})
  } finally {
    earlyBusy = false
  }
}

let pinEarlyBusy = false
async function pinnedEarlyCheck() {
  if (!autoContinueOn() || pinEarlyBusy) return
  const st = store.getAutoContinue(root())
  if (!st.pinnedEarly || (st.pinned !== 'move' && st.pinned !== 'ask')) return
  pinEarlyBusy = true
  try {
    for (const [from, list] of pinnedEarlyPlans(st, Date.now())) {
      if (st.pinned === 'ask') askEarlyMove(from, list)
      else for (const p of list) await moveEarly(p)
    }
  } catch (e) {
    log('early move: ' + (e && e.message))
  } finally {
    pinEarlyBusy = false
  }
}

const windowStamp = autoLib.windowStamp

const PACE_SLACK_MS = 60 * 1000

function paceWhat(name, lim, why) {
  return labelOf(name) + ' is at ' + Math.round(lim.percent) + '% of its ' + limitWords(why, lim) +
    ' and filling fast enough to reach it before its next usage reading'
}

function limitWords(why, lim) {
  return why === 'model' ? ((lim && lim.model && lim.model !== 'scoped' ? lim.model : 'model') + ' weekly limit') : why === 'weekly' ? 'weekly limit' : '5-hour limit'
}

function modelUsedOf(name, model) {
  const row = snapshotRows().find((r) => r.name === name)
  const l = row && autoLib.scopedFor(row, model)
  return l && typeof l.percent === 'number' ? Math.round(l.percent) : undefined
}

function liveChatModels(extra) {
  const tick = pinTick()
  let list = []
  try { list = autoLib.runningModels(contextCache.chats, { on: (c) => !chatPin(c, tick) }) } catch (e) { log('chat models: ' + (e && e.message)) }
  try { list = list.concat(autoLib.stoppedModels(autoLib.readState(root()).stops)) } catch (e) { log('chat models: ' + (e && e.message)) }
  return extra === undefined ? list : list.concat([extra || null])
}

function noRoomOnce(key, account, what, lim, pinned, early) {
  const now = Date.now()
  const reset = lim && lim.resetsAt ? Date.parse(lim.resetsAt) : NaN
  const first = autoLib.updateState(root(), (s) => {
    const id = 'noroom:' + key
    const cur = s.stops[id]
    if (cur && now - (cur.seenAt || 0) < 60e3) return false
    s.stops[id] = { state: 'no-room', account, what, blocking: (early && early.blocking) || null, resetAt: Number.isFinite(reset) ? reset : null,
      at: (cur && cur.at) || now, seenAt: now, by: process.pid }
    return !cur
  })
  if (first !== true) return
  log(pinned ? 'pinned move: ' + what + '; no account has room for it, so it stays (the move at the limit takes over)'
    : 'early switch: ' + what + (early && early.block ? ' (the others are held back by ' + early.block + ')' : '') +
      '; no account has room for the chats on it, so it stays (auto-continue takes over at the limit)' + (early && early.skipped ? '. ' + early.skipped : ''))
  if (!pinned && early && lim && typeof lim.percent === 'number') {
    let back = null
    try {
      const then = explainLib.nextUp(early.rows, early.st, {}).main
      if (then && then !== account) back = { label: labelOf(then), now: true }
      else {
        const n = autoLib.nextAvailable(early.rows.filter((r) => !r.pinningOnly), { exclude: account, kind: early.why, weekly: early.st.weekly, pick: early.st.pick, order: early.st.order, now })
        if (n && n.name !== account) back = n.at <= now ? { label: labelOf(n.name), now: true } : { label: labelOf(n.name), when: explainLib.resetWhen(n.at) || clockText(n.at) }
      }
    } catch {  }
    const limit = early.why === 'model' ? (lim.model || modelNameShown()) : early.why
    notify('info', explainLib.noRoomNotice(labelOf(account), Math.round(lim.percent), limit, back), 'Open Accounts')
      .then((c) => { if (c === 'Open Accounts') openAccounts() }, () => {})
  }
  postState()
}

const isEarlyRecent = (e, chatId, now) => !!e && typeof e === 'object' && e.chat === chatId && e.early === true && now - (e.at || 0) < autoLib.EARLY_COOLDOWN_MS

function pinnedEarlyPlans(st, now) {
  const rows = snapshotRows()
  const stops = autoLib.readState(root()).stops
  const out = new Map()
  const tick = pinTick()
  const listed = contextCache.chats || []
  const more = (listed.running || []).filter((r) => !listed.some((c) => c.id === r.id))
  for (const c of listed.concat(more)) {
    const from = pinnedTo(c)
    if (!from || chatPin(c, tick) !== from || waitingChats.has(c.id)) continue
    const row = rows.find((r) => r.name === from)
    const share = autoLib.earlyHit(row, st.pinnedEarly, st.pinnedWeekly, [c.model || null])
    const hit = share || autoLib.paceHit(row, { horizonMs: trackerLib.POLL_BUSY_MS + PACE_SLACK_MS, weekly: st.pinnedWeekly, models: [c.model || null] })
    if (!hit) continue
    const why = hit.why
    if (Object.values(stops).some((e) => isEarlyRecent(e, c.id, now) || stopHolds(e, c.id, now))) continue
    const title = liveTitle(c.id, c.title)
    if (!seatOf(c.id, tick)) {
      const fit = phoneReopenable(c.id, title)
      if (fit !== 'ok' && fit !== 'busy') continue
    }
    if (autoLib.limitStop(c.file)) continue
    const avoid = autoLib.movedAwayFrom(stops, c.id, now)
    const labels = moveLabels()
    const to = autoLib.pickPinnedEarly(rows, { exclude: from, kind: why, model: c.model || null, pick: st.pinnedPick, order: st.pinnedOrder, off: st.pinnedOff, avoid,
      ready: pinningWorks, early: st.pinnedEarly, weekly: st.pinnedWeekly, labels: labels.accounts, chatLabels: chatLabelsOf(c, labels) })
    const lim = hit.lim
    if (!to) { noRoomOnce('pinned:' + autoLib.earlyKey(from, why, lim) + ':' + c.id, from, (share ? labelOf(from) + ' reached ' + Math.round(lim.percent) + '% of its ' + limitWords(why, lim) : paceWhat(from, lim, why)) + ' (pinned chat "' + (title || c.title || 'A chat') + '")', lim, true); continue }
    const used = Math.round(lim.percent)
    const reset = lim.resetsAt ? Date.parse(lim.resetsAt) : NaN
    const p = { chat: c.id, title: title || c.title || 'A chat', from, to, why, model: c.model || null, used, threshold: why === 'session' ? st.pinnedEarly : st.pinnedWeekly,
      resetAt: Number.isFinite(reset) && reset > now ? reset : null, windowKey: from + '@' + windowStamp(lim.resetsAt),
      paced: !share,
      what: !share ? paceWhat(from, lim, why)
        : labelOf(from) + ' reached ' + used + '% of its ' + limitWords(why, lim) }
    if (!out.has(from)) out.set(from, [])
    out.get(from).push(p)
  }
  return out
}

function askEarlyMove(from, all) {
  const base = 'early-ask:' + all[0].windowKey
  const key = base + ':' + process.pid
  const chatKey = (p) => base + ':chat:' + p.chat
  const now = Date.now()
  let list = []
  const mine = autoLib.updateState(root(), (s) => {
    if (s.stops[key]) return false
    list = all.filter((p) => !s.stops[chatKey(p)])
    if (!list.length) return false
    s.stops[key] = { state: 'early-asked', account: from, early: true, at: now, by: process.pid }
    for (const p of list) s.stops[chatKey(p)] = { state: 'early-asked', account: from, askedChat: p.chat, at: now, by: process.pid }
    return true
  })
  if (mine !== true || !list.length) return
  const tos = [...new Set(list.map((p) => p.to))]
  const chats = list.map((p) => '"' + p.title + '"')
  const names = chats.length <= 3 ? chats.join(chats.length === 2 ? ' and ' : ', ') : chats.slice(0, 2).join(', ') + ' and ' + (chats.length - 2) + ' more'
  const text = list[0].what + '. Move its pinned ' + (list.length === 1 ? 'chat ' : 'chats ') + names + ' to ' +
    (tos.length === 1 ? labelOf(tos[0]) : 'other accounts with room') + ' now, so work doesn\'t stop?'
  log('early move: asked about ' + list.length + ' pinned chat(s) on "' + from + '"')
  notify('info', text, 'Move Now', 'Not Now').then(async (pick) => {
    if (pick !== 'Move Now') return
    for (const p of list) await moveEarly(p, true)
  }, () => {})
}

async function moveEarly(p, asked) {
  const now = Date.now()
  const id = 'early:' + p.chat + ':' + now
  const mine = autoLib.updateState(root(), (s) => {
    if (Object.values(s.stops).some((e) => isEarlyRecent(e, p.chat, now) || stopHolds(e, p.chat, now))) return false
    s.stops[id] = { chat: p.chat, title: p.title, account: p.from, to: p.to, kind: p.why, model: p.model || null, early: true, state: 'early',
      resetAt: p.resetAt, at: now, by: process.pid, ...(asked ? { asked: true } : {}) }
    return true
  })
  if (mine !== true) return
  const chat = '"' + p.title + '"'
  const fail = (why) => { autoLib.mark(root(), id, { state: 'failed' }); log('early move: not moving "' + p.title + '" to "' + p.to + '": ' + why) }
  const chatNow = (contextCache.chats || []).find((c) => c.id === p.chat)
  if (!chatNow || pinnedTo(chatNow) !== p.from) { fail('no longer pinned to "' + p.from + '"'); return }
  if (autoLib.limitStop(chatNow.file)) { fail('it has stopped at a limit since'); return }
  if (!pinningWorks(p.to)) { fail('no working pinning login'); return }
  if (!autoLib.hasPinRoom(snapshotRows().find((r) => r.name === p.to), p.why, p.model)) { fail('no room'); return }
  const title = liveTitle(p.chat, p.title)
  const seat = seatOf(p.chat)
  if (seat) {
    autoLib.mark(root(), id, { movedTo: p.to, turning: true })
    const goOn = () => {
      const cur = autoLib.readState(root()).stops[id]
      const c = (contextCache.chats || []).find((x) => x.id === p.chat)
      return !!cur && cur.state === 'early' && !!c && pinnedTo(c) === p.from && !autoLib.limitStop(c.file)
    }
    const turned = await turnSeatRetrying(p.chat, p.to, seat, goOn, 'moved early, before the limit')
    autoLib.updateState(root(), (s) => {
      const cur = s.stops[id]
      if (!cur) return
      delete cur.turning
      if (!turned.ok) delete cur.movedTo
    })
    if (turned.ok) { await movedEarlyLive(p, id, title, asked); return }
    if (turned.reason === 'given-up') { fail('it has stopped at a limit or was moved since'); return }
    log('early move: "' + p.title + '" couldn\'t move to "' + p.to + '" without a restart (' + turned.reason +
      (turned.detail ? ': ' + turned.detail : '') + '); moving it by reopening it instead')
    const fit = phoneReopenable(p.chat, title)
    if (fit !== 'ok' && fit !== 'busy') { fail('not sure of its tab here'); return }
  }
  const r = await applyChatPin(p.chat, p.to, title, { reopen: true, safe: true, quiet: true })
  if (!r.ok) { fail('the pin couldn\'t be written'); return }
  autoLib.mark(root(), id, { movedTo: p.to })
  logAct({ kind: 'pinmove', chatId: p.chat, chat: p.title, from: p.from, fromLabel: labelOf(p.from), to: p.to, toLabel: labelOf(p.to),
    limit: p.why, early: true, fromUsed: p.used, threshold: p.threshold, resetAt: p.resetAt || undefined, asked: !!asked }, { key: 'pinmove:' + id })
  log('early move: moved "' + p.title + '" from "' + p.from + '" to "' + p.to + '" (' + p.why + ' at ' + p.used + '%), ' + r.state)
  postState()
  const otherOrg = !!orgOf(p.from) && !!orgOf(p.to) && orgOf(p.from) !== orgOf(p.to)
  if (r.state === 'reopened') {
    notify('info', 'Moved ' + chat + ' from ' + labelOf(p.from) + ' to ' + labelOf(p.to) + ' early: ' + p.what + '. It runs on ' +
      labelOf(p.to) + '\'s pinning login from now on' + (otherOrg ? ', in another organization, so the whole chat is read again' : '') + '.')
  } else if (r.state === 'waiting') {
    notify('info', p.what + ', so ' + chat + ' moves to ' + labelOf(p.to) + ' when this reply finishes. It runs on ' +
      labelOf(p.to) + '\'s pinning login from then on.')
  } else if (r.state === 'needs-reopen') {
    notify('info', pinUnsureText(chat, labelOf(p.to)))
  }
}

const LIVE_MOVE_SETTLE_MS = 60 * 1000

async function movedEarlyLive(p, id, title, asked) {
  const chat = '"' + p.title + '"'
  const r = await applyChatPin(p.chat, p.to, title, { reopen: false, quiet: true })
  if (!r.ok) {
    log('early move: "' + p.title + '" runs on "' + p.to + '" now, but its pin couldn\'t be written; it stays pinned to "' + p.from + '"')
    pinNotSaved(p.title, p.to)
  }
  autoLib.mark(root(), id, { movedTo: p.to, live: true, reopenedAt: Date.now() + LIVE_MOVE_SETTLE_MS })
  logAct({ kind: 'pinmove', chatId: p.chat, chat: p.title, from: p.from, fromLabel: labelOf(p.from), to: p.to, toLabel: labelOf(p.to),
    limit: p.why, early: true, fromUsed: p.used, threshold: p.threshold, resetAt: p.resetAt || undefined, asked: !!asked, live: true }, { key: 'pinmove:' + id })
  log('early move: moved "' + p.title + '" from "' + p.from + '" to "' + p.to + '" (' + p.why + ' at ' + p.used + '%) without a restart')
  postState()
  const otherOrg = !!orgOf(p.from) && !!orgOf(p.to) && orgOf(p.from) !== orgOf(p.to)
  notify('info', 'Moved ' + chat + ' from ' + labelOf(p.from) + ' to ' + labelOf(p.to) + ' early: ' + p.what + '. It carried on without restarting' +
    (otherOrg ? ', in another organization, so the whole chat is read again' : '') + '.')
}

let updatingAll = false
async function refreshAllAccounts() {
  if (trackerRunning || updatingAll) return
  updatingAll = true
  updateUsageBar()
  postState()
  const started = Date.now()
  let live = null
  try {
    live = (await refreshLiveQuietly()).live
    if (trackingEnabled()) await trackerTick({ forcePoll: true, manual: true })
  } finally {
    updatingAll = false
    refreshAll()
  }
  try { updatedNotes(started, live) } catch (e) { log('update notes: ' + (e && e.message)) }
}

async function refreshLiveQuietly() {
  const dirs = [null]
  const cur = currentAccount()
  if (cur.dir) dirs.push(cur.dir)
  let live = null
  for (const dir of dirs) {
    const pauseKey = dir || DEFAULT_NAME
    const key = usageLib.accountKey(dir)
    const skip = (why, words) => {
      log('live usage (update): ' + (dir ? 'this window\'s account' : 'the live account') + ' not read: ' + why)
      if (!dir) live = { skipped: words }
    }
    const waitWords = 'Anthropic asked the Switcher to wait before reading again.'
    if ((usagePausedUntil.get(pauseKey) || 0) > Date.now()) { skip('paused after "too many requests" (this window)', waitWords); continue }
    if (usageLib.pausedUntil(root(), key) > Date.now()) { skip('paused after "too many requests" (every window)', waitWords); continue }
    const release0 = locksLib.tryAcquire(root(), dir ? 'usage-' + key : 'live-usage', 30000)
    if (!release0) { skip('another window is reading it', 'another window is reading it now.'); continue }
    const old = dir ? usageLib.legacyKey(key) : null
    const releaseOld = old ? locksLib.tryAcquire(root(), 'usage-' + old, 30000) : () => {}
    if (!releaseOld) { release0(); skip('a window on an older build is reading it', 'another window is reading it now.'); continue }
    const release = () => { releaseOld(); release0() }
    try {
      const res = await (liveUsageRun || liveLib.fetchUsage)(dir)
      const kept = usageLib.accountKey(dir) === key
      if (!kept) log('live usage (update): the account changed during the reading; not kept')
      else if (!dir) recordLiveReading(res)
      else if (res && res.ok && cur.name) recordReadingOf(cur.name, res)
      if (!dir) {
        live = !kept ? { skipped: 'the live account changed while it was being read.' }
          : res.ok ? { ok: true }
            : res.skipped ? { skipped: res.skipped === 'token-expired' ? 'the sign-in is renewed by Claude Code the next time it is used.' : 'there is no saved login to read it with.' }
              : { failed: explainLib.readFailText(readingsLib.kindOf(res)) }
      }
      if (!kept) {  } else if (res.ok) usageLib.writeCacheForKey(root(), key, res.utilization, Date.now(), res.loginExpiresAt)
      else if (res.rateLimited) {
        const until = Date.now() + (res.retryAfterMs || DEFAULT_USAGE_PAUSE_MS)
        usagePausedUntil.set(pauseKey, until)
        usageLib.pauseUntil(root(), key, until)
      } else log('live usage (update): ' + res.reason)
    } catch (e) {
      log('live usage (update) failed: ' + (e && e.message))
      if (!dir) live = { failed: explainLib.plainError(e) }
    } finally { release() }
  }
  updateUsageBar()
  return { live }
}

function busyAccounts() {
  const live = profilesLib.activeProfile(root())
  try { return new Set([...runningOn().values(), ...followingElsewhere(live)].filter((n) => n && n !== live)) } catch { return new Set() }
}

let busyPolling = false
async function pollBusyUsage() {
  if (!trackerAuto || !trackingEnabled() || busyPolling || trackerRunning) return
  const busy = busyAccounts()
  busyPolling = true
  let read = false
  try {
    for (const r of await trackerLib.pollDue(root(), { busy })) {
      if (r && r.polled) { read = true; if (r.seen) logReadingChange(r.name, r.seen, r) } else if (r && r.seen) logReadingChange(r.name, r.seen, r)
      else if (r && r.failed) log('usage of "' + r.name + '"' + (busy.has(r.name) ? ' (a pinned chat runs on it)' : '') + ': ' + (r.reason || r.failed))
    }
    tellNoAccess()
  } catch (e) {
    log('usage readings failed: ' + (e && e.message))
  } finally {
    busyPolling = false
  }
  if (read) { updateUsageBar(); postState() }
}

let trackerAuto = true
let loginAuto = true

async function trackerTick(opts) {
  if (trackerRunning || !trackingEnabled()) return
  trackerRunning = true
  trackerManual = !!(opts && opts.manual)
  await warmRecordFacts()
  if (trackerManual) { updateUsageBar(); postState() }
  try {
    const results = await trackerLib.tick(root(), { forcePoll: !!(opts && opts.forcePoll), busy: busyAccounts() })
    if (trackerManual) {
      const limited = results.filter((r) => r.skipped === 'paused' || r.failed === 'rate-limited').map((r) => labelOf(r.name))
      if (limited.length) {
        notify('info', 'Updated. Anthropic is rate-limiting usage checks for ' +
          limited.join(', ') + ', so ' +
          (limited.length === 1 ? 'that account shows its' : 'those show their') + ' last figures for now.')
      }
    }
    const expired = []
    for (const r of results) {
      if (r.renewed) log('renewed saved login for "' + r.name + '"')
      else if (r.failed === 'rejected') {
        log('saved login for "' + r.name + '" was rejected; marked sign-in-again')
        expired.push(r.name)
      } else if (r.seen) logReadingChange(r.name, r.seen, r)
      else if (r.failed) log('tracker: ' + r.name + ' ' + r.failed + (r.reason ? ': ' + r.reason : ''))
    }
    if (expired.length === 1) {
      notify('warn', 'The saved login for ' + labelOf(expired[0]) + ' has expired.', 'Sign In Again').then((c) => { if (c) relogin(expired[0]) }, () => {})
    } else if (expired.length) {
      notify('warn', explainLib.batchText(expired.map(labelOf), '', 'need signing in again') + '.', 'Open Accounts').then((c) => { if (c) openAccounts() }, () => {})
    }
    tellNoAccess()
  } catch (e) {
    log('tracker tick failed: ' + (e && e.message))
  } finally {
    trackerRunning = false
    trackerManual = false
    refreshAll()
  }
}

async function switchTo(name, opts) {
  if (typeof name !== 'string' || !profilesLib.exists(root(), name)) return { ok: false, why: 'That account isn\'t saved any more.' }
  if (refuseNoAccess(name, opts)) return { ok: false, code: 'NOACCESS', why: noAccessText(name) }
  await ensureGlobalMode()
  return switchToProfile(name, opts)
}

const AUTO_SWITCH_BY = ['autocontinue', 'early']

function noAccessText(name) {
  return labelOf(name) + ' has no access now: the subscription or seat may have ended. It can be switched to again once a reading works.'
}

function refuseNoAccess(name, opts, known) {
  if (opts && AUTO_SWITCH_BY.includes(opts.by)) return false
  let no = known === true
  if (!no) { try { const r = snapshotRows().find((x) => x.name === name); no = !!(r && r.noAccess) } catch { no = false } }
  if (!no) return false
  log('switch to "' + name + '" refused: it is marked No access')
  notify('info', noAccessText(name), 'Open Accounts').then((c) => { if (c === 'Open Accounts') openAccounts() }, () => {})
  return true
}

function loginArgs(email) {
  return ['auth', 'login'].concat(shell.validEmail(email) ? ['--email', email] : [])
}

function launchTerminal(title, dir, args) {
  const bin = claude.resolveBin()
  if (!bin) {
    notify('error', "Couldn't find Claude Code's command-line tool (claude). Install Claude Code, or add it to your PATH, and try again.")
    return null
  }
  if (dir) prepareLoginDir(dir)
  const env = { CLAUDE_CONFIG_DIR: dir || null, CLAUDE_SECURESTORAGE_CONFIG_DIR: null }
  const term = vscode.window.createTerminal({
    name: title, env, iconPath: new vscode.ThemeIcon('account'), ...shell.terminalSpec(bin, args),
  })
  term.show()
  return term
}

const TERMINAL_LOGIN_ENV = ['CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN']

async function openTerminalAs(name) {
  if (typeof name !== 'string' || !profilesLib.exists(root(), name)) return null
  const label = labelOf(name)
  const pinning = pinningReady(name) && loginsLib.hasLogin(root(), name)
  const active = profilesLib.activeProfile(root()) === name
  const pocket = active ? null : await makeTerminalPocket(name)
  if (!pocket && !pinning && !active) {
    if (terminalPockets()) {
      const pick = await notify('info', label + ' can\'t run in a terminal right now: it has no login ready to hand to a chat. ' +
        'Switch to it, and the terminal opens then.', 'Switch, then Open')
      if (pick === 'Switch, then Open') {
        switchTo(name).then((r) => { if (r && r.ok && profilesLib.activeProfile(root()) === name) return openTerminalAs(name) })
          .catch((e) => log('terminal: switch, then open: ' + (e && e.message)))
      }
      return 'none'
    }
    const canMove = !profilesLib.pinningOnly(root(), name)
    const pick = await notify('info', label + ' has no pinning login, so a terminal can\'t run as it while another account is active. ' +
      'Give it a pinning login, then open the terminal again.', ...(canMove ? ['Use This Login for Pinning', 'Add Account for Pinning'] : ['Add Account for Pinning']))
    if (pick === 'Use This Login for Pinning') mainToPinningFlow(name)
    else if (pick === 'Add Account for Pinning') addPinning(name)
    return 'none'
  }
  const bin = claude.resolveBin()
  if (!bin) {
    if (pocket) terminalsLib.removePocket(root(), pocket.id)
    notify('error', "Couldn't find Claude Code's command-line tool (claude). Install Claude Code, or add it to your PATH, and try again.")
    return null
  }
  const env = Object.fromEntries(TERMINAL_LOGIN_ENV.map((k) => [k, null]))
  const args = []
  let run = null
  if (pocket) {
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR = pocket.dir
    const settings = path.join(root(), 'pinning', name + '.settings.json')
    try { if (fs.statSync(settings).size <= 65536) args.push('--settings', settings) } catch {  }
    run = { sessionId: terminalsLib.newChatId(), pocketId: pocket.id, title: terminalsLib.pendingTitle(firstFolder(), new Date()) }
    args.push('--session-id', run.sessionId)
    try { await chatPins.setAsync(root(), run.sessionId, name, run.title, { terminal: true }) } catch (e) {
      log('terminal: pinning the chat: ' + (e && e.message))
      terminalsLib.removePocket(root(), pocket.id)
      return null
    }
    await syncPins()
  } else if (pinning) {
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR = loginsLib.dirFor(root(), name)
    const settings = path.join(root(), 'pinning', name + '.settings.json')
    try { if (fs.statSync(settings).size <= 65536) args.push('--settings', settings) } catch {  }
  }
  const term = vscode.window.createTerminal({
    name: terminalsLib.terminalName(label, firstFolder()), env, iconPath: new vscode.ThemeIcon('terminal'), ...shell.terminalSpec(bin, args),
  })
  term.show()
  if (pocket || pinning) markTerminalInUse(term, name, run)
  if (run) trackTerminalChat(term, name, run)
  if (pocket) refreshAll()
  log('terminal: opened Claude Code as "' + name + '" ' + (pocket ? 'in a pocket of its own (chat ' + run.sessionId + ')' :
    'on its ' + (pinning ? 'pinning login' : 'live login (the active account)')))
  return pocket ? 'pocket' : pinning ? 'pinning' : 'active'
}

async function makeTerminalPocket(name) {
  const pk = terminalPockets()
  if (!pk) return null
  const id = terminalsLib.newPocketId(root())
  let made = null
  try { made = await pk.create(root(), id, name, {}) } catch (e) { log('terminal: pocket: ' + (e && e.message)) }
  const dir = terminalsLib.pocketPath(root(), id)
  if (typeof made !== 'string' || !dir || !fs.existsSync(dir)) {
    if (!made) log('terminal: no pocket for "' + name + '"')
    terminalsLib.removePocket(root(), id)
    return null
  }
  return { id, dir }
}

const terminalChats = new Map()

function terminalChatTitle(rec) { return liveTitle(rec.sessionId, rec.title) || rec.title }

function showTerminalName(rec) {
  const want = terminalsLib.terminalName(labelOf(rec.account), rec.folder)
  if (rec.shown === want) { rec.pending = false; return }
  if (vscode.window.activeTerminal !== rec.term) { rec.pending = true; return }
  rec.pending = false
  rec.shown = want
  Promise.resolve(vscode.commands.executeCommand('workbench.action.terminal.renameWithArg', { name: want }))
    .catch((e) => { rec.shown = null; rec.pending = true; log('terminal: renaming: ' + (e && e.message)) })
}

function syncTerminalChats(why) {
  if (!terminalChats.size) return
  try {
    const live = new Map(pocketList().map((p) => [p.id, p]))
    for (const rec of terminalChats.values()) {
      const p = live.get(rec.pocketId)
      if (p && p.account && p.account !== rec.account && profilesLib.exists(root(), p.account)) {
        rec.account = p.account
        log(terminalsLib.chatLine({ title: terminalChatTitle(rec), event: 'moved', label: labelOf(p.account), at: new Date(), why }))
      }
      showTerminalName(rec)
    }
  } catch (e) { log('terminal: names: ' + (e && e.message)) }
}

function trackTerminalChat(term, name, run) {
  const rec = { term, account: name, folder: firstFolder(), sessionId: run.sessionId, pocketId: run.pocketId, title: run.title,
    openedAt: Date.now(), shown: terminalsLib.terminalName(labelOf(name), firstFolder()), pending: false, sub: null }
  terminalChats.set(run.pocketId, rec)
  if (typeof vscode.window.onDidChangeActiveTerminal === 'function') {
    rec.sub = vscode.window.onDidChangeActiveTerminal((t) => { if (t === term && rec.pending) showTerminalName(rec) })
  }
  log(terminalsLib.chatLine({ title: rec.title, event: 'opened', label: labelOf(name), folder: rec.folder }))
}

function markTerminalInUse(term, name, run) {
  let file = null
  let closed = false
  const sub = vscode.window.onDidCloseTerminal((t) => {
    if (t !== term) return
    sub.dispose()
    closed = true
    if (file) { try { fs.rmSync(file, { force: true }) } catch {  } }
    if (run) {
      const rec = terminalChats.get(run.pocketId)
      terminalChats.delete(run.pocketId)
      if (rec) {
        try { if (rec.sub) rec.sub.dispose() } catch {  }
        log(terminalsLib.chatLine({ title: terminalChatTitle(rec), event: 'closed', ranMs: Date.now() - rec.openedAt }))
      }
      endTerminalChat(run)
    }
  })
  Promise.resolve(term.processId).then((pid) => {
    if (!Number.isInteger(pid) || pid <= 0 || closed) return
    const dir = path.join(root(), 'pinning', '.inuse')
    file = path.join(dir, pid + '.json')
    fs.mkdirSync(dir, { recursive: true })
    const note = run
      ? terminalsLib.pocketNote({ name, pid, sessionId: run.sessionId, cwd: firstFolder(), root: root(), pocketId: run.pocketId })
      : { v: 1, name, pid, sessionId: null, cwd: firstFolder() || null, startedAt: Date.now(), terminal: true }
    const write = () => fsx.writeFileAtomic(file, JSON.stringify(note) + '\n')
    try { write() } catch (e) {
      log('terminal: in-use note: ' + (e && e.message) + '; trying again')
      setTimeout(() => {
        if (closed) return
        try { write() } catch (e2) {
          log('terminal: in-use note of "' + name + '" could not be written (' + (e2 && e2.message) + ')' +
            (run ? '; its pocket may be swept after 2 minutes, and the chat then signed out' : ''))
        }
      }, 1000)
    }
  }, () => {}).catch((e) => log('terminal: in-use note: ' + (e && e.message)))
}

function endTerminalChat(run) {
  const pk = pocketsLib()
  let mayGo = true
  try { if (pk && typeof pk.rescueBeforeRemove === 'function') mayGo = pk.rescueBeforeRemove(root(), run.pocketId, { log: (m) => log('pockets: ' + m) }) } catch { mayGo = false }
  if (mayGo) terminalsLib.removePocket(root(), run.pocketId)
  try {
    if (!chatPins.chatFile(path.join(windowsLib.claudeDir(), 'projects'), run.sessionId)) {
      const pin = chatPins.read(root()).find((p) => p.id === run.sessionId)
      if (pin && pin.terminal) {
        chatPins.removeAsync(root(), run.sessionId).then((gone) => gone ? syncPins().then(() => refreshAll()) : null)
          .catch((e) => log('terminal: closing: ' + (e && e.message)))
      }
    }
  } catch (e) { log('terminal: closing: ' + (e && e.message)) }
}

let loginPollMs = 1500
const LOGIN_TIMEOUT_MS = 15 * 60 * 1000
const IDENTITY_GRACE_MS = 10000
const loginWatchers = new Set()
const pendingLogins = new Set()

const PENDING_FILE = '.login-pending'

function prepareLoginDir(dir) {
  const cfgPath = path.join(dir, '.claude.json')
  try {
    const { data, stamp } = fsx.readJsonForWrite(cfgPath)
    if (data.oauthAccount !== undefined || data.userID !== undefined) {
      delete data.oauthAccount
      delete data.userID
      fsx.writeJsonAtomic(cfgPath, data, { expect: stamp, mode: 0o600 })
    }
  } catch (e) {
    if (e.code === 'EUNREADABLEJSON') fs.rmSync(cfgPath, { force: true })
    else log('preparing ' + dir + ': ' + (e && e.message))
  }
  try { fsx.writeJsonAtomic(path.join(dir, PENDING_FILE), { pid: process.pid, startedAt: Date.now() }) } catch {  }
}

function finishLoginDir(dir) {
  try { fs.rmSync(path.join(dir, PENDING_FILE), { force: true }) } catch {  }
}

function loginPending(dir) {
  const m = fsx.readJsonLoose(path.join(dir, PENDING_FILE), null)
  if (!m || !Number.isInteger(m.pid)) return false
  return fsx.pidAlive(m.pid) && Date.now() - (Number(m.startedAt) || 0) < LOGIN_TIMEOUT_MS + 60000
}

function watchLogin(dir, startedAt, cancelToken) {
  return new Promise((resolve) => {
    let lastCheckedMtime = 0
    let polls = 0
    let confirmed = null
    let confirmedAt = 0

    const finish = (result) => {
      clearInterval(timer)
      loginWatchers.delete(stop)
      resolve(result)
    }
    const stop = () => finish({ ok: false, reason: 'stopped' })

    const timer = setInterval(() => {
      if (cancelToken && cancelToken.isCancellationRequested) return finish({ ok: false, reason: 'cancelled' })
      if (Date.now() - startedAt > LOGIN_TIMEOUT_MS) return finish({ ok: false, reason: 'timed out' })

      if (confirmed) {
        const cfgPath = path.join(dir, '.claude.json')
        const id = store.identityFromFile(cfgPath)
        const st = fsx.stamp(cfgPath)
        const fresh = !!(id && id.email && st && st.mtimeMs >= startedAt - 2000)
        if (fresh || Date.now() - confirmedAt > IDENTITY_GRACE_MS) {
          finish({ ok: true, status: confirmed })
        }
        return
      }

      let mtime = 0
      try {
        const st = credstore.stat(dir)
        if (!st.exists) return
        mtime = st.modifiedMs
      } catch (e) { log('login watch: ' + (e && e.message)); return }
      polls++
      if (mtime === null) {
        if (polls % 5 !== 0) return
      } else {
        if (mtime < startedAt - 2000) return
        if (mtime === lastCheckedMtime && polls % 5 !== 0) return
        lastCheckedMtime = mtime
      }

      const st = claude.authStatus(dir)
      if (st.ok && st.loggedIn) {
        confirmed = st
        confirmedAt = Date.now()
      }
    }, loginPollMs)
    loginWatchers.add(stop)
  })
}

function trackLogin(name, dir, startedAt, isNew) {
  const run = Promise.resolve(vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: 'Waiting for "' + name + '" to finish signing in. Complete the login in the browser or terminal; this closes on its own.',
    cancellable: true,
  }, (_progress, token) => watchLogin(dir, startedAt, token)))
    .then((res) => {
      finishLoginDir(dir)
      if (res.ok) return finalizeLogin(name, dir, res.status, isNew)
      if (res.reason === 'timed out') {
        notify('warn', 
          'Stopped waiting for "' + name + '" after 15 minutes. If you finished signing in, it\'s picked up by itself ' +
          'within a few minutes. Otherwise use Sign In Again.')
      }
      return null
    })
    .catch((e) => {
      finishLoginDir(dir)
      log('login tracking for ' + name + ' failed: ' + (e && e.stack))
      notify('error', 'Claude Accounts: ' + (e && e.message))
    })
  pendingLogins.add(run)
  run.then(() => pendingLogins.delete(run), () => pendingLogins.delete(run))
  return run
}

function signedInAs(dir, st) {
  const id = store.identityFromFile(path.join(dir, '.claude.json'))
  return { accountUuid: (id && id.accountUuid) || null, email: (id && id.email) || (st && st.email) || null, orgUuid: orgUuidIn(dir) }
}

function orgUuidIn(dir) {
  const j = fsx.readJsonLoose(path.join(dir, '.claude.json'), null)
  const o = j && j.oauthAccount
  return (o && typeof o.organizationUuid === 'string' && o.organizationUuid) || null
}

function signInWho(s) {
  return { email: s.email, accountUuid: s.accountUuid, orgUuid: s.dir ? orgUuidIn(s.dir) : null }
}

async function finalizeLogin(name, dir, st, isNew) {
  store.lockdown(dir)
  const fallback = { email: st.email, org: st.orgName }
  const who = signedInAs(dir, st)

  const dup = profilesLib.findSameAccount(root(), who, name)
  if (dup) {
    const update = 'Update "' + dup + '"'
    const choice = await notify('warn', 
      'You signed in as ' + who.email + ', which is already saved as "' + dup + '". ' +
      'Your browser probably reused an account it was already signed in to. ' +
      'Try a private window to sign in to a different one.',
      { modal: true }, update, 'Discard This Login')
    if (choice === update) {
      profilesLib.importFromDir(root(), dup, dir, { move: true, fallback, sameAccountOnly: true, confirmedEmail: st.loggedIn ? st.email : null })
      notify('info', 'Refreshed the saved login for "' + dup + '".')
    } else {
      try { credstore.remove(dir) } catch (e) { log('discard failed: ' + (e && e.message)) }
    }
    if (isNew) {
      try { store.removeAccount(root(), name) } catch (e) { log('removing "' + name + '": ' + (e && e.message)) }
    }
    refreshAll()
    return
  }

  try {
    profilesLib.importFromDir(root(), name, dir, { move: true, fallback, sameAccountOnly: !isNew, confirmedEmail: st.loggedIn ? st.email : null })
  } catch (e) {
    if (e && e.code === 'ENOIDENTITY') {
      notify('info', '"' + name + '" signed in. It will be added as soon as Claude Code has ' +
        'written its account details, on its own within a minute or so.')
      return
    }
    if (e && e.code === 'EACCOUNTMISMATCH') {
      try { credstore.remove(dir) } catch (e2) { log('discarding wrong login failed: ' + (e2 && e2.message)) }
      await notify('warn', e.message + ' Your browser most likely reused another account: ' +
        'sign in again from a private window.', { modal: true })
      return
    }
    throw e
  }

  if (profilesLib.activeProfile(root()) === name) {
    profilesLib.apply(root(), name)
    refreshAll()
    notify('info', 'Signed "' + name + '" in again. Its fresh login is active now.')
    return
  }

  refreshAll()
  const go = await notify('info', 
    'Added "' + name + '"' + (st.email ? ' (' + st.email + ')' : '') + '. It is in the account switcher now.',
    'Switch to It Now')
  if (go === 'Switch to It Now' && (await confirmOrgSwitch(name))) await switchToProfile(name, { by: 'added' })
}

function syncStagedLogins() {
  const imported = []
  let accounts = []
  try { accounts = store.readRegistry(root()).accounts } catch (e) { log('staged logins: ' + (e && e.message)); return imported }
  for (const a of accounts) {
    let dir
    try { dir = store.configDir(root(), a.name) } catch { continue }
    if (loginPending(dir)) continue
    let mtime
    try {
      const st = credstore.stat(dir)
      if (!st.exists) continue
      mtime = st.modifiedMs
    } catch (e) { log('staged login check for "' + a.name + '": ' + (e && e.message)); continue }
    if (profilesLib.exists(root(), a.name) && (mtime === null || mtime <= profilesLib.capturedAt(root(), a.name))) continue

    const id = store.identity(root(), a.name)
    if (!id || (!id.email && !id.accountUuid)) continue
    const dup = profilesLib.findSameAccount(root(), Object.assign({}, id, { orgUuid: orgUuidIn(dir) }), a.name)
    if (dup) {
      log('not importing "' + a.name + '": it is the same account as "' + dup + '"')
      notify('warn', '"' + a.name + '" is signed in as ' + id.email +
        ', which is already saved as "' + dup + '", so it was not added twice.')
      continue
    }
    const release = locksLib.tryAcquire(root(), trackerLib.accountLock(a.name), trackerLib.LOCK_STALE_MS)
    if (!release) continue
    try {
      profilesLib.importFromDir(root(), a.name, dir, { move: true, sameAccountOnly: true })
      imported.push(a.name)
      log('imported staged login "' + a.name + '"')
    } catch (e) {
      log('import of "' + a.name + '" failed: ' + (e && e.message))
    } finally {
      release()
    }
  }
  if (imported.length) refreshAll()
  return imported
}

function liveLoginUnsaved() {
  try { return profilesLib.hasCurrentLogin() && !profilesLib.activeProfile(root()) } catch { return false }
}

async function addAccount() {
  warmUnlocks()
  await ensureGlobalMode()
  const unsaved = liveLoginUnsaved()
  const canImport = editionLib.hasFeature(edition, 'transfer')
  if (unsaved || canImport) {
    const id = unsaved ? profilesLib.currentIdentity() : null
    const pick = await ui.pick([
      unsaved ? { label: '$(save) Save the account you are signed in to now', description: (id && id.email) || '', value: 'save' } : null,
      { label: '$(sign-in) Sign in to another account', description: 'opens the Claude login in your browser', value: 'new' },
      canImport ? { label: '$(cloud-download) Import from a move file', description: 'accounts moved here from another PC', value: 'import' } : null,
    ].filter(Boolean), { placeHolder: 'Add a Claude account' })
    if (!pick) return
    if (pick.value === 'save') return saveCurrentLogin()
    if (pick.value === 'import') return importFromFile()
  }
  return signInNewAccount()
}

async function saveCurrentLogin(suggested) {
  if (!profilesLib.hasCurrentLogin()) {
    notify('warn', "You're not signed in to Claude Code yet, so there's nothing to save. Sign in first, then try again.")
    return null
  }
  const writtenBack = () => {
    let back = null
    try { back = loginsLib.writtenBackOf(root()) } catch { back = null }
    if (!back) return false
    notify('warn', 'Nothing was saved: the login Claude Code is using now is ' + labelOf(back.name) + '\'s pinning login, which a chat wrote back. ' +
      'Run /login first, then save.')
    return true
  }
  if (writtenBack()) return null
  const id = profilesLib.currentIdentity()
  const already = id ? profilesLib.findSameAccount(root(), id, null) : null
  const lineDoubtful = (n) => {
    let v = 'no'
    try { v = profilesLib.lineNamesLive(root(), profilesLib.liveSnapshot(), n) } catch { v = 'no' }
    if (v === 'own' || v === 'yes') return false
    notify('warn', v === 'wait' ? 'Nothing was saved: Claude Code is still writing who just signed in. Try again in a few seconds.'
      : 'Nothing was saved: Claude Code names ' + labelOf(n) + ' as signed in, but its login isn\'t ' + labelOf(n) + '\'s saved one, and a chat ' +
        'pinned to ' + labelOf(n) + ' started since, so whose login this is can\'t be told. Run /login in a chat that isn\'t pinned, then save it.')
    return true
  }
  if (already && lineDoubtful(already)) return null
  let name = await ui.input({
    title: 'Save Current Login',
    prompt: 'Name for the account currently signed in' + (id && id.email ? ' (' + id.email + ')' : ''),
    value: suggested || already || '',
    placeHolder: 'work-team',
    validateInput: (v) => {
      if (!v) return 'Name is required'
      if (!store.validName(v) || (v !== already && !store.safeName(v))) {
        return 'Use 1-32 letters, digits, dots, underscores or hyphens, not ending in a dot, and not a name Windows keeps for itself (con, nul, aux, com1...)'
      }
      if (v !== already && profilesLib.exists(root(), v) && !(id && profilesLib.sameAccount(profilesLib.savedWho(root(), v), id))) {
        return '"' + v + '" is another saved account. Pick a new name.'
      }
      return null
    },
  })
  if (!name) return null
  if (already && name !== already) {
    const update = 'Update "' + already + '"'
    const choice = await notify('info', 
      'This account is already saved as "' + labelOf(already) + '". Update that one instead?', { modal: true }, update)
    if (choice !== update) return null
    name = already
  }
  if (writtenBack()) return null
  if (profilesLib.exists(root(), name) && lineDoubtful(name)) return null
  let saved
  try { saved = profilesLib.capture(root(), name) } catch (e) {
    notify('warn', 'Nothing was saved: ' + (e && e.message))
    return null
  }
  passesNow([name])
  approveMovesSoon()
  refreshAll()
  notify('info', 'Saved "' + name + '"' + (saved.email ? ' (' + saved.email + ')' : '') + '.')
  return name
}

function globalItems() {
  const active = profilesLib.activeProfile(root())
  const rows = snapshotRows()
  const figures = (name) => {
    const r = rows.find((x) => x.name === name)
    if (!r) return null
    if (r.needsLogin) return 'sign in again'
    if (!r.session && !r.weekly) return null
    if (r.noSession) return 'weekly ' + useCell(r.weekly, false) + (r.scoped ? ' · ' + r.scoped.model + ' ' + useCell(r.scoped, false) : '')
    return '5h ' + useCell(r.session, false) + ' · weekly ' + useCell(r.weekly, false)
  }
  return inOrder(profilesLib.list(root())).map((p) => ({
    label: (p.name === active ? '$(check) ' : '$(blank) ') + labelOf(p.name),
    description: [p.pinningOnly === true ? 'pinning only' : null, figures(p.name), p.email, p.org].filter(Boolean).join('  ·  '),
    name: p.name,
  }))
}

async function pickSaved(placeHolder) {
  const items = globalItems()
  if (!items.length) {
    notify('info', 'No saved accounts yet.')
    return null
  }
  const pick = await ui.pick(items, { placeHolder, matchOnDescription: true })
  return pick ? pick.name : null
}

async function forgetAccount(nameArg) {
  const name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg)
    ? nameArg : await pickSaved('Forget which saved account?')
  if (!name) return
  const pinnedBefore = forgetSnapshot(name)
  const titles = forgetTitles(pinnedBefore)
  const forgottenLabel = labelOf(name)
  const texts = explainLib.forgetTexts(forgottenLabel, pinnedBefore.chats.length, pinnedBefore.folders.length, titles)
  const pinned = pinnedBefore.chats.length + pinnedBefore.folders.length
  const confirm = await notify('warn', texts.confirm, { modal: true }, ...(pinned ? ['Forget', 'Move pins first…'] : ['Forget']))
  if (confirm === 'Move pins first…') return movePinsThenForget(name, pinnedBefore)
  if (confirm !== 'Forget') return
  profilesLib.remove(root(), name)
  setPref('accountOrder', prefOf('accountOrder')).then(() => {}, () => {})
  setPref('dismissedNotes', prefOf('dismissedNotes')).then(() => {}, () => {})
  const left = await forgetSteps(name)
  try { repin() } catch (e) { log('pins: ' + (e && e.message)) }
  try { store.setArtifacts(root(), name, 'on') } catch (e) { log('artifacts pref: ' + e.message) }
  writePinnedSettings(name)
  approveMovesSoon()
  refreshAll()
  try { readingsLib.drop(root(), name) } catch {  }
  try { store.dropFromGroups(root(), name) } catch (e) { log('groups: ' + (e && e.message)) }
  if (titles.length) log('forgot "' + name + '"; unpinned: ' + titles.join(', '))
  if (!left.length) notify('info', texts.result)
  else {
    notify('warn', 'Forgot "' + forgottenLabel + '", but couldn\'t remove ' + left.join(', ') + ' yet (another window may be using ' +
      (left.length > 1 ? 'them' : 'it') + '). The Switcher tries again in a minute.')
    forgetRetry(name, 1, pinnedBefore, forgottenLabel)
  }
}

function forgetTitles(snap) {
  let pins = []
  try { pins = chatPins.read(root()) } catch {  }
  return [
    ...snap.chats.map((id) => { const p = pins.find((x) => x.id === id); return '"' + String((p && p.title) || 'A chat').slice(0, 60) + '"' }),
    ...snap.folders.map((f) => path.basename(f) || f),
  ]
}

async function movePinsThenForget(name, snap) {
  const others = accountNames().filter((n) => n !== name && (pinningReady(n) || passReady(n)))
  if (!others.length) { notify('info', 'No other account can take pinned chats yet. Add a pinning login to one first.'); return }
  const pick = await ui.pick(others.map((n) => ({ label: labelOf(n), name: n })), { placeHolder: 'Move ' + labelOf(name) + '\'s pins to which account?' })
  if (!pick) return
  for (const id of snap.chats) await movePin({ id, to: pick.name })
  for (const folder of snap.folders) await movePin({ folder, to: pick.name })
  return forgetAccount(name)
}

function forgetSnapshot(name) {
  let chats = []
  let folders = []
  try { chats = chatPins.read(root()).filter((p) => p.name === name).map((p) => p.id) } catch {  }
  try { folders = Object.entries(store.getPins(root())).filter(([, n]) => n === name).map(([f]) => f) } catch {  }
  return { chats, folders }
}

async function forgetSteps(name, only) {
  const left = []
  const step = async (what, fn) => {
    try { if ((await fn()) === false) left.push(what) } catch (e) { left.push(what); log('forget "' + name + '": ' + what + ': ' + (e && e.message)) }
  }
  if (only) {
    await step('its chat pins', () => chatPins.forgetIdsAsync(root(), name, only.chats, { waitMs: FORGET_PINS_WAIT_MS }).then(() => true))
    await step('its folder pins', () => {
      const now = store.getPins(root())
      for (const f of only.folders) if (now[f] === name) store.setPin(root(), f, null)
      return true
    })
    try { await syncPins() } catch (e) { log('pins: ' + (e && e.message)) }
    return left
  }
  await step('its pass', () => { const pk = pocketsLib(); return pk && typeof pk.forget === 'function' ? pk.forget(root(), name) : true })
  await step('its pinning login', () => loginsLib.remove(root(), name).then(() => true))
  await step('its chat pins', () => chatPins.forgetAsync(root(), name, { waitMs: FORGET_PINS_WAIT_MS }).then(() => true))
  await step('its folder pins', () => {
    for (const [folder, n] of Object.entries(store.getPins(root()))) if (n === name) store.setPin(root(), folder, null)
    return true
  })
  try { await syncPins() } catch (e) { log('pins: ' + (e && e.message)) }
  return left
}

function forgetRetry(name, n, pinnedBefore, label) {
  const t = setTimeout(async () => {
    const again = profilesLib.exists(root(), name)
    const left = await forgetSteps(name, again ? (pinnedBefore || { chats: [], folders: [] }) : undefined)
    if (!left.length) { log('forget "' + name + '": finished' + (again ? ' (its old pins only: the name is saved again)' : '')); refreshAll(); return }
    if (n < 3) { forgetRetry(name, n + 1, pinnedBefore, label); return }
    notify('warn', 'Couldn\'t finish forgetting "' + (label || name) + '": ' + left.join(', ') + ' could not be removed: another window keeps them busy.')
  }, FORGET_RETRY_MS)
  if (t.unref) t.unref()
}
let FORGET_RETRY_MS = 60000
let FORGET_PINS_WAIT_MS = undefined

function editAccount(name, label, icon, color) {
  if (!profilesLib.exists(root(), name)) return false
  const patch = {}
  if (typeof label === 'string' && store.validLabel(label.trim())) patch.label = label.trim()
  if (typeof icon === 'string' && store.validIcon(icon)) patch.icon = icon
  else if (icon === null) patch.icon = null
  if (color === 'auto') patch.color = null
  else if (store.validColor(color)) patch.color = color
  if (!Object.keys(patch).length) return false
  store.setDisplay(root(), name, patch)
  refreshAll()
  return true
}

function applyPreferences(name) {
  return preferencesLib.applyPreferences(root(), name, { log })
}

function setArtifactsFor(name, on) {
  if (!profilesLib.exists(root(), name)) return
  const { applied, warning } = preferencesLib.setArtifactsFor(root(), name, on, { log })
  if (warning) notify('warn', 'Artifacts: ' + warning)
  writePinnedSettings(name)
  refreshAll()
  notify('info', 'Artifacts are ' + (on ? 'on' : 'off') + ' for "' + labelOf(name) + '"' +
    (on ? ' where Anthropic offers them' : ', with Claude Docs and the other tools that publish to claude.ai') +
    (applied ? '. New chats follow it; restart a running chat to be sure it does.' : '.'))
}

function setRemoteFor(name, on) {
  if (!profilesLib.exists(root(), name)) return
  const { applied, warning } = preferencesLib.setRemoteFor(root(), name, on, { log })
  if (warning) notify('warn', 'Remote Control: ' + warning)
  writePinnedSettings(name)
  refreshAll()
  notify('info', 'Remote Control is ' + (on ? 'on' : 'off') + ' for "' + labelOf(name) + '"' +
    (applied ? '. Chats already running keep their current connection until restarted.' : '.'))
}

function pinnedSettingsFile(name) { return path.join(loginsLib.pinningRoot(root()), name + '.settings.json') }

function writePinnedSettings(name) {
  if (!store.validName(name)) return
  const file = pinnedSettingsFile(name)
  const out = {}
  if (store.getRemote(root(), name) === 'off') out.disableRemoteControl = true
  if (editionLib.hasFeature(edition, 'artifacts') && store.getArtifacts(root(), name) === 'off') {
    out.enableArtifact = false
    out.permissions = { deny: [...artifactsLib.DENY] }
  }
  try {
    if (!Object.keys(out).length || !profilesLib.exists(root(), name)) { fs.rmSync(file, { force: true }); return }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fsx.writeJsonAtomic(file, out, { mode: 0o600 })
  } catch (e) { log('pinned chat settings for "' + name + '": ' + (e && e.message)) }
}

function writePinnedSettingsAll() {
  for (const p of profilesLib.list(root())) writePinnedSettings(p.name)
  let names = []
  try { names = fs.readdirSync(loginsLib.pinningRoot(root())) } catch { return }
  for (const n of names) {
    const m = /^(.+)\.settings\.json$/.exec(n)
    if (m && !profilesLib.exists(root(), m[1])) { try { fs.rmSync(path.join(loginsLib.pinningRoot(root()), n), { force: true }) } catch {  } }
  }
}

async function ensureGlobalMode() {
  await resolveMachineConfigDir(true)
  try { if (store.getMode(root()) !== 'login') store.setMode(root(), 'login') } catch (e) { log('mode: ' + (e && e.message)) }
  return true
}

let extContext = null
const CONFIG_DIR_CHOICE = 'claudeswitcher.machineConfigDir'

async function resolveMachineConfigDir(modal) {
  const dir = envBridge.currentConfigDir(vscode)
  if (!dir) return true
  const state = extContext && extContext.globalState
  const choice = state ? state.get(CONFIG_DIR_CHOICE) : undefined
  if (choice === 'keep') return false
  if (choice !== 'clear') {
    const msg = 'Claude Code is set to use CLAUDE_CONFIG_DIR=' + dir + ' in every window (in the ' +
      'claudeCode.environmentVariables setting). While it is set, switching accounts and folder pins have no effect. Clear it?'
    const pick = modal
      ? await notify('warn', msg, { modal: true }, 'Clear It', 'Keep It')
      : await notify('warn', msg, 'Clear It', 'Keep It')
    if (pick === 'Keep It') {
      if (state) await state.update(CONFIG_DIR_CHOICE, 'keep')
      log('kept the machine-wide CLAUDE_CONFIG_DIR, as asked')
      return false
    }
    if (pick !== 'Clear It') return false
    if (state) await state.update(CONFIG_DIR_CHOICE, 'clear')
  }
  await envBridge.setConfigDir(vscode, null)
  log('cleared the machine-wide CLAUDE_CONFIG_DIR override')
  return true
}

async function globalSwitch(how) {
  await ensureGlobalMode()
  syncStagedLogins()
  if (how === 'page') return openAccounts()
  const rows = snapshotRows()
  const active = profilesLib.activeProfile(root())
  const items = inOrder(profilesLib.list(root())).map((p) => {
    const r = rows.find((x) => x.name === p.name)
    const figures = !r ? null : r.needsLogin ? 'sign in again' : r.noAccess ? 'no access' : explainLib.figuresShort(r)
    return {
      label: (p.name === active ? '$(check) ' : '$(blank) ') + labelOf(p.name),
      description: [p.name === active ? 'live' : null, p.pinningOnly === true ? 'pinning only' : null, figures, p.email].filter(Boolean).join(' · '),
      name: p.name, pinningOnly: p.pinningOnly === true, needsLogin: !!(r ? r.needsLogin : p.needsLogin), noAccess: !!(r && r.noAccess),
    }
  })
  if (!items.length) return openAccounts()
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Switch to which account? Type a few letters, Enter switches.', matchOnDescription: true })
  if (!pick || pick.name === active) return
  if (pick.pinningOnly) { notify('info', labelOf(pick.name) + ' is for pinned chats only, so it can\'t be the live account.'); return }
  if (pick.needsLogin) { notify('info', labelOf(pick.name) + ' needs signing in again before it can be switched to. Use "Sign in again" on its card.', 'Open Accounts').then((c) => { if (c === 'Open Accounts') openAccounts() }, () => {}); return }
  if (refuseNoAccess(pick.name, { by: 'command' }, pick.noAccess)) return
  if (await confirmOrgSwitch(pick.name)) await switchTo(pick.name, { by: 'command' })
}

let switchQueue = Promise.resolve()
function switchToProfile(name, opts) {
  warmUnlocks()
  const run = switchQueue.then(() => doSwitch(name, opts))
  switchQueue = run.catch(() => {})
  return run
}

function switchProgress(label) {
  let cur = null
  let line = null
  const tell = (c) => { try { if (c && c.report && line) c.report.report({ message: line }) } catch {  } }
  const open = () => {
    if (cur) return
    const c = cur = { report: null, finish: null, closed: false }
    try {
      Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Switching to ' + label + '…' }, (p) => {
        c.report = p
        tell(c)
        return c.closed ? Promise.resolve() : new Promise((r) => { c.finish = r })
      })).catch(() => {})
    } catch {  }
  }
  return {
    show: open,
    say(text) { line = text; if (cur) tell(cur); else open() },
    update(text) { if (cur) { line = text; tell(cur) } },
    end() { if (!cur) return; cur.closed = true; if (cur.finish) cur.finish(); cur = null; line = null },
  }
}

function lockAccounts(names, progress) {
  const slow = progress ? setTimeout(() => progress.say('Waiting for a background login renewal to finish…'), 400) : null
  return Promise.resolve(switchLib.lockAccounts(root(), names)).finally(() => { if (slow) clearTimeout(slow) })
}

let holderName = (file) => require('./lib/holders').nameNow(file)

async function doSwitch(name, opts) {
  const progress = switchProgress(labelOf(name))
  try { return await switchSteps(name, opts, progress) } finally { progress.end() }
}

async function switchSteps(name, opts, progress) {
  const quiet = !!(opts && opts.quiet)
  const failQuietly = !!(opts && opts.failQuietly)
  const pick = { name }
  try {
    const dpapi = require('./lib/dpapi')
    if (!dpapi.isReady()) progress.show()
    await dpapi.ready()
  } catch {  }
  let active = profilesLib.activeProfile(root())
  if (active === pick.name) {
    notify('info', 'Already signed in as "' + labelOf(pick.name) + '".')
    return { ok: true }
  }

  if (!active && liveLoginUnsaved()) {
    progress.end()
    const id = profilesLib.currentIdentity()
    const choice = await notify('warn', 
      'The account Claude Code is using now' + (id && id.email ? ' (' + id.email + ')' : '') + " isn't saved in the " +
      'switcher. Switching replaces its login, so save it first if you want to come back to it.',
      { modal: true }, 'Save It First', 'Switch Without Saving')
    if (choice === 'Save It First') {
      active = await saveCurrentLogin()
      if (!active) return { ok: false, code: 'DECLINED' }
    } else if (choice !== 'Switch Without Saving') return { ok: false, code: 'DECLINED' }
  } else if (active && profilesLib.hasCurrentLogin() && profilesLib.activeProfileSure(root()) !== active) {
    progress.end()
    const choice = await notify('warn',
      'The login Claude Code is using now may not be ' + labelOf(active) + '\'s: a chat pinned to it started since, and its name is all ' +
      'Claude Code shows. Switching replaces that login without saving it. To keep it, run /login in a chat that isn\'t pinned and save it first.',
      { modal: true }, 'Switch Without Saving')
    if (choice !== 'Switch Without Saving') return { ok: false, code: 'DECLINED' }
  }

  let applied
  let holder = null
  let heldFile = null
  progress.show()
  try {
    const by = (opts && opts.by) || 'command'
    const res = await switchLib.switchAccount(root(), pick.name, { lock: (names) => lockAccounts(names, progress), log, by, withoutSaving: true,
      skipClaudeCache: claudeCacheMixed(), activity: opts && opts.activity,
      onHeld: (h) => {
        heldFile = h.file
        progress.say(explainLib.heldWaitText(h.file))
        holder = Promise.resolve(h.path ? holderName(h.path) : null).catch(() => null)
        holder.then((n) => { if (n) progress.update(explainLib.heldWaitText(h.file, n)) }, () => {})
      } })
    if (!res.switched) {
      notify('info', 'Already signed in as "' + labelOf(pick.name) + '".')
      return { ok: true }
    }
    applied = res
    const moving = refillPockets([active, pick.name]).then(() => followLiveNow('the switch to ' + labelOf(pick.name), true)).catch(() => {})
    followAfterSwitch = moving
    moving.then(() => { if (followAfterSwitch === moving) followAfterSwitch = null }, () => {})
  } catch (e) {
    const code = e && e.code
    progress.end()
    if (code === 'PINNINGONLY') {
      const why = labelOf(pick.name) + ' is used for pinning only, so it can\'t be the active account until it is signed in again.'
      if (failQuietly) return { ok: false, code, why }
      notify('info', why, 'Sign in again').then((c) => { if (c) relogin(pick.name) }, () => {})
      return { ok: false, code, why }
    }
    let why
    let buttons = []
    if (code === 'BUSY') why = 'A background login renewal did not finish. Try again in a minute.'
    else if (code === 'MOVING') why = 'The live account kept changing in another window. Try again.'
    else if (code === 'HELD') {
      const cause = e.cause || {}
      const file = heldFile || (cause.file ? fsx.tilde(cause.file) : null)
      const name = await (holder || (cause.file ? Promise.resolve(holderName(cause.file)).catch(() => null) : Promise.resolve(null)))
      why = explainLib.heldText(file, name, cause.previousKept)
      log('switch to "' + pick.name + '": not switched; ' + why)
      buttons = ['Try again', 'Show log']
    } else if (code === 'DAMAGED') { why = e.message; buttons = ['Show log'] }
    else if (code === 'CAPTURE') {
      const cause = e.cause && e.cause.message
      log('pre-switch capture of "' + e.account + '" failed: ' + cause)
      why = 'The login Claude Code is using now couldn\'t be saved to "' + labelOf(e.account) + '" first. ' + explainLib.plainError(e.cause) + ' Nothing was changed.'
    } else {
      log('switch to "' + pick.name + '" failed: ' + ((e && e.message) || e))
      why = explainLib.plainError(e).replace(/\.?$/, '.') + (code === 'ENOIDENTITY' ? '' : ' Your previous login is still in place.')
      buttons = ['Try again']
    }
    if (failQuietly) return { ok: false, code, why }
    notify('error', (code === 'BUSY' || code === 'MOVING' || code === 'CAPTURE' ? 'Switch cancelled: ' : 'Switch failed: ') + why, ...buttons).then((b) => {
      if (b === 'Show log') output.show(true)
      else if (b === 'Try again') switchTo(pick.name, opts).catch(() => {})
    }, () => {})
    return { ok: false, code, why }
  }

  const st = await Promise.resolve(claude.authStatus(profilesLib.paths().claudeDir))
  progress.end()

  refreshAll()

  if (st.ok && !st.loggedIn) {
    notify('warn', 'Switched to "' + labelOf(pick.name) + '" but it reports signed out. ' +
      'Its saved login may have expired.', 'Sign In Again').then((c) => { if (c) relogin(pick.name) }, () => {})
    return { ok: true }
  }

  const who = (st.ok && st.email) || applied.email || pick.name
  if (pinnedHere()) {
    notify('info', 'Other windows now use ' + who + '. This window stays on ' +
      labelOf(pinState.name) + ' because its folder is pinned.')
    return { ok: true }
  }
  if (quiet) return { ok: true }
  notify('info', 'Now signed in as ' + who + '. Your chats and history are untouched, ' +
    'and open chats use it from their next message.')
  return { ok: true }
}

function accountItems(current) {
  return inOrder(profilesLib.list(root())).map((p) => ({
    label: (p.name === current ? '$(pin) ' : '$(blank) ') + labelOf(p.name),
    description: [p.pinningOnly === true ? 'pinning only' : null, p.email, pinningReady(p.name) ? 'pinning login: ' + daysPhrase(pinningOf(p.name).expiresAt) + ' left'
      : pinningWorks(p.name) ? 'ready for pinned chats' : 'needs a pinning login (one more sign-in)']
      .filter(Boolean).join('  ·  '),
    name: p.name,
  }))
}

async function pinFolder(preset) {
  await ensureGlobalMode()
  const here = firstFolder()
  const herePin = here ? store.getPin(root(), here) : null

  let mode = 'other'
  if (here) {
    const choices = [
      { label: '$(folder) This folder', description: path.basename(here) + (herePin ? '  ·  pinned to ' + labelOf(herePin) : ''), value: 'here' },
      { label: '$(folder-opened) Another folder…', description: 'any window on it follows the pin', value: 'other' },
    ]
    if (herePin) choices.push({ label: '$(close) Unpin this folder', description: 'back to the global account', value: 'unpin' })
    const pick = await ui.pick(choices, { placeHolder: 'Pin which folder?' })
    if (!pick) return
    mode = pick.value
  }

  if (mode === 'unpin') return unpinFolder(here)
  if (wrapperGone) { sayWrapperGone(); return }

  let target = here
  if (mode === 'other') {
    const sel = await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Pin This Folder',
    })
    if (!sel || !sel.length) return
    target = sel[0].fsPath
    if (here && store.pinKey(here) === store.pinKey(target)) mode = 'here'
  }

  const current = store.getPin(root(), target)
  const items = accountItems(current)
  if (!items.length) {
    notify('info', 'No saved accounts yet. Add one first.')
    return
  }
  const pick = typeof preset === 'string' && profilesLib.exists(root(), preset) ? { name: preset }
    : await ui.pick(items, { placeHolder: 'Run "' + path.basename(target) + '" as which account?' })
  if (!pick) return
  if (mode === 'here' && pick.name === current && pinnedHere()) {
    notify('info', 'This folder is already pinned to that account.')
    return
  }
  if (!(await ensurePinning(pick.name))) return
  store.setPin(root(), target, pick.name)
  repin()
  notify('info', '"' + path.basename(target) + '" is pinned to ' + labelOf(pick.name) +
    '. New chats there run on its pinning login now; chats already open move to it when you reopen them.')
  log('pinned "' + target + '" to ' + pick.name)
}

let wrapperPath = null
let foreignWrapperWarned = false

const WRAPPER_LOOK_MS = 5000
const WRAPPER_RETRY_MS = 5 * 60 * 1000
const WRAPPER_GONE_KEY = 'claudeswitcher.wrapperGoneTold'
const PINS_PAUSED = 'Pins are paused on this computer.'
const PINS_PAUSED_WHY = 'The small program pins need is missing or was blocked, most likely by your antivirus. ' +
  'Chats start on the account in use, and your pins are kept. ' +
  'To bring it back, update your antivirus, then reinstall the Switcher.'
const WRAPPER_GONE_TEXT = PINS_PAUSED + ' ' + PINS_PAUSED_WHY
let wrapperGone = false
let wrapperMisses = 0
let wrapperGoneTold = false
let wrapperGoneSaidAt = 0

function wrapperRefused() {
  return !!(wrapperChecked && wrapperChecked.path === wrapperPath && !wrapperChecked.ok && /^(missing|error: |too old)/.test(wrapperChecked.reason || ''))
}

function wrapperUsable() {
  return !!wrapperPath && fs.existsSync(wrapperPath) && !wrapperRefused()
}

function tellWrapperGone() {
  if (wrapperGoneTold) return
  wrapperGoneTold = true
  const gs = extContext && extContext.globalState
  if (gs && gs.get(WRAPPER_GONE_KEY) === (version || 'unknown')) return
  if (gs) Promise.resolve(gs.update(WRAPPER_GONE_KEY, version || 'unknown')).catch(() => {})
  sayWrapperGone()
}

function pinsPausedState() {
  if (!wrapperGone) return null
  try { if (!Object.keys(store.getPins(root())).length && !chatPins.read(root()).length) return null } catch { return null }
  return { title: PINS_PAUSED, text: PINS_PAUSED_WHY }
}

function sayWrapperGone() {
  wrapperGoneSaidAt = Date.now()
  notify('warn', WRAPPER_GONE_TEXT)
}

function settingIsOurs() {
  const c = vscode.workspace.getConfiguration('claudeCode').get('claudeProcessWrapper')
  return !!c && !!wrapperPath && chatPins.samePath(c, wrapperPath)
}

async function wrapperLook() {
  if (!wrapperPath) return
  if (!fs.existsSync(wrapperPath)) {
    if (wrapperGone ? !settingIsOurs() : ++wrapperMisses < 2) return
    await syncPins()
    return
  }
  wrapperMisses = 0
  if (!wrapperGone) return
  if (wrapperRefused() && wrapperChecked.reason !== 'missing' && Date.now() - wrapperChecked.at < WRAPPER_RETRY_MS) {
    if (settingIsOurs()) await syncPins()
    return
  }
  wrapperChecked = null
  await wrapperWorks()
  if (wrapperUsable()) await syncPins()
}

async function setUpWrapper() {
  try {
    wrapperPath = chatPins.installWrapper(root(), extensionPath, undefined, { log: (m) => log('chat pins: ' + m) })
  } catch (e) { wrapperPath = null; log('chat pins: installing the wrapper: ' + (e && e.message)) }
  if (!wrapperPath) wrapperPath = chatPins.installedWrapper(root())
  wrapperChecked = null
  wrapperChecking = null
  wrapperMisses = 0
  return syncPins()
}

async function syncPins() {
  let count = 0
  let pinned = false
  let recheck = false
  try {
    const folders = Object.entries(store.getPins(root())).map(([folder, name]) => ({ folder, name }))
    let live = liveForWrapper()
    if (live && !(wrapperChecked && wrapperChecked.path === wrapperPath)) {
      if (chatPins.liveOf(root()) !== live) live = null
      if (wrapperPath) recheck = true
    }
    count = chatPins.writeWrapperFile(root(), folders, (n) => loginsLib.wrapperLogin(root(), n), undefined, live)
    if (count > 0 && wrapperPath && fs.existsSync(wrapperPath) && !(wrapperChecked && wrapperChecked.path === wrapperPath)) recheck = true
    pinned = count - (live && chatPins.liveOf(root()) === live ? 1 : 0) > 0
  } catch (e) { log('pins: writing the wrapper\'s list: ' + (e && e.message)) }
  if (recheck) wrapperWorks().then(() => syncPins(), () => {}).catch((e) => log('pins: ' + (e && e.message)))
  return syncWrapper(count > 0, pinned)
}

function liveForWrapper() {
  const p = pocketsLib()
  if (!p) return null
  if (wrapperChecked && wrapperChecked.path === wrapperPath && !wrapperChecked.ok) return null
  let active = null
  try { active = profilesLib.activeProfile(root()) || null } catch { return null }
  if (!active) return null
  let mcp = null
  try { mcp = typeof p.liveMcpSignIns === 'function' ? p.liveMcpSignIns() : 0 } catch { mcp = null }
  if (mcp === null) { try { return chatPins.liveOf(root()) === active ? active : null } catch { return null } }
  liveMcpSay(mcp)
  return mcp > 0 ? null : active
}

let liveMcpSaid = null
function liveMcpSay(n) {
  const now = n > 0 ? 'mcp' : 'none'
  if (liveMcpSaid === now || (liveMcpSaid === null && now === 'none')) { liveMcpSaid = now; return }
  liveMcpSaid = now
  if (now === 'mcp') {
    log('pockets: new chats that aren\'t pinned run on the shared login, not in a login folder of their own: the active account\'s login holds ' +
      'sign-ins to ' + n + ' MCP server' + (n === 1 ? '' : 's') + ', which a chat\'s own folder wouldn\'t have. Pinning or unpinning such a chat reopens it.')
  } else log('pockets: the active account\'s login holds no MCP servers\' sign-ins now; new chats that aren\'t pinned get a login folder of their own again')
}

let wrapperChecked = null
let wrapperChecking = null
async function wrapperWorks() {
  if (!wrapperPath) return false
  if (wrapperChecked && wrapperChecked.path === wrapperPath) return wrapperChecked.ok
  if (wrapperChecking && wrapperChecking.path === wrapperPath) return wrapperChecking.p
  const p = wrapperPath
  const mine = { path: p, p: null }
  wrapperChecking = mine
  mine.p = (async () => {
    let r = null
    try { r = await healthLib.selfTest(p, { timeoutMs: 5000 }) } catch (e) { r = { ok: false, reason: (e && e.message) || 'error' } }
    if (r && r.ok && healthLib.tooOld(r.version)) r = { ok: false, reason: 'too old: ' + r.version }
    const ok = !!(r && r.ok)
    if (wrapperChecking !== mine) return ok
    wrapperChecked = { path: p, ok, reason: (r && r.reason) || null, at: Date.now() }
    if (!ok) log('pockets: chats that aren\'t pinned don\'t get a login folder of their own: the Switcher\'s wrapper didn\'t pass its self-test (' + ((r && r.reason) || 'no answer') + ')')
    return ok
  })()
  try { return await mine.p } finally { if (wrapperChecking === mine) wrapperChecking = null }
}

async function syncWrapper(any, pinned) {
  if (!wrapperPath) { syncTerminalPath(false); return false }
  const cfg = vscode.workspace.getConfiguration('claudeCode')
  const current = cfg.get('claudeProcessWrapper')
  const usable = wrapperUsable()
  const act = chatPins.wrapperAction(current, wrapperPath, any, usable)
  try {
    if (act === 'on') await cfg.update('claudeProcessWrapper', wrapperPath, vscode.ConfigurationTarget.Global)
    if (act === 'off') await cfg.update('claudeProcessWrapper', undefined, vscode.ConfigurationTarget.Global)
  } catch (e) { log('chat pins: wrapper setting: ' + (e && e.message)); return false }
  if (act === 'foreign' && any && pinned !== false && !foreignWrapperWarned) {
    foreignWrapperWarned = true
    notify('warn', 'Pins need Claude Code\'s "Claude Process Wrapper" setting, which is already set to ' +
      'another program, so pinned chats and folders run as the window\'s account. Clear that setting to use pins.')
  }
  if (!usable) {
    if (!wrapperGone) log('chat pins: the wrapper is ' + (fs.existsSync(wrapperPath) ? 'not usable (' + ((wrapperChecked && wrapperChecked.reason) || 'no reason given') + ')' : 'gone from ' + fsx.tildeIn(wrapperPath)) +
      (act === 'off' ? '; Claude Code\'s wrapper setting is taken away, so chats start without the Switcher until it is back' : ''))
    const news = !wrapperGone
    wrapperGone = true
    if (news) postState()
    syncTerminalPath(false)
    if (act === 'off' || (any && pinned !== false)) tellWrapperGone()
    return false
  }
  if (wrapperGone) { wrapperGone = false; wrapperGoneTold = false; log('chat pins: the wrapper is back'); postState() }
  syncTerminalPath(act === 'on' || (act === 'keep' && chatPins.samePath(current, wrapperPath)))
  return act !== 'foreign'
}

let terminalPathKey = null
let terminalBinMissAt = 0
function syncTerminalPath(ours) {
  const coll = extContext && extContext.environmentVariableCollection
  if (!coll) return
  let shim = null
  if (ours && wrapperPath && pocketsLib()) {
    try {
      let bin = null
      if (Date.now() - terminalBinMissAt > 10 * 60 * 1000) {
        try { bin = claude.resolveBin() } catch { bin = null }
        if (!bin) terminalBinMissAt = Date.now()
      }
      shim = terminalsLib.writeShim({ root: root(), wrapper: wrapperPath, claudeBin: bin, pinsFile: chatPins.wrapperFile(root()) })
    } catch (e) { log('terminals: writing the claude shortcut: ' + (e && e.message)) }
  }
  const key = shim ? shim.dir + '|' + chatPins.wrapperFile(root()) + '|' + JSON.stringify(shim.env || {}) : ''
  if (key === terminalPathKey) return
  terminalPathKey = key
  try {
    coll.clear()
    if (shim) {
      try { coll.description = 'Switcher for Claude Code: claude typed here runs through the Switcher, so it can move between your accounts.' } catch {  }
      const pathOpts = terminalsLib.pathOptions && terminalsLib.pathOptions(vscode.version, process.platform)
      if (pathOpts) coll.prepend('PATH', shim.dir + path.delimiter, pathOpts)
      else coll.prepend('PATH', shim.dir + path.delimiter)
      coll.replace(chatPins.ENV, chatPins.wrapperFile(root()))
      for (const [k, v] of Object.entries(shim.env || {})) coll.replace(k, v)
      log('terminals: claude typed in a new VS Code terminal runs through the Switcher (' + shim.file + ')')
    } else {
      terminalsLib.removeShim(root())
    }
  } catch (e) { log('terminals: ' + (e && e.message)) }
}

function daysPhrase(expiresAt) {
  if (typeof expiresAt !== 'number') return 'unknown'
  const ms = expiresAt - Date.now()
  if (ms <= 0) return 'ended'
  if (ms < DAY_MS) { const h = Math.max(1, Math.floor(ms / 3600000)); return h + (h === 1 ? ' hour' : ' hours') }
  const d = Math.floor(ms / DAY_MS)
  return d + (d === 1 ? ' day' : ' days')
}

function daysWords(expiresAt) {
  const when = new Date(expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  return expiresAt <= Date.now() ? 'ended on ' + when : daysPhrase(expiresAt) + ' left (until ' + when + ')'
}

const DAY_MS = 86400000

function mainEndOf(name) {
  return loginExpiryOf(name, null, name === profilesLib.activeProfile(root()))
}

function usesPinning(name) {
  if (pinningOf(name)) return true
  if (Object.values(store.getPins(root())).includes(name)) return true
  return chatPins.read(root()).some((p) => p.name === name)
}

function signinBin() {
  let b = null
  try { b = claude.resolveBin() } catch { b = null }
  if (b && (process.platform !== 'win32' || /\.exe$/i.test(b))) return b
  try { return claude.bundled(os.homedir(), claudeExtPath ? [claudeExtPath] : []).find((c) => fs.existsSync(c)) || null } catch { return null }
}
let claudeExtPath = null

let signinStart = (o) => signinLib.start(o)
const signinCodes = new Map()

function newSigninDir() {
  const dir = path.join(root(), 'accounts', '.signin-' + require('crypto').randomBytes(6).toString('hex'))
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

let signinDropRetryMs = [6000, 30000]
function dropSigninDir(dir, attempt) {
  if (!dir || !path.basename(dir).startsWith('.signin-')) return
  try { credstore.remove(dir) } catch (e) { log('sign-in folder: ' + (e && e.message)) }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) {
    const n = attempt || 0
    if (n < signinDropRetryMs.length) { setTimeout(() => dropSigninDir(dir, n + 1), signinDropRetryMs[n]).unref(); return }
    log('sign-in folder, left for the next start: ' + (e && e.message))
  }
}

function cleanupSigninDirs() {
  const base = path.join(root(), 'accounts')
  let names = []
  try { names = fs.readdirSync(base) } catch { return }
  for (const n of names) {
    if (!n.startsWith('.signin-')) continue
    const dir = path.join(base, n)
    if (!signinLib.isPending(dir)) dropSigninDir(dir)
  }
}

async function signIn(purpose, name) {
  warmUnlocks()
  const bin = signinBin()
  log('sign-in: starting (' + purpose + ')' + (bin ? '' : ', but the Claude Code program was not found'))
  if (!bin) {
    notify('warn', 'Claude Code\'s program wasn\'t found, so the sign-in can\'t start. Install or update the Claude Code extension, then try again.')
    return null
  }
  const label = name ? labelOf(name) : null
  const email = name ? (profilesLib.readMeta(root(), name) || {}).email || null : null
  let spec = {
    kind: 'signin', title: 'Finish signing in on the browser', url: '', email, stage: 'waiting', error: null,
    confirmLabel: purpose === 'relogin' ? 'Sign in' : 'Add account',
    message: purpose === 'pinning' ? 'Your browser opened the Claude sign-in page, to sign ' + label + ' in once more for pinning.'
      : purpose === 'relogin' ? 'Your browser opened the Claude sign-in page, to sign ' + label + ' in again.'
        : 'Your browser opened the Claude sign-in page. Sign in there and this finishes by itself.',
  }
  const q = openAsk(spec)
  let handle = null
  let over = false
  q.answer.then(() => { if (!over) { over = true; if (handle) handle.cancel() } })
  const dir = newSigninDir()
  try {
    for (;;) {
      let codeSent = false
      handle = signinStart({ bin, configDir: dir, email, log: (m) => log('sign-in: ' + m) })
      signinCodes.set(q.id, (code) => {
        codeSent = true
        spec = Object.assign({}, spec, { stage: 'checking', error: null })
        updateAsk(q.id, spec)
        handle.sendCode(code)
      })
      handle.url.then((u) => { if (u && !over) { spec = Object.assign({}, spec, { url: u }); updateAsk(q.id, spec) } }, () => {})
      if (over) handle.cancel()
      const r = await handle.done
      if (over) { dropSigninDir(dir); return null }
      if (r && r.ok) {
        over = true
        endAsk(q.id, undefined)
        withIdentity(dir, r.email)
        return { dir, email: r.email || null, accountUuid: r.accountUuid || null }
      }
      if (codeSent && r && r.reason === 'exited') {
        spec = Object.assign({}, spec, { stage: 'waiting', url: '',
          error: 'That code didn\'t work. Copy it again from the browser page and paste it here.' })
        updateAsk(q.id, spec)
        continue
      }
      over = true
      endAsk(q.id, undefined)
      dropSigninDir(dir)
      notify('warn', r && r.reason === 'timed out' ? 'The sign-in took too long and was stopped. Try again when you\'re ready.'
        : 'The sign-in stopped before it finished' + (r && r.detail ? ' (' + r.detail + ')' : '') + '. Try again.')
      return null
    }
  } catch (e) {
    over = true
    endAsk(q.id, undefined)
    dropSigninDir(dir)
    throw e
  } finally {
    signinCodes.delete(q.id)
  }
}

function withIdentity(dir, email) {
  const cfg = path.join(dir, '.claude.json')
  const j = fsx.readJsonLoose(cfg, null) || {}
  if (j.oauthAccount && typeof j.oauthAccount === 'object') return
  if (!email) return
  try { fsx.writeJsonAtomic(cfg, Object.assign({}, j, { oauthAccount: { emailAddress: email } }), { mode: 0o600 }) } catch (e) { log('sign-in identity: ' + (e && e.message)) }
}

function newAccountName(label, email) {
  const from = String(label || String(email || '').split('@')[0] || 'account')
  let base = from.toLowerCase().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 28)
    .replace(/\.settings$/, '-settings').replace(/[.-]+$/, '') || 'account'
  if (!store.safeName(base)) base = store.safeName(base + '-account') ? base + '-account' : 'account'
  const taken = (n) => profilesLib.exists(root(), n) || store.readRegistry(root()).accounts.some((a) => a.name === n)
  if (!taken(base)) return base
  for (let i = 2; i < 1000; i++) if (!taken(base + '-' + i)) return base + '-' + i
  return base + '-' + Date.now()
}

function labelFromEmail(email) {
  const s = String(email || '').split('@')[0].replace(/[._-]+/g, ' ').trim()
  return s ? (s[0].toUpperCase() + s.slice(1)).slice(0, 40) : 'Account'
}

async function signInNewAccount() {
  const look = await ui.account({ title: 'Add an account', prompt: 'How it looks in VS Code. You can change it any time.' })
  if (!look) return
  const s = await signIn('add', null)
  if (!s) return
  const who = signInWho(s)
  const known = profilesLib.findSameAccount(root(), who, null)
  if (known) return alreadySaved(known, s, {})
  let name
  try {
    name = newAccountName(look.label, s.email)
    profilesLib.importFromDir(root(), name, s.dir, { move: true, confirmedEmail: s.email })
  } catch (e) {
    notify('warn', 'The account couldn\'t be added: ' + (e && e.message))
    return
  } finally { dropSigninDir(s.dir) }
  editAccount(name, look.label || labelFromEmail(s.email), look.icon, look.color)
  log('added "' + name + '"')
  refreshAll()
  return addedNew(name)
}

async function addedNew(name) {
  passesNow([name])
  approveMovesSoon()
  const m = profilesLib.readMeta(root(), name) || {}
  const offer = !oneLoginOn() && prefOf('askSecondLogin')
  const v = await ui.ask({ kind: 'confirm', art: 'success', title: 'Your account has been successfully added',
    facts: [['Email', m.email || 'unknown'], ['Organisation', m.org || 'Personal account'], ['Plan', profilesLib.planName(m.plan) || 'unknown'],
      ['Days left', daysPhrase(mainEndOf(name))]],
    sections: offer ? [{ title: 'Add a second login?', text: 'Switcher supports pinning individual chats and folders to specific accounts but this feature requires another login.' }] : [],
    check: offer ? { label: 'Don\'t ask again', checked: false } : null,
    buttons: offer ? ['No thank you', 'Add account for pinning'] : ['Done'], cancel: false })
  if (offer && v && v.checked === true) await setPref('askSecondLogin', false)
  if (v && v.value === 'Add account for pinning') return addPinning(name)
}

async function alreadySaved(name, s, o) {
  const prevEnd = mainEndOf(name)
  const prevOk = typeof prevEnd === 'number' && prevEnd > Date.now()
  let r
  try {
    await clearHeldFirst(name)
    r = await loginsLib.adoptNewLogin(root(), name, s.dir, { mode: 'main-keep-old-for-pinning', confirmedEmail: s.email })
  } finally { dropSigninDir(s.dir) }
  if (!r || !r.ok) { notify('warn', 'The new login for ' + labelOf(name) + ' couldn\'t be kept (' + ((r && r.reason) || 'unknown') + '). Try again.'); return }
  const fresh = r.main && r.main.expiresAt
  let title
  let message
  let warning = null
  const moved = r.kept === 'old-main'
  if (moved) {
    title = 'Account added for pinning!'
    message = 'This account was already logged in so we\'ve renewed your account validity from ' + daysPhrase(prevEnd) + ' to ~' +
      daysPhrase(fresh) + ', and your previous login is now available for pinning chats (valid for ~' + daysPhrase(prevEnd) + ').'
    if (prevEnd - Date.now() < 3 * DAY_MS) {
      warning = 'Heads-up: that previous login ends in ' + daysPhrase(prevEnd) + ', so pinned chats will need a new pinning login soon. We\'ll remind you before then.'
    }
  } else if (prevOk) {
    title = 'Account renewed'
    message = 'This account was already logged in so we\'ve renewed your account validity from ' + daysPhrase(prevEnd) + ' to ~' +
      daysPhrase(fresh) + '. Its pinning login already lasts longer than the previous login, so it stays as it is (valid for ~' +
      daysPhrase(r.pinning && r.pinning.expiresAt) + ').'
  } else {
    title = 'Account signed in again'
    message = 'This account was already saved, but its login had ended. It\'s signed in again now, valid for ~' + daysPhrase(fresh) + '.'
  }
  afterLoginChange([name])
  const pinOk = pinningWorks(name)
  const v = await ui.ask({ kind: 'confirm', art: moved ? 'pin' : 'success', title, message: (o.intro ? o.intro + ' ' : '') + message, warning,
    buttons: ['Add another account', pinOk || oneLoginOn() ? 'Done' : 'Add account for pinning'], cancel: false })
  if (!v) return
  if (v.value === 'Add another account') return addAccount()
  if (v.value === 'Add account for pinning') return addPinning(name)
}

function oneLoginOn() { return !!pocketsLib() }

const ONE_LOGIN_LOCK = 'one-login-round'
const ONE_LOGIN_FIRST_MS = 60 * 1000
const ONE_LOGIN_EVERY_MS = 10 * 60 * 1000

async function oneLoginTick() {
  if (!pocketsLib()) return
  const release = locksLib.tryAcquire(root(), ONE_LOGIN_LOCK, 5 * 60 * 1000)
  if (!release) return
  let done = []
  try {
    done = await oneloginLib.round(root(), { afterMark: () => syncPins(), ready: (name) => passReady(name) })
  } catch (e) { log('one login: ' + (e && e.message)); return } finally { release() }
  let changed = false
  for (const r of done) {
    if (!r.ok) {
      if (r.reason !== 'in-use' && r.reason !== 'locked' && r.reason !== 'busy' && r.reason !== 'no-pass') log('one login: "' + r.name + '" ' + r.action + ': ' + r.reason + (r.detail ? ' (' + r.detail + ')' : ''))
      continue
    }
    changed = true
    const label = labelOf(r.name)
    const line = r.action === 'to-main'
      ? label + '’s pinning login is its main login again, so you can switch to it. A sealed copy is in the archive.'
      : r.action === 'retire'
        ? label + '’s second login was sealed in the archive and taken out of use. Pinned chats use its one login now.'
        : null
    log('one login: "' + r.name + '" ' + r.action + (r.archived ? ', sealed in ' + r.archived : ''))
    if (line) logAct({ kind: 'onelogin', line, accountLabel: label }, { key: 'onelogin:' + r.name + ':' + r.action + ':' + (r.archived || '') })
  }
  if (changed) { syncPins().catch(() => {}); postState() }
}

async function restoreArchivedFlow() {
  for (;;) {
    let list = []
    try { list = oneloginLib.archived(root()) } catch (e) { notify('warn', 'The archive could not be read: ' + (e && e.message)); return }
    if (!list.length) { notify('info', 'The archive holds no pinning logins.'); return }
    const why = {
      ended: 'ended',
      'no-account': 'no saved account of that name',
      'has-pinning': 'it has a pinning login now',
      'is-main': 'it is the account’s main login now',
    }
    const when = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) }
    const items = list.map((x) => ({
      label: (x.restorable ? '$(pin) ' : '') + labelOf(x.name) + (x.email ? ' · ' + x.email : ''),
      description: ['taken ' + when(x.takenAt), x.ended ? 'ended' : x.expiresAt ? daysPhrase(x.expiresAt) + ' left' : null,
        x.restorable ? null : x.why === 'ended' ? null : 'can’t be put back: ' + (why[x.why] || x.why)].filter(Boolean).join('  ·  '),
      name: x.name, x,
    }))
    const pick = await ui.pick(items, { placeHolder: 'Put back which pinning login?' })
    if (!pick) return
    if (!pick.x.restorable) { notify('info', 'That login can’t be put back: ' + (why[pick.x.why] || pick.x.why) + '.'); continue }
    const [r] = await oneloginLib.restore(root(), [pick.x.id])
    if (r && r.ok) {
      log('one login: restored the pinning login of "' + pick.x.name + '" from ' + pick.x.id)
      notify('info', labelOf(pick.x.name) + '’s pinning login is back.')
      syncPins().catch(() => {}); postState()
    } else notify('warn', 'It could not be put back: ' + ((r && (why[r.reason] || r.reason)) || 'unknown') + '.')
    if (!oneloginLib.archived(root()).some((x) => x.restorable)) return
  }
}

async function addPinning(nameArg, opts) {
  const o = opts || {}
  let name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg) ? nameArg : null
  if (!name) {
    const pk = await ui.pick(accountItems(null), { title: 'Add account for pinning', placeHolder: 'A second login for which account?' })
    if (!pk) return false
    name = pk.name
  }
  const s = await signIn('pinning', name)
  if (!s) return false
  const who = signInWho(s)
  const mine = profilesLib.savedWho(root(), name)
  if (!mine || profilesLib.sameAccount(mine, who)) {
    const mainEnd = mainEndOf(name)
    let r
    try {
      await clearHeldFirst(name)
      r = await loginsLib.adoptNewLogin(root(), name, s.dir, { mode: 'pinning', confirmedEmail: s.email })
    } catch (e) {
      dropSigninDir(s.dir)
      throw e
    }
    dropSigninDir(s.dir)
    if (!r || !r.ok) { notify('warn', 'The pinning login couldn\'t be kept (' + ((r && r.reason) || 'unknown') + '). Try again.'); return false }
    const fresh = r.pinning && r.pinning.expiresAt
    const outlasts = typeof mainEnd === 'number' && mainEnd > Date.now() && fresh > mainEnd
    afterLoginChange()
    const v = await ui.ask({ kind: 'confirm', art: 'pin', title: 'Account added for pinning!',
      message: 'Congratulations! ' + labelOf(name) + ' can now pin chats and folders. They run on a login of their own, so they never sign out your other chats.',
      check: outlasts ? { label: 'Use this login to keep main login active?', checked: true,
        help: 'Your main login ends in ' + daysPhrase(mainEnd) + '. Ticking this makes the new login your main one (' + daysPhrase(fresh) +
          ') and uses the current main login for pinning until it ends. Nothing else changes.' } : null,
      buttons: o.midFlow ? ['Continue'] : ['Add another account', 'Done'], cancel: false })
    if (outlasts && (v ? v.checked !== false : true)) {
      const x = await loginsLib.exchange(root(), name, { active: name === profilesLib.activeProfile(root()) })
      if (!x.ok) log('pinning: keeping main active: exchange said ' + x.reason + (x.detail ? ' (' + x.detail + ')' : ''))
      afterLoginChange()
    }
    if (!o.midFlow && v && v.value === 'Add another account') addAccount().catch((e) => log('add: ' + (e && e.message)))
    return true
  }
  const other = profilesLib.findSameAccount(root(), who, null)
  if (other) {
    await alreadySaved(other, s, { intro: 'You signed in as ' + (s.email || 'another account') + ', which is ' + labelOf(other) + ', not ' +
      labelOf(name) + ', so this login went to ' + labelOf(other) + '.' })
    return false
  }
  let b
  try {
    b = newAccountName(null, s.email)
    profilesLib.importFromDir(root(), b, s.dir, { move: true, confirmedEmail: s.email })
  } finally { dropSigninDir(s.dir) }
  editAccount(b, labelFromEmail(s.email))
  refreshAll()
  const v = await ui.ask({ kind: 'confirm', art: 'success', title: 'A second account was added',
    message: 'You signed in as ' + s.email + ', which isn\'t ' + labelOf(name) + ' (' + (mine.email || 'its email') + '), so it\'s been added as an account of its own. ' +
      'To add a pinning login for ' + labelOf(name) + ', sign in as ' + (mine.email || 'that account') + ' instead; a private browser window helps.',
    field: { label: 'Name', value: labelOf(b) }, buttons: ['Done', 'Add account for pinning'], cancel: false })
  if (v && typeof v.text === 'string' && v.text.trim()) editAccount(b, v.text.trim().slice(0, 40))
  if (v && v.value === 'Add account for pinning') addPinning(b).catch((e) => log('pinning: ' + (e && e.message)))
  return false
}

async function ensurePinning(name) {
  if (!profilesLib.exists(root(), name)) return false
  if (pinningWorks(name) || passReadyNow(name)) return true
  if (canMoveMain(name)) {
    const label = labelOf(name)
    const v = await ui.ask({ kind: 'confirm', art: 'pin', title: label + ' needs a pinning login',
      message: 'Pinned chats and folders run on a login of their own. Use ' + label + '\'s login for pinning (then ' + label +
        ' can\'t be the active account until you sign it in again), or add a second login for pinning with one more sign-in.',
      buttons: ['Use this login for pinning', 'Add account for pinning'] })
    if (!v || !v.value) return false
    if (v.value === 'Use this login for pinning') return mainToPinningFlow(name, { midFlow: true, confirmed: true })
  }
  return addPinning(name, { midFlow: true })
}

let moveVerifyMs
const movingMain = new Set()

function switchableAccounts(except) {
  return inOrder(profilesLib.list(root()).filter((p) => p.name !== except && !p.needsLogin && p.pinningOnly !== true &&
    !(typeof p.loginExpiresAt === 'number' && p.loginExpiresAt <= Date.now())))
}

function canMoveMain(name) {
  const m = profilesLib.readMeta(root(), name) || {}
  if (m.needsLogin || m.pinningOnly === true) return false
  const end = mainEndOf(name)
  if (typeof end === 'number' && end <= Date.now() + 3600e3) return false
  return name !== profilesLib.activeProfile(root()) || switchableAccounts(name).length > 0
}

function moveRefusal(r) {
  switch (r && r.reason) {
    case 'in-use': return 'it is still the login Claude Code uses now (a chat wrote it back). Try again in a minute.'
    case 'held': return 'its pinning login holds a login of another account.'
    case 'ended': return 'it has ended or ends within the hour. Sign it in again first.'
    case 'locked': return 'a renewal or a switch in another window was busy. Try again in a minute.'
    case 'active': return 'it is the active account.'
    case 'conflict': return 'it changed while it was moving. Try again.'
    case 'no-main': return 'there is no saved login to move. Sign it in again first.'
    case 'busy': return 'a session start or a renewal of it hasn\'t finished saving yet. Try again in a minute.'
    default: return String((r && r.detail) || 'something went wrong').replace(/\.?$/, '.') + ' It is checked again the next time VS Code starts.'
  }
}

async function mainToPinningFlow(nameArg, opts) {
  const o = opts || {}
  const name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg) ? nameArg : null
  if (!name || movingMain.has(name)) return false
  if (pinningWorks(name) || (o.midFlow && passReadyNow(name))) return true
  const label = labelOf(name)
  const meta = profilesLib.readMeta(root(), name) || {}
  if (meta.needsLogin) {
    notify('warn', label + '\'s login has ended, so it can\'t be used for pinning. Sign it in again first.', 'Sign in again')
      .then((c) => { if (c) relogin(name) }, () => {})
    return false
  }
  let to = null
  if (name === profilesLib.activeProfile(root())) {
    const others = switchableAccounts(name)
    if (!others.length) {
      const v = await ui.ask({ kind: 'confirm', art: 'warn', title: label + ' is the active account',
        message: label + ' is the account Claude Code uses now, and there is no other account to switch to, so its login can\'t move to pinning. ' +
          'Add a second login for pinning instead, with one more sign-in.',
        buttons: ['Add account for pinning'] })
      if (v && v.value === 'Add account for pinning') return addPinning(name, { midFlow: !!o.midFlow })
      return false
    }
    const rows = snapshotRows().filter((r) => others.some((p) => p.name === r.name))
    const best = rows.length ? trackerLib.mostRoom(rows) : null
    to = best ? best.name : others[0].name
  }
  if (!o.confirmed || to) {
    const v = await ui.ask({ kind: 'confirm', art: 'pin', title: 'Use this login for pinning?',
      message: label + '\'s login moves to pinning: chats and folders can be pinned to it without a second sign-in. ' +
        label + ' can\'t be the active account until you sign it in again.' +
        (to ? ' It is the active account now, so chats that aren\'t pinned switch to ' + labelOf(to) + ' first.' : ''),
      buttons: ['Use for pinning'] })
    if (!v || v.value !== 'Use for pinning') return false
  }
  if (to && !(await confirmOrgSwitch(to))) return false
  movingMain.add(name)
  try {
    if (to) {
      await switchTo(to, { quiet: true, by: 'command' })
      if (profilesLib.activeProfile(root()) !== to) {
        notify('warn', label + '\'s login wasn\'t moved: the switch to ' + labelOf(to) + ' didn\'t finish.')
        return false
      }
      await new Promise((res) => setTimeout(res, moveVerifyMs === undefined ? loginsLib.VERIFY_DELAY_MS : moveVerifyMs))
    }
    let r
    try {
      r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Moving ' + label + '\'s login to pinning...' },
        () => loginsLib.mainToPinning(root(), name, { active: name === profilesLib.activeProfile(root()), verifyDelayMs: moveVerifyMs }))
    } catch (e) { r = { ok: false, reason: 'error', detail: e && e.message } }
    afterLoginChange()
    if (!r || !r.ok) {
      if (r && (r.reason === 'has-pinning' || r.reason === 'pinning-only')) return pinningReady(name)
      log('main to pinning for "' + name + '": ' + ((r && r.reason) || 'unknown') + (r && r.detail ? ' (' + r.detail + ')' : ''))
      notify('warn', label + '\'s login wasn\'t moved: ' + moveRefusal(r))
      return false
    }
    log('main login of "' + name + '" moved to pinning')
    if (!o.midFlow) {
      notify('info', label + ' is now used for pinning only. Chats and folders pinned to it run on its login for about ' +
        daysPhrase(r.pinning && r.pinning.expiresAt) + '. Sign it in again to switch to it.')
    }
    return true
  } finally { movingMain.delete(name) }
}

async function relogin(nameArg, which) {
  const name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg)
    ? nameArg : await pickSaved('Sign in again to which account?')
  if (!name) return
  if (which === 'pinning') return addPinning(name)
  const s = await signIn('relogin', name)
  if (!s) return
  const mine = profilesLib.savedWho(root(), name)
  const who = signInWho(s)
  if (mine && !profilesLib.sameAccount(mine, who)) {
    const known = profilesLib.findSameAccount(root(), who, null)
    const v = await ui.ask({ kind: 'confirm', art: 'warn', title: 'That\'s a different account',
      message: 'You signed in as ' + (s.email || 'another account') + ', not ' + (mine.email || labelOf(name)) + ' (' + labelOf(name) + '), so ' +
        labelOf(name) + ' wasn\'t changed. Your browser probably reused an account it was already signed in to; a private window helps.',
      buttons: [known ? null : 'Add it as its own account', 'Try again'].filter(Boolean) })
    if (v && v.value === 'Add it as its own account') {
      let b
      try {
        b = newAccountName(null, s.email)
        profilesLib.importFromDir(root(), b, s.dir, { move: true, confirmedEmail: s.email })
      } catch (e) {
        notify('warn', 'The account couldn\'t be added: ' + (e && e.message))
        return
      } finally { dropSigninDir(s.dir) }
      editAccount(b, labelFromEmail(s.email))
      refreshAll()
      return addedNew(b)
    }
    dropSigninDir(s.dir)
    if (v && v.value === 'Try again') return relogin(name)
    return
  }
  let r
  let prevEnd
  try {
    ({ r, prevEnd } = await adoptSignedIn(name, s.dir, s.email))
  } finally { dropSigninDir(s.dir) }
  if (!r || !r.ok) { notify('warn', labelOf(name) + ' couldn\'t be signed in again (' + ((r && r.reason) || 'unknown') + '). Try again.'); return }
  const moved = r.kept === 'old-main'
  notify('info', labelOf(name) + ' is signed in again. Its main login is good for about ' + daysPhrase(r.main && r.main.expiresAt) + ' now.' +
    (moved ? ' Its previous login now keeps its pinned chats and folders going for about ' + daysPhrase(prevEnd) + '.' : ''))
}

async function adoptSignedIn(name, dir, email) {
  const prevEnd = mainEndOf(name)
  const pin = pinningOf(name)
  const keepOld = usesPinning(name) && typeof prevEnd === 'number' && prevEnd > Date.now() && (!pin || pin.expiresAt <= Date.now() || prevEnd > pin.expiresAt)
  if (keepOld) await clearHeldFirst(name)
  const r = await loginsLib.adoptNewLogin(root(), name, dir, { mode: keepOld ? 'main-keep-old-for-pinning' : 'main-only', confirmedEmail: email })
  if (r && r.ok) afterLoginChange([name])
  return { r, prevEnd }
}

function afterLoginChange(names) {
  passesNow(names)
  approveMovesSoon()
  repin()
  scheduleLoginWatch()
}

function passesNow(names) {
  if (!pocketsLib()) return Promise.resolve()
  let all = []
  try { all = accountNames() } catch {  }
  const missing = all.filter((n) => !fs.existsSync(path.join(root(), 'pinning', '.passes', n + '.json')))
  return refillPockets([...(Array.isArray(names) ? names : []), ...missing].filter((n) => profilesLib.exists(root(), n)))
}

let approveMovesModule
function approveMovesLib() {
  if (approveMovesModule === undefined) { try { approveMovesModule = require('./lib/approvemoves') } catch { approveMovesModule = null } }
  return approveMovesModule
}
const APPROVE_MOVES_LOCK = 'approve-moves'
let approveMovesTimer = null

function approveIds() {
  const am = approveMovesLib()
  const out = new Map()
  if (am) for (const n of accountNames()) { const id = am.idOf(root(), n); if (id) out.set(n, id) }
  return out
}

function approveMovesSoon() {
  if (approveMovesTimer) return
  approveMovesTimer = setTimeout(() => { approveMovesTimer = null; approveMovesSync().catch((e) => log('approved moves: ' + (e && e.message))) }, 1000)
}

async function approveMovesSync() {
  const am = approveMovesLib()
  if (!am) return null
  let release = null
  try { release = locksLib.tryAcquire(root(), APPROVE_MOVES_LOCK, 60 * 1000) } catch (e) { log('approved moves: ' + (e && e.message)) }
  if (!release) { approveMovesSoon(); return null }
  try {
    const r = await am.sync(root(), { on: prefOf('approveMoves'), ids: [...approveIds().values()], log })
    if (r.written) log('approved moves: ' + r.added.length + ' pair(s) added, ' + r.removed.length + ' taken away')
    return r
  } finally { release() }
}

const MOVES_AT_START_MS = 6000

const MOVES_TOLD_KEY = 'claudeswitcher.unapprovedMovesTold'

function tellUnapprovedMoves(froms, to) {
  const am = approveMovesLib()
  if (!am || prefOf('approveMoves')) return
  const ids = approveIds()
  const told = extContext && extContext.globalState ? extContext.globalState.get(MOVES_TOLD_KEY) || [] : []
  const fresh = []
  for (const from of new Set((froms || []).filter((f) => f && f !== to))) {
    const k = am.pairKey(ids.get(from), ids.get(to))
    if (!k || told.includes(k) || fresh.includes(k) || am.approvedNow().has(k)) continue
    fresh.push(k)
  }
  if (!fresh.length) return
  if (extContext && extContext.globalState) extContext.globalState.update(MOVES_TOLD_KEY, [...told, ...fresh].slice(-200))
  log('approved moves: told that Claude Code may stop a chat moved to "' + to + '"')
  notify('info', 'A chat moved to "' + labelOf(to) + '". Claude Code may stop it there ("Nothing was sent" in the VS Code panel). ' +
    'Allow without asking lets chats move between your accounts.', 'Allow without asking').then((c) => {
    if (c === 'Allow without asking') return setPref('approveMoves', true).then(() => approveMovesSoon())
  }, () => {})
}

const POCKETS_FRESH_LOCK = 'pockets-fresh'
const POCKETS_FRESH_MS = 60 * 1000
const POCKETS_FRESH_STALE_MS = 2 * 60 * 1000
let pocketsFreshRelease = null
let pocketsFreshBusy = false

async function refillPockets(names) {
  const p = pocketsLib()
  if (!p || typeof p.refill !== 'function') return
  for (const name of [...new Set((names || []).filter(Boolean))]) {
    try {
      const r = await p.refill(root(), name, { log: (m) => log('pockets: ' + m) })
      if (r && r.fullLogin && r.fullLogin.length) pocketSignInsSoon()
    } catch (e) { log('pockets: refilling "' + name + '": ' + (e && e.message)) }
  }
}

async function followLiveNow(why, sync) {
  const p = pocketsLib()
  if (!p || typeof p.followLive !== 'function') return null
  if (sync) await syncPins().catch((e) => log('pins: ' + (e && e.message)))
  await settlePinnedPockets()
  let r = null
  try { r = await p.followLive(root(), { log: (m) => log('pockets: ' + m), skip: pinnedPocketIds() }) } catch (e) { log('pockets: following the live account: ' + (e && e.message)); return null }
  logFollow(r, why)
  syncTerminalChats(why ? 'account switch' : 'following the live account')
  if (r && r.fullLogin && r.fullLogin.length) pocketSignInsSoon()
  return r
}

let followLogged = ''
function logFollow(r, why) {
  if (!r || !r.active) return
  const chats = (n) => n + (n === 1 ? ' login folder of a chat that isn\'t pinned' : ' login folders of chats that aren\'t pinned')
  const lines = []
  if (r.moved && r.moved.length) lines.push(chats(r.moved.length) + ' moved to "' + r.active + '"' + (why ? ' after ' + why : '') + ', without restarting')
  if (r.failed && r.failed.length) lines.push(chats(r.failed.length) + ' couldn\'t be moved to "' + r.active + '" just now; tried again in the next round')
  if (r.notReady && r.notReady.length) lines.push(chats(r.notReady.length) + ' stay on the account before until "' + r.active + '" has a pass lasting 15 minutes')
  if (r.busy) lines.push('moving the chats that aren\'t pinned waits for "' + r.active + '" (busy in another window); tried again in the next round')
  if (r.fullLogin && r.fullLogin.length) lines.push(chats(r.fullLogin.length) + ' had been signed in from inside the chat; that login was copied out to be saved, and the chat runs on "' + r.active + '"')
  const text = lines.join('; ')
  if (!text || (!(r.moved && r.moved.length) && text === followLogged)) return
  followLogged = text
  log('pockets: ' + text)
}

function liveLineDue() {
  const live = liveForWrapper()
  try {
    const has = chatPins.liveOf(root())
    if (!live) return !!has
    return has !== live && passReady(live)
  } catch { return false }
}

const POCKET_SIGNINS_LOCK = 'pocket-signins'
const POCKET_SIGNIN_LOOK_MS = 3 * 60 * 1000
let pocketSignInsBusy = false
let pocketSignInsTimer = null
const pocketSignInsLogged = new Map()

function pocketSignInsSoon() {
  if (pocketSignInsTimer) return
  pocketSignInsTimer = setTimeout(() => { pocketSignInsTimer = null; pocketSignInsNow().catch(() => {}) }, 200)
}

async function pocketSignInsNow(ids, later) {
  const p = pocketsLib()
  if (!p || typeof p.rescueAll !== 'function' || typeof p.signIns !== 'function' || pocketSignInsBusy) return null
  let release = null
  try { release = locksLib.tryAcquire(root(), POCKET_SIGNINS_LOCK, 2 * 60 * 1000) } catch (e) { log('pockets: ' + (e && e.message)) }
  if (!release) { if (pocketSignInsAgain) pocketSignInsRetry(); return null }
  pocketSignInsBusy = true
  try {
    const r = await p.rescueAll(root(), { ids, log: (m) => log('pockets: ' + m) })
    const toTake = (x) => !(x.note && (x.note.told || (x.note.asked && !x.note.confirmed && !askAgainHere(x.key, x.note))))
    if (later) { if ((r && r.rescued && r.rescued.length) || p.signIns(root()).some(toTake)) pocketSignInsSoon(); return r }
    pocketSignInsAgain = false
    for (const s of p.signIns(root())) {
      try { await takePocketSignIn(p, s) } catch (e) { pocketSignInLog(s.key, 'taking it: ' + (e && e.message)) }
    }
    return r
  } catch (e) {
    log('pockets: sign-ins inside chats: ' + (e && e.message))
    return null
  } finally {
    pocketSignInsBusy = false
    release()
    if (pocketSignInsAgain) pocketSignInsRetry()
  }
}

let pocketSignInsAgain = false
function pocketSignInsRetry() { setTimeout(() => pocketSignInsSoon(), 1000) }

function pocketSignInLog(key, text) {
  if (pocketSignInsLogged.get(key) === text) return
  pocketSignInsLogged.set(key, text)
  log('pockets: the sign-in inside a chat kept as ' + key + ': ' + text)
}

function pocketChatWhere(note) {
  const p = pocketsLib()
  let st
  try { st = note && p && typeof p.recordState === 'function' ? p.recordState(root(), note.pocket) : undefined } catch { st = undefined }
  if (!st) return ''
  if (st.follow) {
    const live = profilesLib.activeProfile(root())
    return live ? ' That chat isn\'t pinned, so it runs on ' + labelOf(live) + ', the active account.' : ''
  }
  return st.account ? ' That chat stays on ' + labelOf(st.account) + ', the account it is pinned to.' : ''
}

const pocketSignInsAsking = new Set()
function askPocketSignIn(p, s, email, name) {
  if (pocketSignInsAsking.has(s.key)) return
  pocketSignInsAsking.add(s.key)
  pocketSignInsAskedHere.add(s.key)
  const again = s.note && s.note.asked === true
  const askedAs = name || ''
  p.markSignIn(root(), s.key, { asked: true, askedAs, confirmed: false, askedAt: Date.now(), askedBy: process.pid, answer: null })
  pocketSignInLog(s.key, 'who signed in was read from ~/.claude.json, not from a saved login: asked ' + (again ? 'again' : 'before saving it'))
  const shown = email || 'an account the Switcher can\'t name'
  const text = name
    ? 'A chat was signed in from inside it as ' + shown + '. Save it as ' + labelOf(name) + '\'s new login?'
    : 'A chat was signed in from inside it as ' + shown + ', an account not saved here. Save it as a new account?'
  notify('info', text, 'Save', 'Not now', ...(again ? ['Remove'] : [])).then(async (c) => {
    pocketSignInsAsking.delete(s.key)
    if (c === 'Remove') {
      const sure = await notify('warn', 'Remove the sign-in as ' + shown + ' made inside a chat? Its login is deleted from this PC. The chat keeps running.', { modal: true }, 'Remove')
      if (sure === 'Remove') {
        p.dropSignIn(root(), s.key)
        pocketSignInLog(s.key, 'removed, as the person chose')
        return
      }
    }
    if (c !== 'Save') {
      p.markSignIn(root(), s.key, { answer: c ? 'not-now' : 'none' })
      pocketSignInLog(s.key, 'not saved (' + (c ? 'Not now' : 'no answer') + '); the login is kept there, not used, and asked about again in the next window that starts')
      return
    }
    p.markSignIn(root(), s.key, { confirmed: true })
    pocketSignInsAgain = true
    pocketSignInsSoon()
  }, () => { pocketSignInsAsking.delete(s.key) })
}

let windowStartedAt = Date.now()
const pocketSignInsAskedHere = new Set()

function askAgainHere(key, note) {
  if (!note || note.asked !== true || note.confirmed === true || pocketSignInsAskedHere.has(key)) return false
  if (typeof note.askedAt === 'number' && note.askedAt >= windowStartedAt) return false
  const by = Number(note.askedBy)
  if (!note.answer && Number.isInteger(by) && by > 0 && by !== process.pid && fsx.pidAlive(by)) return false
  return true
}

function pocketSignInsAtStart() {
  windowStartedAt = Date.now()
  pocketSignInsAskedHere.clear()
  const p = pocketsLib()
  if (!p || typeof p.signIns !== 'function') return
  try { if (p.signIns(root()).some((x) => askAgainHere(x.key, x.note))) pocketSignInsSoon() } catch (e) { log('pockets: ' + (e && e.message)) }
}

async function takePocketSignIn(p, s) {
  const note = s.note || {}
  let oa = s.oauthAccount
  let owner = typeof note.owner === 'string' ? note.owner : null
  if (!oa && note.told) return
  if (!oa && typeof p.identifySignIn === 'function') {
    const got = p.identifySignIn(root(), s.key)
    if (got) { oa = got.oauthAccount; owner = got.owner || null }
  }
  if (!oa) {
    if (Date.now() - (typeof note.changedAt === 'number' ? note.changedAt : note.at || 0) < POCKET_SIGNIN_LOOK_MS) return
    p.markSignIn(root(), s.key, { told: true })
    pocketSignInLog(s.key, 'who signed in couldn\'t be told; the login is kept there, not used')
    notify('warn', 'A chat was signed in from inside the chat, but the Switcher couldn\'t tell which account it was. ' +
      'That login is kept safe and isn\'t used. To use that account here, add it with Add Account.', 'Add Account')
      .then((c) => { if (c === 'Add Account') addAccount() }, () => {})
    return
  }
  const who = { accountUuid: oa.accountUuid || null, email: oa.emailAddress || null, orgUuid: oa.organizationUuid || null }
  if (owner && !profilesLib.exists(root(), owner)) owner = null
  const name = owner || profilesLib.findSameAccount(root(), who, null)
  const account = note.account
  if (!owner && !(note.confirmed === true && note.askedAs === (name || ''))) {
    if (!(note.asked === true && note.askedAs === (name || '')) || askAgainHere(s.key, note)) askPocketSignIn(p, s, who.email, name)
    return
  }
  if (name) {
    if (note.how === 'owner' && typeof p.signInHeld === 'function' && p.signInHeld(root(), s.key, name)) {
      p.dropSignIn(root(), s.key)
      pocketSignInLog(s.key, 'the login "' + name + '" holds already; dropped')
    } else {
      const { r } = await adoptSignedIn(name, s.dir, who.email)
      if (r && !r.ok && r.reason === 'no-login') { p.dropSignIn(root(), s.key); return }
      if (!r || !r.ok) { pocketSignInLog(s.key, 'saving it as "' + name + '"\'s new login: ' + ((r && r.reason) || 'unknown') + '; tried again in the next round'); return }
      p.dropSignIn(root(), s.key)
      log('pockets: "' + name + '" was signed in again from inside a chat; its new login is saved')
      notify('info', labelOf(name) + ' was signed in again from inside a chat. Its new login is saved.' + pocketChatWhere(note))
    }
  } else {
    let added
    try {
      added = newAccountName(null, who.email)
      profilesLib.importFromDir(root(), added, s.dir, { move: true, confirmedEmail: who.email })
    } catch (e) { pocketSignInLog(s.key, 'adding it as an account: ' + (e && e.message) + '; tried again in the next round'); return }
    p.dropSignIn(root(), s.key)
    editAccount(added, labelFromEmail(who.email))
    log('pockets: a chat was signed in from inside the chat as an account not saved yet; added as "' + added + '"')
    afterLoginChange([added])
    refreshAll()
    notify('info', 'A chat was signed in from inside the chat as ' + (who.email || 'an account not saved here') + '. It\'s added as ' + labelOf(added) + '.' + pocketChatWhere(note))
  }
  await refillPockets([account])
  await followLiveNow(null, false)
}

const tooLongTold = new Set()
function tellTooLong(name) {
  if (tooLongTold.has(name)) return
  tooLongTold.add(name)
  log('pockets: the login of "' + name + '" is too large for the macOS Keychain to take from the Switcher; it is left to Claude Code to renew')
  notify('warn', 'The login of "' + name + '" is too large for the Keychain on this Mac to take from the Switcher (it carries sign-ins to MCP servers). ' +
    'The Switcher leaves renewing it to Claude Code. Signing out of MCP servers you no longer use (/mcp in Claude Code) makes it smaller.')
}

function holdsLock(key) {
  const j = fsx.readJsonLoose(locksLib.lockPath(root(), key), null)
  return !!j && j.pid === process.pid
}

function warmUnlocks() {
  try { require('./lib/dpapi').warm() } catch {  }
}

async function warmRecordFacts() {
  try {
    if (!profilesLib.factsStale(root())) return
    await require('./lib/dpapi').ready()
    profilesLib.refreshFacts(root())
  } catch {  }
}

async function pocketsFreshTick() {
  const p = pocketsLib()
  if (!p || typeof p.keepFresh !== 'function' || pocketsFreshBusy) return null
  if (pocketsFreshRelease && !holdsLock(POCKETS_FRESH_LOCK)) { pocketsFreshRelease(); pocketsFreshRelease = null }
  if (!pocketsFreshRelease) {
    const older = sharedJobOlder(POCKETS_FRESH_LOCK)
    try {
      pocketsFreshRelease = older
        ? locksLib.takeOverIf(root(), POCKETS_FRESH_LOCK, POCKETS_FRESH_STALE_MS, (h) => sharedJobOlderOf(h) !== null, sharedJobExtra())
        : locksLib.tryAcquire(root(), POCKETS_FRESH_LOCK, POCKETS_FRESH_STALE_MS, sharedJobExtra())
    } catch (e) { log('pockets: ' + (e && e.message)) }
    if (older && pocketsFreshRelease) log('pockets: the window on build ' + older + ' kept passes fresh; this window (' + version + ') takes it over')
    if (!pocketsFreshRelease) { sharedJobNewer(POCKETS_FRESH_LOCK); return null }
    sharedJobMark(POCKETS_FRESH_LOCK)
  }
  pocketsFreshBusy = true
  try {
    await warmRecordFacts()
    await pocketSignInsNow(undefined, true)
    await settlePinnedPockets()
    const rows = await p.keepFresh(root(), { log: (m) => log('pockets: ' + m), skip: pinnedPocketIds() })
    if ((Array.isArray(rows) && rows.some((r) => r && r.fullLogin && r.fullLogin.length)) || (rows && rows.follow && rows.follow.fullLogin && rows.follow.fullLogin.length)) pocketSignInsSoon()
    for (const r of Array.isArray(rows) ? rows : []) if (r && r.skipped === 'too-long') tellTooLong(r.account)
    logFollow(rows && rows.follow, null)
    if (Array.isArray(rows) && (rows.some((r) => r && r.passLine === 'fixed') || liveLineDue())) await syncPins().catch(() => {})
    return rows
  } catch (e) {
    log('pockets: keeping passes fresh: ' + (e && e.message))
    return null
  } finally {
    pocketsFreshBusy = false
  }
}

const buildFileOf = (key) => locksLib.lockPath(root(), key) + '.build'
const sharedJobExtra = () => ({ build: version || null, shared: 1 })

function sharedJobMark(key) {
  try { fsx.writeFileAtomic(buildFileOf(key), JSON.stringify({ pid: process.pid, build: version || null })) } catch (e) { log('shared job: ' + (e && e.message)) }
}

function sharedJobOlderOf(h) {
  if (!version || !h || h.pid === process.pid) return null
  if (h.shared === undefined) return '(older)'
  if (typeof h.build !== 'string' || !h.build) return null
  return updatesLib.compare(h.build, version) < 0 ? h.build : null
}

function sharedJobOlder(key) { return sharedJobOlderOf(locksLib.holderOf(root(), key)) }

let reloadToldFor = null
function sharedJobNewer(key) {
  const lock = locksLib.holderOf(root(), key)
  const side = fsx.readJsonLoose(buildFileOf(key), null)
  const b = lock && lock.shared !== undefined ? { pid: lock.pid, build: lock.build } : side
  if (!version || reloadToldFor || !lock || !b || b.pid !== lock.pid || !b.build || updatesLib.compare(b.build, version) <= 0) return
  reloadToldFor = b.build
  log('shared job: a window on build ' + b.build + ' runs ' + key + '; this window is on ' + version)
  notify('info', 'The Switcher was updated to ' + b.build + ' in another window. This window keeps running the older version until it ' +
    'next opens; nothing needs doing now.', 'Reload when ready').then((c) => {
    if (c === 'Reload when ready') return vscode.commands.executeCommand('workbench.action.reloadWindow')
  }, () => {})
}

function pocketsFreshStop() {
  if (pocketsFreshRelease) { pocketsFreshRelease(); pocketsFreshRelease = null }
}

const LOGIN_WATCH_MS = 5 * 60 * 1000
const LOGIN_WATCH_LOCK = 'login-watch'
let loginWatchTimer = null
let loginWatchSoon = null
let loginWatchRunning = false
const remindersOpen = new Set()
const endsNoted = new Set()

function scheduleLoginWatch() {
  if (loginWatchSoon) return
  loginWatchSoon = setTimeout(() => { loginWatchSoon = null; loginWatch().catch((e) => log('login watch: ' + (e && e.message))) }, 1500)
}

function busySessions() {
  const out = new Set()
  const dir = path.join(windowsLib.claudeDir(), 'sessions')
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')) } catch { return out }
  for (const n of names) {
    const j = fsx.readJsonLoose(path.join(dir, n), null)
    if (!j || j.status !== 'busy' || typeof j.sessionId !== 'string') continue
    const pid = Number.isInteger(j.pid) ? j.pid : parseInt(n, 10)
    if (Number.isInteger(pid) && pid > 0 && fsx.pidAlive(pid)) out.add(j.sessionId)
  }
  return out
}

function liveSessions() {
  const out = new Map()
  const dir = path.join(windowsLib.claudeDir(), 'sessions')
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')) } catch { return out }
  for (const n of names) {
    const j = fsx.readJsonLoose(path.join(dir, n), null)
    if (!j || typeof j.sessionId !== 'string') continue
    const pid = Number.isInteger(j.pid) ? j.pid : parseInt(n, 10)
    if (!(Number.isInteger(pid) && pid > 0 && fsx.pidAlive(pid))) continue
    const had = out.get(j.sessionId)
    if (had && had.status !== 'idle') continue
    out.set(j.sessionId, {
      status: typeof j.status === 'string' ? j.status : null,
      name: typeof j.name === 'string' ? j.name : null,
      cwd: typeof j.cwd === 'string' ? j.cwd : null,
    })
  }
  return out
}

function accountBusy(name, busy) {
  if (!busy.size) return false
  if (name === profilesLib.activeProfile(root())) return true
  let inUse = []
  try { inUse = loginsLib.listInUse(root(), name) } catch { inUse = [] }
  return inUse.some((u) => !u.sessionId || busy.has(u.sessionId))
}

function loginPairs() {
  const active = profilesLib.activeProfile(root())
  return profilesLib.list(root()).map((p) => {
    const end = loginExpiryOf(p.name, null, p.name === active)
    return { name: p.name, main: typeof end === 'number' ? { expiresAt: end } : null, pinning: pinningOf(p.name) }
  })
}

async function loginWatch() {
  if (loginWatchRunning) return
  loginWatchRunning = true
  const release = locksLib.tryAcquire(root(), LOGIN_WATCH_LOCK, 2 * 60 * 1000)
  try {
    await settleWaitingChats()
    if (!release) return
    const busy = busySessions()
    const now = Date.now()
    for (const a of loginPairs()) {
      if (!a.pinning) continue
      const d = loginsLib.decideExchange({ now, main: a.main, pinning: a.pinning, busy: accountBusy(a.name, busy) })
      if (d === 'exchange') await lastDayExchange(a.name)
      else if (d === 'wait' && a.main && a.main.expiresAt <= now && !endsNoted.has(a.name + '|main|' + a.main.expiresAt)) {
        endsNoted.add(a.name + '|main|' + a.main.expiresAt)
        notify('warn', labelOf(a.name) + '\'s main login has ended. Its pinning login takes over as soon as no chat on ' + labelOf(a.name) +
          ' is replying, or you can sign in again now.', 'Sign in again', 'Not now')
          .then((b) => { if (b === 'Sign in again') return relogin(a.name) }, () => {})
      }
    }
    remindAll()
  } finally {
    if (release) release()
    loginWatchRunning = false
  }
}

async function lastDayExchange(name) {
  const active = name === profilesLib.activeProfile(root())
  const mainEnd = mainEndOf(name)
  if (typeof mainEnd === 'number' && mainEnd <= Date.now()) return pinningTakesOver(name, active)
  const x = await loginsLib.exchange(root(), name, { active })
  if (!x.ok) { log('last-day exchange for "' + name + '": ' + x.reason + (x.detail ? ' (' + x.detail + ')' : '')); return }
  log('last-day exchange for "' + name + '"')
  logAct({ kind: 'lastday', accountLabel: labelOf(name) }, { key: 'lastday:' + name + ':' + x.pinning.expiresAt })
  try {
    let st = loginsLib.readReminderState(root())
    for (const kind of ['3-days', 'last-day']) {
      st = loginsLib.answerReminder(st, { key: name + '|pinning|' + x.pinning.expiresAt + '|' + kind }, {})
    }
    loginsLib.writeReminderState(root(), st)
  } catch (e) { log('reminders: ' + (e && e.message)) }
  afterLoginChange()
  const label = labelOf(name)
  notify('info', label + '\'s main login was on its last day, so it quietly swapped places with its pinning login. The main login now has ' +
    daysPhrase(x.main.expiresAt) + ' left, and the old one keeps pinned chats going for its last ' + daysPhrase(x.pinning.expiresAt) +
    '. Add a new pinning login so pinning carries on after that.', 'Add account for pinning', 'Not now')
    .then((b) => { if (b === 'Add account for pinning') return addPinning(name) }, () => {})
}

async function pinningTakesOver(name, active) {
  const x = await loginsLib.exchange(root(), name, { active, retire: true })
  if (!x.ok) { log('pinning login taking over as main for "' + name + '": ' + x.reason); return }
  log('pinning login of "' + name + '" took over as its main login; main had ended')
  afterLoginChange()
  const label = labelOf(name)
  notify('info', label + '\'s main login had ended, so its pinning login is now the main login, good for about ' + daysPhrase(x.main.expiresAt) +
    '. ' + label + ' needs a new pinning login: until you add one, its pinned chats and folders start on the active account.',
    'Add account for pinning', 'Not now')
    .then((b) => { if (b === 'Add account for pinning') return addPinning(name) }, () => {})
}

function remindAll() {
  let st
  try { st = loginsLib.readReminderState(root()) } catch (e) { log('reminders: ' + (e && e.message)); return }
  const pinned = (n) => Object.values(store.getPins(root())).includes(n) || chatPins.read(root()).some((p) => p.name === n)
  const due = loginsLib.dueReminders({ now: Date.now(), accounts: loginPairs(), state: st })
    .filter((r) => !remindersOpen.has(r.key) && (r.which === 'main' || (!oneLoginOn() && pinned(r.name))))
    .filter((r) => !(r.which === 'main' && r.kind === 'expired' && endsNoted.has(r.name + '|main|' + mainEndOf(r.name))))
  if (!due.length) return
  for (const r of due) st = loginsLib.answerReminder(st, r, { notNow: true })
  try { loginsLib.writeReminderState(root(), st) } catch (e) { log('reminders: ' + (e && e.message)); return }
  for (const r of due) showReminder(r)
}

function reminderText(r) {
  const label = labelOf(r.name)
  const end = r.which === 'main' ? mainEndOf(r.name) : (pinningOf(r.name) || {}).expiresAt
  const when = r.kind === 'expired' ? 'has ended'
    : 'ends in ' + daysPhrase(end) + ', ' + (r.kind === 'last-day'
      ? 'at ' + new Date(end).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
      : 'on ' + new Date(end).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }))
  return r.which === 'main'
    ? label + '\'s main login ' + when + '. Sign in again to renew it for about 30 days: it takes a minute in your browser, and nothing else changes.'
    : label + '\'s pinning login ' + when + '. After that its pinned chats and folders start on the active account. Sign in again to keep them on ' + label + '.'
}

function showReminder(r) {
  remindersOpen.add(r.key)
  notify(r.kind === '3-days' ? 'info' : 'warn', reminderText(r), 'Sign in again', 'Not now', 'Don\'t ask again').then((b) => {
    remindersOpen.delete(r.key)
    if (b === 'Sign in again' || b === 'Don\'t ask again') {
      try { loginsLib.writeReminderState(root(), loginsLib.answerReminder(loginsLib.readReminderState(root()), r, {})) } catch (e) { log('reminders: ' + (e && e.message)) }
    }
    if (b === 'Sign in again') return r.which === 'main' ? relogin(r.name) : addPinning(r.name)
  }, () => remindersOpen.delete(r.key))
}

async function startupLogins() {
  try { await loginsLib.recover(root()) } catch (e) { log('logins: recover: ' + (e && e.message)) }
  try {
    const own = windowPinnedDir()
    const done = await loginsLib.migrateWindowLogins(root(), Date.now(), {
      skip: (name) => (own && windowsLib.nameForDir(root(), own) === name) || windowStillOpen(name),
    })
    for (const r of done) {
      if (r.moved || r.removed) log('1.3 window login "' + r.name + '": ' + (r.moved ? 'now its pinning login' : 'removed'))
      if (r.error) log('1.3 window login "' + r.name + '": its old folder is left for the next start: ' + r.error)
      else if (!r.moved && !r.removed && r.reason) log('1.3 window login "' + r.name + '": left for now (' + (r.reason === 'skipped' ? 'its window may still be open' : r.reason) + ')')
    }
    if (done.some((r) => r.moved || r.removed)) afterLoginChange()
  } catch (e) { log('logins: migrate: ' + (e && e.message)) }
  try { askAboutHeldLogins() } catch (e) { log('held logins: ' + (e && e.message)) }
}

function windowStillOpen(name) {
  let dir
  try { dir = windowsLib.windowDir(root(), name) } catch { return false }
  const live = (sub, ext, pidFromName) => {
    const d = path.join(dir, sub)
    if (windowsLib.isLink(d)) return false
    let names = []
    try { names = fs.readdirSync(d).filter((n) => n.endsWith(ext)) } catch { return false }
    return names.some((n) => {
      const j = fsx.readJsonLoose(path.join(d, n), null)
      const pid = j && Number.isInteger(j.pid) ? j.pid : pidFromName ? parseInt(n, 10) : NaN
      return Number.isInteger(pid) && pid > 0 && fsx.pidAlive(pid)
    })
  }
  return live('ide', '.lock', false) || live('sessions', '.json', true)
}

const LOGIN_CHANGE_MS = loginsLib.loginCheckMs(process.platform)
const WAITING_CHECK_MS = 5000
let lastLoginCheck = 0
let identityWaitMs = 10000
const loginStamps = new Map()
let loginChangeRunning = false
const oauthRt = (c) => (c && c.claudeAiOauth && c.claudeAiOauth.refreshToken) || null

function loginStoreChanged(key, dir) {
  let st = null
  try { st = credstore.stat(dir) } catch { return false }
  if (st && st.exists && st.modifiedMs == null) { loginStamps.delete(key); return true }
  const ms = st && st.exists ? (st.modifiedMs || 0) : -1
  if (loginStamps.get(key) === ms) return false
  loginStamps.set(key, ms)
  return ms !== -1
}

async function fastTick() {
  requestsLib.beat(root(), { version })
  await requestsTick()
  if (waitingChats.size || takeouts.size) await settleWaitingChats()
  if (Date.now() - lastLoginCheck < LOGIN_CHANGE_MS - 500) return
  lastLoginCheck = Date.now()
  await loginChangeTick()
}

async function loginChangeTick() {
  if (loginChangeRunning) return
  loginChangeRunning = true
  try {
    if (loginStoreChanged('', null)) {
      try { await claudeLoginCheck(); loginLookFailed.delete('') } catch (e) { loginStamps.delete(''); loginLookFailedLog('', '/login: ', e) }
      const now = profilesLib.activeProfile(root())
      await refillPockets([now, lastActive && lastActive !== now ? lastActive : null])
      if (now) await followLiveNow(lastActive && lastActive !== now ? 'the switch to ' + labelOf(now) : null, now !== lastActive || chatPins.liveOf(root()) !== now || liveLineDue())
    }
    for (const name of loginsLib.names(root())) {
      if (!loginStoreChanged(name, loginsLib.dirFor(root(), name))) continue
      try { await pinnedLoginCheck(name); loginLookFailed.delete(name) } catch (e) { loginStamps.delete(name); loginLookFailedLog(name, 'pinning login of "' + name + '": ', e) }
    }
    const signedIn = await pocketSignInsLook()
    if (signedIn.length) await pocketSignInsNow(signedIn, true)
    try {
      const r = profilesLib.putBackIdentity(root())
      if (r) log(switchLib.identityPutBackLine(r))
      if (r && r.inPlace) log(fsx.inPlaceLine('~/.claude.json', r.copy))
    } catch (e) { log('putting the live account back in ~/.claude.json: ' + fsx.tildeIn(e && e.message)) }
    lastActive = profilesLib.activeProfile(root())
  } finally { loginChangeRunning = false }
}

async function pocketSignInsLook() {
  const p = pocketsLib()
  if (!p) return []
  try {
    if (typeof p.lookForSignInsAsync === 'function') return await p.lookForSignInsAsync(root())
    return typeof p.lookForSignIns === 'function' ? p.lookForSignIns(root()) : []
  } catch (e) { log('pockets: looking for sign-ins inside chats: ' + (e && e.message)); return [] }
}

const loginLookFailed = new Map()
function loginLookFailedLog(key, prefix, e) {
  const msg = (e && e.message) || String(e)
  if (loginLookFailed.get(key) === msg) return
  loginLookFailed.set(key, msg)
  log(prefix + msg + '; looked at again next time')
}

function lockAccount(name) {
  return locksLib.acquire(root(), trackerLib.accountLock(name), { waitMs: 45000, staleMs: trackerLib.LOCK_STALE_MS })
}
const heldLock = async () => () => {}

function writtenBackCheck() {
  let w
  try { w = loginsLib.writtenBackOf(root()) } catch (e) {
    log('/login: the live login could not be read (' + (e && e.message) + '); next time')
    loginStamps.delete('')
    return true
  }
  if (!w) return false
  log('/login: the live login is the pinning login of "' + w.name + '", written back by a chat; not saved as any account\'s main login')
  if (!loginsLib.firstToTell(root(), w.key)) return true
  const x = labelOf(w.name)
  const signIn = 'Sign in ' + x + ' for pinning'
  notify('warn', writtenBackText(x, w.who && w.who !== w.name ? labelOf(w.who) : null), signIn)
    .then((p) => { if (p === signIn) addPinning(w.name) }, () => {})
  return true
}

function writtenBackText(x, active) {
  return 'A chat still on ' + x + '\'s pinning login renewed it and wrote it over Claude Code\'s login, so chats may be signed out ' +
    'until you set it right: choose Sign in ' + x + ' for pinning, and run /login once as ' +
    (active || 'the account you want them on') + ' in a chat that isn\'t pinned. Switcher changed nothing.'
}

async function claudeLoginCheck() {
  let snap = profilesLib.liveSnapshot()
  const end = profilesLib.loginExpiresAt(snap.credentials)
  if (!snap.refreshToken || !end) return
  if (writtenBackCheck()) return
  const name = profilesLib.findSameAccount(root(), snap, null)
  if (!name) { refreshAll(); return }
  const savedEnd = profilesLib.readMeta(root(), name).loginExpiresAt
  const pinNow = profilesLib.pinningOnly(root(), name) ? pinningOf(name) : null
  if (pinNow && typeof pinNow.expiresAt === 'number' && Math.abs(end - pinNow.expiresAt) <= loginsLib.WRITTEN_BACK_SLACK_MS) {
    log('/login: the live login is the pinning login of "' + name + '" (pinning only); not kept as its main login')
    return
  }
  if (typeof savedEnd === 'number' && (end <= savedEnd || loginsLib.sameLoginEnd(end, savedEnd))) return
  if (!lineBelieved(name, snap)) return
  const release = await lockAccount(name)
  if (!release) { log('/login: "' + name + '" is locked; next time'); loginStamps.delete(''); return }
  let prevEnd = null
  let moved = false
  try {
    snap = profilesLib.liveSnapshot()
    if (profilesLib.findSameAccount(root(), snap, null) !== name) return
    if (!lineBelieved(name, snap)) return
    const newEnd = profilesLib.loginExpiresAt(snap.credentials)
    const old = profilesLib.readPayload(root(), name)
    const prev = old && old.credentials
    prevEnd = profilesLib.loginExpiresAt(prev)
    if (oauthRt(prev) === snap.refreshToken || (prevEnd && loginsLib.sameLoginEnd(prevEnd, newEnd))) return
    const pin = pinningOf(name)
    const wasActive = lastActive === null ? true : lastActive === name
    if (wasActive) log('/login: "' + name + '" was the active account; its previous login is not kept for pinning')
    let oldSignedInAt = null
    try { oldSignedInAt = profilesLib.readMeta(root(), name).signedInAt } catch { oldSignedInAt = null }
    if (!Number.isFinite(oldSignedInAt)) oldSignedInAt = null
    const keepOld = !wasActive && usesPinning(name) && oauthRt(prev) && typeof prevEnd === 'number' && prevEnd > Date.now() &&
      (!pin || pin.expiresAt <= Date.now() || prevEnd > pin.expiresAt)
    profilesLib.updateCredentials(root(), name, snap.credentials)
    try {
      const pm = profilesLib.readMeta(root(), name)
      pm.signedInAt = Date.now()
      profilesLib.writeMeta(root(), name, pm)
    } catch {  }
    if (keepOld) {
      const r = await loginsLib.setPinningLogin(root(), name, prev, profilesLib.identityOf(old).oauthAccount || null, { lock: heldLock, signedInAt: oldSignedInAt })
      moved = !!(r && r.ok)
      if (!moved) log('/login: the previous login of "' + name + '" was not kept for pinning: ' + (r && r.reason))
    }
  } finally { release() }
  log('/login: kept the new login of "' + name + '" as its main login' + (moved ? '; the previous one is its pinning login now' : ''))
  afterLoginChange([name])
  const label = labelOf(name)
  const ended = typeof prevEnd === 'number' && prevEnd <= Date.now()
  notify('info', (ended ? 'Claude Code signed in to ' + label + ' again, so Switcher renewed its main login by itself: good for about '
    : 'Claude Code signed in as ' + label + '. Switcher kept that fresh login as its main login: good for about ') + daysPhrase(end) + '.' +
    (moved ? ' The previous login now keeps its pinned chats and folders going for about ' + daysPhrase(prevEnd) + '.' : ''))
}

function lineBelieved(name, snap) {
  let v = 'no'
  try { v = profilesLib.lineNamesLive(root(), snap, name) } catch (e) { log('/login: ' + (e && e.message)) }
  if (v === 'own' || v === 'yes') return true
  if (v === 'wait') { loginStamps.delete(''); return false }
  log('/login: the line may be a pinned chat\'s; not saved (it names "' + name + '")')
  return false
}

function liveAccountByLogin(liveCreds) {
  const end = profilesLib.loginExpiresAt(liveCreds)
  if (end) {
    const all = profilesLib.list(root())
    const exact = all.find((p) => p.loginExpiresAt === end)
    if (exact) return exact.name
    const mine = lastActive && all.find((p) => p.name === lastActive)
    if (mine && loginsLib.sameLoginEnd(mine.loginExpiresAt, end)) return lastActive
    const near = all.filter((p) => loginsLib.sameLoginEnd(p.loginExpiresAt, end))
    if (near.length === 1) return near[0].name
  }
  return lastActive
}
let lastActive = null

function liveLoginIs(name) {
  let live = null
  try { live = credstore.read(null) } catch { return false }
  let saved = null
  try { saved = (profilesLib.readPayload(root(), name) || {}).credentials } catch { saved = null }
  if (oauthRt(live) && oauthRt(live) === oauthRt(saved)) return true
  const end = profilesLib.loginExpiresAt(live)
  if (!end) return false
  const all = profilesLib.list(root())
  const exact = all.find((p) => p.loginExpiresAt === end)
  if (exact) return exact.name === name
  const me = all.find((p) => p.name === name)
  if (!me || !loginsLib.sameLoginEnd(me.loginExpiresAt, end)) return false
  return name === lastActive || all.filter((p) => loginsLib.sameLoginEnd(p.loginExpiresAt, end)).length === 1
}

function restoreLiveIdentity(active, writers) {
  if (!active || !profilesLib.exists(root(), active)) { log('/login in a pinned chat: no saved active account to put back'); return }
  try {
    if (!liveLoginIs(active)) { log('pinned chat: the live login isn\'t the saved one of "' + active + '" any more (a switch or a sign-in meanwhile); ~/.claude.json left as it is'); return }
    const identity = profilesLib.identityOf(profilesLib.readPayload(root(), active))
    if (!identity.oauthAccount) return
    const file = profilesLib.paths().claudeJson
    const allowed = [profilesLib.savedWho(root(), active)].concat((writers || []).filter(Boolean))
    for (let attempt = 0; ; attempt++) {
      const { data: cfg, stamp } = fsx.readJsonForWrite(file)
      const o = cfg.oauthAccount && typeof cfg.oauthAccount === 'object' ? cfg.oauthAccount : null
      const fileWho = { accountUuid: (o && o.accountUuid) || null, email: (o && o.emailAddress) || null, orgUuid: (o && o.organizationUuid) || null }
      if ((fileWho.accountUuid || fileWho.email) && !allowed.some((w) => profilesLib.sameAccount(w, fileWho))) {
        const named = profilesLib.findSameAccount(root(), fileWho, null)
        log('pinned chat: ~/.claude.json names another account (' + (named ? '"' + named + '"' : 'one not saved here') + ') now; left as it is')
        return
      }
      const same = profilesLib.IDENTITY_KEYS.every((k) => sameJson(cfg[k], identity[k]))
      if (same) return
      for (const k of profilesLib.IDENTITY_KEYS) {
        if (identity[k] !== undefined) cfg[k] = identity[k]
        else delete cfg[k]
      }
      if (!liveLoginIs(active)) { log('pinned chat: the live login changed just now; ~/.claude.json left as it is'); return }
      try { fsx.writeFileAtomic(file, JSON.stringify(cfg, null, 2), { expect: stamp }); break } catch (e) {
        if (e.code !== 'ECONCURRENTWRITE' || attempt >= 4) throw e
      }
    }
    log('/login in a pinned chat: put "' + active + '" back as the account in use')
  } catch (e) { log('/login in a pinned chat: putting the active account back: ' + (e && e.message)) }
}

function sameJson(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameJson(a[k], b[k]))
}

async function identityWritten(dir) {
  let since = null
  try { const st = credstore.stat(dir); since = st && st.exists && st.modifiedMs ? st.modifiedMs : null } catch { since = null }
  if (!since) since = Date.now()
  const cfgMs = () => { try { return fs.statSync(profilesLib.paths().claudeJson).mtimeMs } catch { return 0 } }
  const step = Math.min(250, Math.max(5, Math.floor(identityWaitMs / 10)))
  for (;;) {
    if (cfgMs() >= since) return true
    if (Date.now() >= since + identityWaitMs) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

function pinnedLoginChange(name) {
  let creds = null
  try { creds = credstore.read(loginsLib.dirFor(root(), name)) } catch { return null }
  const meta = loginsLib.readMeta(root(), name)
  const end = profilesLib.loginExpiresAt(creds)
  if (!oauthRt(creds) || !meta) return null
  const known = meta.foreign ? meta.foreign.expiresAt : meta.expiresAt
  if (end === known) return null
  const fresh = !meta.foreign && Number.isFinite(meta.signedInAt) && Date.now() - meta.signedInAt < FRESH_SIGNIN_MS
  if (typeof known === 'number' && loginsLib.sameLoginEnd(end, known) && !fresh) return { renewal: true, end, held: !!meta.foreign }
  return { creds }
}
const FRESH_SIGNIN_MS = 2 * loginsLib.RENEWAL_SLACK_MS

async function pinnedRenewal(name, dir, active) {
  const release = await lockAccount(name)
  if (!release) { log('pinning login of "' + name + '": renewed by a chat, but locked; next time'); loginStamps.delete(name); return }
  let r = null
  try {
    const now = pinnedLoginChange(name)
    if (!now || !now.renewal) { loginStamps.delete(name); return }
    r = await loginsLib.followRenewal(root(), name, now.end, { lock: heldLock })
  } finally { release() }
  if (!r || !r.ok) { log('pinning login of "' + name + '": following its renewal: ' + (r && r.reason)); return }
  log('pinning login of "' + name + '": renewed by a chat; its end date follows')
  if (!(loginsLib.readMeta(root(), name) || {}).foreign) await syncPins()
  if (await identityWritten(dir)) restoreLiveIdentity(active, [profilesLib.savedWho(root(), name)])
}

async function pinnedLoginCheck(name) {
  const dir = loginsLib.dirFor(root(), name)
  const isNew = () => { const c = pinnedLoginChange(name); return c && c.creds ? c.creds : null }
  const first = pinnedLoginChange(name)
  if (!first) return
  if (locksLib.isHeld(root(), trackerLib.accountLock(name), trackerLib.LOCK_STALE_MS)) { loginStamps.delete(name); return }
  const active = liveAccountByLogin(credstore.read(null))
  if (first.renewal) { await pinnedRenewal(name, dir, active); return }
  const written = await identityWritten(dir)
  const cfg = written ? (fsx.readJsonLoose(profilesLib.paths().claudeJson, null) || {}) : {}
  const raw = cfg.oauthAccount && typeof cfg.oauthAccount === 'object' ? cfg.oauthAccount : null
  const who = { accountUuid: (raw && raw.accountUuid) || null, email: (raw && raw.emailAddress) || null, orgUuid: (raw && raw.organizationUuid) || null }
  const meta = loginsLib.readMeta(root(), name) || {}
  const mine = meta.accountUuid || meta.email ? { accountUuid: meta.accountUuid || null, email: meta.email || null, orgUuid: meta.orgUuid || (profilesLib.exists(root(), name) ? profilesLib.savedWho(root(), name).orgUuid : null) || null } : profilesLib.savedWho(root(), name)
  const unknown = !(who.accountUuid || who.email)
  const same = unknown || profilesLib.sameAccount(mine, who)
  if (!written) log('/login in a pinned chat of "' + name + '": ~/.claude.json didn\'t change within ' + Math.round(identityWaitMs / 1000) + ' s; taken as the same account')
  else if (unknown) log('/login in a pinned chat of "' + name + '": who signed in can\'t be read; taken as the same account')

  const release = await lockAccount(name)
  if (!release) { log('/login in a pinned chat of "' + name + '": locked; next time'); loginStamps.delete(name); return }
  let creds = null
  try {
    creds = isNew()
    if (!creds) return
    if (same) {
      const r = await loginsLib.setPinningLogin(root(), name, creds, raw && !unknown ? raw : null, { lock: heldLock })
      if (!r.ok) { log('/login in a pinned chat of "' + name + '": ' + r.reason); return }
    } else {
      await loginsLib.holdForeign(root(), name, { expiresAt: profilesLib.loginExpiresAt(creds), oauthAccount: raw, activeWas: active }, { lock: heldLock })
      takeouts.delete(name)
    }
  } finally { release() }
  restoreLiveIdentity(active, [who, mine])
  if (!same) await syncPins()
  afterLoginChange()
  const label = labelOf(name)
  if (same) {
    notify('info', 'A chat pinned to ' + label + ' signed in to ' + label + ' again, so ' + label + '\'s pinning login is renewed: good for about ' +
      daysPhrase(profilesLib.loginExpiresAt(creds)) + '.')
    return
  }
  log('/login in a pinned chat of "' + name + '": signed in as another account; held, no longer its pinning login')
  await askAboutHeld(name, who)
}

async function askAboutHeld(name, who) {
  const label = labelOf(name)
  let held = null
  try { held = loginsLib.foreignOf(root(), name) } catch { held = null }
  if (held && heldLooksLikeRenewal(name, held, who)) return askAboutHeldRenewal(name, who)
  const other = profilesLib.findSameAccount(root(), who, null)
  const useFor = other && other !== name ? 'Use it for ' + labelOf(other) : null
  const addOwn = 'Add it as its own account'
  const b = await notify('warn', 'A chat pinned to ' + label + ' signed in as ' + (who.email || 'another account') + ', which isn\'t ' + label +
    '. Pinned chats only use ' + label + '\'s own logins, so new chats pinned to ' + label + ' start on the active account until ' + label +
    ' has a new pinning login. ' +
    (useFor ? 'It belongs to ' + labelOf(other) + ': use it as ' + labelOf(other) + '\'s pinning login?' : 'Add ' + (who.email || 'it') + ' as an account of its own?') +
    ' The chats on that login reopen first, each when its reply finishes.',
    useFor || addOwn, 'Discard it')
  const action = useFor && b === useFor ? 'use' : !useFor && b === addOwn ? 'add' : b === 'Discard it' ? 'discard' : null
  if (!action) { log('/login in a pinned chat of "' + name + '": no answer; the login stays with its chat'); return }
  if (takeouts.has(name)) return
  await takeOutWhenFree(name, { action, other: useFor ? other : null, who, label })
}

function heldLooksLikeRenewal(name, held, who) {
  if (profilesLib.sameAccount(profilesLib.savedWho(root(), name), who)) return true
  if ('activeWas' in held) return false
  const end = held.expiresAt, since = held.since
  if (!Number.isFinite(end) || !Number.isFinite(since)) return false
  if (end - since >= RENEWED_SHORT_OF_MS) return false
  let signedInAt = null
  try { signedInAt = (loginsLib.readMeta(root(), name) || {}).signedInAt } catch { signedInAt = null }
  if (!Number.isFinite(signedInAt) || Math.abs(end - (signedInAt + LOGIN_LIFETIME_MS)) <= LIFETIME_SLACK_MS) return true
  let active = null
  try { active = profilesLib.activeProfile(root()) } catch { active = null }
  return !!active && active !== name && profilesLib.sameAccount(profilesLib.savedWho(root(), active), who)
}
const LOGIN_LIFETIME_MS = 30 * 86400000
const RENEWED_SHORT_OF_MS = LOGIN_LIFETIME_MS - 3600000
const LIFETIME_SLACK_MS = 2 * 86400000

async function askAboutHeldRenewal(name, who) {
  const label = labelOf(name)
  const keep = 'Keep it as ' + label + '\'s pinning login'
  const whoText = who.email || 'another account'
  const b = await notify('warn', 'A chat pinned to ' + label + ' renewed ' + label + '\'s pinning login, and an earlier version of Switcher took that for a sign-in as ' +
    whoText + ' and set the login aside. Until it\'s back, new chats pinned to ' + label + ' start on the active account. ' +
    keep + '? If you really signed in as ' + whoText + ' in that chat, discard it instead.',
    keep, 'Discard it')
  if (b === keep) { await keepHeldAsPinning(name); return }
  if (b !== 'Discard it') { log('held login of "' + name + '": no answer; the login stays with its chat'); return }
  if (takeouts.has(name)) return
  await takeOutWhenFree(name, { action: 'discard', other: null, who, label })
}

async function keepHeldAsPinning(name) {
  const label = labelOf(name)
  const release = await lockAccount(name)
  if (!release) { notify('warn', label + '\'s login is busy right now. Try again in a minute (Switcher asks again at the next start).'); return }
  let r = null
  try {
    const f = loginsLib.foreignOf(root(), name)
    let creds = null
    try { creds = credstore.read(loginsLib.dirFor(root(), name)) } catch { creds = null }
    if (!f) r = { ok: false, reason: 'not held any more' }
    else if (!oauthRt(creds) || !loginsLib.sameLoginEnd(profilesLib.loginExpiresAt(creds), f.expiresAt)) r = { ok: false, reason: 'the folder holds another login now' }
    else {
      let own = null
      try { own = profilesLib.identityOf(profilesLib.readPayload(root(), name)).oauthAccount || null } catch { own = null }
      const signedInAt = (loginsLib.readMeta(root(), name) || {}).signedInAt
      r = await loginsLib.setPinningLogin(root(), name, creds, own, { lock: heldLock, signedInAt })
    }
  } finally { release() }
  if (!r.ok) { log('held login of "' + name + '": not kept: ' + r.reason); return }
  log('held login of "' + name + '": kept as its pinning login again')
  await syncPins()
  afterLoginChange()
  notify('info', label + '\'s pinning login is back: pinned chats and folders use it again, good for about ' + daysPhrase(r.expiresAt) + '.')
}

const heldAsked = new Set()
function askAboutHeldLogins() {
  for (const p of profilesLib.list(root())) {
    let f = null
    try { f = loginsLib.foreignOf(root(), p.name) } catch { f = null }
    if (!f || takeouts.has(p.name)) continue
    const key = p.name + '|' + (f.since || '') + '|' + (f.expiresAt || '')
    if (heldAsked.has(key)) continue
    heldAsked.add(key)
    const o = f.oauthAccount || {}
    const who = { accountUuid: o.accountUuid || null, email: o.emailAddress || null }
    log('held login of "' + p.name + '": still held after a start; asking again')
    askAboutHeld(p.name, who).catch((e) => log('held login of "' + p.name + '": ' + (e && e.message)))
  }
}

const takeouts = new Map()

function chatTitleOf(id) {
  const pin = chatPins.read(root()).find((p) => p.id === id)
  return liveTitle(id, pin && pin.title)
}

function liveTitle(id, saved) {
  try {
    const f = chatPins.chatFile(path.join(windowsLib.claudeDir(), 'projects'), id)
    const t = f ? chatPins.titleOf(f) : null
    if (t) return t
  } catch {  }
  return saved || null
}

async function takeOutWhenFree(name, plan) {
  plan.reopened = new Set()
  plan.told = false
  takeouts.set(name, plan)
  let inUse = []
  try { inUse = loginsLib.listInUse(root(), name) } catch { inUse = [] }
  for (const u of inUse) {
    const title = u.sessionId ? chatTitleOf(u.sessionId) : null
    if (!title || !chatTabs(title).length) continue
    plan.reopened.add(u.pid)
    if (chatBusy(u.sessionId)) {
      waitingChats.set(u.sessionId, { name, title, takeout: name })
      notify('info', '"' + title + '" runs on a login that isn\'t ' + plan.label + '\'s, so it reopens on the active account when this reply finishes.', 'Reopen now')
        .then((b) => { if (b === 'Reopen now' && waitingChats.has(u.sessionId)) { waitingChats.delete(u.sessionId); return reopenChat(u.sessionId, title).then(() => settleTakeouts()) } }, () => {})
    } else {
      await reopenChat(u.sessionId, title)
    }
  }
  await settleTakeouts()
}

async function settleTakeouts() {
  for (const [name, plan] of [...takeouts]) {
    if ([...waitingChats.values()].some((w) => w.takeout === name)) continue
    let left = []
    try { left = loginsLib.listInUse(root(), name) } catch { left = [] }
    if (left.length) {
      if (!plan.told && left.some((u) => !plan.reopened.has(u.pid))) {
        plan.told = true
        notify('info', 'A chat still runs on the login ' + (plan.who.email || 'of another account') + ' signed in to (in another window, or not open in a tab). ' +
          'Close that chat, and Switcher finishes with the login then.')
      }
      continue
    }
    takeouts.delete(name)
    try { await finishTakeout(name, plan) } finally { for (const done of plan.waiters || []) done() }
  }
}

async function clearHeldFirst(name) {
  const f = loginsLib.foreignOf(root(), name)
  if (!f) return
  let inUse = []
  try { inUse = loginsLib.listInUse(root(), name) } catch { inUse = [] }
  if (!inUse.length && !takeouts.has(name)) return
  const label = labelOf(name)
  const o = f.oauthAccount || {}
  const who = { accountUuid: o.accountUuid || null, email: o.emailAddress || null }
  let plan = takeouts.get(name)
  const fresh = !plan
  if (fresh) plan = { action: 'discard', other: null, who, label }
  if (plan.action === 'discard') plan.replacing = true
  const done = new Promise((resolve) => { plan.waiters = (plan.waiters || []).concat(resolve) })
  log('pinning login for "' + name + '": waits for the chats on the held login of another account')
  notify('info', label + '\'s new pinning login goes in once the chats on the login ' + (who.email || 'of another account') +
    ' have reopened, each when its reply finishes.')
  if (fresh) await takeOutWhenFree(name, plan)
  else await settleTakeouts()
  await done
}

async function finishTakeout(name, plan) {
  const { who, label } = plan
  if (plan.action === 'discard') {
    const r = await loginsLib.takeOutForeign(root(), name, null)
    if (!r.ok) { log('held login of "' + name + '": ' + r.reason); return }
    afterLoginChange()
    if (plan.replacing) { log('held login of "' + name + '": discarded; a new pinning login replaces it'); return }
    notify('info', 'The login ' + (who.email || 'of another account') + ' was discarded. ' + label + ' needs a new pinning login.', 'Add account for pinning', 'Not now')
      .then((b) => { if (b === 'Add account for pinning') return addPinning(name) }, () => {})
    return
  }
  const tmp = newSigninDir()
  try {
    const r = await loginsLib.takeOutForeign(root(), name, tmp)
    if (!r.ok || !r.moved) { log('held login of "' + name + '": ' + (r.reason || 'nothing to move')); return }
    afterLoginChange()
    const other = plan.other
    if (plan.action === 'use' && other && profilesLib.exists(root(), other)) {
      const cur = pinningOf(other)
      const fresh = profilesLib.loginExpiresAt(credstore.read(tmp))
      if (!cur || cur.expiresAt <= Date.now() || (fresh && cur.expiresAt < fresh)) {
        const x = await loginsLib.importPinning(root(), other, tmp)
        if (!x.ok) { notify('warn', 'That login couldn\'t be kept for ' + labelOf(other) + ' (' + x.reason + ').'); return }
      }
      afterLoginChange()
      notify('info', labelOf(other) + ' has a pinning login now, good for about ' + daysPhrase((pinningOf(other) || {}).expiresAt) + '.')
    } else if (plan.action === 'add') {
      const nb = newAccountName(null, who.email)
      profilesLib.importFromDir(root(), nb, tmp, { move: true, confirmedEmail: who.email })
      editAccount(nb, labelFromEmail(who.email))
      refreshAll()
      const v = await ui.ask({ kind: 'confirm', art: 'success', title: 'A second account was added',
        message: (who.email || 'It') + ' is an account of its own now. To give ' + label + ' its pinning login back, use Sign in again in its pin panel.',
        field: { label: 'Name', value: labelOf(nb) }, buttons: ['Done', 'Add account for pinning'], cancel: false })
      if (v && typeof v.text === 'string' && v.text.trim()) editAccount(nb, v.text.trim().slice(0, 40))
      if (v && v.value === 'Add account for pinning') addPinning(nb).catch((e) => log('pinning: ' + (e && e.message)))
    }
  } finally { dropSigninDir(tmp) }
}

async function checkAll() {
  const spec = { kind: 'checks', title: 'Check everything', message: 'A quick look at everything Switcher looks after on this PC.',
    items: [{ label: 'Checking', status: 'run', detail: '' }], done: false }
  const q = openAsk(spec)
  const fixes = []
  let items
  try {
    const claudeExt = vscode.extensions && vscode.extensions.getExtension('anthropic.claude-code')
    const claudeVersion = (claudeExt && claudeExt.packageJSON && claudeExt.packageJSON.version) || null
    const self = wrapperPath ? await healthLib.selfTest(wrapperPath, { timeoutMs: 5000 }) : { ok: false, version: null, reason: 'not installed' }
    const logins = loginPairs().map((l) => ({ name: l.name, main: l.main,
      pinning: l.pinning ? { expiresAt: l.pinning.expiresAt, dir: loginsLib.dirFor(root(), l.name) } : null, pass: passReady(l.name) }))
    const rows = await healthLib.report({ root: root(), wrapperPath, logins, claudeVersion, selfTest: self, wrapperVersion: healthLib.WRAPPER_VERSION, wrapperMin: healthLib.WRAPPER_MIN,
      wrapperSetting: vscode.workspace.getConfiguration('claudeCode').get('claudeProcessWrapper') || null })
    items = rows.map((r) => {
      const acct = profilesLib.exists(root(), r.name) ? r.name : null
      const label = r.area === 'login' ? labelOf(r.name) + ': main login'
        : r.area === 'pinning' ? labelOf(r.name) + ': pinning login'
          : r.area === 'pins' && acct ? labelOf(r.name) + ': pins'
            : r.area === 'wrapper' ? 'Pin wrapper: ' + r.name : r.name
      let fix = null
      if (r.state !== 'ok' && acct && r.area === 'login') fix = { label: 'Sign in again', run: () => relogin(acct) }
      else if (r.state !== 'ok' && acct && (r.area === 'pinning' || r.area === 'pins')) {
        fix = { label: pinningOf(acct) ? 'Sign in again' : 'Add account for pinning', run: () => addPinning(acct) }
      } else if (r.state !== 'ok' && r.area === 'wrapper' && (r.name === 'Claude Code setting' || chatPins.carriesWrapper(extensionPath))) fix = { label: 'Set it up again', run: () => setUpWrapper() }
      fixes.push(fix)
      return { label, status: r.state, detail: r.text, fix: fix ? fix.label : null }
    })
    if (liveLoginUnsaved()) {
      const id = profilesLib.currentIdentity()
      fixes.push({ label: 'Save it', run: () => saveCurrentLogin() })
      items.push({ label: 'The login in use', status: 'warn', detail: ((id && id.email) || 'It') + ' isn\'t saved yet.', fix: 'Save it' })
    }
  } catch (e) {
    log('check everything: ' + (e && e.stack))
    items = [{ label: 'Check everything', status: 'bad', detail: 'The checks couldn\'t run: ' + (e && e.message), fix: null }]
  }
  const need = items.filter((x) => x.status === 'bad' || x.status === 'warn').length
  updateAsk(q.id, Object.assign({}, spec, { items, done: true,
    summary: need ? need + (need === 1 ? ' thing needs' : ' things need') + ' a look. The rest is fine.' : 'Everything works.' }))
  const ans = await q.answer
  if (!ans) return
  if (ans.value === 'again') return checkAll()
  const f = ans.value === 'fix' ? fixes[ans.index] : null
  if (f) return f.run()
}

function folderChats(folder) {
  return chatPins.listChats(path.join(windowsLib.claudeDir(), 'projects'), folder, 40)
}

function agoText(ms) {
  const m = Math.round((Date.now() - ms) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return m + ' min ago'
  const h = Math.round(m / 60)
  if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago')
  const d = Math.round(h / 24)
  return d + (d === 1 ? ' day ago' : ' days ago')
}

async function pinChat(preset) {
  await ensureGlobalMode()
  const folder = firstFolder()
  if (wrapperGone) { sayWrapperGone(); return }
  if (!folder) { notify('info', 'Open a folder first: chats are pinned from the folder they belong to.'); return }
  const chats = folderChats(folder)
  if (!chats.length) { notify('info', 'No chats in "' + path.basename(folder) + '" yet. Start one, then pin it.'); return }
  const pinned = new Map(chatPins.read(root()).map((p) => [p.id, p]))
  const presetName = typeof preset === 'string' && profilesLib.exists(root(), preset) ? preset : null
  const chat = await ui.pick(chats.map((c) => ({
    label: (pinned.has(c.id) ? (pinned.get(c.id).terminal ? '$(terminal) ' : '$(pin) ') : '$(comment-discussion) ') + (c.title || 'Untitled chat'),
    description: agoText(c.at) + (pinned.has(c.id) ? '  ·  pinned to ' + labelOf(pinned.get(c.id).name) : ''),
    chat: c,
  })), { title: presetName ? 'Pin a chat to ' + labelOf(presetName) : null, placeHolder: 'Pin which chat?', matchOnDescription: true })
  if (!chat) return
  const c = chat.chat
  const current = pinned.has(c.id) ? pinned.get(c.id).name : null
  let pick = presetName ? { name: presetName } : null
  if (!pick) {
    const items = accountItems(current)
    if (current) items.push({ label: '$(close) Unpin this chat', description: 'back to the active account', unpin: true })
    pick = await ui.pick(items, { placeHolder: 'Run "' + (c.title || 'this chat') + '" as which account?' })
    if (!pick) return
    if (pick.unpin) { await confirmUnpinChat(c.id); return }
  }
  await linkChatsNow()
  if (pick.name === current) {
    const s = seatOf(c.id)
    if (s && s.some((x) => x.account !== current) && (await moveByHandLive(c.id, current, c.title)).ok) {
      notify('info', '"' + (c.title || 'this chat') + '" moved to ' + labelOf(current) + '. It carried on without restarting.')
      return
    }
    notify('info', 'That chat is already pinned to ' + labelOf(current) + '.'); return
  }
  if (!(await ensurePinning(pick.name))) return
  if (seatOf(c.id) && pinningWorks(pick.name)) {
    const nm = c.title || 'this chat'
    const lb = labelOf(pick.name)
    const go = await ui.confirm({
      title: (current ? 'Move "' : 'Pin "') + nm + '" to ' + lb + '?',
      message: 'It moves to ' + lb + ' now, without restarting, even if it is replying. Agents running in it carry on.',
      confirmLabel: current ? 'Move' : 'Pin',
    })
    if (!go) return
    if ((await moveByHandLive(c.id, pick.name, c.title)).ok) {
      notify('info', current ? '"' + nm + '" moved to ' + lb + '. It carried on without restarting.' : '"' + nm + '" is pinned to ' + lb + '. It moved there without restarting.')
      return
    }
  } else if (!seatOf(c.id)) notFoundOnce(c.id, pick.name, c.title)
  const name = c.title || 'this chat'
  const label = labelOf(pick.name)
  const fit = phoneReopenable(c.id, c.title)
  const open = fit === 'ok' || fit === 'busy'
  const ok = await ui.confirm({
    title: 'Pin "' + name + '" to ' + label + '?',
    message: 'It uses ' + label + '\'s pinning login, a separate login that never signs out your other chats. ' +
      (open ? 'If the chat is replying, it finishes first, then reopens on ' + label + '.'
        : fit === 'unsure' ? unsureLine(c.title, label)
          : 'It opens on ' + label + ' the next time you open it.'),
    confirmLabel: open ? 'Pin and reopen' : 'Pin',
  })
  if (!ok) return
  const r = await applyChatPin(c.id, pick.name, c.title, { reopen: fit !== 'closed', safe: true })
  if (r.state === 'pinned') notify('info', '"' + name + '" is pinned to ' + label + '. It opens on ' + label + ' the next time you open it.')
  else if (r.state === 'needs-reopen') {
    notify('info', chatTabs(c.title).length ? pinUnsureText('"' + name + '"', label)
      : '"' + name + '" is pinned to ' + label + '. It\'s running, but not in a tab here, so it keeps its current login until you reopen it: it moves to ' + label + ' then.')
  }
}

function pinUnsureText(chat, label) {
  return chat + ' is pinned to ' + label + ', but VS Code couldn\'t be sure which open tab is it, so it wasn\'t reopened. ' +
    'Reopen it by hand: it moves to ' + label + ' then.'
}

function unsureLine(title, to) {
  return chatTabs(title).length ? 'VS Code can\'t be sure which open tab is it, so it isn\'t reopened. Reopen it by hand: it runs on ' + to + ' then.'
    : 'It\'s running, but not in a tab here (another window?), so it keeps its current login until you reopen it: it runs on ' + to + ' then.'
}

function unpinUnsureText(chat, to) {
  return chat + ' is unpinned, but VS Code couldn\'t be sure which open tab is it, so it wasn\'t reopened. ' +
    'Reopen it by hand: it runs on ' + to + ' then.'
}

async function moveByHandLive(id, name, title, why) {
  await linkChatsNow()
  const seats = seatOf(id)
  if (!seats) { notFoundOnce(id, name, title); return { ok: false } }
  if (!pinningWorks(name)) return { ok: false }
  const before = chatPins.read(root()).find((p) => p.id === id)
  const r = await turnSeat(seats, name, why || 'by hand')
  if (!r.ok) { log('chat pins: couldn\'t move "' + (title || id) + '" to "' + name + '" without a restart (' + r.reason + '); it is reopened instead'); return { ok: false } }
  const p = await applyChatPin(id, name, title, { reopen: false, quiet: true })
  if (!p.ok) pinNotSaved(title || 'the chat', name)
  waitingChats.delete(id)
  settleSaid.delete(id)
  log('chat pins: ' + (before ? 'moved "' : 'pinned "') + (title || id) + '" to "' + name + '" without a restart' + (seats.some((x) => x.linked) ? ' (found it by its process)' : ''))
  return { ok: true }
}

const notFoundSaid = new Set()
function notFoundOnce(id, name, title) {
  const key = id + '|' + name
  if (notFoundSaid.has(key)) return
  notFoundSaid.add(key)
  log('chat pins: "' + (title || id) + '" isn\'t running in a process the Switcher can find, so it moves to "' + name + '" when it next starts')
}

async function applyChatPin(id, name, title, o) {
  const opt = o || {}
  const before = chatPins.read(root()).find((p) => p.id === id)
  try { await chatPins.setAsync(root(), id, name, title) } catch (e) { log('chat pins: ' + (e && e.message)); return { ok: false, state: 'failed' } }
  if (!(await syncPins())) {
    try {
      if (before) await chatPins.setAsync(root(), id, before.name, before.title)
      else await chatPins.removeAsync(root(), id)
    } catch (e) { log('chat pins: putting the pin back: ' + (e && e.message)) }
    await syncPins(); refreshAll()
    if (wrapperGone && Date.now() - wrapperGoneSaidAt > 10000) sayWrapperGone()
    return { ok: false, state: 'failed' }
  }
  refreshAll()
  if (opt.reopen) return reopenWhenIdle(id, title, name, opt)
  return { ok: true, state: 'pinned' }
}

const waitingChats = new Map()

function chatBusy(id) {
  try { return busySessions().has(id) } catch { return false }
}

async function reopenWhenIdle(id, title, name, o) {
  const quiet = !!(o && o.quiet)
  const safe = !!(o && o.safe)
  const label = labelOf(name)
  const fit = safe ? phoneReopenable(id, title) : chatBusy(id) ? 'busy' : 'ok'
  if (fit === 'closed') return { ok: true, state: 'pinned' }
  if (fit === 'unsure') return { ok: true, state: 'needs-reopen' }
  if (fit === 'busy') {
    waitingChats.set(id, { name, title, safe })
    scheduleLoginWatch()
    if (!quiet) notify('info', '"' + (title || 'The chat') + '" is pinned to ' + label + '. Claude is still replying, so it moves to ' + label +
      ' when this reply finishes. To move it now, use Reopen now in the Pinned list.')
    return { ok: true, state: 'waiting' }
  }
  waitingChats.delete(id)
  if (!(await reopenChat(id, title))) return { ok: true, state: 'needs-reopen' }
  if (!quiet) notify('info', '"' + (title || 'The chat') + '" is pinned to ' + label + ' and reopened on it. It runs on ' + label + '\'s pinning login from now on.')
  return { ok: true, state: 'reopened' }
}

let settlingChats = false
async function settleWaitingChats() {
  if (settlingChats) return
  settlingChats = true
  try { await settleWaitingChatsNow(); if (takeouts.size) await settleTakeouts() } finally { settlingChats = false }
}

async function settleWaitingChatsNow() {
  for (const [id, w] of [...waitingChats]) {
    if (w.safe) { await settleFromPhone(id, w); continue }
    if (w.takeout || w.unpinned) {
      if (chatBusy(id)) continue
      waitingChats.delete(id)
      const to = w.unpinned ? fallbackAccount(id).label : 'the active account'
      if (await reopenChat(id, w.title)) notify('info', '"' + (w.title || 'The chat') + '" finished its reply and reopened on ' + to + '.')
      continue
    }
    const pin = chatPins.read(root()).find((p) => p.id === id)
    if (!pin) { waitingChats.delete(id); continue }
    if (chatBusy(id)) continue
    waitingChats.delete(id)
    if (await reopenChat(id, w.title)) {
      notify('info', '"' + (w.title || 'The chat') + '" finished its reply and reopened on ' + labelOf(pin.name) + '. It runs on ' +
        labelOf(pin.name) + '\'s pinning login from now on.')
    }
    refreshAll()
  }
}

async function settleFromPhone(id, w) {
  const pin = chatPins.read(root()).find((p) => p.id === id)
  if (!w.unpinned && !pin) { waitingChats.delete(id); return }
  const title = liveTitle(id, w.title)
  const fit = phoneReopenable(id, title)
  if (fit === 'busy') return
  waitingChats.delete(id)
  const to = w.unpinned ? fallbackAccount(id).label : labelOf(pin.name)
  const chat = '"' + (title || 'The chat') + '"'
  if (fit === 'ok') {
    if (await reopenChat(id, title)) notify('info', chat + ' finished its reply and reopened on ' + to + '.')
  } else if (fit === 'unsure') {
    notify('info', chat + ' finished its reply, but another open chat could be the one in its tab, so it wasn\'t reopened, to be sure the right one ' +
      'restarts. Close it, then open it again from Claude Code\'s past conversations: it starts on ' + to + ' then.')
  }
  refreshAll()
}

async function reopenNow(id) {
  const pin = chatPins.read(root()).find((p) => p.id === id)
  if (!pin) return
  waitingChats.delete(id)
  if (await reopenChat(id, pin.title)) notify('info', '"' + (pin.title || 'The chat') + '" reopened on ' + labelOf(pin.name) + '. The reply it was writing stopped part-way, so ask it to carry on if you need the rest.')
}

async function movePin(m) {
  const to = typeof m.to === 'string' && store.validName(m.to) && profilesLib.exists(root(), m.to) ? m.to : null
  if (!to || (!pinningReady(to) && !passReady(to))) return
  if (typeof m.id === 'string' && chatPins.validId(m.id)) {
    const pin = chatPins.read(root()).find((p) => p.id === m.id)
    if (!pin || pin.name === to) return
    if ((await moveByHandLive(m.id, to, pin.title)).ok) {
      notify('info', '"' + (pin.title || 'The chat') + '" moved to ' + labelOf(to) + '. It carried on without restarting.')
      return
    }
    try { await chatPins.setAsync(root(), m.id, to, pin.title) } catch (e) {
      log('chat pins: ' + (e && e.message))
      notify('warn', 'Couldn\'t pin "' + (pin.title || 'the chat') + '" to ' + labelOf(to) + ': ' + (e && e.message))
      return
    }
    await syncPins()
    refreshAll()
    if (wrapperGone) { notify('info', '"' + (pin.title || 'The chat') + '" is pinned to ' + labelOf(to) + ' once pins are back. ' + PINS_PAUSED); return }
    const r = await reopenWhenIdle(m.id, pin.title, to, { safe: true })
    if (r.state === 'needs-reopen') notify('info', pinUnsureText('"' + (pin.title || 'The chat') + '"', labelOf(to)))
    else if (r.state === 'pinned') notify('info', '"' + (pin.title || 'The chat') + '" is pinned to ' + labelOf(to) + ' now.')
  } else if (typeof m.folder === 'string' && store.getPin(root(), m.folder)) {
    store.setPin(root(), m.folder, to)
    repin()
    if (wrapperGone) notify('info', '"' + path.basename(m.folder) + '" is pinned to ' + labelOf(to) + ' once pins are back. ' + PINS_PAUSED)
    else notify('info', '"' + path.basename(m.folder) + '" is pinned to ' + labelOf(to) + ' now. New chats there run on it; chats already open move when you reopen them.')
  }
}

async function unpinChat(id, o) {
  const opt = o || {}
  const pin = chatPins.read(root()).find((p) => p.id === id)
  if (!pin || !(await chatPins.removeAsync(root(), id))) return null
  waitingChats.delete(id)
  await syncPins()
  refreshAll()
  const live = await unpinLive(id, pin.title)
  if (live) {
    if (!opt.quiet) notify('info', '"' + (pin.title || 'The chat') + '" is unpinned and moved to ' + live.label + '. It carried on without restarting.')
    return { ok: true, state: 'unpinned', reopened: false, waiting: false, moved: true, to: live.label }
  }
  if (!opt.quiet) notify('info', '"' + (pin.title || 'The chat') + '" is unpinned. It runs on ' + fallbackAccount(id).label + ' the next time it opens.')
  if (!opt.reopen) return { ok: true, state: 'unpinned', reopened: false, waiting: false }
  const title = liveTitle(id, pin.title)
  const fit = opt.safe ? phoneReopenable(id, title) : chatBusy(id) ? 'busy' : 'ok'
  if (fit === 'busy') {
    waitingChats.set(id, { name: null, title, unpinned: true, safe: !!opt.safe })
    scheduleLoginWatch()
    return { ok: true, state: 'unpinned', reopened: false, waiting: true }
  }
  if (fit !== 'ok') return { ok: true, state: fit === 'unsure' ? 'needs-reopen' : 'unpinned', reopened: false, waiting: false }
  const reopened = await reopenChat(id, title, { quiet: !!opt.quiet })
  return { ok: true, state: reopened ? 'unpinned' : 'needs-reopen', reopened, waiting: false }
}

function unpinLivePlan(id) {
  if (!pocketsLib()) return null
  const handles = seatOf(id)
  if (!handles || !handles.length || handles.some((x) => !isPocket(x))) return null
  const fb = fallbackAccount(id)
  let to = fb.folder ? fb.name : null
  if (!to) { try { to = profilesLib.activeProfile(root()) || null } catch { to = null } }
  return to && store.validName(to) ? { to, follow: !fb.folder, pockets: handles } : null
}

async function unpinLive(id, title) {
  await linkChatsNow()
  const plan = unpinLivePlan(id)
  const p = pocketsLib()
  if (!plan || !p) return null
  let r = null
  try { r = await p.move(root(), plan.pockets.map((x) => x.id), plan.to, { follow: plan.follow, log: (m) => log('pockets: ' + m) }) } catch (e) { r = { ok: false, reason: 'error', detail: e && e.message } }
  if (!r || !(r.ok || r.reason === 'same')) {
    log('chat pins: couldn\'t move "' + (title || id) + '" to "' + plan.to + '" without a restart (' + ((r && r.reason) || 'error') + '); it is reopened instead')
    return null
  }
  if (r.ok) { tellUnapprovedMoves(plan.pockets.map((x) => x.account), plan.to); syncTerminalChats('unpinned') }
  log('chat pins: unpinned "' + (title || id) + '" and moved it to "' + plan.to + '"' + (plan.follow ? ', where it follows the live account,' : ' (its folder\'s account)') + ' without a restart')
  return { to: plan.to, label: labelOf(plan.to) }
}

async function confirmUnpinChat(id) {
  const pin = chatPins.read(root()).find((p) => p.id === id)
  if (!pin) return
  const title = liveTitle(id, pin.title)
  const name = title || 'this chat'
  const to = fallbackAccount(id).label
  const fit = phoneReopenable(id, title)
  const open = fit === 'ok' || fit === 'busy'
  await linkChatsNow()
  const live = !!unpinLivePlan(id)
  const ok = await ui.confirm({
    title: 'Unpin "' + name + '"?',
    message: 'It goes back to ' + to + '. ' +
      (live ? 'It moves now, without restarting, even if it is replying.'
        : open ? 'If the chat is replying, it finishes first, then reopens on ' + to + '.'
          : fit === 'unsure' ? unsureLine(title, to)
            : 'It opens on ' + to + ' the next time you open it.'),
    confirmLabel: open && !live ? 'Unpin and reopen' : 'Unpin',
  })
  if (!ok) return
  const r = await unpinChat(id, { reopen: fit !== 'closed', quiet: true, safe: true })
  if (!r) return
  const chat = '"' + (title || 'The chat') + '"'
  if (r.moved) {
    notify('info', chat + ' is unpinned and moved to ' + r.to + '. It carried on without restarting.')
  } else if (r.waiting) {
    notify('info', chat + ' is unpinned. Claude is still replying, so it reopens on ' + to + ' when this reply finishes. ' +
      'Reopen now moves it at once, but the reply stops part-way.', 'Reopen now')
      .then((b) => {
        const w = waitingChats.get(id)
        if (b !== 'Reopen now' || !w || !w.unpinned) return
        waitingChats.delete(id)
        const now = phoneReopenable(id, liveTitle(id, w.title))
        if (now !== 'ok' && now !== 'busy') { if (now === 'unsure') notify('info', unpinUnsureText(chat, to)); return }
        return reopenChat(id, w.title).then((done) => { if (done) notify('info', chat + ' reopened on ' + to + '. The reply it was writing stopped part-way, so ask it to carry on if you need the rest.') })
      }, () => {})
  } else if (r.reopened) {
    notify('info', chat + ' is unpinned and reopened on ' + to + '. It runs on ' + to + ' from now on.')
  } else if (r.state === 'needs-reopen') {
    notify('info', chatTabs(title).length ? unpinUnsureText(chat, to)
      : chat + ' is unpinned. It\'s running, but not in a tab here, so it keeps its current login until you reopen it: it runs on ' + to + ' then.')
  } else {
    notify('info', chat + ' is unpinned. It opens on ' + to + ' the next time you open it.')
  }
}

function fallbackAccount(id) {
  let lines = []
  try { lines = fs.readFileSync(chatPins.wrapperFile(root()), 'utf8').split(/\r?\n/).filter((l) => !l.startsWith('chat\t')) } catch { lines = [] }
  let name = null
  try { name = lines.length ? chatPins.pinFor(lines, id, chatCwd(id)) : null } catch { name = null }
  if (name) return { name, label: labelOf(name), folder: true }
  let active = null
  try { active = profilesLib.activeProfile(root()) || null } catch { active = null }
  return { name: active || null, label: active ? labelOf(active) : 'the active account', folder: false }
}

function chatCwd(id) {
  const live = liveSessions().get(id)
  if (live && live.cwd) return live.cwd
  let fd
  try {
    const f = chatPins.chatFile(path.join(windowsLib.claudeDir(), 'projects'), id)
    if (!f) return null
    fd = fs.openSync(f, 'r')
    const buf = Buffer.alloc(64 * 1024)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(buf.toString('utf8', 0, n))
    return m ? JSON.parse('"' + m[1] + '"') : null
  } catch { return null } finally { if (fd !== undefined) try { fs.closeSync(fd) } catch {  } }
}

function phoneReopenable(id, title) {
  const live = liveSessions()
  const me = live.get(id)
  if (!me) return 'closed'
  const tabs = chatTabs(title)
  if (tabs.length !== 1) return 'unsure'
  for (const [sid, s] of live) {
    if (sid === id) continue
    const other = liveTitle(sid, s.name)
    if (other && tabs.some((t) => chatPins.tabMatches(t.label, other))) return 'unsure'
  }
  return me.status === 'idle' ? 'ok' : 'busy'
}

const REQUESTS_PER_TICK = 5

let requestsRunning = false
async function requestsTick() {
  if (requestsRunning) return
  requestsRunning = true
  try {
    let done = 0
    for (const r of requestsLib.pending(root())) {
      if (done >= REQUESTS_PER_TICK) break
      const title = requestsLib.validSession(r.sessionId) ? chatTitleOf(r.sessionId) : null
      const fit = title ? phoneReopenable(r.sessionId, title) : 'closed'
      const here = fit === 'ok' || fit === 'busy'
      if (!here && r.ageMs < requestsLib.CLAIM_ANY_MS) continue
      const req = requestsLib.claim(root(), r.id)
      if (!req) continue
      done++
      try {
        let res
        try { res = await handleRequest(req, here) } catch (e) {
          log('phone request: ' + (e && e.message))
          res = { ok: false, state: 'failed', text: 'The Switcher couldn\'t do this: ' + ((e && e.message) || e) }
        }
        requestsLib.finish(root(), r.id, res)
      } catch (e) { log('phone request: answering: ' + (e && e.message)) }
    }
    requestsLib.sweep(root())
  } catch (e) { log('phone requests: ' + (e && e.message)) } finally { requestsRunning = false }
}

async function handleRequest(req, here) {
  const c = requestsLib.check(root(), req)
  if (!c.ok) return { ok: false, state: 'failed', text: c.text }
  const id = req.sessionId
  const title = chatTitleOf(id)
  const chat = '"' + (title || 'The chat') + '"'
  const openElsewhere = !here && liveSessions().has(id)
  if (req.kind === 'unpinChat') {
    const r = await unpinChat(id, { reopen: here, quiet: true, safe: true })
    if (!r) return { ok: true, state: 'unpinned', text: chat + ' wasn\'t pinned.' }
    const state = openElsewhere && !r.moved ? 'needs-reopen' : r.state
    const fb = fallbackAccount(id)
    const to = fb.folder ? fb.label + ' (its folder\'s account)' : fb.label
    notify('info', 'Unpinned ' + chat + ' from another device.' + (r.moved ? ' It moved to ' + r.to + ' without restarting.' : r.waiting ? ' It moves to ' + fb.label + ' when this reply finishes.' : ''))
    const text = r.moved ? chat + ' is unpinned and moved to ' + r.to + ' without restarting.'
      : state === 'needs-reopen' ? unpinUnsureText(chat, to)
      : r.waiting ? chat + ' is unpinned. It moves to ' + to + ' when its current reply finishes.'
        : r.reopened ? chat + ' is unpinned and reopened on ' + to + '.'
          : chat + ' is unpinned. It runs on ' + to + ' the next time it opens.'
    return { ok: true, state, text }
  }
  const name = req.account
  const label = labelOf(name)
  const current = chatPins.read(root()).find((p) => p.id === id)
  if (current && current.name === name && (!here || waitingChats.has(id))) {
    return waitingChats.has(id) ? { ok: true, state: 'waiting', text: chat + ' is already pinned to ' + label + ' and moves when its current reply finishes.' }
      : { ok: true, state: 'pinned', text: chat + ' is already pinned to ' + label + '.' }
  }
  if ((!current || current.name !== name) && (await moveByHandLive(id, name, title)).ok) {
    notify('info', (current ? 'Moved ' : 'Pinned ') + chat + ' to ' + label + ' from another device. It carried on without restarting.')
    return { ok: true, state: 'reopened', text: chat + (current ? ' moved to ' : ' is pinned to ') + label + ' without restarting.' }
  }
  const r = await applyChatPin(id, name, title, { reopen: here, quiet: true, safe: true })
  if (!r.ok && wrapperGone) return { ok: false, state: 'failed', text: 'Nothing was pinned. ' + WRAPPER_GONE_TEXT }
  if (!r.ok) return { ok: false, state: 'failed', text: 'Claude Code\'s "Claude Process Wrapper" setting couldn\'t be set (it may be set to another program), so nothing was pinned.' }
  if (openElsewhere && r.state === 'pinned') r.state = 'needs-reopen'
  notify('info', 'Pinned ' + chat + ' to ' + label + ' from another device.' + (r.state === 'waiting' ? ' It moves when this reply finishes.' : ''))
  const text = {
    pinned: chat + ' is pinned to ' + label + '. It moves to ' + label + ' the next time it opens.',
    waiting: chat + ' is pinned to ' + label + '. It moves when its current reply finishes.',
    reopened: chat + ' is pinned to ' + label + ' and reopened on it.',
    'needs-reopen': pinUnsureText(chat, label),
  }[r.state]
  return { ok: true, state: r.state, text }
}

async function reopenChat(id, savedTitle, o) {
  const title = liveTitle(id, savedTitle)
  const tabs = chatTabs(title)
  if (tabs.length > 1) {
    log('chat pins: not reopening "' + title + '": ' + tabs.length + ' open chats show that title')
    if (!(o && o.quiet)) notify('info', tabs.length + ' open chats are called "' + title + '", so the one that moved wasn\'t reopened, to be sure the right one ' +
      'restarts. Close it, then open it again from Claude Code\'s past conversations: it starts on its new account then.')
    return false
  }
  try {
    if (tabs.length) await vscode.window.tabGroups.close(tabs)
    log('chat pins: reopening "' + (title || id) + '" (' + tabs.length + ' tab' + (tabs.length === 1 ? '' : 's') + ' closed)')
  } catch (e) { log('reopen chat: closing its tab: ' + (e && e.message)) }
  await vscode.commands.executeCommand('claude-vscode.editor.open', id)
  markEarlyReopened(id)
  return true
}

function chatTabs(title) {
  const out = []
  if (!title || !vscode.window.tabGroups) return out
  for (const g of vscode.window.tabGroups.all) {
    for (const t of g.tabs) {
      const view = t.input && t.input.viewType
      if (typeof view === 'string' && /claudeVSCodePanel$/.test(view) && chatPins.tabMatches(t.label, title)) out.push(t)
    }
  }
  return out
}

async function unpinFolder(folder) {
  if (!folder || !store.getPin(root(), folder)) return
  store.setPin(root(), folder, null)
  repin()
  notify('info', '"' + path.basename(folder) + '" is unpinned. New chats there use the active account now; ' +
    'chats already open move to it when you reopen them.')
}

function sparesRoot() { return path.join(root(), 'spares') }

const SPARE_MAX_AGE_MS = LOGIN_TIMEOUT_MS + 5 * 60 * 1000

function destroySpare(dir) {
  try { credstore.remove(dir) } catch (e) { log('spare login cleanup (will retry): ' + (e && e.message)); return false }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) { log('spare folder cleanup: ' + (e && e.message)) }
  return true
}

function cleanupSpares() {
  let entries = []
  try { entries = fs.readdirSync(sparesRoot()) } catch { return 0 }
  let removed = 0
  for (const e of entries) {
    const dir = path.join(sparesRoot(), e)
    const owner = fsx.readJsonLoose(path.join(dir, 'owner.json'), null)
    let born = 0
    try { born = (owner && Number(owner.startedAt)) || fs.statSync(dir).mtimeMs } catch { continue }
    if (owner && fsx.pidAlive(owner.pid) && Date.now() - born < SPARE_MAX_AGE_MS) continue
    if (destroySpare(dir)) removed++
  }
  if (removed) log('removed ' + removed + ' unfinished login(s) for another PC')
  return removed
}

async function askPassphrase(title) {
  const first = await ui.input({
    title: title || 'Passphrase for the login file',
    prompt: 'You will type this again on the other PC to import it. At least ' + moveLib.MIN_PASSPHRASE + ' characters.',
    password: true, ignoreFocusOut: true,
    validateInput: (v) => (v && v.length >= moveLib.MIN_PASSPHRASE ? null : 'Use at least ' + moveLib.MIN_PASSPHRASE + ' characters.'),
  })
  if (!first) return null
  const again = await ui.input({
    title: title || 'Passphrase for the login file',
    prompt: 'Type it once more.', password: true, ignoreFocusOut: true,
  })
  if (again === undefined) return null
  if (again !== first) {
    notify('warn', "The two passphrases didn't match, so nothing was made. Try again whenever you like.")
    return null
  }
  return first
}

async function makeSpareLogin(nameArg) {
  const name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg) ? nameArg : null
  if (!name) return false
  const meta = profilesLib.readMeta(root(), name) || {}
  const expected = meta.email || null
  const label = labelOf(name)

  const go = await notify('info', 
    'Make a separate login for "' + label + '" to take to another PC?',
    { modal: true, detail: 'You will sign in to ' + (expected || 'the account') + ' once more in the browser, ' +
      'so you need its login or a code from its owner. The new login goes into a passphrase-protected file. ' +
      'This PC keeps its own login for "' + label + '", and nothing here changes.\n\n' +
      'Like any login, it lasts about four weeks from today, even while it sits in the file.' },
    'Continue')
  if (go !== 'Continue') return false

  const passphrase = await askPassphrase()
  if (!passphrase) return false

  const target = await vscode.window.showSaveDialog({
    title: 'Save the login for another PC',
    saveLabel: 'Save login file',
    defaultUri: vscode.Uri.file(path.join(os.homedir(), name + '-login.move')),
    filters: { 'Account move file': ['move'] },
  })
  if (!target) return false

  fs.mkdirSync(sparesRoot(), { recursive: true })
  const dir = fs.mkdtempSync(path.join(sparesRoot(), name + '-' + process.pid + '-'))
  store.lockdown(dir)
  fsx.writeJsonAtomic(path.join(dir, 'owner.json'), { pid: process.pid, startedAt: Date.now() })
  let term = null
  try {
    const startedAt = Date.now()
    term = launchTerminal('Claude login for another PC: ' + label, dir,
      loginArgs(expected))
    if (!term) return false

    const res = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      cancellable: true,
      title: 'Signing in a login for another PC: "' + label + '"' + (expected ? ' (' + expected + ')' : '') +
        '. Finish in the browser; use a private window if it is signed in to another account.',
    }, (_progress, token) => watchLogin(dir, startedAt, token))
    finishLoginDir(dir)
    if (!res || !res.ok) {
      if (res && res.reason === 'timed out') notify('warn', 'Stopped waiting for the login for "' + label + '". Nothing was saved.')
      return false
    }

    let cfg = {}
    try { cfg = JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')) || {} } catch {  }
    const o = cfg.oauthAccount || {}
    const got = (res.status && res.status.email) || o.emailAddress || null
    if (expected && (!got || got.toLowerCase() !== expected.toLowerCase())) {
      await notify('warn', 'That signed in as ' + (got || 'an unknown account') + ', not ' + expected +
        ', so nothing was saved. Your browser probably reused another account. Try again in a private window signed in to ' +
        expected + '.', { modal: true })
      return false
    }
    const credentials = credstore.read(dir)
    if (!credentials || !credentials.claudeAiOauth || !credentials.claudeAiOauth.refreshToken) {
      throw new Error('the sign-in finished, but its login could not be read')
    }

    const identity = {}
    for (const k of profilesLib.IDENTITY_KEYS) if (cfg[k] !== undefined) identity[k] = cfg[k]
    const capturedAt = new Date().toISOString()
    const account = {
      name,
      payload: { credentials, identity, capturedAt },
      meta: { email: got || expected, org: o.organizationName || meta.org || null, subscription: o.seatTier || null,
        plan: profilesLib.planOf(o, credentials), loginExpiresAt: profilesLib.loginExpiresAt(credentials), capturedAt,
        accountUuid: o.accountUuid || meta.accountUuid || null },
      display: store.displayOf(root(), name),
      remote: store.getRemote(root(), name),
      artifacts: store.getArtifacts(root(), name),
    }
    const file = target.fsPath
    fsx.writeFileAtomic(file, moveLib.seal({ exportedAt: capturedAt, kind: 'login-for-another-pc', accounts: [account] }, passphrase),
      { mode: 0o600, forceMode: true, fsync: true })
    const back = moveLib.open(fs.readFileSync(file, 'utf8'), passphrase)
    if (!back.accounts || !back.accounts[0] ||
      back.accounts[0].payload.credentials.claudeAiOauth.refreshToken !== credentials.claudeAiOauth.refreshToken) {
      throw new Error("the file didn't read back correctly")
    }
    log('made a login for another PC for "' + name + '"')
    notify('info', 'Saved a separate login for "' + label + '" to ' + file + '. ' +
      importHint() + ' It lasts about four weeks from today.')
    return true
  } finally {
    if (term) { try { term.dispose() } catch {  } }
    destroySpare(dir)
  }
}

function importHint() {
  return editionLib.hasFeature(edition, 'transfer')
    ? 'On the other PC, open Claude Accounts → Add account → Import from a move file, type the same passphrase, then delete the file.'
    : 'On the other PC, import it with move-accounts.js and the same passphrase, then delete the file.'
}

function downloadsDir() {
  const d = path.join(os.homedir(), 'Downloads')
  return fs.existsSync(d) ? d : os.homedir()
}

function revealFile(file) {
  vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file)).then(() => {}, () => {})
}

async function moveToAnotherPC(nameArg) {
  const name = typeof nameArg === 'string' && profilesLib.exists(root(), nameArg) ? nameArg : null
  if (!name) return false
  const label = labelOf(name)
  if (profilesLib.activeProfile(root()) === name) {
    await notify('warn', '"' + label + '" is the account Claude Code is using now, so it can\'t leave this PC yet.',
      { modal: true, detail: 'Switch to another account first, then move it.' })
    return false
  }
  const go = await notify('warn', 'Move "' + label + '" to another PC?', {
    modal: true,
    detail: 'It will be removed from this PC as soon as the file is saved. To use it here again later, sign in again, ' +
      'or move it back from the other PC.\n\nTo keep it here as well, use "Make a login for another PC…" instead.',
  }, 'Move it')
  if (go !== 'Move it') return false

  const passphrase = await askPassphrase('Passphrase for the move file')
  if (!passphrase) return false
  const target = await vscode.window.showSaveDialog({
    title: 'Save "' + label + '" for the other PC',
    saveLabel: 'Save and remove from this PC',
    defaultUri: vscode.Uri.file(path.join(downloadsDir(), name + '.move')),
    filters: { 'Account move file': ['move'] },
  })
  if (!target) return false

  const res = await transferLib.exportAccounts(root(), [name], passphrase, target.fsPath, { overwrite: true })
  try { store.setArtifacts(root(), name, 'on') } catch (e) { log('artifacts pref: ' + e.message) }
  log('moved "' + name + '" out of this PC')
  refreshAll()
  notify('info', 'Moved "' + label + '" out of this PC, into ' + res.file + '. ' + importHint(), 'Show file')
    .then((pick) => { if (pick === 'Show file') revealFile(res.file) }, () => {})
  return true
}

async function importFromFile() {
  const sel = await vscode.window.showOpenDialog({
    title: 'Import accounts from a move file',
    openLabel: 'Import',
    canSelectMany: false,
    defaultUri: vscode.Uri.file(downloadsDir()),
    filters: { 'Account move file': ['move'] },
  })
  if (!sel || !sel[0]) return false
  const file = sel[0].fsPath
  if (transferLib.wasImported(file)) {
    notify('warn', path.basename(file) + ' was imported once already. A login can only be used on one PC; ' +
      'ask for a new file instead.')
    return false
  }

  let read = null
  for (;;) {
    const passphrase = await ui.input({
      title: 'Passphrase for ' + path.basename(file),
      prompt: 'The passphrase chosen when the file was made.',
      password: true, ignoreFocusOut: true,
    })
    if (!passphrase) return false
    try {
      read = transferLib.readFile(file, passphrase)
      break
    } catch (e) {
      if (e.code !== 'EPASSPHRASE') throw e
      if ((await notify('warn', e.message, 'Try again')) !== 'Try again') return false
    }
  }

  const replace = new Set()
  const names = transferLib.importNames(root(), read.accounts)
  for (const a of read.accounts) {
    if (transferLib.planFor(root(), a, read.exportedAt, { names }).action !== 'replace') continue
    const ok = await notify('warn', '"' + a.name + '" is already saved here. Replace its login with the one in the file?',
      { modal: true, detail: 'Do this when the one here has expired. The login saved here is kept in backups.' }, 'Replace')
    if (ok === 'Replace') replace.add(a.name)
  }

  const res = await transferLib.importAccounts(root(), read, { replace })
  const got = res.added.concat(res.replaced)
  const skipped = res.skipped.map((s) => s.name + ' (' + s.reason + ')').join(', ')
  if (!got.length) {
    notify('warn', 'Nothing was imported from ' + path.basename(file) + (skipped ? ': ' + skipped + '.' : '.'))
    return false
  }
  const used = transferLib.markImported(file) || file
  log('imported ' + got.join(', ') + ' from a move file')
  passesNow(got)
  approveMovesSoon()
  for (const r of res.renamed || []) log('imported "' + r.from + '" as "' + r.to + '": its name is one Windows programs can\'t use')
  refreshAll()
  notify('info', 
    (res.added.length ? 'Added ' + res.added.map(labelOf).join(', ') + '. ' : '') +
    (res.replaced.length ? 'Replaced the login for ' + res.replaced.map(labelOf).join(', ') + '. ' : '') +
    (skipped ? 'Skipped ' + skipped + '. ' : '') +
    'Delete ' + used + ' now: it holds these logins until you do.',
    'Delete file', 'Show file')
    .then((pick) => {
      if (pick === 'Delete file') { try { fs.rmSync(used, { force: true }) } catch (e) { log('delete move file: ' + e.message) } }
      else if (pick === 'Show file') revealFile(used)
    }, () => {})
  return true
}

function windowLoginNames() {
  try {
    return fs.readdirSync(windowsLib.windowsRoot(root()))
      .filter((n) => store.validName(n) && fs.statSync(windowsLib.windowDir(root(), n)).isDirectory())
  } catch { return [] }
}

async function forgetWindowLogin(nameArg) {
  const names = windowLoginNames()
  let name = typeof nameArg === 'string' && names.includes(nameArg) ? nameArg : null
  if (!name) {
    if (!names.length) {
      notify('info', 'No window logins yet.')
      return
    }
    const pick = await ui.pick(names.map((n) => {
      const id = windowsLib.identity(root(), n)
      return { label: labelOf(n), description: id && id.email ? id.email : undefined, name: n }
    }), { placeHolder: 'Forget which window login?' })
    if (!pick) return
    name = pick.name
  }
  if (pinState && pinState.source === 'launch' && pinState.name === name) {
    notify('warn', 'This window was started with that window login. Forget it from another window.')
    return
  }
  const confirm = await ui.confirm({ title: 'Forget the old window login for ' + labelOf(name) + '?',
    message: 'Pins no longer use it: they use this account’s pinning login. Your chats, your pins and the account saved in the switcher are not affected.',
    confirmLabel: 'Forget' })
  if (!confirm) return
  const kept = windowsLib.remove(root(), name)
  refreshAll()
  const keptNote = typeof kept === 'string' && kept.includes(path.join(root(), 'backups'))
    ? ' Its own files (like a CLAUDE.md or settings made in that window) are kept in ' + kept + '.' : ''
  notify('info', 'Forgot the old window login for "' + labelOf(name) + '".' + keptNote)
}

function privateFiles() {
  const p = profilesLib.paths()
  return [p.claudeJson, path.join(p.claudeDir, 'settings.json')]
}

function looseFiles() { return privateFiles().filter((f) => fsx.othersCanRead(f)) }

function makePrivate(files) {
  const done = []
  for (const f of files) {
    try { fs.chmodSync(fsx.writeTarget(f), 0o600); done.push(f) } catch (e) { log('chmod ' + f + ': ' + (e && e.message)) }
  }
  return done
}

async function offerPrivateFiles(context, always) {
  const loose = looseFiles()
  if (!loose.length) return
  const key = 'claudeswitcher.dontAskPrivateFiles'
  if (!always && context && context.globalState && context.globalState.get(key)) return
  const names = loose.map((f) => f.replace(os.homedir(), '~')).join(' and ')
  const choice = await notify('warn', 
    names + ' can be read by other users on this computer. They can hold ' +
    'MCP server tokens and API keys. Make ' + (loose.length > 1 ? 'them' : 'it') + ' private (only you can read it)?',
    'Make Private', ...(always ? [] : ["Don't Ask Again"]))
  if (choice === 'Make Private') {
    const done = makePrivate(loose)
    notify('info', done.length === loose.length ? 'Done: only you can read them now.'
      : "Some couldn't be changed; Show Status has the details.")
  } else if (choice === "Don't Ask Again" && context && context.globalState) {
    await context.globalState.update(key, true)
  }
}

function removeStaleTemps() {
  const p = profilesLib.paths()
  let n = 0
  n += fsx.removeStaleTemps(path.dirname(p.claudeJson), ['.claude.json'])
  n += fsx.removeStaleTemps(p.claudeDir, ['settings.json', '.credentials.json'])
  n += fsx.removeStaleTempsDeep(root(), 3)
  const old = path.join(root(), 'registry.json.tmp')
  try { if (Date.now() - fs.statSync(old).mtimeMs > 60000) { fs.rmSync(old, { force: true }); n++ } } catch {  }
  if (n) log('removed ' + n + ' temp file(s) left by interrupted writes')
  return n
}

async function showStatus() {
  output.show(true)
  output.appendLine('')
  output.appendLine('=== Claude accounts ===')
  output.appendLine('edition: ' + edition + (version ? '  v' + version : ''))
  output.appendLine('platform: ' + process.platform + '  ·  saved-account encryption: ' + secretsLib.describe())
  output.appendLine('live login read from: ' + credstore.describe(null))
  output.appendLine('root: ' + root())
  const regErr = store.registryError(root())
  if (regErr) output.appendLine('REGISTRY ERROR: ' + regErr)
  for (const g of profilesLib.duplicates(root())) {
    output.appendLine('SAVED TWICE (one account, several names; forget all but one): ' + g.join(', '))
  }
  const loose = looseFiles()
  if (loose.length) {
    output.appendLine('READABLE BY OTHER USERS: ' + loose.join(', '))
    offerPrivateFiles(null, true).catch(() => {})
  }

  const active = profilesLib.activeProfile(root())
  const st = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Checking Claude accounts...' },
    () => Promise.resolve(claude.authStatus(profilesLib.paths().claudeDir)))
  output.appendLine('live login: ' + (st.ok
    ? (st.loggedIn ? 'signed in' : 'SIGNED OUT') + '  ' +
      [st.email, st.orgName ? '(' + st.orgName + ')' : null].filter(Boolean).join(' ')
    : 'ERROR: ' + st.error))
  const liveUsage = usageLib.readBest(root(), null, { skipClaude: claudeCacheMixed() })
  output.appendLine('usage: ' + (usageLib.compactText(liveUsage) || 'n/a') +
    (liveUsage && liveUsage.stale && liveUsage.fetchedAtMs ? '  (old: as of ' + new Date(liveUsage.fetchedAtMs).toISOString() + ')' : ''))
  output.appendLine('saved accounts:')
  const saved = profilesLib.list(root())
  if (!saved.length) output.appendLine('   (none saved yet)')
  for (const prof of saved) {
    output.appendLine(' ' + (prof.name === active ? '*' : ' ') + ' ' + prof.name.padEnd(16) +
      ' ' + [prof.email, prof.org].filter(Boolean).join('  ·  ') +
      (prof.capturedAt ? '   saved ' + new Date(prof.capturedAt).toISOString() : '') +
      (prof.needsLogin ? '   NEEDS SIGN-IN' : '') +
      (store.getRemote(root(), prof.name) === 'off' ? '   remote:off' : '') +
      (store.getArtifacts(root(), prof.name) === 'off' ? '   artifacts:off' : ''))
  }
  output.appendLine('(* = active)')
  output.appendLine('this window: ' + (pinnedHere()
    ? 'pinned to ' + pinState.name + ' (' + (pinState.source === 'pin' ? 'pinning login' : pinState.source) + ')'
    : pinState && pinState.problem === 'no-pinning' ? 'folder pinned to ' + pinState.name + ', which has no pinning login: active account' : 'active account'))
  const pinning = loginsLib.names(root()).filter((n) => pinningOf(n))
  output.appendLine('pinning logins: ' + (pinning.length ? pinning.map((n) => n + ' (until ' + new Date(pinningOf(n).expiresAt).toISOString().slice(0, 10) + ')').join(', ') : '(none)'))
  output.appendLine('chat pins: ' + chatPins.read(root()).length + '; wrapper: ' + (vscode.workspace.getConfiguration('claudeCode').get('claudeProcessWrapper') || 'off'))
  const pins = store.getPins(root())
  output.appendLine('folder pins: ' + (Object.keys(pins).length ? '' : '(none)'))
  for (const [folder, n] of Object.entries(pins)) output.appendLine('   ' + folder + '  ->  ' + n)
  const wl = windowLoginNames()
  output.appendLine('window logins: ' + (wl.length ? '' : '(none)'))
  for (const n of wl) {
    const id = windowsLib.identity(root(), n)
    output.appendLine('   ' + n.padEnd(16) + ' ' + (windowsLib.hasLogin(root(), n) ? 'signed in' : 'NOT signed in') +
      (id && id.email ? '  ' + id.email : '') + (windowsLib.linksHealthy(root(), n) ? '' : '   LINKS NEED REPAIR'))
  }
}

async function openConfigFile() {
  store.ensureRoot(root())
  const p = path.join(root(), 'registry.json')
  if (!fs.existsSync(p)) fsx.writeJsonAtomic(p, store.readRegistry(root()), { mode: 0o600, forceMode: true })
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(p))
  await vscode.window.showTextDocument(doc)
}

let usageFetchInFlight = false

const usagePausedUntil = new Map()
const DEFAULT_USAGE_PAUSE_MS = 5 * 60 * 1000

function minutesFrom(ms) { return Math.max(1, Math.ceil(ms / 60000)) }

async function refreshUsage() {
  if (usageFetchInFlight) return

  const cur = currentAccount()
  const pauseKey = cur.dir || DEFAULT_NAME
  const pausedFor = (usagePausedUntil.get(pauseKey) || 0) - Date.now()
  if (pausedFor > 0) {
    notify('info', 'Anthropic is rate-limiting usage checks for this ' +
      'account, so the meter is showing cached figures. Try again in about ' +
      minutesFrom(pausedFor) + ' min.')
    return
  }

  usageFetchInFlight = true
  const previousText = usageBar.text
  usageBar.text = '$(sync~spin) usage...'
  usageBar.tooltip = 'Fetching live usage from Anthropic...'

  try {
    const res = await liveLib.fetchUsage(cur.dir)
    if (res.ok) {
      usageLib.writeLiveCache(root(), cur.dir, res.utilization, res.loginExpiresAt)
      updateUsageBar()
      postState()
      log('live usage fetched for ' + (cur.name || 'default'))
    } else if (res.rateLimited) {
      const wait = res.retryAfterMs || DEFAULT_USAGE_PAUSE_MS
      usagePausedUntil.set(pauseKey, Date.now() + wait)
      usageBar.text = previousText
      updateUsageBar()
      log('usage rate-limited for ' + (cur.name || 'default') + '; pausing ' + Math.round(wait / 1000) + 's')
      notify('warn', 'Anthropic is rate-limiting usage checks for this account ' +
        'right now, which is common just after switching. The meter is showing cached figures; ' +
        'try again in about ' + minutesFrom(wait) + ' min.')
    } else {
      usageBar.text = previousText
      updateUsageBar()
      notify('warn', 
        'Couldn\'t fetch live usage: ' + res.reason + '. Showing the last figures we have for now.')
    }
  } catch (e) {
    usageBar.text = previousText
    updateUsageBar()
    notify('error', 'Usage refresh failed: ' + (e && e.message))
  } finally {
    usageFetchInFlight = false
  }
}

let panel = null
let view = null
let extensionPath = __dirname

function mediaDir() { return path.join(extensionPath, 'media') }

function codiconDir() {
  try {
    const d = path.join(vscode.env.appRoot, 'out', 'media')
    return fs.existsSync(path.join(d, 'codicon.ttf')) ? d : null
  } catch { return null }
}

function webviewOptions() {
  const roots = [vscode.Uri.file(mediaDir())]
  const cd = codiconDir()
  if (cd) roots.push(vscode.Uri.file(cd))
  return { enableScripts: true, localResourceRoots: roots }
}

function pageHtml(webview, layout) {
  const cd = codiconDir()
  return pageLib.render({
    cspSource: webview.cspSource,
    cssUri: String(webview.asWebviewUri(vscode.Uri.file(path.join(mediaDir(), 'accounts.css')))),
    jsUri: String(webview.asWebviewUri(vscode.Uri.file(path.join(mediaDir(), 'accounts.js')))),
    fontUri: cd ? String(webview.asWebviewUri(vscode.Uri.file(path.join(cd, 'codicon.ttf')))) : null,
    logoUri: String(webview.asWebviewUri(vscode.Uri.file(path.join(mediaDir(), 'icon.png')))),
    awaydeskUri: String(webview.asWebviewUri(vscode.Uri.file(path.join(mediaDir(), 'awaydesk.svg')))),
    layout,
  })
}

function safeUnseen() {
  try { return activityLib.unseen(root()) } catch { return 0 }
}

const pageAnswers = new Map()
const PAGE_ANSWER_MS = 60 * 1000
function pageAnswer(kind, name, fn) {
  const k = kind + ':' + name
  const hit = pageAnswers.get(k)
  const keep = process.platform === 'darwin' ? PAGE_ANSWER_MS : 0
  if (hit && (Date.now() - hit.at < keep || hit.build === pageBuild)) return hit.v
  const v = fn(name)
  pageAnswers.set(k, { v, at: Date.now(), build: pageBuild })
  return v
}
let pageBuild = 0

function pageState() {
  pageBuild++
  const contextOf = contextByAccount()
  const active = profilesLib.activeProfile(root())
  const rows = snapshotRows()
  const best = rows.length ? trackerLib.mostRoom(rows) : null
  const pins = store.getPins(root())
  const pinCount = (name) => Object.values(pins).filter((n) => n === name).length
  const windowNames = windowLoginNames()
  const here = firstFolder()
  const id = profilesLib.currentIdentity()
  const ac = store.getAutoContinue(root())
  let up = { main: null, pinned: null }
  let upKnown = true
  try { if (autoContinueOn()) up = explainLib.nextUp(rows, ac, { ready: (n) => pageAnswer('works', n, pinningWorks) }) } catch (e) { upKnown = false; log('next account: ' + (e && e.message)) }
  let closed = prefOf('dismissedNotes') || {}
  const dropped = upKnown ? explainLib.staleNextCloses(closed, up) : []
  if (dropped.length) {
    closed = { ...closed }
    for (const k of dropped) delete closed[k]
    setPref('dismissedNotes', closed).then(() => {}, () => {})
  }
  const nextFor = (name) => {
    const n = explainLib.nextOf(name, up)
    if (n.nextKey && closed[name + ':next'] === n.nextKey) n.next = { main: false, pinned: false, labels: [] }
    return n
  }
  const running = (() => { try { return runningOn() } catch { return new Map() } })()
  const keepAliveState = (() => { try { return autoLib.readState(root()).keepAlive || {} } catch { return {} } })()

  return {
    now: Date.now(),
    logUnseen: safeUnseen(),
    registryError: store.registryError(root()),
    pinsPaused: pinsPausedState(),
    duplicates: profilesLib.duplicates(root()).map((g) => g.map(labelOf)),
    edition,
    version,
    tracking: trackingEnabled(),
    updating: updatingAll || (trackerRunning && trackerManual),
    features: editionLib.featuresFor(edition),
    groups: store.getGroups(root()),
    shares: explainLib.sharesOf(ac),
    live: { email: (id && id.email) || null, saved: !!active, label: active ? labelOf(active) : null },
    window: {
      folder: here,
      pinnedTo: pinnedHere() ? pinState.name : null,
      pinnedLabel: pinnedHere() ? labelOf(pinState.name) : null,
      needsPinning: !!(pinState && pinState.source === 'pin' && !pinState.ready) ? labelOf(pinState.name) : null,
    },
    accounts: inOrder(profilesLib.list(root())).map((p) => {
      const r = rows.find((x) => x.name === p.name) || {}
      const disp = store.displayOf(root(), p.name)
      const hasWindowDir = windowNames.includes(p.name)
      const wid = hasWindowDir ? windowsLib.identity(root(), p.name) : null
      return {
        name: p.name,
        label: disp.label,
        icon: disp.icon,
        color: disp.color,
        email: p.email || null,
        org: p.org || null,
        active: p.name === active,
        mostRoom: !!(best && best.name === p.name),
        needsLogin: !!p.needsLogin,
        pinningOnly: p.pinningOnly === true,
        remoteOff: store.getRemote(root(), p.name) === 'off',
        artifactsOff: store.getArtifacts(root(), p.name) === 'off',
        starting: startingSessions.has(p.name),
        keepAlive: keepAliveOf(p.name, r, keepAliveState),
        read: readingsLib.readOf(r.readFail, r.fetchedAtMs),
        noAccess: readingsLib.noAccessOf(r.readFail),
        includeModels: !r.modelsOff && store.getIncludeModels(root(), p.name),
        groups: store.groupsOf(root(), p.name),
        ...nextFor(p.name),
        context: contextOf[p.name] || null,
        plan: profilesLib.planName(p.plan),
        orgId: orgOf(p.name),
        loginExpiresAt: loginExpiryOf(p.name, null, p.name === active),
        session: r.session || null,
        weekly: r.weekly || null,
        scoped: r.scoped || null,
        scopedAll: (r.scopedAll || []).filter((l) => l && l.model && l.model !== 'scoped'),
        noSession: !!r.noSession,
        fetchedAtMs: r.fetchedAtMs || null,
        extra: cardsLib.extraOf(r.extra),
        windowLogin: hasWindowDir ? (() => {
          const st = pageAnswer('window', p.name, (n) => windowsLib.loginState(root(), n))
          return { signedIn: st === 'yes', expired: st === 'expired', email: (wid && wid.email) || null }
        })() : null,
        pinCount: pinCount(p.name),
        pinning: pinningOf(p.name),
      }
    }),
    pins: Object.entries(pins).map(([folder, name]) => ({
      folder, name, label: labelOf(name), here: !!(here && store.pinKey(here) === folder), ready: pageAnswer('works', name, pinningWorks),
      running: !!(here && store.pinKey(here) === folder), account: name,
    })),
    chatPins: chatPins.read(root()).filter((p) => profilesLib.exists(root(), p.name))
      .map((p) => ({ id: p.id, name: p.name, label: labelOf(p.name), title: p.title, ready: !!p.terminal || pageAnswer('works', p.name, pinningWorks),
        waiting: waitingChats.has(p.id) && chatBusy(p.id),
        terminal: !!p.terminal,
        running: running.has(p.id),
        account: running.get(p.id) || p.name })),
    autoContinue: autoContinueOn() ? autoContinueState() : null,
    pinReady: pinReadyNames(),
    labels: autoContinueOn() && editionLib.hasFeature(edition, 'labels') ? { ...moveLabels(), all: store.allLabels(root()) } : null,
    prefs: allPrefs(),
    welcome: welcomeState(),
    checklist: checklistState(),
    update: updateNotice,
    whatsNew: whatsNewState(),
    remote: remoteState(),
  }
}

function settingsLine() {
  const ac = store.getAutoContinue(root())
  const model = modelNameShown()
  const ka = store.keepAliveNames(root()).filter((n) => profilesLib.exists(root(), n)).map(labelOf)
  const off = [...store.modelsOff(root())].filter((n) => profilesLib.exists(root(), n)).map(labelOf)
  return 'settings: auto-continue ' + (autoContinueOn() ? explainLib.sharesText(ac, model) + (ac.mode === 'off' ? '' : ', ' + (ac.pick === 'order' ? 'in your order' : 'most room first')) : 'not in this edition') +
    '; pinned chats: ' + (ac.pinned || 'move') + '; keep alive: ' + (ka.length ? ka.join(', ') : 'none') +
    (off.length ? '; ' + model + ' not counted: ' + off.join(', ') : '')
}

function modelNameShown() {
  try {
    for (const r of snapshotRows()) for (const l of r.scopedAll || []) if (l && l.model && l.model !== 'scoped') return l.model
  } catch {  }
  return 'Fable'
}

function autoContinueState() {
  const waiting = Object.entries(autoLib.readState(root()).stops)
    .filter(([, e]) => e.state === 'waiting' && e.resetAt)
    .map(([id, e]) => ({ id, title: String(e.title || 'A chat').slice(0, 60), at: clockText(e.resetAt), on: e.to ? labelOf(e.to) : null, pinned: !!e.pinned }))
  const pinnedReady = pinReadyNames()
  const now = Date.now()
  const noRoom = Object.values(autoLib.readState(root()).stops)
    .filter((e) => e && e.state === 'no-room' && now - (e.seenAt || 0) < 2 * LIVE_EVERY_MS + PACE_SLACK_MS && !(e.resetAt && e.resetAt <= now))
    .map((e) => ({ what: String(e.what || '').slice(0, 200), since: clockText(e.at || now), blocking: e.blocking ? String(e.blocking).slice(0, 80) : null }))
  return { ...store.getAutoContinue(root()), waiting, pinnedReady, noRoom }
}

function pinReadyNames() {
  return accountNames().filter((n) => pageAnswer('works', n, pinningWorks))
}

const AWAY_BEAT_MS = 60 * 1000

function windowPresent() {
  const st = vscode.window.state
  return !!(st && st.focused && st.active !== false)
}

function awayTick() {
  logFlush()
  try {
    if (!windowPresent()) return
    const back = activityLib.comeBack(root(), Date.now())
    if (back) showAway(back)
  } catch (e) { log('while you were away: ' + (e && e.message)) }
}

function showAway(back) {
  const entries = activityLib.awayEntries(activityLib.since(root(), back.from, back.to))
  if (!activityLib.awayLines(entries, clockText).length) return
  log('while you were away: ' + entries.length + ' entries since ' + new Date(back.from).toISOString())
  if (pageOnScreen()) {
    const away = { from: back.from, to: back.to, entries }
    for (const w of pageWebviews()) w.postMessage({ type: 'away', away }).then(() => {}, () => {})
    return
  }
  notify('info', activityLib.awayText(entries, back.from, back.to, clockText), 'See the full log', 'Dismiss').then(async (pick) => {
    try { activityLib.markSeen(root()) } catch {  }
    if (pick !== 'See the full log') { postState(); return }
    await openAccounts()
    const away = { from: back.from, to: back.to, entries }
    for (const w of pageWebviews()) w.postMessage({ type: 'away', away, open: true }).then(() => {}, () => {})
  }, () => {})
}

function postState() {
  const targets = []
  if (panel && panel.visible) targets.push(panel.webview)
  if (view && view.visible) targets.push(view.webview)
  if (!targets.length) return
  let state
  try { state = pageState() } catch (e) { log('page state: ' + (e && e.message)); return }
  for (const w of targets) w.postMessage({ type: 'state', state }).then(() => {}, () => {})
}

const UPDATE_TICK_MS = 60 * 60 * 1000
const UPDATE_FIRST_MS = 30 * 1000
const FALLBACK_ID = 'clumsyboss.account-switcher-claude-code'
let updateNotice = null
let updateRequest = null
let updateBusy = false
let whatsNewFirstInstall = false
let changelogText = null
const updateMemory = {}
let extensionsListOverride = null

function checkUpdatesOn() { return vscode.workspace.getConfiguration('claudeswitcher').get('checkForUpdates') !== false }
function extensionId() { return (extContext && extContext.extension && extContext.extension.id) || FALLBACK_ID }

function installInfoHere() {
  try {
    const gs = extContext && extContext.globalStorageUri && extContext.globalStorageUri.fsPath
    const file = extensionsListOverride || updatesLib.extensionsListFile(extensionPath || __dirname, gs)
    return updatesLib.installInfo(fs.readFileSync(file, 'utf8'), extensionId())
  } catch { return { found: false, pinned: false, source: null, version: null } }
}

function refreshUpdateNotice() {
  let n = null
  try {
    if (checkUpdatesOn()) {
      const st = updatesLib.readState(root())
      const opts = { enabled: true, wontUpdateItself: false, installed: null }
      if (updatesLib.newerSaved(st, version)) {
        const info = installInfoHere()
        opts.wontUpdateItself = updatesLib.autoUpdateOff(vscode.workspace.getConfiguration('extensions').get('autoUpdate')) || info.pinned
        opts.installed = info.found ? info.version : null
      }
      n = updatesLib.noticeFor(st, version, opts)
    }
  } catch (e) { log('update notice: ' + (e && e.message)) }
  const changed = JSON.stringify(n) !== JSON.stringify(updateNotice)
  updateNotice = n
  if (changed) { updateStatusBar(); postState() }
}

async function updateTick() {
  if (checkUpdatesOn()) {
    try { await updatesLib.check(root(), true, { request: updateRequest || undefined, log, memory: updateMemory }) } catch (e) { log('update check: ' + (e && e.message)) }
  }
  refreshUpdateNotice()
}

async function updateChoice(choice) {
  const n = updateNotice
  if (!n || n.restart) return
  if (choice === 'later') {
    updatesLib.later(root(), n.version)
    refreshUpdateNotice()
  } else if (choice === 'notes') {
    await vscode.env.openExternal(vscode.Uri.parse(updatesLib.releaseUrl(n.version)))
  } else if (choice === 'update') {
    if (updateBusy) return
    updateBusy = true
    try {
      const r = await updatesLib.runUpdate({
        executeCommand: (id, ...args) => vscode.commands.executeCommand(id, ...args),
        openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url)),
        installedVersion: () => { const i = installInfoHere(); return i.found ? i.version : null },
        id: extensionId(), target: n.version, current: version, log,
      })
      log('update: ' + r.done + (r.reason ? ' (' + r.reason + ')' : ''))
      notify(r.done === 'installed' ? 'info' : 'warn', r.message)
    } finally { updateBusy = false }
  }
}

let remotePlatform = null
let remoteWindowName = undefined
let remoteCtl = null
let remoteOpenPending = null
let remoteOpenAt = null
let remoteClock = null
const remoteReadyPages = new Set()
const REMOTE_OPENED_KEY = 'claudeswitcher.remoteOpenedOnInstall'
const REMOTE_OPEN_REASONS = Object.freeze(['installed', 'command'])
const REMOTE_OPEN_GAP = 5000
const REMOTE_OPEN_KEEP = 5 * 60000
const remoteNow = () => (remoteClock ? remoteClock() : Date.now())
const REMOTE_PAGE_TYPES = new Set(Object.keys(remoteLib.PAGE))

function remote() {
  if (!remoteCtl) {
    remoteCtl = remoteLib.create({
      platform: () => remotePlatform || process.platform,
      remoteName: () => (remoteWindowName !== undefined ? remoteWindowName : vscode.env && vscode.env.remoteName),
      getExtension: (id) => (vscode.extensions && vscode.extensions.getExtension ? vscode.extensions.getExtension(id) : undefined),
      onDidChange: (fn) => (vscode.extensions && vscode.extensions.onDidChange ? vscode.extensions.onDidChange(fn) : { dispose() {} }),
      execute: (id, ...args) => vscode.commands.executeCommand(id, ...args),
      version: version || require('./package.json').version,
      push: (s) => postRemote(s),
      log,
    })
  }
  return remoteCtl
}

function remoteState() {
  try { return remote().state() } catch (e) { log('remote access: ' + (e && e.message)); return null }
}

function postRemote(state, open) {
  const msg = { type: 'remote', remote: state }
  if (open) msg.open = open
  for (const w of pageWebviews()) w.postMessage(msg).then(() => {}, () => {})
}

function deliverRemoteOpen() {
  if (!remoteOpenPending) return
  if (remoteNow() - remoteOpenPending.at > REMOTE_OPEN_KEEP) { remoteOpenPending = null; return }
  const w = welcomeState()
  if (w && w.kind === 'install') return
  const ready = (panel && panel.visible && remoteReadyPages.has('tab')) || (view && view.visible && remoteReadyPages.has('sidebar'))
  if (!ready) return
  const reason = remoteOpenPending.reason
  remoteOpenPending = null
  postRemote(remoteState(), reason)
}

async function remoteOpenRequest(req) {
  const reason = req && typeof req.reason === 'string' && /^[a-z][A-Za-z]{0,39}$/.test(req.reason) ? req.reason : null
  if (!reason) return remoteContract.failure(remoteContract.ERRORS.badRequest, 'open carries a reason.')
  const no = { v: remoteContract.CONTRACT, opened: false }
  if (!REMOTE_OPEN_REASONS.includes(reason)) return no
  const t = remoteNow()
  if (remoteOpenPending && t - remoteOpenPending.at <= REMOTE_OPEN_KEEP) return no
  if (remoteCtl && remoteCtl.popupOpen()) return no
  if (remoteOpenAt !== null && t - remoteOpenAt < REMOTE_OPEN_GAP) return no
  const gs = extContext && extContext.globalState
  if (reason === 'installed') {
    if (gs && gs.get(REMOTE_OPENED_KEY)) return no
    if (gs) await gs.update(REMOTE_OPENED_KEY, true)
  }
  remoteOpenAt = t
  remoteOpenPending = { reason, at: t }
  await openAccounts()
  deliverRemoteOpen()
  return { v: remoteContract.CONTRACT, opened: true }
}

function remotePageGone(from, disposed) {
  if (disposed) remoteReadyPages.delete(from)
  if (!remoteCtl) return
  const done = disposed ? remoteCtl.close(from) : remoteCtl.hide(from)
  done.catch((e) => log('remote access: ' + (e && e.message)))
}

function remotePageShown(from) {
  if (remoteCtl) remoteCtl.show(from).catch((e) => log('remote access: ' + (e && e.message)))
}

function changelog() {
  if (changelogText === null) {
    try { changelogText = fs.readFileSync(path.join(extensionPath || __dirname, 'CHANGELOG.md'), 'utf8') } catch { changelogText = '' }
  }
  return changelogText
}

function whatsNewState() {
  if (!version) return null
  try { return updatesLib.whatsNewFor(root(), version, { firstInstall: whatsNewFirstInstall, changelog: changelog() }) } catch { return null }
}

async function whatsNewChoice(choice) {
  if (choice === 'close') {
    if (version) updatesLib.seenWhatsNew(root(), version)
  } else if (choice === 'all') {
    const uri = vscode.Uri.file(path.join(extensionPath || __dirname, 'CHANGELOG.md'))
    try { await vscode.commands.executeCommand('markdown.showPreview', uri) } catch {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri))
    }
  }
}

const SEEN_KEY = 'claudeswitcher.seenVersion'
const CHECKLIST_KEY = 'claudeswitcher.checklist'

function checklistState() {
  return !!(extContext && extContext.globalState && extContext.globalState.get(CHECKLIST_KEY) === 'show')
}

function welcomeState() {
  if (!extContext || !extContext.globalState || !version) return null
  return welcomeLib.welcomeFor(extContext.globalState.get(SEEN_KEY), version, profilesLib.list(root()).length > 0)
}

async function offerWelcome() {
  const w = welcomeState()
  if (!w || !extContext.globalState || extContext.globalState.get('claudeswitcher.welcomeOffered') === version) return
  await extContext.globalState.update('claudeswitcher.welcomeOffered', version)
  if (w.kind === 'install') { openAccountsTab(); return }
  const pick = await notify('info', 'Switcher for Claude Code was updated to ' + version + '.', 'See What’s New')
  if (pick === 'See What’s New') openAccountsTab()
}

const asks = new Map()
let askSeq = 0

const PAGE_ICON = {
  save: 'check', 'sign-in': 'signin', 'cloud-download': 'upload', folder: 'folder', 'folder-opened': 'folder',
  close: 'x', pin: 'pin', 'comment-discussion': 'chat', 'settings-gear': 'gear', window: 'window', trash: 'trash',
}

function pageItems(list) {
  return list.map((it, i) => {
    const label = String(it.label || '')
    const m = /^\$\(([\w-]+)\)\s*/.exec(label)
    return {
      i,
      label: label.replace(/^\$\([\w-]+\)\s*/, ''),
      description: it.description ? String(it.description) : '',
      icon: m ? PAGE_ICON[m[1]] || null : null,
      account: typeof it.name === 'string' && profilesLib.exists(root(), it.name) ? it.name : null,
      current: !!(m && m[1] === 'pin'),
    }
  })
}

function pageWebviews() { return [panel && panel.webview, view && view.webview].filter(Boolean) }

function postAsks() {
  for (const w of pageWebviews()) {
    for (const [id, a] of asks) w.postMessage({ type: 'ask', id, spec: a.spec }).then(() => {}, () => {})
  }
}

function endAsk(id, value) {
  const a = asks.get(id)
  if (!a) return
  asks.delete(id)
  for (const w of pageWebviews()) w.postMessage({ type: 'askDone', id }).then(() => {}, () => {})
  a.resolve(value)
}

function cancelAsksIfNoPage() {
  if ((panel && panel.visible) || (view && view.visible)) return
  for (const id of [...asks.keys()]) endAsk(id, undefined)
  for (const id of [...notes.keys()]) endNote(id, undefined)
}

async function askViaPage(spec, list) {
  const id = ++askSeq
  const answer = new Promise((resolve) => asks.set(id, { spec, resolve }))
  await openAccounts()
  postAsks()
  const v = await answer
  if (spec.kind === 'pick') return v === undefined ? undefined : list[v]
  return v
}

let asker = askViaPage

function openAsk(spec) {
  const id = ++askSeq
  const answer = new Promise((resolve) => asks.set(id, { spec, resolve }))
  if (asker === askViaPage) openAccounts().then(postAsks, (e) => log('page: ' + (e && e.message)))
  return { id, answer }
}

function updateAsk(id, spec) {
  const a = asks.get(id)
  if (!a) return
  a.spec = spec
  for (const w of pageWebviews()) w.postMessage({ type: 'ask', id, spec }).then(() => {}, () => {})
}

const ui = {
  async pick(items, opts) {
    const list = (await items || []).filter(Boolean)
    if (!list.length) return undefined
    const o = opts || {}
    return asker({ kind: 'pick', title: o.title || null, placeholder: o.placeHolder || '', items: pageItems(list) }, list)
  },
  async confirm(opts) {
    const o = opts || {}
    const v = await asker({ kind: 'confirm', title: o.title || '', message: o.message || '', confirmLabel: o.confirmLabel || 'OK' }, null)
    return v === true ? true : undefined
  },
  async input(opts) {
    const o = opts || {}
    let value = o.value || ''
    let error = null
    for (;;) {
      const v = await asker({ kind: 'input', title: o.title || null, prompt: o.prompt || '', placeholder: o.placeHolder || '',
        value, password: !!o.password, error }, null)
      if (v === undefined || v === null) return undefined
      const err = o.validateInput ? o.validateInput(String(v)) : null
      if (!err) return String(v)
      value = o.password ? '' : String(v)
      error = err
    }
  },
  async ask(spec) {
    const v = await asker(Object.assign({ rich: true }, spec), null)
    if (v === undefined || v === null) return undefined
    const o = typeof v === 'object' ? v : { value: v }
    if (spec.kind === 'account') {
      return { label: typeof o.value === 'string' ? o.value.trim().slice(0, 40) : '', color: o.color, icon: o.icon }
    }
    if (Array.isArray(spec.buttons) && spec.buttons.includes(o.value)) return { value: o.value, checked: o.checked, text: o.text }
    if (o.closed === true && spec.cancel === false && (spec.check || spec.field)) return { value: null, closed: true, checked: o.checked, text: o.text }
    return undefined
  },
  account(spec) { return ui.ask(Object.assign({ kind: 'account' }, spec)) },
  async choose(opts) {
    const o = opts || {}
    const buttons = (o.buttons || []).filter((b) => typeof b === 'string' && b)
    if (!buttons.length) return undefined
    const v = await asker({ kind: 'confirm', tone: o.tone || 'info', title: o.title || '', message: o.message || '', buttons }, null)
    return typeof v === 'string' && buttons.includes(v) ? v : undefined
  },
}

let noticesInPage = true
const notes = new Map()
let noteSeq = 0
const VSCODE_SHOW = { info: 'showInformationMessage', warn: 'showWarningMessage', error: 'showErrorMessage' }

function notify(tone, text, ...rest) {
  const opts = rest.length && rest[0] && typeof rest[0] === 'object' ? rest.shift() : null
  const buttons = rest.filter((b) => typeof b === 'string' && b)
  if (opts && opts.modal) {
    if (!buttons.length) return ui.choose({ tone, title: String(text), message: opts.detail || '', buttons: ['OK'] }).then(() => undefined)
    return ui.choose({ tone, title: String(text), message: opts.detail || '', buttons })
  }
  const pages = noticesInPage ? [panel && panel.visible && panel.webview, view && view.visible && view.webview].filter(Boolean) : []
  if (!pages.length) return Promise.resolve(vscode.window[VSCODE_SHOW[tone] || VSCODE_SHOW.info](text, ...(opts ? [opts] : []), ...buttons))
  const id = ++noteSeq
  return new Promise((resolve) => {
    notes.set(id, { resolve, buttons, tone, text: String(text) })
    for (const w of pages) w.postMessage({ type: 'note', id, tone, text: String(text), buttons }).then(() => {}, () => {})
  })
}

function postNotes() {
  for (const w of pageWebviews()) {
    for (const [id, n] of notes) w.postMessage({ type: 'note', id, tone: n.tone, text: n.text, buttons: n.buttons }).then(() => {}, () => {})
  }
}

function endNote(id, label) {
  const n = notes.get(id)
  if (!n) return
  notes.delete(id)
  for (const w of pageWebviews()) w.postMessage({ type: 'noteDone', id }).then(() => {}, () => {})
  n.resolve(typeof label === 'string' && n.buttons.includes(label) ? label : undefined)
}

const PAGE_ACTIONS = {
  ready: (m, from) => {
    if (from) remoteReadyPages.add(from)
    const looked = remote().ready(from)
    postState()
    postAsks()
    postNotes()
    deliverRemoteOpen()
    return looked
  },
  logOpen: () => {
    logOpenInPage = true
    try { activityLib.markSeen(root()) } catch (e) { log('activity log: ' + (e && e.message)) }
    sendLog(false)
    postState()
  },
  openChat: (m) => {
    const id = typeof m.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(m.id) ? m.id : null
    if (!id) return
    Promise.resolve(vscode.commands.executeCommand('claude-vscode.primaryEditor.open', id)).then(() => {}, (e) => {
      log('open chat: ' + (e && e.message))
      notify('warn', "Couldn't open that chat. It may have been deleted, or Claude Code isn't available in this editor.")
    })
  },
  logClose: () => { logOpenInPage = false },
  logMore: (m) => { if (typeof m.before === 'string') sendLog(true, m.before) },
  logClear: () => {
    try { activityLib.clear(root()) } catch (e) { log('activity log: ' + (e && e.message)) }
    postState()
  },
  awayDone: () => {
    try { activityLib.markSeen(root()) } catch (e) { log('activity log: ' + (e && e.message)) }
    postState()
  },
  note: (m) => endNote(m.id, m.label),
  answer: (m) => {
    const a = asks.get(m.id)
    if (!a) return
    let v
    if (!m.cancel) {
      if (m.closed === true) {
        v = a.spec.kind === 'confirm' && a.spec.rich && a.spec.cancel === false && (a.spec.check || a.spec.field)
          ? { value: null, closed: true, checked: typeof m.checked === 'boolean' ? m.checked : undefined, text: typeof m.text === 'string' ? m.text.slice(0, 200) : undefined }
          : undefined
      } else if (a.spec.kind === 'pick') v = Number.isInteger(m.index) && m.index >= 0 && m.index < a.spec.items.length ? m.index : undefined
      else if (a.spec.kind === 'confirm' && a.spec.buttons && a.spec.rich) {
        v = a.spec.buttons.includes(m.value)
          ? { value: m.value, checked: typeof m.checked === 'boolean' ? m.checked : undefined, text: typeof m.text === 'string' ? m.text.slice(0, 200) : undefined }
          : undefined
      } else if (a.spec.kind === 'confirm' && a.spec.buttons) v = a.spec.buttons.includes(m.value) ? m.value : undefined
      else if (a.spec.kind === 'account') {
        v = typeof m.value === 'string' ? { value: m.value.slice(0, 200), color: typeof m.color === 'string' ? m.color : undefined, icon: typeof m.icon === 'string' ? m.icon : undefined } : undefined
      } else if (a.spec.kind === 'checks') v = m.value === 'fix' && Number.isInteger(m.index) ? { value: 'fix', index: m.index } : m.value === 'again' ? { value: 'again' } : undefined
      else if (a.spec.kind === 'signin') v = undefined
      else if (a.spec.kind === 'confirm') v = m.value === 'yes' ? true : undefined
      else v = typeof m.value === 'string' ? m.value.slice(0, 1000) : undefined
    }
    endAsk(m.id, v)
  },
  switch: async (m) => {
    if (m.confirmed === true) {
      if (m.dontAsk === true) await setConfirmOrgSwitch(false)
      await switchTo(m.name, { by: 'page' })
    } else if (await confirmOrgSwitch(m.name)) await switchTo(m.name, { by: 'page' })
    else postState()
  },
  learnMore: () => { vscode.env.openExternal(vscode.Uri.parse(PRESERVED_THINKING_URL)) },
  updateChoice: (m) => updateChoice(m.choice),
  ...Object.fromEntries([...REMOTE_PAGE_TYPES].map((t) => [t, (m, from) => remote().page(m, from)])),
  whatsNewChoice: (m) => whatsNewChoice(m.choice),
  welcomeDone: () => {
    if (version) { try { updatesLib.seenWhatsNew(root(), version) } catch {  } }
    if (extContext && extContext.globalState && version) extContext.globalState.update(SEEN_KEY, version).then(() => { postState(); deliverRemoteOpen() }, () => {})
  },
  setting: (m) => { setPref(m.key, m.value).then(() => postState(), () => {}) },
  add: () => addAccount(),
  saveCurrent: () => saveCurrentLogin(),
  update: () => refreshAllAccounts(),
  edit: (m) => {
    if (profilesLib.exists(root(), m.name) && !editAccount(m.name, m.label, m.icon, m.color)) {
      notify('warn', 'Use a display name of 1–40 characters.')
    }
  },
  remote: (m) => setRemoteFor(m.name, m.on === true),
  artifacts: (m) => { if (editionLib.hasFeature(edition, 'artifacts')) setArtifactsFor(m.name, m.on === true) },
  relogin: (m) => relogin(m.name, m.which === 'pinning' ? 'pinning' : 'main'),
  addPinning: (m) => addPinning(m.name),
  openTerminal: (m) => openTerminalAs(m.name),
  mainToPinning: (m) => mainToPinningFlow(m.name),
  restoreArchived: () => restoreArchivedFlow(),
  signinCode: (m) => {
    const take = signinCodes.get(m.id)
    if (take && typeof m.code === 'string' && m.code.trim() && m.code.length < 2000) take(m.code.trim())
  },
  copy: (m) => { if (typeof m.text === 'string' && m.text.length < 4000) return vscode.env.clipboard.writeText(m.text) },
  movePin: (m) => movePin(m),
  setLabels: (m) => (autoContinueOn() && editionLib.hasFeature(edition, 'labels') ? setLabelsFromPage(m) : null),
  reopenNow: (m) => { if (chatPins.validId(m.id)) return reopenNow(m.id) },
  checkAll: () => checkAll(),
  checklistDone: () => {
    if (extContext && extContext.globalState) return extContext.globalState.update(CHECKLIST_KEY, true).then(() => postState(), () => {})
  },
  forget: (m) => forgetAccount(m.name),
  forgetWindowLogin: (m) => forgetWindowLogin(m.name),
  spareLogin: (m) => (editionLib.hasFeature(edition, 'spareLogin') ? makeSpareLogin(m.name) : null),
  moveOut: (m) => (editionLib.hasFeature(edition, 'transfer') ? moveToAnotherPC(m.name) : null),
  import: () => (editionLib.hasFeature(edition, 'transfer') ? importFromFile() : null),
  startSession: (m) => startSessionFor(m.name),
  keepAlive: (m) => setKeepAliveFor(m.name, m.on === true),
  setKeepAlive: (m) => setKeepAliveFor(m.name, m.on === true),
  setIncludeModels: (m) => {
    if (typeof m.name !== 'string' || !profilesLib.exists(root(), m.name)) return
    store.setIncludeModels(root(), m.name, m.on !== false)
    log('"' + m.name + '": ' + modelNameShown() + ' limits ' + (m.on !== false ? 'count' : 'no longer count') + ' for switching')
  },
  updateAccount: (m) => updateAccount(m.name),
  groupAdd: (m) => changeGroup('add', m.group, m.name),
  groupRemove: (m) => changeGroup('remove', m.group, m.name),
  groupCreate: (m) => changeGroup('create', m.group),
  groupDelete: (m) => changeGroup('delete', m.group),
  dismissNext: (m) => {
    if (typeof m.name !== 'string' || typeof m.key !== 'string' || !profilesLib.exists(root(), m.name) || m.key.length > 120) return
    return setPref('dismissedNotes', { ...(prefOf('dismissedNotes') || {}), [m.name + ':next']: m.key })
  },
  autoContinue: (m) => {
    if (!autoContinueOn()) return
    const patch = {}
    if (autoLib.MODES.includes(m.mode)) patch.mode = m.mode
    if (autoLib.PICKS.includes(m.pick)) patch.pick = m.pick
    if (autoLib.PINNED_MODES.includes(m.pinned)) patch.pinned = m.pinned
    if (autoLib.PINNED_PICKS.includes(m.pinnedPick)) patch.pinnedPick = m.pinnedPick
    if (Array.isArray(m.pinnedOrder)) {
      const sent = m.pinnedOrder.filter((n) => store.validName(n) && profilesLib.exists(root(), n))
      patch.pinnedOrder = sent.concat(store.getAutoContinue(root()).pinnedOrder.filter((n) => !sent.includes(n) && profilesLib.exists(root(), n)))
    }
    if (Array.isArray(m.pinnedOff)) {
      const off = m.pinnedOff.filter((n) => store.validName(n) && profilesLib.exists(root(), n))
      const sentOn = Array.isArray(m.pinnedOrder) ? m.pinnedOrder : []
      patch.pinnedOff = off.concat(store.getAutoContinue(root()).pinnedOff.filter((n) => !off.includes(n) && !sentOn.includes(n) && !pinningWorks(n) && profilesLib.exists(root(), n)))
    }
    if (Array.isArray(m.order)) patch.order = m.order.filter((n) => store.validName(n) && profilesLib.exists(root(), n))
    if (m.early === null) patch.early = null
    else if (autoLib.validEarly(m.early)) patch.early = m.early
    if (autoLib.validWeekly(m.weekly)) patch.weekly = m.weekly
    if (m.pinnedEarly === null || autoLib.validEarly(m.pinnedEarly)) patch.pinnedEarly = m.pinnedEarly
    if (autoLib.validWeekly(m.pinnedWeekly)) patch.pinnedWeekly = m.pinnedWeekly
    store.setAutoContinue(root(), patch)
  },
  cancelContinue: (m) => {
    if (typeof m.id !== 'string' || m.id.length > 200) return
    let was = null
    autoLib.updateState(root(), (s) => { if (s.stops[m.id] && s.stops[m.id].state === 'waiting') { was = { ...s.stops[m.id] }; s.stops[m.id].state = 'cancelled' } })
    if (was) logAct({ kind: 'waitend', chatId: was.chat, chat: was.title, how: 'cancelled', resetAt: was.resetAt }, { key: 'waitend:' + m.id + ':cancelled' })
  },
  pin: (m) => pinFolder(m.name),
  unpin: (m) => unpinFolder(m.folder),
  pinChat: (m) => pinChat(m.name),
  unpinChat: (m) => { if (chatPins.validId(m.id)) return confirmUnpinChat(m.id) },
  status: () => showStatus(),
  openConfig: () => openConfigFile(),
  openTab: () => openAccountsTab(),
  openSidebar: () => openAccountsSidebar(),
}

async function onPageMessage(msg, from) {
  if (!msg || typeof msg.type !== 'string' || !Object.prototype.hasOwnProperty.call(PAGE_ACTIONS, msg.type)) return
  if (!pageLib.fieldsOk(msg)) { log('page message ' + msg.type + ' ignored: a field has the wrong type'); return }
  if (msg.name !== undefined && !store.validName(msg.name)) return
  try {
    await PAGE_ACTIONS[msg.type](msg, from === 'tab' || from === 'sidebar' ? from : undefined)
  } catch (e) {
    log('page action ' + msg.type + ' failed: ' + (e && e.stack))
    notify('error', 'Claude Accounts: ' + (e && e.message))
  } finally {
    if (msg.type !== 'ready' && !REMOTE_PAGE_TYPES.has(msg.type)) postState()
  }
}

function openAccountsTab() {
  warmUnlocks()
  if (panel) {
    panel.reveal(undefined, false)
    postState()
    return
  }
  setUpAccountsTab(vscode.window.createWebviewPanel(PANEL_TYPE, 'Claude Accounts',
    { viewColumn: vscode.ViewColumn.Active, preserveFocus: false }, webviewOptions()))
}

function setUpAccountsTab(p) {
  warmUnlocks()
  panel = p
  panel.webview.options = webviewOptions()
  panel.iconPath = {
    light: vscode.Uri.file(path.join(mediaDir(), 'tab-light.svg')),
    dark: vscode.Uri.file(path.join(mediaDir(), 'tab-dark.svg')),
  }
  panel.webview.html = pageHtml(panel.webview, 'tab')
  panel.webview.onDidReceiveMessage((m) => onPageMessage(m, 'tab'))
  let wasVisible = true
  panel.onDidChangeViewState(() => {
    const shown = !!(panel && panel.visible)
    if (shown && !wasVisible) { warmUnlocks(); postState(); remotePageShown('tab') }
    if (!shown && wasVisible) remotePageGone('tab', false)
    wasVisible = shown
  })
  p.onDidDispose(() => { if (panel === p) { panel = null; remotePageGone('tab', true) } cancelAsksIfNoPage() })
}

async function openAccountsSidebar() {
  warmUnlocks()
  await vscode.commands.executeCommand('workbench.view.extension.' + CONTAINER_ID)
  postState()
}

async function openAccounts() {
  const where = vscode.workspace.getConfiguration('claudeswitcher').get('accountsView')
  if (where === 'sidebar') return openAccountsSidebar()
  return openAccountsTab()
}

const viewProvider = {
  resolveWebviewView(webviewView) {
    warmUnlocks()
    view = webviewView
    webviewView.webview.options = webviewOptions()
    webviewView.webview.html = pageHtml(webviewView.webview, 'sidebar')
    webviewView.webview.onDidReceiveMessage((m) => onPageMessage(m, 'sidebar'))
    webviewView.onDidChangeVisibility(() => {
      if (view && view.visible) { warmUnlocks(); postState(); remotePageShown('sidebar') } else if (view === webviewView) remotePageGone('sidebar', false)
    })
    webviewView.onDidDispose(() => { if (view === webviewView) { view = null; remotePageGone('sidebar', true) } cancelAsksIfNoPage() })
  },
}

const OLD_IDS = ['local.claude-account-switcher']

function oldCopyInstalled(context) {
  const own = context && context.extension && context.extension.id
  try {
    return OLD_IDS.find((id) => id !== own && vscode.extensions && vscode.extensions.getExtension(id)) || null
  } catch { return null }
}

function deferToOldCopy(old) {
  notify('warn', 'Switcher for Claude Code is installed twice: an older copy (' + old + ') is still there, ' +
    'and runs instead of this one. Uninstall it; the new one starts the next time this window opens. Your saved accounts stay as they are.',
  'Uninstall Old Copy', 'Later')
    .then(async (pick) => {
      if (pick !== 'Uninstall Old Copy') return
      await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', old)
      const next = await notify('info', 'Uninstalled the old copy. The new one starts the next time this window opens: reload when your chats are idle.', 'Reload when ready', 'Later')
      if (next === 'Reload when ready') await vscode.commands.executeCommand('workbench.action.reloadWindow')
    })
    .then(() => {}, () => {})
}

function activate(context) {
  const old = oldCopyInstalled(context)
  if (old) { deferToOldCopy(old); return }
  try { require('./lib/dpapi').warm() } catch {  }
  try { require('./lib/holders').start({ log }) } catch {  }
  try {
    const stop = chatlinkLib.start({ log, onFound: () => { settlePinnedPockets().then(() => refreshAll(), () => {}) } })
    context.subscriptions.push({ dispose: stop })
  } catch {  }

  edition = editionLib.from(context)
  version = (context.extension && context.extension.packageJSON && context.extension.packageJSON.version) || null
  extensionPath = (context.extensionPath) || __dirname
  try { store.ensureRoot(root()) } catch {  }
  try { editorsLib.record(root(), editorsLib.userDirOf(context.globalStorageUri && context.globalStorageUri.fsPath), extensionPath) } catch {  }

  pinState = null
  applyPin()

  process.env[chatPins.ENV] = chatPins.wrapperFile(root())

  const claudeExt = vscode.extensions && vscode.extensions.getExtension('anthropic.claude-code')
  if (claudeExt) { claude.addBundledHint(claudeExt.extensionPath); claudeExtPath = claudeExt.extensionPath }

  output = vscode.window.createOutputChannel('Switcher for Claude Code')
  context.subscriptions.push(output)
  try { require('./lib/dpapi').setLog(log) } catch {  }
  remoteAccess.register(vscode, context, {
    side: 'switcher',
    version: version || require('./package.json').version,
    ops: { changed: (req) => remote().changed(req), open: (req) => remoteOpenRequest(req) },
  })
  if (pinState) {
    log('folder pin: ' + JSON.stringify({ source: pinState.source, name: pinState.name, ready: pinState.ready,
      problem: pinState.problem, error: pinState.error }))
  }
  if (pinState && pinState.problem === 'no-pinning') {
    const n = pinState.name
    if (pocketsLib()) {
      notify('warn', 'This folder is pinned to "' + labelOf(n) + '", whose login needs signing in again, ' +
        'so chats here use the active account until then.', 'Sign in again').then((c) => {
        if (c === 'Sign in again') relogin(n).catch((e) => log('sign in again: ' + (e && e.message)))
      }, () => {})
    } else {
      notify('warn', 'This folder is pinned to "' + labelOf(n) + '", which has no pinning login, ' +
        'so chats here use the active account.', 'Add account for pinning').then((c) => {
        if (c === 'Add account for pinning') addPinning(n).catch((e) => log('pinning: ' + (e && e.message)))
      }, () => {})
    }
  }

  store.ensureRoot(root())
  secretsLib.addGuardRoot(root())
  setTimeout(() => pocketSignInsAtStart(), 0)
  if (process.platform === 'win32') {
    try {
      const odd = store.readRegistry(root()).accounts.map((a) => a.name).filter((n) => !store.safeName(n))
      if (odd.length) log('account names other Windows programs read differently (kept as they are): ' + odd.join(', '))
    } catch {  }
  }

  try {
    if (store.getMode(root()) !== 'login') {
      store.setMode(root(), 'login')
      log('switched to global mode (the older per-window modes were removed)')
    }
  } catch (e) { log('mode: ' + (e && e.message)) }
  extContext = context
  resolveMachineConfigDir(false).catch((e) => log('could not clear config dir override: ' + (e && e.message)))

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusBar.command = pinnedHere() ? 'claudeswitcher.pinFolder' : { command: 'claudeswitcher.globalSwitch', title: 'Open Accounts', arguments: ['page'] }
  statusBar.name = 'Claude Account'
  context.subscriptions.push(statusBar)

  usageBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99)
  usageBar.command = 'claudeswitcher.refreshAllAccounts'
  usageBar.name = 'Claude Usage'
  context.subscriptions.push(usageBar)
  daysBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 98)
  daysBar.name = 'Claude Login Days'
  daysBar.command = 'claudeswitcher.openAccounts'
  pinDaysBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 97)
  pinDaysBar.name = 'Claude Pinning Login Days'
  pinDaysBar.command = 'claudeswitcher.openAccounts'
  context.subscriptions.push(daysBar, pinDaysBar)
  if (vscode.window.tabGroups && vscode.window.tabGroups.onDidChangeTabs) {
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(() => { updateUsageBar(); updateStatusBar() }))
  }

  contextBar = null
  if (editionLib.hasFeature(edition, 'context')) {
    contextBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99.5)
    contextBar.name = 'Claude Context'
    context.subscriptions.push(contextBar)
  }

  const cmds = {
    openAccounts, globalSwitch, globalAdd: addAccount, pinFolder, pinChat, refreshAllAccounts, showStatus,
    switchTo, refreshUsage, relogin, openAccountsTab, startSession: startSessionFor,
  }
  for (const id of Object.keys(cmds)) {
    if (!editionLib.includes(edition, id)) continue
    context.subscriptions.push(vscode.commands.registerCommand('claudeswitcher.' + id, (...args) =>
      Promise.resolve(cmds[id](...args)).catch((e) => {
        log(id + ' failed: ' + (e && e.stack))
        notify('error', 'Claude Accounts: ' + (e && e.message))
      })))
  }

  if (vscode.window.registerWebviewViewProvider) {
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(VIEW_ID, viewProvider))
  }
  if (vscode.window.registerWebviewPanelSerializer) {
    context.subscriptions.push(vscode.window.registerWebviewPanelSerializer(PANEL_TYPE, {
      deserializeWebviewPanel: async (p) => {
        if (panel && panel !== p) { p.dispose(); return }
        setUpAccountsTab(p)
        postState()
      },
    }))
  }

  try { applyPreferences(profilesLib.activeProfile(root())) } catch (e) { log('remote and artifacts prefs: ' + e.message) }

  try { cleanupSpares() } catch (e) { log('spare cleanup: ' + (e && e.message)) }
  try { kickoffLib.cleanup(root()) } catch (e) { log('session cleanup: ' + (e && e.message)) }
  try { removeStaleTemps() } catch (e) { log('temp cleanup: ' + (e && e.message)) }
  const privacyTimer = setTimeout(timed(() => { offerPrivateFiles(context, false).catch(() => {}) }), 5000)
  if (privacyTimer.unref) privacyTimer.unref()
  context.subscriptions.push({ dispose: () => clearTimeout(privacyTimer) })
  try {
    const filled = profilesLib.fillLoginExpiry(root())
    if (filled.length) log('login end dates read from the saved logins of: ' + filled.join(', '))
  } catch (e) { log('login end dates: ' + (e && e.message)) }
  try {
    const named = profilesLib.fillOrgNames(root())
    if (named.length) log('organization names from the other accounts in it, for: ' + named.join(', '))
  } catch (e) { log('organization names: ' + (e && e.message)) }
  const recovered = syncStagedLogins()
  if (recovered.length) {
    notify('info', 'Added to the account switcher: ' + recovered.join(', ') + '.')
  }

  try {
    const watcher = fs.watch(root(), timed((_ev, file) => {
      if (file === 'registry.json') refreshAll()
    }))
    context.subscriptions.push({ dispose: () => watcher.close() })
  } catch (e) { log('registry watch unavailable: ' + (e && e.message)) }

  usageTimer = setInterval(timed(() => updateUsageBar()), 60000)
  const contextTimer = setInterval(timed(refreshContext), 30000)
  const compactTimer = contextBar ? setInterval(timed(checkCompacting), 1000) : null
  const limitTimer = setInterval(timed(() => { checkLimits(); keepAliveTick(); roomBackCheck(); pollBusyUsage() }), 15000)
  const liveTick = timed(() => { const early = () => { earlySwitchCheck(); pinnedEarlyCheck() }; pollLiveUsage().then(early, early) })
  const liveTimer = setInterval(liveTick, LIVE_EVERY_MS)
  const liveFirst = setTimeout(liveTick, 8000)
  try { seatMixupCheck() } catch (e) { log('seats: ' + (e && e.message)) }
  context.subscriptions.push({ dispose: () => {
    clearInterval(contextTimer)
    clearInterval(limitTimer)
    clearInterval(liveTimer)
    clearTimeout(liveFirst)
    if (compactTimer) clearInterval(compactTimer)
    if (compactAnim) { clearInterval(compactAnim); compactAnim = null }
  } })
  refreshContext()
  context.subscriptions.push({ dispose: () => clearInterval(usageTimer) })
  context.subscriptions.push(vscode.window.onDidChangeWindowState((s) => {
    if (s.focused) { updateUsageBar(); refreshContext() }
    if (s.focused && s.active !== false) awayTick()
  }))
  const awayTimer = setInterval(timed(awayTick), AWAY_BEAT_MS)
  if (awayTimer.unref) awayTimer.unref()
  context.subscriptions.push({ dispose: () => clearInterval(awayTimer) })
  awayTick()
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('claudeswitcher.trackAllAccounts')) { refreshAll(); trackerTick() }
    if (e.affectsConfiguration('claudeswitcher.approveAccountMoves')) approveMovesSoon()
    if (e.affectsConfiguration('claudeswitcher')) { updateStatusBar(); updateUsageBar(); postState() }
    if (e.affectsConfiguration('claudeswitcher.checkForUpdates')) updateTick().catch(() => {})
    else if (e.affectsConfiguration('extensions.autoUpdate')) refreshUpdateNotice()
  }))

  setUpWrapper().catch((e) => log('pins: ' + (e && e.message)))
  const wrapperTimer = setInterval(timed(() => { wrapperLook().catch((e) => log('chat pins: ' + (e && e.message))) }), WRAPPER_LOOK_MS)
  if (wrapperTimer.unref) wrapperTimer.unref()
  context.subscriptions.push({ dispose: () => clearInterval(wrapperTimer) })

  try { cleanupSigninDirs() } catch (e) { log('sign-in cleanup: ' + (e && e.message)) }
  startupLogins().then(() => { afterLoginChange(); writePinnedSettingsAll() }, (e) => log('logins: ' + (e && e.message)))
  const loginTimer = loginAuto ? setInterval(() => { loginWatch().catch((e) => log('login watch: ' + (e && e.message))) }, LOGIN_WATCH_MS) : null
  if (loginAuto) requestsLib.beat(root(), { version })
  const loginChangeTimer = loginAuto ? setInterval(() => { fastTick().catch((e) => log('/login watch: ' + (e && e.message))) }, WAITING_CHECK_MS) : null
  const oneLoginFirst = loginAuto ? setTimeout(() => { oneLoginTick().catch((e) => log('one login: ' + (e && e.message))) }, ONE_LOGIN_FIRST_MS) : null
  const oneLoginTimer = loginAuto ? setInterval(() => { oneLoginTick().catch((e) => log('one login: ' + (e && e.message))) }, ONE_LOGIN_EVERY_MS) : null
  const pocketsTimer = loginAuto ? setInterval(() => { pocketsFreshTick().catch(() => {}) }, POCKETS_FRESH_MS) : null
  const factsTimer = loginAuto ? setInterval(() => { warmRecordFacts() }, POCKETS_FRESH_MS) : null
  if (factsTimer && factsTimer.unref) factsTimer.unref()
  if (loginAuto) setTimeout(() => { warmRecordFacts() }, 0)
  const movesTimer = loginAuto ? setTimeout(timed(() => { approveMovesSoon() }), MOVES_AT_START_MS) : null
  if (movesTimer && movesTimer.unref) movesTimer.unref()
  context.subscriptions.push({ dispose: () => {
    clearTimeout(movesTimer)
    clearTimeout(oneLoginFirst)
    clearInterval(oneLoginTimer)
    clearInterval(pocketsTimer)
    clearInterval(factsTimer)
    pocketsFreshStop()
    clearInterval(loginChangeTimer)
    clearInterval(loginTimer)
    if (loginWatchSoon) { clearTimeout(loginWatchSoon); loginWatchSoon = null }
  } })
  whatsNewFirstInstall = !!(context.globalState && context.globalState.get(SEEN_KEY) === undefined && !profilesLib.list(root()).length)
  updateNotice = null
  refreshUpdateNotice()
  const updateFirst = setTimeout(timed(() => { updateTick().catch(() => {}) }), UPDATE_FIRST_MS)
  const updateTimer = setInterval(timed(() => { updateTick().catch(() => {}) }), UPDATE_TICK_MS)
  if (updateFirst.unref) updateFirst.unref()
  if (updateTimer.unref) updateTimer.unref()
  context.subscriptions.push({ dispose: () => { clearTimeout(updateFirst); clearInterval(updateTimer) } })
  if (context.globalState && context.globalState.get(SEEN_KEY) === undefined && context.globalState.get(CHECKLIST_KEY) === undefined &&
    !profilesLib.list(root()).length) {
    Promise.resolve(context.globalState.update(CHECKLIST_KEY, 'show')).then(() => postState(), () => {})
  }

  const welcomeTimer = setTimeout(timed(() => { offerWelcome().catch((e) => log('welcome: ' + (e && e.message))) }), 4000)
  context.subscriptions.push({ dispose: () => clearTimeout(welcomeTimer) })
  const firstTick = trackerAuto ? setTimeout(trackerTick, 20000) : null
  const trackerTimer = trackerAuto ? setInterval(trackerTick, 5 * 60 * 1000) : null
  context.subscriptions.push({ dispose: () => { clearTimeout(firstTick); clearInterval(trackerTimer) } })
  context.subscriptions.push({ dispose: () => { if (panel) panel.dispose(); panel = null; view = null } })

  refreshAll()
  log('activated; edition=' + edition + '; root=' + root())
  log(editionLib.featuresLine(edition))
  try { log(settingsLine()) } catch (e) { log('settings: ' + (e && e.message)) }
}

function stopLoginWatchers() {
  for (const stop of [...loginWatchers]) stop()
}

function deactivate() {
  logFlushAtClose()
  try { require('./lib/dpapi').stop() } catch {  }
  try { require('./lib/holders').stop() } catch {  }
  if (usageTimer) clearInterval(usageTimer)
  try { requestsLib.unbeat(root()) } catch {  }
  stopLoginWatchers()
  pocketsFreshStop()
  try { signinLib.cancelAll() } catch {  }
  if (remoteCtl) {
    const ctl = remoteCtl
    remoteCtl = null
    return ctl.dispose().catch(() => {})
  }
}

module.exports = {
  activate,
  deactivate,
  _test: {
    forgetPageAnswers: () => pageAnswers.clear(),
    forgetTimings: (retryMs, waitMs) => { FORGET_RETRY_MS = retryMs; FORGET_PINS_WAIT_MS = waitMs },
    openTerminalAs: (n) => openTerminalAs(n),
    setAsker: (fn) => { asker = fn || askViaPage },
    setSigninStart: (fn) => { signinStart = fn || ((o) => signinLib.start(o)) },
    uiAsk: (spec) => ui.ask(spec),
    setTrackerAuto: (on) => { trackerAuto = !!on },
    setUpdateRequest: (fn) => { updateRequest = fn || null },
    setExtensionsList: (file) => { extensionsListOverride = file || null },
    clearUpdateMemory: () => { delete updateMemory.askedAt },
    setRemotePlatform: (platform) => { remotePlatform = platform || null },
    setRemoteWindow: (name) => { remoteWindowName = name === undefined ? undefined : name },
    remote: () => remote(),
    remoteOpenRequest,
    resetRemote: () => { remoteCtl = null; remoteOpenPending = null; remoteOpenAt = null; remoteReadyPages.clear() },
    freshRemoteOpen: (openedOnInstall) => {
      remoteOpenAt = null
      remoteOpenPending = null
      if (extContext && extContext.globalState) return extContext.globalState.update(REMOTE_OPENED_KEY, openedOnInstall ? true : undefined)
    },
    setRemoteClock: (fn) => { remoteClock = fn || null },
    updateTick, refreshUpdateNotice, updateChoice, whatsNewChoice, updateNoticeNow: () => updateNotice,
    setLoginAuto: (on) => { loginAuto = !!on },
    dropSigninDir,
    setSigninDropRetryMs: (list) => { signinDropRetryMs = list || [6000, 30000] },
    setMoveVerifyMs: (ms) => { moveVerifyMs = ms },
    ensurePinning, globalItems, accountItems,
    openAsks: () => [...asks].map(([id, a]) => ({ id, spec: a.spec })),
    newAccountName,
    loginWatch, checkAll, startupLogins, writePinnedSettings, loginChangeTick, fastTick, requestsTick, phoneReopenable, fallbackAccount,
    loginChangeMs: () => LOGIN_CHANGE_MS,
    setIdentityDelayMs: (ms) => { identityWaitMs = ms },
    takeoutsPending: () => [...takeouts.keys()], syncPins,
    setNoticesInPage: (on) => { noticesInPage = !!on },
    notify,
    stopLoginWatchers,
    syncStagedLogins,
    cleanupSpares,
    offerPrivateFiles,
    removeStaleTemps,
    setKickoffRun: (fn) => { kickoffRun = fn },
    setHandoffRun: (fn) => { handoffRun = fn },
    setPinMoveWaitMs: (ms) => { pinMoveWaitMs = ms || 60 * 1000 },
    setSeatRetryMs: (ms) => { seatRetryMs = ms || 20 * 1000 },
    seatMixupCheck: () => seatMixupCheck(),
    setSeats: (fake) => { seatsOverride = fake || null },
    setPockets: (fake) => { pocketsOverride = fake || null },
    pocketsFreshTick, pocketsFreshStop, pinningWorks: (n) => pinningWorks(n), pocketSignInsNow, pocketSignInsAtStart, adoptSignedIn, setMoveRetry: (m) => { moveRetry = m || { totalMs: 60 * 1000, gapMs: 5000 } },
    approveMovesSync, tellUnapprovedMoves, chatLabelsOf: (c, l) => chatLabelsOf(c, l),
    terminalsOnReset: () => { terminalsOnCache = { at: 0, map: new Map() } },
    setVersion: (v) => { const was = version; version = v; reloadToldFor = null; return was },
    setTerminalPockets: (fake) => { pocketsOverride = fake || null },
    movePockets: (pockets, to, why) => movePockets(pockets, to, why), pocketList, syncTerminalChats,
    runningOn: () => runningOn(),
    claudeCacheMixed: () => claudeCacheMixed(), busyAccounts: () => busyAccounts(), switchAndContinue: (e, to) => switchAndContinue(e, to),
    wrapperCheckReset: () => { wrapperChecked = null; wrapperChecking = null }, wrapperLook, setUpWrapper, wrapperGoneNow: () => wrapperGone, foreignWarnedReset: () => { foreignWrapperWarned = false },
    setKeepAliveRun: (fn) => { keepAliveRun = fn },
    setTimedRounds: (on) => { timedRoundsOn = !!on },
    setHolderName: (fn) => { holderName = fn || ((file) => require('./lib/holders').nameNow(file)) },
    cardNotes: () => cardNotesSent.slice(), updateAccount, globalSwitch, keepAliveOutcome, keepAlivePaused, tellNoAccess, settingsLine, usageTooltip,
    checkLimits, snapshotRows, keepAliveTick, refreshContext, roomBackCheck, prefOf, setPref, awayTick, showAway, scanPhone,
    resetPhoneScan: () => phoneScanned.clear(),
    roomReset: () => { for (const k of Object.keys(roomWaiting)) delete roomWaiting[k]; roomPolled.clear(); roomTold.clear() },
    setLiveUsageRun: (fn) => { liveUsageRun = fn },
    clearUsagePauses: () => usagePausedUntil.clear(),
    pollLiveUsage, earlySwitchCheck, pinnedEarlyCheck, refreshLiveQuietly, pinnedEarlyPlans: (st) => pinnedEarlyPlans(st, Date.now()),
    liveChatModels: (extra) => liveChatModels(extra),
    noRoomOnce,
    settle: () => Promise.all([...pendingLogins]),
    setLoginPollMs: (ms) => { loginPollMs = ms },
    trackerTick,
    refreshAll,
    pageState,
    onPageMessage,
    viewProvider,
  },
}
