const autoLib = require('./autocontinue')

const pct = (l) => (l && typeof l.percent === 'number' ? Math.round(l.percent) : null)
const named = (l) => !!(l && l.model && l.model !== 'scoped')
const modelOf = (row) => (row && named(row.scoped) ? row.scoped : null)
const letter = (model) => String(model || 'S').charAt(0).toUpperCase()

function figuresShort(row, sep) {
  if (!row) return null
  const m = modelOf(row)
  const cells = [
    row.session && !row.noSession && pct(row.session) !== null ? '5h ' + pct(row.session) + '%' : null,
    m && pct(m) !== null ? letter(m.model) + ' ' + pct(m) + '%' : null,
    pct(row.weekly) !== null ? 'W ' + pct(row.weekly) + '%' : null,
  ].filter(Boolean)
  return cells.length ? cells.join(sep || ' · ') : null
}

function ago(ms, now) {
  if (!Number.isFinite(ms) || ms <= 0) return null
  const mins = Math.round(Math.max(0, (now || Date.now()) - ms) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return mins + ' min ago'
  const h = Math.round(mins / 60)
  if (h < 24) return h + ' h ago'
  const d = Math.round(h / 24)
  return d + (d === 1 ? ' day ago' : ' days ago')
}

function liveLine(label, row, now, opts) {
  const head = (label || 'This login') + (opts && opts.pinned ? ' runs this window' : ' is live')
  if (!row) return head
  if (row.needsLogin) return head + ' · sign in again'
  const m = modelOf(row)
  return [head,
    row.session && !row.noSession && pct(row.session) !== null ? '5-hour ' + pct(row.session) + '%' : null,
    m && pct(m) !== null ? m.model + ' ' + pct(m) + '%' + (row.modelsOff ? ' (not counted)' : '') : null,
    pct(row.weekly) !== null ? 'weekly ' + pct(row.weekly) + '%' : null,
    row.fetchedAtMs ? 'read ' + ago(row.fetchedAtMs, now) : 'never read',
  ].filter(Boolean).join(' · ')
}

function sharesOf(ac) {
  const a = ac || {}
  return {
    mode: a.mode || 'ask',
    early: Number.isFinite(a.early) ? a.early : null,
    weekly: Number.isFinite(a.weekly) ? a.weekly : autoLib.EARLY_WEEKLY,
    pinnedEarly: Number.isFinite(a.pinnedEarly) ? a.pinnedEarly : null,
    pinnedWeekly: Number.isFinite(a.pinnedWeekly) ? a.pinnedWeekly : (Number.isFinite(a.weekly) ? a.weekly : autoLib.EARLY_WEEKLY),
    pinnedMax: autoLib.PIN_ROOM_MAX,
  }
}

function sharesText(ac, model) {
  const s = sharesOf(ac)
  const m = model || 'Fable'
  if (s.mode === 'off') return 'off'
  if (s.early === null) return 'switches when a limit is used up (weekly and ' + m + ': only when used up)'
  const week = s.weekly >= autoLib.WEEKLY_MAX ? 'weekly and ' + m + ' only when used up' : s.weekly + '% (weekly and ' + m + ')'
  return 'switches at ' + s.early + '% (5-hour) and ' + week
}

function updatedNote(row, fail, skipped) {
  if (fail) return { text: 'Couldn\'t update: ' + fail, tone: 'fail' }
  if (skipped) return { text: 'Not updated: ' + skipped, tone: 'fail' }
  const f = figuresShort(row, ', ')
  return f ? { text: 'Updated: ' + f, tone: 'ok' } : { text: 'Updated: no figures yet', tone: 'ok' }
}

function skipReason(row, opts) {
  const o = opts || {}
  if (!row) return null
  if (row.needsLogin) return 'needs signing in'
  if (row.noAccess) return 'no access'
  if (row.pinningOnly) return 'pinning only'
  const failing = !!row.readFail && row.readFail.kind !== 'rate'
  const s = pct(row.session)
  const w = pct(row.weekly)
  if (s === null && w === null) return failing ? 'couldn\'t be read' : row.stale ? 'figures too old' : 'never read'
  const early = Number.isFinite(o.early) ? o.early - autoLib.EARLY_MARGIN : null
  if (s !== null && s >= (early !== null ? Math.min(early, 90) : 90)) return '5-hour ' + s + '%'
  const max = autoLib.targetWeeklyMax(o.weekly)
  if (w !== null && w >= max) return 'weekly ' + w + '%'
  const off = autoLib.offModelFull(row, o.models)
  if (off) return off.model + ' full'
  if (!row.modelsOff) {
    const use = early !== null && o.models !== undefined ? [autoLib.modelUse(row, o.models)].filter(Boolean) : (row.scopedAll || []).filter(named)
    const full = use.find((l) => pct(l) !== null && pct(l) >= (early !== null ? max : Math.min(max, 95)))
    if (full) return full.model + (pct(full) >= 100 ? ' full' : ' ' + pct(full) + '%')
  }
  if (row.stale) return failing ? 'couldn\'t be read' : 'figures too old'
  return null
}

function skippedText(rows, opts) {
  const o = opts || {}
  const lab = o.labelOf || ((n) => n)
  const parts = []
  for (const r of rows || []) {
    if (!r || r.name === o.chosen || r.name === o.exclude) continue
    const why = skipReason(r, o)
    if (why) parts.push(lab(r.name) + ' (' + why + ')')
  }
  return parts.length ? 'Skipped: ' + parts.join(', ') : null
}

function blockingLimit(rows, opts) {
  const counts = {}
  for (const r of rows || []) {
    const why = skipReason(r, opts)
    if (!why) continue
    const k = /^5-hour/.test(why) ? 'the 5-hour limit' : /^weekly/.test(why) ? 'the weekly limit' : / (full|\d+%)$/.test(why) ? why.replace(/ (full|\d+%)$/, '') + '\'s weekly limit' : null
    if (k) counts[k] = (counts[k] || 0) + 1
  }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  return top ? top[0] : null
}

function blockingShort(rows, opts) {
  const counts = {}
  const total = (rows || []).filter(Boolean).length
  for (const r of rows || []) {
    const why = skipReason(r, opts)
    if (!why) continue
    const k = /^5-hour/.test(why) ? '5-hour limit' : /^weekly/.test(why) ? 'weekly limit' : / (full|\d+%)$/.test(why) ? why.replace(/ (full|\d+%)$/, '') + ' full' : why
    counts[k] = (counts[k] || 0) + 1
  }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  if (!top) return null
  return top[0] + (top[1] === total ? ' on all' : ' on ' + top[1] + ' of ' + total)
}

function nextUp(rows, ac, opts) {
  const o = opts || {}
  const a = ac || {}
  const list = (rows || []).filter((r) => r && !r.pinningOnly)
  const live = (rows || []).find((r) => r && r.active)
  const exclude = live ? live.name : null
  const out = { main: null, pinned: null }
  if (a.mode && a.mode !== 'off') {
    out.main = autoLib.pickAccount(list, { exclude, kind: 'session', pick: a.pick, order: a.order, weekly: a.weekly, models: o.models || [] })
  }
  if (a.pinned && a.pinned !== 'off' && typeof o.ready === 'function') {
    out.pinned = autoLib.pickPinnedMove(rows || [], { exclude, kind: 'session', pick: a.pinnedPick, order: a.pinnedOrder, off: a.pinnedOff, ready: o.ready, models: o.models || [] })
  }
  return out
}

function nextOf(name, up) {
  const u = up || {}
  const next = { main: u.main === name, pinned: u.pinned === name, labels: [] }
  return { next, nextKey: (next.main ? 'm:' + name : '') + (next.pinned ? '|p:' + name : '') }
}

function staleNextCloses(closed, up) {
  return Object.keys(closed || {}).filter((k) => k.endsWith(':next') && nextOf(k.slice(0, -5), up).nextKey !== closed[k])
}

function noRoomNotice(label, percent, limit, back) {
  const what = limit === 'session' ? '5-hour limit' : limit === 'weekly' ? 'weekly limit' : (limit || 'model') + ' limit'
  const first = limit === 'session' ? 'Room' : limit === 'weekly' ? 'The weekly limit' : (limit || 'It')
  if (back && back.label && back.now) {
    return label + ' reached ' + percent + '% of its ' + what + '. No other account has room to take its chats early, so work continues here until it runs out. ' +
      back.label + ' is next after that.'
  }
  return label + ' reached ' + percent + '% of its ' + what + ', but no other account has room. Work continues here until it runs out.' +
    (back && back.label && back.when ? ' ' + first + ' is back first on ' + back.label + ', ' + back.when + '.' : '')
}

function batchText(labels, one, many) {
  const l = (labels || []).filter(Boolean)
  if (!l.length) return null
  const shown = l.length > 6 ? l.slice(0, 6).join(', ') + ' and ' + (l.length - 6) + ' more' : l.join(', ')
  return l.length === 1 ? l[0] + ' ' + one : l.length + ' accounts ' + many + ': ' + shown
}

function pinCount(chats, folders) {
  const p = (n, w) => n + ' ' + w + (n === 1 ? '' : 's')
  const parts = [chats ? p(chats, 'chat') : null, folders ? p(folders, 'folder') : null].filter(Boolean)
  return parts.length ? parts.join(' and ') : null
}

function forgetTexts(label, chats, folders, titles) {
  const n = pinCount(chats, folders)
  const t = (titles || []).slice(0, 8)
  const list = t.length ? ': ' + t.join(', ') + ((titles || []).length > t.length ? ', …' : '') : ''
  const lose = !n ? '' : ' Its ' + n + ' lose' + (chats + folders === 1 ? 's' : '') + ' their pin' + list + '.'
  return {
    confirm: 'Forget ' + label + '? This deletes its saved login and its pinning login.' + lose +
      ' Your chats, and the Claude account itself, are untouched.',
    result: 'Forgot ' + label + '.' + (n ? ' ' + n + (chats + folders === 1 ? ' was' : ' were') + ' unpinned; they run on the active account now.' : ''),
  }
}

function plainError(e, file) {
  const code = e && e.code
  const msg = String((e && e.message) || e || '')
  const f = file || '~/.claude.json'
  if (code === 'EREADONLY' || /EREADONLY/.test(msg)) return 'Your computer won\'t let this user change ' + f + '. Check who owns the file.'
  if (code === 'ENOSPC' || /ENOSPC/.test(msg)) return 'The disk is full.'
  if (/^(EPERM|EBUSY|EACCES)$/.test(code || '') || /\b(EPERM|EBUSY|EACCES)\b/.test(msg)) return 'Another program or your computer\'s permissions stopped the change.'
  if (/HTTP 40[13]\b|\(40[13]\)/.test(msg)) return 'This account may have lost its subscription or access.'
  if (/HTTP 5\d\d|network|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|timed out/i.test(msg)) return 'Anthropic didn\'t answer; the Switcher tries again later.'
  if (/HTTP 429|rate-limit/i.test(msg)) return 'Anthropic asked the Switcher to wait a little before asking again.'
  if (/claude exited with \d+/i.test(msg)) return 'Claude Code stopped before answering (details in the log).'
  return msg.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Something went wrong (details in the log).'
}

function readFailText(kind) {
  return {
    forbidden: 'Anthropic refused access; the subscription or seat may have ended.',
    unauthorized: 'Anthropic didn\'t accept the sign-in.',
    network: 'Anthropic didn\'t answer; the Switcher tries again later.',
    rate: 'Anthropic asked the Switcher to wait before reading again.',
    other: 'The reading failed (details in the log).',
  }[kind] || 'The reading failed (details in the log).'
}

function heldWaitText(file, holder) {
  return 'Waiting for ' + (holder || 'another program') + ' to let go of ' + (file || '~/.claude.json') + '…'
}

function heldText(file, holder, kept) {
  return (holder || 'Another program') + ' is holding ' + (file || '~/.claude.json') + ' open, so the switch couldn\'t go ahead.' +
    (kept === false ? '' : ' Your previous login is still in place.')
}

function autoSwitchFailText(kind, toLabel, why, o) {
  const x = o || {}
  const cause = why ? ' ' + String(why).trim().replace(/([^.!?…])$/, '$1.') : ''
  if (kind === 'early') return 'Couldn\'t switch to "' + toLabel + '" early. ' + (x.what ? String(x.what).replace(/\.?$/, '.') : '') + cause
  return 'Couldn\'t switch to "' + toLabel + '", so "' + (x.chat || 'the chat') + '" wasn\'t continued.' + cause
}

function resetWhen(when, now, fmt) {
  const ms = typeof when === 'string' ? Date.parse(when) : when
  if (!Number.isFinite(ms)) return null
  const at = now || Date.now()
  const f = fmt || {}
  const clock = f.clock || ((t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
  const day = f.day || ((t) => new Date(t).toLocaleDateString([], { weekday: 'short' }))
  const left = ms - at
  if (left <= 30e3) return 'in a moment'
  const mins = Math.max(1, Math.round(left / 60000))
  if (mins < 24 * 60) {
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return 'in ' + (h ? h + ' h' + (m ? ' ' + m + ' min' : '') : m + ' min') + ' (' + clock(ms) + ')'
  }
  const d = Math.round(left / 86400000)
  return day(ms) + ' ' + clock(ms) + ' (in ' + d + (d === 1 ? ' day' : ' days') + ')'
}

function staleEarlyText(label, row, ac, models, now) {
  const a = ac || {}
  if (!row || !row.stale || !a.early) return null
  const hit = autoLib.earlyHit({ ...row, stale: false }, a.early, a.weekly, models)
  if (!hit || !hit.lim) return null
  const what = hit.why === 'session' ? '5-hour limit' : hit.why === 'weekly' ? 'weekly limit' : (hit.lim.model || 'model') + ' weekly limit'
  const age = ago(row.fetchedAtMs, now)
  return (label || row.name) + ' is at ' + pct(hit.lim) + '% of its ' + what + ', but the reading is ' +
    (age && age !== 'just now' ? age.replace(/ ago$/, ' old') : 'old') + ', so no early switch'
}

module.exports = {
  figuresShort, ago, liveLine, sharesOf, sharesText, updatedNote, skipReason, skippedText, blockingLimit, nextUp, nextOf, staleNextCloses,
  noRoomNotice, batchText, pinCount, forgetTexts, plainError, readFailText, heldWaitText, heldText, autoSwitchFailText, resetWhen, staleEarlyText, blockingShort,
}
