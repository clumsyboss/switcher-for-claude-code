require('./fake-security')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'switcher-follow-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
for (const k of ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDESWITCHER_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_PINS', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k]
if (os.homedir() !== HOME) { console.log('the home folder is not the test\'s own: stopped'); process.exit(1) }

const pockets = require('../lib/pockets')
const profiles = require('../lib/profiles')
const credstore = require('../lib/credstore')
const logins = require('../lib/logins')
const chatpins = require('../lib/chatpins')
const terminals = require('../lib/terminals')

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
const DAY = 24 * HOUR
let n = 0
function freshRoot() { const r = path.join(HOME, 'root' + (++n)); fs.mkdirSync(path.join(r, 'pinning'), { recursive: true }); return r }
function login(at, rt, ms, end) {
  const o = { accessToken: at, refreshToken: rt, expiresAt: Date.now() + (ms || 8 * HOUR), scopes: ['user:inference'], subscriptionType: 'max', rateLimitTier: 't' }
  if (end) o.refreshTokenExpiresAt = end
  return { claudeAiOauth: o }
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
const hasRt = (f) => { try { return /refreshToken/.test(fs.readFileSync(f, 'utf8')) } catch { return false } }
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
  fs.writeFileSync(path.join(dir, pid + '.json'), JSON.stringify({ v: 1, name, pid, sessionId: sessionId || null, cwd: HOME, startedAt: Date.now(), pocket, ...(extra || {}) }))
}
function makePocket(root, id, account, accessToken, follow, pid) {
  const p = pockets.pocketPath(root, id)
  fs.mkdirSync(p, { recursive: true })
  fs.writeFileSync(path.join(p, '.credentials.json'), JSON.stringify({ claudeAiOauth: pockets.passOf(login(accessToken, 'never-here')) }))
  fs.writeFileSync(pockets.recordFile(root, id), JSON.stringify({ v: 1, account, at: Date.now(), ...(pid ? { pid } : {}), ...(follow ? { follow: true } : {}) }))
  return p
}
const heldIn = (p) => { const j = readJson(path.join(p, '.credentials.json')); return j && j.claudeAiOauth && j.claudeAiOauth.accessToken }
const recOf = (root, id) => readJson(pockets.recordFile(root, id))

async function main() {
  const LIVE = [process.pid, process.ppid]
  const alive = (pid) => LIVE.includes(pid)

  await part('the record says follow; list() reports it', async () => {
    const root = freshRoot()
    const f = makePocket(root, process.pid, 'Work', 'at-W', true)
    const pn = makePocket(root, process.ppid, 'Work', 'at-W', false)
    note(root, process.pid, 'Work', f, 'chat-f', { follow: true })
    note(root, process.ppid, 'Work', pn, 'chat-p')
    const ls = pockets.list(root, { pidAlive: alive })
    const lf = ls.find((x) => x.sessionId === 'chat-f')
    const lp = ls.find((x) => x.sessionId === 'chat-p')
    check('list: a following pocket says follow: true, from its record', !!lf && lf.follow === true && lf.account === 'Work', JSON.stringify(lf))
    check('list: a pinned pocket says follow: false', !!lp && lp.follow === false, JSON.stringify(lp))
    note(root, process.ppid, 'Work', pn, 'chat-p', { follow: true })
    check('list: the record wins over the note', pockets.list(root, { pidAlive: alive }).find((x) => x.sessionId === 'chat-p').follow === false)

    console.log('-- logins.listInUse leaves following pockets out --')
    note(root, process.ppid, 'Work', pn, 'chat-p')
    const u = logins.listInUse(root, undefined, { pidAlive: alive })
    check('listInUse: only the pinned chat (the following one isn\'t on a pinning login)', u.length === 1 && u[0].sessionId === 'chat-p', JSON.stringify(u.map((x) => x.sessionId)))
    check('listInUse by name: the same', logins.listInUse(root, 'Work', { pidAlive: alive }).length === 1)
    fs.rmSync(pockets.recordFile(root, process.pid))
    check('listInUse: a pocket without a record whose note says follow is left out too', !logins.listInUse(root, undefined, { pidAlive: alive }).some((x) => x.sessionId === 'chat-f'))
  })

  await part('move() with and without follow', async () => {
    const root = freshRoot()
    saveMain(root, 'Work', login('at-W', 'rt-W'), 'w@example.com')
    saveMain(root, 'Home', login('at-H', 'rt-H'), 'h@example.com')
    const o = { pidAlive: alive, active: null }
    const id = String(process.pid)
    const p = makePocket(root, id, 'Work', 'at-W', true)
    note(root, process.pid, 'Work', p, 'chat-1', { follow: true })
    const r1 = await pockets.move(root, [id], 'Home', o)
    check('a pin (move without follow): the pass of the account pinned to, and the record loses follow', r1.ok && heldIn(p) === 'at-H' && recOf(root, id).account === 'Home' && recOf(root, id).follow === undefined, JSON.stringify([r1, recOf(root, id)]))
    const r2 = await pockets.move(root, [id], 'Work', { ...o, follow: true })
    check('an unpin (move with follow): the record says follow again', r2.ok && heldIn(p) === 'at-W' && recOf(root, id).account === 'Work' && recOf(root, id).follow === true, JSON.stringify([r2, recOf(root, id)]))
    check('list says so', pockets.list(root, o)[0].follow === true)
    const r3 = await pockets.move(root, [id], 'Work', o)
    check('a pin to the account it already follows: not "same", the record loses follow', r3.ok && recOf(root, id).account === 'Work' && recOf(root, id).follow === undefined, JSON.stringify(r3))
    const r4 = await pockets.move(root, [id], 'Work', o)
    check('and then a move to the same account, follow the same: same', r4.reason === 'same')
    const r5 = await pockets.move(root, [id], 'Work', { ...o, follow: true })
    check('an unpin on the account it is pinned to: the record says follow', r5.ok && recOf(root, id).follow === true && recOf(root, id).account === 'Work')
    check('no refresh token in the pocket', !hasRt(path.join(p, '.credentials.json')))
    const id2 = String(process.ppid)
    const p2 = makePocket(root, id2, 'Home', 'at-H', true)
    note(root, process.ppid, 'Home', p2, 'chat-2', { follow: true })
    await pockets.move(root, [id], 'Home', o)
    fs.mkdirSync(path.join(p2, '.storage-write.lock'))
    const r6 = await pockets.move(root, [id, id2], 'Work', { ...o, waitMs: 100 })
    fs.rmdirSync(path.join(p2, '.storage-write.lock'))
    check('all or none: a move that can\'t write one pocket turns the others back, follow as it was', r6.ok === false && recOf(root, id).account === 'Home' && recOf(root, id).follow === undefined &&
      recOf(root, id2).account === 'Home' && recOf(root, id2).follow === true, JSON.stringify([r6, recOf(root, id), recOf(root, id2)]))
  })

  await part('followLive', async () => {
    const root = freshRoot()
    saveMain(root, 'Work', login('at-W', 'rt-W'), 'w@example.com')
    const END = Date.now() + 20 * DAY
    saveMain(root, 'Home', login('at-H', 'rt-H', 0, END), 'h@example.com')
    credstore.write(null, login('at-H-live', 'rt-H-live', 0, END))
    const o = { pidAlive: alive, active: 'Home' }
    const ids = { away: '99990001', here: '99990002', pinned: '99990003', ended: '99990004' }
    const away = makePocket(root, ids.away, 'Work', 'at-W', true)
    const here = makePocket(root, ids.here, 'Home', 'at-H-live', true)
    const pinned = makePocket(root, ids.pinned, 'Work', 'at-W', false)
    const ended = makePocket(root, ids.ended, 'Work', 'at-W', true, 99999999)
    const r = await pockets.followLive(root, o)
    check('a following pocket on another account gets the live account\'s pass, its record the live account, still following', heldIn(away) === 'at-H-live' &&
      recOf(root, ids.away).account === 'Home' && recOf(root, ids.away).follow === true, JSON.stringify([r, recOf(root, ids.away)]))
    check('the answer names it, and only it', r.active === 'Home' && r.moved.length === 1 && r.moved[0] === ids.away && !r.failed.length && !r.notReady.length, JSON.stringify(r))
    check('a pinned pocket is never moved by it', heldIn(pinned) === 'at-W' && recOf(root, ids.pinned).account === 'Work' && !recOf(root, ids.pinned).follow)
    check('a following pocket already on the live account is left as it is', heldIn(here) === 'at-H-live' && !r.moved.includes(ids.here))
    check('the pocket of an ended chat is not filled', heldIn(ended) === 'at-W')
    check('no refresh token in any pocket, nor in the cache', ![away, here, pinned].some((p) => hasRt(path.join(p, '.credentials.json'))) && !hasRt(pockets.passFile(root, 'Home')))
    const again = await pockets.followLive(root, o)
    check('run again: nothing to move', again.moved.length === 0 && again.failed.length === 0)

    const race = '99990005'
    const rp = makePocket(root, race, 'Work', 'at-W', true)
    const lock = path.join(rp, '.storage-write.lock')
    fs.mkdirSync(lock)
    const going = pockets.followLive(root, o)
    await new Promise((res) => setTimeout(res, 150))
    fs.writeFileSync(pockets.recordFile(root, race), JSON.stringify({ v: 1, account: 'Work', at: Date.now() }))
    fs.rmdirSync(lock)
    const rr = await going
    check('a pin while it waited for the pocket wins: not moved, the record stays pinned', heldIn(rp) === 'at-W' && recOf(root, race).account === 'Work' && !recOf(root, race).follow && !rr.moved.includes(race), JSON.stringify([rr, recOf(root, race)]))
    const race2 = '99990006'
    makePocket(root, race2, 'Work', 'at-W', true)
    note(root, process.pid, 'Home', pockets.pocketPath(root, race2), 'chat-race2', { follow: true })
    fs.writeFileSync(pockets.recordFile(root, race2), JSON.stringify({ v: 1, account: 'Work', at: Date.now(), pid: process.pid, follow: true }))
    await pockets.followLive(root, o)
    const pin = await pockets.move(root, [race2], 'Work', o)
    const after = await pockets.followLive(root, o)
    check('pinned after it moved: the pin holds, and followLive leaves it', pin.ok && recOf(root, race2).account === 'Work' && !recOf(root, race2).follow && !after.moved.includes(race2), JSON.stringify([pin, recOf(root, race2)]))

    const root2 = freshRoot()
    saveMain(root2, 'Work', login('at-W', 'rt-W'), 'w@example.com')
    const END2 = Date.now() + 21 * DAY
    saveMain(root2, 'Short', login('at-s0', 'rt-s0', 0, END2), 's@example.com')
    credstore.write(null, login('at-short', 'rt-short', 10 * 60e3, END2))
    const sp = makePocket(root2, '99990007', 'Work', 'at-W', true)
    const nr = await pockets.followLive(root2, { pidAlive: alive, active: 'Short' })
    check('a live pass ending within 15 minutes: not moved, said as not ready', heldIn(sp) === 'at-W' && nr.notReady.includes('99990007') && !nr.moved.length, JSON.stringify(nr))
    check('no active account: nothing', (await pockets.followLive(root2, { pidAlive: alive, active: null })).moved.length === 0)
  })

  await part('followLive: 40 following pockets move fast', async () => {
    const root = freshRoot()
    saveMain(root, 'Work', login('at-W', 'rt-W'), 'w@example.com')
    const END = Date.now() + 22 * DAY
    saveMain(root, 'Home', login('at-H', 'rt-H', 0, END), 'h@example.com')
    credstore.write(null, login('at-H-40', 'rt-H-40', 0, END))
    const ids = []
    for (let i = 0; i < 40; i++) { const id = String(99991000 + i); ids.push(id); makePocket(root, id, 'Work', 'at-W', true) }
    const t0 = Date.now()
    const r = await pockets.followLive(root, { pidAlive: alive, active: 'Home' })
    const ms = Date.now() - t0
    check('all 40 moved', r.moved.length === 40 && ids.every((id) => heldIn(pockets.pocketPath(root, id)) === 'at-H-40' && recOf(root, id).follow === true), JSON.stringify({ moved: r.moved.length, failed: r.failed.length }))
    check('within 5 seconds (took ' + ms + ' ms)', ms < 5000)
    check('no refresh token in any of them', !ids.some((id) => hasRt(path.join(pockets.pocketPath(root, id), '.credentials.json'))))
  })

  await part('keepFresh follows the live account', async () => {
    const root = freshRoot()
    const END = Date.now() + 20 * DAY
    saveMain(root, 'Work', login('at-W', 'rt-W'), 'w@example.com')
    saveMain(root, 'Home', login('at-H0', 'rt-H0', 0, END), 'h@example.com')
    credstore.write(null, login('at-H-new', 'rt-H-new', 8 * HOUR, END))
    const o = { pidAlive: alive, active: 'Home' }
    const onLive = makePocket(root, '99992001', 'Home', 'at-H-old', true)
    const away = makePocket(root, '99992002', 'Work', 'at-W', true)
    const pinned = makePocket(root, '99992003', 'Work', 'at-W', false)
    const ended = makePocket(root, '99992004', 'Work', 'at-W', true, 99999999)
    const rows = await pockets.keepFresh(root, o)
    check('a following pocket on the live account gets its newest pass', heldIn(onLive) === 'at-H-new', heldIn(onLive))
    check('a following pocket left on another account is moved to the live one', heldIn(away) === 'at-H-new' && recOf(root, '99992002').account === 'Home' && recOf(root, '99992002').follow === true)
    check('the round says what moved', !!rows.follow && rows.follow.moved.length === 1 && rows.follow.moved[0] === '99992002', JSON.stringify(rows.follow))
    check('a pinned pocket stays on its account', heldIn(pinned) === 'at-W' && recOf(root, '99992003').account === 'Work')
    check('the pocket of an ended chat is removed in the round', !fs.existsSync(ended) && !fs.existsSync(pockets.recordFile(root, '99992004')))
    check('no refresh token in any pocket', ![onLive, away, pinned].some((p) => hasRt(path.join(p, '.credentials.json'))))
  })

  await part('the wrappers\' list: the live line', async () => {
    const root = freshRoot()
    const at = Date.now() + 8 * HOUR
    const passOf = (name) => (name === 'Home' || name === 'Work' ? { expiresAt: at, file: pockets.passFile(root, name) } : null)
    const nPins = chatpins.writeWrapperFile(root, [], () => null, passOf, 'Home')
    const lines = fs.readFileSync(chatpins.wrapperFile(root), 'utf8').trim().split('\n')
    check('nothing pinned, a live account with a pass: its pass line and the live line', lines.length === 2 && lines[0] === ['pass', 'Home', String(at), pockets.passFile(root, 'Home')].join('\t') && lines[1] === 'live\tHome', lines.join(' | '))
    check('the answer says the wrapper is needed', nPins > 0, String(nPins))
    const none = chatpins.writeWrapperFile(root, [], () => null, passOf, 'Nobody')
    check('a live account without a pass: no live line, and 0', none === 0 && fs.readFileSync(chatpins.wrapperFile(root), 'utf8') === '')
    check('without the live account: as before', chatpins.writeWrapperFile(root, [], () => null, passOf) === 0)
    chatpins.set(root, '11111111-aaaa', 'Work', 't')
    const both = chatpins.writeWrapperFile(root, [], () => null, passOf, 'Home')
    const l2 = fs.readFileSync(chatpins.wrapperFile(root), 'utf8').trim().split('\n')
    check('with a pin: both pass lines, the live line, then the pin', both > 0 && l2.length === 4 && l2.filter((l) => l.startsWith('pass\t')).length === 2 && l2[2] === 'live\tHome' && l2[3] === 'chat\t11111111-aaaa\tWork', l2.join(' | '))
    check('a live account that is also pinned: one pass line', chatpins.writeWrapperFile(root, [], () => null, passOf, 'Work') > 0 &&
      fs.readFileSync(chatpins.wrapperFile(root), 'utf8').split('\n').filter((l) => l.startsWith('pass\tWork\t')).length === 1)
    chatpins.remove(root, '11111111-aaaa')
    chatpins.writeWrapperFile(root, [], () => null, passOf, 'Home')
    const at2 = at + HOUR
    check('updatePassLine: the live account\'s pass line follows the cache', chatpins.updatePassLine(root, 'Home', { expiresAt: at2, file: pockets.passFile(root, 'Home') }) &&
      fs.readFileSync(chatpins.wrapperFile(root), 'utf8').includes(['pass', 'Home', String(at2)].join('\t')))
    fs.writeFileSync(chatpins.wrapperFile(root), 'live\tHome\n')
    check('updatePassLine: added when the list names it live but has no pass line', chatpins.updatePassLine(root, 'Home', { expiresAt: at2, file: pockets.passFile(root, 'Home') }) &&
      fs.readFileSync(chatpins.wrapperFile(root), 'utf8').split('\n')[0].startsWith('pass\tHome\t'))
    check('updatePassLine: an account neither pinned nor live gets none', chatpins.updatePassLine(root, 'Other', { expiresAt: at2, file: pockets.passFile(root, 'Other') }) === false)
    check('the live line is no pin: pinFor never answers it', chatpins.pinFor(['live\tHome'], '11111111-aaaa', HOME) === null)
  })

  await part('MCP servers\' sign-ins on the live login: how many, never what', async () => {
    const WIN = { platform: 'win32', env: {} }
    const MAC = { platform: 'darwin', env: {} }
    const L = login('at-live', 'rt-live')
    credstore.write(null, { ...L, mcpOAuth: { 'srv-a|1': { accessToken: 'mcp-1' }, 'srv-b|2': { accessToken: 'mcp-2' } } }, WIN)
    check('a login file: read now, its MCP sign-ins counted', pockets.liveMcpSignIns(WIN) === 2)
    credstore.write(null, L, WIN)
    check('none: 0', pockets.liveMcpSignIns(WIN) === 0)
    const realRead = credstore.read
    let reads = 0
    credstore.read = (d, so) => { reads++; return realRead(d, so) }
    try {
      pockets.noteLiveMcp({ ...L, mcpOAuth: { 'srv|1': { refreshToken: 'mcp-rt' } } })
      check('macOS: the kept answer, no Keychain read', pockets.liveMcpSignIns(MAC) === 1 && reads === 0, String(reads))
      const root = freshRoot()
      credstore.write(null, L, MAC)
      pockets.passFor(root, 'Home', { ...MAC, active: 'Home' })
      check('macOS: a read of the live login (the pass round) brings it up to date', pockets.liveMcpSignIns(MAC) === 0 && reads === 1, String(reads))
    } finally { credstore.read = realRead; credstore.remove(null, MAC) }
  })

  await part('the wrappers give an unpinned chat a following pocket', wrapperChecks)
  await part('the terminals\' claude shim', shimChecks)

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  fs.rmSync(HOME, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

async function wrapperChecks() {
  const root = freshRoot()
  const ID = '44444444-dddd'
  const PINNED = '55555555-eeee'
  const fake = path.join(HOME, 'fake-claude.js')
  fs.writeFileSync(fake, "const fs=require('fs'),p=require('path');const s=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR||null;let cred=null;try{cred=JSON.parse(fs.readFileSync(p.join(s,'.credentials.json'),'utf8'))}catch{}" +
    "let notes=[];try{const d=process.env.FAKE_INUSE;notes=fs.readdirSync(d).map((n)=>JSON.parse(fs.readFileSync(d+'/'+n,'utf8')))}catch{}" +
    "let rec=null;try{rec=JSON.parse(fs.readFileSync(s+'.json','utf8'))}catch{}" +
    "process.stdout.write(JSON.stringify({store:s,cred,notes,rec,key:process.env.CLAUDE_CODE_OAUTH_TOKEN||null,cfg:process.env.CLAUDE_CONFIG_DIR||null,args:process.argv.slice(2)}))")
  const inuse = path.join(root, 'pinning', '.inuse')
  const base = Object.assign({}, process.env, { FAKE_INUSE: inuse })
  for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR']) delete base[k]
  const passFileOf = (name) => pockets.passFile(root, name)
  fs.mkdirSync(path.join(root, 'pinning', 'Home'), { recursive: true })
  fs.writeFileSync(path.join(root, 'pinning', 'Home', '.credentials.json'), JSON.stringify(login('at-pinning', 'rt-pinning')))
  fs.writeFileSync(path.join(root, 'pinning', 'Home.settings.json'), '{"remoteControl":true}')
  fs.mkdirSync(pockets.passesDir(root), { recursive: true })
  fs.writeFileSync(passFileOf('Home'), JSON.stringify({ claudeAiOauth: pockets.passOf(login('at-live', 'rt-live')) }))
  fs.writeFileSync(passFileOf('Work'), JSON.stringify({ claudeAiOauth: pockets.passOf(login('at-work', 'rt-work')) }))
  let P = (x) => x
  const posixRoot = process.platform === 'win32' ? String(cp.spawnSync('sh', ['-c', 'pwd -P'], { cwd: root, encoding: 'utf8' }).stdout || '').trim() || root : root
  const toPosix = (x) => posixRoot + x.slice(root.length).replace(/\\/g, '/')
  const nativeRoot = posixRoot !== root ? String(cp.spawnSync('sh', ['-c', 'X="$(pwd -P)" "$1" -e "process.stdout.write(process.env.X)"', 'sh', process.execPath], { cwd: root, encoding: 'utf8' }).stdout || '').trim() : ''
  const underNative = (x) => !!nativeRoot && x.replace(/\\/g, '/').toLowerCase().startsWith(nativeRoot.replace(/\\/g, '/').toLowerCase() + '/')
  const fromPosix = (x) => typeof x !== 'string' || posixRoot === root ? x
    : x.startsWith(posixRoot) ? root + x.slice(posixRoot.length).replace(/\//g, path.sep)
      : underNative(x) ? root + x.slice(nativeRoot.length).replace(/\//g, path.sep) : x
  function writePins(o) {
    const lines = []
    lines.push(['pass', 'Home', String(o.pass || Date.now() + 8 * HOUR), P(passFileOf('Home'))].join('\t'))
    lines.push(['pass', 'Work', String(Date.now() + 8 * HOUR), P(passFileOf('Work'))].join('\t'))
    if (o.login) lines.push(['login', 'Home', String(Date.now() + 20 * DAY), P(path.join(root, 'pinning', 'Home'))].join('\t'))
    if (o.live !== false) lines.push('live\t' + (o.live || 'Home'))
    lines.push('chat\t' + PINNED + '\tWork')
    fs.writeFileSync(chatpins.wrapperFile(root), lines.join('\n') + '\n')
  }
  const runners = []
  const exe = path.join(__dirname, '..', 'wrapper', 'claude-wrapper.exe')
  if (process.platform === 'win32') runners.push({ label: 'Windows wrapper', cmd: exe, pre: [], removes: true })
  const shOk = cp.spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' })
  if (shOk.status === 0 && shOk.stdout.trim() === 'ok') runners.push({ label: 'Shell wrapper', cmd: 'sh', pre: [path.join(__dirname, '..', 'wrapper', 'claude-wrapper.sh')], removes: false, posix: process.platform === 'win32' })
  else console.log('  (no sh here: the shell wrapper is checked where there is one)')
  for (const R of runners) {
    P = R.posix ? toPosix : (x) => x
    const run = (chat, extraEnv) => {
      fs.rmSync(inuse, { recursive: true, force: true })
      const env = Object.assign({}, base, { CLAUDESWITCHER_PINS: R.posix ? toPosix(chatpins.wrapperFile(root)) : chatpins.wrapperFile(root) }, extraEnv || {})
      const r = cp.spawnSync(R.cmd, R.pre.concat([process.execPath, fake, '--resume=' + chat]), { env, cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
      let out
      try { out = JSON.parse(r.stdout) } catch { return { bad: r.stdout + r.stderr, notes: [] } }
      out.store = out.store && out.store !== 'asked' ? path.normalize(fromPosix(out.store)) : out.store
      for (const nt of out.notes || []) nt.pocket = fromPosix(nt.pocket)
      return out
    }
    const L = R.label
    writePins({})
    const a = run(ID)
    const pk = a.store
    check(L + ': an unpinned chat gets a pocket of its own under pinning/.pockets', !!pk && pockets.isPocketPath(root, pk), JSON.stringify(a).slice(0, 300))
    check(L + ': it holds the live account\'s pass, never a refresh token', !!a.cred && a.cred.claudeAiOauth.accessToken === 'at-live' && !JSON.stringify(a.cred).includes('refreshToken'))
    check(L + ': its record names the live account and says follow', !!a.rec && a.rec.v === 1 && a.rec.account === 'Home' && a.rec.follow === true, JSON.stringify(a.rec))
    check(L + ': its note names the pocket and says follow', a.notes.length === 1 && a.notes[0].pocket === pk && a.notes[0].name === 'Home' && a.notes[0].follow === true && !a.notes[0].seat, JSON.stringify(a.notes))
    check(L + ': no settings file for a following chat', !a.args.includes('--settings'), JSON.stringify(a.args))
    if (R.removes) check(L + ': the pocket and its record are removed when the chat ends', !!pk && !fs.existsSync(pk) && !fs.existsSync(pk + '.json'))
    if (R.removes) {
      const fakeLogin = path.join(HOME, 'fake-login.js')
      fs.writeFileSync(fakeLogin, "const fs=require('fs'),p=require('path');const s=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR||null;" +
        "if(s)fs.writeFileSync(p.join(s,'.credentials.json'),JSON.stringify({claudeAiOauth:{accessToken:'at-signed',refreshToken:'rt-signed',expiresAt:Date.now()+8*3600e3}}));" +
        "process.stdout.write(JSON.stringify({store:s}))")
      fs.rmSync(inuse, { recursive: true, force: true })
      const env = Object.assign({}, base, { CLAUDESWITCHER_PINS: chatpins.wrapperFile(root) })
      const r = cp.spawnSync(R.cmd, [process.execPath, fakeLogin, '--resume=' + ID], { env, cwd: HOME, input: '', encoding: 'utf8', timeout: 20000 })
      let st = null
      try { st = JSON.parse(r.stdout).store } catch { st = null }
      check(L + ': a sign-in inside the chat, then the chat ends: its pocket and record are left, holding that login', !!st && pockets.isPocketPath(root, st) &&
        fs.existsSync(st + '.json') && hasRt(path.join(st, '.credentials.json')), JSON.stringify({ out: r.stdout, err: r.stderr }).slice(0, 300))
      try { const j = JSON.parse(fs.readFileSync(st + '.json', 'utf8')); j.at = Date.now() - 10 * 60e3; fs.writeFileSync(st + '.json', JSON.stringify(j)) } catch {  }
      pockets.list(root)
      const kept = pockets.signIns(root).map((s) => { try { return credstore.read(s.dir, {}).claudeAiOauth.refreshToken } catch { return null } })
      check(L + ': then the switcher copies that login out and removes the pocket', !!st && !fs.existsSync(st) && !fs.existsSync(st + '.json') && kept.includes('rt-signed'), JSON.stringify(kept))
      for (const s of pockets.signIns(root)) pockets.dropSignIn(root, s.key)
    }
    const b = run(PINNED)
    check(L + ': a pinned chat is as before: a pocket on its account, no follow', !!b.store && pockets.isPocketPath(root, b.store) && b.cred && b.cred.claudeAiOauth.accessToken === 'at-work' &&
      b.rec && b.rec.account === 'Work' && b.rec.follow === undefined && b.notes[0] && b.notes[0].follow === undefined, JSON.stringify(b).slice(0, 300))
    const b2 = run(PINNED, { CLAUDE_CODE_OAUTH_TOKEN: 'sk-pinned' })
    check(L + ': a pinned chat with a token in the environment: still its pocket, the token taken away (today\'s rule)', !!b2.store && pockets.isPocketPath(root, b2.store) && b2.key === null)
    writePins({ live: false })
    const c = run(ID)
    check(L + ': no live line: as Claude Code asked', c.store === null && c.notes.length === 0, JSON.stringify(c).slice(0, 200))
    writePins({})
    const d1 = run(ID, { CLAUDE_CODE_OAUTH_TOKEN: 'sk-x' })
    check(L + ': CLAUDE_CODE_OAUTH_TOKEN set: as asked', d1.store === null && d1.key === 'sk-x' && d1.notes.length === 0, JSON.stringify(d1).slice(0, 200))
    const d2 = run(ID, { CLAUDE_SECURESTORAGE_CONFIG_DIR: 'asked' })
    check(L + ': CLAUDE_SECURESTORAGE_CONFIG_DIR set: as asked', d2.store === 'asked' && d2.notes.length === 0, JSON.stringify(d2).slice(0, 200))
    const d3 = run(ID, { CLAUDE_CONFIG_DIR: path.join(HOME, 'cfg') })
    check(L + ': CLAUDE_CONFIG_DIR set: as asked', d3.store === null && !!d3.cfg && d3.notes.length === 0, JSON.stringify(d3).slice(0, 200))
    const d4 = run(ID, { CLAUDE_CODE_OAUTH_TOKEN: '' })
    check(L + ': set but empty counts as not set: a following pocket', !!d4.store && pockets.isPocketPath(root, d4.store) && d4.rec && d4.rec.follow === true)
    writePins({ pass: Date.now() + 10 * 60e3, login: true })
    const e = run(ID)
    check(L + ': the live pass ends within 15 minutes: as asked, never the pinning folder', e.store === null && e.notes.length === 0, JSON.stringify(e).slice(0, 200))
    writePins({ live: 'Nobody' })
    const f = run(ID)
    check(L + ': a live line for an account with no pass line: as asked', f.store === null && f.notes.length === 0)
    writePins({ live: '../Home' })
    check(L + ': a live line that is no account name: as asked', run(ID).store === null)
  }
  if (!runners.length) check('no wrapper to run here', true)
  const cs = fs.readFileSync(path.join(__dirname, '..', 'wrapper', 'claude-wrapper.cs'), 'utf8')
  const handler = (/CancelKeyPress \+= \(s, e\) => \{([^}]*)\}/.exec(cs) || [])[1] || ''
  check('Windows wrapper: only Ctrl+C is cancelled, never Ctrl+Break', /e\.SpecialKey == ConsoleSpecialKey\.ControlC\)\s*e\.Cancel = true/.test(handler), handler)
}

async function shimChecks() {
  const odd = path.join(HOME, "my root & (x) 100% it's $HOME")
  fs.mkdirSync(path.join(odd, 'pinning'), { recursive: true })
  const pinsFile = chatpins.wrapperFile(odd)
  const exe = path.join(__dirname, '..', 'wrapper', 'claude-wrapper.exe')
  const claudeBin = process.execPath
  check('the real claude in the shim\'s folder: no shim', terminals.writeShim({ root: odd, wrapper: exe, claudeBin: path.join(terminals.shimDir(odd), 'claude.exe'), pinsFile }) === null)
  check('the real claude is the wrapper: no shim', terminals.writeShim({ root: odd, wrapper: exe, claudeBin: exe, pinsFile }) === null)
  check('a path no line can hold: no shim', terminals.writeShim({ root: odd, wrapper: exe, claudeBin: 'C:\\a"b\\claude.exe', pinsFile }) === null &&
    terminals.writeShim({ root: odd, wrapper: exe, claudeBin: '/a\nb/claude', pinsFile }) === null)
  check('no real claude: no shim', terminals.writeShim({ root: odd, wrapper: exe, claudeBin: null, pinsFile }) === null)

  {
    const npm = path.join(HOME, 'npm-like')
    fs.mkdirSync(npm, { recursive: true })
    fs.writeFileSync(path.join(npm, 'claude'), '#!/bin/sh\n')
    const none = terminals.writeShim({ root: odd, wrapper: exe, claudeBin: path.join(npm, 'claude'), pinsFile, platform: 'win32' })
    check('Windows: a claude that is no .exe, .cmd or .bat, nothing beside it: no shim', none === null, JSON.stringify(none))
    fs.writeFileSync(path.join(npm, 'claude.cmd'), '@echo off\r\n')
    const viaCmd = terminals.writeShim({ root: odd, wrapper: exe, claudeBin: path.join(npm, 'claude'), pinsFile, platform: 'win32' })
    check('Windows: the sh script `claude` gives way to the claude.cmd beside it', !!viaCmd && viaCmd.claudeBin === path.join(npm, 'claude.cmd') &&
      !!viaCmd.env && viaCmd.env.CLAUDESWITCHER_CLAUDE === path.join(npm, 'claude.cmd'), JSON.stringify(viaCmd))
    terminals.removeShim(odd, 'win32')
  }

  if (process.platform === 'win32') {
    const w = terminals.writeShim({ root: odd, wrapper: exe, claudeBin, pinsFile })
    check('Windows: claude.cmd in <root>/bin/term', !!w && w.written && w.file === path.join(odd, 'bin', 'term', 'claude.cmd') && fs.existsSync(w.file), JSON.stringify(w))
    check('written only when it differs', terminals.writeShim({ root: odd, wrapper: exe, claudeBin, pinsFile }).written === false)
    const text = fs.readFileSync(w.file, 'utf8')
    check('Windows: the shim is ASCII only and holds no path (cmd reads it in the console\'s code page)', !/[^\x09\x0a\x0d\x20-\x7e]/.test(text) &&
      !text.includes(exe) && !text.includes(claudeBin) && !text.includes(pinsFile), text.slice(0, 200))
    check('Windows: the paths it needs are given for the terminals\' environment', !!w.env && w.env.CLAUDESWITCHER_WRAPPER === exe && w.env.CLAUDESWITCHER_CLAUDE === claudeBin, JSON.stringify(w.env))
    const fake = path.join(HOME, 'shim-claude.js')
    fs.writeFileSync(fake, "process.stdout.write(JSON.stringify({pins:process.env.CLAUDESWITCHER_PINS||null,store:process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR||null,args:process.argv.slice(2)}))")
    const term = (root, extra) => {
      fs.mkdirSync(pockets.passesDir(root), { recursive: true })
      fs.writeFileSync(pockets.passFile(root, 'Home'), JSON.stringify({ claudeAiOauth: pockets.passOf(login('at-term', 'rt-term')) }))
      fs.writeFileSync(chatpins.wrapperFile(root), ['pass', 'Home', String(Date.now() + 8 * HOUR), pockets.passFile(root, 'Home')].join('\t') + '\nlive\tHome\n')
      const env = Object.assign({}, process.env)
      for (const k of ['CLAUDESWITCHER_PINS', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDESWITCHER_WRAPPER', 'CLAUDESWITCHER_CLAUDE']) delete env[k]
      return Object.assign(env, extra || {})
    }
    const typed = (file, env) => {
      const line = '/d /s /c ""' + file + '" "' + fake + '" --resume=66666666-ffff "two words""'
      const r = cp.spawnSync(process.env.ComSpec || 'cmd.exe', [line], { env, cwd: HOME, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 20000 })
      let out = null
      try { out = JSON.parse(r.stdout) } catch { out = null }
      return { out, r }
    }
    const { out, r } = typed(w.file, term(odd, { CLAUDESWITCHER_PINS: pinsFile, ...(w.env || {}) }))
    check('Windows: the shim runs the wrapper with the real claude and every argument, the pins file set', !!out && out.pins === pinsFile &&
      out.args.length === 2 && out.args[0] === '--resume=66666666-ffff' && out.args[1] === 'two words', JSON.stringify({ out, err: r.stderr }).slice(0, 300))
    check('Windows: so claude typed in a terminal gets a following pocket', !!out && !!out.store && pockets.isPocketPath(odd, out.store), out && out.store)

    const jr = path.join(HOME, 'Jürgen 山田', 'root')
    fs.mkdirSync(path.join(jr, 'bin'), { recursive: true })
    const jexe = path.join(jr, 'bin', 'claude-wrapper.exe')
    fs.copyFileSync(exe, jexe)
    const jw = terminals.writeShim({ root: jr, wrapper: jexe, claudeBin, pinsFile: chatpins.wrapperFile(jr) })
    const j = jw ? typed(jw.file, term(jr, { CLAUDESWITCHER_PINS: chatpins.wrapperFile(jr), ...(jw.env || {}) })) : { out: null, r: {} }
    check('Windows: a home folder named with letters outside the console\'s code page: the wrapper runs, the pins file set, a pocket there',
      !!j.out && j.out.pins === chatpins.wrapperFile(jr) && !!j.out.store && pockets.isPocketPath(jr, j.out.store) && j.out.args[1] === 'two words',
      JSON.stringify({ out: j.out, err: j.r.stderr }).slice(0, 300))

    const other = path.join(HOME, 'other claude')
    fs.mkdirSync(other, { recursive: true })
    const plain = path.join(HOME, 'plain-claude.js')
    fs.writeFileSync(plain, "process.stdout.write(JSON.stringify({plain:true,args:process.argv.slice(2)}))")
    fs.writeFileSync(path.join(other, 'claude.cmd'), '@"' + process.execPath + '" "' + plain + '" %*\r\n')
    const viaPath = (extra) => {
      const env = term(odd, extra)
      env.PATH = w.dir + ';' + other + ';' + (process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '')
      const r2 = cp.spawnSync(process.env.ComSpec || 'cmd.exe', ['/d /s /c "claude --resume=66666666-ffff "two words""'], { env, cwd: HOME, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 20000 })
      let o2 = null
      try { o2 = JSON.parse(r2.stdout) } catch { o2 = null }
      return { o2, r2 }
    }
    const a = viaPath({ CLAUDESWITCHER_PINS: pinsFile })
    check('Windows: typed in a terminal opened before (no shim paths there): the next claude on PATH, every argument', !!a.o2 && a.o2.plain === true &&
      a.o2.args.join('|') === '--resume=66666666-ffff|two words', JSON.stringify({ out: a.r2.stdout, err: a.r2.stderr }).slice(0, 300))
    const b = viaPath({ CLAUDESWITCHER_PINS: pinsFile, CLAUDESWITCHER_WRAPPER: path.join(HOME, 'gone', 'claude-wrapper.exe'), CLAUDESWITCHER_CLAUDE: claudeBin })
    check('Windows: the wrapper gone (an older version\'s folder): the next claude on PATH', !!b.o2 && b.o2.plain === true, JSON.stringify({ out: b.r2.stdout, err: b.r2.stderr }).slice(0, 300))
    fs.rmSync(path.join(other, 'claude.cmd'))
    const c = viaPath({})
    check('Windows: no other claude on PATH: "not found", never this file again', !c.o2 && c.r2.status === 9009 && /not found/.test(c.r2.stderr || ''),
      JSON.stringify({ status: c.r2.status, out: c.r2.stdout, err: c.r2.stderr }).slice(0, 300))
  }

  const shOk = cp.spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' })
  if (shOk.status === 0 && shOk.stdout.trim() === 'ok') {
    const posix = (x) => process.platform === 'win32' ? String(cp.spawnSync('sh', ['-c', 'cd "$1" && pwd -P', 'sh', x], { encoding: 'utf8' }).stdout || '').trim() : x
    const proot = path.join(odd, 'posix')
    fs.mkdirSync(path.join(proot, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(proot, 'other'), { recursive: true })
    const P = posix(proot)
    const wrapper = path.join(proot, 'bin', 'claude-wrapper.sh')
    fs.writeFileSync(wrapper, '#!/bin/sh\nprintf \'wrapper|%s|\' "$CLAUDESWITCHER_PINS"; for a in "$@"; do printf \'%s|\' "$a"; done\n')
    fs.chmodSync(wrapper, 0o755)
    const realClaude = path.join(proot, 'other', 'claude')
    fs.writeFileSync(realClaude, '#!/bin/sh\nprintf \'plain|\'; for a in "$@"; do printf \'%s|\' "$a"; done\n')
    fs.chmodSync(realClaude, 0o755)
    const file = path.join(proot, 'bin', 'term', 'claude')
    let w = null
    if (process.platform === 'win32') {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, terminals._test.shimText({ platform: 'linux', dir: P + '/bin/term', wrapper: P + '/bin/claude-wrapper.sh', claudeBin: P + '/other/claude', pinsFile: P + '/pins.tsv' }))
      w = { file }
    } else w = terminals.writeShim({ root: proot, wrapper, claudeBin: realClaude, pinsFile: P + '/pins.tsv', platform: 'linux' })
    check('macOS and Linux: a sh script `claude` in <root>/bin/term', !!w && w.file === file && fs.readFileSync(file, 'utf8').startsWith('#!/bin/sh\n'), JSON.stringify(w))
    if (process.platform !== 'win32') check('its mode is 755', (fs.statSync(file).mode & 0o777) === 0o755)
    const driver = path.join(proot, 'type-claude.sh')
    fs.writeFileSync(driver, 'PATH="$1:$2:$PATH"\nexport PATH\nexec claude "it\'s" \'a b\' \'$HOME\'\n')
    const run = () => cp.spawnSync('sh', [P + '/type-claude.sh', P + '/bin/term', P + '/other'], { encoding: 'utf8', timeout: 20000 })
    const r = run()
    check('macOS and Linux: claude runs the wrapper with the real claude and every argument as given, the pins file set',
      r.stdout === 'wrapper|' + P + '/pins.tsv|' + P + "/other/claude|it's|a b|$HOME|", JSON.stringify({ out: r.stdout, err: r.stderr }))
    fs.rmSync(wrapper)
    const r2 = run()
    check('the wrapper gone: the next claude on PATH runs, as without the Switcher (never the shim again)', r2.stdout === "plain|it's|a b|$HOME|", JSON.stringify({ out: r2.stdout, err: r2.stderr }))
  } else console.log('  (no sh here: the sh shim is checked where there is one)')
}

main().catch((e) => { console.error(e); process.exit(1) })
