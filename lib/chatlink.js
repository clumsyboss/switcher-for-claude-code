const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const fsx = require('./fsx')

const ASK_TIMEOUT_MS = 20000
const FIRST_GAP_MS = 10000
const MAX_GAP_MS = 5 * 60 * 1000
const START_SLACK_MS = 5000
const NOTE_TTL_MS = 1000
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const state = {
  started: false, log: null, home: null, platform: process.platform, run: null, now: () => Date.now(),
  pidAlive: null, command: null, ttlMs: NOTE_TTL_MS,
  notes: new Map(),
  kids: new Map(),
  wanted: new Map(),
  asking: null, soon: null, listeners: new Set(), said: new Set(),
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

function sessionsDir(o) { return path.join((o && o.home) || state.home || os.homedir(), '.claude', 'sessions') }

function sessionNote(pid, o) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const file = path.join(sessionsDir(o), pid + '.json')
  const t = state.now()
  const had = state.notes.get(file)
  if (had && !(o && o.fresh) && t - had.at < state.ttlMs) return had.value
  const j = fsx.readJsonLoose(file, null)
  let value = null
  if (isObj(j) && typeof j.sessionId === 'string' && SESSION_ID_RE.test(j.sessionId) && (j.pid === undefined || j.pid === pid)) {
    value = { sessionId: j.sessionId, name: typeof j.name === 'string' ? j.name : null, cwd: typeof j.cwd === 'string' ? j.cwd : null }
  }
  if (state.notes.size > 1000) for (const [k, v] of state.notes) if (t - v.at >= state.ttlMs) state.notes.delete(k)
  state.notes.set(file, { at: t, value })
  return value
}

function keyOf(pid, startedAt) { return pid + ':' + (typeof startedAt === 'number' ? startedAt : '') }

function chatOf(note, pid, opts) {
  const o = opts || {}
  const own = isObj(note) && typeof note.sessionId === 'string' && note.sessionId ? note.sessionId : null
  const startedAt = isObj(note) && typeof note.startedAt === 'number' ? note.startedAt : null
  let child = null
  let s = (o.platform || state.platform) === 'win32' ? null : sessionNote(pid, o)
  if (s) child = pid
  else {
    const k = state.kids.get(keyOf(pid, startedAt))
    if (k && k.child) { s = sessionNote(k.child, o); if (s) child = k.child }
    if (!s && !(k && k.child && (state.pidAlive || fsx.pidAlive)(k.child))) want(pid, startedAt, k)
  }
  if (s) return { sessionId: s.sessionId, linked: s.sessionId !== own, child }
  return { sessionId: own, linked: false, child: null }
}

function want(pid, startedAt, k) {
  if (!Number.isInteger(pid) || pid <= 0) return
  const key = keyOf(pid, startedAt)
  if (k && k.child) state.kids.set(key, { ...k, child: null, gap: 0 })
  if (!state.wanted.has(key)) state.wanted.set(key, { pid, startedAt })
  if (state.started && !state.soon && !state.asking && dueKeys().length) {
    state.soon = setTimeout(() => { state.soon = null; refresh().catch(() => {}) }, 0)
    if (state.soon && typeof state.soon.unref === 'function') state.soon.unref()
  }
}

function dueKeys() {
  const now = state.now()
  const out = []
  for (const key of state.wanted.keys()) {
    const k = state.kids.get(key)
    if (!k || (!k.child && now - k.askedAt >= k.gap)) out.push(key)
  }
  return out
}

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$epoch = New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)
foreach ($p in (Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate)) {
  $t = ''
  try { if ($p.CreationDate) { $t = [string][long](($p.CreationDate.ToUniversalTime() - $epoch).TotalMilliseconds) } } catch { }
  [Console]::Out.WriteLine([string]$p.ProcessId + ' ' + [string]$p.ParentProcessId + ' ' + $t)
}
[Console]::Out.WriteLine('done')
`

function command(platform) {
  if (platform === 'win32') {
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS_SCRIPT, 'utf16le').toString('base64')], done: true }
  }
  return { file: 'ps', args: ['-A', '-o', 'pid=', '-o', 'ppid='], done: false }
}

function parse(out, done) {
  const lines = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (done) {
    if (lines[lines.length - 1] !== 'done') throw new Error('no answer')
    lines.pop()
  }
  const list = []
  for (const l of lines) {
    const m = /^(\d{1,10})\s+(\d{1,10})(?:\s+(\d{1,15}))?$/.exec(l)
    if (!m) continue
    const pid = Number(m[1])
    const ppid = Number(m[2])
    if (pid > 0 && ppid > 0 && pid !== ppid) list.push({ pid, ppid, at: m[3] ? Number(m[3]) : null })
  }
  return list
}

function askSystem(platform) {
  if (state.run) return Promise.resolve().then(() => state.run(platform)).then((x) => Array.isArray(x) ? x : parse(x.out, x.done))
  const c = state.command || command(platform)
  return new Promise((resolve, reject) => {
    const tmp = os.tmpdir()
    try {
      cp.execFile(c.file, c.args, {
        windowsHide: true, timeout: ASK_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, cwd: tmp,
        env: { ...process.env, PSModuleAnalysisCachePath: path.join(tmp, 'claude-switcher-ps-module-cache') },
      }, (err, stdout, stderr) => {
        let list = null
        try {
          if (err && !c.done) throw err
          list = parse(stdout, c.done)
        } catch (e) {
          const why = (err && (err.killed ? 'it took too long' : err.message)) || String(stderr || e.message).trim().split(/\r?\n/)[0]
          reject(new Error(fsx.tildeIn(why || 'no answer'))); return
        }
        resolve(list)
      })
    } catch (e) { reject(e) }
  })
}

const yieldNow = () => new Promise((r) => setImmediate(r))

function childOf(byParent, at, w, o) {
  const after = (p) => typeof w.startedAt !== 'number' || typeof at.get(p) !== 'number' || at.get(p) >= w.startedAt - START_SLACK_MS
  let level = (byParent.get(w.pid) || []).filter(after)
  for (let depth = 0; depth < 2 && level.length; depth++) {
    const withNote = level.filter((p) => !!sessionNote(p, { ...o, fresh: true }))
    if (withNote.length === 1) return withNote[0]
    if (withNote.length > 1) return false
    level = level.flatMap((p) => byParent.get(p) || []).filter(after)
  }
  return null
}

function refresh(opts) {
  if (state.asking) return state.asking
  const o = opts || {}
  const alive = o.pidAlive || state.pidAlive || fsx.pidAlive
  for (const [key, w] of state.wanted) if (!alive(w.pid)) { state.wanted.delete(key); state.kids.delete(key) }
  for (const [key, k] of state.kids) if (!alive(k.pid)) state.kids.delete(key)
  const keys = dueKeys()
  if (!keys.length) return Promise.resolve({ asked: false, found: [] })
  const run = (async () => {
    const found = []
    let table
    try { table = await askSystem(o.platform || state.platform) } catch (e) {
      const why = (e && e.message) || 'no answer'
      say('ask', 'chat pins: couldn\'t ask the system which chat each Claude Code process runs (' + why + '); chats started without a chat id are matched when they next start')
      for (const key of keys) settle(key, null)
      return { asked: true, found, error: why }
    }
    const byParent = new Map()
    const at = new Map()
    for (let i = 0; i < table.length; i++) {
      const r = table[i]
      if (!byParent.has(r.ppid)) byParent.set(r.ppid, [])
      byParent.get(r.ppid).push(r.pid)
      if (typeof r.at === 'number') at.set(r.pid, r.at)
      if (i % 2000 === 1999) await yieldNow()
    }
    for (let i = 0; i < keys.length; i++) {
      const w = state.wanted.get(keys[i])
      if (!w) continue
      const c = childOf(byParent, at, w, o)
      if (c === false) say('two:' + keys[i], 'chat pins: the Claude Code process ' + w.pid + ' started more than one chat process; which chat it runs isn\'t guessed')
      settle(keys[i], c || null)
      if (c) found.push(w.pid)
      if (i % 50 === 49) await yieldNow()
    }
    if (found.length) for (const fn of state.listeners) { try { fn(found) } catch {  } }
    return { asked: true, found }
  })()
  state.asking = run.finally(() => { state.asking = null })
  return state.asking
}

function settle(key, child) {
  const w = state.wanted.get(key)
  if (!w) return
  const had = state.kids.get(key)
  const gap = child ? 0 : had && had.gap ? Math.min(had.gap * 2, MAX_GAP_MS) : FIRST_GAP_MS
  state.kids.set(key, { pid: w.pid, startedAt: w.startedAt, child, askedAt: state.now(), gap })
  if (child) state.wanted.delete(key)
}

function say(kind, line) {
  if (state.said.has(kind) || typeof state.log !== 'function') return
  state.said.add(kind)
  try { state.log(line) } catch {  }
}

function pending() { return state.wanted.size > 0 }

function start(opts) {
  const o = opts || {}
  state.started = true
  if (typeof o.log === 'function') state.log = o.log
  if (typeof o.onFound === 'function') state.listeners.add(o.onFound)
  return () => { if (typeof o.onFound === 'function') state.listeners.delete(o.onFound) }
}

function _setForTests(o) {
  const x = o || {}
  if ('run' in x) state.run = x.run
  if ('command' in x) state.command = x.command
  if ('home' in x) state.home = x.home
  if ('platform' in x) state.platform = x.platform
  if ('pidAlive' in x) state.pidAlive = x.pidAlive || null
  if ('ttlMs' in x) state.ttlMs = typeof x.ttlMs === 'number' ? x.ttlMs : NOTE_TTL_MS
  if ('now' in x) state.now = x.now || (() => Date.now())
  if ('started' in x) state.started = !!x.started
  if ('log' in x) state.log = x.log
  if (x.reset) { state.notes.clear(); state.kids.clear(); state.wanted.clear(); state.said.clear(); state.listeners.clear() }
}

module.exports = { chatOf, sessionNote, refresh, start, pending, parse, command, _setForTests, FIRST_GAP_MS, MAX_GAP_MS }
