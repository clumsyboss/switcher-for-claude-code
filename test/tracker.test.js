require('./fake-security')

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-tracker-'))
process.env.USERPROFILE = HOME
process.env.HOME = HOME
const ROOT = path.join(HOME, '.claude-switcher')

const profiles = require('../lib/profiles.js')
const tracker = require('../lib/tracker.js')
const locks = require('../lib/locks.js')
const oauth = require('../lib/oauth.js')
const usage = require('../lib/usage.js')
const store = require('../lib/store.js')
const credstore = require('../lib/credstore.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const calls = { refresh: [], fetch: [] }
let refreshReply = null
let fetchReply = null
let refreshDelayMs = 0
tracker._test.transport.refresh = async (rt) => {
  calls.refresh.push(rt)
  if (refreshDelayMs) await new Promise((r) => setTimeout(r, refreshDelayMs))
  return typeof refreshReply === 'function' ? refreshReply(rt) : refreshReply
}
tracker._test.transport.fetchUsage = async (token) => { calls.fetch.push(token); return fetchReply }
const reset = () => { calls.refresh.length = 0; calls.fetch.length = 0 }
const tokenOk = (n, extra) => ({ status: 200, body: JSON.stringify({ access_token: 'AT-' + n, refresh_token: 'RT-' + n, expires_in: 28800, scope: oauth.SCOPES.join(' '), ...(extra || {}) }) })

const H = 3600e3
const secondLater = () => { profiles.liveCredentials(undefined, true) }
function signIn(email, uuid, tag, expiresInMs) {
  fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true })
  credstore.write(null, {
    claudeAiOauth: { accessToken: 'AT-' + tag, refreshToken: 'RT-' + tag, expiresAt: Date.now() + expiresInMs,
      scopes: oauth.SCOPES, subscriptionType: 'max', rateLimitTier: 'tier' },
  })
  const cfgPath = path.join(HOME, '.claude.json')
  const prev = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {}
  fs.writeFileSync(cfgPath, JSON.stringify({ ...prev, oauthAccount: { emailAddress: email, accountUuid: uuid, organizationName: 'Acme' } }))
  secondLater()
}
const saved = (name) => profiles.readPayload(ROOT, name).credentials.claudeAiOauth
const autoT = require('../lib/autocontinue')
const meta = (name) => profiles.readMeta(ROOT, name)

async function main() {
  store.ensureRoot(ROOT)
  signIn('a@example.com', 'uuid-a', 'A', 0.5 * H)
  profiles.capture(ROOT, 'alpha')
  signIn('b@example.com', 'uuid-b', 'B', -1 * H)
  profiles.capture(ROOT, 'beta')
  signIn('c@example.com', 'uuid-c', 'C', 6 * H)
  profiles.capture(ROOT, 'gamma')
  profiles.apply(ROOT, 'beta')

  console.log('\n-- the request is exactly what Claude Code sends --')
  const b = oauth.body('RT-X')
  check('grant_type refresh_token', b.grant_type === 'refresh_token')
  check('Claude Code client id', b.client_id === '9d1c250a-e61b-44d9-88ed-5944d1962f5e')
  check('Claude Code default scopes', b.scope === 'user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins')
  check('to Claude Code token endpoint', oauth.TOKEN_HOST === 'platform.claude.com' && oauth.TOKEN_PATH === '/v1/oauth/token')

  console.log('\n-- renewing a saved account that is about to expire --')
  const capturedBefore = meta('alpha').capturedAt
  refreshReply = tokenOk('A2')
  reset()
  const renewFrom = Date.now()
  let r = await tracker.renew(ROOT, 'alpha')
  const renewTo = Date.now()
  check('renewed', r.renewed === true, JSON.stringify(r))
  check('with its own refresh token, once', calls.refresh.length === 1 && calls.refresh[0] === 'RT-A', calls.refresh.join(','))
  check('new access token stored', saved('alpha').accessToken === 'AT-A2')
  check('new refresh token stored', saved('alpha').refreshToken === 'RT-A2')
  const exp = saved('alpha').expiresAt
  check('expires 8 h from now', exp >= renewFrom + 8 * H && exp <= renewTo + 8 * H, exp - renewFrom - 8 * H)
  check('plan details kept', saved('alpha').subscriptionType === 'max' && saved('alpha').rateLimitTier === 'tier')
  check('"saved at" untouched, so a newer sign-in is never mistaken for older', meta('alpha').capturedAt === capturedBefore)
  check('renewal time recorded', !!meta('alpha').renewedAt)

  console.log('\n-- only when due --')
  reset()
  r = await tracker.renew(ROOT, 'alpha')
  check('a token with 8 h left is left alone', r.skipped === 'fresh' && calls.refresh.length === 0)
  r = await tracker.renew(ROOT, 'gamma')
  check('so is one with 6 h left', r.skipped === 'fresh' && calls.refresh.length === 0)

  console.log('\n-- RULE 1: never the live login --')
  reset()
  r = await tracker.renew(ROOT, 'beta', { force: true })
  check('the live account is not renewed, even expired and forced', r.skipped === 'live' && calls.refresh.length === 0, JSON.stringify(r))
  const betaMeta = meta('beta'); profiles.writeMeta(ROOT, 'beta', { ...betaMeta, email: 'renamed@example.com' })
  r = await tracker.renew(ROOT, 'beta', { force: true })
  check('caught by account id when the email differs', r.skipped === 'live' && calls.refresh.length === 0)
  profiles.writeMeta(ROOT, 'beta', betaMeta)
  const cfgPath = path.join(HOME, '.claude.json')
  const cfgGood = fs.readFileSync(cfgPath, 'utf8')
  fs.writeFileSync(cfgPath, '{"projects":{}}')
  r = await tracker.renew(ROOT, 'alpha', { force: true })
  check('unknown live identity means no renewals at all', r.skipped === 'live' && calls.refresh.length === 0, JSON.stringify(r))
  fs.writeFileSync(cfgPath, cfgGood)
  const liveCreds = credstore.read(null)
  const alphaPayload = profiles.readPayload(ROOT, 'alpha')
  profiles.updateCredentials(ROOT, 'alpha', { ...alphaPayload.credentials,
    claudeAiOauth: { ...alphaPayload.credentials.claudeAiOauth, refreshToken: liveCreds.claudeAiOauth.refreshToken } })
  r = await tracker.renew(ROOT, 'alpha', { force: true })
  check('a saved copy of the live token is never renewed', r.skipped === 'live' && calls.refresh.length === 0)
  profiles.updateCredentials(ROOT, 'alpha', alphaPayload.credentials)

  console.log('\n-- RULE 2: one at a time, across windows --')
  reset()
  refreshDelayMs = 150
  refreshReply = tokenOk('A3')
  const [r1, r2] = await Promise.all([
    tracker.renew(ROOT, 'alpha', { force: true }),
    new Promise((res) => setTimeout(() => res(tracker.renew(ROOT, 'alpha', { force: true })), 20)),
  ])
  refreshDelayMs = 0
  check('two windows renewing at once: one request', calls.refresh.length === 1, String(calls.refresh.length))
  check('the other stands aside', [r1, r2].some((x) => x.skipped === 'busy') && [r1, r2].some((x) => x.renewed))
  const release = locks.tryAcquire(ROOT, tracker.accountLock('alpha'))
  reset()
  r = await tracker.renew(ROOT, 'alpha', { force: true })
  check('a switch holding the lock blocks renewal', r.skipped === 'busy' && calls.refresh.length === 0)
  let waited = false
  const pending = locks.acquire(ROOT, tracker.accountLock('alpha'), { waitMs: 2000, pollMs: 20 }).then((rel) => { waited = true; return rel })
  await new Promise((res) => setTimeout(res, 100))
  check('and a switch waits for a renewal in progress', waited === false)
  release()
  const rel2 = await pending
  check('then proceeds as soon as it finishes', waited && typeof rel2 === 'function')
  rel2()
  const held = locks.tryAcquire(ROOT, 'x')
  check('waiting gives up after its timeout', (await locks.acquire(ROOT, 'x', { waitMs: 60, pollMs: 20 })) === null)
  held()
  const lockFile = locks.lockPath(ROOT, 'crashed')
  fs.mkdirSync(path.dirname(lockFile), { recursive: true })
  fs.writeFileSync(lockFile, 'dead-window')
  const old = new Date(Date.now() - 10 * 60e3)
  fs.utimesSync(lockFile, old, old)
  const takeover = locks.tryAcquire(ROOT, 'crashed')
  check('a lock left by a crashed window is taken over', typeof takeover === 'function')
  fs.writeFileSync(lockFile, 'someone-else')
  takeover()
  check('and a late release never removes someone else\'s lock', fs.readFileSync(lockFile, 'utf8') === 'someone-else')
  fs.rmSync(lockFile)

  const COUNTER = path.join(ROOT, 'counter')
  fs.writeFileSync(COUNTER, '0')
  const ROUNDS = 60
  const kids = [0, 1, 2, 3].map(() => require('child_process').spawn(process.execPath, ['-e',
    'const fs = require("fs"); const locks = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'locks.js')) + ');' +
    'const fsx = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'fsx.js')) + '); let done = 0, missed = 0;' +
    'for (let i = 0; i < ' + ROUNDS + '; i++) {' +
    '  const release = locks.acquireSync(' + JSON.stringify(ROOT) + ', "busy", { staleMs: 10000, waitMs: 6000 });' +
    '  if (!release) { missed++; continue }' +
    '  const n = Number(fs.readFileSync(' + JSON.stringify(COUNTER) + ', "utf8")); fsx.sleepSync(Math.random() * 2);' +
    '  fs.writeFileSync(' + JSON.stringify(COUNTER) + ', String(n + 1)); done++; release() }' +
    'console.log(JSON.stringify({ done, missed }))'], { stdio: ['ignore', 'pipe', 'pipe'] }))
  let kidOut = ''
  let kidErr = ''
  kids.forEach((k) => { k.stdout.on('data', (d) => (kidOut += d)); k.stderr.on('data', (d) => (kidErr += d)) })
  await Promise.all(kids.map((k) => new Promise((r) => k.on('exit', r))))
  const tallies = kidOut.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const doneAll = tallies.reduce((a, t) => a + t.done, 0)
  check('four windows taking one lock at once: never two holders', tallies.length === 4 && !kidErr &&
    Number(fs.readFileSync(COUNTER, 'utf8')) === doneAll, fs.readFileSync(COUNTER, 'utf8') + ' of ' + doneAll + ' ' + kidErr.slice(0, 200))
  check('and nobody is left waiting for a lock that was released', tallies.every((t) => t.missed === 0), JSON.stringify(tallies))

  console.log('\n-- RULE 3: the new token is kept --')
  reset()
  refreshReply = { status: 200, body: JSON.stringify({ access_token: 'AT-A4', expires_in: 28800 }) }
  const rtBefore = saved('alpha').refreshToken
  await tracker.renew(ROOT, 'alpha', { force: true })
  check('no new refresh token in the reply: the old one is kept', saved('alpha').refreshToken === rtBefore && saved('alpha').accessToken === 'AT-A4')
  reset()
  refreshReply = { status: 200, body: '{"expires_in":28800}' }
  r = await tracker.renew(ROOT, 'alpha', { force: true })
  check('a reply with no token changes nothing', r.failed === 'transient' && saved('alpha').accessToken === 'AT-A4')

  console.log('\n-- RULE 4: a rejected token stops --')
  for (const [what, reply] of [['server error', { status: 500, body: '' }], ['network down', { status: 0, body: '', error: 'ECONNRESET' }], ['rate limit', { status: 429, body: '' }]]) {
    reset(); refreshReply = reply
    r = await tracker.renew(ROOT, 'alpha', { force: true })
    check(what + ' is transient: token kept, not marked', r.failed === 'transient' && saved('alpha').accessToken === 'AT-A4' && !meta('alpha').needsLogin)
  }
  reset()
  refreshReply = { status: 400, body: JSON.stringify({ error: 'invalid_grant', error_description: 'Refresh token expired' }) }
  r = await tracker.renew(ROOT, 'alpha', { force: true })
  check('invalid_grant marks "sign in again"', r.failed === 'rejected' && meta('alpha').needsLogin === true, JSON.stringify(r))
  check('with the reason', /invalid_grant/.test(meta('alpha').needsLoginReason))
  reset()
  r = await tracker.renew(ROOT, 'alpha', { force: true })
  check('and is never retried', r.skipped === 'needs-login' && calls.refresh.length === 0)
  check('a 401 counts as rejected too', oauth.interpret({ status: 401, body: '{}' }, {}).rejected === true)
  const liveBackup = credstore.read(null)
  const cfgBackup = fs.readFileSync(cfgPath)
  signIn('a@example.com', 'uuid-a', 'A9', 8 * H)
  profiles.capture(ROOT, 'alpha')
  check('signing in again clears the mark', !meta('alpha').needsLogin)
  credstore.write(null, liveBackup)
  secondLater()
  fs.writeFileSync(cfgPath, cfgBackup)

  console.log('\n-- RULE 5: polling usage --')
  const fresh = (pct, resetInH) => ({ ok: true, utilization: { limits: [
    { kind: 'session', percent: pct, resets_at: new Date(Date.now() + resetInH * H).toISOString() },
    { kind: 'weekly_all', percent: pct * 2, resets_at: new Date(Date.now() + 100 * H).toISOString() },
  ] } })
  reset(); fetchReply = fresh(7, 2)
  r = await tracker.poll(ROOT, 'alpha')
  check('reads a saved account with its own token', r.polled && calls.fetch[0] === 'AT-A9', JSON.stringify(r) + ' ' + calls.fetch.join(','))
  check('stored under its account id', usage.readCacheForKey(ROOT, 'uuid-a').session.percent === 7)
  reset()
  r = await tracker.poll(ROOT, 'alpha')
  check('not again at once', r.skipped === 'fresh' && calls.fetch.length === 0)
  r = await tracker.poll(ROOT, 'alpha', { now: Date.now() + 3 * 60e3 })
  check('nor 3 minutes later', r.skipped === 'fresh' && calls.fetch.length === 0, JSON.stringify(r))
  r = await tracker.poll(ROOT, 'alpha', { now: Date.now() + 2 * 60e3, everyMs: tracker.POLL_BUSY_MS })
  check('an account a pinned chat runs on is read again after 2 minutes', r.polled === true && calls.fetch.length === 1, JSON.stringify(r))
  r = await tracker.poll(ROOT, 'alpha', { now: Date.now() + 4.6 * 60e3 })
  check('every account once its 5 minutes are nearly up (a round reads one account after another)', r.polled === true && calls.fetch.length === 2, JSON.stringify(r))
  {
    const seen = []
    const was = tracker._test.transport.fetchUsage
    tracker._test.transport.fetchUsage = async (t) => { seen.push(t); return fresh(7, 2) }
    usage.writeCacheForKey(ROOT, 'uuid-a', fresh(7, 2).utilization, Date.now() - 3 * 60e3)
    usage.writeCacheForKey(ROOT, 'uuid-c', fresh(7, 2).utilization, Date.now() - 2 * 60e3)
    await tracker.tick(ROOT, { busy: new Set(['alpha']) })
    tracker._test.transport.fetchUsage = was
    check('a round reads a busy account 3 minutes on, and leaves an idle one read 2 minutes ago', seen.includes('AT-A9') && !seen.some((t) => /^AT-C/.test(t)), seen.join(','))
    usage.writeCacheForKey(ROOT, 'uuid-c', fresh(7, 2).utilization, 1)
  }
  reset()
  r = await tracker.poll(ROOT, 'beta', { force: true })
  check('the live account is never polled', r.skipped === 'live' && calls.fetch.length === 0)
  const g = profiles.readPayload(ROOT, 'gamma')
  profiles.updateCredentials(ROOT, 'gamma', { ...g.credentials, claudeAiOauth: { ...g.credentials.claudeAiOauth, expiresAt: Date.now() - 1000 } })
  r = await tracker.poll(ROOT, 'gamma')
  check('an expired token is not used', r.skipped === 'token-expired' && calls.fetch.length === 0)
  profiles.updateCredentials(ROOT, 'gamma', g.credentials)
  reset(); fetchReply = { ok: false, rateLimited: true, retryAfterMs: 60e3 }
  r = await tracker.poll(ROOT, 'gamma')
  check('an account whose token could not be used is not tried again at once', r.skipped === 'fresh' && calls.fetch.length === 0, JSON.stringify(r))
  r = await tracker.poll(ROOT, 'gamma', { now: Date.now() + 5 * 60e3 })
  check('a 429 pauses that account', r.failed === 'rate-limited' && usage.pausedUntil(ROOT, 'uuid-c') > Date.now())
  reset()
  r = await tracker.poll(ROOT, 'gamma', { force: true })
  check('nothing is sent while paused, even forced', r.skipped === 'paused' && calls.fetch.length === 0)
  r = await tracker.poll(ROOT, 'gamma', { now: Date.now() + 5 * 60e3 })
  check('and it resumes once the pause is over', r.polled === true || r.failed === 'rate-limited', JSON.stringify(r))

  console.log('\n-- one reading after a time, by whichever window comes first (poll after, for "has room again") --')
  {
    profiles.writeMeta(ROOT, 'alpha', { ...profiles.readMeta(ROOT, 'alpha'), needsLogin: false })
    usage.pauseUntil(ROOT, 'uuid-a', 0)
    const resetAt = Date.now() - 10e3
    usage.writeCacheForKey(ROOT, 'uuid-a', fresh(100, -1).utilization, resetAt - 50e3)
    reset(); fetchReply = fresh(3, 5)
    r = await tracker.poll(ROOT, 'alpha', { after: resetAt })
    check('a reading older than the time asked is read now, though not due on its interval', r.polled === true && calls.fetch.length === 1, JSON.stringify(r))
    r = await tracker.poll(ROOT, 'alpha', { after: resetAt })
    check('a second window asking the same finds it in the shared cache, with no request', r.skipped === 'fresh' && calls.fetch.length === 1, JSON.stringify(r))
    check('and the reading saved is the one after the time', usage.readRawCacheForKey(ROOT, 'uuid-a').fetchedAtMs >= resetAt && usage.readCacheForKey(ROOT, 'uuid-a').session.percent === 3)
    usage.writeCacheForKey(ROOT, 'uuid-a', fresh(100, -1).utilization, resetAt - 50e3)
    usage.pauseUntil(ROOT, 'uuid-a', Date.now() + 60e3)
    reset()
    r = await tracker.poll(ROOT, 'alpha', { after: resetAt })
    check('nothing is sent during a "too many requests" pause', r.skipped === 'paused' && calls.fetch.length === 0, JSON.stringify(r))
    usage.pauseUntil(ROOT, 'uuid-a', 0)
    const release = locks.tryAcquire(ROOT, 'usage-uuid-a', 60e3)
    r = await tracker.poll(ROOT, 'alpha', { after: resetAt })
    release()
    check('while another window reads it, this one waits (busy), with no request', r.skipped === 'busy' && calls.fetch.length === 0, JSON.stringify(r))
    r = await tracker.poll(ROOT, 'beta', { after: resetAt })
    check('the live account is never read this way', r.skipped === 'live' || r.skipped === 'fresh', JSON.stringify(r))
    check('no request for the live account', calls.fetch.length === 0)
  }

  console.log('\n-- readings spread over the interval, by account --')
  {
    const E = tracker.POLL_EVERY_MS
    const offs = [0, 1, 2, 3, 4].map((i) => tracker.slotOffset({ i, n: 5 }, E))
    check('five accounts get five times a minute apart in the 5 minutes', offs.join(',') === [30e3, 90e3, 150e3, 210e3, 270e3].join(','), offs.join(','))
    const base = 1000 * E
    check('an account is due at its own time in the interval, not before',
      tracker.readingDue(base - E + 30e3, base + 29e3, E, { i: 0, n: 5 }) === false && tracker.readingDue(base - E + 30e3, base + 30e3, E, { i: 0, n: 5 }) === 'due')
    check('another account at its own, later time', tracker.readingDue(base - E + 90e3, base + 30e3, E, { i: 1, n: 5 }) === false &&
      tracker.readingDue(base - E + 90e3, base + 90e3, E, { i: 1, n: 5 }) === 'due')
    check('a reading under half an interval old waits for the next time (a manual Update just before)',
      tracker.readingDue(base + 10e3, base + 30e3, E, { i: 0, n: 5 }) === false && tracker.readingDue(base + 10e3, base + E + 30e3, E, { i: 0, n: 5 }) === 'due')
    check('one an interval and a half old is overdue at once', tracker.readingDue(base - 1.5 * E, base, E, { i: 4, n: 5 }) === 'overdue')
    check('without a time of its own, as before: once nearly an interval old', tracker.readingDue(base, base + E - 31e3, E) === false && tracker.readingDue(base, base + E - 30e3, E) === 'due')
    const clear = (k) => { for (const f of [usage.cachePathForKey(ROOT, k), path.join(ROOT, 'usage', k + '.tried'), path.join(ROOT, 'usage', k + '.pause')]) fs.rmSync(f, { force: true }) }
    clear('uuid-a'); clear('uuid-c')
    profiles.writeMeta(ROOT, 'alpha', { ...profiles.readMeta(ROOT, 'alpha'), needsLogin: false })
    const seen = []
    const was = tracker._test.transport.fetchUsage
    tracker._test.transport.fetchUsage = async (t) => { seen.push(t); return fresh(7, 2) }
    await tracker.pollDue(ROOT, {})
    const firstLook = seen.length
    await tracker.pollDue(ROOT, {})
    tracker._test.transport.fetchUsage = was
    check('accounts with no reading yet are read one per look, not all at once', firstLook === 1 && seen.length === 2, seen.join(','))
    tracker._test.transport.fetchUsage = async (t) => { seen.push(t); return { ok: false, reason: 'server returned HTTP 500' } }
    const before = seen.length
    clear('uuid-a'); clear('uuid-c')
    await tracker.pollDue(ROOT, {})
    await tracker.pollDue(ROOT, {})
    await tracker.pollDue(ROOT, {})
    tracker._test.transport.fetchUsage = was
    check('a failing reading is tried once, not at every look', seen.length - before === 2, String(seen.length - before))
    clear('uuid-a'); clear('uuid-c')
    usage.writeCacheForKey(ROOT, 'uuid-a', fresh(7, 2).utilization, Date.now())
  }
  {
    const resets = new Date(Date.now() + 2 * H).toISOString()
    const lim = (s) => ({ limits: [{ kind: 'session', percent: s, resets_at: resets }, { kind: 'weekly_all', percent: 10, resets_at: new Date(Date.now() + 100 * H).toISOString() }] })
    usage.writeCacheForKey(ROOT, 'uuid-pace', lim(60), Date.now() - 2 * 60e3)
    usage.writeCacheForKey(ROOT, 'uuid-pace', lim(61), Date.now() - 2 * 60e3 + 5000)
    usage.writeCacheForKey(ROOT, 'uuid-pace', lim(80), Date.now())
    const p = usage.readCacheForKey(ROOT, 'uuid-pace').pace
    check('the pace is told from the reading two minutes before (about 10% a minute)', Math.round(p.session) === 10 && p.weekly === 0, JSON.stringify(p))
    usage.writeCacheForKey(ROOT, 'uuid-pace2', lim(90), Date.now() - 2 * 60e3)
    usage.writeCacheForKey(ROOT, 'uuid-pace2', { limits: [{ kind: 'session', percent: 3, resets_at: new Date(Date.now() + 5 * H).toISOString() }] }, Date.now())
    check('a new 5-hour window between the readings: no pace', usage.readCacheForKey(ROOT, 'uuid-pace2').pace.session === null)
    const wkR = new Date(Date.now() + 90 * H).toISOString()
    const withModels = (f, o) => ({ limits: [{ kind: 'session', percent: 5, resets_at: resets }, { kind: 'weekly_all', percent: 40, resets_at: wkR },
      { kind: 'weekly_scoped', percent: f, resets_at: wkR, scope: { model: { display_name: 'Fable' } } },
      { kind: 'weekly_scoped', percent: o, resets_at: wkR, scope: { model: { display_name: 'Opus' } } }] })
    usage.writeCacheForKey(ROOT, 'uuid-pace3', withModels(86, 10), Date.now() - 2 * 60e3)
    usage.writeCacheForKey(ROOT, 'uuid-pace3', withModels(92, 10), Date.now())
    const p3 = usage.readCacheForKey(ROOT, 'uuid-pace3').pace
    check('each model\'s weekly limit has its own pace, by its name (Fable 3% a minute, Opus 0)',
      Math.round(p3.scoped.Fable) === 3 && p3.scoped.Opus === 0, JSON.stringify(p3))
  }

  console.log('\n-- the table --')
  usage.writeCacheForKey(ROOT, 'uuid-c', { limits: [
    { kind: 'session', percent: 90, resets_at: new Date(Date.now() - H).toISOString() },
    { kind: 'weekly_all', percent: 40, resets_at: new Date(Date.now() + 50 * H).toISOString() },
    { kind: 'weekly_scoped', percent: 12, scope: { model: { display_name: 'Opus' } }, resets_at: new Date(Date.now() + 60 * H).toISOString() },
    { kind: 'weekly_scoped', percent: 97, scope: { model: { display_name: 'Fable' } }, resets_at: new Date(Date.now() + 70 * H).toISOString() },
    { kind: 'weekly_scoped', percent: 50, scope: { surface: 'slack' }, resets_at: new Date(Date.now() + 70 * H).toISOString() },
  ] }, Date.now() - 3 * H)
  const rows = tracker.snapshot(ROOT)
  {
    const readingsT = require('../lib/readings')
    readingsT.record(ROOT, 'gamma', { ok: false, status: 0, reason: 'network error' })
    readingsT.record(ROOT, 'alpha', { ok: false, status: 0, reason: 'network error' })
    const again = tracker.snapshot(ROOT)
    const g2 = again.find((x) => x.name === 'gamma')
    const a2 = again.find((x) => x.name === 'alpha')
    check('failing, figures 3 h old: stale, too old to switch on; failing with fresh figures: not',
      g2.stale === true && g2.staleWhy === 'failing' && a2.stale === false && a2.staleWhy === null, JSON.stringify([g2.stale, g2.staleWhy, a2.stale, a2.staleWhy]))
    check('and gamma is no target then (an Opus chat would have room on fresh figures)', !autoT.hasPinRoom(g2, 'session', 'claude-opus-5-5') && autoT.hasPinRoom({ ...g2, stale: false }, 'session', 'claude-opus-5-5'))
    readingsT.record(ROOT, 'gamma', { ok: true })
    readingsT.record(ROOT, 'alpha', { ok: true })
  }
  {
    const g = rows.find((x) => x.name === 'gamma')
    check('every per-model limit is kept, each with its model, fullest first; the top one stays the meter\'s',
      g.scoped.model === 'Fable' && g.scoped.percent === 97 && g.scopedAll.length === 3 &&
      g.scopedAll.map((l) => l.model + ':' + l.percent).join(',') === 'Fable:97,scoped:50,Opus:12', JSON.stringify(g.scopedAll))
  }
  check('one row per saved account', rows.length === 3, rows.map((x) => x.name).join(','))
  check('live account first', rows[0].name === 'beta' && rows[0].active)
  const gammaRow = rows.find((x) => x.name === 'gamma')
  check('a 5h window that has reset shows 0%, not the old 90%', gammaRow.session.percent === 0 && gammaRow.session.resetSince)
  check('an unexpired weekly figure is kept', gammaRow.weekly.percent === 40 && !gammaRow.weekly.resetSince)
  const alphaRow = rows.find((x) => x.name === 'alpha')
  check('figures carry their age', alphaRow.fetchedAtMs > Date.now() - 60e3)
  check('most room: alpha (worst 14%) beats gamma (worst 40%)',
    tracker.mostRoom(rows).name === 'alpha', tracker.mostRoom(rows).name)
  profiles.markNeedsLogin(ROOT, 'alpha', 'test')
  check('an account that needs signing in is never "most room"', tracker.mostRoom(tracker.snapshot(ROOT)).name !== 'alpha')
  check('and says so in its row', tracker.snapshot(ROOT).find((x) => x.name === 'alpha').needsLogin)

  console.log('\n-- the leaving account keeps its figures across a switch --')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.cachedUsageUtilization = { fetchedAtMs: Date.now(), utilization: { limits: [{ kind: 'session', percent: 33 }] } }
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  check('saved under the live account id', usage.rememberClaudeCache(ROOT, null) && usage.readCacheForKey(ROOT, 'uuid-b').session.percent === 33)
  cfg.cachedUsageUtilization.fetchedAtMs = Date.now() - H
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  check('an older figure never overwrites a newer one', usage.rememberClaudeCache(ROOT, null) === false)

  console.log('\n-- a chat on another account\'s pinning login writes its figures into .claude.json --')
  {
    const kept = fs.readFileSync(cfgPath, 'utf8')
    const mixed = JSON.parse(kept)
    await new Promise((r) => setTimeout(r, 5))
    mixed.cachedUsageUtilization = { fetchedAtMs: Date.now(), accountUuid: 'uuid-b', utilization: { limits: [{ kind: 'session', percent: 77 }] } }
    fs.writeFileSync(cfgPath, JSON.stringify(mixed))
    check('usually the newer of the two readings counts (Claude Code\'s here)', usage.readBest(ROOT, null).session.percent === 77)
    const beta = tracker.snapshot(ROOT, { skipClaudeCache: true }).find((x) => x.name === 'beta')
    check('while such a chat runs, the active account\'s row uses the switcher\'s own reading, not that one', beta && beta.session && beta.session.percent === 33,
      JSON.stringify(beta && beta.session))
    check('and the usage meter too', usage.readBest(ROOT, null, { skipClaude: true }).session.percent === 33)
    check('a switch then doesn\'t keep those figures as the leaving account\'s', usage.rememberClaudeCache(ROOT, null, { skipClaude: true }) === false &&
      usage.readCacheForKey(ROOT, 'uuid-b').session.percent === 33)
    check('a fresh own reading isn\'t marked old', !usage.readBest(ROOT, null, { skipClaude: true }).stale && !beta.stale)
    const later = Date.now() + usage.OWN_FRESH_MS + 60000
    const oldOwn = usage.readBest(ROOT, null, { skipClaude: true, now: later })
    check('an own reading older than 10 minutes is marked old (its figures, never Claude Code\'s)', oldOwn && oldOwn.stale === true && oldOwn.session.percent === 33)
    const oldRow = tracker.snapshot(ROOT, { skipClaudeCache: true, now: later }).find((x) => x.name === 'beta')
    check('and so is the active account\'s row', oldRow && oldRow.stale === true)
    const auto = require('../lib/autocontinue')
    check('the early switch doesn\'t act on it', auto.earlyTrigger({ ...oldRow, session: { percent: 99 } }, 80) === null &&
      auto.earlyTrigger({ ...oldRow, stale: false, session: { percent: 99 } }, 80) === 'session')
    const soon = new Date(Date.now() + 3600e3).toISOString()
    const full = { ...oldRow, session: { percent: 95, resetsAt: soon } }
    const stop = { kind: 'session', at: Date.now(), text: 'x' }
    check('auto-continue counts it as unknown: no room, no time it has room again, the notice\'s reset time',
      auto.hasRoom({ ...oldRow, session: { percent: 1 } }, 'session') === false && auto.pickAccount([{ ...oldRow, session: { percent: 1 } }], { kind: 'session' }) === null &&
      auto.availableAt(full, 'session', Date.now()) === null && auto.resetFor(stop, full) !== Date.parse(soon) &&
      auto.resetFor(stop, { ...full, stale: false }) === Date.parse(soon))
    check('without the flag, an old own reading is as before (the newer of the two)', !usage.readBest(ROOT, null, { now: later }).stale)
    fs.rmSync(usage.cachePathForKey(ROOT, 'uuid-b'))
    check('with no reading of its own, no figures at all ("--"), never Claude Code\'s as the active account\'s', usage.readBest(ROOT, null, { skipClaude: true }) === null)
    check('and the row has none', (() => { const r = tracker.snapshot(ROOT, { skipClaudeCache: true }).find((x) => x.name === 'beta'); return r && r.session === null && r.weekly === null && !r.stale })())
    fs.writeFileSync(cfgPath, kept)
    usage.rememberClaudeCache(ROOT, null)
  }

  console.log('\n-- a whole round --')
  profiles.writeMeta(ROOT, 'alpha', { ...meta('alpha'), needsLogin: undefined })
  const a = profiles.readPayload(ROOT, 'alpha')
  profiles.updateCredentials(ROOT, 'alpha', { ...a.credentials, claudeAiOauth: { ...a.credentials.claudeAiOauth, expiresAt: Date.now() + 10 * 60e3 } })
  reset(); refreshReply = tokenOk('A5'); fetchReply = fresh(3, 1)
  const res = await tracker.tick(ROOT)
  check('renews only what is due', calls.refresh.length === 1 && calls.refresh[0] === 'RT-A9', calls.refresh.join(','))
  check("never sends the live account's tokens anywhere",
    !calls.refresh.some((t) => /^RT-B/.test(t)) && !calls.fetch.some((t) => /^AT-B/.test(t)),
    calls.refresh.concat(calls.fetch).join(','))
  check('and never renews it', res.some((x) => x.name === 'beta' && x.skipped === 'live') && !res.some((x) => x.name === 'beta' && x.renewed))
  reset(); fetchReply = fresh(5, 1)
  const clicked = await tracker.tick(ROOT, { forcePoll: true })
  check('a click re-reads accounts whose figures are fresh', calls.fetch.length > 0, JSON.stringify(clicked))
  check('but never forces a renewal that is not due', calls.refresh.length === 0, calls.refresh.join(','))
  check('and still honours a rate-limit pause',
    clicked.some((x) => x.name === 'gamma' && x.skipped === 'paused') || usage.pausedUntil(ROOT, 'uuid-c') <= Date.now())
  check('no step throws', res.every((x) => !(x.failed === 'error')), JSON.stringify(res.filter((x) => x.failed === 'error')))

  console.log('\n-- one person in two organizations: two accounts, two usage readings (RS1-2, RS3-1) --')
  {
    const cfg = path.join(HOME, '.claude.json')
    const withOrg = (org) => { const j = JSON.parse(fs.readFileSync(cfg, 'utf8')); j.oauthAccount.organizationUuid = org; fs.writeFileSync(cfg, JSON.stringify(j)) }
    const fakeAt = (pct) => ({ fetchedAtMs: Date.now() - 2 * H, utilization: fresh(pct, 2).utilization })
    fs.mkdirSync(path.join(ROOT, 'usage'), { recursive: true })
    fs.writeFileSync(path.join(ROOT, 'usage', 'uuid-p.json'), JSON.stringify(fakeAt(55)))
    fs.writeFileSync(path.join(ROOT, 'usage', 'uuid-s.json'), JSON.stringify(fakeAt(33)))
    signIn('p@example.com', 'uuid-p', 'P', 8 * H); withOrg('org-personal'); profiles.capture(ROOT, 'personal')
    signIn('p@example.com', 'uuid-p', 'T', 8 * H); withOrg('org-team'); profiles.capture(ROOT, 'team')
    signIn('s@example.com', 'uuid-s', 'S', 8 * H); withOrg('org-solo'); profiles.capture(ROOT, 'solo')
    signIn('z@example.com', 'uuid-z', 'Z', 8 * H)
    check('two saved accounts for the two organizations', profiles.list(ROOT).filter((p) => p.name === 'personal' || p.name === 'team').length === 2)
    check('the live usage key names the organization', usage.keyOf('uuid-p', 'org-team') === 'uuid-p_org-team' && usage.legacyKey('uuid-p_org-team') === 'uuid-p')
    const was = tracker._test.transport.fetchUsage
    tracker._test.transport.fetchUsage = async (t) => (t === 'AT-P' ? fresh(10, 2) : t === 'AT-T' ? fresh(95, 2) : fresh(1, 2))
    try {
      await tracker.poll(ROOT, 'personal', { force: true })
      await tracker.poll(ROOT, 'team', { force: true })
    } finally { tracker._test.transport.fetchUsage = was }
    const rows = tracker.snapshot(ROOT)
    const row = (n) => rows.find((x) => x.name === n)
    check('each organization shows its own reading', row('personal').session.percent === 10 && row('team').session.percent === 95,
      row('personal').session.percent + ' / ' + row('team').session.percent)
    check('each has its own file', fs.existsSync(path.join(ROOT, 'usage', 'uuid-p_org-personal.json')) && fs.existsSync(path.join(ROOT, 'usage', 'uuid-p_org-team.json')))
    const prevOf = (k) => JSON.parse(fs.readFileSync(path.join(ROOT, 'usage', k + '.json'), 'utf8')).prev
    check('the old shared reading was given to neither (it was whichever was read last)', !prevOf('uuid-p_org-personal') && !prevOf('uuid-p_org-team'))
    check('an account alone on its uuid keeps its older reading (carried over once)', row('solo').session && row('solo').session.percent === 33 &&
      fs.existsSync(path.join(ROOT, 'usage', 'uuid-s_org-solo.json')) && fs.existsSync(path.join(ROOT, 'usage', 'uuid-s.json')), JSON.stringify(row('solo').session))
    usage.pauseUntil(ROOT, 'uuid-p_org-team', Date.now() + H)
    let r1 = await tracker.poll(ROOT, 'personal', { force: true })
    let r2 = await tracker.poll(ROOT, 'team', { force: true })
    check('a pause on one organization leaves the other', r1.skipped !== 'paused' && r2.skipped === 'paused', JSON.stringify([r1, r2]))
    usage.pauseUntil(ROOT, 'uuid-s', Date.now() + H)
    r1 = await tracker.poll(ROOT, 'solo', { force: true })
    check('a pause an older build wrote under the uuid alone is honoured', r1.skipped === 'paused', JSON.stringify(r1))
    signIn('p@example.com', 'uuid-p', 'P', 8 * H); withOrg('org-personal')
    const k1 = usage.accountKey(null)
    withOrg('org-team')
    check('the live key changes with the organization (the "account changed" check sees it)', k1 === 'uuid-p_org-personal' && usage.accountKey(null) === 'uuid-p_org-team', k1)
    signIn('z@example.com', 'uuid-z', 'Z', 8 * H)
  }

  console.log('\n-- the pace goes with Claude Code\'s newer figures only when it is recent and of the same window (RS3-6) --')
  {
    const cfg = path.join(HOME, '.claude.json')
    const t = Date.now()
    const lim = (pct, resetAt) => [{ kind: 'session', percent: pct, resets_at: new Date(resetAt).toISOString() },
      { kind: 'weekly_all', percent: 20, resets_at: new Date(t + 100 * H).toISOString() }]
    const own = (at, resetAt) => fs.writeFileSync(usage.cachePathForKey(ROOT, usage.accountKey(null)), JSON.stringify({
      fetchedAtMs: at, utilization: { limits: lim(20, resetAt) }, prev: { fetchedAtMs: at - 2 * 60e3, limits: lim(10, resetAt) } }))
    const claude = (resetAt) => { const j = JSON.parse(fs.readFileSync(cfg, 'utf8')); j.cachedUsageUtilization = { fetchedAtMs: t - 10e3, utilization: { limits: lim(88, resetAt) } }; fs.writeFileSync(cfg, JSON.stringify(j)) }
    const reset1 = t + 2 * H
    own(t - 26 * H, t - 22 * H); claude(reset1)
    let b = usage.readBest(ROOT, null, { now: t })
    check('own readings from yesterday: no pace with today\'s figure', b.source === 'claude' && b.session.percent === 88 && b.pace.session === null, JSON.stringify(b.pace))
    own(t - 60e3, reset1)
    b = usage.readBest(ROOT, null, { now: t })
    check('own readings a minute old, same window: their pace holds', b.source === 'claude' && b.pace.session === 5, JSON.stringify(b.pace))
    own(t - 60e3, reset1 - 3 * H)
    b = usage.readBest(ROOT, null, { now: t })
    check('recent, but of the window before: no 5-hour pace (the weekly one still)', b.pace.session === null && b.pace.weekly === 0, JSON.stringify(b.pace))
    const j = JSON.parse(fs.readFileSync(cfg, 'utf8')); delete j.cachedUsageUtilization; fs.writeFileSync(cfg, JSON.stringify(j))
  }

  if (process.platform !== 'win32' && !(process.getuid && process.getuid() === 0)) {
    console.log('\n-- a renewed login that can\'t be saved is kept, not lost (M1) --')
    signIn('rescue@example.com', 'uuid-r', 'R1', 30 * 60e3)
    profiles.capture(ROOT, 'rescue')
    signIn('other@example.com', 'uuid-o', 'O1', 8 * H)
    refreshReply = tokenOk('R2')
    const pdir = profiles.profilesDir(ROOT)
    fs.chmodSync(pdir, 0o500)
    let r
    try { r = await tracker.renew(ROOT, 'rescue', { force: true }) } finally { fs.chmodSync(pdir, 0o700) }
    check('the renewal says the save failed', r && r.failed === 'save', JSON.stringify(r))
    check('the saved copy still holds the old token (dead at the server now)', saved('rescue').refreshToken === 'RT-R1')
    check('but the renewed one is kept for recovery', fs.readdirSync(path.join(ROOT, 'recovery')).length === 1)
    reset()
    await tracker.tick(ROOT, {})
    check('and the next round saves it', saved('rescue').refreshToken === 'RT-R2', saved('rescue').refreshToken)
    check('without using the dead token again', !calls.refresh.includes('RT-R1'), JSON.stringify(calls.refresh))
    check('and clears the recovery copy', fs.readdirSync(path.join(ROOT, 'recovery')).length === 0)
  }

  console.log('\n-- RF-5b: one account\'s usage under one key --')
  {
    signIn('d@example.com', 'uuid-d', 'D', 6 * H)
    profiles.capture(ROOT, 'delta')
    const m0 = meta('delta')
    check('(set up: saved with no organization)', 'orgUuid' in m0 && m0.orgUuid === null && profiles.activeProfile(ROOT) === 'delta', JSON.stringify(m0))
    const cfgPath = path.join(HOME, '.claude.json')
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    cfg.oauthAccount.organizationUuid = 'org-d'
    fs.writeFileSync(cfgPath, JSON.stringify(cfg))
    tracker._test.orgTried.clear()
    const k = tracker._test.keyFor(ROOT, 'delta', meta('delta'))
    check('its key takes the live organization, the same as the live reading\'s', k === 'uuid-d_org-d' && k === usage.accountKey(null) && meta('delta').orgUuid === 'org-d', k + ' ' + usage.accountKey(null))
    check('and keeps it when not live', tracker._test.keyFor(ROOT, 'delta', meta('delta')) === 'uuid-d_org-d')
    const oldLock = locks.tryAcquire(ROOT, 'usage-uuid-d', 60000)
    const rc = await tracker.poll(ROOT, 'delta', { force: true })
    oldLock()
    check('RF-5c: an older build\'s reading lock (the uuid alone) keeps this build from reading the same account', rc && rc.skipped === 'busy', JSON.stringify(rc))
    const m1 = { ...meta('alpha') }
    if (m1.orgUuid === null) check('another account (not live) keeps its own key', tracker._test.keyFor(ROOT, 'alpha', m1) === 'uuid-a' && meta('alpha').orgUuid === null)
    const em = profiles.readMeta(ROOT, 'gamma')
    delete em.orgUuid
    profiles.writeMeta(ROOT, 'gamma', em)
    const blob = path.join(ROOT, 'profiles', 'gamma.enc')
    const keep = fs.readFileSync(blob)
    fs.writeFileSync(blob, Buffer.from('not a sealed record'))
    const k2 = tracker._test.keyFor(ROOT, 'gamma', profiles.readMeta(ROOT, 'gamma'))
    const r2 = await tracker.poll(ROOT, 'gamma', { force: true })
    fs.writeFileSync(blob, keep)
    check('an organization that can\'t be known now gives no key, and the reading waits', k2 === null && r2 && r2.skipped === 'no-account-id', JSON.stringify({ k2, r2 }))
  }
}

main()
  .catch((e) => { failed++; console.log('  FAIL crashed: ' + (e && e.stack)) })
  .finally(() => {
    fs.rmSync(HOME, { recursive: true, force: true })
    console.log('\n' + passed + ' passed, ' + failed + ' failed')
    assert.strictEqual(failed, 0, 'tracker tests failed')
  })
