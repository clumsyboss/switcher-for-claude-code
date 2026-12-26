require('./fake-security')
const os = require('os')
const path = require('path')
const cp = require('child_process')
const dpapi = require('../lib/dpapi')
const secrets = require('../lib/secrets')

if (!path.resolve(os.homedir()).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase())) {
  console.error('dpapi test: home is not a temp folder; stopping'); process.exit(1)
}

let pass = 0, fail = 0
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label) } else { fail++; console.log('  FAIL  ' + label + (extra ? '  <- ' + extra : '')) }
}

const FAKE = path.join(__dirname, 'fake-dpapi-helper.js')
const MARK = Buffer.from('FKD1')
const flip = (b) => Buffer.from(b.map((x) => x ^ 0x33))
const fakeSeal = (b) => Buffer.concat([MARK, flip(b)])
function useFake(args, blockMs) {
  dpapi._test.reset()
  const c = dpapi._test.cfg
  c.platform = 'win32'
  c.helper = { command: process.execPath, args: [FAKE, ...(args || [])] }
  const once = { n: 0, spent: 0 }
  c.runOnce = (op, b64) => {
    once.n++
    if (blockMs) once.spent += timed(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, blockMs)).ms
    const b = Buffer.from(b64, 'base64')
    if (op === 'P') return fakeSeal(b).toString('base64')
    if (!b.subarray(0, 4).equals(MARK)) throw new Error('Command failed: the one-off run refused it')
    return flip(b.subarray(4)).toString('base64')
  }
  return once
}
const timed = (f) => { const t = process.hrtime.bigint(); let r, e; try { r = f() } catch (x) { e = x } return { ms: Number(process.hrtime.bigint() - t) / 1e6, r, e } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]

async function main() {
  const onWindows = process.platform === 'win32'
  const keep = setInterval(() => {}, 1000)

  console.log('\n-- the synchronous door, with a made-up helper --')
  {
    const once = useFake(['start=150'])
    dpapi.warm()
    check('warm() starts the helper off the thread and returns at once', dpapi._test.running() !== null)
    const secret = Buffer.from('made-up secret')
    const first = timed(() => dpapi.protect(secret))
    check('protect is answered by the helper (synchronously)', first.r && first.r.equals(fakeSeal(secret)), first.e && first.e.message)
    check('the first call waited for the start, no longer', first.ms < 2000, first.ms.toFixed(0) + ' ms')
    const t = []
    for (let i = 0; i < 40; i++) {
      const x = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('n' + i))))
      if (!x.r || x.r.toString() !== 'n' + i) check('unlock ' + i + ' gives its bytes back', false, x.e && x.e.message)
      t.push(x.ms)
    }
    check('40 unlocks after the first, each its own bytes back', true)
    check('an unlock after the first takes a few milliseconds at most (median under 5 ms)', median(t) < 5, median(t).toFixed(2) + ' ms')
    check('one helper served them all, no one-off run', dpapi._test.stats.started === 1 && once.n === 0, JSON.stringify(dpapi._test.stats))
    const bad = timed(() => dpapi.unprotect(Buffer.from('not a blob of this user')))
    check('a refused blob throws, naming only the kind of error', bad.e && /refused it \(CryptographicException\)/.test(bad.e.message) && !/not a blob/.test(bad.e.message), bad.e && bad.e.message)
    check('a refusal is not run again the slow way', once.n === 0)
    check('and the helper keeps serving', dpapi.unprotect(fakeSeal(Buffer.from('ok'))).toString() === 'ok' && dpapi._test.stats.started === 1)
    if (onWindows) check('through secrets.js as before (protect, then unprotect)', secrets.unprotect(secrets.protect(Buffer.from('via secrets'))).toString() === 'via secrets')
  }

  console.log('\n-- a helper that dies, hangs or never starts --')
  {
    let once = useFake(['mode=die-after-2'])
    check('two answers from the helper', dpapi.unprotect(fakeSeal(Buffer.from('a'))).toString() === 'a' && dpapi.unprotect(fakeSeal(Buffer.from('b'))).toString() === 'b')
    const died = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('c'))))
    check('the helper dies mid-call: that call falls back to the one-off run', died.r && died.r.toString() === 'c' && once.n === 1, died.e && died.e.message)
    await wait(400)
    const again = dpapi.unprotect(fakeSeal(Buffer.from('d')))
    check('and the helper was started again in the background, so the next call is served by it', again.toString() === 'd' && once.n === 1 && dpapi._test.stats.started === 2, JSON.stringify(dpapi._test.stats) + ' once ' + once.n)

    once = useFake(['mode=silent'])
    dpapi._test.cfg.startWaitMs = 300
    const hung = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('h'))))
    check('a helper that never answers: the call waits once (the start wait), then the one-off run', hung.r && hung.r.toString() === 'h' && once.n === 1 && hung.ms < 1500, hung.ms.toFixed(0) + ' ms')
    const next = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('i'))))
    check('the next call does not wait again: straight to the one-off run', next.r && next.r.toString() === 'i' && next.ms < 100 && once.n === 2, next.ms.toFixed(0) + ' ms')
    for (let i = 0; i < 3; i++) { await wait(320); dpapi.unprotect(fakeSeal(Buffer.from('j'))) }
    check('three failed starts pause the helper (one-off runs for 10 minutes)', dpapi._test.paused() && dpapi._test.running() === null, JSON.stringify(dpapi._test.stats))
    const paused = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('k'))))
    check('while paused every call is the one-off run, with no wait and no new helper', paused.r && paused.r.toString() === 'k' && paused.ms < 100 && dpapi._test.running() === null)

    once = useFake(['mode=die'])
    for (let i = 0; i < 3; i++) { dpapi.unprotect(fakeSeal(Buffer.from('x'))); await wait(150) }
    check('a helper that exits at start: each call falls back, and three in a row pause it', once.n === 3 && dpapi._test.paused(), JSON.stringify(dpapi._test.stats) + ' once ' + once.n)

    once = useFake(['call=300'])
    dpapi._test.cfg.waitMs = 100
    dpapi.unprotect(fakeSeal(Buffer.from('warm')))
    const slow = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('late'))))
    check('an answer later than the wait: that call uses the one-off run', slow.r && slow.r.toString() === 'late' && slow.ms < 300, slow.ms.toFixed(0) + ' ms')
    await wait(800)
    dpapi._test.cfg.waitMs = 2000
    const after = dpapi.unprotect(fakeSeal(Buffer.from('after')))
    check('and the late answer is dropped by its id (the next call gets its own)', after.toString() === 'after', after.toString())
  }

  console.log('\n-- where the door can\'t run --')
  {
    let once = useFake([])
    dpapi._test.cfg.noDoor = true
    const r = dpapi.unprotect(fakeSeal(Buffer.from('no door')))
    check('no worker threads or no Atomics.wait: the one-off run, and no worker is started', r.toString() === 'no door' && once.n === 1 && dpapi._test.stats.workers === 0)
    dpapi.warm()
    check('warm() starts nothing there', dpapi._test.running() === null && dpapi._test.stats.workers === 0)
    check('ready() says no there', (await dpapi.ready()) === false)

    once = useFake([])
    dpapi._test.cfg.platform = 'darwin'
    let err = null
    try { dpapi.unprotect(Buffer.from('x')) } catch (e) { err = e }
    dpapi.warm()
    check('off Windows: nothing is started, no worker and no PowerShell', err && /only available on Windows/.test(err.message) && dpapi._test.stats.workers === 0 && once.n === 0)
    dpapi._test.reset()
    const key = Buffer.alloc(32, 7)
    const sealed = secrets.protect(Buffer.from('aes made-up'), { key })
    check('the AES path is as before (no DPAPI)', secrets.unprotect(sealed, { key }).toString() === 'aes made-up' && dpapi._test.stats.workers === 0)
  }

  console.log('\n-- ready(), the idle stop, and leaving --')
  {
    useFake(['start=200'])
    const t0 = Date.now()
    let turns = 0
    const iv = setInterval(() => turns++, 5)
    const ok = await dpapi.ready()
    clearInterval(iv)
    check('ready() waits for the start without holding the thread', ok === true && turns >= 10, 'turns ' + turns + ' in ' + (Date.now() - t0) + ' ms')
    const quick = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('q'))))
    check('after ready(), the first unlock is quick', quick.ms < 20, quick.ms.toFixed(1) + ' ms')
    dpapi._test.cfg.idleMs = 100
    dpapi.unprotect(fakeSeal(Buffer.from('r')))
    await wait(400)
    check('the helper is stopped after the idle time', dpapi._test.running() && dpapi._test.running().ready === false)
    check('ready() starts it again, off the thread', (await dpapi.ready()) === true && dpapi._test.stats.started === 2, JSON.stringify(dpapi._test.stats))
    dpapi.stop()
    check('stop() lets the worker and the helper go', dpapi._test.running() === null)
    const kid = cp.spawnSync(process.execPath, ['-e', `
      const d = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'dpapi.js'))})
      d._test.cfg.platform = 'win32'
      d._test.cfg.helper = { command: process.execPath, args: [${JSON.stringify(FAKE)}] }
      d._test.cfg.runOnce = () => { throw new Error('no one-off run here') }
      const b = d.protect(Buffer.from('bye'))
      process.stdout.write(d.unprotect(b).toString())
    `], { timeout: 20000, encoding: 'utf8' })
    check('a program using the helper ends by itself when its work is done', kid.status === 0 && kid.stdout === 'bye', (kid.error && kid.error.message) || kid.stderr)
  }

  const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  const ONE_OFF = 75
  const LATE = onWindows ? 0 : 200
  if (!onWindows) console.log('  (not Windows: the DPAPI helper is never used here; its waiting times are allowed ' + LATE + ' ms more, and the time of a dying worker is checked on Windows only)')
  function stretch(n, once, tag) {
    const t = []
    const w = []
    for (let i = 0; i < n; i++) {
      const before = once.spent
      const x = timed(() => dpapi.unprotect(fakeSeal(Buffer.from(tag + i))))
      if (!x.r || x.r.toString() !== tag + i) check(tag + ': unlock ' + i + ' gives its bytes back', false, x.e && x.e.message)
      t.push(x.ms)
      w.push(x.ms - (once.spent - before))
    }
    return { t, w, waited: w.reduce((a, b) => a + b, 0), shown: t.map((x) => x.toFixed(0)).join(', ') + ' (waited ' + w.map((x) => x.toFixed(0)).join(', ') + ')' }
  }
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  const pids = (file) => { try { return require('fs').readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(Number) } catch { return [] } }

  console.log('\n-- the review\'s cases: one wait at most in a synchronous stretch, and an idle helper stopped --')
  {
    let once = useFake(['mode=silent'], ONE_OFF)
    Object.assign(dpapi._test.cfg, { startWaitMs: 600, waitMs: 150 })
    let s = stretch(8, once, 'a')
    console.log('  A: per call ms ' + s.shown + '; waited ' + s.waited.toFixed(0) + ' ms')
    check('A: a helper hung at start: the stretch waits one start budget at most (was three, about 17 s at real scale)',
      s.waited < 600 + 150 + LATE && s.w.filter((x) => x > 225).length === 1 && once.n === 8, s.shown)
    check('A: and only one request was sent to it', dpapi._test.stats.requests === 1 && dpapi._test.held(), JSON.stringify(dpapi._test.stats))
    sleepSync(650)
    s = stretch(4, once, 'a2')
    check('A: still in the stretch after the budget: no new wait, the helper is started again in the background', s.waited < 60 && dpapi._test.stats.requests === 1, s.shown)

    once = useFake([], ONE_OFF)
    Object.assign(dpapi._test.cfg, { startWaitMs: 600, waitMs: 150 })
    dpapi.unprotect(fakeSeal(Buffer.from('started')))
    dpapi.unprotect(fakeSeal(Buffer.from('ready')))
    dpapi._test.door().worker.terminate()
    sleepSync(300)
    s = stretch(8, once, 'b')
    console.log('  B (worker ended from outside): per call ms ' + s.shown + '; waited ' + s.waited.toFixed(0) + ' ms')
    check('B: a worker ended mid-stretch: one slice of waiting at most (was about 17.5 s at real scale)',
      s.w[0] < dpapi._test.cfg.sliceMs + 60 + LATE && s.waited < dpapi._test.cfg.sliceMs + 120 + LATE && once.n === 8, s.shown)

    once = useFake(['call=400'], ONE_OFF)
    const dieOn = fakeSeal(Buffer.from('die now')).toString('base64')
    dpapi._test.cfg.workerSource = dpapi._test.WORKER +
      `\nport.on('message', (m) => { if (m.data === ${JSON.stringify(dieOn)}) setTimeout(() => { throw new Error('made-up death') }, 30) })`
    dpapi.unprotect(fakeSeal(Buffer.from('started')))
    const spentBefore = once.spent
    const died = timed(() => dpapi.unprotect(fakeSeal(Buffer.from('die now'))))
    check('B: a worker that dies while a request waits wakes it at once (no wait for the answer\'s 1.5 s)',
      died.r && died.r.toString() === 'die now' && (!onWindows || died.ms - (once.spent - spentBefore) < 30 + dpapi._test.cfg.sliceMs + 60) && dpapi._test.running() === null, died.ms.toFixed(0) + ' ms')
    s = stretch(4, once, 'b2')
    check('B: and the next calls in the stretch don\'t wait for the new worker', s.waited < 60, s.shown)

    once = useFake([], ONE_OFF)
    Object.assign(dpapi._test.cfg, { bootMs: 200, workerSource: 'throw new Error("made-up: no start")' })
    s = stretch(6, once, 'w')
    check('a worker that never comes up: the stretch waits its boot time once, not the 6 s start budget',
      s.waited < 200 + dpapi._test.cfg.sliceMs + 100 + LATE && once.n === 6, s.shown)
    await wait(300)
    for (let i = 0; i < 3; i++) { dpapi.unprotect(fakeSeal(Buffer.from('w'))); await wait(250) }
    check('and workers that never come up count as failed starts: three pause the helper', dpapi._test.paused(), JSON.stringify(dpapi._test.stats))

    const pf = path.join(os.tmpdir(), 'dpapi-pids-' + process.pid + '.txt')
    useFake(['pidfile=' + pf], ONE_OFF)
    dpapi._test.cfg.idleMs = 100
    dpapi.warm()
    await wait(1200)
    let p = pids(pf)
    check('C: a helper started by warm() and asked nothing is stopped after the idle time', p.length === 1 && !alive(p[0]) && dpapi._test.running().stopped, JSON.stringify(p))
    require('fs').rmSync(pf, { force: true })
    useFake(['pidfile=' + pf], ONE_OFF)
    dpapi._test.cfg.idleMs = 100
    check('C: ready() then nothing', (await dpapi.ready()) === true)
    await wait(600)
    p = pids(pf)
    check('C: the helper ready() started is stopped after the idle time too', p.length === 1 && !alive(p[0]) && dpapi._test.running().stopped, JSON.stringify(p))
    require('fs').rmSync(pf, { force: true })

    useFake(['call=300'], ONE_OFF)
    dpapi._test.cfg.waitMs = 100
    dpapi.unprotect(fakeSeal(Buffer.from('start')))
    dpapi.unprotect(fakeSeal(Buffer.from('late')))
    check('an answer too late: calls are held off until the helper is ready again', dpapi._test.held() && dpapi._test.stats.timeouts === 1)
    dpapi._test.cfg.idleMs = 900
    dpapi.unprotect(fakeSeal(Buffer.from('held')))
    await wait(1400)
    const d = dpapi._test.door()
    const left = d && require('worker_threads').receiveMessageOnPort(d.port)
    check('the idle stop drains the port: the new helper\'s notes were read there, nothing is left', d && d.stopped && !left && !dpapi._test.held() && dpapi._test.stats.started === 2,
      JSON.stringify({ left, held: dpapi._test.held(), stats: dpapi._test.stats }))
  }

  console.log('\n-- the unlock helper\'s lines in the output log --')
  {
    const shapes = [/^unlock helper: ready in \d+ ms; unlocks go through it$/,
      /^unlock helper: not used: no worker threads in this host; each unlock runs PowerShell once \(slower\)$/,
      /^unlock helper: not used: Atomics\.wait is not allowed on this thread; each unlock runs PowerShell once \(slower\)$/,
      /^unlock helper: paused for 10 minutes after 3 failed starts; each unlock runs PowerShell once \(slower\) meanwhile$/,
      /^unlock helper: not used for now: its worker ended; each unlock runs PowerShell once \(slower\) until it is started again$/,
      /^unlock helper: not used for now: its worker did not take a request; each unlock runs PowerShell once \(slower\) until it answers$/,
      /^unlock helper: not used for now: no answer within \d+ ms; started again, each unlock runs PowerShell once \(slower\) until it is ready$/]
    const secret = 'made-up secret for the log check'
    const b64 = fakeSeal(Buffer.from(secret)).toString('base64')
    const clean = (lines) => lines.every((l) => shapes.some((s) => s.test(l)) && !l.includes(secret) && !l.includes(b64) && !l.includes(Buffer.from(secret).toString('base64')))
    let lines = []
    const take = (l) => lines.push(l)

    useFake(['start=150'])
    dpapi.setLog(take)
    check('ready() resolves', (await dpapi.ready()) === true)
    for (let i = 0; i < 200; i++) dpapi.unprotect(fakeSeal(Buffer.from(secret)))
    dpapi.stop()
    dpapi.warm()
    await dpapi.ready()
    dpapi.unprotect(fakeSeal(Buffer.from(secret)))
    console.log('  lines: ' + JSON.stringify(lines))
    check('one line when the helper is first ready in a window, with the time it took; none per unlock, none for a later start',
      lines.length === 1 && /^unlock helper: ready in \d+ ms; unlocks go through it$/.test(lines[0]), JSON.stringify(lines))

    let once = useFake([])
    dpapi._test.cfg.noThreads = true
    dpapi.unprotect(fakeSeal(Buffer.from(secret)))
    lines = []
    dpapi.setLog(take)
    dpapi.unprotect(fakeSeal(Buffer.from(secret)))
    check('no worker threads: one line, said before the log was given and written when it is', lines.length === 1 && /no worker threads/.test(lines[0]) && once.n === 2, JSON.stringify(lines))

    once = useFake([])
    lines = []
    dpapi.setLog(take)
    dpapi._test.cfg.noWait = true
    for (let i = 0; i < 5; i++) dpapi.unprotect(fakeSeal(Buffer.from(secret)))
    check('Atomics.wait not allowed: one line for the window', lines.length === 1 && /Atomics\.wait is not allowed/.test(lines[0]) && once.n === 5, JSON.stringify(lines))

    once = useFake(['mode=silent'], 5)
    lines = []
    dpapi.setLog(take)
    dpapi._test.cfg.startWaitMs = 200
    for (let i = 0; i < 4; i++) { dpapi.unprotect(fakeSeal(Buffer.from(secret))); await wait(230) }
    check('a hung helper: a line for the timeout and one for the pause, no more', lines.length === 2 && /no answer within (1[5-9]\d|200) ms/.test(lines[0]) && /^unlock helper: paused for 10 minutes/.test(lines[1]) && dpapi._test.paused(), JSON.stringify(lines))

    once = useFake([], 5)
    lines = []
    dpapi.setLog(take)
    dpapi.unprotect(fakeSeal(Buffer.from(secret)))
    dpapi._test.door().worker.terminate()
    dpapi.unprotect(fakeSeal(Buffer.from(secret)))
    await wait(100)
    for (let i = 0; i < 5; i++) { dpapi._test.door() && dpapi._test.door().worker.terminate(); dpapi.unprotect(fakeSeal(Buffer.from(secret))); await wait(50) }
    console.log('  lines: ' + JSON.stringify(lines))
    check('a worker gone: at most one line for each reason', lines.length >= 2 && lines.length <= 4 && new Set(lines.map((l) => l.replace(/\d+/g, 'n'))).size === lines.length &&
      lines.some((l) => /did not take a request/.test(l)), JSON.stringify(lines))
    check('every line is one of the known lines whole: no data, no secret, no record name', clean(lines))

    check('setLog is part of the module, for the extension', typeof dpapi.setLog === 'function')
    dpapi._test.reset()
  }

  if (onWindows) {
    console.log('\n-- the real PowerShell helper, on made-up bytes sealed here --')
    dpapi._test.reset()
    const made = Array.from({ length: 6 }, (_, i) => Buffer.from(JSON.stringify({ made: 'up', i, pad: 'x'.repeat(4000 + i) })))
    dpapi.warm()
    const first = timed(() => dpapi.protect(made[0]))
    const sealed = [first.r]
    for (let i = 1; i < made.length; i++) sealed.push(dpapi.protect(made[i]))
    check('the helper seals', sealed.every((b) => Buffer.isBuffer(b) && b.length > 100), first.e && first.e.message)
    check('no one-off run was needed', dpapi._test.stats.oneOff === 0, JSON.stringify(dpapi._test.stats))
    dpapi._test.cfg.noDoor = true
    const viaOnce = dpapi.unprotect(sealed[1])
    const oneOff = dpapi.protect(made[2])
    dpapi._test.cfg.noDoor = false
    check('a blob it sealed opens with the one-off run (same DPAPI)', viaOnce.equals(made[1]))
    check('a blob the one-off run sealed opens with the helper', dpapi.unprotect(oneOff).equals(made[2]))
    const times = []
    for (let round = 0; round < 5; round++) {
      for (let i = 0; i < made.length; i++) {
        const x = timed(() => dpapi.unprotect(sealed[i]))
        times.push(x.ms)
        if (!x.r || !x.r.equals(made[i])) check('unlock ' + i + ' gives the made-up bytes back', false, x.e && x.e.message)
      }
    }
    check('every unlock gives the made-up bytes back', true)
    check('still one PowerShell helper, no one-off run but the two asked for', dpapi._test.stats.started === 1 && dpapi._test.stats.oneOff === 2, JSON.stringify(dpapi._test.stats))
    const avg = times.reduce((a, b) => a + b, 0) / times.length
    console.log('  timing (synchronous door): warm() then the first call ' + first.ms.toFixed(0) + ' ms (the helper\'s start); ' + times.length +
      ' unlocks after it: median ' + median(times).toFixed(2) + ' ms, average ' + avg.toFixed(2) + ' ms, longest ' + Math.max(...times).toFixed(2) + ' ms')
    check('an unlock after the first holds the thread well under 50 ms (median under 10 ms)', median(times) < 10, median(times).toFixed(2))
    const bad = timed(() => dpapi.unprotect(Buffer.from('not a dpapi blob at all')))
    check('a blob that is not DPAPI fails, and says only the kind of error', bad.e && /refused it \(\w+\)/.test(bad.e.message) && !/not a dpapi/.test(bad.e.message), bad.e && bad.e.message)
    check('and the helper is still the same one', dpapi._test.stats.started === 1)
    dpapi.stop()
    check('stop lets the helper go', dpapi._test.running() === null)
  }

  dpapi._test.reset()
  clearInterval(keep)
  console.log('\ndpapi: ' + pass + ' passed, ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error(e && e.stack); process.exit(1) })
