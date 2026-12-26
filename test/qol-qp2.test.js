require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'qol-qp2-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS']) delete process.env[k]
if (path.resolve(os.homedir()) !== path.resolve(HOME)) { console.error('home is not the temp folder; stopping'); process.exit(1) }

const fake = require('./fake-security')
const keychain = require('../lib/keychain')
const pockets = require('../lib/pockets')
const credstore = require('../lib/credstore')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
async function section(title, fn) {
  console.log(title)
  try { await fn() } catch (e) { failed++; console.log('  FAIL ' + title + ' threw: ' + (e && e.message)) }
}
const HOUR = 3600e3
const DAY = 24 * HOUR
const MAC = { platform: 'darwin', env: {} }
let n = 0
function freshRoot() { const r = path.join(HOME, 'root' + (++n)); fs.mkdirSync(path.join(r, 'pinning', '.inuse'), { recursive: true }); return r }
const login = (at, rt) => ({ claudeAiOauth: { accessToken: at, refreshToken: rt, expiresAt: Date.now() + 8 * HOUR, refreshTokenExpiresAt: Date.now() + 29 * DAY, scopes: ['user:inference'] } })
const pass = (at) => ({ claudeAiOauth: { accessToken: at, expiresAt: Date.now() + 6 * HOUR } })
function pocket(root, id, account, creds) {
  const pk = path.join(root, 'pinning', '.pockets', String(id))
  fs.mkdirSync(pk, { recursive: true })
  credstore.write(pk, creds, MAC)
  fs.writeFileSync(path.join(root, 'pinning', '.pockets', id + '.json'), JSON.stringify({ v: 1, account, at: Date.now(), pid: Number(id) }))
  fs.writeFileSync(path.join(root, 'pinning', '.inuse', id + '.json'), JSON.stringify({ v: 1, name: account, pid: Number(id), sessionId: 'chat-' + id, startedAt: Date.now() - HOUR, pocket: pk }))
  return pk
}
const alive = () => true

const SECURITY_MS = 30
function busyWait(ms) { const end = Date.now() + ms; while (Date.now() < end) {  } }
const slowSync = (args, input, timeout, bin) => { busyWait(SECURITY_MS); return fake.run(args, input, timeout, bin) }
const slowAsync = (args, input, timeout, bin) => new Promise((resolve) => setTimeout(() => resolve(fake.run(args, input, timeout, bin)), SECURITY_MS))

async function longestHold(fn) {
  let last = Date.now()
  let longest = 0
  let on = true
  const beat = () => { const t = Date.now(); longest = Math.max(longest, t - last); last = t; if (on) setTimeout(beat, 1) }
  setTimeout(beat, 1)
  const t0 = Date.now()
  const first = fn()
  longest = Math.max(longest, Date.now() - t0)
  const result = await first
  on = false
  await new Promise((r) => setTimeout(r, 5))
  return { result, longest }
}

const run = async () => {
  await section('-- 9: the Keychain look every 30 s on a Mac does not hold the extension host --', async () => {
    const CHATS = 10
    const look = (root) => (pockets.lookForSignInsAsync ? pockets.lookForSignInsAsync(root, { ...MAC, pidAlive: alive }) : pockets.lookForSignIns(root, { ...MAC, pidAlive: alive }))
    const r = freshRoot()
    for (let i = 0; i < CHATS; i++) pocket(r, 5100 + i, 'A', i === 3 ? login('at-S', 'rt-S') : pass('at-A'))
    keychain._test.setRunner(slowSync)
    if (keychain._test.setAsyncRunner) keychain._test.setAsyncRunner(slowAsync)
    let m
    try {
      m = await longestHold(() => look(r))
      for (let i = 0; i < 2 && m.longest >= 3 * SECURITY_MS; i++) { const again = await longestHold(() => look(r)); if (again.longest < m.longest) m = { result: m.result, longest: again.longest } }
    } finally {
      fake.install()
      if (keychain._test.setAsyncRunner) keychain._test.setAsyncRunner(null)
    }
    console.log('  (ten chats, `security` taking ' + SECURITY_MS + ' ms each: the thread was held at most ' + m.longest + ' ms in one go)')
    check('ten chats: the thread is never held for more than about one `security` call (was all of them in one go)', m.longest < 3 * SECURITY_MS, m.longest + ' ms')
    check('and it finds the same: only the chat signed in inside it', Array.isArray(m.result) && m.result.length === 1 && m.result[0] === '5103', JSON.stringify(m.result))

    const r2 = freshRoot()
    for (let i = 0; i < CHATS; i++) pocket(r2, 5200 + i, 'A', pass('at-A'))
    keychain._test.setRunner(slowSync)
    let old
    try { old = await longestHold(() => pockets.lookForSignIns(r2, { ...MAC, pidAlive: alive })) } finally { fake.install() }
    console.log('  (the same look, waiting on `security` in the thread: held ' + old.longest + ' ms in one go)')
    check('(the measure: the look that waits in the thread holds it for all ten calls)', old.longest >= CHATS * SECURITY_MS, old.longest + ' ms')
  })

  await section('-- 9: the look beside the thread finds what the look in it found --', async () => {
    if (typeof pockets.lookForSignInsAsync !== 'function') throw new Error('no lookForSignInsAsync')
    const r = freshRoot()
    pocket(r, 5301, 'A', pass('at-A'))
    const pk2 = pocket(r, 5302, 'A', login('at-M', 'rt-M'))
    const found = await pockets.lookForSignInsAsync(r, { ...MAC, pidAlive: alive })
    check('mac: a pocket holding a full login is found by its Keychain item\'s date, one with a pass is not', Array.isArray(found) && found.join() === '5302', JSON.stringify(found))
    const again = await pockets.lookForSignInsAsync(r, { ...MAC, pidAlive: alive })
    check('mac: and found again at the next look until it is copied out', Array.isArray(again) && again.join() === '5302', JSON.stringify(again))
    await new Promise((res) => setTimeout(res, 1100))
    credstore.write(path.join(r, 'pinning', '.pockets', '5301'), login('at-N', 'rt-N'), MAC)
    const third = await pockets.lookForSignInsAsync(r, { ...MAC, pidAlive: alive })
    check('mac: a pocket signed in later is found at the next look', Array.isArray(third) && third.slice().sort().join() === '5301,5302', JSON.stringify(third))
    const w = freshRoot()
    const wp = path.join(w, 'pinning', '.pockets', '5401')
    fs.mkdirSync(wp, { recursive: true })
    credstore.write(wp, login('at-W', 'rt-W'), { platform: 'win32', env: {} })
    fs.writeFileSync(path.join(w, 'pinning', '.pockets', '5401.json'), JSON.stringify({ v: 1, account: 'A', at: Date.now(), pid: 5401 }))
    fs.writeFileSync(path.join(w, 'pinning', '.inuse', '5401.json'), JSON.stringify({ v: 1, name: 'A', pid: 5401, sessionId: 'chat-5401', startedAt: Date.now() - HOUR, pocket: wp }))
    const win = await pockets.lookForSignInsAsync(w, { platform: 'win32', env: {}, pidAlive: alive })
    check('windows: found by the file\'s time', Array.isArray(win) && win.join() === '5401', JSON.stringify(win))
    keychain._test.setRunner(() => ({ status: 36, stdout: '', stderr: 'locked' }))
    let threw = null
    let locked = null
    try { locked = await pockets.lookForSignInsAsync(r, { ...MAC, pidAlive: alive }) } catch (e) { threw = e } finally { fake.install() }
    check('mac: a locked Keychain: nothing found, nothing thrown', !threw && Array.isArray(locked) && locked.length === 0, threw ? threw.message : JSON.stringify(locked))
  })

  await section('-- 9: the real `security` beside the thread: its answer read as the one in it is --', async () => {
    if (typeof keychain.findAsync !== 'function') throw new Error('no keychain.findAsync')
    keychain._test.setAsyncRunner(async (args) => fake.run(args))
    const svc = 'qp2-test-svc'
    try {
      check('absent', (await keychain.findAsync(svc, 'u')).state === 'absent')
      fake.run(['add-generic-password', '-U', '-a', 'u', '-s', svc, '-w', '{"x":1}'])
      const hit = await keychain.findAsync(svc, 'u')
      check('present, with the date it changed, and no secret', hit.state === 'present' && hit.modifiedMs > 0 && hit.value === undefined, JSON.stringify(hit))
      const sec = await keychain.findAsync(svc, 'u', { secret: true })
      check('with secret: the value', sec.state === 'present' && sec.value === '{"x":1}')
      keychain._test.setAsyncRunner(async () => ({ status: 36, stdout: '', stderr: '' }))
      let e1 = null
      try { await keychain.findAsync(svc, 'u') } catch (e) { e1 = e }
      check('locked: thrown as the one in the thread throws it', !!e1 && e1.kind === 'locked', e1 && e1.kind)
      keychain._test.setAsyncRunner(async () => ({ status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } }))
      let e2 = null
      try { await keychain.findAsync(svc, 'u') } catch (e) { e2 = e }
      check('no answer in time: a timeout', !!e2 && e2.kind === 'timeout', e2 && e2.kind)
    } finally {
      keychain._test.setAsyncRunner(null)
      fake.run(['delete-generic-password', '-a', 'u', '-s', svc])
    }
    const r = freshRoot()
    pocket(r, 5501, 'A', login('at-F', 'rt-F'))
    const found = await pockets.lookForSignInsAsync(r, { ...MAC, pidAlive: alive })
    check('with only the tests\' fake in place, it answers (the real `security` is never reached)', Array.isArray(found) && found.join() === '5501', JSON.stringify(found))
  })

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  fs.rmSync(HOME, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

run().catch((e) => { console.error(e); process.exit(1) })
