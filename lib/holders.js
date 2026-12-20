const cp = require('child_process')
const os = require('os')
const path = require('path')

const fsx = require('./fsx')

const EVERY_MS = 60 * 60 * 1000
const TIMEOUT_MS = 60 * 1000
const NAME_WAIT_MS = 2000

const SCRIPT = `
$ErrorActionPreference = 'Stop'
$src = @"
using System; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class SwitcherWhoHolds {
 [StructLayout(LayoutKind.Sequential)] struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct RM_PROCESS_INFO { public RM_UNIQUE_PROCESS Process; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string strAppName; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string strServiceShortName; public int ApplicationType; public uint AppStatus; public uint TSSessionId; [MarshalAs(UnmanagedType.Bool)] public bool bRestartable; }
 [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint h, int f, string k);
 [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
 [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint n, string[] f, uint a, RM_UNIQUE_PROCESS[] p, uint s, string[] sv);
 [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint need, ref uint n, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
 public static List<string> Who(string path) {
  var r = new List<string>(); uint h; int e = RmStartSession(out h, 0, Guid.NewGuid().ToString());
  if (e != 0) throw new Exception("RmStartSession " + e);
  try {
   e = RmRegisterResources(h, 1, new[]{path}, 0, null, 0, null);
   if (e != 0) throw new Exception("RmRegisterResources " + e);
   uint need = 0, n = 0, why = 0;
   e = RmGetList(h, out need, ref n, null, ref why);
   if (e == 234) {
    var info = new RM_PROCESS_INFO[need]; n = need;
    e = RmGetList(h, out need, ref n, info, ref why);
    if (e != 0) throw new Exception("RmGetList " + e);
    for (int i = 0; i < n; i++) r.Add(info[i].Process.dwProcessId + "\\t" + info[i].strAppName);
   } else if (e != 0) throw new Exception("RmGetList " + e);
  } finally { RmEndSession(h); }
  return r;
 }
}
"@
Add-Type -TypeDefinition $src
foreach ($line in [SwitcherWhoHolds]::Who($env:SWITCHER_HOLDERS_FILE)) {
  $parts = $line.Split([char]9, 2)
  $id = [int]$parts[0]
  $name = $parts[1]
  try {
    $p = Get-Process -Id $id -ErrorAction Stop
    if ($p.Path) { $name = [IO.Path]::GetFileName($p.Path) } elseif ($p.ProcessName) { $name = $p.ProcessName + '.exe' }
  } catch { }
  [Console]::Out.WriteLine([string]$id + [char]9 + $name)
}
[Console]::Out.WriteLine('done')
`

const state = { log: null, home: null, last: 0, platform: process.platform, run: null, asking: new Map() }

function available() { return state.platform === 'win32' }

function command() {
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
  }
}

function parse(out) {
  const lines = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines[lines.length - 1] !== 'done') throw new Error('no answer')
  const list = []
  for (const l of lines.slice(0, -1)) {
    const m = /^(\d+)\t(.*)$/.exec(l)
    if (m) list.push({ pid: Number(m[1]), name: m[2].trim() || '?' })
  }
  return list
}

function look(file, done) {
  const cb = typeof done === 'function' ? done : () => {}
  if (!available()) { setImmediate(() => cb(new Error('Windows only'))); return }
  if (state.run) { state.run(file, cb); return }
  const c = command()
  const tmp = os.tmpdir()
  try {
    cp.execFile(c.file, c.args, {
      windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, cwd: tmp,
      env: { ...process.env, SWITCHER_HOLDERS_FILE: path.resolve(file), PSModuleAnalysisCachePath: path.join(tmp, 'claude-switcher-ps-module-cache') },
    }, (err, stdout, stderr) => {
      let list = null
      try { list = parse(stdout) } catch (e) {
        const why = (err && (err.killed ? 'it took too long' : err.message)) || String(stderr || e.message).trim().split(/\r?\n/)[0]
        cb(new Error(fsx.tildeIn(why || 'no answer'))); return
      }
      cb(null, list)
    })
  } catch (e) { setImmediate(() => cb(e)) }
}

function line(file, list, home) {
  const what = fsx.tilde(file, home)
  if (!list || !list.length) return what + ' was held by another program, but none held it any more when Windows was asked who'
  return what + ' was held by: ' + list.map((p) => p.name + ' (' + p.pid + ')').join(', ')
}

function logAnswer(file, err, list) {
  if (!state.log) return
  try { state.log(err ? 'who held ' + fsx.tilde(file, state.home) + ' could not be found out (' + err.message + ')' : line(file, list, state.home)) } catch {  }
}

function ask(file, cb) {
  const key = path.resolve(file)
  const waiting = state.asking.get(key)
  if (waiting) { waiting.push(cb); return }
  const list = [cb]
  state.asking.set(key, list)
  look(file, (err, found) => {
    state.asking.delete(key)
    logAnswer(file, err, found)
    for (const f of list) { try { f(err, found) } catch {  } }
  })
}

function heldNow(file) {
  if (!available() || !state.log) return false
  const now = Date.now()
  if (state.last && now - state.last >= 0 && now - state.last < EVERY_MS) return false
  state.last = now
  ask(file, () => {})
  return true
}

function names(list) {
  const l = (list || []).slice(0, 3).map((p) => p.name + ' (' + p.pid + ')')
  if (!l.length) return null
  return l.length === 1 ? l[0] : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] + ((list || []).length > 3 ? ' and others' : '')
}

function nameNow(file, opts) {
  const o = opts || {}
  const ms = Number.isFinite(o.ms) ? o.ms : NAME_WAIT_MS
  if (!available() || !file) return Promise.resolve(null)
  state.last = Date.now()
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null) } }, ms)
    ask(file, (err, list) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(err ? null : names(list))
    })
  })
}

function useLook(run, platform) {
  state.run = typeof run === 'function' ? run : null
  state.platform = platform || process.platform
  state.last = 0
}

function start(opts) {
  const o = opts || {}
  state.log = typeof o.log === 'function' ? o.log : null
  state.home = o.home || null
  state.run = typeof o.run === 'function' ? o.run : null
  state.platform = o.platform || process.platform
  state.last = 0
  fsx.onHeld(heldNow)
}

function stop() {
  fsx.onHeld(null)
  state.log = null
  state.run = null
}

module.exports = { start, stop, look, line, parse, heldNow, nameNow, names, useLook, EVERY_MS, NAME_WAIT_MS }
