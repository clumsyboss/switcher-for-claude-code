const fs = require('fs')
const path = require('path')

const archive = require('./archive')
const credstore = require('./credstore')
const fsx = require('./fsx')
const logins = require('./logins')
const profiles = require('./profiles')
const secrets = require('./secrets')
const store = require('./store')

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const oauthOf = (c) => (c && isObj(c.claudeAiOauth) && c.claudeAiOauth) || null
const rtOf = (c) => { const o = oauthOf(c); return (o && o.refreshToken) || null }
const endOf = (c) => profiles.loginExpiresAt(c)
const TOMAIN_EXT = '.tomain.enc'

function isLogin(x, a) {
  if (!rtOf(x) || !rtOf(a)) return false
  return rtOf(x) === rtOf(a) || (!!endOf(a) && logins.sameLoginEnd(endOf(x), endOf(a)))
}

function valid(creds, now) {
  if (!rtOf(creds)) return false
  const end = endOf(creds)
  return end === null || end > now
}

function step(o, at) {
  if (o && o.onStep) o.onStep(at)
  if (o && o.crashAt === at) throw new Error('simulated crash at ' + at)
}

function writePinMeta(root, name, meta) {
  fsx.writeFileAtomic(logins.metaFile(root, name), JSON.stringify(meta, null, 2), { mode: 0o600, forceMode: true })
}

function toldFile(root, name) { return path.join(logins.pinningRoot(root), name + '.writtenback') }
function tomainFile(root, name) { return path.join(logins.pinningRoot(root), name + TOMAIN_EXT) }
function journalsOf(root, name) {
  return ['.exchange.enc', '.move.enc'].map((x) => path.join(logins.pinningRoot(root), name + x)).filter((f) => fs.existsSync(f))
}

function chatsOnLogin(root, name, o) {
  return logins.listInUse(root, name, o).filter((c) => !pocketOf(root, c))
}

function pocketOf(root, c) {
  if (c.pocket) return c.pocket
  if ('pocket' in c) return null
  const j = fsx.readJsonLoose(path.join(logins.inUseDir(root), c.pid + '.json'), null)
  return (j && typeof j.pocket === 'string' && j.pocket) || null
}

function liveIsAccount(root, name, o) {
  if (o && typeof o.active === 'string') return o.active === name
  return profiles.activeProfile(root, o) === name && !!profiles.currentIdentity(o)
}

function liveSurelyAccount(root, name, o) {
  if (o && typeof o.active === 'string') return o.active === name
  return profiles.activeProfileSure(root, o) === name && !!profiles.currentIdentity(o)
}

function mainWorks(root, name, o, now) {
  if (!profiles.exists(root, name) || profiles.pinningOnly(root, name)) return liveSurelyAccount(root, name, o)
  const meta = profiles.readMeta(root, name)
  if (meta.needsLogin) return false
  if (liveSurelyAccount(root, name, o)) {
    let L = null
    try { L = credstore.read(null, o) } catch { return false }
    return valid(L, now)
  }
  return valid(profiles.readPayload(root, name).credentials, now)
}

function renewingIn(dir, o) {
  try { return require('./pockets').claudeRenewing(dir, o) } catch { return false }
}

function removeFolder(root, name, o) {
  const dir = logins.dirFor(root, name)
  credstore.remove(dir, o)
  fs.rmSync(logins.metaFile(root, name), { force: true })
  fs.rmSync(toldFile(root, name), { force: true })
  try { fs.rmdirSync(dir) } catch {  }
}

function sealPinning(root, name, meta, creds, why, o, main) {
  const r = archive.seal(root, { why, pinning: [{ name, meta: meta || null, credentials: creds }], main: main || [] }, o)
  const back = archive.open(r.file, o)
  const got = back.pinning.find((x) => x.name === name)
  if (!got || rtOf(got.credentials) !== rtOf(creds)) throw new Error('the archive does not hold the login')
  return r
}

async function retireLocked(root, name, o) {
  const now = o.now || Date.now()
  if (journalsOf(root, name).length || fs.existsSync(tomainFile(root, name))) return { ok: false, reason: 'busy' }
  const meta = logins.readMeta(root, name)
  if (meta && isObj(meta.foreign)) return { ok: false, reason: 'held' }
  const dir = logins.dirFor(root, name)
  if (renewingIn(dir, o)) return { ok: false, reason: 'busy' }
  const P = credstore.read(dir, o)
  if (!meta && !rtOf(P)) return { ok: false, reason: 'no-pinning' }
  if (!(meta && meta.retired) && !mainWorks(root, name, o, now)) return { ok: false, reason: 'no-main' }
  if (chatsOnLogin(root, name, o).length) return { ok: false, reason: 'in-use' }

  let archived = null
  if (rtOf(P) && !(meta && meta.retired && meta.archivedAs)) {
    archived = path.basename(sealPinning(root, name, meta, P, 'retired', o).file)
    step(o, 'sealed')
  }
  const m = { ...(meta || {}), retired: true, retiredAt: (meta && meta.retiredAt) || new Date(now).toISOString(), oneLogin: true }
  if (archived) m.archivedAs = archived
  writePinMeta(root, name, m)
  step(o, 'marked')
  if (o.afterMark) { try { await o.afterMark(name) } catch {  } }
  if (chatsOnLogin(root, name, o).length) return { ok: false, reason: 'in-use', marked: true }
  removeFolder(root, name, o)
  step(o, 'removed')
  return { ok: true, action: 'retired', archived }
}

async function retire(root, name, opts) {
  const o = { ...(opts || {}) }
  return logins.withLock(root, name, o, async () => {
    try { return await retireLocked(root, name, o) } catch (e) {
      if (o.crashAt && /simulated crash/.test(e.message)) throw e
      return { ok: false, reason: 'error', detail: e.message }
    }
  })
}

function writeTomain(root, name, j) {
  fsx.writeFileAtomic(tomainFile(root, name), secrets.protect(Buffer.from(JSON.stringify(j), 'utf8')),
    { mode: 0o600, forceMode: true, fsync: true })
}
function readTomain(root, name) {
  let blob
  try { blob = fs.readFileSync(tomainFile(root, name)) } catch { return null }
  return JSON.parse(secrets.unprotect(blob).toString('utf8'))
}

function makeMain(root, name, creds) {
  profiles.restoreMainLogin(root, name, creds)
  const meta = profiles.readMeta(root, name)
  delete meta.needsLogin
  delete meta.needsLoginReason
  profiles.writeMeta(root, name, meta)
  if (rtOf(profiles.readPayload(root, name).credentials) !== rtOf(creds)) throw new Error('the main login of "' + name + '" could not be written')
}

function recoverLocked(root, name, o) {
  let j
  try { j = readTomain(root, name) } catch (e) { return { name, action: 'error', detail: 'the journal could not be read: ' + e.message } }
  if (!j) return { name, action: 'nothing' }
  const dir = logins.dirFor(root, name)
  let M = null
  let P = null
  try {
    M = profiles.exists(root, name) ? profiles.readPayload(root, name).credentials : null
    P = credstore.read(dir, o)
  } catch (e) { return { name, action: 'error', detail: e.message } }
  if (isLogin(M, j.P)) {
    removeFolder(root, name, o)
    fs.rmSync(tomainFile(root, name), { force: true })
    return { name, action: 'finished' }
  }
  if (isLogin(P, j.P)) {
    if (j.meta) writePinMeta(root, name, j.meta)
    fs.rmSync(tomainFile(root, name), { force: true })
    return { name, action: 'rolled-back' }
  }
  if (profiles.exists(root, name)) makeMain(root, name, j.P)
  removeFolder(root, name, o)
  fs.rmSync(tomainFile(root, name), { force: true })
  return { name, action: 'finished' }
}

async function toMainLocked(root, name, o) {
  const prior = recoverLocked(root, name, o)
  if (prior.action === 'error') return { ok: false, reason: 'error', detail: prior.detail }
  if (prior.action === 'finished') return { ok: true, action: 'to-main', recovered: true }
  const now = o.now || Date.now()
  if (journalsOf(root, name).length) return { ok: false, reason: 'busy' }
  if (!profiles.exists(root, name)) return { ok: false, reason: 'no-account' }
  if (liveIsAccount(root, name, o)) return { ok: false, reason: 'active' }
  if (mainWorks(root, name, o, now)) return { ok: false, reason: 'has-main' }
  const meta = logins.readMeta(root, name)
  if (!meta || isObj(meta.foreign) || meta.retired) return { ok: false, reason: 'no-pinning' }
  const dir = logins.dirFor(root, name)
  if (renewingIn(dir, o)) return { ok: false, reason: 'busy' }
  const P = credstore.read(dir, o)
  if (!valid(P, now)) return { ok: false, reason: 'ended' }
  if (chatsOnLogin(root, name, o).length) return { ok: false, reason: 'in-use' }
  if (isLogin(credstore.read(null, o), P)) return { ok: false, reason: 'in-use' }

  const payload = profiles.readPayload(root, name)
  const oldMain = rtOf(payload.credentials) ? [{ name, meta: profiles.readMeta(root, name), payload }] : []
  const archived = path.basename(sealPinning(root, name, meta, P, 'to-main', o, oldMain).file)
  step(o, 'sealed')
  writeTomain(root, name, { v: 1, name, P, meta, startedAt: now })
  step(o, 'journal')
  writePinMeta(root, name, { ...meta, retired: true, retiredAt: new Date(now).toISOString(), oneLogin: true, archivedAs: archived })
  step(o, 'marked')
  if (o.afterMark) { try { await o.afterMark(name) } catch {  } }
  if (chatsOnLogin(root, name, o).length) {
    writePinMeta(root, name, meta)
    fs.rmSync(tomainFile(root, name), { force: true })
    return { ok: false, reason: 'in-use' }
  }
  makeMain(root, name, P)
  step(o, 'main-written')
  removeFolder(root, name, o)
  step(o, 'removed')
  fs.rmSync(tomainFile(root, name), { force: true })
  return { ok: true, action: 'to-main', archived }
}

async function toMain(root, name, opts) {
  const o = { ...(opts || {}) }
  return logins.withLock(root, name, o, async () => {
    try { return await toMainLocked(root, name, o) } catch (e) {
      if (o.crashAt && /simulated crash/.test(e.message)) throw e
      return { ok: false, reason: 'error', detail: e.message }
    }
  })
}

async function recover(root, opts) {
  let files = []
  try { files = fs.readdirSync(logins.pinningRoot(root)) } catch { return [] }
  const out = []
  for (const f of files.filter((x) => x.endsWith(TOMAIN_EXT))) {
    const name = f.slice(0, -TOMAIN_EXT.length)
    const r = await logins.withLock(root, name, opts || {}, async () => recoverLocked(root, name, opts || {}))
    out.push(r && r.name ? r : { name, action: 'locked' })
  }
  return out
}

function planFor(root, name, o, now) {
  const meta = logins.readMeta(root, name)
  if (meta && isObj(meta.foreign)) return null
  if (!profiles.exists(root, name)) return null
  if (meta && meta.restoredAt && !meta.retired) return null
  if (meta && meta.retired) return 'retire'
  if (mainWorks(root, name, o, now)) return 'retire'
  if (liveIsAccount(root, name, o)) return null
  const end = meta && typeof meta.expiresAt === 'number' && meta.expiresAt > 0 ? meta.expiresAt : null
  if (end !== null && end <= now) return null
  return 'to-main'
}

async function round(root, opts) {
  const o = { ...(opts || {}) }
  const max = o.max || 3
  const now = o.now || Date.now()
  const out = []
  try { for (const r of await recover(root, o)) if (r.action !== 'nothing') out.push({ name: r.name, action: 'recovered-' + r.action, ok: r.action !== 'error' }) } catch {  }
  for (const name of logins.names(root)) {
    if (out.filter((x) => x.ok).length >= max) break
    let plan = null
    try { plan = planFor(root, name, o, now) } catch (e) { out.push({ name, action: 'error', ok: false, reason: 'error', detail: e.message }); continue }
    if (!plan) continue
    if (plan === 'retire' && typeof o.ready === 'function' && !o.ready(name)) { out.push({ name, action: plan, ok: false, reason: 'no-pass' }); continue }
    const r = plan === 'retire' ? await retire(root, name, o) : await toMain(root, name, o)
    out.push({ name, ...r, action: plan })
  }
  return out
}

function archived(root, opts) {
  const o = opts || {}
  const now = o.now || Date.now()
  const all = []
  for (const f of archive.list(root, o)) {
    if (!f.content) continue
    ;(f.content.pinning || []).forEach((x, i) => {
      if (!x || !(typeof x.name === 'string' && store.validName(x.name)) || !rtOf(x.credentials)) return
      all.push({ file: f.file, index: i, takenAt: f.madeAt, name: x.name, meta: x.meta || {}, credentials: x.credentials })
    })
  }
  all.sort((a, b) => String(b.takenAt).localeCompare(String(a.takenAt)))
  const seen = []
  const mains = []
  for (const p of profiles.list(root)) {
    try { const c = profiles.readPayload(root, p.name).credentials; if (rtOf(c)) mains.push({ name: p.name, c }) } catch {  }
  }
  let live = null
  try { live = credstore.read(null, o) } catch { live = null }
  if (rtOf(live)) mains.push({ name: profiles.activeProfile(root, o), c: live })
  const isMain = (x) => mains.some((m) => m.name === x.name ? isLogin(m.c, x.credentials) : rtOf(m.c) === rtOf(x.credentials))
  const out = []
  for (const x of all) {
    if (seen.some((s) => s.name === x.name && isLogin(s.credentials, x.credentials))) continue
    seen.push(x)
    const expiresAt = endOf(x.credentials)
    const ended = !valid(x.credentials, now)
    let why = null
    if (ended) why = 'ended'
    else if (!profiles.exists(root, x.name)) why = 'no-account'
    else if (logins.readMeta(root, x.name) || logins.hasLogin(root, x.name, o)) why = 'has-pinning'
    else if (isMain(x)) why = 'is-main'
    out.push({ id: path.basename(x.file) + '#' + x.index, name: x.name, email: x.meta.email || null, takenAt: x.takenAt,
      expiresAt, ended, restorable: !why, why })
  }
  return out
}

async function restore(root, ids, opts) {
  const o = { ...(opts || {}) }
  const out = []
  for (const id of ids || []) {
    const [fileName, idx] = String(id).split('#')
    const file = path.join(archive.archiveDir(root), path.basename(fileName || ''))
    let entry = null
    try { entry = (archive.open(file, o).pinning || [])[Number(idx)] } catch (e) { out.push({ id, ok: false, reason: 'unreadable', detail: e.message }); continue }
    if (!entry || !rtOf(entry.credentials)) { out.push({ id, ok: false, reason: 'unreadable' }); continue }
    const name = entry.name
    const now = Date.now()
    const look = archived(root, o).find((x) => x.name === name && x.restorable && x.id === id)
    if (!look) {
      const any = archived(root, o).find((x) => x.id === id)
      out.push({ id, name, ok: false, reason: any ? any.why : 'not-newest' })
      continue
    }
    if (!valid(entry.credentials, now)) { out.push({ id, name, ok: false, reason: 'ended' }); continue }
    const signedInAt = entry.meta && Number.isFinite(entry.meta.signedInAt) ? entry.meta.signedInAt : null
    const r = await logins.withLock(root, name, o, async () => {
      if (logins.readMeta(root, name) || logins.hasLogin(root, name, o)) return { ok: false, reason: 'has-pinning' }
      const dir = logins.dirFor(root, name)
      fs.mkdirSync(dir, { recursive: true })
      credstore.write(dir, entry.credentials, o)
      const back = credstore.read(dir, o)
      if (JSON.stringify(back) !== JSON.stringify(entry.credentials)) { credstore.remove(dir, o); return { ok: false, reason: 'error', detail: 'not read back the same' } }
      const saved = profiles.savedWho(root, name)
      const meta = { ...(entry.meta || {}) }
      delete meta.retired; delete meta.retiredAt; delete meta.oneLogin; delete meta.archivedAs; delete meta.foreign
      meta.expiresAt = endOf(entry.credentials)
      if (!meta.email && saved.email) meta.email = saved.email
      if (!meta.accountUuid && saved.accountUuid) meta.accountUuid = saved.accountUuid
      if (signedInAt !== null) meta.signedInAt = signedInAt
      meta.restoredAt = new Date(now).toISOString()
      writePinMeta(root, name, meta)
      return { ok: true }
    })
    out.push({ id, name, ...(r || { ok: false, reason: 'locked' }) })
  }
  return out
}

module.exports = { retire, toMain, recover, round, planFor, archived, restore, mainWorks, chatsOnLogin, _test: { tomainFile } }
