const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const dpapi = require('./dpapi')
const fsx = require('./fsx')
const secrets = require('./secrets')
const store = require('./store')

const N = 1 << 15
const R = 8
const P = 1
const MAXMEM = 64 * 1024 * 1024
const SEALED = '.sealed'

function archiveDir(root) { return path.join(root, 'archive') }

function passwordFile(file, opts) {
  const base = file.slice(0, -SEALED.length)
  return base + (keeperKind(opts) === 'dpapi' ? '.password.dpapi' : '.password.key')
}

function keeperKind(opts) {
  if (opts && opts.keeper) return opts.keeper.kind || 'key'
  return ((opts && opts.platform) || process.platform) === 'win32' ? 'dpapi' : 'key'
}

function keeper(opts) {
  if (opts && opts.keeper) return opts.keeper
  return keeperKind(opts) === 'dpapi' ? { protect: dpapi.protect, unprotect: dpapi.unprotect } : { protect: secrets.protect, unprotect: secrets.unprotect }
}

function keyOf(password, s) {
  return crypto.scryptSync(password, Buffer.from(s.salt, 'base64'), 32, { N: s.N, r: s.r, p: s.p, maxmem: MAXMEM })
}

function open(file, opts) {
  const s = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!s || s.v !== 1 || s.kdf !== 'scrypt') throw new Error('not a sealed archive: ' + path.basename(file))
  let pwFile = passwordFile(file, opts)
  if (!fs.existsSync(pwFile)) {
    const other = file.slice(0, -SEALED.length) + (pwFile.endsWith('.dpapi') ? '.password.key' : '.password.dpapi')
    if (fs.existsSync(other)) pwFile = other
  }
  const k = pwFile.endsWith('.dpapi') && !(opts && opts.keeper) ? { unprotect: dpapi.unprotect } : keeper(opts)
  const password = k.unprotect(fs.readFileSync(pwFile)).toString('utf8')
  const d = crypto.createDecipheriv('aes-256-gcm', keyOf(password, s), Buffer.from(s.iv, 'base64'))
  d.setAuthTag(Buffer.from(s.tag, 'base64'))
  return JSON.parse(Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8'))
}

function seal(root, content, opts) {
  const o = opts || {}
  const madeAt = new Date(o.now || Date.now()).toISOString()
  const out = { v: 1, madeAt, why: content.why || null, main: content.main || [], pinning: content.pinning || [] }
  const text = JSON.stringify(out)
  const password = crypto.randomBytes(24).toString('base64url')
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const s = { v: 1, kdf: 'scrypt', N: o.N || N, r: R, p: P, salt: salt.toString('base64'), iv: iv.toString('base64') }
  const c = crypto.createCipheriv('aes-256-gcm', keyOf(password, s), iv)
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()])
  s.tag = c.getAuthTag().toString('base64')
  s.data = data.toString('base64')

  const dir = archiveDir(root)
  if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); try { store.lockdown(dir) } catch {  } }
  const stamp = madeAt.replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex')
  const file = path.join(dir, 'logins-' + stamp + SEALED)
  const pwFile = passwordFile(file, o)
  try {
    fsx.writeFileAtomic(pwFile, keeper(o).protect(Buffer.from(password, 'utf8')), { mode: 0o600, forceMode: true, fsync: true })
    fsx.writeFileAtomic(file, JSON.stringify(s), { mode: 0o600, forceMode: true, fsync: true })
    if (o.corruptForTest) o.corruptForTest(file, pwFile)
    const back = open(file, o)
    if (JSON.stringify(back) !== text) throw new Error('the sealed copy read back differently')
  } catch (e) {
    fs.rmSync(file, { force: true })
    fs.rmSync(pwFile, { force: true })
    throw new Error('The archive could not be written and read back: ' + e.message)
  }
  return { file, madeAt }
}

function list(root, opts) {
  let files = []
  try { files = fs.readdirSync(archiveDir(root)) } catch { return [] }
  const out = []
  for (const f of files.filter((x) => x.endsWith(SEALED)).sort()) {
    const file = path.join(archiveDir(root), f)
    try {
      const content = open(file, opts)
      out.push({ file, madeAt: content.madeAt || null, content })
    } catch (e) { out.push({ file, error: e.message }) }
  }
  return out
}

module.exports = { seal, open, list, archiveDir, passwordFile }
