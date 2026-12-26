require('./fake-security')

const assert = require('assert')
const cp = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const store = require('../lib/store.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const code = (fn) => { try { fn(); return null } catch (e) { return e.code || e.message } }

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-store-'))
const REG = path.join(ROOT, 'registry.json')

async function main() {
  console.log('a registry.json that can\'t be read')
  store.setPin(ROOT, '/work/app', 'work')
  store.setDisplay(ROOT, 'work', { label: 'Work', icon: 'briefcase', color: 'blue' })
  const good = fs.readFileSync(REG, 'utf8')
  const broken = good.replace(/}\s*$/, ',\n}')
  fs.writeFileSync(REG, broken)

  check('is read as the defaults, without writing anything', store.getPins(ROOT)['/work/app'] === undefined && fs.readFileSync(REG, 'utf8') === broken)
  check('and says what is wrong', /registry\.json has an error/.test(store.registryError(ROOT) || ''), store.registryError(ROOT))
  for (const [what, fn] of [
    ['the every-30-seconds live log', () => store.recordLive(ROOT, 'work')],
    ['the mode fix-up at startup', () => store.setMode(ROOT, 'login')],
    ['a pin', () => store.setPin(ROOT, '/other', 'work')],
  ]) {
    check(what + ' refuses to write over it', code(fn) === 'EREGISTRY' && fs.readFileSync(REG, 'utf8') === broken)
  }
  fs.writeFileSync(REG, good)
  check('once fixed, everything is back', store.getPin(ROOT, '/work/app') === 'work' && store.displayOf(ROOT, 'work').label === 'Work' &&
    store.registryError(ROOT) === null)

  console.log('who made an account the live one')
  store.recordLive(ROOT, 'personal', 1000, 'autocontinue')
  store.recordLive(ROOT, 'work', 2000, 'not-a-word')
  const ll = store.getLiveLog(ROOT)
  check('the history keeps a known `by`', ll.at(-2).name === 'personal' && ll.at(-2).at === 1000 && ll.at(-2).by === 'autocontinue', JSON.stringify(ll))
  check('and leaves out one it doesn\'t know', ll.at(-1).name === 'work' && !('by' in ll.at(-1)), JSON.stringify(ll.at(-1)))
  const withOdd = JSON.parse(fs.readFileSync(REG, 'utf8'))
  withOdd.liveLog.push({ name: 'personal', at: 3000, by: 'by hand' })
  fs.writeFileSync(REG, JSON.stringify(withOdd))
  check('one written by hand with an unknown `by` is read without it, name and time kept',
    store.getLiveLog(ROOT).at(-1).name === 'personal' && store.getLiveLog(ROOT).at(-1).at === 3000 && !('by' in store.getLiveLog(ROOT).at(-1)))

  store.recordLive(ROOT, 'work', 10000, 'seen')
  check('a window that only saw the change writes "seen"', store.getLiveLog(ROOT).at(-1).by === 'seen')
  const before = store.getLiveLog(ROOT).length
  store.recordLive(ROOT, 'work', 10200, 'page')
  check('the switch\'s own word, a moment later, replaces that "seen" and adds no entry',
    store.getLiveLog(ROOT).length === before && store.getLiveLog(ROOT).at(-1).by === 'page' && store.getLiveLog(ROOT).at(-1).at === 10000,
    JSON.stringify(store.getLiveLog(ROOT).at(-1)))
  store.recordLive(ROOT, 'work', 10400, 'seen')
  store.recordLive(ROOT, 'work', 10500, 'early')
  check('a known word is never replaced', store.getLiveLog(ROOT).length === before && store.getLiveLog(ROOT).at(-1).by === 'page')
  store.recordLive(ROOT, 'personal', 20000, 'seen')
  store.recordLive(ROOT, 'personal', 20000 + 31000, 'page')
  check('and a "seen" older than half a minute stays', store.getLiveLog(ROOT).at(-1).by === 'seen' && store.getLiveLog(ROOT).at(-1).at === 20000)

  console.log('backups and file safety')
  store.setPin(ROOT, '/second', 'work')
  const bak = JSON.parse(fs.readFileSync(REG + '.bak', 'utf8'))
  check('the previous good copy is kept in registry.json.bak', bak.pins[store.pinKey('/work/app')] === 'work' && !bak.pins[store.pinKey('/second')])
  if (process.platform !== 'win32') check('registry.json is private (0600)', (fs.statSync(REG).mode & 0o777) === 0o600)

  console.log('values that are not safe to use are dropped on read')
  const reg = JSON.parse(fs.readFileSync(REG, 'utf8'))
  reg.accounts = [{ name: 123 }, null, { name: '../../escape' }, { name: 'fine', icon: 'constructor', label: 'x\n![](https://e.example/b.png)' }]
  reg.pins = { '/a': 7, '/b': '../x', 'relative/c': 'fine', '/d': 'fine' }
  fs.writeFileSync(REG, JSON.stringify(reg))
  const r = store.readRegistry(ROOT)
  check('accounts with invalid names', r.accounts.length === 1 && r.accounts[0].name === 'fine', JSON.stringify(r.accounts))
  check('icons that are object properties, and labels with line breaks', !r.accounts[0].icon && !r.accounts[0].label)
  check('pins to invalid names or relative folders', JSON.stringify(r.pins) === '{"/d":"fine"}', JSON.stringify(r.pins))
  check('a name with a path in it never reaches a folder path', code(() => store.configDir(ROOT, '../../escape')) !== null)

  console.log('pins and symlinked folders (L2)')
  if (process.platform !== 'win32') {
    fs.writeFileSync(REG, JSON.stringify({ accounts: [], active: null }))
    const real = path.join(ROOT, 'proj-real')
    const link = path.join(ROOT, 'proj-link')
    fs.mkdirSync(real)
    fs.symlinkSync(real, link)
    store.setPin(ROOT, link, 'work')
    check('a folder pinned through a symlink is pinned when opened by its real path', store.getPin(ROOT, real) === 'work')
    fs.writeFileSync(REG, JSON.stringify({ accounts: [], active: null, pins: { [link]: 'old' } }))
    check('an older key, saved as the symlink path, still works', store.getPin(ROOT, real) === 'old')
    store.setPin(ROOT, real, 'new')
    check('and re-pinning replaces it rather than adding a second pin', JSON.stringify(Object.values(store.getPins(ROOT))) === '["new"]',
      JSON.stringify(store.getPins(ROOT)))
  }

  console.log('reads reuse the last copy while the file is unchanged')
  fs.writeFileSync(REG, JSON.stringify({ accounts: [{ name: 'one' }], active: 'one' }))
  const first = store.readRegistry(ROOT)
  first.accounts.push({ name: 'two' })
  check('changing what was read changes nothing for the next reader', store.readRegistry(ROOT).accounts.length === 1)
  fs.writeFileSync(REG, JSON.stringify({ accounts: [{ name: 'one' }, { name: 'six' }], active: 'one' }))
  check('an edit by hand is seen at once', store.readRegistry(ROOT).accounts.length === 2)
  fs.writeFileSync(REG, '{"accounts": [,')
  check('and so is one that breaks the file', store.readRegistry(ROOT).accounts.length === 0 && store.registryError(ROOT) !== null)

  console.log('three windows writing at once')
  fs.writeFileSync(REG, JSON.stringify({ accounts: [], active: null }))
  const N = 25
  const kids = [0, 1, 2].map((id) => cp.spawn(process.execPath, ['-e',
    'const s = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'store.js')) + ');' +
    'for (let i = 0; i < ' + N + '; i++) { s.setPin(' + JSON.stringify(ROOT) + ', "/w' + id + '/" + i, "acct' + id + '");' +
    ' s.recordLive(' + JSON.stringify(ROOT) + ', i % 2 ? "a" : "b") }'], { stdio: ['ignore', 'ignore', 'pipe'] }))
  let reads = 0
  let bad = 0
  const errs = []
  kids.forEach((k) => k.stderr.on('data', (d) => errs.push(String(d))))
  const timer = setInterval(() => {
    reads++
    try { JSON.parse(fs.readFileSync(REG, 'utf8')) } catch { bad++ }
  }, process.platform === 'win32' ? 25 : 1)
  await Promise.all(kids.map((k) => new Promise((res) => k.on('exit', res))))
  clearInterval(timer)
  const pins = store.getPins(ROOT)
  check('every read of the file was valid JSON', bad === 0 && reads > 0, bad + ' of ' + reads)
  check('no window lost another\'s change', Object.keys(pins).length === 3 * N, Object.keys(pins).length + ' of ' + 3 * N)
  check('and none of them failed', errs.length === 0, errs.join('').slice(0, 300))

  console.log('\n-- auto-continue: the pinned chats\' own choice --')
  {
    const AC = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-store-ac-'))
    check('a new install moves pinned chats', store.getAutoContinue(AC).pinned === 'move')
    store.updateRegistry(AC, (reg) => { reg.autoContinue = { mode: 'off', pick: 'room', order: [], early: null } })
    check('settings from before 1.7 set to Do nothing: pinned chats do nothing too (left stopped, as before)', store.getAutoContinue(AC).pinned === 'off')
    store.setAutoContinue(AC, { mode: 'ask' })
    check('changing the main mode alone: they still follow it (Ask asks), nothing was chosen for them', store.getAutoContinue(AC).pinned === 'ask' &&
      JSON.parse(fs.readFileSync(path.join(AC, 'registry.json'), 'utf8')).autoContinuePinned === undefined)
    check('the page is told no choice is stored yet (so its first pick is stored, even one equal to what it shows)', store.getAutoContinue(AC).pinnedSet === false)
    store.setAutoContinue(AC, { pinned: 'ask' })
    check('a pick equal to what was shown is stored, and the page is told so', store.getAutoContinue(AC).pinnedSet === true &&
      JSON.parse(fs.readFileSync(path.join(AC, 'registry.json'), 'utf8')).autoContinuePinned === 'ask')
    store.setAutoContinue(AC, { pinned: 'move' })
    check('a choice the person made wins over the main mode', store.getAutoContinue(AC).pinned === 'move' && store.getAutoContinue(AC).mode === 'ask')
    store.setAutoContinue(AC, { pinned: 'wait' })
    store.updateRegistry(AC, (reg) => { const a = reg.autoContinue || {}; reg.autoContinue = { mode: 'switch', pick: a.pick, order: a.order, early: a.early } })
    check('a window still on 1.6.1 changing the main mode doesn\'t drop the pinned chats\' choice', store.getAutoContinue(AC).pinned === 'wait' &&
      store.getAutoContinue(AC).mode === 'switch', JSON.stringify(store.getAutoContinue(AC)))
    store.setAutoContinue(AC, { pinned: 'sideways' })
    check('and an unknown value changes nothing', store.getAutoContinue(AC).pinned === 'wait')
    fs.rmSync(AC, { recursive: true, force: true })
  }

  console.log('\n-- auto-continue: which account pinned chats move to, and their own order --')
  {
    const AC = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-store-acp-'))
    const file = () => JSON.parse(fs.readFileSync(path.join(AC, 'registry.json'), 'utf8'))
    store.setAutoContinue(AC, { mode: 'switch', pick: 'order', order: ['a', 'b'] })
    let ac = store.getAutoContinue(AC)
    check('until one is picked, pinned chats follow the main choice and order, and nothing is stored for them',
      ac.pinnedPick === 'order' && ac.pinnedPickSet === false && JSON.stringify(ac.pinnedOrder) === '["a","b"]' && ac.pinnedOrderSet === false &&
      file().autoContinuePinnedPick === undefined && file().autoContinuePinnedOrder === undefined, JSON.stringify(ac))
    store.setAutoContinue(AC, { pick: 'room' })
    check('and the main choice changing changes theirs', store.getAutoContinue(AC).pinnedPick === 'room')
    store.setAutoContinue(AC, { pinnedPick: 'room' })
    ac = store.getAutoContinue(AC)
    check('a pick equal to what is shown is stored, and the page is told so', ac.pinnedPickSet === true && file().autoContinuePinnedPick === 'room')
    store.setAutoContinue(AC, { pick: 'order' })
    check('once picked, the main choice no longer decides for them', store.getAutoContinue(AC).pinnedPick === 'room' && store.getAutoContinue(AC).pick === 'order')
    store.setAutoContinue(AC, { pinnedPick: 'least' })
    check('the least limit left can be picked for pinned chats', store.getAutoContinue(AC).pinnedPick === 'least')
    store.setAutoContinue(AC, { pick: 'least', pinnedPick: 'sideways' })
    check('but not for other chats, and an unknown value changes nothing', store.getAutoContinue(AC).pick !== 'least' && store.getAutoContinue(AC).pinnedPick === 'least')
    store.setAutoContinue(AC, { pick: 'order' })
    store.setAutoContinue(AC, { pinnedPick: 'order', pinnedOrder: ['c', 'a', 'c', '../x'] })
    ac = store.getAutoContinue(AC)
    check('their own order is stored apart from the main one, cleaned', JSON.stringify(ac.pinnedOrder) === '["c","a"]' && ac.pinnedOrderSet === true &&
      JSON.stringify(ac.order) === '["a","b"]' && JSON.stringify(file().autoContinuePinnedOrder) === '["c","a"]')
    store.setAutoContinue(AC, { order: ['b'] })
    check('and the main order changing leaves it alone', JSON.stringify(store.getAutoContinue(AC).pinnedOrder) === '["c","a"]')
    store.updateRegistry(AC, (reg) => { const a = reg.autoContinue || {}; reg.autoContinue = { mode: 'ask', pick: 'room', order: a.order, early: a.early } })
    ac = store.getAutoContinue(AC)
    check('a window still on 1.6.1 changing the main settings keeps the pinned chats\' pick and order',
      ac.mode === 'ask' && ac.pick === 'room' && ac.pinnedPick === 'order' && JSON.stringify(ac.pinnedOrder) === '["c","a"]', JSON.stringify(ac))
    store.updateRegistry(AC, (reg) => { reg.autoContinuePinnedPick = 'fly'; reg.autoContinuePinnedOrder = 'x' })
    ac = store.getAutoContinue(AC)
    check('a hand-edited file with nonsense in them: the pick follows the main one again, the order is empty', ac.pinnedPick === 'room' && ac.pinnedPickSet === false &&
      JSON.stringify(ac.pinnedOrder) === '[]')
    fs.rmSync(AC, { recursive: true, force: true })
  }

  console.log('\n-- auto-continue: the accounts switched off for pinned chats --')
  {
    const AC = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-store-aco-'))
    const file = () => JSON.parse(fs.readFileSync(path.join(AC, 'registry.json'), 'utf8'))
    store.setAutoContinue(AC, { mode: 'switch', pick: 'order', order: ['a', 'b'] })
    let ac = store.getAutoContinue(AC)
    check('until one is switched off, the list is empty and nothing is stored', JSON.stringify(ac.pinnedOff) === '[]' && file().autoContinuePinnedOff === undefined, JSON.stringify(ac))
    store.setAutoContinue(AC, { pinnedPick: 'order', pinnedOrder: ['c', 'a', 'b'], pinnedOff: ['a', 'a', '../x', 7] })
    ac = store.getAutoContinue(AC)
    check('the off list is stored beside autoContinue, cleaned, and read back; the order is not shortened by it',
      JSON.stringify(ac.pinnedOff) === '["a"]' && JSON.stringify(file().autoContinuePinnedOff) === '["a"]' && file().autoContinue.pinnedOff === undefined &&
      JSON.stringify(ac.pinnedOrder) === '["c","a","b"]', JSON.stringify(ac))
    store.setAutoContinue(AC, { pinnedOrder: ['b', 'c', 'a', 'd'] })
    check('a new account added to the order is not off, and an order saved without naming the list leaves it', JSON.stringify(store.getAutoContinue(AC).pinnedOff) === '["a"]' &&
      !store.getAutoContinue(AC).pinnedOff.includes('d'))
    store.setAutoContinue(AC, { order: ['b'], mode: 'ask' })
    check('and the main settings changing leaves it alone', JSON.stringify(store.getAutoContinue(AC).pinnedOff) === '["a"]')
    store.updateRegistry(AC, (reg) => { const a = reg.autoContinue || {}; reg.autoContinue = { mode: 'switch', pick: 'room', order: a.order, early: a.early } })
    check('a window still on 1.6.1 changing the main settings keeps the off list', JSON.stringify(store.getAutoContinue(AC).pinnedOff) === '["a"]' &&
      JSON.stringify(file().autoContinuePinnedOff) === '["a"]', JSON.stringify(file()))
    store.setAutoContinue(AC, { pinnedOff: [] })
    check('switching everything on again empties it', JSON.stringify(store.getAutoContinue(AC).pinnedOff) === '[]')
    store.updateRegistry(AC, (reg) => { reg.autoContinuePinnedOff = 'x' })
    check('a hand-edited file with nonsense in it: the list is empty', JSON.stringify(store.getAutoContinue(AC).pinnedOff) === '[]')
    fs.rmSync(AC, { recursive: true, force: true })
  }

  console.log('\n-- auto-continue: the weekly share, and the pinned chats\' own "when" and Do nothing --')
  {
    const AC = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-store-acw-'))
    const file = () => JSON.parse(fs.readFileSync(path.join(AC, 'registry.json'), 'utf8'))
    store.updateRegistry(AC, (reg) => { reg.autoContinue = { mode: 'switch', pick: 'room', order: [], early: 85 } })
    let ac = store.getAutoContinue(AC)
    check('an old settings file: the weekly share is 95, not set; pinned chats act at the limit (not the main share of 85) and follow the main weekly share',
      ac.weekly === 95 && ac.weeklySet === false && ac.pinnedEarly === null && ac.pinnedEarlySet === false && ac.pinnedWeekly === 95 &&
      ac.pinnedWeeklySet === false, JSON.stringify(ac))
    store.setAutoContinue(AC, { early: 70, weekly: 98 })
    ac = store.getAutoContinue(AC)
    check('the weekly share is stored beside autoContinue, not in it', ac.weekly === 98 && ac.weeklySet === true && file().autoContinueWeekly === 98 &&
      file().autoContinue.weekly === undefined, JSON.stringify(file()))
    check('and until picked, the pinned share stays at the limit and the pinned weekly share follows the main one, with nothing stored for them', ac.pinnedEarly === null && ac.pinnedWeekly === 98 &&
      file().autoContinuePinnedEarly === undefined && file().autoContinuePinnedWeekly === undefined)
    store.setAutoContinue(AC, { pinnedEarly: 70, pinnedWeekly: 98 })
    ac = store.getAutoContinue(AC)
    check('a pinned pick equal to what is shown is stored, and the page is told so', ac.pinnedEarlySet === true && ac.pinnedWeeklySet === true &&
      file().autoContinuePinnedEarly === 70 && file().autoContinuePinnedWeekly === 98)
    store.setAutoContinue(AC, { early: 60, weekly: 92 })
    ac = store.getAutoContinue(AC)
    check('once picked, the main ones no longer decide for them', ac.pinnedEarly === 70 && ac.pinnedWeekly === 98 && ac.early === 60 && ac.weekly === 92)
    store.setAutoContinue(AC, { pinnedEarly: null })
    ac = store.getAutoContinue(AC)
    check('"hits its limit" (null) is a pinned choice of its own', ac.pinnedEarly === null && ac.pinnedEarlySet === true && file().autoContinuePinnedEarly === null &&
      ac.early === 60)
    store.setAutoContinue(AC, { mode: 'ask' })
    check('and a patch that doesn\'t name it leaves it', store.getAutoContinue(AC).pinnedEarly === null)
    store.setAutoContinue(AC, { weekly: 100, pinnedWeekly: 90 })
    check('100 and 90 are the ends of the weekly share', store.getAutoContinue(AC).weekly === 100 && store.getAutoContinue(AC).pinnedWeekly === 90)
    store.setAutoContinue(AC, { weekly: 89, pinnedWeekly: 101, pinnedEarly: 95 })
    store.setAutoContinue(AC, { weekly: 93.5, pinnedEarly: 'x', pinnedWeekly: '95' })
    ac = store.getAutoContinue(AC)
    check('values out of range change nothing', ac.weekly === 100 && ac.pinnedWeekly === 90 && ac.pinnedEarly === null, JSON.stringify(ac))
    store.setAutoContinue(AC, { pinned: 'off' })
    check('Do nothing can be picked for pinned chats, and is stored beside autoContinue', store.getAutoContinue(AC).pinned === 'off' &&
      file().autoContinuePinned === 'off' && store.getAutoContinue(AC).mode === 'ask')
    store.setAutoContinue(AC, { pinnedEarly: 80, weekly: 97, pinnedWeekly: 99 })
    store.updateRegistry(AC, (reg) => { const a = reg.autoContinue || {}; reg.autoContinue = { mode: 'switch', pick: 'room', order: a.order, early: 55 } })
    ac = store.getAutoContinue(AC)
    check('a window still on 1.6.1 changing the main settings keeps the weekly share and the pinned chats\' choices',
      ac.mode === 'switch' && ac.early === 55 && ac.weekly === 97 && ac.pinnedEarly === 80 && ac.pinnedWeekly === 99 && ac.pinned === 'off', JSON.stringify(ac))
    store.updateRegistry(AC, (reg) => { reg.autoContinueWeekly = 'lots'; reg.autoContinuePinnedEarly = 20; reg.autoContinuePinnedWeekly = 150 })
    ac = store.getAutoContinue(AC)
    check('a hand-edited file with nonsense in them: back to 95, the pinned share at the limit, the pinned weekly share following the main one', ac.weekly === 95 && !ac.weeklySet &&
      ac.pinnedEarly === null && !ac.pinnedEarlySet && ac.pinnedWeekly === 95 && !ac.pinnedWeeklySet, JSON.stringify(ac))
    fs.rmSync(AC, { recursive: true, force: true })
  }

  console.log('\n-- move labels --')
  {
    const LB = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-labels-'))
    const file = () => JSON.parse(fs.readFileSync(path.join(LB, 'registry.json'), 'utf8'))
    const folder = path.join(LB, 'Project')
    fs.mkdirSync(folder)
    check('none at first', JSON.stringify(store.getLabels(LB)) === '{"accounts":{},"chats":{},"folders":{}}')
    store.setLabels(LB, 'account', 'work', ['Fable', ' fable ', 'Client work'])
    store.setLabels(LB, 'chat', 'abcdef12-3456', ['Fable'])
    store.setLabels(LB, 'folder', folder, ['Opus'])
    const l = store.getLabels(LB)
    check('labels are kept per account, per pinned chat and per pinned folder, tidied',
      JSON.stringify(l.accounts.work) === '["Fable","Client work"]' && l.chats['abcdef12-3456'][0] === 'Fable' && l.folders[store.pinKey(folder)][0] === 'Opus', JSON.stringify(l))
    check('stored outside autoContinue, under keys of their own',
      !!file().autoContinueLabels && !!file().autoContinueChatLabels && !!file().autoContinueFolderLabels && !(file().autoContinue || {}).labels)
    check('every label in use, once each', JSON.stringify(store.allLabels(LB)) === '["Fable","Client work","Opus"]')
    let threw = false
    try { store.setLabels(LB, 'account', '../x', ['A']) } catch { threw = true }
    check('a bad key is refused', threw)
    store.setAutoContinue(LB, { mode: 'ask', pinned: 'move', pinnedOrder: ['work'], pinnedOff: [] })
    store.updateRegistry(LB, (reg) => { reg.autoContinue = { mode: 'switch', pick: 'room', order: [], early: 55 } })
    check('older windows changing their settings keep every label', JSON.stringify(store.getLabels(LB)) === JSON.stringify(l))
    store.setLabels(LB, 'account', 'work', [])
    check('an empty list removes the entry', !('work' in store.getLabels(LB).accounts) && !('work' in file().autoContinueLabels))
    store.updateRegistry(LB, (reg) => { reg.autoContinueLabels = { 'ok-name': ['A', 5, ''], '../bad': ['B'], empty: [] }; reg.autoContinueChatLabels = 'nonsense' })
    check('a hand-edited file: bad names, bad labels and nonsense dropped',
      JSON.stringify(store.getLabels(LB).accounts) === '{"ok-name":["A"]}' && JSON.stringify(store.getLabels(LB).chats) === '{}', JSON.stringify(store.getLabels(LB)))
    fs.rmSync(LB, { recursive: true, force: true })
  }

  console.log('\n-- names every Windows program can use (D2, E3) --')
  {
    const bad = ['acme-inc.', 'work.', 'con', 'CON', 'Nul', 'aux', 'prn', 'com1', 'COM9', 'lpt1', 'lpt9', 'aux.work', 'nul.txt', 'con.x.y']
    check('a trailing dot or a device name is not a name for a new account', bad.every((n) => !store.safeName(n)), bad.filter((n) => store.safeName(n)).join())
    const good = ['acme-inc', 'console', 'auxiliary', 'com10', 'lpt', 'nully', 'work.team', 'a', 'my_work-2']
    check('ordinary names are', good.every((n) => store.safeName(n)), good.filter((n) => !store.safeName(n)).join())
    check('an existing account with such a name still counts as valid (its files keep working)', ['acme-inc.', 'aux', 'con'].every((n) => store.validName(n)))
  }

  console.log('\n-- the data folder is made private on Windows also when it already exists (E1) --')
  {
    const R = path.join(ROOT, 'acl-root')
    const calls = []
    const spy = (out) => (cmd, args, o, cb) => { calls.push(args.join(' ')); if (args.length === 1) cb(null, out); else cb(null, '') }
    store.ensureRoot(R, { platform: 'win32', user: 'alice', execFile: spy('') })
    check('a new folder is locked down at once', calls.length === 1 && calls[0] === R + ' /inheritance:r /grant:r alice:(OI)(CI)F', calls.join(' | '))
    calls.length = 0
    store.ensureRoot(R, { platform: 'win32', user: 'alice', execFile: spy(R + ' BUILTIN\Users:(I)(OI)(CI)(M)\n NT AUTHORITY\SYSTEM:(I)(OI)(CI)(F)\n') })
    check('an existing one that still inherits its parent\'s access (made by something else first) is locked down',
      calls.length === 2 && calls[0] === R && /\/inheritance:r/.test(calls[1]), calls.join(' | '))
    calls.length = 0
    store.ensureRoot(R, { platform: 'win32', user: 'alice', execFile: spy(R + ' PC\alice:(OI)(CI)(F)\n') })
    check('one already private is only looked at', calls.length === 1 && calls[0] === R, calls.join(' | '))

    const H = path.join(fs.realpathSync(ROOT), 'acl-home')
    fs.mkdirSync(path.join(H, 'Documents'), { recursive: true })
    fs.writeFileSync(path.join(H, 'Documents', 'taxes.pdf'), 'x')
    const inherited = spy('X BUILTIN\\Users:(I)(OI)(CI)(M)\n')
    for (const [what, dir] of [['the home folder', H], ['a folder above it', path.dirname(H)], ['a folder with other things in it', path.join(H, 'Documents')]]) {
      calls.length = 0
      let made = false
      try { store.ensureRoot(dir, { platform: 'win32', user: 'alice', execFile: inherited, home: H }); made = true } catch {  }
      check('the access of ' + what + ' is never changed', calls.length === 0, what + ': ' + calls.join(' | ') + (made ? '' : ' (threw)'))
    }
    check('ownRoot: the home folder, a folder above it, a drive root and a folder with other things are not the Switcher\'s',
      !store.ownRoot(H, H) && !store.ownRoot(path.dirname(H), H) && !store.ownRoot(path.parse(H).root, H) && !store.ownRoot(path.join(H, 'Documents'), H))
    check('ownRoot: the default folder under home, and one holding only the Switcher\'s files, are',
      store.ownRoot(path.join(H, '.claude-switcher'), H) && store.ownRoot(R, H))
    {
      const libDir = path.join(__dirname, '..', 'lib')
      const made = new Set()
      for (const f of fs.readdirSync(libDir).filter((n) => n.endsWith('.js'))) {
        const src = fs.readFileSync(path.join(libDir, f), 'utf8')
        for (const m of src.matchAll(/path\.join\(root(?:\(\))?, '([^']+)'/g)) made.add(m[1])
        for (const m of src.matchAll(/path\.join\(root(?:\(\))?, ([A-Z_]+)\)/g)) {
          const c = new RegExp('const ' + m[1] + " = '([^']+)'").exec(src)
          if (c) made.add(c[1])
        }
      }
      const OR = path.join(ROOT, 'rf4-own')
      const missing = [...made].filter((n) => {
        fs.rmSync(OR, { recursive: true, force: true })
        fs.mkdirSync(path.join(OR, n), { recursive: true })
        return !store.ownRoot(OR, path.join(ROOT, 'rf4-home'))
      })
      check('ownRoot knows every folder and file the Switcher makes in its data folder (requests, pinkeys too)',
        made.has('requests') && made.has('pinkeys') && made.size > 15 && missing.length === 0, 'missing: ' + missing.join(', '))
      fs.rmSync(OR, { recursive: true, force: true })
    }
    const H2 = path.join(ROOT, 'fc-up', 'home')
    fs.mkdirSync(H2, { recursive: true })
    const up = path.dirname(H2)
    const drive = path.parse(H2).root
    check('rootFrom: a setting naming the home folder means the default .claude-switcher in it',
      store.rootFrom('~', H2) === path.join(H2, '.claude-switcher') && store.rootFrom(H2, H2) === path.join(H2, '.claude-switcher') &&
      store.rootFrom('.', H2) === path.join(H2, '.claude-switcher'), store.rootFrom('~', H2))
    check('rootFrom: a folder above it, or a drive\'s root, means a .claude-switcher folder inside it',
      store.rootFrom(up, H2) === path.join(up, '.claude-switcher') && store.rootFrom('..', H2) === path.join(up, '.claude-switcher') &&
      store.rootFrom(drive, H2) === path.join(drive, '.claude-switcher'), store.rootFrom(up, H2) + ' ' + store.rootFrom(drive, H2))
    check('rootFrom: any other folder is used as it is', store.rootFrom(path.join(H2, 'Documents'), H2) === path.join(H2, 'Documents') &&
      store.rootFrom('~/cs', H2) === path.join(H2, 'cs'))
    let refused = null
    try { store.ensureRoot(H2, { home: H2 }) } catch (e) { refused = e }
    check('ensureRoot refuses the home folder with a plain message, and makes nothing in it',
      !!refused && /can't be .*home folder.*claudeswitcher\.root/.test(refused.message) &&
      !fs.existsSync(path.join(H2, 'accounts')) && !fs.existsSync(path.join(H2, 'backups')), refused && refused.message)
    fs.writeFileSync(path.join(H2, 'registry.json'), '{"accounts":[]}')
    let kept = true
    try { store.ensureRoot(H2, { home: H2, platform: 'win32', user: 'alice', execFile: inherited }) } catch { kept = false }
    check('a home folder already holding Switcher data is used as before', kept && store.rootFrom('~', H2) === H2 && fs.existsSync(path.join(H2, 'accounts')))
    if (process.platform !== 'win32') {
      fs.chmodSync(path.join(H, 'Documents'), 0o755)
      store.ensureRoot(path.join(H, 'Documents'), { platform: 'darwin', home: H })
      check('a folder that is not the Switcher\'s keeps its mode on macOS', (fs.statSync(path.join(H, 'Documents')).mode & 0o777) === 0o755)
    }
  }

  console.log('\n-- labels on more than 500 chats (E9) --')
  {
    const LC = path.join(ROOT, 'labels-cap')
    fs.mkdirSync(LC, { recursive: true })
    store.updateRegistry(LC, (reg) => {
      const m = {}
      for (let i = 0; i < 500; i++) m['chat-' + String(i).padStart(4, '0')] = ['old']
      reg.autoContinueChatLabels = m
    })
    const got = store.setLabels(LC, 'chat', 'chat-new', ['fast'])
    const chats = store.getLabels(LC).chats
    check('a label put on chat 501 is stored, and setLabels says so', JSON.stringify(got) === '["fast"]' && JSON.stringify(chats['chat-new']) === '["fast"]', JSON.stringify(got))
    check('the oldest entry made room, and there are still 500', !('chat-0000' in chats) && Object.keys(chats).length === 500)
    store.setLabels(LC, 'chat', 'chat-0001', ['slow'])
    store.setLabels(LC, 'chat', 'chat-new2', ['x'])
    const c2 = store.getLabels(LC).chats
    check('a chat whose labels were changed counts as new again', JSON.stringify(c2['chat-0001']) === '["slow"]' && !('chat-0002' in c2) && 'chat-new2' in c2)
    fs.rmSync(LC, { recursive: true, force: true })
  }

  fs.rmSync(ROOT, { recursive: true, force: true })
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  assert.strictEqual(failed, 0, 'store tests failed')
}

main().catch((e) => { console.error(e); process.exit(1) })
