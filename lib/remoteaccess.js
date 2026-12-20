'use strict'
const contract = require('./remote-contract')

const MAC_READY = false
const SUPPORTED = Object.freeze(['windows', 'mac'])

const AWAYDESK_ID = contract.EXTENSIONS.awaydesk
const SWITCHER_ID = contract.EXTENSIONS.switcher
const INSTALL_COMMAND = 'workbench.extensions.installExtension'
const RELOAD_COMMAND = 'workbench.action.reloadWindow'

const LIMITS = Object.freeze({
  call: 15000,
  install: 180000,
  appear: 30000,
  probe: 2000,
  slow: 30000,
  watch: 30 * 60000,
  renew: 30000,
  lease: 90000,
  busy: 60000,
  retry: Object.freeze([1000, 3000, 6000, 10000, 15000]),
})

const ENGINES = Object.freeze(['checking', 'missing', 'installing', 'notListed', 'failed', 'reload', 'tooOld', 'ready'])
const STAGES = Object.freeze(['new', 'setup', 'ready', 'disabling', 'disabled'])
const SETUP_STEPS = Object.freeze(['install', 'pc', 'certificate', 'start'])
const DISABLE_STEPS = Object.freeze(['devices', 'access', 'record', 'stop'])
const KINDS = Object.freeze(['phone', 'tablet', 'computer'])
const PROBLEMS = Object.freeze(['unreachable', 'refused', 'notRunning', 'service', 'elsewhere'])

const MAX_STATE_BYTES = 256 * 1024
const MAX_TEXT = 500
const MAX_POINTS = 10
const MAX_VERSION = 20
const MAX_URL = 2000
const MAX_QR = 200
const MAX_DEVICES = 200

const PAGE = Object.freeze({
  remoteOpen: { action: null, args: {} },
  remoteClose: { action: null, args: {} },
  remoteStart: { action: 'start', args: {}, optional: { agreed: 'version' } },
  remoteConnect: { action: 'connect', args: {} },
  remoteCancel: { action: 'cancel', args: {} },
  remoteRemove: { action: 'remove', args: { id: 'id' } },
  remoteAccess: { action: 'access', args: { on: 'boolean' } },
  remoteReset: { action: 'reset', args: {} },
  remoteDisable: { action: 'disable', args: { deleteRecord: 'boolean' } },
  remoteDismiss: { action: 'dismiss', args: {} },
  remoteRun: { action: 'run', args: {} },
  remoteDetails: { action: 'details', args: {} },
})

const SAY = Object.freeze({
  notListed: { title: 'Not in the store yet', text: 'Awaydesk is not in your editor\'s store yet. Try again later.', button: 'Try again' },
  failed: { title: 'Awaydesk could not be installed', text: 'Your editor said:', button: 'Try again' },
  timedOut: { title: 'Awaydesk could not be installed', text: 'The install did not finish in time.', button: 'Try again' },
  silent: { title: 'Awaydesk is not answering', text: 'Reload this window, then try again.', button: 'Try again' },
  reload: { title: 'Reload to finish', text: 'Awaydesk is installed. Reload this window to start using Remote access.', button: 'Reload window' },
  updateAwaydesk: { title: 'Update Awaydesk', text: 'This Awaydesk is too old for Remote access in this Switcher. Update it to continue.', button: 'Update Awaydesk' },
  updateSwitcher: { title: 'Update the Switcher', text: 'Awaydesk needs a newer Switcher for Claude Code. Update it to continue.', button: 'Update the Switcher' },
})

function isPlain(x) { return !!x && typeof x === 'object' && !Array.isArray(x) }
function str(x, max) { return typeof x === 'string' && x.length <= max ? x : null }
function num(x) { return typeof x === 'number' && Number.isFinite(x) ? x : null }
function oneOf(x, list, dflt) { return list.includes(x) ? x : dflt }

function connectedWords(at, now) {
  if (num(at) === null || num(now) === null) return null
  const mins = Math.floor(Math.max(0, now - at) / 60000)
  if (mins < 1) return 'Connected just now'
  if (mins < 60) return 'Connected ' + mins + (mins === 1 ? ' minute ago' : ' minutes ago')
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return 'Connected ' + hrs + (hrs === 1 ? ' hour ago' : ' hours ago')
  const days = Math.floor(hrs / 24)
  if (days === 1) return 'Connected yesterday'
  return 'Connected ' + days + ' days ago'
}

const ID_RE = /^[A-Za-z0-9._:+/=-]{1,128}$/

function checkPage(msg, knownIds) {
  if (!isPlain(msg) || typeof msg.type !== 'string' || !Object.prototype.hasOwnProperty.call(PAGE, msg.type)) return null
  const spec = PAGE[msg.type]
  const want = Object.keys(spec.args)
  const may = spec.optional ? Object.keys(spec.optional) : []
  const keys = Object.keys(msg).filter((k) => k !== 'type')
  const given = keys.filter((k) => may.includes(k))
  if (keys.length - given.length !== want.length || !keys.every((k) => want.includes(k) || may.includes(k))) return null
  const args = {}
  for (const k of given) {
    if (typeof msg[k] !== 'string' || !msg[k] || msg[k].length > MAX_VERSION) return null
    args[k] = msg[k]
  }
  for (const k of want) {
    const v = msg[k]
    if (spec.args[k] === 'boolean') { if (typeof v !== 'boolean') return null } else if (spec.args[k] === 'id') {
      if (typeof v !== 'string' || !ID_RE.test(v)) return null
      if (Array.isArray(knownIds) && !knownIds.includes(v)) return null
    }
    args[k] = v
  }
  return { type: msg.type, action: spec.action, args }
}

function cleanState(s) {
  if (!isPlain(s)) return null
  let size
  try { size = JSON.stringify(s).length } catch { return null }
  if (size > MAX_STATE_BYTES) return null
  const out = blankState()
  out.platform = oneOf(s.platform, ['windows', 'mac', 'other'], 'windows')
  out.stage = oneOf(s.stage, STAGES, 'new')
  out.seen = typeof s.seen === 'boolean' ? s.seen : str(s.seen, MAX_VERSION)
  out.firstTime = cleanFirstTime(s.firstTime)
  if (isPlain(s.setup) && Array.isArray(s.setup.steps)) {
    const steps = s.setup.steps.filter((x) => SETUP_STEPS.includes(x)).slice(0, SETUP_STEPS.length)
    const step = Number.isInteger(s.setup.step) && s.setup.step >= 0 && s.setup.step <= steps.length ? s.setup.step : 0
    if (steps.length) out.setup = { steps, step, slow: s.setup.slow === true }
  }
  if (isPlain(s.disable) && Array.isArray(s.disable.steps)) {
    const steps = s.disable.steps.filter((x) => DISABLE_STEPS.includes(x)).slice(0, DISABLE_STEPS.length)
    const step = Number.isInteger(s.disable.step) && s.disable.step >= 0 && s.disable.step <= steps.length ? s.disable.step : 0
    if (steps.length) out.disable = { steps, step }
  }
  if (isPlain(s.disabled)) out.disabled = { kept: s.disabled.kept === true }
  if (isPlain(s.problem) && PROBLEMS.includes(s.problem.kind)) {
    const p = { kind: s.problem.kind }
    if (p.kind === 'refused') p.retryAt = num(s.problem.retryAt)
    if (p.kind === 'notRunning' && s.problem.starting === true) p.starting = true
    if (p.kind === 'service') p.text = str(s.problem.text, 500) || ''
    out.problem = p
  }
  out.access = s.access === true
  if (Array.isArray(s.devices)) {
    const seen = new Set()
    for (const d of s.devices.slice(0, MAX_DEVICES)) {
      if (!isPlain(d) || typeof d.id !== 'string' || !ID_RE.test(d.id) || seen.has(d.id)) continue
      seen.add(d.id)
      out.devices.push({ id: d.id, name: str(d.name, 120) || '', connectedAt: num(d.connectedAt), kind: oneOf(d.kind, KINDS, 'computer') })
    }
  }
  if (isPlain(s.pairing) && pairingUrl(s.pairing.url)) {
    out.pairing = { url: s.pairing.url, qr: qrRows(s.pairing.qr), expiresAt: num(s.pairing.expiresAt) }
  }
  if (isPlain(s.notice) && typeof s.notice.name === 'string') out.notice = { name: s.notice.name.slice(0, 120) }
  return out
}

function cleanFirstTime(f) {
  if (!isPlain(f) || typeof f.version !== 'string' || !f.version || f.version.length > MAX_VERSION) return null
  const text = (x) => str(x, MAX_TEXT)
  const pair = (x) => (isPlain(x) && text(x.bold) !== null && text(x.text) !== null ? { bold: x.bold, text: x.text } : null)
  return {
    version: f.version,
    title: text(f.title),
    lead: text(f.lead),
    points: Array.isArray(f.points) ? f.points.slice(0, MAX_POINTS).map(pair).filter(Boolean) : [],
    notAnthropic: pair(f.notAnthropic),
    more: text(f.more),
    tick: text(f.tick),
    button: text(f.button),
  }
}

function pairingUrl(u) {
  if (typeof u !== 'string' || u.length > MAX_URL || !/^https:\/\//.test(u) || /[\s\u0000-\u001f\u007f]/.test(u)) return false
  let p
  try { p = new URL(u) } catch { return false }
  return p.protocol === 'https:' && !!p.hostname && !p.username && !p.password
}

function qrRows(qr) {
  if (!Array.isArray(qr) || qr.length > MAX_QR) return []
  const n = qr.length
  return qr.every((r) => typeof r === 'string' && r.length === n && /^[01]*$/.test(r)) ? qr.slice() : []
}

function blankState() {
  return {
    v: contract.CONTRACT, platform: 'windows', engine: 'missing', stage: 'new', seen: null, firstTime: null,
    setup: null, disable: null, disabled: null, problem: null, access: false, devices: [], pairing: null, notice: null,
  }
}

function agreed(s) {
  if (!isPlain(s) || !isPlain(s.firstTime)) return false
  if (s.seen === true) return true
  return typeof s.seen === 'string' && s.seen !== '' && typeof s.firstTime.version === 'string' && s.seen === s.firstTime.version
}

function readable(ft) {
  return isPlain(ft) && typeof ft.version === 'string' && ft.version !== '' && Array.isArray(ft.points) &&
    ft.points.some((x) => isPlain(x) && typeof x.bold === 'string' && typeof x.text === 'string')
}

function needsTick(s) {
  return isPlain(s) && !agreed(s) && newPc(s)
}

function newPc(s) {
  return isPlain(s) && (s.stage === 'new' || (s.stage === 'disabled' && !(isPlain(s.disabled) && s.disabled.kept === true)))
}

function create(deps) {
  const d = deps || {}
  const lim = Object.assign({}, LIMITS, d.limits || {})
  const log = typeof d.log === 'function' ? d.log : () => {}
  const now = typeof d.now === 'function' ? d.now : () => Date.now()
  const timers = d.timers || { set: (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t }, clear: (t) => clearTimeout(t) }
  const mine = d.mine || contract.hello(d.version || '')

  let engine = null
  let reason = null
  let editorWords = null
  let theirs = null
  let aw = null
  let installing = null
  let installedHere = false
  let looking = null
  let asking = null
  let askAgain = false
  let busyAt = null
  let starting = false
  let pressed = false
  let shownText = null
  let lastPushed = ''
  let slowTimer = null
  const popups = new Set()
  const hidden = new Set()
  let watchOn = false
  let offFailed = false
  let watchSeq = 0
  let lastOnAt = 0
  let renewTimer = null
  let watchTimer = null
  let disposed = false

  const macReady = typeof d.macReady === 'boolean' ? d.macReady : MAC_READY
  function system(p) { return p === 'windows' || (p === 'mac' && macReady) ? p : 'other' }
  function works() { return SUPPORTED.includes(platform()) }
  function platformHere() {
    let p = ''
    try { p = d.platform() } catch { p = '' }
    return system(p === 'win32' ? 'windows' : p === 'darwin' ? 'mac' : 'other')
  }
  function remoteWindow() {
    try { return !!(d.remoteName && d.remoteName()) } catch { return false }
  }
  function installed() {
    try { return !!(d.getExtension && d.getExtension(AWAYDESK_ID)) } catch { return false }
  }
  function platform() {
    if (theirs && ['windows', 'mac', 'other'].includes(theirs.platform)) return system(theirs.platform)
    if (remoteWindow()) return 'windows'
    return platformHere()
  }
  function engineNow() {
    if (installing) return 'installing'
    if (engine) return engine
    return installed() || remoteWindow() ? 'checking' : 'missing'
  }
  function showing() {
    for (const p of popups) if (!hidden.has(p)) return true
    return false
  }

  function state() {
    const s = aw ? JSON.parse(JSON.stringify(aw)) : blankState()
    s.v = contract.CONTRACT
    s.platform = platform()
    s.engine = engineNow()
    if (s.engine !== 'ready') {
      s.setup = null
      s.pairing = null
      s.notice = null
    }
    if (installing) {
      s.stage = 'setup'
      s.setup = { steps: ['install', 'pc', 'certificate'], step: 0, slow: now() - installing.startedAt >= lim.slow }
    }
    if (reason && SAY[reason] && (s.engine === 'notListed' || s.engine === 'failed' || s.engine === 'reload' || s.engine === 'tooOld')) {
      s.say = Object.assign({}, SAY[reason])
      if (reason === 'failed') s.say.words = editorWords || ''
    }
    if (s.engine === 'tooOld') s.update = reason === 'updateSwitcher' ? 'switcher' : 'awaydesk'
    if (busyAt !== null && s.engine === 'ready' && !s.problem && now() - busyAt < lim.busy) s.problem = { kind: 'elsewhere' }
    if (aw && !needsTick(aw)) pressed = false
    if (pressed && s.engine === 'ready' && SUPPORTED.includes(s.platform) && needsTick(s)) s.waiting = true
    if (s.engine === 'ready' && readable(s.firstTime)) shownText = s.firstTime.version
    const t = now()
    s.devices = s.devices.map((x) => Object.assign({}, x, { when: connectedWords(x.connectedAt, t) }))
    return s
  }

  function push(force) {
    if (disposed) return
    let s
    try { s = state() } catch (e) { log('remote access: state: ' + (e && e.message)); return }
    const j = JSON.stringify(s)
    if (!force && j === lastPushed) return
    lastPushed = j
    try { if (typeof d.push === 'function') d.push(s) } catch (e) { log('remote access: push: ' + (e && e.message)) }
  }

  function limited(fn, ms) {
    let t = null
    return Promise.race([
      Promise.resolve().then(fn),
      new Promise((resolve, reject) => {
        t = timers.set(() => { const e = new Error('No answer within ' + Math.round(ms / 1000) + ' seconds.'); e.timedOut = true; reject(e) }, ms)
      }),
    ]).finally(() => timers.clear(t))
  }

  async function call(op, fields) {
    const req = contract.request(op, fields)
    try {
      const answer = await limited(() => d.execute(contract.COMMANDS.awaydesk, req), lim.call)
      return { answer }
    } catch (e) {
      return { error: e, notFound: !(e && e.timedOut) && contract.isNotFound(e) }
    }
  }

  function words(e) { return String((e && e.message) || e || '').slice(0, 300) }

  function forget() { theirs = null; aw = null }

  function look() {
    if (looking) return looking
    looking = (async () => {
      try { await lookNow() } finally { looking = null }
    })()
    return looking
  }

  async function lookNow() {
    const h = await call('hello')
    if (h.error) {
      forget()
      if (h.notFound && installed()) { engine = installedHere ? 'reload' : 'tooOld'; reason = installedHere ? 'reload' : 'updateAwaydesk' } else if (h.notFound) {
        engine = installedHere ? 'reload' : 'missing'
        reason = installedHere ? 'reload' : null
      } else { engine = 'failed'; reason = 'silent' }
      if (engine !== 'missing') log('remote access: hello: ' + words(h.error))
      await syncWatch()
      return
    }
    const v = contract.verdict(mine, h.answer)
    if (v === contract.VERDICTS.updateOther || v === contract.VERDICTS.updateMe) {
      forget()
      engine = 'tooOld'
      reason = v === contract.VERDICTS.updateOther ? 'updateAwaydesk' : 'updateSwitcher'
      await syncWatch()
      return
    }
    if (v !== contract.VERDICTS.fine) {
      forget()
      engine = 'failed'
      reason = 'silent'
      log('remote access: hello: not a hello answer')
      await syncWatch()
      return
    }
    theirs = h.answer
    reason = null
    if (system(theirs.platform) === 'other') { aw = null; engine = 'ready'; await syncWatch(); return }
    await readState()
  }

  async function readState() {
    const r = await call('state')
    const s = !r.error && contract.isAnswer(r.answer) && !contract.isError(r.answer) ? cleanState(r.answer.state) : null
    if (!s) {
      if (r.notFound && !installed()) { forget(); engine = 'missing'; reason = null } else {
        engine = 'failed'
        reason = 'silent'
        log('remote access: state: ' + (r.error ? words(r.error) : contract.isError(r.answer) ? r.answer.error.code : 'not a state'))
      }
      await syncWatch()
      return
    }
    aw = s
    engine = 'ready'
    reason = null
    await syncWatch()
  }

  async function answers() {
    const h = await call('hello')
    return !h.error && contract.isHello(h.answer)
  }

  function appear(ms) {
    if (installed()) return Promise.resolve(true)
    return new Promise((resolve) => {
      let sub = null
      let t = null
      let probe = null
      let done = false
      const end = (ok) => {
        if (done) return
        done = true
        timers.clear(t)
        timers.clear(probe)
        try { if (sub) sub.dispose() } catch {  }
        resolve(ok)
      }
      const tryHello = async () => {
        probe = null
        const hello = await answers()
        if (done) return
        if (hello) end(true)
        else probe = timers.set(tryHello, lim.probe)
      }
      try { sub = d.onDidChange ? d.onDidChange(() => { if (installed()) end(true) }) : null } catch { sub = null }
      t = timers.set(() => end(installed()), ms)
      if (installed()) end(true)
      else tryHello()
    })
  }

  async function runInstall(id, fresh) {
    const pauses = Array.isArray(lim.retry) ? lim.retry : []
    for (let n = 0; ; n++) {
      try {
        await limited(() => d.execute(INSTALL_COMMAND, id), lim.install)
        return true
      } catch (e) {
        const again = n < pauses.length && !disposed && !(e && e.timedOut) && !contract.isNotFound(e)
        log('remote access: install ' + id + ': ' + words(e) + (again ? ' (tried again in ' + Math.round(pauses[n] / 1000) + ' s)' : ''))
        if (!again) throw e
      }
      await new Promise((resolve) => { timers.set(resolve, pauses[n]) })
      if (disposed) return null
      if (fresh && (installed() || await answers())) {
        log('remote access: install ' + id + ': it is there after all')
        return true
      }
      if (disposed) return null
    }
  }

  async function install(id) {
    const fresh = id === AWAYDESK_ID && engine !== 'tooOld'
    installing = { id, startedAt: now() }
    reason = null
    editorWords = null
    push()
    timers.clear(slowTimer)
    slowTimer = timers.set(() => push(), lim.slow)
    try {
      try {
        if ((await runInstall(id, fresh)) === null) return false
      } catch (e) {
        installing = null
        if (e && e.timedOut) { engine = 'failed'; reason = 'timedOut' } else if (contract.isNotFound(e)) { engine = 'notListed'; reason = 'notListed' } else {
          engine = 'failed'
          reason = 'failed'
          editorWords = words(e)
        }
        return false
      }
      if (id === SWITCHER_ID) {
        installing = null
        engine = 'reload'
        reason = 'reload'
        return false
      }
      installedHere = true
      const there = await appear(lim.appear)
      installing = null
      if (!there) { forget(); engine = 'reload'; reason = 'reload'; return false }
      await look()
      return engine === 'ready'
    } finally {
      installing = null
      timers.clear(slowTimer)
      slowTimer = null
    }
  }

  function wanted() { return showing() && engine === 'ready' && works() }

  function armRenew(fn) {
    timers.clear(renewTimer)
    renewTimer = timers.set(() => { renewTimer = null; fn() }, lim.renew)
  }

  async function syncWatch(again) {
    if (disposed) return
    if (wanted()) {
      if (watchOn && !again && !offFailed) {
        if (!renewTimer) armRenew(() => { syncWatch(true).catch(() => {}) })
        return
      }
      armRenew(() => { syncWatch(true).catch(() => {}) })
      offFailed = false
      watchOn = true
      lastOnAt = now()
      watchSeq++
      const r = await call('watch', { on: true })
      if (r.error || contract.isError(r.answer)) log('remote access: watch: ' + (r.error ? words(r.error) : r.answer.error.code))
      return
    }
    timers.clear(renewTimer)
    renewTimer = null
    if (!watchOn) return
    if (now() - lastOnAt >= lim.lease) { watchOn = false; offFailed = false; return }
    const seq = ++watchSeq
    const r = await call('watch', { on: false })
    if (seq !== watchSeq || wanted()) return
    if (r.notFound || (!r.error && !contract.isError(r.answer))) { watchOn = false; offFailed = false; return }
    offFailed = true
    log('remote access: watch off: ' + (r.error ? words(r.error) : r.answer.error.code))
    armRenew(() => { syncWatch().catch(() => {}) })
  }

  function armWatchLimit() {
    timers.clear(watchTimer)
    watchTimer = timers.set(() => { popups.clear(); hidden.clear(); watchTimer = null; syncWatch().catch(() => {}) }, lim.watch)
  }

  function startArgs(s, version) {
    if (!newPc(s) || !readable(s.firstTime)) return {}
    if (version !== undefined) return { agreed: version }
    return agreed(s) ? { agreed: s.firstTime.version } : {}
  }

  async function start(version) {
    if (starting || installing) return
    starting = true
    try {
      if (engine === 'reload') {
        try { await d.execute(RELOAD_COMMAND) } catch (e) { log('remote access: reload window: ' + words(e)) }
        return
      }
      if (engine === 'tooOld') {
        const id = reason === 'updateSwitcher' ? SWITCHER_ID : AWAYDESK_ID
        const ok = await install(id)
        if (ok && aw && agreed(aw)) await act('start', startArgs(aw))
        return
      }
      await look()
      if (engine === 'missing') {
        if (!works()) return
        const ok = await install(AWAYDESK_ID)
        if (ok && aw && agreed(aw)) await act('start', startArgs(aw))
        else if (ok) pressed = true
        return
      }
      if (engine !== 'ready' || !works()) return
      if (!aw || (needsTick(aw) && version === undefined)) {
        log('remote access: start waits for the first-time text to be agreed to')
        pressed = true
        return
      }
      if (newPc(aw) && version !== undefined && !(readable(aw.firstTime) && version === shownText && version === aw.firstTime.version)) {
        log('remote access: start refused, the text agreed to is not the one that was shown')
        return
      }
      await act('start', startArgs(aw, version))
    } finally {
      starting = false
      push()
    }
  }

  async function act(action, args) {
    if (engine !== 'ready' || !works()) { log('remote access: ' + action + ' skipped, Awaydesk is not ready'); return null }
    busyAt = null
    const r = await call('act', { action, args })
    if (r.error) {
      log('remote access: ' + action + ': ' + words(r.error))
      if (r.notFound) await look()
      return null
    }
    if (contract.isError(r.answer)) {
      log('remote access: ' + action + ': ' + words(r.answer.error.code + ' ' + r.answer.error.text))
      if (r.answer.error.code === contract.ERRORS.busy) busyAt = now()
    }
    await refresh()
    return r.answer
  }

  async function page(msg, from) {
    const ids = aw ? aw.devices.map((x) => x.id) : []
    const m = checkPage(msg, ids)
    if (!m) return false
    const who = typeof from === 'string' && from ? from : 'page'
    if (m.type === 'remoteOpen') { await open(who); return true }
    if (m.type === 'remoteClose') { await close(who); return true }
    if (m.action === 'start') { await start(m.args.agreed); return true }
    await act(m.action, m.args)
    push()
    return true
  }

  async function open(from) {
    const who = from || 'page'
    popups.add(who)
    hidden.delete(who)
    busyAt = null
    armWatchLimit()
    push(true)
    const told = watchOn
    await look()
    if (told) await syncWatch(true)
    push(true)
  }

  async function close(from) {
    if (from === undefined) { popups.clear(); hidden.clear() } else { popups.delete(from); hidden.delete(from) }
    if (!popups.size) { timers.clear(watchTimer); watchTimer = null }
    await syncWatch()
  }

  async function hide(from) {
    if (!popups.has(from)) return
    hidden.add(from)
    await syncWatch()
  }

  async function show(from) {
    if (!hidden.has(from)) return
    hidden.delete(from)
    await syncWatch()
  }

  function refresh() {
    if (asking) { askAgain = true; return asking }
    asking = (async () => {
      try {
        do {
          askAgain = false
          if (looking) await looking
          if (theirs && engine === 'ready' && system(theirs.platform) !== 'other') await readState()
          else await look()
        } while (askAgain && !disposed)
      } finally { asking = null }
      push()
    })()
    return asking
  }

  function changed(req) {
    if (!isPlain(req) || cleanState(req.state) === null) return contract.failure(contract.ERRORS.badRequest, 'changed carries a state object.')
    busyAt = null
    refresh().catch((e) => log('remote access: ' + (e && e.message)))
    return { v: contract.CONTRACT, ok: true }
  }

  async function idle() {
    for (let i = 0; i < 10 && (asking || looking); i++) await (asking || looking)
  }

  async function ready(from) {
    if (from && popups.has(from)) await close(from)
    push(true)
    if (!installing) { await look(); push() }
  }

  async function dispose() {
    disposed = true
    timers.clear(slowTimer)
    timers.clear(watchTimer)
    timers.clear(renewTimer)
    popups.clear()
    hidden.clear()
    if (watchOn) { watchOn = false; await call('watch', { on: false }) }
  }

  return {
    state, push, look, start, act, page, open, close, hide, show, changed, ready, dispose, idle,
    watching: () => showing(),
    popupOpen: () => popups.size > 0,
    watchSent: () => watchOn,
    knownIds: () => (aw ? aw.devices.map((x) => x.id) : []),
  }
}

module.exports = {
  MAC_READY, SUPPORTED, AWAYDESK_ID, SWITCHER_ID, INSTALL_COMMAND, RELOAD_COMMAND, LIMITS, ENGINES, STAGES, SETUP_STEPS, DISABLE_STEPS, KINDS, PROBLEMS, PAGE, SAY,
  MAX_STATE_BYTES, connectedWords, checkPage, cleanState, blankState, agreed, readable, needsTick, newPc, create,
}
