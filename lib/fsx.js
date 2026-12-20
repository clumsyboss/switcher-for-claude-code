const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

class UnreadableJsonError extends Error {
  constructor(file, why) {
    super(path.basename(file) + " couldn't be read as JSON (" + why + '), so it was left unchanged')
    this.code = 'EUNREADABLEJSON'
    this.file = file
    this.why = why
  }
}

class ConcurrentWriteError extends Error {
  constructor(file, extra) {
    super(path.basename(file) + ' was changed by something else while it was being updated')
    this.code = 'ECONCURRENTWRITE'
    this.file = file
    this.unchanged = true
    if (extra) Object.assign(this, extra)
  }
}

class HeldFileError extends Error {
  constructor(file, renameError, inPlaceError, putBack, copy) {
    super('Another program is holding ' + path.basename(file) + ' open, so it couldn\'t be changed' +
      (putBack === false ? ': a write into it went wrong and what it held could not be put back, so it may be damaged (' +
        tildeIn(inPlaceError && inPlaceError.message) + ')' + (copy ? '. A copy of what it held: ' + tilde(copy) : '') : ''))
    this.code = 'EHELD'
    this.file = file
    this.renameError = renameError
    this.inPlaceError = inPlaceError
    this.putBack = putBack !== false
    this.unchanged = putBack !== false
    this.copy = copy || null
    this.temp = null
  }
}

class ReadOnlyFileError extends Error {
  constructor(file, cause, readOnly, renameError) {
    super(readOnly
      ? tilde(file) + ' is marked read-only, so it couldn\'t be changed (clear "Read-only" in its Properties)'
      : 'This user may not change ' + tilde(file) + ' (' + ((cause && cause.code) || '?') + '), so it was left unchanged')
    this.code = 'EREADONLY'
    this.file = file
    this.readOnly = !!readOnly
    this.cause = cause
    this.renameError = renameError
    this.unchanged = true
  }
}

function tilde(file, home) {
  if (!file) return file
  const rel = path.relative(home || os.homedir(), file)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? '~/' + rel.split(path.sep).join('/') : file
}

function inPlaceLine(what, copy, home) {
  return what + ' was held by another program: written in place' + (copy ? '; what it held before is kept in ' + tilde(copy, home) : '')
}

function tildeIn(text, home) {
  let s = String(text === undefined || text === null ? '' : text)
  for (const h of new Set([home, os.homedir()].filter(Boolean))) {
    const parts = path.resolve(h).split(/[\\/]+/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    if (!parts.length) continue
    const lead = /^[\\/]/.test(path.resolve(h)) ? '[\\\\/]' : ''
    const re = new RegExp(lead + parts.join('[\\\\/]+') + '(?![^\\\\/\'"\\s),;:])((?:[\\\\/][^\'"\\s\\\\/]*)*)', process.platform === 'win32' ? 'gi' : 'g')
    s = s.replace(re, (m, rest) => '~' + String(rest || '').replace(/\\/g, '/'))
  }
  return s
}

function stripBom(s) { return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s }

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms))
}

function stamp(file) {
  try {
    const st = fs.statSync(file)
    return { size: st.size, mtimeMs: st.mtimeMs }
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

function sameStamp(a, b) {
  if (!a || !b) return a === b
  return a.size === b.size && a.mtimeMs === b.mtimeMs
}

function readWithStamp(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const st = fs.fstatSync(fd)
    return { text: fs.readFileSync(fd, 'utf8'), stamp: { size: st.size, mtimeMs: st.mtimeMs } }
  } finally { fs.closeSync(fd) }
}

function readJsonForWrite(file) {
  let got
  try { got = readWithStamp(file) } catch (e) {
    if (e.code === 'ENOENT') return { data: {}, stamp: null }
    throw e
  }
  let data
  try { data = JSON.parse(stripBom(got.text)) } catch (e) { throw new UnreadableJsonError(file, e.message) }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new UnreadableJsonError(file, 'not a JSON object')
  }
  return { data, stamp: got.stamp }
}

const kept = new Map()
const keptKinds = new Set(['text'])
const KEEP_AFTER_MS = 3000
const KEEP_AFTER_FINE_MS = 100
const KEPT_MAX = 1000
const wallNow = Date.now

function keptStamp(file) {
  let st
  try { st = fs.statSync(file, { bigint: true }) } catch { return null }
  const changed = Number(st.mtimeNs > st.ctimeNs ? st.mtimeNs : st.ctimeNs) / 1e6
  const wholeSeconds = st.mtimeNs % 1000000000n === 0n || st.ctimeNs % 1000000000n === 0n
  return { stamp: st.size + ':' + st.mtimeNs + ':' + st.ctimeNs + ':' + st.ino,
    settled: wallNow() - changed > (wholeSeconds ? KEEP_AFTER_MS : KEEP_AFTER_FINE_MS), isFile: st.isFile(), coarse: wholeSeconds }
}

function readKept(file, kind, pick, opts) {
  const k = kind || 'text'
  keptKinds.add(k)
  const key = k + '\0' + file
  if (opts && opts.trust && kept.has(key)) return kept.get(key).value
  const st = keptStamp(file)
  if (!st) { kept.delete(key); return null }
  const stamp = st.stamp
  const hit = kept.get(key)
  if (hit && hit.stamp === stamp) return hit.value
  let value
  try {
    const text = fs.readFileSync(file, 'utf8')
    value = pick ? pick(text) : text
  } catch { kept.delete(key); return null }
  if (typeof value !== 'string') value = null
  if (st.isFile && st.settled) {
    kept.delete(key)
    kept.set(key, { stamp, value })
    if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value)
  } else kept.delete(key)
  return value
}

function readJsonKept(file, fallback, opts) {
  const text = readKept(file, 'text', null, opts)
  if (text === null) return fallback
  try {
    const v = JSON.parse(stripBom(text))
    return v === null || v === undefined ? fallback : v
  } catch { return fallback }
}

function forgetKept(file) {
  for (const k of keptKinds) kept.delete(k + '\0' + file)
}

function readJsonLoose(file, fallback) {
  try {
    const v = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')))
    return v === null || v === undefined ? fallback : v
  } catch { return fallback }
}

function writeTarget(file) {
  let st
  try { st = fs.lstatSync(file) } catch { return file }
  if (!st.isSymbolicLink()) return file
  try { return fs.realpathSync(file) } catch {
    return path.resolve(path.dirname(file), fs.readlinkSync(file))
  }
}

function tempName(target) {
  return target + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex')
}

const TEMP_RE = /\.tmp-(\d+)(?:-[0-9a-f]{8})?$/

const RENAME_RETRY_MS = 4000
const HELD_CODES = ['EPERM', 'EBUSY', 'EACCES']
const HELD_RECENT_MS = 60 * 1000
const IN_PLACE_OPEN_RETRY_MS = 500
const COPIES_KEPT = 5
const COPY_INFIX = '.before-in-place-'

const io = {
  open: (file, flags) => fs.openSync(file, flags),
  rename: (from, to) => fs.renameSync(from, to),
  write: (fd, buf, off, len, pos) => fs.writeSync(fd, buf, off, len, pos),
  renameRetryMs: RENAME_RETRY_MS,
  platform: process.platform,
}

const heldAt = new Map()
function recentlyHeld(target) {
  const t = heldAt.get(target)
  return t !== undefined && Date.now() - t >= 0 && Date.now() - t < HELD_RECENT_MS
}
function forgetHeld() { heldAt.clear() }

let heldHook = null
function onHeld(fn) { heldHook = typeof fn === 'function' ? fn : null }

function renameRetrying(from, to, retryMs, firstRefusal) {
  const deadline = Date.now() + (retryMs === undefined ? io.renameRetryMs : retryMs)
  let first = true
  for (;;) {
    try { io.rename(from, to); return } catch (e) {
      if (!HELD_CODES.includes(e.code)) throw e
      if (first && firstRefusal) firstRefusal(e)
      first = false
      if (Date.now() >= deadline) throw e
      sleepSync(10 + Math.random() * 30)
    }
  }
}

function readOnlyError(file, target, cause, renameError) {
  let readOnly = false
  try { readOnly = (fs.statSync(target).mode & 0o222) === 0 } catch {  }
  return new ReadOnlyFileError(file, cause, readOnly, renameError)
}

function refuseIfReadOnly(file, target, renameError) {
  let fd
  try { fd = io.open(target, 'r+') } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') throw readOnlyError(file, target, e, renameError)
    return
  }
  fs.closeSync(fd)
}

function readAllFd(fd) {
  const chunks = []
  let pos = 0
  for (;;) {
    const buf = Buffer.allocUnsafe(1 << 16)
    const n = fs.readSync(fd, buf, 0, buf.length, pos)
    if (!n) break
    chunks.push(n === buf.length ? buf : buf.subarray(0, n))
    pos += n
  }
  return Buffer.concat(chunks)
}

function putAllFd(fd, buf, target) {
  const size = fs.fstatSync(fd).size
  const out = buf.length < size ? Buffer.concat([buf, Buffer.alloc(size - buf.length, 0x20)]) : buf
  let off = 0
  while (off < out.length) {
    const n = io.write(fd, out, off, out.length - off, off, target)
    if (!(n > 0)) throw new Error('nothing more could be written')
    off += n
  }
  const differs = (back) => Object.assign(new Error('what was read back is not what was written'), { readBack: back })
  let back = readAllFd(fd)
  if (!back.equals(out)) throw differs(back)
  if (out !== buf) fs.ftruncateSync(fd, buf.length)
  fs.fsyncSync(fd)
  back = readAllFd(fd)
  if (!back.equals(buf)) throw differs(back)
}

function parsesAsJson(buf) {
  try { JSON.parse(stripBom(buf.toString('utf8'))); return true } catch { return false }
}

function keepCopy(file, dir, buf, renameError) {
  const prefix = path.basename(file).replace(/^\.+/, '') + COPY_INFIX
  let copy = null
  try {
    fs.mkdirSync(dir, { recursive: true })
    for (let t = Date.now(); ; t++) {
      const name = path.join(dir, prefix + t)
      let fd
      try { fd = fs.openSync(name, 'wx', 0o600) } catch (e) { if (e.code === 'EEXIST') continue; throw e }
      copy = name
      try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      break
    }
  } catch (e) {
    if (copy) { try { fs.rmSync(copy, { force: true }) } catch {  } }
    throw new HeldFileError(file, renameError, new Error('a safety copy of what it held could not be made first: ' + tildeIn(e.message)))
  }
  try { fs.chmodSync(copy, 0o600) } catch {  }
  try {
    const old = fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && /^\d+$/.test(f.slice(prefix.length)))
      .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)))
    for (const f of old.slice(COPIES_KEPT)) {
      if (path.join(dir, f) !== copy) { try { fs.rmSync(path.join(dir, f), { force: true }) } catch {  } }
    }
  } catch {  }
  return copy
}

function openInPlace(file, target, renameError) {
  const deadline = Date.now() + IN_PLACE_OPEN_RETRY_MS
  for (;;) {
    try { return io.open(target, 'r+') } catch (e) {
      if (e.code === 'ENOENT') throw renameError
      if (e.code === 'EPERM' || e.code === 'EACCES') throw readOnlyError(file, target, e, renameError)
      if (e.code !== 'EBUSY') throw e
      if (Date.now() >= deadline) throw new HeldFileError(file, renameError, e)
      sleepSync(20 + Math.random() * 30)
    }
  }
}

function writeInPlace(file, target, data, o, renameError) {
  const want = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
  const fd = openInPlace(file, target, renameError)
  try {
    const st = fs.fstatSync(fd)
    if (o.expect !== undefined && !sameStamp({ size: st.size, mtimeMs: st.mtimeMs }, o.expect)) throw new ConcurrentWriteError(file, { inPlace: true })
    const before = readAllFd(fd)
    const copy = o.copyDir ? keepCopy(file, o.copyDir, before, renameError) : null
    try {
      putAllFd(fd, want, target)
    } catch (e) {
      if (e.readBack && !e.readBack.equals(before) && parsesAsJson(e.readBack)) {
        throw new ConcurrentWriteError(file, { inPlace: true, theirs: true, copy })
      }
      try { putAllFd(fd, before, target) } catch (e2) {
        e.message += '; putting back what was there failed too: ' + e2.message
        throw new HeldFileError(file, renameError, e, false, copy)
      }
      throw new HeldFileError(file, renameError, e, true, copy)
    }
    if (o.forceMode) { try { fs.fchmodSync(fd, o.mode === undefined ? 0o600 : o.mode) } catch {  } }
    return { copy }
  } finally { fs.closeSync(fd) }
}

function writeFileAtomic(file, data, opts) {
  try { return writeFileAtomicNow(file, data, opts) } finally {
    forgetKept(file)
  }
}

function writeFileAtomicNow(file, data, opts) {
  const o = opts || {}
  const target = writeTarget(file)
  if (target !== file) forgetKept(target)
  fs.mkdirSync(path.dirname(target), { recursive: true })

  let mode = o.mode === undefined ? 0o600 : o.mode
  if (!o.forceMode) {
    try { mode = fs.statSync(target).mode & 0o777 } catch {  }
  }

  if (o.expect !== undefined && !sameStamp(stamp(target), o.expect)) throw new ConcurrentWriteError(file)

  const mayHold = !!o.inPlace && io.platform === 'win32'
  const tmp = tempName(target)
  let done = null
  try {
    const fd = fs.openSync(tmp, 'wx', mode)
    try {
      fs.writeFileSync(fd, data)
      try { fs.fchmodSync(fd, mode) } catch {  }
      if (o.fsync) fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }

    if (o.expect !== undefined && !sameStamp(stamp(target), o.expect)) throw new ConcurrentWriteError(file)
    try {
      renameRetrying(tmp, target, mayHold && recentlyHeld(target) ? 0 : io.renameRetryMs,
        mayHold ? (e) => refuseIfReadOnly(file, target, e) : null)
      if (mayHold) heldAt.delete(target)
    } catch (e) {
      if (!mayHold || !HELD_CODES.includes(e.code)) throw e
      heldAt.set(target, Date.now())
      if (heldHook) { try { heldHook(file) } catch {  } }
      done = writeInPlace(file, target, data, Object.assign({}, o, { mode }), e)
    }
  } catch (e) {
    if (e && e.code === 'EHELD' && e.putBack === false) {
      e.temp = tmp
    } else {
      try { fs.rmSync(tmp, { force: true }) } catch {  }
    }
    throw e
  }
  if (done) { try { fs.rmSync(tmp, { force: true }) } catch {  } }

  if (o.fsync) {
    try {
      const dfd = fs.openSync(path.dirname(target), 'r')
      try { fs.fsyncSync(dfd) } finally { fs.closeSync(dfd) }
    } catch {  }
  }
  return { inPlace: !!done, copy: done ? done.copy : null }
}

function writeJsonAtomic(file, obj, opts) {
  const o = opts || {}
  const text = JSON.stringify(obj, null, o.indent === undefined ? 2 : o.indent) + (o.newline ? '\n' : '')
  return writeFileAtomic(file, text, o)
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

const TEMP_MAX_AGE_MS = 10 * 60 * 1000

function onlyWholeCopy(target, tmp) {
  if (!/\.json$/i.test(target)) return false
  const parses = (f) => { try { return parsesAsJson(fs.readFileSync(f)) } catch { return null } }
  return parses(target) === false && parses(tmp) === true
}

function removeStaleTemps(dir, names, opts) {
  const maxAge = opts && typeof opts.maxAgeMs === 'number' ? opts.maxAgeMs : TEMP_MAX_AGE_MS
  let entries = []
  try { entries = fs.readdirSync(dir) } catch { return 0 }
  let removed = 0
  for (const e of entries) {
    const m = TEMP_RE.exec(e)
    if (!m) continue
    if (names && !names.includes(e.slice(0, m.index))) continue
    const file = path.join(dir, e)
    let old = false
    try { old = Date.now() - fs.lstatSync(file).mtimeMs > maxAge } catch { continue }
    if (!old && pidAlive(Number(m[1]))) continue
    if (onlyWholeCopy(path.join(dir, e.slice(0, m.index)), file)) continue
    try { fs.rmSync(file, { force: true }); removed++ } catch {  }
  }
  return removed
}

function removeStaleTempsDeep(dir, depth, opts) {
  let n = removeStaleTemps(dir, null, opts)
  if (!(depth > 0)) return n
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return n }
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue
    n += removeStaleTempsDeep(path.join(dir, e.name), depth - 1, opts)
  }
  return n
}

function othersCanRead(file) {
  if (process.platform === 'win32') return 0
  try { return fs.statSync(file).mode & 0o044 } catch { return 0 }
}

module.exports = {
  UnreadableJsonError, ConcurrentWriteError, HeldFileError, ReadOnlyFileError,
  readJsonForWrite, readJsonLoose, readKept, readJsonKept, forgetKept, keptStamp, writeFileAtomic, writeJsonAtomic,
  stamp, sameStamp, sleepSync, pidAlive, removeStaleTemps, removeStaleTempsDeep, othersCanRead, writeTarget, stripBom,
  tilde, tildeIn, inPlaceLine, onHeld, forgetHeld, recentlyHeld, TEMP_RE, COPY_INFIX, COPIES_KEPT, HELD_RECENT_MS, _io: io,
}
