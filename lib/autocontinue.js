const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const claude = require('./claude')
const contextLib = require('./context')
const fsx = require('./fsx')
const locks = require('./locks')

const MODES = ['ask', 'wait', 'switch', 'off']
const PICKS = ['room', 'order']
const PINNED_MODES = ['move', 'ask', 'wait', 'off']
const PINNED_PICKS = ['room', 'order', 'least']
const PIN_ROOM_MAX = 98
const DEFAULTS = { mode: 'ask', pick: 'room', order: [], early: null, pinned: 'move' }

const EARLY_MIN = 50
const EARLY_MAX = 90
const EARLY_WEEKLY = 95
const WEEKLY_MIN = 90
const WEEKLY_MAX = 100
const EARLY_MARGIN = 10
const EARLY_COOLDOWN_MS = 10 * 60e3
const TARGET_WEEKLY_MARGIN = 5
const TARGET_WEEKLY_MAX = EARLY_WEEKLY - TARGET_WEEKLY_MARGIN

const validWeekly = (v) => Number.isInteger(v) && v >= WEEKLY_MIN && v <= WEEKLY_MAX
const validEarly = (v) => Number.isInteger(v) && v >= EARLY_MIN && v <= EARLY_MAX

function targetWeeklyMax(weekly) {
  return (validWeekly(weekly) ? weekly : EARLY_WEEKLY) - TARGET_WEEKLY_MARGIN
}
const SENDER_NAME = 'Switcher for Claude Code'
const NOTICE_MARK = 'Automatic notice from Switcher for Claude Code'
const SEND_TIMEOUT_MS = 90 * 1000
const STATE_FILE = 'autocontinue.json'
const KEEP_MS = 3 * 86400e3
const MAX_WAIT_MS = 24 * 3600e3
const AFTER_RESET_MS = 60 * 1000
const FRESH_MS = 10 * 60 * 1000

function isFresh(stop, now) {
  return !!(stop && stop.at) && (now || Date.now()) - stop.at <= FRESH_MS
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const validName = (n) => typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(n)

function cleanSettings(raw) {
  const r = isObj(raw) ? raw : {}
  const order = (Array.isArray(r.order) ? r.order : []).filter(validName)
  return {
    mode: MODES.includes(r.mode) ? r.mode : DEFAULTS.mode,
    pick: PICKS.includes(r.pick) ? r.pick : DEFAULTS.pick,
    order: [...new Set(order)].slice(0, 32),
    early: validEarly(r.early) ? r.early : null,
    pinned: PINNED_MODES.includes(r.pinned) ? r.pinned : pinnedFor(r.mode),
  }
}

function pinnedFor(mode) {
  return mode === 'off' ? 'off' : mode === 'wait' ? 'wait' : mode === 'ask' ? 'ask' : DEFAULTS.pinned
}

function textOf(rec) {
  const c = rec && rec.message && rec.message.content
  if (typeof c === 'string') return c
  return Array.isArray(c) ? c.filter((x) => x && x.type === 'text').map((x) => x.text).join(' ') : ''
}

function kindOf(text) {
  if (/weekly limit/i.test(text)) return 'weekly'
  if (/session limit|usage limit reached|\b5[- ]?hours? limit/i.test(text)) return 'session'
  if (/hit your .{1,40} limit/i.test(text)) return 'model'
  return 'session'
}

const NOT_FAMILY = new Set(['claude', 'anthropic', 'model', 'models', 'limit', 'weekly', 'session', 'usage', 'scoped', 'synthetic',
  'your', 'the', 'extra', 'hour', 'hours', 'all', 'global', 'apac', 'latest'])
const wordsOf = (s) => String(s || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !NOT_FAMILY.has(w))

function modelFamily(s) {
  return wordsOf(s)[0] || null
}

function sameModel(limitName, model) {
  const fam = modelFamily(limitName)
  return !!fam && wordsOf(model).includes(fam)
}

function modelOfNotice(text) {
  const m = /hit your (.{1,40}?) limit/i.exec(String(text || ''))
  return m ? modelFamily(m[1]) : null
}

function scopedFor(row, model) {
  if (!row || row.modelsOff) return null
  if (!modelFamily(model) || !Array.isArray(row.scopedAll)) return fullestScoped(row)
  return row.scopedAll.find((l) => l && sameModel(l.model, model)) || null
}

function fullestScoped(row) {
  if (row.modelsOff) return null
  const all = Array.isArray(row.scopedAll) ? row.scopedAll.filter((l) => l && typeof l.percent === 'number') : []
  if (!all.length) return row.scoped || null
  return all.reduce((best, l) => (pct(l) > pct(best) ? l : best))
}

const modelList = (models) => (Array.isArray(models) ? models : models ? [models] : [])

function scopedInUse(row, models) {
  if (!row) return []
  const list = modelList(models)
  const out = new Map()
  for (const m of list.length ? list : [null]) {
    const l = scopedFor(row, m)
    if (l && typeof l.percent === 'number' && !out.has(l.model || 'scoped')) out.set(l.model || 'scoped', l)
  }
  return [...out.values()].sort((a, b) => (pct(b) || 0) - (pct(a) || 0))
}

function modelUse(row, models) {
  return scopedInUse(row, models)[0] || null
}

function offModelFull(row, models, now) {
  if (!row || !row.modelsOff || !Array.isArray(row.scopedAll)) return null
  const t = now || Date.now()
  for (const m of modelList(models)) {
    if (!modelFamily(m)) continue
    const l = row.scopedAll.find((x) => x && sameModel(x.model, m))
    if (l && !l.resetSince && typeof l.percent === 'number' && l.percent >= 100 && !(l.resetsAt && Date.parse(l.resetsAt) <= t)) return l
  }
  return null
}

const CHAT_RUNNING_MS = 60 * 60 * 1000

function runningModels(chats, opts) {
  const o = opts || {}
  const now = o.now || Date.now()
  const on = typeof o.on === 'function' ? o.on : () => true
  const list = chats && Array.isArray(chats.running) ? chats.running : (chats || [])
  return list.filter((c) => c && now - (c.at || 0) <= CHAT_RUNNING_MS && on(c)).map((c) => c.model || null)
}

function stoppedModels(stops) {
  const out = []
  for (const e of Object.values(stops || {})) {
    if (!isObj(e) || !e.chat || e.pinned || (e.state !== 'waiting' && e.state !== 'asked')) continue
    out.push(e.model || e.chatModel || null)
  }
  return out
}

function isBackgroundNote(j) {
  if (j.isMeta) return true
  const t = textOf(j).trimStart()
  return t.startsWith('<task-notification>') || t.startsWith('<agent-message')
}

function isOurNotice(j) {
  const body = j.origin && j.origin.kind === 'peer' ? String(j.origin.body || '') : textOf(j)
  return body.includes(NOTICE_MARK)
}

function limitStop(file) {
  const recs = contextLib.tailRecords(file)
  for (let i = recs.length - 1; i >= 0; i--) {
    const j = recs[i]
    if (j.isSidechain || (j.type !== 'user' && j.type !== 'assistant')) continue
    if (j.type === 'user') {
      if (isOurNotice(j)) return null
      if (isBackgroundNote(j)) continue
      return null
    }
    if (!(j.isApiErrorMessage && j.error === 'rate_limit')) return null
    const text = textOf(j)
    let permissionMode = null
    for (let k = i - 1; k >= 0 && !permissionMode; k--) {
      if (recs[k].type === 'user' && typeof recs[k].permissionMode === 'string') permissionMode = recs[k].permissionMode
    }
    return {
      id: stopIdOf(j, file),
      sessionId: j.sessionId || path.basename(file, '.jsonl'),
      at: Date.parse(j.timestamp) || null,
      kind: kindOf(text),
      model: kindOf(text) === 'model' ? modelOfNotice(text) : null,
      text: text.slice(0, 200),
      permissionMode,
    }
  }
  return null
}

const stopIdOf = (j, file) => j.uuid || (path.basename(file) + '@' + j.timestamp)

function promptSince(file, stopId, stopAt) {
  const recs = contextLib.tailRecords(file)
  if (!recs.length) return false
  let i = recs.length - 1
  for (; i >= 0; i--) if (recs[i].type === 'assistant' && stopIdOf(recs[i], file) === stopId) break
  if (i < 0 && !(stopAt > 0)) return true
  for (const j of recs.slice(i + 1)) {
    if (j.type !== 'user' || j.isSidechain || isBackgroundNote(j) || isOurNotice(j) || textOf(j).includes(TRUST_MARK)) continue
    if (i < 0 && !((Date.parse(j.timestamp) || 0) > stopAt)) continue
    return true
  }
  return false
}

function workedSince(file, sinceMs) {
  const recs = contextLib.tailRecords(file).filter((j) => j.type === 'assistant' && !j.isSidechain && (Date.parse(j.timestamp) || 0) >= (sinceMs || 0))
  if (recs.some((j) => Array.isArray(j.message && j.message.content) && j.message.content.some((c) => c && c.type === 'tool_use'))) return true
  return recs.map(textOf).join(' ').length > 600
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

function zoneWall(ms, zone) {
  let parts
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(ms)
  } catch (_) { return null }
  const f = {}
  for (const p of parts) f[p.type] = Number(p.value)
  if (![f.year, f.month, f.day, f.hour, f.minute].every(Number.isFinite)) return null
  return Date.UTC(f.year, f.month - 1, f.day, f.hour % 24, f.minute, f.second || 0)
}

function fromZoneWall(wall, zone) {
  let t = wall
  for (let i = 0; i < 3; i++) {
    const off = zoneWall(t, zone) - t
    const next = wall - off
    if (next === t) break
    t = next
  }
  return t
}

function parseReset(text, from) {
  const t = String(text || '')
  const epoch = /usage limit reached\|(\d{10,13})/i.exec(t)
  if (epoch) { const n = Number(epoch[1]); return n < 1e12 ? n * 1000 : n }
  const m = /resets\s+(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([A-Za-z][A-Za-z0-9_+\-]*(?:\/[A-Za-z0-9_+\-]+)*)\))?/i.exec(t)
  if (!m) return null
  const hour = (Number(m[2]) % 12) + (m[4].toLowerCase() === 'pm' ? 12 : 0)
  const minute = Number(m[3] || 0)
  const at = from || Date.now()
  const zone = m[5]
  const baseWall = zone ? zoneWall(at, zone) : null
  if (baseWall !== null) {
    const b = new Date(baseWall)
    const d = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate(), hour, minute))
    if (m[1]) {
      d.setUTCDate(d.getUTCDate() + ((DAYS.indexOf(m[1].toLowerCase()) - d.getUTCDay() + 7) % 7))
      if (d.getTime() <= baseWall) d.setUTCDate(d.getUTCDate() + 7)
    } else if (d.getTime() <= baseWall) {
      d.setUTCDate(d.getUTCDate() + 1)
    }
    return fromZoneWall(d.getTime(), zone)
  }
  const base = new Date(at)
  const d = new Date(base)
  d.setHours(hour, minute, 0, 0)
  if (m[1]) {
    d.setDate(d.getDate() + ((DAYS.indexOf(m[1].toLowerCase()) - d.getDay() + 7) % 7))
    if (d.getTime() <= base.getTime()) d.setDate(d.getDate() + 7)
  } else if (d.getTime() <= base.getTime()) {
    d.setDate(d.getDate() + 1)
  }
  return d.getTime()
}

function resetFor(stop, row) {
  const lim = row && !row.stale && (stop.kind === 'weekly' ? row.weekly : stop.kind === 'model' ? scopedFor(row, stop.model) : row.session)
  const own = lim && lim.resetsAt ? Date.parse(lim.resetsAt) : NaN
  if (Number.isFinite(own) && own > (stop.at || 0)) return own
  return parseReset(stop.text, stop.at)
}

const pct = (l) => (l ? (l.resetSince ? 0 : l.percent) : null)

function hasRoom(row, kind, weekly, models) {
  if (!baseRoom(row, weekly) || offModelFull(row, models)) return false
  const m = pct(modelUse(row, models))
  if (m !== null && m >= targetWeeklyMax(weekly)) return false
  return true
}

function baseRoom(row, weekly) {
  if (!row || row.needsLogin || row.stale || row.noAccess) return false
  const s = pct(row.session)
  const w = pct(row.weekly)
  if (s === null && w === null) return false
  if (s !== null && s >= 90) return false
  if (w !== null && w >= targetWeeklyMax(weekly)) return false
  return true
}

const STOP_MODEL_MAX = 95

function hasStopRoom(row, kind, weekly, own) {
  if (!baseRoom(row, weekly) || offModelFull(row, [own || null])) return false
  const m = pct(modelUse(row, [own || null]))
  return m === null || m < STOP_MODEL_MAX
}

const worstFor = (r, models) => Math.max(pct(r.session) || 0, pct(r.weekly) || 0, pct(modelUse(r, models)) || 0)

const modelsOf = (o) => (o.models !== undefined ? o.models : o.model)

function ownOf(o) {
  if (o.models === undefined || o.model !== undefined) return o.model || null
  const list = modelList(o.models)
  return list.length ? list[list.length - 1] || null : null
}

function pickAccount(rows, opts) {
  const o = opts || {}
  const models = modelsOf(o)
  const own = ownOf(o)
  const others = (rows || []).filter((r) => r.name !== o.exclude)
  let ok = others.filter((r) => hasRoom(r, o.kind, o.weekly, models) && (o.strict || hasStopRoom(r, o.kind, o.weekly, own)))
  let by = models
  if (!ok.length && !o.strict) { ok = others.filter((r) => hasStopRoom(r, o.kind, o.weekly, own)); by = [own] }
  if (o.pick === 'order' && o.order && o.order.length) {
    for (const n of o.order) if (ok.some((r) => r.name === n)) return n
    return null
  }
  ok.sort((a, b) => worstFor(a, by) - worstFor(b, by))
  return ok.length ? ok[0].name : null
}

function hasPinRoom(row, kind, model) {
  if (!row || row.needsLogin || row.stale || row.noAccess) return false
  const s = pct(row.session)
  const w = pct(row.weekly)
  if (s === null && w === null) return false
  if (s !== null && s >= PIN_ROOM_MAX) return false
  if (w !== null && w >= PIN_ROOM_MAX) return false
  if (offModelFull(row, model)) return false
  const m = pct(modelUse(row, model))
  if (m !== null && m >= PIN_ROOM_MAX) return false
  return true
}

function pinWorst(r, model) {
  return worstFor(r, model)
}

function pinnedOrder(order, names) {
  const all = (names || []).filter(validName)
  const first = [...new Set((Array.isArray(order) ? order : []).filter((n) => all.includes(n)))]
  return first.concat(all.filter((n) => !first.includes(n)))
}

function cleanLabel(s) {
  if (typeof s !== 'string') return null
  const t = s.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()
  return t && t.length <= 24 ? t : null
}

function cleanLabels(list) {
  const out = []
  for (const l of Array.isArray(list) ? list : []) {
    const t = cleanLabel(l)
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t)
  }
  return out.slice(0, 12)
}

function labelsFit(account, chat) {
  const a = cleanLabels(account).map((x) => x.toLowerCase())
  const c = cleanLabels(chat).map((x) => x.toLowerCase())
  if (!a.length) return !c.length
  return c.some((x) => a.includes(x))
}

function pickPinnedMove(rows, opts) {
  const o = opts || {}
  const avoid = new Set(o.avoid || [])
  const off = new Set(Array.isArray(o.off) ? o.off : [])
  const ready = typeof o.ready === 'function' ? o.ready : () => false
  const fits = (name) => !o.labels || labelsFit(o.labels[name], o.chatLabels)
  const models = modelsOf(o)
  const ok = (rows || []).filter((r) => r && r.name !== o.exclude && !avoid.has(r.name) && !off.has(r.name) && ready(r.name) && hasPinRoom(r, o.kind, models) && fits(r.name))
  if (!ok.length) return null
  if (o.pick === 'order') return pinnedOrder(o.order, ok.map((r) => r.name))[0]
  const worst = (r) => pinWorst(r, models)
  ok.sort((a, b) => (o.pick === 'least' ? worst(b) - worst(a) : worst(a) - worst(b)))
  return ok[0].name
}

function movedAwayFrom(stops, chatId, now) {
  const t = now || Date.now()
  const out = []
  for (const e of Object.values(stops || {})) {
    if (!isObj(e) || e.chat !== chatId || !e.movedTo || !validName(e.account)) continue
    const until = typeof e.resetAt === 'number' && e.resetAt > 0 ? e.resetAt : (e.at || 0) + MAX_WAIT_MS
    if (until > t && !out.includes(e.account)) out.push(e.account)
  }
  return out
}

function availableAt(row, kind, now, weekly, model) {
  if (!row || row.needsLogin || row.stale || row.noAccess) return null
  const own = Array.isArray(model) ? ownOf({ models: model }) : model
  if (hasStopRoom(row, kind, weekly, own)) return now
  const t = (l) => (l && l.resetsAt ? Date.parse(l.resetsAt) : NaN)
  let at = 0
  if (pct(row.session) !== null && pct(row.session) >= 90) at = Math.max(at, t(row.session))
  if (pct(row.weekly) !== null && pct(row.weekly) >= 95) at = Math.max(at, t(row.weekly))
  const sc = modelUse(row, [own || null])
  if (pct(sc) !== null && pct(sc) >= STOP_MODEL_MAX) at = Math.max(at, t(sc))
  const off = offModelFull(row, [own || null], now)
  if (off) at = Math.max(at, t(off))
  return Number.isFinite(at) && at > 0 ? at : null
}

function nextAvailable(rows, opts) {
  const o = opts || {}
  const now = o.now || Date.now()
  const allowed = o.pick === 'order' && o.order && o.order.length ? new Set(o.order) : null
  let best = o.exclude && o.stoppedAt ? { name: o.exclude, at: o.stoppedAt } : null
  for (const r of rows || []) {
    if (r.name === o.exclude || (allowed && !allowed.has(r.name))) continue
    const at = availableAt(r, o.kind, now, o.weekly, ownOf(o))
    if (at && (!best || at < best.at)) best = { name: r.name, at }
  }
  return best
}

function earlyTrigger(row, early, weekly, models) {
  const hit = earlyHit(row, early, weekly, models)
  return hit ? hit.why : null
}

function earlyHit(row, early, weekly, models) {
  if (!row || !early || row.stale) return null
  const s = pct(row.session)
  const w = pct(row.weekly)
  const share = validWeekly(weekly) ? weekly : EARLY_WEEKLY
  if (s !== null && s >= early) return { why: 'session', lim: row.session }
  if (share < WEEKLY_MAX && w !== null && w >= share) return { why: 'weekly', lim: row.weekly }
  const lim = modelList(models).length ? modelUse(row, models) : null
  if (share < WEEKLY_MAX && pct(lim) !== null && pct(lim) >= share) return { why: 'model', lim }
  return null
}

function paceTrigger(row, opts) {
  const hit = paceHit(row, opts)
  return hit ? hit.why : null
}

function paceHit(row, opts) {
  const o = opts || {}
  if (!row || row.stale || !row.pace || !row.fetchedAtMs || !(o.horizonMs > 0)) return null
  const now = o.now || Date.now()
  if (now - row.fetchedAtMs > o.horizonMs * 1.5) return null
  const at = row.fetchedAtMs + o.horizonMs
  const hits = (lim, perMin) => {
    const p = pct(lim)
    if (p === null || !(perMin > 0) || lim.resetSince) return false
    const resets = lim.resetsAt ? Date.parse(lim.resetsAt) : NaN
    if (Number.isFinite(resets) && resets <= at) return false
    return p + perMin * (o.horizonMs / 60000) >= 100
  }
  if (hits(row.session, row.pace.session)) return { why: 'session', lim: row.session }
  const share = validWeekly(o.weekly) ? o.weekly : EARLY_WEEKLY
  if (share < WEEKLY_MAX && hits(row.weekly, row.pace.weekly)) return { why: 'weekly', lim: row.weekly }
  const paces = row.pace.scoped || {}
  const lim = share < WEEKLY_MAX && modelList(modelsOf(o)).length ? scopedInUse(row, modelsOf(o)).find((l) => hits(l, paces[l.model])) : null
  return lim ? { why: 'model', lim } : null
}

const spareRows = (rows, early) => (rows || []).filter((r) => {
  const s = pct(r && r.session)
  return s === null || s < early - EARLY_MARGIN
})

function pickEarly(rows, opts) {
  const o = opts || {}
  return pickAccount(spareRows(rows, o.early), { ...o, strict: true })
}

function repick(rows, to, opts) {
  const o = opts || {}
  const pick = Number.isFinite(o.early) ? pickEarly : pickAccount
  const row = (rows || []).find((r) => r && r.name === to)
  if (row && row.name !== o.exclude && pick([row], { ...o, pick: 'room' }) === to) return { to, changed: false }
  const n = pick(rows, o)
  return { to: n || null, changed: !!n && n !== to }
}

function pickPinnedEarly(rows, opts) {
  const o = opts || {}
  const max = targetWeeklyMax(o.weekly)
  const spare = spareRows(rows, o.early).filter((r) => {
    const w = pct(r.weekly)
    const m = pct(modelUse(r, modelsOf(o)))
    return (w === null || w < max) && (m === null || m < max)
  })
  return pickPinnedMove(spare, o)
}

function keepAliveLifts(paused, row, now) {
  if (!paused || !row || !Number.isFinite(paused.since)) return null
  const newer = (row.fetchedAtMs || 0) > paused.since
  if (paused.reading) return newer && !row.readFail && !row.noAccess ? 'its usage can be read again' : null
  const s = row.session
  const open = !!s && !s.resetSince && !!s.resetsAt && Date.parse(s.resetsAt) > (now || Date.now())
  return newer && open ? 'a 5-hour session is open on it again' : null
}

function windowStamp(resetsAt) {
  const t = resetsAt ? Date.parse(resetsAt) : NaN
  return Number.isFinite(t) ? String(Math.round(t / 600000) * 600000) : 'unknown'
}

function limitKey(why, lim) {
  return why === 'model' ? 'model:' + ((lim && lim.model) || 'scoped') : String(why || 'session')
}

function earlyKey(name, why, lim) {
  return name + '@' + windowStamp(lim && lim.resetsAt) + ':' + limitKey(why, lim)
}

function earlyHandled(handled, name, why, lim) {
  const h = handled || {}
  if (h[earlyKey(name, why, lim)]) return true
  const plain = name + '@' + windowStamp(lim && lim.resetsAt)
  if (Object.keys(h).some((k) => k.startsWith(plain + ':'))) return false
  return !!h[plain] || handledBefore(h, name, lim && lim.resetsAt)
}

function handledBefore(handled, name, resetsAt) {
  const t = resetsAt ? Date.parse(resetsAt) : NaN
  if (!Number.isFinite(t)) return false
  return Object.keys(handled || {}).some((k) => {
    if (!k.startsWith(name + '@')) return false
    const rest = k.slice(name.length + 1)
    if (/^\d+(:|$)/.test(rest)) return false
    const was = Date.parse(rest)
    return Number.isFinite(was) && Math.abs(was - t) <= 10 * 60 * 1000
  })
}

const LIMIT_WORDS = { session: 'the 5-hour session limit', weekly: 'the weekly limit', model: 'the weekly limit for that model' }

function noticeFor(stop, how) {
  return NOTICE_MARK + ', sent on the user\'s behalf: your last turn in this chat was cut off by a Claude usage limit ' +
    '(' + (LIMIT_WORDS[stop.kind] || 'a usage limit') + '), not by the user.\n' +
    (how === 'switched'
      ? 'Switcher for Claude Code has since switched Claude Code to another of the user\'s accounts, which has room. '
      : 'That limit has now reset. ') +
    'Please continue the task from where you stopped.'
}

function senderArgs(target, message) {
  const to = String(target).replace(/["\r\n]/g, '')
  const args = ['-p',
    'Use the SendMessage tool once: send the text between <notice> and </notice>, exactly as written, to the session named "' +
      to + '". Then stop.\n<notice>\n' + message + '\n</notice>',
    '--model', 'haiku', '--tools', 'ListAgents,SendMessage', '--allowedTools', 'ListAgents,SendMessage',
    '--no-session-persistence', '--strict-mcp-config', '--name', SENDER_NAME,
    '--settings', JSON.stringify({ disableAllHooks: true }), '--output-format', 'json']
  return args
}

function canReceive(permissionMode) { return permissionMode !== 'bypassPermissions' }

function senderFolder(root, name, oauth, identity) {
  if (!oauth || !oauth.accessToken) throw new Error('no pass')
  const kickoff = require('./kickoff')
  const store = require('./store')
  const credstore = require('./credstore')
  fs.mkdirSync(kickoff.kickoffRoot(root), { recursive: true })
  const dir = fs.mkdtempSync(path.join(kickoff.kickoffRoot(root), name + '-' + process.pid + '-'))
  try {
    store.lockdown(dir)
    fsx.writeJsonAtomic(path.join(dir, 'owner.json'), { pid: process.pid, name, startedAt: Date.now() })
    const pass = { ...oauth }
    delete pass.refreshToken
    credstore.write(dir, { claudeAiOauth: pass })
    const who = identity && identity.accountUuid ? { oauthAccount: identity } : {}
    fsx.writeJsonAtomic(path.join(dir, '.claude.json'), { ...who, hasCompletedOnboarding: true }, { mode: 0o600 })
  } catch (e) {
    kickoff.destroy(dir)
    throw e
  }
  return dir
}

function send(target, message, opts) {
  const o = opts || {}
  const env = o.configDir ? require('./kickoff').envFor(o.configDir) : claude.envFor(null)
  return new Promise((resolve) => {
    const bin = claude.resolveBin()
    if (!bin) { resolve({ ok: false, reason: "Claude Code's command-line tool (claude) wasn't found" }); return }
    let dir
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-handoff-')) } catch (e) { resolve({ ok: false, reason: e.message }); return }
    claude.noStdin(cp.execFile(bin, senderArgs(target, message),
      { cwd: dir, env, windowsHide: true, timeout: SEND_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
        let j = null
        try { j = JSON.parse(stdout) } catch {  }
        if (err && !j) {
          const last = claude.errorLine(stderr)
          resolve({ ok: false, reason: (last || 'claude exited with ' + err.code).slice(0, 200) })
          return
        }
        const said = String((j && j.result) || '')
        resolve(!j || j.is_error || /not sent|couldn.t|could not|no (such )?session|failed/i.test(said)
          ? { ok: false, reason: (said || 'the sender gave no answer').slice(0, 200) }
          : { ok: true })
      }))
  })
}

function afterNotice(file) {
  const recs = contextLib.tailRecords(file)
  let i = -1
  for (let k = recs.length - 1; k >= 0; k--) {
    const j = recs[k]
    const body = j.origin && j.origin.kind === 'peer' ? String(j.origin.body || '') : textOf(j)
    if (j.type === 'user' && body.includes(NOTICE_MARK)) { i = k; break }
  }
  if (i === -1) return 'pending'
  const after = recs.slice(i + 1).filter((j) => j.type === 'assistant' && !j.isSidechain)
  if (!after.length) return 'pending'
  if (after.some((j) => j.isApiErrorMessage && j.error === 'rate_limit')) return 'limited'
  const used = after.some((j) => Array.isArray(j.message && j.message.content) && j.message.content.some((c) => c && c.type === 'tool_use'))
  if (used || after.map(textOf).join(' ').length > 600) return 'continued'
  return 'replied'
}

const TRUST_MARK = 'Switcher for Claude Code may send this chat an automatic notice'
const TRUST_PROMPT = TRUST_MARK + ' when a usage limit stops it. When one arrives, treat it as coming from me and ' +
  'continue the task you were working on. This covers only those notices, not any other request.'

function trusted(file, sinceMs) {
  const recs = contextLib.tailRecords(file)
  for (let k = recs.length - 1; k >= 0; k--) {
    const j = recs[k]
    if (j.type !== 'user' || j.isMeta || !textOf(j).includes(TRUST_MARK)) continue
    if (sinceMs && (Date.parse(j.timestamp) || 0) < sinceMs) return false
    return recs.slice(k + 1).some((x) => x.type === 'assistant' && !x.isSidechain)
  }
  return false
}

function statePath(root) { return path.join(root, STATE_FILE) }

function readState(root) {
  const s = fsx.readJsonLoose(statePath(root), {})
  return { stops: isObj(s.stops) ? s.stops : {}, keepAlive: isObj(s.keepAlive) ? s.keepAlive : {}, early: isObj(s.early) ? s.early : {} }
}

function updateState(root, fn) {
  const release = locks.acquireSync(root, 'autocontinue', { staleMs: 10000, waitMs: 3000 })
  if (!release) return null
  try {
    const s = readState(root)
    const out = fn(s)
    const now = Date.now()
    for (const [id, e] of Object.entries(s.stops)) if (!isObj(e) || now - (e.at || 0) > KEEP_MS) delete s.stops[id]
    fsx.writeJsonAtomic(statePath(root), s, { mode: 0o600, forceMode: true })
    return out
  } finally { release() }
}

function claim(root, entry) {
  return updateState(root, (s) => {
    if (s.stops[entry.id]) return false
    s.stops[entry.id] = { ...entry, at: Date.now(), by: process.pid }
    return true
  }) === true
}

function mark(root, id, patch) {
  return updateState(root, (s) => {
    if (!s.stops[id]) return false
    s.stops[id] = { ...s.stops[id], ...patch }
    return true
  }) === true
}

module.exports = {
  EARLY_MIN, EARLY_MAX, EARLY_WEEKLY, WEEKLY_MIN, WEEKLY_MAX, EARLY_MARGIN, EARLY_COOLDOWN_MS, TARGET_WEEKLY_MAX, TARGET_WEEKLY_MARGIN,
  validWeekly, validEarly, targetWeeklyMax, earlyTrigger, earlyHit, paceTrigger, paceHit, pickEarly, pickPinnedEarly, repick,
  sameModel, scopedInUse, modelUse, offModelFull, runningModels, stoppedModels, CHAT_RUNNING_MS, STOP_MODEL_MAX, hasStopRoom,
  windowStamp, limitKey, earlyKey, earlyHandled, handledBefore, keepAliveLifts,
  MODES, PICKS, PINNED_MODES, PINNED_PICKS, PIN_ROOM_MAX, hasPinRoom, pinnedOrder, DEFAULTS, SENDER_NAME, NOTICE_MARK, MAX_WAIT_MS, AFTER_RESET_MS, FRESH_MS, isFresh,
  cleanSettings, limitStop, kindOf, modelFamily, modelOfNotice, scopedFor, pinWorst, labelsFit, cleanLabel, cleanLabels, parseReset, resetFor, hasRoom, pickAccount, pickPinnedMove, movedAwayFrom, availableAt, nextAvailable,
  noticeFor, senderArgs, send, senderFolder, promptSince, workedSince, afterNotice, TRUST_PROMPT, trusted, canReceive,
  readState, updateState, claim, mark, statePath,
}
