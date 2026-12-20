const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const secrets = require('./secrets')
const credstore = require('./credstore')
const fsx = require('./fsx')

const CRED_FILE = '.credentials.json'

const STALE_AFTER_SWITCH = [
  'cachedUsageUtilization',
  'cachedArtifactRoster',
  'githubWebConnectionStatusCache',
  'cachedExtraUsageDisabledReason',
]

const IDENTITY_KEYS = ['oauthAccount', 'userID']

const BACKUPS_KEPT = 5

class AccountMismatchError extends Error {
  constructor(message) {
    super(message)
    this.code = 'EACCOUNTMISMATCH'
  }
}

class NoIdentityError extends Error {
  constructor(message) {
    super(message)
    this.code = 'ENOIDENTITY'
  }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const validName = (n) => typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(n)

function paths(opts) {
  const home = (opts && opts.home) || os.homedir()
  return {
    claudeDir: path.join(home, '.claude'),
    credPath: path.join(home, '.claude', CRED_FILE),
    claudeJson: path.join(home, '.claude.json'),
  }
}

function checkName(name) {
  if (!validName(name)) throw new Error('Invalid account name: ' + name)
  return name
}

function profilesDir(root) { return path.join(root, 'profiles') }
function blobPath(root, name) { return path.join(profilesDir(root), checkName(name) + '.enc') }
function metaPath(root, name) { return path.join(profilesDir(root), checkName(name) + '.meta.json') }

function writeAtomic(file, data) {
  fsx.writeFileAtomic(file, data, { mode: 0o600, forceMode: true })
}

function readJson(file, fallback) { return fsx.readJsonLoose(file, fallback) }

function whoIn(identity) {
  const o = identity && isObj(identity.oauthAccount) ? identity.oauthAccount : null
  return {
    accountUuid: o && typeof o.accountUuid === 'string' && o.accountUuid ? o.accountUuid : null,
    email: o && typeof o.emailAddress === 'string' && o.emailAddress ? o.emailAddress : null,
    orgUuid: o && typeof o.organizationUuid === 'string' && o.organizationUuid ? o.organizationUuid : null,
  }
}

function metaWho(m) {
  const str = (v) => (typeof v === 'string' && v ? v : null)
  return { accountUuid: str(m && m.accountUuid), email: str(m && m.email), orgUuid: str(m && m.orgUuid) }
}

function sameAccount(a, b) {
  if (!a || !b) return false
  if (a.orgUuid && b.orgUuid && a.orgUuid !== b.orgUuid) return false
  if (a.accountUuid && b.accountUuid) return a.accountUuid === b.accountUuid
  return !!a.email && !!b.email && a.email.toLowerCase() === b.email.toLowerCase()
}

function pickIdentity(cfg) {
  const identity = {}
  for (const k of IDENTITY_KEYS) if (cfg && cfg[k] !== undefined) identity[k] = cfg[k]
  return identity
}

function hasCurrentLogin(opts) {
  return credstore.exists(null, opts)
}

function identityLine(opts) {
  const text = fsx.readKept(paths(opts).claudeJson, 'identity', (t) => {
    const j = JSON.parse(fsx.stripBom(t))
    return JSON.stringify(isObj(j) ? pickIdentity(j) : null)
  })
  const v = text === null ? null : JSON.parse(text)
  return isObj(v) ? v : null
}

function currentIdentity(opts) {
  const j = identityLine(opts)
  const o = j && isObj(j.oauthAccount) ? j.oauthAccount : null
  if (!o) return null
  return { email: o.emailAddress || null, org: o.organizationName || null, accountUuid: o.accountUuid || null,
    orgUuid: o.organizationUuid || null }
}

function liveSnapshot(opts) {
  const credentials = credstore.read(null, opts)
  const identity = pickIdentity(identityLine(opts) || {})
  const who = whoIn(identity)
  const o = credentials && credentials.claudeAiOauth
  return { credentials, identity, ...who, refreshToken: (o && o.refreshToken) || null }
}

function identityOf(payload) {
  const p = isObj(payload) ? payload : {}
  if (isObj(p.identity) && isObj(p.identity.oauthAccount)) return p.identity
  if (isObj(p.pinningIdentity)) return p.pinningIdentity
  return isObj(p.identity) ? p.identity : {}
}

function identityBack(payload) {
  if (!isObj(payload.pinningIdentity)) return
  if (!isObj(payload.identity) || !isObj(payload.identity.oauthAccount)) payload.identity = payload.pinningIdentity
  delete payload.pinningIdentity
}

function savedWho(root, name) {
  const meta = readMeta(root, name)
  let { accountUuid, email, orgUuid } = metaWho(meta)
  let orgKnown = 'orgUuid' in meta
  if ((!accountUuid || !('orgUuid' in meta)) && exists(root, name)) {
    try {
      const who = recordWho(root, name)
      const fill = {}
      if (!accountUuid && who.accountUuid) fill.accountUuid = accountUuid = who.accountUuid
      if (!('orgUuid' in meta)) { fill.orgUuid = orgUuid = who.orgUuid; orgKnown = true }
      if (Object.keys(fill).length) fillMeta(root, name, fill)
      email = email || who.email
    } catch {  }
  }
  return { accountUuid, email, orgUuid, orgKnown }
}

function adoptLiveOrg(root, name, orgUuid) {
  if (typeof orgUuid !== 'string' || !orgUuid) return false
  let release = null
  try { release = require('./locks').tryAcquire(root, 'account-' + name, 2 * 60 * 1000) } catch { release = null }
  if (!release) return false
  try {
    const now = readMeta(root, name)
    if (!('orgUuid' in now) || now.orgUuid !== null) return false
    writeMeta(root, name, { ...now, orgUuid })
    return true
  } finally { release() }
}

function fillMeta(root, name, fill) {
  let release = null
  try { release = require('./locks').tryAcquire(root, 'account-' + name, 2 * 60 * 1000) } catch { release = null }
  if (!release) return false
  try {
    const now = readMeta(root, name)
    const add = {}
    for (const k of Object.keys(fill)) if (!(k in now) || (k === 'accountUuid' && !now[k])) add[k] = fill[k]
    if (Object.keys(add).length) writeMeta(root, name, { ...now, ...add })
    return true
  } finally { release() }
}

const whoMemo = new Map()

function recordWho(root, name) {
  const known = recordFacts(root, name)
  if (known) return { ...known.who }
  const file = blobPath(root, name)
  const st = fs.statSync(file)
  const stamp = st.mtimeMs + ':' + st.size
  const hit = whoMemo.get(file)
  if (hit && hit.stamp === stamp && !(hit.error && Date.now() - hit.at > 60000)) {
    if (hit.error) throw hit.error
    return { ...hit.who }
  }
  try {
    const who = whoIn(identityOf(readPayload(root, name)))
    whoMemo.set(file, { stamp, who })
    return { ...who }
  } catch (e) {
    whoMemo.set(file, { stamp, error: e, at: Date.now() })
    throw e
  }
}

function backupProfile(root, name) {
  const blob = blobPath(root, name)
  if (!fs.existsSync(blob)) return null
  const dir = path.join(root, 'backups')
  fs.mkdirSync(dir, { recursive: true })
  const stampStr = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = path.join(dir, name + '-' + stampStr + '.enc')
  fs.copyFileSync(blob, dest)
  try { fs.chmodSync(dest, 0o600) } catch {  }
  try {
    const mine = fs.readdirSync(dir).filter((f) => f.endsWith('.enc') &&
      f.slice(0, f.length - stampStr.length - 5) === name).sort()
    for (const old of mine.slice(0, Math.max(0, mine.length - BACKUPS_KEPT))) fs.rmSync(path.join(dir, old), { force: true })
  } catch {  }
  return dest
}

function capture(root, name, opts) {
  checkName(name)
  const snap = liveSnapshot(opts)
  if (!snap.credentials || !isObj(snap.credentials.claudeAiOauth)) {
    throw new Error('No active login found in ' + credstore.describe(null, opts))
  }
  if (!snap.accountUuid && !snap.email) {
    throw new NoIdentityError("Claude Code's login has no account details in ~/.claude.json yet, so it can't be " +
      'told apart from your other accounts. Use Claude Code once (any message), then try again.')
  }
  if (exists(root, name)) {
    const saved = savedWho(root, name)
    if ((saved.accountUuid || saved.email) && !sameAccount(saved, snap)) {
      throw new AccountMismatchError('The login Claude Code is using now is ' + (snap.email || 'another account') +
        ', not "' + name + '"' + (saved.email ? ' (' + saved.email + ')' : '') + ', so it was not saved over it.')
    }
  }
  if (!exists(root, name)) {
    const twin = findSameAccount(root, snap, name)
    if (twin) {
      throw new AccountMismatchError('The login Claude Code is using now is already saved as "' + twin +
        '", so it was not saved as "' + name + '" too. Two saved copies of one login sign each other out.')
    }
  }
  if (snap.refreshToken) {
    for (const other of list(root)) {
      if (other.name === name) continue
      if (sameAccount(whoOfListed(root, other), snap)) continue
      const tag = savedRefreshTag(root, other.name)
      if (tag && tag === tokenTag(snap.refreshToken)) {
        throw new AccountMismatchError('The login Claude Code is using now is already saved as "' + other.name +
          '", so it was not saved as "' + name + '" too. Two saved accounts sharing one login sign each other out.')
      }
    }
  }
  if (savedIsNewer(root, name, snap)) {
    backupProfile(root, name)
    return Object.assign(keepIdentity(root, name, snap.identity), { kept: true })
  }
  backupProfile(root, name)
  return writeProfile(root, name, snap.credentials, snap.identity)
}

function savedIsNewer(root, name, snap) {
  if (!exists(root, name)) return false
  const live = snap.credentials && snap.credentials.claudeAiOauth
  let saved = null
  try { const c = readPayload(root, name).credentials; saved = c && c.claudeAiOauth } catch { return false }
  if (!isObj(saved) || !isObj(live) || !saved.refreshToken || saved.refreshToken === live.refreshToken) return false
  if (readMeta(root, name).needsLogin) return false
  return (saved.expiresAt || 0) > (live.expiresAt || 0)
}

function keepIdentity(root, name, identity) {
  const payload = readPayload(root, name)
  if (isObj(identity) && isObj(identity.oauthAccount)) {
    payload.identity = identity
    delete payload.pinningIdentity
    writeRecord(root, name, payload)
  }
  const o = (isObj(identity) && isObj(identity.oauthAccount) && identity.oauthAccount) || {}
  const meta = readMeta(root, name)
  if (o.emailAddress) meta.email = o.emailAddress
  if (o.organizationName) meta.org = o.organizationName
  if (o.accountUuid) meta.accountUuid = o.accountUuid
  if (o.seatTier) meta.subscription = o.seatTier
  const plan = planOf(o, payload.credentials)
  if (plan) meta.plan = plan
  writeMeta(root, name, meta)
  return { email: meta.email || null, org: meta.org || null }
}

function planOf(oauthAccount, credentials) {
  const o = oauthAccount || {}
  const c = (credentials && credentials.claudeAiOauth) || {}
  const tier = String(c.rateLimitTier || o.userRateLimitTier || o.organizationRateLimitTier || '')
  const type = c.subscriptionType || String(o.organizationType || '').replace(/^claude_/, '')
  if (type === 'max') return /max_20x/.test(tier) ? 'Ultra' : 'Max'
  if (type === 'ultra') return 'Ultra'
  if (type === 'team') return /max_/.test(tier) ? 'Team Max' : /pro|claude_ai/.test(tier) ? 'Team Pro' : 'Team'
  if (type === 'pro') return 'Pro'
  if (type === 'free') return 'Free'
  if (type === 'enterprise') return 'Enterprise'
  return null
}

function planName(plan) {
  if (typeof plan !== 'string' || !plan) return null
  if (plan === 'Max 20x') return 'Ultra'
  if (/^Team \d+x$/.test(plan) || plan === 'Team Max') return 'Team Pro'
  if (plan === 'Team Pro') return 'Team Standard'
  return plan.replace(/ \d+x$/, '')
}

function loginExpiresAt(credentials) {
  const t = credentials && credentials.claudeAiOauth && credentials.claudeAiOauth.refreshTokenExpiresAt
  return typeof t === 'number' && t > 0 ? t : null
}

function writeProfile(root, name, credentials, identity, fallback) {
  const payload = { credentials, identity, capturedAt: new Date().toISOString() }
  fs.mkdirSync(profilesDir(root), { recursive: true })
  writeRecord(root, name, payload)

  const o = identity.oauthAccount || {}
  const email = o.emailAddress || (fallback && fallback.email) || null
  const org = o.organizationName || (fallback && fallback.org) || orgNameOf(root, o.organizationUuid, name) || null
  writeAtomic(metaPath(root, name), JSON.stringify({
    email, org, subscription: o.seatTier || null, plan: planOf(o, credentials), loginExpiresAt: loginExpiresAt(credentials),
    capturedAt: payload.capturedAt,
    accountUuid: o.accountUuid || null,
    orgUuid: o.organizationUuid || null,
  }, null, 2))
  return { email, org }
}

function orgNameOf(root, orgUuid, except) {
  if (typeof orgUuid !== 'string' || !orgUuid) return null
  const names = new Set(list(root)
    .filter((m) => m.name !== except && m.orgUuid === orgUuid && typeof m.org === 'string' && m.org).map((m) => m.org))
  return names.size === 1 ? [...names][0] : null
}

function fillOrgNames(root) {
  const filled = []
  for (const p of list(root)) {
    if (p.org || !p.orgUuid) continue
    const org = orgNameOf(root, p.orgUuid, p.name)
    if (!org) continue
    const meta = readMeta(root, p.name)
    if (meta.org || meta.orgUuid !== p.orgUuid) continue
    writeMeta(root, p.name, { ...meta, org })
    filled.push(p.name)
  }
  return filled
}

function fillLoginExpiry(root) {
  const filled = []
  for (const p of list(root)) {
    if (typeof p.loginExpiresAt === 'number') continue
    let until = null
    try { until = loginExpiresAt(readPayload(root, p.name).credentials) } catch { continue }
    if (!until) continue
    const meta = readMeta(root, p.name)
    meta.loginExpiresAt = until
    writeMeta(root, p.name, meta)
    filled.push(p.name)
  }
  return filled
}

function writeRecord(root, name, payload) {
  const file = blobPath(root, name)
  const sealed = secrets.protect(Buffer.from(JSON.stringify(payload), 'utf8'))
  writeAtomic(file, sealed)
  try {
    const stamp = recordStamp(file)
    if (fs.readFileSync(file).equals(sealed)) rememberFacts(file, stamp, payload)
    else factsMemo.delete(file)
  } catch { factsMemo.delete(file) }
}

function readPayload(root, name) {
  const file = blobPath(root, name)
  let stamp = null
  try { stamp = recordStamp(file) } catch {  }
  const payload = JSON.parse(secrets.unprotect(fs.readFileSync(file)).toString('utf8'))
  if (stamp) rememberFacts(file, stamp, payload)
  return payload
}

const factsMemo = new Map()
const tokenTag = (t) => crypto.createHash('sha256').update(String(t)).digest('hex').slice(0, 16)

function recordStamp(file) {
  const st = fs.statSync(file, { bigint: true })
  return st.size + ':' + st.mtimeNs + ':' + st.ctimeNs + ':' + st.ino
}

function factsOfPayload(payload) {
  const creds = isObj(payload) && isObj(payload.credentials) ? payload.credentials : null
  const o = creds && isObj(creds.claudeAiOauth) ? creds.claudeAiOauth : null
  const identity = identityOf(payload)
  return {
    who: whoIn(identity),
    hasMain: !!o,
    rtTag: o && o.refreshToken ? tokenTag(o.refreshToken) : null,
    passTag: o && typeof o.accessToken === 'string' && o.accessToken ? tokenTag(o.accessToken) : null,
    expiresAt: o && typeof o.expiresAt === 'number' ? o.expiresAt : null,
    subscriptionType: o && o.subscriptionType !== undefined ? o.subscriptionType : null,
    rateLimitTier: o && o.rateLimitTier !== undefined ? o.rateLimitTier : null,
    scopes: o && o.scopes !== undefined ? (Array.isArray(o.scopes) ? [...o.scopes] : o.scopes) : null,
    loginExpiresAt: loginExpiresAt(creds),
    plan: planOf(isObj(identity.oauthAccount) ? identity.oauthAccount : null, creds),
  }
}

function rememberFacts(file, stamp, payload) {
  factsMemo.set(file, { stamp, facts: factsOfPayload(payload) })
  if (factsMemo.size > 500) factsMemo.delete(factsMemo.keys().next().value)
}

function recordFacts(root, name) {
  if (!validName(name)) return null
  const file = blobPath(root, name)
  const hit = factsMemo.get(file)
  if (!hit) return null
  let stamp
  try { stamp = recordStamp(file) } catch { return null }
  return hit.stamp === stamp ? hit.facts : null
}

function refreshFacts(root) {
  let n = 0
  for (const p of list(root)) {
    if (recordFacts(root, p.name)) continue
    try { readPayload(root, p.name); n++ } catch {  }
  }
  return n
}

function factsStale(root) {
  try { return list(root).some((p) => !recordFacts(root, p.name)) } catch { return false }
}

function readMeta(root, name, opts) {
  const m = fsx.readJsonKept(metaPath(root, name), {}, opts)
  if (!isObj(m)) return {}
  if (m.pinningOnly === true && (typeof m.loginExpiresAt === 'number' || m.renewedAt)) delete m.pinningOnly
  return m
}

function writeMeta(root, name, meta) {
  writeAtomic(metaPath(root, name), JSON.stringify(meta, null, 2))
}

function updateCredentials(root, name, credentials, opts) {
  const payload = readPayload(root, name)
  const savedRt = payload.credentials && payload.credentials.claudeAiOauth && payload.credentials.claudeAiOauth.refreshToken
  if (opts && opts.ifRefreshToken !== undefined && savedRt !== opts.ifRefreshToken) return false
  payload.credentials = credentials
  payload.renewedAt = new Date().toISOString()
  identityBack(payload)
  writeRecord(root, name, payload)

  const back = readPayload(root, name)
  const want = credentials.claudeAiOauth && credentials.claudeAiOauth.refreshToken
  const got = back.credentials && back.credentials.claudeAiOauth && back.credentials.claudeAiOauth.refreshToken
  if (!want || got !== want) throw new Error('Renewed login for "' + name + '" did not read back correctly')

  const meta = readMeta(root, name)
  meta.renewedAt = payload.renewedAt
  const plan = planOf(identityOf(payload).oauthAccount, credentials)
  if (plan) meta.plan = plan
  const until = loginExpiresAt(credentials)
  if (until) meta.loginExpiresAt = until
  delete meta.needsLogin
  delete meta.needsLoginReason
  delete meta.pinningOnly
  writeMeta(root, name, meta)
  return true
}

function pinningOnly(root, name) {
  return validName(name) && readMeta(root, name).pinningOnly === true
}

function dropMainLogin(root, name) {
  const payload = readPayload(root, name)
  payload.credentials = null
  payload.mainMovedAt = new Date().toISOString()
  if (isObj(payload.identity) && isObj(payload.identity.oauthAccount)) {
    payload.pinningIdentity = payload.identity
    payload.identity = {}
  }
  writeRecord(root, name, payload)
  const back = readPayload(root, name)
  if (back.credentials || (isObj(back.identity) && back.identity.oauthAccount)) throw new Error('The saved login of "' + name + '" could not be taken out')
  const meta = readMeta(root, name)
  meta.pinningOnly = true
  meta.mainMovedAt = payload.mainMovedAt
  delete meta.loginExpiresAt
  delete meta.renewedAt
  delete meta.needsLogin
  delete meta.needsLoginReason
  writeMeta(root, name, meta)
}

function restoreMainLogin(root, name, credentials) {
  const payload = readPayload(root, name)
  payload.credentials = credentials
  delete payload.mainMovedAt
  identityBack(payload)
  writeRecord(root, name, payload)
  const meta = readMeta(root, name)
  delete meta.pinningOnly
  delete meta.mainMovedAt
  const until = loginExpiresAt(credentials)
  if (until) meta.loginExpiresAt = until
  writeMeta(root, name, meta)
}

function markNeedsLogin(root, name, reason) {
  const meta = readMeta(root, name)
  meta.needsLogin = true
  meta.needsLoginReason = reason || 'the saved login was rejected'
  meta.needsLoginAt = new Date().toISOString()
  writeMeta(root, name, meta)
}

function importFromDir(root, name, dir, opts) {
  checkName(name)
  const credentials = credstore.read(dir, opts)
  if (!credentials || !credentials.claudeAiOauth) {
    throw new Error('No login found in ' + credstore.describe(dir, opts))
  }
  const identity = pickIdentity(readJson(path.join(dir, '.claude.json'), {}) || {})
  const confirmed = opts && opts.confirmedEmail
  if (!isObj(identity.oauthAccount) && typeof confirmed === 'string' && confirmed) {
    identity.oauthAccount = { emailAddress: confirmed, ...(opts.fallback && opts.fallback.org ? { organizationName: opts.fallback.org } : {}) }
  }
  const who = whoIn(identity)
  if (!who.accountUuid && !who.email) {
    throw new NoIdentityError('The sign-in finished, but Claude Code has not written its account details yet. ' +
      'It will be added as soon as it has.')
  }
  if (opts && opts.sameAccountOnly && exists(root, name)) {
    const saved = savedWho(root, name)
    if ((saved.accountUuid || saved.email) && !sameAccount(saved, who)) {
      throw new AccountMismatchError('That signed in as ' + (who.email || 'another account') + ', not "' + name + '"' +
        (saved.email ? ' (' + saved.email + ')' : '') + ', so it was not saved over it.')
    }
  }

  backupProfile(root, name)
  const result = writeProfile(root, name, credentials, identity, opts && opts.fallback)

  if (opts && opts.move) {
    const back = readPayload(root, name)
    const same = back.credentials && back.credentials.claudeAiOauth &&
      back.credentials.claudeAiOauth.refreshToken === credentials.claudeAiOauth.refreshToken
    if (!same) throw new Error('Encrypted copy did not verify; source login left in place')
    credstore.remove(dir, opts)
  }
  return result
}

function findSameAccount(root, who, except) {
  if (!who || (!who.accountUuid && !who.email)) return null
  const hits = list(root).filter((p) => p.name !== except && sameAccount(metaWho(p), who) && sameAccount(whoOfListed(root, p), who))
  return hits.length ? hits[0].name : null
}

function whoOfListed(root, m) {
  return 'orgUuid' in m && m.accountUuid ? metaWho(m) : savedWho(root, m.name)
}

function findByEmail(root, email, except) {
  return findSameAccount(root, { email }, except)
}

function capturedAt(root, name) {
  const m = readMeta(root, name)
  const t = Date.parse(m.capturedAt)
  return Number.isNaN(t) ? 0 : t || 0
}

function apply(root, name, opts) {
  const p = paths(opts)
  const payload = readPayload(root, name)
  if (!isObj(payload.credentials) || !isObj(payload.credentials.claudeAiOauth)) {
    const e = new Error('"' + name + '" has no main login (it is used for pinning only). Sign it in again first.')
    e.code = 'ENOMAINLOGIN'
    throw e
  }
  const identity = identityOf(payload)
  if (!isObj(identity.oauthAccount)) {
    throw new NoIdentityError('"' + name + '" was saved without its account details, so switching to it could ' +
      'mix two accounts up. Sign it in again.')
  }

  fs.mkdirSync(p.claudeDir, { recursive: true })
  let { data: cfg, stamp } = fsx.readJsonForWrite(p.claudeJson)
  const previous = credstore.read(null, opts)
  const heldWritten = []
  const copyDir = path.join(root, 'backups')
  let loginWrite = null

  try {
    loginWrite = 'started'
    try {
      const w = credstore.write(null, payload.credentials, opts)
      if (w && w.inPlace) heldWritten.push({ file: credstore.filePath(null, opts), copy: null })
    } finally { liveMemo.clear() }
    loginWrite = 'done'
    let inPlaceChanged = 0
    for (let attempt = 0; ; attempt++) {
      for (const k of IDENTITY_KEYS) {
        if (identity[k] !== undefined) cfg[k] = identity[k]
        else delete cfg[k]
      }
      for (const k of STALE_AFTER_SWITCH) delete cfg[k]
      try {
        const w = fsx.writeFileAtomic(p.claudeJson, JSON.stringify(cfg, null, 2), { expect: stamp, inPlace: true, copyDir })
        if (w.inPlace) heldWritten.push({ file: p.claudeJson, copy: w.copy })
        break
      } catch (e) {
        if (e.code !== 'ECONCURRENTWRITE' || attempt >= 4 || (e.inPlace && inPlaceChanged++ >= 1)) throw e
        ;({ data: cfg, stamp } = fsx.readJsonForWrite(p.claudeJson))
      }
    }
  } catch (e) {
    if (loginWrite === 'started' && e && e.unchanged) throw e
    try {
      if (previous) credstore.write(null, previous, opts)
      else credstore.remove(null, opts)
      if (loginWrite === 'started' && e && e.code === 'EHELD' && e.putBack === false) { e.putBack = true; e.unchanged = true }
    } catch (e2) {
      e.message += '. The previous login could not be put back either (' + e2.message + ')'
      e.previousKept = false
    }
    throw e
  }

  const o = identity.oauthAccount
  return { email: o.emailAddress || null, org: o.organizationName || null, heldWritten }
}

const listMemo = new Map()
let listTurn = 0
let listTurnNext = null
function turnNow() {
  if (!listTurnNext) {
    listTurnNext = setImmediate(() => { listTurn++; listTurnNext = null })
    if (listTurnNext.unref) listTurnNext.unref()
  }
  return listTurn
}

function list(root) {
  const dir = profilesDir(root)
  const st = fsx.keptStamp(dir)
  const hit = listMemo.get(dir)
  const turn = turnNow()
  const keepable = !!(st && st.settled && !st.coarse)
  const same = !!(keepable && hit && hit.stamp === st.stamp)
  const trust = same && hit.turn === turn
  let names = same ? hit.names : null
  if (!names) {
    let files = []
    try { files = fs.readdirSync(dir) } catch { listMemo.delete(dir); return [] }
    names = files
      .filter((f) => f.endsWith('.enc'))
      .map((f) => f.slice(0, -4))
      .filter(validName)
      .sort()
  }
  const out = names.map((name) => ({ ...readMeta(root, name, { trust }), name }))
  if (!trust) { if (keepable) listMemo.set(dir, { stamp: st.stamp, names, turn }); else listMemo.delete(dir) }
  return out
}

function exists(root, name) { return validName(name) && fs.existsSync(blobPath(root, name)) }

function remove(root, name) {
  for (const f of [blobPath(root, name), metaPath(root, name)]) {
    try { fs.rmSync(f, { force: true }) } catch {  }
  }
  fsx.forgetKept(metaPath(root, name))
}

function activeProfile(root, opts) {
  const byLine = activeByLine(root, opts)
  let creds = null
  try { creds = liveCredentials(opts) } catch { return byLine }
  return loginOwner(root, creds, byLine) || byLine
}

function activeProfileSure(root, opts) {
  const name = activeProfile(root, opts)
  if (!name) return null
  let snap = null
  try { snap = liveSnapshot(opts) } catch { return name }
  if (!snap.credentials || !snap.refreshToken) return name
  if (loginOwner(root, snap.credentials, name) === name) return name
  const end = loginExpiresAt(snap.credentials)
  const savedEnd = readMeta(root, name).loginExpiresAt
  if (end && typeof savedEnd === 'number') return null
  let v = 'no'
  try { v = lineNamesLive(root, snap, name, opts) } catch { return null }
  if (v === 'yes' || v === 'own') return name
  if (v === 'wait') return opts && opts.wasSure === name ? name : null
  return chatStartedSince(root, name, loginChangedAt(opts), opts) ? null : name
}

const liveMemo = new Map()
const LIVE_MEMO_MS = 1000

function liveCredentials(opts, fresh) {
  if (!credstore.usesKeychain(opts) || (opts && (opts.home || opts.env))) return credstore.read(null, opts)
  const key = os.homedir()
  const hit = liveMemo.get(key)
  if (!fresh && hit && Date.now() - hit.at < LIVE_MEMO_MS) return hit.creds
  const creds = credstore.read(null, opts)
  liveMemo.set(key, { at: Date.now(), creds })
  return creds
}

const rtMemo = new Map()

function savedRefreshTag(root, name) {
  const known = recordFacts(root, name)
  if (known) return known.rtTag
  const file = blobPath(root, name)
  let st
  try { st = fs.statSync(file) } catch { return null }
  const stamp = st.mtimeMs + ':' + st.size
  const hit = rtMemo.get(file)
  if (hit && hit.stamp === stamp) return hit.tag
  let tag = null
  try { tag = factsOfPayload(readPayload(root, name)).rtTag } catch { tag = null }
  rtMemo.set(file, { stamp, tag })
  return tag
}

function loginOwner(root, creds, hint, opts) {
  const o = creds && isObj(creds.claudeAiOauth) ? creds.claudeAiOauth : null
  const rt = o && o.refreshToken
  if (!rt) return null
  const all = list(root).filter((m) => m.pinningOnly !== true)
  const rtTag = tokenTag(rt)
  if (hint && all.some((m) => m.name === hint) && savedRefreshTag(root, hint) === rtTag) return hint
  const byToken = all.filter((m) => savedRefreshTag(root, m.name) === rtTag)
  if (byToken.length) return byToken.some((m) => m.name === hint) ? hint : newest(byToken).name
  if (opts && opts.byToken) return null
  const end = loginExpiresAt(creds)
  if (!end) return null
  const exact = all.filter((m) => m.loginExpiresAt === end)
  if (exact.length === 1) return exact[0].name
  const { sameLoginEnd } = require('./logins')
  const near = all.filter((m) => sameLoginEnd(m.loginExpiresAt, end))
  if (hint && near.some((m) => m.name === hint)) return hint
  return near.length === 1 ? near[0].name : null
}

const LOGIN_SETTLE_MS = 15000

const CHAT_START_SLACK_MS = 60000

function lineNamesLive(root, snap, name, opts) {
  if (loginOwner(root, snap && snap.credentials, name) === name) return 'own'
  const holder = loginOwner(root, snap && snap.credentials, null, { byToken: true })
  if (holder && holder !== name) return 'no'
  const now = Date.now()
  const since = loginChangedAt(opts)
  let written = 0
  try { written = fs.statSync(paths(opts).claudeJson).mtimeMs } catch { written = 0 }
  if (written < since) return now - since < LOGIN_SETTLE_MS ? 'wait' : 'no'
  return chatStartedSince(root, name, since, opts) ? 'no' : 'yes'
}

function loginChangedAt(opts) {
  let since = null
  try { since = credstore.stat(null, opts).modifiedMs || null } catch { since = null }
  return since || Date.now() - ((opts && opts.unknownAgeMs) || 60000)
}

function chatStartedSince(root, name, since, opts) {
  let notes = []
  try { notes = require('./logins').listInUse(root, undefined, opts) } catch { return true }
  return notes.some((n) => (n.name === name || n.startedOn === name) && Number(n.startedAt) >= since - CHAT_START_SLACK_MS)
}

function putBackIdentity(root, opts) {
  const p = paths(opts)
  const ownerNow = () => {
    let creds = null
    try { creds = liveCredentials(opts, true) } catch { return null }
    return loginOwner(root, creds, activeByLine(root, opts))
  }
  const line = whoIn(readJson(p.claudeJson, null) || {})
  if (!line.accountUuid && !line.email) return null
  let changedMs = null
  try { changedMs = credstore.stat(null, opts).modifiedMs } catch { return null }
  if (changedMs && Date.now() - changedMs < LOGIN_SETTLE_MS) return null
  const name = ownerNow()
  if (!name) return null
  const identity = identityOf(readPayload(root, name))
  if (!isObj(identity.oauthAccount)) return null
  const want = whoIn(identity)
  if (sameAccount(want, line)) return null
  let inPlaceChanged = 0
  for (let attempt = 0; ; attempt++) {
    const { data: cfg, stamp } = fsx.readJsonForWrite(p.claudeJson)
    const from = whoIn(cfg)
    if ((!from.accountUuid && !from.email) || sameAccount(want, from)) return null
    if (ownerNow() !== name) return null
    const fromAccount = isObj(cfg.oauthAccount) ? { ...cfg.oauthAccount } : null
    for (const k of IDENTITY_KEYS) if (identity[k] !== undefined) cfg[k] = identity[k]
    try {
      const w = fsx.writeFileAtomic(p.claudeJson, JSON.stringify(cfg, null, 2), { expect: stamp, inPlace: true, copyDir: path.join(root, 'backups') })
      let at = null
      try { at = fs.statSync(p.claudeJson).mtimeMs } catch { at = null }
      try { require('./pockets').notePutBack(root, fromAccount, stamp && stamp.mtimeMs, at) } catch {  }
      return { name, from, fromName: findSameAccount(root, from, null), inPlace: w.inPlace, copy: w.copy }
    } catch (e) {
      if (e.code !== 'ECONCURRENTWRITE' || attempt >= 4 || (e.inPlace && inPlaceChanged++ >= 1)) throw e
    }
  }
}

function activeByLine(root, opts) {
  const id = currentIdentity(opts)
  if (!id) return null
  const live = { accountUuid: id.accountUuid, email: id.email, orgUuid: id.orgUuid || null }
  const metas = list(root).filter((m) => !live.orgUuid || !(m.accountUuid && m.accountUuid === live.accountUuid) ||
    !whoOfListed(root, m).orgUuid || whoOfListed(root, m).orgUuid === live.orgUuid)
  if (live.accountUuid) {
    const byUuid = metas.filter((m) => m.accountUuid === live.accountUuid)
    if (byUuid.length) return newest(byUuid).name
  }
  const byEmail = metas.filter((m) => !(m.accountUuid && live.accountUuid) &&
    sameAccount({ accountUuid: null, email: m.email || null }, { accountUuid: null, email: live.email }))
  const orgs = new Set(byEmail.map((m) => m.org || ''))
  if (byEmail.length && orgs.size === 1) return newest(byEmail).name
  return byEmail.length === 1 ? byEmail[0].name : null
}

function newest(metas) {
  const at = (m) => Math.max(Date.parse(m.renewedAt) || 0, Date.parse(m.capturedAt) || 0)
  return metas.slice().sort((a, b) => at(b) - at(a) || a.name.localeCompare(b.name))[0]
}

function duplicates(root) {
  const groups = []
  const seen = new Set()
  const metas = list(root)
  for (const m of metas) {
    if (seen.has(m.name)) continue
    const who = whoOfListed(root, m)
    if (!who.accountUuid && !who.email) continue
    const same = metas.filter((x) => (x.name === m.name || sameAccount(whoOfListed(root, x), who)) &&
      (who.accountUuid || x.accountUuid || (x.org || '') === (m.org || '')))
    same.forEach((x) => seen.add(x.name))
    if (same.length > 1) groups.push(same.map((x) => x.name))
  }
  return groups
}

module.exports = {
  readPayload, recordFacts, refreshFacts, factsStale, tokenTag, readMeta, writeMeta, updateCredentials, markNeedsLogin, pinningOnly, dropMainLogin, restoreMainLogin, identityOf,
  capture, apply, list, exists, remove, activeProfile, activeProfileSure, activeByLine, loginOwner, liveCredentials, putBackIdentity,
  importFromDir, findByEmail, findSameAccount, sameAccount, metaWho, duplicates, newest, liveSnapshot, savedWho, adoptLiveOrg, capturedAt, backupProfile,
  hasCurrentLogin, currentIdentity, identityLine, paths, profilesDir, planOf, planName, loginExpiresAt,
  AccountMismatchError, NoIdentityError,
  STALE_AFTER_SWITCH, IDENTITY_KEYS, fillLoginExpiry, fillOrgNames, LOGIN_SETTLE_MS, lineNamesLive,
}
