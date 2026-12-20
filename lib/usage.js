const fs = require('fs')
const os = require('os')
const path = require('path')

const fsx = require('./fsx')
const cards = require('./cards')

function claudeJsonPath(configDir) {
  return configDir
    ? path.join(configDir, '.claude.json')
    : path.join(os.homedir(), '.claude.json')
}

function shape(cached) {
  const u = cached && cached.utilization
  if (!u) return null

  const limits = Array.isArray(u.limits) ? u.limits : []
  const session = limits.find((l) => l.kind === 'session') || null
  const weekly = limits.find((l) => l.kind === 'weekly_all') || null
  const scoped = limits
    .filter((l) => l.kind === 'weekly_scoped')
    .sort((a, b) => (b.percent || 0) - (a.percent || 0))

  return {
    fetchedAtMs: cached.fetchedAtMs || null,
    session,
    weekly,
    scoped,
    extra: u.extra_usage && u.extra_usage.is_enabled ? u.extra_usage : null,
    pace: paceOf(cached, session, weekly, scoped),
  }
}

const PACE_MIN_GAP_MS = 60 * 1000
const PACE_MAX_GAP_MS = 20 * 60 * 1000

function paceOf(cached, session, weekly, scoped) {
  const prev = cached && cached.prev
  const dt = prev ? (cached.fetchedAtMs || 0) - (prev.fetchedAtMs || 0) : 0
  if (!prev || !Array.isArray(prev.limits) || dt < PACE_MIN_GAP_MS || dt > PACE_MAX_GAP_MS) return { session: null, weekly: null, scoped: {} }
  const one = (cur, kind, name) => {
    const was = prev.limits.find((l) => l && l.kind === kind && (name === undefined || modelName(l) === name))
    if (!cur || !was || typeof cur.percent !== 'number' || typeof was.percent !== 'number') return null
    const a = Date.parse(cur.resets_at || '')
    const b = Date.parse(was.resets_at || '')
    if (Number.isFinite(a) !== Number.isFinite(b) || (Number.isFinite(a) && Math.abs(a - b) > 5 * 60 * 1000)) return null
    return Math.max(0, (cur.percent - was.percent) / (dt / 60000))
  }
  const per = {}
  for (const l of scoped || []) {
    const name = modelName(l)
    if ((scoped || []).filter((x) => modelName(x) === name).length !== 1) continue
    const v = one(l, 'weekly_scoped', name)
    if (v !== null) per[name] = v
  }
  return { session: one(session, 'session'), weekly: one(weekly, 'weekly_all'), scoped: per }
}

function readUsage(configDir) {
  try {
    const j = JSON.parse(fs.readFileSync(claudeJsonPath(configDir), 'utf8'))
    return shape(j && j.cachedUsageUtilization)
  } catch {
    return null
  }
}

function accountKey(configDir) {
  try {
    const j = JSON.parse(fs.readFileSync(claudeJsonPath(configDir), 'utf8'))
    const o = j && j.oauthAccount
    if (o && o.accountUuid) return keyOf(o.accountUuid, o.organizationUuid)
  } catch {  }
  return 'default'
}

function keyOf(accountUuid, orgUuid) {
  const a = String(accountUuid || '').replace(/[^A-Za-z0-9.-]/g, '')
  if (!a) return null
  const o = String(orgUuid || '').replace(/[^A-Za-z0-9.-]/g, '')
  return o ? a + '_' + o : a
}

function legacyKey(key) {
  const i = String(key || '').indexOf('_')
  return i > 0 ? key.slice(0, i) : null
}

function adoptLegacy(root, key, mayAdopt) {
  const old = legacyKey(key)
  if (!old || !root) return false
  const to = cachePathForKey(root, key)
  if (fs.existsSync(to)) return false
  const from = cachePathForKey(root, old)
  if (!fs.existsSync(from)) return false
  try { if (typeof mayAdopt === 'function' && !mayAdopt()) return false } catch { return false }
  try {
    const rec = JSON.parse(fs.readFileSync(from, 'utf8'))
    if (!rec || typeof rec !== 'object') return false
    fs.writeFileSync(to, JSON.stringify(rec), { flag: 'wx', mode: 0o600 })
    return true
  } catch { return false }
}

function safeKey(key) { return String(key || 'default').replace(/[^A-Za-z0-9_.-]/g, '') || 'default' }

function cachePathForKey(root, key) { return path.join(root, 'usage', safeKey(key) + '.json') }

function cachePath(root, configDir) { return cachePathForKey(root, accountKey(configDir)) }

function writeAtomicJson(file, obj) {
  fsx.writeFileAtomic(file, JSON.stringify(obj), { mode: 0o600, forceMode: true })
}

function prevFor(old, at) {
  if (!old || !old.utilization || !Array.isArray(old.utilization.limits) || !(old.fetchedAtMs < at)) return old && old.prev ? old.prev : undefined
  if (at - old.fetchedAtMs < PACE_MIN_GAP_MS) return old.prev || undefined
  return { fetchedAtMs: old.fetchedAtMs, limits: old.utilization.limits.filter((l) => l && (l.kind !== 'weekly_scoped' || modelName(l) !== 'scoped')).map((l) => ({ kind: l.kind, percent: l.percent, resets_at: l.resets_at,
    ...(l.kind === 'weekly_scoped' ? { scope: { model: { display_name: modelName(l) } } } : {}) })) }
}

function writeCacheForKey(root, key, utilization, fetchedAtMs, loginExpiresAt) {
  const at = fetchedAtMs || Date.now()
  const rec = { fetchedAtMs: at, utilization }
  const prev = prevFor(readRawCacheForKey(root, key), at)
  if (prev) rec.prev = prev
  if (typeof loginExpiresAt === 'number') rec.loginExpiresAt = loginExpiresAt
  writeAtomicJson(cachePathForKey(root, key), rec)
}

function readRawCacheForKey(root, key) {
  try { return JSON.parse(fs.readFileSync(cachePathForKey(root, key), 'utf8')) } catch { return null }
}

function readCacheForKey(root, key) {
  const u = shape(readRawCacheForKey(root, key))
  if (u) u.source = 'live'
  return u
}

function writeLiveCache(root, configDir, utilization, loginExpiresAt) {
  writeCacheForKey(root, accountKey(configDir), utilization, Date.now(), loginExpiresAt)
}

function readLiveLoginExpiry(root, configDir) {
  const r = readRawCacheForKey(root, accountKey(configDir))
  return r && typeof r.loginExpiresAt === 'number' ? r.loginExpiresAt : null
}

function loginDaysText(expiresAt, now) {
  if (typeof expiresAt !== 'number') return null
  const ms = expiresAt - (now || Date.now())
  return ms < 0 ? 'expired' : Math.floor(ms / 86400000) + 'D'
}

function readLiveCache(root, configDir) {
  return shape(readRawCacheForKey(root, accountKey(configDir)))
}

function rememberClaudeCache(root, configDir, opts) {
  if (opts && opts.skipClaude) return false
  try {
    const j = JSON.parse(fs.readFileSync(claudeJsonPath(configDir), 'utf8'))
    const c = j && j.cachedUsageUtilization
    if (!c || !c.utilization) return false
    const key = accountKey(configDir)
    if (key === 'default') return false
    const ours = readRawCacheForKey(root, key)
    const theirsAt = c.fetchedAtMs || 0
    if (ours && (ours.fetchedAtMs || 0) >= theirsAt) return false
    writeCacheForKey(root, key, c.utilization, theirsAt || Date.now())
    return true
  } catch { return false }
}

function triedPath(root, key) { return path.join(root, 'usage', safeKey(key) + '.tried') }

function triedAt(root, key) {
  try { return Number(fs.readFileSync(triedPath(root, key), 'utf8')) || 0 } catch { return 0 }
}

function markTried(root, key, at) {
  try { fsx.writeFileAtomic(triedPath(root, key), String(Math.round(at || Date.now())), { mode: 0o600, forceMode: true }) } catch {  }
}

function pausePath(root, key) { return path.join(root, 'usage', safeKey(key) + '.pause') }

function pausedUntil(root, key) {
  const one = (k) => { try { return Number(fs.readFileSync(pausePath(root, k), 'utf8')) || 0 } catch { return 0 } }
  const old = legacyKey(key)
  return Math.max(one(key), old ? one(old) : 0)
}

function pauseUntil(root, key, untilMs) {
  fsx.writeFileAtomic(pausePath(root, key), String(Math.round(untilMs)), { mode: 0o600, forceMode: true })
}

function effective(limit, now) {
  if (!limit || typeof limit.percent !== 'number') return null
  const t = now || Date.now()
  const at = limit.resets_at ? Date.parse(limit.resets_at) : NaN
  if (!Number.isNaN(at) && at <= t) return { percent: 0, resetSince: true, resetsAt: null }
  return { percent: Math.round(limit.percent), resetSince: false, resetsAt: limit.resets_at || null }
}

const OWN_FRESH_MS = 10 * 60 * 1000

function readBest(root, configDir, opts) {
  const skip = !!(opts && opts.skipClaude)
  if (skip && root) {
    const ours = readLiveCache(root, configDir)
    if (!ours) return null
    ours.source = 'live'
    const now = (opts && opts.now) || Date.now()
    if (!(now - (ours.fetchedAtMs || 0) < OWN_FRESH_MS)) ours.stale = true
    return ours
  }
  const claudeSide = readUsage(configDir)
  const liveSide = root ? readLiveCache(root, configDir) : null
  if (claudeSide) claudeSide.source = 'claude'
  if (liveSide) liveSide.source = 'live'
  if (!claudeSide) return liveSide
  if (!liveSide) return claudeSide
  if ((liveSide.fetchedAtMs || 0) >= (claudeSide.fetchedAtMs || 0)) return liveSide
  claudeSide.pace = paceFor(claudeSide, liveSide, (opts && opts.now) || Date.now())
  return claudeSide
}

function paceFor(claudeSide, liveSide, now) {
  const p = liveSide && liveSide.pace
  if (!p || !(now - (liveSide.fetchedAtMs || 0) < OWN_FRESH_MS)) return { session: null, weekly: null, scoped: {} }
  const sameWindow = (a, b) => {
    if (!a || !b) return false
    const x = Date.parse(a.resets_at || '')
    const y = Date.parse(b.resets_at || '')
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 5 * 60 * 1000
  }
  return {
    session: sameWindow(claudeSide.session, liveSide.session) ? p.session : null,
    weekly: sameWindow(claudeSide.weekly, liveSide.weekly) ? p.weekly : null,
    scoped: Object.fromEntries(Object.entries(p.scoped || {}).filter(([name]) => sameWindow((claudeSide.scoped || []).find((l) => modelName(l) === name),
      (liveSide.scoped || []).find((l) => modelName(l) === name)))),
  }
}

function modelName(limit) {
  const m = limit && limit.scope && limit.scope.model
  return (m && m.display_name) || 'scoped'
}

const pct = (l) => (l && typeof l.percent === 'number' ? Math.round(l.percent) : null)

function compactText(usage) {
  if (!usage) return null
  const cells = !usage.session && usage.weekly
    ? [pct(usage.scoped[0]), pct(usage.weekly)]
    : [pct(usage.session), pct(usage.scoped[0]), pct(usage.weekly)]
  if (cells.every((c) => c === null)) return null
  return cells.map((c) => (c === null ? '–' : c + '%')).join(' | ')
}

function peak(usage) {
  if (!usage) return 0
  return Math.max(0, ...[usage.session, usage.weekly, ...usage.scoped]
    .map(pct).filter((n) => n !== null))
}

function relTime(ms) {
  if (!ms) return 'unknown'
  const d = Math.abs(Date.now() - ms)
  const mins = Math.round(d / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return mins + ' min ago'
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return hrs + (hrs === 1 ? ' hour ago' : ' hours ago')
  const days = Math.round(hrs / 24)
  return days + (days === 1 ? ' day ago' : ' days ago')
}

function untilTime(iso) {
  if (!iso) return null
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  let mins = Math.round((t - Date.now()) / 60000)
  if (mins <= 0) return 'now'
  const days = Math.floor(mins / 1440); mins -= days * 1440
  const hrs = Math.floor(mins / 60); mins -= hrs * 60
  return [days ? days + 'd' : null, hrs ? hrs + 'h' : null,
    !days && mins ? mins + 'm' : null].filter(Boolean).join(' ') || 'now'
}

function extraText(usage) {
  const e = usage && usage.extra
  if (!e) return null
  const dp = cards.extraDecimals(e)
  const sym = cards.extraSymbol(e)
  const money = (c) => sym + (c / Math.pow(10, dp)).toFixed(dp)
  return money(e.used_credits) + ' of ' + money(e.monthly_limit)
}

function detailLines(usage) {
  if (!usage) return ['Usage data not available yet for this account.']
  const row = (label, limit) => {
    const p = pct(limit)
    if (p === null) return null
    const resets = untilTime(limit.resets_at)
    return '`' + String(p).padStart(3) + '%`  ' + label + (resets ? '  · resets in ' + resets : '')
  }
  const lines = [
    row('Session (5 hour)', usage.session),
    ...usage.scoped.map((s) => row(modelName(s) + ' (weekly)', s)),
    row('Weekly (all models)', usage.weekly),
  ].filter(Boolean)

  if (usage.extra) {
    lines.push('`' + String(Math.round(usage.extra.utilization)).padStart(3) + '%`  Extra usage · ' + extraText(usage))
  }
  lines.push('')
  lines.push(usage.source === 'live'
    ? '_Fetched live ' + relTime(usage.fetchedAtMs) + '. Click to refresh again._'
    : '_Cached by Claude Code ' + relTime(usage.fetchedAtMs) + '. Click to fetch live._')
  return lines
}

module.exports = {
  readUsage, readBest, readLiveCache, writeLiveCache, readLiveLoginExpiry, loginDaysText, cachePath, accountKey, keyOf, legacyKey, adoptLegacy,
  cachePathForKey, writeCacheForKey, readCacheForKey, readRawCacheForKey,
  rememberClaudeCache, pausedUntil, pauseUntil, triedAt, markTried, effective, paceOf, relTime, untilTime,
  compactText, detailLines, extraText, peak, claudeJsonPath, modelName, shape, OWN_FRESH_MS,
}
