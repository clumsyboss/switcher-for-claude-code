const fs = require('fs')
const os = require('os')
const path = require('path')
const cp = require('child_process')

const fsx = require('./fsx')
const locks = require('./locks')
const autoContinueLib = require('./autocontinue')

const REGISTRY = 'registry.json'

function defaultRoot() {
  return path.join(os.homedir(), '.claude-switcher')
}

function getRoot(vscode) {
  const cfg = vscode ? vscode.workspace.getConfiguration('claudeswitcher').get('root') : ''
  return rootFrom(cfg)
}

function rootFrom(value, home) {
  const v = typeof value === 'string' ? value.trim() : ''
  const h = home || os.homedir()
  if (!v) return path.join(h, '.claude-switcher')
  let r
  if (v === '~' || /^~[\\/]/.test(v)) r = path.join(h, v.slice(1))
  else r = path.isAbsolute(v) ? v : path.resolve(h, v)
  return sharedPlace(r, h) && !keptHere(r) ? path.join(r, '.claude-switcher') : r
}

function keptHere(dir) {
  try { return fs.statSync(path.join(dir, REGISTRY)).isFile() } catch { return false }
}

const realMemo = new Map()
let realMemoClear = null
function realpathKept(p) {
  if (realMemo.has(p)) return realMemo.get(p)
  let r
  try { r = fs.realpathSync(p) } catch { return p }
  realMemo.set(p, r)
  if (!realMemoClear) {
    realMemoClear = setImmediate(() => { realMemo.clear(); realMemoClear = null })
    if (realMemoClear.unref) realMemoClear.unref()
  }
  return r
}

function sharedPlace(dir, home) {
  const r = realpathKept(path.resolve(dir))
  const h = realpathKept(path.resolve(home || os.homedir()))
  const same = (a, b) => (process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b)
  if (path.parse(r).root === r || same(r, path.parse(r).root)) return true
  const rel = path.relative(r, h)
  return !rel || same(r, h) || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function lockdown(dir) {
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700) } catch {  }
    return
  }
  const user = process.env.USERNAME
  if (!user) return
  try {
    cp.execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`], {
      stdio: 'ignore', windowsHide: true, timeout: 15000,
    })
  } catch {  }
}

const rootsChecked = new Set()

const OWN_ENTRIES = new Set([
  'accounts', 'archive', 'backups', 'bin', 'kickoff', 'locks', 'pinkeys', 'pinning', 'profiles', 'recovery', 'requests',
  'spares', 'usage',
  'windows', 'registry.json', 'registry.json.bak', 'reminders.json', 'owner.json', 'activity.json', 'chat-pins.tsv',
  'pins.tsv', 'editors.json', 'away.json', 'approved-moves.json', 'autocontinue.json', 'readings.json', 'updates.json', 'settings.json',
])
const OWN_PATTERN = /^(logins-|\.)|\.(tmp|bak|lock|log)$|^[^.]+\.(json|tsv)\.[A-Za-z0-9-]+$/

function ownRoot(root, home) {
  if (sharedPlace(root, home)) return false
  let r = path.resolve(root)
  try { r = fs.realpathSync(r) } catch {  }
  let h = path.resolve(home || os.homedir())
  try { h = fs.realpathSync(h) } catch {  }
  const same = (a, b) => (process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b)
  if (same(r, path.join(h, '.claude-switcher'))) return true
  let names
  try { names = fs.readdirSync(r) } catch { return false }
  return names.every((n) => OWN_ENTRIES.has(n) || OWN_PATTERN.test(n))
}

function ensureRoot(root, opts) {
  const o = opts || {}
  const platform = o.platform || process.platform
  const fresh = !fs.existsSync(root)
  if (sharedPlace(root, o.home) && !keptHere(root)) {
    throw new Error('The Switcher\'s data folder can\'t be ' + root + ' (your home folder, a folder above it or a ' +
      'drive\'s root): set claudeswitcher.root to a folder of its own, or leave it empty for ~/.claude-switcher.')
  }
  const own = fresh || ownRoot(root, o.home)
  fs.mkdirSync(path.join(root, 'accounts'), { recursive: true })
  fs.mkdirSync(path.join(root, 'backups'), { recursive: true })
  const user = o.user || process.env.USERNAME
  if (!own) {
    if (!rootsChecked.has(root)) { rootsChecked.add(root); if (o.log) o.log('data folder ' + root + ' holds other things too: its access is left as it is') }
    return root
  }
  if (fresh) {
    if (o.execFile) { if (user) o.execFile('icacls', [root, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`], { windowsHide: true }, () => {}) } else lockdown(root)
  } else if (platform !== 'win32') {
    try { if (fs.statSync(root).mode & 0o077) fs.chmodSync(root, 0o700) } catch {  }
  } else if (!rootsChecked.has(root) || o.execFile) {
    rootsChecked.add(root)
    const run = o.execFile || cp.execFile
    if (!user) return root
    try {
      run('icacls', [root], { windowsHide: true, timeout: 15000 }, (err, out) => {
        if (err || !/\(I\)/.test(String(out || ''))) return
        run('icacls', [root, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`], { windowsHide: true, timeout: 15000 }, () => {})
      })
    } catch {  }
  }
  return root
}

function registryPath(root) { return path.join(root, REGISTRY) }

class RegistryUnreadableError extends Error {
  constructor(file, why) {
    super(file + " has an error (" + why + "). Fix it, or restore registry.json.bak, and try again. " +
      'Nothing was changed.')
    this.code = 'EREGISTRY'
  }
}

const lastError = new Map()

function emptyRegistry() { return { accounts: [], active: null } }

function validName(name) { return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(name) && !/\.settings$/i.test(name) }

const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i
function safeName(name) { return validName(name) && !/[. ]$/.test(name) && !DEVICE_NAME.test(name) }

function validIcon(icon) {
  return typeof icon === 'string' && /^[a-zA-Z0-9-]{1,40}(\+[a-zA-Z0-9-]{1,40})?$/.test(icon) &&
    !icon.split('+').some((p) => p in Object.prototype)
}

const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']
function validColor(color) { return COLORS.indexOf(color) !== -1 }

function validLabel(label) {
  return typeof label === 'string' && label.trim().length > 0 && label.length <= 40 && !/[\r\n]/.test(label)
}

const MODES = ['login', 'window', 'global']
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

function cleanDisplay(d) {
  const out = {}
  if (!isObj(d)) return out
  if (validLabel(d.label)) out.label = d.label
  if (validIcon(d.icon)) out.icon = d.icon
  if (validColor(d.color)) out.color = d.color
  return out
}

function sanitize(raw) {
  const reg = isObj(raw) ? { ...raw } : {}
  reg.accounts = (Array.isArray(reg.accounts) ? reg.accounts : [])
    .filter((a) => isObj(a) && validName(a.name))
    .map((a) => ({ ...cleanDisplay(a), name: a.name, ...(typeof a.createdAt === 'string' ? { createdAt: a.createdAt } : {}) }))
  reg.active = validName(reg.active) ? reg.active : null
  if (reg.mode !== undefined && !MODES.includes(reg.mode)) delete reg.mode

  const named = (o, ok) => Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(([k, v]) => validName(k) && ok(v)))
  if (reg.display !== undefined) reg.display = Object.fromEntries(Object.entries(named(reg.display, isObj)).map(([k, v]) => [k, cleanDisplay(v)]))
  if (reg.defaults !== undefined) reg.defaults = cleanDisplay(reg.defaults)
  if (reg.remote !== undefined) reg.remote = named(reg.remote, (v) => v === 'off')
  if (reg.artifacts !== undefined) reg.artifacts = named(reg.artifacts, (v) => v === 'off')
  if (reg.keepAlive !== undefined) reg.keepAlive = named(reg.keepAlive, (v) => v === 'on')
  if (reg.includeModels !== undefined) reg.includeModels = named(reg.includeModels, (v) => v === 'off')
  if (reg.groups !== undefined) reg.groups = cleanGroups(reg.groups)
  if (reg.accountGroups !== undefined) {
    reg.accountGroups = Object.fromEntries(Object.entries(named(reg.accountGroups, Array.isArray))
      .map(([k, v]) => [k, cleanGroups(v)]).filter(([, v]) => v.length))
  }
  if (reg.autoContinue !== undefined) {
    reg.autoContinue = autoContinueLib.cleanSettings(reg.autoContinue)
    delete reg.autoContinue.pinned
  }
  if (reg.autoContinuePinned !== undefined && !autoContinueLib.PINNED_MODES.includes(reg.autoContinuePinned)) delete reg.autoContinuePinned
  if (reg.autoContinuePinnedPick !== undefined && !autoContinueLib.PINNED_PICKS.includes(reg.autoContinuePinnedPick)) delete reg.autoContinuePinnedPick
  if (reg.autoContinuePinnedOrder !== undefined) reg.autoContinuePinnedOrder = cleanOrder(reg.autoContinuePinnedOrder)
  if (reg.autoContinuePinnedOff !== undefined) reg.autoContinuePinnedOff = cleanOrder(reg.autoContinuePinnedOff)
  if (reg.autoContinueWeekly !== undefined && !autoContinueLib.validWeekly(reg.autoContinueWeekly)) delete reg.autoContinueWeekly
  if (reg.autoContinuePinnedWeekly !== undefined && !autoContinueLib.validWeekly(reg.autoContinuePinnedWeekly)) delete reg.autoContinuePinnedWeekly
  if (reg.autoContinuePinnedEarly !== undefined && !validPinnedEarly(reg.autoContinuePinnedEarly)) delete reg.autoContinuePinnedEarly
  if (reg[LABELS_KEY] !== undefined) reg[LABELS_KEY] = cleanLabelMap(reg[LABELS_KEY], validName)
  if (reg[CHAT_LABELS_KEY] !== undefined) reg[CHAT_LABELS_KEY] = cleanLabelMap(reg[CHAT_LABELS_KEY], validChatId)
  if (reg[FOLDER_LABELS_KEY] !== undefined) reg[FOLDER_LABELS_KEY] = cleanLabelMap(reg[FOLDER_LABELS_KEY], (k) => path.isAbsolute(k))
  if (reg.pins !== undefined) {
    reg.pins = Object.fromEntries(Object.entries(isObj(reg.pins) ? reg.pins : {})
      .filter(([k, v]) => typeof k === 'string' && path.isAbsolute(k) && validName(v)))
  }
  if (reg.liveLog !== undefined) {
    reg.liveLog = (Array.isArray(reg.liveLog) ? reg.liveLog : [])
      .filter((e) => isObj(e) && validName(e.name) && Number.isFinite(e.at))
      .map((e) => { if (e.by === undefined || LIVE_BY.includes(e.by)) return e; const { by, ...rest } = e; return rest })
  }
  return reg
}

function readRegistryStrict(root) {
  try {
    const { data } = fsx.readJsonForWrite(registryPath(root))
    lastError.delete(root)
    return sanitize(Object.keys(data).length ? data : emptyRegistry())
  } catch (e) {
    if (e.code === 'EUNREADABLEJSON') {
      const err = new RegistryUnreadableError(registryPath(root), e.why)
      lastError.set(root, err.message)
      throw err
    }
    throw e
  }
}

const readCache = new Map()

function statKey(file) {
  try {
    const st = fs.statSync(file)
    return st.size + ':' + st.mtimeMs + ':' + st.ino
  } catch { return null }
}

function readRegistry(root) {
  const key = statKey(registryPath(root))
  const hit = readCache.get(root)
  if (key && hit && hit.key === key) return structuredClone(hit.reg)
  try {
    const reg = readRegistryStrict(root)
    if (key && statKey(registryPath(root)) === key) readCache.set(root, { key, reg: structuredClone(reg) })
    else readCache.delete(root)
    return reg
  } catch (e) {
    readCache.delete(root)
    if (e.code === 'EREGISTRY') return sanitize(emptyRegistry())
    throw e
  }
}

function registryError(root) {
  if (!lastError.has(root)) return null
  try { readRegistryStrict(root) } catch {  }
  return lastError.get(root) || null
}

function writeRaw(root, reg, previousText) {
  ensureRoot(root)
  if (previousText) {
    try { fsx.writeFileAtomic(registryPath(root) + '.bak', previousText, { mode: 0o600, forceMode: true }) } catch {  }
  }
  fsx.writeJsonAtomic(registryPath(root), reg, { mode: 0o600, forceMode: true })
}

function updateRegistry(root, fn) {
  ensureRoot(root)
  const release = locks.acquireSync(root, 'registry', { staleMs: 10000, waitMs: 6000 })
  if (!release) throw new Error('registry.json is busy in another window. Try again in a moment.')
  try {
    const before = readRegistryStrict(root)
    let previousText = null
    try { previousText = fs.readFileSync(registryPath(root), 'utf8') } catch {  }
    const reg = JSON.parse(JSON.stringify(before))
    const out = fn(reg)
    const next = sanitize(reg)
    if (JSON.stringify(next) !== JSON.stringify(before)) writeRaw(root, next, previousText)
    return out
  } finally {
    release()
  }
}

function writeRegistry(root, reg) {
  return updateRegistry(root, (r) => {
    for (const k of Object.keys(r)) delete r[k]
    Object.assign(r, reg)
  })
}

function configDir(root, name) {
  if (!validName(name)) throw new Error('Invalid account name: ' + name)
  return path.join(root, 'accounts', name)
}

function addAccount(root, name) {
  const dir = configDir(root, name)
  updateRegistry(root, (reg) => {
    if (reg.accounts.some((a) => a.name === name)) throw new Error(`Account "${name}" already exists.`)
    reg.accounts.push({ name, createdAt: new Date().toISOString() })
    if (!reg.active) reg.active = name
  })
  fs.mkdirSync(dir, { recursive: true })
  lockdown(dir)
  return dir
}

function removeAccount(root, name) {
  const dir = configDir(root, name)
  require('./credstore').remove(dir)
  updateRegistry(root, (reg) => {
    reg.accounts = reg.accounts.filter((a) => a.name !== name)
    if (reg.active === name) reg.active = reg.accounts.length ? reg.accounts[0].name : null
  })
  fs.rmSync(dir, { recursive: true, force: true })
}

function setActive(root, name) {
  updateRegistry(root, (reg) => { reg.active = name })
}

function getActive(root) { return readRegistry(root).active }

function identity(root, name) {
  return identityFromFile(path.join(configDir(root, name), '.claude.json'))
}

function isAuthed(root, name) {
  try { return require('./credstore').exists(configDir(root, name)) } catch { return false }
}

function nameForConfigDir(root, dir) {
  if (!dir) return null
  const want = path.resolve(dir).toLowerCase()
  const reg = readRegistry(root)
  for (const a of reg.accounts) {
    if (path.resolve(configDir(root, a.name)).toLowerCase() === want) return a.name
  }
  return null
}

function getMode(root) {
  const m = readRegistry(root).mode
  return MODES.includes(m) ? m : 'global'
}

function setMode(root, mode) {
  const next = MODES.includes(mode) ? mode : 'global'
  updateRegistry(root, (reg) => { reg.mode = next })
  return next
}

function identityFromFile(p) {
  const j = fsx.readJsonLoose(p, null)
  const o = j && j.oauthAccount
  if (!isObj(o)) return null
  const str = (v) => (typeof v === 'string' && v ? v : null)
  return {
    email: str(o.emailAddress),
    org: str(o.organizationName),
    displayName: str(o.displayName),
    tier: str(o.userRateLimitTier) || str(o.organizationRateLimitTier),
    accountUuid: str(o.accountUuid),
  }
}

const DEFAULT_NAME = '(default)'

function iconText(icon) {
  return String(icon || 'account').split('+').map((i) => '$(' + i + ')').join('')
}

function displayOf(root, name) {
  const reg = readRegistry(root)
  if (name === DEFAULT_NAME) {
    const d = reg.defaults || {}
    return { label: d.label || DEFAULT_NAME, icon: d.icon || 'home', color: validColor(d.color) ? d.color : null }
  }
  const a = reg.accounts.find((x) => x.name === name)
  const d = (reg.display || {})[name] || {}
  const color = (a && a.color) || d.color
  return { label: (a && a.label) || d.label || name, icon: (a && a.icon) || d.icon || 'account',
    color: validColor(color) ? color : null }
}

function mergeDisplay(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (!['label', 'icon', 'color'].includes(k)) continue
    if (v === null) delete target[k]
    else target[k] = v
  }
  return target
}

function setDisplay(root, name, patch) {
  if (name !== DEFAULT_NAME && !validName(name)) throw new Error('Invalid account name: ' + name)
  const clean = {}
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null) clean[k] = null
    else if (k === 'label' && validLabel(v)) clean.label = v
    else if (k === 'icon' && validIcon(v)) clean.icon = v
    else if (k === 'color' && validColor(v)) clean.color = v
  }
  updateRegistry(root, (reg) => {
    if (name === DEFAULT_NAME) {
      reg.defaults = mergeDisplay({ ...(reg.defaults || {}) }, clean)
    } else {
      const a = reg.accounts.find((x) => x.name === name)
      if (a) mergeDisplay(a, clean)
      else reg.display = { ...(reg.display || {}), [name]: mergeDisplay({ ...((reg.display || {})[name] || {}) }, clean) }
    }
  })
  return displayOf(root, name)
}

function getRemote(root, name) {
  const r = readRegistry(root).remote || {}
  return r[name] === 'off' ? 'off' : 'on'
}

function setRemote(root, name, value) {
  if (!validName(name)) throw new Error('Invalid account name: ' + name)
  updateRegistry(root, (reg) => {
    reg.remote = { ...(reg.remote || {}) }
    if (value === 'off') reg.remote[name] = 'off'
    else delete reg.remote[name]
  })
  return getRemote(root, name)
}

function remoteManaged(root) {
  return Object.keys(readRegistry(root).remote || {}).length > 0
}

function getArtifacts(root, name) {
  const r = readRegistry(root).artifacts || {}
  return r[name] === 'off' ? 'off' : 'on'
}

function setArtifacts(root, name, value) {
  if (!validName(name)) throw new Error('Invalid account name: ' + name)
  updateRegistry(root, (reg) => {
    reg.artifacts = { ...(reg.artifacts || {}) }
    if (value === 'off') reg.artifacts[name] = 'off'
    else delete reg.artifacts[name]
  })
  return getArtifacts(root, name)
}

function artifactsManaged(root) {
  return Object.keys(readRegistry(root).artifacts || {}).length > 0
}

function getArtifactsAdded(root) {
  return cleanArtifactsAdded(readRegistry(root).artifactsAdded)
}

function setArtifactsAdded(root, rec) {
  updateRegistry(root, (reg) => {
    const clean = cleanArtifactsAdded(rec)
    if (clean) reg.artifactsAdded = clean
    else delete reg.artifactsAdded
  })
}

function cleanArtifactsAdded(r) {
  if (!isObj(r)) return null
  const deny = [...new Set((Array.isArray(r.deny) ? r.deny : []).filter((s) => typeof s === 'string' && s.length > 0))]
  if (!deny.length) return null
  return { deny, createdDeny: r.createdDeny === true, createdPermissions: r.createdPermissions === true }
}

const PINNED_KEY = 'autoContinuePinned'
const PINNED_PICK_KEY = 'autoContinuePinnedPick'
const PINNED_ORDER_KEY = 'autoContinuePinnedOrder'
const PINNED_OFF_KEY = 'autoContinuePinnedOff'
const WEEKLY_KEY = 'autoContinueWeekly'
const PINNED_EARLY_KEY = 'autoContinuePinnedEarly'
const PINNED_WEEKLY_KEY = 'autoContinuePinnedWeekly'

const cleanOrder = (o) => [...new Set((Array.isArray(o) ? o : []).filter(validName))].slice(0, 32)
const validPinnedEarly = (v) => v === null || autoContinueLib.validEarly(v)

function getAutoContinue(root) {
  const reg = readRegistry(root)
  const ac = autoContinueLib.cleanSettings(reg.autoContinue)
  ac.pinnedSet = autoContinueLib.PINNED_MODES.includes(reg[PINNED_KEY])
  if (ac.pinnedSet) ac.pinned = reg[PINNED_KEY]
  ac.pinnedPickSet = autoContinueLib.PINNED_PICKS.includes(reg[PINNED_PICK_KEY])
  ac.pinnedPick = ac.pinnedPickSet ? reg[PINNED_PICK_KEY] : ac.pick
  ac.pinnedOrderSet = Array.isArray(reg[PINNED_ORDER_KEY])
  ac.pinnedOrder = ac.pinnedOrderSet ? cleanOrder(reg[PINNED_ORDER_KEY]) : ac.order.slice()
  ac.pinnedOff = cleanOrder(reg[PINNED_OFF_KEY])
  ac.weeklySet = autoContinueLib.validWeekly(reg[WEEKLY_KEY])
  ac.weekly = ac.weeklySet ? reg[WEEKLY_KEY] : autoContinueLib.EARLY_WEEKLY
  ac.pinnedEarlySet = Object.prototype.hasOwnProperty.call(reg, PINNED_EARLY_KEY) && validPinnedEarly(reg[PINNED_EARLY_KEY])
  ac.pinnedEarly = ac.pinnedEarlySet ? reg[PINNED_EARLY_KEY] : null
  ac.pinnedWeeklySet = autoContinueLib.validWeekly(reg[PINNED_WEEKLY_KEY])
  ac.pinnedWeekly = ac.pinnedWeeklySet ? reg[PINNED_WEEKLY_KEY] : ac.weekly
  return ac
}

function setAutoContinue(root, patch) {
  const { pinned, pinnedPick, pinnedOrder, pinnedOff, weekly, pinnedEarly, pinnedWeekly, ...rest } = patch || {}
  const p = patch || {}
  updateRegistry(root, (reg) => {
    reg.autoContinue = autoContinueLib.cleanSettings({ ...(reg.autoContinue || {}), ...rest })
    delete reg.autoContinue.pinned
    if (autoContinueLib.PINNED_MODES.includes(pinned)) reg[PINNED_KEY] = pinned
    if (autoContinueLib.PINNED_PICKS.includes(pinnedPick)) reg[PINNED_PICK_KEY] = pinnedPick
    if (Array.isArray(pinnedOrder)) reg[PINNED_ORDER_KEY] = cleanOrder(pinnedOrder)
    if (Array.isArray(pinnedOff)) reg[PINNED_OFF_KEY] = cleanOrder(pinnedOff)
    if (autoContinueLib.validWeekly(weekly)) reg[WEEKLY_KEY] = weekly
    if (autoContinueLib.validWeekly(pinnedWeekly)) reg[PINNED_WEEKLY_KEY] = pinnedWeekly
    if (Object.prototype.hasOwnProperty.call(p, 'pinnedEarly') && validPinnedEarly(pinnedEarly)) reg[PINNED_EARLY_KEY] = pinnedEarly
  })
  return getAutoContinue(root)
}

const LABELS_KEY = 'autoContinueLabels'
const CHAT_LABELS_KEY = 'autoContinueChatLabels'
const FOLDER_LABELS_KEY = 'autoContinueFolderLabels'

const validChatId = (k) => typeof k === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(k)

const LABEL_ENTRIES_MAX = 500
function cleanLabelMap(m, ok) {
  const kept = []
  for (const [k, v] of Object.entries(isObj(m) ? m : {})) {
    if (!ok(k)) continue
    const list = autoContinueLib.cleanLabels(v)
    if (list.length) kept.push([k, list])
  }
  return Object.fromEntries(kept.slice(-LABEL_ENTRIES_MAX))
}

function getLabels(root) {
  const reg = readRegistry(root)
  return {
    accounts: cleanLabelMap(reg[LABELS_KEY], validName),
    chats: cleanLabelMap(reg[CHAT_LABELS_KEY], validChatId),
    folders: cleanLabelMap(reg[FOLDER_LABELS_KEY], (k) => path.isAbsolute(k)),
  }
}

function setLabels(root, kind, key, labels) {
  const spec = { account: [LABELS_KEY, validName], chat: [CHAT_LABELS_KEY, validChatId], folder: [FOLDER_LABELS_KEY, (k) => path.isAbsolute(k)] }[kind]
  if (!spec) throw new Error('Unknown label kind: ' + kind)
  const k = kind === 'folder' ? pinKey(key) : key
  if (!k || !spec[1](k)) throw new Error('Invalid ' + kind + ' for labels')
  const list = autoContinueLib.cleanLabels(labels)
  let stored = []
  updateRegistry(root, (reg) => {
    const m = cleanLabelMap(reg[spec[0]], spec[1])
    delete m[k]
    if (list.length) m[k] = list
    reg[spec[0]] = cleanLabelMap(m, spec[1])
    stored = reg[spec[0]][k] || []
  })
  return stored
}

function allLabels(root) {
  const l = getLabels(root)
  return autoContinueLib.cleanLabels([].concat(...[l.accounts, l.chats, l.folders].map((m) => [].concat(...Object.values(m)))))
}

function getKeepAlive(root, name) { return (readRegistry(root).keepAlive || {})[name] === 'on' }

function keepAliveNames(root) { return Object.keys(readRegistry(root).keepAlive || {}) }

function setKeepAlive(root, name, on) {
  if (!validName(name)) throw new Error('Invalid account name: ' + name)
  updateRegistry(root, (reg) => {
    reg.keepAlive = { ...(reg.keepAlive || {}) }
    if (on) reg.keepAlive[name] = 'on'
    else delete reg.keepAlive[name]
  })
  return getKeepAlive(root, name)
}

function getIncludeModels(root, name) { return (readRegistry(root).includeModels || {})[name] !== 'off' }

function modelsOff(root) { return new Set(Object.keys(readRegistry(root).includeModels || {})) }

function setIncludeModels(root, name, on) {
  if (!validName(name)) throw new Error('Invalid account name: ' + name)
  updateRegistry(root, (reg) => {
    reg.includeModels = { ...(reg.includeModels || {}) }
    if (on) delete reg.includeModels[name]
    else reg.includeModels[name] = 'off'
  })
  return getIncludeModels(root, name)
}

const GROUP_MAX = 40
const GROUP_NAME_MAX = 32
function cleanGroup(g) {
  if (typeof g !== 'string') return null
  const t = g.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()
  return t && t.length <= GROUP_NAME_MAX ? t : null
}
function cleanGroups(list) {
  const out = []
  for (const g of Array.isArray(list) ? list : []) {
    const t = cleanGroup(g)
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t)
  }
  return out.slice(0, GROUP_MAX)
}

function getGroups(root) {
  const reg = readRegistry(root)
  return cleanGroups([...(reg.groups || []), ...[].concat(...Object.values(reg.accountGroups || {}))])
}

function groupsOf(root, name) { return ((readRegistry(root).accountGroups || {})[name] || []).slice() }

function dropFromGroups(root, name) {
  let had = false
  updateRegistry(root, (reg) => {
    const of = { ...(reg.accountGroups || {}) }
    if (!of[name]) return
    had = true
    reg.groups = cleanGroups([...(reg.groups || []), ...of[name]])
    delete of[name]
    reg.accountGroups = of
  })
  return had
}

function groupedNames(root) { return Object.keys(readRegistry(root).accountGroups || {}) }

function changeGroups(root, op, group, name) {
  const g = cleanGroup(group)
  if (!g) throw new Error('A group name is 1 to 32 characters.')
  if ((op === 'add' || op === 'remove') && !validName(name)) throw new Error('Invalid account name: ' + name)
  const same = (x) => x.toLowerCase() === g.toLowerCase()
  let out = true
  updateRegistry(root, (reg) => {
    const all = cleanGroups([...(reg.groups || []), ...[].concat(...Object.values(reg.accountGroups || {}))])
    const of = { ...(reg.accountGroups || {}) }
    const known = all.find(same)
    if (op === 'create' || op === 'add') { if (!known) all.push(g) }
    if (op === 'add') { const mine = of[name] || []; if (!mine.some(same)) of[name] = [...mine, known || g] }
    if (op === 'remove') { of[name] = (of[name] || []).filter((x) => !same(x)); if (!of[name].length) delete of[name] }
    if (op === 'delete') {
      if (Object.values(of).some((l) => l.some(same))) { out = false; return }
      reg.groups = all.filter((x) => !same(x))
    } else reg.groups = all
    reg.accountGroups = of
  })
  return out
}

const LIVE_LOG_MAX = 300
function getLiveLog(root) { return readRegistry(root).liveLog || [] }

const LIVE_BY = ['page', 'command', 'roomback', 'autocontinue', 'early', 'switchback', 'added', 'hub', 'seen']

const SEEN_FIX_MS = 30 * 1000

function recordLive(root, name, at, by) {
  if (!validName(name)) return false
  const when = at || Date.now()
  const fix = (last) => LIVE_BY.includes(by) && by !== 'seen' && last.by === 'seen' && Math.abs(when - last.at) < SEEN_FIX_MS
  const log = getLiveLog(root)
  if (log.length && log[log.length - 1].name === name && !fix(log[log.length - 1])) return false
  return updateRegistry(root, (reg) => {
    const cur = reg.liveLog || []
    const last = cur.length ? cur[cur.length - 1] : null
    if (last && last.name === name) {
      if (!fix(last)) return false
      reg.liveLog = cur.slice(0, -1).concat([{ ...last, by }])
      return true
    }
    const e = { name, at: when }
    if (LIVE_BY.includes(by)) e.by = by
    reg.liveLog = cur.concat([e]).slice(-LIVE_LOG_MAX)
    return true
  })
}

function pinKey(folder) {
  if (!folder) return null
  let p = path.resolve(folder)
  try { p = fs.realpathSync.native(p) } catch {  }
  while (p.length > 1 && /[\\/]$/.test(p) && !/^[A-Za-z]:[\\/]$/.test(p)) p = p.slice(0, -1)
  return process.platform === 'win32' ? p.toLowerCase() : p
}

function findPinKey(pins, folder) {
  const key = pinKey(folder)
  if (!key) return null
  if (Object.prototype.hasOwnProperty.call(pins, key)) return key
  return Object.keys(pins).find((k) => pinKey(k) === key) || null
}

function getPins(root) { return { ...(readRegistry(root).pins || {}) } }

function getPin(root, folder) {
  const pins = readRegistry(root).pins || {}
  const key = findPinKey(pins, folder)
  const v = key ? pins[key] : null
  return validName(v) ? v : null
}

function setPin(root, folder, name) {
  const key = pinKey(folder)
  if (!key) throw new Error('No folder to pin')
  if (name !== null && !validName(name)) throw new Error('Invalid account name: ' + name)
  updateRegistry(root, (reg) => {
    reg.pins = { ...(reg.pins || {}) }
    const old = findPinKey(reg.pins, folder)
    if (old && old !== key) delete reg.pins[old]
    if (name) reg.pins[key] = name
    else delete reg.pins[key]
  })
  return getPin(root, folder)
}

function unpinAccount(root, name) {
  return updateRegistry(root, (reg) => {
    const before = Object.keys(reg.pins || {}).length
    reg.pins = Object.fromEntries(Object.entries(reg.pins || {}).filter(([, v]) => v !== name))
    return before - Object.keys(reg.pins).length
  })
}

module.exports = {
  defaultRoot, getRoot, rootFrom, ensureRoot, ownRoot, sharedPlace, lockdown, registryPath,
  readRegistry, readRegistryStrict, writeRegistry, updateRegistry, registryError, sanitize, RegistryUnreadableError,
  configDir, validName, safeName, addAccount, removeAccount, setActive, getActive, identity, isAuthed, nameForConfigDir,
  getMode, setMode, identityFromFile,
  DEFAULT_NAME, validIcon, COLORS, validColor, iconText, validLabel, displayOf, setDisplay,
  getRemote, setRemote, remoteManaged, getArtifacts, setArtifacts, artifactsManaged, getArtifactsAdded, setArtifactsAdded,
  getLiveLog, recordLive, LIVE_BY, getAutoContinue, setAutoContinue, getKeepAlive, setKeepAlive, keepAliveNames,
  getIncludeModels, setIncludeModels, modelsOff, getGroups, groupsOf, changeGroups, dropFromGroups, groupedNames, cleanGroup, GROUP_NAME_MAX,
  pinKey, getPins, getPin, setPin, unpinAccount,
  getLabels, setLabels, allLabels, LABELS_KEY, CHAT_LABELS_KEY, FOLDER_LABELS_KEY,
}
