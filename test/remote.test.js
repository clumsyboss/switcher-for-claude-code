require('./fake-security')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const CONTRACT_SHA256 = 'ffb6b1c20269d26ebea37c1671ab27259d56119a331b67bd33a49eceeffaff53'

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const FILE = path.join(__dirname, '..', 'lib', 'remote-contract.js')
const contract = require(FILE)
const remoteAccess = require('../lib/remote-access')
const pkg = require('../package.json')
const edition = require('../lib/edition')

function fakeVscode() {
  const commands = {}
  const exts = {}
  const changeFns = []
  const outputs = []
  const settings = {}
  const executed = []
  const v = {
    commands: {
      registerCommand: (id, fn) => { commands[id] = fn; return { dispose() { delete commands[id] } } },
      executeCommand: async (id, ...a) => {
        executed.push(id)
        if (!commands[id]) throw new Error('command \'' + id + '\' not found')
        return commands[id](...a)
      },
    },
    extensions: {
      getExtension: (id) => exts[id],
      onDidChange: (fn) => { changeFns.push(fn); return { dispose() {} } },
    },
    workspace: {
      getConfiguration: (s) => ({ get: (k) => settings[s + '.' + k] }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    window: {
      createOutputChannel: (name) => { const o = { name, lines: [], shown: 0, appendLine(l) { o.lines.push(l) }, show() { o.shown++ }, dispose() {} }; outputs.push(o); return o },
      showQuickPick: async () => undefined,
      showOpenDialog: async () => undefined,
    },
  }
  return { v, commands, exts, outputs, settings, executed, change: () => changeFns.forEach((f) => f()) }
}

async function main() {
  console.log('-- the contract file is the agreed one --')
  const text = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')
  const sum = crypto.createHash('sha256').update(text).digest('hex')
  check('lib/remote-contract.js has the hash both suites agree on (the same file as in Awaydesk)', sum === CONTRACT_SHA256, sum)

  console.log('-- the contract --')
  check('contract 1, accepting 1 and later', contract.CONTRACT === 1 && contract.MIN_OTHER === 1)
  check('the two command ids', contract.COMMANDS.awaydesk === 'awaydesk.remoteAccess' && contract.COMMANDS.switcher === 'claudeswitcher.remoteAccess')
  check('the two extension ids', contract.EXTENSIONS.switcher === pkg.publisher + '.' + pkg.name && contract.EXTENSIONS.awaydesk === 'clumsyboss.awaydesk')
  check('the ops and actions of the plan, as data',
    contract.OPS.awaydesk.join() === 'hello,state,watch,act' && contract.OPS.switcher.join() === 'hello,changed,open' &&
    contract.ACTIONS.join() === 'start,connect,cancel,remove,access,reset,disable,dismiss,run,details')
  check('a request carries v and op, as plain JSON', JSON.stringify(contract.request('act', { action: 'remove', args: { id: 'x' } })) === '{"action":"remove","args":{"id":"x"},"v":1,"op":"act"}')
  check('a request cannot overwrite its own v', contract.request('hello', { v: 9 }).v === 1)
  const mine = contract.hello('1.5.4')
  check('hello is { v, min, version }', JSON.stringify(mine) === '{"v":1,"min":1,"version":"1.5.4"}')
  check('an answer\'s shape: hello, error, and what is neither', contract.isHello(mine) && contract.isAnswer(contract.failure('x', 'y')) &&
    contract.isError(contract.failure('x', 'y')) && !contract.isAnswer(null) && !contract.isAnswer([]) && !contract.isAnswer({ v: 0 }) &&
    !contract.isAnswer({ v: 1, error: 'text' }) && !contract.isHello({ v: 1, min: 1 }) && !contract.isHello({ v: 1.5, min: 1, version: '' }))
  const V = contract.VERDICTS
  check('same contract: fine', contract.verdict(mine, { v: 1, min: 1, version: '0.1.0' }) === V.fine)
  check('the other side is too old for me: update the other one', contract.verdict({ v: 3, min: 2, version: 'a' }, { v: 1, min: 1, version: 'b' }) === V.updateOther)
  check('I am too old for the other side: update me', contract.verdict(mine, { v: 3, min: 2, version: 'b' }) === V.updateMe)
  check('a newer other side that still accepts me: fine', contract.verdict(mine, { v: 2, min: 1, version: 'b' }) === V.fine)
  check('an answer that is not a hello: unknown', contract.verdict(mine, contract.failure('x', 'y')) === V.unknown && contract.verdict(mine, undefined) === V.unknown)
  const r = (req) => contract.respond('switcher', req, mine)
  check('respond: hello gets the hello, whatever v it carries', JSON.stringify(r({ op: 'hello' })) === JSON.stringify(mine) && r({ v: 7, op: 'hello' }).version === '1.5.4')
  check('respond: a later op of the plan is "not yet"', r({ v: 1, op: 'changed' }).error.code === 'not-yet' && r({ v: 1, op: 'open' }).error.code === 'not-yet')
  check('respond: an op of the other side or a made-up one is unknown', r({ v: 1, op: 'act' }).error.code === 'unknown-op' && r({ v: 1, op: 'x' }).error.code === 'unknown-op')
  check('respond: a request without v or op, or not an object, is a bad request',
    r({ op: 'open' }).error.code === 'bad-request' && r({ v: 1 }).error.code === 'bad-request' && r('hello').error.code === 'bad-request' && r(undefined).error.code === 'bad-request')
  check('respond: Awaydesk\'s side knows its own ops', contract.respond('awaydesk', { v: 1, op: 'act' }, mine).error.code === 'not-yet')
  check('"command not found" is told apart from other failures', contract.isNotFound(new Error('command \'awaydesk.remoteAccess\' not found')) && !contract.isNotFound(new Error('boom')) && !contract.isNotFound(undefined))

  console.log('-- the hidden command --')
  {
    const f = fakeVscode()
    const ctx = { subscriptions: [] }
    remoteAccess.register(f.v, ctx, { side: 'switcher', version: '1.5.4' })
    const a = await f.v.commands.executeCommand('claudeswitcher.remoteAccess', contract.request('hello'))
    check('hello answers { v, min, version }', JSON.stringify(a) === '{"v":1,"min":1,"version":"1.5.4"}', JSON.stringify(a))
    const b = await f.v.commands.executeCommand('claudeswitcher.remoteAccess', contract.request('open', { reason: 'installed' }))
    check('any other op answers a "not yet" error object', b.error && b.error.code === 'not-yet' && typeof b.error.text === 'string')
    const c = await f.v.commands.executeCommand('claudeswitcher.remoteAccess')
    check('no request at all answers an error, without throwing', c.error && c.error.code === 'bad-request')
    const d = remoteAccess.handler({ side: 'switcher', version: '1', fields: () => { throw new Error('broken') } })(contract.request('hello'))
    check('a failure inside answers an error object instead of throwing', d.error && d.error.code === 'failed' && /broken/.test(d.error.text))
    check('the answers are plain JSON', [a, b, c, d].every((x) => JSON.stringify(JSON.parse(JSON.stringify(x))) === JSON.stringify(x)))
    check('it goes with the extension\'s disposables', ctx.subscriptions.length === 1)
  }

  console.log('-- package.json --')
  const ids = pkg.contributes.commands.map((c) => c.command)
  const palette = pkg.contributes.menus.commandPalette
  check('the command is contributed (calling it activates the extension)', ids.includes('claudeswitcher.remoteAccess'))
  check('the command is never in the Command Palette', palette.some((m) => m.command === 'claudeswitcher.remoteAccess' && m.when === 'false'))
  check('it is in the release edition', edition.includes(edition.MAIN, 'remoteAccess'))
  check('no other command is contributed for Remote access', ids.filter((id) => /remote/i.test(id)).join(',') === 'claudeswitcher.remoteAccess')

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
