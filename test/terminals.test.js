require('./fake-security')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const terminals = require('../lib/terminals')

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  PASS  ' + name) } else { fail++; console.log('  FAIL  ' + name + (detail ? ' :: ' + detail : '')) }
}

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'terminals-')))
const root = path.join(tmp, 'root')
const pockets = path.join(root, 'pinning', '.pockets')
fs.mkdirSync(pockets, { recursive: true })

console.log('-- terminal pockets --')
const ids = new Set()
for (let i = 0; i < 3000; i++) ids.add(terminals.newPocketId())
check('a terminal\'s pocket id is digits only, and never repeats', ids.size === 3000 && [...ids].every((x) => /^\d+$/.test(x)))
check('and is 10 digits above 2^32, so lib/pockets.js takes it and it is never a process id', [...ids].every((x) => /^\d{10}$/.test(x) && Number(x) > 2 ** 32))
check('the pockets module takes it as a pocket id', [...ids].slice(0, 50).every((x) => require('../lib/pockets').isPocketPath(root, path.join(pockets, x))))
{
  fs.mkdirSync(path.join(pockets, '5000000000'))
  const crypto = require('crypto')
  const real = crypto.randomInt
  let n = 0
  crypto.randomInt = () => (n++ === 0 ? 5000000000 : 5000000001)
  const got = terminals.newPocketId(root)
  crypto.randomInt = real
  check('an id whose pocket exists is skipped for another', got === '5000000001', got)
  fs.rmdirSync(path.join(pockets, '5000000000'))
}
check('a valid id is digits only', terminals.validPocketId('1796725305509001') && !terminals.validPocketId('..') && !terminals.validPocketId('12/34567') &&
  !terminals.validPocketId('') && !terminals.validPocketId('123') && !terminals.validPocketId('..\\..\\x') && !terminals.validPocketId(1796725305509) &&
  !terminals.validPocketId('1234567\n') && !terminals.validPocketId(' 1234567'))
check('a bad id has no path', terminals.pocketPath(root, '../x') === null && terminals.pocketPath(root, 'abc') === null)
check('a good id is a folder directly under .pockets', terminals.pocketPath(root, '1796725305509001') === path.join(pockets, '1796725305509001'))
check('chat ids are new UUIDs', /^[0-9a-f-]{36}$/.test(terminals.newChatId()) && terminals.newChatId() !== terminals.newChatId())

const mkPocket = (id) => {
  fs.mkdirSync(path.join(pockets, id, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(pockets, id, '.credentials.json'), '{}')
  fs.writeFileSync(path.join(pockets, id, 'sub', 'x'), 'x')
  fs.writeFileSync(path.join(pockets, id + '.json'), '{}')
}
const A = '1796725305509001'
const B = '1796725305509002'
mkPocket(A)
mkPocket(B)
fs.mkdirSync(path.join(root, 'pinning', 'dana'), { recursive: true })
fs.writeFileSync(path.join(root, 'pinning', 'dana', '.credentials.json'), 'precious')
fs.writeFileSync(path.join(pockets, 'stray.txt'), 'x')
check('removing a pocket removes its folder and its record', terminals.removePocket(root, A) === true &&
  !fs.existsSync(path.join(pockets, A)) && !fs.existsSync(path.join(pockets, A + '.json')))
check('and nothing beside it: another pocket, its record, a stray file, an account\'s pinning folder',
  fs.existsSync(path.join(pockets, B, 'sub', 'x')) && fs.existsSync(path.join(pockets, B + '.json')) && fs.existsSync(path.join(pockets, 'stray.txt')) &&
  fs.readFileSync(path.join(root, 'pinning', 'dana', '.credentials.json'), 'utf8') === 'precious')
for (const bad of ['..', '../dana', '.', '', 'dana', '..\\dana', B + '/..', 'stray.txt', null, undefined, 42]) {
  terminals.removePocket(root, bad)
}
check('an id that isn\'t a pocket\'s removes nothing, whatever it holds',
  fs.existsSync(path.join(root, 'pinning', 'dana', '.credentials.json')) && fs.existsSync(path.join(pockets, B, '.credentials.json')) && fs.existsSync(path.join(pockets, 'stray.txt')))
check('removing one that is already gone is quiet', terminals.removePocket(root, A) === false)

const outside = path.join(tmp, 'outside')
fs.mkdirSync(outside)
fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep')
const C = '1796725305509003'
let linked = false
try { fs.symlinkSync(outside, path.join(pockets, C), 'junction'); linked = true } catch {  }
if (linked) {
  terminals.removePocket(root, C)
  check('a pocket that is a link out of .pockets is unlinked, never followed', !fs.existsSync(path.join(pockets, C)) && fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8') === 'keep')
} else console.log('  (links can\'t be made here: the link case is skipped)')

const note = terminals.pocketNote({ name: 'dana', pid: 4242, sessionId: 'sid', cwd: null, root, pocketId: B, now: 5 })
check('the in-use note names the account, the chat, the pocket and that it is a terminal',
  JSON.stringify(note) === JSON.stringify({ v: 1, name: 'dana', pid: 4242, sessionId: 'sid', cwd: null, startedAt: 5, terminal: true, pocket: path.join(pockets, B), pocketId: B }), JSON.stringify(note))

{
  const credstore = require('../lib/credstore')
  const D = '1796725305509004'
  const dir = path.join(pockets, D)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(dir + '.json', '{}')
  const mac = { platform: 'darwin', env: {} }
  credstore.write(dir, { claudeAiOauth: { accessToken: 'at-T', expiresAt: Date.now() + 3600e3 } }, mac)
  check('macOS: a pocket\'s pass sits in its own Keychain item', !!credstore.read(dir, mac))
  terminals.removePocket(root, D, { platform: 'darwin' })
  check('macOS: removing a terminal\'s pocket removes its Keychain item with the folder', credstore.read(dir, mac) === null && !fs.existsSync(dir) && !fs.existsSync(dir + '.json'))
}

console.log('-- names and log lines --')
{
  const shop = process.platform === 'win32' ? 'C:\\code\\shop' : '/code/shop'
  const at = new Date(2026, 11, 12, 14, 5, 9)
  check('the terminal name is Claude, the account label and the folder', terminals.terminalName('Work', shop) === 'Claude · Work · shop' && terminals.terminalName('Work', '/home/x/shop/') === 'Claude · Work · shop')
  check('without a folder the name has no folder part', terminals.terminalName('Work', null) === 'Claude · Work' && terminals.terminalName('Work', '') === 'Claude · Work')
  check('the waiting title is Terminal, folder and the 24-hour local time it opened', terminals.pendingTitle(shop, at) === 'Terminal · shop · 14:05' && terminals.pendingTitle('/a/b', new Date(2026, 0, 1, 9, 3)) === 'Terminal · b · 09:03')
  check('the waiting title without a folder keeps the time', terminals.pendingTitle(null, at) === 'Terminal · 14:05')
  check('run times in words', terminals.runText(30e3) === 'less than a minute' && terminals.runText(12 * 60e3) === '12 min' && terminals.runText(72 * 60e3) === '1 h 12 min' && terminals.runText(180 * 60e3) === '3 h')
  check('the open line', terminals.chatLine({ title: 'Fix cart', event: 'opened', label: 'A', folder: '/x/shop' }) === 'terminal chat "Fix cart": opened as A in shop')
  check('the move line, with and without a reason', terminals.chatLine({ title: 'T', event: 'moved', label: 'B', at: new Date(2026, 11, 12, 15, 2), why: '5-hour limit' }) === 'terminal chat "T": moved to B at 15:02 (5-hour limit)' &&
    terminals.chatLine({ title: 'T', event: 'moved', label: 'B', at: new Date(2026, 11, 12, 15, 2) }) === 'terminal chat "T": moved to B at 15:02')
  check('the close line', terminals.chatLine({ title: 'T', event: 'closed', ranMs: 72 * 60e3 }) === 'terminal chat "T": closed (ran 1 h 12 min)' && terminals.chatLine({ title: 'T', event: 'closed' }) === 'terminal chat "T": closed')
}

{
  const o = terminals.pathOptions
  check('macOS and Linux, VS Code 1.86 or later: PATH applied again at shell integration',
    !!o && JSON.stringify(o('1.86.0', 'darwin')) === JSON.stringify({ applyAtProcessCreation: true, applyAtShellIntegration: true }) &&
    !!o('1.96.2', 'linux') && !!o('2.0.0', 'darwin'))
  check('older VS Code, or Windows: no options (as before)', !!o && o('1.85.2', 'darwin') === undefined && o('1.99.0', 'win32') === undefined && o(undefined, 'linux') === undefined)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(pass + ' passed, ' + fail + ' failed')
assert.strictEqual(fail, 0, 'terminal pocket tests failed')
