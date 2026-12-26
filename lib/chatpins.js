const fs = require('fs')
const path = require('path')

const fsx = require('./fsx')
const store = require('./store')

const FILE = 'chat-pins.tsv'
const WRAPPER_FILE = 'pins.tsv'
const ENV = 'CLAUDESWITCHER_PINS'
const ID = /^[A-Za-z0-9-]{8,64}$/

function file(root) { return path.join(root, FILE) }
function wrapperFile(root) { return path.join(root, WRAPPER_FILE) }

function validId(id) { return typeof id === 'string' && ID.test(id) }

function read(root, opts) {
  let text
  if (opts && opts.fresh) { try { text = fs.readFileSync(file(root), 'utf8') } catch { text = null } } else text = fsx.readKept(file(root))
  if (text === null) return []
  const out = []
  for (const line of text.split(/\r?\n/)) {
    const [id, name, title, kind] = line.split('\t')
    if (validId(id) && store.validName(name)) out.push(kind === 'terminal' ? { id, name, title: title || null, terminal: true } : { id, name, title: title || null })
  }
  return out
}

function write(root, pins) {
  const text = pins.map((p) => [p.id, p.name, p.title || ''].concat(p.terminal ? ['terminal'] : []).join('\t')).join('\n') + (pins.length ? '\n' : '')
  fsx.writeFileAtomic(file(root), text)
}

const LOCK = 'chat-pins'
const BUSY = 'The chat pins are busy in another window. Try again in a moment.'
const WAIT_MS = 6000
const SYNC_WAIT_MS = 300
function update(root, fn) {
  const release = require('./locks').acquireSync(root, LOCK, { staleMs: 10000, waitMs: SYNC_WAIT_MS })
  if (!release) throw new Error(BUSY)
  try {
    const next = fn(read(root, { fresh: true }))
    if (next) write(root, next)
  } finally { release() }
}

async function updateAsync(root, fn, opts) {
  const waitMs = opts && opts.waitMs !== undefined ? opts.waitMs : WAIT_MS
  const release = await require('./locks').acquire(root, LOCK, { staleMs: 10000, waitMs, pollMs: 50 })
  if (!release) throw new Error(BUSY)
  try {
    const next = fn(read(root, { fresh: true }))
    if (next) write(root, next)
  } finally { release() }
}

function setStep(id, name, title, opts) {
  if (!validId(id)) throw new Error('Not a chat id: ' + id)
  if (!store.validName(name)) throw new Error('Invalid account name: ' + name)
  const t = title ? String(title).replace(/[\t\r\n]+/g, ' ').trim().slice(0, 120) : null
  return (pins) => {
    const before = pins.find((p) => p.id === id)
    const terminal = !!((opts && opts.terminal) || (before && before.terminal))
    return pins.filter((p) => p.id !== id).concat([terminal ? { id, name, title: t, terminal: true } : { id, name, title: t }])
  }
}
function set(root, id, name, title, opts) { update(root, setStep(id, name, title, opts)) }
async function setAsync(root, id, name, title, opts) { await updateAsync(root, setStep(id, name, title, opts), opts) }

function removeStep(id, out) {
  return (pins) => {
    const left = pins.filter((p) => p.id !== id)
    out.gone = left.length !== pins.length
    return out.gone ? left : null
  }
}
function remove(root, id) { const out = { gone: false }; update(root, removeStep(id, out)); return out.gone }
async function removeAsync(root, id, opts) { const out = { gone: false }; await updateAsync(root, removeStep(id, out), opts); return out.gone }

function forgetStep(name) {
  return (pins) => {
    const left = pins.filter((p) => p.name !== name)
    return left.length !== pins.length ? left : null
  }
}
function forget(root, name) { update(root, forgetStep(name)) }
async function forgetAsync(root, name, opts) { await updateAsync(root, forgetStep(name), opts) }

function forgetIdsStep(name, ids) {
  const set = new Set(ids || [])
  return (pins) => {
    const left = pins.filter((p) => !(p.name === name && set.has(p.id)))
    return left.length !== pins.length ? left : null
  }
}
async function forgetIdsAsync(root, name, ids, opts) { await updateAsync(root, forgetIdsStep(name, ids), opts) }

function loginLine(name, login) {
  if (!login || typeof login !== 'object') return null
  const at = login.expiresAt
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return null
  if (typeof login.dir !== 'string' || !login.dir || /[\t\r\n]/.test(login.dir)) return null
  return ['login', name, String(Math.floor(at)), login.dir].join('\t')
}

function passLine(name, pass) {
  if (!pass || typeof pass !== 'object') return null
  const at = pass.expiresAt
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return null
  if (typeof pass.file !== 'string' || !pass.file || /[\t\r\n]/.test(pass.file)) return null
  return ['pass', name, String(Math.floor(at)), pass.file].join('\t')
}

function updatePassLine(root, name, pass) {
  const want = passLine(name, pass)
  if (!want) return false
  const text = fsx.readKept(wrapperFile(root))
  if (text === null) return false
  let changed = false
  let found = false
  const lines = text.split('\n').map((l) => {
    const p = l.split('\t')
    if (p[0] !== 'pass' || p[1] !== name) return l
    found = true
    if (l === want) return l
    changed = true
    return want
  })
  if (!found) {
    if (!pinnedInList(text, name) && liveInList(text) !== name && !pinnedAnywhere(root, name)) return false
    lines.unshift(want)
    changed = true
  }
  if (!changed) return false
  try { if (fs.readFileSync(wrapperFile(root), 'utf8') !== text) return false } catch { return false }
  fsx.writeFileAtomic(wrapperFile(root), lines.join('\n'))
  return true
}

function pinnedInList(text, name) {
  return String(text || '').split('\n').some((l) => { const p = l.split('\t'); return (p[0] === 'chat' || p[0] === 'folder') && p[2] === name })
}

function liveInList(text) {
  for (const l of String(text || '').split('\n')) { const p = l.replace(/\r$/, '').split('\t'); if (p.length === 2 && p[0] === 'live' && store.validName(p[1])) return p[1] }
  return null
}

function liveOf(root) { return liveInList(fsx.readKept(wrapperFile(root))) }

function pinnedAnywhere(root, name) {
  try { if (read(root).some((p) => p.name === name)) return true } catch {  }
  try { return Object.values(store.getPins(root) || {}).includes(name) } catch { return false }
}

function writeWrapperFile(root, folderPins, loginOf, passOf, live) {
  const getPass = passOf || ((name) => require('./pockets').wrapperPass(root, name))
  const logins = new Map()
  const passes = new Map()
  const lineFor = (name) => {
    if (!logins.has(name)) {
      let l = null
      let p = null
      try { l = store.validName(name) ? loginLine(name, loginOf(name)) : null } catch { l = null }
      try { p = store.validName(name) ? passLine(name, getPass(name)) : null } catch { p = null }
      logins.set(name, l)
      passes.set(name, p)
    }
    return logins.get(name) || passes.get(name)
  }
  const pinLines = []
  for (const p of read(root)) if (lineFor(p.name)) pinLines.push(['chat', p.id, p.name].join('\t'))
  for (const f of folderPins || []) {
    if (!f || !f.folder || /[\t\r\n]/.test(f.folder) || !store.validName(f.name) || !lineFor(f.name)) continue
    pinLines.push(['folder', f.folder, f.name].join('\t'))
  }
  let liveLine = null
  if (typeof live === 'string' && store.validName(live)) {
    let p = passes.has(live) ? passes.get(live) : null
    if (!passes.has(live)) { try { p = passLine(live, getPass(live)) } catch { p = null } if (p) passes.set(live, p) }
    if (p) liveLine = ['live', live].join('\t')
  }
  const lines = [...passes.values()].filter(Boolean).concat([...logins.values()].filter(Boolean), liveLine ? [liveLine] : [], pinLines)
  fsx.writeFileAtomic(wrapperFile(root), lines.join('\n') + (lines.length ? '\n' : ''))
  return pinLines.length + (liveLine ? 1 : 0)
}

function foldsCase(dir) {
  const p = String(dir || '')
  let flip = p.toUpperCase()
  if (flip === p) flip = p.toLowerCase()
  if (flip === p) return true
  let a
  try { a = fs.statSync(p) } catch { return true }
  try {
    const b = fs.statSync(flip)
    return a.ino === b.ino && a.dev === b.dev
  } catch { return false }
}

function pinFor(lines, sessionId, cwd, platform, folds) {
  const win = (platform || process.platform) === 'win32'
  const mac = (platform || process.platform) === 'darwin' && (!cwd || (folds || foldsCase)(cwd))
  const norm = (p) => { let x = String(p || '').replace(/[\\/]+$/, ''); if (win) x = x.replace(/\//g, '\\').toLowerCase(); else if (mac) x = x.toLowerCase(); return x }
  const sep = win ? '\\' : '/'
  let folderHit = null
  let real = ''
  if (cwd) { try { real = norm(fs.realpathSync.native(String(cwd))) } catch { real = '' } }
  const under = (c, f) => !!c && (c === f || c.startsWith(f + sep))
  for (const line of lines) {
    const [kind, key, name] = line.split('\t')
    if (kind === 'chat' && sessionId && key === sessionId) return name
    if (kind === 'folder' && cwd) {
      const f = norm(key)
      if ((under(norm(cwd), f) || under(real, f)) && (!folderHit || f.length > folderHit.len)) folderHit = { name, len: f.length }
    }
  }
  return folderHit ? folderHit.name : null
}

function wrapperName(platform) { return (platform || process.platform) === 'win32' ? 'claude-wrapper.exe' : 'claude-wrapper.sh' }

function installedWrapper(root, platform) { return path.join(root, 'bin', wrapperName(platform)) }

function installWrapper(root, extensionDir, platform, opts) {
  const o = opts || {}
  const name = wrapperName(platform)
  const src = path.join(extensionDir, 'wrapper', name)
  const dest = installedWrapper(root, platform)
  if (!fs.existsSync(src)) return fs.existsSync(dest) ? dest : null
  const data = fs.readFileSync(src)
  let same = false
  try { same = fs.readFileSync(dest).equals(data) } catch {  }
  dropOldWrappers(dest)
  if (!same) {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const write = o.writeFileAtomic || fsx.writeFileAtomic
    try { write(dest, data) } catch (e) {
      if (!fs.existsSync(dest)) throw e
      const aside = dest + '.old-' + Date.now()
      try { fs.renameSync(dest, aside) } catch { if (o.log) o.log('the wrapper is in use; kept the old one (' + (e && e.message) + ')'); return dest }
      try { write(dest, data) } catch (e2) {
        try { fs.renameSync(aside, dest) } catch {  }
        if (!fs.existsSync(dest)) throw e2
        if (o.log) o.log('the wrapper is in use; kept the old one (' + (e2 && e2.message) + ')')
        return dest
      }
    }
  }
  if ((platform || process.platform) !== 'win32') { try { fs.chmodSync(dest, 0o755) } catch {  } }
  return dest
}

function carriesWrapper(extensionDir, platform) {
  return !!extensionDir && fs.existsSync(path.join(extensionDir, 'wrapper', wrapperName(platform)))
}

function dropOldWrappers(dest) {
  let names = []
  try { names = fs.readdirSync(path.dirname(dest)) } catch { return }
  const base = path.basename(dest) + '.old-'
  for (const n of names) {
    if (!n.startsWith(base)) continue
    try { fs.unlinkSync(path.join(path.dirname(dest), n)) } catch {  }
  }
}

function samePath(a, b) {
  if (!a || !b) return false
  const n = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b)
}

function wrapperAction(current, ours, anyPins, usable) {
  const isOurs = samePath(current, ours)
  if (current && !isOurs) return 'foreign'
  if (usable === false) return isOurs ? 'off' : 'keep'
  if (anyPins) return isOurs ? 'keep' : 'on'
  return isOurs ? 'off' : 'keep'
}

function tabMatches(label, title) {
  const even = (v) => String(v || '').replace(/\s+/g, ' ').trim()
  const l = even(label)
  const t = even(title)
  if (!l || !t) return false
  if (l.endsWith('\u2026')) {
    const start = l.slice(0, -1).trimEnd()
    return start !== '' && t !== start && t.startsWith(start)
  }
  return l === t
}

function sessionIdOf(args) {
  let sid = null
  for (let i = 1; i < args.length; i++) {
    const a = args[i]
    if ((a === '--resume' || a === '--session-id') && i + 1 < args.length) sid = args[i + 1]
    else if (a.startsWith('--resume=')) sid = a.slice(9)
    else if (a.startsWith('--session-id=')) sid = a.slice(13)
  }
  return validId(sid) ? sid : null
}

function projectSlug(folder) { return String(folder).replace(/[^A-Za-z0-9]/g, '-') }

function titleOf(fp) {
  let fd
  let raw = null
  let prompt = null
  try {
    fd = fs.openSync(fp, 'r')
    const size = fs.fstatSync(fd).size
    const len = Math.min(size, 512 * 1024)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, size - len)
    const text = buf.toString('utf8')
    let custom = null
    let ai = null
    for (const m of text.matchAll(/"type":"custom-title","customTitle":"((?:[^"\\]|\\.)*)"/g)) custom = m[1]
    for (const m of text.matchAll(/"type":"ai-title","aiTitle":"((?:[^"\\]|\\.)*)"/g)) ai = m[1]
    for (const m of text.matchAll(/"type":"last-prompt","lastPrompt":"((?:[^"\\]|\\.)*)"/g)) prompt = m[1]
    raw = custom || ai
  } catch { return null } finally { if (fd !== undefined) try { fs.closeSync(fd) } catch {  } }
  const decode = (s) => { try { return JSON.parse('"' + s + '"') } catch { return null } }
  if (raw) return decode(raw)
  const last = prompt ? (decode(prompt) || '').replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  return last || firstPromptOf(fp)
}

function chatFile(projectsRoot, id) {
  if (!validId(id)) return null
  let dirs = []
  try { dirs = fs.readdirSync(projectsRoot) } catch { return null }
  for (const d of dirs) {
    const f = path.join(projectsRoot, d, id + '.jsonl')
    if (fs.existsSync(f)) return f
  }
  return null
}

function firstPromptOf(fp) {
  let fd
  try {
    fd = fs.openSync(fp, 'r')
    const len = Math.min(fs.fstatSync(fd).size, 256 * 1024)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, 0)
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('"type":"user"')) continue
      let j
      try { j = JSON.parse(line) } catch { continue }
      if (!j || j.type !== 'user' || j.isMeta || j.isSidechain || !j.message) continue
      const c = j.message.content
      const parts = typeof c === 'string' ? [c]
        : Array.isArray(c) && !c.some((x) => x && x.type === 'tool_result')
          ? c.filter((x) => x && x.type === 'text' && typeof x.text === 'string').map((x) => x.text) : []
      const text = parts.map((t) => t.replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gi, ' ')).join(' ').replace(/\s+/g, ' ').trim()
      if (!text || text.startsWith('<')) continue
      return text.slice(0, 200)
    }
    return null
  } catch { return null } finally { if (fd !== undefined) try { fs.closeSync(fd) } catch {  } }
}

function listChats(projectsRoot, folder, max) {
  const dir = path.join(projectsRoot, projectSlug(folder))
  let names = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  const chats = []
  for (const n of names) {
    if (!n.endsWith('.jsonl')) continue
    const id = n.slice(0, -6)
    if (!validId(id)) continue
    let at = 0
    try { at = fs.statSync(path.join(dir, n)).mtimeMs } catch { continue }
    chats.push({ id, at, file: path.join(dir, n) })
  }
  chats.sort((a, b) => b.at - a.at)
  return chats.slice(0, max || 30).map((c) => ({ id: c.id, at: c.at, title: titleOf(c.file) }))
}

module.exports = {
  FILE, WRAPPER_FILE, ENV, file, wrapperFile, validId, read, set, remove, forget, setAsync, removeAsync, forgetAsync, forgetIdsAsync, writeWrapperFile, updatePassLine, liveOf, pinFor, foldsCase,
  wrapperName, installedWrapper, installWrapper, carriesWrapper, wrapperAction, samePath, sessionIdOf, tabMatches,
  projectSlug, titleOf, listChats, chatFile,
}
