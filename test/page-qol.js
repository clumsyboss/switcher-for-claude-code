module.exports = function qolPage(js, css, check) {
  console.log('\n-- 1.7.1: the Accounts page, run on made-up state --')
  const all = (n) => [n].concat(...(n.kids || []).map(all))
  const simple = (x, s) => {
    const tag = (s.match(/^[a-z][\w-]*/) || [])[0]
    if (tag && x.tag !== tag) return false
    for (const m of s.matchAll(/\.([\w-]+)/g)) if (!x.classList.contains(m[1])) return false
    for (const m of s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) if (m[2] === undefined ? !(m[1] in x.attrs) : x.attrs[m[1]] !== m[2]) return false
    return true
  }
  const matchSel = (x, sel, scope) => {
    const parts = sel.replace(/\s*>\s*/g, ' > ').split(' ').filter(Boolean)
    const go = (node, i) => {
      if (parts[i] === ':scope' ? node !== scope : !simple(node, parts[i])) return false
      if (i === 0) return true
      if (parts[i - 1] === '>') return !!node.parent && go(node.parent, i - 2)
      for (let p = node.parent; p; p = p.parent) if (go(p, i - 1)) return true
      return false
    }
    return go(x, parts.length - 1)
  }
  const mk = (tag) => {
    const n = { tag, attrs: {}, kids: [], parent: null, own: '', on: {}, nodeType: 1, styles: {}, value: '',
      style: { setProperty(k, v) { n.styles[k] = v } },
      get className() { return n.attrs.class || '' }, set className(v) { n.attrs.class = String(v) },
      get textContent() { return n.own + n.kids.map((k) => k.textContent).join('') }, set textContent(v) { n.own = String(v); n.kids = [] },
      setAttribute(k, v) { n.attrs[k] = String(v) }, getAttribute(k) { return k in n.attrs ? n.attrs[k] : null }, removeAttribute(k) { delete n.attrs[k] },
      addEventListener(t, f) { (n.on[t] = n.on[t] || []).push(f) },
      append(...ks) { for (const k of ks) { if (k.parent) k.parent.kids = k.parent.kids.filter((x) => x !== k); k.parent = n; n.kids.push(k) } },
      replaceChildren(...ks) { n.kids = []; n.own = ''; n.append(...ks) },
      remove() { if (n.parent) n.parent.kids = n.parent.kids.filter((x) => x !== n); n.parent = null },
      replaceWith(o) { const p = n.parent; if (!p) return; o.parent = p; p.kids[p.kids.indexOf(n)] = o; n.parent = null },
      querySelectorAll(sel) { return all(n).slice(1).filter((x) => x.nodeType === 1 && sel.split(',').some((s) => matchSel(x, s.trim(), n))) },
      querySelector(sel) { return n.querySelectorAll(sel)[0] || null },
      closest(sel) { for (let x = n; x; x = x.parent) if (x.nodeType === 1 && matchSel(x, sel, null)) return x; return null },
      contains(o) { return all(n).includes(o) }, focus() {} }
    n.classList = { add: (...c) => { n.className = [...new Set(n.className.split(' ').filter(Boolean).concat(c))].join(' ') },
      remove: (...c) => { n.className = n.className.split(' ').filter((x) => x && !c.includes(x)).join(' ') },
      contains: (c) => n.className.split(' ').includes(c),
      toggle: (c, on) => { const want = on === undefined ? !n.classList.contains(c) : !!on; if (want) n.classList.add(c); else n.classList.remove(c); return want } }
    const dk = (k) => 'data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
    n.dataset = new Proxy({}, { get: (t, k) => n.attrs[dk(k)], set: (t, k, v) => { n.attrs[dk(k)] = String(v); return true } })
    return n
  }
  const hh = (tag, props, ...kids) => {
    const el = mk(tag)
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue
      if (k === 'class') el.className = v
      else if (k === 'text') el.textContent = v
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else if (k !== 'style') el.setAttribute(k, v === true ? '' : v)
    }
    for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : { nodeType: 3, textContent: String(kid), kids: [], parent: null })
    return el
  }
  const fire = (n, t) => n && (n.on[t] || []).forEach((f) => f({ currentTarget: n, detail: 0, key: 'Enter', preventDefault() {}, stopPropagation() {} }))
  const textOf = (n) => (n ? n.textContent : '')
  const NOW = Date.now()
  const env = {
    state: null, sent: [], dialog: null, find: { q: '', sort: 'order', filter: 'all', searchOpen: false }, collapsed: new Set(),
    busy: new Set(), ex: null, lastJson: '', lastShape: '', rendered: false, receivedAt: NOW, stack: [], barWidth: new Map(), cvAnim: null,
    h: hh, icon: (name) => mk('i-' + name), avatar: () => mk('span'), hueOf: () => 0, orgText: (o) => (o && o.name) || null,
    noticeEl: (o) => hh('div', Object.assign({ class: 'notice ' + (o.tone || 'info') + (o.cls ? ' ' + o.cls : '') }, o.attrs),
      hh('div', { class: 'notice-text', text: String(o.text || '') }),
      (o.buttons || []).map((b) => hh('button', { class: 'btn ' + (b.cls || ''), 'data-fk': b.fk, title: b.title, onclick: b.onclick }, b.label))),
    vscode: { postMessage: (m) => env.sent.push(m) }, renderSafely() {}, patchUpdating() {},
    closeMenu() {}, toggleMenu() {}, openPinPanel() {}, openEdit() {}, uid: () => 'u1', closeEdit() { env.dialog = null },
    showDialog(box) { env.dialog = box }, xBtn: (fn) => hh('button', { class: 'dlg-x', onclick: fn }),
    waitStrip: () => mk('div'), labelDialog() {}, pref: (k) => ((env.state && env.state.prefs) || {})[k],
    keyOf: () => null, CSS: { escape: (x) => x }, document: { activeElement: null, createElementNS: (ns, t) => mk(t) },
    setInterval: () => 1, clearInterval() {}, svgEl: (tag, cls) => { const e = mk(tag); if (cls) e.setAttribute('class', cls); return e },
  }
  env.app = mk('main')
  const slice = (a, b) => { const i = js.indexOf(a); const j = js.indexOf(b, i + 1); return i > 0 && j > i ? js.slice(i, j) : 'throw new Error("missing ' + a.trim() + '")' }
  let P = null
  try {
    const src = [slice('  function now() {', '  const layer = h('),
      slice('  function actionsMenu(a) {', '  function settingsMenu() {'),
      slice('  function meter(key, title', '  function patchMeters() {'),
      slice('  const orgLabel = ', '  function paintSearch() {'),
      slice('  function weeklyHint(a) {', '  function thisChat() {'),
      slice('  const AC_MODES = [', '  function waitStrip('),
      slice('  function labelsOf(kind, key) {', '  let overlay = null')].join('\n')
    P = new Function('env', 'with (env) { ' + src + '\nreturn { actionsMenu, meter, meterSpecs, usageNotes, filterOptions, matches, sortKey, pinsSection, groupDialog, ' +
      'gotCardNote, cardNoteTick, cardNotes, autoContinueSection, labelLine, labelBtn } }')(env)
  } catch (e) { console.log('  (could not load the page code: ' + e.message + ')') }
  const ok = (f) => { try { return f() } catch (e) { console.log('    error: ' + e.message); return null } }
  check('the page\'s code for the 1.7.1 items runs here', !!P)
  if (!P) return
  const ago = (min) => NOW - min * 60000
  const L = (p, extra) => Object.assign({ percent: p, resetsAt: new Date(NOW + 3 * 3600e3).toISOString() }, extra)
  const acct = (name, extra) => Object.assign({ name, label: name.toUpperCase(), session: L(40), weekly: L(60), scoped: null, scopedAll: [], fetchedAtMs: ago(2) }, extra)
  const world = (accounts, extra) => {
    env.state = Object.assign({ now: NOW, accounts, features: { keepAlive: true, autoContinue: true }, prefs: {}, pins: [], chatPins: [],
      autoContinue: { mode: 'switch', pick: 'room', early: 83, weekly: 99, pinned: 'move', pinnedEarly: 90, pinnedEarlySet: true, pinnedWeekly: 99 } }, extra)
    env.sent = []
    return env.state
  }
  const items = (menu) => (menu ? menu.kids.filter((k) => /^menuitem/.test(k.getAttribute('role') || '')) : [])
  const named = (menu, t) => items(menu).find((k) => textOf(k).startsWith(t)) || null
  const attr = (n, k) => (n ? n.getAttribute(k) : null)

  const fable = acct('w', { scoped: L(50, { model: 'Fable' }), scopedAll: [L(50, { model: 'Fable' })], keepAlive: { on: true, paused: null, lastAt: ago(60), nextAt: NOW + 4 * 3600e3 } })
  world([fable, acct('h')], { chatPins: [{ id: 'c1', name: 'w', title: 'One' }, { id: 'c2', name: 'w', title: 'Two' }] })
  const m = ok(() => P.actionsMenu(fable))
  const its = items(m).map(textOf)
  fire(named(m, 'Update usage'), 'click')
  check('⋯ menu: Update usage is the second item, and reads that account now (updateAccount)', its[0] === 'Edit name & icon' && its[1] === 'Update usage' &&
    JSON.stringify(env.sent) === '[{"type":"updateAccount","name":"w"}]', its.join(' | '))
  const inc = named(m, 'Include Fable')
  check('⋯ menu: "Include Fable" is a switch in the gear menu\'s style, on by default, named from the model limits, its tooltip saying when it counts',
    attr(inc, 'role') === 'menuitemcheckbox' && attr(inc, 'aria-checked') === 'true' && !!inc.querySelector('.switch') &&
    /counts for switching, at the weekly share \(99%\)/.test(attr(inc, 'title')))
  env.sent = []
  fire(inc, 'click')
  check('turning it off sends setIncludeModels off, and the switch moves at once', JSON.stringify(env.sent) === '[{"type":"setIncludeModels","name":"w","on":false}]' &&
    attr(inc, 'aria-checked') === 'false' && attr(inc && inc.querySelector('.switch'), 'aria-checked') === 'false', JSON.stringify(env.sent))
  const ka = named(m, 'Keep alive')
  check('⋯ menu: Keep alive is a switch too (no check mark), with the last and the next run in its tooltip', attr(ka, 'role') === 'menuitemcheckbox' &&
    !!ka.querySelector('.switch') && attr(ka, 'aria-checked') === 'true' && /Last started .+ · next about /.test(attr(ka, 'title')) && !ka.querySelector('i-check'), attr(ka, 'title'))
  env.sent = []
  fire(ka, 'click')
  check('and sends setKeepAlive', JSON.stringify(env.sent) === '[{"type":"setKeepAlive","name":"w","on":false}]', JSON.stringify(env.sent))
  check('⋯ menu: Add to group…; Open in a terminal and Sign in again say what they do; Forget account… has its ellipsis and its pin count',
    !!named(m, 'Add to group…') && /appears under Pinned/.test(attr(named(m, 'Open in a terminal'), 'title')) &&
    attr(named(m, 'Sign in again'), 'title') === 'Opens the browser to sign this account in again' && its[its.length - 1] === 'Forget account… (2 pinned)', its.join(' | '))
  check('a fine account has Sign in again low in the menu; one with no access has it third, under Update usage',
    its.indexOf('Sign in again') > its.indexOf('Add to group…') && items(ok(() => P.actionsMenu(acct('x', { noAccess: { since: ago(30) } })))).map(textOf)[2] === 'Sign in again')
  check('two model limits: "Include Fable and Opus"; none: no such switch',
    !!named(ok(() => P.actionsMenu(acct('t', { scopedAll: [L(10, { model: 'Opus' }), L(20, { model: 'Fable' })] }))), 'Include Fable and Opus') &&
    !named(ok(() => P.actionsMenu(acct('n'))), 'Include'))
  check('keep alive as sent before 1.7.1 (a bare true) still reads as on; paused, the item says so',
    attr(named(ok(() => P.actionsMenu(acct('o', { keepAlive: true }))), 'Keep alive'), 'aria-checked') === 'true' &&
    !!named(ok(() => P.actionsMenu(acct('p', { keepAlive: { on: true, paused: { reason: 'Claude Code stopped before answering', since: ago(5) } } }))), 'Keep alive (paused)'))

  const mtr = (a, kind, extra) => {
    world([a], extra)
    const sp = P.meterSpecs(a).find((x) => (kind === 'wk' ? /:wk$/ : kind === 'mdl' ? /:model$/ : /:5h$/).test(x[0]))
    return ok(() => P.meter(sp[0], sp[1], sp[2], sp[3], false, sp[4])) || mk('div')
  }
  const fillOf = (el) => el.querySelector('.track > i') || mk('i')
  const tickAt = (el) => { const t = el.querySelector('.tick'); return t ? t.styles.left : null }
  const tipOf = (el) => attr(el.querySelector('.track'), 'title')
  let el = mtr(acct('a', { session: L(75) }), '5h')
  check('S7: the 5-hour bar has a thin line at the 5-hour share (83%), and turns amber 10 points under it', tickAt(el) === '83%' && fillOf(el).className === 'warn' && el.classList.contains('near'))
  check('the pinned chats\' share is in the bar\'s tooltip, not a second line', tipOf(el) === 'Switches at 83% · pinned chats move at 90%' && el.querySelectorAll('.tick').length === 1, tipOf(el))
  el = mtr(acct('a', { session: L(85) }), '5h')
  check('red at the line or past it, though not used up', fillOf(el).className === 'bad' && el.classList.contains('over') && !el.classList.contains('out'))
  check('green further down', fillOf(mtr(acct('a', { session: L(70) }), '5h')).className === '')
  el = mtr(acct('a', { scoped: L(90, { model: 'Fable' }), scopedAll: [L(90, { model: 'Fable' })] }), 'mdl')
  check('the weekly and model bars have their line at the weekly share (99%), amber from 89%', tickAt(el) === '99%' && fillOf(el).className === 'warn' && tickAt(mtr(acct('a'), 'wk')) === '99%')
  el = mtr(acct('a', { session: L(92) }), '5h', { autoContinue: { mode: 'switch', early: null, weekly: 95, pinned: 'move' } })
  check('"Hits its limit": no line, amber from 90%, red only at 100%', tickAt(el) === null && fillOf(el).className === 'warn' && !tipOf(el))
  el = mtr(acct('a', { weekly: L(97) }), 'wk', { shares: { mode: 'switch', early: 80, weekly: 100, pinnedEarly: null, pinnedWeekly: 95 } })
  check('the extension\'s shares are used when sent; a weekly share of 100 (only when used up) draws no line', tickAt(el) === null && fillOf(el).className === 'warn' &&
    tickAt(mtr(acct('a'), '5h', { shares: { mode: 'switch', early: 80, weekly: 100 } })) === '80%')
  check('no auto-continue (an edition without it): no lines', tickAt(mtr(acct('a'), '5h', { autoContinue: null })) === null)
  el = mtr(acct('a', { includeModels: false, scoped: L(99, { model: 'Fable' }), scopedAll: [L(99, { model: 'Fable' })] }), 'mdl')
  check('P1: Include Fable off keeps the Fable bar, faded, with no line and "Not counted for switching"', el.classList.contains('faded') && tickAt(el) === null &&
    tipOf(el) === 'Not counted for switching' && textOf(el.querySelector('.val')) === '99%')
  const fab = P.meterSpecs(acct('a', { scoped: L(5, { model: 'Fable' }), scopedAll: [L(5, { model: 'Fable' })] }))
  const fabList = P.meterSpecs(acct('a', { scoped: L(5, { model: 'Fable' }) }), true)
  check('S6: the model meter reads "Fable weekly" on the card and in the list', fab[1][1] === 'Fable weekly' && fabList[1][1] === 'Fable weekly', fab[1][1] + ' / ' + fabList[1][1])
  el = mtr(acct('a', { fetchedAtMs: ago(120), session: L(0, { resetSince: true }) }), '5h')
  check('S2: an old reading never shows "0%, already reset": no figure, "Last read 2 h ago"', textOf(el.querySelector('.val')) === '–' &&
    textOf(el.querySelector('.w-long')) === 'Last read 2 h ago' && !/Already reset/.test(textOf(el)), textOf(el))
  el = mtr(acct('a', { fetchedAtMs: ago(5), session: L(0, { resetSince: true }) }), '5h')
  check('a fresh one still says it reset', textOf(el.querySelector('.val')) === '0%' && textOf(el.querySelector('.w-long')) === 'Already reset')
  check('S1: a failing reading fades the bars', mtr(acct('a', { read: { failKind: 'forbidden', failSince: ago(40), lastOkAt: ago(50) } }), '5h').classList.contains('faded'))
  const chip = (min) => mtr(acct('a', { fetchedAtMs: min === null ? null : ago(min) }), 'wk').querySelector('.fresh') || mk('span')
  check('S3, S5: the age is plain under 30 min, amber after, red after 6 hours; "Never read" in amber', !chip(10).classList.contains('old') && chip(40).classList.contains('old') &&
    !chip(40).classList.contains('older') && chip(7 * 60).classList.contains('older') && textOf(chip(null)) === 'Never read' && chip(null).classList.contains('old'))
  check('6 hours old fades the bars too, 40 minutes doesn\'t', mtr(acct('a', { fetchedAtMs: ago(7 * 60) }), '5h').classList.contains('faded') &&
    !mtr(acct('a', { fetchedAtMs: ago(40) }), '5h').classList.contains('faded'))

  const strips = (a, extra) => { world([a], extra); return ok(() => P.usageNotes(a)) || mk('div') }
  let st = strips(acct('a', { noAccess: { since: ago(30) }, read: { failKind: 'forbidden', failSince: ago(40) } }))
  const na = st.querySelector('.no-access')
  check('P4: no access says "No access since …. The subscription or seat may have ended.", with Update usage and Sign in again', !!na &&
    /^No access since .+\. The subscription or seat may have ended\.$/.test(textOf(na.querySelector('.notice-text'))) &&
    na.querySelectorAll('button').map(textOf).join() === 'Update usage,Sign in again' && !st.querySelector('.u-read'))
  env.sent = []
  if (na) { fire(na.querySelectorAll('button')[0], 'click'); fire(na.querySelectorAll('button')[1], 'click') }
  check('its buttons read that account now and sign it in again', JSON.stringify(env.sent) === '[{"type":"updateAccount","name":"a"},{"type":"relogin","name":"a"}]', JSON.stringify(env.sent))
  st = strips(acct('a', { read: { failKind: 'network', failSince: ago(30), lastOkAt: ago(90) } }))
  check('S1: a failing reading says "Couldn’t be read since …", the plain reason in its tooltip', /^Couldn’t be read since /.test(textOf(st.querySelector('.u-read .u-text'))) &&
    /didn’t answer/.test(attr(st.querySelector('.u-read'), 'title')))
  const nxt = (n, extra) => { const s = strips(acct('a', { next: n, nextKey: 'k1' }), extra); return s.querySelector('.u-next') ? textOf(s.querySelector('.u-next .u-text')) : null }
  check('S33: the account picked next says so: your chats, your pinned chats, or both', nxt({ main: true, pinned: false, labels: [] }) === 'Your chats switch here next' &&
    nxt({ main: false, pinned: true, labels: [] }) === 'Your pinned chats switch here next' && nxt({ main: true, pinned: true, labels: [] }) === 'Your chats and pinned chats switch here next')
  check('a label\'s chats only with labels on (they are off in this release: then nothing)',
    nxt({ main: false, pinned: false, labels: ['Fable'] }, { features: { labels: true } }) === 'Your Fable chats switch here next' && nxt({ main: false, pinned: false, labels: ['Fable'] }) === null)
  check('closed, it stays hidden until a different account has been next (a new key)', nxt({ main: true }, { prefs: { dismissedNotes: { 'a:next': 'k1' } } }) === null &&
    nxt({ main: true }, { prefs: { dismissedNotes: { 'a:next': 'k0' } } }) === 'Your chats switch here next')
  check('the extension\'s "closed" (next all false) shows nothing', nxt({ main: false, pinned: false, labels: [] }) === null)
  const nA = acct('z', { next: { main: true }, nextKey: 'k9' })
  st = strips(nA)
  env.sent = []
  fire(st.querySelector('.u-next .u-x'), 'click')
  check('its X sends dismissNext with the key, and hides it at once', JSON.stringify(env.sent) === '[{"type":"dismissNext","name":"z","key":"k9"}]' &&
    !(P.usageNotes(nA) || mk('div')).querySelector('.u-next'), JSON.stringify(env.sent))
  st = strips(acct('a', { keepAlive: { on: true, paused: { reason: 'Claude Code stopped before answering', since: ago(3) } } }))
  check('P2: keep alive paused says why, on the card', textOf(st.querySelector('.u-ka .u-text')) === 'Keep alive paused: Claude Code stopped before answering')

  const cn = acct('q')
  world([cn])
  P.gotCardNote({ type: 'cardNote', name: 'q', text: 'Updated: 5h 65%, F 17%, W 33%', tone: 'ok', id: 1 })
  const noteNow = () => (ok(() => P.usageNotes(cn)) || mk('div')).querySelector('.c-note')
  let note = noteNow()
  check('S9, S10: a card note shows inside the card in the strip style, its ring at 5', !!note && note.classList.contains('u-line') &&
    textOf(note.querySelector('.u-text')) === 'Updated: 5h 65%, F 17%, W 33%' && textOf(note.querySelector('.ring-n')) === '5')
  P.cardNoteTick()
  note = noteNow()
  check('it counts down: 4 …', textOf(note && note.querySelector('.ring-n')) === '4')
  fire(note, 'mouseenter'); P.cardNoteTick(); P.cardNoteTick()
  check('… holds while the mouse is over it', textOf((noteNow() || mk('div')).querySelector('.ring-n')) === '4')
  fire(note, 'mouseleave'); for (let i = 0; i < 4; i++) P.cardNoteTick()
  check('then goes', !P.cardNotes.has('q') && !P.usageNotes(cn))
  P.gotCardNote({ type: 'cardNote', name: 'q', text: 'Couldn’t read its usage: Anthropic didn’t answer', tone: 'fail', id: 2 })
  for (let i = 0; i < 9; i++) P.cardNoteTick()
  note = noteNow()
  check('a failure stays until closed, with no ring', !!note && note.classList.contains('fail') && !note.querySelector('.ring') &&
    (fire(note.querySelector('.u-x'), 'click'), !P.cardNotes.has('q')))

  const f1 = acct('f1', { groups: ['Clients'], needsLogin: true })
  const f2 = acct('f2', { session: L(93), groups: ['Clients', 'Home'] })
  const f3 = acct('f3', { read: { failKind: 'rate', failSince: ago(10) } })
  const f4 = acct('f4')
  world([f1, f2, f3, f4], { groups: ['Clients', 'Home', 'Empty'], chatPins: [{ id: 'x', name: 'f4', title: 'X' }] })
  const opts = ok(() => P.filterOptions(env.state.accounts)) || []
  check('S20: the filter offers your groups, then Needs attention, Near a limit (90%+), Has pinned chats and No pinned chats, each with a count',
    JSON.stringify(opts.map((o) => o[0] + '=' + o[2])) === JSON.stringify(['all=4', 'grp:Clients=2', 'grp:Empty=0', 'grp:Home=1', 'attention=2', 'near=1', 'pin=1', 'nopin=3']) &&
    opts.find((o) => o[0] === 'near')[1] === 'Near a limit (90%+)', JSON.stringify(opts))
  const pick = (f) => { env.find.filter = f; return env.state.accounts.filter((a) => P.matches(a)).map((a) => a.name).join() }
  check('each filter keeps its accounts', pick('grp:Clients') === 'f1,f2' && pick('attention') === 'f1,f3' && pick('near') === 'f2' && pick('pin') === 'f4' && pick('nopin') === 'f1,f2,f3')
  env.find.filter = 'all'
  check('S1: the sorts treat figures that can\'t be read as unknown (after all the others)', P.sortKey(f3, 'session') > 100 && P.sortKey(f4, 'session') === 40 && P.sortKey(f3, 'reset') === Infinity)
  check('S21: "Most Fable limits" sorts by the model limit, the soonest weekly reset by the weekly one',
    P.sortKey(acct('m', { scopedAll: [L(30, { model: 'Fable' })] }), 'model') === 30 &&
    P.sortKey(acct('r', { weekly: L(10, { resetsAt: new Date(NOW + 7200e3).toISOString() }) }), 'reset-weekly') === NOW + 7200e3)
  env.dialog = null
  P.groupDialog('f2')
  const rowsOf = () => (env.dialog ? env.dialog.querySelectorAll('.group-row') : [])
  const swOf = (g) => { const r = rowsOf().find((x) => textOf(x.querySelector('.nm')) === g); return r ? r.querySelector('.switch') : null }
  check('Add to group… lists every group with a switch; an empty one has a bin', rowsOf().length === 3 && attr(swOf('Clients'), 'aria-checked') === 'true' &&
    attr(swOf('Empty'), 'aria-checked') === 'false' && !!(env.dialog && env.dialog.querySelector('[data-fk="grp-del:Empty"]')))
  env.sent = []
  fire(swOf('Home'), 'click'); fire(swOf('Empty'), 'click')
  const input = env.dialog && env.dialog.querySelector('input')
  if (input) { input.value = 'New one'; fire(env.dialog.querySelector('.label-new > button'), 'click') }
  check('its switches send groupRemove and groupAdd; a new group sends groupCreate, then groupAdd',
    JSON.stringify(env.sent) === '[{"type":"groupRemove","name":"f2","group":"Home"},{"type":"groupAdd","name":"f2","group":"Empty"},' +
    '{"type":"groupCreate","group":"New one"},{"type":"groupAdd","name":"f2","group":"New one"}]', JSON.stringify(env.sent))
  env.state.groups = ['Clients', 'Spare']
  P.groupDialog('f4')
  env.sent = []
  fire(env.dialog && env.dialog.querySelector('[data-fk="grp-del:Spare"]'), 'click')
  check('an empty group can be deleted (groupDelete)', JSON.stringify(env.sent) === '[{"type":"groupDelete","group":"Spare"}]', JSON.stringify(env.sent))

  world([acct('a'), acct('b')], { pins: [{ folder: '/w/site', name: 'b', account: 'b', label: 'B', running: true }],
    chatPins: [{ id: 'c1', name: 'a', label: 'A', title: 'Fix tests', running: true, terminal: true }, { id: 'c2', name: 'b', label: 'B', title: 'Docs', running: false }] })
  const sec = ok(() => P.pinsSection()) || mk('section')
  const heads = sec.querySelectorAll('.pin-group-head').map((x) => textOf(x.querySelector('.pg-name')) + ':' + textOf(x.querySelector('.pg-n')))
  check('S37: Pinned has a count in its heading, grouped by account in the accounts\' order', textOf(sec.querySelector('h2')) === 'Pinned3' &&
    JSON.stringify(heads) === '["A:1 · 1 running now","B:2 · 1 running now"]' &&
    textOf((sec.querySelectorAll('.pin-row').find((r) => !r.classList.contains('chat')) || mk('div')).querySelector('.who')) === 'folder · running now', JSON.stringify(heads))
  const whos = sec.querySelectorAll('.pin-row.chat').map((r) => textOf(r.querySelector('.who')))
  check('each chat says running now or not open; a terminal chat has the terminal mark', JSON.stringify(whos) === '["terminal chat · running now","chat · not open"]' &&
    !!(sec.querySelector('.pin-row.chat.running') || mk('div')).querySelector('i-terminal'), JSON.stringify(whos))

  world([acct('a', { scopedAll: [L(1, { model: 'Fable' })] })], { autoContinue: { mode: 'switch', pick: 'room', early: null, weekly: 95, pinned: 'move', pinnedEarly: null } })
  let ac = ok(() => P.autoContinueSection()) || mk('section')
  const notes = ac.querySelectorAll('.ac-note').map(textOf)
  check('S26, S28: "Hits its limit" says "Weekly and Fable: only when used up"; the pinned row adds the 98% rule',
    notes[0] === 'Weekly and Fable: only when used up.' && notes[1] === 'Weekly and Fable: only when used up. A pinned chat moves only to an account under 98% of its limits.', JSON.stringify(notes))
  world([acct('a', { scopedAll: [L(1, { model: 'Fable' })] })], { autoContinue: { mode: 'switch', pick: 'room', early: 83, weekly: 99, pinned: 'move', pinnedEarly: 90, pinnedWeekly: 100 } })
  ac = ok(() => P.autoContinueSection()) || mk('section')
  const shared = (() => { world([acct('a')], { shares: { mode: 'switch', early: null, weekly: 95, pinnedEarly: null, pinnedWeekly: 95, pinnedMax: 97 } }); return ok(() => P.autoContinueSection()) || mk('section') })()
  check('the "up to N%" rule follows the extension\'s shares.pinnedMax', /under 97% of its limits/.test(shared.querySelectorAll('.ac-note').map(textOf).join()))
  world([acct('a', { scopedAll: [L(1, { model: 'Fable' })] })], { autoContinue: { mode: 'switch', pick: 'room', early: 83, weekly: 99, pinned: 'move', pinnedEarly: 90, pinnedWeekly: 100 } })
  check('S26: at a share, "At 83% · weekly and Fable at 99%", and the pinned row its own', textOf(ac.querySelector('[data-menu="ac-when:x"]')).trim() === 'At 83% · weekly and Fable at 99%' &&
    textOf(ac.querySelector('[data-menu="ac-pinned-when:x"]')).trim() === 'Pinned chat at 90% · weekly and Fable only when used up' &&
    ac.querySelectorAll('.ac-note').map(textOf).join() === 'A pinned chat moves only to an account under 98% of its limits.')

  world([acct('a')], { labels: { accounts: { a: ['Fable'] }, chats: {}, folders: {}, all: ['Fable'] }, features: { labels: false } })
  check('P3: labels off (the main edition): no tag button and no label line, though labels are stored', P.labelBtn(env.state.accounts[0]) === null && P.labelLine('chat', 'c1', 'X') === null)
  env.state.features = { labels: true }
  check('labels on: they show', P.labelBtn(env.state.accounts[0]) !== null)

  check('P4: the Switch button is off with the reason when an account has no access, on the card and in the list',
    /disabled: switching \|\| hasNoAccess\(a\) \|\| null, 'data-fk': 'switch:' \+ a\.name,\s*title: hasNoAccess\(a\) \? noAccessWhy\(a\)/.test(js) &&
    /l-switch', disabled: switching \|\| hasNoAccess\(a\) \|\| null[^\n]*title: hasNoAccess\(a\) \? noAccessWhy\(a\)/.test(js))
  check('S5: a list row shows its age, and No access in place of its bars', /class: 'fresh l-age'/.test(js) && /'No access since ' \+ clockText\(rd\.noAccess\)/.test(js))
  check('the page takes the pushed card notes, never redrawing for them', /msg\.type === 'cardNote'\) \{ if \(!ex\) gotCardNote\(msg\); return \}/.test(js))
  check('S4: the age is never hidden on a narrow card (no age-gone step)', !/age-gone/.test(js) && !/age-gone/.test(css))
  check('S21: the sorts keep their words, add "Most Fable limits" and split the soonest reset, with no "closest to any limit"',
    /\['model', 'Most MODEL limits'/.test(js) && /\['reset', 'Soonest session reset'/.test(js) && /\['reset-weekly', 'Soonest weekly reset'/.test(js) &&
    /\['session', 'Most session limits'/.test(js) && /\['weekly', 'Most weekly limits'/.test(js) && !/closest to any limit/i.test(js))
  check('the ring moves in steps of 300ms or less', /\.c-note \.ring-arc \{ transition: stroke-dashoffset \.3s linear; \}/.test(css))
  check('S42: the pin panel marks a terminal chat the same way, and says whether it is running',
    /icon\(c\.terminal \? 'terminal' : 'chat', 'sm'\)\),\s*h\('div', \{ class: 'grow' \}, h\('span', \{ class: 't'/.test(js) && /\[c\.terminal \? 'Terminal chat' : 'Chat', c\.running === true \? 'running now'/.test(js))
  check('a reading\'s new time alone does not redraw the page (only the ages move)', /read: read\(a\.read\)/.test(js) && /failKind: r\.failKind \|\| null, failSince: r\.failSince \|\| null/.test(js))
}
