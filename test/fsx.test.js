require('./fake-security')

const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const fsx = require('../lib/fsx.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const code = (fn) => { try { fn(); return null } catch (e) { return e.code || e.message } }

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-fsx-'))
const f = (n) => path.join(TMP, n)
const posix = process.platform !== 'win32'

console.log('readJsonForWrite')
{
  check('a missing file is an empty object', JSON.stringify(fsx.readJsonForWrite(f('none.json')).data) === '{}')
  for (const [what, text] of [['half-written', '{"a": {'], ['empty', ''], ['null', 'null'], ['an array', '[1]'], ['a string', '"x"']]) {
    fs.writeFileSync(f('bad.json'), text)
    check('a file that is ' + what + ' is refused, not read as {}', code(() => fsx.readJsonForWrite(f('bad.json'))) === 'EUNREADABLEJSON')
  }
  fs.writeFileSync(f('bom.json'), '﻿{"a":1}')
  check('a byte-order mark is fine', fsx.readJsonForWrite(f('bom.json')).data.a === 1)
  check('and it says when it was read, for a later write to check', !!fsx.readJsonForWrite(f('bom.json')).stamp)
}

console.log('writeFileAtomic')
{
  fsx.writeJsonAtomic(f('new.json'), { a: 1 })
  if (posix) check('a new file is private (0600)', (fs.statSync(f('new.json')).mode & 0o777) === 0o600)
  if (posix) {
    fs.writeFileSync(f('shared.json'), '{}')
    fs.chmodSync(f('shared.json'), 0o640)
    fsx.writeJsonAtomic(f('shared.json'), { b: 2 })
    check('an existing file keeps its permissions', (fs.statSync(f('shared.json')).mode & 0o777) === 0o640)
    fsx.writeJsonAtomic(f('shared.json'), { b: 3 }, { mode: 0o600, forceMode: true })
    check('unless the caller says the file must be private', (fs.statSync(f('shared.json')).mode & 0o777) === 0o600)

    fs.writeFileSync(f('target.json'), '{}')
    fs.symlinkSync(f('target.json'), f('link.json'))
    fsx.writeJsonAtomic(f('link.json'), { c: 1 })
    check('a symlink stays a link', fs.lstatSync(f('link.json')).isSymbolicLink())
    check('and the file it points to is the one written', JSON.parse(fs.readFileSync(f('target.json'), 'utf8')).c === 1)
  }

  fs.writeFileSync(f('race.json'), '{"v":1}')
  const { stamp } = fsx.readJsonForWrite(f('race.json'))
  const later = new Date(Date.now() + 5000)
  fs.writeFileSync(f('race.json'), '{"v":2,"theirs":true}')
  fs.utimesSync(f('race.json'), later, later)
  check('a write made by someone else since the read is detected, not overwritten',
    code(() => fsx.writeJsonAtomic(f('race.json'), { v: 3 }, { expect: stamp })) === 'ECONCURRENTWRITE' &&
    JSON.parse(fs.readFileSync(f('race.json'), 'utf8')).theirs === true)
  check('no temp file is left behind', !fs.readdirSync(TMP).some((n) => fsx.TEMP_RE.test(n)), fs.readdirSync(TMP).join(','))
}

console.log('stale temp files')
{
  const dead = cp.spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout
  fs.writeFileSync(f('cfg.json.tmp-' + dead + '-abcdef12'), 'secret')
  fs.writeFileSync(f('cfg.json.tmp-' + process.pid + '-abcdef12'), 'mine, in progress')
  check('a crashed write\'s temp file is removed', fsx.removeStaleTemps(TMP, ['cfg.json']) === 1 &&
    !fs.existsSync(f('cfg.json.tmp-' + dead + '-abcdef12')))
  check('one a running process is writing is left alone', fs.existsSync(f('cfg.json.tmp-' + process.pid + '-abcdef12')))
}

console.log('stale temp files in the logins\', passes\' and pockets\' folders (E5)')
{
  const R = f('root-e5')
  const live = path.join(R, 'pinning', 'work', '.credentials.json.tmp-' + process.pid + '-00000001')
  const oldLive = path.join(R, 'pinning', 'pockets', '1234', '.credentials.json.tmp-' + process.pid + '-00000002')
  const pass = path.join(R, 'pinning', '.passes', 'work.json.tmp-' + process.pid + '-00000003')
  const tooDeep = path.join(R, 'a', 'b', 'c', 'd', 'x.json.tmp-' + process.pid + '-00000004')
  for (const p of [live, oldLive, pass, tooDeep]) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'login') }
  const t = new Date(Date.now() - 11 * 60 * 1000)
  for (const p of [oldLive, pass, tooDeep]) fs.utimesSync(p, t, t)
  const n = fsx.removeStaleTempsDeep(R, 3)
  check('a temp over 10 minutes old is removed whatever its pid says, three levels down', n === 2 && !fs.existsSync(oldLive) && !fs.existsSync(pass), String(n))
  check('a fresh one of a running writer is left, and nothing deeper than three levels is looked at', fs.existsSync(live) && fs.existsSync(tooDeep))
}

console.log('readKept: small files kept while unchanged')
{
  const opens = {}
  const origRead = fs.readFileSync
  fs.readFileSync = function (p) { opens[p] = (opens[p] || 0) + 1; return origRead.apply(this, arguments) }
  const opened = (p, fn) => { const n0 = opens[p] || 0; const v = fn(); return { v, n: (opens[p] || 0) - n0 } }
  const settle = () => fsx.sleepSync(150)
  try {
    const a = f('kept-a.json')
    fs.writeFileSync(a, '{"n":1}')
    let r = opened(a, () => fsx.readKept(a))
    check('a file just written is read (and read again on the next look: its time may not have ticked yet)',
      r.v === '{"n":1}' && r.n === 1 && opened(a, () => fsx.readKept(a)).n === 1)
    settle()
    fsx.readKept(a)
    r = opened(a, () => fsx.readKept(a))
    check('once settled, an unchanged file is not opened again', r.v === '{"n":1}' && r.n === 0, JSON.stringify(r))
    fs.writeFileSync(a, '{"n":2}')
    r = opened(a, () => fsx.readKept(a))
    check('a write in place of the same size shows at the next look', r.v === '{"n":2}' && r.n === 1, JSON.stringify(r))
    settle(); fsx.readKept(a)
    fs.writeFileSync(a + '.other', '{"n":3}'); fs.renameSync(a + '.other', a)
    check('a file renamed over it (another window\'s write) shows at the next look', fsx.readKept(a) === '{"n":3}')
    settle(); fsx.readKept(a)
    fsx.writeFileAtomic(a, '{"n":4}')
    r = opened(a, () => fsx.readKept(a))
    check('the Switcher\'s own write drops the kept copy at once', r.v === '{"n":4}' && r.n === 1)
    settle(); fsx.readKept(a)
    fs.rmSync(a)
    check('a file removed reads as missing (null; readJsonKept: the fallback)', fsx.readKept(a) === null && fsx.readJsonKept(a, 'none') === 'none')
    fs.writeFileSync(a, '{"n":5}')
    check('and a file made again under that name is read', fsx.readKept(a) === '{"n":5}')

    const c = f('kept-claude.json')
    fs.writeFileSync(c, JSON.stringify({ oauthAccount: { emailAddress: 'a@example.com' }, primaryApiKey: 'sk-made-up' }))
    settle()
    const pick = (t) => JSON.stringify(JSON.parse(t).oauthAccount)
    const v1 = fsx.readKept(c, 'who', pick)
    r = opened(c, () => fsx.readKept(c, 'who', pick))
    check('pick: what it makes is kept (the file not opened again), and only that', v1 === '{"emailAddress":"a@example.com"}' && r.v === v1 && r.n === 0 && !String(r.v).includes('sk-made-up'))
    check('one file kept as two kinds: each its own', fsx.readKept(c).includes('sk-made-up') && fsx.readKept(c, 'who', pick) === v1)
    fsx.writeFileAtomic(c, JSON.stringify({ oauthAccount: { emailAddress: 'b@example.com' } }))
    check('a write drops every kind kept for the file', fsx.readKept(c, 'who', pick) === '{"emailAddress":"b@example.com"}' && !fsx.readKept(c).includes('sk-'))
    fs.writeFileSync(c, '{"oauthAccount": {')
    check('a file pick can\'t read (half-written) reads as null, and is read again next time', fsx.readKept(c, 'who', pick) === null)
    fs.writeFileSync(c, JSON.stringify({ oauthAccount: { emailAddress: 'c@example.com' } }))
    check('then the whole file is read', fsx.readKept(c, 'who', pick) === '{"emailAddress":"c@example.com"}')

    const w = f('kept-whole.json')
    fs.writeFileSync(w, '{"n":1}')
    const whole = new Date(Math.floor(Date.now() / 1000) * 1000 - 1000)
    fs.utimesSync(w, whole, whole)
    settle(); fsx.readKept(w)
    check('a file with whole-second times is not kept until 3 s have passed', opened(w, () => fsx.readKept(w)).n === 1)

    const ck = f('kept-clock.json')
    fs.writeFileSync(ck, '{"n":1}')
    const realNow = Date.now
    let clockN
    try {
      Date.now = () => realNow() + 60e3
      fsx.readKept(ck)
      clockN = opened(ck, () => fsx.readKept(ck)).n
    } finally { Date.now = realNow }
    check('a faked clock (as if a minute had passed) does not make a file just written kept', clockN === 1, String(clockN))

    const t = f('kept-trust.json')
    fs.writeFileSync(t, '{"n":1}')
    check('trust with nothing kept reads the file', fsx.readKept(t, 'text', null, { trust: true }) === '{"n":1}')
    settle(); fsx.readKept(t)
    const statsBefore = opens[t] || 0
    check('trust with a kept copy uses it', fsx.readKept(t, 'text', null, { trust: true }) === '{"n":1}' && (opens[t] || 0) === statsBefore)
    const dir = f('kept-dir')
    fs.mkdirSync(dir)
    const s1 = fsx.keptStamp(dir)
    settle()
    fs.writeFileSync(path.join(dir, 'x.tmp'), '1'); fs.renameSync(path.join(dir, 'x.tmp'), path.join(dir, 'x'))
    const s2 = fsx.keptStamp(dir)
    check('a folder\'s stamp changes when a file is renamed into it', s1 && s2 && s1.stamp !== s2.stamp, JSON.stringify([s1, s2]))
    check('keptStamp of something missing is null', fsx.keptStamp(f('no-such')) === null)
  } finally { fs.readFileSync = origRead }
}

fs.rmSync(TMP, { recursive: true, force: true })
console.log('\n' + passed + ' passed, ' + failed + ' failed')
assert.strictEqual(failed, 0, 'fsx tests failed')
