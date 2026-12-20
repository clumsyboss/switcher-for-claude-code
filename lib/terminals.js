'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const POCKETS = path.join('pinning', '.pockets')
const ID_MIN = 4294967296
const ID_MAX = 9999999999
const issued = new Set()

function newPocketId(root) {
  for (;;) {
    const id = String(crypto.randomInt(ID_MIN, ID_MAX + 1))
    if (issued.has(id)) continue
    if (root) {
      const p = path.join(pocketsDir(root), id)
      try { fs.lstatSync(p); continue } catch {  }
      try { fs.lstatSync(p + '.json'); continue } catch {  }
    }
    issued.add(id)
    return id
  }
}

function validPocketId(id) { return typeof id === 'string' && /^\d{6,20}$/.test(id) }

function pocketsDir(root) { return path.join(root, POCKETS) }

function pocketPath(root, id) { return validPocketId(id) ? path.join(pocketsDir(root), id) : null }

function newChatId() { return crypto.randomUUID() }

function removePocket(root, id, opts) {
  const dir = pocketPath(root, id)
  if (!dir) return false
  const base = path.resolve(pocketsDir(root))
  let removed = false
  const o = opts || {}
  const credstore = require('./credstore')
  if (credstore.usesKeychain({ platform: o.platform })) {
    try { if (credstore.remove(dir, { platform: o.platform, env: {}, home: o.home })) removed = true } catch {  }
  }
  for (const target of [dir, dir + '.json']) {
    const t = path.resolve(target)
    if (path.dirname(t) !== base) continue
    let st = null
    try { st = fs.lstatSync(t) } catch { continue }
    try {
      if (st.isDirectory() && !st.isSymbolicLink()) fs.rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      else fs.rmSync(t, { force: true })
      removed = true
    } catch {  }
  }
  return removed
}

function pocketNote({ name, pid, sessionId, cwd, root, pocketId, now }) {
  return { v: 1, name, pid, sessionId, cwd: cwd || null, startedAt: now || Date.now(), terminal: true, pocket: pocketPath(root, pocketId), pocketId }
}

function shimDir(root) { return path.join(root, 'bin', 'term') }

function shimName(platform) { return (platform || process.platform) === 'win32' ? 'claude.cmd' : 'claude' }

function shWord(p) { return "'" + String(p).replace(/'/g, "'\\''") + "'" }

function samePlace(a, b) {
  const n = (x) => { let r = path.resolve(String(x)); try { r = fs.realpathSync.native(r) } catch {  } return r.replace(/[\\/]+$/, '') }
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b)
}

const WRAPPER_ENV = 'CLAUDESWITCHER_WRAPPER'
const CLAUDE_ENV = 'CLAUDESWITCHER_CLAUDE'

function shimText(o) {
  const win = (o.platform || process.platform) === 'win32'
  if (win) {
    const found = (ext) => '  if exist "%%~D\\claude.' + ext + '" ( set "CLAUDESWITCHER_NEXT=%%~D\\claude.' + ext + '" & goto next )'
    return ['@echo off', 'rem Switcher for Claude Code: claude typed in a VS Code terminal runs through the Switcher\'s wrapper,',
      'rem so it gets a login folder of its own (a pocket) and can move between your accounts. The paths come from the',
      'rem terminal\'s environment (cmd reads this file in the console\'s code page, but expands variables whole).',
      'setlocal DisableDelayedExpansion',
      'if not defined ' + WRAPPER_ENV + ' goto plain', 'if not defined ' + CLAUDE_ENV + ' goto plain',
      'if not exist "%' + WRAPPER_ENV + '%" goto plain', 'if not exist "%' + CLAUDE_ENV + '%" goto plain',
      '"%' + WRAPPER_ENV + '%" "%' + CLAUDE_ENV + '%" %*', 'exit /b %ERRORLEVEL%',
      ':plain',
      'rem Not set here (a terminal opened before), or gone: the next claude on PATH, never this file again.',
      'for %%D in ("%PATH:;=" "%") do if not "%%~D"=="" if /i not "%%~fD\\"=="%~dp0" if /i not "%%~fD"=="%~dp0" (',
      found('exe'), found('bat'), found('cmd'), ')',
      'echo claude: not found 1>&2', 'exit /b 9009',
      ':next', 'endlocal & "%CLAUDESWITCHER_NEXT%" %*', ''].join('\r\n')
  }
  return ['#!/bin/sh', '# Switcher for Claude Code: claude typed in a VS Code terminal runs through the Switcher\'s wrapper,',
    '# so it gets a login folder of its own (a pocket) and can move between your accounts.',
    'w=' + shWord(o.wrapper), 'c=' + shWord(o.claudeBin),
    '# Either gone (Claude Code moved, the Switcher removed): the next claude on PATH, as without the Switcher.',
    'if [ ! -x "$w" ] || [ ! -x "$c" ]; then',
    '  d=' + shWord(o.dir),
    '  PATH=$(printf \'%s\\n\' "$PATH" | tr \':\' \'\\n\' | grep -vxF "$d" | paste -sd: -)',
    '  export PATH', '  exec claude "$@"', 'fi',
    'CLAUDESWITCHER_PINS=' + shWord(o.pinsFile), 'export CLAUDESWITCHER_PINS',
    'exec "$w" "$c" "$@"', ''].join('\n')
}

function writeShim(o) {
  if (!o || !o.root || !o.wrapper || !o.claudeBin || !o.pinsFile) return null
  const win = (o.platform || process.platform) === 'win32'
  const claudeBin = win ? windowsRunnable(o.claudeBin) : o.claudeBin
  if (!claudeBin) return null
  const dir = shimDir(o.root)
  const bad = (p) => /["\r\n\0]/.test(String(p))
  if ([o.wrapper, claudeBin, o.pinsFile, dir].some(bad)) return null
  if (samePlace(path.dirname(claudeBin), dir) || samePlace(claudeBin, o.wrapper)) return null
  const file = path.join(dir, shimName(o.platform))
  const text = shimText({ ...o, claudeBin, dir })
  if (win && /[^\x09\x0a\x0d\x20-\x7e]/.test(text)) return null
  let same = false
  try { same = fs.readFileSync(file, 'utf8') === text } catch {  }
  if (!same) {
    fs.mkdirSync(dir, { recursive: true })
    require('./fsx').writeFileAtomic(file, text)
  }
  if (!win) { try { fs.chmodSync(file, 0o755) } catch {  } }
  return { dir, file, written: !same, claudeBin, env: win ? { [WRAPPER_ENV]: o.wrapper, [CLAUDE_ENV]: claudeBin } : {} }
}

function windowsRunnable(bin) {
  if (/\.(exe|cmd|bat)$/i.test(String(bin))) return bin
  for (const n of ['claude.cmd', 'claude.exe']) {
    const p = path.join(path.dirname(String(bin)), n)
    try { if (fs.statSync(p).isFile()) return p } catch {  }
  }
  return null
}

function removeShim(root, platform) {
  try { fs.rmSync(path.join(shimDir(root), shimName(platform)), { force: true }) } catch {  }
}

const pad2 = (n) => String(n).padStart(2, '0')

function clock(date) { const d = date instanceof Date ? date : new Date(date); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) }

function folderName(folder) {
  if (typeof folder !== 'string' || !folder) return ''
  return path.basename(folder.replace(/[\\/]+$/, '')) || ''
}

function terminalName(label, folder) {
  const f = folderName(folder)
  return 'Claude · ' + label + (f ? ' · ' + f : '')
}

function pendingTitle(folder, date) {
  const f = folderName(folder)
  return 'Terminal · ' + (f ? f + ' · ' : '') + clock(date || new Date())
}

function runText(ms) {
  const min = Math.floor(Math.max(0, Number(ms) || 0) / 60000)
  if (min < 1) return 'less than a minute'
  if (min < 60) return min + ' min'
  return Math.floor(min / 60) + ' h' + (min % 60 ? ' ' + (min % 60) + ' min' : '')
}

function chatLine(o) {
  const head = 'terminal chat "' + (o.title || 'Untitled chat') + '": '
  if (o.event === 'opened') return head + 'opened as ' + o.label + (folderName(o.folder) ? ' in ' + folderName(o.folder) : '')
  if (o.event === 'moved') return head + 'moved to ' + o.label + ' at ' + clock(o.at || new Date()) + (o.why ? ' (' + o.why + ')' : '')
  return head + 'closed' + (Number.isFinite(o.ranMs) ? ' (ran ' + runText(o.ranMs) + ')' : '')
}

function pathOptions(version, platform) {
  if (platform === 'win32') return undefined
  const m = /^(\d+)\.(\d+)/.exec(String(version || ''))
  if (!m || Number(m[1]) < 1 || (Number(m[1]) === 1 && Number(m[2]) < 86)) return undefined
  return { applyAtProcessCreation: true, applyAtShellIntegration: true }
}

module.exports = { pathOptions, clock, folderName, terminalName, pendingTitle, runText, chatLine, ID_MIN, ID_MAX, newPocketId, validPocketId, pocketsDir, pocketPath, newChatId, removePocket, pocketNote, shimDir, writeShim, removeShim, WRAPPER_ENV, CLAUDE_ENV, _test: { shimText, windowsRunnable } }
