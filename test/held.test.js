require('./fake-security')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const fsx = require('../lib/fsx.js')

if (process.argv[2] === 'crash-child') {
  const [file, nextFile, copyDir] = process.argv.slice(3)
  Object.assign(fsx._io || {}, {
    platform: 'win32', renameRetryMs: 0,
    rename: (from, to) => { if (to === file) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return fs.renameSync(from, to) },
    write: (fd, buf, off, len, pos) => { const n = fs.writeSync(fd, buf, off, len, pos); process.kill(process.pid, 'SIGKILL'); return n },
  })
  fsx.writeFileAtomic(file, fs.readFileSync(nextFile, 'utf8'), { inPlace: true, copyDir })
  process.exit(3)
}
const profiles = require('../lib/profiles.js')
const credstore = require('../lib/credstore.js')
const store = require('../lib/store.js')
const switchLib = require('../lib/switch.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-held-'))
const win = process.platform === 'win32'

const io = fsx._io || null
function seam(patch) {
  if (!io) return () => {}
  const saved = Object.assign({}, io)
  Object.assign(io, { platform: 'win32' }, patch)
  return () => Object.assign(io, saved)
}
const eperm = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
const refuseRenameOnto = (...files) => (from, to) => { if (files.includes(to)) throw eperm(); return fs.renameSync(from, to) }
function failPartWay(file, times) {
  let left = times
  return (fd, buf, off, len, pos, target) => {
    if (target === file && left > 0) {
      left--
      fs.writeSync(fd, buf, off, Math.min(len, 7), pos)
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    }
    return fs.writeSync(fd, buf, off, len, pos)
  }
}

const endOf = (token) => 2e12 + (token.charCodeAt(6) || 0) * 86400000
let homes = 0

function setup() {
  const base = path.join(TMP, 'h' + (++homes))
  const HOME = path.join(base, 'home')
  const ROOT = path.join(base, 'switcher')
  const OPTS = { home: HOME }
  const P = profiles.paths(OPTS)
  fs.mkdirSync(ROOT, { recursive: true })
  const signIn = (email, token) => {
    fs.mkdirSync(P.claudeDir, { recursive: true })
    credstore.write(null, { claudeAiOauth: { accessToken: token, refreshToken: token + '-r', expiresAt: 123, refreshTokenExpiresAt: endOf(token) } }, OPTS)
    fs.writeFileSync(P.claudeJson, JSON.stringify({
      oauthAccount: { emailAddress: email, organizationName: 'Org', accountUuid: 'uuid-' + email },
      projects: { 'c:/work/repo': { history: ['chat-1'] } },
      pad: 'x'.repeat(200000),
    }, null, 2))
  }
  signIn('a@example.com', 'TOKEN-A')
  profiles.capture(ROOT, 'acctA', OPTS)
  signIn('b@example.com', 'TOKEN-B')
  profiles.capture(ROOT, 'acctB', OPTS)
  fs.writeFileSync(path.join(P.claudeDir, 'settings.json'), JSON.stringify({ theme: 'dark', env: { KEEP: '1' } }, null, 2) + '\n')
  const settings = path.join(P.claudeDir, 'settings.json')
  const liveToken = () => { try { return credstore.read(null, OPTS).claudeAiOauth.accessToken } catch { return null } }
  const whole = () => { try { return JSON.parse(fs.readFileSync(P.claudeJson, 'utf8')) } catch { return null } }
  return { HOME, ROOT, OPTS, P, settings, liveToken, whole }
}

async function switchToA(h, extra) {
  const heard = []
  const told = []
  let res = null
  let err = null
  try {
    res = await switchLib.switchAccount(h.ROOT, 'acctA', Object.assign({ log: (t) => heard.push(t), onHeld: (x) => told.push(x), heldRetryMs: 50 }, h.OPTS, extra))
  } catch (e) { err = e }
  return { res, err, heard, told }
}

function saidInPlace(s, what, h, base) {
  const head = what + ' was held by another program: written in place; what it held before is kept in '
  const line = s.heard.find((t) => t.startsWith(head))
  if (!line) return false
  const copy = line.slice(head.length)
  const dir = path.join(h.ROOT, 'backups')
  return path.dirname(copy) === dir && path.basename(copy).startsWith((base || 'claude.json') + '.before-in-place-') &&
    (() => { try { JSON.parse(fs.readFileSync(copy, 'utf8')); return true } catch { return false } })()
}

const tempsIn = (dir) => { try { return fs.readdirSync(dir).filter((n) => fsx.TEMP_RE.test(n)) } catch { return [] } }

const HOLDER = path.join(TMP, 'holder.ps1')
fs.writeFileSync(HOLDER, [
  'param([string]$Path, [string]$Share)',
  '$fs = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]$Share)',
  "[Console]::Out.WriteLine('ready')",
  '[Console]::Out.Flush()',
  '$null = [Console]::In.ReadLine()',
  '$fs.Close()',
].join('\r\n'))
const holders = new Set()
process.on('exit', () => { for (const p of holders) { try { p.kill() } catch {  } } })

function hold(file, share) {
  return new Promise((resolve, reject) => {
    const p = cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HOLDER, file, share],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    holders.add(p)
    let out = ''
    let err = ''
    const timer = setTimeout(() => { try { p.kill() } catch {  } reject(new Error('the holder did not start: ' + err)) }, 30000)
    p.stdout.on('data', (d) => {
      out += d
      if (!/ready/.test(out)) return
      clearTimeout(timer)
      resolve({
        pid: p.pid,
        release: () => new Promise((done) => {
          if (p.exitCode !== null) { holders.delete(p); done(); return }
          const kill = setTimeout(() => { try { p.kill() } catch {  } }, 5000)
          p.on('exit', () => { clearTimeout(kill); holders.delete(p); done() })
          p.stdin.end()
        }),
      })
    })
    p.stderr.on('data', (d) => { err += d })
    p.on('exit', (c) => { clearTimeout(timer); holders.delete(p); reject(new Error('the holder exited (' + c + '): ' + err)) })
  })
}

async function main() {
  console.log('made-up files in', TMP)

  console.log('fsx.writeFileAtomic, the rename refused')
  {
    const file = path.join(TMP, 'cfg.json')
    fs.writeFileSync(file, JSON.stringify({ v: 1, pad: 'x'.repeat(5000) }))
    let undo = seam({ rename: refuseRenameOnto(file), renameRetryMs: 50 })
    let r = null
    try { r = fsx.writeFileAtomic(file, '{"v":2}', { inPlace: true }) } catch (e) { r = e }
    check('a shorter content goes in place, and it says so', r && r.inPlace === true && fs.readFileSync(file, 'utf8') === '{"v":2}', String(r && (r.message || JSON.stringify(r))))
    const longer = JSON.stringify({ v: 3, pad: 'y'.repeat(300000) })
    try { r = fsx.writeFileAtomic(file, longer, { inPlace: true }) } catch (e) { r = e }
    check('a longer one too, whole', r && r.inPlace === true && fs.readFileSync(file, 'utf8') === longer)
    check('no temp file is left behind', tempsIn(TMP).length === 0, tempsIn(TMP).join(','))
    let code = null
    try { fsx.writeFileAtomic(file, '{"v":4}') } catch (e) { code = e.code }
    check('without inPlace it fails as before, the file unchanged', code === 'EPERM' && fs.readFileSync(file, 'utf8') === longer, String(code))
    if (io) io.platform = 'darwin'
    code = null
    try { fsx.writeFileAtomic(file, '{"v":4}', { inPlace: true }) } catch (e) { code = e.code }
    check('nor in place outside Windows (a refused rename is the folder\'s permissions there)', code === 'EPERM' && fs.readFileSync(file, 'utf8') === longer, String(code))
    if (io) io.platform = 'win32'
    const { stamp } = fsx.readJsonForWrite(file)
    const later = new Date(Date.now() + 5000)
    fs.writeFileSync(file, '{"theirs":true}')
    fs.utimesSync(file, later, later)
    try { fsx.writeFileAtomic(file, '{"v":5}', { inPlace: true, expect: stamp }) } catch (e) { code = e.code }
    check('a write made by someone else since the read is still detected', code === 'ECONCURRENTWRITE' && fs.readFileSync(file, 'utf8') === '{"theirs":true}', String(code))
    undo()

    const before = JSON.stringify({ v: 6, keep: 'all of this', pad: 'z'.repeat(9000) })
    fs.writeFileSync(file, before)
    undo = seam({ rename: refuseRenameOnto(file), renameRetryMs: 50, write: failPartWay(file, 1) })
    let e1 = null
    try { fsx.writeFileAtomic(file, JSON.stringify({ v: 7 }), { inPlace: true }) } catch (e) { e1 = e }
    check('an in-place write that fails part way: EHELD, and what was there is put back',
      e1 && e1.code === 'EHELD' && e1.putBack === true && fs.readFileSync(file, 'utf8') === before, String(e1 && e1.code))
    undo()
    undo = seam({ rename: refuseRenameOnto(file), renameRetryMs: 50, write: failPartWay(file, Infinity) })
    e1 = null
    try { fsx.writeFileAtomic(file, JSON.stringify({ v: 8 }), { inPlace: true }) } catch (e) { e1 = e }
    check('and when even that fails, it says so', e1 && e1.code === 'EHELD' && e1.putBack === false && /put back/.test(e1.message), String(e1 && e1.message))
    undo()
    check('then the temp file is left, the new content whole in it (the file may be damaged)', e1 && e1.temp && tempsIn(TMP).length === 1 &&
      fs.readFileSync(e1.temp, 'utf8') === JSON.stringify({ v: 8 }), tempsIn(TMP).join(','))
    if (e1 && e1.temp) fs.rmSync(e1.temp, { force: true })
  }

  console.log('a switch, the renames refused')
  {
    let h = setup()
    let undo = seam({ rename: refuseRenameOnto(h.P.claudeJson), renameRetryMs: 50 })
    let s = await switchToA(h)
    undo()
    let j = h.whole()
    check('~/.claude.json refused: the switch goes through', s.res && s.res.switched === true && h.liveToken() === 'TOKEN-A', String(s.err && s.err.message))
    check('the file is whole, with the new account and the history', j && j.oauthAccount.emailAddress === 'a@example.com' &&
      j.projects['c:/work/repo'].history[0] === 'chat-1' && j.pad.length === 200000)
    check('the log says it was written in place, and names the safety copy', saidInPlace(s, 'switch to "acctA": ~/.claude.json', h), s.heard.join(' | '))
    check('no temp file is left in the home folder', tempsIn(h.HOME).length === 0, tempsIn(h.HOME).join(','))

    h = setup()
    const before = fs.readFileSync(h.P.claudeJson)
    let attempts = 0
    undo = seam({
      rename: refuseRenameOnto(h.P.claudeJson), renameRetryMs: 50,
      write: (fd, buf, off, len, pos, target) => {
        if (target === h.P.claudeJson && off === 0 && !buf.equals(before)) {
          attempts++
          fs.writeSync(fd, buf, 0, 7, pos)
          throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
        }
        return fs.writeSync(fd, buf, off, len, pos)
      },
    })
    s = await switchToA(h)
    undo()
    check('the in-place write fails part way, each time: the switch fails (HELD) after one more try on its own',
      s.err && s.err.code === 'HELD' && attempts === 2 && s.told.length === 1 && s.told[0].file === '~/.claude.json', String(s.err && s.err.code) + ' after ' + attempts)
    check('the old login is kept', h.liveToken() === 'TOKEN-B' && profiles.activeProfile(h.ROOT, h.OPTS) === 'acctB', String(h.liveToken()))
    check('~/.claude.json is exactly as it was', fs.readFileSync(h.P.claudeJson).equals(before))
    check('the message says what to do, without a reload', s.err && /holding ~\/\.claude\.json/.test(s.err.message) &&
      /previous login is still in place/.test(s.err.message) && /no need to reload/.test(s.err.message), String(s.err && s.err.message))
    check('the log says it tried again', s.heard.some((t) => /~\/\.claude\.json is held by another program .*trying again/.test(t)), s.heard.join(' | '))

    h = setup()
    attempts = 0
    undo = seam({
      rename: refuseRenameOnto(h.P.claudeJson), renameRetryMs: 50,
      write: (fd, buf, off, len, pos, target) => {
        if (target === h.P.claudeJson && attempts++ === 0) { fs.writeSync(fd, buf, 0, 7, pos); throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) }
        return fs.writeSync(fd, buf, off, len, pos)
      },
    })
    s = await switchToA(h)
    undo()
    check('held once, free the next time: the one more try switches', s.res && s.res.switched === true && h.liveToken() === 'TOKEN-A' &&
      s.told.length === 1 && h.whole() && h.whole().oauthAccount.emailAddress === 'a@example.com', String(s.err && s.err.message))

    if (!credstore.usesKeychain()) {
      h = setup()
      const credFile = credstore.filePath(null, h.OPTS)
      undo = seam({ rename: refuseRenameOnto(credFile), renameRetryMs: 50 })
      s = await switchToA(h)
      undo()
      check('the live login\'s file refused: the switch goes through, the login whole', s.res && s.res.switched === true && h.liveToken() === 'TOKEN-A' &&
        s.heard.includes('switch to "acctA": ~/.claude/.credentials.json was held by another program: written in place'), s.heard.join(' | '))
    }

    h = setup()
    store.setRemote(h.ROOT, 'acctA', 'off')
    undo = seam({ rename: refuseRenameOnto(h.settings), renameRetryMs: 50 })
    s = await switchToA(h)
    undo()
    const set = JSON.parse(fs.readFileSync(h.settings, 'utf8'))
    check('settings.json refused: Remote Control is still turned off, every other setting kept', s.res && s.res.switched &&
      set.disableRemoteControl === true && set.theme === 'dark' && set.env.KEEP === '1' &&
      saidInPlace(s, '~/.claude/settings.json', h, 'settings.json'), s.heard.join(' | '))
  }

  if (!win) {
    console.log('real holders: Windows only (elsewhere a rename over an open file always works)')
  } else {
    console.log('real holders (a PowerShell child that holds the file open)')
    const file = path.join(TMP, 'held.json')
    fs.writeFileSync(file, '{"v":1}')
    let k = await hold(file, 'ReadWrite, Delete')
    let code = null
    const tmp = file + '.x'
    fs.writeFileSync(tmp, '{"v":2}')
    try { fs.renameSync(tmp, file) } catch (e) { code = e.code }
    fs.rmSync(tmp, { force: true })
    check('a holder that shares delete still refuses a rename over the file', code === 'EPERM', String(code))
    const undo = seam({ renameRetryMs: 300 })
    let r = null
    try { r = fsx.writeFileAtomic(file, '{"v":3}', { inPlace: true }) } catch (e) { r = e }
    check('fsx.writeFileAtomic writes it in place', r && r.inPlace === true && fs.readFileSync(file, 'utf8') === '{"v":3}', String(r && (r.message || JSON.stringify(r))))
    undo()
    await k.release()

    let h = setup()
    k = await hold(h.P.claudeJson, 'ReadWrite')
    let s = await switchToA(h)
    await k.release()
    let j = h.whole()
    check('~/.claude.json held (no share-delete) during the switch: it still succeeds', s.res && s.res.switched === true && h.liveToken() === 'TOKEN-A' &&
      profiles.activeProfile(h.ROOT, h.OPTS) === 'acctA', String(s.err && s.err.message))
    check('the file is whole afterwards', j && j.oauthAccount.emailAddress === 'a@example.com' && j.projects['c:/work/repo'].history[0] === 'chat-1' && j.pad.length === 200000)
    check('the log says it was written in place, and names the safety copy', saidInPlace(s, 'switch to "acctA": ~/.claude.json', h), s.heard.join(' | '))
    check('no temp file is left in the home folder', tempsIn(h.HOME).length === 0, tempsIn(h.HOME).join(','))

    h = setup()
    let before = fs.readFileSync(h.P.claudeJson)
    let undo2 = seam({ renameRetryMs: 300 })
    k = await hold(h.P.claudeJson, 'Read')
    s = await switchToA(h)
    await k.release()
    undo2()
    check('held by a program that shares only reading: nothing can write it, so the switch fails (HELD) after one more try',
      s.err && s.err.code === 'HELD' && s.told.length === 1, String(s.err && (s.err.code + ' ' + s.err.message)))
    check('the old login is kept, ~/.claude.json exactly as it was', h.liveToken() === 'TOKEN-B' && fs.readFileSync(h.P.claudeJson).equals(before))

    h = setup()
    before = fs.readFileSync(h.P.claudeJson)
    undo2 = seam({
      renameRetryMs: 300,
      write: (fd, buf, off, len, pos, target) => {
        if (target === h.P.claudeJson && off === 0 && !buf.equals(before)) { fs.writeSync(fd, buf, 0, 7, pos); throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) }
        return fs.writeSync(fd, buf, off, len, pos)
      },
    })
    k = await hold(h.P.claudeJson, 'ReadWrite')
    s = await switchToA(h)
    await k.release()
    undo2()
    check('held, and the in-place write made to fail part way: the switch fails (HELD)', s.err && s.err.code === 'HELD', String(s.err && (s.err.code + ' ' + s.err.message)))
    check('the old login is kept', h.liveToken() === 'TOKEN-B' && profiles.activeProfile(h.ROOT, h.OPTS) === 'acctB', String(h.liveToken()))
    check('~/.claude.json is whole, exactly as it was', fs.readFileSync(h.P.claudeJson).equals(before) && !!h.whole())

    if (!credstore.usesKeychain()) {
      h = setup()
      const credFile = credstore.filePath(null, h.OPTS)
      const credBefore = fs.readFileSync(credFile)
      undo2 = seam({ renameRetryMs: 300 })
      if (fsx.forgetHeld) fsx.forgetHeld()
      k = await hold(credFile, 'Read')
      const t0 = Date.now()
      s = await switchToA(h)
      const took = Date.now() - t0
      await k.release()
      undo2()
      check('the live login\'s file held by a program that shares only reading: HELD, "Your previous login is still in place", no second wait for a put back',
        s.err && s.err.code === 'HELD' && /previous login is still in place/.test(s.err.message) && !/could not be put back/.test(s.err.message) && took < 2500,
        String(s.err && s.err.message) + ' after ' + took + ' ms')
      check('and the login file is byte for byte as it was', fs.readFileSync(credFile).equals(credBefore) && h.liveToken() === 'TOKEN-B')
      if (fsx.forgetHeld) fsx.forgetHeld()
    }

    h = setup()
    undo2 = seam({ renameRetryMs: 300 })
    k = await hold(credstore.filePath(null, h.OPTS), 'ReadWrite')
    s = await switchToA(h)
    await k.release()
    undo2()
    check('the live login\'s file held: the switch succeeds, the new login whole', s.res && s.res.switched === true && h.liveToken() === 'TOKEN-A' &&
      s.heard.includes('switch to "acctA": ~/.claude/.credentials.json was held by another program: written in place'), String(s.err && s.err.message) + ' ' + s.heard.join(' | '))

    h = setup()
    store.setRemote(h.ROOT, 'acctA', 'off')
    undo2 = seam({ renameRetryMs: 300 })
    k = await hold(h.settings, 'ReadWrite')
    s = await switchToA(h)
    await k.release()
    undo2()
    let set = null
    try { set = JSON.parse(fs.readFileSync(h.settings, 'utf8')) } catch { set = null }
    check('settings.json held: Remote Control is still turned off, the rest kept', s.res && s.res.switched && set && set.disableRemoteControl === true &&
      set.theme === 'dark' && saidInPlace(s, '~/.claude/settings.json', h, 'settings.json'), s.heard.join(' | '))
  }

  await moreChecks()

  fs.rmSync(TMP, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  if (failed) process.exit(1)
}

const parses = (f) => { try { JSON.parse(fs.readFileSync(f, 'utf8')); return true } catch { return false } }
const copiesIn = (dir, base) => { try { return fs.readdirSync(dir).filter((n) => n.startsWith(base + '.before-in-place-')).sort() } catch { return [] } }

async function moreChecks() {
  console.log('a crash between the write in place and the cut (finding 1)')
  {
    const dir = path.join(TMP, 'crash')
    const copyDir = path.join(dir, 'backups')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, '.claude.json')
    const old = JSON.stringify({ oauthAccount: { emailAddress: 'old@example.com' }, projects: { 'c:/work': { history: ['h'.repeat(5000)] } }, mcpServers: { s: { env: { KEY: 'made-up' } } } }, null, 2)
    const next = JSON.stringify({ oauthAccount: { emailAddress: 'new@example.com' }, projects: {} }, null, 2)
    fs.writeFileSync(file, old)
    fs.writeFileSync(path.join(dir, 'next.txt'), next)
    const r = cp.spawnSync(process.execPath, [__filename, 'crash-child', file, path.join(dir, 'next.txt'), copyDir], { encoding: 'utf8' })
    const now = fs.readFileSync(file, 'utf8')
    check('killed after the write: the file still parses as JSON, and is the new content (padded with spaces)',
      r.status !== 0 && r.status !== 3 && parses(file) && now.trimEnd() === next && now.length === old.length, 'exit ' + r.status + ' ' + (r.stderr || '').slice(0, 200))
    const copies = copiesIn(copyDir, 'claude.json')
    check('the old content is whole on disk: the safety copy, made before the first byte', copies.length === 1 &&
      fs.readFileSync(path.join(copyDir, copies[0]), 'utf8') === old, copies.join(','))
  }

  console.log('the safety copy (finding 1)')
  {
    const dir = path.join(TMP, 'copies')
    const copyDir = path.join(dir, 'backups')
    fs.mkdirSync(copyDir, { recursive: true })
    const file = path.join(dir, '.claude.json')
    const other = path.join(copyDir, 'claude.json.before-approve-moves-1')
    fs.writeFileSync(other, '{}')
    fs.writeFileSync(file, '{"n":0}')
    let seenAtFirstByte = null
    const undo = seam({
      rename: refuseRenameOnto(file), renameRetryMs: 0,
      write: (fd, buf, off, len, pos, target) => {
        if (target === file && seenAtFirstByte === null) seenAtFirstByte = copiesIn(copyDir, 'claude.json').map((n) => fs.readFileSync(path.join(copyDir, n), 'utf8'))
        return fs.writeSync(fd, buf, off, len, pos)
      },
    })
    let r = null
    try { r = fsx.writeFileAtomic(file, '{"n":1}', { inPlace: true, copyDir }) } catch (e) { r = e }
    check('made before the first byte is written in place, holding what the file held', Array.isArray(seenAtFirstByte) &&
      seenAtFirstByte.length === 1 && seenAtFirstByte[0] === '{"n":0}', JSON.stringify(seenAtFirstByte))
    check('named claude.json.before-in-place-<ms> in the folder given, and returned', r && r.inPlace === true && typeof r.copy === 'string' &&
      path.dirname(r.copy) === copyDir && /^claude\.json\.before-in-place-\d+$/.test(path.basename(r.copy)), String(r && (r.message || r.copy)))
    if (!win) check('private (0600)', r && r.copy && (fs.statSync(r.copy).mode & 0o777) === 0o600)
    for (let i = 2; i <= 8; i++) { try { fsx.writeFileAtomic(file, '{"n":' + i + '}', { inPlace: true, copyDir }) } catch {  } }
    const left = copiesIn(copyDir, 'claude.json')
    check('the newest 5 are kept', left.length === 5 && fs.readFileSync(path.join(copyDir, left[left.length - 1]), 'utf8') === '{"n":7}' &&
      fs.readFileSync(file, 'utf8') === '{"n":8}', left.join(','))
    check('other copies in the folder are left alone', fs.existsSync(other))
    const settings = path.join(dir, 'settings.json')
    fs.writeFileSync(settings, '{"s":1}')
    Object.assign(io || {}, { rename: refuseRenameOnto(file, settings) })
    try { r = fsx.writeFileAtomic(settings, '{"s":2}', { inPlace: true, copyDir }) } catch (e) { r = e }
    check('settings.json gets settings.json.before-in-place-<ms>, and the others stay', r && r.copy && /^settings\.json\.before-in-place-\d+$/.test(path.basename(r.copy)) &&
      copiesIn(copyDir, 'claude.json').length === 5)
    const login = path.join(dir, '.credentials.json')
    fs.writeFileSync(login, '{"l":1}')
    Object.assign(io || {}, { rename: refuseRenameOnto(file, settings, login) })
    try { r = fsx.writeFileAtomic(login, '{"l":2}', { inPlace: true, mode: 0o600, forceMode: true }) } catch (e) { r = e }
    check('no copy without a folder given (the login file: its logins are sealed in the data folder already)', r && r.inPlace === true && r.copy === null &&
      !fs.readdirSync(copyDir).some((n) => n.startsWith('credentials')), String(r && r.message))
    undo()
  }

  console.log('the stamp checked again by the in-place write (finding 7)')
  {
    const file = path.join(TMP, 'stamp.json')
    fs.writeFileSync(file, '{"v":1}')
    const { stamp } = fsx.readJsonForWrite(file)
    let landed = false
    const undo = seam({
      renameRetryMs: 0,
      rename: (from, to) => {
        if (to !== file) return fs.renameSync(from, to)
        if (!landed) { landed = true; fs.writeFileSync(file, '{"theirs":1}'); const t = new Date(Date.now() + 5000); fs.utimesSync(file, t, t) }
        throw eperm()
      },
    })
    let e1 = null
    try { fsx.writeFileAtomic(file, '{"v":2}', { inPlace: true, expect: stamp }) } catch (e) { e1 = e }
    undo()
    check('a write landing during the retries is found by the in-place write itself: ECONCURRENTWRITE, theirs kept',
      landed && e1 && e1.code === 'ECONCURRENTWRITE' && e1.inPlace === true && fs.readFileSync(file, 'utf8') === '{"theirs":1}', String(e1 && e1.code))
  }

  console.log('what the read back finds (finding 4)')
  {
    const file = path.join(TMP, '.credentials.json')
    const login = (rt) => JSON.stringify({ claudeAiOauth: { accessToken: 'A-access', refreshToken: rt, expiresAt: 1 } })
    fs.writeFileSync(file, login('A-refresh-OLD'))
    let once = true
    let undo = seam({
      rename: refuseRenameOnto(file), renameRetryMs: 0,
      write: (fd, buf, off, len, pos) => {
        const n = fs.writeSync(fd, buf, off, len, pos)
        if (once) { once = false; fs.writeFileSync(file, login('A-refresh-ROTATED')) }
        return n
      },
    })
    let e1 = null
    try { fsx.writeFileAtomic(file, JSON.stringify({ claudeAiOauth: { accessToken: 'B' } }), { inPlace: true, mode: 0o600, forceMode: true }) } catch (e) { e1 = e }
    undo()
    check('another program\'s newer write found by the read back is left in place, not undone', e1 && e1.code === 'ECONCURRENTWRITE' && e1.theirs === true &&
      fs.readFileSync(file, 'utf8') === login('A-refresh-ROTATED'), String(e1 && e1.code) + ' ' + fs.readFileSync(file, 'utf8'))
    const before = login('A-refresh-ROTATED')
    fs.writeFileSync(file, before)
    undo = seam({
      rename: refuseRenameOnto(file), renameRetryMs: 0,
      write: (fd, buf, off, len, pos) => {
        if (buf.toString().startsWith(before)) return fs.writeSync(fd, buf, off, len, pos)
        const bad = Buffer.from(buf); bad[0] = 0x58
        return fs.writeSync(fd, bad, off, len, pos)
      },
    })
    e1 = null
    try { fsx.writeFileAtomic(file, JSON.stringify({ claudeAiOauth: { accessToken: 'B' } }), { inPlace: true }) } catch (e) { e1 = e }
    undo()
    check('a read back that is broken (partly ours): what was there is put back', e1 && e1.code === 'EHELD' && e1.putBack === true &&
      fs.readFileSync(file, 'utf8') === before, String(e1 && e1.message))
  }

  console.log('a file seen held goes in place at once (finding 2)')
  {
    let h = setup()
    let touches = 0
    let renames = 0
    let undo = seam({
      renameRetryMs: 1000,
      rename: (from, to) => {
        if (to !== h.P.claudeJson) return fs.renameSync(from, to)
        renames++
        if (touches < 1000) { touches++; const t = new Date(Date.now() + touches * 1000); fs.utimesSync(h.P.claudeJson, t, t) }
        throw eperm()
      },
    })
    if (fsx.forgetHeld) fsx.forgetHeld()
    let t0 = Date.now()
    let e1 = null
    try { profiles.apply(h.ROOT, 'acctA', h.OPTS) } catch (e) { e1 = e }
    let took = Date.now() - t0
    undo()
    check('changed on every try: ECONCURRENTWRITE after one more try, about one round of rename retries, not five',
      e1 && e1.code === 'ECONCURRENTWRITE' && took < 2500, String(e1 && e1.code) + ' after ' + took + ' ms, ' + renames + ' renames')
    check('and the previous login is kept', h.liveToken() === 'TOKEN-B', String(h.liveToken()))

    h = setup()
    touches = 0
    let first = true
    undo = seam({
      renameRetryMs: 1000,
      rename: (from, to) => {
        if (to !== h.P.claudeJson) return fs.renameSync(from, to)
        if (first) { first = false; const t = new Date(Date.now() + 5000); fs.utimesSync(h.P.claudeJson, t, t) }
        throw eperm()
      },
    })
    if (fsx.forgetHeld) fsx.forgetHeld()
    t0 = Date.now()
    e1 = null
    try { profiles.apply(h.ROOT, 'acctA', h.OPTS) } catch (e) { e1 = e }
    took = Date.now() - t0
    const emailNow = h.whole() && h.whole().oauthAccount.emailAddress
    const t1 = Date.now()
    let r2 = null
    try { r2 = profiles.apply(h.ROOT, 'acctB', h.OPTS) } catch (e) { r2 = e }
    const took2 = Date.now() - t1
    undo()
    check('changed once: written on the next try, with no second round of retries', !e1 && took < 2000 && emailNow === 'a@example.com',
      String(e1 && e1.message) + ' after ' + took + ' ms')
    check('the next write of the same file within a minute goes in place at once', r2 && !(r2 instanceof Error) && took2 < 500 &&
      h.whole().oauthAccount.emailAddress === 'b@example.com', String(r2 && r2.message) + ' after ' + took2 + ' ms')
    if (fsx.forgetHeld) fsx.forgetHeld()
  }

  console.log('a write that couldn\'t be undone, through a switch (finding 1)')
  {
    const h = setup()
    const before = fs.readFileSync(h.P.claudeJson)
    let writes = 0
    const undo = seam({
      rename: refuseRenameOnto(h.P.claudeJson), renameRetryMs: 0,
      write: (fd, buf, off, len, pos, target) => {
        if (target !== h.P.claudeJson) return fs.writeSync(fd, buf, off, len, pos)
        writes++
        if (buf.subarray(0, before.length).equals(before)) throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
        const bad = Buffer.from(buf); bad[0] = 0x58
        return fs.writeSync(fd, bad, off, len, pos)
      },
    })
    const s = await switchToA(h)
    undo()
    const copy = s.err && s.err.cause && s.err.cause.copy
    check('the switch stops (DAMAGED) and is not tried again', s.err && s.err.code === 'DAMAGED' && s.told.length === 0 && writes === 2,
      String(s.err && (s.err.code + ' ' + s.err.message)) + ' writes ' + writes)
    check('the message says the file may be damaged, and names the safety copy', s.err && /~\/\.claude\.json may be damaged/.test(s.err.message) &&
      copy && s.err.message.includes(path.basename(copy)) && /previous login is still in place/.test(s.err.message), String(s.err && s.err.message))
    check('the safety copy holds what the file held', copy && fs.readFileSync(copy).equals(before))
    check('the old login is kept', h.liveToken() === 'TOKEN-B', String(h.liveToken()))
    const temps = tempsIn(h.HOME)
    check('the temp file is left, with the new content whole', temps.length === 1 && parses(path.join(h.HOME, temps[0])) &&
      JSON.parse(fs.readFileSync(path.join(h.HOME, temps[0]), 'utf8')).oauthAccount.emailAddress === 'a@example.com', temps.join(','))
    fsx.removeStaleTemps(h.HOME, ['.claude.json'], { maxAgeMs: 0 })
    check('removeStaleTemps keeps it while ~/.claude.json doesn\'t parse', tempsIn(h.HOME).length === 1)
    fs.writeFileSync(h.P.claudeJson, before)
    fsx.removeStaleTemps(h.HOME, ['.claude.json'], { maxAgeMs: 0 })
    check('and removes it once the file is whole again', tempsIn(h.HOME).length === 0)
    check('the log names the copy and the new content', s.heard.some((t) => /may be damaged/.test(t) && t.includes(path.basename(copy || '?')) && /the new content: /.test(t)), s.heard.join(' | '))
  }

  console.log('the login file held by a program that shares only reading (finding 5)')
  {
    const h = setup()
    const credFile = credstore.filePath(null, h.OPTS)
    if (!credstore.usesKeychain()) {
      const credBefore = fs.readFileSync(credFile)
      let renames = 0
      const busy = () => Object.assign(new Error('EBUSY: resource busy or locked, open'), { code: 'EBUSY' })
      const undo = seam({
        renameRetryMs: 0,
        rename: (from, to) => { if (to === credFile) { renames++; throw eperm() } return fs.renameSync(from, to) },
        open: (file, flags) => { if (file === credFile && flags === 'r+') throw busy(); return fs.openSync(file, flags) },
      })
      if (fsx.forgetHeld) fsx.forgetHeld()
      const s = await switchToA(h)
      undo()
      check('no put back of a login that was never changed: one write of the login file per try', renames === 2, 'renames ' + renames)
      check('HELD, and "Your previous login is still in place", not a put back that failed', s.err && s.err.code === 'HELD' &&
        /previous login is still in place/.test(s.err.message) && !/could not be put back/.test(s.err.message), String(s.err && s.err.message))
      check('the login file is as it was', fs.readFileSync(credFile).equals(credBefore) && h.liveToken() === 'TOKEN-B')
      if (fsx.forgetHeld) fsx.forgetHeld()
    }
  }

  console.log('messages show ~ paths (finding 8)')
  {
    const home = win ? 'C:\\Users\\ann' : '/home/ann'
    const sep = win ? '\\' : '/'
    const msg = "EPERM: operation not permitted, rename '" + home + sep + '.claude.json.tmp-1-ab' + "' -> '" + home + sep + ".claude.json'"
    check('a home path in an error message is written as ~', fsx.tildeIn && fsx.tildeIn(msg, home) === "EPERM: operation not permitted, rename '~/.claude.json.tmp-1-ab' -> '~/.claude.json'",
      fsx.tildeIn && fsx.tildeIn(msg, home))
    check('a folder whose name only begins like it is left as it is', fsx.tildeIn && fsx.tildeIn(home + '2' + sep + 'x', home) === home + '2' + sep + 'x')
  }

  console.log('a read-only file is not "held" (finding 6)')
  if (!win) console.log('  (Windows only: elsewhere a read-only file is replaced by a rename as before)')
  else {
    const file = path.join(TMP, 'ro.json')
    fs.writeFileSync(file, '{"v":1}')
    fs.chmodSync(file, 0o444)
    const t0 = Date.now()
    let e1 = null
    try { fsx.writeFileAtomic(file, '{"v":2}', { inPlace: true }) } catch (e) { e1 = e }
    const took = Date.now() - t0
    fs.chmodSync(file, 0o644)
    check('its own plain error at once (shipped retries, no wait), nothing written, no temp left', e1 && e1.code === 'EREADONLY' && /read-only/.test(e1.message) &&
      took < 1000 && fs.readFileSync(file, 'utf8') === '{"v":1}' && !tempsIn(TMP).some((n) => n.startsWith('ro.json')), String(e1 && (e1.code + ' ' + e1.message)) + ' after ' + took + ' ms')
    const h = setup()
    fs.chmodSync(h.P.claudeJson, 0o444)
    const s = await switchToA(h)
    fs.chmodSync(h.P.claudeJson, 0o644)
    check('a switch: not tried again, the plain message, the old login kept', s.err && s.err.code === 'EREADONLY' && s.told.length === 0 &&
      !/holding/.test(s.err.message) && h.liveToken() === 'TOKEN-B', String(s.err && (s.err.code + ' ' + s.err.message)))
  }

  console.log('who holds the file (lib/holders.js)')
  {
    let holders = null
    try { holders = require('../lib/holders.js') } catch { holders = null }
    check('there is a holders module', !!holders)
    if (holders) {
      const asked = []
      const heard = []
      const file = path.join(TMP, 'who.json')
      fs.writeFileSync(file, '{}')
      holders.start({ log: (t) => heard.push(t), home: TMP, platform: 'win32', run: (f, done) => { asked.push(f); setImmediate(() => done(null, [{ pid: 31436, name: 'Code.exe' }, { pid: 51036, name: 'claude.exe' }])) } })
      const undo = seam({ rename: refuseRenameOnto(file), renameRetryMs: 0 })
      try { fsx.writeFileAtomic(file, '{"a":1}', { inPlace: true }) } catch {  }
      try { fsx.writeFileAtomic(file, '{"a":2}', { inPlace: true }) } catch {  }
      undo()
      await new Promise((r) => setTimeout(r, 50))
      holders.stop()
      check('a held file written in place: who holds it is asked once in the hour, on that file', asked.length === 1 && asked[0] === file, JSON.stringify(asked))
      check('the log names the programs and their ids only', heard.length === 1 && heard[0] === '~/who.json was held by: Code.exe (31436), claude.exe (51036)', heard.join(' | '))
      if (win) {
        const k = await hold(file, 'ReadWrite')
        const t0 = Date.now()
        const got = await new Promise((resolve) => { holders.look(file, (err, list) => resolve({ err, list })); resolve.at = Date.now() })
        const back = Date.now() - t0
        await k.release()
        check('Windows: a real holder is found, by its process id and program', got.list && got.list.some((p) => p.pid === k.pid && /^powershell\.exe$/i.test(p.name)),
          JSON.stringify(got) + ' holder ' + k.pid + ' after ' + back + ' ms')
      }
    }
  }
}

main().catch((e) => { console.error(e); for (const p of holders) { try { p.kill() } catch {  } } process.exit(1) })
