require('./fake-security')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'switcher-qt-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k]
if (os.homedir() !== HOME) { console.log('the home folder is not the test\'s own: stopped'); process.exit(1) }

const pockets = require('../lib/pockets')
const profiles = require('../lib/profiles')
const logins = require('../lib/logins')
const chatpins = require('../lib/chatpins')
const credstore = require('../lib/credstore')
let chatlink = null
try { chatlink = require('../lib/chatlink') } catch {  }

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
async function part(name, fn) {
  console.log('-- ' + name + ' --')
  try { await fn() } catch (e) { check(name + ': ran to the end', false, (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' ') : String(e))) }
}
const HOUR = 3600e3
let n = 0
function freshRoot() { const r = path.join(HOME, 'root' + (++n)); fs.mkdirSync(path.join(r, 'pinning'), { recursive: true }); return r }
function login(at, rt) {
  return { claudeAiOauth: { accessToken: at, refreshToken: rt, expiresAt: Date.now() + 8 * HOUR, scopes: ['user:inference'], subscriptionType: 'max', rateLimitTier: 't' } }
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
function saveMain(root, name, creds, email) {
  const dir = path.join(root, 'profiles')
  fs.mkdirSync(dir, { recursive: true })
  const identity = { oauthAccount: { emailAddress: email, accountUuid: 'u-' + name } }
  fs.writeFileSync(path.join(dir, name + '.enc'), require('../lib/secrets').protect(Buffer.from(JSON.stringify({ credentials: creds, identity, capturedAt: new Date().toISOString() }))))
  fs.writeFileSync(path.join(dir, name + '.meta.json'), JSON.stringify({ email, accountUuid: 'u-' + name, capturedAt: new Date().toISOString(), loginExpiresAt: profiles.loginExpiresAt(creds) }))
}
function note(root, pid, name, pocket, sessionId, extra) {
  const dir = path.join(root, 'pinning', '.inuse')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, pid + '.json'), JSON.stringify({ v: 1, name, pid, sessionId: sessionId === undefined ? '' : sessionId, cwd: HOME, startedAt: Date.now() - 60000, pocket, ...(extra || {}) }))
}
function makePocket(root, id, account, accessToken, follow) {
  const p = pockets.pocketPath(root, id)
  fs.mkdirSync(p, { recursive: true })
  fs.writeFileSync(path.join(p, '.credentials.json'), JSON.stringify({ claudeAiOauth: pockets.passOf(login(accessToken, 'never-here')) }))
  fs.writeFileSync(pockets.recordFile(root, id), JSON.stringify({ v: 1, account, at: Date.now(), ...(follow ? { follow: true } : {}) }))
  return p
}
const SESSIONS = path.join(HOME, '.claude', 'sessions')
function sessionNote(pid, sessionId, name) {
  fs.mkdirSync(SESSIONS, { recursive: true })
  fs.writeFileSync(path.join(SESSIONS, pid + '.json'), JSON.stringify({ pid, sessionId, name: name || 'a chat', cwd: HOME, entrypoint: 'cli', startedAt: Date.now() - 50000 }))
}
const heldIn = (p) => { const j = readJson(path.join(p, '.credentials.json')); return j && j.claudeAiOauth && j.claudeAiOauth.accessToken }
const recOf = (root, id) => readJson(pockets.recordFile(root, id))

let ALIVE = new Set()
const alive = (pid) => ALIVE.has(pid)
let TABLE = []
let asks = 0
function fakeSystem(table) { TABLE = table; asks = 0 }
const freshLink = (o) => { if (chatlink) chatlink._setForTests({ reset: true, home: HOME, platform: 'win32', pidAlive: alive, started: false, run: () => { asks++; return TABLE.slice() }, command: null, now: null, ttlMs: 0, ...(o || {}) }) }

const S = '0b6f1c2e-1111-4a4a-9c9c-0000000000aa'
const S2 = '0b6f1c2e-2222-4a4a-9c9c-0000000000bb'

async function main() {
  const o = { pidAlive: alive, active: 'Live' }

  await part('the owner\'s case: plain `claude`, resumed inside, then pinned', async () => {
    const root = freshRoot()
    freshLink()
    saveMain(root, 'Live', login('at-L', 'rt-L'), 'l@example.com')
    saveMain(root, 'P', login('at-P', 'rt-P'), 'p@example.com')
    const W = 4100001
    const C = 4200001
    ALIVE = new Set([W, C])
    const pk = makePocket(root, W, 'Live', 'at-L', true)
    note(root, W, 'Live', pk, '', { follow: true })
    sessionNote(C, S, 'Lead chat')
    fakeSystem([{ pid: C, ppid: W, at: Date.now() - 55000 }, { pid: 4200999, ppid: 4100999, at: null }])
    await chatpins.setAsync(root, S, 'P', 'Lead chat')
    pockets.list(root, o)
    if (chatlink) await chatlink.refresh()
    const found = pockets.forChat(root, S, o)
    check('the pinned chat\'s pocket is found by its process', found.length === 1 && found[0].id === String(W) && found[0].linked === true, JSON.stringify(found))
    const r = await pockets.move(root, found.map((x) => x.id), 'P', o)
    check('the pocket gets P\'s pass at once', r.ok === true && heldIn(pk) === 'at-P', JSON.stringify(r))
    check('and stops following the live account', recOf(root, W).account === 'P' && recOf(root, W).follow === undefined, JSON.stringify(recOf(root, W)))
    const u = logins.listInUse(root, undefined, o)
    check('listInUse names the chat on P (runningOn)', u.length === 1 && u[0].sessionId === S && u[0].name === 'P', JSON.stringify(u))
    check('one ask of the system for it', asks === 1, String(asks))
    const f = await pockets.followLive(root, o)
    check('a later switch doesn\'t move it', heldIn(pk) === 'at-P' && !f.moved.length, JSON.stringify(f))
  })

  await part('unpin: it follows the live account again', async () => {
    const root = freshRoot()
    freshLink()
    saveMain(root, 'Live', login('at-L', 'rt-L'), 'l@example.com')
    saveMain(root, 'P', login('at-P', 'rt-P'), 'p@example.com')
    credstore.write(null, login('at-L', 'rt-L'))
    const W = 4100002
    const C = 4200002
    ALIVE = new Set([W, C])
    const pk = makePocket(root, W, 'P', 'at-P', false)
    note(root, W, 'Live', pk, '', { follow: true })
    sessionNote(C, S, 'Lead chat')
    fakeSystem([{ pid: C, ppid: W, at: Date.now() }])
    pockets.list(root, o)
    if (chatlink) await chatlink.refresh()
    const found = pockets.forChat(root, S, o)
    check('found by its process', found.length === 1, JSON.stringify(found))
    const r = await pockets.move(root, found.map((x) => x.id), 'Live', { ...o, follow: true })
    check('the live account\'s pass, and the record says follow', r.ok === true && heldIn(pk) === 'at-L' && recOf(root, W).follow === true && recOf(root, W).account === 'Live', JSON.stringify([r, recOf(root, W)]))
    check('listInUse leaves it out (it isn\'t pinned)', logins.listInUse(root, undefined, o).length === 0)
  })

  await part('/resume mid-process: the session note changes, the pid stays', async () => {
    const root = freshRoot()
    freshLink()
    const W = 4100003
    const C = 4200003
    ALIVE = new Set([W, C])
    const pk = makePocket(root, W, 'Live', 'at-L', true)
    note(root, W, 'Live', pk, S)
    sessionNote(C, S)
    fakeSystem([{ pid: C, ppid: W, at: Date.now() }])
    pockets.list(root, o)
    if (chatlink) await chatlink.refresh()
    check('first: the chat it started with', pockets.list(root, o)[0].sessionId === S)
    sessionNote(C, S2)
    const l = pockets.list(root, o)[0]
    check('then the chat it resumed, read fresh, without another ask', l.sessionId === S2 && l.linked === true && asks === 1, JSON.stringify([l, asks]))
    check('found under the new chat, not the old', pockets.forChat(root, S2, o).length === 1 && pockets.forChat(root, S, o).length === 0)
    fs.writeFileSync(path.join(SESSIONS, C + '.json'), '{"pid":' + C + ',"sessi')
    pockets.list(root, o)
    const mid = chatlink ? await chatlink.refresh() : null
    check('a note being written: the child kept, no new ask', !!mid && mid.asked === false && asks === 1, JSON.stringify([mid, asks]))
    sessionNote(C, S2)
    check('and the chat read again once it is written', pockets.list(root, o)[0].sessionId === S2)
    ALIVE.delete(C)
    fs.rmSync(path.join(SESSIONS, C + '.json'))
    const C3 = 4200013
    ALIVE.add(C3)
    sessionNote(C3, S)
    TABLE = [{ pid: C3, ppid: W, at: Date.now() }]
    pockets.list(root, o)
    if (chatlink) await chatlink.refresh()
    check('a child that ended: the new one found', pockets.list(root, o)[0].sessionId === S && asks === 2, String(asks))
  })

  await part('a parent that can\'t be read: nothing breaks, nothing is guessed', async () => {
    const root = freshRoot()
    const logs = []
    freshLink({ log: (m) => logs.push(m) })
    const W = 4100004
    const C = 4200004
    ALIVE = new Set([W, C])
    const pk = makePocket(root, W, 'Live', 'at-L', true)
    note(root, W, 'Live', pk, '')
    sessionNote(C, S)
    if (chatlink) {
      const t = chatlink.parse('4200004 \r\n4200004 0\r\n4200004 -\r\n4100004 1 1700000000000\r\ndone\r\n', true)
      check('parse: lines without a readable parent are left out', t.length === 1 && t[0].pid === W, JSON.stringify(t))
      let threw = false
      try { chatlink.parse('4200004 4100004\r\n', true) } catch { threw = true }
      check('parse: an answer cut short (no "done") is no answer', threw)
    }
    fakeSystem([{ pid: C, ppid: 4999999, at: Date.now() }, { pid: W, ppid: 1, at: null }])
    pockets.list(root, o)
    const r = chatlink ? await chatlink.refresh() : { asked: false }
    const l = pockets.list(root, o)
    check('no link: the chat id stays unknown (never guessed by folder or time)', r.asked === true && l.length === 1 && l[0].sessionId === null && !l[0].linked, JSON.stringify([r, l]))
    const again = chatlink ? await chatlink.refresh() : null
    check('not asked again at once (asked again after a while)', !!again && again.asked === false && asks === 1, JSON.stringify([again, asks]))
    freshLink({ log: (m) => logs.push(m), run: () => { throw new Error('access denied') } })
    pockets.list(root, o)
    const f = chatlink ? await chatlink.refresh() : {}
    check('the ask failing: nothing linked, said once', f.error === 'access denied' && pockets.list(root, o)[0].sessionId === null && logs.filter((x) => /couldn't ask the system/.test(x)).length === 1, JSON.stringify([f, logs]))
    freshLink({ log: (m) => logs.push(m) })
    sessionNote(4200005, S2)
    ALIVE.add(4200005)
    fakeSystem([{ pid: C, ppid: W, at: Date.now() }, { pid: 4200005, ppid: W, at: Date.now() }])
    pockets.list(root, o)
    if (chatlink) await chatlink.refresh()
    check('two children with chats: no link', pockets.list(root, o)[0].sessionId === null)
    freshLink()
    fakeSystem([{ pid: C, ppid: W, at: Date.now() - 10 * 60 * 1000 }])
    pockets.list(root, o)
    if (chatlink) await chatlink.refresh()
    check('a "child" older than the wrapper is not its child', pockets.list(root, o)[0].sessionId === null)
  })

  await part('Mac and Linux: the shell wrapper\'s own pid, and a fake `ps`', async () => {
    const root = freshRoot()
    freshLink({ platform: 'darwin' })
    const W = 4100006
    ALIVE = new Set([W])
    const pk = makePocket(root, W, 'Live', 'at-L', true)
    note(root, W, 'Live', pk, '')
    sessionNote(W, S)
    fakeSystem([])
    const l = pockets.list(root, o)
    check('exec: linked by its own pid, no ask', l[0].sessionId === S && l[0].linked === true && asks === 0, JSON.stringify([l, asks]))
    const W2 = 4100007
    const C2 = 4200007
    ALIVE = new Set([W, W2, C2])
    const pk2 = makePocket(root, W2, 'Live', 'at-L', true)
    note(root, W2, 'Live', pk2, '')
    sessionNote(C2, S2)
    const dir = fs.mkdtempSync(path.join(HOME, 'fake-ps-'))
    const fake = path.join(dir, 'ps.js')
    fs.writeFileSync(fake, 'process.stdout.write("  PID  PPID\\n    1     0\\n ' + C2 + ' ' + W2 + '\\n 4200008 -\\n garbage line\\n")\n')
    if (chatlink) {
      check('the command for a Mac: ps, pids and parents only', JSON.stringify(chatlink.command('darwin').args) === JSON.stringify(['-A', '-o', 'pid=', '-o', 'ppid=']))
      chatlink._setForTests({ run: null, command: { file: process.execPath, args: [fake], done: false } })
    }
    pockets.list(root, o)
    const r = chatlink ? await chatlink.refresh() : {}
    const l2 = pockets.list(root, o).find((x) => x.id === String(W2))
    check('ps: the child found, its chat linked', r.asked === true && r.found && r.found.includes(W2) && l2 && l2.sessionId === S2, JSON.stringify([r, l2]))
  })

  await part('following the live account never moves a pinned chat', async () => {
    const root = freshRoot()
    freshLink()
    saveMain(root, 'Live', login('at-L', 'rt-L'), 'l@example.com')
    saveMain(root, 'Old', login('at-O', 'rt-O'), 'o@example.com')
    credstore.write(null, login('at-L', 'rt-L'))
    const W = 4100009
    const W2 = 4100010
    ALIVE = new Set([W, W2])
    const pk = makePocket(root, W, 'Old', 'at-O', true)
    const pk2 = makePocket(root, W2, 'Old', 'at-O', true)
    note(root, W, 'Old', pk, '')
    note(root, W2, 'Old', pk2, '')
    const r = await pockets.followLive(root, { ...o, skip: [String(W)] })
    check('the skipped (pinned) pocket stays; the other follows', heldIn(pk) === 'at-O' && recOf(root, W).account === 'Old' && heldIn(pk2) === 'at-L' && r.moved.length === 1 && r.moved[0] === String(W2), JSON.stringify(r))
  })

  await part('no blocking: many pockets', async () => {
    const root = freshRoot()
    freshLink()
    const N = 300
    ALIVE = new Set()
    const table = []
    for (let i = 0; i < N; i++) {
      const W = 4110000 + i
      const C = 4210000 + i
      ALIVE.add(W); ALIVE.add(C)
      const pk = makePocket(root, W, 'Live', 'at-L', true)
      note(root, W, 'Live', pk, '')
      sessionNote(C, '0b6f1c2e-3333-4a4a-9c9c-' + String(i).padStart(12, '0'))
      table.push({ pid: C, ppid: W, at: Date.now() })
    }
    for (let i = 0; i < 20000; i++) table.push({ pid: 5000000 + i, ppid: 5000000 + i - 1, at: Date.now() })
    fakeSystem(table)
    let t0 = process.hrtime.bigint()
    pockets.list(root, o)
    const listMs = Number(process.hrtime.bigint() - t0) / 1e6
    let last = process.hrtime.bigint()
    let longest = 0
    const tick = setInterval(() => { const now = process.hrtime.bigint(); longest = Math.max(longest, Number(now - last) / 1e6); last = now }, 1)
    t0 = process.hrtime.bigint()
    const r = chatlink ? await chatlink.refresh() : { found: [] }
    const refreshMs = Number(process.hrtime.bigint() - t0) / 1e6
    clearInterval(tick)
    t0 = process.hrtime.bigint()
    const l = pockets.list(root, o)
    const list2Ms = Number(process.hrtime.bigint() - t0) / 1e6
    console.log('       ' + N + ' pockets: list() ' + listMs.toFixed(1) + ' ms before the link, ' + list2Ms.toFixed(1) + ' ms after; the ask\'s processing ' + refreshMs.toFixed(1) +
      ' ms in all, its longest stretch without yielding ' + longest.toFixed(1) + ' ms')
    check('every pocket linked', r.found.length === N && l.every((x) => x.linked), String(r.found.length))
    check('the longest stretch the ask holds the event loop is under 100 ms', longest < 100, longest.toFixed(1))
    check('list() of ' + N + ' pockets stays under a second', list2Ms < 1000, list2Ms.toFixed(1))
  })

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  try { fs.rmSync(HOME, { recursive: true, force: true }) } catch {  }
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.log('FAIL ' + (e && e.stack)); process.exit(1) })
