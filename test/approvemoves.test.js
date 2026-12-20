require('./fake-security')

const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-approve-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
if (os.homedir() !== HOME) { console.log('the fake home is not in use: stopping'); process.exit(1) }
const ROOT = path.join(HOME, '.claude-switcher')
const O = { home: HOME }

const store = require('../lib/store.js')
const am = require('../lib/approvemoves.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const CJ = path.join(HOME, '.claude.json')
const read = () => JSON.parse(fs.readFileSync(CJ, 'utf8'))
const A = { accountUuid: 'ua', orgUuid: 'oa' }
const B = { accountUuid: 'ub', orgUuid: 'ob' }
const C = { accountUuid: 'ua', orgUuid: 'oc' }
const backups = () => { try { return fs.readdirSync(path.join(ROOT, 'backups')).filter((f) => f.startsWith(am.BACKUP_PREFIX)) } catch { return [] } }

;(async () => {
  console.log('\n-- keys --')
  check('a pair key is Claude Code\'s', am.pairKey(A, B) === 'login:ua:oa>login:ub:ob')
  check('no key without both ids', am.pairKey({ accountUuid: 'ua' }, B) === null && am.pairKey(A, A) === null)
  check('all pairs, both directions', JSON.stringify(am.pairsOf([A, B, C]).sort()) === JSON.stringify([
    'login:ua:oa>login:ua:oc', 'login:ua:oa>login:ub:ob', 'login:ua:oc>login:ua:oa', 'login:ua:oc>login:ub:ob',
    'login:ub:ob>login:ua:oa', 'login:ub:ob>login:ua:oc'].sort()))

  console.log('\n-- ids of saved accounts --')
  fs.mkdirSync(store.configDir(ROOT, 'one'), { recursive: true })
  fs.writeFileSync(path.join(store.configDir(ROOT, 'one'), '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'ua', organizationUuid: 'oa' } }))
  check('a saved account\'s ids come from its own .claude.json', JSON.stringify(am.idOf(ROOT, 'one')) === JSON.stringify(A))
  check('none for an account not saved', am.idOf(ROOT, 'nobody') === null)

  console.log('\n-- no .claude.json --')
  let r = await am.sync(ROOT, { ...O, on: true, ids: [A, B] })
  check('nothing written when Claude Code never ran', !r.written && r.reason === 'no-file' && !fs.existsSync(CJ))

  console.log('\n-- on --')
  const base = { userID: 'x', projects: { 'C:/w': { allowedTools: ['a'] } }, oauthAccount: { accountUuid: 'ua' },
    approvedAccountMoves: { 'login:ux:ox>login:ua:oa': true } }
  fs.writeFileSync(CJ, JSON.stringify(base, null, 2))
  check('not approved before', !am.approved(A, B, O) && !am.approved(B, A, O))
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B, A, { accountUuid: 'nouuid' }], now: () => 1000 })
  let j = read()
  check('both directions added', r.written && r.added.length === 2 && j.approvedAccountMoves['login:ua:oa>login:ub:ob'] === true &&
    j.approvedAccountMoves['login:ub:ob>login:ua:oa'] === true && am.approved(A, B, O) && am.approved(B, A, O), JSON.stringify(r))
  check('everything else in the file is kept', j.userID === 'x' && j.projects['C:/w'].allowedTools[0] === 'a' &&
    j.oauthAccount.accountUuid === 'ua' && j.approvedAccountMoves['login:ux:ox>login:ua:oa'] === true)
  check('a copy was made before the write', backups().includes(am.BACKUP_PREFIX + '1000') &&
    JSON.stringify(JSON.parse(fs.readFileSync(path.join(ROOT, 'backups', am.BACKUP_PREFIX + '1000'), 'utf8'))) === JSON.stringify(base))
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B], now: () => 1001 })
  check('nothing to do: no write, no copy', !r.written && !backups().includes(am.BACKUP_PREFIX + '1001'))

  console.log('\n-- an account added, then removed --')
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B, C], now: () => 1002 })
  check('the new account\'s pairs are added (4 more)', r.written && r.added.length === 4 && am.approved(C, B, O) && am.approved(A, C, O))
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B], now: () => 1003 })
  check('its pairs go when it is removed', r.written && r.removed.length === 4 && !am.approved(C, B, O) && am.approved(A, B, O))

  console.log('\n-- pairs the person approved stay --')
  j = read(); j.approvedAccountMoves['login:ub:ob>login:ua:oc'] = true; fs.writeFileSync(CJ, JSON.stringify(j, null, 2))
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B, C], now: () => 1004 })
  check('one already there is not ours', r.added.length === 3 && !r.added.includes('login:ub:ob>login:ua:oc'))
  r = await am.sync(ROOT, { ...O, on: false, ids: [A, B, C], now: () => 1005 })
  j = read()
  check('turned off: only the pairs it added go', r.written && r.removed.length === 5 &&
    j.approvedAccountMoves['login:ub:ob>login:ua:oc'] === true && j.approvedAccountMoves['login:ux:ox>login:ua:oa'] === true &&
    Object.keys(j.approvedAccountMoves).length === 2, JSON.stringify(j.approvedAccountMoves))
  r = await am.sync(ROOT, { ...O, on: false, ids: [A, B, C], now: () => 1006 })
  check('off again: nothing to do', !r.written)

  console.log('\n-- a pair taken away in Claude Code, or set to false --')
  await am.sync(ROOT, { ...O, on: true, ids: [A, B], now: () => 1007 })
  j = read(); j.approvedAccountMoves['login:ua:oa>login:ub:ob'] = false; fs.writeFileSync(CJ, JSON.stringify(j, null, 2))
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B], now: () => 1008 })
  check('a pair set to false is left as the person set it', !r.written && read().approvedAccountMoves['login:ua:oa>login:ub:ob'] === false)
  r = await am.sync(ROOT, { ...O, on: false, ids: [A, B], now: () => 1009 })
  check('and is not taken away when turned off', read().approvedAccountMoves['login:ua:oa>login:ub:ob'] === false &&
    !('login:ub:ob>login:ua:oa' in read().approvedAccountMoves))

  console.log('\n-- copies --')
  for (let i = 0; i < 14; i++) await am.sync(ROOT, { ...O, on: i % 2 === 0, ids: [A, B], now: () => 2000 + i })
  const b = backups().map((f) => Number(f.slice(am.BACKUP_PREFIX.length))).sort((x, y) => x - y)
  check('only the last 10 copies are kept', b.length === 10 && b[0] === 2004 && b[9] === 2013, b.join(','))

  console.log('\n-- a write by Claude Code in between --')
  fs.writeFileSync(CJ, JSON.stringify({ userID: 'y', approvedAccountMoves: {} }, null, 2))
  const fsx = require('../lib/fsx.js')
  const realWrite = fsx.writeFileAtomic
  let raced = 0
  fsx.writeFileAtomic = function (file, data, opts) {
    if (file === CJ && raced < 2) { raced++; fs.writeFileSync(CJ, JSON.stringify({ userID: 'y', numStartups: raced, approvedAccountMoves: {} }, null, 2)) }
    return realWrite.apply(this, arguments)
  }
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B], now: () => 3000 })
  fsx.writeFileAtomic = realWrite
  j = read()
  check('read again and written over the newest file, keeping its change', r.written && raced === 2 && j.numStartups === 2 &&
    am.approved(A, B, O), JSON.stringify(j))

  console.log('\n-- an unreadable .claude.json --')
  fs.writeFileSync(CJ, '{ not json')
  r = await am.sync(ROOT, { ...O, on: true, ids: [A, B], now: () => 4000 })
  check('left alone', !r.written && r.reason === 'unreadable' && fs.readFileSync(CJ, 'utf8') === '{ not json')

  console.log('\n-- accounts saved the normal way (Save current login): no folder of their own (RS1-1) --')
  {
    const profiles = require('../lib/profiles.js')
    const credstore = require('../lib/credstore.js')
    const t = Date.now()
    const save = (name, uuid, org) => {
      credstore.write(null, { claudeAiOauth: { accessToken: 'FAKE-a-' + name, refreshToken: 'FAKE-r-' + name, expiresAt: t + 3600000 } })
      fs.writeFileSync(CJ, JSON.stringify({ userID: 'x', oauthAccount: { accountUuid: uuid, emailAddress: name + '@example.test', organizationUuid: org } }))
      profiles.capture(ROOT, name)
    }
    save('Personal', 'uuid-p', 'org-p')
    save('Team', 'uuid-p', 'org-t')
    save('Other', 'uuid-o', 'org-o')
    check('no account folder was made for them', !['Personal', 'Team', 'Other'].some((n) => fs.existsSync(path.join(store.configDir(ROOT, n), '.claude.json'))))
    check('their ids come from what was saved', JSON.stringify(am.idOf(ROOT, 'Personal')) === JSON.stringify({ accountUuid: 'uuid-p', orgUuid: 'org-p' }) &&
      JSON.stringify(am.idOf(ROOT, 'Team')) === JSON.stringify({ accountUuid: 'uuid-p', orgUuid: 'org-t' }), JSON.stringify(am.idOf(ROOT, 'Personal')))
    const m = profiles.readMeta(ROOT, 'Other'); delete m.orgUuid; profiles.writeMeta(ROOT, 'Other', m)
    check('(the sidecar has no organization now)', !('orgUuid' in profiles.readMeta(ROOT, 'Other')))
    check('an older sidecar gets the organization from the saved login', JSON.stringify(am.idOf(ROOT, 'Other')) === JSON.stringify({ accountUuid: 'uuid-o', orgUuid: 'org-o' }))
    r = await am.sync(ROOT, { ...O, on: true, ids: ['Personal', 'Team', 'Other'].map((n) => am.idOf(ROOT, n)), now: () => 5000 })
    check('with the setting on, all six pairs are added', r.written && r.added.length === 6 && read().approvedAccountMoves['login:uuid-p:org-p>login:uuid-p:org-t'] === true, JSON.stringify(r))
  }

  fs.rmSync(HOME, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.log('FAIL ' + (e && e.stack)); process.exit(1) })
