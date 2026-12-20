const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const keychain = require('./keychain')
const fsx = require('./fsx')

const FILE = '.credentials.json'
const SERVICE_BASE = 'Claude Code'
const SERVICE_SUFFIX = '-credentials'
const FALLBACK_ACCOUNT = 'claude-code-user'
const ACCOUNT_RE = /^[a-zA-Z0-9._-]+$/

function platform(opts) { return (opts && opts.platform) || process.platform }
function env(opts) { return (opts && opts.env) || process.env }
function home(opts) { return (opts && opts.home) || os.homedir() }

function usesKeychain(opts) { return platform(opts) === 'darwin' }

function secureStorageDir(configDir, opts) {
  if (configDir) return undefined
  const e = env(opts)
  return e.CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined ? e.CLAUDE_SECURESTORAGE_CONFIG_DIR : e.CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR
}

function storageDir(configDir, opts) {
  const ssd = secureStorageDir(configDir, opts)
  if (ssd !== undefined) return ssd || path.join(home(opts), '.claude')
  return configDir || path.join(home(opts), '.claude')
}

function filePath(configDir, opts) { return path.join(storageDir(configDir, opts), FILE) }

function service(configDir, opts) {
  const ssd = secureStorageDir(configDir, opts)
  const isDefault = ssd !== undefined ? !ssd : !configDir
  const input = ssd !== undefined ? ssd : (configDir || path.join(home(opts), '.claude'))
  const tail = isDefault ? ''
    : '-' + crypto.createHash('sha256').update(input.normalize('NFC')).digest('hex').substring(0, 8)
  return SERVICE_BASE + SERVICE_SUFFIX + tail
}

function account(opts) {
  let n
  try { n = env(opts).USER || os.userInfo().username } catch { n = FALLBACK_ACCOUNT }
  return n && ACCOUNT_RE.test(n) ? n : FALLBACK_ACCOUNT
}

function parseValue(raw) {
  const text = String(raw || '').trim()
  if (!text) return null
  try { return JSON.parse(text) } catch {  }
  if (/^(?:[0-9a-fA-F]{2})+$/.test(text)) {
    try { return JSON.parse(Buffer.from(text, 'hex').toString('utf8')) } catch {  }
  }
  return null
}

function readFile(configDir, opts) {
  try { return JSON.parse(fs.readFileSync(filePath(configDir, opts), 'utf8')) } catch { return null }
}

function writeFile(configDir, obj, opts) {
  return fsx.writeFileAtomic(filePath(configDir, opts), JSON.stringify(obj), { mode: 0o600, forceMode: true, inPlace: true })
}

function removeFile(configDir, opts) {
  try { fs.rmSync(filePath(configDir, opts), { force: true }); return true } catch { return false }
}

function fileModified(configDir, opts) {
  try { return fs.statSync(filePath(configDir, opts)).mtimeMs } catch { return 0 }
}

function read(configDir, opts) {
  if (usesKeychain(opts)) {
    const hit = keychain.find(service(configDir, opts), account(opts), { secret: true })
    if (hit.state === 'present') {
      const v = parseValue(hit.value)
      if (v) return v
    }
  }
  return readFile(configDir, opts)
}

function write(configDir, obj, opts) {
  if (!usesKeychain(opts)) {
    return { where: 'file', inPlace: writeFile(configDir, obj, opts).inPlace }
  }

  const svc = service(configDir, opts)
  const acct = account(opts)
  const before = keychain.find(svc, acct)
  if (before.state === 'no-keychain') {
    return { where: 'file', inPlace: writeFile(configDir, obj, opts).inPlace }
  }

  keychain.set(svc, acct, JSON.stringify(obj))

  const back = keychain.find(svc, acct, { secret: true })
  const got = back.state === 'present' ? parseValue(back.value) : null
  const want = obj && obj.claudeAiOauth && obj.claudeAiOauth.refreshToken
  if (!got || (want && !(got.claudeAiOauth && got.claudeAiOauth.refreshToken === want))) {
    throw new keychain.KeychainError('error',
      'Wrote the login to the Keychain but could not read the same login back.')
  }

  if (before.state === 'absent') removeFile(configDir, opts)
  return { where: 'keychain' }
}

function canWrite(configDir, obj, opts, slack) {
  if (!usesKeychain(opts)) return true
  return keychain.canSet(service(configDir, opts), account(opts), JSON.stringify(obj), slack)
}

function remove(configDir, opts) {
  let removed = false
  if (usesKeychain(opts)) removed = keychain.remove(service(configDir, opts), account(opts))
  const hadFile = fs.existsSync(filePath(configDir, opts))
  removeFile(configDir, opts)
  return removed || hadFile
}

function stat(configDir, opts) {
  if (usesKeychain(opts)) {
    const hit = keychain.find(service(configDir, opts), account(opts))
    if (hit.state === 'present') {
      return { exists: true, modifiedMs: hit.modifiedMs || null, where: 'keychain' }
    }
  }
  const t = fileModified(configDir, opts)
  return t ? { exists: true, modifiedMs: t, where: 'file' } : { exists: false, modifiedMs: 0, where: null }
}

async function readAsync(configDir, opts) {
  if (usesKeychain(opts)) {
    const hit = await keychain.findAsync(service(configDir, opts), account(opts), { secret: true })
    if (hit.state === 'present') {
      const v = parseValue(hit.value)
      if (v) return v
    }
  }
  return readFile(configDir, opts)
}

async function statAsync(configDir, opts) {
  if (usesKeychain(opts)) {
    const hit = await keychain.findAsync(service(configDir, opts), account(opts))
    if (hit.state === 'present') return { exists: true, modifiedMs: hit.modifiedMs || null, where: 'keychain' }
  }
  const t = fileModified(configDir, opts)
  return t ? { exists: true, modifiedMs: t, where: 'file' } : { exists: false, modifiedMs: 0, where: null }
}

function exists(configDir, opts) { return stat(configDir, opts).exists }

function describe(configDir, opts) {
  if (usesKeychain(opts)) {
    return 'Keychain "' + service(configDir, opts) + '" (account ' + account(opts) + '), then ' +
      filePath(configDir, opts)
  }
  return filePath(configDir, opts)
}

module.exports = {
  read, write, remove, stat, exists, describe, canWrite, readAsync, statAsync,
  service, account, filePath, usesKeychain, parseValue,
  FILE,
}
