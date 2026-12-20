const fs = require('fs')
const path = require('path')

const profiles = require('./profiles')
const credstore = require('./credstore')
const usage = require('./usage')
const readings = require('./readings')
const locks = require('./locks')
const oauth = require('./oauth')
const live = require('./live')
const secrets = require('./secrets')
const fsx = require('./fsx')

const RENEW_BEFORE_MS = 60 * 60 * 1000
const POLL_EVERY_MS = 5 * 60 * 1000
const POLL_BUSY_MS = 2 * 60 * 1000
const POLL_SLACK_MS = 30 * 1000
const DEFAULT_PAUSE_MS = 5 * 60 * 1000
const LOCK_STALE_MS = 2 * 60 * 1000
const accountLock = (name) => 'account-' + name

const transport = {
  refresh: (rt) => oauth.request(rt),
  fetchUsage: (token) => live.fetchWithToken(token),
}

function liveState(opts) {
  const cfg = profiles.identityLine(opts)
  const o = cfg && cfg.oauthAccount
  let creds
  try { creds = credstore.read(null, opts) } catch { return null }
  const rt = creds && creds.claudeAiOauth && creds.claudeAiOauth.refreshToken
  if (!o && !rt) return { email: null, accountUuid: null, refreshToken: null }
  if (!o) return null
  return { email: o.emailAddress || null, accountUuid: o.accountUuid || null, orgUuid: o.organizationUuid || null, refreshToken: rt || null }
}

function pinningOauth(root, name, o) {
  let c = null
  try { c = credstore.read(path.join(root, 'pinning', name), o) } catch { c = null }
  return (c && c.claudeAiOauth) || null
}

function isLive(meta, saved, state) {
  if (!state) return true
  if (saved && state.refreshToken && saved.refreshToken === state.refreshToken) return true
  if (meta.orgUuid && state.orgUuid && meta.orgUuid !== state.orgUuid) return false
  if (meta.email && state.email && meta.email.toLowerCase() === state.email.toLowerCase()) return true
  if (meta.accountUuid && state.accountUuid && meta.accountUuid === state.accountUuid) return true
  return false
}

function liveNow(root, name, meta, saved, opts) {
  if (isLive(meta, saved, liveState(opts))) return true
  try { return profiles.activeProfile(root, opts) === name } catch { return true }
}

function liveNowFacts(root, name, meta, facts, opts) {
  const state = liveState(opts)
  if (!state) return true
  if (facts.rtTag && state.refreshToken && profiles.tokenTag(state.refreshToken) === facts.rtTag) return true
  if (isLive(meta, null, state)) return true
  try { return profiles.activeProfile(root, opts) === name } catch { return true }
}

function keyFor(root, name, meta, opts) {
  let w
  if (meta.accountUuid && 'orgUuid' in meta) w = { accountUuid: meta.accountUuid, orgUuid: meta.orgUuid, orgKnown: true }
  else {
    try { w = profiles.savedWho(root, name) } catch { w = { accountUuid: meta.accountUuid || null, orgUuid: null, orgKnown: false } }
  }
  if (w.accountUuid && w.orgKnown === false) return null
  if (w.accountUuid && w.orgUuid === null && Date.now() - (orgTried.get(name) || 0) > ORG_RETRY_MS) {
    try {
      const o = liveOauth(opts)
      if (o && o.accountUuid === w.accountUuid && o.organizationUuid) {
        orgTried.set(name, Date.now())
        if (profiles.activeProfile(root, opts) === name && profiles.adoptLiveOrg(root, name, o.organizationUuid)) w = { ...w, orgUuid: o.organizationUuid }
      }
    } catch {  }
  }
  const key = usage.keyOf(w.accountUuid, w.orgUuid)
  if (key) {
    usage.adoptLegacy(root, key, () => profiles.list(root).filter((p) => {
      let u = p.accountUuid
      if (!u) { try { u = profiles.savedWho(root, p.name).accountUuid } catch { u = null } }
      return u === w.accountUuid
    }).length === 1)
  }
  return key
}

const orgTried = new Map()
const ORG_RETRY_MS = 10 * 60 * 1000

function liveOauth(opts) {
  try {
    const home = (opts && opts.home) || require('os').homedir()
    const j = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'))
    return j && typeof j.oauthAccount === 'object' ? j.oauthAccount : null
  } catch { return null }
}

const pendingInMemory = new Map()

function recoveryDir(root) { return path.join(root, 'recovery') }

function keepForRecovery(root, name, credentials) {
  pendingInMemory.set(name, credentials)
  try {
    const file = path.join(recoveryDir(root), name + '-' + Date.now() + '.enc')
    fsx.writeFileAtomic(file, secrets.protect(Buffer.from(JSON.stringify({ name, credentials }), 'utf8')), { mode: 0o600, forceMode: true })
  } catch {  }
}

function applyOne(root, name, credentials) {
  if (!profiles.exists(root, name)) return true
  const got = credentials && credentials.claudeAiOauth
  if (!got || !got.refreshToken) return true
  const release = locks.tryAcquire(root, accountLock(name), LOCK_STALE_MS)
  if (!release) return false
  try {
    const logins = require('./logins')
    if (logins.settleMoveLocked(root, name).action === 'error') return false
    const payload = profiles.readPayload(root, name)
    if (!payload.credentials && profiles.pinningOnly(root, name)) { logins.rescueLocked(root, name, credentials); return true }
    const saved = (payload.credentials && payload.credentials.claudeAiOauth) || {}
    if (saved.refreshToken === got.refreshToken || (saved.expiresAt || 0) > (got.expiresAt || 0)) return true
    profiles.updateCredentials(root, name, credentials, { ifRefreshToken: saved.refreshToken || null })
    return true
  } catch { return false } finally { release() }
}

function hasPending(root, name) {
  if (pendingInMemory.has(name)) return true
  let files = []
  try { files = fs.readdirSync(recoveryDir(root)) } catch { return false }
  const re = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-\\d+\\.enc$')
  return files.some((f) => re.test(f))
}

function applyRecoveries(root) {
  for (const [name, creds] of [...pendingInMemory]) if (applyOne(root, name, creds)) pendingInMemory.delete(name)
  let files = []
  try { files = fs.readdirSync(recoveryDir(root)).filter((f) => f.endsWith('.enc')).sort() } catch { return }
  for (const f of files) {
    const file = path.join(recoveryDir(root), f)
    let rec
    try { rec = JSON.parse(secrets.unprotect(fs.readFileSync(file)).toString('utf8')) } catch { continue }
    if (!rec || typeof rec.name !== 'string' || applyOne(root, rec.name, rec.credentials)) {
      try { fs.rmSync(file, { force: true }) } catch {  }
    }
  }
}

async function renew(root, name, opts) {
  const o = opts || {}
  const now = o.now || Date.now()
  const meta = profiles.readMeta(root, name)
  if (meta.needsLogin) return { name, skipped: 'needs-login' }
  const dup = profiles.duplicates(root).find((g) => g.includes(name))
  if (dup && profiles.newest(dup.map((n) => ({ ...profiles.readMeta(root, n), name: n }))).name !== name) {
    return { name, skipped: 'duplicate' }
  }

  const facts = o.force ? null : profiles.recordFacts(root, name)
  const moving = () => { try { return fs.existsSync(require('./logins').moveFile(root, name)) } catch { return true } }
  if (facts && facts.rtTag && facts.expiresAt && facts.expiresAt - now > RENEW_BEFORE_MS && !moving()) {
    return { name, skipped: liveNowFacts(root, name, meta, facts, o) ? 'live' : 'fresh' }
  }

  const release = locks.tryAcquire(root, accountLock(name), LOCK_STALE_MS)
  if (!release) return { name, skipped: 'busy' }
  try {
    const moving = require('./logins').settleMoveLocked(root, name, o)
    if (moving.action === 'error') return { name, skipped: 'moving' }
    const payload = profiles.readPayload(root, name)
    const saved = payload.credentials && payload.credentials.claudeAiOauth
    if (!saved || !saved.refreshToken) return { name, skipped: 'no-refresh-token' }
    if (liveNow(root, name, meta, saved, o)) return { name, skipped: 'live' }
    if (!o.force && saved.expiresAt && saved.expiresAt - now > RENEW_BEFORE_MS) {
      return { name, skipped: 'fresh' }
    }

    try { require('./dpapi').warm() } catch {  }
    const res = await transport.refresh(saved.refreshToken)
    const out = oauth.interpret(res, saved, Date.now())
    if (out.ok) {
      const next = { ...payload.credentials, claudeAiOauth: out.oauth }
      try { profiles.updateCredentials(root, name, next) } catch (e) {
        keepForRecovery(root, name, next)
        return { name, failed: 'save', reason: 'the renewed login could not be saved yet (' + e.message + '); it is kept and retried' }
      }
      return { name, renewed: true, expiresAt: out.oauth.expiresAt }
    }
    if (out.rejected) {
      profiles.markNeedsLogin(root, name, out.reason)
      return { name, failed: 'rejected', reason: out.reason }
    }
    return { name, failed: 'transient', reason: out.reason }
  } finally {
    release()
  }
}

function slotOffset(slot, everyMs) {
  const n = Math.max(1, slot.n || 1)
  return Math.floor(((Math.min(Math.max(0, slot.i || 0), n - 1) + 0.5) * everyMs) / n)
}

function readingDue(at, now, everyMs, slot) {
  const gap = now - (at || 0)
  if (!slot) return gap >= everyMs - POLL_SLACK_MS ? 'due' : false
  if (gap >= everyMs * 1.5) return 'overdue'
  const off = slotOffset(slot, everyMs)
  const start = now - ((((now - off) % everyMs) + everyMs) % everyMs)
  return (at || 0) < start && gap >= everyMs / 2 ? 'due' : false
}

async function poll(root, name, opts) {
  const o = opts || {}
  const now = o.now || Date.now()
  const meta = profiles.readMeta(root, name)
  if (meta.needsLogin) return { name, skipped: 'needs-login' }
  const key = keyFor(root, name, meta, o)
  if (!key) return { name, skipped: 'no-account-id' }
  if (usage.pausedUntil(root, key) > now) return { name, skipped: 'paused' }
  const due = () => {
    const c = usage.readRawCacheForKey(root, key)
    if (o.after) return c && (c.fetchedAtMs || 0) >= o.after ? false : 'due'
    if (o.force) return 'due'
    const tried = usage.triedAt(root, key)
    const d = !c && !tried ? 'overdue' : readingDue(Math.max((c && c.fetchedAtMs) || 0, tried), now, o.everyMs || POLL_EVERY_MS, o.slot)
    return d === 'overdue' && o.noOverdue ? false : d
  }
  const first = due()
  if (!first) return { name, skipped: 'fresh' }

  const release = locks.tryAcquire(root, 'usage-' + key, LOCK_STALE_MS)
  if (!release) return { name, skipped: 'busy' }
  const old = usage.legacyKey(key)
  const releaseOld = old ? locks.tryAcquire(root, 'usage-' + old, LOCK_STALE_MS) : () => {}
  if (!releaseOld) { release(); return { name, skipped: 'busy' } }
  try {
    if (!due()) return { name, skipped: 'fresh' }
    const tried = () => usage.markTried(root, key, Date.now())
    const payload = profiles.readPayload(root, name)
    let saved = payload.credentials && payload.credentials.claudeAiOauth
    if (liveNow(root, name, meta, saved, o)) { tried(); return { name, skipped: 'live' } }
    if (!saved && meta.pinningOnly) saved = pinningOauth(root, name, o)
    if (!saved || !saved.accessToken || (saved.expiresAt && saved.expiresAt <= now)) {
      tried()
      return { name, skipped: 'token-expired' }
    }
    const res = await transport.fetchUsage(saved.accessToken)
    let seen = null
    try { seen = readings.record(root, name, res) } catch {  }
    if (res.ok) {
      usage.writeCacheForKey(root, key, res.utilization, Date.now())
      return { name, polled: true, overdue: first === 'overdue', seen }
    }
    if (res.rateLimited) {
      usage.pauseUntil(root, key, Date.now() + (res.retryAfterMs || DEFAULT_PAUSE_MS))
      return { name, failed: 'rate-limited', seen }
    }
    tried()
    return { name, failed: 'error', reason: res.reason, status: res.status, seen }
  } finally {
    releaseOld()
    release()
  }
}

async function tick(root, opts) {
  const o = opts || {}
  const results = []
  try { applyRecoveries(root) } catch {  }
  const names = profiles.list(root).map((p) => p.name)
  for (const name of names) {
    try { results.push(await renew(root, name, { ...o, force: false })) } catch (e) { results.push({ name, failed: 'error', reason: e.message }) }
  }
  for (const [i, name] of names.entries()) {
    const everyMs = o.busy && o.busy.has(name) ? POLL_BUSY_MS : POLL_EVERY_MS
    try { results.push(await poll(root, name, { ...o, everyMs, force: !!o.forcePoll, slot: { i, n: names.length } })) } catch (e) { results.push({ name, failed: 'error', reason: e.message }) }
  }
  return results
}

async function pollDue(root, opts) {
  const o = opts || {}
  const results = []
  const names = profiles.list(root).map((p) => p.name)
  let overdueRead = false
  for (const [i, name] of names.entries()) {
    const everyMs = o.busy && o.busy.has(name) ? POLL_BUSY_MS : POLL_EVERY_MS
    let r
    try { r = await poll(root, name, { now: o.now, everyMs, slot: { i, n: names.length }, noOverdue: overdueRead }) } catch (e) { r = { name, failed: 'error', reason: e.message } }
    if (r && r.polled && r.overdue) overdueRead = true
    results.push(r)
  }
  return results
}

function snapshot(root, opts) {
  const now = (opts && opts.now) || Date.now()
  const active = profiles.activeProfile(root, opts)
  let fails = {}
  try { fails = readings.readAll(root) } catch {  }
  let off = new Set()
  try { off = require('./store').modelsOff(root) } catch {  }
  return profiles.list(root).map((p) => {
    const isActive = p.name === active
    const key = keyFor(root, p.name, p, opts)
    const u = isActive ? usage.readBest(root, null, { skipClaude: !!(opts && opts.skipClaudeCache), now }) : (key ? usage.readCacheForKey(root, key) : null)
    const top = u && u.scoped && u.scoped[0]
    const scoped = top ? usage.effective(top, now) : null
    return {
      name: p.name,
      email: p.email || null,
      active: isActive,
      needsLogin: !!p.needsLogin,
      pinningOnly: p.pinningOnly === true,
      session: u ? usage.effective(u.session, now) : null,
      weekly: u ? usage.effective(u.weekly, now) : null,
      scoped: scoped ? { ...scoped, model: usage.modelName(top) } : null,
      scopedAll: ((u && u.scoped) || []).map((l) => { const e = usage.effective(l, now); return e ? { ...e, model: usage.modelName(l) } : null }).filter(Boolean),
      noSession: !!(u && !u.session && u.weekly),
      fetchedAtMs: (u && u.fetchedAtMs) || null,
      pace: (u && u.pace) || null,
      rawSession: (u && u.session) || null,
      rawWeekly: (u && u.weekly) || null,
      extra: (u && u.extra) || null,
      source: (u && u.source) || null,
      stale: !!(u && u.stale) || readings.tooOld(fails[p.name], u && u.fetchedAtMs, now),
      staleWhy: u && u.stale ? 'mixed' : readings.tooOld(fails[p.name], u && u.fetchedAtMs, now) ? 'failing' : null,
      paused: key ? usage.pausedUntil(root, key) > now : false,
      readFail: fails[p.name] || null,
      noAccess: !!readings.noAccessOf(fails[p.name]),
      modelsOff: off.has(p.name),
    }
  }).sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name))
}

function mostRoom(rows) {
  const scored = rows
    .filter((r) => !r.needsLogin && !r.pinningOnly && !r.noAccess && (r.session || r.weekly))
    .map((r) => ({ r, worst: Math.max(r.session ? r.session.percent : 0, r.weekly ? r.weekly.percent : 0) }))
    .sort((a, b) => a.worst - b.worst || (b.r.active - a.r.active))
  return scored.length ? scored[0].r : null
}

module.exports = {
  renew, poll, tick, pollDue, readingDue, slotOffset, snapshot, mostRoom, liveState, isLive, liveNow, accountLock,
  RENEW_BEFORE_MS, POLL_EVERY_MS, POLL_BUSY_MS, LOCK_STALE_MS,
  applyRecoveries, hasPending, keepForRecovery,
  _test: { transport, pendingInMemory, keyFor, orgTried },
}
