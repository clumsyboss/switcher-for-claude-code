const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const fsx = require('./fsx')

const DEFAULT_STALE_MS = 2 * 60 * 1000
const held = new Set()
const watched = new Map()
const now = () => Number(process.hrtime.bigint() / 1000000n)

function lockPath(root, key) {
  return path.join(root, 'locks', String(key).replace(/[^A-Za-z0-9_.-]/g, '_') + '.lock')
}

function readHolder(file) {
  let raw
  try { raw = fs.readFileSync(file, 'utf8') } catch { return null }
  let pid = null
  let released = false
  try {
    const j = JSON.parse(raw)
    if (j && Number.isInteger(j.pid)) pid = j.pid
    released = !!(j && j.released === true)
  } catch {  }
  return { raw, pid, released }
}

function isStale(file, holder, staleMs) {
  let mtime
  try { mtime = fs.statSync(file).mtimeMs } catch { return false }
  const age = Date.now() - mtime
  if (holder.released) return true
  if (holder.pid === process.pid && !held.has(holder.raw)) return true
  if (holder.pid && holder.pid !== process.pid && !fsx.pidAlive(holder.pid)) return true
  if (!holder.pid) return age > staleMs
  if (age <= 3 * staleMs) return false
  const seen = watched.get(file)
  const t = now()
  if (!seen || seen.raw !== holder.raw || seen.mtime !== mtime) { watched.set(file, { raw: holder.raw, mtime, at: t }); return false }
  return t - seen.at >= Math.max(1000, Math.floor(staleMs / 4))
}

const GUARD_STALE_MS = 5000

function takeOver(file, holder) {
  const guard = file + '.takeover'
  try { fs.writeFileSync(guard, String(process.pid), { flag: 'wx' }) } catch (e) {
    if (e && e.code === 'EEXIST') {
      try { if (Date.now() - fs.statSync(guard).mtimeMs > GUARD_STALE_MS) fs.rmSync(guard, { force: true }) } catch {  }
    }
    return
  }
  try {
    const cur = readHolder(file)
    if (cur && cur.raw === holder.raw) { fs.rmSync(file, { force: true }); watched.delete(file) }
  } catch {  } finally {
    try { fs.rmSync(guard, { force: true }) } catch {  }
  }
}

let releaseWaitMs = 4000

function tryAcquire(root, key, staleMs, extra) {
  const file = lockPath(root, key)
  const stale = staleMs || DEFAULT_STALE_MS
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const more = extra && typeof extra === 'object' ? extra : {}
  const token = JSON.stringify({ ...more, pid: process.pid, token: crypto.randomBytes(8).toString('hex'), at: Date.now() })

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(file, token, { flag: 'wx' })
    } catch (e) {
      if (process.platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return null
      if (e.code !== 'EEXIST') throw e
      const holder = readHolder(file)
      if (!holder) continue
      if (!isStale(file, holder, stale)) return null
      takeOver(file, holder)
      continue
    }

    held.add(token)
    const beat = setInterval(() => {
      try { if (fs.readFileSync(file, 'utf8') === token) { const t = new Date(); fs.utimesSync(file, t, t) } } catch {  }
    }, Math.max(1000, Math.floor(stale / 4)))
    if (beat.unref) beat.unref()

    let released = false
    return () => {
      if (released) return
      released = true
      clearInterval(beat)
      held.delete(token)
      const deadline = Date.now() + releaseWaitMs
      for (;;) {
        try {
          if (fs.readFileSync(file, 'utf8') === token) fs.rmSync(file, { force: true })
          return
        } catch (e) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return
          if (Date.now() > deadline) {
            try { if (fs.readFileSync(file, 'utf8') === token) fs.writeFileSync(file, JSON.stringify(Object.assign(JSON.parse(token), { released: true }))) } catch {  }
            return
          }
          fsx.sleepSync(10)
        }
      }
    }
  }
  return null
}

async function acquire(root, key, opts) {
  const o = opts || {}
  const deadline = Date.now() + (o.waitMs === undefined ? 45000 : o.waitMs)
  for (;;) {
    const release = tryAcquire(root, key, o.staleMs)
    if (release) return release
    if (Date.now() >= deadline) return null
    await new Promise((r) => setTimeout(r, o.pollMs || 250))
  }
}

function acquireSync(root, key, opts) {
  const o = opts || {}
  const deadline = Date.now() + (o.waitMs === undefined ? 3000 : o.waitMs)
  for (;;) {
    const release = tryAcquire(root, key, o.staleMs)
    if (release) return release
    if (Date.now() >= deadline) return null
    fsx.sleepSync(o.pollMs || 15)
  }
}

function holderOf(root, key) {
  const h = readHolder(lockPath(root, key))
  if (!h) return null
  try { const j = JSON.parse(h.raw); return j && typeof j === 'object' ? j : null } catch { return null }
}

function takeOverIf(root, key, staleMs, judge, extra) {
  const file = lockPath(root, key)
  const holder = readHolder(file)
  if (holder && holder.pid !== process.pid) {
    let j = null
    try { j = JSON.parse(holder.raw) } catch { j = null }
    if (!j || typeof j !== 'object' || !judge(j)) return null
    takeOver(file, holder)
  }
  return tryAcquire(root, key, staleMs, extra)
}

function isHeld(root, key, staleMs) {
  const file = lockPath(root, key)
  const holder = readHolder(file)
  return !!holder && !isStale(file, holder, staleMs || DEFAULT_STALE_MS)
}

module.exports = { tryAcquire, acquire, acquireSync, isHeld, holderOf, takeOverIf, lockPath, DEFAULT_STALE_MS,
  _test: { takeOver, setReleaseWaitMs: (ms) => { releaseWaitMs = ms === undefined ? 4000 : ms }, forget: () => watched.clear() } }
