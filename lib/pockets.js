const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const chatlink = require('./chatlink')
const credstore = require('./credstore')
const fsx = require('./fsx')
const store = require('./store')

const PASSES = '.passes'
const POCKETS = '.pockets'
const FILE = credstore.FILE
const READY_MARGIN_MS = 15 * 60 * 1000
const ACTIVE_MARGIN_MS = 25 * 60 * 1000
const RENEW_AT_SHARE = 0.6
const RENEW_BEFORE_MS = 60 * 60 * 1000
const WRITE_LOCK = '.storage-write.lock'
const WRITE_LOCK_STALE_MS = 10000
const WRITE_LOCK_WAIT_MS = 3000
const CLAUDE_LOCK = '.oauth_refresh.lock'
const CLAUDE_LOCK_STALE_MS = 60000
const ID_RE = /^\d{1,10}$/
const SECRET_FIELDS = ['refreshToken', 'refreshTokenExpiresAt']
const SIGNINS = '.signins'
const SIGNIN_RE = /^(\d{1,10})-(\d{1,15})$/
const SIGNIN_LINE_BEFORE_MS = 5000
const SIGNIN_LINE_AFTER_MS = 2 * 60 * 1000
const LINES_KEPT_MS = 10 * 60 * 1000
const CHAT_START_SLACK_MS = 60000

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nowOf = (o) => (o && o.now ? o.now() : Date.now())

function supported(platform) {
  const p = platform || process.platform
  return p === 'win32' || p === 'linux' || p === 'darwin'
}

function pinningRoot(root) { return path.join(root, 'pinning') }
function passesDir(root) { return path.join(pinningRoot(root), PASSES) }
function passFile(root, account) { return path.join(passesDir(root), account + '.json') }
function seenFile(root, account) { return path.join(passesDir(root), account + '.seen') }
function pocketsDir(root) { return path.join(pinningRoot(root), POCKETS) }
function pocketPath(root, id) { return path.join(pocketsDir(root), String(id)) }
function recordFile(root, id) { return path.join(pocketsDir(root), String(id) + '.json') }
function signinsDir(root) { return path.join(pinningRoot(root), SIGNINS) }
function signinNote(root, key) { return path.join(signinsDir(root), key + '.json') }
function linesFile(root) { return path.join(signinsDir(root), '.lines.json') }

function samePath(a, b) {
  const n = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b)
}

function isPocketPath(root, p) {
  if (typeof p !== 'string' || !p) return false
  return ID_RE.test(path.basename(p)) && samePath(path.dirname(p), pocketsDir(root))
}

function isLink(p) { try { return fs.lstatSync(p).isSymbolicLink() } catch { return false } }
function storeOpts(o) { return { platform: o && o.platform, env: o && o.env, home: o && o.home } }

function passOf(creds) {
  const src = isObj(creds) && isObj(creds.claudeAiOauth) ? creds.claudeAiOauth : (isObj(creds) && creds.accessToken ? creds : null)
  if (!src || typeof src.accessToken !== 'string' || !src.accessToken) return null
  const pass = { ...src }
  for (const k of SECRET_FIELDS) delete pass[k]
  return pass
}

function hasSecret(x) {
  if (!isObj(x)) return false
  const o = isObj(x.claudeAiOauth) ? x.claudeAiOauth : x
  return SECRET_FIELDS.some((k) => k in o)
}

function activeOf(root, o) {
  if (o && o.active !== undefined) return typeof o.active === 'function' ? o.active() : o.active
  try { return require('./profiles').activeProfile(root, storeOpts(o)) } catch { return null }
}

function liveIsOwn(root, account, creds) {
  try { return require('./profiles').loginOwner(root, creds, account) === account } catch { return false }
}

function loginFor(root, account, opts) {
  const o = opts || {}
  if (!store.validName(account)) return null
  const so = storeOpts(o)
  if (activeOf(root, o) === account) {
    try { const c = credstore.read(null, so); noteLiveMcp(c); if (passOf(c) && liveIsOwn(root, account, c)) return { source: 'live', dir: null, creds: c } } catch {  }
    return null
  }
  const profiles = require('./profiles')
  try {
    if (profiles.exists(root, account)) {
      const p = profiles.readPayload(root, account)
      if (passOf(p && p.credentials)) return { source: 'main', dir: null, creds: p.credentials }
    }
  } catch {  }
  return pinningLogin(root, account, so)
}

let liveMcpSeen = null
function noteLiveMcp(creds) {
  liveMcpSeen = { count: mcpTokenCount(creds), at: Date.now() }
}

function mcpHasToken(e) {
  return isObj(e) && (['accessToken', 'refreshToken'].some((k) => typeof e[k] === 'string' && e[k] !== ''))
}

function mcpTokenCount(creds) {
  const m = isObj(creds) && isObj(creds.mcpOAuth) ? creds.mcpOAuth : null
  return m ? Object.keys(m).filter((k) => mcpHasToken(m[k])).length : 0
}

function mcpToMerge(had, live) {
  const m = isObj(had) && isObj(had.mcpOAuth) ? had.mcpOAuth : null
  if (!m) return {}
  const cur = isObj(live) && isObj(live.mcpOAuth) ? live.mcpOAuth : {}
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : -Infinity)
  const out = {}
  for (const k of Object.keys(m)) {
    const e = m[k]
    if (k === '__proto__' || !mcpHasToken(e)) continue
    const c = Object.prototype.hasOwnProperty.call(cur, k) ? cur[k] : null
    if (!mcpHasToken(c)) { out[k] = e; continue }
    if (JSON.stringify(c) === JSON.stringify(e)) continue
    if (num(e.expiresAt) > num(c.expiresAt)) out[k] = e
  }
  return out
}

const LIVE_BACKUPS_KEPT = 5
const LIVE_BACKUP_PREFIX = 'live-login-before-mcp-'

function backupLive(root, creds) {
  const secrets = require('./secrets')
  const dir = path.join(root, 'backups')
  fs.mkdirSync(dir, { recursive: true })
  const name = LIVE_BACKUP_PREFIX + String(Date.now()).padStart(15, '0') + '.enc'
  fsx.writeFileAtomic(path.join(dir, name), secrets.protect(Buffer.from(JSON.stringify(creds), 'utf8')), { mode: 0o600, forceMode: true })
  try {
    const mine = fs.readdirSync(dir).filter((f) => f.startsWith(LIVE_BACKUP_PREFIX) && f.endsWith('.enc')).sort()
    for (const old of mine.slice(0, Math.max(0, mine.length - LIVE_BACKUPS_KEPT))) fs.rmSync(path.join(dir, old), { force: true })
  } catch {  }
  return name
}

function mergeMcpIntoLive(root, had, opts) {
  const o = opts || {}
  if (!Object.keys(mcpToMerge(had, null)).length) return 0
  const fail = (why) => { const e = new Error('MCP sign-ins made in a chat could not be kept in the shared login yet (' + why + ')'); e.code = 'MCP'; return e }
  const so = storeOpts(o)
  const active = activeOf(root, o)
  let release = () => {}
  if (active) {
    const locks = require('./locks')
    const tracker = require('./tracker')
    const r = locks.acquireSync(root, tracker.accountLock(active), { waitMs: o.liveLockWaitMs || 0, staleMs: tracker.LOCK_STALE_MS })
    if (!r) throw fail('the shared login is being written')
    release = r
  }
  try {
    for (let attempt = 0; ; attempt++) {
      if (claudeRenewing(null, o)) throw fail('Claude Code is renewing the shared login')
      const before = credstore.stat(null, so).modifiedMs || 0
      let cur = null
      try {
        cur = credstore.read(null, so)
        if (cur === null && !credstore.usesKeychain(so)) { let size = 0; try { size = fs.statSync(credstore.filePath(null, so)).size } catch { size = 0 } if (size > 0) throw new Error('half written') }
      } catch { throw fail('the shared login could not be read') }
      const want = mcpToMerge(had, cur)
      const n = Object.keys(want).length
      if (!n) return 0
      const next = { ...(isObj(cur) ? cur : {}), mcpOAuth: { ...(isObj(cur) && isObj(cur.mcpOAuth) ? cur.mcpOAuth : {}), ...want } }
      if (!credstore.canWrite(null, next, so, 0)) throw fail('it would be too long for the macOS Keychain')
      if ((credstore.stat(null, so).modifiedMs || 0) !== before) { if (attempt >= 2) throw fail('the shared login keeps changing'); continue }
      if (isObj(cur)) { try { backupLive(root, cur) } catch (e) { throw fail('no copy of the shared login could be made first') } }
      try { credstore.write(null, next, so) } catch (e) { throw fail('it could not be written: ' + ((e && e.message) || e)) }
      noteLiveMcp(next)
      return n
    }
  } finally { release() }
}

function liveMcpSignIns(opts) {
  const so = storeOpts(opts)
  if (credstore.usesKeychain(so)) return liveMcpSeen ? liveMcpSeen.count : null
  let c = null
  try { c = credstore.read(null, so) } catch { return liveMcpSeen ? liveMcpSeen.count : null }
  noteLiveMcp(c)
  return liveMcpSeen.count
}

function pinningLogin(root, account, so) {
  try {
    const logins = require('./logins')
    if (!logins.info(root, account)) return null
    const dir = path.join(pinningRoot(root), account)
    const c = credstore.read(dir, so)
    if (passOf(c)) return { source: 'pinning', dir, creds: c }
  } catch {  }
  return null
}

function loginForQuick(root, account, opts) {
  const o = opts || {}
  if (!store.validName(account)) return null
  if (activeOf(root, o) === account) return loginFor(root, account, { ...o, active: account })
  const profiles = require('./profiles')
  try {
    if (profiles.exists(root, account)) {
      const f = profiles.recordFacts(root, account)
      const c = f && f.passTag ? cachedPass(root, account) : null
      if (c && tagOf(c) === f.passTag && c.expiresAt === f.expiresAt && samePlainFields(c, f)) return { source: 'main', dir: null, creds: { claudeAiOauth: c } }
      if (!f || f.passTag) {
        const p = profiles.readPayload(root, account)
        if (passOf(p && p.credentials)) return { source: 'main', dir: null, creds: p.credentials }
      }
    }
  } catch {  }
  return pinningLogin(root, account, storeOpts(o))
}

function samePlainFields(pass, facts) {
  const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b)
  return ['subscriptionType', 'rateLimitTier', 'scopes'].every((k) => same(pass[k], facts[k]))
}

function writePassQuick(root, account, opts) {
  const o = opts || {}
  const { login, ...rest } = o
  if (rest.pass !== undefined) return writePass(root, account, rest)
  const l = login !== undefined ? login : loginForQuick(root, account, rest)
  return writePass(root, account, { ...rest, pass: l ? l.creds : null })
}

function passFor(root, account, opts) {
  const l = loginFor(root, account, opts)
  return l ? passOf(l.creds) : null
}

function cachedPass(root, account) {
  if (!store.validName(account)) return null
  const j = fsx.readJsonLoose(passFile(root, account), null)
  return passOf(j)
}

function tagOf(pass) { return crypto.createHash('sha256').update(String(pass && pass.accessToken)).digest('hex').slice(0, 16) }

function seenAt(root, account, pass) {
  const j = fsx.readJsonKept(seenFile(root, account), null)
  return isObj(j) && j.tag === tagOf(pass) && typeof j.at === 'number' ? j.at : null
}

function ownerOf(root, account) {
  try {
    const m = require('./profiles').readMeta(root, account)
    if (isObj(m) && typeof m.accountUuid === 'string' && m.accountUuid) return 'u:' + m.accountUuid
    if (isObj(m) && typeof m.email === 'string' && m.email) return 'e:' + m.email.toLowerCase()
  } catch {  }
  return null
}

function cachedOwner(root, account) {
  const j = fsx.readJsonKept(seenFile(root, account), null)
  return isObj(j) && typeof j.owner === 'string' ? j.owner : null
}

function writePass(root, account, opts) {
  const o = opts || {}
  const pass = o.pass !== undefined ? (o.pass ? passOf(o.pass) : null) : passFor(root, account, o)
  const had = cachedPass(root, account)
  if (!pass || !(typeof pass.expiresAt === 'number' && pass.expiresAt > nowOf(o))) return had
  const owner = ownerOf(root, account)
  const sameOwner = !had || cachedOwner(root, account) === owner
  if (sameOwner && had && had.accessToken !== pass.accessToken && (had.expiresAt || 0) > (pass.expiresAt || 0)) return had
  if (!sameOwner || !had || had.accessToken !== pass.accessToken || JSON.stringify(had) !== JSON.stringify(pass)) {
    fs.mkdirSync(passesDir(root), { recursive: true })
    fsx.writeFileAtomic(passFile(root, account), JSON.stringify({ claudeAiOauth: pass }), { mode: 0o600, forceMode: true })
    try { require('./chatpins').updatePassLine(root, account, wrapperPass(root, account)) } catch {  }
  }
  const seen = seenAt(root, account, pass)
  if (seen === null || cachedOwner(root, account) !== owner) {
    fsx.writeFileAtomic(seenFile(root, account), JSON.stringify({ v: 1, tag: tagOf(pass), at: seen === null ? nowOf(o) : seen, ...(owner ? { owner } : {}) }), { mode: 0o600, forceMode: true })
  }
  return pass
}

function forget(root, account) {
  if (!store.validName(account)) return false
  for (const f of [passFile(root, account), seenFile(root, account)]) { try { fs.rmSync(f, { force: true }) } catch {  } }
  const unmarked = forgetPockets(root, account)
  return !fs.existsSync(passFile(root, account)) && !unmarked.length
}

function cachedAccounts(root) {
  let names = []
  try { names = fs.readdirSync(passesDir(root)) } catch { names = [] }
  return names.map((n) => /^(.+)\.json$/.exec(n)).filter((m) => m && store.validName(m[1])).map((m) => m[1])
}

async function takeLock(dir, name, opts) {
  const o = opts || {}
  const lock = path.join(dir, name)
  const until = Date.now() + (o.waitMs === undefined ? WRITE_LOCK_WAIT_MS : o.waitMs)
  for (;;) {
    try {
      fs.mkdirSync(lock)
      return () => { try { fs.rmdirSync(lock) } catch {  } }
    } catch (e) {
      if (!e || e.code !== 'EEXIST') return null
      let stale = false
      try { stale = Date.now() - fs.statSync(lock).mtimeMs > (o.staleMs || WRITE_LOCK_STALE_MS) } catch { continue }
      if (stale) { try { fs.rmdirSync(lock) } catch {  } continue }
      if (Date.now() >= until) return null
      await sleep(25)
    }
  }
}

async function fillPocket(pocket, pass, opts) {
  const o = opts || {}
  const p = passOf(pass)
  if (!p) throw new Error('no pass')
  const release = await takeLock(pocket, WRITE_LOCK, o)
  if (!release) { const e = new Error('the pocket is being written'); e.code = 'LOCKED'; throw e }
  try {
    const so = { platform: o.platform, env: {}, home: o.home }
    const guarded = !!o.root && o.id !== undefined && o.id !== null
    const rec = guarded ? readRecord(o.root, o.id) : null
    if (guarded && o.expect && (!rec || rec.account !== o.expect || !recordHolds(o.root, rec))) return null
    if (guarded && o.whileFollow && (!rec || rec.follow !== true)) return null
    let had = null
    try { had = readForWrite(pocket, so) } catch (e) {
      const err = new Error('the pocket could not be read (' + ((e && e.message) || e) + '); it is left as it is')
      err.code = 'READ'
      throw err
    }
    keepMcpOf(pocket, had, o)
    const rescued = hasSecret(had && had.claudeAiOauth) ? rescueLocked(pocket, had, o) : null
    if (rescued && typeof o.onFullLogin === 'function') { try { o.onFullLogin(rescued) } catch {  } }
    if (!rescued && typeof o.leave === 'function' && o.leave(passOf(had), had)) return null
    const next = isObj(had) ? { ...had } : {}
    const oauth = { ...((typeof o.passOverride === 'function' && passOf(o.passOverride())) || p) }
    for (const k of SECRET_FIELDS) delete oauth[k]
    next.claudeAiOauth = oauth
    writeInto(pocket, next, so)
    if (guarded && o.recordTo) writeRecord(o.root, o.id, o.recordTo, { ...(rec && Number.isInteger(rec.pid) ? { pid: rec.pid } : {}), ...(o.recordFollow ? { follow: true } : {}) })
    else if (guarded && o.expect && rec && !isObj(rec.who)) {
      const who = whoOf(o.root, o.expect)
      if (who) { try { fsx.writeFileAtomic(recordFile(o.root, o.id), JSON.stringify({ ...rec, who }), { mode: 0o600, forceMode: true }) } catch {  } }
    }
    return oauth
  } finally { release() }
}

const mcpMerged = new Map()

function keepMcpOf(pocket, had, o) {
  if (!mcpTokenCount(had)) return 0
  const parts = pocketParts(pocket)
  if (!parts) return 0
  const tag = crypto.createHash('sha256').update(JSON.stringify(had.mcpOAuth)).digest('hex')
  if (mcpMerged.get(pocket) === tag) return 0
  try {
    const n = mergeMcpIntoLive(parts.root, had, o)
    mcpMerged.set(pocket, tag)
    if (n && typeof o.log === 'function') o.log('pocket ' + parts.id + ': ' + n + ' MCP sign-in' + (n === 1 ? '' : 's') + ' made in its chat kept in the shared login')
    return n
  } catch { return 0 }
}

function readForWrite(pocket, so) {
  const had = credstore.read(pocket, so)
  if (had === null && !credstore.usesKeychain(so)) {
    let size = 0
    try { size = fs.statSync(path.join(pocket, FILE)).size } catch { size = 0 }
    if (size > 0) throw new Error('its login file does not read whole')
  }
  return had
}

function writeInto(pocket, next, so) {
  if (credstore.usesKeychain(so)) {
    const r = credstore.write(pocket, next, so)
    if (r.where === 'keychain') {
      const ph = path.join(pocket, FILE)
      if (!fs.existsSync(ph)) fsx.writeFileAtomic(ph, '{}', { mode: 0o600, forceMode: true })
      const t = new Date()
      fs.utimesSync(ph, t, t)
    }
  } else {
    credstore.write(pocket, next, so)
  }
}

const passSeen = new Map()

function pocketParts(pocket) {
  const root = path.dirname(path.dirname(path.dirname(String(pocket))))
  return isPocketPath(root, pocket) ? { root, id: path.basename(pocket) } : null
}

function loginChangedAt(pocket, so) {
  try { const st = credstore.stat(pocket, so); return st.exists && st.modifiedMs ? st.modifiedMs : null } catch { return null }
}

function rescueLocked(pocket, had, o) {
  const parts = pocketParts(pocket)
  if (!parts) { const e = new Error('not a pocket'); e.code = 'RESCUE'; throw e }
  const { root, id } = parts
  if (claudeRenewing(pocket, o)) { const e = new Error('Claude Code is renewing the login in pocket ' + id); e.code = 'LOCKED'; throw e }
  const so = { platform: o.platform, env: {}, home: o.home }
  const sso = storeOpts(o)
  const at = Date.now()
  const key = id + '-' + at
  const dir = path.join(signinsDir(root), key)
  const login = { claudeAiOauth: { ...had.claudeAiOauth } }
  const rec = readRecord(root, id)
  const changedAt = loginChangedAt(pocket, so)
  const since = changedAt ? null : (passSeen.get(pocket) || null)
  let who = null
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    credstore.write(dir, login, sso)
    const back = credstore.read(dir, sso)
    if (!back || JSON.stringify(back.claudeAiOauth) !== JSON.stringify(login.claudeAiOauth)) throw new Error('the copy did not read back the same')
    try { who = signInIdentity(root, login, { from: changedAt || since, to: changedAt || at }, { ...o, hint: rec && rec.account, pocketId: id }) } catch { who = null }
    if (who && who.oauthAccount) fsx.writeFileAtomic(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: who.oauthAccount }), { mode: 0o600, forceMode: true })
    const note = { v: 1, pocket: id, at, changedAt, since, account: rec ? rec.account : null, follow: !!(rec && rec.follow === true),
      end: require('./profiles').loginExpiresAt(login), ...(who ? { how: who.how } : {}), ...(who && who.name ? { owner: who.name } : {}) }
    fsx.writeFileAtomic(signinNote(root, key), JSON.stringify(note), { mode: 0o600, forceMode: true })
  } catch (e) {
    try { credstore.remove(dir, sso) } catch {  }
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
    try { fs.rmSync(signinNote(root, key), { force: true }) } catch {  }
    const err = new Error('the login a sign-in left in pocket ' + id + ' could not be copied out (' + ((e && e.message) || e) + '); the pocket is left as it is')
    err.code = 'RESCUE'
    throw err
  }
  if (typeof o.log === 'function') o.log('pocket ' + id + ' held a full login (a sign-in inside its chat): copied out to .signins/' + key + ', and only a pass is kept in the pocket')
  return { key, dir, who: who ? who.oauthAccount : null }
}

async function rescue(root, id, opts) {
  const o = opts || {}
  const pocket = pocketPath(root, id)
  if (!ID_RE.test(String(id)) || isLink(pocket) || !fs.existsSync(pocket)) return null
  const release = await takeLock(pocket, WRITE_LOCK, o)
  if (!release) { const e = new Error('the pocket is being written'); e.code = 'LOCKED'; throw e }
  try { return rescueNow(pocket, o) } finally { release() }
}

function rescueNow(pocket, o) {
  const so = { platform: o.platform, env: {}, home: o.home }
  const had = credstore.read(pocket, so)
  if (!hasSecret(had && had.claudeAiOauth)) { passSeen.set(pocket, Date.now()); return null }
  const r = rescueLocked(pocket, had, o)
  writeInto(pocket, { ...had, claudeAiOauth: passOf(had) }, so)
  return r
}

const unreadableSaid = new Set()

function takeLockSync(dir) {
  const lock = path.join(dir, WRITE_LOCK)
  for (let i = 0; i < 2; i++) {
    try { fs.mkdirSync(lock); return () => { try { fs.rmdirSync(lock) } catch {  } } } catch (e) {
      if (e && e.code === 'ENOENT') return () => {}
      if (!e || e.code !== 'EEXIST') return null
      try { if (Date.now() - fs.statSync(lock).mtimeMs <= WRITE_LOCK_STALE_MS) return null; fs.rmdirSync(lock) } catch {  }
    }
  }
  return null
}

function rescueBeforeRemove(root, id, opts) {
  const o = opts || {}
  if (!ID_RE.test(String(id))) return true
  const pocket = pocketPath(root, id)
  if (isLink(pocket)) return true
  const so = { platform: o.platform, env: {}, home: o.home }
  if (!fs.existsSync(pocket) && !credstore.usesKeychain(so)) return true
  const release = takeLockSync(pocket)
  if (!release) return false
  try {
    let had = null
    try { had = readForWrite(pocket, so) } catch (e) {
      if (!unreadableSaid.has(pocket)) { unreadableSaid.add(pocket); if (typeof o.log === 'function') o.log('pocket ' + id + ' of a chat that has ended has a login that can\'t be read (' + ((e && e.message) || e) + '); it is kept, not removed') }
      return false
    }
    if (mcpTokenCount(had)) {
      const n = mergeMcpIntoLive(root, had, o)
      if (n && typeof o.log === 'function') o.log('pocket ' + id + ': ' + n + ' MCP sign-in' + (n === 1 ? '' : 's') + ' made in its chat kept in the shared login')
    }
    if (!hasSecret(had && had.claudeAiOauth)) return true
    rescueLocked(pocket, had, o)
    try { if (fs.existsSync(pocket)) writeInto(pocket, { ...had, claudeAiOauth: passOf(had) }, so) } catch {  }
    return true
  } catch (e) {
    const msg = (e && e.message) || String(e)
    if (typeof o.log === 'function' && !(e && e.code === 'MCP' && mcpSaid.get(pocket) === msg)) o.log(msg)
    if (e && e.code === 'MCP') mcpSaid.set(pocket, msg)
    return false
  } finally { release() }
}

const mcpSaid = new Map()

function livePockets(root, opts) {
  const alive = (opts && opts.pidAlive) || fsx.pidAlive
  let names = []
  try { names = fs.readdirSync(pocketsDir(root)) } catch { names = [] }
  const out = []
  let named = null
  for (const n of names) {
    const m = /^(\d{1,10})\.json$/.exec(n)
    if (!m) continue
    const rec = readRecord(root, m[1])
    if (!rec) continue
    const p = pocketPath(root, m[1])
    if (!named) named = namedByLiveNotes(root, alive)
    if (!pocketLive(m[1], rec, alive, named) || isLink(p) || !fs.existsSync(p)) continue
    out.push({ id: m[1], pocket: p, rec })
  }
  return out
}

async function rescueAll(root, opts) {
  const o = opts || {}
  const want = Array.isArray(o.ids) ? new Set(o.ids.map(String)) : null
  const out = { rescued: [], failed: [], busy: [] }
  for (const { id } of livePockets(root, o)) {
    if (want && !want.has(id)) continue
    try { if (await rescue(root, id, o)) out.rescued.push(id) } catch (e) {
      if (e && e.code === 'LOCKED') out.busy.push(id)
      else { out.failed.push(id); if (typeof o.log === 'function') o.log((e && e.message) || String(e)) }
    }
  }
  return out
}

const lookStamps = new Map()
const lineLooked = new Map()

function lookForSignIns(root, opts) {
  const o = opts || {}
  const so = { platform: o.platform, env: {}, home: o.home }
  const found = []
  for (const { id, pocket } of livePockets(root, o)) {
    const ms = loginChangedAt(pocket, so)
    if (!lookDue(pocket, ms)) continue
    let had = null
    try { had = credstore.read(pocket, so) } catch { continue }
    lookTook(root, o, found, id, pocket, ms, had)
  }
  return found
}

async function lookForSignInsAsync(root, opts) {
  const o = opts || {}
  const so = { platform: o.platform, env: {}, home: o.home }
  const found = []
  for (const { id, pocket } of livePockets(root, o)) {
    let ms = null
    try { const st = await credstore.statAsync(pocket, so); ms = st.exists && st.modifiedMs ? st.modifiedMs : null } catch { ms = null }
    if (!lookDue(pocket, ms)) continue
    let had = null
    try { had = await credstore.readAsync(pocket, so) } catch { continue }
    lookTook(root, o, found, id, pocket, ms, had)
  }
  return found
}

function lookDue(pocket, ms) { return ms !== null && lookStamps.get(pocket) !== ms }

function lookTook(root, o, found, id, pocket, ms, had) {
  if (!hasSecret(had && had.claudeAiOauth)) { lookStamps.set(pocket, ms); passSeen.set(pocket, Date.now()); return }
  found.push(id)
  if (lineLooked.get(pocket) === ms) return
  lineLooked.set(pocket, ms)
  const ln = lineNow(o)
  if (ln && ln.oauthAccount && ln.at >= ms - SIGNIN_LINE_BEFORE_MS) noteLine(root, ln.oauthAccount, ln.at, 'seen')
}

function lineNow(o) {
  const profiles = require('./profiles')
  const so = storeOpts(o)
  let at = null
  try { at = fs.statSync(profiles.paths(so).claudeJson).mtimeMs } catch { return null }
  let j = null
  try { j = profiles.identityLine(so) } catch { j = null }
  return { at, oauthAccount: j && isObj(j.oauthAccount) ? j.oauthAccount : null }
}

function readLines(root) {
  const j = fsx.readJsonLoose(linesFile(root), null)
  const t = Date.now()
  return (isObj(j) && Array.isArray(j.lines) ? j.lines : []).filter((l) => isObj(l) && typeof l.at === 'number' && typeof l.seen === 'number' && t - l.seen < LINES_KEPT_MS)
}

function noteLine(root, oauthAccount, at, by) {
  try {
    if (typeof at !== 'number' || !Number.isFinite(at)) return
    const who = isObj(oauthAccount) ? oauthAccount : null
    const lines = readLines(root)
    const k = (l) => l.by + '|' + l.at + '|' + JSON.stringify(l.who || null)
    const entry = { at, by, who, seen: Date.now() }
    if (lines.some((l) => k(l) === k(entry))) return
    fs.mkdirSync(signinsDir(root), { recursive: true, mode: 0o700 })
    fsx.writeFileAtomic(linesFile(root), JSON.stringify({ v: 1, lines: [...lines, entry].slice(-30) }), { mode: 0o600, forceMode: true })
  } catch {  }
}

function notePutBack(root, fromAccount, fromAt, writtenAt) {
  noteLine(root, fromAccount, fromAt, 'put-back')
  noteLine(root, null, writtenAt, 'switcher')
}

function whoOfAccount(oa) {
  const s = (v) => (typeof v === 'string' && v ? v : null)
  return { accountUuid: s(oa && oa.accountUuid), email: s(oa && oa.emailAddress), orgUuid: s(oa && oa.organizationUuid) }
}

function chatOnStartedSince(root, name, since, except, opts) {
  const alive = (opts && opts.pidAlive) || fsx.pidAlive
  const dir = path.join(pinningRoot(root), '.inuse')
  let files = []
  try { files = fs.readdirSync(dir) } catch { return false }
  return files.some((f) => {
    const m = /^(\d+)\.json$/.exec(f)
    const j = m ? fsx.readJsonLoose(path.join(dir, f), null) : null
    if (!isObj(j) || j.name !== name || !(Number(j.startedAt) >= since - CHAT_START_SLACK_MS)) return false
    if (except && typeof j.pocket === 'string' && path.basename(j.pocket) === String(except)) return false
    return alive(Number.isInteger(j.pid) ? j.pid : Number(m[1]))
  })
}

function signInIdentity(root, creds, when, opts) {
  const o = opts || {}
  const profiles = require('./profiles')
  let owner = null
  try { owner = profiles.loginOwner(root, creds, o.hint || null, { byToken: true }) } catch { owner = null }
  if (owner) {
    let oa = null
    try { const id = profiles.identityOf(profiles.readPayload(root, owner)); oa = isObj(id.oauthAccount) ? id.oauthAccount : null } catch { oa = null }
    if (!oa) { const w = whoOf(root, owner); if (w) oa = { accountUuid: w.accountUuid || undefined, emailAddress: w.email || undefined, organizationUuid: w.orgUuid || undefined } }
    return { how: 'owner', name: owner, oauthAccount: oa }
  }
  if (!when || typeof when.from !== 'number') return null
  const lo = when.from - SIGNIN_LINE_BEFORE_MS
  const hi = (typeof when.to === 'number' ? when.to : when.from) + SIGNIN_LINE_AFTER_MS
  const kept = readLines(root)
  const own = kept.filter((l) => l.by === 'switcher').map((l) => l.at)
  const cands = kept.filter((l) => l.by !== 'switcher' && l.who)
  const now = lineNow(o)
  if (now && now.oauthAccount) cands.push({ at: now.at, who: now.oauthAccount, by: 'line' })
  let liveAt = null
  try { liveAt = credstore.stat(null, storeOpts(o)).modifiedMs || null } catch { liveAt = null }
  const ok = cands.filter((c) => {
    if (!(c.at >= lo && c.at <= hi) || own.some((t) => Math.abs(t - c.at) < 1)) return false
    const w = whoOfAccount(c.who)
    if (!w.accountUuid && !w.email) return false
    if (c.by !== 'put-back' && liveAt && liveAt >= lo && c.at >= liveAt - SIGNIN_LINE_BEFORE_MS) return false
    let saved = null
    try { saved = profiles.findSameAccount(root, w, null) } catch { saved = null }
    return !(saved && chatOnStartedSince(root, saved, lo, o.pocketId, o))
  }).sort((a, b) => a.at - b.at)
  const at = ok.filter((c) => c.at >= when.from)
  return at.length ? { how: 'line', oauthAccount: at[0].who, at: at[0].at } : null
}

function signIns(root, opts) {
  let names = []
  try { names = fs.readdirSync(signinsDir(root)) } catch { return [] }
  const out = []
  for (const key of names.filter((n) => SIGNIN_RE.test(n)).sort()) {
    const dir = path.join(signinsDir(root), key)
    try { if (!fs.lstatSync(dir).isDirectory()) continue } catch { continue }
    const note = fsx.readJsonLoose(signinNote(root, key), null) || {}
    if (typeof note.end === 'number' && note.end < Date.now()) { dropSignIn(root, key, opts); continue }
    const j = fsx.readJsonLoose(path.join(dir, '.claude.json'), null)
    out.push({ key, dir, note, oauthAccount: j && isObj(j.oauthAccount) ? j.oauthAccount : null })
  }
  return out
}

function identifySignIn(root, key, opts) {
  const o = opts || {}
  if (!SIGNIN_RE.test(String(key))) return null
  const dir = path.join(signinsDir(root), key)
  const note = fsx.readJsonLoose(signinNote(root, key), null) || {}
  let creds = null
  try { creds = credstore.read(dir, storeOpts(o)) } catch { return null }
  if (!hasSecret(creds && creds.claudeAiOauth)) return null
  const from = typeof note.changedAt === 'number' ? note.changedAt : typeof note.since === 'number' ? note.since : null
  const to = typeof note.changedAt === 'number' ? note.changedAt : note.at
  const who = signInIdentity(root, creds, { from, to }, { ...o, hint: note.account, pocketId: note.pocket })
  if (!who || !who.oauthAccount) return null
  fsx.writeFileAtomic(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: who.oauthAccount }), { mode: 0o600, forceMode: true })
  markSignIn(root, key, { how: who.how, ...(who.name ? { owner: who.name } : {}) })
  return { oauthAccount: who.oauthAccount, ...(who.name ? { owner: who.name } : {}) }
}

function markSignIn(root, key, fields) {
  if (!SIGNIN_RE.test(String(key))) return
  const note = fsx.readJsonLoose(signinNote(root, key), null) || {}
  try { fsx.writeFileAtomic(signinNote(root, key), JSON.stringify({ ...note, ...fields }), { mode: 0o600, forceMode: true }) } catch {  }
}

function signInHeld(root, key, name, opts) {
  const o = opts || {}
  let creds = null
  try { creds = credstore.read(path.join(signinsDir(root), key), storeOpts(o)) } catch { return false }
  const c = creds && creds.claudeAiOauth
  if (!c || !c.refreshToken) return true
  const newerOrSame = (x) => !!x && !!x.refreshToken && (x.refreshToken === c.refreshToken || (x.expiresAt || 0) > (c.expiresAt || 0))
  if (activeOf(root, o) === name) {
    try { const live = credstore.read(null, storeOpts(o)); if (liveIsOwn(root, name, live) && newerOrSame(live && live.claudeAiOauth)) return true } catch {  }
  }
  try { const s = require('./profiles').readPayload(root, name).credentials; return newerOrSame(s && s.claudeAiOauth) } catch { return false }
}

function dropSignIn(root, key, opts) {
  if (!SIGNIN_RE.test(String(key))) return false
  const dir = path.join(signinsDir(root), key)
  try { credstore.remove(dir, storeOpts(opts)) } catch {  }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
  try { fs.rmSync(signinNote(root, key), { force: true }) } catch {  }
  return !fs.existsSync(dir)
}

function pocketPass(pocket, opts) {
  try { return passOf(credstore.read(pocket, { platform: opts && opts.platform, env: {}, home: opts && opts.home })) } catch { return null }
}

function readRecord(root, id) {
  const j = fsx.readJsonLoose(recordFile(root, id), null)
  return isObj(j) && store.validName(j.account) ? j : null
}

function whoOf(root, account) {
  try {
    const profiles = require('./profiles')
    const w = profiles.metaWho(profiles.readMeta(root, account))
    return w.accountUuid || w.email ? w : null
  } catch { return null }
}

function recordHolds(root, rec) {
  if (!isObj(rec) || rec.forgotten === true) return false
  if (!isObj(rec.who)) return true
  const now = whoOf(root, rec.account)
  if (!now) return true
  try { return require('./profiles').sameAccount(rec.who, now) } catch { return true }
}

function followOf(root, id) {
  const rec = readRecord(root, id)
  return rec ? rec.follow === true : undefined
}

function recordState(root, id) {
  const rec = readRecord(root, id)
  if (!rec) return undefined
  return { account: recordHolds(root, rec) ? rec.account : null, follow: rec.follow === true }
}

function accountOf(root, id) {
  const rec = readRecord(root, id)
  if (!rec) return undefined
  return recordHolds(root, rec) ? rec.account : null
}

function writeRecord(root, id, account, extra) {
  const who = whoOf(root, account)
  fsx.writeFileAtomic(recordFile(root, id), JSON.stringify({ v: 1, account, at: Date.now(), ...(who ? { who } : {}), ...(extra || {}) }), { mode: 0o600, forceMode: true })
}

function forgetPockets(root, account) {
  let names = []
  try { names = fs.readdirSync(pocketsDir(root)) } catch { return [] }
  const failed = []
  for (const n of names) {
    const m = /^(\d{1,10})\.json$/.exec(n)
    if (!m) continue
    const rec = readRecord(root, m[1])
    if (!rec || rec.account !== account || rec.forgotten === true) continue
    try {
      fsx.writeFileAtomic(recordFile(root, m[1]), JSON.stringify({ ...rec, forgotten: true }), { mode: 0o600, forceMode: true })
    } catch { failed.push(m[1]) }
  }
  return failed
}

function removePocket(root, id, opts) {
  if (!ID_RE.test(String(id))) return false
  const p = pocketPath(root, id)
  if (!isPocketPath(root, p)) return false
  if (!rescueBeforeRemove(root, id, opts)) return false
  if (credstore.usesKeychain({ platform: opts && opts.platform })) {
    try { credstore.remove(p, { platform: opts && opts.platform, env: {}, home: opts && opts.home }) } catch {  }
  }
  passSeen.delete(p)
  lookStamps.delete(p)
  lineLooked.delete(p)
  mcpMerged.delete(p)
  mcpSaid.delete(p)
  unreadableSaid.delete(p)
  try {
    if (isLink(p)) fs.unlinkSync(p)
    else if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true })
  } catch {  }
  try { fs.rmSync(recordFile(root, id), { force: true }) } catch {  }
  return !fs.existsSync(p) && !isLink(p)
}

async function create(root, id, account, opts) {
  const o = opts || {}
  if (!supported(o.platform) || !store.validName(account) || !ID_RE.test(String(id))) return null
  let pass = null
  try { pass = writePassQuick(root, account, o) } catch { pass = cachedPass(root, account) }
  if (!pass || !(pass.expiresAt > nowOf(o) + READY_MARGIN_MS)) return null
  const p = pocketPath(root, id)
  try {
    fs.mkdirSync(pocketsDir(root), { recursive: true })
    if (isLink(p) || fs.existsSync(p)) removePocket(root, id, o)
    if (fs.existsSync(p) || isLink(p)) return null
    fs.mkdirSync(p)
    await fillPocket(p, pass, o)
    writeRecord(root, id, account, Number.isInteger(o.pid) ? { pid: o.pid } : null)
    return p
  } catch {
    removePocket(root, id, o)
    return null
  }
}

const NO_PID_GRACE_MS = 2 * 60 * 1000

function namedByLiveNotes(root, alive) {
  const named = new Set()
  const inuse = path.join(pinningRoot(root), '.inuse')
  let files = []
  try { files = fs.readdirSync(inuse) } catch { files = [] }
  for (const f of files) {
    const m = /^(\d+)\.json$/.exec(f)
    if (!m) continue
    const j = fsx.readJsonLoose(path.join(inuse, f), null)
    if (!isObj(j) || typeof j.pocket !== 'string' || !isPocketPath(root, j.pocket)) continue
    if (alive(Number.isInteger(j.pid) ? j.pid : Number(m[1]))) named.add(path.basename(j.pocket))
  }
  return named
}

function pocketLive(id, rec, alive, named) {
  if (isObj(rec) && Number.isInteger(rec.pid)) return alive(rec.pid)
  const n = Number(id)
  if (n <= 0xFFFFFFFF && alive(n)) return true
  if (named.has(String(id))) return true
  return isObj(rec) && typeof rec.at === 'number' && Date.now() - rec.at < NO_PID_GRACE_MS
}

function list(root, opts) {
  const o = opts || {}
  const alive = o.pidAlive || fsx.pidAlive
  const out = []
  const inuse = path.join(pinningRoot(root), '.inuse')
  let files = []
  try { files = fs.readdirSync(inuse) } catch { files = [] }
  for (const f of files) {
    const m = /^(\d+)\.json$/.exec(f)
    if (!m) continue
    const j = fsx.readJsonLoose(path.join(inuse, f), null)
    if (!isObj(j) || typeof j.pocket !== 'string' || !isPocketPath(root, j.pocket)) continue
    const pid = Number.isInteger(j.pid) ? j.pid : Number(m[1])
    if (!alive(pid)) continue
    const id = path.basename(j.pocket)
    const rec = readRecord(root, id)
    if (!rec || isLink(j.pocket) || !fs.existsSync(j.pocket)) continue
    const holds = recordHolds(root, rec)
    const chat = chatlink.chatOf(j, pid)
    out.push({ id, pocket: j.pocket, pid, sessionId: chat.sessionId, cwd: j.cwd || null,
      startedAt: j.startedAt || null, startedOn: j.name || null, account: holds ? rec.account : null, terminal: j.terminal === true,
      follow: rec.follow === true, ...(holds ? {} : { formerly: rec.account }), ...(chat.linked ? { linked: true } : {}) })
  }
  let names = []
  try { names = fs.readdirSync(pocketsDir(root)) } catch { names = [] }
  const ids = new Set()
  for (const n of names) { const mm = /^(\d{1,10})(\.json)?$/.exec(n); if (mm) ids.add(mm[1]) }
  const named = namedByLiveNotes(root, alive)
  for (const id of ids) {
    const rec = fsx.readJsonLoose(recordFile(root, id), null)
    if (pocketLive(id, rec, alive, named)) continue
    if (!rec && !isLink(pocketPath(root, id))) { try { if (Date.now() - fs.lstatSync(pocketPath(root, id)).mtimeMs < 60000) continue } catch {  } }
    removePocket(root, id, o)
  }
  return out.sort((a, b) => a.pid - b.pid)
}

function forChat(root, sessionId, opts) {
  if (!sessionId) return []
  return list(root, opts).filter((s) => s.sessionId === sessionId)
}

function pocketsOn(root, account, opts) {
  const alive = (opts && opts.pidAlive) || fsx.pidAlive
  let names = []
  try { names = fs.readdirSync(pocketsDir(root)) } catch { names = [] }
  const out = []
  let named = null
  for (const n of names) {
    const m = /^(\d{1,10})\.json$/.exec(n)
    if (!m) continue
    const rec = readRecord(root, m[1])
    if (!rec || rec.account !== account || !recordHolds(root, rec)) continue
    const p = pocketPath(root, m[1])
    if (!named) named = namedByLiveNotes(root, alive)
    if (!pocketLive(m[1], rec, alive, named) || isLink(p) || !fs.existsSync(p)) continue
    out.push({ id: m[1], pocket: p })
  }
  return out
}

async function move(root, ids, to, opts) {
  const o = opts || {}
  if (!store.validName(to)) return { ok: false, reason: 'error', detail: 'not an account name' }
  const want = (Array.isArray(ids) ? ids : [ids]).map(String)
  const live = list(root, o)
  const chosen = want.map((id) => live.find((s) => s.id === id) || null)
  if (!want.length || chosen.some((s) => !s)) return { ok: false, reason: 'no-pocket' }
  const follow = o.follow === true
  const todo = chosen.filter((s) => s.account !== to || s.follow !== follow)
  if (!todo.length) return { ok: false, reason: 'same' }
  const run = async () => {
    let pass = null
    try { pass = writePassQuick(root, to, o) } catch { pass = cachedPass(root, to) }
    if (!pass || !(pass.expiresAt > nowOf(o) + READY_MARGIN_MS)) return { ok: false, reason: 'not-ready' }
    const done = []
    for (const s of todo) {
      try {
        const back = pocketPass(s.pocket, o)
        const backRecord = fsx.readJsonLoose(recordFile(root, s.id), null)
        await fillPocket(s.pocket, pass, { ...o, root, id: s.id, recordTo: to, recordFollow: follow })
        done.push({ s, back, backRecord })
      } catch (e) {
        for (const d of done.reverse()) {
          try {
            if (!d.s.account) {
              if (d.back) await fillPocket(d.s.pocket, d.back, { ...o, root, id: d.s.id })
              if (isObj(d.backRecord)) fsx.writeFileAtomic(recordFile(root, d.s.id), JSON.stringify(d.backRecord), { mode: 0o600, forceMode: true })
              continue
            }
            const pb = passFor(root, d.s.account, o) || cachedPass(root, d.s.account) || d.back
            if (pb) await fillPocket(d.s.pocket, pb, { ...o, root, id: d.s.id, recordTo: d.s.account, recordFollow: d.s.follow === true })
            else writeRecord(root, d.s.id, d.s.account, d.s.follow === true ? { follow: true } : null)
          } catch {  }
        }
        return { ok: false, reason: e && e.code === 'LOCKED' ? 'locked' : 'error', detail: String((e && e.message) || e) }
      }
    }
    return { ok: true, moved: chosen.map((s) => s.id), from: [...new Set(todo.map((s) => s.account).filter(Boolean))] }
  }
  try {
    const logins = require('./logins')
    const r = await logins.withLock(root, to, { lock: o.lock, waitMs: o.waitMs === undefined ? 10000 : o.waitMs }, run)
    return r
  } catch (e) {
    return { ok: false, reason: 'error', detail: String((e && e.message) || e) }
  }
}

function followingAway(root, active, opts) {
  const alive = (opts && opts.pidAlive) || fsx.pidAlive
  const skip = opts && opts.skip ? new Set([...opts.skip].map(String)) : null
  let names = []
  try { names = fs.readdirSync(pocketsDir(root)) } catch { names = [] }
  const out = []
  let named = null
  for (const n of names) {
    const m = /^(\d{1,10})\.json$/.exec(n)
    if (!m || (skip && skip.has(m[1]))) continue
    const rec = readRecord(root, m[1])
    if (!rec || rec.follow !== true || (rec.account === active && recordHolds(root, rec))) continue
    const p = pocketPath(root, m[1])
    if (!named) named = namedByLiveNotes(root, alive)
    if (!pocketLive(m[1], rec, alive, named) || isLink(p) || !fs.existsSync(p)) continue
    out.push({ id: m[1], pocket: p })
  }
  return out
}

async function followLive(root, opts) {
  const o = opts || {}
  const active = activeOf(root, o)
  const out = { active: store.validName(active) ? active : null, moved: [], failed: [], notReady: [] }
  if (!out.active) return out
  if (!followingAway(root, active, o).length) return out
  const run = async () => {
    if (typeof o.active !== 'string' && activeOf(root, o) !== active) return out
    let pass = null
    try { pass = writePassQuick(root, active, o) } catch { pass = cachedPass(root, active) }
    const todo = followingAway(root, active, o)
    if (!pass || !(pass.expiresAt > nowOf(o) + READY_MARGIN_MS)) { out.notReady = todo.map((t) => t.id); return out }
    for (const { id, pocket } of todo) {
      let newest = pass
      const leave = (had, raw) => {
        const c = cachedPass(root, active)
        if (c && (c.expiresAt || 0) > (newest.expiresAt || 0)) newest = c
        if (hasSecret(raw && raw.claudeAiOauth)) return false
        const rec = readRecord(root, id)
        return !!rec && rec.account === active && recordHolds(root, rec) && !!had && had.accessToken === newest.accessToken
      }
      try {
        const r = await fillPocket(pocket, pass, { ...o, root, id, recordTo: active, recordFollow: true, whileFollow: true, leave, passOverride: () => newest,
          onFullLogin: () => { (out.fullLogin || (out.fullLogin = [])).push(id) } })
        if (r) out.moved.push(id)
      } catch { out.failed.push(id) }
    }
    return out
  }
  try {
    const logins = require('./logins')
    const r = await logins.withLock(root, active, { lock: o.lock, waitMs: o.waitMs === undefined ? 10000 : o.waitMs }, run)
    if (r && r.ok === false && r.reason === 'locked') return { ...out, busy: true }
    return out
  } catch (e) {
    if (typeof o.log === 'function') o.log('following the live account: ' + ((e && e.message) || e))
    return out
  }
}

async function refill(root, account, opts) {
  const { login, ...o } = opts || {}
  let pass = null
  try { pass = writePassQuick(root, account, login !== undefined ? { ...o, login } : o) } catch { pass = cachedPass(root, account) }
  const out = { account, pass: !!pass, filled: [], failed: [], fullLogin: [] }
  if (!pass) return out
  for (const { id, pocket } of pocketsOn(root, account, o)) {
    let newest = pass
    const leave = (had, raw) => {
      const c = cachedPass(root, account)
      if (c && (c.expiresAt || 0) > (newest.expiresAt || 0)) newest = c
      if (hasSecret(raw && raw.claudeAiOauth)) return false
      return !!had && had.accessToken === newest.accessToken
    }
    try {
      const r = await fillPocket(pocket, pass, { ...o, root, id, expect: account, leave, onFullLogin: () => out.fullLogin.push(id), passOverride: () => newest })
      if (r) out.filled.push(id)
    } catch { out.failed.push(id) }
  }
  return out
}

function freshLock(p, t) { try { return t - fs.statSync(p).mtimeMs < CLAUDE_LOCK_STALE_MS } catch { return false } }

function legacyLockOf(dir) {
  let real = dir
  try { real = fs.realpathSync(dir) } catch {  }
  return real.replace(/[\\/]+$/, '') + '.lock'
}

function claudeLocksOf(configDir, so) {
  const dir = path.dirname(credstore.filePath(configDir, so))
  return [path.join(dir, CLAUDE_LOCK), legacyLockOf(dir)]
}

function claudeRenewing(configDir, opts) {
  const t = Date.now()
  return claudeLocksOf(configDir, storeOpts(opts)).some((l) => freshLock(l, t))
}

async function writeLogin(configDir, creds, so) {
  for (let i = 0; ; i++) {
    try { return credstore.write(configDir, creds, so) } catch (e) { if (i >= 2) throw e }
    await sleep(150)
  }
}

const unwritten = new Map()

function keepRenewed(root, account, creds, place) {
  if (place) unwritten.set(account, place)
  try { require('./tracker').keepForRecovery(root, account, creds) } catch {  }
}

async function writeBackLocked(root, account) {
  const k = unwritten.get(account)
  if (!k) return
  let cur = null
  try { cur = credstore.read(k.configDir, k.so) } catch { return }
  const c = cur && cur.claudeAiOauth
  const want = k.creds.claudeAiOauth
  if (c && c.refreshToken === k.oldRt) {
    await writeLogin(k.configDir, { ...cur, claudeAiOauth: want }, k.so)
    unwritten.delete(account)
    return
  }
  if ((c && c.refreshToken === want.refreshToken) || savedHolds(root, account, want)) { unwritten.delete(account); return }
  const tracker = require('./tracker')
  if (!tracker.hasPending(root, account)) tracker.keepForRecovery(root, account, k.creds)
}

function savedHolds(root, account, oauth) {
  const profiles = require('./profiles')
  if (!profiles.exists(root, account)) return true
  let saved = null
  try { const c = profiles.readPayload(root, account).credentials; saved = c && c.claudeAiOauth } catch { return false }
  if (!saved || !saved.refreshToken) return false
  return saved.refreshToken === oauth.refreshToken || (saved.expiresAt || 0) > (oauth.expiresAt || 0)
}

async function renewInPlace(root, account, configDir, opts) {
  const o = opts || {}
  if (claudeRenewing(configDir, o)) return { skipped: 'claude-renewing' }
  const logins = require('./logins')
  const r = await logins.withLock(root, account, { lock: o.lock, waitMs: o.lockWaitMs === undefined ? 2000 : o.lockWaitMs }, async () => {
    try { await writeBackLocked(root, account) } catch {  }
    return renewLocked(root, account, configDir, o)
  })
  if (r && r.ok === false && r.reason === 'locked') return { skipped: 'busy' }
  if (r && r.kept) { try { require('./tracker').applyRecoveries(root) } catch {  } }
  return r
}

const RENEW_SLACK_BYTES = 512

function tooLongReason(account) {
  return 'the login of "' + account + '" is too large for the macOS Keychain to take from the Switcher (sign-ins to MCP servers ' +
    'are kept with it), so the Switcher does not renew it; Claude Code renews it itself'
}

async function renewLocked(root, account, configDir, o) {
  const so = storeOpts(o)
  const logins = require('./logins')
  const locksAt = claudeLocksOf(configDir, so)
  if (claudeRenewing(configDir, o)) return { skipped: 'claude-renewing' }
  let before = null
  try { before = credstore.read(configDir, so) } catch { return { skipped: 'unreadable' } }
  const b = before && before.claudeAiOauth
  if (!b || !b.refreshToken) return { skipped: 'no-refresh-token' }
  if (configDir ? !logins.info(root, account) : (activeOf(root, o) !== account || !liveIsOwn(root, account, before))) return { skipped: 'moved' }
  const held = []
  const release = () => { for (const l of held.splice(0)) { try { fs.rmdirSync(l) } catch {  } } }
  try {
    for (const l of locksAt) {
      if (fs.existsSync(l)) {
        if (freshLock(l, Date.now())) return { skipped: 'claude-renewing' }
        try { fs.rmdirSync(l) } catch { return { skipped: 'claude-renewing' } }
      }
      try { fs.mkdirSync(l) } catch { return { skipped: 'claude-renewing' } }
      held.push(l)
    }
    const keep = setInterval(() => { const d = new Date(); for (const l of held) { try { fs.utimesSync(l, d, d) } catch {  } } }, 5000)
    try {
      let now = null
      try { now = credstore.read(configDir, so) } catch { return { skipped: 'unreadable' } }
      const n = now && now.claudeAiOauth
      if (!n || !n.refreshToken) return { skipped: 'no-refresh-token' }
      if (n.accessToken !== b.accessToken || n.refreshToken !== b.refreshToken || (o.margin !== undefined && n.expiresAt - nowOf(o) > o.margin)) return { skipped: 'renewed-meanwhile' }
      if (!credstore.canWrite(configDir, now, so, RENEW_SLACK_BYTES)) return { skipped: 'too-long', reason: tooLongReason(account) }
      const transport = require('./tracker')._test.transport
      const res = await transport.refresh(n.refreshToken)
      const out = require('./oauth').interpret(res, n, Date.now())
      if (!out.ok) return { failed: out.rejected ? 'rejected' : 'transient', reason: out.reason }
      const next = { ...now, claudeAiOauth: out.oauth }
      let cur = null
      try { cur = credstore.read(configDir, so) } catch { cur = null }
      const still = cur && cur.claudeAiOauth && cur.claudeAiOauth.refreshToken === n.refreshToken && (!configDir || !!logins.info(root, account))
      if (!still) {
        keepRenewed(root, account, next, null)
        return { skipped: 'moved-meanwhile', kept: true }
      }
      try { await writeLogin(configDir, { ...cur, claudeAiOauth: out.oauth }, so) } catch (e) {
        keepRenewed(root, account, next, { configDir, oldRt: n.refreshToken, creds: next, so })
        return { failed: 'save', reason: 'the renewed login could not be written yet (' + ((e && e.message) || e) + '); it is kept and written back', kept: true }
      }
      return { renewed: true, expiresAt: out.oauth.expiresAt }
    } finally { clearInterval(keep) }
  } finally { release() }
}

function due(root, account, pass, t) {
  if (!pass || typeof pass.expiresAt !== 'number') return true
  const left = pass.expiresAt - t
  if (left < RENEW_BEFORE_MS) return true
  const seen = seenAt(root, account, pass)
  return seen !== null && seen < pass.expiresAt && left < (1 - RENEW_AT_SHARE) * (pass.expiresAt - seen)
}

async function keepFresh(root, opts) {
  const o = opts || {}
  const t = nowOf(o)
  try { list(root, o) } catch {  }
  const accounts = new Set(cachedAccounts(root))
  try { for (const p of require('./profiles').list(root)) if (!p.needsLogin) accounts.add(p.name) } catch {  }
  let names = []
  try { names = fs.readdirSync(pocketsDir(root)) } catch { names = [] }
  for (const n of names) { const m = /^(\d{1,10})\.json$/.exec(n); const r = m && readRecord(root, m[1]); if (r && recordHolds(root, r)) accounts.add(r.account) }
  const out = []
  const listsPass = (account) => {
    try { return (fsx.readKept(require('./chatpins').wrapperFile(root)) || '').split('\n').some((x) => x.startsWith('pass\t' + account + '\t')) } catch { return false }
  }
  for (const account of [...accounts].sort()) {
    const row = { account, source: null, filled: [] }
    try {
      const hadLine = listsPass(account)
      const l = loginForQuick(root, account, o)
      row.source = l ? l.source : null
      const pass = l ? passOf(l.creds) : null
      let r = null
      if (l && l.source === 'live') {
        if (!pass || pass.expiresAt - t < ACTIVE_MARGIN_MS) r = await renewInPlace(root, account, null, { ...o, margin: ACTIVE_MARGIN_MS })
      } else if (l && l.source === 'pinning') {
        if (due(root, account, pass, t)) r = await renewInPlace(root, account, l.dir, { ...o, margin: RENEW_BEFORE_MS })
      } else if (l && l.source === 'main') {
        if (due(root, account, pass, t)) {
          r = await require('./tracker').renew(root, account, { ...storeOpts(o), force: true })
          if (r && r.renewed) r = { renewed: true, expiresAt: r.expiresAt }
        }
      }
      if (unwritten.has(account)) {
        await require('./logins').withLock(root, account, { lock: o.lock, waitMs: 0 }, () => writeBackLocked(root, account)).catch(() => null)
      }
      if (r) Object.assign(row, r.renewed ? { renewed: true } : r.skipped ? { skipped: r.skipped } : { failed: r.failed || 'error', reason: r.reason })
      const f = await refill(root, account, r && r.renewed ? o : { ...o, login: l })
      row.filled = f.filled
      if (f.fullLogin && f.fullLogin.length) row.fullLogin = f.fullLogin
      if (f.failed.length) row.unfilled = f.failed
      try {
        if (require('./chatpins').updatePassLine(root, account, wrapperPass(root, account))) {
          row.passLine = 'fixed'
          if (typeof o.log === 'function') o.log('the wrappers\' pass line of "' + account + '" differed from the cache; put right')
        } else if (!hadLine && listsPass(account)) {
          row.passLine = 'fixed'
        }
      } catch {  }
    } catch (e) {
      row.failed = 'error'; row.reason = String((e && e.message) || e)
    }
    out.push(row)
  }
  try { out.follow = await followLive(root, o) } catch {  }
  return out
}

function wrapperPass(root, account) {
  const p = cachedPass(root, account)
  return p && typeof p.expiresAt === 'number' && p.expiresAt > Date.now() ? { expiresAt: p.expiresAt, file: passFile(root, account) } : null
}

module.exports = {
  supported, passOf, passFor, writePass, writePassQuick, loginForQuick, cachedPass, forget, create, list, forChat, move, refill, keepFresh,
  followLive, followOf, recordState, liveMcpSignIns, noteLiveMcp, mergeMcpIntoLive, mcpTokenCount,
  rescue, rescueAll, rescueBeforeRemove, lookForSignIns, lookForSignInsAsync, noteLine, notePutBack, signInIdentity, signIns, identifySignIn, markSignIn, signInHeld, dropSignIn, signinsDir,
  wrapperPass, isPocketPath, pocketPath, recordFile, passFile, passesDir, pocketsDir, removePocket, claudeRenewing, accountOf,
  READY_MARGIN_MS, ACTIVE_MARGIN_MS, RENEW_AT_SHARE, SIGNIN_LINE_AFTER_MS,
  _test: { unwritten, passSeen, lookStamps, fillPocket, mcpToMerge, mcpMerged, LIVE_BACKUP_PREFIX, recordHolds, forgetPockets, readRecord, pocketPass, renewInPlace, loginFor, due, hasSecret, takeLock, pocketsOn, followingAway, CLAUDE_LOCK, WRITE_LOCK },
}
