const cp = require('child_process')
const fs = require('fs')

const TIMEOUT_MS = 15000
const QUICK_TIMEOUT_MS = 5000

const SECURITY_BIN = fs.existsSync('/usr/bin/security') ? '/usr/bin/security' : 'security'
const STDIN_LIMIT = 4032

class KeychainError extends Error {
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}

const OSASCRIPT_BIN = '/usr/bin/osascript'

function defaultRunner(args, input, timeout, bin) {
  return cp.spawnSync(bin || SECURITY_BIN, args, {
    input, encoding: 'utf8', timeout: timeout || TIMEOUT_MS, windowsHide: true,
  })
}

let runner = defaultRunner

function defaultAsyncRunner(args, input, timeout, bin) {
  return new Promise((resolve) => {
    let child = null
    try {
      child = cp.execFile(bin || SECURITY_BIN, args, { encoding: 'utf8', timeout: timeout || TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (!err) { resolve({ status: 0, stdout, stderr }); return }
        if (typeof err.code === 'number') resolve({ status: err.code, stdout, stderr })
        else if (typeof err.code === 'string') resolve({ status: null, stdout, stderr, error: { code: err.code, message: err.message } })
        else resolve({ status: null, stdout, stderr, error: { code: err.killed ? 'ETIMEDOUT' : 'EUNKNOWN', message: err.message } })
      })
    } catch (e) { resolve({ status: null, stdout: '', stderr: '', error: { code: (e && e.code) || 'EUNKNOWN', message: e && e.message } }) }
    if (child && child.stdin) { try { child.stdin.end(input === undefined ? undefined : input) } catch {  } }
  })
}

let asyncRunner = null

function runAsync(args, input, timeout, bin) {
  if (asyncRunner) return Promise.resolve().then(() => asyncRunner(args, input, timeout, bin))
  if (runner !== defaultRunner) return new Promise((resolve, reject) => setImmediate(() => { try { resolve(runner(args, input, timeout, bin)) } catch (e) { reject(e) } }))
  return defaultAsyncRunner(args, input, timeout, bin)
}

const BY_STATUS = { 0: 'ok', 44: 'absent', 36: 'locked', 37: 'no-keychain', 50: 'no-keychain', 45: 'duplicate', 128: 'canceled' }

function classify(r) {
  if (r.error) {
    if (r.error.code === 'ENOENT') return 'no-keychain'
    return r.error.code === 'ETIMEDOUT' ? 'timeout' : 'error'
  }
  if (Number.isInteger(r.status) && BY_STATUS[r.status]) return BY_STATUS[r.status]
  const text = String(r.stderr || '').toLowerCase()
  if (text.includes('no default keychain') || text.includes('default keychain could not be found') ||
    text.includes('keychain could not be found') || text.includes('no such keychain')) return 'no-keychain'
  if (text.includes('interaction is not allowed') || text.includes('locked')) return 'locked'
  if (text.includes('already exists')) return 'duplicate'
  if (text.includes('could not be found')) return 'absent'
  if (text.includes('cancel')) return 'canceled'
  return r.status === 0 ? 'ok' : 'error'
}

function fail(kind, r) {
  const detail = String((r && (r.stderr || (r.error && r.error.message))) || '').trim()
  switch (kind) {
    case 'locked':
      return new KeychainError(kind, 'The macOS login Keychain is locked. Unlock it (log out and ' +
        'back in, or open Keychain Access) and try again.')
    case 'canceled':
      return new KeychainError(kind, 'Keychain access was denied. When macOS asks, choose ' +
        '"Always Allow", then try again.')
    case 'timeout':
      return new KeychainError(kind, 'The macOS Keychain did not answer in time. If it asked for your ' +
        'password or for access, answer it and try again.')
    default:
      return new KeychainError(kind, 'Keychain error' +
        (r && r.status !== undefined && r.status !== null ? ' (security exited ' + r.status + ')' : '') +
        (detail ? ': ' + detail : ''))
  }
}

function parseModified(text) {
  const m = /"mdat"<timedate>=\S*\s+"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z/.exec(text || '')
  if (!m) return 0
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
}

function find(service, account, opts) {
  const secret = !!(opts && opts.secret)
  const args = ['find-generic-password', '-a', account, '-s', service]
  if (secret) args.push('-w')
  return foundOf(runner(args, undefined, secret ? TIMEOUT_MS : QUICK_TIMEOUT_MS), secret)
}

async function findAsync(service, account, opts) {
  const secret = !!(opts && opts.secret)
  const args = ['find-generic-password', '-a', account, '-s', service]
  if (secret) args.push('-w')
  return foundOf(await runAsync(args, undefined, secret ? TIMEOUT_MS : QUICK_TIMEOUT_MS), secret)
}

function foundOf(r, secret) {
  const kind = classify(r)
  if (kind === 'absent' || kind === 'no-keychain') return { state: kind }
  if (kind !== 'ok') throw fail(kind, r)
  if (secret) return { state: 'present', value: String(r.stdout || '').replace(/\r?\n$/, '') }
  return { state: 'present', modifiedMs: parseModified(String(r.stdout || '') + String(r.stderr || '')) }
}

function assertSafe(label, v) {
  if (typeof v !== 'string' || !v || /["\\\r\n]/.test(v)) {
    throw new KeychainError('error', 'Refusing to use ' + label + ' ' + JSON.stringify(v) + ' with the keychain.')
  }
}

function write(service, account, value, update) {
  assertSafe('service', service)
  assertSafe('account', account)
  const hex = Buffer.from(String(value), 'utf8').toString('hex')
  const u = update ? ' -U' : ''
  const line = 'add-generic-password' + u + ' -a "' + account + '" -s "' + service + '" -X "' + hex + '"\n'
  if (line.length > STDIN_LIMIT) throw tooLong(value)
  const r = runner(['-i'], line)
  return { kind: classify(r), r }
}

function fits(service, account, value, slack) {
  const bytes = Buffer.byteLength(String(value), 'utf8') + Math.max(0, slack || 0)
  const fixed = 'add-generic-password -U -a "" -s "" -X ""\n'.length + String(account).length + String(service).length
  return fixed + 2 * bytes <= STDIN_LIMIT
}

const JXA = [
  "ObjC.import('Foundation'); ObjC.import('Security');",
  'function run(argv) {',
  "  if (argv[0] !== 'write' && argv[0] !== 'probe') return JSON.stringify({ ok: false, step: 'mode' });",
  "  var ok = typeof $.SecItemAdd === 'function' && typeof $.SecAccessCreate === 'function' && typeof $.SecTrustedApplicationCreateFromPath === 'function';",
  "  if (!ok) return JSON.stringify({ ok: false, step: 'bridge' });",
  '  var data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;',
  '  var req = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);',
  '  var value = $.NSData.alloc.initWithBase64EncodedStringOptions($(req.value), 0);',
  "  if (!value || value.isNil()) return JSON.stringify({ ok: false, step: 'value' });",
  '  var old = req.old ? $.NSData.alloc.initWithBase64EncodedStringOptions($(req.old), 0) : null;',
  "  if (req.old && (!old || old.isNil())) return JSON.stringify({ ok: false, step: 'value' });",
  '  var app = Ref();',
  "  var st = $.SecTrustedApplicationCreateFromPath('/usr/bin/security', app);",
  "  if (st !== 0) return JSON.stringify({ ok: false, step: 'app', status: st });",
  '  var access = Ref();',
  '  st = $.SecAccessCreate($(req.service), $.NSArray.arrayWithObject(app[0]), access);',
  "  if (st !== 0) return JSON.stringify({ ok: false, step: 'access', status: st });",
  '  function add(v) {',
  '    var q = $.NSMutableDictionary.dictionary;',
  '    q.setObjectForKey($.kSecClassGenericPassword, $.kSecClass);',
  '    q.setObjectForKey($(req.service), $.kSecAttrService);',
  '    q.setObjectForKey($(req.account), $.kSecAttrAccount);',
  '    q.setObjectForKey($(req.service), $.kSecAttrLabel);',
  '    q.setObjectForKey(access[0], $.kSecAttrAccess);',
  '    q.setObjectForKey(v, $.kSecValueData);',
  '    return $.SecItemAdd(q, null);',
  '  }',
  "  var del = $.NSTask.launchedTaskWithLaunchPathArguments('/usr/bin/security', $(['delete-generic-password', '-a', req.account, '-s', req.service]));",
  '  del.waitUntilExit;',
  '  var ds = del.terminationStatus;',
  "  if (ds !== 0 && ds !== 44) return JSON.stringify({ ok: false, step: 'delete', status: ds });",
  '  st = add(value);',
  "  if (st === 0) return JSON.stringify({ ok: true, step: 'add', status: 0 });",
  '  var back = old ? add(old) : null;',
  "  return JSON.stringify({ ok: false, step: 'add', status: st, restored: back === 0 });",
  '}',
].join('\n')

const PROBE_SERVICE = 'Claude Switcher long-login check'
const PROBE_VALUE = 'claude-switcher-probe'

let longOk = null
const LONG_RECHECK_MS = 10 * 60 * 1000

const b64 = (v) => Buffer.from(String(v), 'utf8').toString('base64')

function osa(mode, input, timeout) {
  const r = runner(['-l', 'JavaScript', '-e', JXA, mode], input || '', timeout || TIMEOUT_MS, OSASCRIPT_BIN)
  let said = null
  try { said = JSON.parse(String((r && r.stdout) || '').trim()) } catch { said = null }
  return { r, said }
}

function longWrites(account) {
  if (longOk && (longOk.ok || Date.now() - longOk.at < LONG_RECHECK_MS)) return longOk.ok
  let ok = false
  const acct = typeof account === 'string' && account && !/["\\\r\n]/.test(account) ? account : 'claude-code-user'
  try {
    const { r, said } = osa('probe', JSON.stringify({ service: PROBE_SERVICE, account: acct, value: b64(PROBE_VALUE) }), QUICK_TIMEOUT_MS)
    if (!r.error && r.status === 0 && said && said.ok === true) {
      const back = runner(['find-generic-password', '-a', acct, '-s', PROBE_SERVICE, '-w'], undefined, QUICK_TIMEOUT_MS)
      ok = classify(back) === 'ok' && String(back.stdout || '').replace(/\r?\n$/, '') === PROBE_VALUE
    }
  } catch { ok = false }
  try { runner(['delete-generic-password', '-a', acct, '-s', PROBE_SERVICE], undefined, QUICK_TIMEOUT_MS) } catch {  }
  longOk = { ok, at: Date.now() }
  return ok
}

function canSet(service, account, value, slack) {
  return fits(service, account, value, slack) || longWrites(account)
}

function tooLong(value) {
  return new KeychainError('too-long', 'This login is too large to hand to the macOS Keychain safely (about ' +
    Math.ceil(Buffer.byteLength(String(value), 'utf8') / 1024) + ' KB: sign-ins to MCP servers are kept with it). ' +
    'Nothing was written. Sign out of MCP servers you no longer use in Claude Code (/mcp), then try again.')
}

function putBack(service, account, old) {
  try {
    if (find(service, account).state !== 'absent') return true
    if (fits(service, account, old)) return write(service, account, old, true).kind === 'ok'
    const { r, said } = osa('write', JSON.stringify({ service, account, value: b64(old) }))
    return !r.error && !!(said && said.ok === true)
  } catch { return false }
}

function writeLong(service, account, value) {
  assertSafe('service', service)
  assertSafe('account', account)
  if (!longWrites(account)) throw tooLong(value)
  const before = find(service, account, { secret: true })
  let old = before.state === 'present' ? before.value : null
  if (old !== null && /^(?:[0-9a-fA-F]{2})+$/.test(old)) {
    try { const t = Buffer.from(old, 'hex').toString('utf8'); JSON.parse(t); old = t } catch {  }
  }
  const req = { service, account, value: b64(value) }
  if (old !== null) req.old = b64(old)
  const { r, said } = osa('write', JSON.stringify(req))
  if (!r.error && r.status === 0 && said && said.ok === true) return
  const back = old === null || (said && said.restored === true) || putBack(service, account, old)
  const lost = back ? '' : ' The login that was there could not be put back.'
  if (r.error) { const e = fail(classify(r), r); e.message += lost; throw e }
  const st = said && Number(said.status)
  const kind = st === -25308 ? 'locked' : st === -128 ? 'canceled' : st === -25294 || st === -25307 ? 'no-keychain' : 'error'
  const e = kind === 'error'
    ? new KeychainError('error', 'The macOS Keychain did not take the login (' + ((said && said.step) || 'osascript') +
      (said && said.status !== undefined ? ' ' + said.status : r.status ? ', exit ' + r.status : '') + ').')
    : fail(kind, r)
  e.message += lost
  throw e
}

function set(service, account, value) {
  if (!fits(service, account, value)) return writeLong(service, account, value)
  const { kind, r } = write(service, account, value, true)
  if (kind !== 'ok') throw fail(kind, r)
}

function add(service, account, value) {
  const { kind, r } = write(service, account, value, false)
  if (kind === 'ok' || kind === 'duplicate') return kind
  throw fail(kind, r)
}

function remove(service, account) {
  const r = runner(['delete-generic-password', '-a', account, '-s', service])
  const kind = classify(r)
  if (kind === 'ok') return true
  if (kind === 'absent' || kind === 'no-keychain') return false
  throw fail(kind, r)
}

module.exports = {
  find, findAsync, set, add, remove, classify, parseModified, KeychainError, STDIN_LIMIT, SECURITY_BIN, OSASCRIPT_BIN,
  fits, canSet, longWrites,
  _test: {
    setRunner(fn) { runner = fn || defaultRunner; longOk = null },
    setAsyncRunner(fn) { asyncRunner = fn || null },
    JXA, PROBE_SERVICE, PROBE_VALUE,
  },
}
