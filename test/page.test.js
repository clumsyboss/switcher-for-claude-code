require('./fake-security')

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const page = require('../ui/page.js')
const store = require('../lib/store.js')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const base = { cspSource: 'vscode-resource://x', cssUri: 'vscode-resource://x/media/accounts.css', jsUri: 'vscode-resource://x/media/accounts.js' }
const csp = (html) => (html.match(/Content-Security-Policy" content="([^"]+)"/) || [])[1] || ''

console.log('\n-- security policy --')
const tab = page.render(base)
const pol = csp(tab).replace(/&amp;/g, '&')
check('everything is denied by default', /default-src 'none'/.test(pol), pol)
check('scripts only with this render\'s nonce', /script-src 'nonce-[A-Za-z0-9]{16,}'/.test(pol) && !/unsafe/.test(pol))
check('styles only from the extension (and the nonce\'d font rule)', /style-src vscode-resource:\/\/x 'nonce-/.test(pol))
check('fonts and images only from the extension', /font-src vscode-resource:\/\/x/.test(pol) && /img-src vscode-resource:\/\/x data:/.test(pol))
check('no http(s) anywhere in the page', !/https?:\/\//.test(tab))
check('both script tags carry the nonce', (tab.match(/<script nonce="[A-Za-z0-9]+"/g) || []).length === 2)
const nonce = (pol.match(/'nonce-([A-Za-z0-9]+)'/) || [])[1]
check('and it is the policy\'s nonce', tab.split('nonce="' + nonce + '"').length - 1 === 2)
check('a fresh nonce for every render', csp(page.render(base)) !== csp(page.render(base)))

console.log('\n-- layouts --')
check('tab by default', tab.includes('<body class="layout-tab">') && tab.includes('__LAYOUT__="tab"'))
const side = page.render({ ...base, layout: 'sidebar' })
check('sidebar on request', side.includes('<body class="layout-sidebar">') && side.includes('__LAYOUT__="sidebar"'))
check('anything else falls back to the tab', page.render({ ...base, layout: '"><script>' }).includes('layout-tab'))

console.log('\n-- the codicon font --')
check('no font rule when VS Code offers none', !tab.includes('@font-face') && tab.includes('__HAS_FONT__=false'))
const withFont = page.render({ ...base, fontUri: 'vscode-resource://x/out/media/codicon.ttf' })
check('a nonce\'d @font-face when it does', /<style nonce="[A-Za-z0-9]+">@font-face/.test(withFont) && withFont.includes('__HAS_FONT__=true'))
check('attribute values are escaped', page.render({ ...base, cssUri: 'a"><script>x</script>' }).includes('a&quot;&gt;') === false &&
  !page.render({ ...base, cssUri: 'a"><script>x</script>' }).includes('"><script>x'))

console.log('\n-- the icon picker --')
const ids = Object.keys(page.ICONS)
check('every icon is valid for the status bar', ids.every((i) => store.validIcon(i)), ids.filter((i) => !store.validIcon(i)).join(','))
check('every glyph code is a codicon code point',
  ids.every((i) => [].concat(page.ICONS[i]).every((c) => Number.isInteger(c) && c >= 0xe000 && c <= 0xf8ff)))
check('gaming is offered', page.ICONS.game === 60439)
check('cloud + lightning is offered as a pair', JSON.stringify(page.ICONS['cloud+zap']) === '[60330,60038]')
check('the pair renders as two codicons in the status bar', store.iconText('cloud+zap') === '$(cloud)$(zap)')
check('a single icon renders as one', store.iconText('game') === '$(game)')
check('friendly names only for icons that exist', Object.keys(page.ICON_NAMES).every((k) => k in page.ICONS))
check('a pair of more than two is refused', !store.validIcon('cloud+zap+flame') && !store.validIcon('cloud+') && !store.validIcon('+zap'))

console.log('\n-- the client script --')
const js = fs.readFileSync(path.join(__dirname, '..', 'media', 'accounts.js'), 'utf8')
check('innerHTML is used once, for the built-in SVG icons only', (js.match(/innerHTML/g) || []).length === 1 &&
  /span\.innerHTML = '<svg class="i '/.test(js))
check('nothing else turns a string into markup anywhere on the page (outerHTML, insertAdjacentHTML, document.write, DOMParser, a fragment from a string, srcdoc)',
  !/outerHTML\s*\+?=(?!=)|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|srcdoc|parseFromString|setHTMLUnsafe/.test(js))
check('account names, emails and folders go in as text', /text: a\.label/.test(js) && /text: p\.folder/.test(js))
check('no eval, no Function, no network', !/\beval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/.test(js))
console.log('\n-- the activity log --')
const logBlock = js.slice(js.indexOf("let view = 'accounts'"), js.indexOf('function logButton'))
const logCss = fs.readFileSync(path.join(__dirname, '..', 'media', 'accounts.css'), 'utf8')
check('the log words every kind of entry the extension can send', ['switch', 'stop', 'wait', 'waitend', 'continue', 'phone', 'phonestart', 'keepalive', 'lastday', 'roomagain']
  .every((k) => new RegExp("case '" + k + "'").test(logBlock)))
check('chat titles, accounts and message words in the log go in as text', /text: w\.title/.test(logBlock) && /text: w\.why/.test(logBlock) &&
  /text: w\.sub/.test(logBlock) && !/innerHTML/.test(logBlock))
check('the away notice is drawn by noticeEl, so its buttons sit in a row under the words, at the right, like every notice',
  /noticeEl\(\{ tone: 'info', icon: 'history', cls: 'banner away'/.test(js) && !/h\('(?:div|section)', \{ class: 'notice(?:[ ']|-actions)/.test(logBlock) &&
  /\.notice-actions \{[^}]*justify-content: flex-end/.test(logCss))
check('the log draws a few days at a time and asks for older ones', /logShow/.test(logBlock) && /send\('logMore'/.test(logBlock) && /content-visibility: auto/.test(logCss))
check('the log has no subtitle under its title', !/What Switcher did, which chats stopped/.test(js))
check('narrow, the log filters become one pill that opens a menu of the five filters, drawn as text',
  (logBlock.match(/class: 'lg-chip lg-pill'/g) || []).length === 1 && /toggleMenu\('log-filter'/.test(logBlock) && /kind === 'log-filter' \? logFilterMenu\(\)/.test(js) &&
  /function logFilterMenu[\s\S]*LOG_FILTERS\.map[\s\S]*role: 'menuitemradio'[\s\S]*aria-checked/.test(logBlock) && /function logFilterMenu[\s\S]*icon\('check'/.test(logBlock) &&
  /'aria-haspopup': 'menu'/.test(logBlock) && !/innerHTML/.test(logBlock))
check('the pill replaces the chips only when the one-row chips are wider than the room, measured', /chips\.offsetWidth > box\.clientWidth/.test(logBlock) &&
  /fitLogFilter\(\)/.test(js.slice(js.indexOf('function drawLog()'))) && /\.lg-chips \{[^}]*flex-wrap: nowrap/.test(logCss) && /\.lg-filter\.pilled \.lg-chips \{[^}]*visibility: hidden/.test(logCss))
{
  const src = (js.match(/function gotAway\(a[^)]*\) \{[\s\S]*?\n  \}/) || [''])[0]
  const make = () => {
    const env = { away: null, awayDots: null, view: 'accounts', rendered: true, stack: [], ex: null, opened: 0, drawn: 0,
      openLog() { env.opened++; env.view = 'log' }, renderSafely() { env.drawn++ } }
    const fn = src ? new Function('env', 'with (env) { ' + src + '; return gotAway }')(env) : () => {}
    return { env, fn }
  }
  const payload = { from: 1000, to: 5000, entries: [{ at: 2000, kind: 'stop', chat: 'x' }] }
  const a = make()
  a.fn(payload)
  check('the summary sent to a page (no notice before) is shown as a card, as before', a.env.away && a.env.away.hidden === false && a.env.opened === 0 && a.env.drawn === 1)
  const b = make()
  b.fn(payload, true)
  check('"See the full log" pressed on the editor\'s notice goes straight to the log screen: no second card, the log opened once', !!b.env.away && b.env.away.hidden === true && b.env.opened === 1 && b.env.view === 'log')
  check('and the entries since the absence keep their dots', b.env.awayDots === 1000)
  const c = make()
  c.env.view = 'log'
  c.fn(payload, true)
  check('with the log screen already open, nothing is opened again', c.env.opened === 0 && c.env.away.hidden === true)
  const e = make()
  e.env.ex = { accounts: [] }
  e.fn(payload)
  check('while the example accounts show (the tour), an away message is kept but does not redraw the page with the real notice', !!e.env.away && e.env.away.hidden === false && e.env.drawn === 0 && e.env.opened === 0)
  const f = make()
  f.env.ex = { accounts: [] }
  f.fn(payload, true)
  check('and an open request still opens the log screen', f.env.opened === 1 && f.env.view === 'log')
  check('the page tells the extension when the log screen is closed, and reads the open flag of the message',
    /function closeLog\(\) \{[^}]*send\('logClose'\)/.test(js) && /gotAway\(msg\.away, msg\.open === true\)/.test(js))
  check('a phone run that began before the absence and went on after it counts in the card, as in the notice', /\(e\.until \|\| e\.at\) >= a\.from/.test(js))
  const logWords = js.slice(js.indexOf('const LOG_FILTERS'), js.indexOf('const openable'))
  check('the log names no device kind: its filter, its entries and its empty screen say another device',
    logWords.includes("['phone', 'From another device']") && logWords.includes("' from another device went to '") && logWords.includes("'A message from another device went to '") &&
    logWords.includes("'A chat was started from another device: '") && js.includes('or a message comes from another device, it shows up here.') &&
    !/from your phone/i.test(logWords) && !/from your phone/i.test(js.slice(js.indexOf('const phn ='), js.indexOf('const ka =')) ))
  check('While you were away says another device in the card and the notice',
    (js.slice(js.indexOf('const phn ='), js.indexOf('const ka =')).match(/from another device/g) || []).length === 2)
}
console.log('\n-- the update notices --')
const updBlock = (js.match(/const u = s\.update[\s\S]*?\n    if \(s\.registryError\)/) || [''])[0]
check('"Switcher X is available. You have Y." at the top of the page, before every other notice',
  /text: 'Switcher ' \+ u\.version \+ ' is available\. You have ' \+ u\.current \+ '\.'/.test(updBlock) &&
  js.indexOf('const u = s.update') < js.indexOf('if (s.registryError)'))
check('its notes go in as text, never as HTML or a link', /text: String\(u\.notes\)/.test(updBlock) && !/href|innerHTML|u\.url/.test(updBlock))
check('already on disk: one quiet line, "Restart extensions to finish updating to X.", with no buttons',
  /u\.restart\) \{\s*(?:\/\/[^\n]*\n\s*)?out\.push\(h\('div', \{ class: 'muted upd-restart', text: 'Restart extensions to finish updating to ' \+ u\.version \+ '\.' \}\)\)\s*\} else if/.test(updBlock))
check('three choices: Update, What\'s new, Later', ["{ label: 'Update',", "{ label: 'What’s new',", "{ label: 'Later',", "choice: 'later' }) }"].every((s) => updBlock.includes(s)), updBlock.slice(0, 200))
check('"Updated to X" with its headlines as text, See all changes and a close button',
  /text: 'Updated to ' \+ w\.version/.test(updBlock) && /h\('li', \{ text: t(, title: t)? \}\)/.test(updBlock) &&
  updBlock.includes("{ label: 'See all changes',") && updBlock.includes("choice: 'close' })") && /onClose:/.test(updBlock))
check('not while the welcome dialog shows its own what\'s new', /w && typeof w\.version === 'string' && !s\.welcome/.test(updBlock))
check('it never stores anything itself', !/localStorage|sessionStorage|indexedDB|setState\(/.test(js))
const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'accounts.css'), 'utf8')
const noticeCls = ((updBlock.match(/cls: '(banner [\w -]+)', icon: 'sparkle'/) || [])[1] || '').split(' ')
const welcomeList = (js.match(/h\('ul', \{ class: '([\w-]+)' \}, items\.map/) || [])[1]
check('the "Updated to" notice has a class of its own, not the one the welcome dialog\'s list is styled by',
  noticeCls.length === 2 && noticeCls[0] === 'banner' && !!welcomeList && !noticeCls.includes(welcomeList) &&
  css.includes('.' + welcomeList + ' {'), noticeCls.join(' ') + ' / ' + welcomeList)
check('the stylesheet loads nothing from outside', !/url\(\s*['"]?https?:/.test(css) && !/@import/.test(css))
const durations = (css.match(/[\s,(](\d*\.?\d+)(m?s)\b/g) || [])
  .map((d) => d.trim().replace(/^[,(]/, '')).map((d) => d.endsWith('ms') ? parseFloat(d) : parseFloat(d) * 1000)
const loopMs = [...css.matchAll(/animation: [\w-]+ (\d*\.?\d+)s [^;]*infinite/g)].map((m) => parseFloat(m[1]) * 1000)
const longest = Math.max(...durations.filter((ms) => !loopMs.includes(ms)))
check('every transition and animation is 350ms or less (the shared slide is 350ms) (endless loops like the spinner aside)',
  longest <= 350, 'longest ' + longest + 'ms')
check('motion is switched off for people who ask for reduced motion', /prefers-reduced-motion: reduce/.test(css))

console.log('\n-- the design rules --')
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => [m[1].trim(), m[2]])
console.log('\n-- the What\'s new pop-up\'s width --')
{
  const upd = (js.match(/if \(w\.kind === 'update'\) \{[\s\S]*?\n    \} else \{/) || [''])[0]
  const inst = (js.match(/\n    \} else \{\n      box = h\('div', \{ class: '[^']*'[\s\S]*?showDialog\(box/) || [''])[0]
  const cls = (inst.match(/box = h\('div', \{ class: '([^']*)'/) || [])[1] || ''
  const ucls = (upd.match(/box = h\('div', \{ class: '([^']*)'/) || [])[1] || ''
  const own = ucls.split(' ').filter((c) => c && !cls.split(' ').includes(c))
  check('the update pop-up carries a class of its own, and the first-install welcome does not',
    !!upd && !!inst && ucls.startsWith('dialog welcome ') && cls === 'dialog welcome' && own.length === 1, ucls + ' / ' + cls)
  const rule = rules.find((r) => own.length === 1 && r[0] === '.dialog.welcome.' + own[0])
  const decl = (name) => ((rule && rule[1].match(new RegExp('(?:^|[;\\s])' + name + ':\\s*([^;]+)')) || [])[1] || '').trim()
  check('its rule is as wide as its content, at least 320 px and at most the welcome\'s 420 px, and inside a narrow view',
    !!rule && decl('width') === 'fit-content' && decl('min-width') === 'min(100%, 320px)' && decl('max-width') === 'min(100%, 420px)', rule && rule[1])
  const base = rules.find((r) => r[0] === '.dialog.welcome')
  check('the first-install welcome keeps its 420 px', !!base && /width:\s*min\(100%, 420px\)/.test(base[1]))
}
console.log('\n-- one element for every notice --')
const noticeFn = (js.match(/function noticeEl\(o\) \{[\s\S]*?\n  \}\n/) || [''])[0]
check('one builder, noticeEl, draws every notice', !!noticeFn && (js.match(/function noticeEl\(/g) || []).length === 1)
check('no notice is built by hand: nothing makes an element with the class banner, note, alert, wait-strip or the old text and button classes',
  !/h\('div', \{ class: '(?:banner|note(?!-stack)|alert|wait-strip|note-text|note-actions|banner-actions)\b/.test(js))
check('the corner notices, the sign-in alert, the Reopen now strip, every notice at the top of the page, While you were away and the phone pop-up\'s two notices all call it',
  (js.match(/noticeEl\(\{/g) || []).length === 16 && /noticeEl\(\{[^\n]*cls: 'note'/.test(js) && /noticeEl\(\{ tone: 'bad', cls: 'float alert'/.test(js) &&
  /noticeEl\(\{ cls: 'inline wait-strip'/.test(js) && (js.match(/cls: 'banner/g) || []).length === 10)
const stackFn = (js.match(/function usageNotes\(a\) \{[\s\S]*?\n  \}\n/) || [''])[0]
check('the sign-in alert is a strip in the usage strips stack (last, nearest the toggles, no X); the Reopen now strip stays inline',
  !!stackFn && stackFn.indexOf("cls: 'float alert'") > 0 && !/float alert[^\n]*onClose/.test(stackFn) && /showX \? strip\('u-extra'[\s\S]*,\n\s+signIn\)/.test(stackFn) &&
  !/inline alert|stripRoom/.test(js) && /noticeEl\(\{ cls: 'inline wait-strip'/.test(js))
check('an ended login keeps an empty room where its meters would be, so the stack of strips never reaches the header',
  /h\('div', \{ class: 'strip-room' \+ \(extraShown\(a\) \? ' with-extra' : ''\)/.test(js) && /\.strip-room \{ flex: none; height: calc\(var\(--stack-h\) - 26px - var\(--card-gap\)\)/.test(css))
check('the sign-in strip has the usage strips look (the 80% fill, black text, radius, shadow), 8px inside on every side, the same in the compact view, solid in high contrast',
  /\.u-notes > \.notice\.float \{[^}]*padding: 8px;[^}]*box-shadow: 0 2px 8px[^}]*color: #000/.test(css) && !/compact-view[^{]*\.notice\.float/.test(css) &&
  /vscode-high-contrast \.u-notes > \.notice\.float/.test(css) && !/\.btn\.signin-btn \.btn-text \{ display: none/.test(css))
check('its buttons come after the text and the X, and the first one is primary',
  noticeFn.indexOf('notice-body') < noticeFn.indexOf('notice-x') && noticeFn.indexOf('notice-x') < noticeFn.indexOf('notice-actions') &&
  /i === 0 \? 'primary' : 'ghost'/.test(noticeFn))
check('its text goes in as text', /text: String\(o\.text \|\| ''\)/.test(noticeFn) && !/innerHTML/.test(noticeFn))
const ruleOf = (sel) => (rules.find((r) => r[0] === sel) || ['', ''])[1]
check('the stylesheet puts the buttons on the second row, from the text to the right edge, aligned right',
  /grid-row:\s*2/.test(ruleOf('.notice-actions')) && /grid-column:\s*2 \/ -1/.test(ruleOf('.notice-actions')) && /justify-content:\s*flex-end/.test(ruleOf('.notice-actions')))
check('and the text on the first row', /grid-row:\s*1/.test(ruleOf('.notice-body')))
check('the old separate button rows are gone from the stylesheet', !/banner-actions|note-actions|\.note-text|\.note-x|\.note > \.grow/.test(css))
const borders = []
for (const [sel, body] of rules) {
  for (const m of body.matchAll(/(?:^|;)\s*(border(?:-(?:top|right|bottom|left))?(?:-color)?)\s*:\s*([^;]+)/g)) {
    borders.push({ sel, prop: m[1], val: m[2].trim() })
  }
}
const strokes = borders.filter((b) => !(b.val === '0' || /transparent/.test(b.val) || /var\(--hc-border\)/.test(b.val) ||
  ((b.sel === '.card.live' || b.sel === '.lrow.live') && /var\(--live-stroke\)/.test(b.val)) ||
  ((b.sel === '.menu hr' || b.sel === '.foot') && /var\(--divider\)/.test(b.val))))
check('no strokes on anything — only the live account has one', strokes.length === 0,
  strokes.map((b) => b.sel + ' ' + b.prop + ': ' + b.val).join(' | '))
check('outside high contrast, that outline is invisible', /--hc-border: transparent;/.test(css) &&
  /body\.vscode-high-contrast[\s\S]{0,80}--hc-border: var\(--vscode-contrastBorder\)/.test(css))
const blurRule = 'body:not(.vscode-high-contrast):not(.vscode-high-contrast-light) .overlay { -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); }'
check('the page behind a pop-up is blurred as well as dimmed, except in high contrast and with reduced transparency',
  css.includes('background: rgb(0 0 0 / 0.5); }') && css.includes(blurRule) &&
  !/^\.overlay[^{]*\{[^}]*backdrop-filter/m.test(css) &&
  /@media \(prefers-reduced-transparency: reduce\) \{\s*body:not\(\.vscode-high-contrast\):not\(\.vscode-high-contrast-light\) \.overlay \{[^}]*backdrop-filter: none/.test(css))
check('boxes have 16px corners, buttons 8px', /--radius: 16px;/.test(css) && /--radius-sm: 8px;/.test(css))
const ruleFor = (sel) => (rules.find(([s]) => s === sel) || [])[1] || ''
check('pinned folders: 8px rows, 16px on the top of the first and the bottom of the last',
  /border-radius: var\(--radius-sm\)/.test(ruleFor('.pin-row')) &&
  /border-top-left-radius: var\(--radius\);\s*border-top-right-radius: var\(--radius\)/.test(ruleFor('.pin-row:first-child')) &&
  /border-bottom-left-radius: var\(--radius\);\s*border-bottom-right-radius: var\(--radius\)/.test(ruleFor('.pin-row:last-child')))
check('cards and buttons use those radii', /var\(--radius\)/.test(ruleFor('.card')) && /var\(--radius-sm\)/.test(ruleFor('.btn')))
check('Update usage is a ghost icon-only button, and the Pin buttons (end of the tools line) say "Pin" then an icon',
  /class: 'btn ghost icon-only', disabled: updating[^\n]*'data-fk': 'update'/.test(js) && /h\('span', \{ class: 'hp-word', text: 'Pin' \}\), icon\(ic, 'sm'\)/.test(js))
check('no status pills on the cards (the plan badge is the only pill)', !/text: 'Most room'|'Live'|In use/.test(js) && /class: 'plan-badge'/.test(js))
check('menus live in a layer of their own, above every card', /document\.body\.append\(layer\)/.test(js) &&
  /\.menu-layer \{ position: fixed;[^}]*z-index: 40/.test(css))
check('menus are built with h(), which skips empty items, never with a bare append (that printed "null")',
  !/\bmenu\.append\(/.test(js))
check('an unchanged state is not redrawn, so an open menu survives a focus change', /const same = json === lastJson/.test(js))

console.log('\n-- toggles and narrow cards --')
const px = (body, prop) => { const m = body.match(new RegExp('(?:^|[;{\\s])' + prop + ':\\s*(-?[\\d.]+)px')); return m ? Number(m[1]) : NaN }
const track = ruleFor('.switch'), knob = ruleFor('.switch::after'), on = ruleFor('.switch[aria-checked="true"]::after')
const shift = Number((on.match(/translateX\(([\d.]+)px\)/) || [])[1])
check('the switch has no border to push its knob off centre', /border: 0;/.test(track))
check('its knob sits the same distance from the top and bottom',
  px(track, 'height') - px(knob, 'height') === 2 * px(knob, 'top'), px(track, 'height') + ' / ' + px(knob, 'height') + ' / ' + px(knob, 'top'))
check('and from the left when off as from the right when on',
  px(track, 'width') - px(knob, 'width') - px(knob, 'left') === px(knob, 'left') + shift)
check('on whole pixels', [px(track, 'width'), px(track, 'height'), px(knob, 'width'), shift].every(Number.isInteger))
check('the weekly reset is a countdown, with no date', !/dateText|MONTHS|ordinal/.test(js) && /'Resets in ' \+ u/.test(js))
check('cards are 300px or wider, three to a row at most on a wide page, 8px apart',
  /minmax\(min\(100%, 300px\), 1fr\)/.test(css) && /\.page \{ max-width: 1180px;/.test(css) && /\.grid \{ display: grid; gap: 8px;/.test(css))
check('and may shrink to 250px only to keep two abreast (under 608px: two 300px cards and the gap)',
  /@container accounts \(width < 608px\) \{\s*\.grid \{ grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, 250px\), 1fr\)\); \}/.test(css))
check('text eases from 12.5px to 11.5px as a card goes from 300px to 250px',
  /\.card > \* \{ font-size: clamp\(11\.5px, calc\(11\.5px \+ \(100cqi - 220px\) \/ 50\), var\(--fs-max\)\); \}/.test(css))
check('a card short of room shortens Remote Control first, then shows the Switch icon alone, keeping their full names',
  /\.card-foot\.foot-short \.toggle \.tl\.has-short \.long \{ display: none; \}/.test(css) && /\.card-foot\.foot-icon \.btn\.switch-btn \.btn-text \{ display: none; \}/.test(css) &&
  /f\.classList\.add\('foot-short'\)[\s\S]{0,80}f\.classList\.add\('foot-icon'\)/.test(js) &&
  /toggle\('Remote Control', 'Remote'/.test(js) && /'aria-label': \(switching \? 'Switching to ' : 'Switch to '\) \+ a\.label/.test(js))
check('a label without a short form is never hidden', !/\.toggle \.tl \.long \{ display: none/.test(css))
check('the head\'s Pin buttons keep their whole names (tooltip and screen readers), and there is no Beta tag anywhere',
  /headPinButton\('pinChat', 'Pin a chat to an account', 'chat'/.test(js) && /headPinButton\('pinFolder', 'Pin a folder to an account', 'folder'/.test(js) &&
  /'aria-label': title/.test(js) && !/betaTag|class: 'beta'/.test(js) && !/\.beta \{/.test(css))

console.log('\n-- the compact view --')
check('an icon-only button in the tools line, after Search, Filter and Sort and before List or cards (the Pin buttons last), with aria-pressed',
  /compactButton\(\), viewButton\(\),\s*h\('div', \{ class: 't-pins' \}/.test(js) && /menuBtn\('t-filter'[\s\S]*?icon-only t-sort'/.test(js) &&
  /class: 'btn soft tool-btn icon-only cv-toggle'/.test(js) && /btn\.setAttribute\('aria-pressed', String\(on\)\)/.test(js))
check('its tooltip says what pressing it does, with the matching drawing; its name stays "Compact view" (pressed when on)',
  /const what = on \? 'Comfortable view' : 'Compact view'/.test(js) && /btn\.title = what/.test(js) &&
  /btn\.setAttribute\('aria-label', 'Compact view'\)/.test(js) && !/setAttribute\('aria-label', what\)/.test(js) &&
  /icon\(on \? 'unfold' : 'fold', 'sm'\)/.test(js) &&
  /\n    fold: '<path/.test(js) && /\n    unfold: '<path/.test(js))
check('off by default, and saved as a page setting', /askSecondLogin: true, compact: false, validity: true \}/.test(js) &&
  /send\('setting', \{ key: 'compact', value: on \}\)/.test(js))
check('reduced motion (the system\'s or VS Code\'s) changes the view at once',
  /matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/.test(js) && /vscode-reduce-motion/.test(js) &&
  /if \(!reducedMotion\(\) && pref\('listView'\) !== true\) \{ cvStart\(on\); return \}/.test(js))
check('a redraw waits for the change, and otherwise shows the saved view without animating',
  /if \(cvAnim\) \{ cvPending = true; return \}\n    docEl\.classList\.toggle\('compact-view', compactWanted\(\)\)/.test(js))
const cvTime = Number((js.match(/const CV_TIME = (\d+)/) || [])[1])
check('the change lasts 300-350ms: contents out over 100ms, in over 200ms',
  /const CV_OUT = 100\n/.test(js) && /const CV_IN = 200\n/.test(js) && cvTime >= 300 && cvTime <= 350, cvTime)
check('compact keeps text the same size (the font rule moves by the room the padding gives back: 13px, 12px in the sidebar)',
  /html\.compact-view \.card > \* \{ font-size: clamp\(11\.5px, calc\(11\.5px \+ \(100cqi - 233px\) \/ 50\), var\(--fs-max\)\); \}/.test(css) &&
  /html\.compact-view body\.narrow \.card > \* \{ font-size: clamp\(11\.5px, calc\(11\.5px \+ \(100cqi - 232px\) \/ 50\), var\(--fs-max\)\); \}/.test(css) &&
  2 * (px(ruleFor('.card'), 'padding') - px(ruleFor('html.compact-view .card'), 'padding')) === 13 &&
  2 * (px(ruleFor('body.narrow .card'), 'padding') - px(ruleFor('html.compact-view body.narrow .card'), 'padding')) === 12)
check('rows keep equal room on every side', /html\.compact-view \{ --cvo: 1; --row-pad: 4\.5px; \}/.test(css) &&
  /html\.compact-view \.ac-steps \{ padding: var\(--row-pad\); \}/.test(css))
check('compact: one line at the top (the picture is the pin button\'s 28px, no email line), and the email in the name\'s tooltip',
  /html\.compact-view \.card-head \.avatar, html\.compact-view body\.narrow \.card-head \.avatar \{ width: 28px; height: 28px; \}/.test(css) &&
  /html\.compact-view \.card-head \.ident \.sub \{ display: none; \}/.test(css) &&
  /h\('div', \{ class: 'name', text: a\.label, 'data-who': who \|\| null, title: \[who, days\]/.test(js) &&
  /nm\.title = \[nm\.dataset\.who \|\| '', days \|\| ''\]/.test(js))
check('compact: label, bar and reset line half as far apart, the same either side of the bar; the toggles closer',
  /html\.compact-view \.track \{ margin: -0\.9px 0 -0\.1px; \}/.test(css) && /html\.compact-view body\.narrow \.track \{ margin: -0\.5px 0 -0\.5px; \}/.test(css) &&
  /html\.compact-view \.card \.meters:has\(\+ \.card-foot\) \{ margin-bottom: -4px; \}/.test(css))
check('a narrow card keeps its Switch button on the toggles\' line (the footer\'s rules outweigh the sidebar\'s)',
  /@container card \(max-width: 300px\) \{\s*\.card-foot, html body\.narrow \.card-foot \{ column-gap: 8px; \}/.test(css) &&
  /\.card-foot, html body\.narrow \.card-foot \{ gap: 6px 8px; \}/.test(css))

console.log('\n-- colours and avatars --')
const clientColors = Object.keys(eval('(' + (js.match(/const COLORS = (\{[\s\S]*?\n  \})/) || [])[1] + ')'))
check('the page offers exactly the colours the extension accepts', clientColors.join(',') === store.COLORS.join(','), clientColors.join(','))
check('every colour is a theme colour, with VS Code\'s default as a fallback',
  [...js.matchAll(/\['\w+', 'var\(--vscode-[\w-]+, #[0-9a-f]{6}\)'\]/g)].length === store.COLORS.length)
check('and "Automatic" keeps the colour picked from the name', /function autoColor\(name\)/.test(js) &&
  /a\.color && COLORS\[a\.color\]\) \? a\.color : autoColor\(a\.name\)/.test(js))
check('only known colours are stored', store.validColor('teal') && !store.validColor('neon') && !store.validColor('') && !store.validColor(undefined))
check('pinned folders show the account\'s avatar, a circle like everywhere else',
  /avatar\(a, 'avatar sm'\)/.test(js) && !/'square'/.test(js) && /border-radius: 50%/.test(ruleFor('.avatar')))
check('an expired login shows no empty meters', /a\.needsLogin \? null : h\('div', \{ class: 'meters' \}/.test(js))

check('set to Do nothing, a waiting chat says it won\'t continue, not when it will',
  js.includes("ac.mode === 'off' ? 'won\\'t continue at ' + w.at + ' while this is set to Do nothing'"))

console.log('\n-- wording --')
const root = path.join(__dirname, '..')
const userFacing = ['extension.js', 'media/accounts.js', 'ui/page.js', ...fs.readdirSync(path.join(root, 'lib')).map((f) => 'lib/' + f),
  'package.json', 'README.md', 'docs/experimental.md']
const dashes = []
for (const f of userFacing) {
  const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n')
  lines.forEach((l, i) => {
    if (/\.js$/.test(f) && /^\s*(\/\/|\*|\/\*)/.test(l)) return
    if (l.includes('—')) dashes.push(f + ':' + (i + 1))
  })
}
check('no em dashes in anything a user reads', dashes.length === 0, dashes.join(', '))

console.log('\n-- icons --')
const media = (f) => fs.readFileSync(path.join(__dirname, '..', 'media', f), 'utf8')
const stroke = (svg) => (svg.match(/(?:stroke|fill)="(#[0-9a-fA-F]{3,6})"/) || [])[1]
const lum = (hex) => { const v = hex.length === 4 ? hex.slice(1).split('').map((c) => c + c) : hex.slice(1).match(/../g)
  return v.map((x) => parseInt(x, 16)).reduce((a, b) => a + b, 0) / 3 }
const light = media('tab-light.svg'), dark = media('tab-dark.svg'), bar = media('activity.svg')
check('the light-theme tab icon is dark, the dark-theme one is light', lum(stroke(light)) < 110 && lum(stroke(dark)) > 150)
check('all three are the same drawing', light.replace(stroke(light), '') === dark.replace(stroke(dark), '') &&
  bar.replace(stroke(bar), '') === light.replace(stroke(light), ''))

console.log('\n-- the Remote access button --')
const pageJs = fs.readFileSync(path.join(root, 'media', 'accounts.js'), 'utf8')
{
  const tb = pageJs.slice(pageJs.indexOf("const toolbar = h('div', { class: 'toolbar' }"), pageJs.indexOf('const page = [', pageJs.indexOf("const toolbar = h('div', { class: 'toolbar' }")))
  const at = (t) => tb.indexOf(t)
  check('the header: Remote access then Add account on the first line, then Update usage, Activity log and Settings on the second',
    at("h('div', { class: 'tb-main' }") > 0 && at('quietRemote ? null : remote') > at("class: 'tb-main'") && at("'data-fk': 'add'") > at('quietRemote ? null : remote') &&
    at("h('div', { class: 'tb-tools' }") > at("'data-fk': 'add'") && at("'data-fk': 'update'") > at("class: 'tb-tools'") && at('logButton()') > at("'data-fk': 'update'") &&
    at("'data-menu': 'settings:x'") > at('logButton()') && /\.toolbar \{ display: flex; flex-direction: column;/.test(css) && /\.tb-tools \{[^}]*justify-content: flex-end/.test(css))
  check('Remote access is shown only once the extension sent its state', /function remoteButton\(\) \{\s*if \(!remoteNow\) return null/.test(pageJs) && pageJs.includes('const remote = remoteButton()'))
  check('the two buttons have three wordings each: Remote access, Remote, an icon; Add account, Account, an icon (tooltips and names whole)',
    pageJs.includes("h('span', { class: 'tb-long', text: 'Remote access' }), h('span', { class: 'tb-short', text: 'Remote' })") &&
    tb.includes("h('span', { class: 'tb-long', text: 'Add account' }), h('span', { class: 'tb-short', text: 'Account' })") &&
    tb.includes("title: 'Add account', 'aria-label': 'Add account'") && /'aria-label': m \? 'Remote access\. ' \+ m\.words/.test(pageJs) &&
    /\.toolbar\.fit-short \.tb-long \{ display: none; \}/.test(css) && /\.toolbar\.fit-icon \.tb-short \{ display: none; \}/.test(css))
  check('they shorten by the room the line really has, words first, then icons, before the page is painted',
    /function fitHead\(\) \{[\s\S]{0,400}line\.scrollWidth > line\.clientWidth[\s\S]{0,120}add\('fit-short'\)\s*\n\s*if \(over\(\)\) bar\.classList\.add\('fit-icon'\)/.test(pageJs) &&
    /new ResizeObserver\(\(\) => \{ fitWidth\(\); fitHead\(\);/.test(pageJs) && /function fitWhensNow\(\) \{\s*fitHead\(\)/.test(pageJs))
  check('on a Mac or Linux it is a quiet icon among the tools, not orange, saying it comes later; Add account is alone on the first line',
    pageJs.includes("const later = 'Remote access: coming to Mac and Linux later'") && /return h\('button', \{ class: 'btn ghost icon-only remote-btn'[^\n]*title: later, 'aria-label': later/.test(pageJs) &&
    tb.includes('quietRemote ? remote : null') && pageJs.includes("const quietRemote = !!remote && !remote.classList.contains('remote')"))
  check('Awaydesk\'s orange, solid, never the warning amber; high contrast uses the theme\'s colours',
    /--remote: #fa8039;/.test(css) && /\.btn\.remote \{ --rb-bg: var\(--remote\); --rb-ink: #1a1a1a;/.test(css) &&
    !/--remote[\w-]*: var\(--warn\)/.test(css) && /body\.vscode-high-contrast \.btn\.remote[^{]*\{\s*--rb-bg: var\(--background\); --rb-ink: var\(--foreground\)/.test(css))
  check('one look only: the tint and its switch are gone', !/remote-tint|--remote-text/.test(css + pageJs))
  check('the pop-up\'s code and classes say remote, not phone', !/phone-(btn|mark|dialog|art|points|soon|qr|pair|scan|left|access|devices|device|name|more)\b|phoneDialog|phoneButton|phoneOf|state\.phone/.test(css + pageJs))
}
{
  const a = pageJs.indexOf('  let remoteNow = null')
  const block = pageJs.slice(a, pageJs.indexOf('function checksBox(', a))
  check('the Remote access pop-up sets nothing as markup: Awaydesk\'s strings reach the page as text only',
    a > 0 && block.length > 1000 && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/.test(block))
  const faces = ['welcome', 'checking', 'engine', 'what', 'getting', 'scan', 'connected', 'devices', 'attention', 'confirm', 'disabling', 'disabled']
  check('the pop-up is one frame with a face for each stage: ' + faces.join(', '),
    a > 0 && faces.every((f) => block.includes('\n      ' + f + '(')) && /FACES\[f === 'expired' \? 'scan' : f\]/.test(block))
  check('Welcome has one button, Get started, and on a Mac or Linux none, with the line for later',
    block.includes("btn('Get started', 'primary', () => getStarted({ steps: NEW_PC,") && block.includes("'Coming to Mac and Linux later.'") && /const main = other \? null/.test(block))
  check('Getting ready names each step as the state does, with the certificate line as written',
    block.includes("install: 'Installing Awaydesk', pc: 'Setting up this PC', certificate: 'Getting this PC’s certificate. This process may take a few minutes.'") &&
    block.includes("start: 'Starting Awaydesk'") && block.includes('stepList(steps.map((x) => SETUP_WORDS[x] || x), s.step, fresh)'))
  check('the code: scan line, a countdown, the link with Copy link, and when it runs out, Show a new one',
    ['Scan this with the camera of your phone or tablet', 'On a laptop, or without a camera, open this link:', 'The code works once. ', 'This code has run out.', 'Show a new one', 'Copy link'].every((t) => block.includes(t)) && /mmss\(left\) \+ ' left'/.test(block))
  check('the devices: On and Off lines, the switch, Connect another device, and the rare things in a quiet row',
    ['A device you have connected can reach this PC from anywhere.', 'Your devices can’t reach this PC over the internet.', 'Connect another device', 'What is this?', 'Reset address', 'Disable Awaydesk'].every((t) => block.includes(t)) &&
    block.includes("'A new device was connected: ' + name + '. If it wasn’t you, remove it here and reset the address.'") && !block.includes('Forget this PC'))
  {
    const old = ['Phone access', 'Your phones', 'phone-connection service', 'Connect a phone', 'Connect another phone', 'Phone connected', 'This phone can', 'very phone', 'No phone is', 'Phones can’t', 'your phone’s camera', 'link on the phone', 'from your phone to this PC', 'on the phone.']
    const left = old.filter((t) => block.includes(t))
    check('the pop-up says Remote access and devices: none of the phone-only wording is left', left.length === 0, left.join(' | '))
    check('Welcome and the button say it can be a phone, a tablet or a laptop',
      block.includes("'From your phone, tablet or laptop: see your chats") && block.includes("'Remote access: use your chats from your phone, tablet or laptop'") && block.includes("head('Remote access to your chats')"))
    check('a device in the list is drawn as what it is, with the Switcher\'s "Connected ..." words',
      block.includes("const kindIcon = (d) => (d.kind === 'computer' ? 'laptop' : d.kind === 'tablet' ? 'tablet' : 'phone')") && block.includes("d.when ? h('div', { class: 'hint', text: d.when }) : null") &&
      ['tablet', 'laptop', 'devices'].every((n) => new RegExp('\\n    ' + n + ": '<").test(pageJs)))
    check('What is this?, Reset address and Disable Awaydesk share one line with Done, which wraps to its own line when narrow',
      /h\('div', \{ class: 'pf-foot' \}, link\('What is this\?'[^\n]*\n[^\n]*link\('Disable Awaydesk'[^\n]*'danger'\),\n\s*done\)\] \}/.test(block) && /\.pf-foot \{ display: flex; flex-wrap: wrap;/.test(css))
  }
  {
    const face = block.slice(block.indexOf('      devices(r) {'), block.indexOf('      attention(r) {'))
    const parts = face.slice(face.indexOf('parts: ['))
    const at = (t) => parts.indexOf(t)
    check('a device that just connected is said under the list of devices, right above the button that connects another',
      at("class: 'remote-devices'") > 0 && at('fresh,') > at("class: 'remote-devices'") && at("class: 'remote-more'") > at('fresh,') &&
      /\n {10}fresh,\n {10}h\('div', \{ class: 'remote-more' \}/.test(parts) && /const fresh = r\.notice \? noticeEl\(/.test(face))
  }
  check('Connected turns into the list of devices by itself after about four seconds', /if \(local && local\.face === 'connected'\) go\(null\) \}, 4000\)/.test(block))
  check('the first-time text can end on a link to the full text, which the extension opens', /said\(ft\.more\) \? h\('p', \{ class: 'pf-more' \}, h\('button', \{[^}]*onclick: \(\) => send\('remoteDetails'\)/.test(block))
  const ra = require('../lib/remoteaccess.js')
  const sent = [...new Set([...block.matchAll(/send\('(remote\w+)'/g)].map((m) => m[1]))].sort()
  const want = Object.keys(ra.PAGE).sort()
  check('the page sends exactly the messages the extension takes: ' + want.join(', '), JSON.stringify(sent) === JSON.stringify(want), sent.join(','))
  check('no message of the old page or the demo is left', !/send\('phone\w*'/.test(pageJs) && !/phoneForget|forgetting|forgotten/.test(block))
  check('removing a device, resetting the address, turning access off and disabling Awaydesk each ask first (only the confirmation sends them)',
    ['remoteRemove', 'remoteReset'].every((m) => (block.match(new RegExp("send\\('" + m + "'", 'g')) || []).length === 1) &&
    (block.match(/send\('remoteDisable'/g) || []).length === 2 &&
    /remove: \[[^\n]*send\('remoteRemove'/.test(block) && /reset: \[[^\n]*send\('remoteReset'\)/.test(block) && /if \(c\.kind === 'disable'\) return disableAsk\(back\)/.test(block) &&
    /function disableAsk\(back\) \{[\s\S]*btn\('Disable Awaydesk', 'primary', \(\) => \{ send\('remoteDisable', \{ deleteRecord: del\.checked \}\)/.test(block) &&
    /off: \[[^\n]*send\('remoteAccess', \{ on: false \}\)/.test(block) && /r\.access \? go\(\{ face: 'confirm', kind: 'off' \}\)/.test(block))
  {
    const ask = block.slice(block.indexOf('function disableAsk(back)'), block.indexOf('function grow(change)'))
    check('Disable Awaydesk keeps the certificate; deleting the record is a box, unticked, with its quiet line only while ticked; it sends the choice',
      ask.includes("head('Disable Awaydesk?',") && ask.includes('This PC keeps its certificate, so turning it on again later is quick.') &&
      ask.includes("'Also delete this PC’s record on our servers'") && ask.includes('del.checked = !!local.del') && ask.includes('note.hidden = !del.checked') &&
      ask.includes("'Setting up again then counts as a new PC, and may have to wait until tomorrow.'") && ask.includes("btn('Cancel', 'ghost', back), yes") &&
      ask.includes("'aria-describedby': tid + '-delnote'") && ask.includes('deleteRecord: del.checked'))
    check('Disabling: the steps as the state names them, the record\'s deletion among them only when it was asked for',
      block.includes("const DISABLE_WORDS = { devices: 'Removing every device', access: 'Turning Remote access off', record: 'Deleting this PC’s record on the Awaydesk (beta) service',") &&
      block.includes("stop: 'Stopping Awaydesk' }") && block.includes('stepList(s.steps.map((x) => DISABLE_WORDS[x] || x), s.step, fresh)'))
    check('the two ends: kept says Turn on (a short Starting Awaydesk), deleted says Get started (set up as a new PC)',
      block.includes("const onward = () => (kept ? pressStart({ steps: ['start'], step: 0 }) : getStarted({ steps: NEW_PC, step: 1 }))") &&
      block.includes("const again = btn(kept ? 'Turn on' : 'Get started', 'primary', onward)") &&
      block.includes('const kept = !!(r.disabled && r.disabled.kept)') &&
      block.includes('You can turn it on again here at any time.') && block.includes('record on the Awaydesk (beta) service is deleted. You can set it up again here, like a new PC.'))
    const dis = block.slice(block.indexOf('      disabled(r) {'), block.indexOf('function disableAsk(back)'))
    const tryAt = dis.indexOf("btn('Try again'")
    const tryEnd = dis.indexOf('\n          })', tryAt)
    const tryBody = dis.slice(tryAt, tryEnd)
    check('a Disable that did not finish: a service problem with a text in the disabled stage gets its own screen, with the alert mark and the title',
      dis.includes("if (p && p.kind === 'service' && p.text) {") && dis.indexOf("if (p && p.kind === 'service' && p.text)") < dis.indexOf('drawnTick()') &&
      dis.includes("parts: [alertMark(), head('Disable Awaydesk did not finish', p.text),") && dis.includes('const p = r.problem'))
    check('that screen has three buttons, Close, Turn on (Get started when the record is not kept) and Try again, with Try again as the main one',
      dis.includes("h('div', { class: 'actions' }, btn('Close', 'ghost', close), btn(kept ? 'Turn on' : 'Get started', 'soft', onward), retry)") &&
      dis.includes('return { main: retry,') && dis.includes("const onward = () => (kept ? pressStart({ steps: ['start'], step: 0 }) : getStarted({ steps: NEW_PC, step: 1 }))"))
    check('Try again sends the Disable message with deleteRecord false, asks nothing more, and a double press sends it once',
      tryAt > 0 && tryBody.includes("send('remoteDisable', { deleteRecord: false })") && !tryBody.includes('confirm') && !tryBody.includes('go(') &&
      tryBody.includes('if (Date.now() - retried < 1500) return') && tryBody.includes('retried = Date.now()'))
    check('Awaydesk\'s sentence is set as text (the head\'s paragraph takes text only), and the disabled stage with no problem keeps its screen',
      block.includes("line ? h('p', { text: line }) : null") && dis.includes("head('Awaydesk is disabled', kept") && dis.includes("h('div', { class: 'pf-done still' }, drawnTick())"))
    const ff = block.slice(pageJs.indexOf('  function remoteFace(r, now)') - a, pageJs.indexOf('  function remoteMark(r)') - a)
    check('another window\'s work still comes first, then the disabled stage (with or without a problem), then the other problems',
      ff.indexOf("r.problem.kind === 'elsewhere'") > 0 && ff.indexOf("r.problem.kind === 'elsewhere'") < ff.indexOf("r.stage === 'disabled'") && ff.indexOf("r.stage === 'disabled'") < ff.indexOf('if (r.problem) return \'attention\''))
    check('the button shows the needs-you mark for any problem, the disabled stage included, with the approved words',
      /if \(r\.engine !== 'ready' \|\| r\.problem\) return \{ mark: 'attention', words: 'Remote access needs you' \}/.test(pageJs))
  }
  check('the button carries a mark: working, on, off or attention', ["'attention'", "'working'", "'off'", "'on'"].every((m) => block.includes('mark: ' + m)) && block.includes("'data-mark'"))
  check('the frame changes height smoothly and nothing moves when the system asks for reduced motion',
    block.includes("matchMedia('(prefers-reduced-motion: reduce)').matches") && /\.remote-dialog\.pf-morph \{ transition: height/.test(css))
  check('closing on the code (Escape too) cancels the code, and Cancel on the first code closes once', /if \(f === 'scan' \|\| f === 'expired'\) send\('remoteCancel'\)/.test(block) &&
    block.includes('showDialog(box, { cancel: close') && block.includes("() => (back ? send('remoteCancel') : close())"))
  check('however the pop-up closes, the extension is told (remoteClose), once', /pop\.closed = \(\) => \{[^\n]*send\('remoteClose'\) \}/.test(block) &&
    (block.match(/send\('remoteClose'\)/g) || []).length === 1 && /if \(pop\.closed\) pop\.closed\(\)/.test(pageJs))
  check('focus goes to the new face\'s main button', /built\.main\)\.focus\(/.test(block))
  check('the pop-up never says Claude Hub and has no em dash', !/Claude Hub/.test(block) && !block.includes(String.fromCharCode(8212)) && !block.includes('—'))
  check('the first-time text comes from the extension, shown as it is', block.includes("const ft = r.firstTime && typeof r.firstTime === 'object' ? r.firstTime : {}") && block.includes('ft.notAnthropic'))
  check('the faces the Switcher adds speak its own sentences (say), the editor\'s words in a box of their own',
    block.includes("head(say.title || 'Remote access', say.text || null)") && block.includes("say.words ? h('p', { class: 'remote-words', text: say.words }) : null") &&
    block.includes("btn(say.button || 'Try again', 'primary', () => send('remoteStart'))") && /\.remote-words \{/.test(css))
  check('no place for a new PC: the owner\'s title and text, with the quiet line unchanged under it',
    block.includes("head('No remote slots available', 'The Awaydesk (beta) service takes only a limited number of new PCs every week, and currently there is no slot available.')") &&
    block.includes("quiet('This PC tries again by itself ' + when + '. You don’t need to do anything.')") && !/No new PCs from here today|few new PCs/.test(block))
  check('every sentence that names the service says "the Awaydesk (beta) service"', !/the Awaydesk service/i.test(block) && (block.match(/the Awaydesk \(beta\) service/gi) || []).length === 4)
  check('a service problem says the service\'s own sentence',block.includes("head('Remote access needs you', r.problem.text || null)"))
  check('the page reads the remote message on its own and the remote field of the state, and opens the pop-up when asked',
    /msg\.type === 'remote'\) \{ gotRemote\(msg\.remote, typeof msg\.open === 'string'/.test(pageJs) && /if \(msg\.state && msg\.state\.remote && typeof msg\.state\.remote === 'object'\) remoteNow = msg\.state\.remote/.test(pageJs) &&
    /if \(open && !showing\) \{ if \(tour\) endTour\(\); remoteDialog\(\) \}/.test(block))
  check('Continue on the first-time text starts dead, comes alive with the tick, and sends only while ticked',
    /const goOn = btn\(said\(ft\.button\) \|\| 'Continue', 'primary', \(\) => \{\n {10}if \(!tick\.checked\) return\n[\s\S]{0,200}?\}, \{ disabled: true \}\)/.test(block) && block.includes('onchange: () => { goOn.disabled = !tick.checked }') && block.includes('if (!tick.checked) return'))
  check('the ticked Continue sends the version of the text that was on screen; Get started, Turn on and Try again send none',
    block.includes("pressStart({ steps: NEW_PC, step: 1 }, { agree: true }, { agreed: ft.version })") && block.includes("send('remoteStart', data)") &&
    (block.match(/send\('remoteStart'/g) || []).length === 2 && !/send\('remoteStart', \{/.test(block) && (block.match(/agreed: /g) || []).length === 1)
  check('Enter on a tick box ticks it rather than pressing the main button',
    /if \(e\.target\.matches\('input\[type="checkbox"\], input\[type="radio"\]'\)\) \{ e\.preventDefault\(\); e\.target\.click\(\); return \}/.test(pageJs))
  check('shown again with the pop-up open, the page tells the extension again',
    /visibilitychange', \(\) => \{ if \(!document\.hidden && remotePop && stack\.includes\(remotePop\)\) send\('remoteOpen'\) \}/.test(pageJs))
}
console.log('\n-- Remote access: every example state draws its face --')
{
  const ra = require('../lib/remoteaccess.js')
  const a0 = pageJs.indexOf('  let remoteNow = null')
  const a1 = pageJs.indexOf('  function remoteButton()')
  let lib = null
  try { lib = a0 > 0 && a1 > a0 ? new Function(pageJs.slice(a0, a1) + '\nreturn { remoteOf, remoteFace, remoteMark, remoteAgreed, remoteText, remoteFresh, SETUP_WORDS, DISABLE_WORDS }')() : null } catch (e) { lib = null }
  check('the page\'s choice of face is plain code that can run here', !!lib)
  if (lib) {
    const vec = JSON.parse(fs.readFileSync(path.join(root, 'test', 'remote-vectors.json'), 'utf8'))
    const real = (name) => JSON.parse(JSON.stringify(vec.states[name]), (k, v) => (v && typeof v === 'object' && v.$firstTime === true ? vec.firstTime : v))
    const posted = (name, extra) => lib.remoteOf(Object.assign(ra.cleanState(real(name)), { engine: 'ready' }, extra || {}))
    const want = {
      new: ['welcome', null], 'new-older-text-seen': ['welcome', null], 'new-text-seen': ['welcome', null], setup: ['getting', 'working'], 'setup-slow': ['getting', 'working'], 'setup-quick': ['getting', 'working'],
      'ready-empty': ['devices', null], pairing: ['scan', null], 'ready-devices': ['devices', 'on'], notice: ['devices', 'on'], 'access-off': ['devices', 'off'],
      disabling: ['disabling', 'working'], 'disabled-kept': ['disabled', null], 'disabled-deleted': ['disabled', null],
      'problem-unreachable': ['attention', 'attention'], 'problem-refused': ['attention', 'attention'], 'problem-notRunning': ['attention', 'attention'],
      'problem-starting': ['attention', 'attention'], 'problem-service': ['attention', 'attention'], 'problem-elsewhere': ['attention', 'attention'],
    }
    check('every example state has its expected face here', Object.keys(vec.states).every((n) => want[n]) && Object.keys(want).every((n) => vec.states[n]))
    for (const n of Object.keys(vec.states)) {
      const r = posted(n)
      const m = lib.remoteMark(r)
      const w = want[n] || []
      check('example "' + n + '": the face ' + w[0] + ', mark ' + (w[1] || 'none'), lib.remoteFace(r, vec.now) === w[0] && (m ? m.mark : null) === w[1],
        lib.remoteFace(r, vec.now) + ' ' + (m && m.mark))
      check('example "' + n + '": the page agrees with the Switcher on whether the text was agreed to', lib.remoteAgreed(r) === ra.agreed(r))
    }
    check('a code that has run out is drawn as run out', lib.remoteFace(posted('pairing'), vec.states.pairing.pairing.expiresAt) === 'expired' &&
      lib.remoteFace(posted('pairing'), vec.states.pairing.pairing.expiresAt - 1) === 'scan')
    check('every step the state can name has its words', ra.SETUP_STEPS.every((s) => lib.SETUP_WORDS[s]) && ra.DISABLE_STEPS.every((s) => lib.DISABLE_WORDS[s]))
    const blank = (engine, extra) => lib.remoteOf(Object.assign(ra.blankState(), { engine }, extra || {}))
    const eng = { checking: ['checking', null], missing: ['welcome', null], installing: ['getting', 'working'], notListed: ['engine', 'attention'],
      failed: ['engine', 'attention'], reload: ['engine', 'attention'], tooOld: ['engine', 'attention'], ready: ['welcome', null] }
    check('every engine state of the Switcher has its face here', ra.ENGINES.every((e) => eng[e]))
    for (const e of ra.ENGINES) {
      const r = blank(e, e === 'installing' ? { stage: 'setup', setup: { steps: ['install', 'pc', 'certificate'], step: 0, slow: false } } : null)
      const m = lib.remoteMark(r)
      check('engine "' + e + '": the face ' + eng[e][0] + ', mark ' + (eng[e][1] || 'none'), lib.remoteFace(r, vec.now) === eng[e][0] && (m ? m.mark : null) === eng[e][1])
    }
    check('on a Mac or Linux every state is Welcome without a mark', ['missing', 'ready', 'failed'].every((e) => lib.remoteFace(blank(e, { platform: 'other' }), vec.now) === 'welcome' && lib.remoteMark(blank(e, { platform: 'other' })) === null))
    {
      const text = (ft) => lib.remoteText(lib.remoteOf(Object.assign(ra.blankState(), { engine: 'ready', firstTime: ft })))
      check('a first-time text counts only with a version and at least one point of two strings; missing, empty or odd ones do not',
        text(vec.firstTime) && !text(null) && !text({}) && !text({ version: '1', points: [] }) && !text({ version: '1', points: 'x' }) &&
        !text({ version: '1', points: [null, { bold: 1, text: 't' }] }) && !text({ points: [{ bold: 'b', text: 't' }] }) && text({ version: '1', points: [null, { bold: 'b', text: 't' }] }))
      check('setting up waits for the tick on a new PC and on one whose record was deleted, not on a kept one or once the text is agreed',
        lib.remoteFresh(posted('new')) && lib.remoteFresh(posted('disabled-deleted', { seen: '0' })) && !lib.remoteFresh(posted('disabled-deleted')) &&
        !lib.remoteFresh(posted('disabled-kept', { seen: '0' })) && !lib.remoteFresh(posted('new-text-seen')) &&
        !lib.remoteFresh(posted('new', { engine: 'missing' })) && !lib.remoteFresh(posted('problem-elsewhere')))
      check('the text waiting for the person (the extension\'s waiting) gives the button the needs-you mark; agreed, or nothing waiting, it has none',
        (lib.remoteMark(posted('new', { waiting: true })) || {}).mark === 'attention' && lib.remoteMark(posted('new')) === null &&
        lib.remoteMark(posted('new-text-seen', { waiting: true })) === null && (lib.remoteMark(posted('new', { waiting: true, firstTime: null })) || {}).mark === 'attention')
    }
    check('before Awaydesk is installed there is no first-time text to agree to', ra.blankState().firstTime === null && lib.remoteAgreed(blank('missing')) === false)
    check('the Switcher\'s own state, as it posts it before Awaydesk exists, draws Welcome', (() => {
      const ctl = ra.create({ platform: () => 'win32', getExtension: () => undefined, execute: async () => {}, now: () => vec.now, push: () => {} })
      return lib.remoteFace(lib.remoteOf(ctl.state()), vec.now) === 'welcome' && lib.remoteMark(lib.remoteOf(ctl.state())) === null
    })())
  }
}
{
  const extJs = fs.readFileSync(path.join(root, 'extension.js'), 'utf8')
  const withArt = page.render({ ...base, awaydeskUri: 'https://file.test/media/awaydesk.svg' })
  check('the pop-up shows Awaydesk\'s picture: media/awaydesk.svg is shipped, the extension gives the page its address, and the page draws it as an image',
    fs.existsSync(path.join(root, 'media', 'awaydesk.svg')) && !fs.existsSync(path.join(root, 'media', 'awaydesk.jpg')) && /^<\?xml[\s\S]*<svg /.test(fs.readFileSync(path.join(root, 'media', 'awaydesk.svg'), 'utf8')) && /awaydeskUri: String\(webview\.asWebviewUri\(vscode\.Uri\.file\(path\.join\(mediaDir\(\), 'awaydesk\.svg'\)\)\)\)/.test(extJs) &&
    withArt.includes('window.__AWAYDESK__="https://file.test/media/awaydesk.svg"') && /function remoteArt\(\)[\s\S]{0,400}h\('img', \{ src, alt: ''/.test(pageJs) &&
    !/createElementNS\(NS, 'svg'\)[\s\S]{0,200}pa-/.test(pageJs))
  check('without an address the page draws no picture and no empty box', page.render(base).includes('window.__AWAYDESK__=null') && /return src \? h\('div', \{ class: 'remote-art' \}/.test(pageJs))
  check('the extension no longer carries the 1.5.4 page\'s phone button', !/phoneState|phoneAction|phoneOpen|setPhonePlatform|setPhoneRequest|phone: phoneState|awaydeskInstalled/.test(extJs))
}

console.log('\n-- the log: Open chat on a chat entry --')
{
  const m = /const openable = \(e\) => (\[[^\]]*\]\.includes\(e\.kind\) && [^\n]+)\n/.exec(pageJs)
  const openable = m ? new Function('e', 'return ' + m[1]) : () => null
  check('the page decides from the entry alone: a chat kind with a chat id gets the button', !!m && openable({ kind: 'stop', chatId: 'abc-123' }) === true &&
    openable({ kind: 'continue', chatId: 'c1' }) === true && openable({ kind: 'phone', chatId: 'c1' }) === true && openable({ kind: 'wait', chatId: 'c1' }) === true)
  check('an entry with no chat id, or not about a chat, or with an odd id, does not', openable({ kind: 'stop' }) === false && openable({ kind: 'switch', chatId: 'c1' }) === false &&
    openable({ kind: 'stop', chatId: '../x y' }) === false && openable({ kind: 'keepalive', chatId: 'c1' }) === false)
  check('the button says Open chat, uses the shared button styles, and sends only the chat id', /h\('button', \{ class: 'btn soft sm', 'data-fk': 'log:open:' \+ e\.id,/.test(pageJs) &&
    pageJs.includes("send('openChat', { id: e.chatId })") && pageJs.includes("'Open chat'"))
  check('it sits in the row (the tags line), not in the log\'s header or filters', /lg-tags' \}, tag, openable\(e\)/.test(pageJs) && !/openChat/.test(pageJs.slice(pageJs.indexOf('function logPage'), pageJs.indexOf('function logPage') + 1200)))
}

console.log('\n-- the tour --')
{
  const a = pageJs.indexOf('const ANY_CARD')
  const b = pageJs.indexOf('let tour = null')
  const [TOUR, ALL] = a > 0 && b > a ? new Function(pageJs.slice(a, b) + '\nreturn [TOUR, TOUR_ALL]')() : [[], []]
  const words = (t) => t.trim().split(/\s+/).length
  const sentences = (t) => t.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length
  const places = (t) => [{ sel: t.sel, text: t.text }].concat(t.alt || [])
  const IDS = ['cards', 'add', 'switch', 'session', 'switches', 'pins', 'auto', 'remote', 'log', 'view']
  check('the new-install tour has ten steps, in the order the eye meets them', TOUR.map((t) => t.id).join() === IDS.join())
  check('the steps an update\'s what\'s-new items still name (lib/welcome.js: cards, pinbtn, plan, pins, switch, settings) are all there, and keep their words; plan, pinbtn and settings are for the update tour only',
    ['cards', 'switch', 'plan', 'pinbtn', 'pins', 'auto', 'settings'].every((id) => ALL.some((t) => t.id === id)) &&
    ['plan', 'pinbtn', 'settings'].every((id) => ALL.find((t) => t.id === id).only === 'update' && !TOUR.some((t) => t.id === id)) &&
    ['menu', 'usage'].every((id) => !ALL.some((t) => t.id === id)) &&
    TOUR.find((t) => t.id === 'switch').text === 'Open chats carry on with the new account from their next message. No reload, nothing lost.' &&
    TOUR.find((t) => t.id === 'auto').text === 'When a chat hits its limit, it can switch account or wait for the reset, then carry on by itself.' &&
    ALL.find((t) => t.id === 'plan').text === 'Free, Pro, Max, Ultra or Team. The status bar also shows how many days each login has left.')
  check('a title of two to four words, and one or two short sentences, on every step and every second place',
    ALL.every((t) => words(t.title) >= 2 && words(t.title) <= 4 && places(t).every((p) => sentences(p.text) <= 2 && words(p.text) <= 36 && words(p.text) >= 8)),
    ALL.filter((t) => words(t.title) < 2 || words(t.title) > 4 || places(t).some((p) => sentences(p.text) > 2 || words(p.text) > 36)).map((t) => t.id).join())
  check('no em dash, and Remote access is never called a phone feature (a phone, a tablet or a laptop)',
    !/—|–/.test(JSON.stringify(ALL)) && ALL.every((t) => !/phone/i.test(t.title)) &&
    /phone, tablet or laptop/.test(TOUR.find((t) => t.id === 'remote').text) && TOUR.find((t) => t.id === 'remote').title === 'Remote access')
  const drawn = (sel) => sel.split(',').every((part) => {
    const classes = (part.match(/\.[A-Za-z][\w-]*/g) || []).map((c) => c.slice(1))
    const fk = (part.match(/\[data-fk="([^"]+)"\]/) || [])[1]
    const menu = (part.match(/\[data-menu(?:\^)?="([^"]+)"\]/) || [])[1]
    return classes.every((c) => new RegExp("[' ]" + c + "[' ]|\\." + c + "\\b").test(pageJs) || new RegExp("class: '[^']*\\b" + c + "\\b").test(pageJs) || new RegExp("'" + c + "'").test(pageJs)) &&
      (!fk || pageJs.includes("'data-fk': '" + fk + "'")) && (!menu || pageJs.includes("'" + menu.replace(/x$/, '')) || pageJs.includes("'data-menu': '" + menu + "'"))
  })
  const missing = []
  for (const t of ALL) for (const p of places(t)) if (!drawn(p.sel)) missing.push(t.id + ': ' + p.sel)
  check('every step\'s first and second places are controls or boxes the page really draws', missing.length === 0, missing.join(' | '))
  const NONE = ['.toolbar [data-fk="add"]', '.toolbar .remote-btn', '.toolbar .log-btn', '.toolbar [data-fk="update"]', '[data-menu="settings:x"]', '.ac-steps',
    '.accounts .empty', '.pins .section-head .btn', '.accounts .section-head']
  const lost = TOUR.filter((t) => !places(t).some((p) => NONE.includes(p.sel))).map((t) => t.id)
  check('with no account at all every step still has a place on the page', lost.length === 0, lost.join())
  const ONE = ['.results .card, .results .lrow', '.results .plan-badge', '.card .icon-btn.start', '.card .card-foot .toggle', '.results [data-menu^="actions:"]', '.grid .pin-btn', '.tools .t-pins',
    '.switch-btn.active-mark, .l-switch.active-mark', '.tools .view-toggle', '.tools .t-sort'].concat(NONE)
  const stuck = TOUR.filter((t) => !places(t).some((p) => ONE.includes(p.sel))).map((t) => t.id)
  check('with one account every step has a place too', stuck.length === 0, stuck.join())
  const second = ALL.filter((t) => (t.alt || []).length)
  check('the steps whose control a new install lacks (Switch, Start, the card\'s switches, its menu and pins, Pin, the view) have second places with their own words, ending on one that is always there',
    ['cards', 'switch', 'plan', 'session', 'switches', 'pinbtn', 'pins', 'view'].every((id) => second.some((t) => t.id === id)) &&
    second.every((t) => t.alt.every((p) => p.text && p.text !== t.text && p.sel) && NONE.includes(t.alt[t.alt.length - 1].sel)))
  check('the Switch step\'s second places say what comes with a second account', /Once you have two accounts/.test(TOUR.find((t) => t.id === 'switch').alt[0].text) &&
    /second account/.test(TOUR.find((t) => t.id === 'switch').alt[1].text))
  check('the page picks the first place that is drawn and sized, with its words; the step is skipped only when it has none', /function tourPlace\(step\)/.test(pageJs) &&
    /\[\{ sel: step\.sel, text: step\.text \}\]\.concat\(step\.alt \|\| \[\]\)/.test(pageJs) && /r\.width && r\.height\) return \{ el, text: \(ex && k === 0 && step\.id === 'cards' \? ex\.lead : ''\) \+ places\[k\]\.text/.test(pageJs) &&
    /while \(i >= 0 && i < tour\.steps\.length && !tourTarget\(tour\.steps\[i\]\)\) i \+= d/.test(pageJs))
  check('the update tour still shows only the steps its items name', /const steps = TOUR_ALL\.filter\(\(t\) => items\.some\(\(i\) => i\.step === t\.id\)\)/.test(pageJs))
  check('the welcome\'s time matches the walk: two minutes for ten steps (about 265 words to read, a little under two minutes), and the update\'s thirty seconds stays',
    /text: '2 min' \}/.test(pageJs) && !/text: '[13] min' \}/.test(pageJs) && /text: '30 sec' \}/.test(pageJs) &&
    TOUR.reduce((n, t) => n + words(t.title) + words(t.text), 0) < 300)
  check('the tip goes below, above, to the right or to the left, whichever leaves the control uncovered, and keeps its side while it fits',
    ['below', 'above', 'right', 'left'].every((s) => pageJs.includes("'" + s + "'")) && /const order = \['below', 'above', 'right', 'left'\]/.test(pageJs) &&
    /if \(tour\.side\) order\.unshift\(tour\.side\)/.test(pageJs) && /const apart = left \+ w <= spot\.left/.test(pageJs))
  check('the page scrolls the control up when no side has room for the tip', /window\.scrollBy\(\{ top: r\.top - 14, behavior: 'instant' \}\)/.test(pageJs))
  check('the spotlight follows scrolling and resizing; Escape ends the tour, the arrow keys go back and on',
    /window\.addEventListener\('resize', \(\) => placeTour\(\)\)/.test(pageJs) && /window\.addEventListener\('scroll', \(\) => placeTour\(\), \{ passive: true \}\)/.test(pageJs) &&
    /if \(tour\) endTour\(\)/.test(pageJs) && /if \(tour && \(e\.key === 'ArrowRight' \|\| e\.key === 'ArrowLeft'\)\)/.test(pageJs))
  check('with reduced motion the page scrolls to a step at once, and the spotlight and tip have no transition',
    /behavior: reducedMotion\(\) \? 'auto' : 'smooth'/.test(pageJs) && /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important; transition: none !important; \}/.test(css))
  check('in high contrast the spotlight has a ring in the theme\'s own border colours, since the dimming hardly shows on black',
    /body\.vscode-high-contrast \.tour-spot[^{]*\{[^}]*contrastActiveBorder[^}]*contrastBorder/.test(css))
  check('the settings menu offers the tour again, and the tour text goes in as text', /startTour\(TOUR, true\) \} \},\s*icon\('info', 'sm'\), 'Take the tour'\)/.test(pageJs) &&
    /h\('p', \{ class: 'tour-text', text: place\.text \}\)/.test(pageJs) && /h\('strong', \{ class: 'tour-title', text: step\.title \}\)/.test(pageJs))

  const e0 = pageJs.indexOf('function exampleWorld(')
  const e1 = pageJs.indexOf('function fewAccounts()')
  const exampleWorld = e0 > 0 && e1 > e0 ? new Function(pageJs.slice(e0, e1) + '\nreturn exampleWorld')() : null
  const T = 1700000000000
  const real = { features: { artifacts: true, startSession: true, autoContinue: true, keepAlive: true }, remote: { platform: 'windows', engine: 'ready', stage: 'ready' }, edition: 'main', version: '9.9.9' }
  const w = exampleWorld ? exampleWorld(real, T) : { accounts: [], pins: [], chatPins: [] }
  const act = w.accounts.filter((x) => x.active)
  check('the example world has four accounts on four plans, one of them active', w.accounts.length === 4 && act.length === 1 &&
    new Set(w.accounts.map((x) => x.plan)).size === 4 && w.accounts.every((x) => x.name.startsWith('ex-')))
  check('it is plainly made up: every address is a .example one, and nothing in it is a real person or company',
    w.accounts.every((x) => /@[a-z]+\.example$/.test(x.email)) && !/@(gmail|outlook|yahoo|anthropic)\./i.test(JSON.stringify(w)) && !/[A-Z]:[\\/]|\/home\/|\/Users\//.test(JSON.stringify(w)))
  check('what each step\'s first place needs is in it: a card, a plan, a play button (an account that is not active and has a 5-hour window), the card\'s switches (the extension\'s features), a pin count, a pinned chat and a pinned folder, Auto-continue, four accounts for Sort',
    w.accounts.length >= 4 && w.accounts.every((x) => x.plan) && w.accounts.some((x) => !x.active && !x.needsLogin && !x.noSession) &&
    w.features.startSession && w.features.artifacts && w.features.autoContinue && w.accounts.some((x) => x.pinCount > 0) &&
    w.pins.length === 1 && w.chatPins.length === 1 && w.autoContinue && w.autoContinue.mode === 'switch' &&
    [w.pins[0].name, w.chatPins[0].name].every((n) => w.accounts.some((x) => x.name === n && x.pinning.expiresAt > T)) &&
    w.accounts.every((x) => x.loginExpiresAt > T && !x.needsLogin) && w.accounts.some((x) => x.session && x.weekly && x.scoped))
  check('its limits are believable and its times count from the moment the tour starts', w.accounts.every((x) => [x.session, x.weekly, x.scoped].filter(Boolean)
    .every((l) => l.percent >= 0 && l.percent <= 100 && Date.parse(l.resetsAt) > T)) && w.now === T && w.accounts.every((x) => x.fetchedAtMs <= T))
  check('what the extension offers (its features, the Remote access button) is the real one\'s; the person\'s own accounts, pins, settings, checklist and notices are not in it',
    w.features === real.features && w.remote === real.remote && w.prefs && Object.keys(w.prefs).length === 0 && !w.checklist && !w.welcome && !w.thisChat &&
    !w.registryError && w.duplicates.length === 0 && !JSON.stringify(w).includes('real-account'))
  const own = exampleWorld ? exampleWorld(Object.assign({}, real, { accounts: [{ name: 'real-account', label: 'Mine' }] }), T) : null
  check('whatever the real state held (its accounts, its pins) never reaches the example world', own && !JSON.stringify(own).includes('real-account') && own.accounts.length === 4)
  check('examples show only for the full tour with fewer than two accounts of the person\'s own; the update tour never shows them',
    /function fewAccounts\(\) \{ return \(\(state && state\.accounts\) \|\| \[\]\)\.length < 2 \}/.test(pageJs) &&
    /if \(examples === true && view !== 'log' && fewAccounts\(\)\) enterExamples\(\)/.test(pageJs) &&
    /onclick: \(\) => take\(steps\) \}, 'Show me'/.test(pageJs) && /onclick: \(\) => take\(TOUR, true\) \}, 'Take the tour'/.test(pageJs))
  check('while they show, nothing is sent (except a real notice\'s own answer), no control can be pressed or reached, and Tab stays in the tour\'s bubble',
    /if \(ex && type !== 'note'\) return/.test(pageJs) && /app\.inert = true/.test(pageJs) && /app\.inert = false/.test(pageJs) &&
    /if \(tour && e\.key === 'Tab'\) \{ trapTab\(tour\.tip, e\); return \}/.test(pageJs))
  check('nothing about them is saved: the page has no storage of its own, and what the person had typed, folded or scrolled is put aside and put back',
    !/localStorage|sessionStorage|setState\(/.test(pageJs.replace(/setState: function/g, '')) && /find: Object\.assign\(\{\}, find\)/.test(pageJs) && /collapsed: new Set\(collapsed\)/.test(pageJs) &&
    /scrollY: window\.scrollY/.test(pageJs) && /Object\.assign\(find, e\.find\)/.test(pageJs) && /window\.scrollTo\(0, e\.scrollY\)/.test(pageJs))
  check('what the extension posts meanwhile is kept, never drawn over the examples: the latest state is drawn when the tour ends, and a question or a request to open the log ends the tour first',
    /if \(ex\) \{ ex\.held = msg\.state; ex\.heldAt = Date\.now\(\); return \}/.test(pageJs) && /state = e\.held/.test(pageJs) &&
    /if \(msg && msg\.type === 'ask'\) \{ if \(ex\) endTour\(\); showAsk/.test(pageJs) && /if \(ex && msg\.open === true\) endTour\(\)/.test(pageJs))
  check('the real world comes back whichever way the tour ends (Done, the X, Escape, the page hidden): all of them go through endTour',
    /if \(ex\) leaveExamples\(\)/.test(pageJs) && /document\.addEventListener\('visibilitychange', \(\) => \{ if \(document\.hidden && ex\) endTour\(\) \}\)/.test(pageJs) &&
    /onclick: endTour \}/.test(pageJs) && /if \(i >= tour\.steps\.length\) \{ endTour\(\); return \}/.test(pageJs))
  check('the change to and from the examples is at once (no sliding), with or without reduced motion', /reduceMotion\(\) \|\| swapping \|\|/.test(pageJs) &&
    (pageJs.match(/swapping = true/g) || []).length === 2)
  check('the page says it is an example, by the Accounts heading and in the bubble, and the first step says so in its own words',
    /ex \? h\('span', \{ class: 'ex-mark', text: ex\.mark \}\) : null/.test(pageJs) && /text: 'Example accounts' \}/.test(pageJs) &&
    /Example accounts, shown for this tour\./.test(pageJs) && /These are example accounts, only for this tour\./.test(pageJs) && !/—|–/.test(pageJs.slice(e0, e1)))
  check('the welcome says in one short line that the tour uses example accounts, when it will', /fewAccounts\(\) \? h\('p', \{ class: 'welcome-foot welcome-ex', text: 'The tour shows example accounts while it runs, so you can see each feature at work\.' \}\) : null/.test(pageJs))
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
assert.strictEqual(failed, 0, 'page tests failed')
