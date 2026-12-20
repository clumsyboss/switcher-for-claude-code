require('./fake-security')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const VECTORS_SHA256 = 'e22db7db23716157feda7f09b49c44a4d2e54725fdd10f3a471fc9ed9669c7f6'

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const ra = require('../lib/remoteaccess')
const contract = require('../lib/remote-contract')
const { createEngine, resolveVectors, answerMatches, expectMet, sortKeys } = require('./remote-engine')
const VECTORS_FILE = path.join(__dirname, 'remote-vectors.json')
const RAW = JSON.parse(fs.readFileSync(VECTORS_FILE, 'utf8'))
const V = resolveVectors(RAW)
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))
const flush = () => new Promise((r) => setImmediate(r))
const LIMITS = ra.LIMITS

function fakeClock(start) {
  let t = start
  let seq = 0
  const due = new Map()
  const next = (until) => {
    let best = null
    for (const x of due.values()) if (x.at <= until && (!best || x.at < best.at || (x.at === best.at && x.id < best.id))) best = x
    return best
  }
  const fire = (x) => { due.delete(x.id); t = Math.max(t, x.at); x.fn() }
  const settle = async () => { for (let i = 0; i < 5; i++) await flush() }
  return {
    now: () => t,
    timers: { set: (fn, ms) => { const id = ++seq; due.set(id, { id, at: t + Math.max(0, Number(ms) || 0), fn }); return id }, clear: (id) => { due.delete(id) } },
    pending: () => due.size,
    settle,
    async advance(ms) {
      const end = t + ms
      for (let i = 0; i < 100000; i++) { await settle(); const x = next(end); if (!x) break; fire(x) }
      t = end
      await settle()
    },
    async run(p) {
      let done = false
      let val
      let err
      Promise.resolve(p).then((v) => { done = true; val = v }, (e) => { done = true; err = e })
      for (let i = 0; i < 100000 && !done; i++) {
        await settle()
        if (done) break
        const x = next(Infinity)
        if (!x) break
        fire(x)
      }
      if (!done) throw new Error('a promise never settled')
      if (err) throw err
      return val
    },
  }
}

function world(o) {
  const opt = o || {}
  const clock = fakeClock(V.now)
  const exts = {}
  const changeFns = new Set()
  const executed = []
  const pushed = []
  const lines = []
  let commandThere = opt.command !== false
  let answersElsewhere = !!(opt.elsewhere && opt.installed)
  let installs = Array.isArray(opt.install) ? opt.install.slice() : (opt.install || 'ok')
  const installAt = []
  let ctl = null
  const engine = createEngine(Object.assign({ state: V.states.new, now: () => V.now, push: (st) => { if (ctl && commandThere) ctl.changed({ v: 1, op: 'changed', state: st }) } }, opt.engine || {}))
  const fire = () => { for (const f of [...changeFns]) f() }
  const appearNow = () => { exts[ra.AWAYDESK_ID] = { id: ra.AWAYDESK_ID }; fire() }
  if (opt.installed && !opt.elsewhere) exts[ra.AWAYDESK_ID] = { id: ra.AWAYDESK_ID }
  const deps = {
    platform: () => opt.platform || 'win32',
    getExtension: (id) => exts[id],
    onDidChange: (fn) => { changeFns.add(fn); return { dispose() { changeFns.delete(fn) } } },
    execute: async (id, ...args) => {
      executed.push({ id, args: JSON.parse(JSON.stringify(args)) })
      if (id === ra.INSTALL_COMMAND) {
        installAt.push(clock.now())
        const install = Array.isArray(installs) ? (installs.length > 1 ? installs.shift() : installs[0]) : installs
        if (install === 'fetch') throw new Error('Failed to fetch')
        if (install === 'failButThere') { commandThere = true; clock.timers.set(appearNow, 20); throw new Error('Failed to fetch') }
        if (install === 'notListed') throw new Error('Extension \'' + args[0] + '\' not found.')
        if (install === 'fail') throw new Error('Failed to download the extension: connection reset.')
        if (install === 'hang') return new Promise(() => {})
        if (args[0] === ra.SWITCHER_ID) return undefined
        if (install === 'never') return undefined
        if (install === 'reload') { commandThere = false; clock.timers.set(appearNow, 20); return undefined }
        commandThere = true
        if (opt.elsewhere) answersElsewhere = true
        else clock.timers.set(appearNow, 20)
        return undefined
      }
      if (id === ra.RELOAD_COMMAND) return undefined
      if (id === contract.COMMANDS.awaydesk && (exts[ra.AWAYDESK_ID] || answersElsewhere) && commandThere) return engine.handle(args[0])
      throw new Error('command \'' + id + '\' not found')
    },
    remoteName: () => opt.remote || undefined,
    now: clock.now,
    timers: clock.timers,
    version: '1.6.0',
    push: (s) => pushed.push(s),
    log: (l) => lines.push(l),
  }
  if (opt.mine) deps.mine = opt.mine
  if (typeof opt.macReady === 'boolean') deps.macReady = opt.macReady
  if (opt.limits) deps.limits = opt.limits
  const raw = ra.create(deps)
  ctl = Object.assign({}, raw)
  for (const k of ['look', 'start', 'act', 'page', 'open', 'close', 'hide', 'show', 'ready', 'dispose', 'idle']) {
    if (typeof raw[k] === 'function') ctl[k] = (...a) => clock.run(raw[k](...a))
  }
  return {
    ctl, raw, clock, engine, executed, pushed, lines, exts,
    ops: () => executed.filter((e) => e.id === contract.COMMANDS.awaydesk).map((e) => (e.args[0] && e.args[0].op) || null),
    calls: () => executed.filter((e) => e.id === contract.COMMANDS.awaydesk).map((e) => e.args[0]),
    installs: () => executed.filter((e) => e.id === ra.INSTALL_COMMAND).map((e) => e.args[0]),
    reloads: () => executed.filter((e) => e.id === ra.RELOAD_COMMAND),
    setInstall: (m) => { installs = Array.isArray(m) ? m.slice() : m },
    installAt: () => installAt.slice(),
    setCommand: (on) => { commandThere = on },
    uninstall: () => { delete exts[ra.AWAYDESK_ID]; fire() },
    last: () => pushed[pushed.length - 1],
  }
}

async function main() {
  console.log('-- the examples file is the agreed one --')
  {
    const text = fs.readFileSync(VECTORS_FILE, 'utf8').replace(/\r\n/g, '\n')
    const hash = crypto.createHash('sha256').update(text, 'utf8').digest('hex')
    check('test/remote-vectors.json has the agreed hash (Awaydesk\'s copy must be the same file)', hash === VECTORS_SHA256, hash)
    check('it is on contract ' + contract.CONTRACT, RAW.contract === contract.CONTRACT)
    const stages = new Set(Object.values(V.states).map((s) => s.stage))
    check('it has an example state for every stage', ra.STAGES.every((s) => stages.has(s)), [...stages].join())
    const kinds = new Set(Object.values(V.states).filter((s) => s.problem).map((s) => s.problem.kind))
    check('and for every problem', ra.PROBLEMS.every((k) => kinds.has(k)), [...kinds].join())
    const acted = new Set(V.awaydesk.filter((r) => r.request && r.request.op === 'act').map((r) => r.request.action))
    check('and a request for every action of the contract', contract.ACTIONS.every((a) => acted.has(a)), [...acted].join())
    check('and every op on both sides', contract.OPS.awaydesk.every((op) => V.awaydesk.some((r) => r.request && r.request.op === op)) &&
      contract.OPS.switcher.every((op) => V.switcher.some((r) => r.request && r.request.op === op)))
  }

  console.log('\n-- the stand-in engine passes the examples --')
  for (const r of V.awaydesk) {
    const e = createEngine({ state: V.states[r.before], now: () => V.now })
    const a = e.handle(JSON.parse(JSON.stringify(r.request)))
    const bad = expectMet(e.state(), r.expect)
    check('engine: ' + r.name, answerMatches(a, r.answer, r.free) && bad === null, JSON.stringify(a) + (bad ? ' / ' + bad : ''))
  }

  console.log('\n-- Awaydesk\'s states as the page reads them --')
  for (const k of Object.keys(V.states)) {
    check('state "' + k + '" passes the checks unchanged', same(ra.cleanState(V.states[k]), Object.assign(ra.blankState(), V.states[k])), JSON.stringify(ra.cleanState(V.states[k])))
  }
  {
    const s = JSON.parse(JSON.stringify(V.states['ready-devices']))
    s.secret = 'x'
    s.devices.push({ id: 'bad id with spaces', name: 'x' }, { id: 'dev-1', name: 'twice' }, 'not a device', { id: 'dev-4', name: 5, kind: 'toaster', connectedAt: 'today' })
    s.problem = { kind: 'service', text: 'y'.repeat(600), extra: 1 }
    s.pairing = { url: 'javascript:alert(1)', qr: [], expiresAt: 1 }
    s.notice = { name: 'n'.repeat(500) }
    s.setup = { steps: ['install', 'format-disk'], step: 9, slow: 'yes' }
    s.stage = 'exploded'
    s.access = 'yes'
    const c = ra.cleanState(s)
    check('unknown fields are dropped', !('secret' in c))
    check('devices: a bad id, a second one with the same id and a non-object are dropped; a bad name, kind and time are made safe',
      c.devices.length === 3 && c.devices[2].id === 'dev-4' && c.devices[2].name === '' && c.devices[2].kind === 'computer' && c.devices[2].connectedAt === null, JSON.stringify(c.devices))
    check('a service text over 500 characters is not passed', c.problem.kind === 'service' && c.problem.text === '' && !('extra' in c.problem))
    check('a code address that is not https is dropped', c.pairing === null)
    check('the notice\'s name is cut to 120 characters', c.notice.name.length === 120)
    check('unknown setup steps are dropped and the step kept in range', same(c.setup, { steps: ['install'], step: 0, slow: false }), JSON.stringify(c.setup))
    check('an unknown stage is "new", a non-boolean access is off', c.stage === 'new' && c.access === false)
    check('not an object, a list or a huge state is no state', ra.cleanState(null) === null && ra.cleanState([]) === null && ra.cleanState('x') === null &&
      ra.cleanState({ stage: 'ready', firstTime: { t: 'z'.repeat(ra.MAX_STATE_BYTES) } }) === null)
    const qr = ra.cleanState(Object.assign({}, V.states.pairing, { pairing: { url: 'https://example.invalid/p', qr: ['01', '0x'], expiresAt: 5 } }))
    check('a code picture with anything but 0 and 1 is not drawn', qr.pairing && qr.pairing.qr.length === 0)
    const many = ra.cleanState({ devices: Array.from({ length: 500 }, (_, i) => ({ id: 'd' + i, name: 'x', connectedAt: 1, kind: 'phone' })) })
    check('at most 200 devices', many.devices.length === 200)
  }
  {
    const base = V.states.pairing
    const url = (u) => ra.cleanState(Object.assign({}, base, { pairing: Object.assign({}, base.pairing, { url: u }) })).pairing
    check('a code address with a user name or password is dropped', url('https://me:pw@example.invalid/pair') === null && url('https://me@example.invalid/pair') === null)
    check('a code address that is too long, has spaces or nothing after https:// is dropped', url('https://example.invalid/' + 'a'.repeat(2000)) === null &&
      url('https://example.invalid/a b') === null && url('https://example.invalid/a\nb') === null && url('https://') === null && url('http://example.invalid/p') === null)
    check('an ordinary https address passes', url('https://pair.example.invalid/p#k') !== null)
    const qr = (rows) => ra.cleanState(Object.assign({}, base, { pairing: Object.assign({}, base.pairing, { qr: rows }) })).pairing.qr
    check('a code picture whose rows are not square is not drawn', qr(['101', '01', '101']).length === 0 && qr(['1010', '0101', '1010']).length === 0)
    check('a code picture over 200 by 200 is not drawn', qr(Array.from({ length: 201 }, () => '0'.repeat(201))).length === 0 && qr(Array.from({ length: 200 }, () => '1'.repeat(200))).length === 200)
    check('a code picture that is not a list is not drawn', qr('111').length === 0 && qr(null).length === 0)
    check('the code\'s time must be a number', ra.cleanState(Object.assign({}, base, { pairing: Object.assign({}, base.pairing, { expiresAt: 'soon' }) })).pairing.expiresAt === null)
    check('a refusal\'s retry time must be a number', ra.cleanState(Object.assign({}, V.states['problem-refused'], { problem: { kind: 'refused', retryAt: '1' } })).problem.retryAt === null)
    check('disabled.kept is true only when it is true', ra.cleanState(Object.assign({}, V.states['disabled-kept'], { disabled: { kept: 'yes' } })).disabled.kept === false)
    check('a notice whose name is not a string is no notice', ra.cleanState(Object.assign({}, V.states.notice, { notice: { name: 5 } })).notice === null)
    check('seen longer than 20 characters is dropped', ra.cleanState(Object.assign({}, V.states.setup, { seen: 'v'.repeat(21) })).seen === null &&
      ra.cleanState(Object.assign({}, V.states.setup, { seen: 'v'.repeat(20) })).seen === 'v'.repeat(20))
  }
  {
    const ft = (f) => ra.cleanState(Object.assign({}, V.states.new, { firstTime: f })).firstTime
    const full = V.firstTime
    check('the first-time text passes field by field, unchanged', same(ft(full), full))
    check('without a string version there is no first-time text', ft(Object.assign({}, full, { version: 1 })) === null && ft(Object.assign({}, full, { version: { a: 1 } })) === null &&
      ft(Object.assign({}, full, { version: '' })) === null && ft(Object.assign({}, full, { version: 'v'.repeat(21) })) === null && ft('text') === null && ft([full]) === null)
    const odd = ft(Object.assign({}, full, {
      title: 't'.repeat(501), lead: { html: '<b>x</b>' }, extra: '<script>', more: 5,
      points: [{ bold: 'b', text: 't', onclick: 'x' }, { bold: 'b' }, 'point', { bold: 'b'.repeat(501), text: 't' }].concat(Array.from({ length: 20 }, () => ({ bold: 'b', text: 't' }))),
      notAnthropic: { bold: 'n', text: 5 },
    }))
    check('each field is checked: long or non-string texts are dropped, unknown fields never pass', odd.title === null && odd.lead === null && odd.more === null &&
      !('extra' in odd) && odd.notAnthropic === null && odd.tick === full.tick, JSON.stringify(odd).slice(0, 300))
    check('points: only { bold, text } strings, at most 10, nothing else of them passes', odd.points.length === 1 + 0 + 0 + 6 && same(odd.points[0], { bold: 'b', text: 't' }), JSON.stringify(odd.points.length))
    check('agreed needs the text\'s own string version', !ra.agreed({ seen: '[object Object]', firstTime: { version: { a: 1 } } }) && ra.agreed(ra.cleanState(V.states['new-text-seen'])))
  }
  {
    check('agreed: the text\'s own version, or true', ra.agreed(V.states.setup) && !ra.agreed(V.states.new) && !ra.agreed(V.states['new-older-text-seen']) &&
      ra.agreed(Object.assign({}, V.states.new, { seen: true })) && !ra.agreed(Object.assign({}, V.states.new, { firstTime: null, seen: true })))
  }

  console.log('\n-- the words about time --')
  for (const k of Object.keys(V.words)) {
    const got = V.states[k].devices.map((d) => ra.connectedWords(d.connectedAt, V.now))
    check('words for "' + k + '": ' + V.words[k].join(', '), same(got, V.words[k]), JSON.stringify(got))
  }
  {
    const n = V.now
    const w = (ms) => ra.connectedWords(n - ms, n)
    check('one minute, minutes, one hour, yesterday, days', w(60000) === 'Connected 1 minute ago' && w(5 * 60000) === 'Connected 5 minutes ago' &&
      w(3600000) === 'Connected 1 hour ago' && w(30 * 3600000) === 'Connected yesterday' && w(400 * 86400000) === 'Connected 400 days ago')
    check('a time in the future is "just now"; no time is no words', w(-50000) === 'Connected just now' && ra.connectedWords(null, n) === null && ra.connectedWords('x', n) === null)
  }

  console.log('\n-- the page\'s messages are checked strictly --')
  {
    const ok = [
      { type: 'remoteOpen' }, { type: 'remoteClose' }, { type: 'remoteStart' }, { type: 'remoteConnect' }, { type: 'remoteCancel' },
      { type: 'remoteRemove', id: 'dev-1' }, { type: 'remoteAccess', on: true }, { type: 'remoteAccess', on: false }, { type: 'remoteReset' },
      { type: 'remoteDisable', deleteRecord: false }, { type: 'remoteDisable', deleteRecord: true }, { type: 'remoteDismiss' }, { type: 'remoteRun' }, { type: 'remoteDetails' },
    ]
    check('the eleven messages and the close pass, each with its action', ok.every((m) => ra.checkPage(m, ['dev-1'])) &&
      ra.checkPage({ type: 'remoteRemove', id: 'dev-1' }, ['dev-1']).action === 'remove' && ra.checkPage({ type: 'remoteOpen' }).action === null)
    check('only a start carries agreed, a version string of 1 to 20 characters, and it comes through as an argument',
      same(ra.checkPage({ type: 'remoteStart', agreed: '1' }).args, { agreed: '1' }) && same(ra.checkPage({ type: 'remoteStart' }).args, {}) && ra.checkPage({ type: 'remoteStart', agreed: 'v'.repeat(20) }) !== null)
    check('every action of the contract has its message', contract.ACTIONS.every((a) => Object.values(ra.PAGE).some((p) => p.action === a)) &&
      Object.values(ra.PAGE).every((p) => p.action === null || contract.ACTIONS.includes(p.action)))
    const bad = [
      null, undefined, 'remoteStart', [], 5, {}, { type: 5 }, { type: 'remoteNuke' }, { type: 'phoneStart' }, { type: '__proto__' }, { type: 'constructor' }, { type: 'toString' },
      { type: 'remoteStart', extra: 1 }, { type: 'remoteOpen', reason: 'x' },
      { type: 'remoteStart', agreed: 1 }, { type: 'remoteStart', agreed: '' }, { type: 'remoteStart', agreed: null }, { type: 'remoteStart', agreed: {} },
      { type: 'remoteStart', agreed: 'v'.repeat(21) }, { type: 'remoteStart', agreed: '1', extra: 1 }, { type: 'remoteConnect', agreed: '1' },
      { type: 'remoteRemove' }, { type: 'remoteRemove', id: 5 }, { type: 'remoteRemove', id: '' }, { type: 'remoteRemove', id: 'a b' },
      { type: 'remoteRemove', id: 'x'.repeat(129) }, { type: 'remoteRemove', id: 'x'.repeat(1e6) }, { type: 'remoteRemove', id: 'dev-9' }, { type: 'remoteRemove', id: 'dev-1', all: true },
      { type: 'remoteAccess' }, { type: 'remoteAccess', on: 'true' }, { type: 'remoteAccess', on: 1 }, { type: 'remoteAccess', on: null },
      { type: 'remoteDisable' }, { type: 'remoteDisable', deleteRecord: 'yes' }, { type: 'remoteDisable', deleteRecord: true, also: false },
    ]
    const passedBad = bad.filter((m) => ra.checkPage(m, ['dev-1']) !== null)
    check('wrong types, huge strings, unknown messages, missing or extra fields: all refused', passedBad.length === 0, JSON.stringify(passedBad).slice(0, 300))
    check('a remove names a device the page was shown', ra.checkPage({ type: 'remoteRemove', id: 'dev-2' }, ['dev-1']) === null && ra.checkPage({ type: 'remoteRemove', id: 'dev-2' }, ['dev-2']) !== null)
  }

  console.log('\n-- no Awaydesk, on Windows --')
  {
    const w = world({})
    const s = w.ctl.state()
    check('the state draws Welcome: engine missing, stage new, no first-time text yet', s.engine === 'missing' && s.platform === 'windows' && s.stage === 'new' &&
      s.firstTime === null && s.v === contract.CONTRACT && Array.isArray(s.devices), JSON.stringify(s))
    await w.ctl.open('tab')
    check('opening the pop-up asks only hello (its "command not found" means missing), installs nothing, and hands the page the state',
      same(w.ops(), ['hello']) && w.installs().length === 0 && w.pushed.length >= 1 && w.ctl.state().engine === 'missing', JSON.stringify(w.ops()))
    const n = w.pushed.length
    await w.ctl.open('tab')
    check('opening it again hands it again, though nothing changed', w.pushed.length > n)
    await w.ctl.page({ type: 'remoteConnect' })
    check('an action before Awaydesk is there reaches nothing', w.ops().every((op) => op === 'hello'))
    check('no watch was ever sent, and no timer is left behind', !w.ops().includes('watch') && w.clock.pending() <= 1)
  }

  console.log('\n-- Get started fetches Awaydesk --')
  {
    const w = world({})
    await w.ctl.open('tab')
    const p = w.raw.page({ type: 'remoteStart' })
    await w.clock.settle()
    const mid = w.ctl.state()
    check('while the editor installs it: installing, Getting ready at the install step', mid.engine === 'installing' && mid.stage === 'setup' &&
      same(mid.setup, { steps: ['install', 'pc', 'certificate'], step: 0, slow: false }), JSON.stringify(mid.setup))
    check('installed with the editor\'s own command and Awaydesk\'s id', same(w.installs(), [ra.AWAYDESK_ID]))
    await w.clock.run(p)
    const s = w.ctl.state()
    check('then hello and its state: ready, with Awaydesk\'s first-time text', s.engine === 'ready' && s.firstTime && s.firstTime.title === V.firstTime.title && s.stage === 'new')
    check('the text was not agreed to yet, so setup waits for it: install, then the text, then setup', !w.engine.acts().includes('start'), JSON.stringify(w.engine.acts()))
    check('the pop-up is open, so Awaydesk is told to watch', w.engine.watching() === true)
    check('the page is told the text waits for the person (waiting), so a closed or reloaded pop-up can still find it', s.waiting === true && w.last().waiting === true)
    await w.ctl.page({ type: 'remoteStart', agreed: V.firstTime.version })
    check('Continue on the text sends start, with the version of the text that was shown', same(w.engine.actCalls(), [{ action: 'start', args: { agreed: V.firstTime.version } }]), JSON.stringify(w.engine.actCalls()))
    check('once setting up runs, nothing waits for the person any more', !w.ctl.state().waiting)
    check('Getting ready comes from Awaydesk now', w.ctl.state().stage === 'setup' && w.ctl.state().setup.step === 1)
    w.engine.finish()
    await w.ctl.idle()
    check('Awaydesk\'s push moves the page on', w.last().stage === 'ready' && w.last().access === true)
  }
  {
    const w = world({ engine: { state: V.states['disabled-kept'] } })
    await w.ctl.page({ type: 'remoteStart' })
    check('an Awaydesk whose text was already agreed to goes straight on to start after the install', same(w.engine.acts(), ['start']) && w.ctl.state().setup.steps[0] === 'start')
  }
  {
    const w = world({})
    w.setInstall('hang')
    const p = w.raw.page({ type: 'remoteStart' })
    await w.clock.advance(LIMITS.slow - 1)
    check('an install under the slow mark does not say slow', w.ctl.state().setup && w.ctl.state().setup.slow === false)
    await w.clock.advance(2)
    check('a slow install says so', w.ctl.state().setup && w.ctl.state().setup.slow === true && w.pushed.some((x) => x.setup && x.setup.slow))
    await w.clock.run(p)
    const s = w.ctl.state()
    check('an install that never ends stops at its time limit: failed, Try again', s.engine === 'failed' && s.say && s.say.title === ra.SAY.timedOut.title && s.say.button === 'Try again')
  }

  console.log('\n-- no setup without the tick: a start for a new PC needs a text the page was handed --')
  for (const [name, state, why] of [
    ['no text', Object.assign({}, V.states.new, { firstTime: null }), 'Awaydesk sent none'],
    ['an empty text', Object.assign({}, V.states.new, { firstTime: { version: '9', points: [] } }), 'no point to read'],
    ['a text of the wrong shape', Object.assign({}, V.states.new, { firstTime: { version: '9', points: 'read me' } }), 'its points are not a list'],
    ['a record deleted, no text', Object.assign({}, V.states['disabled-deleted'], { seen: null, firstTime: null }), 'set up again like a new PC'],
  ]) {
    const w = world({ installed: true, engine: { state } })
    await w.ctl.ready()
    await w.ctl.page({ type: 'remoteStart' })
    check(name + ' (' + why + '): start is not passed on, and the page is told it waits', !w.engine.acts().includes('start') && w.ctl.state().waiting === true, JSON.stringify(w.engine.acts()))
  }
  {
    const w = world({ installed: true, engine: { state: V.states.new } })
    await w.ctl.look()
    await w.ctl.page({ type: 'remoteStart' })
    check('a text the page was never handed: start is not passed on', !w.engine.acts().includes('start'))
    w.ctl.state()
    await w.ctl.page({ type: 'remoteStart' })
    check('Get started or Try again without the version agreed to: start is not passed on, even once the page was handed the text', !w.engine.acts().includes('start') && w.ctl.state().waiting === true)
    await w.ctl.page({ type: 'remoteStart', agreed: V.firstTime.version })
    check('the same text once the page was handed it and the version comes with the start: start goes on, carrying it', same(w.engine.actCalls(), [{ action: 'start', args: { agreed: V.firstTime.version } }]))
  }
  for (const [name, state, version] of [
    ['a version that is not the one of the text', V.states.new, '0'],
    ['a version that is not the one of the text, on a PC whose record was deleted', V.states['disabled-deleted'], '0'],
    ['a version, for a text that was never handed to the page', null, '1'],
  ]) {
    const w = world({ installed: true, engine: { state: state || V.states.new } })
    await w.ctl.look()
    if (state) w.ctl.state()
    await w.ctl.page({ type: 'remoteStart', agreed: version })
    check('refused: ' + name + ' is not passed on', !w.engine.acts().includes('start'), JSON.stringify(w.engine.actCalls()))
  }
  {
    const w = world({ installed: true, engine: { state: V.states['disabled-deleted'] } })
    await w.ctl.ready()
    w.ctl.state()
    await w.ctl.page({ type: 'remoteStart', agreed: V.firstTime.version })
    check('a PC whose record was deleted starts with the version too', same(w.engine.actCalls(), [{ action: 'start', args: { agreed: V.firstTime.version } }]))
  }
  {
    const w = world({ installed: true, engine: { state: V.states['disabled-kept'] } })
    await w.ctl.ready()
    await w.ctl.page({ type: 'remoteStart' })
    check('Turn on carries no version', same(w.engine.actCalls(), [{ action: 'start', args: {} }]))
  }
  {
    const w = world({ installed: true, engine: { state: V.states['disabled-kept'] } })
    await w.ctl.ready()
    await w.ctl.page({ type: 'remoteStart', agreed: '1' })
    check('Turn on drops a version it was sent', same(w.engine.actCalls(), [{ action: 'start', args: {} }]), JSON.stringify(w.engine.actCalls()))
  }
  {
    const w = world({ installed: true, engine: { state: V.states['new-text-seen'] } })
    await w.ctl.ready()
    check('the refusals of the examples file hold for the stand-in: no version, a wrong one', w.engine.handle({ v: 1, op: 'act', action: 'start', args: {} }).error.code === 'bad-request' &&
      w.engine.handle({ v: 1, op: 'act', action: 'start', args: { agreed: '2' } }).error.code === 'bad-request' && w.engine.state().stage === 'new')
  }
  {
    const w = world({ installed: true, engine: { state: V.states['new-text-seen'] } })
    await w.ctl.ready()
    await w.ctl.page({ type: 'remoteStart' })
    check('a text already agreed to: start goes on with that version, and nothing is said to wait', same(w.engine.actCalls(), [{ action: 'start', args: { agreed: '1' } }]) && !w.ctl.state().waiting)
  }

  console.log('\n-- Awaydesk is not in the store yet --')
  {
    const w = world({ install: 'notListed' })
    await w.ctl.page({ type: 'remoteStart' })
    const s = w.ctl.state()
    check('not listed: "try again later", with Try again', s.engine === 'notListed' && s.say.text === ra.SAY.notListed.text && s.say.button === 'Try again' && s.stage === 'new')
    w.setInstall('ok')
    await w.ctl.page({ type: 'remoteStart' })
    check('Try again tries the install again, and once listed it works', w.installs().length === 2 && w.ctl.state().engine === 'ready')
  }
  {
    const w = world({ install: 'fail' })
    await w.ctl.page({ type: 'remoteStart' })
    const s = w.ctl.state()
    check('a failed install shows the editor\'s own words', s.engine === 'failed' && s.say.words === 'Failed to download the extension: connection reset.' && s.say.title === ra.SAY.failed.title)
  }
  {
    const w = world({ install: 'reload' })
    await w.ctl.page({ type: 'remoteStart' })
    check('installed, but its command is not there yet: reload', w.ctl.state().engine === 'reload' && w.ctl.state().say.text === ra.SAY.reload.text)
    check('the screen says Reload window, with its title and sentence as before', w.ctl.state().say.button === 'Reload window' && ra.SAY.reload.button === 'Reload window' && w.ctl.state().say.title === 'Reload to finish' &&
      w.ctl.state().say.text === 'Awaydesk is installed. Reload this window to start using Remote access.')
    check('nothing has reloaded yet', w.reloads().length === 0)
    await w.ctl.page({ type: 'remoteStart' })
    check('Reload window reloads this window (the editor\'s own command, once) and neither installs again nor asks Awaydesk', same(w.reloads(), [{ id: 'workbench.action.reloadWindow', args: [] }]) && w.installs().length === 1 && !w.ops().includes('act'))
    check('and the screen stays until the window really restarts', w.ctl.state().engine === 'reload')
    w.setCommand(true)
    await w.ctl.look()
    check('after the reload it answers: ready', w.ctl.state().engine === 'ready')
    await w.ctl.page({ type: 'remoteStart' })
    check('and once ready, the button no longer reloads', w.reloads().length === 1)
  }
  {
    const w = world({ install: 'never' })
    await w.ctl.page({ type: 'remoteStart' })
    check('installed, but it never shows up in this window: reload', w.ctl.state().engine === 'reload')
  }

  console.log('\n-- a failed install is tried again by itself, before anything is said --')
  const quiet = (w) => w.pushed.every((x) => x.engine !== 'failed' && !x.say)
  const gaps = (w) => w.installAt().map((t, i, all) => (i ? t - all[i - 1] : 0))
  check('the pauses are 1, 3, 6, 10 and 15 seconds, as a limit tests can change', same(LIMITS.retry, [1000, 3000, 6000, 10000, 15000]))
  {
    const w = world({ install: ['fetch', 'ok'] })
    await w.ctl.page({ type: 'remoteStart' })
    const s = w.ctl.state()
    check('the editor fails once with "Failed to fetch", then works: one press ends ready, the install command was called twice',
      s.engine === 'ready' && s.firstTime && same(w.installs(), [ra.AWAYDESK_ID, ra.AWAYDESK_ID]), JSON.stringify([s.engine, w.installs().length]))
    check('and no state pushed in between said failed or carried a sentence', quiet(w) && w.pushed.some((x) => x.engine === 'installing'), JSON.stringify(w.pushed.map((x) => x.engine)))
    check('the failed try is in the log, with a few words saying it is tried again', w.lines.some((l) => /install .*Failed to fetch.*tried again/.test(l)) && !w.lines.some((l) => /[A-Za-z]:\\/.test(l)), w.lines.join(' | '))
  }
  {
    const w = world({ install: ['fetch', 'fetch', 'fetch', 'ok'] })
    await w.ctl.page({ type: 'remoteStart' })
    check('it fails three times, then works: four calls, ends ready', w.installs().length === 4 && w.ctl.state().engine === 'ready' && quiet(w), String(w.installs().length))
    check('the pauses between the four tries were 1, 3 and 6 seconds on the clock', same(gaps(w), [0, 1000, 3000, 6000]), JSON.stringify(gaps(w)))
  }
  {
    const w = world({ install: ['fetch', 'fetch', 'fetch', 'fetch', 'fetch', 'ok'] })
    await w.ctl.page({ type: 'remoteStart' })
    check('it fails five times, then works: six calls, ends ready, nothing failed said on the way', w.installs().length === 6 && w.ctl.state().engine === 'ready' && quiet(w), String(w.installs().length))
    check('the five pauses were 1, 3, 6, 10 and 15 seconds on the clock', same(gaps(w), [0, 1000, 3000, 6000, 10000, 15000]), JSON.stringify(gaps(w)))
  }
  {
    const w = world({ install: 'fetch' })
    const p = w.raw.page({ type: 'remoteStart' })
    await w.clock.advance(LIMITS.slow - 1)
    check('every try fails at once: just before 30 seconds it is still the install step, not slow, five tries made', w.ctl.state().engine === 'installing' && w.ctl.state().setup.slow === false && w.installs().length === 5, String(w.installs().length))
    await w.clock.advance(2)
    check('30 seconds after the first try the state pushed says slow, while it waits for the sixth try', w.last().engine === 'installing' && w.last().setup.slow === true && w.installs().length === 5 && quiet(w), JSON.stringify(w.last().setup))
    await w.clock.run(p)
    check('then the sixth try fails and the failed screen comes', w.installs().length === 6 && w.ctl.state().engine === 'failed')
  }
  {
    const w = world({ install: 'fetch', limits: { retry: [10, 20] } })
    await w.ctl.page({ type: 'remoteStart' })
    check('the pauses come from the limits, so a test can change them: two pauses, three tries', same(gaps(w), [0, 10, 20]) && w.ctl.state().engine === 'failed')
  }
  {
    const w = world({ install: 'fail' })
    await w.ctl.page({ type: 'remoteStart' })
    const s = w.ctl.state()
    check('it always fails: six calls, then the failed screen with the last words and Try again',
      w.installs().length === 6 && s.engine === 'failed' && s.say.title === ra.SAY.failed.title && s.say.words === 'Failed to download the extension: connection reset.' && s.say.button === 'Try again', String(w.installs().length))
    check('and only now was failed shown', w.pushed.filter((x) => x.engine === 'failed').length >= 1 && w.pushed.slice(0, w.pushed.findIndex((x) => x.engine === 'failed')).every((x) => !x.say))
    await w.ctl.page({ type: 'remoteStart' })
    check('Try again starts the same round anew: six more calls', w.installs().length === 12 && w.ctl.state().engine === 'failed', String(w.installs().length))
  }
  {
    const w = world({ install: ['fetch', 'fetch', 'fetch', 'fetch', 'fetch', 'fail'] })
    await w.ctl.page({ type: 'remoteStart' })
    check('the words shown are those of the last failure, not the first', w.installs().length === 6 && w.ctl.state().say.words === 'Failed to download the extension: connection reset.', w.ctl.state().say && w.ctl.state().say.words)
  }
  {
    const w = world({ install: 'notListed' })
    const t0 = w.clock.now()
    await w.ctl.page({ type: 'remoteStart' })
    check('not in the store: one call, no pause, the screen as before', w.installs().length === 1 && w.clock.now() === t0 && w.ctl.state().engine === 'notListed' && w.ctl.state().say.text === ra.SAY.notListed.text)
  }
  {
    const w = world({ install: 'hang' })
    await w.ctl.page({ type: 'remoteStart' })
    const s = w.ctl.state()
    check('a try that ran into its time limit: one call, the time-limit screen as before', w.installs().length === 1 && s.engine === 'failed' && s.say.title === ra.SAY.timedOut.title && s.say.button === 'Try again', String(w.installs().length))
    check('and it waited the 180 seconds once, no more', w.clock.now() - V.now === LIMITS.install, String(w.clock.now() - V.now))
  }
  {
    const w = world({ install: ['fetch', 'fetch', 'fetch', 'ok'], limits: { retry: [20000, 20000, 20000] } })
    const p = w.raw.page({ type: 'remoteStart' })
    await w.clock.advance(10000)
    const mid = w.ctl.state()
    check('during a pause the state is still the install step', mid.engine === 'installing' && mid.stage === 'setup' && mid.setup.step === 0 && mid.setup.slow === false && w.installs().length === 1, JSON.stringify(mid.setup))
    await w.clock.advance(LIMITS.slow - 10000 - 1)
    check('the slow mark is not early, counted from the FIRST try', w.ctl.state().setup.slow === false && w.installs().length === 2)
    await w.clock.advance(2)
    check('and it comes 30 seconds after the first try began, though that moment falls inside a pause', w.ctl.state().setup.slow === true && w.last().setup && w.last().setup.slow === true && w.last().engine === 'installing' && w.installs().length === 2)
    await w.raw.page({ type: 'remoteStart' })
    check('a second press of the button while it tries again is ignored', w.installs().length === 2 && w.ctl.state().engine === 'installing', String(w.installs().length))
    await w.clock.run(p)
    check('and it still ends well, after four tries, with nothing failed said on the way', w.ctl.state().engine === 'ready' && quiet(w), JSON.stringify(w.pushed.map((x) => x.engine)))
  }
  {
    const w = world({ install: 'failButThere' })
    await w.ctl.page({ type: 'remoteStart' })
    check('Awaydesk shows up during a pause although the command threw: no further install call, and it goes on',
      w.installs().length === 1 && w.ctl.state().engine === 'ready' && w.ctl.state().firstTime && quiet(w), JSON.stringify([w.installs().length, w.ctl.state().engine]))
  }
  {
    const w = world({ install: 'fetch' })
    const p = w.raw.page({ type: 'remoteStart' })
    await w.clock.advance(500)
    check('the first try failed and the pause has begun', w.installs().length === 1 && w.ctl.state().engine === 'installing')
    await w.ctl.dispose()
    await w.clock.run(p)
    check('a controller disposed during a pause makes no further call of the install command, and no hello', w.installs().length === 1 && !w.ops().includes('act'), String(w.installs().length))
    await w.clock.advance(60000)
    check('and none later', w.installs().length === 1)
  }
  {
    const w = world({ installed: true, command: false, install: 'fail' })
    await w.ctl.ready()
    await w.ctl.page({ type: 'remoteStart' })
    check('the update of an Awaydesk that is there already is tried again too, and its failure is not taken for a good install',
      w.installs().length === 6 && w.ctl.state().engine === 'failed' && w.ctl.state().say.words === 'Failed to download the extension: connection reset.', w.ctl.state().engine)
  }
  {
    const w = world({ installed: true, engine: { min: 2, v: 2 }, install: ['fetch', 'ok'] })
    await w.ctl.ready()
    const before = w.pushed.length
    await w.ctl.page({ type: 'remoteStart' })
    check('the Switcher\'s own update is tried again too: then reload, with nothing failed said on the way',
      same(w.installs(), [ra.SWITCHER_ID, ra.SWITCHER_ID]) && w.ctl.state().engine === 'reload' && w.pushed.slice(before).every((x) => x.engine !== 'failed'), w.ctl.state().engine)
  }
  {
    const w = world({ installed: true, engine: { min: 2, v: 2 }, install: 'fetch' })
    await w.ctl.ready()
    await w.ctl.page({ type: 'remoteStart' })
    check('the Switcher\'s own update does not take the Awaydesk that is there for its own install: six tries, then failed', w.installs().length === 6 && w.ctl.state().engine === 'failed', w.ctl.state().engine)
  }

  console.log('\n-- Awaydesk too old, or the Switcher too old --')
  {
    const w = world({ installed: true, command: false })
    await w.ctl.ready()
    const s = w.ctl.state()
    check('Awaydesk 0.1.0 (no hidden command): Update Awaydesk', s.engine === 'tooOld' && s.update === 'awaydesk' && s.say.button === 'Update Awaydesk')
    w.setInstall('reload')
    await w.ctl.page({ type: 'remoteStart' })
    check('its button installs Awaydesk again (the update), then says reload', same(w.installs(), [ra.AWAYDESK_ID]) && w.ctl.state().engine === 'reload')
  }
  {
    const w = world({ installed: true, mine: { v: 2, min: 2, version: '9.0.0' } })
    await w.ctl.ready()
    check('an Awaydesk on an older contract than this Switcher needs: Update Awaydesk', w.ctl.state().engine === 'tooOld' && w.ctl.state().update === 'awaydesk')
    check('and nothing but hello was sent', same(w.calls().map((r) => r.op), ['hello']))
  }
  {
    const w = world({ installed: true, engine: { min: 2, v: 2 } })
    await w.ctl.ready()
    check('an Awaydesk that needs a newer Switcher: Update the Switcher', w.ctl.state().engine === 'tooOld' && w.ctl.state().update === 'switcher' && w.ctl.state().say.button === 'Update the Switcher')
    await w.ctl.page({ type: 'remoteStart' })
    check('its button installs the Switcher, then says reload', same(w.installs(), [ra.SWITCHER_ID]) && w.ctl.state().engine === 'reload')
  }
  {
    const w = world({ installed: true })
    w.engine.handle = () => new Promise(() => {})
    await w.ctl.ready()
    check('an Awaydesk that does not answer stops at the time limit: not answering', w.ctl.state().engine === 'failed' && w.ctl.state().say.title === ra.SAY.silent.title)
  }

  console.log('\n-- Mac and Linux --')
  for (const p of ['darwin', 'linux']) {
    const w = world({ platform: p })
    await w.ctl.ready()
    await w.ctl.open('tab')
    for (const m of [{ type: 'remoteStart' }, { type: 'remoteConnect' }, { type: 'remoteDisable', deleteRecord: true }]) await w.ctl.page(m)
    check(p + ': platform other, nothing but hello is ever called, nothing installed', w.ctl.state().platform === 'other' && w.ctl.state().engine === 'missing' &&
      w.ops().every((op) => op === 'hello') && w.installs().length === 0, JSON.stringify(w.executed))
  }
  {
    const w = world({ platform: 'linux', installed: true, engine: { state: V.states['ready-devices'] } })
    await w.ctl.ready()
    check('Awaydesk\'s platform wins over this host\'s', w.ctl.state().platform === 'windows' && w.ctl.state().engine === 'ready')
  }

  console.log('\n-- macOS: the same flow as on Windows once it is switched on (MAC_READY) --')
  check('Remote access on a Mac stays off until Awaydesk\'s Mac build is in the stores', ra.MAC_READY === false)
  {
    const w = world({ platform: 'darwin', installed: true, engine: { platform: 'mac', state: V.states['ready-devices'] } })
    await w.ctl.ready()
    check('switched off: Awaydesk saying it runs on a Mac still reads as not yet (other)', w.ctl.state().platform === 'other')
  }
  {
    const w = world({ platform: 'darwin', macReady: true })
    await w.ctl.ready()
    check('switched on: a Mac with no Awaydesk reads as mac, Awaydesk missing (Get started is offered)', w.ctl.state().platform === 'mac' && w.ctl.state().engine === 'missing')
    await w.ctl.open('tab')
    await w.ctl.page({ type: 'remoteStart' })
    check('and Get started installs Awaydesk, as on Windows', w.installs().length >= 1, JSON.stringify(w.executed.map((e) => e.id)))
  }
  {
    const w = world({ platform: 'darwin', macReady: true, installed: true, engine: { platform: 'mac', state: V.states['ready-devices'] } })
    await w.ctl.ready()
    await w.ctl.open('tab')
    check('switched on: Awaydesk on a Mac is ready, with its state read (devices and all)', w.ctl.state().platform === 'mac' && w.ctl.state().engine === 'ready' &&
      w.ops().includes('state'), JSON.stringify(w.ops()))
    const n = w.ops().length
    await w.ctl.page({ type: 'remoteConnect' })
    check('and the page\'s actions reach it, as on Windows', w.ops().length > n, JSON.stringify(w.ops()))
  }
  {
    const w = world({ platform: 'win32', macReady: true })
    await w.ctl.ready()
    check('Windows is unchanged with it on', w.ctl.state().platform === 'windows')
  }

  console.log('\n-- an SSH, WSL or Codespaces window: hello decides, not getExtension --')
  {
    const w = world({ platform: 'linux', remote: 'wsl', installed: true, elsewhere: true, engine: { state: V.states['ready-devices'] } })
    check('before the first look: finding Awaydesk, not Welcome', w.ctl.state().engine === 'checking')
    await w.ctl.ready()
    check('getExtension finds nothing, hello answers: ready, on Awaydesk\'s platform', w.ctl.state().engine === 'ready' && w.ctl.state().platform === 'windows' &&
      w.ctl.state().devices.length === 2 && !w.exts[ra.AWAYDESK_ID])
    await w.ctl.open('tab')
    check('and it is watched while the pop-up is open', w.engine.watching())
    await w.ctl.page({ type: 'remoteConnect' })
    check('and the actions reach it', w.engine.acts().includes('connect'))
  }
  {
    const w = world({ platform: 'linux', remote: 'ssh-remote' })
    await w.ctl.ready()
    check('nothing seen and "command not found": missing, with Get started offered (only hello can tell the other side\'s system)',
      w.ctl.state().engine === 'missing' && w.ctl.state().platform === 'windows')
  }
  {
    const w = world({ platform: 'linux', remote: 'wsl', elsewhere: true, engine: { state: V.states.new } })
    await w.ctl.page({ type: 'remoteStart' })
    check('Get started there installs Awaydesk and counts it as there once its hello answers, though getExtension never sees it',
      same(w.installs(), [ra.AWAYDESK_ID]) && w.ctl.state().engine === 'ready' && w.ctl.state().firstTime && !w.exts[ra.AWAYDESK_ID], JSON.stringify(w.ctl.state().engine))
  }
  {
    const w = world({ platform: 'linux', remote: 'wsl', elsewhere: true, engine: { state: V.states.new, platform: 'other' } })
    await w.ctl.page({ type: 'remoteStart' })
    check('installed there and its hello says it is not on Windows: platform other, nothing but hello', w.ctl.state().platform === 'other' &&
      w.ops().every((op) => op === 'hello'))
  }
  for (const name of ['ssh-remote', 'codespaces', 'dev-container', 'tunnel', 'wsl']) {
    const w = world({ platform: 'linux', remote: name, install: 'fail' })
    await w.ctl.ready()
    const before = w.ctl.state()
    await w.ctl.page({ type: 'remoteStart' })
    const s = w.ctl.state()
    check('a ' + name + ' window with no Awaydesk: Get started is offered (the local system cannot be told), and an install the editor refuses shows the editor\'s own words',
      before.engine === 'missing' && before.platform === 'windows' && s.engine === 'failed' && s.say.words === 'Failed to download the extension: connection reset.', JSON.stringify([before.engine, before.platform, s.engine]))
  }
  {
    const w = world({ platform: 'darwin', remote: 'ssh-remote' })
    await w.ctl.ready()
    check('a window on a Mac or Linux computer itself (no remote name) is told apart from a remote one: Welcome\'s Mac and Linux form', world({ platform: 'darwin' }).ctl.state().platform === 'other' && w.ctl.state().platform === 'windows')
  }
  {
    const w = world({ platform: 'linux', remote: 'wsl', elsewhere: true, command: false, install: 'never' })
    await w.ctl.page({ type: 'remoteStart' })
    check('installed there but never answering within the limit: reload', w.ctl.state().engine === 'reload')
  }
  {
    const w = world({ installed: true, command: false })
    await w.ctl.ready()
    check('getExtension sees it and "command not found": too old (Awaydesk 0.1.0)', w.ctl.state().engine === 'tooOld')
  }
  {
    const w = world({ installed: true, engine: { platform: 'other', state: V.states.new } })
    await w.ctl.ready()
    await w.ctl.page({ type: 'remoteStart' })
    check('an Awaydesk that says it is not on Windows: platform other, and only hello is sent', w.ctl.state().platform === 'other' && w.calls().every((r) => r.op === 'hello'))
  }

  console.log('\n-- ready: each message passed on as its action --')
  {
    const w = world({ installed: true, engine: { state: V.states['ready-devices'] } })
    await w.ctl.ready()
    const s = w.ctl.state()
    check('ready with the devices and the words made here', s.engine === 'ready' && s.devices.length === 2 && s.devices[0].when === 'Connected 3 days ago' && s.devices[0].kind === 'phone')
    const sent = [
      [{ type: 'remoteConnect' }, 'connect', {}],
      [{ type: 'remoteCancel' }, 'cancel', {}],
      [{ type: 'remoteAccess', on: false }, 'access', { on: false }],
      [{ type: 'remoteAccess', on: true }, 'access', { on: true }],
      [{ type: 'remoteRemove', id: 'dev-2' }, 'remove', { id: 'dev-2' }],
      [{ type: 'remoteDismiss' }, 'dismiss', {}],
      [{ type: 'remoteRun' }, 'run', {}],
      [{ type: 'remoteDetails' }, 'details', {}],
      [{ type: 'remoteReset' }, 'reset', {}],
      [{ type: 'remoteStart' }, 'start', {}],
      [{ type: 'remoteDisable', deleteRecord: true }, 'disable', { deleteRecord: true }],
    ]
    for (const [msg, action, args] of sent) {
      const before = w.calls().length
      const ok = await w.ctl.page(msg)
      const acts = w.calls().slice(before).filter((r) => r.op === 'act')
      check(msg.type + ' sends { op: act, action: ' + action + ', args } and nothing else', ok === true && acts.length === 1 && same(acts[0], { v: 1, op: 'act', action, args }), JSON.stringify(acts))
    }
    check('after Disable the page shows Disabling', w.ctl.state().stage === 'disabling' && w.ctl.state().disable.steps.includes('record'))
    const before = w.calls().length
    for (const m of [{ type: 'remoteNuke' }, { type: 'remoteRemove', id: 'dev-1', x: 1 }, { type: 'remoteAccess', on: 'no' }, { type: 'remoteRemove', id: 'dev-9' }]) {
      check('refused: ' + JSON.stringify(m), (await w.ctl.page(m)) === false)
    }
    check('nothing refused reached Awaydesk', w.calls().length === before)
  }
  {
    const w = world({ installed: true, engine: { state: V.states['ready-devices'] } })
    await w.ctl.ready()
    w.uninstall()
    await w.ctl.page({ type: 'remoteConnect' })
    check('Awaydesk uninstalled meanwhile: the action finds it gone and the state says missing', w.ctl.state().engine === 'missing' && w.ctl.state().devices.length === 0)
  }

  console.log('\n-- Awaydesk pushes --')
  {
    const w = world({ installed: true, engine: { state: V.states['ready-empty'] } })
    await w.ctl.ready()
    const n = w.pushed.length
    const asked = w.ops().length
    const a = w.ctl.changed({ v: 1, op: 'changed', state: V.states.notice })
    check('changed is answered ok at once, and nothing it carries is shown', same(a, { v: 1, ok: true }) && w.pushed.length === n)
    await w.ctl.idle()
    check('a push is only a hint: the Switcher asks Awaydesk for its state and shows that answer, not the pushed one',
      same(w.ops().slice(asked), ['state']) && w.last().notice === null && w.last().devices.length === 0, JSON.stringify(w.ops().slice(asked)))
    w.engine.setQuiet(V.states.notice)
    w.ctl.changed({ v: 1, op: 'changed', state: V.states['ready-empty'] })
    await w.ctl.idle()
    check('what Awaydesk answers is what the page gets', w.last().notice.name === 'iPad' && w.last().devices[1].when === 'Connected just now')
    const m = w.pushed.length
    w.ctl.changed({ v: 1, op: 'changed', state: V.states.notice })
    await w.ctl.idle()
    check('the same state again is not handed to the page again', w.pushed.length === m)
    const before = w.ops().length
    for (let i = 0; i < 20; i++) w.ctl.changed({ v: 1, op: 'changed', state: V.states.notice })
    await w.ctl.idle()
    check('twenty pushes at once: one ask, and one more for those that came meanwhile', w.ops().slice(before).length === 2, JSON.stringify(w.ops().slice(before)))
    const bad = [w.ctl.changed({ v: 1, op: 'changed' }), w.ctl.changed({ v: 1, op: 'changed', state: [] }), w.ctl.changed(null), w.ctl.changed({ v: 1, op: 'changed', state: { firstTime: { t: 'z'.repeat(ra.MAX_STATE_BYTES) } } })]
    const after = w.ops().length
    await w.ctl.idle()
    check('changed without a usable state: bad-request, nothing asked, and the page keeps what it had', bad.every((b) => b.error && b.error.code === 'bad-request') &&
      w.ops().length === after && w.last().notice.name === 'iPad')
  }
  {
    const w = world({})
    w.ctl.changed({ v: 1, op: 'changed', state: V.states.pairing })
    await w.ctl.idle()
    check('a push while Awaydesk is not installed (anyone can call the command): its hello is "not found", so missing, and no code is shown',
      w.ctl.state().engine === 'missing' && w.ctl.state().pairing === null && !w.pushed.some((x) => x.pairing))
  }
  {
    const w = world({ installed: true, command: false })
    w.ctl.changed({ v: 1, op: 'changed', state: V.states['ready-devices'] })
    await w.ctl.idle()
    check('a push from an Awaydesk without the command: not ready, nothing of the push shown', w.ctl.state().engine === 'tooOld' && w.ctl.state().devices.length === 0)
  }

  console.log('\n-- Awaydesk says "busy" --')
  {
    const w = world({ installed: true, engine: { state: V.states.disabling } })
    await w.ctl.ready()
    await w.ctl.open('tab')
    const r = await w.ctl.act('start', {}).then(() => w.ctl.state())
    check('an action answered "busy": the page shows Busy in another window', r.problem && r.problem.kind === 'elsewhere' && w.lines.some((l) => /busy/.test(l)))
    w.engine.finish()
    await w.ctl.idle()
    check('the next change from Awaydesk clears it', w.ctl.state().problem === null && w.ctl.state().stage === 'disabled')
    w.engine.setQuiet(V.states.disabling)
    await w.ctl.act('start', {})
    check('busy again', w.ctl.state().problem && w.ctl.state().problem.kind === 'elsewhere')
    await w.clock.advance(LIMITS.busy)
    check('a busy answer never outlives its time', !(w.ctl.state().problem && w.ctl.state().problem.kind === 'elsewhere'))
  }

  console.log('\n-- a Disable that did not finish: the problem reaches the page --')
  {
    const text = 'Disable Awaydesk did not finish: this PC\'s record on the Awaydesk service was not deleted. Try again to delete it.'
    const unfinished = Object.assign({}, V.states['disabled-kept'], { problem: { kind: 'service', text } })
    const c = ra.cleanState(unfinished)
    check('the checks keep the problem in the disabled stage, with its sentence', c.stage === 'disabled' && c.disabled.kept === true && same(c.problem, { kind: 'service', text }), JSON.stringify(c))
    const w = world({ installed: true, engine: { state: unfinished } })
    await w.ctl.ready()
    const s = w.ctl.state()
    check('the state the page gets in the disabled stage carries the problem', s.engine === 'ready' && s.stage === 'disabled' && s.problem && s.problem.kind === 'service' && s.problem.text === text, JSON.stringify(s.problem))
    check('and it is handed to the page', w.pushed.length > 0 && w.last().problem && w.last().problem.text === text)
    const before = w.calls().length
    check('Try again is the Disable message with the record left to Awaydesk', (await w.ctl.page({ type: 'remoteDisable', deleteRecord: false })) === true &&
      same(w.calls().slice(before).filter((r) => r.op === 'act').map((r) => [r.action, r.args]), [['disable', { deleteRecord: false }]]))
    const plain = ra.cleanState(V.states['disabled-kept'])
    check('a disabled stage with no problem has none', plain.problem === null)
  }

  console.log('\n-- watching while the pop-up is open, and every way it ends --')
  {
    const mk = async () => { const w = world({ installed: true, engine: { state: V.states['ready-devices'] } }); await w.ctl.ready(); return w }
    const watchCalls = (w) => w.calls().filter((r) => r.op === 'watch').map((r) => r.on)
    let w = await mk()
    await w.ctl.open('tab')
    check('opening the pop-up tells Awaydesk watch on', same(watchCalls(w), [true]) && w.engine.watching())
    await w.ctl.open('tab')
    check('opening it again tells it again (Awaydesk may have restarted)', same(watchCalls(w), [true, true]))
    await w.ctl.page({ type: 'remoteClose' }, 'tab')
    check('the page says it closed: watch off', same(watchCalls(w), [true, true, false]) && !w.engine.watching() && !w.ctl.watching())
    w = await mk()
    await w.ctl.open('tab')
    await w.ctl.open('sidebar')
    await w.ctl.close('tab')
    check('open in two pages, one hidden: still watching', w.engine.watching() && w.ctl.watching())
    await w.ctl.close('sidebar')
    check('the other one hidden or closed too: watch off', !w.engine.watching())
    w = await mk()
    await w.ctl.open('tab')
    await w.ctl.close()
    check('every page gone at once: watch off', !w.engine.watching() && !w.ctl.watching())
    w = await mk()
    await w.ctl.open('tab')
    await w.clock.advance(LIMITS.watch - 1)
    check('a pop-up that says nothing is still watched just before the time limit', w.engine.watching() && w.ctl.watching())
    await w.clock.advance(2)
    check('a pop-up that never says it closed stops being watched after the time limit', !w.engine.watching() && !w.ctl.watching())
    w = await mk()
    await w.ctl.open('tab')
    await w.clock.advance(LIMITS.renew - 1)
    check('watch on is not sent again before ' + LIMITS.renew / 1000 + ' seconds', same(watchCalls(w), [true]))
    await w.clock.advance(1)
    check('while the pop-up is open, watch on is sent again every ' + LIMITS.renew / 1000 + ' seconds (Awaydesk\'s lease is 90)', same(watchCalls(w), [true, true]))
    await w.clock.advance(LIMITS.renew * 2)
    check('and again, well inside the lease each time', same(watchCalls(w), [true, true, true, true]))
    await w.ctl.close('tab')
    await w.clock.advance(LIMITS.renew * 4)
    check('closed: watch off once, and nothing after it', same(watchCalls(w), [true, true, true, true, false]) && w.clock.pending() === 0)
    w = await mk()
    await w.ctl.open('tab')
    w.ctl.changed({ v: 1, op: 'changed', state: V.states['ready-devices'] })
    await w.clock.advance(LIMITS.renew / 2)
    w.ctl.changed({ v: 1, op: 'changed', state: V.states['ready-devices'] })
    await w.clock.advance(LIMITS.renew / 2)
    check('pushes and looks in between do not put the renewal off', watchCalls(w).length === 2)

    console.log('\n-- a watch on is never lost --')
    w = await mk()
    await w.ctl.open('tab')
    const realHandle = w.engine.handle
    w.engine.handle = (r) => (r && r.op === 'hello' ? new Promise(() => {}) : realHandle(r))
    await w.ctl.open('tab')
    check('hello stops answering while the pop-up is open: watch off is sent, not forgotten', w.ctl.state().engine === 'failed' && !w.engine.watching() && w.ctl.watchSent() === false,
      JSON.stringify(watchCalls(w)))
    w.engine.handle = realHandle
    await w.ctl.close('tab')
    check('and the close after it sends nothing more', same(watchCalls(w), [true, false]))
    w = await mk()
    await w.ctl.open('tab')
    const offFails = (h) => (r) => { if (r && r.op === 'watch' && r.on === false) throw new Error('busy for a moment'); return h(r) }
    const handle2 = w.engine.handle
    w.engine.handle = offFails(handle2)
    await w.ctl.close('tab')
    check('an off that fails is remembered', w.engine.watching() && w.ctl.watchSent() === true)
    w.engine.handle = handle2
    await w.clock.advance(LIMITS.renew)
    check('and sent again', !w.engine.watching() && w.ctl.watchSent() === false && same(watchCalls(w), [true, false, false]))
    w = await mk()
    await w.ctl.open('tab')
    w.engine.handle = offFails(w.engine.handle)
    await w.ctl.close('tab')
    await w.clock.advance(LIMITS.lease * 3)
    check('an off that keeps failing is tried until Awaydesk\'s lease has run out by itself, then left', w.ctl.watchSent() === false && w.clock.pending() === 0 &&
      watchCalls(w).filter((x) => x === false).length <= Math.ceil(LIMITS.lease / LIMITS.renew) + 1, JSON.stringify(watchCalls(w)))
    w = await mk()
    await w.ctl.open('tab')
    w.uninstall()
    await w.ctl.look()
    check('Awaydesk uninstalled while watched: the off goes out and "command not found" counts as done', w.ctl.watchSent() === false && w.ctl.state().engine === 'missing')
    w = await mk()
    await w.ctl.open('tab')
    const handle3 = w.engine.handle
    w.engine.handle = offFails((r) => (r && r.op === 'hello' ? new Promise(() => {}) : handle3(r)))
    await w.ctl.look()
    check('a failed hello and a failed off: the watch is still known to be on', w.engine.watching() && w.ctl.watchSent() === true)
    w.engine.handle = handle3
    await w.ctl.dispose()
    check('shutting down then still ends the watch', !w.engine.watching())

    console.log('\n-- the view hidden and shown again --')
    w = await mk()
    await w.ctl.open('tab')
    await w.ctl.hide('tab')
    check('the view hidden with the pop-up open: watch off', !w.engine.watching() && w.ctl.popupOpen())
    await w.ctl.show('tab')
    check('shown again with the pop-up still open: watch on again', w.engine.watching() && same(watchCalls(w), [true, false, true]))
    await w.ctl.ready('tab')
    check('the page loaded afresh (its pop-up is gone): watch off', !w.engine.watching() && !w.ctl.popupOpen())
    await w.ctl.show('tab')
    check('shown with no pop-up open: nothing sent', same(watchCalls(w), [true, false, true, false]))
    w = await mk()
    await w.ctl.open('tab')
    await w.ctl.dispose()
    check('the Switcher shutting down ends the watch', !w.engine.watching())
    w = await mk()
    await w.ctl.close('tab')
    check('a close with nothing open sends nothing', watchCalls(w).length === 0)
  }
  {
    const w = world({})
    await w.ctl.open('tab')
    await w.ctl.page({ type: 'remoteStart' })
    check('a pop-up opened before Awaydesk existed is watched once Awaydesk is ready', w.engine.watching())
  }

  console.log('\n-- the hidden command passes changed and open on, after the contract\'s checks --')
  {
    const remoteAccess = require('../lib/remote-access')
    const seen = []
    const h = remoteAccess.handler({
      side: 'switcher', version: '1.6.0',
      ops: { changed: (r) => { seen.push(r.op); return { v: 1, ok: true } }, open: async () => { throw new Error('boom') }, hello: () => 'never' },
    })
    check('hello is still answered at once by the contract', h({ op: 'hello' }).version === '1.6.0')
    check('changed reaches its op', same(await h({ v: 1, op: 'changed', state: {} }), { v: 1, ok: true }) && same(seen, ['changed']))
    const b = await h({ v: 1, op: 'open', reason: 'x' })
    check('an op that throws answers a "failed" error object', b.error && b.error.code === 'failed')
    const bad = [h({ op: 'changed' }), h({ v: 0, op: 'changed' }), h({ v: 1, op: 'act' }), h(null), h('changed')]
    check('a request the contract refuses never reaches an op', bad.every((x) => x && x.error) && seen.length === 1, JSON.stringify(bad))
    const odd = remoteAccess.handler({ side: 'switcher', version: '1', ops: { changed: () => 'not an answer' } })
    check('an op that gives no contract answer becomes "failed"', (await odd({ v: 1, op: 'changed' })).error.code === 'failed')
    const none = remoteAccess.handler({ side: 'switcher', version: '1' })
    check('without ops the later ops are still "not yet"', none({ v: 1, op: 'changed' }).error.code === 'not-yet')
  }

  console.log('\n-- the 1.5.4 page\'s support is gone --')
  check('nothing of the old phone button is left in the controller', ra.legacy === undefined &&
    !/awaydesk\.pair|extension\.open|modeFor/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'remoteaccess.js'), 'utf8')))

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  finished = true
  process.exit(failed ? 1 : 0)
}

process.on('exit', (code) => { if (!finished && code === 0) { console.log('FAIL the run ended before its last check'); process.exitCode = 1 } })
let finished = false
main().then(() => { finished = true }, (e) => { console.error(e); process.exit(1) })
