require('./fake-security')

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const readings = require('../lib/readings')
const store = require('../lib/store')
const auto = require('../lib/autocontinue')
const cards = require('../lib/cards')
const edition = require('../lib/edition')
const ex = require('../lib/explain')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const J = JSON.stringify
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'qol-core-'))

console.log('-- readings: the kind of a failure --')
check('403 is forbidden', readings.kindOf({ ok: false, status: 403 }) === 'forbidden')
check('401 is unauthorized', readings.kindOf({ ok: false, status: 401, reason: 'x' }) === 'unauthorized')
check('an older answer with only "HTTP 403" in its reason', readings.kindOf({ ok: false, reason: 'server returned HTTP 403' }) === 'forbidden')
check('429 and rate limits are rate', readings.kindOf({ ok: false, rateLimited: true }) === 'rate' && readings.kindOf({ ok: false, status: 429 }) === 'rate')
check('status 0 and 5xx are network', readings.kindOf({ ok: false, status: 0 }) === 'network' && readings.kindOf({ ok: false, status: 503 }) === 'network')
check('anything else is other', readings.kindOf({ ok: false, reason: 'the server sent no usage data' }) === 'other')
check('a good reading has none', readings.kindOf({ ok: true }) === null)

console.log('-- readings: "No access" after 2 refusals in a row, cleared by one good reading --')
const T0 = 1_800_000_000_000
let r1 = readings.record(ROOT, 'ann', { ok: false, status: 403 }, T0)
check('the first refusal is kept, not yet "No access"', r1.after.kind === 'forbidden' && r1.after.since === T0 && !readings.noAccessOf(r1.after))
const r2 = readings.record(ROOT, 'ann', { ok: false, status: 401 }, T0 + 60e3)
check('a second refusal in a row marks it "No access" since the first', J(readings.noAccessOf(r2.after)) === J({ since: T0 }))
check('the kind changed, so "since" is the new kind\'s', r2.after.kind === 'unauthorized' && r2.after.since === T0 + 60e3)
const r3 = readings.record(ROOT, 'ann', { ok: false, rateLimited: true }, T0 + 120e3)
check('a rate limit in between keeps the mark', !!readings.noAccessOf(r3.after))
check('the page gets read and noAccess', J(readings.readOf(r3.after, T0 - 5)) === J({ failKind: 'rate', failSince: T0 + 120e3, lastOkAt: T0 - 5 }))
check('noAccessNames lists it', readings.noAccessNames(readings.readAll(ROOT)).has('ann'))
check('one window claims the notice, once', J(readings.claimUntold(ROOT)) === J(['ann']) && J(readings.claimUntold(ROOT)) === J([]))
const r4 = readings.record(ROOT, 'ann', { ok: true }, T0 + 180e3)
check('one good reading clears it all', r4.after === null && !readings.readAll(ROOT).ann)
const r5 = readings.record(ROOT, 'ann', { ok: true }, T0 + 240e3)
check('a good reading with nothing to clear writes nothing', r5.before === null && r5.after === null)
readings.record(ROOT, 'bob', { ok: false, status: 403 }, T0)
readings.record(ROOT, 'bob', { ok: false, reason: 'odd answer' }, T0 + 1)
check('another kind of failure between refusals breaks the run', !readings.noAccessOf(readings.readAll(ROOT).bob))
check('worth logging: a new kind, the mark, a clear; not the same again',
  readings.worthLogging(null, { kind: 'forbidden', denied: 1 }) && readings.worthLogging({ kind: 'forbidden', denied: 1 }, { kind: 'forbidden', denied: 2 }) &&
  readings.worthLogging({ kind: 'other', denied: 0 }, null) && !readings.worthLogging({ kind: 'other', denied: 0 }, { kind: 'other', denied: 0 }))
readings.drop(ROOT, 'bob')
check('a forgotten account\'s entry goes', !readings.readAll(ROOT).bob)
fs.writeFileSync(readings.file(ROOT), '{"x":{"kind":"nonsense","since":1},"y":"no","z":{"kind":"network","since":5}}')
check('a hand-edited file: only sound entries are read', J(Object.keys(readings.readAll(ROOT))) === J(['z']))

console.log('-- store: "Include Fable" and groups --')
check('include models is on by default', store.getIncludeModels(ROOT, 'ann') === true)
store.setIncludeModels(ROOT, 'ann', false)
check('turned off, and listed', store.getIncludeModels(ROOT, 'ann') === false && store.modelsOff(ROOT).has('ann'))
store.setIncludeModels(ROOT, 'ann', true)
check('turned on again', store.getIncludeModels(ROOT, 'ann') === true && !store.modelsOff(ROOT).has('ann'))
store.changeGroups(ROOT, 'create', '  Team  ')
store.changeGroups(ROOT, 'add', 'home', 'ann')
store.changeGroups(ROOT, 'add', 'TEAM', 'ann')
store.changeGroups(ROOT, 'add', 'Team', 'bob')
check('groups: made in order, tidied, one per name whatever its case', J(store.getGroups(ROOT)) === J(['Team', 'home']))
check('an account may be in several', J(store.groupsOf(ROOT, 'ann')) === J(['home', 'Team']))
check('a group with accounts is not deleted', store.changeGroups(ROOT, 'delete', 'team') === false && store.getGroups(ROOT).includes('Team'))
store.changeGroups(ROOT, 'remove', 'team', 'ann')
store.changeGroups(ROOT, 'remove', 'Team', 'bob')
check('removed from it', J(store.groupsOf(ROOT, 'ann')) === J(['home']) && J(store.groupsOf(ROOT, 'bob')) === J([]))
check('the empty group stays until deleted', store.getGroups(ROOT).includes('Team'))
check('then it can be deleted', store.changeGroups(ROOT, 'delete', 'Team') === true && J(store.getGroups(ROOT)) === J(['home']))
let threw = false
try { store.changeGroups(ROOT, 'create', 'x'.repeat(40)) } catch { threw = true }
check('a name too long is refused', threw)

console.log('-- switching: "Include Fable" off, and "No access" --')
const lim = (percent, extra) => ({ percent, resetsAt: new Date(T0 + 3600e3).toISOString(), ...(extra || {}) })
const row = (name, o) => ({ name, session: lim(10), weekly: lim(20), scoped: lim(100, { model: 'Fable' }), scopedAll: [lim(100, { model: 'Fable' })], ...(o || {}) })
check('Fable used up: no room for a Fable chat', !auto.hasRoom(row('a'), 'session', 95, ['Fable']))
const fable97 = (o) => row('a', { scoped: lim(97, { model: 'Fable' }), scopedAll: [lim(97, { model: 'Fable' })], ...(o || {}) })
check('with Fable not counted: room', auto.hasRoom(fable97({ modelsOff: true }), 'session', 95, ['Fable']) && !auto.hasRoom(fable97(), 'session', 95, ['Fable']))
check('and pinned moves take it too', auto.hasPinRoom(row('a', { modelsOff: true, scopedAll: [lim(99, { model: 'Fable' })] }), 'session', 'Fable') && !auto.hasPinRoom(row('a'), 'session', 'Fable'))
const live = row('live', { active: true, session: lim(10), weekly: lim(20), scopedAll: [lim(99, { model: 'Fable' })], scoped: lim(99, { model: 'Fable' }) })
check('the live account at 99% of Fable switches early when counted', !!auto.earlyHit(live, 80, 95, ['Fable']))
check('and not when it isn\'t counted', auto.earlyHit({ ...live, modelsOff: true }, 80, 95, ['Fable']) === null)
check('a "No access" account is never picked', auto.pickAccount([row('a', { noAccess: true, scopedAll: [], scoped: null })], { kind: 'session', weekly: 95 }) === null)
check('nor for a pinned move', auto.pickPinnedMove([row('a', { noAccess: true, scopedAll: [], scoped: null })], { kind: 'session', ready: () => true }) === null)
check('nor as the next to have room', auto.availableAt(row('a', { noAccess: true }), 'session', T0, 95) === null)
const waiting = { a: T0 - 1 }
cards.roomBack([{ name: 'a', noAccess: true, rawSession: { percent: 10 }, fetchedAtMs: T0 }], waiting, {}, T0)
check('nor in "has room again"', !('a' in waiting))

console.log('-- feature flags --')
check('labels are off in the release, on in experimental', !edition.hasFeature('main', 'labels') && edition.hasFeature('experimental', 'labels'))
check('featuresFor gives every feature', edition.featuresFor('main').labels === false && edition.featuresFor('main').keepAlive === true)
check('the start-up line lists the ones on', /features on \(main\): .*keepAlive/.test(edition.featuresLine('main')) && !/labels/.test(edition.featuresLine('main')))

console.log('-- plain words --')
const r = { name: 'w', active: true, session: lim(42.4), weekly: lim(61), scoped: lim(30, { model: 'Fable' }), fetchedAtMs: T0 - 3 * 60e3 }
check('status bar: "5h 42% · F 30% · W 61%"', ex.figuresShort(r) === '5h 42% · F 30% · W 61%', ex.figuresShort(r))
check('card note: "Updated: 5h 42%, F 30%, W 61%"', ex.updatedNote(r).text === 'Updated: 5h 42%, F 30%, W 61%' && ex.updatedNote(r).tone === 'ok')
check('a failed update stays as a failure', ex.updatedNote(r, 'x').tone === 'fail')
check('hover first line', ex.liveLine('Work', r, T0) === 'Work is live · 5-hour 42% · Fable 30% · weekly 61% · read 3 min ago', ex.liveLine('Work', r, T0))
check('signed out: "sign in again", never n/a', ex.liveLine('Work', { needsLogin: true }, T0) === 'Work is live · sign in again')
check('shares: "switches at 83% (5-hour) and 99% (weekly and Fable)"', ex.sharesText({ mode: 'switch', early: 83, weekly: 99 }, 'Fable') === 'switches at 83% (5-hour) and 99% (weekly and Fable)')
check('"Hits its limit": weekly and Fable only when used up', /only when used up/.test(ex.sharesText({ mode: 'ask', early: null, weekly: 95 }, 'Fable')))
check('off says off', ex.sharesText({ mode: 'off' }) === 'off')
check('the page\'s shares', J(ex.sharesOf({ mode: 'switch', early: 83, weekly: 99, pinnedEarly: null, pinnedWeekly: 99 })) === J({ mode: 'switch', early: 83, weekly: 99, pinnedEarly: null, pinnedWeekly: 99, pinnedMax: 98 }))
const skipped = ex.skippedText([
  row('A', { scopedAll: [lim(100, { model: 'Fable' })] }), row('B', { weekly: lim(97), scopedAll: [] }),
  row('C', { readFail: { kind: 'forbidden', since: 1 }, stale: true, scopedAll: [] }), row('D', { scopedAll: [] }),
], { chosen: 'D', weekly: 95 })
check('skipped: "A (Fable full), B (weekly 97%), C (couldn\'t be read)"', skipped === 'Skipped: A (Fable full), B (weekly 97%), C (couldn\'t be read)', skipped)
check('the blocking limit is named', ex.blockingLimit([row('A', { weekly: lim(97), scopedAll: [] }), row('B', { weekly: lim(99), scopedAll: [] })], { weekly: 95 }) === 'the weekly limit')
const f = ex.forgetTexts('Work', 3, 1, ['"a"', '"b"', '"c"', 'repo'])
check('forget confirm lists the count and titles', /Its 3 chats and 1 folder lose their pin: "a", "b", "c", repo\./.test(f.confirm), f.confirm)
check('forget result counts them', f.result === 'Forgot Work. 3 chats and 1 folder were unpinned; they run on the active account now.', f.result)
check('nothing pinned: no pin words', !/pin:/.test(ex.forgetTexts('Work', 0, 0, []).confirm) && ex.forgetTexts('Work', 0, 0, []).result === 'Forgot Work.')
check('EREADONLY in plain words', /won't let this user change ~\/\.claude\.json/.test(ex.plainError({ code: 'EREADONLY', message: 'x' })))
check('EPERM in plain words', /Another program/.test(ex.plainError({ code: 'EPERM', message: 'EPERM: operation not permitted' })))
check('403 in plain words', /lost its subscription or access/.test(ex.plainError('server returned HTTP 403')))
check('"claude exited with 1" in plain words', /stopped before answering/.test(ex.plainError('claude exited with 1')))
check('batch: "3 accounts have room again: A, B, C"', ex.batchText(['A', 'B', 'C'], 'has room again.', 'have room again') === '3 accounts have room again: A, B, C')
check('the S33 notice', ex.noRoomNotice('My-Work', 99, 'Fable', { label: 'Rav', when: 'Sat 01:00' }) ===
  'My-Work reached 99% of its Fable limit, but no other account has room. Work continues here until it runs out. Fable is back first on Rav, Sat 01:00.')
const rows = [{ ...row('live', { active: true }) }, row('x', { scopedAll: [], scoped: null, session: lim(50) }), row('y', { scopedAll: [], scoped: null, session: lim(5) })]
const up = ex.nextUp(rows, { mode: 'switch', pick: 'room', weekly: 95, pinned: 'move', pinnedPick: 'room' }, { ready: (n) => n === 'x' })
check('next for the main chats: the most room', up.main === 'y', J(up))
check('next for pinned chats: only one with a pinning login', up.pinned === 'x', J(up))
check('next and its key', J(ex.nextOf('y', up)) === J({ next: { main: true, pinned: false, labels: [] }, nextKey: 'm:y' }) && ex.nextOf('z', up).nextKey === '')

const safe = (what, fn, extra) => { let ok = false, why = ''; try { ok = fn() } catch (e) { why = String(e && e.message) } check(what, ok, why || (extra && extra())) }

console.log('-- QB2: failed automatic switches and held files, in plain words (S34, S50, S51) --')
safe('a failed auto-continue switch: the chat, then the cause', () => ex.autoSwitchFailText('continue', 'Rav', 'The disk is full.', { chat: 'Fix the tests' }) ===
  'Couldn\'t switch to "Rav", so "Fix the tests" wasn\'t continued. The disk is full.')
safe('a failed early switch: what set it off, then the cause', () => ex.autoSwitchFailText('early', 'Rav', 'The disk is full', { what: 'Work reached 85% of its 5-hour limit' }) ===
  'Couldn\'t switch to "Rav" early. Work reached 85% of its 5-hour limit. The disk is full.')
safe('with no cause known, nothing made up', () => ex.autoSwitchFailText('continue', 'Rav', null, { chat: 'A' }) === 'Couldn\'t switch to "Rav", so "A" wasn\'t continued.')
safe('a held file names its holder', () => ex.heldText('~/.claude.json', 'Code.exe (31436)') ===
  'Code.exe (31436) is holding ~/.claude.json open, so the switch couldn\'t go ahead. Your previous login is still in place.')
safe('without a name (a Mac, or no answer in 2 s): "Another program"', () => /^Another program is holding ~\/\.claude\.json open/.test(ex.heldText('~/.claude.json', null)))
safe('the progress line while it waits', () => ex.heldWaitText('~/.claude.json', 'Code.exe (31436)') === 'Waiting for Code.exe (31436) to let go of ~/.claude.json…' &&
  ex.heldWaitText('~/.claude.json') === 'Waiting for another program to let go of ~/.claude.json…')

console.log('-- QB2: who holds the file, asked at once but never waited on for more than 2 s (S50) --')
const holders = require('../lib/holders')
;(async () => {
  try {
    const logged = []
    holders.start({ log: (l) => logged.push(l), platform: 'win32', run: (f, cb) => setTimeout(() => cb(null, [{ pid: 31436, name: 'Code.exe' }, { pid: 51036, name: 'claude.exe' }]), 5) })
    const t0 = Date.now()
    const name = await holders.nameNow(path.join(ROOT, '.claude.json'))
    check('Windows: the holders by name and id', name === 'Code.exe (31436) and claude.exe (51036)', name)
    check('and the full answer goes to the log', logged.some((l) => /was held by: Code\.exe \(31436\), claude\.exe \(51036\)/.test(l)), J(logged))
    let runs = 0
    holders.useLook((f, cb) => { runs++; setTimeout(() => cb(null, [{ pid: 7, name: 'x.exe' }]), 30) }, 'win32')
    const both = await Promise.all([holders.nameNow(path.join(ROOT, 'a.json')), holders.nameNow(path.join(ROOT, 'a.json'))])
    check('two asks about one file at once: one look, one answer for both', runs === 1 && both[0] === 'x.exe (7)' && both[1] === 'x.exe (7)', runs + ' ' + J(both))
    holders.useLook((f, cb) => { setTimeout(() => cb(null, [{ pid: 9, name: 'slow.exe' }]), 400) }, 'win32')
    const t1 = Date.now()
    const late = await holders.nameNow(path.join(ROOT, 'b.json'), { ms: 100 })
    check('no answer in time: no name, and it doesn\'t wait longer', late === null && Date.now() - t1 < 350, (Date.now() - t1) + ' ms')
    check('the wait is 2 s unless said', holders.NAME_WAIT_MS === 2000 && Date.now() - t0 < 2000)
    holders.useLook((f, cb) => cb(null, [{ pid: 1, name: 'never.exe' }]), 'darwin')
    check('on a Mac the name is left out', (await holders.nameNow(path.join(ROOT, 'c.json'))) === null)
    holders.useLook((f, cb) => cb(new Error('no answer')), 'win32')
    check('a look that fails: no name', (await holders.nameNow(path.join(ROOT, 'd.json'))) === null)
    await new Promise((r) => setTimeout(r, 450))
    holders.stop()
  } catch (e) { check('holders.nameNow', false, String(e && e.message)) }

  console.log('-- QB2: one style for reset times (S8), old figures (S30), the blocking limit, groups --')
  const fmt = { clock: () => '4:10 pm', day: () => 'Thu' }
  safe('under a day: "in 3 h 20 min (4:10 pm)"', () => ex.resetWhen(T0 + 200 * 60e3, T0, fmt) === 'in 3 h 20 min (4:10 pm)', () => ex.resetWhen(T0 + 200 * 60e3, T0, fmt))
  safe('under an hour, and whole hours', () => ex.resetWhen(T0 + 25 * 60e3, T0, fmt) === 'in 25 min (4:10 pm)' && ex.resetWhen(T0 + 120 * 60e3, T0, fmt) === 'in 2 h (4:10 pm)')
  safe('from a day on: "Thu 4:10 pm (in 3 days)"', () => ex.resetWhen(T0 + 3 * 86400e3 + 60e3, T0, fmt) === 'Thu 4:10 pm (in 3 days)')
  safe('an ISO time works too, and a missing one gives none', () => ex.resetWhen(new Date(T0 + 25 * 60e3).toISOString(), T0, fmt) === 'in 25 min (4:10 pm)' && ex.resetWhen(undefined, T0) === null)
  const oldRow = { name: 'w', session: lim(96), weekly: lim(20), scopedAll: [], stale: true, fetchedAtMs: T0 - 40 * 60e3 }
  safe('old figures past the share: "is at 96% … the reading is 40 min old, so no early switch"', () => ex.staleEarlyText('Work', oldRow, { early: 80, weekly: 95 }, [], T0) ===
    'Work is at 96% of its 5-hour limit, but the reading is 40 min old, so no early switch', () => ex.staleEarlyText('Work', oldRow, { early: 80, weekly: 95 }, [], T0))
  safe('fresh figures, or under the share: nothing to log', () => ex.staleEarlyText('Work', { ...oldRow, stale: false }, { early: 80 }, [], T0) === null &&
    ex.staleEarlyText('Work', { ...oldRow, session: lim(50) }, { early: 80, weekly: 95 }, [], T0) === null)
  safe('the blocking limit, short: "Fable full on all"', () => ex.blockingShort([row('A'), row('B')], { weekly: 95 }) === 'Fable full on all', () => ex.blockingShort([row('A'), row('B')], { weekly: 95 }))
  safe('and when only some: "weekly limit on 2 of 3"', () => ex.blockingShort([row('A', { weekly: lim(97), scopedAll: [] }), row('B', { weekly: lim(99), scopedAll: [] }), row('C', { session: lim(95), scopedAll: [] })], { weekly: 95 }) ===
    'weekly limit on 2 of 3', () => ex.blockingShort([row('A', { weekly: lim(97), scopedAll: [] }), row('B', { weekly: lim(99), scopedAll: [] }), row('C', { session: lim(95), scopedAll: [] })], { weekly: 95 }))
  safe('none held back: none', () => ex.blockingShort([row('A', { scopedAll: [] })], { weekly: 95 }) === null)
  const GR = fs.mkdtempSync(path.join(os.tmpdir(), 'qol-groups-'))
  store.ensureRoot(GR)
  safe('a forgotten account leaves its groups, empty ones still listed, and they can be deleted', () => {
    store.changeGroups(GR, 'add', 'Team', 'ann')
    store.changeGroups(GR, 'create', 'Spare')
    const before = store.changeGroups(GR, 'delete', 'Team')
    const dropped = store.dropFromGroups(GR, 'ann')
    const listed = store.getGroups(GR)
    return before === false && dropped === true && J(listed) === J(['Team', 'Spare']) && J(store.groupedNames(GR)) === J([]) && store.changeGroups(GR, 'delete', 'Team') === true &&
      J(store.getGroups(GR)) === J(['Spare'])
  }, () => J(store.getGroups(GR)))
  fs.rmSync(GR, { recursive: true, force: true })

  console.log('-- QB2: "What\'s new" for 1.7.0 says where the shares are, and mentions terminal chats (S65) --')
  const wn = require('../lib/welcome').WHATS_NEW['1.7.0'] || []
  check('a line on switching before the limit, under Auto-continue', wn.some((i) => /Auto-continue/.test(i.text) && /before the limit/i.test(i.title)))
  check('a line on chats in a terminal', wn.some((i) => /terminal/i.test(i.title + ' ' + i.text)))
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).contributes.configuration
  const props = Object.assign({}, ...[].concat(pkg).map((c) => c.properties || {}))
  check('S62: the tracking setting says where the switching percentages are, and what turning it off stops',
    /Accounts page, under Auto-continue/.test(props['claudeswitcher.trackAllAccounts'].description) && /switching early and keep alive stop/.test(props['claudeswitcher.trackAllAccounts'].description))
  check('S63: the folder setting warns that accounts are not moved, and asks for no reload', /not moved/.test(props['claudeswitcher.root'].description) &&
    !/reload/i.test(props['claudeswitcher.root'].description))

  fs.rmSync(ROOT, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  assert.strictEqual(failed, 0, 'qol-core tests failed')
})().catch((e) => { console.error(e); process.exit(1) })
