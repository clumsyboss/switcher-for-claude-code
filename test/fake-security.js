const fs = require('fs')
const os = require('os')
const path = require('path')
const keychain = require('../lib/keychain')

if (!process.env.FAKE_HOME_DIR) {
  process.env.FAKE_HOME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-home-'))
  process.env.HOME = process.env.FAKE_HOME_DIR
  process.env.USERPROFILE = process.env.FAKE_HOME_DIR
}

function guardIsLive(v) {
  const pid = Number(v)
  if (!/^[0-9]+$/.test(String(v || '')) || pid <= 0) return false
  if (pid === process.pid || pid === process.ppid) return true
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}
if (!guardIsLive(process.env.SWITCHER_TEST_GUARDED)) {
  process.env.SWITCHER_TEST_GUARDED = String(process.pid)
  for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete process.env[k]

  const live = path.resolve(require('../lib/credstore').filePath(null))
  const tmp = path.resolve(os.tmpdir())
  if (process.platform !== 'darwin' && !live.toLowerCase().startsWith(tmp.toLowerCase() + path.sep)) {
    console.error('tests: the live login would be ' + live + ', outside the temp folder; stopping so no real login is touched')
    process.exit(1)
  }
}

if (!process.env.FAKE_KEYCHAIN_FILE) {
  process.env.FAKE_KEYCHAIN_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fake-keychain-')), 'items.json')
  process.env.NODE_OPTIONS = ((process.env.NODE_OPTIONS || '') + ' --require ' + JSON.stringify(__filename)).trim()
}
const FILE = process.env.FAKE_KEYCHAIN_FILE
if (process.platform === 'darwin' && !process.env.FAKE_SECURITY_BIN) {
  const bin = path.join(path.dirname(FILE), 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const q = (v) => "'" + String(v).replace(/'/g, "'\\''") + "'"
  for (const name of ['security', 'osascript']) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexec ' + q(process.execPath) + ' -e ' + q('require(process.argv[1]).cli(process.argv[2], process.argv.slice(3))') +
      ' ' + q(__filename) + ' ' + name + ' "$@"\n', { mode: 0o755 })
  }
  process.env.FAKE_SECURITY_BIN = bin
  process.env.PATH = bin + path.delimiter + (process.env.PATH || '')
}

const items = {
  load() { try { return new Map(Object.entries(JSON.parse(fs.readFileSync(FILE, 'utf8')))) } catch { return new Map() } },
  save(m) { fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(m)), { mode: 0o600 }) },
  has(k) { return this.load().has(k) },
  get(k) { return this.load().get(k) },
  set(k, v) { const m = this.load(); m.set(k, v); this.save(m) },
  delete(k) { const m = this.load(); const had = m.delete(k); m.delete(k + MDAT); this.save(m); return had },
}
const MDAT = '\0mdat'

function stamp(ms) {
  const d = new Date(ms)
  const p = (n, w) => String(n).padStart(w || 2, '0')
  return p(d.getUTCFullYear(), 4) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) +
    p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z'
}
const NOT_FOUND = 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n'

function opt(args, flag) { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1] }

function splitLine(line) {
  const out = []
  const re = /"([^"]*)"|(\S+)/g
  let m
  while ((m = re.exec(line))) out.push(m[1] !== undefined ? m[1] : m[2])
  return out
}

function exec(args) {
  const [cmd] = args
  const key = opt(args, '-s') + '\0' + opt(args, '-a')
  if (cmd === 'find-generic-password') {
    if (!items.has(key)) return { status: 44, stdout: '', stderr: NOT_FOUND }
    if (args.includes('-w')) return { status: 0, stdout: items.get(key) + '\n', stderr: '' }
    const t = stamp(Number(items.get(key + MDAT)) || Date.now())
    return {
      status: 0,
      stdout: 'keychain: "/Users/someone/Library/Keychains/login.keychain-db"\nclass: "genp"\nattributes:\n' +
        '    "mdat"<timedate>=0x' + Buffer.from(t).toString('hex').toUpperCase() + '00  "' + t + '\\000"\n' +
        '    "svce"<blob>="' + opt(args, '-s') + '"\n',
      stderr: '',
    }
  }
  if (cmd === 'add-generic-password') {
    if (items.has(key) && !args.includes('-U')) {
      return { status: 45, stdout: '', stderr: 'security: SecKeychainItemCreateFromContent: The specified item already exists in the keychain.\n' }
    }
    const hex = opt(args, '-X')
    const m = items.load()
    m.set(key, hex !== undefined ? Buffer.from(hex, 'hex').toString('utf8') : opt(args, '-w'))
    m.set(key + MDAT, String(Math.floor(Date.now() / 1000) * 1000))
    items.save(m)
    return { status: 0, stdout: '', stderr: '' }
  }
  if (cmd === 'delete-generic-password') {
    if (!items.delete(key)) return { status: 44, stdout: '', stderr: NOT_FOUND }
    return { status: 0, stdout: '', stderr: '' }
  }
  return { status: 1, stdout: '', stderr: 'fake security: unsupported ' + cmd + '\n' }
}

const osaState = { fail: null }
function osascript(args, input) {
  const mode = args[args.length - 1]
  if (mode !== 'write' && mode !== 'probe') return { status: 0, stdout: '{"ok":false,"step":"mode"}\n', stderr: '' }
  let req
  try { req = JSON.parse(String(input || '')) } catch { return { status: 1, stdout: '', stderr: 'fake osascript: bad input\n' } }
  const key = req.service + '\0' + req.account
  const put = (v) => {
    const m = items.load()
    m.set(key, Buffer.from(v, 'base64').toString('utf8'))
    m.set(key + MDAT, String(Math.floor(Date.now() / 1000) * 1000))
    items.save(m)
  }
  items.delete(key)
  const f = mode === 'write' ? osaState.fail : null
  if (f) osaState.fail = null
  if (f === 'crash') return { status: 1, stdout: '', stderr: 'fake osascript: killed\n' }
  if (f === 'add' || f === 'add-norestore') {
    if (req.old && f === 'add') put(req.old)
    return { status: 0, stdout: JSON.stringify({ ok: false, step: 'add', status: -25299, restored: !!req.old && f === 'add' }) + '\n', stderr: '' }
  }
  put(req.value)
  return { status: 0, stdout: '{"ok":true,"step":"add","status":0}\n', stderr: '' }
}

function run(args, input, timeout, bin) {
  if (bin === keychain.OSASCRIPT_BIN) return osascript(args, input)
  if (args[0] === '-i') return exec(splitLine(String(input || '').trim()))
  return exec(args)
}
function install() { keychain._test.setRunner(run) }
install()

function cli(name, args) {
  let input = ''
  if (name === 'osascript' || args[0] === '-i') { try { input = fs.readFileSync(0, 'utf8') } catch { input = '' } }
  const r = run(args, input, 0, name === 'osascript' ? keychain.OSASCRIPT_BIN : undefined)
  fs.writeSync(1, r.stdout || '')
  fs.writeSync(2, r.stderr || '')
  process.exit(r.status)
}

function setChangedAt(service, account, ms) {
  const key = service + '\0' + account
  if (!items.has(key)) throw new Error('fake security: no item for ' + service)
  items.set(key + MDAT, String(Math.floor(ms / 1000) * 1000))
}

module.exports = { items, install, run, cli, osaState, setChangedAt }
