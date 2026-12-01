'use strict'
const contract = require('../lib/remote-contract')

const ARGS = {
  start: {}, connect: {}, cancel: {}, reset: {}, dismiss: {}, run: {}, details: {},
  remove: { id: 'string' },
  access: { on: 'boolean' },
  disable: { deleteRecord: 'boolean' },
}

function clone(x) { return JSON.parse(JSON.stringify(x)) }
function isPlain(x) { return !!x && typeof x === 'object' && !Array.isArray(x) }

function resolveVectors(raw) {
  const v = clone(raw)
  const fill = (x) => {
    if (Array.isArray(x)) return x.map(fill)
    if (!isPlain(x)) return x
    if (x.$firstTime === true) return clone(v.firstTime)
    if (typeof x.$state === 'string') return fill(clone(raw.states[x.$state]))
    const o = {}
    for (const k of Object.keys(x)) o[k] = fill(x[k])
    return o
  }
  const states = {}
  for (const k of Object.keys(raw.states)) states[k] = fill(raw.states[k])
  v.states = states
  v.awaydesk = raw.awaydesk.map((r) => Object.assign({}, r, { request: fill(r.request), answer: fill(r.answer) }))
  v.switcher = raw.switcher.map((r) => Object.assign({}, r, { request: fill(r.request), answer: fill(r.answer) }))
  return v
}

function createEngine(o) {
  const opt = o || {}
  let s = clone(opt.state)
  const log = []
  let watching = false
  let detailsOpened = 0
  const version = opt.version || '0.2.0'
  const myV = opt.v || contract.CONTRACT
  const myMin = opt.min || contract.MIN_OTHER

  const fail = (code, text) => ({ v: myV, error: { code, text } })
  function changed() { if (typeof opt.push === 'function') opt.push(clone(s)) }

  function checkArgs(action, args) {
    if (!Object.prototype.hasOwnProperty.call(ARGS, action) || !isPlain(args)) return false
    const want = ARGS[action]
    const keys = Object.keys(args)
    if (action === 'start') return keys.every((k) => k === 'agreed' && typeof args[k] === 'string')
    if (keys.length !== Object.keys(want).length) return false
    return keys.every((k) => Object.prototype.hasOwnProperty.call(want, k) && typeof args[k] === want[k])
  }

  function act(action, args) {
    const running = s.stage === 'setup' || s.stage === 'disabling'
    if (running && (action === 'start' || action === 'disable')) return fail(contract.ERRORS.busy, 'Another operation is running.')
    if (action === 'start') {
      if (s.stage === 'disabled' && s.disabled && s.disabled.kept) {
        s.stage = 'setup'
        s.disabled = null
        s.setup = { steps: ['start'], step: 0, slow: false }
      } else if (s.stage === 'new' || s.stage === 'disabled') {
        if (!s.firstTime || args.agreed !== String(s.firstTime.version)) return fail(contract.ERRORS.badRequest, 'Starting a new PC carries agreed: the version of the first-time text.')
        s.stage = 'setup'
        s.disabled = null
        s.seen = s.firstTime ? String(s.firstTime.version) : s.seen
        s.setup = { steps: ['install', 'pc', 'certificate'], step: 1, slow: false }
      } else if (s.stage === 'ready' && !s.pairing) {
        s.pairing = { url: 'https://example.invalid/pair#k2', qr: ['101', '010', '101'], expiresAt: (opt.now ? opt.now() : Date.now()) + 300000 }
      }
    } else if (action === 'connect') {
      s.pairing = { url: 'https://example.invalid/pair#k3', qr: ['101', '010', '101'], expiresAt: (opt.now ? opt.now() : Date.now()) + 300000 }
    } else if (action === 'cancel') {
      s.pairing = null
    } else if (action === 'remove') {
      if (!s.devices.some((d) => d.id === args.id)) return fail(contract.ERRORS.badRequest, 'There is no device ' + args.id + '.')
      s.devices = s.devices.filter((d) => d.id !== args.id)
    } else if (action === 'access') {
      s.access = args.on
    } else if (action === 'reset') {
      s.devices = []
      s.pairing = null
      s.notice = null
    } else if (action === 'disable') {
      s.stage = 'disabling'
      s.pairing = null
      s.disable = { steps: args.deleteRecord ? ['devices', 'access', 'record', 'stop'] : ['devices', 'access', 'stop'], step: 0 }
      s.deleteRecord = args.deleteRecord
    } else if (action === 'dismiss') {
      s.notice = null
    } else if (action === 'run') {
      s.problem = { kind: 'notRunning', starting: true }
    } else if (action === 'details') {
      detailsOpened++
    }
    changed()
    return { v: myV, accepted: true }
  }

  function handle(req) {
    log.push(clone(req === undefined ? null : req))
    if (!isPlain(req) || typeof req.op !== 'string') return fail(contract.ERRORS.badRequest, 'A request is an object with an op.')
    if (req.op === 'hello') return { v: myV, min: myMin, version, platform: opt.platform || 'windows' }
    if (!Number.isInteger(req.v) || req.v < 1) return fail(contract.ERRORS.badRequest, 'A request carries v.')
    if (req.v < myMin) return fail(contract.ERRORS.tooOld, 'Too old.')
    if (req.op === 'state') return { v: myV, state: publicState() }
    if (req.op === 'watch') {
      if (typeof req.on !== 'boolean') return fail(contract.ERRORS.badRequest, 'watch carries on.')
      watching = req.on
      return { v: myV, ok: true }
    }
    if (req.op === 'act') {
      if (!checkArgs(req.action, req.args)) return fail(contract.ERRORS.badRequest, 'Not an action with its arguments.')
      return act(req.action, req.args)
    }
    return fail(contract.ERRORS.unknownOp, 'There is no op called ' + req.op + '.')
  }

  function publicState() {
    const p = clone(s)
    delete p.deleteRecord
    return p
  }

  function finish() {
    if (s.stage === 'setup') {
      s.stage = 'ready'
      s.setup = null
      s.access = true
      s.problem = null
    } else if (s.stage === 'disabling') {
      s.stage = 'disabled'
      s.disabled = { kept: !s.deleteRecord }
      s.disable = null
      s.devices = []
      s.access = false
    }
    changed()
  }

  return {
    handle,
    finish,
    state: publicState,
    set: (next) => { s = clone(next); changed() },
    setQuiet: (next) => { s = clone(next) },
    log,
    acts: () => log.filter((r) => isPlain(r) && r.op === 'act').map((r) => r.action),
    actCalls: () => log.filter((r) => isPlain(r) && r.op === 'act').map((r) => ({ action: r.action, args: r.args })),
    ops: () => log.map((r) => (isPlain(r) ? r.op : null)),
    watching: () => watching,
    detailsOpened: () => detailsOpened,
  }
}

function at(obj, dotted) {
  let x = obj
  for (const k of dotted.split('.')) {
    if (x === null || x === undefined) return undefined
    x = x[k]
  }
  return x
}

function answerMatches(got, want, free) {
  if (!isPlain(got) || !isPlain(want)) return false
  const g = clone(got)
  const w = clone(want)
  for (const k of free || []) {
    if (typeof g[k] !== 'string') return false
    delete g[k]
    delete w[k]
  }
  if (isPlain(w.error)) {
    if (!isPlain(g.error) || typeof g.error.text !== 'string') return false
    g.error.text = ''
    w.error.text = ''
  }
  return JSON.stringify(sortKeys(g)) === JSON.stringify(sortKeys(w))
}

function sortKeys(x) {
  if (Array.isArray(x)) return x.map(sortKeys)
  if (!isPlain(x)) return x
  const o = {}
  for (const k of Object.keys(x).sort()) o[k] = sortKeys(x[k])
  return o
}

function expectMet(state, expect) {
  for (const k of Object.keys(expect || {})) {
    const want = expect[k]
    const got = at(state, k)
    if (want === '$null') { if (got !== null && got !== undefined) return k } else if (want === '$notNull') { if (got === null || got === undefined) return k } else if (JSON.stringify(got) !== JSON.stringify(want)) return k
  }
  return null
}

module.exports = { createEngine, resolveVectors, answerMatches, expectMet, at, sortKeys }
