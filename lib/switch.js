const os = require('os')
const path = require('path')

const activity = require('./activity')
const fsx = require('./fsx')
const locks = require('./locks')
const { applyPreferences } = require('./preferences')
const profiles = require('./profiles')
const store = require('./store')
const tracker = require('./tracker')
const usage = require('./usage')

const ROUNDS = 3

const HELD_RETRY_MS = 5000

function shown(file, home) {
  if (!file) return 'a file of Claude Code\'s'
  const rel = path.relative(home || os.homedir(), file)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? '~/' + rel.split(path.sep).join('/') : file
}

function failure(code, message, cause) {
  const e = new Error(message)
  e.code = code
  if (cause) e.cause = cause
  return e
}

async function lockAccounts(root, names, opts) {
  const held = []
  for (const n of [...new Set(names.filter(Boolean))].sort()) {
    const release = await locks.acquire(root, tracker.accountLock(n),
      { waitMs: (opts && opts.waitMs) || 45000, staleMs: tracker.LOCK_STALE_MS })
    if (!release) {
      held.forEach((r) => r())
      return null
    }
    held.push(release)
  }
  return held
}

function cacheMixed(root, active) {
  try { return require('./logins').listInUse(root).some((u) => u.name && u.name !== active) } catch { return false }
}

function logSwitch(root, from, to, by, facts) {
  try {
    const label = (n) => (n ? store.displayOf(root, n).label : undefined)
    activity.record(root, Object.assign({}, facts, { kind: 'switch', by, from: from || undefined, fromLabel: label(from), to, toLabel: label(to) }),
      { key: 'switch:' + by + ':' + to + ':' + Date.now() + ':' + Math.random().toString(36).slice(2, 8) })
  } catch {  }
}

async function switchAccount(root, name, opts) {
  const o = opts || {}
  try { return await switchOnce(root, name, o) } catch (e) {
    if (!e || e.code !== 'EHELD') throw tidy(e, o)
    if (e.putBack === false) throw damaged(name, e, o)
    if (e.previousKept === false) throw tidy(heldFailure(name, e, o, ' is held by another program (' + heldWhy(e) + ')'), o)
    const what = shown(e.file, o.home)
    const retryMs = typeof o.heldRetryMs === 'number' ? o.heldRetryMs : HELD_RETRY_MS
    say(o, 'switch to "' + name + '": ' + what + ' is held by another program (' + heldWhy(e) + '); trying again in ' + Math.round(retryMs / 1000) + ' s')
    if (typeof o.onHeld === 'function') { try { o.onHeld({ file: what, path: e.file || null, retryMs }) } catch {  } }
    await new Promise((resolve) => setTimeout(resolve, retryMs))
    try { return await switchOnce(root, name, o) } catch (e2) {
      if (!e2 || e2.code !== 'EHELD') throw tidy(e2, o)
      if (e2.putBack === false) throw damaged(name, e2, o)
      throw tidy(heldFailure(name, e2, o, ' is still held by another program (' + heldWhy(e2) + ')'), o)
    }
  }
}

function heldFailure(name, e, o, why) {
  const what = shown(e.file, o.home)
  say(o, 'switch to "' + name + '": ' + what + why + '; not switched')
  const kept = e.previousKept !== false
  return failure('HELD', 'Another program is holding ' + what + ' open, so it can\'t be changed right now' +
    (kept ? '. Your previous login is still in place' : ' (' + e.message + ')') + '. Try again in a minute; there is no need to reload the window.', e)
}

function damaged(name, e, o) {
  const what = shown(e.file, o.home)
  const copy = e.copy ? shown(e.copy, o.home) : null
  say(o, 'switch to "' + name + '": ' + what + ' may be damaged (' + heldWhy(e) + ')' + (copy ? '; what it held before: ' + copy : '') +
    (e.temp ? '; the new content: ' + shown(e.temp, o.home) : '') + '; not switched, not tried again')
  return tidy(failure('DAMAGED', what + ' may be damaged: another program held it open, a write into it went wrong, and what it held ' +
    'couldn\'t be put back.' + (copy ? ' A copy of what it held is in ' + copy + '.' : '') +
    (e.previousKept === false ? ' The previous login could not be put back either.' : ' Your previous login is still in place.'), e), o)
}

function tidy(e, o) {
  if (e && typeof e.message === 'string') { try { e.message = fsx.tildeIn(e.message, o && o.home) } catch {  } }
  return e
}

function heldWhy(e) {
  const c = (x) => (x && (x.code || fsx.tildeIn(x.message))) || '?'
  return 'rename ' + c(e.renameError) + ', in place ' + c(e.inPlaceError)
}

function say(o, text) {
  if (typeof o.log === 'function') { try { o.log(text) } catch {  } }
}

async function switchOnce(root, name, o) {
  const paths = o.home ? { home: o.home } : undefined
  const lock = o.lock || ((names) => lockAccounts(root, names))
  if (!profiles.exists(root, name)) throw failure('NOTSAVED', 'There is no saved account "' + name + '".')
  if (profiles.pinningOnly(root, name)) throw failure('PINNINGONLY', '"' + name + '" is used for pinning only. Sign it in again to switch to it.')
  const whoIsLive = () => {
    const sure = profiles.activeProfileSure(root, paths)
    if (!sure && typeof o.log === 'function') {
      const line = profiles.activeProfile(root, paths)
      if (line) { try { o.log('switch to "' + name + '": the live login may not be "' + line + '"\'s (a pinned chat may have written its account line); not saved as it') } catch {  } }
    }
    return sure
  }
  let active = whoIsLive()
  if (active === name) return { switched: false, from: active, to: name }
  const writtenBack = () => { try { return !!require('./logins').writtenBackOf(root, paths) } catch { return false } }
  if (!active && !o.withoutSaving && profiles.hasCurrentLogin(paths) && !writtenBack()) {
    throw failure('UNSAVED', 'The account Claude Code is using now isn\'t saved in the switcher, and switching would replace its login.')
  }
  let held = null
  for (let round = 0; round < ROUNDS; round++) {
    held = await lock([name, active])
    if (!held) throw failure('BUSY', 'A background login renewal did not finish. Try again in a minute.')
    const now = profiles.activeProfileSure(root, Object.assign({}, paths, { wasSure: active }))
    if (now === active) break
    held.forEach((r) => r())
    held = null
    active = now
    if (active === name) return { switched: false, from: active, to: name }
  }
  if (!held) throw failure('MOVING', 'The live account kept changing in another window. Try again.')
  let applied
  try {
    const moving = require('./logins').settleMoveLocked(root, name, paths)
    if (moving.action === 'error') throw failure('BUSY', 'Its login is being moved to pinning. Try again in a minute.')
    if (profiles.pinningOnly(root, name)) throw failure('PINNINGONLY', '"' + name + '" is used for pinning only. Sign it in again to switch to it.')
    let back = null
    try { back = require('./logins').writtenBackOf(root, paths) } catch (e) {
      if (active) {
        if (typeof o.log === 'function') {
          try { o.log('switch to "' + name + '": the live login could not be read (' + (e && e.message) + '); stopped, nothing changed') } catch {  }
        }
        const err = failure('CAPTURE', 'The login Claude Code is using now couldn\'t be saved to "' + active + '" first. ' +
          (e && e.message) + ' Nothing was changed.', e)
        err.account = active
        throw err
      }
    }
    if (back && typeof o.log === 'function') {
      try { o.log('switch to "' + name + '": the live login is the pinning login of "' + back.name + '", written back by a chat; not saved' + (active ? ' as "' + active + '"' : '')) } catch {  }
    }
    if (active && !back && profiles.hasCurrentLogin(paths)) {
      try {
        const r = profiles.putBackIdentity(root, paths)
        if (r && typeof o.log === 'function') o.log(identityPutBackLine(r))
        if (r && r.inPlace) say(o, 'switch to "' + name + '": ' + fsx.inPlaceLine('~/.claude.json', r.copy, o.home))
      } catch (e) {
        if (typeof o.log === 'function') { try { o.log('switch to "' + name + '": ~/.claude.json\'s account could not be put back (' + (e && e.message) + ')') } catch {  } }
      }
      let kept = null
      try { kept = profiles.capture(root, active, paths) } catch (e) {
        const err = failure('CAPTURE', 'The login Claude Code is using now couldn\'t be saved to "' + active + '" first. ' +
          (e && e.message) + ' Nothing was changed.', e)
        err.account = active
        throw err
      }
      if (kept && kept.kept && typeof o.log === 'function') {
        try { o.log('switch to "' + name + '": the saved login of "' + active + '" ends later than the live one (a renewal not written live yet); kept, not saved over') } catch {  }
      }
    }
    usage.rememberClaudeCache(root, o.home || null, { skipClaude: o.skipClaudeCache === undefined ? cacheMixed(root, active) : !!o.skipClaudeCache })
    applied = profiles.apply(root, name, paths)
  } finally {
    held.forEach((r) => r())
  }
  for (const w of (applied && applied.heldWritten) || []) say(o, 'switch to "' + name + '": ' + fsx.inPlaceLine(shown(w.file, o.home), w.copy, o.home))
  applyPreferences(root, name, Object.assign({}, paths, { log: o.log }))
  const by = store.LIVE_BY.includes(o.by) ? o.by : 'hub'
  if (typeof o.log === 'function') { try { o.log('switch to "' + name + '": ' + by) } catch {  } }
  try { store.recordLive(root, name, undefined, by) } catch {  }
  logSwitch(root, active, name, by, o.activity)
  return { switched: true, from: active, to: name, email: (applied && applied.email) || null }
}

function identityPutBackLine(r) {
  return '~/.claude.json named ' + (r.fromName ? '"' + r.fromName + '"' : 'another account') + ' while the live login is "' + r.name +
    '"\'s (a chat on a pinning login started): put "' + r.name + '" back'
}

module.exports = { switchAccount, lockAccounts, identityPutBackLine, HELD_RETRY_MS }
