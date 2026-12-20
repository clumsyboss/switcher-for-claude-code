const cp = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const chatlink = require('./chatlink')
const credstore = require('./credstore')
const fsx = require('./fsx')
const store = require('./store')

const SEATS = '.seats'
const POINT_FLAG = '--switcher-seat-point'
const RENEW_MARGIN_MS = 15 * 60 * 1000
const READY_MARGIN_MS = 60 * 60 * 1000
const VERIFY_DELAY_MS = 3000
const LOCK_WAIT_MS = 10000
const CLAUDE_LOCK = '.oauth_refresh.lock'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function supported(platform) {
  const p = platform || process.platform
  return p === 'win32' || p === 'linux'
}

function pinningRoot(root) { return path.join(root, 'pinning') }
function seatsDir(root) { return path.join(root, 'pinning', SEATS) }
function seatPath(root, id) { return path.join(seatsDir(root), String(id)) }
function accountDir(root, name) { return path.join(root, 'pinning', name) }

function samePath(a, b) {
  const n = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b)
}

function isSeatPath(root, p) {
  if (typeof p !== 'string' || !p) return false
  return /^\d{1,10}$/.test(path.basename(p)) && samePath(path.dirname(p), seatsDir(root))
}

function isLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink() } catch { return false }
}

function accountOf(root, seat) {
  if (!isSeatPath(root, seat) || !isLink(seat)) return null
  let t
  try { t = fs.readlinkSync(seat) } catch { return null }
  t = String(t).replace(/^\\\\\?\\/, '').replace(/^\\\?\?\\/, '')
  if (!path.isAbsolute(t)) t = path.resolve(path.dirname(seat), t)
  const name = path.basename(t.replace(/[\\/]+$/, ''))
  if (!store.validName(name) || !samePath(path.dirname(t.replace(/[\\/]+$/, '')), pinningRoot(root))) return null
  return name
}

function removeSeat(seat) {
  if (!isLink(seat)) return !fs.existsSync(seat) && !isLink(seat)
  try { fs.unlinkSync(seat) } catch {
    try { fs.rmdirSync(seat) } catch {  }
  }
  return !isLink(seat)
}

function create(root, id, account, opts) {
  const o = opts || {}
  const platform = o.platform || process.platform
  if (!supported(platform) || !store.validName(account) || !/^\d{1,10}$/.test(String(id))) return null
  const target = accountDir(root, account)
  if (!fs.existsSync(target)) return null
  const seat = seatPath(root, id)
  try {
    fs.mkdirSync(seatsDir(root), { recursive: true })
    if (isLink(seat)) { if (!removeSeat(seat)) return null } else if (fs.existsSync(seat)) return null
    fs.symlinkSync(target, seat, platform === 'win32' ? 'junction' : 'dir')
    return accountOf(root, seat) === account ? seat : null
  } catch { return null }
}

function list(root, opts) {
  const alive = (opts && opts.pidAlive) || fsx.pidAlive
  const out = []
  const inuse = path.join(pinningRoot(root), '.inuse')
  let files = []
  try { files = fs.readdirSync(inuse) } catch { files = [] }
  for (const f of files) {
    const m = /^(\d+)\.json$/.exec(f)
    if (!m) continue
    const j = fsx.readJsonLoose(path.join(inuse, f), null)
    if (!isObj(j) || typeof j.seat !== 'string') continue
    const pid = Number.isInteger(j.pid) ? j.pid : Number(m[1])
    if (!isSeatPath(root, j.seat) || path.basename(j.seat) !== String(pid) || !alive(pid)) continue
    const account = accountOf(root, j.seat)
    if (!account) continue
    const chat = chatlink.chatOf(j, pid)
    out.push({ id: String(pid), seat: j.seat, pid, sessionId: chat.sessionId, cwd: j.cwd || null,
      startedAt: j.startedAt || null, startedOn: j.name || null, account, ...(chat.linked ? { linked: true } : {}) })
  }
  let seats = []
  try { seats = fs.readdirSync(seatsDir(root)) } catch { seats = [] }
  for (const s of seats) {
    const m = /^(\d{1,10})(\.tmp-[0-9a-f]+)?$/.exec(s)
    if (!m || alive(Number(m[1]))) continue
    removeSeat(path.join(seatsDir(root), s))
  }
  return out.sort((a, b) => a.pid - b.pid)
}

function forChat(root, sessionId, opts) {
  if (!sessionId) return null
  const all = list(root, opts).filter((s) => s.sessionId === sessionId)
  all.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
  return all[0] || null
}

function allForChat(root, sessionId, opts) {
  if (!sessionId) return []
  return list(root, opts).filter((s) => s.sessionId === sessionId)
}

const POINT_TIMEOUT_MS = 10000

function runPoint(exe, args) {
  return new Promise((resolve, reject) => {
    let err = ''
    let done = false
    const finish = (e) => { if (done) return; done = true; clearTimeout(timer); if (e) reject(e); else resolve() }
    let p
    try { p = cp.spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }) } catch (e) { finish(e); return }
    const timer = setTimeout(() => { try { p.kill() } catch {  } finish(new Error('the wrapper took too long to turn the seat')) }, POINT_TIMEOUT_MS)
    p.stderr.on('data', (d) => { err += d })
    p.on('error', (e) => finish(e))
    p.on('close', (code) => finish(code === 0 ? null : new Error('the wrapper could not turn the seat (' + (err.trim() || 'exit ' + code) + ')')))
  })
}

async function point(root, seat, target, o) {
  const platform = o.platform || process.platform
  if (o.point) return o.point(seat, target)
  if (platform === 'win32') {
    const exe = o.wrapperExe || path.join(root, 'bin', 'claude-wrapper.exe')
    await runPoint(exe, [POINT_FLAG, seat, target])
    return
  }
  const tmp = seat + '.tmp-' + crypto.randomBytes(4).toString('hex')
  fs.symlinkSync(target, tmp, 'dir')
  try { fs.renameSync(tmp, seat) } catch (e) { removeSeat(tmp); throw e }
}

const oauthOf = (c) => (c && isObj(c.claudeAiOauth) && c.claudeAiOauth) || null
const rtOf = (c) => { const x = oauthOf(c); return (x && x.refreshToken) || null }

const CLAUDE_LOCK_STALE_MS = 60000

function freshLock(p, t) {
  try { return t - fs.statSync(p).mtimeMs < CLAUDE_LOCK_STALE_MS } catch { return false }
}

function claudeRenewing(root, name, t) {
  const at = t || Date.now()
  return freshLock(path.join(accountDir(root, name), CLAUDE_LOCK), at) || freshLock(accountDir(root, name) + '.lock', at)
}

function holds(x, own, other, logins) {
  if (!rtOf(x)) return 'gone'
  if (rtOf(x) === rtOf(own)) return 'ok'
  if (rtOf(x) === rtOf(other)) return 'mixed'
  const end = (c) => require('./profiles').loginExpiresAt(c)
  const ex = end(x)
  const eo = end(own)
  const et = end(other)
  const nearOwn = !!eo && logins.sameLoginEnd(ex, eo)
  const nearOther = !!et && logins.sameLoginEnd(ex, et)
  if (nearOwn && !nearOther) return 'ok'
  if (nearOther && !nearOwn) return 'mixed'
  return 'unknown'
}

function mixupFile(root) { return path.join(pinningRoot(root), '.seat-mixup') }
function readMixup(root) {
  const r = fsx.readJsonLoose(mixupFile(root), null)
  return isObj(r) && Array.isArray(r.problems) ? r : null
}
function forgetMixup(root) { try { fs.rmSync(mixupFile(root), { force: true }) } catch {  } }
function mixupLine(r) {
  const said = (r.problems || []).map((p) => 'the pinning folder of "' + p.folder + '" ' + (p.holds ? 'holds the login of "' + p.holds + '"' : 'holds no login')).join('; ')
  return 'After moving a chat from ' + (r.from || []).map((a) => '"' + a + '"').join(', ') + ' to "' + r.to + '": ' + said + '. Nothing was moved back.'
}
function takeMixup(root) {
  const mine = mixupFile(root) + '.told-' + process.pid + '-' + crypto.randomBytes(3).toString('hex')
  try { fs.renameSync(mixupFile(root), mine) } catch { return null }
  const r = fsx.readJsonLoose(mine, null)
  try { fs.rmSync(mine, { force: true }) } catch {  }
  return isObj(r) && Array.isArray(r.problems) ? r : null
}

async function move(root, seatIds, to, opts) {
  const logins = require('./logins')
  const o = opts || {}
  const now = () => (o.now ? o.now() : Date.now())
  if (!supported(o.platform)) return { ok: false, reason: 'no-seat' }
  if (!store.validName(to)) return { ok: false, reason: 'error', detail: 'not an account name' }
  const ids = (Array.isArray(seatIds) ? seatIds : [seatIds]).map(String)
  const find = () => { const live = list(root, o); return ids.map((id) => live.find((s) => s.id === id) || null) }
  let chosen = find()
  if (!ids.length || chosen.some((s) => !s)) return { ok: false, reason: 'no-seat' }
  if (chosen.every((s) => s.account === to)) return { ok: false, reason: 'same' }
  const names = [...new Set(chosen.map((s) => s.account).concat(to))].sort()
  const lockOpts = { lock: o.lock, waitMs: o.waitMs === undefined ? LOCK_WAIT_MS : o.waitMs }

  const turn = async () => {
    chosen = find()
    if (chosen.some((s) => !s)) return { ok: false, reason: 'no-seat' }
    const todo = chosen.filter((s) => s.account !== to)
    if (!todo.length) return { ok: false, reason: 'same' }
    if (todo.some((s) => !names.includes(s.account))) return { ok: false, reason: 'locked', detail: 'a seat moved meanwhile' }
    const ready = logins.wrapperLogin(root, to)
    let T = null
    try { T = credstore.read(accountDir(root, to), { platform: o.platform }) } catch { T = null }
    if (!ready || !ready.expiresAt || ready.expiresAt <= now() + READY_MARGIN_MS || !rtOf(T)) return { ok: false, reason: 'not-ready' }
    const from = [...new Set(todo.map((s) => s.account))]
    const snap = { [to]: T }
    for (const a of from) {
      let A = null
      try { A = credstore.read(accountDir(root, a), { platform: o.platform }) } catch { A = null }
      const at = oauthOf(A) && oauthOf(A).expiresAt
      if (!rtOf(A) || typeof at !== 'number' || at <= now() + RENEW_MARGIN_MS) return { ok: false, reason: 'renewing', detail: '"' + a + '" renews its login soon' }
      snap[a] = A
    }
    const involved = from.concat(to)
    if (involved.some((n) => claudeRenewing(root, n, Date.now()))) return { ok: false, reason: 'renewing', detail: 'a chat is renewing a login now' }
    const held = []
    const busy = { ok: false, reason: 'renewing', detail: 'a chat is renewing a login now' }
    const ours = (h) => { try { const st = fs.statSync(h.p); return st.ino === h.ino && Math.abs(st.mtimeMs - h.at) < 1 } catch { return false } }
    const stamp = (h) => {
      const at = Math.floor(Date.now() / 2000) * 2000
      try { fs.utimesSync(h.p, new Date(at), new Date(at)); h.at = at; return true } catch { return false }
    }
    const touchAll = () => { for (const h of held) if (ours(h)) stamp(h) }
    try {
      for (const n of involved) {
        const lock = path.join(accountDir(root, n), CLAUDE_LOCK)
        if (fs.existsSync(lock)) {
          if (freshLock(lock, Date.now())) return busy
          try { fs.rmdirSync(lock) } catch { return busy }
        }
        try { fs.mkdirSync(lock) } catch (e) {
          return e && e.code === 'EEXIST' ? busy : { ok: false, reason: 'error', detail: String(e && e.message) }
        }
        const h = { p: lock, at: NaN, ino: null }
        try { h.ino = fs.statSync(lock).ino } catch {  }
        stamp(h)
        held.push(h)
      }
      const done = []
      const undo = async (why) => {
        for (const s of done) { touchAll(); try { await point(root, s.seat, accountDir(root, s.account), o) } catch {  } }
        const still = done.filter((s) => accountOf(root, s.seat) === to).map((s) => s.id)
        return { ok: false, reason: 'error', detail: why + (still.length ? '; seat(s) ' + still.join(', ') + ' could not be turned back' : ''), moved: still }
      }
      for (const s of todo) {
        touchAll()
        try {
          await point(root, s.seat, accountDir(root, to), o)
        } catch (e) {
          if (accountOf(root, s.seat) === to) done.push(s)
          return await undo(String((e && e.message) || e))
        }
        done.push(s)
        if (accountOf(root, s.seat) !== to) return await undo('the seat does not point at "' + to + '"')
      }
      return { ok: true, moved: chosen.map((s) => s.id), from, snap }
    } finally {
      for (const h of held) { if (ours(h)) { try { fs.rmdirSync(h.p) } catch {  } } }
    }
  }

  const lockAll = (i) => (i === names.length ? Promise.resolve(turn()) : logins.withLock(root, names[i], lockOpts, () => lockAll(i + 1)))
  let r
  try { r = await lockAll(0) } catch (e) { return { ok: false, reason: 'error', detail: String((e && e.message) || e) } }
  if (!r || !r.ok) return r

  const { from, snap } = r
  const checked = (async () => {
    await (o.sleep || sleep)(o.verifyDelayMs === undefined ? VERIFY_DELAY_MS : o.verifyDelayMs)
    const problems = []
    const readNow = (n) => { try { return credstore.read(accountDir(root, n), { platform: o.platform }) } catch { return null } }
    for (const a of from) {
      const inA = holds(readNow(a), snap[a], snap[to], logins)
      if (inA === 'gone' || inA === 'mixed') problems.push({ folder: a, holds: inA === 'mixed' ? to : null })
    }
    const inTo = from.map((a) => holds(readNow(to), snap[to], snap[a], logins))
    if (inTo.includes('gone')) problems.push({ folder: to, holds: null })
    else if (inTo.includes('mixed')) problems.push({ folder: to, holds: from[inTo.indexOf('mixed')] })
    if (!problems.length) return { ok: true, problems }
    const line = mixupLine({ from, to, problems })
    try { if (o.log) o.log(line) } catch {  }
    try { if (o.activity) o.activity(line) } catch {  }
    try {
      fs.mkdirSync(pinningRoot(root), { recursive: true })
      fsx.writeFileAtomic(mixupFile(root), JSON.stringify({ v: 1, at: Date.now(), from, to, problems }), { mode: 0o600, forceMode: true })
    } catch {  }
    try { if (o.onProblem) o.onProblem({ from, to, problems }) } catch {  }
    return { ok: false, problems }
  })()
  return { ok: true, moved: r.moved, checked }
}

module.exports = {
  supported, seatsDir, seatPath, isSeatPath, accountOf, create, removeSeat, list, forChat, allForChat, move,
  readMixup, forgetMixup, takeMixup, mixupLine, POINT_FLAG, RENEW_MARGIN_MS, READY_MARGIN_MS, VERIFY_DELAY_MS,
  _test: { holds, claudeRenewing, mixupFile, CLAUDE_LOCK, CLAUDE_LOCK_STALE_MS },
}
