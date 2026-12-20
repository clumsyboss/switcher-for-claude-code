require('./fake-security')

const fs = require('fs')
const os = require('os')
const path = require('path')

const readings = require('../lib/readings')
const store = require('../lib/store')
const auto = require('../lib/autocontinue')
const ex = require('../lib/explain')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const J = JSON.stringify
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'qol-fixes-'))
const NOW = Date.now()
const T0 = NOW - 3600e3
const lim = (percent, extra) => ({ percent, resetsAt: new Date(NOW + 3600e3).toISOString(), ...(extra || {}) })
const row = (name, o) => ({ name, session: lim(10), weekly: lim(20), scopedAll: [], ...(o || {}) })

async function section(title, fn) {
  console.log(title)
  try { await fn() } catch (e) { failed++; console.log('  FAIL ' + title + ' threw: ' + (e && e.message)) }
}

const run = async () => {
  await section('-- 13: "No access" is cleared only by a good reading --', async () => {
    readings.record(ROOT, 'ann', { ok: false, status: 403 }, T0)
    readings.record(ROOT, 'ann', { ok: false, status: 403 }, T0 + 60e3)
    const odd = readings.record(ROOT, 'ann', { ok: false, status: 418, reason: 'an odd answer' }, T0 + 120e3)
    check('one odd answer keeps "No access"', !!readings.noAccessOf(odd && odd.after), J(odd && odd.after))
    const good = readings.record(ROOT, 'ann', { ok: true }, T0 + 180e3)
    check('a good reading clears it', good && good.after === null && !readings.readAll(ROOT).ann)
    readings.record(ROOT, 'bob', { ok: false, status: 403 }, T0)
    const bob = readings.record(ROOT, 'bob', { ok: false, status: 418 }, T0 + 60e3)
    check('one refusal, then an odd answer: not two in a row, so no "No access" (as before)', bob && !readings.noAccessOf(bob.after) && bob.after.denied === 0)
  })
  await section('-- 2: a failure keeps the time of its last try; "Updated" only for a new reading --', async () => {
    const row1 = { name: 'w', session: { percent: 65 }, weekly: { percent: 33 } }
    check('a skipped reading is not called "Updated"', J(ex.updatedNote(row1, null, 'another window is reading it now.')) ===
      J({ text: 'Not updated: another window is reading it now.', tone: 'fail' }), J(ex.updatedNote(row1, null, 'another window is reading it now.')))
    check('a new reading still is', ex.updatedNote(row1).text === 'Updated: 5h 65%, W 33%')
    const n1 = readings.next(null, 'network', T0)
    const n2 = readings.next(n1, 'network', T0 + 30 * 60e3)
    check('the same kind again: since stays at the first, the last try is kept', n2.since === T0 && readings.triedAt(n2) === T0 + 30 * 60e3, J(n2))
    check('an entry from before has only since', readings.triedAt({ kind: 'network', since: 5, denied: 0 }) === 5)
    const rec = readings.record(ROOT, 'cid', { ok: false, status: 0, reason: 'network error' }, T0)
    readings.record(ROOT, 'cid', { ok: false, status: 0, reason: 'network error' }, T0 + 60e3)
    check('the shared file keeps the last try', rec && readings.readAll(ROOT).cid.at === T0 + 60e3 && readings.readAll(ROOT).cid.since === T0)
  })
  await section('-- 5: the idle live login\'s expired token is no failed reading --', async () => {
    const idle = readings.record(ROOT, 'dee', { ok: false, skipped: 'token-expired', reason: 'the sign-in has expired, and using Claude once will refresh it' }, T0)
    check('not recorded', idle && idle.after === null && !readings.readAll(ROOT).dee)
    readings.record(ROOT, 'eve', { ok: false, status: 0 }, T0)
    const kept = readings.record(ROOT, 'eve', { ok: false, skipped: 'token-expired' }, T0 + 60e3)
    check('and an earlier failure is neither cleared nor changed by it', kept && J(kept.after) === J(kept.before) && readings.readAll(ROOT).eve.at === T0)
    if (process.platform !== 'darwin') {
      const dir = path.join(ROOT, 'cfg')
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, '.credentials.json'), J({ claudeAiOauth: { accessToken: 'made-up-not-a-token', expiresAt: NOW - 60e3 } }))
      const res = await require('../lib/live').fetchUsage(dir)
      check('lib/live answers an expired live token as skipped (no request made)', res && res.ok === false && res.skipped === 'token-expired', J(res))
    }
  })
  await section('-- 9: figures too old while readings fail, and the skip reasons --', async () => {
    const fail = { kind: 'network', since: NOW - 3 * 86400e3, denied: 0 }
    check('weekly 97% while its readings fail: logged as weekly 97%', ex.skipReason(row('E', { weekly: lim(97), readFail: fail })) === 'weekly 97%',
      ex.skipReason(row('E', { weekly: lim(97), readFail: fail })))
    check('failing for long (stale): couldn\'t be read', ex.skipReason(row('D', { readFail: fail, stale: true })) === 'couldn\'t be read')
    check('failing a moment ago with room: not a reason to skip (it can be picked)', ex.skipReason(row('F', { readFail: fail })) === null)
    check('and switching passes the stale one over', !auto.hasRoom(row('D', { readFail: fail, stale: true }), 'session', 95, []) &&
      auto.pickAccount([row('L'), row('D', { readFail: fail, stale: true, session: lim(1) })], { exclude: 'L', kind: 'session' }) === null)
    check('failing, last good reading 31 min ago: too old', readings.tooOld(fail, NOW - 31 * 60e3, NOW))
    check('failing, last good reading 29 min ago: not yet', !readings.tooOld(fail, NOW - 29 * 60e3, NOW))
    check('not failing: never too old here', !readings.tooOld(null, NOW - 3 * 86400e3, NOW))
  })
  await section('-- 7: the early switch\'s "no room" agrees with the strip --', async () => {
    const B = row('B', { session: lim(78) })
    const C = row('C', { session: lim(95) })
    const strict = { early: 83, weekly: 95, models: ['claude-fable-5-2'] }
    check('no account to switch to early', auto.pickEarly([B, C], { ...strict, exclude: 'A' }) === null)
    check('but B is next at the limit (the strip)', ex.nextUp([row('A', { active: true, session: lim(85) }), B, C], { mode: 'switch', weekly: 95 }).main === 'B')
    check('the skip list judges by the early switch\'s test: B has no room to spare', ex.skippedText([B, C], strict) === 'Skipped: B (5-hour 78%), C (5-hour 95%)',
      ex.skippedText([B, C], strict))
    check('blocking counts every candidate: one not held back makes it "1 of 2"', ex.blockingShort([C, row('G')], { weekly: 95 }) === '5-hour limit on 1 of 2',
      ex.blockingShort([C, row('G')], { weekly: 95 }))
    check('and by the early test both are held: "on all"', ex.blockingShort([B, C], strict) === '5-hour limit on all')
    const notice = ex.noRoomNotice('A', 85, 'session', { label: 'B', now: true })
    check('the notice names B as next, not "no room"', notice === 'A reached 85% of its 5-hour limit. No other account has room to take its chats early, so work continues here until it runs out. B is next after that.', notice)
    check('with no account at all, the old words stay', /but no other account has room\. Work continues here until it runs out\. Room is back first on C, Sat 01:00\.$/.test(
      ex.noRoomNotice('A', 85, 'session', { label: 'C', when: 'Sat 01:00' })))
  })
  await section('-- 8: "Include Fable" off keeps one safety net --', async () => {
    const fable = (p, o) => row('B', { modelsOff: true, scoped: lim(p, { model: 'Fable' }), scopedAll: [lim(p, { model: 'Fable' })], ...(o || {}) })
    const others = [row('A', { session: lim(95) })]
    check('a Fable chat never moves onto B\'s used-up Fable limit', auto.pickAccount([...others, fable(100)], { exclude: 'A', kind: 'session', model: 'claude-fable-5-2' }) === null)
    check('at 97% it is still ignored (off)', auto.pickAccount([...others, fable(97)], { exclude: 'A', kind: 'session', model: 'claude-fable-5-2' }) === 'B')
    check('a chat on another model, or not known, ignores it', auto.pickAccount([...others, fable(100)], { exclude: 'A', kind: 'session', model: 'claude-opus-5-5' }) === 'B' &&
      auto.pickAccount([...others, fable(100)], { exclude: 'A', kind: 'session' }) === 'B')
    check('once reset, it may go there again', auto.pickAccount([...others, fable(100, { scopedAll: [{ percent: 100, resetsAt: new Date(NOW - 60e3).toISOString(), model: 'Fable' }] })],
      { exclude: 'A', kind: 'session', model: 'claude-fable-5-2' }) === 'B')
    check('pinned moves: the same', !auto.hasPinRoom(fable(100), 'session', 'claude-fable-5-2') && auto.hasPinRoom(fable(99), 'session', 'claude-fable-5-2'))
    check('the early switch: the same', auto.pickEarly([fable(100)], { early: 83, weekly: 95, models: ['claude-fable-5-2'] }) === null &&
      auto.pickEarly([fable(99)], { early: 83, weekly: 95, models: ['claude-fable-5-2'] }) === 'B')
    const at = auto.availableAt(fable(100), 'session', NOW, 95, 'claude-fable-5-2')
    check('and its room is back when that limit resets', at === Date.parse(fable(100).scopedAll[0].resetsAt), String(at))
    check('the log says why', ex.skipReason(fable(100), { models: ['claude-fable-5-2'] }) === 'Fable full')
  })
  await section('-- 4: keep alive\'s pause --', async () => {
    const since = NOW - 20 * 60e3
    const read = { fetchedAtMs: NOW - 5 * 60e3, session: { percent: 0, resetSince: true, resetsAt: null } }
    check('a pause from failed runs doesn\'t lift at an ordinary reading', auto.keepAliveLifts({ since, reason: 'x' }, read, NOW) === null)
    check('it lifts once a 5-hour session is open again (the account was used)', !!auto.keepAliveLifts({ since, reason: 'x' },
      { fetchedAtMs: NOW - 60e3, session: { percent: 12, resetsAt: new Date(NOW + 4 * 3600e3).toISOString() } }, NOW))
    check('a pause about readings lifts at a good reading', !!auto.keepAliveLifts({ since, reason: 'x', reading: true }, read, NOW) &&
      auto.keepAliveLifts({ since, reason: 'x', reading: true }, { ...read, readFail: { kind: 'network' } }, NOW) === null)
  })
  await section('-- 3: a closed "switches here next" strip comes back after another account was next --', async () => {
    const closed = { 'B:next': 'm:B', 'C:next': 'm:C', 'B:usage': 'other note' }
    check('B closed, C next now: B\'s close is dropped, C\'s kept', J(ex.staleNextCloses(closed, { main: 'C', pinned: null })) === J(['B:next']))
    check('none next: every close is dropped', J(ex.staleNextCloses(closed, { main: null, pinned: null })) === J(['B:next', 'C:next']))
  })
  await section('-- 10: the hover\'s first line --', async () => {
    check('a pinned window names its own account', /^Rav runs this window · 5-hour 42%/.test(ex.liveLine('Rav', { session: { percent: 42 }, fetchedAtMs: NOW }, NOW, { pinned: true })))
    check('an unsaved live login names none', /^This login is live/.test(ex.liveLine(null, { session: { percent: 5 } }, NOW)))
  })
  await section('-- 11: "Try again" checks the choice again --', async () => {
    const P = (name, o) => row(name, o)
    check('still room: the same account', J(auto.repick([P('A'), P('B')], 'B', { exclude: 'A', kind: 'session' })) === J({ to: 'B', changed: false }))
    check('now "No access": another is picked', J(auto.repick([P('A'), P('B', { noAccess: true }), P('C')], 'B', { exclude: 'A', kind: 'session' })) === J({ to: 'C', changed: true }))
    check('now full or gone: another is picked', auto.repick([P('A'), P('B', { session: lim(96) }), P('C')], 'B', { exclude: 'A' }).to === 'C' &&
      auto.repick([P('A'), P('C')], 'B', { exclude: 'A' }).to === 'C')
    check('none left: null', auto.repick([P('A'), P('B', { session: lim(96) })], 'B', { exclude: 'A' }).to === null)
    check('the early switch\'s rules for its own "Try again"', auto.repick([P('A'), P('B', { session: lim(78) }), P('C')], 'B', { exclude: 'A', early: 83 }).to === 'C')
  })
  await section('-- 14: group names, the page and the store --', async () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'media', 'accounts.js'), 'utf8')
    const m = /const GROUP_NAME_MAX = (\d+)/.exec(page)
    check('the page takes as long a name as the store keeps', !!m && Number(m[1]) === store.GROUP_NAME_MAX &&
      /maxlength: String\(GROUP_NAME_MAX\)/.test(page) && /g\.length > GROUP_NAME_MAX/.test(page) && !/g\.length > 40\b/.test(page))
    check('the store keeps 32 and refuses 33', store.cleanGroup('x'.repeat(32)) === 'x'.repeat(32) && store.cleanGroup('x'.repeat(33)) === null)
  })
}

run().then(() => {
  fs.rmSync(ROOT, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  if (failed) process.exitCode = 1
}, (e) => { console.error(e); process.exit(1) })
