require('./fake-security')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { welcomeFor, compare, WHATS_NEW } = require('../lib/welcome')

let pass = 0
let fail = 0
function check(name, ok) {
  if (ok) { pass++; console.log('  PASS  ' + name) } else { fail++; console.log('  FAIL  ' + name) }
}

console.log('-- the first-open welcome --')
check('versions compare number by number', compare('1.10.0', '1.9.9') === 1 && compare('1.4', '1.4.0') === 0 && compare('1.3.1', '1.4.0') === -1)
check('a new install, nothing seen and no accounts: the welcome', JSON.stringify(welcomeFor(undefined, '1.4.0', false)) === '{"kind":"install","version":"1.4.0"}')
const old = welcomeFor(undefined, '1.4.0', true)
check('nothing seen but accounts saved: someone updating from before, so what\'s new', old && old.kind === 'update' && old.items.length === WHATS_NEW['1.4.0'].length)
check('already seen this version: nothing', welcomeFor('1.4.0', '1.4.0', true) === null && welcomeFor('1.5.0', '1.4.0', true) === null)
const table = { '1.4.0': [{ title: 'a' }], '1.5.0': [{ title: 'b' }], '1.6.0': [{ title: 'c' }] }
const skipped = welcomeFor('1.4.0', '1.6.0', true, table)
check('skipping versions: everything since the last one seen, newest first', skipped && skipped.items.map((i) => i.title).join('') === 'cb')
check('an update with nothing listed for it: nothing shown', welcomeFor('1.6.0', '1.6.1', true, table) === null)
check('every what\'s-new item has an icon, a tour step, a title and a line', Object.values(WHATS_NEW).flat()
  .every((i) => i.icon && i.step && i.title && i.text))
const pageSrc = fs.readFileSync(path.join(__dirname, '..', 'media', 'accounts.js'), 'utf8')
const tourAll = pageSrc.slice(pageSrc.indexOf('const TOUR_ALL = ['), pageSrc.indexOf('const TOUR = TOUR_ALL'))
const tourSteps = [...tourAll.matchAll(/\n    \{ id: '([\w-]+)',/g)].map((m) => m[1])
check('and each item\'s step is a stop on the page\'s tour', tourSteps.length >= 10 && Object.values(WHATS_NEW).flat().every((i) => tourSteps.includes(i.step)))

const pkgVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version
const newestListed = Object.keys(WHATS_NEW).sort(compare).pop()
const sameMinor = (a, b) => a.split('.').slice(0, 2).join('.') === b.split('.').slice(0, 2).join('.')
check('the packaged version has its own what\'s-new lines, or is a patch of the newest version that has them',
  (Array.isArray(WHATS_NEW[pkgVersion]) && WHATS_NEW[pkgVersion].length >= 1) || (compare(pkgVersion, newestListed) >= 0 && sameMinor(pkgVersion, newestListed)))
check('an update from 1.6.0 to 1.6.1 shows no pop-up, and one from 1.5.4 still gets the five lines of 1.6.0',
  welcomeFor('1.6.0', '1.6.1', true) === null && welcomeFor('1.5.4', '1.6.1', true).items.length === 5)
check('1.6.0 has five lines, in the approved order', WHATS_NEW['1.6.0'] && WHATS_NEW['1.6.0'].map((i) => i.title).join('|') ===
  'Remote access|One orange button|One pop-up|A ten-step tour|Tidier header')
const upFrom154 = welcomeFor('1.5.4', '1.6.0', true)
check('an update from 1.5.4 shows exactly the 1.6.0 lines', upFrom154 && upFrom154.kind === 'update' && upFrom154.items.length === 5 &&
  upFrom154.items.every((i, n) => i === WHATS_NEW['1.6.0'][n]))
const upFrom140 = welcomeFor('1.4.0', '1.6.0', true)
check('an update from 1.4.0 shows only 1.6.0 (1.4.0 was seen)', upFrom140 && upFrom140.items.length === 5)
const upFromNothing = welcomeFor(undefined, '1.6.0', true)
check('accounts saved but nothing seen: 1.6.0 first, then 1.4.0', upFromNothing && upFromNothing.items.length === 12 && upFromNothing.items[0].title === 'Remote access')
check('1.6.0 on a new install: the welcome, no lines', JSON.stringify(welcomeFor(undefined, '1.6.0', false)) === '{"kind":"install","version":"1.6.0"}')
const onlyUpdate = [...tourAll.matchAll(/\n    \{ id: '([\w-]+)', only: 'update',/g)].map((m) => m[1])
const installStops = tourSteps.filter((s) => !onlyUpdate.includes(s))
check('the install tour has ten stops', installStops.length === 10)
check('every what\'s-new line names an install stop or a kept update-only stop', Object.values(WHATS_NEW).flat()
  .every((i) => installStops.includes(i.step) || onlyUpdate.includes(i.step)))
const words1_6 = WHATS_NEW['1.6.0'].map((i) => i.title + ' ' + i.text).join(' ')
check('1.6.0 says phone only as "phone, tablet or laptop", and has no em dash', !/phone/i.test(words1_6.replace(/phone, tablet or laptop/g, '')) && !/—/.test(words1_6))

console.log(pass + ' passed, ' + fail + ' failed')
assert.strictEqual(fail, 0, 'welcome tests failed')
