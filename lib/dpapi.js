const cp = require('child_process')

const PROTECT = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security | Out-Null
$in=[Console]::In.ReadToEnd()
$bytes=[Convert]::FromBase64String($in)
$out=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($out))
`

const UNPROTECT = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security | Out-Null
$in=[Console]::In.ReadToEnd()
$bytes=[Convert]::FromBase64String($in)
$out=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($out))
`

const HELPER = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security | Out-Null
$stdin=[Console]::In
$stdout=[Console]::Out
while ($true) {
  $line=$stdin.ReadLine()
  if ($line -eq $null) { break }
  $parts=$line.Split(' ')
  if ($parts.Length -lt 2) { continue }
  $id=$parts[0]
  try {
    $data=''
    if ($parts.Length -gt 2) { $data=$parts[2] }
    $bytes=[Convert]::FromBase64String($data)
    if ($parts[1] -eq 'P') { $out=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,'CurrentUser') }
    elseif ($parts[1] -eq 'U') { $out=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,'CurrentUser') }
    else { throw 'unknown request' }
    $stdout.WriteLine($id + ' ok ' + [Convert]::ToBase64String($out))
  } catch {
    $stdout.WriteLine($id + ' err ' + $_.Exception.GetType().Name)
  }
  $stdout.Flush()
}
`

const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']

function runOnce(script, inputB64) {
  if (cfg.runOnce) return cfg.runOnce(script === PROTECT ? 'P' : 'U', inputB64)
  stats.oneOff++
  return cp.execFileSync(
    'powershell.exe',
    [...PS_ARGS, script],
    { input: inputB64, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
  ).trim()
}

function available() { return (cfg.platform || process.platform) === 'win32' }

function protect(buf) {
  if (!available()) throw new Error('DPAPI is only available on Windows.')
  return viaHelper('P', buf) || Buffer.from(runOnce(PROTECT, buf.toString('base64')), 'base64')
}

function unprotect(blob) {
  if (!available()) throw new Error('DPAPI is only available on Windows.')
  return viaHelper('U', blob) || Buffer.from(runOnce(UNPROTECT, blob.toString('base64')), 'base64')
}

const START_WAIT_MS = 6000
const WAIT_MS = 1500
const SLICE_MS = 50
const BOOT_MS = 1000
const IDLE_MS = 10 * 60 * 1000
const GONE_LIMIT = 3
const GONE_PAUSE_MS = 10 * 60 * 1000

const DEFAULTS = { startWaitMs: START_WAIT_MS, waitMs: WAIT_MS, sliceMs: SLICE_MS, bootMs: BOOT_MS, idleMs: IDLE_MS, helper: null,
  runOnce: null, platform: null, noDoor: false, noThreads: false, noWait: false, workerSource: null }
const cfg = { ...DEFAULTS }
const stats = { started: 0, requests: 0, answered: 0, timeouts: 0, oneOff: 0, workers: 0 }

const WORKER = `
const { workerData } = require('worker_threads')
const cp = require('child_process')
const port = workerData.port
const life = new Int32Array(workerData.life)
let proc = null
let buf = ''
let answered = false
let gen = 0
let startedAt = 0
const waiting = new Map()
function wake(flag) { if (flag) { Atomics.store(flag, 0, 1); Atomics.notify(flag, 0) } }
process.on('exit', () => {
  Atomics.store(life, 0, 2)
  for (const flag of waiting.values()) wake(flag)
  try { if (proc) proc.kill() } catch {}
})
function answer(id, msg) {
  const flag = waiting.get(id)
  waiting.delete(id)
  port.postMessage({ id, ...msg })
  wake(flag)
}
function stopHelper() {
  waiting.clear()
  if (!proc) return
  const p = proc
  proc = null
  try { p.stdin.destroy() } catch {}
  try { p.kill() } catch {}
}
function start() {
  const h = workerData.helper
  const g = gen
  let p
  startedAt = Date.now()
  try {
    p = cp.spawn(h.command, h.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: h.cwd, env: h.env })
  } catch (e) {
    port.postMessage({ type: 'gone', answered: false, gen: g })
    for (const id of [...waiting.keys()]) answer(id, { gone: true })
    return
  }
  proc = p
  answered = false
  buf = ''
  port.postMessage({ type: 'spawned', gen: g })
  const gone = () => {
    if (proc !== p) return
    proc = null
    port.postMessage({ type: 'gone', answered, gen: g })
    for (const id of [...waiting.keys()]) answer(id, { gone: true })
  }
  p.on('error', gone)
  p.on('exit', gone)
  p.stdin.on('error', gone)
  p.stdout.setEncoding('ascii')
  p.stdout.on('data', (chunk) => {
    if (proc !== p) return
    buf += chunk
    let at
    while ((at = buf.indexOf('\\n')) >= 0) {
      const line = buf.slice(0, at).replace(/\\r$/, '')
      buf = buf.slice(at + 1)
      const m = /^(\\d+) (ok|err) ?(.*)$/.exec(line)
      if (!m) continue
      if (!answered) { answered = true; port.postMessage({ type: 'ready', gen: g, ms: Date.now() - startedAt }) }
      if (m[1] === '0') continue
      if (!waiting.has(m[1])) continue
      answer(m[1], m[2] === 'ok' ? { ok: true, data: m[3] } : { ok: false, kind: m[3].replace(/[^A-Za-z]/g, '') })
    }
  })
  // A first request of its own (seal nothing), so "ready" is known before any real request comes.
  try { p.stdin.write('0 P \\n') } catch {}
}
port.on('message', (m) => {
  if (m.type === 'start') { gen = m.gen; if (!proc) start(); else if (answered) port.postMessage({ type: 'ready', gen }); return }
  if (m.type === 'restart') { gen = m.gen; stopHelper(); start(); return }
  if (m.type === 'stop') { stopHelper(); return }
  if (m.type === 'ping') { if (proc && answered) port.postMessage({ type: 'ready', gen }); return }
  const flag = m.sab ? new Int32Array(m.sab) : null
  if (flag) Atomics.store(flag, 1, 1)
  waiting.set(m.id, flag)
  if (!proc) start()
  if (!proc) return
  try { proc.stdin.write(m.id + ' ' + m.op + ' ' + m.data + '\\n') } catch { answer(m.id, { gone: true }) }
})
Atomics.store(life, 0, 1)
`

let door = null
let canWait = null
let nextId = 1
let goneInRow = 0
let pausedUntil = 0
let holdOff = false

let logTo = null
const logHeld = []
const logSaid = new Set()
function say(key, text) {
  if (logSaid.has(key)) return
  logSaid.add(key)
  const line = 'unlock helper: ' + text
  if (logTo) { try { logTo(line) } catch {  } } else if (logHeld.length < 10) logHeld.push(line)
}
function setLog(fn) {
  logTo = typeof fn === 'function' ? fn : null
  while (logTo && logHeld.length) { try { logTo(logHeld.shift()) } catch {  } }
}
const SLOW = 'each unlock runs PowerShell once (slower)'

function doorPossible() {
  if (cfg.noDoor) return false
  if (canWait === null) {
    canWait = false
    try {
      if (cfg.noThreads) throw new Error('made-up: no worker threads')
      require('worker_threads')
    } catch { say('no-threads', 'not used: no worker threads in this host; ' + SLOW); return false }
    try {
      if (cfg.noWait) throw new Error('made-up: no Atomics.wait')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 0)
    } catch { say('no-wait', 'not used: Atomics.wait is not allowed on this thread; ' + SLOW); return false }
    canWait = true
  }
  return canWait
}

function helperCommand() {
  if (cfg.helper) return { command: cfg.helper.command, args: cfg.helper.args, cwd: cfg.helper.cwd, env: cfg.helper.env || process.env }
  const tmp = require('os').tmpdir()
  return { command: 'powershell.exe', args: [...PS_ARGS, HELPER], cwd: tmp,
    env: { ...process.env, PSModuleAnalysisCachePath: require('path').join(tmp, 'claude-switcher-ps-module-cache') } }
}

function openDoor() {
  if (cfg.noDoor) return null
  if (door) return door
  if (!available() || !doorPossible() || Date.now() < pausedUntil) return null
  try {
    const { Worker, MessageChannel } = require('worker_threads')
    const { port1, port2 } = new MessageChannel()
    const life = new Int32Array(new SharedArrayBuffer(4))
    const worker = new Worker(cfg.workerSource || WORKER, { eval: true, workerData: { port: port2, life: life.buffer, helper: helperCommand() }, transferList: [port2] })
    worker.unref()
    try { port1.unref() } catch {  }
    const now = Date.now()
    const d = { worker, port: port1, life, made: now, gen: 1, ready: false, since: now, idle: null, stopped: false }
    worker.on('error', () => dropDead(d))
    worker.on('exit', () => dropDead(d))
    door = d
    stats.workers++
    port1.postMessage({ type: 'start', gen: d.gen })
    return d
  } catch {
    failedStart()
    return null
  }
}

function ended(d) {
  if (d.worker.threadId === -1) return true
  const life = Atomics.load(d.life, 0)
  return life === 2 || (life === 0 && Date.now() - d.made > cfg.bootMs)
}

function dropDead(d) {
  if (door !== d) return
  closeDoor()
  holdOff = true
  say('gone', 'not used for now: its worker ended; ' + SLOW + ' until it is started again')
  failedStart()
}

function failedStart() {
  if (++goneInRow >= GONE_LIMIT) {
    pausedUntil = Date.now() + GONE_PAUSE_MS
    goneInRow = 0
    closeDoor()
    say('paused', 'paused for ' + Math.round(GONE_PAUSE_MS / 60000) + ' minutes after ' + GONE_LIMIT + ' failed starts; ' + SLOW + ' meanwhile')
  }
}

function restart(d, how) {
  if (door !== d) return
  d.ready = false
  d.since = Date.now()
  d.gen++
  try { d.port.postMessage({ type: how || 'start', gen: d.gen }) } catch {  }
}

function wakeIfStopped(d) {
  if (d.stopped) { d.stopped = false; restart(d) }
}

function holdOffNow(d, how) {
  holdOff = true
  d.since = Date.now()
  if (how === 'restart') restart(d, 'restart')
  else if (how === 'ping') { try { d.port.postMessage({ type: 'ping' }) } catch {  } }
}

function note(d, m) {
  if (m.type === 'spawned') { stats.started++; return }
  if (m.gen !== d.gen) return
  if (m.type === 'ready') {
    d.ready = true
    goneInRow = 0
    holdOff = false
    if (typeof m.ms === 'number') say('ready', 'ready in ' + m.ms + ' ms; unlocks go through it')
  } else if (m.type === 'gone') {
    d.ready = false
    if (!m.answered) failedStart()
    if (!d.stopped) restart(d)
  }
}

function drain(d, id) {
  const { receiveMessageOnPort } = require('worker_threads')
  let got = null
  for (;;) {
    if (door !== d) return got
    const r = receiveMessageOnPort(d.port)
    if (!r) return got
    const m = r.message
    if (m && m.type) note(d, m)
    else if (m && m.id === id) got = m
  }
}

function idleAfter(d) {
  if (d.idle) clearTimeout(d.idle)
  d.idle = setTimeout(() => {
    if (door !== d) return
    d.stopped = true
    try { drain(d, null) } catch {  }
    if (door !== d) return
    d.ready = false
    try { d.port.postMessage({ type: 'stop' }) } catch {  }
  }, cfg.idleMs)
  if (d.idle.unref) d.idle.unref()
}

function viaHelper(op, buf) {
  if (!Buffer.isBuffer(buf)) throw new Error('DPAPI needs bytes.')
  const d = openDoor()
  if (!d) return null
  drain(d, null)
  if (door !== d) return null
  if (ended(d)) { dropDead(d); return null }
  wakeIfStopped(d)
  idleAfter(d)
  if (holdOff) {
    if (Date.now() - d.since > cfg.startWaitMs) { failedStart(); holdOffNow(d, 'restart') }
    return null
  }
  const wasReady = d.ready
  const waitMs = wasReady ? cfg.waitMs : cfg.startWaitMs - (Date.now() - d.since)
  if (waitMs <= 0) { failedStart(); holdOffNow(d, 'restart'); return null }
  const id = String(nextId++)
  stats.requests++
  const sab = new SharedArrayBuffer(8)
  const flag = new Int32Array(sab)
  d.port.postMessage({ id, op, data: buf.toString('base64'), sab })
  const t0 = Date.now()
  let why = 'timeout'
  for (;;) {
    const left = waitMs - (Date.now() - t0)
    if (left <= 0) break
    if (Atomics.wait(flag, 0, 0, Math.min(cfg.sliceMs, left)) !== 'timed-out') { why = null; break }
    if (ended(d)) { why = 'ended'; break }
    if (wasReady && Atomics.load(flag, 1) === 0) { why = 'untaken'; break }
  }
  const m = drain(d, id)
  if (!m) {
    if (door !== d) return null
    if (why === 'ended' || ended(d)) { dropDead(d); return null }
    stats.timeouts++
    if (why === 'untaken') {
      say('untaken', 'not used for now: its worker did not take a request; ' + SLOW + ' until it answers')
      holdOffNow(d, 'ping')
    } else {
      say('timeout', 'not used for now: no answer within ' + waitMs + ' ms; started again, ' + SLOW + ' until it is ready')
      if (!wasReady) failedStart()
      holdOffNow(d, 'restart')
    }
    return null
  }
  if (m.gone) { holdOffNow(d); return null }
  if (!m.ok) throw new Error('Windows data protection refused it (' + (m.kind || 'error') + ').')
  stats.answered++
  d.ready = true
  return Buffer.from(m.data, 'base64')
}

function warm() {
  try {
    if (available()) ready().then(() => {}, () => {})
  } catch {  }
}

function isReady() { return !available() || !!(door && door.ready && !holdOff) }

function ready() {
  return new Promise((resolve) => {
    let d = null
    try {
      d = available() ? openDoor() : null
      if (d) wakeIfStopped(d)
    } catch { d = null }
    if (!d) return resolve(false)
    const t0 = Date.now()
    const done = (ok) => { if (door === d) idleAfter(d); resolve(ok) }
    const look = () => {
      try { drain(d, null) } catch {  }
      if (door !== d || d.stopped) return resolve(false)
      if (d.ready) return done(true)
      if (Date.now() - t0 > cfg.startWaitMs) return done(false)
      const t = setTimeout(look, 25)
      if (t.unref) t.unref()
    }
    look()
  })
}

function closeDoor() {
  const d = door
  door = null
  if (!d) return
  if (d.idle) clearTimeout(d.idle)
  try { d.port.postMessage({ type: 'stop' }) } catch {  }
  try { d.worker.terminate() } catch {  }
  try { d.port.close() } catch {  }
}
function stop() { closeDoor() }

module.exports = {
  protect, unprotect, available, warm, ready, isReady, stop, setLog,
  _test: {
    stats, cfg, HELPER, WORKER,
    running: () => (door ? { ready: door.ready, stopped: door.stopped, threadId: door.worker.threadId } : null),
    door: () => door,
    paused: () => Date.now() < pausedUntil,
    held: () => holdOff,
    reset: () => {
      closeDoor(); goneInRow = 0; pausedUntil = 0; canWait = null; holdOff = false
      logTo = null; logHeld.length = 0; logSaid.clear()
      for (const k of Object.keys(stats)) stats[k] = 0
      Object.assign(cfg, DEFAULTS)
    },
  },
}
