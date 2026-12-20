'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const fsx = require('./fsx')
const store = require('./store')

const KEY = 'approvedAccountMoves'
const STATE = 'approved-moves.json'
const BACKUP_PREFIX = 'claude.json.before-approve-moves-'
const KEEP_BACKUPS = 10
const TRIES = 5

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function claudeJson(o) { return path.join((o && o.home) || os.homedir(), '.claude.json') }
function stateFile(root) { return path.join(root, STATE) }
function backupsDir(root) { return path.join(root, 'backups') }

function loginKey(id) {
  return isObj(id) && typeof id.accountUuid === 'string' && id.accountUuid && typeof id.orgUuid === 'string' && id.orgUuid
    ? 'login:' + id.accountUuid + ':' + id.orgUuid : null
}

function pairKey(from, to) {
  const a = loginKey(from)
  const b = loginKey(to)
  return a && b && a !== b ? a + '>' + b : null
}

function idOf(root, name) {
  try {
    const w = require('./profiles').savedWho(root, name)
    const id = { accountUuid: (w && w.accountUuid) || null, orgUuid: (w && w.orgUuid) || null }
    if (loginKey(id)) return id
  } catch {  }
  const j = fsx.readJsonLoose(path.join(store.configDir(root, name), '.claude.json'), null)
  const o = isObj(j) && isObj(j.oauthAccount) ? j.oauthAccount : null
  if (!o) return null
  const id = { accountUuid: o.accountUuid || null, orgUuid: o.organizationUuid || null }
  return loginKey(id) ? id : null
}

function pairsOf(ids) {
  const keys = [...new Set((ids || []).map(loginKey).filter(Boolean))]
  const out = []
  for (const a of keys) for (const b of keys) if (a !== b) out.push(a + '>' + b)
  return out
}

function approvedNow(o) {
  const j = fsx.readJsonLoose(claudeJson(o), null)
  const m = isObj(j) && isObj(j[KEY]) ? j[KEY] : {}
  return new Set(Object.keys(m).filter((k) => m[k] === true))
}

function approved(from, to, o) {
  const k = pairKey(from, to)
  return !!k && approvedNow(o).has(k)
}

function readAdded(root) {
  const j = fsx.readJsonLoose(stateFile(root), null)
  return new Set(isObj(j) && Array.isArray(j.added) ? j.added.filter((k) => typeof k === 'string') : [])
}

function writeAdded(root, added) {
  fsx.writeFileAtomic(stateFile(root), JSON.stringify({ v: 1, added: [...added].sort() }, null, 2), { mode: 0o600, forceMode: true })
}

function backup(root, file, now) {
  const dir = backupsDir(root)
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(file, path.join(dir, BACKUP_PREFIX + now))
  try { fs.chmodSync(path.join(dir, BACKUP_PREFIX + now), 0o600) } catch {  }
  const old = fs.readdirSync(dir).filter((f) => f.startsWith(BACKUP_PREFIX) && /^\d+$/.test(f.slice(BACKUP_PREFIX.length)))
    .sort((a, b) => Number(b.slice(BACKUP_PREFIX.length)) - Number(a.slice(BACKUP_PREFIX.length)))
  for (const f of old.slice(KEEP_BACKUPS)) { try { fs.rmSync(path.join(dir, f), { force: true }) } catch {  } }
}

async function sync(root, opts) {
  const o = opts || {}
  const file = claudeJson(o)
  const want = new Set(o.on ? pairsOf(o.ids) : [])
  const log = typeof o.log === 'function' ? o.log : () => {}
  let inPlaceChanged = 0
  for (let i = 0; ; i++) {
    const mine = readAdded(root)
    let got
    try { got = fsx.readJsonForWrite(file) } catch (e) { return { added: [], removed: [], written: false, reason: 'unreadable' } }
    if (!got.stamp) return { added: [], removed: [], written: false, reason: 'no-file' }
    const had = isObj(got.data[KEY]) ? got.data[KEY] : null
    const add = [...want].filter((k) => !had || !(k in had))
    const remove = [...mine].filter((k) => !want.has(k) && had && had[k] === true)
    const gone = [...mine].filter((k) => !had || had[k] !== true)
    if (!add.length && !remove.length) {
      if (gone.length) writeAdded(root, [...mine].filter((k) => !gone.includes(k)))
      return { added: [], removed: [], written: false }
    }
    const next = { ...(had || {}) }
    for (const k of add) next[k] = true
    for (const k of remove) delete next[k]
    const data = { ...got.data, [KEY]: next }
    try {
      backup(root, file, o.now ? o.now() : Date.now())
      const w = fsx.writeFileAtomic(file, JSON.stringify(data, null, 2), { expect: got.stamp, inPlace: true, copyDir: backupsDir(root) })
      if (w.inPlace) log('approved moves: ' + fsx.inPlaceLine('~/.claude.json', w.copy, o.home))
    } catch (e) {
      if (e && e.code === 'ECONCURRENTWRITE' && i < TRIES - 1 && !(e.inPlace && inPlaceChanged++ >= 1)) { await sleep(50 + 100 * i); continue }
      log('approved moves: not written: ' + fsx.tildeIn(e && e.message, o.home))
      return { added: [], removed: [], written: false, reason: 'busy' }
    }
    const left = new Set([...mine].filter((k) => !remove.includes(k) && !gone.includes(k)))
    for (const k of add) left.add(k)
    writeAdded(root, left)
    return { added: add, removed: remove, written: true }
  }
}

module.exports = { sync, approved, approvedNow, pairsOf, pairKey, loginKey, idOf, claudeJson, BACKUP_PREFIX, KEEP_BACKUPS }
