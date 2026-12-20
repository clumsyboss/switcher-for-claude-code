require('./fake-security')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const locks = require('../lib/locks.js')

let pass = 0
let fail = 0
function check(what, ok, extra) {
  if (ok) { pass++; console.log('  ok   ' + what) } else { fail++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-locks-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DEAD = 0x7ffffff0
const write = (key, o, ageMs) => {
  const f = locks.lockPath(ROOT, key)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify(o))
  if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(f, t, t) }
  return f
}

async function main() {
  console.log('\n-- a takeover never leaves a lock behind held by nobody (E4) --')
  {
    const f = write('a', { pid: DEAD, token: 'dead', at: 0 })
    const stale = { raw: fs.readFileSync(f, 'utf8'), pid: DEAD, released: false }
    const relB = locks.tryAcquire(ROOT, 'a', 60000)
    check('B takes over a lock whose holder is gone', !!relB)
    locks._test.takeOver(f, stale)
    check('A\'s late takeover leaves B\'s fresh lock as it is', fs.existsSync(f) && JSON.parse(fs.readFileSync(f, 'utf8')).pid === process.pid)
    relB()
    check('B\'s release removes it: nothing is left held by nobody', !fs.existsSync(f) && !fs.existsSync(f + '.takeover'))
    const relC = locks.tryAcquire(ROOT, 'a', 60000)
    check('so the next window gets it at once', !!relC)
    relC()
    check('no file is left aside', fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith('a.lock')).length === 0)
  }
  {
    const f = write('b', { pid: DEAD, token: 'dead', at: 0 })
    fs.writeFileSync(f + '.takeover', '1')
    check('while another window is taking a lock over, this one waits', locks.tryAcquire(ROOT, 'b', 60000) === null && fs.existsSync(f))
    const t = new Date(Date.now() - 6000); fs.utimesSync(f + '.takeover', t, t)
    const r = locks.tryAcquire(ROOT, 'b', 60000)
    check('a takeover guard left by a process that died is cleared after a few seconds', !!r && !fs.existsSync(f + '.takeover'))
    if (r) r()
  }
  {
    write('c', { pid: process.pid, token: 'not-held-any-more', at: Date.now() })
    const r = locks.tryAcquire(ROOT, 'c', 6 * 60000)
    check('a lock naming this process with a token it no longer holds is taken at once', !!r)
    if (r) r()
    write('d', { pid: process.ppid, token: 'gave-up', at: Date.now(), released: true })
    const r2 = locks.tryAcquire(ROOT, 'd', 6 * 60000)
    check('a lock its holder marked released (Windows refused the delete) is taken at once', !!r2)
    if (r2) r2()
  }
  {
    const r = locks.tryAcquire(ROOT, 'e', 60000)
    const f = locks.lockPath(ROOT, 'e')
    const rm = fs.rmSync
    locks._test.setReleaseWaitMs(30)
    fs.rmSync = (p, o) => { if (p === f) { const e = new Error('busy'); e.code = 'EPERM'; throw e } return rm(p, o) }
    try { r() } finally { fs.rmSync = rm; locks._test.setReleaseWaitMs() }
    let j = {}
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch {  }
    check('a release Windows keeps refusing marks the lock released instead of leaving it held', j.released === true && j.pid === process.pid, JSON.stringify(j))
    check('and every window takes it at once', !locks.isHeld(ROOT, 'e', 60000))
    fs.rmSync(f, { force: true })
  }

  console.log('\n-- a live holder\'s old lock after the PC slept (E7) --')
  {
    const stale = 300
    const live = { pid: process.ppid, token: 'busy', at: Date.now() }
    const f = write('s', live, 5000)
    check('first seen old, with its holder alive: not taken yet', locks.tryAcquire(ROOT, 's', stale) === null)
    await sleep(600)
    const t = new Date(); fs.utimesSync(f, t, t)
    const t2 = new Date(Date.now() - 5000); fs.utimesSync(f, t2, t2)
    check('touched meanwhile (its heartbeat ran): still not taken', locks.tryAcquire(ROOT, 's', stale) === null)
    const t3 = new Date(Date.now() - 5000); fs.utimesSync(f, t3, t3)
    await sleep(1100)
    check('not touched for a heartbeat period seen from here: still not taken (mtime moved since the last look)', locks.tryAcquire(ROOT, 's', stale) === null)
    await sleep(1100)
    const r = locks.tryAcquire(ROOT, 's', stale)
    check('untouched for a heartbeat period seen from here: taken over', !!r)
    if (r) r()
  }

  console.log('\n-- small shared choices are changed under a lock (E8) --')
  {
    const updates = require('../lib/updates.js')
    const editors = require('../lib/editors.js')
    const keys = []
    const real = locks.acquireSync
    locks.acquireSync = (root, key, o) => { keys.push(key); return real(root, key, o) }
    try {
      updates.later(ROOT, '9.9.9')
      updates.writeState(ROOT, { seen: '9.9.9' })
      const st = updates.readState(ROOT)
      check('the update state\'s Later and what\'s-new seen each go through the lock, and both are kept',
        keys.filter((k) => k === 'update-state').length === 2 && st.later && st.later.version === '9.9.9' && st.seen === '9.9.9', keys.join())
      keys.length = 0
      const u1 = path.join(ROOT, 'apps', 'Code', 'User')
      const u2 = path.join(ROOT, 'apps', 'Cursor', 'User')
      const e1 = path.join(ROOT, 'ext1')
      for (const d of [u1, u2, e1]) fs.mkdirSync(d, { recursive: true })
      editors.record(ROOT, u1, e1)
      editors.record(ROOT, u2, e1)
      const n = keys.length
      editors.record(ROOT, u1, e1)
      editors.forget(ROOT, e1)
      check('the editors list is changed under its lock, and an unchanged record takes no lock', keys.slice(0, n).every((k) => k === 'editors') && n === 2 &&
        keys.length === 3 && editors.read(ROOT).length === 0, keys.join())
    } finally { locks.acquireSync = real }
  }

  console.log('\n-- a live holder taken over only through the guarded takeover, as judged (RS2-5) --')
  {
    const key = 'judged'
    const file = locks.lockPath(ROOT, key)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const rel = locks.tryAcquire(ROOT, key, 60000, { build: '1.7.1', shared: 1 })
    check('extra fields are written in the lock, with its holder', locks.holderOf(ROOT, key).build === '1.7.1' && locks.holderOf(ROOT, key).pid === process.pid)
    rel()
    fs.writeFileSync(file, JSON.stringify({ build: '1.7.0', shared: 1, pid: process.ppid, token: 'old', at: Date.now() }))
    check('a live holder judged not to be taken over keeps its lock', locks.takeOverIf(ROOT, key, 60000, () => false) === null &&
      locks.holderOf(ROOT, key).token === 'old')
    const got = locks.takeOverIf(ROOT, key, 60000, (h) => h.build === '1.7.0', { build: '1.7.1', shared: 1 })
    check('one judged so is taken over, and the new lock says its build', !!got && locks.holderOf(ROOT, key).pid === process.pid && locks.holderOf(ROOT, key).build === '1.7.1')
    if (got) got()
    fs.writeFileSync(file, JSON.stringify({ build: '1.7.0', shared: 1, pid: process.ppid, token: 'old2', at: Date.now() }))
    const late = locks.takeOverIf(ROOT, key, 60000, () => {
      fs.writeFileSync(file, JSON.stringify({ build: '1.7.1', shared: 1, pid: process.ppid, token: 'fresh', at: Date.now() }))
      return true
    })
    check('a fresh lock made after the judging is never removed', late === null && locks.holderOf(ROOT, key).token === 'fresh')
    fs.rmSync(file, { force: true })
  }

  fs.rmSync(ROOT, { recursive: true, force: true })
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  assert.strictEqual(fail, 0, 'lock tests failed')
}

main().catch((e) => { console.error(e); process.exit(1) })
