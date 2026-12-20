const path = require('path')
const fsx = require('./fsx')
const locks = require('./locks')

const KINDS = ['forbidden', 'unauthorized', 'network', 'rate', 'other']
const NO_ACCESS_AFTER = 2
const FAIL_STALE_MS = 30 * 60 * 1000

function file(root) { return path.join(root, 'readings.json') }
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v) }

function kindOf(res) {
  if (!res || res.ok) return null
  if (res.rateLimited || res.status === 429) return 'rate'
  let status = typeof res.status === 'number' ? res.status : null
  if (status === null) { const m = /HTTP (\d{3})/.exec(String(res.reason || '')); if (m) status = Number(m[1]) }
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 0 || (status >= 500 && status < 600)) return 'network'
  if (status === null && /network|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|timed out|socket/i.test(String(res.reason || ''))) return 'network'
  return 'other'
}

function denied(kind) { return kind === 'forbidden' || kind === 'unauthorized' }

function clean(e) {
  if (!isObj(e) || !KINDS.includes(e.kind) || !Number.isFinite(e.since)) return null
  const out = { kind: e.kind, since: e.since, denied: Number.isFinite(e.denied) ? e.denied : 0 }
  if (Number.isFinite(e.at)) out.at = e.at
  if (Number.isFinite(e.deniedSince)) out.deniedSince = e.deniedSince
  if (e.told === true) out.told = true
  return out
}

function readAll(root) {
  const raw = fsx.readJsonLoose(file(root), {})
  const out = {}
  for (const [k, v] of Object.entries(isObj(raw) ? raw : {})) { const e = clean(v); if (e) out[k] = e }
  return out
}

function update(root, fn) {
  const release = locks.acquireSync(root, 'readings', { staleMs: 10000, waitMs: 2000 })
  if (!release) return null
  try {
    const all = readAll(root)
    const out = fn(all)
    if (out && out.write === false) return out
    fsx.writeJsonAtomic(file(root), all, { mode: 0o600, forceMode: true })
    return out
  } finally { release() }
}

function next(prev, kind, now) {
  if (!kind) return null
  const e = prev ? { ...prev } : { denied: 0 }
  if (!prev || prev.kind !== kind) { e.kind = kind; e.since = now }
  e.at = now
  if (denied(kind)) {
    if (!e.denied) e.deniedSince = now
    e.denied = (e.denied || 0) + 1
  } else if (kind === 'other' && !noAccessOf(e)) { e.denied = 0; delete e.deniedSince; delete e.told }
  return e
}

function triedAt(e) {
  return e ? (Number.isFinite(e.at) ? e.at : e.since) : null
}

function tooOld(e, fetchedAtMs, now) {
  return !!e && (now || Date.now()) - (fetchedAtMs || 0) > FAIL_STALE_MS
}

function record(root, name, res, now) {
  const t = now || Date.now()
  const kind = kindOf(res)
  return update(root, (all) => {
    const before = all[name] || null
    if (res && res.skipped) return { before, after: before, write: false }
    if (!kind && !before) return { before, after: null, write: false }
    const after = next(before, kind, t)
    if (after) all[name] = after
    else delete all[name]
    return { before, after }
  })
}

function noAccessOf(e) {
  return e && e.denied >= NO_ACCESS_AFTER ? { since: e.deniedSince || e.since } : null
}

function readOf(e, lastOkAt) {
  return { failKind: e ? e.kind : null, failSince: e ? e.since : null, lastOkAt: Number.isFinite(lastOkAt) && lastOkAt > 0 ? lastOkAt : null }
}

function noAccessNames(all) {
  return new Set(Object.keys(all || {}).filter((n) => noAccessOf(all[n])))
}

function claimUntold(root) {
  const out = update(root, (all) => {
    const names = Object.keys(all).filter((n) => noAccessOf(all[n]) && !all[n].told)
    if (!names.length) return { names, write: false }
    for (const n of names) all[n].told = true
    return { names }
  })
  return out ? out.names : []
}

function drop(root, name) {
  update(root, (all) => { if (!all[name]) return { write: false }; delete all[name]; return {} })
}

function worthLogging(before, after) {
  if (!after) return !!before
  if (!before) return true
  return before.kind !== after.kind || (!noAccessOf(before) && !!noAccessOf(after))
}

module.exports = { KINDS, NO_ACCESS_AFTER, FAIL_STALE_MS, kindOf, next, triedAt, tooOld, record, readAll, readOf, noAccessOf, noAccessNames, claimUntold, drop, worthLogging, file }
