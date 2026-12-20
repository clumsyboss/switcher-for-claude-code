require('./fake-security')

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const auto = require('../lib/autocontinue.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-autocontinue-'))
let n = 0
function chat(records) {
  const f = path.join(TMP, 'chat-' + (++n) + '.jsonl')
  fs.writeFileSync(f, records.map((r) => JSON.stringify(r)).join('\n') + '\n')
  return f
}
const at = (min) => new Date(Date.UTC(2026, 9, 16, 12, min)).toISOString()
const prompt = (text, min, mode) => ({ type: 'user', timestamp: at(min), permissionMode: mode || 'auto', message: { role: 'user', content: text } })
const toolUse = (min) => ({ type: 'assistant', timestamp: at(min), message: { content: [{ type: 'tool_use', id: 't' + min, name: 'Bash', input: {} }] } })
const toolResult = (min) => ({ type: 'user', timestamp: at(min), message: { content: [{ type: 'tool_result', tool_use_id: 't' + min, content: 'ok' }] } })
const reply = (text, min) => ({ type: 'assistant', timestamp: at(min), message: { content: [{ type: 'text', text }] } })
const limit = (text, min) => ({ type: 'assistant', uuid: 'stop-' + min, sessionId: 'sess-1', timestamp: at(min), isApiErrorMessage: true,
  error: 'rate_limit', entrypoint: 'claude-vscode', message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text }] } })
const meta = (type) => ({ type, timestamp: at(59) })
const peer = (body, min) => ({ type: 'user', isMeta: true, timestamp: at(min), origin: { kind: 'peer', name: auto.SENDER_NAME, body },
  message: { content: 'Another Claude session sent a message:\n<cross-session-message>\n' + body + '\n</cross-session-message>' } })

console.log('finding a stop')
{
  const f = chat([prompt('fix the tests', 1, 'acceptEdits'), toolUse(2), toolResult(3),
    limit("You've hit your session limit · resets 4:10pm (Asia/Dubai)", 4), meta('system'), meta('last-prompt'), meta('ai-title')])
  const s = auto.limitStop(f)
  check('a turn cut off by the session limit is a stop', s && s.id === 'stop-4' && s.kind === 'session' && s.sessionId === 'sess-1', JSON.stringify(s))
  check('with the chat\'s permission mode and when it happened', s && s.permissionMode === 'acceptEdits' && s.at === Date.parse(at(4)))
  check('the weekly limit is told apart', auto.limitStop(chat([prompt('x', 1), limit("You've hit your weekly limit · resets 5pm (Asia/Dubai)", 2)])).kind === 'weekly')
  check('so is a model\'s own limit', auto.limitStop(chat([prompt('x', 1),
    limit("You've hit your Fable limit. Switch to another model, or wait for the reset.", 2)])).kind === 'model')
  check('a chat that ended normally is not', auto.limitStop(chat([prompt('x', 1), reply('done', 2)])) === null)
  check('nor one where the user typed after the stop', auto.limitStop(chat([prompt('x', 1), limit('You\'ve hit your session limit', 2), prompt('continue', 3)])) === null)
  check('nor one the user interrupted', auto.limitStop(chat([prompt('x', 1), toolUse(2),
    { type: 'user', timestamp: at(3), message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }])) === null)
  const notes = (min) => ({ type: 'user', timestamp: at(min), message: { role: 'user', content: '<task-notification>\n<task-id>ad5e9db18511dc76d</task-id>\n</task-notification>' } })
  const stillStopped = auto.limitStop(chat([prompt('fix it', 1), toolUse(2), limit("You've hit your session limit · resets 5:50pm (Asia/Dubai)", 4),
    notes(5), notes(6), { type: 'user', isMeta: true, timestamp: at(7), message: { content: 'a note from Claude Code' } }, notes(8)]))
  check('background agents reporting back after a stop don\'t count as carrying on', stillStopped && stillStopped.id === 'stop-4', JSON.stringify(stillStopped))
  check('nor do Claude Code\'s own notes; but the user typing after them does', auto.limitStop(chat([prompt('x', 1),
    limit('You\'ve hit your session limit', 2), notes(3), prompt('Continue', 4)])) === null)
  check('nor one already sent a notice', auto.limitStop(chat([prompt('x', 1), limit('You\'ve hit your session limit', 2),
    peer(auto.noticeFor({ kind: 'session' }, 'reset'), 3)])) === null)
  check('a background agent reporting back that hit the limit again is still a stop', auto.limitStop(chat([prompt('x', 1),
    limit('You\'ve hit your session limit · resets 4:10pm', 2), prompt('<task-notification>done</task-notification>', 3),
    limit('You\'ve hit your session limit · resets 4:10pm', 4)])).id === 'stop-4')
  check('another kind of API error is not a limit stop', auto.limitStop(chat([prompt('x', 1),
    { ...limit('API Error: overloaded', 2), error: 'overloaded' }])) === null)
}

console.log('when it resets')
{
  const from = new Date(2026, 9, 16, 12, 3).getTime()
  const r = auto.parseReset('resets 4:10pm', from)
  check('"4:10pm" is later the same day', new Date(r).getHours() === 16 && new Date(r).getMinutes() === 10 && r > from)
  check('"5pm" works without minutes', new Date(auto.parseReset('resets 5pm', from)).getHours() === 17)
  check('a time already past is tomorrow', auto.parseReset('resets 9am', from) - from > 12 * 3600e3)
  const mon = auto.parseReset('resets Mon 12:00am', from)
  check('a weekday is the next one', new Date(mon).getDay() === 1 && mon > from && mon - from <= 7 * 86400e3)
  check('the older "usage limit reached|<epoch>" form', auto.parseReset('Claude AI usage limit reached|1792000000', from) === 1792000000 * 1000)
  check('no time, no guess', auto.parseReset("You've hit your Fable limit.", from) === null)
  const stop = { kind: 'session', text: 'resets 4:10pm', at: from }
  const own = new Date(from + 3600e3).toISOString()
  check('the account\'s own reset time wins over the notice', auto.resetFor(stop, { session: { resetsAt: own } }) === Date.parse(own))
  check('and the notice is used when the account has none', auto.resetFor(stop, null) === r)
}

console.log('only a fresh stop is handled without asking')
{
  const now = Date.now()
  check('a stop 5 minutes old is fresh', auto.isFresh({ at: now - 5 * 60e3 }, now) === true)
  check('a stop 10.5 hours old is not', auto.isFresh({ at: now - 10.5 * 3600e3 }, now) === false)
  check('nor one just over 10 minutes old', auto.isFresh({ at: now - auto.FRESH_MS - 1000 }, now) === false)
  check('nor one with no time', auto.isFresh({ at: null }, now) === false)
}

console.log('the 5-hour notice, as Claude Code writes it')
{
  const five = (t) => "You've hit your 5-hour limit · resets " + t + ' (Asia/Dubai)'
  check('"5-hour limit" is the 5-hour limit, not a model\'s weekly one', auto.kindOf(five('1:30pm')) === 'session')
  check('and so is "5 hour limit"', auto.kindOf("You've hit your 5 hour limit · resets 2am") === 'session')
  check('"session limit" still is', auto.kindOf("You've hit your session limit · resets 4:10pm") === 'session')
  check('a model\'s own limit is still the model one', auto.kindOf("You've hit your Fable limit · resets Mon 12:00am") === 'model')
  check('and the weekly one is weekly', auto.kindOf("You've hit your weekly limit · resets Mon 12:00am") === 'weekly')
  const from = Date.UTC(2026, 10, 24, 12 - 4, 51)
  const r1 = auto.parseReset(five('1:30pm'), from)
  check('"resets 1:30pm" written at 12:51 is 39 minutes later', r1 - from === 39 * 60e3, new Date(r1).toISOString())
  const r2 = auto.parseReset(five('2am'), from)
  check('"resets 2am" written at 12:51 is 2am the next day', r2 === Date.UTC(2026, 10, 25, 2 - 4, 0), new Date(r2).toISOString())
  const late = Date.UTC(2026, 10, 24, 23 - 4, 10)
  const r3 = auto.parseReset(five('3:30am'), late)
  check('"resets 3:30am" written at 11:10pm is 3:30am the next day', r3 - late === (4 * 60 + 20) * 60e3, new Date(r3).toISOString())
  const stop = { kind: auto.kindOf(five('1:30pm')), text: five('1:30pm'), at: from }
  check('with no figures of the account\'s own, the reset is the notice\'s, not days ahead', auto.resetFor(stop, null) === r1)
}

console.log('the reset is read on the clock of the time zone the notice names')
{
  const ny = Date.UTC(2026, 10, 24, 15, 0)
  const r = auto.parseReset("You've hit your 5-hour limit · resets 4:10pm (America/New_York)", ny)
  check('"resets 4:10pm (America/New_York)" is 4:10pm there', r === Date.UTC(2026, 10, 24, 21, 10), new Date(r).toISOString())
  check('a zone without a region part works too', auto.parseReset('resets 4:10pm (UTC)', ny) === Date.UTC(2026, 10, 24, 16, 10))
  const london = auto.parseReset('resets 3am (Europe/London)', Date.UTC(2026, 9, 24, 23, 0))
  check('across a summer-time change, the clock time is the one after it', london === Date.UTC(2026, 9, 25, 3, 0), new Date(london).toISOString())
  const mon = auto.parseReset("You've hit your weekly limit · resets Mon 12:00am (Asia/Dubai)", Date.UTC(2026, 10, 22, 21, 0))
  check('a weekday is the zone\'s own weekday', mon === Date.UTC(2026, 10, 29, 20, 0), new Date(mon).toISOString())
  const from = new Date(2026, 10, 24, 12, 3).getTime()
  check('a zone this PC doesn\'t know: read on this PC\'s clock, as before',
    auto.parseReset('resets 4:10pm (Mars/Olympus_Mons)', from) === auto.parseReset('resets 4:10pm', from))
}

console.log('which account to switch to')
{
  const row = (name, s, w, extra) => ({ name, session: s === null ? null : { percent: s }, weekly: w === null ? null : { percent: w }, ...extra })
  const rows = [row('stopped', 100, 40), row('busy', 92, 10), row('full-week', 5, 96), row('roomy', 20, 30), row('roomier', 5, 50),
    row('expired', 0, 0, { needsLogin: true }), row('unknown', null, null)]
  check('the one with the most room, never the one that stopped', auto.pickAccount(rows, { exclude: 'stopped', kind: 'session' }) === 'roomy')
  check('accounts near their limits, signed out or without figures are skipped',
    !['busy', 'full-week', 'expired', 'unknown'].includes(auto.pickAccount(rows, { exclude: 'stopped' })))
  check('in the user\'s order, the first with room', auto.pickAccount(rows, { exclude: 'stopped', pick: 'order', order: ['busy', 'roomier', 'roomy'] }) === 'roomier')
  check('accounts left out of the order are never used', auto.pickAccount(rows, { exclude: 'stopped', pick: 'order', order: ['busy', 'full-week'] }) === null)
  check('an account just past its reset counts as empty', auto.hasRoom({ session: { percent: 100, resetSince: true }, weekly: { percent: 10 } }, 'session'))
  check('a model\'s own limit counts for a model stop', !auto.hasRoom({ session: { percent: 5 }, weekly: { percent: 5 }, scoped: { percent: 99 } }, 'model'))

  const ready = (names) => (n) => names.includes(n)
  check('a pinned chat moves to the account with the most room among those with a pinning login',
    auto.pickPinnedMove(rows, { exclude: 'stopped', kind: 'session', ready: ready(['roomy', 'roomier', 'stopped']) }) === 'roomy' &&
    auto.pickPinnedMove(rows, { exclude: 'stopped', kind: 'session', ready: ready(['roomier']) }) === 'roomier')
  check('an account without a working pinning login is never chosen, however much room it has',
    auto.pickPinnedMove(rows, { exclude: 'stopped', kind: 'session', ready: ready(['expired', 'unknown']) }) === null &&
    auto.pickPinnedMove(rows, { exclude: 'stopped', kind: 'session' }) === null &&
    auto.pickPinnedMove(rows, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['roomier', 'roomy'], ready: ready(['roomy']) }) === 'roomy' &&
    auto.pickPinnedMove(rows, { exclude: 'stopped', kind: 'session', pick: 'least', ready: ready(['roomy']) }) === 'roomy')
  check('never the account that stopped, even with a pinning login', auto.pickPinnedMove([row('stopped', 5, 5)], { exclude: 'stopped', ready: () => true }) === null)
  check('a pinned move follows the user\'s order', auto.pickPinnedMove(rows, { exclude: 'stopped', pick: 'order', order: ['roomier', 'roomy'], ready: ready(['roomy', 'roomier']) }) === 'roomier')
  check('an account the chat moved away from in this stretch is left out', auto.pickPinnedMove(rows, { exclude: 'stopped', ready: ready(['roomy', 'roomier']), avoid: ['roomy'] }) === 'roomier')

  {
    const all = () => true
    const pr = [row('stopped', 100, 40), row('fresh', 10, 10), row('spent', 20, 95), row('half', 60, 30)]
    check('pinned, the most limit: the least used account', auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'room', ready: all }) === 'fresh')
    check('pinned, the least limit left: the most used account that isn\'t used up (95% weekly counts as 95% used)',
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'least', ready: all }) === 'spent' &&
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'least', ready: all, avoid: ['spent'] }) === 'half')
    check('pinned, my order: the first in the order that isn\'t used up, even at 95% of its week',
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['spent', 'fresh', 'half'], ready: all }) === 'spent' &&
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['half', 'spent'], ready: all }) === 'half')
    check('pinned, my order: an account it doesn\'t name yet (new with a pinning login) comes after the ones it names',
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['spent'], ready: all, avoid: ['spent'] }) === 'fresh' &&
      JSON.stringify(auto.pinnedOrder(['half', 'gone', 'half'], ['fresh', 'spent', 'half'])) === '["half","fresh","spent"]')
    check('pinned, my order: an account without a pinning login is never in the order and never picked, even first in it',
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['fresh', 'half'], ready: (n) => n !== 'fresh' }) === 'half' &&
      !auto.pinnedOrder(['fresh', 'half'], ['half', 'spent']).includes('fresh'))
    check('pinned, an account switched off is never picked: not the most limit, not the first in my order, not the least limit left',
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'room', ready: all, off: ['fresh'] }) === 'half' &&
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['spent', 'fresh', 'half'], ready: all, off: ['spent'] }) === 'fresh' &&
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'least', ready: all, off: ['spent'] }) === 'half' &&
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['spent', 'fresh', 'half'], ready: all, off: [] }) === 'spent' &&
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['spent'], ready: all }) === 'spent')
    check('pinned, an account the order does not name yet is still on when others are off, and all switched off means no move',
      auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: 'order', order: ['spent'], ready: all, off: ['spent'] }) === 'fresh' &&
      ['room', 'order', 'least'].every((p) => auto.pickPinnedMove(pr, { exclude: 'stopped', kind: 'session', pick: p, order: ['spent', 'fresh', 'half'], ready: all, off: ['fresh', 'spent', 'half'] }) === null))
    const at = (s, w, extra) => ({ name: 'x', session: s === null ? null : { percent: s }, weekly: w === null ? null : { percent: w }, ...extra })
    check('a pinned move uses an account until 98% of its 5-hour and weekly limits', auto.hasPinRoom(at(97, 97), 'session') && auto.hasPinRoom(at(95, 10), 'weekly') &&
      !auto.hasPinRoom(at(98, 10), 'session') && !auto.hasPinRoom(at(10, 98), 'session') && auto.PIN_ROOM_MAX === 98)
    check('and of the model\'s own limit for a model stop', auto.hasPinRoom(at(10, 10, { scoped: { percent: 97 } }), 'model') &&
      !auto.hasPinRoom(at(10, 10, { scoped: { percent: 98 } }), 'model'))
    check('switching the active account keeps its 90% rule', !auto.hasRoom(at(90, 10), 'session') && !auto.hasRoom(at(10, 90), 'session') &&
      auto.pickAccount([row('stopped', 100, 0), row('spent', 20, 95)], { exclude: 'stopped', kind: 'session' }) === null &&
      auto.pickAccount([row('stopped', 100, 0), row('spent', 20, 95)], { exclude: 'stopped', kind: 'session', pick: 'order', order: ['spent'] }) === null)
    check('figures marked old or missing, or a signed-out account, still mean no for a pinned move',
      !auto.hasPinRoom(at(5, 5, { stale: true }), 'session') && !auto.hasPinRoom(at(null, null), 'session') && !auto.hasPinRoom(at(5, 5, { needsLogin: true }), 'session') &&
      auto.pickPinnedMove([row('stopped', 100, 0), row('old', 5, 5, { stale: true }), row('blank', null, null)], { exclude: 'stopped', kind: 'session', pick: 'least', ready: all }) === null)
  }
  {
    const t = Date.now()
    const stops = {
      a: { chat: 'c1', account: 'one', movedTo: 'two', resetAt: t + 3600e3 },
      b: { chat: 'c1', account: 'old', movedTo: 'one', resetAt: t - 60e3 },
      c: { chat: 'c2', account: 'other', movedTo: 'one', resetAt: t + 3600e3 },
      d: { chat: 'c1', account: 'three', resetAt: t + 3600e3 },
      e: { chat: 'c1', account: 'nores', movedTo: 'one', at: t - 60e3 },
    }
    check('moved away from: only this chat\'s moves whose limit hasn\'t reset', JSON.stringify(auto.movedAwayFrom(stops, 'c1', t)) === '["one","nores"]', JSON.stringify(auto.movedAwayFrom(stops, 'c1', t)))
  }

  const now = Date.now()
  const iso = (ms) => new Date(now + ms).toISOString()
  const full = (name, resetIn) => ({ name, session: { percent: 100, resetsAt: iso(resetIn) }, weekly: { percent: 30 } })
  const all = [full('one', 20 * 60e3), full('two', 90 * 60e3), full('three', 4 * 3600e3)]
  const next = auto.nextAvailable(all, { exclude: 'three', stoppedAt: now + 4 * 3600e3, kind: 'session', now })
  check('with no account free, the one that resets first is next, even another one', next && next.name === 'one' && next.at === now + 20 * 60e3)
  check('in the user\'s order, only accounts in it count', auto.nextAvailable(all, { exclude: 'three', stoppedAt: now + 4 * 3600e3,
    kind: 'session', pick: 'order', order: ['two', 'three'], now }).name === 'two')
  check('and the stopped account itself, when it resets first', auto.nextAvailable(all, { exclude: 'three', stoppedAt: now + 5 * 60e3,
    kind: 'session', now }).name === 'three')
  check('an account full for the week waits for its weekly reset', auto.availableAt({ session: { percent: 10 },
    weekly: { percent: 99, resetsAt: iso(2 * 86400e3) } }, 'session', now) === now + 2 * 86400e3)
}

console.log('switching early, before anything stops')
{
  const row = (name, s, w) => ({ name, session: { percent: s }, weekly: { percent: w } })
  check('off unless a share is chosen, and only 50-90%', auto.cleanSettings({}).early === null && auto.cleanSettings({ early: 80 }).early === 80 &&
    auto.cleanSettings({ early: 49 }).early === null && auto.cleanSettings({ early: 91 }).early === null && auto.cleanSettings({ early: 80.5 }).early === null)
  check('the 5-hour limit triggers at the chosen share', auto.earlyTrigger(row('live', 80, 10), 80) === 'session' && auto.earlyTrigger(row('live', 79, 10), 80) === null)
  check('the weekly limit triggers on its own at 95%', auto.earlyTrigger(row('live', 20, 95), 80) === 'weekly' && auto.earlyTrigger(row('live', 20, 94), 80) === null)
  check('the 5-hour limit is checked first', auto.earlyTrigger(row('live', 85, 97), 80) === 'session')
  check('and nothing triggers without a share', auto.earlyTrigger(row('live', 99, 99), null) === null)
  const rows = [row('live', 85, 30), row('close', 72, 10), row('roomy', 30, 40), row('weekly-tight', 5, 91)]
  check('the next account must be well under the share (here, under 70%)', auto.pickEarly(rows, { exclude: 'live', kind: 'session', early: 80 }) === 'roomy')
  check('and never one at 90% of its week or more', !auto.hasRoom(row('x', 5, 90), 'session') && auto.hasRoom(row('x', 5, 89), 'session'))
  check('none qualifying means no early switch', auto.pickEarly([row('live', 85, 30), row('close', 75, 10)], { exclude: 'live', kind: 'session', early: 80 }) === null)
  check('in the user\'s order, the first that qualifies', auto.pickEarly([row('live', 85, 30), row('close', 72, 10), row('a', 40, 10), row('b', 10, 10)],
    { exclude: 'live', kind: 'session', early: 80, pick: 'order', order: ['close', 'a', 'b'] }) === 'a')

  check('the weekly share triggers where it is set', auto.earlyTrigger(row('live', 20, 98), 80, 98) === 'weekly' &&
    auto.earlyTrigger(row('live', 20, 97), 80, 98) === null && auto.earlyTrigger(row('live', 20, 90), 80, 90) === 'weekly' &&
    auto.earlyTrigger(row('live', 20, 89), 80, 90) === null)
  check('unset (or out of range) it is 95', auto.earlyTrigger(row('live', 20, 95), 80, undefined) === 'weekly' &&
    auto.earlyTrigger(row('live', 20, 94), 80, 120) === null && auto.EARLY_WEEKLY === 95 && auto.WEEKLY_MIN === 90 && auto.WEEKLY_MAX === 100)
  check('100 never switches early for the week, even at 100%; the 5-hour share still does',
    auto.earlyTrigger(row('live', 20, 99), 80, 100) === null && auto.earlyTrigger(row('live', 20, 100), 80, 100) === null &&
    auto.earlyTrigger(row('live', 85, 100), 80, 100) === 'session')
  check('the target rule: the week under the share minus 5 (95 -> 90, 98 -> 93, 100 -> 95)',
    auto.targetWeeklyMax(95) === 90 && auto.targetWeeklyMax(98) === 93 && auto.targetWeeklyMax(100) === 95 && auto.targetWeeklyMax(undefined) === 90 &&
    auto.hasRoom(row('x', 5, 89), 'session', 95) && !auto.hasRoom(row('x', 5, 90), 'session', 95) &&
    auto.hasRoom(row('x', 5, 92), 'session', 98) && !auto.hasRoom(row('x', 5, 93), 'session', 98) &&
    auto.hasRoom(row('x', 5, 94), 'session', 100) && !auto.hasRoom(row('x', 5, 95), 'session', 100))
  const wk = [row('stopped', 100, 30), row('w92', 10, 92), row('w94', 20, 94)]
  check('and switches at a limit and early follow it', auto.pickAccount(wk, { exclude: 'stopped', kind: 'session' }) === null &&
    auto.pickAccount(wk, { exclude: 'stopped', kind: 'session', weekly: 98 }) === 'w92' &&
    auto.pickAccount(wk, { exclude: 'stopped', kind: 'session', weekly: 100, pick: 'order', order: ['w94', 'w92'] }) === 'w94' &&
    auto.pickEarly(wk, { exclude: 'stopped', kind: 'session', early: 80, weekly: 95 }) === null &&
    auto.pickEarly(wk, { exclude: 'stopped', kind: 'session', early: 80, weekly: 100 }) === 'w92')
}

console.log('pinned chats moving early')
{
  const row = (name, s, w) => ({ name, session: { percent: s }, weekly: { percent: w } })
  const all = () => true
  const rows = [row('home', 86, 30), row('close', 72, 10), row('roomy', 30, 40), row('w91', 5, 91), row('w94', 5, 94)]
  const o = (extra) => ({ exclude: 'home', kind: 'session', early: 80, weekly: 95, ready: all, ...extra })
  check('the target is well under the share: its 5 hours under the share minus 10 (here 70%), its week under the weekly share minus 5',
    auto.pickPinnedEarly(rows, o()) === 'roomy' && auto.pickPinnedEarly(rows, o({ pick: 'least' })) === 'roomy' &&
    auto.pickPinnedEarly(rows, o({ pick: 'order', order: ['close', 'w91', 'roomy'] })) === 'roomy' &&
    auto.pickPinnedMove(rows, o({ pick: 'order', order: ['close', 'w91', 'roomy'] })) === 'close')
  check('early, an account switched off for pinned chats is never picked, whatever the "using" choice; all switched off means no move',
    auto.pickPinnedEarly(rows, o({ off: ['roomy'] })) === null && auto.pickPinnedEarly(rows, o({ pick: 'least', off: ['roomy'] })) === null &&
    auto.pickPinnedEarly(rows, o({ pick: 'order', order: ['roomy'], off: ['roomy'] })) === null &&
    auto.pickPinnedEarly(rows, o({ weekly: 100, off: ['roomy'] })) === 'w91' && auto.pickPinnedEarly(rows, o({ weekly: 100, pick: 'least', off: ['w94'] })) === 'w91' &&
    auto.pickPinnedEarly(rows, o({ weekly: 100, pick: 'least', off: ['w94', 'w91'] })) === 'roomy' &&
    auto.pickPinnedEarly(rows, o({ weekly: 100, pick: 'order', order: ['w94', 'roomy'], off: ['w94'] })) === 'roomy' &&
    auto.pickPinnedEarly(rows, o({ weekly: 100, pick: 'order', order: ['w94', 'roomy'], off: ['w94', 'roomy', 'w91'] })) === null)
  check('with the weekly share at 100 an account at 94% of its week can take it; at 98 one at 91%',
    auto.pickPinnedEarly(rows, o({ weekly: 100, pick: 'order', order: ['w94', 'roomy'] })) === 'w94' &&
    auto.pickPinnedEarly(rows, o({ weekly: 98, pick: 'order', order: ['w94', 'w91', 'roomy'] })) === 'w91')
  check('the pinned "using" choice decides among those that qualify', auto.pickPinnedEarly(rows, o({ weekly: 100 })) === 'roomy' &&
    auto.pickPinnedEarly(rows, o({ weekly: 100, pick: 'least' })) === 'w94')
  check('never back to an account it moved away from, never without a pinning login, never the account it is on',
    auto.pickPinnedEarly(rows, o({ avoid: ['roomy'] })) === null && auto.pickPinnedEarly(rows, o({ ready: (n) => n !== 'roomy' })) === null &&
    auto.pickPinnedEarly([row('home', 10, 10)], o()) === null)
  check('figures marked old or missing mean no', auto.pickPinnedEarly([row('home', 90, 10), { ...row('old', 5, 5), stale: true }, { name: 'blank' }], o()) === null)
}

console.log('the notice and its sender')
{
  const reset = auto.noticeFor({ kind: 'session' }, 'reset')
  const switched = auto.noticeFor({ kind: 'weekly' }, 'switched')
  check('it says it is automatic, on the user\'s behalf, and that the user didn\'t stop it',
    reset.startsWith(auto.NOTICE_MARK) && /on the user's behalf/.test(reset) && /not by the user/.test(reset))
  check('it says the limit reset, or that the account was switched', /has now reset/.test(reset) && /switched Claude Code to another/.test(switched))
  check('and asks only to continue the chat\'s own task', /continue the task from where you stopped/.test(reset) && !/new task/i.test(reset))
  check('its first line stands on its own, for the panel\'s preview', reset.split('\n')[0].length > 40 && reset.split('\n')[0].endsWith('not by the user.'))
  const args = auto.senderArgs('drive-ui-73', reset)
  const val = (flag) => args[args.indexOf(flag) + 1]
  check('the sender can only list sessions and send a message', val('--tools') === 'ListAgents,SendMessage' && val('--allowedTools') === 'ListAgents,SendMessage')
  check('on the cheapest model, saving nothing, with no hooks and no MCP servers', val('--model') === 'haiku' &&
    args.includes('--no-session-persistence') && JSON.parse(val('--settings')).disableAllHooks === true && args.includes('--strict-mcp-config'))
  check('it never skips permission checks', !args.some((a) => /bypass|dangerously/i.test(a)))
  check('it names itself, and the chat it writes to', val('--name') === auto.SENDER_NAME && args[1].includes('"drive-ui-73"') && args[1].includes(reset))
  check('a chat that skips permission prompts is not sent one (it would hold it)', !auto.canReceive('bypassPermissions') && auto.canReceive('auto'))
}

console.log('what the chat did with it')
{
  const base = [prompt('fix the tests', 1), limit('You\'ve hit your session limit', 2), peer(auto.noticeFor({ kind: 'session' }, 'reset'), 3)]
  check('not read yet', auto.afterNotice(chat(base)) === 'pending')
  check('went back to work', auto.afterNotice(chat(base.concat([toolUse(4), toolResult(5)]))) === 'continued')
  check('wrote at length (a writing task)', auto.afterNotice(chat(base.concat([reply('x'.repeat(700), 4)]))) === 'continued')
  check('only answered', auto.afterNotice(chat(base.concat([reply('This came from another session, so I will wait for you.', 4)]))) === 'replied')
  check('hit the limit again', auto.afterNotice(chat(base.concat([limit('You\'ve hit your session limit', 4)]))) === 'limited')
  const t = chat(base.concat([reply('I will wait for you.', 4), prompt(auto.TRUST_PROMPT, 5), reply('Understood.', 6)]))
  check('the user\'s trust prompt, once answered, is seen', auto.trusted(t, Date.parse(at(4))))
  check('but not one sent before the fallback was offered', !auto.trusted(t, Date.parse(at(30))))
  check('the trust prompt covers only these notices, only to continue', /only those notices/.test(auto.TRUST_PROMPT) && /continue/.test(auto.TRUST_PROMPT))
}

console.log('settings and shared state')
{
  check('the default is on, asking first', JSON.stringify(auto.cleanSettings(undefined)) === JSON.stringify({ mode: 'ask', pick: 'room', order: [], early: null, pinned: 'move' }))
  check('unknown values and invalid names are dropped', JSON.stringify(auto.cleanSettings({ mode: 'always', pick: 'random', order: ['ok', '../x', 'ok', 5], pinned: 'fly' })) ===
    JSON.stringify({ mode: 'ask', pick: 'room', order: ['ok'], early: null, pinned: 'move' }))
  check('pinned chats have their own choice: move (the default, also for an old settings file), ask, wait or do nothing',
    auto.cleanSettings({ mode: 'switch', pick: 'room', order: [], early: null }).pinned === 'move' &&
    ['move', 'ask', 'wait', 'off'].every((p) => auto.cleanSettings({ pinned: p }).pinned === p) && auto.cleanSettings({ mode: 'off', pinned: 'ask' }).mode === 'off')
  check('settings from before 1.7 (no choice for pinned chats) keep what the main mode did for them: Do nothing, Wait and Ask stay, Switch moves',
    auto.cleanSettings({ mode: 'off' }).pinned === 'off' && auto.cleanSettings({ mode: 'ask' }).pinned === 'ask' &&
    auto.cleanSettings({ mode: 'wait' }).pinned === 'wait' && auto.cleanSettings({ mode: 'switch' }).pinned === 'move' &&
    ['move', 'ask', 'wait', 'off'].every((p) => auto.cleanSettings({ mode: 'off', pinned: p }).pinned === p))
  const R = path.join(TMP, 'root')
  fs.mkdirSync(R, { recursive: true })
  const e = { id: 'stop-1', title: 'A chat', state: 'new' }
  check('one window claims a stop', auto.claim(R, e) === true)
  check('and no other window can', auto.claim(R, e) === false)
  check('its state changes are shared', auto.mark(R, 'stop-1', { state: 'waiting' }) && auto.readState(R).stops['stop-1'].state === 'waiting')
  auto.updateState(R, (s) => { s.stops.old = { id: 'old', at: Date.now() - 4 * 86400e3 } })
  check('stops older than a few days are forgotten', !auto.readState(R).stops.old && !!auto.readState(R).stops['stop-1'])
  auto.updateState(R, (s) => { s.early = { lastAt: 123, handled: { 'work@x': 456 } } })
  check('the early-switch record is kept, so its cooldown and "Not Now" hold across windows',
    auto.readState(R).early.lastAt === 123 && auto.readState(R).early.handled['work@x'] === 456)
  if (process.platform !== 'win32') check('the state file is private (0600)', (fs.statSync(auto.statePath(R)).mode & 0o777) === 0o600)
}

console.log('\nthe model room check: every per-model limit, the chat\'s own model')
{
  const lim = (p, model) => ({ percent: p, resetSince: false, resetsAt: '2026-10-20T00:00:00Z', ...(model ? { model } : {}) })
  const acct = (name, fable, opus) => {
    const all = [lim(fable, 'Fable'), lim(opus, 'Opus')].sort((a, b) => b.percent - a.percent)
    return { name, session: lim(20), weekly: lim(30), scoped: all[0], scopedAll: all }
  }
  const fableFull = acct('fable-full', 99, 10)
  const opusFull = acct('opus-full', 10, 99)
  const ready = () => true
  check('a model is matched by its family word, from an id, a display name or a notice',
    auto.modelFamily('claude-opus-5-5[1m]') === 'opus' && auto.modelFamily('Fable') === 'fable' && auto.modelFamily('claude-sonnet-5-5') === 'sonnet' &&
    auto.modelFamily('scoped') === null && auto.modelOfNotice('You\'ve hit your Opus limit · resets Mon 1am') === 'opus' && auto.modelOfNotice('usage limit reached') === null)
  check('the stop keeps the model its notice names',
    auto.limitStop(chat([prompt('go', 1), limit('You\'ve hit your Opus limit · resets 5pm', 2)])).model === 'opus')
  check('an Opus stop has room on an account at 99% Fable but 10% Opus; a Fable stop does not',
    auto.hasPinRoom(fableFull, 'model', 'opus') === true && auto.hasPinRoom(fableFull, 'model', 'fable') === false &&
    auto.hasRoom(fableFull, 'model', 95, 'opus') === true && auto.hasRoom(fableFull, 'model', 95, 'fable') === false)
  check('so a pinned Fable chat at its Fable limit moves to the account with Fable left, an Opus chat to the one with Opus left',
    auto.pickPinnedMove([fableFull, opusFull], { kind: 'model', model: 'fable', ready }) === 'opus-full' &&
    auto.pickPinnedMove([fableFull, opusFull], { kind: 'model', model: 'opus', ready }) === 'fable-full')
  check('a chat whose model has no limit of its own on that plan goes by the 5-hour and weekly figures only',
    auto.hasPinRoom(fableFull, 'model', 'haiku') === true && auto.scopedFor(fableFull, 'haiku') === null)
  check('a model not known: the fullest per-model figure, whatever stopped the chat',
    auto.hasPinRoom(fableFull, 'model', null) === false && auto.hasPinRoom(opusFull, 'session', null) === false &&
    auto.hasPinRoom(acct('both-low', 20, 10), 'session', null) === true)
  check('a pinned Fable chat stopped at its 5-hour limit still never moves to an account with Fable used up',
    auto.pickPinnedMove([fableFull, opusFull], { kind: 'session', model: 'claude-fable-5-2', ready }) === 'opus-full')
  check('the reset of a model stop is that model\'s own',
    auto.resetFor({ kind: 'model', model: 'opus', at: 0, text: '' }, { ...fableFull, scopedAll: [lim(99, 'Fable'), { ...lim(10, 'Opus'), resetsAt: '2026-10-22T00:00:00Z' }] }) === Date.parse('2026-10-22T00:00:00Z'))
  check('early: a pinned chat\'s own model figure at the weekly share moves it early, another model\'s does not',
    auto.earlyTrigger(fableFull, 80, 95, 'fable') === 'model' && auto.earlyTrigger(fableFull, 80, 95, 'opus') === null &&
    auto.earlyTrigger(fableFull, 80, 95, [null]) === 'model' && auto.earlyTrigger(fableFull, 80, 95) === null)
  check('early: only to an account well under the weekly share on the chat\'s model',
    auto.pickPinnedEarly([fableFull, acct('both-high', 92, 92), opusFull], { kind: 'model', model: 'fable', early: 80, weekly: 95, ready }) === 'opus-full' &&
    auto.pickPinnedEarly([fableFull, acct('both-high', 92, 92)], { kind: 'model', model: 'fable', early: 80, weekly: 95, ready }) === null)
}

console.log('\nmove labels')
{
  const row = (name) => ({ name, session: { percent: 10 }, weekly: { percent: 10 } })
  const rows = [row('plain'), row('fable-acct'), row('both')]
  const labels = { 'fable-acct': ['Fable'], both: ['Fable', 'Client work'] }
  const ready = () => true
  const pick = (chatLabels, extra) => auto.pickPinnedMove(rows, { kind: 'session', ready, labels, chatLabels, pick: 'order', order: ['plain', 'fable-acct', 'both'], ...(extra || {}) })
  check('labels are tidied, the same one twice once, at most 12',
    JSON.stringify(auto.cleanLabels([' Fable ', 'fable', 'Client   work', '', 7, 'x'.repeat(25)])) === '["Fable","Client work"]' &&
    auto.cleanLabels(Array.from({ length: 20 }, (_, i) => 'L' + i)).length === 12)
  check('an account with no label takes a pinned chat with no label', auto.labelsFit([], []) === true && pick([]) === 'plain')
  check('an account with labels takes only chats sharing one of them',
    auto.labelsFit(['Fable'], []) === false && auto.labelsFit(['Fable'], ['Opus']) === false && pick(['Client work']) === 'both')
  check('a labelled chat never goes to an account with no label (it waits instead)',
    auto.labelsFit([], ['Fable']) === false && pick(['Fable']) === 'fable-acct' && pick(['Nobody has this']) === null)
  check('one matching label is enough, whatever its case', auto.labelsFit(['Fable', 'Opus'], ['opus', 'Other']) === true)
  check('then the on/off switches, the order and the room still apply',
    pick(['Fable'], { off: ['fable-acct'] }) === 'both' && pick(['Fable'], { order: ['both', 'fable-acct'] }) === 'both' &&
    auto.pickPinnedMove([row('plain'), { ...row('fable-acct'), session: { percent: 99 } }, row('both')], { kind: 'session', ready, labels, chatLabels: ['Fable'], pick: 'order', order: ['fable-acct', 'both'] }) === 'both')
  check('without labels given, picking is as before', auto.pickPinnedMove(rows, { kind: 'session', ready, pick: 'order', order: ['fable-acct'] }) === 'fable-acct')
}

console.log('\nwhen a stop no longer holds its chat (1.7.1, C2 and C8)')
{
  const notice = peer(auto.noticeFor({ kind: 'session' }, 'reset'), 22)
  const f = chat([prompt('fix it', 10), toolUse(11), limit('You have hit your session limit', 12)])
  check('a stop nobody has written past still holds the chat', auto.promptSince(f, 'stop-12') === false)
  const bg = chat([prompt('fix it', 10), limit('You have hit your session limit', 12), { type: 'user', isMeta: true, timestamp: at(13), message: { content: 'x' } },
    { type: 'user', timestamp: at(14), message: { content: '<task-notification>done</task-notification>' } }, limit('You have hit your session limit', 15)])
  check('background notes and a later stop are the same episode', auto.promptSince(bg, 'stop-12') === false)
  const typed = chat([prompt('fix it', 10), limit('You have hit your session limit', 12), prompt('continue', 20), toolUse(21), limit('You have hit your session limit', 30)])
  check('a prompt of the person after it ends the episode (they carried on by hand)', auto.promptSince(typed, 'stop-12') === true)
  const ours = chat([prompt('fix it', 10), limit('You have hit your session limit', 12), notice, reply('ok', 23), prompt(auto.TRUST_PROMPT, 24), reply('Understood.', 25)])
  check('Switcher\'s notice and the trust prompt are not the person carrying on', auto.promptSince(ours, 'stop-12') === false)
  check('a stop no longer in the file counts as over', auto.promptSince(f, 'stop-99') === true)
  check('a file that can\'t be read says nothing (the stop still holds)', auto.promptSince(f + '.missing', 'stop-12') === false)
  check('a stop pushed out of the tail, with no prompt of the person after its time, still holds',
    auto.promptSince(bg, 'stop-1', Date.parse(at(11))) === false)
  check('a stop pushed out of the tail, with a prompt of the person after its time, is over',
    auto.promptSince(typed, 'stop-1', Date.parse(at(15))) === true && auto.promptSince(typed, 'stop-1', Date.parse(at(25))) === false)
  const t = Date.parse(at(24))
  check('after the trust prompt, a short answer is not work', auto.workedSince(ours, t) === false)
  const worked = chat([prompt('fix it', 10), limit('You have hit your session limit', 12), notice, prompt(auto.TRUST_PROMPT, 24), reply('Understood.', 25), toolUse(26)])
  check('a tool used since the trust prompt is the chat back at work', auto.workedSince(worked, t) === true)
  check('a tool used before the trust prompt is not', auto.workedSince(chat([toolUse(5), prompt(auto.TRUST_PROMPT, 24), reply('Understood.', 25)]), t) === false)
}

console.log('\nmoving early when an account fills fast (1.7.1)')
{
  const now = Date.now()
  const row = (s, pace, extra) => ({ name: 'a', session: { percent: s, resetSince: false, resetsAt: new Date(now + 3 * 3600e3).toISOString() },
    weekly: { percent: 30, resetSince: false, resetsAt: new Date(now + 4 * 86400e3).toISOString() }, pace: { session: pace, weekly: 0 }, fetchedAtMs: now - 10e3, ...(extra || {}) })
  const h = 3 * 60e3
  check('under the share and filling 8% a minute: 78% reaches 100% within 3 minutes, so early', auto.earlyTrigger(row(78, 8), 80) === null && auto.paceTrigger(row(78, 8), { horizonMs: h, now }) === 'session')
  check('filling 2% a minute: not yet', auto.paceTrigger(row(78, 2), { horizonMs: h, now }) === null)
  check('no pace known: only the share counts', auto.paceTrigger(row(95, null), { horizonMs: h, now }) === null)
  check('not when the limit resets before then', auto.paceTrigger(row(78, 8, { session: { percent: 78, resetSince: false, resetsAt: new Date(now + 60e3).toISOString() } }), { horizonMs: h, now }) === null)
  check('not on figures marked old, nor on a reading long past', auto.paceTrigger(row(78, 8, { stale: true }), { horizonMs: h, now }) === null &&
    auto.paceTrigger(row(78, 8, { fetchedAtMs: now - 10 * 60e3 }), { horizonMs: h, now }) === null)
  const wk = { ...row(10, 0), weekly: { percent: 97, resetSince: false, resetsAt: new Date(now + 86400e3).toISOString() }, pace: { session: 0, weekly: 2 } }
  check('the week too, with the weekly share under 100; never with it at 100', auto.paceTrigger(wk, { horizonMs: h, now, weekly: 99 }) === 'weekly' &&
    auto.paceTrigger(wk, { horizonMs: h, now, weekly: 100 }) === null)
}

console.log('\nthe sender as the chat\'s own account (1.7.1, C4)')
{
  const root = path.join(TMP, 'root')
  fs.mkdirSync(root, { recursive: true })
  const dir = auto.senderFolder(root, 'work', { accessToken: 'AT-PASS', refreshToken: 'RT-NEVER', expiresAt: Date.now() + 3600e3 }, { accountUuid: 'uuid-w', emailAddress: 'w@example.com' })
  const creds = require('../lib/credstore').read(dir)
  check('a throwaway folder where the kickoff runs are, owned by this window', path.dirname(dir) === path.join(root, 'kickoff') &&
    JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8')).name === 'work')
  check('it holds the pass, never a refresh token', creds.claudeAiOauth.accessToken === 'AT-PASS' && !('refreshToken' in creds.claudeAiOauth))
  check('and says who it is', JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).oauthAccount.accountUuid === 'uuid-w')
  check('left alone while its window runs', require('../lib/kickoff').cleanup(root) === 0 && fs.existsSync(dir))
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: 2 ** 30, name: 'work', startedAt: Date.now() }))
  check('a closed window\'s leftover is cleared by the kickoff clean-up', require('../lib/kickoff').cleanup(root) === 1 && !fs.existsSync(dir))
  let threw = false
  try { auto.senderFolder(root, 'work', null, null) } catch { threw = true }
  check('no pass: none made', threw)
}

console.log('\nswitching on a model\'s weekly limit too (1.7 FL)')
{
  const T0 = Date.now()
  const lim = (p, model, h) => ({ percent: p, resetSince: false, resetsAt: new Date(T0 + (h || 48) * 3600e3).toISOString(), ...(model ? { model } : {}) })
  const acct = (name, s, w, scoped) => {
    const all = Object.entries(scoped || {}).map(([m, p]) => lim(p, m)).sort((a, b) => b.percent - a.percent)
    return { name, session: lim(s, null, 3), weekly: lim(w), scoped: all[0] || null, scopedAll: all, fetchedAtMs: T0 - 10e3 }
  }
  const FABLE = 'claude-fable-5-2'
  const SONNET = 'claude-sonnet-5-5'
  const safe = (f) => { try { return f() } catch (e) { return 'threw: ' + e.message } }
  const live = acct('hr', 40, 70, { Fable: 95, Opus: 10 })
  check('fault 1: Fable at 95% with the 5-hour limit at 40% sets off an early switch, for the Fable chats on it',
    safe(() => auto.earlyTrigger(live, 80, 95, [FABLE, null].slice(0, 1))) === 'model' && safe(() => auto.earlyHit(live, 80, 95, [FABLE]).lim.model) === 'Fable')
  check('and so it does for a chat whose model isn\'t known (fault 4 below), and at its pace before the share',
    safe(() => auto.earlyTrigger(live, 80, 95, [null])) === 'model' &&
    safe(() => auto.paceTrigger({ ...acct('hr', 40, 70, { Fable: 90 }), pace: { session: 0, weekly: 0, scoped: { Fable: 4 } } }, { horizonMs: 3 * 60e3, now: T0, models: [FABLE] })) === 'model')
  check('the all-models week at its share too (as before), and never at a share of 100',
    auto.earlyTrigger(acct('hr', 40, 96, {}), 80, 95, [FABLE]) === 'weekly' && auto.earlyTrigger(live, 80, 100, [FABLE]) === null)
  const fableOut = acct('fable-out', 10, 20, { Fable: 100 })
  const roomy = acct('roomy', 30, 40, { Fable: 20 })
  const busy = acct('hr', 85, 70, { Fable: 50 })
  check('fault 2: no early switch to an account with Fable at 100% and the 5-hour limit at 10%',
    safe(() => auto.pickEarly([busy, fableOut, roomy], { exclude: 'hr', kind: 'session', early: 80, weekly: 95, models: [FABLE] })) === 'roomy' &&
    safe(() => auto.pickEarly([busy, fableOut], { exclude: 'hr', kind: 'session', early: 80, weekly: 95, models: [FABLE] })) === null)
  check('nor at the limit (auto-continue), for a Fable chat stopped at its 5-hour limit, nor in the user\'s order',
    safe(() => auto.pickAccount([live, fableOut, roomy], { exclude: 'hr', kind: 'session', models: [FABLE] })) === 'roomy' &&
    safe(() => auto.pickAccount([live, fableOut, roomy], { exclude: 'hr', kind: 'session', models: [FABLE], pick: 'order', order: ['fable-out', 'roomy'] })) === 'roomy' &&
    safe(() => auto.pickAccount([live, fableOut], { exclude: 'hr', kind: 'session', models: [FABLE] })) === null)
  check('and when none has room, the wait is for the Fable limit\'s own reset',
    safe(() => auto.nextAvailable([live, fableOut], { exclude: 'hr', kind: 'session', models: [FABLE], now: T0 }).at) === Date.parse(fableOut.scopedAll[0].resetsAt))
  check('a pinned Fable chat never moves there either (moved early or at a limit)',
    safe(() => auto.pickPinnedMove([fableOut, roomy], { kind: 'session', model: FABLE, ready: () => true, pick: 'order', order: ['fable-out', 'roomy'] })) === 'roomy' &&
    safe(() => auto.pickPinnedEarly([fableOut], { kind: 'model', model: FABLE, early: 80, weekly: 95, ready: () => true })) === null)
  const sonnetLive = acct('hr', 20, 50, { Fable: 100 })
  const sonnetChats = (m) => safe(() => auto.runningModels([{ model: m, at: T0 - 60e3 }], { now: T0 }))
  check('fault 3: a Sonnet chat is not moved for a full Fable limit (no early switch, no early move); a Fable chat is',
    safe(() => auto.earlyTrigger(sonnetLive, 80, 95, sonnetChats(SONNET))) === null && safe(() => auto.earlyTrigger(sonnetLive, 80, 95, SONNET)) === null &&
    safe(() => auto.earlyTrigger(sonnetLive, 80, 95, sonnetChats(FABLE))) === 'model')
  check('and it may go to an account whose Fable limit is used up',
    safe(() => auto.pickAccount([live, fableOut], { exclude: 'hr', kind: 'session', models: [SONNET] })) === 'fable-out' &&
    safe(() => auto.pickPinnedMove([fableOut], { kind: 'session', model: SONNET, ready: () => true })) === 'fable-out')
  check('fault 4: a model not known counts the fullest model limit: early, and for the target',
    safe(() => auto.earlyTrigger(live, 80, 95, [null])) === 'model' && safe(() => auto.earlyTrigger(live, 80, 95, [SONNET, null])) === 'model' &&
    safe(() => auto.pickEarly([live, fableOut, roomy], { exclude: 'hr', kind: 'session', early: 80, weekly: 95, models: [] })) === 'roomy' &&
    safe(() => auto.pickAccount([live, fableOut], { exclude: 'hr', kind: 'session', models: [null] })) === null)
  const chats = [{ model: FABLE, at: T0 - 5 * 60e3 }, { model: null, at: T0 - 60e3 }, { model: SONNET, at: T0 - 3 * 3600e3 }, { model: 'claude-opus-5-5', at: T0, pinned: true }]
  check('the models in use: the chats that ran in the last hour (not pinned elsewhere), unknown as null',
    JSON.stringify(safe(() => auto.runningModels(chats, { now: T0, on: (c) => !c.pinned }))) === JSON.stringify([FABLE, null]))
  check('any model, not only Fable: an Opus limit and a model this build has never heard of work the same way',
    auto.earlyTrigger(acct('hr', 20, 50, { Opus: 96 }), 80, 95, ['claude-opus-5-5']) === 'model' &&
    auto.earlyTrigger(acct('hr', 20, 50, { Quill: 97 }), 80, 95, ['claude-quill-7-0']) === 'model' &&
    auto.earlyTrigger(acct('hr', 20, 50, { Quill: 97 }), 80, 95, [SONNET]) === null &&
    auto.sameModel('Quill', 'claude-quill-7-0[1m]') === true && auto.sameModel('Fable', 'claude-opus-5-5') === false)
}

console.log('\n-- the Fable review\'s findings 1 to 6 (1.7 FL2) --')
{
  const context = require('../lib/context.js')
  const T0 = Date.now()
  const lim = (p, model, h) => ({ percent: p, resetSince: false, resetsAt: new Date(T0 + (h || 48) * 3600e3).toISOString(), ...(model ? { model } : {}) })
  const acct = (name, s, w, scoped) => {
    const all = Object.entries(scoped || {}).map(([m, p]) => lim(p, m)).sort((a, b) => b.percent - a.percent)
    return { name, session: lim(s, null, 3), weekly: lim(w), scoped: all[0] || null, scopedAll: all, fetchedAtMs: T0 - 10e3 }
  }
  const FABLE = 'claude-fable-5-2'
  const OPUS = 'claude-opus-5-5[1m]'
  const safe = (f) => { try { return f() } catch (e) { return 'threw: ' + e.message } }

  const proj = path.join(TMP, 'fl2-projects')
  const write = (folder, id, model, minsAgo, extra) => {
    fs.mkdirSync(path.join(proj, folder), { recursive: true })
    const when = new Date(T0 - minsAgo * 60e3).toISOString()
    const recs = [{ type: 'user', isSidechain: false, timestamp: when, message: { role: 'user', content: 'made-up prompt' } },
      { type: 'assistant', isSidechain: false, timestamp: when, message: { model, usage: { input_tokens: 1000 }, content: [{ type: 'text', text: 'ok' }] } }]
    const f = path.join(proj, folder, id + '.jsonl')
    fs.writeFileSync(f, recs.concat(extra || []).map((r) => JSON.stringify(r)).join('\n') + '\n')
    const t = (T0 - minsAgo * 60e3) / 1000
    fs.utimesSync(f, t, t)
    return f
  }
  const pinned = new Set()
  for (let i = 0; i < 3; i++) write('-z-opus', 'opus-' + i, OPUS, 1 + i)
  for (let i = 0; i < 5; i++) { write('-z-pinned', 'pinned-' + i, FABLE, 5 + i); pinned.add('pinned-' + i) }
  for (let i = 0; i < 4; i++) write('-z-fable', 'fable-' + i, FABLE, 10 + 5 * i)
  write('-z-old', 'old-fable', FABLE, 90)
  const chats = context.withFill(context.recentChats({ dir: proj, now: T0 }))
  const models = safe(() => auto.runningModels(chats, { now: T0, on: (c) => !pinned.has(c.id) }))
  check('finding 1: every chat file changed in the last hour counts, not only the 8 listed (4 Fable chats past them)',
    chats.length === 8 && Array.isArray(models) && models.filter((m) => m === FABLE).length === 4 && models.filter((m) => m === OPUS).length === 3,
    chats.length + ' listed; ' + JSON.stringify(models))
  check('and pinned ones are there for their own account, and one changed over an hour ago is not',
    !!chats.running && chats.running.filter((c) => pinned.has(c.id)).length === 5 && !chats.running.some((c) => c.id === 'old-fable'))
  const hr = acct('hr', 40, 70, { Fable: 96, Opus: 20 })
  const fableOut = acct('fable-out', 10, 20, { Fable: 100, Opus: 5 })
  const roomy = acct('roomy', 30, 40, { Fable: 20, Opus: 30 })
  check('so Fable at 96% switches early, and an Opus chat stopped at its 5-hour limit goes where the Fable chats have room',
    safe(() => auto.earlyTrigger(hr, 80, 95, models)) === 'model' &&
    safe(() => auto.pickAccount([acct('hr', 100, 70, { Fable: 80 }), fableOut, roomy], { exclude: 'hr', kind: 'session', model: OPUS, models: models.concat([OPUS]), weekly: 95 })) === 'roomy')
  write('-z-big', 'big', FABLE, 2, [{ type: 'user', isSidechain: false, timestamp: new Date(T0).toISOString(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(1100 * 1024) }] } }])
  const withBig = context.recentChats({ dir: proj, now: T0 })
  const big = (withBig.running || []).find((c) => c.id === 'big')
  check('a running chat whose model can\'t be read cheaply (no reply in its tail) counts as unknown, the fullest model limit',
    !withBig.some((c) => c.id === 'big') && !!big && big.model === null && safe(() => auto.runningModels(withBig, { now: T0 })).includes(null))
  const far = write('-z-far', 'far', OPUS, 4)
  const keepOld = () => { const t = (T0 - 4 * 60e3) / 1000; fs.utimesSync(far, t, t) }
  for (let i = 0; i < 14; i++) write('-z-lots', 'lots-' + i, FABLE, 0.5)
  const reads = () => { let n = 0; const o = fs.readSync; fs.readSync = function () { n++; return o.apply(this, arguments) }; return () => { fs.readSync = o; return n } }
  context.recentChats({ dir: proj, now: T0 })
  let done = reads()
  context.recentChats({ dir: proj, now: T0 })
  const again = done()
  const farOf = () => (context.recentChats({ dir: proj, now: T0 }).running || []).find((c) => c.id === 'far') || {}
  const line = JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date(T0).toISOString(), message: { model: FABLE, usage: { input_tokens: 1 }, content: [] } })
  const size0 = fs.statSync(far).size
  fs.appendFileSync(far, line.slice(0, 40)); keepOld()
  const half = farOf().model
  fs.appendFileSync(far, line.slice(40) + '\n'); keepOld()
  let bytes = 0
  const o = fs.readSync
  fs.readSync = function (fd, buf, off, len, pos) { if (pos >= size0) bytes += len; return o.apply(this, arguments) }
  let whole
  try { whole = farOf().model } finally { fs.readSync = o }
  check('kept by size and time: nothing read again while unchanged; a line still being written is read once whole, and only what is new',
    again === 0 && half === OPUS && whole === FABLE && bytes > 0 && bytes <= line.length + 1, again + ' reads; ' + half + ' / ' + whole + ' / ' + bytes)
  check('a sidechain reply, or a reply of no model, doesn\'t change it',
    (() => { fs.appendFileSync(far, JSON.stringify({ type: 'assistant', isSidechain: true, message: { model: OPUS, content: [] } }) + '\n' +
      JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [] } }) + '\n'); keepOld(); return farOf().model === FABLE })())

  const hrStop = acct('hr', 30, 60, { Fable: 100, Opus: 20 })
  const b = acct('b', 20, 40, { Fable: 10, Opus: 92 })
  check('finding 2: a Fable chat stopped at its Fable limit goes to b (Fable 10%), though an Opus chat runs and b\'s Opus is at 92%',
    safe(() => auto.pickAccount([hrStop, b], { exclude: 'hr', kind: 'model', models: ['claude-opus-5-5', 'fable'], weekly: 95 })) === 'b' &&
    safe(() => auto.pickAccount([hrStop, b], { exclude: 'hr', kind: 'model', model: 'fable', models: ['fable', 'claude-opus-5-5'], weekly: 95 })) === 'b')
  check('and with no wait: b has room now',
    safe(() => auto.nextAvailable([hrStop, b], { exclude: 'hr', stoppedAt: T0 + 48 * 3600e3, kind: 'model', models: ['claude-opus-5-5', 'fable'], weekly: 95, now: T0 }).name) === 'b')
  const c = acct('c', 20, 40, { Fable: 92 })
  const d = acct('d', 20, 40, { Fable: 93 })
  check('every other account\'s Fable at 92 to 93%: the stopped Fable chat goes to c, the one with the most room, as 1.7.0',
    safe(() => auto.pickAccount([hrStop, c, d], { exclude: 'hr', kind: 'model', models: ['fable'], weekly: 95 })) === 'c' &&
    safe(() => auto.pickAccount([hrStop, acct('e', 20, 40, { Fable: 95 })], { exclude: 'hr', kind: 'model', models: ['fable'], weekly: 95 })) === null)
  const both = acct('both', 40, 50, { Fable: 60, Opus: 30 })
  check('an account with room for every model in use is preferred, also in the person\'s order',
    safe(() => auto.pickAccount([hrStop, b, both], { exclude: 'hr', kind: 'model', models: ['claude-opus-5-5', 'fable'], weekly: 95 })) === 'both' &&
    safe(() => auto.pickAccount([hrStop, b, both], { exclude: 'hr', kind: 'model', models: ['claude-opus-5-5', 'fable'], weekly: 95, pick: 'order', order: ['b', 'both'] })) === 'both')
  check('an early switch still needs room for every model in use (no stopped chat to rescue)',
    safe(() => auto.pickEarly([hrStop, b], { exclude: 'hr', kind: 'model', early: 80, weekly: 95, models: ['claude-opus-5-5', 'fable'] })) === null)

  const reset = { percent: 0, resetSince: true, resetsAt: null, model: 'Fable' }
  const stale = { name: 'x', session: lim(10, null, 2), weekly: lim(60), scoped: reset, scopedAll: [reset, lim(96, 'Opus', 90)], fetchedAtMs: T0 - 20 * 60e3 }
  check('finding 3: for a chat whose model isn\'t known, the fullest limit is Opus at 96%, not Fable reset since its reading',
    safe(() => auto.scopedFor(stale, null).model) === 'Opus' && safe(() => auto.earlyTrigger(stale, 80, 95, [null])) === 'model' &&
    safe(() => auto.hasRoom(stale, 'session', 95, [null])) === false)

  const opusFull = acct('hr', 30, 60, { Fable: 30, Opus: 96 })
  check('finding 4: with no chat running (none in the last hour), Opus at 96% doesn\'t switch early; a chat of unknown model does',
    safe(() => auto.earlyTrigger(opusFull, 80, 95, [])) === null && safe(() => auto.earlyTrigger(opusFull, 80, 95)) === null &&
    safe(() => auto.paceTrigger({ ...opusFull, pace: { session: 0, weekly: 0, scoped: { Opus: 4 } } }, { horizonMs: 3 * 60e3, now: T0, models: [] })) === null &&
    safe(() => auto.earlyTrigger(opusFull, 80, 95, [null])) === 'model')

  const wk = lim(96), fab = lim(97, 'Fable'), opu = lim(96, 'Opus')
  const kw = safe(() => auto.earlyKey('hr', 'weekly', wk)), kf = safe(() => auto.earlyKey('hr', 'model', fab)), ko = safe(() => auto.earlyKey('hr', 'model', opu))
  check('finding 5: the weekly limit and Fable\'s, resetting at the same moment, have records of their own (and Opus another)',
    typeof kw === 'string' && kw !== kf && kf !== ko && kw.startsWith('hr@') && kf.includes('Fable'), [kw, kf, ko].join(' '))
  check('so "Not Now" on the weekly one doesn\'t silence the Fable one in that window',
    safe(() => auto.earlyHandled({ [kw]: T0, ['hr@' + auto.windowStamp(wk.resetsAt)]: T0 }, 'hr', 'model', fab)) === false &&
    safe(() => auto.earlyHandled({ [kw]: T0 }, 'hr', 'weekly', wk)) === true)
  check('a record of an older build (no limit in it) still counts for that window, as it did',
    safe(() => auto.earlyHandled({ ['hr@' + auto.windowStamp(fab.resetsAt)]: T0 }, 'hr', 'model', fab)) === true &&
    safe(() => auto.earlyHandled({ ['hr@' + fab.resetsAt]: T0 }, 'hr', 'model', fab)) === true &&
    safe(() => auto.earlyHandled({ ['hr@' + fab.resetsAt]: T0 }, 'b', 'model', fab)) === false)

  const stops = { s1: { chat: 'c1', state: 'waiting', kind: 'model', model: 'fable', chatModel: FABLE }, s2: { chat: 'c2', state: 'asked', kind: 'session', model: null, chatModel: OPUS },
    s3: { chat: 'c3', state: 'waiting', pinned: true, model: 'sonnet' }, s4: { chat: 'c4', state: 'done', chatModel: 'claude-haiku-5' }, s5: { state: 'no-room', account: 'hr' },
    s6: { chat: 'c6', state: 'waiting', kind: 'session' } }
  const waiting = safe(() => auto.stoppedModels(stops))
  check('finding 6: a chat waiting for its Fable limit counts as a Fable chat in use (and an asked one, and one of unknown model); not a pinned one, nor one done',
    JSON.stringify(waiting) === JSON.stringify(['fable', OPUS, null]), JSON.stringify(waiting))
  check('so an early switch for the 5-hour limit, with only Opus chats running, skips an account whose Fable limit is used up',
    safe(() => auto.pickEarly([acct('hr', 85, 60, { Fable: 100 }), acct('fable-out', 10, 20, { Fable: 100 })], { exclude: 'hr', kind: 'session', early: 80, weekly: 95,
      models: [OPUS].concat(auto.stoppedModels({ s1: stops.s1 })) })) === null)
}

fs.rmSync(TMP, { recursive: true, force: true })
console.log('\n' + passed + ' passed, ' + failed + ' failed')
assert.strictEqual(failed, 0, 'auto-continue tests failed')
