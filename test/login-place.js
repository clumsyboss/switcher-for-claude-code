const fs = require('fs')
const path = require('path')
const fake = require('./fake-security')
const credstore = require('../lib/credstore')

const MAC = process.platform === 'darwin'
const fileOf = (dir) => credstore.filePath(dir)
const keyOf = (dir) => credstore.service(dir) + '\0' + credstore.account()
const isPocket = (dir) => !!dir && /[\\/]\.pockets[\\/]\d+$/.test(dir)

function raw(dir) {
  if (MAC && fake.items.has(keyOf(dir))) return fake.items.get(keyOf(dir))
  try { return fs.readFileSync(fileOf(dir), 'utf8') } catch { return '' }
}

function all(dir) {
  let file = ''
  try { file = fs.readFileSync(fileOf(dir), 'utf8') } catch { file = '' }
  return MAC && fake.items.has(keyOf(dir)) ? fake.items.get(keyOf(dir)) + '\n' + file : file
}

function read(dir) { try { return JSON.parse(raw(dir)) } catch { return null } }

const exists = (dir) => (MAC && fake.items.has(keyOf(dir))) || fs.existsSync(fileOf(dir))
const hasRt = (dir) => /refreshToken/.test(all(dir))

function write(dir, login) {
  const text = typeof login === 'string' ? login : JSON.stringify(login)
  fs.mkdirSync(path.dirname(fileOf(dir)), { recursive: true })
  if (!MAC) { fs.writeFileSync(fileOf(dir), text); return }
  fake.run(['add-generic-password', '-U', '-a', credstore.account(), '-s', credstore.service(dir), '-X', Buffer.from(text, 'utf8').toString('hex')])
  if (isPocket(dir)) fs.writeFileSync(fileOf(dir), '{}')
}

function setChangedAt(dir, ms, opts) {
  const svc = credstore.service(dir, opts)
  const acct = credstore.account(opts)
  if (MAC && fake.items.has(svc + '\0' + acct)) { fake.setChangedAt(svc, acct, ms); return }
  const t = new Date(ms)
  fs.utimesSync(credstore.filePath(dir, opts), t, t)
}

module.exports = { MAC, fileOf, raw, all, read, exists, hasRt, write, setChangedAt }
