require('./fake-security')

const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const seats = require('../lib/seats.js')
const logins = require('../lib/logins.js')
const locks = require('../lib/locks.js')
const tracker = require('../lib/tracker.js')

let pass = 0
let fail = 0
function check(what, ok, extra) {
  if (ok) { pass++; console.log('  ok   ' + what) } else { fail++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const H = 3600e3
const D = 24 * H
const NOW = Date.now()
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-seats-'))
const EXE = path.join(__dirname, '..', 'wrapper', 'claude-wrapper.exe')
const ON = seats.supported(process.platform)

function login(tag, atIn, endsIn) {
  return { claudeAiOauth: { accessToken: 'AT-' + tag, refreshToken: 'RT-' + tag, expiresAt: NOW + atIn,
    refreshTokenExpiresAt: NOW + (endsIn || 20 * D), scopes: ['user:inference'], subscriptionType: 'max' } }
}
const credFile = (root, name) => path.join(root, 'pinning', name, '.credentials.json')
const readCred = (root, name) => { try { return JSON.parse(fs.readFileSync(credFile(root, name), 'utf8')) } catch { return null } }
const rt = (c) => (c && c.claudeAiOauth && c.claudeAiOauth.refreshToken) || null

let n = 0
function setup(over) {
  const o = over || {}
  const root = o.root || path.join(TMP, 'r' + (++n))
  const given = (k, dflt) => ('' + k in o ? o[k] : dflt)
  for (const [name, c, end] of [['Home', given('home', login('home', 8 * H)), 20 * D], ['Work', given('work', login('work', 8 * H, 25 * D)), 25 * D]]) {
    fs.mkdirSync(path.join(root, 'pinning', name), { recursive: true })
    if (c) fs.writeFileSync(credFile(root, name), JSON.stringify(c))
    fs.writeFileSync(path.join(root, 'pinning', name + '.json'), JSON.stringify({ v: 1, expiresAt: o[name + 'End'] || NOW + end }))
  }
  const pid = o.pid || 4242
  const seat = seats.create(root, pid, 'Home')
  fs.mkdirSync(path.join(root, 'pinning', '.inuse'), { recursive: true })
  fs.writeFileSync(path.join(root, 'pinning', '.inuse', pid + '.json'), JSON.stringify({ v: 1, name: 'Home', pid, sessionId: 'chat-' + n, cwd: '/x', startedAt: NOW, seat }))
  return { root, seat, pid, id: String(pid), sessionId: 'chat-' + n }
}
const alive = (pids) => (pid) => pids.includes(pid)
const base = (t, extra) => Object.assign({ pidAlive: alive([t.pid]), wrapperExe: EXE, verifyDelayMs: 0, waitMs: 0 }, extra)

;(async () => {
  console.log('-- where seats are --')
  check('Windows and Linux have seats, macOS does not', seats.supported('win32') && seats.supported('linux') && !seats.supported('darwin'))
  check('a macOS move says there is no seat (the reopen move is used)', (await seats.move(TMP, ['1'], 'Work', { platform: 'darwin' })).reason === 'no-seat')

  if (!ON) {
    console.log('  (no seats on this system: the rest is checked on Windows and Linux)')
  } else {
    console.log('-- making, reading and removing a seat --')
    const t = setup()
    check('a seat is a link in pinning/.seats named by the pid', t.seat === path.join(t.root, 'pinning', '.seats', '4242') && fs.lstatSync(t.seat).isSymbolicLink())
    check('it reads as the account it points at', seats.accountOf(t.root, t.seat) === 'Home')
    check('and leads to that account\'s login', rt(JSON.parse(fs.readFileSync(path.join(t.seat, '.credentials.json'), 'utf8'))) === 'RT-home')
    check('a path outside pinning/.seats is never a seat', seats.accountOf(t.root, path.join(t.root, 'pinning', 'Home')) === null && !seats.isSeatPath(t.root, path.join(t.root, 'x', '.seats', '1')))
    const listed = seats.list(t.root, { pidAlive: alive([4242]) })
    check('list: the live seat with its chat, the account it started on and the one it is on now', listed.length === 1 && listed[0].id === '4242' &&
      listed[0].sessionId === t.sessionId && listed[0].startedOn === 'Home' && listed[0].account === 'Home' && listed[0].seat === t.seat)
    check('forChat finds it by the chat\'s id, and nothing for another chat', seats.forChat(t.root, t.sessionId, { pidAlive: alive([4242]) }).id === '4242' &&
      seats.forChat(t.root, 'other', { pidAlive: alive([4242]) }) === null)

    const planted = path.join(t.root, 'pinning', 'Home', 'planted.txt')
    fs.writeFileSync(planted, 'keep me')
    check('list removes a seat whose chat has ended', seats.list(t.root, { pidAlive: alive([]) }).length === 0 && !fs.existsSync(t.seat))
    check('removing a seat leaves the login and everything else in its folder', fs.existsSync(planted) && rt(readCred(t.root, 'Home')) === 'RT-home')
    const c = setup()
    const victim = path.join(c.root, 'pinning', 'Home', 'planted.txt')
    fs.writeFileSync(victim, 'x')
    for (const f of fs.readdirSync(c.seat)) fs.rmSync(path.join(c.seat, f), { recursive: true, force: true })
    check('(control: a recursive delete through the seat would have removed the login and the file)', !fs.existsSync(victim) && !readCred(c.root, 'Home'))
    const real = path.join(t.root, 'pinning', '.seats', '999999')
    fs.mkdirSync(real, { recursive: true })
    fs.writeFileSync(path.join(real, 'inside.txt'), 'x')
    check('a real folder where a seat would be is never removed', seats.removeSeat(real) === false && fs.existsSync(path.join(real, 'inside.txt')))
    seats.list(t.root, { pidAlive: alive([]) })
    check('not even by list\'s clean-up', fs.existsSync(path.join(real, 'inside.txt')))

    console.log('-- moving a seat --')
    const m = setup()
    const moved = await seats.move(m.root, [m.id], 'Work', base(m))
    check('a live chat\'s seat moves to another account\'s login', moved.ok && JSON.stringify(moved.moved) === JSON.stringify([m.id]) && seats.accountOf(m.root, m.seat) === 'Work')
    check('the chat now reads that account\'s login through its seat', rt(JSON.parse(fs.readFileSync(path.join(m.seat, '.credentials.json'), 'utf8'))) === 'RT-work')
    check('both logins stay where they were, untouched', rt(readCred(m.root, 'Home')) === 'RT-home' && rt(readCred(m.root, 'Work')) === 'RT-work')
    const ch = await moved.checked
    check('looked at again afterwards: each folder holds its own login', ch.ok && ch.problems.length === 0)
    check('Claude Code\'s renewal lock, held for the turn, is let go', !fs.existsSync(path.join(m.root, 'pinning', 'Work', '.oauth_refresh.lock')) &&
      !fs.existsSync(path.join(m.root, 'pinning', 'Home', '.oauth_refresh.lock')))
    check('moving it again to where it is: "same"', (await seats.move(m.root, [m.id], 'Work', base(m))).reason === 'same')
    const back = await seats.move(m.root, [m.id], 'Home', base(m))
    check('and back again', back.ok && seats.accountOf(m.root, m.seat) === 'Home')

    await seats.move(m.root, [m.id], 'Work', base(m))
    const onWork = logins.listInUse(m.root, 'Work', { pidAlive: alive([m.pid]) })
    check('listInUse counts a moved chat on the account its seat points at now', onWork.length === 1 && onWork[0].name === 'Work' && onWork[0].startedOn === 'Home' && onWork[0].seat === m.seat)
    check('and no longer on the one it started on', logins.listInUse(m.root, 'Home', { pidAlive: alive([m.pid]) }).length === 0)
    check('a marker without a seat still counts on its own account', (() => {
      fs.writeFileSync(path.join(m.root, 'pinning', '.inuse', '77.json'), JSON.stringify({ v: 1, name: 'Home', pid: 77, sessionId: 's77' }))
      const r = logins.listInUse(m.root, 'Home', { pidAlive: alive([m.pid, 77]) })
      return r.length === 1 && r[0].pid === 77 && r[0].seat === null
    })())
    fs.writeFileSync(path.join(m.root, 'pinning', '.inuse', '78.json'), JSON.stringify({ v: 1, name: 'Home', pid: 78, seat: path.join(m.root, 'pinning', 'Work') }))
    check('a marker naming something outside pinning/.seats as its seat counts on its own account', logins.listInUse(m.root, 'Home', { pidAlive: alive([78]) }).some((u) => u.pid === 78 && u.seat === null))

    console.log('-- when a seat is not moved --')
    const none = setup()
    check('an unknown seat: "no-seat"', (await seats.move(none.root, ['1'], 'Work', base(none))).reason === 'no-seat')
    check('a seat whose chat has ended: "no-seat"', (await seats.move(none.root, [none.id], 'Work', base(none, { pidAlive: alive([]) }))).reason === 'no-seat')
    const nr = setup({ WorkEnd: NOW + 30 * 60e3 })
    check('a target whose login ends within the hour: "not-ready", the seat unmoved', (await seats.move(nr.root, [nr.id], 'Work', base(nr))).reason === 'not-ready' && seats.accountOf(nr.root, nr.seat) === 'Home')
    const empty = setup({ work: null })
    check('a target with no login in its folder: "not-ready"', (await seats.move(empty.root, [empty.id], 'Work', base(empty))).reason === 'not-ready')
    const lk = setup()
    const release = locks.tryAcquire(lk.root, tracker.accountLock('Work'), tracker.LOCK_STALE_MS)
    check('while another window holds an account\'s lock: "locked", the seat unmoved', (await seats.move(lk.root, [lk.id], 'Work', base(lk))).reason === 'locked' && seats.accountOf(lk.root, lk.seat) === 'Home')
    release()

    const cl = setup()
    fs.mkdirSync(path.join(cl.root, 'pinning', 'Home', '.oauth_refresh.lock'))
    check('while a chat holds Claude Code\'s renewal lock on the old account: "renewing"', (await seats.move(cl.root, [cl.id], 'Work', base(cl))).reason === 'renewing' && seats.accountOf(cl.root, cl.seat) === 'Home')
    fs.rmdirSync(path.join(cl.root, 'pinning', 'Home', '.oauth_refresh.lock'))
    fs.mkdirSync(path.join(cl.root, 'pinning', 'Work.lock'))
    check('or its older lock beside the new account\'s folder', (await seats.move(cl.root, [cl.id], 'Work', base(cl))).reason === 'renewing')
    const old = new Date(Date.now() - 5 * 60e3)
    fs.utimesSync(path.join(cl.root, 'pinning', 'Work.lock'), old, old)
    check('a lock left stale by a chat that ended does not stop it', (await seats.move(cl.root, [cl.id], 'Work', base(cl))).ok)
    const st = setup()
    const stLock = path.join(st.root, 'pinning', 'Home', '.oauth_refresh.lock')
    fs.mkdirSync(stLock)
    fs.utimesSync(stLock, old, old)
    let stHeld = null
    const stRes = await seats.move(st.root, [st.id], 'Work', base(st, { point: (seat, target) => {
      try { stHeld = Date.now() - fs.statSync(stLock).mtimeMs < 30000 } catch { stHeld = false }
      fs.unlinkSync(seat); fs.symlinkSync(target, seat, process.platform === 'win32' ? 'junction' : 'dir')
    } }))
    check('a stale renewal lock in the folder is removed and taken for the turn, then let go', stRes.ok && stHeld === true && !fs.existsSync(stLock), JSON.stringify({ ok: stRes.ok, stHeld }))
    const fr = setup()
    const frLock = path.join(fr.root, 'pinning', 'Work', '.oauth_refresh.lock')
    fs.mkdirSync(frLock)
    check('a fresh one (a renewal under way) is left alone: "renewing"', (await seats.move(fr.root, [fr.id], 'Work', base(fr))).reason === 'renewing' && fs.existsSync(frLock) && seats.accountOf(fr.root, fr.seat) === 'Home')

    const two = setup()
    const seat2 = seats.create(two.root, 4243, 'Home')
    fs.writeFileSync(path.join(two.root, 'pinning', '.inuse', '4243.json'), JSON.stringify({ v: 1, name: 'Home', pid: 4243, sessionId: two.sessionId, cwd: '/x', startedAt: NOW + 1, seat: seat2 }))
    const both = base(two, { pidAlive: alive([4242, 4243]) })
    const all2 = seats.allForChat(two.root, two.sessionId, both)
    check('allForChat gives every seat of a chat open twice', all2.length === 2 && all2.every((s) => s.sessionId === two.sessionId))
    let calls = 0
    const half = await seats.move(two.root, all2.map((s) => s.id), 'Work', Object.assign({}, both, { point: (seat, target) => {
      if (++calls === 2) throw new Error('made-up failure')
      fs.unlinkSync(seat); fs.symlinkSync(target, seat, process.platform === 'win32' ? 'junction' : 'dir')
    } }))
    check('when the second seat can\'t be turned, the first is turned back: neither moved', !half.ok && half.reason === 'error' && calls >= 2 &&
      seats.accountOf(two.root, two.seat) === 'Home' && seats.accountOf(two.root, seat2) === 'Home' && (half.moved || []).length === 0, JSON.stringify(half))
    const whole = await seats.move(two.root, all2.map((s) => s.id), 'Work', both)
    check('and when both can be, both move', whole.ok && seats.accountOf(two.root, two.seat) === 'Work' && seats.accountOf(two.root, seat2) === 'Work')
    const during = setup()
    let seen = null
    await seats.move(during.root, [during.id], 'Work', base(during, { point: (seat, target) => {
      seen = fs.existsSync(path.join(during.root, 'pinning', 'Home', '.oauth_refresh.lock')) && fs.existsSync(path.join(during.root, 'pinning', 'Work', '.oauth_refresh.lock'))
      fs.unlinkSync(seat); fs.symlinkSync(target, seat, process.platform === 'win32' ? 'junction' : 'dir')
    } }))
    check('during the turn the switcher holds Claude Code\'s renewal lock in both folders', seen === true)
    {
      const tt = setup()
      const seatB = seats.create(tt.root, 4244, 'Home')
      fs.writeFileSync(path.join(tt.root, 'pinning', '.inuse', '4244.json'), JSON.stringify({ v: 1, name: 'Home', pid: 4244, sessionId: tt.sessionId, cwd: '/x', startedAt: NOW + 1, seat: seatB }))
      const oo = base(tt, { pidAlive: alive([4242, 4244]) })
      const ttLock = path.join(tt.root, 'pinning', 'Home', '.oauth_refresh.lock')
      const ages = []
      const realNow = Date.now
      let r
      try {
        r = await seats.move(tt.root, seats.allForChat(tt.root, tt.sessionId, oo).map((s) => s.id), 'Work', Object.assign({}, oo, { point: (seat, target) => {
          ages.push(Date.now() - fs.statSync(ttLock).mtimeMs)
          const was = Date.now
          Date.now = () => was() + 55e3
          fs.unlinkSync(seat); fs.symlinkSync(target, seat, process.platform === 'win32' ? 'junction' : 'dir')
        } }))
      } finally { Date.now = realNow }
      check('our copy of the renewal lock is touched again before each seat turns', r.ok && ages.length === 2 && ages[1] < 30000, JSON.stringify({ ok: r.ok, ages }))
      const to2 = setup()
      const toLock = path.join(to2.root, 'pinning', 'Work', '.oauth_refresh.lock')
      const r2 = await seats.move(to2.root, [to2.id], 'Work', base(to2, { point: (seat, target) => {
        fs.rmdirSync(toLock); fs.mkdirSync(toLock)
        const t = new Date(Date.now() - 3000)
        fs.utimesSync(toLock, t, t)
        fs.unlinkSync(seat); fs.symlinkSync(target, seat, process.platform === 'win32' ? 'junction' : 'dir')
      } }))
      check('a renewal lock a chat made meanwhile is left alone when the turn ends', r2.ok && fs.existsSync(toLock), JSON.stringify(r2))
    }

    async function renewalAcrossAMove(atIn) {
      const r = setup({ home: login('home', atIn) })
      const started = readCred(r.root, 'Home')
      const res = await seats.move(r.root, [r.id], 'Work', base(r))
      fs.writeFileSync(path.join(r.seat, '.credentials.json'), JSON.stringify({ claudeAiOauth: { ...started.claudeAiOauth, accessToken: 'AT-home2', refreshToken: 'RT-home2', expiresAt: NOW + 8 * H } }))
      return { res, home: rt(readCred(r.root, 'Home')), work: rt(readCred(r.root, 'Work')), checked: res.checked ? await res.checked : null, r }
    }
    const near = await renewalAcrossAMove(5 * 60e3)
    check('an old login with 5 minutes left (a renewal may be under way): "renewing", the seat unmoved', near.res.reason === 'renewing' && seats.accountOf(near.r.root, near.r.seat) === 'Home')
    check('so the renewal lands in its own folder and the other login is untouched', near.home === 'RT-home2' && near.work === 'RT-work')
    const edge = setup({ home: login('home', 15 * 60e3 - 5000) })
    check('the same just under 15 minutes', (await seats.move(edge.root, [edge.id], 'Work', base(edge))).reason === 'renewing')

    const mx = setup()
    const said = []
    const told = []
    const res = await seats.move(mx.root, [mx.id], 'Work', base(mx, { log: (l) => said.push(l), activity: (l) => said.push('activity: ' + l), onProblem: (p) => told.push(p),
      sleep: async () => { fs.writeFileSync(credFile(mx.root, 'Work'), JSON.stringify(login('home', 8 * H, 20 * D))) } }))
    const after = await res.checked
    check('a folder found holding the other account\'s login afterwards is reported', !after.ok && after.problems.some((p) => p.folder === 'Work' && p.holds === 'Home'))
    check('in the log and the Activity log, in plain words', said.length === 2 && said[0].includes('the pinning folder of "Work" holds the login of "Home"') && said[1].startsWith('activity: '))
    const rec = seats.readMixup(mx.root)
    check('and remembered for the notice; nothing is moved back', rec && rec.to === 'Work' && rec.problems.length === 1 && told.length === 1 &&
      rt(readCred(mx.root, 'Work')) === 'RT-home' && rt(readCred(mx.root, 'Home')) === 'RT-home')
    const taken = [seats.takeMixup(mx.root), seats.takeMixup(mx.root)]
    check('the record is taken by one window only, to tell it once, and is gone then', !!taken[0] && taken[0].to === 'Work' && taken[1] === null &&
      seats.readMixup(mx.root) === null && seats.mixupLine(taken[0]) === 'After moving a chat from "Home" to "Work": the pinning folder of "Work" holds the login of "Home". Nothing was moved back.')
    seats.forgetMixup(mx.root)
    check('the memory can be dropped', seats.readMixup(mx.root) === null)
    const renewedOk = setup()
    const r2 = await seats.move(renewedOk.root, [renewedOk.id], 'Work', base(renewedOk, {
      sleep: async () => { fs.writeFileSync(credFile(renewedOk.root, 'Work'), JSON.stringify(login('work-renewed', 8 * H, 25 * D))) } }))
    check('a folder whose own login was renewed meanwhile is fine', (await r2.checked).ok)
    const gone = setup()
    const r3 = await seats.move(gone.root, [gone.id], 'Work', base(gone, { sleep: async () => { fs.rmSync(credFile(gone.root, 'Home')) } }))
    check('a folder left with no login is reported', (await r3.checked).problems.some((p) => p.folder === 'Home' && p.holds === null))

    if (process.platform === 'win32') {
      console.log('-- the Windows wrapper --')
      const w = setup()
      const point = (args) => cp.spawnSync(EXE, ['--switcher-seat-point'].concat(args), { encoding: 'utf8', timeout: 20000 })
      check('--switcher-seat-point turns a seat in place', point([w.seat, path.join(w.root, 'pinning', 'Work')]).status === 0 && seats.accountOf(w.root, w.seat) === 'Work')
      check('it never points at a folder outside the seat\'s own pinning folder', point([w.seat, TMP]).status === 1 && seats.accountOf(w.root, w.seat) === 'Work')
      check('it never turns a real folder into a link', point([path.join(w.root, 'pinning', 'Home'), path.join(w.root, 'pinning', 'Work')]).status === 1 &&
        !fs.lstatSync(path.join(w.root, 'pinning', 'Home')).isSymbolicLink())
      check('nor anything not named like a seat', (() => {
        const odd = path.join(w.root, 'pinning', '.seats', 'odd')
        fs.symlinkSync(path.join(w.root, 'pinning', 'Home'), odd, 'junction')
        const r = point([odd, path.join(w.root, 'pinning', 'Work')]).status
        fs.unlinkSync(odd)
        return r === 1
      })())
      {
        const as = setup()
        let seenHeld = false
        const iv = setInterval(() => { if (fs.existsSync(path.join(as.root, 'pinning', 'Work', '.oauth_refresh.lock'))) seenHeld = true }, 1)
        const r = await seats.move(as.root, [as.id], 'Work', base(as))
        clearInterval(iv)
        check('the wrapper\'s turn runs without blocking the extension, with the locks held across it', r.ok && seenHeld && seats.accountOf(as.root, as.seat) === 'Work' &&
          !fs.existsSync(path.join(as.root, 'pinning', 'Work', '.oauth_refresh.lock')))
      }
      check('it turns only a seat whose .seats folder is inside a folder named pinning', (() => {
        const other = path.join(TMP, 'not-pinning-' + n)
        fs.mkdirSync(path.join(other, '.seats'), { recursive: true })
        fs.mkdirSync(path.join(other, 'A'))
        fs.mkdirSync(path.join(other, 'B'))
        const j = path.join(other, '.seats', '5')
        fs.symlinkSync(path.join(other, 'A'), j, 'junction')
        const r = point([j, path.join(other, 'B')])
        const stays = path.basename(fs.readlinkSync(j).replace(/[\\/]+$/, '')) === 'A'
        fs.unlinkSync(j)
        return r.status === 1 && /pinning folder/.test(r.stderr) && stays
      })())
      check('and only when the seat already points at an account folder in that same pinning folder', (() => {
        const j = path.join(w.root, 'pinning', '.seats', '6')
        fs.symlinkSync(TMP, j, 'junction')
        const r = point([j, path.join(w.root, 'pinning', 'Work')])
        const stays = fs.readlinkSync(j).replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '').toLowerCase() === TMP.replace(/[\\/]+$/, '').toLowerCase()
        fs.unlinkSync(j)
        return r.status === 1 && /beside it/.test(r.stderr) && stays
      })())

      const fake = path.join(TMP, 'fake-claude.js')
      fs.writeFileSync(fake, "const fs=require('fs'),p=require('path');const s=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;const d=process.env.FAKE_INUSE;" +
        "let notes=[];try{notes=fs.readdirSync(d).map((n)=>JSON.parse(fs.readFileSync(p.join(d,n),'utf8')))}catch{}" +
        "let link=false,cred=null;try{link=fs.lstatSync(s).isSymbolicLink();cred=JSON.parse(fs.readFileSync(p.join(s,'.credentials.json'),'utf8')).claudeAiOauth.refreshToken}catch{}" +
        "process.stdout.write(JSON.stringify({store:s,link,cred,notes}))")
      const wr = setup()
      fs.writeFileSync(path.join(wr.root, 'pins.tsv'), ['login\tHome\t' + (NOW + 20 * D) + '\t' + path.join(wr.root, 'pinning', 'Home'), 'chat\tabcdef12-3456\tHome'].join('\n') + '\n')
      const env = Object.assign({}, process.env, { CLAUDESWITCHER_PINS: path.join(wr.root, 'pins.tsv'), FAKE_INUSE: path.join(wr.root, 'pinning', '.inuse') })
      delete env.CLAUDE_SECURESTORAGE_CONFIG_DIR
      fs.rmSync(path.join(wr.root, 'pinning', '.inuse'), { recursive: true, force: true })
      const run = () => { const r = cp.spawnSync(EXE, [process.execPath, fake, '--resume=abcdef12-3456'], { env, input: '', encoding: 'utf8', timeout: 20000 }); try { return JSON.parse(r.stdout) } catch { return { raw: r.stdout + r.stderr } } }
      const got = run()
      const note = got.notes && got.notes[0]
      check('a pinned chat starts with its own seat as its login folder', got.store && path.dirname(got.store) === path.join(wr.root, 'pinning', '.seats') && got.link === true, JSON.stringify(got))
      check('the seat leads to its account\'s login', got.cred === 'RT-home')
      check('the in-use marker names the seat, beside the account', note && note.seat === got.store && note.name === 'Home' && path.basename(note.seat) === String(note.pid))
      check('the seat is removed when the chat ends, the login stays', got.store && !fs.existsSync(got.store) && rt(readCred(wr.root, 'Home')) === 'RT-home')
      fs.rmSync(path.join(wr.root, 'pinning', '.seats'), { recursive: true, force: true })
      check('(Node\'s own recursive delete of the seats folder removes the links, not the logins)', rt(readCred(wr.root, 'Home')) === 'RT-home')
      fs.writeFileSync(path.join(wr.root, 'pinning', '.seats'), 'not a folder')
      const fb = run()
      check('no seat can be made: started on the account\'s folder, as before, and the marker has no seat', fb.store === path.join(wr.root, 'pinning', 'Home') && fb.link === false &&
        fb.notes && fb.notes[0] && fb.notes[0].seat === undefined, JSON.stringify(fb))
      fs.rmSync(path.join(wr.root, 'pinning', '.seats'))

      {
        const longName = path.join(TMP, 'a switcher folder with a long name')
        fs.mkdirSync(longName)
        const sh = cp.spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'for %I in ("' + longName + '") do @echo %~sI'],
          { encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true, timeout: 20000 })
        const short = String(sh.stdout || '').trim()
        if (sh.status !== 0 || !short || short.toLowerCase() === longName.toLowerCase() || !fs.existsSync(short)) {
          console.log('  (no 8.3 short names on this drive: the short-named folder is not checked)')
        } else {
          const sr = setup({ root: path.join(short, 'r') })
          fs.writeFileSync(path.join(sr.root, 'pins.tsv'), ['login\tHome\t' + (NOW + 20 * D) + '\t' + path.join(sr.root, 'pinning', 'Home'), 'chat\tabcdef12-3456\tHome'].join('\n') + '\n')
          fs.rmSync(path.join(sr.root, 'pinning', '.inuse'), { recursive: true, force: true })
          const seen = path.join(TMP, 'fake-claude-seat.js')
          fs.writeFileSync(seen, "const fs=require('fs'),p=require('path');const seats=require(" + JSON.stringify(path.join(__dirname, '..', 'lib', 'seats.js')) + ");" +
            "const root=process.env.FAKE_ROOT,s=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR,d=p.join(root,'pinning','.inuse');" +
            "let note=null,cred=null;try{note=JSON.parse(fs.readFileSync(p.join(d,fs.readdirSync(d)[0]),'utf8'))}catch{}" +
            "try{cred=JSON.parse(fs.readFileSync(p.join(s,'.credentials.json'),'utf8')).claudeAiOauth.refreshToken}catch{}" +
            "process.stdout.write(JSON.stringify({store:s||null,cred,seat:note&&note.seat,on:note&&note.seat?seats.accountOf(root,note.seat):null," +
            "listed:seats.list(root,{pidAlive:()=>true}).map((x)=>x.account)}))")
          const senv = Object.assign({}, process.env, { CLAUDESWITCHER_PINS: path.join(sr.root, 'pins.tsv'), FAKE_ROOT: sr.root })
          delete senv.CLAUDE_SECURESTORAGE_CONFIG_DIR
          const sres = cp.spawnSync(EXE, [process.execPath, seen, '--resume=abcdef12-3456'], { env: senv, input: '', encoding: 'utf8', timeout: 20000 })
          let sgot = {}
          try { sgot = JSON.parse(sres.stdout) } catch { sgot = { raw: sres.stdout + sres.stderr } }
          check('a Switcher folder named by its short name: a pinned chat still starts on its account, through its own seat',
            sgot.cred === 'RT-home' && !!sgot.store && path.dirname(sgot.store) === path.join(sr.root, 'pinning', '.seats') && sgot.seat === sgot.store, JSON.stringify(sgot))
          check('and the switcher reads that seat as on its account', sgot.on === 'Home' && JSON.stringify(sgot.listed) === '["Home"]', JSON.stringify(sgot))
          const sm = setup({ root: path.join(short, 'm') })
          const smoved = await seats.move(sm.root, [sm.id], 'Work', base(sm))
          check('and a seat there moves to another account\'s login through the wrapper\'s turn', smoved.ok && seats.accountOf(sm.root, sm.seat) === 'Work' &&
            rt(JSON.parse(fs.readFileSync(path.join(sm.seat, '.credentials.json'), 'utf8'))) === 'RT-work', JSON.stringify(smoved))
        }
      }
      const self = cp.spawnSync(EXE, ['--switcher-selftest'], { encoding: 'utf8' })
      check('the selftest says the new version', self.stdout === 'claudeswitcher-wrapper ok 1.11.2\n')
    }
  }
  const shSelf = cp.spawnSync('sh', [path.join(__dirname, '..', 'wrapper', 'claude-wrapper.sh'), '--switcher-selftest'], { encoding: 'utf8' })
  if (shSelf.status === 0) check('the macOS/Linux wrapper\'s selftest says the new version', shSelf.stdout === 'claudeswitcher-wrapper ok 1.11.2\n')

  fs.rmSync(TMP, { recursive: true, force: true })
  console.log(pass + ' passed, ' + fail + ' failed')
  assert.strictEqual(fail, 0, 'seat tests failed')
})().catch((e) => { console.error(e); process.exit(1) })
