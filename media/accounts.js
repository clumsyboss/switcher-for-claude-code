(function () {
  'use strict'

  const vscode = acquireVsCodeApi()
  const ICONS = window.__ICONS__ || {}
  const ICON_NAMES = window.__ICON_NAMES__ || {}
  const HAS_FONT = !!window.__HAS_FONT__
  const LAYOUT = window.__LAYOUT__ === 'sidebar' ? 'sidebar' : 'tab'
  const SIDEBAR = LAYOUT === 'sidebar'
  document.body.classList.add('layout-' + LAYOUT)
  const NARROW_PX = 500
  let narrowNow = null
  function fitWidth() {
    const narrow = document.documentElement.clientWidth < NARROW_PX
    if (narrow === narrowNow) return
    narrowNow = narrow
    document.body.classList.toggle('narrow', narrow)
    const box = document.querySelector('.find-input')
    if (box) box.placeholder = searchHint()
    if (typeof fitBadges === 'function') fitBadges()
  }
  const searchHint = () => (narrowNow ? 'Search accounts' : 'Search name, email or organisation')
  const app = document.getElementById('app')
  fitWidth()
  window.addEventListener('resize', fitWidth)
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { fitWidth(); fitHead(); fitWhens(); fitLogFilter() }).observe(document.documentElement)
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitHead()).catch(() => {})

  let state = null
  let lastJson = ''
  let lastShape = ''
  let receivedAt = 0
  const busy = new Set()
  let rendered = false
  let lastLive = null
  const find = { q: '', sort: 'order', filter: 'all', searchOpen: false }
  const collapsed = new Set()
  let swapping = false
  let ex = null

  const PREF_DEFAULTS = { tint: true, context: false, cardToggles: true, statusLoginDays: true, approveMoves: true,
    statusUsage: true, trackAll: true, listView: false, groupByOrg: false, accountsView: 'tab', confirmOrgSwitch: true, compact: false, validity: true }
  function pref(k) { const p = (state && state.prefs) || {}; return k in p ? p[k] : PREF_DEFAULTS[k] }
  const barWidth = new Map()
  let uidSeq = 0
  const uid = () => 'u' + (++uidSeq)

  function h(tag, props, ...kids) {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue
      if (k === 'class') el.className = v
      else if (k === 'text') el.textContent = v
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else if (k === 'style') for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk, sv)
      else el.setAttribute(k, v === true ? '' : v)
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)))
    }
    return el
  }

  const SVG = {
    plus: '<path d="M5 12h14M12 5v14"/>',
    refresh: '<path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M3 21v-5h5"/><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    swap: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
    kebab: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5"/><path d="M15 12H3"/>',
    terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1Z"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    play: '<path d="M7 4v16l13-8Z"/>',
    pc: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m9 10 3-3 3 3"/><path d="M12 7v6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
    up: '<path d="m18 15-6-6-6 6"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54Z"/>',
    sort: '<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/>',
    'circle-check': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
    grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    grip: '<circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
    arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    sparkle: '<path d="M12 3 13.9 8.1 19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/>',
    gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"/><circle cx="12" cy="12" r="3"/>',
    'plant-free': '<path d="M12 21v-4"/><circle cx="12" cy="14" r="2.5"/>',
    'plant-pro': '<path d="M12 21V10"/><circle cx="12" cy="7.5" r="2.5"/><path d="M12 16c-2 0-4-1-4-3M12 14c2 0 4-1 4-3"/>',
    'plant-max': '<path d="M12 21V10"/><circle cx="12" cy="7" r="2.5"/><path d="M12 17 7 14M12 17l5-3M12 13l-4-2M12 13l4-2"/><circle cx="6.5" cy="13.5" r="1"/><circle cx="17.5" cy="13.5" r="1"/>',
    'plant-ultra': '<path d="M12 21v-8"/><circle cx="12" cy="8" r="2"/><circle cx="12" cy="8" r="5"/><path d="M12 3v2M12 11v2M7 8h2M15 8h2M8.5 4.5l1.4 1.4M14.1 10.1l1.4 1.4M8.5 11.5l1.4-1.4M14.1 5.9l1.4-1.4"/><path d="M12 18c-2 0-3.5-1-3.5-2.5M12 18c2 0 3.5-1 3.5-2.5"/>',
    'plant-team': '<path d="M6 21v-6M12 21V9M18 21v-6"/><circle cx="6" cy="13" r="2"/><circle cx="12" cy="7" r="2.5"/><circle cx="18" cy="13" r="2"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
    back: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
    signin: '<path d="M5.5 7A9 9 0 1 1 5.5 17"/><path d="M2 12h14"/><path d="m12 8 4 4-4 4"/>',
    'sort-order': '<path d="M10 6h11M10 12h11M10 18h11"/><path d="M4 10h2"/><path d="M4 6h1v4"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
    hourglass: '<path d="M5 22h14M5 2h14"/><path d="M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22"/><path d="M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2"/>',
    calendar: '<path d="M8 2v4M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
    'timer-reset': '<path d="M10 2h4"/><path d="M12 14v-4"/><path d="M4 13a8 8 0 0 1 8-7 8 8 0 1 1-5.3 14L4 17.6"/><path d="M9 17H4v5"/>',
    'sort-az': '<path d="m3 16 4 4 4-4"/><path d="M7 4v16"/><path d="M20 8h-5"/><path d="M15 10V6.5a2.5 2.5 0 0 1 5 0V10"/><path d="M15 14h5l-5 6h5"/>',
    fold: '<path d="M4 12h16"/><path d="M12 3v6"/><path d="m9 6 3 3 3-3"/><path d="M12 21v-6"/><path d="m9 18 3-3 3 3"/>',
    unfold: '<path d="M4 12h16"/><path d="M12 9V3"/><path d="m9 6 3-3 3 3"/><path d="M12 15v6"/><path d="m9 18 3 3 3-3"/>',
    phone: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
    tablet: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M12 18h.01"/>',
    laptop: '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
    devices: '<path d="M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8"/><path d="M10 19v-4"/><path d="M7 19h5"/><rect width="6" height="10" x="16" y="12" rx="2"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4Z"/><circle cx="7.5" cy="7.5" r=".5"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  }
  function icon(name, cls) {
    const span = document.createElement('span')
    span.innerHTML = '<svg class="i ' + (cls || '') + '" viewBox="0 0 24 24" aria-hidden="true">' + (SVG[name] || '') + '</svg>'
    return span.firstChild
  }
  function codicon(name) {
    if (!HAS_FONT || typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(ICONS, name)) return null
    const codes = Array.isArray(ICONS[name]) ? ICONS[name] : [ICONS[name]]
    return h('span', { class: 'codicon' + (codes.length > 1 ? ' pair' : ''), 'aria-hidden': 'true',
      text: codes.map((c) => String.fromCodePoint(c)).join('') })
  }

  const COLORS = {
    red: ['Red', 'var(--vscode-charts-red, #f14c4c)'],
    orange: ['Orange', 'var(--vscode-charts-orange, #d18616)'],
    yellow: ['Yellow', 'var(--vscode-charts-yellow, #cca700)'],
    green: ['Green', 'var(--vscode-charts-green, #89d185)'],
    teal: ['Teal', 'var(--vscode-terminal-ansiCyan, #11a8cd)'],
    blue: ['Blue', 'var(--vscode-charts-blue, #3794ff)'],
    purple: ['Purple', 'var(--vscode-charts-purple, #b180d7)'],
    pink: ['Pink', 'var(--vscode-terminal-ansiMagenta, #bc3fbc)'],
  }
  const AUTO = ['blue', 'purple', 'green', 'orange', 'yellow', 'red']
  function autoColor(name) {
    let x = 0
    for (const c of String(name)) x = (x * 31 + c.charCodeAt(0)) >>> 0
    return AUTO[x % AUTO.length]
  }
  function hueOf(a) { return COLORS[(a.color && COLORS[a.color]) ? a.color : autoColor(a.name)][1] }
  function initials(label) {
    const parts = String(label).split(/[\s._-]+/).filter(Boolean)
    return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : (parts[0] || '').slice(1, 2))).toUpperCase()
  }
  function avatar(a, cls) {
    return h('div', { class: cls, 'aria-hidden': 'true', style: { '--hue': hueOf(a) } },
      codicon(a.icon) || initials(a.label))
  }

  function ctxShade(k, filled) {
    const r = Math.abs((Math.sin(k * 12.9898) * 43758.5453) % 1)
    const v = (k / Math.max(1, filled)) * 0.75 + r * 0.4
    return v > 0.95 ? 3 : v > 0.7 ? 2 : v > 0.4 ? 1 : 0
  }

  function now() { return state ? state.now + (Date.now() - receivedAt) : Date.now() }

  function until(t) {
    let m = Math.round((t - now()) / 60000)
    if (m <= 0) return null
    const d = Math.floor(m / 1440); m -= d * 1440
    const hr = Math.floor(m / 60); m -= hr * 60
    return [d ? d + 'd' : null, hr ? hr + 'h' : null, !d && m ? m + 'm' : null].filter(Boolean).join(' ') || '1m'
  }
  function whenShort(limit) {
    if (isOut(limit)) return clockText(Date.parse(limit.resetsAt))
    const t = limit && !limit.resetSince && limit.resetsAt ? Date.parse(limit.resetsAt) : NaN
    return (!Number.isNaN(t) && until(t)) || whenText(limit)
  }
  function setWhen(when, limit) {
    const long = when.querySelector('.w-long')
    const short = when.querySelector('.w-short')
    const lastRead = when.getAttribute('data-lastread')
    if (lastRead) {
      const at = Number(lastRead)
      long.textContent = 'Last read ' + agoText(now() - at)
      short.textContent = agoShort(now() - at)
      when.title = 'Reset since it was last read, at ' + clockText(at) + ': its figure now isn’t known'
      when.dataset.full = when.title
      when.classList.remove('none', 'no-time')
      const mini = when.closest('.meter.mini')
      if (mini) mini.title = (mini.dataset.label || '') + ' · ' + long.textContent
      return
    }
    long.textContent = whenText(limit)
    short.textContent = whenShort(limit)
    when.title = long.textContent
    when.dataset.full = long.textContent
    const meter = when.closest('.meter')
    if (meter && meter.classList.contains('wk')) {
      const t = miniWhen(limit)
      long.textContent = t
      short.textContent = t
      when.classList.toggle('no-time', !t)
    } else if (meter && meter.classList.contains('mdl')) {
      const t = miniWhen(limit)
      long.textContent = t
      short.textContent = t
      when.classList.toggle('none', !t)
    }
    const mini = when.closest('.meter.mini')
    if (mini) {
      const at = Number(mini.dataset.at)
      mini.title = (mini.dataset.label || '') + ' · ' + long.textContent +
        (/:wk$/.test(mini.dataset.key || '') && mini.dataset.at ? ' · Usage as of ' + clockText(at) + ' (' + agoShort(now() - at) + ')' : '')
      const t = /:model$/.test(mini.dataset.key || '') ? '' : miniWhen(limit)
      short.textContent = t
      when.classList.toggle('none', !t)
    }
  }
  function fitFoot() {
    app.querySelectorAll('.card-foot').forEach((f) => {
      f.classList.remove('foot-short', 'foot-icon')
      const wraps = () => { const ks = [...f.children].filter((k) => k.getClientRects().length).map((k) => k.getBoundingClientRect()); return ks.some((r) => r.top >= ks[0].bottom - 1) || ks.some((r) => r.top >= Math.min(...ks.map((x) => x.bottom)) - 1) }
      if (wraps()) f.classList.add('foot-short')
      if (wraps()) f.classList.add('foot-icon')
    })
  }
  function fitHead() {
    const line = app.querySelector('.toolbar > .tb-main')
    if (!line) return
    const bar = line.parentElement
    bar.classList.remove('fit-short', 'fit-icon')
    const over = () => line.scrollWidth > line.clientWidth + 0.5
    if (over()) bar.classList.add('fit-short')
    if (over()) bar.classList.add('fit-icon')
    const top = bar.closest('.top')
    const text = top && top.querySelector('.top-text')
    bar.style.marginBottom = ''
    if (top) top.classList.remove('side')
    if (!text || Math.abs(bar.getBoundingClientRect().top - text.getBoundingClientRect().top) > 2) return
    top.classList.add('side')
    bar.classList.remove('fit-short', 'fit-icon')
    if (over()) bar.classList.add('fit-short')
    if (over()) bar.classList.add('fit-icon')
    const extra = bar.getBoundingClientRect().height - text.getBoundingClientRect().height
    if (extra > 0) bar.style.marginBottom = -Math.min(extra, 10) + 'px'
  }
  let fitQueued = false
  function fitWhens() {
    if (fitQueued) return
    fitQueued = true
    requestAnimationFrame(() => { fitQueued = false; fitWhensNow() })
  }
  function fitWhensNow() {
    fitHead()
    fitFoot()
    app.querySelectorAll('.card .meter:not(.mini):not(.mdl) .when').forEach((w) => {
      w.classList.remove('age-short', 'use-short')
      const text = () => [...w.querySelectorAll('.w-long, .w-short')].find((x) => getComputedStyle(x).display !== 'none')
      const cut = () => { const t = text(); return !!t && t.scrollWidth > t.clientWidth }
      const fresh = w.querySelector('.fresh')
      if (fresh) {
        if (cut()) w.classList.add('age-short')
        w.title = (w.dataset.full || '') + ' · ' + fresh.title
      } else if (cut()) w.classList.add('use-short')
    })
    app.querySelectorAll('.lrow .meter.mini .when[data-when]').forEach((w) => {
      let lim = null
      try { lim = JSON.parse(w.getAttribute('data-when') || 'null') } catch { }
      const s = w.querySelector('.w-short')
      if (!lim || !s || !isOut(lim)) return
      s.textContent = miniWhen(lim)
      if (w.scrollWidth > w.clientWidth + 0.5) { const u = until(Date.parse(lim.resetsAt)); if (u) s.textContent = u.replace(/\s+/g, '') }
    })
  }
  function agoShort(ms) {
    const m = Math.max(0, Math.round(ms / 60000))
    if (m < 1) return 'just now'
    if (m < 60) return m + 'm ago'
    const hr = Math.round(m / 60)
    return hr < 24 ? hr + 'h ago' : Math.round(hr / 24) + 'd ago'
  }
  function paintFresh(el, at) {
    if (typeof at !== 'number') {
      const ft = el.querySelector('.ft')
      if (ft) ft.textContent = 'Never read'
      el.classList.add('old')
      el.title = 'This account’s usage hasn’t been read yet'
      return
    }
    el.dataset.at = String(at)
    const ago = el.querySelector('.ft')
    if (ago) {
      const t = agoShort(now() - at)
      const m = /^(.*?)( ago)$/.exec(t)
      ago.replaceChildren(m ? m[1] : t, ...(m ? [h('span', { class: 'ft-ago', text: m[2] })] : []))
    }
    el.classList.toggle('old', now() - at > AGE_AMBER)
    el.classList.toggle('older', now() - at > AGE_RED)
    el.title = 'Usage as of ' + clockText(at)
  }
  function miniWhen(limit) {
    if (!limit || limit.resetSince || !limit.resetsAt) return ''
    const t = Date.parse(limit.resetsAt)
    if (Number.isNaN(t)) return ''
    if (isOut(limit)) return clockText(t)
    const u = until(t)
    return u ? u.replace(/\s+/g, '') : 'now'
  }
  function whenText(limit) {
    if (!limit) return 'No figures yet'
    if (limit.resetSince) return 'Already reset'
    if (isOut(limit)) return 'Out until ' + clockText(Date.parse(limit.resetsAt))
    const t = limit.resetsAt ? Date.parse(limit.resetsAt) : NaN
    if (Number.isNaN(t)) return 'Reset time unknown'
    const u = until(t)
    return u ? 'Resets ' + resetWords(t) : 'Resets any moment'
  }
  function resetWords(t) {
    const ms = t - now()
    if (ms < DAY) {
      let m = Math.max(1, Math.round(ms / 60000))
      const hr = Math.floor(m / 60); m -= hr * 60
      return 'in ' + [hr ? hr + ' h' : null, m ? m + ' min' : null].filter(Boolean).join(' ') + ' (' + clockText(t) + ')'
    }
    const d = Math.round(ms / DAY)
    return clockText(t) + ' (in ' + d + (d === 1 ? ' day' : ' days') + ')'
  }

  function isOut(limit) { return !!(limit && limit.percent >= 100 && limit.resetsAt && !Number.isNaN(Date.parse(limit.resetsAt)) && Date.parse(limit.resetsAt) > now()) }
  function clockText(t) {
    const d = new Date(t)
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/s?([AP])M$/i, (m, x) => ' ' + x.toLowerCase() + 'm')
    return d.toDateString() === new Date(now()).toDateString() ? time : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time
  }
  function agoText(ms) {
    const m = Math.max(0, Math.round(ms / 60000))
    if (m < 1) return 'just now'
    if (m < 60) return m + ' min ago'
    const hr = Math.round(m / 60)
    return hr < 24 ? hr + ' h ago' : Math.round(hr / 24) + ' d ago'
  }

  const DAY = 86400000
  function loginLeft(expiresAt) {
    if (typeof expiresAt !== 'number') return null
    const ms = expiresAt - now()
    if (ms <= 0) return { text: 'Expired', level: 'bad' }
    const d = Math.floor(ms / DAY)
    const hr = Math.max(1, Math.floor(ms / 3600000))
    return { text: d >= 1 ? d + (d === 1 ? ' day' : ' days') : hr + (hr === 1 ? ' hour' : ' hours'), level: ms < 5 * DAY ? 'warn' : '' }
  }
  function accountByName(name) { return ((state && state.accounts) || []).find((x) => x.name === name) || null }
  function pinsOf(name) {
    const s = state || {}
    return { chats: (s.chatPins || []).filter((c) => c.name === name), folders: (s.pins || []).filter((p) => p.name === name) }
  }
  function pinCount(name) { const p = pinsOf(name); return p.chats.length + p.folders.length }
  function pinningOk(a) { return !!a && !a.needsLogin }
  const PINNING_ONLY_TIP = 'Its login becomes one to switch to again once no chat uses it the old way. Or sign it in again now.'
  function headPinButton(key, title, ic, onclick) {
    return h('button', { class: 'btn tint sm head-pin', 'data-fk': key, title, 'aria-label': title, onclick },
      h('span', { class: 'hp-word', text: 'Pin' }), icon(ic, 'sm'))
  }
  function modelName(limit) { return limit && limit.model && limit.model !== 'scoped' ? limit.model : 'Fable' }
  function folderName(p) { return String(p).split(/[\\/]/).filter(Boolean).pop() || String(p) }
  function andList(names) { return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0] || '' }
  function modelsOf(a) {
    const all = ((a && a.scopedAll) || []).filter((l) => l && l.model && l.model !== 'scoped').map(modelName)
    return [...new Set(all.length ? all : a && a.scoped ? [modelName(a.scoped)] : [])].sort()
  }
  function modelWords() {
    const all = [...new Set(((state && state.accounts) || []).flatMap(modelsOf))].sort()
    return andList(all.length ? all : ['Fable'])
  }
  function kaOf(a) {
    const k = a && a.keepAlive
    if (k && typeof k === 'object') return { on: k.on === true, paused: k.paused && typeof k.paused === 'object' ? k.paused : null, lastAt: typeof k.lastAt === 'number' ? k.lastAt : null, nextAt: typeof k.nextAt === 'number' ? k.nextAt : null }
    return { on: k === true, paused: null, lastAt: null, nextAt: null }
  }
  const READ_WHY = {
    forbidden: 'Anthropic refused access. The subscription or seat may have ended.',
    unauthorized: 'The login was refused. Signing in again usually fixes it.',
    network: 'Anthropic didn’t answer. It tries again by itself.',
    rate: 'Too many requests for now. It tries again by itself.',
    other: 'Something went wrong reading it. The log has the details.',
  }
  const AGE_AMBER = 30 * 60000
  const AGE_RED = 6 * 3600000
  function readOf(a) {
    const r = (a && a.read && typeof a.read === 'object') ? a.read : {}
    const lastOk = typeof r.lastOkAt === 'number' ? r.lastOkAt : a && typeof a.fetchedAtMs === 'number' ? a.fetchedAtMs : null
    const noAccess = a && a.noAccess && typeof a.noAccess.since === 'number' ? a.noAccess.since : null
    const failKind = typeof r.failKind === 'string' && r.failKind ? r.failKind : null
    const failSince = failKind && typeof r.failSince === 'number' ? r.failSince : null
    const age = lastOk === null ? null : Math.max(0, now() - lastOk)
    const failed = noAccess !== null || !!failKind
    return { lastOk, age, failKind, failSince, noAccess, failed,
      level: age === null ? 'never' : age > AGE_RED ? 'red' : age > AGE_AMBER ? 'amber' : '',
      faded: failed || (age !== null && age > AGE_RED),
      unsure: failed || age === null || age > AGE_AMBER }
  }
  const noAccessWhy = (a) => 'No access since ' + clockText(a.noAccess.since) + '. The subscription or seat may have ended.'
  const hasNoAccess = (a) => !!(a && a.noAccess && typeof a.noAccess.since === 'number')

  function send(type, data, key) {
    if (ex && type !== 'note') return
    lastJson = ''
    if (key === 'update' && rendered && !cvAnim && !stack.length && app.querySelector('.toolbar [data-fk="update"]')) { busy.add(key); patchUpdating() }
    else {
      lastShape = ''
      if (key) { busy.add(key); renderSafely() }
    }
    vscode.postMessage(Object.assign({ type }, data || {}))
  }

  const layer = h('div', { class: 'menu-layer' })
  document.body.append(layer)
  let menu = null

  function toggleMenu(kind, name, btn, e) {
    if (menu && menu.key === kind + ':' + name) { closeMenu(true); return }
    closeMenu(false)
    openMenu(kind, name, btn, e && e.detail === 0 ? 0 : -1)
  }
  function openMenu(kind, name, btn, focusIndex, again) {
    const a = ((state && state.accounts) || []).find((x) => x.name === name)
    const el = kind === 'settings' ? settingsMenu()
      : kind === 'ac-mode' ? modeMenu() : kind === 'ac-pinned' ? pinnedMenu() : kind === 'ac-pinned-pick' ? pinnedPickMenu() : kind === 'ac-pick' ? pickMenu() : kind === 'ac-when' ? whenMenu() : kind === 'ac-pinned-when' ? whenMenu(true) : kind === 'ac-sort' ? sortMenu() : kind === 'ac-filter' ? filterMenu() : kind === 'log' ? logMenu() : kind === 'log-filter' ? logFilterMenu()
      : !a ? null : actionsMenu(a)
    if (!el) return
    if (again) el.classList.add('still')
    layer.replaceChildren(el)
    menu = { key: kind + ':' + name, kind, name, el, btn }
    btn.setAttribute('aria-expanded', 'true')
    place()
    if (focusIndex !== null) {
      const items = el.querySelectorAll('[role^="menuitem"]')
      const target = (focusIndex >= 0 && items[Math.min(focusIndex, items.length - 1)]) || el
      target.focus({ preventScroll: true })
    }
  }
  function place() {
    if (!menu) return
    const r = menu.btn.getBoundingClientRect()
    const el = menu.el
    const vw = document.documentElement.clientWidth
    const vh = document.documentElement.clientHeight
    const w = el.offsetWidth
    const ht = el.offsetHeight
    const left = Math.max(8, Math.min(menu.kind.startsWith('ac-') ? r.left : r.right - w, vw - w - 8))
    const up = r.bottom + 6 + ht > vh - 8 && r.top - 6 - ht >= 8
    el.style.setProperty('left', left + 'px')
    el.style.setProperty('top', (up ? r.top - 6 - ht : r.bottom + 6) + 'px')
    el.classList.toggle('up', up)
  }
  function closeMenu(refocus) {
    if (!menu) return
    const m = menu
    menu = null
    m.btn.setAttribute('aria-expanded', 'false')
    layer.replaceChildren()
    lastTrigger = { el: m.btn, key: keyOf(m.btn) }
    if (refocus && document.body.contains(m.btn)) m.btn.focus({ preventScroll: true })
  }
  function reattachMenu() {
    if (!menu) return
    const btn = app.querySelector('[data-menu="' + CSS.escape(menu.key) + '"]')
    if (!btn) { closeMenu(false); return }
    const items = [...menu.el.querySelectorAll('[role^="menuitem"]')]
    const at = items.indexOf(document.activeElement)
    const { kind, name } = menu
    menu = null
    openMenu(kind, name, btn, at === -1 ? null : at, true)
  }

  function actionsMenu(a) {
    const item = (ic, text, fn, cls, tip) => h('button', { role: 'menuitem', class: cls || null, tabindex: '-1', title: tip || null,
      onclick: () => { closeMenu(false); fn() } }, icon(ic, 'sm'), h('span', { class: 'grow', text }))
    const sw = (text, on, tip, fk, fn) => h('button', { role: 'menuitemcheckbox', class: 'set-row', 'aria-checked': String(on), tabindex: '-1', title: tip, 'data-fk': fk,
      onclick: (e) => {
        const b = e.currentTarget
        const next = b.getAttribute('aria-checked') !== 'true'
        b.setAttribute('aria-checked', String(next))
        const knob = b.querySelector && b.querySelector('.switch')
        if (knob) knob.setAttribute('aria-checked', String(next))
        fn(next)
      } },
    h('span', { class: 'grow', text }), h('span', { class: 'switch', 'aria-hidden': 'true', 'aria-checked': String(on) }))
    const fine = !a.needsLogin && !hasNoAccess(a)
    const signIn = item('login', 'Sign in again', () => send('relogin', { name: a.name }), null, 'Opens the browser to sign this account in again')
    const models = modelsOf(a)
    const mw = andList(models)
    const sh = sharesOf()
    const counted = sh && sh.early ? 'at the weekly share (' + (sh.weekly >= 100 ? 'only when used up' : sh.weekly + '%') + ')' : 'once it is used up'
    const kaNow = kaOf(a)
    const kaTip = ['Starts the next 5-hour session as soon as one ends',
      kaNow.paused ? 'Paused since ' + clockText(kaNow.paused.since) + ': ' + kaNow.paused.reason : null,
      kaNow.lastAt ? 'Last started ' + clockText(kaNow.lastAt) : null,
      kaNow.on && !kaNow.paused && kaNow.nextAt ? 'next about ' + clockText(kaNow.nextAt) : null].filter(Boolean).join(' · ')
    const pins = pinCount(a.name)
    const includeOn = a.includeModels !== false
    return h('div', { class: 'menu', role: 'menu', 'aria-label': 'Actions for ' + a.label, tabindex: '-1' },
      item('edit', 'Edit name & icon', () => openEdit(a)),
      item('refresh', 'Update usage', () => send('updateAccount', { name: a.name }), null, 'Reads this account’s usage now'),
      fine ? null : signIn,
      item('terminal', 'Open in a terminal', () => send('openTerminal', { name: a.name }), null, 'Starts Claude Code as this account in a terminal. It appears under Pinned.'),
      pref('listView') === true
        ? item('pin', 'Pins for ' + a.label + (pins ? ' (' + pins + ')' : '') + '…', () => openPinPanel(a.name))
        : null,
      item('list', 'Add to group…', () => groupDialog(a.name), null, 'Groups are for viewing and filtering; switching ignores them'),
      state.features && state.features.spareLogin
        ? item('pc', 'Make a login for another PC…', () => send('spareLogin', { name: a.name }))
        : null,
      state.features && state.features.transfer
        ? item('upload', 'Move to another PC…', () => send('moveOut', { name: a.name }))
        : null,
      fine ? signIn : null,
      models.length || (state.features && state.features.keepAlive && !a.noSession) ? h('hr') : null,
      models.length
        ? sw('Include ' + mw, includeOn, includeOn ? mw + '’s weekly limit counts for switching, ' + counted
          : 'Not counted for switching: ' + mw + '’s weekly limit is ignored, and its meter is faded', 'include:' + a.name,
        (on) => send('setIncludeModels', { name: a.name, on }))
        : null,
      state.features && state.features.keepAlive && !a.noSession
        ? sw(kaNow.paused ? 'Keep alive (paused)' : 'Keep alive', kaNow.on, kaTip, 'keepalive:' + a.name, (on) => send('setKeepAlive', { name: a.name, on }))
        : null,
      h('hr'),
      item('trash', 'Forget account…' + (pins ? ' (' + pins + ' pinned)' : ''), () => send('forget', { name: a.name }), 'danger'))
  }

  function settingsMenu() {
    const sw = (key, text, hint) => h('button', { role: 'menuitemcheckbox', class: 'set-row', 'aria-checked': String(!!pref(key)),
      tabindex: '-1', title: hint || null, onclick: () => send('setting', { key, value: !pref(key) }) },
      h('span', { class: 'grow', text }), h('span', { class: 'switch', 'aria-hidden': 'true', 'aria-checked': String(!!pref(key)) }))
    const choice = (key, value, text) => h('button', { role: 'menuitemradio', class: 'set-row', 'aria-checked': String(pref(key) === value),
      tabindex: '-1', onclick: () => send('setting', { key, value }) },
      icon(pref(key) === value ? 'check' : 'none', 'sm'), h('span', { class: 'grow', text }))
    const head = (text) => h('div', { class: 'hint set-head', text })
    return h('div', { class: 'menu settings', role: 'menu', 'aria-label': 'Settings', tabindex: '-1' },
      head('Cards'),
      sw('groupByOrg', 'Group by organisation', 'Folds accounts under their organisation, with a count'),
      sw('tint', 'Tint cards with their colour'),
      sw('context', 'Context usage on cards', 'The faint grid showing how full the latest chat is'),
      sw('cardToggles', 'Remote Control and Artifacts switches'),
      sw('validity', 'Show login validity around each card', 'A thin line around each card that shrinks as its main login runs out. Off: the active account’s card gets a green line instead'),
      h('hr'),
      head('Status bar'),
      sw('statusUsage', 'Usage figures'),
      sw('statusLoginDays', 'Days left on the logins', 'After the usage figures, such as 29d'),
      h('hr'),
      head('Switching'),
      sw('confirmOrgSwitch', 'Ask before switching organization',
        'Chats that move to another organization lose Claude’s earlier thinking, so their next replies cost more'),
      sw('approveMoves', 'Let chats move between my accounts without Claude Code asking',
        'Otherwise Claude Code stops a chat that moves to another account and asks first (“Nothing was sent” in the VS Code panel)'),
      h('hr'),
      head('Usage'),
      sw('trackAll', 'Track every account', 'Keeps saved logins renewed in the background so their figures stay up to date'),
      h('hr'),
      head('Open Accounts in'),
      choice('accountsView', 'tab', 'An editor tab'),
      choice('accountsView', 'sidebar', 'The sidebar'),
      h('hr'),
      h('button', { role: 'menuitem', tabindex: '-1', onclick: () => { closeMenu(false); openLog() } },
        icon('history', 'sm'), 'Activity log'),
      h('button', { role: 'menuitem', tabindex: '-1', onclick: () => { closeMenu(false); send('checkAll') } },
        icon('shield', 'sm'), 'Check everything'),
      h('button', { role: 'menuitem', tabindex: '-1', onclick: () => { closeMenu(false); send('restoreArchived') } },
        icon('history', 'sm'), 'Restore archived pinning logins…'),
      h('button', { role: 'menuitem', tabindex: '-1', onclick: () => { closeMenu(false); startTour(TOUR, true) } },
        icon('info', 'sm'), 'Take the tour'),
      h('button', { role: 'menuitem', tabindex: '-1', onclick: () => { closeMenu(false); send('openConfig') } },
        icon('edit', 'sm'), 'Open settings file'))
  }

  function meter(key, title, limit, short, mini, fetchedAt) {
    const fill = h('i')
    fill.style.width = barWidth.has(key) ? barWidth.get(key) : '0%'
    fill.dataset.key = key
    const kind = /:wk$/.test(key) ? 'wk' : /:model$/.test(key) ? 'mdl' : ''
    const name = key.split(':')[0]
    const whenEl = h('div', { class: 'when' }, h('span', { class: 'dot' }), h('span', { class: 'w-long' }), h('span', { class: 'w-short' }),
      !mini && kind === 'wk'
        ? [h('span', { class: 'w-sep', text: '·' }), h('span', { class: 'fresh w-fresh', 'data-acc': name, 'data-at': typeof fetchedAt === 'number' ? String(fetchedAt) : null }, icon('refresh', 'sm'), h('span', { class: 'ft' }))]
        : null)
    const el = h('div', { class: (mini ? 'meter mini' : 'meter') + (!mini && kind ? ' ' + kind : ''), 'data-key': key, 'data-label': mini ? title : null,
      'data-at': typeof fetchedAt === 'number' ? String(fetchedAt) : null },
      h('div', { class: 'row' },
        short ? h('span', { class: 'm-label', title }, h('span', { class: 'm-long', text: title }), h('span', { class: 'm-short', text: short }))
          : h('span', { class: 'm-label', text: title }),
        mini ? whenEl : null,
        h('span', { class: 'val' })),
      h('div', { class: 'track', role: 'progressbar', 'aria-label': title, 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill),
      mini ? null : whenEl)
    fillMeter(el, limit, false)
    const fresh = el.querySelector('.fresh')
    if (fresh) paintFresh(fresh, typeof fetchedAt === 'number' ? fetchedAt : null)
    return el
  }
  function fillMeter(el, limit, move) {
    const key = el.dataset.key || ''
    const a = accountByName(key.split(':')[0])
    const rd = a ? readOf(a) : null
    const kind = meterKind(key)
    const off = kind === 'mdl' && !!a && a.includeModels === false
    const share = off ? null : shareAt(kind, false)
    const pinShare = off ? null : shareAt(kind, true)
    const unknown = !!(limit && limit.resetSince && rd && rd.unsure)
    const pct = limit && !unknown ? limit.percent : null
    const fill = el.querySelector('.track > i')
    const top = share === null ? 100 : share
    const level = pct === null ? '' : pct >= top ? 'bad' : pct >= top - 10 ? 'warn' : ''
    fill.className = level
    el.classList.toggle('near', level === 'warn')
    el.classList.toggle('over', level === 'bad' && pct < 100)
    el.classList.toggle('out', pct !== null && pct >= 100)
    el.classList.toggle('faded', off || !!(rd && rd.faded))
    const target = (pct === null ? 0 : Math.min(100, Math.max(0, pct))) + '%'
    fill.dataset.target = target
    if (move) { fill.style.width = target; barWidth.set(fill.dataset.key, target) }
    el.querySelector('.val').textContent = pct === null ? (unknown ? '–' : '') : pct + '%'
    const track = el.querySelector('.track')
    if (pct === null) track.removeAttribute('aria-valuenow')
    else track.setAttribute('aria-valuenow', String(pct))
    let tickEl = track.querySelector('.tick')
    if (share === null) { if (tickEl) tickEl.remove() } else {
      if (!tickEl) { tickEl = h('b', { class: 'tick', 'aria-hidden': 'true' }); track.append(tickEl) }
      tickEl.style.setProperty('left', share + '%')
    }
    const tip = off ? 'Not counted for switching'
      : [share !== null ? 'Switches at ' + share + '%' : null, pinShare !== null ? 'pinned chats move at ' + pinShare + '%' : null].filter(Boolean).join(' · ')
    if (tip) track.setAttribute('title', tip.charAt(0).toUpperCase() + tip.slice(1)); else track.removeAttribute('title')
    const when = el.querySelector('.when')
    when.setAttribute('data-when', limit ? JSON.stringify(limit) : '')
    if (unknown && rd.lastOk !== null) when.setAttribute('data-lastread', String(rd.lastOk)); else when.removeAttribute('data-lastread')
    setWhen(when, limit)
  }
  function meterKind(key) { return /:wk$/.test(key) ? 'wk' : /:model$/.test(key) ? 'mdl' : '5h' }
  function shareAt(kind, pinned) {
    const sh = sharesOf()
    if (!sh) return null
    const early = pinned ? sh.pinnedEarly : sh.early
    if (typeof early !== 'number') return null
    const w = pinned ? sh.pinnedWeekly : sh.weekly
    return kind === '5h' ? early : typeof w === 'number' && w < 100 ? w : null
  }
  function meterSpecs(a, list) {
    if (a.needsLogin) return []
    if (list) {
      return [a.noSession ? null : [a.name + ':5h', '5h Session', a.session, '5h'],
        a.scoped ? [a.name + ':model', modelName(a.scoped) + ' weekly', a.scoped, modelName(a.scoped)] : null,
        [a.name + ':wk', 'Weekly, all models', a.weekly, 'W', a.fetchedAtMs]].filter(Boolean)
    }
    const models = (a.scopedAll || []).filter((l) => l && l.model).slice().sort((x, y) => String(x.model).localeCompare(String(y.model)))
    return [
      a.noSession ? null : [a.name + ':5h', '5h Session', a.session, '5h'],
      ...(models.length > 1 ? models.map((l) => [a.name + ':' + String(l.model).replace(/[^A-Za-z0-9]/g, '') + ':model', modelName(l) + ' weekly', l, modelName(l)])
        : [a.scoped || a.noSession ? [a.name + ':model', modelName(a.scoped) + ' weekly', a.scoped, modelName(a.scoped)] : null]),
      [a.name + ':wk', 'Weekly', a.weekly, undefined, a.fetchedAtMs],
    ].filter(Boolean)
  }
  function patchMeters() {
    const els = app.querySelectorAll('.meter[data-key]')
    const lay = layoutOf()
    if (lay.drawn.map((a) => a.name).join('|') !== lastDrawn) return false
    const specs = new Map(lay.drawn.flatMap((a) => meterSpecs(a, pref('listView') === true)).map((m) => [m[0], m]))
    if (els.length !== specs.size) return false
    for (const el of els) if (!specs.has(el.dataset.key)) return false
    for (const el of els) {
      const spec = specs.get(el.dataset.key)
      if (typeof spec[4] === 'number') el.dataset.at = String(spec[4])
      fillMeter(el, spec[2], true)
    }
    paintNotes()
    patchStrips(lay.drawn)
    patchUpdating()
    fitWhens()
    const row = app.querySelector('.this-chat')
    if (row) row.replaceWith(thisChat() || document.createComment(''))
    return true
  }
  function patchStrips(drawn) {
    const had = document.activeElement && app.contains(document.activeElement) ? keyOf(document.activeElement) : null
    for (const a of drawn) {
      const card = app.querySelector('[data-acc="' + CSS.escape(a.name) + '"].card')
      if (!card) continue
      const room = card.querySelector(':scope > .strip-room')
      if (room) room.classList.toggle('with-extra', extraShown(a))
      const old = card.querySelector(':scope > .u-notes')
      const next = usageNotes(a)
      if (old && next && old.outerHTML === next.outerHTML) continue
      if (old && next) old.replaceWith(next)
      else if (old) old.remove()
      else if (next) card.append(next)
    }
    if (had && !app.contains(document.activeElement)) {
      const again = app.querySelector('[data-fk="' + CSS.escape(had) + '"]')
      if (again) again.focus({ preventScroll: true })
    }
  }
  function patchUpdating() {
    const btn = app.querySelector('.toolbar [data-fk="update"]')
    if (!btn) return
    const updating = !!(state.updating || busy.has('update'))
    if (btn.disabled === updating) return
    btn.disabled = updating
    btn.title = updating ? 'Updating…' : 'Update usage'
    btn.setAttribute('aria-label', btn.title)
    btn.replaceChildren(icon('refresh', updating ? 'sm spin' : 'sm'))
  }
  function paintNotes() {
    const byName = new Map((state.accounts || []).map((a) => [a.name, a]))
    app.querySelectorAll('.fresh[data-acc]').forEach((el) => {
      const a = byName.get(el.dataset.acc)
      if (a) paintFresh(el, typeof a.fetchedAtMs === 'number' ? a.fetchedAtMs : null)
    })
    app.querySelectorAll('.u-hint[data-acc]').forEach((el) => {
      const hint = weeklyHint(byName.get(el.dataset.acc))
      if (hint) { el.querySelector('.u-text').textContent = hintText(hint); el.title = hintFull(hint) }
    })
  }

  function loginWords(main, pin) {
    const one = (name, at) => { const left = loginLeft(at); return left ? name + (left.level === 'bad' ? ': ended.' : ': ' + left.text + ' left.') : null }
    return [typeof main === 'number' ? one('Main login', main) : null,
      pin === null || pin === '' ? null : one('Pinning login', pin)].filter(Boolean).join(' ')
  }
  const pinField = (a) => (!('pinning' in a) ? null : a.pinning ? a.pinning.expiresAt : '')
  const mainEnd = (a) => (a.needsLogin && !a.pinningOnly ? 0 : a.loginExpiresAt)

  const SVGNS = 'http://www.w3.org/2000/svg'
  const FULL_DAYS = 30
  const STROKE = 1
  function svgEl(tag, cls) { const e = document.createElementNS(SVGNS, tag); if (cls) e.setAttribute('class', cls); return e }
  function validityStroke(a) {
    const until = a.pinningOnly ? (a.pinning && a.pinning.expiresAt) : mainEnd(a)
    if (typeof until !== 'number' || until <= 0) return null
    const svg = svgEl('svg', 'vstroke')
    svg.setAttribute('aria-hidden', 'true')
    svg.dataset.main = String(until)
    svg.append(svgEl('rect', 'vs-line'))
    return svg
  }
  function drawStroke(svg) {
    const box = { width: svg.clientWidth, height: svg.clientHeight }
    if (!box.width || !box.height) { const r = svg.getBoundingClientRect(); box.width = r.width; box.height = r.height }
    if (!box.width || !box.height) return
    const rect = svg.querySelector('rect')
    if (!rect) return
    const R = 16
    const inset = STROKE / 2
    const w = box.width - 2 * inset
    const ht = box.height - 2 * inset
    const rx = Math.max(0, R - inset)
    for (const [k, v] of [['x', inset], ['y', inset], ['width', w], ['height', ht], ['rx', rx], ['stroke-width', STROKE]]) rect.setAttribute(k, String(v))
    const until = Number(svg.dataset.main)
    const left = until ? until - now() : NaN
    if (!svg.dataset.drawn) { svg.dataset.drawn = '1'; rect.style.transition = 'none'; requestAnimationFrame(() => requestAnimationFrame(() => rect.style.removeProperty('transition'))) }
    if (until > 0) rect.style.setProperty('--vs', validityColour(until))
    else rect.style.removeProperty('--vs')
    const P = 2 * (w - 2 * rx) + 2 * (ht - 2 * rx) + 2 * Math.PI * rx
    const f = left > 0 ? Math.min(1, left / (FULL_DAYS * DAY)) : 0
    rect.setAttribute('visibility', f > 0 ? 'visible' : 'hidden')
    rect.setAttribute('stroke-dasharray', f * P + ' ' + (1 - f) * P)
    rect.setAttribute('stroke-dashoffset', String(P - (w / 2 - rx)))
  }
  const strokeSizes = typeof ResizeObserver === 'function' ? new ResizeObserver((all) => { for (const e of all) drawStroke(e.target) }) : null

  const VALIDITY_STOPS = [[0, [36, 0, 55]], [0.6, [36, 92, 40]], [1, [0, 72, 40]]]
  function validityColour(until) {
    const used = Math.min(1, Math.max(0, 1 - (until - now()) / (FULL_DAYS * DAY)))
    const t = used <= 0.5 ? 0 : (used - 0.5) / 0.5
    let i = 0
    while (i < VALIDITY_STOPS.length - 2 && t > VALIDITY_STOPS[i + 1][0]) i++
    const [t0, a] = VALIDITY_STOPS[i]
    const [t1, b] = VALIDITY_STOPS[i + 1]
    const k = (t - t0) / (t1 - t0)
    const at = (j) => (a[j] + (b[j] - a[j]) * k).toFixed(1)
    return 'hsl(' + at(0) + ' ' + at(1) + '% ' + at(2) + '%)'
  }

  function toggle(label, short, on, aria, onChange) {
    const sw = h('button', { class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': aria, 'data-fk': 'sw:' + aria })
    sw.addEventListener('click', () => {
      const next = sw.getAttribute('aria-checked') !== 'true'
      sw.setAttribute('aria-checked', String(next))
      onChange(next)
    })
    return h('span', { class: 'toggle' },
      h('span', { class: short ? 'tl has-short' : 'tl', title: short ? label : null, onclick: () => sw.click() },
        h('span', { class: 'long', text: label }), short ? h('span', { class: 'short', text: short }) : null),
      sw)
  }

  function orgText(org) {
    return org && !/'s Organization$/.test(org) ? org : null
  }

  function plantIcon(kind) {
    const el = icon(SVG['plant-' + kind] ? 'plant-' + kind : 'plant-free', 'plant')
    el.setAttribute('viewBox', '0 3 24 18')
    return el
  }

  function planBadge(plan) {
    if (!plan) return null
    const kind = /^(Team|Enterprise)/.test(plan) ? 'team' : String(plan).toLowerCase()
    return h('span', { class: 'plan-badge', title: plan + ' plan' },
      plantIcon(kind), h('span', { text: plan }))
  }

  function fitBadges() {
    for (const row of app.querySelectorAll('.name-row')) {
      const name = row.querySelector('.name')
      if (!name || !row.querySelector('.plan-badge')) continue
      row.classList.remove('compact')
      if (name.scrollWidth > name.clientWidth) row.classList.add('compact')
    }
  }

  const orgLabel = (a) => orgText(a.org) || 'Personal'
  let groupOf = new Map()
  function refreshGroups(accounts) {
    const n = new Map()
    for (const a of accounts) n.set(orgLabel(a), (n.get(orgLabel(a)) || 0) + 1)
    groupOf = new Map(accounts.map((a) => [a.name, n.get(orgLabel(a)) > 1 ? orgLabel(a) : 'Others']))
  }
  const grpName = (a) => groupOf.get(a.name) || orgLabel(a)
  const groupRank = (g) => (g === 'Others' ? 2 : g === 'Personal' ? 1 : 0)
  const SORTS = [
    ['order', 'Your order', 'sort-order', 'Pick it to drag accounts into place'],
    ['session', 'Most session limits', 'hourglass', ''],
    ['weekly', 'Most weekly limits', 'calendar', ''],
    ['model', 'Most MODEL limits', 'sparkle', ''],
    ['reset', 'Soonest session reset', 'timer-reset', ''],
    ['reset-weekly', 'Soonest weekly reset', 'clock', ''],
    ['name', 'A → Z', 'sort-az', ''],
  ]
  const sortTitle = (t) => t.replace('MODEL', modelWords())
  const sortOf = () => SORTS.find((x) => x[0] === find.sort) || SORTS[0]
  const sortLabel = () => sortTitle(sortOf()[1])
  function sortMenu() {
    const m = h('div', { class: 'menu choices-menu sort-menu', role: 'menu', 'aria-label': 'Sort accounts', tabindex: '-1' },
      SORTS.map(([v, title, ic, tip]) => h('button', { role: 'menuitemradio', 'aria-checked': String(v === find.sort), tabindex: '-1',
        title: tip ? (v === find.sort ? 'Drag cards or rows to change it' : tip) : null,
        onclick: () => { closeMenu(false); find.sort = v; renderSafely() } },
      h('span', { class: 'mi-check' }, v === find.sort ? icon('check', 'sm') : null),
      icon(ic, 'sm'), h('span', { class: 'grow mi-name', text: sortTitle(title) }))))
    m.append(h('hr'), h('button', { role: 'menuitem', tabindex: '-1', onclick: () => { closeMenu(false); reorderDialog() } },
      h('span', { class: 'mi-check' }), icon('grip', 'sm'), h('span', { class: 'grow', text: 'Reorder accounts…' })))
    return m
  }
  function filterMenu() {
    const opts = filterOptions((state && state.accounts) || [])
    const row = ([k, text, n]) => h('button', { role: 'menuitemradio', 'aria-checked': String(find.filter === k), tabindex: '-1',
      onclick: () => { closeMenu(false); find.filter = k; renderSafely() } },
    h('span', { class: 'mi-check' }, find.filter === k ? icon('check', 'sm') : null),
    h('span', { class: 'grow mi-name', text }), h('span', { class: 'mi-n', text: String(n) }))
    const kids = []
    const kindOf = (k) => (k === 'all' ? 0 : /^(org|grp):/.test(k) ? 1 : 2)
    opts.forEach((o, i) => {
      if (i && kindOf(o[0]) !== kindOf(opts[i - 1][0])) kids.push(h('hr'))
      kids.push(row(o))
    })
    return h('div', { class: 'menu choices-menu filter-menu', role: 'menu', 'aria-label': 'Filter accounts', tabindex: '-1' }, kids)
  }

  function used(a, which) {
    if (readOf(a).failed) return 101
    if (which === 'model') {
      const ms = ((a.scopedAll && a.scopedAll.length ? a.scopedAll : [a.scoped]) || []).filter((l) => l && typeof l.percent === 'number')
      if (ms.length) return Math.max(...ms.map((l) => (l.resetSince && readOf(a).unsure ? 101 : l.percent)))
      return a.session || a.weekly ? 0 : 100
    }
    const l = a[which]
    if (l) return l.resetSince && readOf(a).unsure ? 101 : l.percent
    return a.session || a.weekly ? 0 : 100
  }
  function nextReset(a, which) {
    if (readOf(a).failed) return Infinity
    const ts = [which === 'weekly' ? a.weekly : a.session].filter((l) => l && l.resetsAt).map((l) => Date.parse(l.resetsAt)).filter((t) => t > now())
    return ts.length ? Math.min(...ts) : Infinity
  }
  function sortKey(a, key) {
    switch (key) {
      case 'session': return used(a, 'session')
      case 'weekly': return used(a, 'weekly')
      case 'model': return used(a, 'model')
      case 'reset': return nextReset(a, 'session')
      case 'reset-weekly': return nextReset(a, 'weekly')
      case 'name': return String(a.label).toLowerCase()
      default: return 0
    }
  }
  function matches(a) {
    const q = find.q.trim().toLowerCase()
    if (q && ![a.label, a.name, a.email, a.org, orgLabel(a)].some((x) => x && String(x).toLowerCase().includes(q))) return false
    if (find.filter === 'pin') return pinCount(a.name) > 0
    if (find.filter === 'nopin') return pinCount(a.name) === 0
    if (find.filter === 'attention') return needsAttention(a)
    if (find.filter === 'near') return nearLimit(a)
    if (find.filter.startsWith('org:')) return grpName(a) === find.filter.slice(4)
    if (find.filter.startsWith('grp:')) return groupsOf(a).includes(find.filter.slice(4))
    return true
  }
  const groupsOf = (a) => (Array.isArray(a && a.groups) ? a.groups.filter((g) => typeof g === 'string') : [])
  function limitsOf(a) {
    if (a.needsLogin || readOf(a).failed) return []
    const rd = readOf(a)
    return [a.session, a.weekly, ...((a.scopedAll && a.scopedAll.length ? a.scopedAll : [a.scoped]) || [])]
      .filter((l) => l && typeof l.percent === 'number' && !(l.resetSince && rd.unsure))
  }
  function needsAttention(a) {
    return !!a.needsLogin || readOf(a).failed || !!(kaOf(a).on && kaOf(a).paused) || limitsOf(a).some((l) => l.percent >= 100)
  }
  const nearLimit = (a) => limitsOf(a).some((l) => l.percent >= 90)
  function layoutOf() {
    const all = (state && state.accounts) || []
    refreshGroups(all)
    const at = new Map(all.map((a, i) => [a, i]))
    let list = all.filter(matches)
    if (find.sort !== 'order') {
      list.sort((x, y) => {
        if (!!x.needsLogin !== !!y.needsLogin) return x.needsLogin ? 1 : -1
        const kx = sortKey(x, find.sort)
        const ky = sortKey(y, find.sort)
        const c = typeof kx === 'string' ? kx.localeCompare(ky, undefined, { numeric: true, sensitivity: 'base' }) : kx === ky ? 0 : kx < ky ? -1 : 1
        return c || at.get(x) - at.get(y)
      })
    }
    list = [...list.filter((a) => a.active), ...list.filter((a) => !a.active)]
    if (pref('groupByOrg') !== true) return { list, groups: null, drawn: list }
    const by = new Map()
    for (const a of list) { const k = grpName(a); if (!by.has(k)) by.set(k, []); by.get(k).push(a) }
    const groups = [...by].map(([name, items]) => ({ name, items }))
    groups.sort((x, y) => (y.items.some((a) => a.active) - x.items.some((a) => a.active)) ||
      (groupRank(x.name) - groupRank(y.name)) || x.name.localeCompare(y.name, undefined, { sensitivity: 'base' }))
    const folded = (g) => collapsed.has(g.name) && !find.q.trim()
    return { list, groups, drawn: groups.filter((g) => !folded(g)).flatMap((g) => g.items) }
  }
  let lastDrawn = ''

  function filterOptions(accounts) {
    refreshGroups(accounts)
    const count = (fn) => accounts.filter(fn).length
    const list = [['all', 'All', accounts.length]]
    const orgs = [...new Set(accounts.map(grpName))].sort((x, y) => (groupRank(x) - groupRank(y)) || x.localeCompare(y, undefined, { sensitivity: 'base' }))
    if (orgs.length > 1) for (const o of orgs) list.push(['org:' + o, o, count((a) => grpName(a) === o)])
    const groups = [...new Set([...((state && Array.isArray(state.groups)) ? state.groups : []), ...accounts.flatMap(groupsOf)])]
      .filter((g) => typeof g === 'string' && g).sort((x, y) => x.localeCompare(y, undefined, { sensitivity: 'base' }))
    for (const g of groups) list.push(['grp:' + g, g, count((a) => groupsOf(a).includes(g))])
    list.push(['attention', 'Needs attention', count(needsAttention)], ['near', 'Near a limit (90%+)', count(nearLimit)],
      ['pin', 'Has pinned chats', count((a) => pinCount(a.name) > 0)], ['nopin', 'No pinned chats', count((a) => pinCount(a.name) === 0)])
    return list
  }

  function paintSearch() {
    const t = app.querySelector('.tools')
    if (t) t.classList.toggle('s-open', find.searchOpen || !!find.q.trim())
  }
  function closeSearch() {
    find.q = ''
    find.searchOpen = false
    const input = app.querySelector('.find-input')
    if (input) input.value = ''
    drawResults()
    paintSearch()
  }
  function viewButton() {
    const list = pref('listView') === true
    const what = list ? 'Show as cards' : 'Show as a list'
    return h('button', { class: 'btn soft tool-btn icon-only view-toggle', 'data-fk': 'viewToggle', title: what, 'aria-label': what,
      onclick: () => send('setting', { key: 'listView', value: !list }) }, icon(list ? 'grid' : 'list', 'sm'))
  }
  function tools(accounts) {
    const opts = filterOptions(accounts)
    if (!opts.some((o) => o[0] === find.filter)) find.filter = 'all'
    const finder = accounts.length >= 4 || find.q || find.filter !== 'all'
    const cur = opts.find((o) => o[0] === find.filter)
    const on = find.filter !== 'all'
    const input = h('input', { class: 'find-input', type: 'search', placeholder: searchHint(),
      'aria-label': 'Search accounts by name, email or organisation', 'data-fk': 'find:q', value: find.q, autocomplete: 'off', spellcheck: 'false',
      oninput: () => { find.q = input.value; drawResults(); paintSearch() },
      onsearch: () => { if (!input.value && find.q) closeSearch() },
      onblur: () => { if (!input.value && find.searchOpen) { find.searchOpen = false; paintSearch() } },
      onkeydown: (e) => {
        if (e.key !== 'Escape' || !(find.searchOpen || find.q)) return
        e.preventDefault()
        closeSearch()
        const btn = app.querySelector('.t-search-btn')
        if (btn && btn.offsetParent) btn.focus({ preventScroll: true })
      } })
    const searchBtn = h('button', { class: 'btn soft tool-btn icon-only t-search-btn', 'data-fk': 'find:open', title: 'Search accounts', 'aria-label': 'Search accounts',
      onclick: () => { find.searchOpen = true; paintSearch(); input.focus() } }, icon('search', 'sm'))
    const menuBtn = (cls, kind, ic, text, label) => h('button', { class: 'btn soft tool-btn ' + cls, 'data-menu': kind + ':x', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      title: label, 'aria-label': label, onclick: (e) => toggleMenu(kind, 'x', e.currentTarget, e) },
    icon(ic, 'sm'), h('span', { class: 'tb-text', text }), cls.includes('t-filter') && on ? h('span', { class: 'f-dot', 'aria-hidden': 'true' }) : null)
    return h('div', { class: 'tools' + (find.searchOpen || find.q.trim() ? ' s-open' : '') + (finder ? '' : ' bare') },
      h('div', { class: 'tools-in' },
        finder ? [h('div', { class: 't-search' }, searchBtn, input),
          menuBtn('t-filter' + (on ? ' on' : ''), 'ac-filter', 'filter', on ? cur[1] : 'Filter',
            'Filter accounts, now: ' + cur[1] + (on ? ' (' + cur[2] + ')' : '')),
          h('button', { class: 'btn soft tool-btn icon-only t-sort', 'data-menu': 'ac-sort:x', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
            title: 'Sort: ' + sortLabel(), 'aria-label': 'Sort: ' + sortLabel(), onclick: (e) => toggleMenu('ac-sort', 'x', e.currentTarget, e) },
          icon(sortOf()[2], 'sm'))] : null,
        compactButton(), viewButton(),
        h('div', { class: 't-pins' },
          headPinButton('pinChat', 'Pin a chat to an account', 'chat', () => send('pinChat')),
          headPinButton('pinFolder', 'Pin a folder to an account', 'folder', () => send('pin')))))
  }

  function weeklyHint(a) {
    const w = a && a.weekly
    if (!a || a.needsLogin || !w || !w.resetsAt) return null
    const left = Date.parse(w.resetsAt) - now()
    const unused = 100 - w.percent
    return left > 0 && left <= DAY && unused > 40 ? { unused, left } : null
  }
  function hintDur(hint) {
    const hrs = Math.round(hint.left / 3600000)
    return hrs < 1 ? Math.max(1, Math.round(hint.left / 60000)) + ' min' : hrs + ' h'
  }
  function hintText(hint) { return hint.unused + '% of this week unused · resets in ' + hintDur(hint) }
  function hintFull(hint) {
    return hint.unused + '% of this week’s allowance is unused and it resets in ' + hintDur(hint) + ', so now is a good time to use it'
  }
  function money(n) { return Number.isInteger(n) ? String(n) : n.toFixed(2) }
  const noteStamp = {
    hint: (a) => 'wk:' + ((a.weekly && a.weekly.resetsAt) || ''),
    read: (a) => 'rd:' + readOf(a).failKind + ':' + readOf(a).failSince,
    ka: (a) => 'ka:' + ((kaOf(a).paused && kaOf(a).paused.since) || ''),
    next: (a) => String(a.nextKey || ''),
    extra: (a) => { const d = new Date(now()); return 'mo:' + d.getFullYear() + '-' + (d.getMonth() + 1) + (a.extra.used >= a.extra.limit ? ':full' : '') },
  }
  const noteHidden = (a, kind) => { const d = pref('dismissedNotes'); return !!(d && typeof d === 'object' && d[a.name + ':' + kind] === noteStamp[kind](a)) }
  function dismissNote(a, kind) {
    const d = Object.assign({}, pref('dismissedNotes') || {})
    d[a.name + ':' + kind] = noteStamp[kind](a)
    if (state) state.prefs = Object.assign({}, state.prefs, { dismissedNotes: d })
    send('setting', { key: 'dismissedNotes', value: d })
    const fromKeys = document.activeElement && document.activeElement.classList.contains('u-x')
    renderSafely()
    if (fromKeys) {
      const card = app.querySelector('[data-acc="' + CSS.escape(a.name) + '"].card')
      const next = card && (card.querySelector('.u-x') || card.querySelector('.card-foot button:not([disabled])'))
      if (next) next.focus({ preventScroll: true })
    }
  }
  const extraOf = (a) => (a.extra && typeof a.extra.used === 'number' && typeof a.extra.limit === 'number' ? a.extra : null)
  const extraShown = (a) => !!extraOf(a) && !noteHidden(a, 'extra')
  function usageNotes(a) {
    const hint = weeklyHint(a)
    const x = extraOf(a)
    const cur = (x && x.currency) || '$'
    const showHint = hint && !noteHidden(a, 'hint')
    const showX = x && !noteHidden(a, 'extra')
    const rd = readOf(a)
    const kaNow = kaOf(a)
    const signIn = a.needsLogin
      ? noticeEl({ tone: 'bad', cls: 'float alert', attrs: { role: 'status' }, text: 'This account’s main login has ended.',
        buttons: [{ label: 'Sign in again', kind: 'soft', cls: 'signin-btn', icon: 'signin', title: 'Sign in again', aria: 'Sign in again to ' + a.label,
          fk: 'signin:' + a.name, onclick: () => send('relogin', { name: a.name }) }] })
      : hasNoAccess(a)
        ? noticeEl({ tone: 'bad', cls: 'float alert no-access', attrs: { role: 'status' }, text: noAccessWhy(a),
          buttons: [{ label: 'Update usage', kind: 'soft', icon: 'refresh', title: 'Read this account’s usage now', aria: 'Update usage of ' + a.label,
            fk: 'na-update:' + a.name, onclick: () => send('updateAccount', { name: a.name }) },
          { label: 'Sign in again', kind: 'soft', cls: 'signin-btn', icon: 'signin', title: 'Opens the browser to sign this account in again', aria: 'Sign in again to ' + a.label,
            fk: 'signin:' + a.name, onclick: () => send('relogin', { name: a.name }) }] })
        : null
    const showRead = !a.needsLogin && !rd.noAccess && rd.failKind && !noteHidden(a, 'read')
    const showKa = !a.needsLogin && kaNow.on && kaNow.paused && !noteHidden(a, 'ka')
    const next = nextWords(a)
    const showNext = !!next && !a.needsLogin && !rd.noAccess && !nextHidden(a)
    const cn = cardNotes.get(a.name) || null
    if (!showHint && !showX && !signIn && !showRead && !showKa && !showNext && !cn) return null
    const strip = (cls, kind, ic, text, full, onX) => h('div', { class: 'u-line ' + cls, 'data-acc': kind === 'hint' ? a.name : null, title: full },
      icon(ic, 'sm'), h('span', { class: 'u-text', text }),
      h('button', { class: 'u-x', 'data-fk': 'note-x:' + kind + ':' + a.name, title: 'Hide', 'aria-label': 'Hide this note for ' + a.label,
        onclick: () => (onX || (() => dismissNote(a, kind)))(), onkeydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); (onX || (() => dismissNote(a, kind)))() } } },
      icon('x', 'sm')))
    const out = x && x.used >= x.limit
    return h('div', { class: 'u-notes' },
      cn ? cardNoteEl(a, cn) : null,
      showNext ? strip('u-next', 'next', 'swap', next, next + '. Switcher picks this account when the next switch happens.', () => dismissNext(a)) : null,
      showRead ? strip('u-read', 'read', 'alert', 'Couldn’t be read since ' + clockText(rd.failSince || now()),
        (READ_WHY[rd.failKind] || READ_WHY.other) + (rd.lastOk ? ' Last read ' + agoText(now() - rd.lastOk) + '.' : '')) : null,
      showKa ? strip('u-ka', 'ka', 'play', 'Keep alive paused: ' + kaNow.paused.reason, 'Keep alive paused at ' + clockText(kaNow.paused.since) + ' after two failures in a row: ' +
        kaNow.paused.reason + '. It starts again when a reading works, or when you turn it off and on.') : null,
      showHint ? strip('u-hint', 'hint', 'sparkle', hintText(hint), hintFull(hint)) : null,
      showX ? strip('u-extra' + (out ? ' full' : ''), 'extra', 'zap', 'Extra usage: ' + cur + money(x.used) + '/' + money(x.limit) + (out ? ' · used up' : ''),
        'Extra usage this month: ' + cur + money(x.used) + ' of ' + cur + money(x.limit) + (out ? ', used up' : '')) : null,
      signIn)
  }
  function nextWords(a) {
    const n = a && a.next
    if (!n || typeof n !== 'object') return null
    const labels = state.features && state.features.labels && Array.isArray(n.labels) ? n.labels.filter((l) => typeof l === 'string' && l) : []
    const who = n.main && n.pinned ? 'Your chats and pinned chats' : n.main ? 'Your chats' : n.pinned ? 'Your pinned chats'
      : labels.length ? 'Your ' + andList(labels) + ' chats' : null
    return who ? who + ' switch here next' : null
  }
  const nextClosed = new Set()
  const nextHidden = (a) => nextClosed.has(a.name + '\n' + a.nextKey) || noteHidden(a, 'next')
  function dismissNext(a) {
    nextClosed.add(a.name + '\n' + a.nextKey)
    send('dismissNext', { name: a.name, key: String(a.nextKey || '') })
    renderSafely()
  }

  const CARD_NOTE_S = 5
  const cardNotes = new Map()
  let cardNoteTimer = null
  function gotCardNote(m) {
    if (!m || typeof m.name !== 'string' || typeof m.text !== 'string') return
    cardNotes.set(m.name, { id: m.id, text: m.text, tone: m.tone === 'fail' ? 'fail' : 'ok', left: CARD_NOTE_S, held: false })
    patchCardNotes(m.name)
    if (!cardNoteTimer) cardNoteTimer = setInterval(cardNoteTick, 1000)
  }
  function cardNoteTick() {
    for (const [name, n] of cardNotes) {
      if (n.tone === 'fail' || n.held) continue
      n.left -= 1
      if (n.left <= 0) { cardNotes.delete(name); patchCardNotes(name); continue }
      const el = app.querySelector('.c-note[data-acc="' + CSS.escape(name) + '"]')
      if (el) paintRing(el, n.left)
    }
    if (!cardNotes.size || [...cardNotes.values()].every((n) => n.tone === 'fail')) { clearInterval(cardNoteTimer); cardNoteTimer = null }
  }
  function dropCardNote(name) {
    const fromKeys = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('u-x')
    cardNotes.delete(name)
    patchCardNotes(name)
    if (fromKeys) {
      const card = app.querySelector('[data-acc="' + CSS.escape(name) + '"].card')
      const next = card && (card.querySelector('.u-x') || card.querySelector('.card-foot button:not([disabled])'))
      if (next) next.focus({ preventScroll: true })
    }
  }
  function patchCardNotes(name) {
    const a = accountByName(name)
    const card = a && app.querySelector('[data-acc="' + CSS.escape(name) + '"].card')
    if (!card) return
    const old = card.querySelector(':scope > .u-notes')
    const next = usageNotes(a)
    if (old && next) old.replaceWith(next)
    else if (old) old.remove()
    else if (next) card.append(next)
  }
  function paintRing(el, left) {
    const n = el.querySelector('.ring-n')
    if (n) n.textContent = String(left)
    const arc = el.querySelector('.ring-arc')
    if (arc) arc.setAttribute('stroke-dashoffset', String(+(RING_LEN * (1 - left / CARD_NOTE_S)).toFixed(2)))
  }
  const RING_LEN = 2 * Math.PI * 6
  function cardNoteEl(a, n) {
    const fail = n.tone === 'fail'
    let ring = null
    if (!fail) {
      ring = h('span', { class: 'ring', 'aria-hidden': 'true' })
      const svg = svgEl('svg', 'ring-svg')
      svg.setAttribute('viewBox', '0 0 16 16')
      const track = svgEl('circle', 'ring-track')
      const arc = svgEl('circle', 'ring-arc')
      for (const c of [track, arc]) { c.setAttribute('cx', '8'); c.setAttribute('cy', '8'); c.setAttribute('r', '6') }
      arc.setAttribute('stroke-dasharray', RING_LEN.toFixed(2))
      svg.append(track, arc)
      ring.append(svg, h('span', { class: 'ring-n' }))
    }
    const el = h('div', { class: 'u-line c-note ' + (fail ? 'fail' : 'ok'), 'data-acc': a.name, role: fail ? 'alert' : 'status', title: n.text,
      onmouseenter: () => { n.held = true }, onmouseleave: () => { n.held = false }, onfocusin: () => { n.held = true }, onfocusout: () => { n.held = false } },
    fail ? icon('alert', 'sm') : ring, h('span', { class: 'u-text', text: n.text }),
    h('button', { class: 'u-x', 'data-fk': 'note-x:card:' + a.name, title: 'Close', 'aria-label': 'Close this note for ' + a.label,
      onclick: () => dropCardNote(a.name), onkeydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dropCardNote(a.name) } } },
    icon('x', 'sm')))
    if (ring) paintRing(el, n.left)
    return el
  }

  function thisChat() {
    const c = state && state.thisChat
    if (!c) return null
    if (c.kind === 'unsure') {
      return h('div', { class: 'this-chat unsure', role: 'status' }, icon('help', 'sm'),
        h('div', { class: 'tc-text' }, h('strong', { text: 'This chat: can’t tell which account it uses' }),
          h('span', { class: 'tc-sub', text: 'Two chats share this title. Rename one and this row knows.', title: c.title || null })))
    }
    const a = accountByName(c.name)
    if (!a) return null
    const bits = []
    const lim = (name, l) => { if (l) bits.push(isOut(l) ? name + ' out until ' + clockText(Date.parse(l.resetsAt)) : name + ' ' + l.percent + '%') }
    if (!a.needsLogin) { if (!a.noSession) lim('5h', a.session); lim('Weekly', a.weekly) }
    return h('div', { class: 'this-chat', role: 'status', style: { '--hue': hueOf(a) } }, avatar(a, 'avatar sm'),
      h('div', { class: 'tc-text' },
        h('span', { class: 'tc-line' }, h('span', { text: 'This chat: ' }), h('strong', { text: (c.via === 'folder' ? 'folder pinned to ' : 'pinned to ') + a.label })),
        bits.length ? h('span', { class: 'tc-nums', text: bits.join(' · ') }) : null))
  }

  function activeMark(cls) {
    return h('button', { class: cls + ' active-mark', disabled: true, title: 'This is the active account', 'aria-label': 'Active account' },
      icon('circle-check', 'sm'), h('span', { class: 'btn-text', text: 'Active' }))
  }
  function listRow(a) {
    const switching = busy.has('switch:' + a.name)
    const named = a.label + (a.active ? ' (active account)' : '')
    const org = orgText(a.org)
    const days = loginWords(mainEnd(a), pinField(a))
    const sw = a.active ? activeMark('btn sm l-switch')
      : a.needsLogin || a.pinningOnly
        ? h('button', { class: 'btn soft sm l-switch signin-btn', 'data-fk': 'signin:' + a.name, title: a.pinningOnly ? PINNING_ONLY_TIP : 'Sign in again', 'aria-label': 'Sign in again to ' + a.label,
        onclick: () => send('relogin', { name: a.name }) }, icon('signin', 'sm'), h('span', { class: 'btn-text', text: 'Sign in' }))
      : h('button', { class: 'btn primary sm l-switch', disabled: switching || hasNoAccess(a) || null, 'data-fk': 'switch:' + a.name, title: hasNoAccess(a) ? noAccessWhy(a) : 'Switch to ' + a.label,
        'aria-label': (switching ? 'Switching to ' : 'Switch to ') + a.label + (hasNoAccess(a) ? ': no access' : ''), onclick: () => requestSwitch(a) },
      icon(switching ? 'refresh' : 'swap', switching ? 'sm spin' : 'sm'), h('span', { class: 'btn-text', text: switching ? 'Switching…' : 'Switch' }))
    const more = h('button', { class: 'icon-btn', 'data-menu': 'actions:' + a.name, title: 'More actions', 'aria-label': 'More actions for ' + a.label,
      'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => { e.stopPropagation(); toggleMenu('actions', a.name, e.currentTarget, e) } }, icon('kebab'))
    const bars = meterSpecs(a, true).map((m) => meter(m[0], m[1], m[2], m[3], true, m[4]))
    const rd = readOf(a)
    const age = a.needsLogin ? null : h('span', { class: 'fresh l-age', 'data-acc': a.name, 'data-at': typeof a.fetchedAtMs === 'number' ? String(a.fetchedAtMs) : null }, h('span', { class: 'ft' }))
    if (age) paintFresh(age, typeof a.fetchedAtMs === 'number' ? a.fetchedAtMs : null)
    return sortable(h('article', { class: 'lrow' + (a.active ? ' live' : '') + (a.needsLogin ? ' ended' : '') + (pref('tint') ? ' tinted' : ''), style: { '--hue': hueOf(a) },
      'aria-label': named, 'data-acc': a.name },
    h('div', { class: 'l-id' }, avatar(a, 'avatar sm'),
      h('div', { class: 'l-name' },
        h('div', { class: 'name-row' }, planBadge(a.plan), h('span', { class: 'name', text: a.label, title: [a.email, org, days].filter(Boolean).join('\n') || null })),
        org || age ? h('span', { class: 'sub' }, org ? h('span', { class: 'l-org', text: org }) : null, org && age ? ' · ' : null, age) : null)),
    a.needsLogin ? h('div', { class: 'l-ended' }, icon('alert', 'sm'), h('span', { text: 'Login ended' }))
      : rd.noAccess !== null ? h('div', { class: 'l-ended l-noaccess', title: noAccessWhy(a) }, icon('alert', 'sm'), h('span', { text: 'No access since ' + clockText(rd.noAccess) }))
        : h('div', { class: 'l-bars' + (rd.faded ? ' faded' : ''), title: rd.failKind ? 'Couldn’t be read since ' + clockText(rd.failSince || now()) + '. ' + (READ_WHY[rd.failKind] || READ_WHY.other) : null }, bars),
    h('div', { class: 'l-act' }, sw, more)), a)
  }

  const canReorder = (a) => find.sort === 'order' && !a.active && ((state && state.accounts) || []).length > 2
  function sortable(el, a) {
    if (!canReorder(a)) return el
    el.classList.add('sortable')
    el.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
    return el
  }
  const saveOrder = (names) => send('setting', { key: 'accountOrder', value: names })
  function moveAccount(name, target, after) {
    const names = ((state && state.accounts) || []).map((a) => a.name)
    const from = names.indexOf(name)
    if (from < 0 || name === target) return false
    names.splice(from, 1)
    const at = names.indexOf(target)
    if (at < 0) return false
    names.splice(after ? at + 1 : at, 0, name)
    saveOrder(names)
    return names.indexOf(name) + 1
  }
  let liveRegion = null
  function say(text) {
    if (!liveRegion) { liveRegion = h('div', { class: 'sr', role: 'status', 'aria-live': 'polite' }); document.body.append(liveRegion) }
    liveRegion.textContent = ''
    setTimeout(() => { liveRegion.textContent = text }, 30)
  }
  function emptyArea(t) {
    if (!(t instanceof Element)) return false
    if (t.closest('button, a, input, select, textarea, label, summary, [role="switch"], .switch, .toggle, .menu, [data-menu]')) return false
    for (const n of t.childNodes) if (n.nodeType === 3 && n.nodeValue.trim()) return false
    return true
  }
  const reduceMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)
  let press = null
  let drag = null
  const DRAG_PX = 5
  function slotsOf(items) {
    return items.map((el) => { const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height } })
  }
  function slotAfter(slots, from, to) {
    const column = slots.every((p) => Math.abs(p.x - slots[0].x) < 2)
    const order = slots.map((_, i) => i)
    order.splice(to, 0, order.splice(from, 1)[0])
    const at = new Map()
    if (column) {
      let y = slots[0].y
      order.forEach((i, j) => {
        at.set(i, { x: slots[0].x, y })
        const next = slots[j + 1]
        y += slots[i].h + (next ? Math.max(0, next.y - (slots[j].y + slots[j].h)) : 0)
      })
    } else order.forEach((i, j) => at.set(i, { x: slots[j].x, y: slots[j].y }))
    return at
  }
  const SLIDE_MS = 350
  const SLIDE_PAGE = '[data-acc].card, [data-acc].lrow, .pin-row[data-sk]'
  const slideKey = (el) => el.dataset.sk || (el.classList.contains('lrow') ? 'row:' : 'card:') + el.dataset.acc
  function slideCapture(root, sel) {
    if (reduceMotion() || swapping || cvAnim || cvPending || document.documentElement.classList.contains('cv-anim')) return null
    const map = new Map()
    root.querySelectorAll(sel).forEach((el) => { if (!el.classList.contains('slide-ghost')) map.set(slideKey(el), { r: el.getBoundingClientRect(), el }) })
    return { map, w: root.clientWidth }
  }
  function slideRun(root, sel, before) {
    if (!before || !before.map.size || before.w !== root.clientWidth || reduceMotion()) return
    const keys = [...root.querySelectorAll(sel)].filter((el) => !el.classList.contains('slide-ghost')).map(slideKey)
    const was0 = [...before.map.keys()]
    if (keys.length === was0.length && keys.every((k, i) => k === was0[i])) return
    const moved = []
    const born = []
    const kept = new Set()
    let home = null
    root.querySelectorAll(sel).forEach((el) => {
      if (el.classList.contains('slide-ghost')) return
      home = home || el.parentElement
      const key = slideKey(el)
      const was = before.map.get(key)
      if (!was) { born.push(el); return }
      kept.add(key)
      const r = el.getBoundingClientRect()
      const dx = was.r.left - r.left
      const dy = was.r.top - r.top
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      tilt(el, dx, dy)
      const at = keys.indexOf(key)
      if (at < was0.indexOf(key)) el.classList.add(at === 0 ? 'slide-lead' : 'slide-up')
      moved.push(el)
    })
    const gone = []
    if (kept.size && home) {
      before.map.forEach(({ r, el }, key) => {
        if (kept.has(key) || el.isConnected) return
        const g = el.cloneNode(true)
        g.classList.add('slide-ghost')
        g.classList.remove('sliding', 'shifting', 'settling', 'dragging')
        g.removeAttribute('data-acc'); g.removeAttribute('data-sk'); g.removeAttribute('id')
        g.querySelectorAll('[id], [data-fk], [data-menu]').forEach((x) => { x.removeAttribute('id'); x.removeAttribute('data-fk'); x.removeAttribute('data-menu') })
        g.setAttribute('aria-hidden', 'true'); g.inert = true
        g.style.cssText = 'position:absolute;margin:0;pointer-events:none;width:' + r.width + 'px;height:' + r.height + 'px;left:0;top:0'
        home.append(g)
        const o = g.getBoundingClientRect()
        g.style.left = (r.left - o.left) + 'px'
        g.style.top = (r.top - o.top) + 'px'
        gone.push(g)
      })
    }
    if (!moved.length && !born.length && !gone.length) return
    born.forEach((el) => { el.style.opacity = '0' })
    document.body.getBoundingClientRect()
    requestAnimationFrame(() => {
      moved.concat(born).forEach((el) => { el.classList.add('sliding'); el.style.transform = ''; el.style.opacity = '' })
      gone.forEach((g) => { g.classList.add('sliding'); g.style.opacity = '0' })
      setTimeout(() => {
        moved.concat(born).forEach((el) => el.classList.remove('sliding', 'slide-lead', 'slide-up'))
        gone.forEach((g) => g.remove())
      }, SLIDE_MS + 50)
    })
  }
  const tilt = (el, x, y, extra) => { el.style.transform = x || y || extra ? 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)' + (extra || '') : '' }
  function dragUpdate() {
    const d = drag
    if (!d || !d.art.isConnected) return
    const px = d.x + scrollX
    const py = d.y + scrollY
    const own = d.slots[d.from]
    const area = d.art.parentElement.getBoundingClientRect()
    const grow = own.w * 0.01
    const left = own.x - scrollX
    const lo = area.left + grow - left
    const hi = area.right - grow - (left + own.w)
    const dx = lo > hi ? 0 : Math.min(Math.max(px - d.px0, lo), hi)
    tilt(d.art, dx, py - d.py0, ' scale(1.02)')
    let best = d.to
    let bestDist = Infinity
    d.slots.forEach((p, i) => {
      if (i < d.min) return
      const dist = Math.hypot(px - (p.x + p.w / 2), py - (p.y + p.h / 2))
      if (dist < bestDist) { best = i; bestDist = dist }
    })
    d.to = best
    const at = slotAfter(d.slots, d.from, d.to)
    d.items.forEach((el, i) => {
      if (el === d.art) return
      const p = at.get(i)
      const own = d.slots[i]
      tilt(el, p.x - own.x, p.y - own.y)
    })
  }
  function dragClean(items) {
    const done = () => items.forEach((el) => { el.classList.remove('shifting', 'dragging', 'settling'); el.style.transform = '' })
    if (reduceMotion()) return done()
    setTimeout(done, SLIDE_MS + 50)
  }
  function endDrag(drop) {
    if (!drag) return
    const d = drag
    drag = null
    clearInterval(d.timer)
    document.body.classList.remove('dragging-acc')
    if (!d.art.isConnected) return
    d.art.classList.remove('dragging')
    d.art.classList.add('settling')
    if (drop && d.to !== d.from) {
      const at = slotAfter(d.slots, d.from, d.to).get(d.from)
      tilt(d.art, at.x - d.slots[d.from].x, at.y - d.slots[d.from].y)
      moveAccount(d.art.dataset.acc, d.items[d.to].dataset.acc, d.to > d.from)
    } else d.items.forEach((el) => { el.style.transform = '' })
    dragClean(d.items)
  }
  app.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch') return
    const art = e.target.closest && e.target.closest('.sortable[data-acc]')
    if (!art || !emptyArea(e.target)) return
    e.preventDefault()
    press = { art, x: e.clientX, y: e.clientY }
  })
  document.addEventListener('pointermove', (e) => {
    if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG_PX) {
      const art = press.art
      const items = [...art.parentElement.children].filter((el) => el.dataset && el.dataset.acc)
      const slots = slotsOf(items)
      const from = items.indexOf(art)
      const first = accountByName(items[0].dataset.acc)
      drag = { art, items, slots, from, to: from, min: first && first.active ? 1 : 0, x: e.clientX, y: e.clientY,
        px0: press.x + scrollX, py0: press.y + scrollY, timer: setInterval(() => {
          const vh = document.documentElement.clientHeight
          if (drag.y < 40) window.scrollBy(0, -12)
          else if (drag.y > vh - 40) window.scrollBy(0, 12)
          else return
          dragUpdate()
        }, 30) }
      items.forEach((el) => el.classList.add(el === art ? 'dragging' : 'shifting'))
      document.body.classList.add('dragging-acc')
      closeMenu(false)
    }
    if (!drag) return
    drag.x = e.clientX
    drag.y = e.clientY
    dragUpdate()
  })
  document.addEventListener('pointerup', () => { press = null; endDrag(true) })
  document.addEventListener('pointercancel', () => { press = null; endDrag(false) })
  document.addEventListener('keydown', (e) => { if (drag && e.key === 'Escape') { e.preventDefault(); press = null; endDrag(false) } })
  app.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    const art = e.target.closest && e.target.closest('.sortable[data-acc]')
    if (!art) return
    e.preventDefault()
    const drawn = layoutOf().drawn
    const at = drawn.findIndex((a) => a.name === art.dataset.acc)
    const next = drawn[at + (e.key === 'ArrowUp' ? -1 : 1)]
    if (at < 0 || !next || next.active) return
    const label = (accountByName(art.dataset.acc) || {}).label || art.dataset.acc
    const pos = moveAccount(art.dataset.acc, next.name, e.key === 'ArrowDown')
    if (pos) say(label + ' moved to place ' + pos + ' of ' + ((state && state.accounts) || []).length)
  })

  function reorderDialog() {
    const accounts = (state && state.accounts) || []
    const active = accounts.find((a) => a.active)
    let order = accounts.filter((a) => !a.active).map((a) => a.name)
    let dragging = null
    const tid = uid()
    const list = h('div', { class: 'order-list plain' })
    const move = (from, to) => { order.splice(to, 0, order.splice(from, 1)[0]); draw() }
    const draw = () => {
      const row = (a, i) => {
        const fixed = i === null
        const r = h('div', { class: 'order-row' + (fixed ? ' off' : '') + (pref('tint') ? ' tinted' : ''), style: { '--hue': hueOf(a) }, 'data-sk': 'ro:' + a.name, draggable: fixed ? null : 'true' },
          h('span', { class: 'grip', title: fixed ? null : 'Drag to reorder' }, fixed ? null : icon('grip', 'sm')),
          h('span', { class: 'rank', text: fixed ? '' : String(i + 1) }),
          avatar(a, 'avatar sm'),
          h('div', { class: 'grow' }, h('span', { class: 'nm', text: a.label }), fixed ? h('span', { class: 'who', text: 'in use now, always shown first' }) : null),
          fixed ? null : h('button', { class: 'icon-btn order-move', title: 'Earlier', 'aria-label': 'Move ' + a.label + ' earlier', disabled: i === 0 || null,
            'data-fk': 'ro:up:' + a.name, onclick: () => move(i, i - 1) }, icon('up', 'sm')),
          fixed ? null : h('button', { class: 'icon-btn order-move', title: 'Later', 'aria-label': 'Move ' + a.label + ' later', disabled: i === order.length - 1 || null,
            'data-fk': 'ro:down:' + a.name, onclick: () => move(i, i + 1) }, icon('down', 'sm')))
        if (!fixed) {
          r.addEventListener('dragstart', (e) => { dragging = a.name; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move' })
          r.addEventListener('dragend', () => { dragging = null; draw() })
          r.addEventListener('dragover', (e) => {
            if (!dragging || dragging === a.name) return
            e.preventDefault()
            move(order.indexOf(dragging), order.indexOf(a.name))
          })
        }
        return r
      }
      const had = list.contains(document.activeElement) ? keyOf(document.activeElement) : null
      const before = slideCapture(list, '.order-row')
      list.replaceChildren(...(active ? [row(active, null)] : []), ...order.map((n, i) => row(accounts.find((a) => a.name === n), i)))
      slideRun(list, '.order-row', before)
      if (had) {
        const twin = had.replace(/^(\w+):(up|down):/, (m, p, d) => p + ':' + (d === 'up' ? 'down' : 'up') + ':')
        const again = [had, twin].map((k) => list.querySelector('[data-fk="' + CSS.escape(k) + '"]')).find((x) => x && !x.disabled)
        if (again) again.focus({ preventScroll: true })
      }
    }
    draw()
    showDialog(h('div', { class: 'dialog wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      h('div', null, h('h3', { id: tid, text: 'Reorder accounts' }),
        h('p', { text: 'Drag the accounts into the order you want. Your order is how the list and the cards are sorted when the sort is Your order.' })),
      list,
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: closeEdit }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => {
          const names = order.slice()
          if (active) names.splice(Math.min(accounts.indexOf(active), names.length), 0, active.name)
          find.sort = 'order'
          saveOrder(names)
          closeEdit()
        } }, 'Save'))))
  }

  function results() {
    const lay = layoutOf()
    lastDrawn = lay.drawn.map((a) => a.name).join('|')
    const asList = pref('listView') === true
    const box = h('div', { class: 'results' })
    if (!lay.list.length) {
      box.append(h('div', { class: 'empty' }, h('strong', { text: 'No accounts match' }),
        h('span', { text: 'Try other words, or show everything again.' }),
        h('button', { class: 'btn soft sm', 'data-fk': 'find:clear', onclick: () => { find.q = ''; find.filter = 'all'; renderSafely() } }, 'Show all accounts')))
      return box
    }
    const body = (items) => (asList ? items.map(listRow) : h('div', { class: 'grid' }, items.map(card)))
    const shell = (kids) => (asList ? h('div', { class: 'list' }, kids) : h('div', { class: 'cards' }, kids))
    if (!lay.groups) { box.append(shell(body(lay.list))); return box }
    const auto = !!find.q.trim()
    box.append(shell(lay.groups.map((g) => {
      const open = auto || !collapsed.has(g.name)
      const id = uid()
      return h('section', { class: 'group', 'data-open': String(open) },
        h('button', { class: 'group-head', 'aria-expanded': String(open), 'aria-controls': id, 'data-fk': 'group:' + g.name,
          onclick: () => { if (collapsed.has(g.name)) collapsed.delete(g.name); else collapsed.add(g.name); renderSafely() } },
        icon('down', 'sm chev'), h('span', { class: 'g-name', text: g.name }), h('span', { class: 'g-count', text: String(g.items.length) })),
        open ? h('div', { id, class: 'g-body' }, body(g.items)) : null)
    })))
    return box
  }
  function drawResults() {
    const old = app.querySelector('.results')
    if (!old) { renderSafely(); return }
    const before = slideCapture(app, SLIDE_PAGE)
    old.replaceWith(results())
    fitWhensNow()
    settleDraw()
    slideRun(app, SLIDE_PAGE, before)
  }
  function settleDraw() {
    void app.offsetWidth
    app.querySelectorAll('.track > i').forEach((f) => {
      f.style.width = f.dataset.target
      barWidth.set(f.dataset.key, f.dataset.target)
    })
    app.querySelectorAll('svg.vstroke').forEach(drawStroke)
    if (strokeSizes) { strokeSizes.disconnect(); app.querySelectorAll('svg.vstroke').forEach((el) => strokeSizes.observe(el)) }
    fitBadges()
  }

  function card(a) {
    const s = state
    const switching = busy.has('switch:' + a.name)
    const running = !!(a.session && !a.session.resetSince && a.session.resetsAt && Date.parse(a.session.resetsAt) > now())
    const startBtn = s.features && s.features.startSession && !a.active && !a.needsLogin && !a.pinningOnly && !a.noSession
      ? h('button', { class: 'icon-btn start' + (kaOf(a).on ? ' keep' : ''), disabled: running || a.starting || null, 'data-fk': 'start:' + a.name,
        title: (a.starting ? 'Starting a 5-hour session…'
          : running ? 'Session running · resets in ' + (until(Date.parse(a.session.resetsAt)) || 'a moment') : 'Start a 5-hour session') +
          (kaOf(a).on ? (kaOf(a).paused ? ' · Keep alive is paused' : ' · Keep alive is on') : ''),
        'aria-label': (running ? '5-hour session running for ' : 'Start a 5-hour session for ') + a.label,
        onclick: () => send('startSession', { name: a.name }) },
      icon(a.starting ? 'refresh' : 'play', a.starting ? 'sm spin' : 'sm'))
      : null
    const count = pinCount(a.name)
    const pinBtn = h('button', { class: 'pin-btn', 'data-fk': 'pins:' + a.name, 'aria-haspopup': 'dialog',
      title: count ? count + ' pinned to ' + a.label : 'Pin chats and folders to ' + a.label,
      'aria-label': 'Pinning for ' + a.label + (count ? ', ' + count + ' pinned' : ''),
      onclick: () => openPinPanel(a.name) },
    icon('pin', 'sm'), count ? h('span', { class: 'pin-count', 'aria-hidden': 'true', text: count > 99 ? '99+' : String(count) }) : null)
    const moreBtn = h('button', { class: 'icon-btn', 'data-menu': 'actions:' + a.name, title: 'More actions',
      'aria-label': 'More actions for ' + a.label, 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: (e) => { e.stopPropagation(); toggleMenu('actions', a.name, e.currentTarget, e) } }, icon('kebab'))

    let ctxGrid = null
    if (s.features && s.features.context && pref('context')) {
      const cols = 30
      const rows = 3
      const pct = a.context ? a.context.pct : 0
      const filled = Math.round((cols * rows * pct) / 100)
      const hot = pct >= 95 ? ' bad' : pct >= 80 ? ' warn' : ''
      const shuffle = !!(a.context && a.context.compacting)
      ctxGrid = h('div', { class: 'ctx' + hot + (shuffle ? ' shuffle' : ''), 'aria-hidden': 'true',
        title: shuffle ? 'Compacting…' : a.context ? 'Context ' + pct + '%' : 'No recent chat on this account' })
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const order = (rows - 1 - r) * cols + c
          const cell = h('i', { class: order < filled ? 'on s' + ctxShade(order, filled) : null })
          if (shuffle) cell.style.setProperty('animation-delay', (-(Math.abs(Math.sin(order * 78.233) * 43758.5453) % 1) * 1.6).toFixed(2) + 's')
          ctxGrid.append(cell)
        }
      }
    }
    const justLive = a.active && rendered && lastLive !== null && lastLive !== a.name
    const days = loginWords(mainEnd(a), pinField(a))
    const who = [a.email, orgText(a.org)].filter(Boolean).join(' · ')
    const named = a.label + (a.active ? ' (active account)' : '')
    return sortable(h('article', { class: 'card' + (a.active ? ' live' : '') + (justLive ? ' just-live' : '') + (pref('tint') ? ' tinted' : ''),
      style: { '--hue': hueOf(a) }, 'aria-label': named + (days ? '. ' + days : ''), 'data-named': named,
      'data-acc': a.name, 'data-main': typeof mainEnd(a) === 'number' ? String(mainEnd(a)) : null, 'data-pin': pinField(a) === null ? null : String(pinField(a)) },
      pref('validity') === false ? null : validityStroke(a),
      h('div', { class: 'card-head', title: days || null }, avatar(a, 'avatar'),
        h('div', { class: 'ident' },
          h('div', { class: 'name-row' }, h('div', { class: 'name', text: a.label, 'data-who': who || null, title: [who, days].filter(Boolean).join('\n') || null }),
            planBadge(a.plan)),
          h('div', { class: 'sub', text: who || a.name, title: a.pinningOnly ? PINNING_ONLY_TIP : null })),
        h('div', { class: 'head-actions' }, labelBtn(a), startBtn, pinBtn, moreBtn)),
      ctxGrid,
      a.needsLogin
        ? h('div', { class: 'strip-room' + (extraShown(a) ? ' with-extra' : ''), 'aria-hidden': 'true' })
        : null,
      a.needsLogin ? null : h('div', { class: 'meters' + (readOf(a).faded ? ' faded' : '') }, meterSpecs(a).map((m) => meter(m[0], m[1], m[2], m[3], false, m[4]))),
      h('div', { class: 'card-foot' },
        pref('cardToggles') ? toggle('Remote Control', 'Remote', !a.remoteOff, 'Remote Control for ' + a.label,
          (on) => send('remote', { name: a.name, on })) : null,
        pref('cardToggles') && s.features && s.features.artifacts
          ? toggle('Artifacts', null, !a.artifactsOff, 'Artifacts and publishing to claude.ai for ' + a.label,
            (on) => send('artifacts', { name: a.name, on }))
          : null,
        a.needsLogin ? null : a.active ? activeMark('btn switch-btn')
          : a.pinningOnly
            ? h('button', { class: 'btn soft switch-btn signin-btn', 'data-fk': 'signin:' + a.name, title: PINNING_ONLY_TIP,
              'aria-label': 'Sign in again to ' + a.label, onclick: () => send('relogin', { name: a.name }) },
            icon('signin', 'sm'), h('span', { class: 'btn-text', text: 'Sign in' }))
          : h('button', { class: 'btn primary switch-btn', disabled: switching || hasNoAccess(a) || null, 'data-fk': 'switch:' + a.name,
            title: hasNoAccess(a) ? noAccessWhy(a) : 'Switch to ' + a.label, 'aria-label': (switching ? 'Switching to ' : 'Switch to ') + a.label + (hasNoAccess(a) ? ': no access' : ''),
            onclick: () => requestSwitch(a) },
          icon(switching ? 'refresh' : 'swap', switching ? 'sm spin' : 'sm'),
          h('span', { class: 'btn-text', text: switching ? 'Switching…' : 'Switch' }))),
      usageNotes(a)), a)
  }

  function banners() {
    const s = state
    const out = []
    const u = s.update
    if (u && typeof u.version === 'string' && u.restart) {
      out.push(h('div', { class: 'muted upd-restart', text: 'Restart extensions to finish updating to ' + u.version + '. Do it when no chat is working; nothing happens until you choose.' }))
    } else if (u && typeof u.version === 'string') {
      out.push(noticeEl({ cls: 'banner update', icon: 'info',
        body: [h('strong', { text: 'Switcher ' + u.version + ' is available. You have ' + u.current + '.' }),
          u.notes ? h('div', { class: 'muted upd-notes', text: String(u.notes), title: String(u.notes) }) : null],
        buttons: [
          { label: 'Update', fk: 'banner:update', onclick: () => send('updateChoice', { choice: 'update' }) },
          { label: 'What’s new', fk: 'banner:notes', onclick: () => send('updateChoice', { choice: 'notes' }) },
          { label: 'Later', fk: 'banner:later', onclick: () => send('updateChoice', { choice: 'later' }) }] }))
    }
    const w = s.whatsNew
    if (w && typeof w.version === 'string' && !s.welcome) {
      const items = Array.isArray(w.items) ? w.items.filter((t) => typeof t === 'string') : []
      out.push(noticeEl({ cls: 'banner upd-done', icon: 'sparkle',
        body: [h('strong', { text: 'Updated to ' + w.version }),
          items.length ? h('ul', { class: 'muted wn-list' }, items.map((t) => h('li', { text: t, title: t }))) : null],
        buttons: [{ label: 'See all changes', kind: 'ghost', fk: 'banner:changes', onclick: () => send('whatsNewChoice', { choice: 'all' }) }],
        onClose: () => send('whatsNewChoice', { choice: 'close' }), closeFk: 'banner:wnclose' }))
    }
    if (s.registryError) {
      out.push(noticeEl({ tone: 'warn', cls: 'banner', icon: 'alert',
        body: [h('strong', { text: 'The settings file has an error' }), h('div', { class: 'muted', text: s.registryError })],
        buttons: [{ label: 'Open it', fk: 'banner:config', onclick: () => send('openConfig') }] }))
    }
    if (s.duplicates && s.duplicates.length) {
      const g = s.duplicates[0]
      out.push(noticeEl({ tone: 'warn', cls: 'banner', icon: 'alert',
        body: [h('strong', { text: g.join(' and ') + ' are the same account' }),
          h('div', { class: 'muted', text: 'Each holds its own login, and only one stays current. Keep one, and use ⋯ → Forget account on the others.' })] }))
    }
    if (s.live && !s.live.saved && s.live.email) {
      out.push(noticeEl({ tone: 'warn', cls: 'banner', icon: 'alert',
        body: [h('strong', { text: 'Your current login isn’t saved yet' }),
          h('div', { class: 'muted', text: s.live.email + ' · Save it so you can come back to it any time.' })],
        buttons: [{ label: 'Save it', fk: 'banner:save', onclick: () => send('saveCurrent') }] }))
    }
    if (s.pinsPaused) {
      out.push(noticeEl({ tone: 'warn', cls: 'banner', icon: 'pin',
        body: [h('strong', { text: s.pinsPaused.title }), h('div', { class: 'muted', text: s.pinsPaused.text })] }))
    }
    if (s.window && s.window.pinnedTo) {
      out.push(noticeEl({ cls: 'banner', icon: 'pin',
        body: h('strong', null, h('span', { class: 'nw-hide', text: 'This folder is pinned to ' }), h('span', { class: 'nw-only', text: 'Pinned to ' }), s.window.pinnedLabel),
        buttons: [{ label: 'Change', kind: 'ghost', fk: 'banner:change', onclick: () => send('pin') }] }))
    }
    return out
  }

  function checklistItems() {
    const s = state
    const accounts = s.accounts || []
    const mine = accounts.find((a) => a.active) || accounts[0] || null
    return [
      { key: 'saved', done: !(s.live && s.live.email && !s.live.saved), text: 'Save the account you’re using',
        act: 'Save it', run: () => send('saveCurrent') },
      { key: 'another', done: accounts.some((a) => !a.active), text: 'Add another account',
        act: 'Add account', run: () => send('add') },
    ]
  }
  function checklistList(withButtons) {
    return h('ol', { class: 'gs-list' }, checklistItems().map((it, i) => h('li', { class: 'gs-item' + (it.done ? ' done' : '') },
      h('span', { class: 'gs-tick', 'aria-hidden': 'true' }, it.done ? icon('check', 'sm') : String(i + 1)),
      h('span', { class: 'gs-text' }, h('span', { text: it.text }), it.optional ? h('span', { class: 'gs-opt', text: '(optional)' }) : null,
        h('span', { class: 'sr', text: it.done ? ', done' : '' })),
      withButtons && !it.done
        ? h('button', { class: 'btn soft sm', 'data-fk': 'gs:' + it.key, disabled: it.disabled || null, onclick: it.run }, it.act)
        : null)))
  }
  function checklistCard() {
    if (!state.checklist) return null
    const all = checklistItems().every((i) => i.done)
    return h('section', { class: 'getting-started', 'aria-label': 'Getting started' },
      h('div', { class: 'gs-head' }, h('h2', { text: all ? 'You’re all set' : 'Getting started' }),
        h('button', { class: 'icon-btn', title: 'Hide', 'aria-label': 'Hide the getting started list', 'data-fk': 'gs:hide',
          onclick: () => send('checklistDone') }, icon('x', 'sm'))),
      checklistList(true))
  }

  const AC_MODES = [
    ['ask', 'Ask me what to do', 'Choose an action from the VS Code notification'],
    ['wait', 'Auto-continue on the same account', 'Wait for the limit to reset and continue'],
    ['switch', 'Auto-continue on a different account', 'Switch to another account and continue'],
    ['off', 'Do nothing', 'Leave the chat stopped'],
  ]
  const AC_PICKS = [
    ['room', 'The account with the most limit', 'Recommended'],
    ['order', 'The first account in my order', 'Uses accounts you chose'],
  ]
  const AC_EARLY_MODES = [
    ['switch', 'Switch to a different account', 'Work carries on, on another account'],
    ['ask', 'Ask me what to do', 'Choose an action from the VS Code notification'],
  ]
  const AC_PINNED = [
    ['move', 'Move to another account', 'One with room'],
    ['ask', 'Ask me what to do', 'Choose an action from the VS Code notification'],
    ['wait', 'Wait for its own account', 'It stays on the account it is pinned to'],
    ['off', 'Do nothing', 'Leave the chat stopped'],
  ]
  const AC_PINNED_EARLY = AC_PINNED.filter(([v]) => v === 'move' || v === 'ask')
  const AC_PINNED_PICKS = [
    ['room', 'The account with the most limit', 'Recommended'],
    ['order', 'The first account in my order', 'Uses accounts you chose'],
    ['least', 'The account with the least limit left', 'Uses up what is left on nearly spent accounts first'],
  ]
  const PINNED_PICK_WORDS = { room: 'most limit', order: 'in my order', least: 'least limit left' }
  const EARLY_MIN = 50
  const EARLY_MAX = 90
  const WEEKLY_MIN = 90
  const WEEKLY_MAX = 100
  const acWeekly = (ac) => (typeof ac.weekly === 'number' ? ac.weekly : 95)
  const acPinnedEarly = (ac) => (ac.pinned === 'wait' || ac.pinned === 'off' || typeof ac.pinnedEarly !== 'number' ? null : ac.pinnedEarly)
  const acPinnedWeekly = (ac) => (typeof ac.pinnedWeekly === 'number' ? ac.pinnedWeekly : acWeekly(ac))
  const weeklyWords = (w) => (w >= WEEKLY_MAX ? 'only when the week runs out' : 'at ' + w + '%')
  const lower = (t) => t.charAt(0).toLowerCase() + t.slice(1)
  const acLabel = (list, v) => lower((list.find((x) => x[0] === v) || list[0])[1])
  const pinRoomMax = () => (state && state.shares && typeof state.shares.pinnedMax === 'number' ? state.shares.pinnedMax : 98)
  function sharesOf() {
    const ac = state && state.autoContinue
    const s = state && state.shares && typeof state.shares === 'object' ? state.shares : null
    if (!ac && !s) return null
    const num = (v) => (typeof v === 'number' ? v : null)
    const early = s ? num(s.early) : num(ac.early)
    const pinnedEarly = s ? num(s.pinnedEarly) : acPinnedEarly(ac)
    return { mode: (s && s.mode) || (ac && ac.mode) || null, early, weekly: s && typeof s.weekly === 'number' ? s.weekly : acWeekly(ac || {}),
      pinnedEarly, pinnedWeekly: s && typeof s.pinnedWeekly === 'number' ? s.pinnedWeekly : ac ? acPinnedWeekly(ac) : 95 }
  }
  const acModels = () => (typeof modelWords === 'function' ? modelWords() : 'Fable')
  const weekShareWords = (w) => 'weekly and ' + acModels() + (w >= WEEKLY_MAX ? ' only when used up' : ' at ' + w + '%')

  function choiceMenu(label, list, current, pick) {
    return h('div', { class: 'menu choices-menu', role: 'menu', 'aria-label': label, tabindex: '-1' },
      list.map(([v, title, sub]) => h('button', { role: 'menuitemradio', 'aria-checked': String(v === current), tabindex: '-1',
        onclick: () => { closeMenu(false); pick(v) } },
      h('span', { class: 'mi-check' }, v === current ? icon('check', 'sm') : null),
      h('span', { class: 'mi-text' }, h('span', { text: title }), h('span', { class: 'mi-sub', text: sub })))))
  }

  function modeMenu() {
    const ac = state.autoContinue
    return choiceMenu('What to do', ac.early ? AC_EARLY_MODES : AC_MODES, ac.mode, (v) => {
      if (v === 'switch' && ac.mode !== 'switch') switchDialog()
      else if (v !== ac.mode) send('autoContinue', { mode: v })
    })
  }

  function pinnedMenu() {
    const ac = state.autoContinue
    return choiceMenu('What a pinned chat does', acPinnedEarly(ac) ? AC_PINNED_EARLY : AC_PINNED, ac.pinned || 'move', (v) => { if (v !== ac.pinned || !ac.pinnedSet) send('autoContinue', { pinned: v }) })
  }

  function pinnedPickMenu() {
    const ac = state.autoContinue
    return choiceMenu('Which account for pinned chats', AC_PINNED_PICKS, ac.pinnedPick || ac.pick, (v) => {
      if (v === 'order') orderDialog(null, false, true)
      else if (v !== ac.pinnedPick || !ac.pinnedPickSet) send('autoContinue', { pinnedPick: v })
    })
  }

  function whenMenu(pinned) {
    const ac = state.autoContinue
    const early = pinned ? acPinnedEarly(ac) : ac.early
    const weekly = pinned ? acPinnedWeekly(ac) : acWeekly(ac)
    const earlySet = pinned ? !!ac.pinnedEarlySet : true
    const weeklySet = pinned ? !!ac.pinnedWeeklySet : !!ac.weeklySet
    const earlyKey = pinned ? 'pinnedEarly' : 'early'
    const weeklyKey = pinned ? 'pinnedWeekly' : 'weekly'
    let v = early || 80
    let w = weekly
    const value = h('span', { class: 'ws-val', text: v + '%' })
    const slider = h('input', { type: 'range', class: 'ws-range', min: String(EARLY_MIN), max: String(EARLY_MAX), step: '1',
      value: String(v), 'aria-label': 'Share of the 5-hour limit to switch at' })
    slider.addEventListener('input', () => { v = Number(slider.value); value.textContent = v + '%' })
    slider.addEventListener('change', () => { if (early && (v !== early || !earlySet)) send('autoContinue', { [earlyKey]: v }) })
    const note = (x) => 'The 5-hour limit switches at this share, the weekly limit ' + weeklyWords(x) + ', and ' + acModels() + '’s own weekly limit too.'
    const wValue = h('span', { class: 'ws-val', text: weeklyWords(w) })
    const wNote = h('div', { class: 'mi-sub ws-note', text: note(w) })
    const wSlider = h('input', { type: 'range', class: 'ws-range ws-week', min: String(WEEKLY_MIN), max: String(WEEKLY_MAX), step: '1',
      value: String(w), 'aria-label': 'Share of the weekly limit to switch at', 'aria-valuetext': weeklyWords(w) })
    wSlider.addEventListener('input', () => {
      w = Number(wSlider.value)
      wValue.textContent = weeklyWords(w)
      wNote.textContent = note(w)
      wSlider.setAttribute('aria-valuetext', weeklyWords(w))
    })
    wSlider.addEventListener('change', () => { if (w !== weekly || !weeklySet) send('autoContinue', { [weeklyKey]: w }) })
    const item = (on, title, sub, pick) => h('button', { role: 'menuitemradio', 'aria-checked': String(on), tabindex: '-1',
      onclick: () => { closeMenu(false); pick() } },
    h('span', { class: 'mi-check' }, on ? icon('check', 'sm') : null),
    h('span', { class: 'mi-text' }, h('span', { text: title }), h('span', { class: 'mi-sub', text: sub })))
    return h('div', { class: 'menu choices-menu when-menu', role: 'menu', 'aria-label': pinned ? 'When, for pinned chats' : 'When', tabindex: '-1' },
      item(!early, 'Hits its limit', 'Act once the limit has stopped the chat', () => { if (early || !earlySet) send('autoContinue', { [earlyKey]: null }) }),
      item(!!early, 'Reaches a share of its limit', 'Switch early, so work doesn’t stop',
        () => { if (!pinned) chooseEarly(v); else choosePinnedEarly(v, early, earlySet) }),
      h('div', { class: 'ws-row' }, h('span', { class: 'ws-end', text: EARLY_MIN + '%' }), slider,
        h('span', { class: 'ws-end', text: EARLY_MAX + '%' }), value),
      h('div', { class: 'ws-head' }, h('span', { text: 'Weekly limit' }), wValue),
      h('div', { class: 'ws-row' }, h('span', { class: 'ws-end', text: WEEKLY_MIN + '%' }), wSlider,
        h('span', { class: 'ws-end', text: WEEKLY_MAX + '%' })),
      wNote)
  }

  function chooseEarly(v) {
    const ac = state.autoContinue
    if (ac.mode === 'switch' || ac.mode === 'ask') send('autoContinue', { early: v })
    else switchDialog({ early: v })
  }

  function choosePinnedEarly(v, early, earlySet) {
    const ac = state.autoContinue
    if (ac.pinned === 'wait' || ac.pinned === 'off') send('autoContinue', { pinnedEarly: v, pinned: 'move' })
    else if (v !== early || !earlySet) send('autoContinue', { pinnedEarly: v })
  }

  function pickMenu() {
    const ac = state.autoContinue
    return choiceMenu('Which account', AC_PICKS, ac.pick, (v) => {
      if (v === 'order') orderDialog({ mode: 'switch' })
      else if (v !== ac.pick) send('autoContinue', { pick: 'room' })
    })
  }

  function switchDialog(extra) {
    let pick = state.autoContinue.pick
    const tid = uid()
    const list = h('div', { class: 'rc-list', role: 'radiogroup', 'aria-label': 'Switch to which account?' })
    const next = h('button', { class: 'btn primary' })
    const draw = () => {
      const card = (v, title, text) => h('button', { class: 'radio-card' + (pick === v ? ' on' : ''), role: 'radio',
        'aria-checked': String(pick === v), onclick: () => { pick = v; draw() } },
      h('span', { class: 'dot' }), h('span', { class: 'rc-text' }, h('strong', { text: title }), h('span', { text: text })))
      list.replaceChildren(
        card('room', 'The account with the most limit', 'Whichever of your accounts has used the least. Recommended.'),
        card('order', 'In my order', 'You choose the order and the accounts Claude uses'))
      next.textContent = pick === 'order' ? 'Next: Set the Order' : 'Done'
    }
    next.addEventListener('click', () => {
      if (pick === 'order') orderDialog(Object.assign({ mode: 'switch' }, extra || {}), true)
      else { send('autoContinue', Object.assign({ mode: 'switch', pick: 'room' }, extra || {})); closeEdit() }
    })
    draw()
    showDialog(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      h('div', null, h('h3', { id: tid, text: 'Switch to which account?' }),
        h('p', { text: 'When a chat hits its limit, Switcher for Claude Code moves to another account and continues the chat there.' })),
      list,
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: closeEdit }, 'Cancel'), next)))
    const on = list.querySelector('[aria-checked="true"]')
    if (on) on.focus()
  }

  function orderDialog(extra, replace, pinned) {
    const accounts = state.accounts || []
    const ac = state.autoContinue
    const ready = new Set(ac.pinnedReady || [])
    const canPin = (n) => ready.has(n) && accounts.some((a) => a.name === n)
    const off = new Set(pinned ? (ac.pinnedOff || []).filter(canPin) : [])
    let order = pinned ? (ac.pinnedOrder || []).filter((n) => canPin(n) && !off.has(n)) : (ac.order || []).filter((n) => accounts.some((a) => a.name === n))
    if (pinned) order = order.concat(accounts.filter((a) => canPin(a.name) && !order.includes(a.name) && !off.has(a.name)).map((a) => a.name))
    else if (!order.length) order = accounts.filter((a) => !a.needsLogin && !a.pinningOnly).map((a) => a.name)
    let dragging = null
    const tid = uid()
    const list = h('div', { class: 'order-list' })
    const move = (from, to) => { order.splice(to, 0, order.splice(from, 1)[0]); draw() }
    const draw = () => {
      const row = (a, i) => {
        const on = i !== null
        const why = (pinned ? [on ? null : off.has(a.name) ? 'switched off' : 'needs signing in']
          : [a.active ? 'in use now' : null, a.needsLogin || a.pinningOnly ? 'needs signing in' : null, on ? null : 'never switched to']).filter(Boolean)
        const r = h('div', { class: 'order-row' + (on ? '' : ' off') + (pref('tint') ? ' tinted' : ''), style: { '--hue': hueOf(a) }, 'data-sk': 'ro:' + a.name, draggable: on ? 'true' : null },
          h('span', { class: 'grip', title: on ? 'Drag to reorder' : null }, on ? icon('grip', 'sm') : null),
          h('span', { class: 'rank', text: on ? String(i + 1) : '' }),
          avatar(a, 'avatar sm'),
          h('div', { class: 'grow' }, h('span', { class: 'nm', text: a.label }), why.length ? h('span', { class: 'who', text: why.join(' · ') }) : null),
          on ? h('button', { class: 'icon-btn order-move', title: 'Earlier', 'aria-label': 'Move ' + a.label + ' earlier', disabled: i === 0 || null,
            'data-fk': 'oo:up:' + a.name, onclick: () => move(i, i - 1) }, icon('up', 'sm')) : null,
          on ? h('button', { class: 'icon-btn order-move', title: 'Later', 'aria-label': 'Move ' + a.label + ' later', disabled: i === order.length - 1 || null,
            'data-fk': 'oo:down:' + a.name, onclick: () => move(i, i + 1) }, icon('down', 'sm')) : null,
          pinned && !on && !off.has(a.name) ? null : h('button', { class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': (on ? 'Leave out ' : 'Include ') + a.label, 'data-fk': 'oo:on:' + a.name,
            onclick: () => {
              if (on) { order = order.filter((n) => n !== a.name); if (pinned) off.add(a.name) } else { order = order.concat([a.name]); off.delete(a.name) }
              draw()
            } }))
        if (on) {
          r.addEventListener('dragstart', (e) => { dragging = a.name; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move' })
          r.addEventListener('dragend', () => { dragging = null; draw() })
          r.addEventListener('dragover', (e) => {
            if (!dragging || dragging === a.name) return
            e.preventDefault()
            move(order.indexOf(dragging), order.indexOf(a.name))
          })
        }
        return r
      }
      const had = list.contains(document.activeElement) ? keyOf(document.activeElement) : null
      const before = slideCapture(list, '.order-row')
      list.replaceChildren(...order.map((n, i) => row(accounts.find((a) => a.name === n), i)),
        ...accounts.filter((a) => !order.includes(a.name)).map((a) => row(a, null)))
      slideRun(list, '.order-row', before)
      if (had) {
        const twin = had.replace(/^(\w+):(up|down):/, (m, p, d) => p + ':' + (d === 'up' ? 'down' : 'up') + ':')
        const again = [had, twin].map((k) => list.querySelector('[data-fk="' + CSS.escape(k) + '"]')).find((x) => x && !x.disabled)
        if (again) again.focus({ preventScroll: true })
      }
    }
    draw()
    showDialog(h('div', { class: 'dialog wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      pinned ? h('div', null, h('h3', { id: tid, text: 'Order for pinned chats' }),
        h('p', { text: 'Pinned chats move only to accounts switched on, in this order. A pinned chat at its limit goes to the first one that isn\'t used up, ' +
          'and stays pinned there. New ones are added at the end, switched on.' }))
        : h('div', null, h('h3', { id: tid, text: 'Switch order' }),
          h('p', { text: 'It moves to the first account here that has room, so it comes back to an earlier one once that has reset. ' +
            'Accounts switched off are never used. If none has room, it waits for the first one to reset.' })),
      list,
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: closeEdit }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => {
          if (pinned) send('autoContinue', { pinnedPick: 'order', pinnedOrder: order.slice(), pinnedOff: [...off].filter((n) => !order.includes(n)) })
          else send('autoContinue', Object.assign({ pick: 'order', order: order.slice() }, extra || {}))
          closeEdit()
        } }, 'Save'))), { replace: !!replace })
  }

  function autoContinueSection() {
    const s = state
    const ac = s.autoContinue
    if (!ac || !s.features || !s.features.autoContinue) return null
    const waiting = ac.waiting && ac.waiting.length
      ? h('div', { class: 'pin-list ac-wait' }, ac.waiting.map((w) => h('div', { class: 'pin-row' }, icon('clock', 'sm'),
        h('div', { class: 'grow' }, h('span', { class: 'path ltr', text: w.title }),
          h('span', { class: 'who', text: (w.pinned && ac.pinned === 'off') || (ac.mode === 'off' && !(w.pinned && (ac.pinned !== 'wait' || ac.pinnedSet))) ? 'won\'t continue at ' + w.at + ' while this is set to Do nothing'
            : 'continues at ' + w.at + (w.on ? ' on ' + w.on : '') })),
        h('button', { class: 'btn soft-danger sm', 'data-fk': 'ac:cancel:' + w.id, onclick: () => send('cancelContinue', { id: w.id }) }, 'Cancel'))))
      : null
    const noRoom = ac.noRoom && ac.noRoom.length
      ? h('div', { class: 'pin-list ac-wait ac-noroom' }, ac.noRoom.map((n) => h('div', { class: 'pin-row' }, icon('info', 'sm'),
        h('div', { class: 'grow' }, h('span', { class: 'path ltr', text: n.what }),
          h('span', { class: 'who', text: 'No account has room for its chats' + (n.blocking ? ' (' + n.blocking + ')' : '') + ', so they stay until the limit (since ' + n.since + ')' })))))
      : null
    const how = h('details', { class: 'how' }, h('summary', null, icon('info', 'sm'), 'How it works'),
      h('p', { text: 'Switcher for Claude Code sends the stopped chat one note asking it to continue, and the chat picks up by itself, ' +
        'right there in the panel. A switch needs no reload. A pinned chat follows its own choice: it can move to another account ' +
        'that has room, and then stays pinned there. It picks the one with the most limit, the first in its own order, ' +
        'or the one with the least limit left, and uses an account until 98% of its limits are used. A weekly limit is never waited out. If a chat answers the note instead of continuing, you can let it trust these notes from then on. ' +
        'Set to Do nothing, it continues no chat that isn\'t pinned, not even one already waiting for its reset.' }))
    const step = (ic, text) => h('span', { class: 'step' }, icon(ic, 'sm'), h('span', { text }))
    const setting = (kind, ic, text, label, cls) => h('button', { class: 'step step-btn' + (cls ? ' ' + cls : ''), 'data-menu': kind + ':x',
      'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': label + '. Change', onclick: (e) => toggleMenu(kind, 'x', e.currentTarget, e) },
    ic ? icon(ic, 'sm') : null, h('span', { class: 'step-text', text }), icon('down', 'sm'))
    const arrow = () => h('span', { class: 'step-arrow', 'aria-hidden': 'true', text: '→' })
    const join = (main, sub) => (sub ? h('span', { class: 'step-join' }, main, sub) : main)
    const result = (v) => (v === 'switch' || v === 'wait' || v === 'move' ? step('check', 'Chat continues') : v === 'ask' ? step('check', 'You choose') : null)
    const row = (cls, when, action, more) => h('div', { class: 'ac-row ac-steps' + cls }, when, arrow(), action,
      result(more.v) ? arrow() : null, result(more.v), more.edit)
    const editOrder = (fk, fn) => h('button', { class: 'linkbtn ac-order', 'data-fk': fk, onclick: fn }, 'Edit order')

    const MAIN_STEPS = { switch: ['swap', 'Switch account'], wait: ['clock', 'Wait for the reset'], ask: ['info', 'Ask me'], off: ['x', 'Do nothing'] }
    const [mi, mt] = MAIN_STEPS[ac.mode] || ['info', acLabel(AC_MODES, ac.mode)]
    const steps = row('',
      setting('ac-when', 'zap', ac.early ? 'At ' + ac.early + '% · ' + weekShareWords(acWeekly(ac)) : 'At the limit',
        'When: ' + (ac.early ? 'at ' + ac.early + '% of the limit, ' + weekShareWords(acWeekly(ac)) : 'at the limit')),
      join(setting('ac-mode', mi, mt, 'What to do: ' + acLabel(ac.early ? AC_EARLY_MODES : AC_MODES, ac.mode)),
        ac.mode === 'switch' ? setting('ac-pick', null, '· ' + (ac.pick === 'order' ? 'my order' : 'most limit'), 'Using: ' + acLabel(AC_PICKS, ac.pick), 'step-pick') : null),
      { v: ac.mode, edit: ac.mode === 'switch' && ac.pick === 'order' ? editOrder('ac:order', () => orderDialog()) : null })

    const PINNED_STEPS = { move: ['swap', 'Move to another account'], ask: ['info', 'Ask me'], wait: ['clock', 'Wait for its own account'], off: ['x', 'Do nothing'] }
    const pinned = PINNED_STEPS[ac.pinned] ? ac.pinned : 'move'
    const pinnedEarly = acPinnedEarly(ac)
    const pinnedPick = ac.pinnedPick || ac.pick
    const pinnedSteps = row(' ac-pinned-steps',
      setting('ac-pinned-when', 'pin', pinnedEarly ? 'Pinned chat at ' + pinnedEarly + '% · ' + weekShareWords(acPinnedWeekly(ac)) : 'Pinned chat at its limit',
        'When a pinned chat: ' + (pinnedEarly ? 'at ' + pinnedEarly + '% of its limit, ' + weekShareWords(acPinnedWeekly(ac)) : 'at its limit')),
      join(setting('ac-pinned', PINNED_STEPS[pinned][0], PINNED_STEPS[pinned][1], 'What a pinned chat does: ' + acLabel(AC_PINNED, pinned)),
        pinned === 'move' ? setting('ac-pinned-pick', null, '· ' + PINNED_PICK_WORDS[pinnedPick], 'Which account for pinned chats: ' + acLabel(AC_PINNED_PICKS, pinnedPick), 'step-pick') : null),
      { v: pinned, edit: pinned === 'move' && ac.pinnedPick === 'order' ? editOrder('ac:pinned-order', () => orderDialog(null, false, true)) : null })
    const words = acModels()
    const mainNote = ac.early ? null : h('div', { class: 'ac-note muted', text: 'Weekly and ' + words + ': only when used up.' })
    const pinNote = pinned === 'move' || pinned === 'ask'
      ? h('div', { class: 'ac-note muted', text: (pinnedEarly ? '' : 'Weekly and ' + words + ': only when used up. ') +
        'A pinned chat moves only to an account under ' + pinRoomMax() + '% of its limits.' })
      : null
    return h('section', null, h('div', { class: 'section-head' }, h('h2', { text: 'Auto-continue After Limits' })),
      steps, mainNote, pinnedSteps, pinNote, waiting, noRoom, how)
  }

  function waitStrip(c, key) {
    return noticeEl({ cls: 'inline wait-strip', icon: 'clock', text: 'Moves to ' + c.label + ' when this reply finishes',
      buttons: [{ label: 'Reopen now', kind: 'soft', fk: key, onclick: () => reopenNowDialog(c) }] })
  }

  function labelsOf(kind, key) {
    const l = state && state.labels
    if (!l) return []
    const m = kind === 'account' ? l.accounts : kind === 'chat' ? l.chats : l.folders
    return (m && m[key]) || []
  }

  const labelsOn = () => !!(state && state.labels && !(state.features && state.features.labels === false))
  function labelLine(kind, key, name) {
    if (!labelsOn()) return null
    const list = labelsOf(kind, key)
    const what = kind === 'account' ? 'which pinned chats this account takes' : 'which accounts this ' + (kind === 'chat' ? 'chat' : 'folder\'s chats') + ' may move to'
    return h('button', { class: 'label-line' + (list.length ? '' : ' none'), 'data-fk': 'labels:' + kind + ':' + key,
      title: 'Move labels: ' + what + '. Click to edit.',
      'aria-label': 'Move labels for ' + name + ': ' + (list.length ? list.join(', ') : 'none') + '. Edit',
      onclick: (e) => { e.stopPropagation(); labelDialog(kind, key, name) } },
    icon('tag', 'sm'),
    h('span', { class: list.length ? 'label-names' : 'label-add', text: list.length ? list.join(' · ') : 'Add a move label' }))
  }

  function labelBtn(a) {
    if (!labelsOn()) return null
    const list = labelsOf('account', a.name)
    const n = list.length
    const tip = n ? 'Move labels: ' + list.join(' · ') + '. Click to edit.' : 'Add a move label'
    return h('button', { class: 'icon-btn label-btn' + (n ? ' has' : ''), 'data-fk': 'labelbtn:' + a.name, title: tip,
      'aria-label': (n ? 'Move labels for ' + a.label + ': ' + list.join(', ') + '. Edit' : 'Add a move label to ' + a.label),
      onclick: (e) => { e.stopPropagation(); labelDialog('account', a.name, a.label) } },
    icon('tag', 'sm'), n ? h('span', { class: 'pin-count label-count', 'aria-hidden': 'true', text: n > 99 ? '99+' : String(n) }) : null)
  }

  function labelDialog(kind, key, name) {
    const tid = uid()
    let list = labelsOf(kind, key).slice()
    const has = (t) => list.some((x) => x.toLowerCase() === t.toLowerCase())
    const chips = h('div', { class: 'label-chips' })
    const offer = h('div', { class: 'label-offer' })
    const input = h('input', { class: 'label-input', type: 'text', maxlength: '24', placeholder: 'New label', 'aria-label': 'New label' })
    const add = (t) => {
      const v = String(t || '').replace(/\s+/g, ' ').trim()
      if (v && v.length <= 24 && !has(v) && list.length < 12) list.push(v)
      input.value = ''
      draw()
      input.focus()
    }
    const draw = () => {
      chips.replaceChildren(...(list.length ? list.map((l) => h('span', { class: 'label-chip big' }, h('span', { text: l }),
        h('button', { class: 'label-x', title: 'Remove ' + l, 'aria-label': 'Remove the label ' + l,
          onclick: () => { list = list.filter((x) => x !== l); draw() } }, icon('x', 'sm'))))
        : [h('span', { class: 'label-none', text: 'No labels' })]))
      const others = ((state.labels && state.labels.all) || []).filter((l) => !has(l))
      offer.replaceChildren(...(others.length ? [h('span', { class: 'label-offer-head', text: 'Your labels:' }),
        ...others.map((l) => h('button', { class: 'label-chip pick', title: 'Add ' + l, onclick: () => add(l) }, '+ ' + l))] : []))
    }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(input.value) } })
    draw()
    const text = kind === 'account'
      ? 'A pinned chat moves only to accounts that share one of its labels. An account with no label takes only chats with no label.'
      : (kind === 'chat' ? 'This chat moves' : 'Chats in this folder move') +
        ' only to accounts that share one of its labels. With no label, only to accounts with no label.'
    showDialog(h('div', { class: 'dialog label-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(closeEdit),
      h('div', null, h('h3', { id: tid, text: 'Move labels: ' + name }), h('p', { text })),
      chips,
      h('div', { class: 'label-new' }, input, h('button', { class: 'btn soft sm', onclick: () => add(input.value) }, 'Add')),
      offer,
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: closeEdit }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => {
          if (input.value.trim()) add(input.value)
          send('setLabels', { kind, key, labels: list })
          closeEdit()
        } }, 'Save'))))
    input.focus()
  }

  const GROUP_NAME_MAX = 32
  function groupDialog(name) {
    const tid = uid()
    const acc = () => accountByName(name) || { name, label: name, groups: [] }
    const list = h('div', { class: 'order-list group-list' })
    const input = h('input', { class: 'label-input', type: 'text', maxlength: String(GROUP_NAME_MAX), placeholder: 'New group', 'aria-label': 'New group name' })
    const mine = new Set(groupsOf(acc()))
    const created = new Set()
    const allGroups = () => [...new Set([...((state && Array.isArray(state.groups)) ? state.groups : []), ...created, ...mine])]
      .filter((g) => typeof g === 'string' && g).sort((x, y) => x.localeCompare(y, undefined, { sensitivity: 'base' }))
    const members = (g) => ((state && state.accounts) || []).filter((x) => x.name === name ? mine.has(g) : groupsOf(x).includes(g)).length
    const draw = () => {
      const gs = allGroups()
      list.replaceChildren(...(gs.length ? gs.map((g) => {
        const on = mine.has(g)
        const n = members(g)
        return h('div', { class: 'order-row group-row' + (on ? '' : ' off') },
          h('span', { class: 'grow nm', text: g }),
          h('span', { class: 'muted g-n', text: n === 1 ? '1 account' : n + ' accounts' }),
          n === 0 ? h('button', { class: 'icon-btn', 'data-fk': 'grp-del:' + g, title: 'Delete the group ' + g, 'aria-label': 'Delete the empty group ' + g,
            onclick: () => { created.delete(g); send('groupDelete', { group: g }); if (state && Array.isArray(state.groups)) state.groups = state.groups.filter((x) => x !== g); draw() } }, icon('trash', 'sm')) : null,
          h('button', { class: 'switch', role: 'switch', 'aria-checked': String(on), 'data-fk': 'grp:' + g,
            'aria-label': acc().label + ' in ' + g, title: on ? 'Take ' + acc().label + ' out of ' + g : 'Put ' + acc().label + ' in ' + g,
            onclick: () => {
              if (on) { mine.delete(g); send('groupRemove', { name, group: g }) } else { mine.add(g); send('groupAdd', { name, group: g }) }
              draw()
            } }))
      }) : [h('span', { class: 'label-none', text: 'No groups yet' })]))
    }
    const add = () => {
      const g = String(input.value || '').replace(/\s+/g, ' ').trim()
      input.value = ''
      if (!g || g.length > GROUP_NAME_MAX) return
      const same = allGroups().find((x) => x.toLowerCase() === g.toLowerCase())
      const group = same || g
      if (!same) { created.add(group); send('groupCreate', { group }) }
      if (!mine.has(group)) { mine.add(group); send('groupAdd', { name, group }) }
      draw()
      input.focus()
    }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add() } })
    draw()
    showDialog(h('div', { class: 'dialog label-dialog group-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(closeEdit),
      h('div', null, h('h3', { id: tid, text: 'Groups: ' + acc().label }),
        h('p', { text: 'Groups are for finding accounts with the filter. An account can be in several. Switching ignores them.' })),
      list,
      h('div', { class: 'label-new' }, input, h('button', { class: 'btn soft sm', onclick: add }, 'Add')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: closeEdit }, 'Done'))),
    { refresh: () => { const got = new Set(groupsOf(acc())); for (const g of got) mine.add(g); for (const g of [...mine]) if (!got.has(g)) mine.delete(g); draw() } })
    input.focus()
  }

  function pinsSection() {
    const s = state
    const accounts = s.accounts || []
    const accOf = (name, label) => accounts.find((x) => x.name === name) || { name, label, icon: null }
    const folderRow = (p) => {
      const a = accOf(p.account || p.name, p.label)
      return h('div', { class: 'pin-row' + (p.running === true ? ' running' : ''), 'data-sk': 'pin:' + p.folder },
        avatar(a, 'avatar'),
        h('div', { class: 'grow' },
          h('span', { class: 'path', title: p.folder, text: p.folder }),
          h('span', { class: 'who' }, icon('folder', 'sm'), h('span', { text: 'folder' + (p.here ? ' · this window' : '') + (p.running === true ? ' · running now' : '') + (p.ready === false ? ' · its login isn’t ready' : '') })),
          labelLine('folder', p.folder, folderName(p.folder))),
        h('button', { class: 'btn soft-danger sm', 'aria-label': 'Unpin ' + p.folder, 'data-fk': 'unpin:' + p.folder,
          onclick: () => send('unpin', { folder: p.folder }) }, 'Unpin'))
    }
    const chatRow = (c) => {
      const a = accOf(c.account || c.name, c.label)
      const title = c.title || 'Untitled chat'
      const run = c.running === true ? 'running now' : c.running === false ? 'not open' : null
      return h('div', { class: 'pin-row chat' + (c.waiting ? ' waiting' : '') + (c.running === true ? ' running' : ''), 'data-sk': 'chat:' + c.id },
        avatar(a, 'avatar'),
        h('div', { class: 'grow' },
          h('span', { class: 'path ltr', title, text: title }),
          c.waiting ? null
            : h('span', { class: 'who' }, icon(c.terminal ? 'terminal' : 'chat', 'sm'),
              h('span', { text: [c.terminal ? 'terminal chat' : 'chat', run, c.ready === false ? 'its login isn’t ready' : null].filter(Boolean).join(' · ') })),
          labelLine('chat', c.id, title)),
        h('button', { class: 'btn soft-danger sm', 'aria-label': 'Unpin the chat ' + title, 'data-fk': 'unpin:' + c.id,
          onclick: () => send('unpinChat', { id: c.id }) }, 'Unpin'),
        c.waiting ? waitStrip(c, 'reopen:' + c.id) : null)
    }
    const order = accounts.map((a) => a.name)
    const names = [...new Set([...(s.pins || []).map((p) => p.account || p.name), ...(s.chatPins || []).map((c) => c.account || c.name)])]
      .sort((x, y) => ((order.indexOf(x) + 1) || 1e9) - ((order.indexOf(y) + 1) || 1e9))
    const rows = []
    for (const n of names) {
      const fs = (s.pins || []).filter((p) => (p.account || p.name) === n)
      const cs = (s.chatPins || []).filter((c) => (c.account || c.name) === n)
      const a = accOf(n, (fs[0] || cs[0] || {}).label || n)
      const runs = [...fs, ...cs].filter((x) => x.running === true).length
      rows.push(h('div', { class: 'pin-group-head', 'data-sk': 'pin-acc:' + n },
        h('span', { class: 'pg-name', text: a.label || n }),
        h('span', { class: 'pg-n', text: String(fs.length + cs.length) + (runs ? ' · ' + runs + ' running now' : '') })),
      ...fs.map(folderRow), ...cs.map(chatRow))
    }
    const total = (s.pins || []).length + (s.chatPins || []).length
    return h('section', { class: 'pins' },
      h('div', { class: 'section-head' },
        h('h2', null, 'Pinned', total ? h('span', { class: 'h-count', text: String(total) }) : null),
        h('button', { class: 'btn ghost sm', onclick: () => send('pin') }, icon('pin', 'sm'), 'Pin a folder…')),
      rows.length
        ? h('div', { class: 'pin-list grid' }, rows)
        : h('div', { class: 'empty' }, h('strong', { text: 'Nothing pinned' }),
          h('span', { text: 'Pin a folder or a chat to give it its own account. Chat history stays shared.' })))
  }

  const stack = []
  let overlay = null
  let lastTrigger = null

  function keyOf(el) { return (el && el.getAttribute && (el.getAttribute('data-fk') || el.getAttribute('data-menu'))) || null }
  function focusBack() {
    const el = document.activeElement
    if (el && el !== document.body && el !== document.documentElement) return { el, key: keyOf(el) }
    return lastTrigger
  }
  function restoreFocus(back) {
    if (!back) return
    let el = back.el && back.el.isConnected ? back.el : null
    if (!el && back.key) el = document.querySelector('[data-fk="' + CSS.escape(back.key) + '"], [data-menu="' + CSS.escape(back.key) + '"]')
    if (el && !el.closest('[hidden]')) el.focus({ preventScroll: true })
  }
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest ? e.target.closest('button, a, summary') : null
    if (b && !layer.contains(b)) lastTrigger = { el: b, key: keyOf(b) }
  }, true)

  function openPop(box, o) {
    const opts = o || {}
    closeMenu(false)
    const back = opts.back || focusBack()
    if (!overlay) {
      overlay = h('div', { class: 'overlay open', onclick: (e) => {
        const top = stack[stack.length - 1]
        if (e.target === overlay && top && !top.sticky) cancelPop(top)
      } })
      document.body.append(overlay)
    }
    const top = stack[stack.length - 1]
    if (top) top.box.hidden = true
    const pop = { box, back, cancel: opts.cancel || null, refresh: opts.refresh || null, update: null,
      askId: opts.askId || null, done: false, timer: null, sticky: !!opts.sticky }
    overlay.append(box)
    stack.push(pop)
    fitActions(box)
    return pop
  }
  function fitActions(box) {
    for (const row of box.querySelectorAll('.actions')) {
      row.classList.remove('stacked')
      const first = row.firstElementChild
      if (first && first.getBoundingClientRect().left < row.getBoundingClientRect().left - 1) row.classList.add('stacked')
    }
  }
  function swapPop(pop, box, o) {
    const opts = o || {}
    clearTimeout(pop.timer)
    pop.box.replaceWith(box)
    Object.assign(pop, { box, cancel: opts.cancel || null, refresh: opts.refresh || null, update: null,
      askId: opts.askId || null, done: false, timer: null, sticky: !!opts.sticky })
    box.hidden = pop !== stack[stack.length - 1]
    fitActions(box)
    return pop
  }
  function closePop(pop) {
    const i = stack.indexOf(pop)
    if (i === -1) return
    clearTimeout(pop.timer)
    stack.splice(i, 1)
    const wasTop = i === stack.length
    if (!stack.length) {
      const o = overlay
      overlay = null
      o.classList.add('closing')
      setTimeout(() => o.remove(), 120)
      if (state) renderSafely()
    } else {
      pop.box.remove()
      if (wasTop) {
        const below = stack[stack.length - 1]
        below.box.hidden = false
        if (below.refresh) below.refresh()
        fitActions(below.box)
      }
    }
    if (wasTop) restoreFocus(pop.back)
    if (pop.closed) pop.closed()
  }
  function cancelPop(pop) { if (pop.cancel) pop.cancel(); else closePop(pop) }
  function closeEdit() { const top = stack[stack.length - 1]; if (top) closePop(top) }
  function showDialog(box, o) {
    const opts = o || {}
    const top = stack[stack.length - 1]
    return opts.replace && top ? swapPop(top, box, opts) : openPop(box, opts)
  }
  function trapTab(box, e) {
    const f = [...box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((x) => !x.disabled && x.offsetParent !== null)
    if (!f.length) return
    const first = f[0]
    const last = f[f.length - 1]
    if (!box.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return }
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }
  const xBtn = (fn) => h('button', { class: 'icon-btn dlg-x', title: 'Close', 'aria-label': 'Close', onclick: fn }, icon('x'))

  function confirmBox(spec, done) {
    const tid = uid()
    const buttons = Array.isArray(spec.buttons) && spec.buttons.length ? spec.buttons : null
    const a = spec.account ? accountByName(spec.account) : null
    let check = null
    let field = null
    const extra = () => Object.assign({}, check ? { checked: check.checked } : {}, field ? { text: field.value } : {})
    const title = h('h3', { id: tid }, spec.title || 'Are you sure?')
    const head = spec.art
      ? h('div', { class: 'dlg-top' }, h('div', { class: 'dlg-art ' + spec.art, 'aria-hidden': 'true' },
        icon(spec.art === 'pin' ? 'pin' : spec.art === 'warn' ? 'alert' : 'check'),
        spec.art === 'warn' ? null : [h('span', { class: 'spark s1' }, icon('sparkle')), h('span', { class: 'spark s2' }, icon('sparkle')),
          h('span', { class: 'spark s3' }, icon('sparkle'))]), title)
      : a ? h('div', { class: 'dlg-head' }, avatar(a, 'avatar lg'), h('div', null, title))
        : h('div', null, title)
    const parts = [head]
    if (spec.message) parts.push(h('p', { class: 'dlg-msg', text: spec.message }))
    if (Array.isArray(spec.facts) && spec.facts.length) {
      parts.push(h('dl', { class: 'facts' }, spec.facts.flatMap((f) => [h('dt', { text: String(f[0]) }), h('dd', { text: String(f[1]) })])))
    }
    for (const sec of Array.isArray(spec.sections) ? spec.sections : []) {
      parts.push(h('div', { class: 'dlg-section' }, sec.title ? h('strong', null, sec.title) : null,
        sec.text ? h('p', { text: sec.text }) : null))
    }
    if (spec.warning) parts.push(h('div', { class: 'dlg-warn', role: 'note' }, icon('alert', 'sm'), h('span', { text: spec.warning })))
    if (spec.field) {
      const fid = uid()
      field = h('input', { id: fid, type: 'text', value: spec.field.value || '', placeholder: spec.field.placeholder || '',
        maxlength: '40', autocomplete: 'off', spellcheck: 'false' })
      parts.push(h('div', { class: 'field' }, h('label', { for: fid, text: spec.field.label || 'Name' }), field))
    }
    if (spec.check) {
      const cid = uid()
      const tipId = uid()
      check = h('input', { type: 'checkbox', id: cid, checked: spec.check.checked ? true : null,
        'aria-describedby': spec.check.help ? tipId : null })
      parts.push(h('div', { class: 'check-row' },
        h('label', { class: 'check', for: cid }, check, h('span', { text: spec.check.label })),
        spec.check.help ? h('button', { class: 'help', type: 'button', 'aria-label': 'What does this do?' }, icon('help', 'sm')) : null,
        spec.check.help ? h('div', { class: 'tip', id: tipId, role: 'tooltip', text: spec.check.help }) : null))
    }
    parts.push(h('div', { class: 'actions' },
      spec.cancel === false ? null
        : h('button', { class: 'btn ghost', onclick: () => done(null) }, typeof spec.cancel === 'string' ? spec.cancel : 'Cancel'),
      buttons
        ? buttons.map((b, i, all) => h('button', { class: 'btn ' + (i === all.length - 1 ? 'primary' : 'ghost'),
          onclick: () => done(Object.assign({ value: b }, extra())) }, b))
        : h('button', { class: 'btn primary', onclick: () => done(Object.assign({ value: 'yes' }, extra())) }, spec.confirmLabel || 'OK')))
    const close = () => done(spec.cancel === false && (check || field) ? Object.assign({ closed: true }, extra()) : null)
    const box = h('div', { class: 'dialog ask-dialog' + (spec.art ? ' has-art' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(close), parts)
    box.closeAsk = close
    return box
  }

  function pickParts(items, onPick) {
    const accounts = (state && state.accounts) || []
    const rows = items.map((it) => {
      const a = it.account ? accounts.find((x) => x.name === it.account) : null
      const lead = a ? avatar(a, 'avatar sm') : h('span', { class: 'ask-ico', 'aria-hidden': 'true' }, it.icon ? icon(it.icon, 'sm') : null)
      return h('button', { class: 'ask-row' + (it.current ? ' current' : ''), 'data-text': (it.label + ' ' + (it.description || '')).toLowerCase(),
        onclick: () => onPick(it) },
      lead,
      h('span', { class: 'ask-text' }, h('span', { class: 'ask-label' }, h('span', { text: it.label })),
        it.description ? h('span', { class: 'ask-desc', text: it.description }) : null),
      it.current ? h('span', { class: 'ask-now', text: 'current' }) : null)
    })
    const parts = []
    let search = null
    if (rows.length > 7) {
      search = h('input', { class: 'ask-search', type: 'search', placeholder: 'Search', 'aria-label': 'Search' })
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase()
        for (const r of rows) r.hidden = !!q && !r.dataset.text.includes(q)
      })
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); const first = rows.find((r) => !r.hidden); if (first) first.click() }
        if (e.key === 'ArrowDown') { e.preventDefault(); const first = rows.find((r) => !r.hidden); if (first) first.focus() }
      })
      parts.push(search)
    }
    const list = h('div', { class: 'ask-list', role: 'listbox' }, rows)
    list.addEventListener('keydown', (e) => {
      const shown = rows.filter((r) => !r.hidden)
      const at = shown.indexOf(document.activeElement)
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const next = shown[(at + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length]
        if (next) next.focus()
      }
    })
    parts.push(list)
    return { parts, focus: () => { const f = search || rows[0]; if (f) f.focus() } }
  }
  function pickBox(spec, items, onPick, onClose) {
    const tid = uid()
    const heading = spec.title || spec.placeholder || 'Claude Accounts'
    const sub = spec.title ? spec.placeholder : null
    const p = pickParts(items, onPick)
    const box = h('div', { class: 'dialog ask-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(onClose),
      h('div', null, h('h3', { id: tid }, heading), sub ? h('p', { text: sub }) : null),
      p.parts)
    return { box, focus: p.focus }
  }

  function lookForm(o) {
    let chosen = o.icon || null
    let chosenColor = o.color && COLORS[o.color] ? o.color : 'auto'
    const fid = uid()
    const input = h('input', { id: fid, value: o.label || '', maxlength: '40', autocomplete: 'off', spellcheck: 'false',
      placeholder: o.placeholder || '' })
    const err = h('div', { class: 'err', 'aria-live': 'polite' })
    const preview = h('div', { class: 'avatar lg', 'aria-hidden': 'true' })
    const seed = () => o.name || input.value.trim() || 'new account'
    const drawPreview = () => {
      preview.style.setProperty('--hue', hueOf({ name: seed(), color: chosenColor === 'auto' ? null : chosenColor }))
      preview.replaceChildren(codicon(chosen) || codicon(o.label || input.value.trim() ? null : 'account') ||
        initials(input.value.trim() || o.label || '?'))
    }
    input.addEventListener('input', () => { err.textContent = ''; drawPreview() })
    const pickColor = (c) => {
      chosenColor = c
      colors.querySelectorAll('[data-color]').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.color === c)))
      drawPreview()
    }
    const colors = h('div', { class: 'colors', role: 'radiogroup', 'aria-label': 'Colour' },
      h('button', { class: 'auto-color', role: 'radio', 'data-color': 'auto', 'aria-checked': String(chosenColor === 'auto'),
        title: o.name ? 'Picked from the account name (' + COLORS[autoColor(o.name)][0].toLowerCase() + ')' : 'Picked from the name',
        onclick: () => pickColor('auto') }, 'Automatic'),
      Object.entries(COLORS).map(([c, [label, value]]) => h('button', { class: 'color', role: 'radio', 'data-color': c,
        'aria-checked': String(c === chosenColor), 'aria-label': label, title: label, style: { '--hue': value },
        onclick: () => pickColor(c) }, icon('check', 'sm'))))
    const swatches = h('div', { class: 'swatches', role: 'group', 'aria-label': 'Icon' },
      Object.keys(ICONS).map((nm) => {
        const shown = ICON_NAMES[nm] || nm
        return h('button', { class: 'swatch', title: shown, 'aria-label': shown, 'data-icon': nm,
          'aria-pressed': String(nm === chosen),
          onclick: () => {
            chosen = chosen === nm && o.clearable ? null : nm
            swatches.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.icon === chosen)))
            drawPreview()
          } },
        codicon(nm) || h('span', { class: 'nm', text: shown }))
      }))
    drawPreview()
    return {
      input, err, preview,
      fields: [
        h('div', { class: 'field' }, h('label', { for: fid, text: o.nameLabel || 'Display name' }), input,
          o.hint ? h('div', { class: 'hint', text: o.hint }) : null, err),
        h('div', { class: 'field' }, h('label', { text: 'Colour' }), colors),
        h('div', { class: 'field' }, h('label', { text: 'Icon' }), swatches),
      ],
      values: () => ({ label: input.value.trim(), color: chosenColor, icon: chosen }),
    }
  }

  function signinBox(id, spec, answer) {
    let sp = spec
    let checking = false
    const tid = uid()
    const fid = uid()
    const status = h('div', { class: 'signin-wait', role: 'status' })
    const code = h('input', { id: fid, type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste code' })
    const err = h('div', { class: 'err', 'aria-live': 'polite' })
    const add = h('button', { class: 'btn primary' })
    const link = h('div', { class: 'link-text', tabindex: '0', 'aria-label': 'Login link' })
    const copy = h('button', { class: 'btn soft sm copy-btn', 'aria-label': 'Copy the login link' }, icon('copy', 'sm'), h('span', { text: 'Copy' }))
    const draw = () => {
      status.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }),
        h('span', { text: checking ? 'Checking the code…' : 'Waiting to log you in automatically' }))
      err.textContent = sp.error || ''
      code.setAttribute('aria-invalid', sp.error ? 'true' : 'false')
      add.disabled = checking || !code.value.trim()
      add.textContent = checking ? 'Checking…' : (sp.confirmLabel || 'Add account')
      link.textContent = sp.url || ''
      link.title = sp.url || ''
    }
    code.addEventListener('input', () => { if (sp.error) sp = Object.assign({}, sp, { error: null }); draw() })
    add.addEventListener('click', () => {
      const v = code.value.trim()
      if (!v || checking) return
      checking = true
      sp = Object.assign({}, sp, { error: null })
      draw()
      send('signinCode', { id, code: v })
    })
    copy.addEventListener('click', () => copyText(sp.url, copy))
    const box = h('div', { class: 'dialog ask-dialog signin', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(() => answer({ cancel: true })),
      h('div', null, h('h3', { id: tid }, spec.title || 'Finish signing in on the browser'),
        spec.message ? h('p', { text: spec.message }) : null),
      status,
      spec.email ? h('div', { class: 'signin-email' }, icon('info', 'sm'),
        h('span', null, 'We filled in ', h('strong', { text: spec.email }), ' on the sign-in page for you.')) : null,
      h('div', { class: 'field' }, h('span', { class: 'label', text: 'Login link:' }), h('div', { class: 'link-row' }, link, copy)),
      h('div', { class: 'field' }, h('label', { for: fid, text: 'Paste code' }), code,
        h('div', { class: 'hint', text: 'Paste the code here if you receive it' }), err),
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => answer({ cancel: true }) }, 'Cancel'), add))
    draw()
    return { box, sticky: true, focus: () => code.focus(),
      update: (next) => { sp = next; checking = next.stage === 'checking'; draw(); if (next.error) { code.focus(); code.select() } } }
  }

  function copyText(text, btn) {
    const t = String(text || '')
    const said = () => {
      const label = btn.querySelector('span')
      if (!label) return
      const was = label.dataset.was || label.textContent
      label.dataset.was = was
      label.textContent = 'Copied'
      setTimeout(() => { label.textContent = was }, 1500)
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t).then(said, () => { send('copy', { text: t }); said() })
        return
      }
    } catch {  }
    send('copy', { text: t })
    said()
  }

  function remoteArt() {
    const src = typeof window.__AWAYDESK__ === 'string' && window.__AWAYDESK__ ? window.__AWAYDESK__ : null
    return src ? h('div', { class: 'remote-art' }, h('img', { src, alt: '', width: '500', height: '500', draggable: 'false' })) : null
  }

  let remoteNow = null
  let remotePop = null
  const remoteOf = (r) => Object.assign({ platform: 'windows', engine: 'missing', stage: 'new', seen: null, firstTime: null, setup: null,
    disable: null, disabled: null, problem: null, access: false, devices: [], pairing: null, notice: null, say: null, update: null }, r || remoteNow || {})
  const REMOTE_LINES = [['devices', 'From your phone, tablet or laptop: see your chats, answer Claude and switch accounts from anywhere, at home, at the office or on mobile data.'],
    ['globe', 'Nothing to install on the other device. Scan a code or open a link, and your chats open in its browser.'],
    ['lock', 'End-to-end encryption all the way from your device to this PC.']]
  const SETUP_WORDS = { install: 'Installing Awaydesk', pc: 'Setting up this PC', certificate: 'Getting this PC’s certificate. This process may take a few minutes.',
    start: 'Starting Awaydesk' }
  const DISABLE_WORDS = { devices: 'Removing every device', access: 'Turning Remote access off', record: 'Deleting this PC’s record on the Awaydesk (beta) service',
    stop: 'Stopping Awaydesk' }
  const NEW_PC = ['install', 'pc', 'certificate']
  const remoteConnected = (name) => 'A new device was connected: ' + name + '. If it wasn’t you, remove it here and reset the address.'
  const codeLeft = (pairing, now) => typeof pairing.expiresAt === 'number' ? pairing.expiresAt - now : null

  function remoteAgreed(r) {
    if (!r.firstTime) return false
    return r.seen === true || (typeof r.seen === 'string' && r.seen !== '' && r.seen === String(r.firstTime.version || ''))
  }
  const remotePoint = (x) => !!x && typeof x === 'object' && typeof x.bold === 'string' && typeof x.text === 'string'
  function remoteText(r) {
    const ft = r.firstTime
    return !!ft && typeof ft === 'object' && typeof ft.version === 'string' && ft.version !== '' && Array.isArray(ft.points) && ft.points.some(remotePoint)
  }
  function remoteFresh(r) {
    return (r.platform === 'windows' || r.platform === 'mac') && r.engine === 'ready' && !r.problem && !remoteAgreed(r) &&
      (r.stage === 'new' || (r.stage === 'disabled' && !(r.disabled && r.disabled.kept)))
  }
  function remoteFace(r, now) {
    if (r.platform === 'other') return 'welcome'
    if (r.engine === 'checking') return 'checking'
    if (r.engine === 'installing') return 'getting'
    if (r.engine !== 'ready') return r.engine === 'missing' ? 'welcome' : 'engine'
    if (r.problem && r.problem.kind === 'elsewhere') return 'attention'
    if (r.stage === 'disabled') return 'disabled'
    if (r.stage === 'disabling') return 'disabling'
    if (r.problem) return 'attention'
    if (r.stage === 'new') return 'welcome'
    if (r.stage === 'setup') return 'getting'
    if (r.pairing) { const left = codeLeft(r.pairing, now); return left !== null && left <= 0 ? 'expired' : 'scan' }
    return 'devices'
  }
  function remoteMark(r) {
    if (r.platform === 'other' || r.engine === 'checking' || r.engine === 'missing') return null
    if (r.engine === 'installing') return { mark: 'working', words: 'Remote access is being set up' }
    if (r.engine !== 'ready' || r.problem) return { mark: 'attention', words: 'Remote access needs you' }
    if (r.waiting === true && remoteFresh(r)) return { mark: 'attention', words: 'Remote access needs you' }
    if (r.stage === 'setup') return { mark: 'working', words: 'Remote access is being set up' }
    if (r.stage === 'disabling') return { mark: 'working', words: 'Disabling Awaydesk' }
    if (r.stage === 'ready' && !r.access) return { mark: 'off', words: 'Remote access is off' }
    if (r.stage === 'ready' && r.devices.length) return { mark: 'on', words: 'Remote access is on' }
    return null
  }
  function remoteButton() {
    if (!remoteNow) return null
    const r = remoteOf()
    if (r.platform === 'other') {
      const later = 'Remote access: coming to Mac and Linux later'
      return h('button', { class: 'btn ghost icon-only remote-btn', 'data-fk': 'remote', title: later, 'aria-label': later,
        'aria-haspopup': 'dialog', onclick: () => remoteDialog() }, icon('devices', 'sm'))
    }
    const m = remoteMark(r)
    const off = r.engine === 'ready' && r.stage === 'disabled'
    const words = m ? m.words : off ? 'Remote access: Awaydesk is disabled' : 'Remote access: use your chats from your phone, tablet or laptop'
    return h('button', { class: 'btn remote remote-btn', 'data-fk': 'remote', 'data-mark': m ? m.mark : null,
      title: words, 'aria-label': m ? 'Remote access. ' + m.words : off ? 'Remote access. Awaydesk is disabled' : 'Remote access',
      'aria-haspopup': 'dialog', onclick: () => remoteDialog() },
    h('span', { class: 'rb-ico' }, icon('devices', 'sm'), m ? h('span', { class: 'remote-mark ' + m.mark, 'aria-hidden': 'true' }) : null),
    h('span', { class: 'tb-long', text: 'Remote access' }), h('span', { class: 'tb-short', text: 'Remote' }))
  }
  function patchRemoteButton() {
    if (!state || !rendered || view === 'log') return
    const old = app.querySelector('.toolbar .remote-btn')
    const next = remoteButton()
    if (old && next && old.classList.contains('remote') === next.classList.contains('remote')) {
      const had = document.activeElement === old
      old.replaceWith(next)
      if (had) next.focus({ preventScroll: true })
      fitHead()
      return
    }
    if ((old || next) && !stack.length && !ex) renderSafely()
  }
  function gotRemote(r, open) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return
    remoteNow = r
    const showing = remotePop && stack.includes(remotePop)
    if (showing && remotePop.refresh && !remotePop.box.hidden) remotePop.refresh()
    patchRemoteButton()
    if (open && !showing) { if (tour) endTour(); remoteDialog() }
  }

  function qrPicture(rows, ranOut) {
    const NS = 'http://www.w3.org/2000/svg'
    const n = rows.length
    const svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '-4 -4 ' + (n + 8) + ' ' + (n + 8))
    svg.setAttribute('shape-rendering', 'crispEdges')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', ranOut ? 'A QR code that has run out' : 'QR code to scan with your phone or tablet')
    let d = ''
    rows.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === '1') d += 'M' + x + ' ' + y + 'h1v1h-1z' })
    const path = document.createElementNS(NS, 'path')
    path.setAttribute('d', d)
    svg.append(path)
    return h('div', { class: 'remote-qr' + (ranOut ? ' ran-out' : '') }, svg, ranOut ? h('span', { class: 'pf-ranout', text: 'This code has run out.' }) : null)
  }
  const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') }

  function drawnTick() {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '0 0 64 64')
    svg.setAttribute('aria-hidden', 'true')
    const c = document.createElementNS(NS, 'circle')
    for (const [k, v] of [['cx', '32'], ['cy', '32'], ['r', '26']]) c.setAttribute(k, v)
    const p = document.createElementNS(NS, 'path')
    p.setAttribute('d', 'M21 33l8 8 15-16')
    svg.append(c, p)
    return svg
  }

  function stepList(words, at, fresh) {
    return h('ol', { class: 'pf-steps' }, ...words.map((w, i) => {
      const st = i < at ? 'done' : i === at ? 'run' : 'wait'
      return h('li', { class: st + (st === 'done' && i >= fresh ? ' fresh' : '') },
        h('span', { class: 'pf-dot', 'aria-hidden': 'true' }, st === 'done' ? icon('check') : null),
        h('span', { text: w }),
        h('span', { class: 'sr-only', text: st === 'done' ? ' (done)' : st === 'run' ? ' (in progress)' : '' }))
    }))
  }

  function remoteDialog() {
    if (remotePop && stack.includes(remotePop)) return
    const tid = uid()
    const box = h('div', { class: 'dialog remote-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid })
    let local = null
    let wait = null
    let started = false
    let declined = false
    let drawn = ''
    let shown = ''
    let pairedBefore = null
    let ticked = { setup: -1, disable: -1 }
    let retried = 0
    let after = null
    let morphT = null
    const faceOf = (r) => {
      if (local) return local.face
      const f = remoteFace(r, Date.now())
      const fresh = (f === 'welcome' || f === 'disabled') && remoteFresh(r)
      if (wait && wait.get && fresh) wait = null
      if (wait && (f !== wait.from || Date.now() > wait.until)) {
        const refused = wait.agree && fresh && f === wait.from
        wait = null
        if (refused && remoteText(r)) { local = { face: 'what', first: true, failed: true }; return 'what' }
      }
      if (wait) return 'getting'
      if (fresh && (started || (r.waiting === true && !declined))) {
        if (!remoteText(r)) return 'notext'
        local = { face: 'what', first: true }
        return 'what'
      }
      return f
    }
    const close = () => {
      clearTimeout(after)
      const f = faceOf(remoteOf())
      if (f === 'scan' || f === 'expired') send('remoteCancel')
      closePop(pop)
    }
    const go = (l) => { local = l; draw() }
    const pressStart = (setup, how, data) => {
      wait = Object.assign({ from: remoteFace(remoteOf(), Date.now()), until: Date.now() + 15000, setup }, how || {})
      local = null
      send('remoteStart', data)
      draw()
    }
    const getStarted = (setup) => {
      started = true
      declined = false
      if (remoteFresh(remoteOf())) { local = null; draw() } else pressStart(setup, { get: true })
    }
    const btn = (label, cls, fn, more) => h('button', Object.assign({ class: 'btn ' + cls, 'data-k': label, onclick: fn }, more || {}), label)
    const head = (title, line, cls) => h('div', { class: 'pf-head' + (cls ? ' ' + cls : '') }, h('h3', { id: tid, text: title }), line ? h('p', { text: line }) : null)
    const quiet = (text) => h('p', { class: 'pf-quiet-note', text })
    const alertMark = () => h('div', { class: 'pf-alert', 'aria-hidden': 'true' }, icon('alert'))

    const FACES = {
      welcome(r) {
        const other = r.platform === 'other'
        const main = other ? null : btn('Get started', 'primary', () => getStarted({ steps: NEW_PC, step: remoteOf().engine === 'ready' ? 1 : 0 }))
        const closeBtn = btn('Close', 'ghost', close)
        return { main: main || closeBtn, parts: [head('Remote access to your chats'), remoteArt(),
          h('ul', { class: 'remote-points' }, ...REMOTE_LINES.map(([ic, text]) => h('li', null, icon(ic, 'sm'), h('span', { text })))),
          h('div', { class: 'actions' }, other ? h('span', { class: 'remote-soon', text: 'Coming to Mac and Linux later.' }) : null, closeBtn, main)] }
      },
      checking() {
        const closeBtn = btn('Close', 'primary', close)
        return { main: closeBtn, parts: [head('Remote access'), remoteArt(), stepList(['Finding Awaydesk'], 0, 0), h('div', { class: 'actions' }, closeBtn)] }
      },
      engine(r) {
        const say = r.say || {}
        const again = btn(say.button || 'Try again', 'primary', () => send('remoteStart'))
        return { main: again, parts: [alertMark(), head(say.title || 'Remote access', say.text || null),
          say.words ? h('p', { class: 'remote-words', text: say.words }) : null,
          h('div', { class: 'actions' }, btn('Close', 'ghost', close), again)] }
      },
      what(r) {
        const ft = r.firstTime && typeof r.firstTime === 'object' ? r.firstTime : {}
        const said = (x) => (typeof x === 'string' && x ? x : null)
        const first = local.first
        const points = (Array.isArray(ft.points) ? ft.points.filter(remotePoint) : []).concat(remotePoint(ft.notAnthropic) ? [Object.assign({ quiet: true }, ft.notAnthropic)] : [])
        const title = said(ft.title) || 'What Remote access is'
        const body = h('div', { class: 'pf-scroll', tabindex: '0', 'aria-label': title },
          said(ft.lead) ? h('p', { class: 'pf-lead', text: ft.lead }) : null,
          h('ul', { class: 'pf-what' }, ...points.map((x) => h('li', { class: x.quiet ? 'quiet' : null }, h('strong', { text: x.bold }), ' ', x.text))),
          said(ft.more) ? h('p', { class: 'pf-more' }, h('button', { class: 'linkbtn', 'data-k': 'details', onclick: () => send('remoteDetails') }, ft.more)) : null)
        if (!first) {
          const back = btn('Back', 'primary', () => go(null))
          return { main: back, parts: [head(title), body, h('div', { class: 'actions' }, back)] }
        }
        const goOn = btn(said(ft.button) || 'Continue', 'primary', () => {
          if (!tick.checked) return
          if (remoteText(remoteOf()) && typeof ft.version === 'string' && ft.version) pressStart({ steps: NEW_PC, step: 1 }, { agree: true }, { agreed: ft.version })
          else go(null)
        }, { disabled: true })
        const tick = h('input', { type: 'checkbox', id: tid + '-ok', 'data-k': 'tick', onchange: () => { goOn.disabled = !tick.checked } })
        return { main: tick, parts: [head(title),
          local.failed ? noticeEl({ tone: 'warn', cls: 'inline', text: 'Setting up didn’t start. Tick the box and try again.' }) : null, body,
          h('label', { class: 'check pf-tick', for: tid + '-ok' }, tick, h('span', { text: said(ft.tick) || 'I understand' })),
          h('div', { class: 'actions' }, btn('Back', 'ghost', () => { started = false; declined = true; go(null) }), goOn)] }
      },
      notext() {
        const again = btn('Try again', 'primary', () => send('remoteOpen'))
        return { main: again, parts: [alertMark(), head('The first-time text is missing',
          'Awaydesk didn’t send the short text to read before setting up, so nothing is set up. Try again in a moment.'),
        h('div', { class: 'actions' }, btn('Close', 'ghost', close), again)] }
      },
      getting(r) {
        const s = (wait && wait.setup) || r.setup || { steps: NEW_PC, step: 0 }
        const steps = s.steps && s.steps.length ? s.steps : NEW_PC
        const fresh = ticked.setup < 0 ? s.step : ticked.setup
        ticked.setup = s.step
        const SLOW = { install: 'Installing Awaydesk is taking longer than usual. It carries on by itself.',
          certificate: 'The certificate is taking longer than usual. This PC keeps waiting in the background and carries on by itself.' }
        const slow = !s.slow ? null : SLOW[steps[s.step]] || 'This is taking longer than usual. It carries on by itself.'
        const textNext = steps[s.step] === 'install' && !remoteAgreed(r) && (r.engine === 'installing' || !!(wait && wait.get))
        const closeBtn = btn('Close', 'primary', close)
        return { main: closeBtn, parts: [head('Getting ready'), remoteArt(),
          slow ? noticeEl({ tone: 'warn', cls: 'inline', text: slow }) : null,
          stepList(steps.map((x) => SETUP_WORDS[x] || x), s.step, fresh),
          quiet(textNext ? 'You can close this. Installing carries on by itself. Then there is a short text to read before setup starts.'
            : 'You can close this. Setting up carries on by itself, and the code to scan shows here when it is ready.'),
          h('div', { class: 'actions' }, closeBtn)] }
      },
      scan(r, ranOut) {
        const back = r.devices.length > 0
        const leave = btn(back ? 'Back' : 'Cancel', ranOut ? 'ghost' : 'primary', () => (back ? send('remoteCancel') : close()))
        const again = ranOut ? btn('Show a new one', 'primary', () => send('remoteConnect')) : null
        const copy = h('button', { class: 'btn soft sm copy-btn', 'data-k': 'copy', 'aria-label': 'Copy link' }, icon('copy', 'sm'), h('span', { text: 'Copy link' }))
        copy.addEventListener('click', () => copyText(r.pairing.url, copy))
        const left = codeLeft(r.pairing, Date.now())
        const pic = Array.isArray(r.pairing.qr) && r.pairing.qr.length > 0
        return { main: again || leave, parts: [head('Connect a device'),
          h('div', { class: 'remote-pair' }, pic ? qrPicture(r.pairing.qr, ranOut) : ranOut ? quiet('This code has run out.') : null,
            ranOut || !pic ? null : h('div', { class: 'remote-scan' }, icon('phone', 'sm'), h('span', { text: 'Scan this with the camera of your phone or tablet' })),
            ranOut ? null : h('div', { class: 'hint' }, 'The code works once. ', left === null ? null : h('span', { class: 'remote-left', text: mmss(left) + ' left' }))),
          ranOut ? null : h('div', { class: 'field' }, h('span', { class: 'label', text: 'On a laptop, or without a camera, open this link:' }),
            h('div', { class: 'link-row' }, h('div', { class: 'link-text', tabindex: '0', title: r.pairing.url, text: r.pairing.url }), copy)),
          h('div', { class: 'actions' }, leave, again)] }
      },
      connected() {
        const done = btn('Done', 'primary', () => { clearTimeout(after); go(null) })
        return { main: done, parts: [h('div', { class: 'pf-done' }, drawnTick(),
          h('h3', { id: tid, text: 'Device connected' }), h('div', { class: 'pf-name', text: local.name }),
          h('p', { text: 'This device can now use your chats.' })),
        h('div', { class: 'actions' }, done)] }
      },
      devices(r) {
        const sw = h('button', { class: 'switch', role: 'switch', 'aria-checked': String(!!r.access), 'aria-label': 'Remote access', 'data-k': 'switch',
          onclick: () => (r.access ? go({ face: 'confirm', kind: 'off' }) : send('remoteAccess', { on: true })) })
        const done = btn('Done', 'primary', close)
        const link = (label, fn, cls) => h('button', { class: 'linkbtn' + (cls ? ' ' + cls : ''), 'data-k': label, onclick: fn }, label)
        const kindIcon = (d) => (d.kind === 'computer' ? 'laptop' : d.kind === 'tablet' ? 'tablet' : 'phone')
        const fresh = r.notice ? noticeEl({ tone: 'info', cls: 'inline pf-notice', text: remoteConnected(r.notice.name),
          buttons: [{ label: 'Dismiss', kind: 'ghost', fk: 'dismiss', onclick: () => send('remoteDismiss') }] }) : null
        return { main: done, parts: [
          h('div', { class: 'pf-head' }, h('h3', { id: tid, text: 'Your devices' }),
            h('p', { class: 'pf-state ' + (r.access ? 'on' : 'off') }, h('strong', { text: r.access ? 'On:' : 'Off:' }),
              r.access ? ' A device you have connected can reach this PC from anywhere.' : ' Your devices can’t reach this PC over the internet.')),
          h('div', { class: 'remote-access' }, h('span', { class: 'grow', text: 'Remote access' }), sw),
          h('div', { class: 'remote-devices' + (r.access ? '' : ' dim') }, ...(r.devices.length ? r.devices.map((d) => h('div', { class: 'remote-device' }, icon(kindIcon(d), 'sm'),
            h('div', { class: 'grow' }, h('div', { class: 'remote-name', text: d.name }), d.when ? h('div', { class: 'hint', text: d.when }) : null),
            h('button', { class: 'btn ghost sm', 'data-k': 'remove:' + d.id, 'aria-label': 'Remove ' + d.name, onclick: () => go({ face: 'confirm', kind: 'remove', id: d.id, name: d.name }) }, 'Remove')))
            : [h('div', { class: 'pf-empty', text: 'No device is connected yet.' })])),
          fresh,
          h('div', { class: 'remote-more' }, h('button', { class: 'btn soft sm', 'data-k': 'another', onclick: () => send('remoteConnect') }, icon('plus', 'sm'),
            r.devices.length ? 'Connect another device' : 'Connect a device')),
          h('div', { class: 'pf-foot' }, link('What is this?', () => go({ face: 'what', first: false })),
            link('Reset address', () => go({ face: 'confirm', kind: 'reset' })), link('Disable Awaydesk', () => go({ face: 'confirm', kind: 'disable' }), 'danger'),
            done)] }
      },
      attention(r) {
        const k = r.problem.kind
        const closeBtn = btn('Close', k === 'notRunning' ? 'ghost' : 'primary', close)
        if (k === 'notRunning') {
          const start = btn(r.problem.starting ? 'Starting…' : 'Start', 'primary', () => send('remoteRun'), { disabled: r.problem.starting || null })
          return { main: start, parts: [alertMark(), head('Awaydesk isn’t running', 'Your devices can’t reach this PC while it is stopped. Start it again here.'),
            h('div', { class: 'actions' }, closeBtn, start)] }
        }
        if (k === 'refused') {
          const at = new Date(typeof r.problem.retryAt === 'number' ? r.problem.retryAt : Date.now() + 864e5)
          const next = new Date(); next.setDate(next.getDate() + 1)
          const when = (at.toDateString() === next.toDateString() ? 'tomorrow' : at.toLocaleDateString([], { weekday: 'long' })) + ' at ' +
            at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          return { main: closeBtn, parts: [alertMark(), head('No remote slots available', 'The Awaydesk (beta) service takes only a limited number of new PCs every week, and currently there is no slot available.'),
            quiet('This PC tries again by itself ' + when + '. You don’t need to do anything.'),
            h('div', { class: 'actions' }, closeBtn)] }
        }
        if (k === 'service') {
          return { main: closeBtn, parts: [alertMark(), head('Remote access needs you', r.problem.text || null), h('div', { class: 'actions' }, closeBtn)] }
        }
        if (k === 'elsewhere') {
          return { main: closeBtn, parts: [alertMark(), head('Busy in another window', 'Another window is setting up or disabling Remote access right now. This one follows when it is done.'),
            h('div', { class: 'actions' }, closeBtn)] }
        }
        return { main: closeBtn, parts: [alertMark(), head('Can’t reach the Awaydesk (beta) service', 'Your devices can’t connect to this PC until it is reachable again. This PC keeps trying.'),
          h('div', { class: 'actions' }, closeBtn)] }
      },
      confirm() {
        const c = local
        const back = () => go(local.from || null)
        if (c.kind === 'disable') return disableAsk(back)
        const Q = {
          remove: ['Remove ' + c.name + '?', 'This device can’t use your chats any more. To use it again, connect it with a new code.', 'Remove', () => send('remoteRemove', { id: c.id })],
          reset: ['Reset the address?', 'This PC gets a new secret address. Every device is removed and has to connect again.', 'Reset address', () => send('remoteReset')],
          off: ['Turn Remote access off?', 'Your devices can’t reach this PC over the internet until you turn it back on. They stay in the list.', 'Turn off', () => send('remoteAccess', { on: false })],
        }[c.kind]
        const yes = btn(Q[2], 'primary', () => { Q[3](); local = null; draw() })
        return { main: yes, parts: [alertMark(), head(Q[0], Q[1]),
          h('div', { class: 'actions' }, btn('Cancel', 'ghost', back), yes)] }
      },
      disabling(r) {
        const s = r.disable || { steps: ['devices', 'access', 'stop'], step: 0 }
        const fresh = ticked.disable < 0 ? s.step : ticked.disable
        ticked.disable = s.step
        const closeBtn = btn('Close', 'primary', close)
        return { main: closeBtn, parts: [head('Disabling Awaydesk'), stepList(s.steps.map((x) => DISABLE_WORDS[x] || x), s.step, fresh),
          quiet('You can close this. It carries on by itself.'), h('div', { class: 'actions' }, closeBtn)] }
      },
      disabled(r) {
        const kept = !!(r.disabled && r.disabled.kept)
        const onward = () => (kept ? pressStart({ steps: ['start'], step: 0 }) : getStarted({ steps: NEW_PC, step: 1 }))
        const again = btn(kept ? 'Turn on' : 'Get started', 'primary', onward)
        const p = r.problem
        if (p && p.kind === 'service' && p.text) {
          const retry = btn('Try again', 'primary', () => {
            if (Date.now() - retried < 1500) return
            retried = Date.now()
            send('remoteDisable', { deleteRecord: false })
            draw()
          })
          return { main: retry, parts: [alertMark(), head('Disable Awaydesk did not finish', p.text),
            h('div', { class: 'actions' }, btn('Close', 'ghost', close), btn(kept ? 'Turn on' : 'Get started', 'soft', onward), retry)] }
        }
        return { main: again, parts: [h('div', { class: 'pf-done still' }, drawnTick()), head('Awaydesk is disabled', kept
          ? 'Every device is removed, Remote access is off and Awaydesk is stopped. You can turn it on again here at any time.'
          : 'Every device is removed, Remote access is off, Awaydesk is stopped and this PC’s record on the Awaydesk (beta) service is deleted. You can set it up again here, like a new PC.'),
        h('div', { class: 'actions' }, btn('Close', 'ghost', close), again)] }
      },
    }

    function disableAsk(back) {
      const del = h('input', { type: 'checkbox', id: tid + '-del', 'data-k': 'delete', 'aria-describedby': tid + '-delnote' })
      del.checked = !!local.del
      const note = h('p', { class: 'pf-quiet-note pf-del-note', id: tid + '-delnote', text: 'Setting up again then counts as a new PC, and may have to wait until tomorrow.' })
      note.hidden = !del.checked
      del.addEventListener('change', () => { local.del = del.checked; grow(() => { note.hidden = !del.checked }) })
      const yes = btn('Disable Awaydesk', 'primary', () => { send('remoteDisable', { deleteRecord: del.checked }); local = null; draw() })
      return { main: yes, parts: [alertMark(), head('Disable Awaydesk?',
        'Every device is removed, Remote access is turned off and Awaydesk stops and no longer starts ' +
        (remoteOf().platform === 'mac' ? 'when you log in to this Mac' : 'with Windows') + '. This PC keeps its certificate, so turning it on again later is quick.'),
      h('label', { class: 'check pf-tick pf-del', for: tid + '-del' }, del, h('span', { text: 'Also delete this PC’s record on our servers' })), note,
      h('div', { class: 'actions' }, btn('Cancel', 'ghost', back), yes)] }
    }

    function grow(change) {
      clearTimeout(morphT)
      box.classList.remove('pf-morph')
      box.style.height = ''
      const h0 = box.getBoundingClientRect().height
      change()
      const h1 = box.getBoundingClientRect().height
      if (Math.abs(h1 - h0) < 0.5 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
      box.style.height = h0 + 'px'
      void box.offsetHeight
      box.classList.add('pf-morph')
      box.style.height = h1 + 'px'
      morphT = setTimeout(() => { box.classList.remove('pf-morph'); box.style.height = '' }, 320)
    }

    const morph = (face, changed) => {
      const old = box.querySelector(':scope > .pf-face:not(.pf-leaving)')
      for (const g of box.querySelectorAll(':scope > .pf-leaving')) g.remove()
      clearTimeout(morphT)
      const h0 = box.getBoundingClientRect().height
      box.classList.remove('pf-morph')
      box.style.height = ''
      if (!old) { box.append(face); return }
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) { old.replaceWith(face); return }
      if (changed) {
        const top = old.offsetTop
        old.classList.remove('pf-entering')
        old.classList.add('pf-leaving')
        old.style.top = top + 'px'
        old.setAttribute('aria-hidden', 'true')
        old.inert = true
        old.before(face)
        face.classList.add('pf-entering')
      } else old.replaceWith(face)
      const h1 = box.getBoundingClientRect().height
      if (Math.abs(h1 - h0) > 0.5) {
        box.style.height = h0 + 'px'
        void box.offsetHeight
        box.classList.add('pf-morph')
        box.style.height = h1 + 'px'
      }
      morphT = setTimeout(() => {
        box.classList.remove('pf-morph')
        box.style.height = ''
        for (const g of box.querySelectorAll(':scope > .pf-leaving')) g.remove()
        face.classList.remove('pf-entering')
      }, 320)
    }

    const draw = () => {
      const r = remoteOf()
      if (!local && (shown === 'scan' || shown === 'expired') && !r.pairing && pairedBefore) {
        const fresh = r.devices.find((d) => !pairedBefore.includes(d.id))
        if (fresh) {
          local = { face: 'connected', name: fresh.name }
          clearTimeout(after)
          after = setTimeout(() => { if (local && local.face === 'connected') go(null) }, 4000)
        }
      }
      const f = faceOf(r)
      if (f === 'scan' || f === 'expired') { if (!pairedBefore || (shown !== 'scan' && shown !== 'expired')) pairedBefore = r.devices.map((d) => d.id) }
      else if (f !== 'connected') pairedBefore = null
      if (f !== 'getting') ticked.setup = -1
      if (f !== 'disabling') ticked.disable = -1
      const key = f + (local && local.kind ? ':' + local.kind : '') + (local && local.face === 'what' ? ':' + local.first : '')
      if (local && key === shown) return
      const json = JSON.stringify([key, r, local, wait && wait.setup])
      if (json === drawn) return
      const changed = key !== shown && !(key === 'expired' && shown === 'scan') && !(key === 'scan' && shown === 'expired')
      const had = box.contains(document.activeElement) ? document.activeElement.getAttribute('data-k') : null
      let built, face
      try {
        built = FACES[f === 'expired' ? 'scan' : f](r, f === 'expired')
        face = h('div', { class: 'pf-face pf-' + (f === 'expired' ? 'scan' : f) }, ...built.parts.filter(Boolean))
      } catch (e) { return }
      drawn = json
      shown = key
      const qr = f === 'scan' && changed ? face.querySelector('.remote-qr') : null
      if (qr) qr.classList.add('pf-qr-in')
      morph(face, changed)
      fitActions(box)
      const again = had && !changed ? face.querySelector('[data-k="' + CSS.escape(had) + '"]') : null
      ;(again && !again.disabled ? again : built.main).focus({ preventScroll: true })
    }
    const tickLeft = () => {
      const r = remoteOf()
      if (wait && Date.now() > wait.until) { draw(); return }
      if (!r.pairing || local) return
      const left = codeLeft(r.pairing, Date.now())
      if (left === null) return
      if (left <= 0) { if (shown === 'scan') draw(); return }
      const el = box.querySelector('.remote-left')
      if (el) el.textContent = mmss(left) + ' left'
    }
    const pop = showDialog(box, { cancel: close, refresh: draw })
    remotePop = pop
    pop.closed = () => { clearTimeout(after); if (remotePop === pop) remotePop = null; send('remoteClose') }
    box.append(xBtn(close))
    draw()
    pop.timer = setInterval(() => { if (!box.isConnected) clearInterval(pop.timer); else tickLeft() }, 1000)
    send('remoteOpen')
  }

  function checksBox(spec, answer) {
    let sp = spec
    const tid = uid()
    const list = h('div', { class: 'checks', role: 'list' })
    const sum = h('p', { class: 'check-sum', 'aria-live': 'polite' })
    const again = h('button', { class: 'btn ghost', onclick: () => answer({ value: 'again' }) }, 'Check again')
    const done = h('button', { class: 'btn primary', onclick: () => answer({ value: 'done' }) }, 'Done')
    const WORDS = { run: 'checking', ok: 'fine', warn: 'needs a look', bad: 'needs fixing', info: 'note' }
    const draw = () => {
      const items = Array.isArray(sp.items) ? sp.items : []
      list.replaceChildren(...items.map((it, i) => {
        const st = WORDS[it.status] ? it.status : 'run'
        return h('div', { class: 'check-item ' + st, role: 'listitem' },
          h('span', { class: 'st', 'aria-hidden': 'true' },
            st === 'run' ? h('span', { class: 'spinner sm' }) : icon(st === 'ok' ? 'check' : st === 'info' ? 'info' : 'alert', 'sm')),
          h('div', { class: 'grow' }, h('span', { class: 'lbl', text: it.label }),
            h('span', { class: 'det' }, h('span', { class: 'sr', text: WORDS[st] + ': ' }), it.detail || '')),
          it.fix && st !== 'run' ? h('button', { class: 'btn soft sm', onclick: () => answer({ value: 'fix', index: i }) }, it.fix) : null)
      }))
      sum.textContent = sp.summary || (sp.done ? '' : 'Checking…')
      again.disabled = !sp.done
    }
    draw()
    const box = h('div', { class: 'dialog ask-dialog wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(() => answer({ cancel: true })),
      h('div', null, h('h3', { id: tid, text: sp.title || 'Check everything' }),
        h('p', { text: sp.message || 'A quick look at everything Switcher looks after on this PC.' })),
      list, sum,
      h('div', { class: 'actions' }, again, done))
    return { box, focus: () => done.focus(), update: (next) => { sp = next; draw() } }
  }

  function askPop(id) { return stack.find((p) => p.askId === id) || null }

  function buildAsk(id, spec, answer) {
    if (spec.kind === 'confirm') {
      const box = confirmBox(spec, (d) => answer(d || { cancel: true }))
      return { box, cancel: box.closeAsk, focus: () => { const b = box.querySelector('.actions .btn.primary'); if (b) b.focus() } }
    }
    if (spec.kind === 'pick') {
      return pickBox(spec, Array.isArray(spec.items) ? spec.items : [], (it) => answer({ index: it.i }), () => answer({ cancel: true }))
    }
    if (spec.kind === 'account') {
      const tid = uid()
      const look = lookForm({ label: spec.label || '', color: spec.color, icon: spec.icon, clearable: true,
        nameLabel: 'Name (optional)', placeholder: spec.placeholder || 'Work, Personal, Client…',
        hint: spec.hint || 'Leave it empty to use the name from your email after you sign in.' })
      const box = h('div', { class: 'dialog ask-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
        xBtn(() => answer({ cancel: true })),
        h('div', { class: 'dlg-head' }, look.preview,
          h('div', null, h('h3', { id: tid, text: spec.title || 'Add an account' }),
            h('p', { text: spec.prompt || 'How it looks in VS Code. You can change it any time.' }))),
        look.fields,
        h('div', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => answer({ cancel: true }) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => {
            const v = look.values()
            if (v.label.length > 40) { look.err.textContent = 'Use 40 characters or fewer.'; look.input.focus(); return }
            answer({ value: v.label, color: v.color, icon: v.icon })
          } }, spec.confirmLabel || 'Next')))
      return { box, focus: () => look.input.focus() }
    }
    if (spec.kind === 'signin') return signinBox(id, spec, answer)
    if (spec.kind === 'checks') return checksBox(spec, answer)
    const tid = uid()
    const fid = uid()
    const heading = spec.title || spec.prompt || 'Claude Accounts'
    const sub = spec.title ? spec.prompt : null
    const field = h('input', { id: fid, type: spec.password ? 'password' : 'text', value: spec.value || '',
      placeholder: spec.placeholder || '', autocomplete: 'off', spellcheck: 'false', 'aria-label': heading })
    const err = h('div', { class: 'err', 'aria-live': 'polite', text: spec.error || '' })
    const box = h('div', { class: 'dialog ask-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(() => answer({ cancel: true })),
      h('div', null, h('h3', { id: tid, text: heading }), sub ? h('p', { text: sub }) : null),
      h('div', { class: 'field' }, field, err),
      h('div', { class: 'actions' },
        h('button', { class: 'btn ghost', onclick: () => answer({ cancel: true }) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => answer({ value: field.value }) }, 'OK')))
    return { box, focus: () => { field.focus(); field.select() } }
  }

  function showAsk(id, spec) {
    if (!spec || typeof spec !== 'object') return
    const open = askPop(id)
    if (open) { if (open.update && !open.done) open.update(spec); return }
    let pop = null
    let answered = false
    const answer = (data) => {
      if (answered || !pop) return
      answered = true
      send('answer', Object.assign({ id }, data))
      settle(pop, !!(data.cancel || data.closed))
    }
    const built = buildAsk(id, spec, answer)
    const top = stack[stack.length - 1]
    const o = { askId: id, cancel: built.cancel || (() => answer({ cancel: true })), sticky: !!built.sticky }
    pop = top && top.askId && top.done ? swapPop(top, built.box, o) : openPop(built.box, o)
    pop.update = built.update || null
    if (built.focus) built.focus()
  }
  function settle(pop, atOnce) {
    if (pop.done) return
    pop.done = true
    if (atOnce) { closePop(pop); return }
    pop.box.classList.add('waiting')
    pop.timer = setTimeout(() => closePop(pop), 400)
  }

  function noticeEl(o) {
    const tone = o.tone === 'bad' || o.tone === 'warn' ? o.tone : 'info'
    const buttons = (o.buttons || []).filter(Boolean)
    return h('div', Object.assign({ class: 'notice ' + tone + (o.onClose ? '' : ' no-x') + (o.cls ? ' ' + o.cls : '') }, o.attrs),
      h('span', { class: 'i' }, icon(o.icon || (tone === 'info' ? 'info' : 'alert'), 'sm')),
      h('div', { class: 'notice-body' }, o.body || h('div', { class: 'notice-text', text: String(o.text || '') })),
      o.onClose ? h('button', { class: 'icon-btn notice-x', 'data-fk': o.closeFk, title: 'Close', 'aria-label': 'Close this notice', onclick: o.onClose }, icon('x', 'sm')) : null,
      buttons.length ? h('div', { class: 'notice-actions' }, buttons.map((b, i) =>
        h('button', { class: 'btn sm ' + (b.kind || (i === 0 ? 'primary' : 'ghost')) + (b.cls ? ' ' + b.cls : ''), 'data-fk': b.fk, title: b.title, 'aria-label': b.aria,
          onclick: b.onclick }, b.icon ? icon(b.icon, 'sm') : null, b.icon ? h('span', { class: 'btn-text', text: b.label }) : b.label))) : null)
  }

  const NOTE_MS = 12000
  let noteStack = null
  function showNote(n) {
    if (!n || typeof n.id !== 'number' || (noteStack && noteStack.querySelector('[data-note="' + n.id + '"]'))) return
    if (!noteStack) { noteStack = h('div', { class: 'note-stack', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(noteStack) }
    const buttons = Array.isArray(n.buttons) ? n.buttons : []
    const done = (label) => { dropNote(n.id); send('note', { id: n.id, label }) }
    const el = noticeEl({ tone: n.tone === 'error' ? 'bad' : n.tone === 'warn' ? 'warn' : 'info', text: n.text, cls: 'note', attrs: { 'data-note': String(n.id) },
      buttons: buttons.map((b) => ({ label: String(b), onclick: () => done(b) })), onClose: () => done(null) })
    noteStack.appendChild(el)
    if (!buttons.length) setTimeout(() => { if (el.isConnected) done(null) }, NOTE_MS)
  }
  function dropNote(id) {
    const el = noteStack && noteStack.querySelector('[data-note="' + id + '"]')
    if (el) el.remove()
  }

  function openEdit(a) {
    const tid = uid()
    const look = lookForm({ name: a.name, label: a.label, color: a.color, icon: a.icon })
    const save = () => {
      const v = look.values()
      if (!v.label || v.label.length > 40) { look.err.textContent = 'Enter 1–40 characters.'; look.input.focus(); return }
      send('edit', { name: a.name, label: v.label, icon: v.icon, color: v.color })
      closeEdit()
    }
    showDialog(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      h('div', { class: 'dlg-head' }, look.preview,
        h('div', null, h('h3', { id: tid, text: 'Edit account' }),
          h('p', { text: 'Changes how “' + a.name + '” appears in VS Code. The Claude account itself isn’t changed.' }))),
      look.fields,
      h('div', { class: 'actions' },
        h('button', { class: 'btn ghost', onclick: closeEdit }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: save }, 'Save'))))
    look.input.focus()
    look.input.select()
  }
  function requestSwitch(a) {
    const live = (state.accounts || []).find((x) => x.active)
    const other = pref('confirmOrgSwitch') && live && live.orgId && a.orgId && live.orgId !== a.orgId
    if (!other) { send('switch', { name: a.name }, 'switch:' + a.name); return }
    orgSwitchDialog(a)
  }

  function orgSwitchDialog(a) {
    const tid = uid()
    const dontAsk = h('input', { type: 'checkbox', id: 'org-dont-ask' })
    const go = () => {
      send('switch', { name: a.name, confirmed: true, dontAsk: dontAsk.checked }, 'switch:' + a.name)
      closeEdit()
    }
    const box = h('div', { class: 'dialog org-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
      xBtn(closeEdit),
      h('div', { class: 'dlg-head' }, avatar(a, 'avatar lg'),
        h('div', null, h('h3', { id: tid, text: a.label + ' is in another organization' }))),
      h('p', { class: 'org-why' },
        'Chats that continue there can’t use Claude’s earlier thinking or cache, so the whole chat is read again and uses more tokens. ',
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); send('learnMore') } }, 'Learn more')),
      h('label', { class: 'check', for: 'org-dont-ask' }, dontAsk, h('span', { text: 'Don’t ask again' })),
      h('div', { class: 'actions' },
        h('button', { class: 'btn ghost', onclick: closeEdit }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: go }, icon('swap', 'sm'), 'Switch')))
    showDialog(box)
    box.querySelector('.btn.primary').focus()
  }

  function openPinPanel(name) {
    const box = h('div', { class: 'dialog pin-panel', role: 'dialog', 'aria-modal': 'true' })
    const pop = showDialog(box, { refresh: () => draw() })
    let drawn = ''
    const draw = () => {
      const a = accountByName(name)
      if (!a) { closePop(pop); return }
      const { chats, folders } = pinsOf(name)
      const ok = pinningOk(a)
      const left = a.pinning ? loginLeft(a.pinning.expiresAt) : null
      const movable = ((state && state.accounts) || []).some((x) => x.name !== name && pinningOk(x))
      const sig = JSON.stringify([a.label, a.email, a.color, a.icon, a.name, a.pinning || null, 'pinning' in a, left, chats, folders, movable, !!a.pinningOnly, !!a.needsLogin])
      if (sig === drawn) return
      drawn = sig
      const had = box.contains(document.activeElement) ? keyOf(document.activeElement) : null
      const tid = uid()
      box.setAttribute('aria-labelledby', tid)
      const hasField = 'pinning' in a
      const loginBox = null
      const moveBtn = (what, label, key) => h('button', { class: 'btn ghost sm', 'data-fk': key, disabled: movable ? null : true,
        title: movable ? 'Move to another account' : 'No other account can take it',
        'aria-label': 'Move ' + label + ' to another account', onclick: () => movePinDialog(what, label, name) }, 'Move')
      const unpinBtn = (fn, label, key) => h('button', { class: 'btn soft-danger sm', 'data-fk': key, 'aria-label': 'Unpin ' + label, onclick: fn }, 'Unpin')
      const rows = [
        ...chats.map((c) => {
          const title = c.title || 'Untitled chat'
          return h('div', { class: 'pp-row' + (c.waiting ? ' waiting' : '') },
            h('span', { class: 'pp-kind', 'aria-hidden': 'true' }, icon(c.terminal ? 'terminal' : 'chat', 'sm')),
            h('div', { class: 'grow' }, h('span', { class: 't', title, text: title }),
              c.waiting ? null : h('span', { class: 's', text: [c.terminal ? 'Terminal chat' : 'Chat', c.running === true ? 'running now' : c.running === false ? 'not open' : null,
                c.ready === false ? 'its login isn’t ready' : null].filter(Boolean).join(' · ') })),
            h('div', { class: 'row-btns' },
              c.waiting ? null : moveBtn({ id: c.id }, title, 'pp:move:' + c.id),
              unpinBtn(() => send('unpinChat', { id: c.id }), title, 'pp:unpin:' + c.id)),
            c.waiting ? waitStrip(c, 'pp:reopen:' + c.id) : null)
        }),
        ...folders.map((p) => h('div', { class: 'pp-row' },
          h('span', { class: 'pp-kind', 'aria-hidden': 'true' }, icon('folder', 'sm')),
          h('div', { class: 'grow' }, h('span', { class: 't path', title: p.folder, text: p.folder }),
            h('span', { class: 's', text: 'Folder' + (p.here ? ' · this window' : '') + (p.ready === false ? ' · its login isn’t ready' : '') })),
          h('div', { class: 'row-btns' }, moveBtn({ folder: p.folder }, folderName(p.folder), 'pp:move:' + p.folder),
            unpinBtn(() => send('unpin', { folder: p.folder }), p.folder, 'pp:unpin:' + p.folder)))),
      ]
      box.replaceChildren(...[
        xBtn(() => closePop(pop)),
        h('div', { class: 'dlg-head' }, avatar(a, 'avatar lg'),
          h('div', null, h('h3', { id: tid }, 'Pinning for ' + a.label), h('p', { text: a.email || a.name }))),
        loginBox,
        h('div', { class: 'pp-section' },
          h('div', { class: 'pp-head', text: rows.length ? 'Pinned to ' + a.label + ' (' + rows.length + ')' : 'Nothing pinned yet' }),
          rows.length ? h('div', { class: 'pp-list' }, rows)
            : h('p', { class: 'pp-empty', text: 'Pin a chat or a folder to run it on ' + a.label + ', whichever account is active.' })),
        h('div', { class: 'actions' },
          h('button', { class: 'btn ghost', 'data-fk': 'pp:folder', onclick: () => send('pin', { name }) }, icon('folder', 'sm'), 'Pin a folder'),
          h('button', { class: 'btn primary', 'data-fk': 'pp:chat', onclick: () => send('pinChat', { name }) }, icon('chat', 'sm'), 'Pin a chat')),
      ].filter(Boolean))
      fitActions(box)
      if (had) restoreFocus({ el: null, key: had })
      if (had && !box.contains(document.activeElement)) { const b = box.querySelector('.actions .btn.primary'); if (b) b.focus({ preventScroll: true }) }
    }
    draw()
    const first = box.querySelector('.actions .btn.primary')
    if (first) first.focus()
  }

  function movePinDialog(what, label, from) {
    const ready = state && Array.isArray(state.pinReady) ? state.pinReady : null
    const options = ((state && state.accounts) || []).filter((x) => x.name !== from && pinningOk(x) && (!ready || ready.includes(x.name)))
    if (!options.length) {
      const box = confirmBox({ title: 'Move “' + label + '”', message: 'No other account can take it right now. An account can take it once its login works and its pass is ready.',
        buttons: ['OK'], cancel: false }, () => closePop(pop))
      const pop = showDialog(box)
      return
    }
    const items = options.map((x) => ({ label: x.label, description: x.email || '', account: x.name }))
    const p = pickBox({ title: 'Move “' + label + '”', placeholder: 'To which account?' }, items,
      (it) => { closePop(pop); send('movePin', Object.assign({ to: it.account }, what)) }, () => closePop(pop))
    const pop = showDialog(p.box)
    p.focus()
  }

  function reopenNowDialog(c) {
    const box = confirmBox({ title: 'Reopen “' + (c.title || 'this chat') + '” now?',
      message: 'Claude is still replying in this chat. Reopening now stops the reply, and the work in progress will be interrupted.',
      buttons: ['Reopen now'] }, (d) => { closePop(pop); if (d) send('reopenNow', { id: c.id }) })
    const pop = showDialog(box)
    box.querySelector('.actions .btn.primary').focus()
  }

  const ANY_CARD = '.results .card, .results .lrow'
  const NO_CARD = '.accounts .empty'
  const TOUR_ALL = [
    { id: 'cards', title: 'Your accounts',
      sel: ANY_CARD, text: 'Each card shows an account’s limits as they change; point at its name for how long its logins last. The highlighted one is the active account: the one Claude Code is using now.',
      alt: [{ sel: NO_CARD, text: 'Every account you save gets a card here. It shows the limits as they change, and the highlighted one is the account Claude Code is using now.' }] },
    { id: 'add', title: 'Add an account', sel: '.toolbar [data-fk="add"]',
      text: 'Sign in to another Claude account and it joins your list. You can also bring in an account from another PC here.' },
    { id: 'switch', title: 'Switch in a click',
      sel: '.switch-btn:not(.active-mark), .l-switch:not(.active-mark):not(.signin-btn)', text: 'Open chats carry on with the new account from their next message. No reload, nothing lost.',
      alt: [{ sel: '.switch-btn.active-mark, .l-switch.active-mark', text: 'The account in use says Active. Once you have two accounts, every other card has a Switch button, and open chats carry on with it from their next message.' },
        { sel: '.toolbar [data-fk="add"]', text: 'Add a second account and each card gets a Switch button. Open chats carry on with the new account from their next message, and nothing is lost.' }] },
    { id: 'plan', only: 'update', title: 'Plan at a glance',
      sel: '.results .plan-badge', text: 'Free, Pro, Max, Ultra or Team. The status bar also shows how many days each login has left.',
      alt: [{ sel: NO_CARD, text: 'Each card shows its account’s plan: Free, Pro, Max, Ultra or Team. The status bar also shows how many days each login has left.' }] },
    { id: 'session', title: 'Start a session early',
      sel: '.card .icon-btn.start', text: 'The play button starts an account’s 5-hour session now, without switching to it, so it resets sooner. Keep alive, in its menu, does this for you.',
      alt: [{ sel: ANY_CARD, text: 'Once you have another account, a play button here starts its 5-hour session now, without switching to it, so it resets sooner.' },
        { sel: NO_CARD, text: 'Each card gets a play button that starts its account’s 5-hour session now, without switching to it, so it resets sooner.' }] },
    { id: 'switches', title: 'Remote Control and Artifacts',
      sel: '.card .card-foot .toggle', text: 'Two switches on each card. Turn Remote Control, or Artifacts (publishing to claude.ai), off for one account only.',
      alt: [{ sel: ANY_CARD, text: 'Each card has a Remote Control switch and an Artifacts switch (publishing to claude.ai), so you can turn either off for one account only. They can be hidden in Settings.' },
        { sel: NO_CARD, text: 'Each card has a Remote Control switch and an Artifacts switch (publishing to claude.ai), so you can turn either off for one account only.' }] },
    { id: 'pinbtn', only: 'update', title: 'Each account’s pins',
      sel: '.grid .pin-btn', text: 'The blue pin opens what’s pinned to the account. The number counts its pinned chats and folders.',
      alt: [{ sel: '.results .lrow [data-menu^="actions:"]', text: 'In the list, open an account’s three dots and choose Pins to see what’s pinned to it.' },
        { sel: NO_CARD, text: 'Each card gets a blue pin. It opens what’s pinned to that account, and counts its pinned chats and folders.' }] },
    { id: 'pins', title: 'Pin chats and folders',
      sel: '.tools .t-pins', text: 'Give one chat, or every window of a folder, an account of its own, while the rest follow your switches.',
      alt: [{ sel: '.pins .section-head .btn', text: 'Give every window of a folder an account of its own, while the rest follow your switches. Once you have an account, you can pin a single chat too.' }] },
    { id: 'auto', title: 'Never stuck at limits', sel: '.ac-steps',
      text: 'When a chat hits its limit, it can switch account or wait for the reset, then carry on by itself.' },
    { id: 'remote', title: 'Remote access', sel: '.toolbar .remote-btn',
      text: 'See your chats, answer Claude and switch accounts from your phone, tablet or laptop. Set it up here; there is nothing to install on the other device.' },
    { id: 'log', title: 'The activity log', sel: '.toolbar .log-btn',
      text: 'Every switch and why, the chats that hit a limit, and what auto-continue did. After you have been away, a short note says what happened.' },
    { id: 'view', title: 'Your view',
      sel: '.tools .t-sort', text: 'Search, filter and sort your accounts here, and drag them into your own order. The buttons beside it make the cards compact, or show a list.',
      alt: [{ sel: '.tools .view-toggle', text: 'Show your accounts as cards or a list, roomy or compact. From four accounts up, search, filter, sort and your own order appear here too.' },
        { sel: '.accounts .section-head', text: 'Once you have accounts, buttons here show them as cards or a list, roomy or compact. From four accounts up, you can also search, filter, sort and set your own order.' }] },
    { id: 'settings', only: 'update', title: 'Make it yours', sel: '[data-menu="settings:x"]',
      text: 'Choose what the cards and the status bar show, check that everything works, and take this tour again from here any time.' },
  ]
  const TOUR = TOUR_ALL.filter((t) => !t.only)

  function exampleWorld(real, t) {
    const H = 3600000
    const D = 24 * H
    const lim = (percent, ms) => ({ percent, resetsAt: new Date(t + ms).toISOString() })
    const acct = (name, label, icon, color, email, plan, { main, pin, ...o }) => Object.assign({
      name, label, icon, color, email, org: null, orgId: 'org-' + name, active: false, mostRoom: false, needsLogin: false,
      remoteOff: false, artifactsOff: false, starting: false, keepAlive: false, context: null, plan,
      session: null, weekly: null, scoped: null, noSession: false, fetchedAtMs: t - 2 * 60000, windowLogin: null, extra: null,
    }, o, { loginExpiresAt: t + main * D, pinning: { expiresAt: t + pin * D } })
    const accounts = [
      acct('ex-studio', 'Studio', 'briefcase', 'blue', 'studio@home.example', 'Max',
        { active: true, main: 21, pin: 25, session: lim(37, 2.5 * H), weekly: lim(48, 2 * D + 6 * H), scoped: Object.assign(lim(30, 2 * D + 6 * H), { model: 'Fable' }), pinCount: 0 }),
      acct('ex-side', 'Side project', 'rocket', 'purple', 'side@projects.example', 'Pro',
        { main: 14, pin: 9, session: lim(12, 4 * H), weekly: lim(23, 6 * D), pinCount: 1 }),
      acct('ex-desk', 'Team desk', 'organization', 'green', 'desk@team.example', 'Team Max',
        { main: 20, pin: 12, session: lim(54, 1.5 * H), weekly: lim(38, 3 * D), pinCount: 1 }),
      acct('ex-lab', 'Research', 'telescope', 'teal', 'lab@research.example', 'Ultra',
        { main: 18, pin: 22, noSession: true, weekly: lim(61, 5 * D), scoped: Object.assign(lim(42, 5 * D), { model: 'Fable' }), pinCount: 0 }),
    ]
    const folder = '/projects/example-site'
    const features = real && real.features ? real.features : { artifacts: true, spareLogin: true, startSession: true, context: true, transfer: true, autoContinue: true, keepAlive: true }
    return {
      now: t, registryError: null, duplicates: [], edition: (real && real.edition) || 'main', version: (real && real.version) || '', tracking: true, updating: false,
      features, live: { email: accounts[0].email, saved: true, label: accounts[0].label },
      window: { folder, pinnedTo: null, pinnedLabel: null, needsPinning: null },
      accounts,
      pins: [{ folder, name: 'ex-side', label: 'Side project', here: false, ready: true }],
      chatPins: [{ id: 'ex-chat', name: 'ex-desk', label: 'Team desk', title: 'Draft the launch notes', ready: true, waiting: false }],
      thisChat: null, autoContinue: { mode: 'switch', pick: 'room', order: [], early: null, pinned: 'move', waiting: [] },
      prefs: {}, welcome: null, checklist: null, remote: (real && real.remote) || null, example: true,
    }
  }
  function fewAccounts() { return ((state && state.accounts) || []).length < 2 }

  function enterExamples() {
    const own = (state && state.accounts) || []
    ex = { state, receivedAt, lastJson, lastShape, busy: new Set(busy), find: Object.assign({}, find), collapsed: new Set(collapsed),
      scrollY: window.scrollY, held: null, heldAt: 0,
      mark: 'Example accounts, shown for this tour. ' + (own.length ? 'Your account is back when it ends.' : 'They go when it ends.'),
      lead: 'These are example accounts, only for this tour. ' + (own.length ? 'Your own account is back when it ends. ' : 'They go when it ends. ') }
    busy.clear()
    Object.assign(find, { q: '', sort: 'order', filter: 'all', searchOpen: false })
    collapsed.clear()
    state = exampleWorld(state, Date.now())
    receivedAt = Date.now()
    lastJson = ''
    lastShape = ''
    lastLive = null
    cvEnd()
    app.inert = true
    swapping = true
    try { renderSafely() } finally { swapping = false }
    window.scrollTo(0, 0)
  }

  function leaveExamples() {
    const e = ex
    ex = null
    app.inert = false
    busy.clear()
    if (e.held) {
      state = e.held
      receivedAt = e.heldAt
      lastJson = ''
      lastShape = ''
    } else {
      state = e.state
      receivedAt = e.receivedAt
      lastJson = e.lastJson
      lastShape = e.lastShape
      e.busy.forEach((k) => busy.add(k))
    }
    Object.assign(find, e.find)
    collapsed.clear()
    e.collapsed.forEach((k) => collapsed.add(k))
    lastLive = null
    cvEnd()
    swapping = true
    try { renderSafely() } finally { swapping = false }
    window.scrollTo(0, e.scrollY)
  }

  let tour = null
  let welcomed = false

  function welcomeArt() {
    return h('div', { class: 'welcome-art', 'aria-hidden': 'true' },
      window.__LOGO__ ? h('img', { class: 'wa-logo', src: window.__LOGO__, alt: '' }) : null,
      h('span', { class: 'wa a' }, icon('swap')), h('span', { class: 'wa b' }, icon('chat')), h('span', { class: 'wa c' }, icon('pin')))
  }

  function maybeWelcome() {
    const w = state && state.welcome
    if (welcomed || !w || stack.length || menu) return
    welcomed = true
    const done = (toured) => send('welcomeDone', { kind: w.kind, version: w.version || null, toured })
    const take = (steps, examples) => { closeEdit(); done(true); setTimeout(() => startTour(steps, examples), 180) }
    const skip = () => { closeEdit(); done(false) }
    const tid = uid()
    let box
    if (w.kind === 'update') {
      const items = Array.isArray(w.items) ? w.items : []
      const steps = TOUR_ALL.filter((t) => items.some((i) => i.step === t.id))
      box = h('div', { class: 'dialog welcome welcome-update', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
        xBtn(skip),
        welcomeArt(),
        h('div', { class: 'welcome-badge', text: 'Updated to ' + (w.version || 'a new version') }),
        h('h3', { id: tid, text: 'What’s new' }),
        h('ul', { class: 'whats-new' }, items.map((i) => h('li', { title: i.text || null },
          h('span', { class: 'wn-ico', 'aria-hidden': 'true' }, icon(i.icon || 'check', 'sm')),
          h('span', { class: 'wn-title', text: i.title })))),
        h('div', { class: 'actions' },
          h('button', { class: 'btn ghost', onclick: skip }, 'Got it'),
          steps.length ? h('button', { class: 'btn primary', onclick: () => take(steps) }, 'Show me', h('span', { class: 'btn-note', text: '30 sec' })) : null))
    } else {
      box = h('div', { class: 'dialog welcome', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': tid },
        xBtn(skip),
        welcomeArt(),
        h('h3', { id: tid, text: 'Welcome to Switcher for Claude Code' }),
        h('p', { class: 'welcome-text', text: 'Keep all your Claude accounts in one place. See every account’s limits, switch in a click, ' +
          'give folders and chats their own account, and keep chats going when a limit hits.' }),
        state.checklist ? h('div', { class: 'welcome-steps' }, h('div', { class: 'ws-title', text: 'Three steps to get going' }), checklistList(false)) : null,
        h('div', { class: 'actions' },
          h('button', { class: 'btn ghost', onclick: skip }, 'Skip'),
          h('button', { class: 'btn primary', onclick: () => take(TOUR, true) }, 'Take the tour', h('span', { class: 'btn-note', text: '2 min' }))),
        fewAccounts() ? h('p', { class: 'welcome-foot welcome-ex', text: 'The tour shows example accounts while it runs, so you can see each feature at work.' }) : null,
        h('p', { class: 'welcome-foot', text: 'You can take it later from the ⚙ menu.' }))
    }
    showDialog(box, { cancel: skip })
    const first = box.querySelector('.btn.primary') || box.querySelector('.btn.ghost')
    if (first) first.focus()
  }

  function startTour(steps, examples) {
    endTour()
    closeMenu(false)
    const layer = h('div', { class: 'tour', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Tour' })
    const spot = h('div', { class: 'tour-spot', 'aria-hidden': 'true' })
    const tip = h('div', { class: 'tour-tip', role: 'document' })
    layer.append(spot, tip)
    document.body.append(layer)
    tour = { steps: steps.slice(), at: 0, layer, spot, tip }
    if (examples === true && view !== 'log' && fewAccounts()) enterExamples()
    tourGo(0, 1)
  }

  function tourPlace(step) {
    const places = [{ sel: step.sel, text: step.text }].concat(step.alt || [])
    for (let k = 0; k < places.length; k++) {
      const el = app.querySelector(places[k].sel)
      if (!el) continue
      const r = el.getBoundingClientRect()
      if (r.width && r.height) return { el, text: (ex && k === 0 && step.id === 'cards' ? ex.lead : '') + places[k].text, second: k > 0 }
    }
    return null
  }
  const tourTarget = (step) => { const p = tourPlace(step); return p ? p.el : null }

  function tourGo(i, dir) {
    if (!tour) return
    const d = dir || (i >= tour.at ? 1 : -1)
    while (i >= 0 && i < tour.steps.length && !tourTarget(tour.steps[i])) i += d
    if (i >= tour.steps.length) { endTour(); return }
    if (i < 0) return
    tour.at = i
    tour.side = null
    tourTarget(tour.steps[i]).scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' })
    drawTip()
    placeTour()
    setTimeout(placeTour, 300)
  }

  function drawTip() {
    const t = tour
    const shown = t.steps.filter((s) => tourTarget(s))
    const n = shown.indexOf(t.steps[t.at]) + 1
    const last = !t.steps.slice(t.at + 1).some((s) => tourTarget(s))
    const step = t.steps[t.at]
    const place = tourPlace(step)
    t.shown = place.text
    t.tip.replaceChildren(
      h('div', { class: 'tour-head' }, h('span', { class: 'tour-meta' }, h('span', { class: 'tour-count', text: n + ' of ' + shown.length }),
        ex ? h('span', { class: 'tour-ex', text: 'Example accounts' }) : null),
        h('button', { class: 'icon-btn', title: 'End the tour', 'aria-label': 'End the tour', onclick: endTour }, icon('x', 'sm'))),
      h('strong', { class: 'tour-title', text: step.title }),
      h('p', { class: 'tour-text', text: place.text }),
      h('div', { class: 'tour-dots', 'aria-hidden': 'true' }, shown.map((s, k) => h('i', { class: k === n - 1 ? 'on' : null }))),
      h('div', { class: 'tour-actions' },
        n > 1 ? h('button', { class: 'btn ghost sm', onclick: () => tourGo(t.at - 1, -1) }, 'Back') : h('span'),
        h('button', { class: 'btn primary sm', onclick: () => tourGo(t.at + 1, 1) }, last ? 'Done' : 'Next')))
    const next = t.tip.querySelector('.btn.primary')
    if (next) next.focus({ preventScroll: true })
  }

  function placeTour() {
    if (!tour) return
    const place = tourPlace(tour.steps[tour.at])
    if (!place) { tourGo(tour.at, 1); return }
    if (place.text !== tour.shown) drawTip()
    const r = place.el.getBoundingClientRect()
    const pad = 6
    Object.assign(tour.spot.style, { left: (r.left - pad) + 'px', top: (r.top - pad) + 'px',
      width: (r.width + pad * 2) + 'px', height: (r.height + pad * 2) + 'px' })
    const vw = document.documentElement.clientWidth
    const vh = document.documentElement.clientHeight
    const tip = tour.tip
    const w = Math.min(300, vw - 24)
    tip.style.width = w + 'px'
    const ht = tip.offsetHeight
    const gap = pad + 12
    const spot = { left: r.left - pad, right: r.right + pad, top: r.top - pad, bottom: r.bottom + pad }
    const at = {
      below: { top: r.bottom + gap, left: r.left + r.width / 2 - w / 2 },
      above: { top: r.top - gap - ht, left: r.left + r.width / 2 - w / 2 },
      right: { top: r.top + r.height / 2 - ht / 2, left: spot.right + 12 },
      left: { top: r.top + r.height / 2 - ht / 2, left: spot.left - 12 - w } }
    const clear = (s) => {
      const p = at[s]
      const top = Math.max(8, Math.min(p.top, vh - ht - 8))
      const left = Math.max(12, Math.min(p.left, vw - w - 12))
      const apart = left + w <= spot.left || left >= spot.right || top + ht <= spot.top || top >= spot.bottom
      return apart && Math.abs(top - p.top) < 1 + (s === 'right' || s === 'left' ? ht : 0) ? { top, left } : null
    }
    const order = ['below', 'above', 'right', 'left']
    if (tour.side) order.unshift(tour.side)
    let side = order.find((s) => clear(s))
    if (!side) {
      if (r.height + gap + ht + 24 <= vh && Math.abs(r.top - 14) > 1) {
        const y = window.scrollY
        window.scrollBy({ top: r.top - 14, behavior: 'instant' })
        if (window.scrollY !== y) { placeTour(); return }
      }
      side = 'below'
    }
    tour.side = side
    const spotAt = clear(side) || { top: Math.max(8, Math.min(at[side].top, vh - ht - 8)), left: Math.max(12, Math.min(at[side].left, vw - w - 12)) }
    tip.style.left = spotAt.left + 'px'
    tip.style.top = spotAt.top + 'px'
  }

  function endTour() {
    if (!tour) return
    const t = tour
    tour = null
    t.layer.classList.add('closing')
    setTimeout(() => t.layer.remove(), 150)
    if (ex) leaveExamples()
  }

  window.addEventListener('resize', () => placeTour())
  window.addEventListener('scroll', () => placeTour(), { passive: true })

  const CV_BOXES = '.card, .banner, .pin-row, .ac-row, .empty, .getting-started'
  const CV_OUT = 100
  const CV_IN = 200
  const CV_TIME = 310
  const docEl = document.documentElement
  let cvLocal = null
  let cvAnim = null
  let cvPending = false

  function compactWanted() { return cvLocal ? cvLocal.on : pref('compact') === true }
  function reducedMotion() {
    return document.body.classList.contains('vscode-reduce-motion') ||
      (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  }
  function paintCompactButton(btn) {
    const on = compactWanted()
    const what = on ? 'Comfortable view' : 'Compact view'
    btn.setAttribute('aria-pressed', String(on))
    btn.title = what
    btn.setAttribute('aria-label', 'Compact view')
    btn.replaceChildren(icon(on ? 'unfold' : 'fold', 'sm'))
    return btn
  }
  function compactButton() {
    return paintCompactButton(h('button', { class: 'btn soft tool-btn icon-only cv-toggle', 'data-fk': 'compactView', onclick: () => toggleCompact() }))
  }
  function toggleCompact() {
    const on = !compactWanted()
    cvLocal = { on, at: Date.now() }
    send('setting', { key: 'compact', value: on })
    app.querySelectorAll('.cv-toggle').forEach(paintCompactButton)
    if (!reducedMotion() && pref('listView') !== true) { cvStart(on); return }
    cvEnd()
    docEl.classList.toggle('compact-view', on)
    fitBadges()
  }

  function cvMeasure(boxes) {
    return boxes.map((el) => {
      const box = el.getBoundingClientRect()
      let bottom = box.top
      for (const c of el.children) {
        if (getComputedStyle(c).position === 'absolute') continue
        const r = c.getBoundingClientRect()
        if (r.height) bottom = Math.max(bottom, r.bottom)
      }
      return { h: box.height, e: bottom - box.top }
    })
  }
  const easeInOut = (k) => (p) => (p < 0.5 ? Math.pow(2 * p, k) / 2 : 1 - Math.pow(2 - 2 * p, k) / 2)
  const easeOut = (k) => (p) => 1 - Math.pow(1 - p, k)
  const order = (k) => Math.min(60, Math.max(3, k))

  function cvStart(on) {
    const start = performance.now()
    const prev = cvAnim
    if (prev) cancelAnimationFrame(prev.raf)
    const boxes = [...app.querySelectorAll(CV_BOXES)]
    const from = boxes.map((el) => el.getBoundingClientRect().height)
    const was = docEl.classList.contains('compact-view')
    const cvo = prev ? prev.cvo : was ? 1 : 0
    const opacity = prev ? prev.opacity : 1
    for (const el of prev ? prev.boxes : boxes) { el.style.removeProperty('height'); el.style.removeProperty('min-height') }
    docEl.style.removeProperty('--cvo')
    const now = cvMeasure(boxes)
    docEl.classList.toggle('compact-view', on)
    fitFoot()
    const then = cvMeasure(boxes)
    docEl.classList.toggle('compact-view', was)
    fitFoot()
    const swap = was !== on
    const tf = swap ? opacity * CV_OUT : 0
    const a = tf / CV_TIME
    let m = 1
    let n = 0
    boxes.forEach((el, i) => {
      const s = from[i]
      const to = then[i].h
      if (to < s - 0.5) m = Math.min(m, (s - now[i].e) / (s - to))
      else if (to > s + 0.5) n = Math.max(n, (then[i].e - s) / (to - s))
    })
    const kIn = a > 0 && m < 0.5 ? (m > 0 ? Math.log(2 * 0.9 * m) / Math.log(2 * a) : 60) : 3
    const kOut = a > 0 && n > 0 ? (n < 1 ? Math.log(0.9 * (1 - n)) / Math.log(1 - a) : 60) : 3
    cvAnim = { on, swap, tf, start, boxes, from, to: then.map((x) => x.h),
      shrink: easeInOut(order(kIn)), grow: easeOut(order(kOut)), k: [order(kIn), order(kOut)], m, n,
      cvo0: cvo, cvo, opacity0: opacity, opacity, raf: 0 }
    for (const el of boxes) el.style.minHeight = '0px'
    docEl.classList.add('cv-anim')
    cvFrame()
  }
  function cvFrame() {
    const A = cvAnim
    if (!A) return
    const t = performance.now() - A.start
    const p = Math.min(1, t / CV_TIME)
    if (A.swap && t >= A.tf && docEl.classList.contains('compact-view') !== A.on) {
      docEl.classList.toggle('compact-view', A.on)
      fitFoot()
      fitBadges()
    }
    A.opacity = A.swap && t < A.tf ? A.opacity0 * (1 - t / A.tf) : Math.min(1, (A.swap ? 0 : A.opacity0) + (t - A.tf) / CV_IN)
    A.cvo = A.cvo0 + ((A.on ? 1 : 0) - A.cvo0) * (A.on ? A.shrink : A.grow)(p)
    docEl.style.setProperty('--cv-o', A.opacity.toFixed(3))
    docEl.style.setProperty('--cvo', A.cvo.toFixed(4))
    A.boxes.forEach((el, i) => {
      const f = A.from[i]
      const to = A.to[i]
      el.style.height = (f + (to - f) * (to < f ? A.shrink : A.grow)(p)).toFixed(2) + 'px'
    })
    if (p >= 1 && A.opacity >= 1) cvEnd()
    else A.raf = requestAnimationFrame(cvFrame)
  }
  function cvEnd() {
    const A = cvAnim
    if (!A) return
    cancelAnimationFrame(A.raf)
    cvAnim = null
    if (docEl.classList.contains('compact-view') !== A.on) { docEl.classList.toggle('compact-view', A.on); fitFoot() }
    docEl.classList.remove('cv-anim')
    docEl.style.removeProperty('--cv-o')
    docEl.style.removeProperty('--cvo')
    for (const el of A.boxes) { el.style.removeProperty('height'); el.style.removeProperty('min-height') }
    fitBadges()
    if (cvPending) { cvPending = false; requestAnimationFrame(() => renderSafely()) }
  }

  let view = 'accounts'
  let logBox = null
  let logFilter = 'all'
  let logShow = 60
  let away = null
  let awayDots = null

  const LOG_FILTERS = [['all', 'Everything'], ['auto', 'Automatic only'], ['switch', 'Switches'], ['chat', 'Chats'], ['phone', 'From another device']]
  const LIMIT_WORDS = { session: '5-hour limit', weekly: 'weekly limit', model: 'weekly limit for that model' }
  const txt = (v) => (typeof v === 'string' ? v : '')
  const qt = (t) => '“' + txt(t || 'a chat') + '”'
  const poss = (l) => l + '’s'
  const timeOnly = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/s?([AP])M$/i, (m, x) => ' ' + x.toLowerCase() + 'm')
  const who = (e, k) => txt(e[k + 'Label']) || txt(e[k]) || 'another account'
  const lim = (e) => LIMIT_WORDS[e.limit] || 'usage limit'
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many)

  function span(ms) {
    const m = Math.max(1, Math.round(ms / 60000))
    if (m < 60) return m + ' min'
    const hr = Math.floor(m / 60)
    if (hr >= 48) return Math.round(hr / 24) + ' days'
    if (hr >= 10) return Math.round(m / 60) + ' h'
    return hr + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '')
  }

  function switchReason(e) {
    const to = who(e, 'to')
    const used = typeof e.toUsed === 'number' ? Math.round(e.toUsed) + '% used' : ''
    if (e.by === 'autocontinue') {
      const stopped = e.chat ? qt(e.chat) + ' stopped at ' + poss(who(e, 'from')) + ' ' + lim(e) + (e.resetAt ? ' (resets ' + clockText(e.resetAt) + ')' : '') + '. ' : ''
      if (e.waited) return stopped + 'No account had room, so it waited. ' + to + ' was the first to have room again' + (used ? ': ' + used : '') + '.'
      if (e.pick === 'order') return stopped + to + ' was the first in your list with room' + (used ? ': ' + used : '') + '.'
      return stopped + to + ' had the most room' + (used ? ': ' + used : '') + '.'
    }
    if (e.by === 'early') {
      const w = e.limit === 'weekly' || e.limit === 'model'
      return who(e, 'from') + ' had used ' + (typeof e.fromUsed === 'number' ? Math.round(e.fromUsed) + '%' : 'most') + ' of its ' + (w ? LIMIT_WORDS[e.limit] : '5-hour limit') +
        (!w && e.threshold ? ', the share you set (' + e.threshold + '%)' : '') + '. ' + to + ' had room to spare' + (used ? ': ' + used : '') + '.'
    }
    return ''
  }

  function logWords(e) {
    const r = { title: '', why: '', sub: '', tag: null, needs: false, group: 'other', ic: 'info', tone: 'info', flow: null }
    const from = who(e, 'from')
    const to = who(e, 'to')
    switch (e.kind) {
      case 'switch': {
        r.group = 'switch'; r.ic = 'swap'; r.flow = { from: e.from ? { name: txt(e.from), label: from } : null, to: { name: txt(e.to), label: to } }
        const was = e.from ? ' from ' + from : ''
        const how = {
          page: ['You switched' + was + ' to ' + to + ' on the Accounts page.', 'you'],
          command: ['You switched' + was + ' to ' + to + ' with a command.', 'you'],
          roomback: ['You switched' + was + ' to ' + to + ' from the notice that it has room again.', 'you'],
          added: ['You added ' + to + ' and switched to it' + was + '.', 'you'],
          switchback: ['You pressed Switch Back, so ' + to + ' is the account again' + (e.from ? ' instead of ' + from : '') + '.', 'you'],
          hub: ['Awaydesk switched' + was + ' to ' + to + '.', null],
          seen: [e.from ? 'The account Claude Code uses changed from ' + from + ' to ' + to + '.' : 'Claude Code is using ' + to + '.', 'noticed'],
          autocontinue: e.asked
            ? ['You chose to switch' + was + ' to ' + to + (e.chat ? ' so ' + qt(e.chat) + ' could carry on' : '') + '.', 'you']
            : ['Auto-continue switched' + was + ' to ' + to + '.', 'auto'],
          early: e.asked
            ? ['You chose Switch Now' + was + ' to ' + to + '.', 'you']
            : ['Switched early' + was + ' to ' + to + ', before a limit stopped anything.', 'auto'],
        }[e.by] || ['The account changed' + was + ' to ' + to + '.', null]
        r.title = how[0]; r.tag = how[1]
        if (e.by === 'autocontinue' || e.by === 'early') r.why = switchReason(e)
        if (e.by === 'switchback') r.why = 'It undid an early switch.'
        if (e.by === 'seen') r.why = 'Something outside Switcher did this, such as a sign-in in a terminal or another program.'
        if (e.by === 'hub') r.why = 'Another program on this PC asked for it.'
        break
      }
      case 'stop':
        r.group = 'chat'; r.ic = 'alert'; r.tone = 'warn'
        r.title = qt(e.chat) + ' stopped at ' + (e.accountLabel ? poss(e.accountLabel) : 'its account’s') + ' ' + lim(e) + (e.resetAt ? ' (resets ' + clockText(e.resetAt) + ')' : '') + '.'
        if (e.lateMs) r.why = 'Found ' + span(e.lateMs) + ' after it stopped, so Switcher only asked you about it.'
        else if (e.asked) r.why = 'Auto-continue is set to Ask, so it asked you what to do.'
        break
      case 'wait':
        r.group = 'chat'; r.ic = 'hourglass'; r.tag = e.asked ? 'you' : 'auto'
        r.title = e.toLabel ? 'Waiting to continue ' + qt(e.chat) + ' on ' + e.toLabel + ' at ' + clockText(e.resetAt) + '.'
          : 'Waiting to continue ' + qt(e.chat) + ' at ' + clockText(e.resetAt) + ', when ' + poss(who(e, 'accountLabel')) + ' limit resets.'
        if (e.toLabel) r.why = 'No account had room now. ' + e.toLabel + ' is the first to have room again.'
        break
      case 'waitend': {
        r.group = 'chat'; r.ic = 'x'
        const t = {
          cancelled: ['You cancelled the wait for ' + qt(e.chat) + '.', 'you', ''],
          off: [qt(e.chat) + ' was due to continue, but it wasn’t continued.', 'auto', 'Auto-continue was set to Do nothing at that moment.'],
          moved: [qt(e.chat) + ' carried on by itself, so there was nothing to continue.', 'auto', ''],
          skipped: [qt(e.chat) + ' was left stopped.', 'auto', 'Its limit resets too far ahead to wait for (more than 24 hours)' + (e.resetAt ? ', at ' + clockText(e.resetAt) : '') + ', and no other account had room.'],
          declined: [qt(e.chat) + ' was left stopped.', 'you', 'You didn’t pick an option when Switcher asked.'],
        }[e.how] || [qt(e.chat) + ' wasn’t continued.', null, '']
        r.title = t[0]; r.tag = t[1]; r.why = t[2]
        break
      }
      case 'continue': {
        r.group = 'chat'; r.ic = 'play'; r.tag = e.asked ? 'you' : 'auto'
        const on = who(e, 'accountLabel')
        r.title = e.how === 'switched' ? 'Told ' + qt(e.chat) + ' to carry on, now on ' + on + '.'
          : e.how === 'again' ? 'Told ' + qt(e.chat) + ' to carry on again, after you let it trust Switcher’s notes.'
            : 'Told ' + qt(e.chat) + ' to carry on, because ' + poss(on) + ' limit had reset.'
        if (e.stoppedAt) r.why = 'It had been stopped since ' + clockText(e.stoppedAt) + (e.at - e.stoppedAt >= 2 * 60000 ? ' (' + span(e.at - e.stoppedAt) + ')' : '') + '.'
        const o = {
          sent: ['Sent. Waiting to see whether it picked it up.', false],
          continued: ['It went back to work.', false],
          replied: ['It answered the note instead of carrying on, so it needs you.', true],
          limited: ['It hit a limit again.', false],
          failed: ['The note didn’t get through, so it needs you.', true],
          closed: ['The chat was closed, so it couldn’t be continued. It needs you.', true],
          manual: ['It skips permission prompts, so it only takes “continue” from you.', true],
        }[e.outcome]
        if (o) { r.sub = o[0]; r.needs = o[1]; if (o[1]) r.tone = 'warn' }
        break
      }
      case 'pinmove':
        r.group = 'chat'; r.ic = 'swap'; r.tag = e.asked ? 'you' : 'auto'
        r.flow = { from: e.from ? { name: txt(e.from), label: from } : null, to: { name: txt(e.to), label: to } }
        if (e.early) {
          r.title = (e.asked ? 'You chose to move ' : 'Moved ') + qt(e.chat) + ' early from ' + from + ' to ' + to + '.'
          r.why = from + ' reached ' + (typeof e.fromUsed === 'number' ? Math.round(e.fromUsed) + '% of' : 'its share of') + ' its ' + lim(e) +
            (typeof e.threshold === 'number' ? ' (your share is ' + e.threshold + '%)' : '') + ', so it moved before anything stopped. It stays pinned to ' + to + '.'
          if (e.live) r.why += ' It carried on without restarting.'
          break
        }
        r.title = (e.asked ? 'You chose to move ' : 'Moved ') + qt(e.chat) + ' from ' + from + ' to ' + to + '.'
        r.why = 'It stopped at ' + poss(from) + ' ' + lim(e) + (e.resetAt ? ' (resets ' + clockText(e.resetAt) + ')' : '') +
          '. It is pinned, so it moved to ' + poss(to) + ' pinning login, which had room, and stays pinned there.'
        if (e.live) r.why += ' It carried on without restarting.'
        break
      case 'phone':
        r.group = 'phone'; r.ic = 'phone'
        r.title = (e.count > 1 ? plural(e.count, 'message', 'messages') + ' from another device went to ' : 'A message from another device went to ') + qt(e.chat) + '.'
        if (e.count > 1 && e.until) r.why = 'Between ' + timeOnly(e.at) + ' and ' + timeOnly(e.until) + '.'
        if (e.preview) r.sub = '“' + txt(e.preview) + '”'
        break
      case 'phonestart':
        r.group = 'phone'; r.ic = 'phone'
        r.title = 'A chat was started from another device: ' + qt(e.chat) + '.'
        r.why = 'It runs on ' + who(e, 'accountLabel') + '.'
        break
      case 'keepalive':
        r.ic = 'zap'; r.tag = 'auto'
        r.title = e.ok ? 'Keep alive started the next 5-hour window on ' + who(e, 'accountLabel') + '.' : 'Keep alive couldn’t start the next 5-hour window on ' + who(e, 'accountLabel') + '.'
        if (!e.ok) r.tone = 'warn'
        break
      case 'lastday':
        r.ic = 'login'; r.tag = 'auto'
        r.title = poss(who(e, 'accountLabel')) + ' main login was on its last day, so it swapped places with its pinning login.'
        r.why = 'Chats pinned to it carry on as before.'
        break
      case 'roomagain':
        r.ic = 'sparkle'; r.tag = 'auto'
        r.title = who(e, 'accountLabel') + ' has room again, and Switcher told you so.'
        break
      case 'seatmixup':
        r.ic = 'login'; r.tone = 'warn'
        r.title = txt(e.line) || 'After a chat moved, a pinning folder didn’t hold its own login.'
        r.why = 'Switcher changed nothing. Don’t sign in or out on these two accounts; send the Switcher’s Output lines.'
        break
      case 'onelogin':
        r.ic = 'login'; r.tag = 'auto'
        r.title = txt(e.line) || who(e, 'accountLabel') + ' has one login now.'
        r.why = 'Pinned chats run on the account’s one login now. A sealed copy of the second login is kept: Restore archived pinning logins in the settings menu puts it back.'
        break
      default:
        r.title = 'Something happened.'
    }
    return r
  }

  const inFilter = (e, f) => f === 'all' || (f === 'auto' ? logWords(e).tag === 'auto' : logWords(e).group === f)

  function dayLabel(t) {
    const d = new Date(t)
    const n = new Date(now())
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
    const diff = Math.round((start(n) - start(d)) / DAY)
    if (diff === 0) return 'Today'
    if (diff === 1) return 'Yesterday'
    return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
  }

  function openLog() {
    view = 'log'; logFilter = 'all'; logShow = 60
    if (logBox) logBox.asking = true
    send('logOpen')
    renderSafely()
    window.scrollTo(0, 0)
  }
  function closeLog() {
    view = 'accounts'; awayDots = null
    send('logClose')
    renderSafely()
    window.scrollTo(0, 0)
    const b = app.querySelector('[data-fk="log"]')
    if (b) b.focus({ preventScroll: true })
  }
  function clearLogDialog() {
    const box = confirmBox({ title: 'Clear the log?',
      message: 'This removes every entry from the list. Nothing else changes: your accounts, chats and settings stay as they are.',
      buttons: ['Clear the log'] }, (d) => { closePop(pop); if (d) { logBox = { entries: [], more: false }; send('logClear'); renderSafely() } })
    const pop = showDialog(box)
    box.querySelector('.actions .btn.primary').focus()
  }
  function logMenu() {
    return h('div', { class: 'menu', role: 'menu', 'aria-label': 'Log', tabindex: '-1' },
      h('button', { role: 'menuitem', tabindex: '-1', disabled: logBox && logBox.entries.length ? null : true, class: 'danger',
        onclick: () => { closeMenu(false); clearLogDialog() } }, icon('trash', 'sm'), 'Clear the log…'),
      h('div', { class: 'hint', text: 'Entries are kept for 30 days on this PC.' }))
  }

  function logFilterMenu() {
    const all = (logBox && logBox.entries) || []
    return h('div', { class: 'menu choices-menu filter-menu', role: 'menu', 'aria-label': 'Show in the log', tabindex: '-1' },
      LOG_FILTERS.map(([k, label]) => h('button', { role: 'menuitemradio', 'aria-checked': String(logFilter === k), tabindex: '-1',
        onclick: () => { closeMenu(false); logFilter = k; logShow = 60; renderSafely() } },
      h('span', { class: 'mi-check' }, logFilter === k ? icon('check', 'sm') : null),
      h('span', { class: 'grow mi-name', text: label }),
      all.length ? h('span', { class: 'mi-n', text: String(all.filter((e) => inFilter(e, k)).length) }) : null)))
  }
  function fitLogFilter() {
    const box = app.querySelector('.lg-filter')
    if (!box) return
    const chips = box.querySelector('.lg-chips')
    box.classList.remove('pilled')
    const pilled = chips.offsetWidth > box.clientWidth
    box.classList.toggle('pilled', pilled)
    chips.toggleAttribute('inert', pilled)
    const pill = box.querySelector('.lg-pill')
    if (pilled && chips.contains(document.activeElement)) pill.focus({ preventScroll: true })
    if (pilled) chips.setAttribute('aria-hidden', 'true'); else chips.removeAttribute('aria-hidden')
    if (!pilled && menu && menu.kind === 'log-filter') closeMenu(false)
  }

  const openable = (e) => ['stop', 'wait', 'waitend', 'continue', 'phone', 'phonestart'].includes(e.kind) && typeof e.chatId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(e.chatId)

  function logRow(e, fresh) {
    const w = logWords(e)
    const side = (a) => a ? h('span', { class: 'lg-acct' }, avatar(accountByName(a.name) || { name: a.name || a.label, label: a.label }, 'avatar xs'), h('span', { class: 'lg-an', text: a.label })) : null
    const tag = w.needs ? h('span', { class: 'lg-tag needs', text: 'Needs you' })
      : w.tag === 'auto' ? h('span', { class: 'lg-tag auto', text: 'Automatic' })
        : w.tag === 'you' ? h('span', { class: 'lg-tag you', text: 'You' })
          : w.tag === 'noticed' ? h('span', { class: 'lg-tag', text: 'Noticed' }) : null
    return h('li', { class: 'lg-row ' + w.tone + (w.needs ? ' needs' : '') + (fresh ? ' fresh' : ''), 'data-kind': e.kind },
      h('span', { class: 'lg-ic', 'aria-hidden': 'true' }, icon(w.ic, 'sm')),
      h('div', { class: 'lg-main' },
        h('div', { class: 'lg-title', text: w.title, title: w.title }),
        w.flow ? h('div', { class: 'lg-flow' }, side(w.flow.from), w.flow.from ? icon('arrow', 'sm') : null, side(w.flow.to)) : null,
        w.why ? h('div', { class: 'lg-why', text: w.why, title: w.why }) : null,
        w.sub ? h('div', { class: 'lg-sub', text: w.sub, title: w.sub }) : null,
        tag || openable(e) ? h('div', { class: 'lg-tags' }, tag, openable(e) ? h('button', { class: 'btn soft sm', 'data-fk': 'log:open:' + e.id,
          title: 'Open this chat in the editor', onclick: () => send('openChat', { id: e.chatId }) }, 'Open chat') : null) : null),
      h('div', { class: 'lg-time', title: new Date(e.at).toLocaleString(), text: timeOnly(e.at) }),
      fresh ? h('span', { class: 'lg-dot', title: 'Since you left', 'aria-label': 'Since you left' }) : null)
  }

  function logPage() {
    const all = (logBox && logBox.entries) || []
    const counts = {}
    for (const [k] of LOG_FILTERS) counts[k] = all.filter((e) => inFilter(e, k)).length
    const list = all.filter((e) => inFilter(e, logFilter))
    const shown = list.slice(0, logShow)
    const head = h('header', { class: 'top lg-top' },
      h('button', { class: 'btn ghost icon-only', 'data-fk': 'log:back', title: 'Back to accounts', 'aria-label': 'Back to accounts', onclick: closeLog }, icon('back', 'sm')),
      h('div', { class: 'top-text lg-heading' }, h('h1', { text: 'Activity log' })),
      h('button', { class: 'btn ghost icon-only', 'data-menu': 'log:x', title: 'More', 'aria-label': 'More', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onclick: (e) => toggleMenu('log', 'x', e.currentTarget, e) }, icon('kebab', 'sm')))
    const countOf = (k) => (all.length ? String(counts[k]) : null)
    const chosen = LOG_FILTERS.find((f) => f[0] === logFilter) || LOG_FILTERS[0]
    const chips = h('div', { class: 'lg-chips', role: 'radiogroup', 'aria-label': 'Show' },
      LOG_FILTERS.map(([k, label]) => h('button', { class: 'lg-chip' + (logFilter === k ? ' on' : ''), role: 'radio', 'aria-checked': String(logFilter === k),
        'data-fk': 'log:f:' + k, onclick: () => { logFilter = k; logShow = 60; renderSafely() } },
      label, all.length && k !== 'all' ? h('span', { class: 'lg-n', text: String(counts[k]) }) : null)))
    const pill = h('button', { class: 'lg-chip lg-pill', 'data-menu': 'log-filter:x', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      'aria-label': 'Show: ' + chosen[1] + (countOf(chosen[0]) ? ', ' + countOf(chosen[0]) : ''),
      onclick: (e) => toggleMenu('log-filter', 'x', e.currentTarget, e) },
    h('span', { text: chosen[1] }), countOf(chosen[0]) ? h('span', { class: 'lg-n', text: countOf(chosen[0]) }) : null, icon('down', 'sm'))
    const filters = h('div', { class: 'lg-filter' }, chips, pill)
    const body = []
    if (!all.length && !(logBox && logBox.asking)) {
      body.push(h('div', { class: 'empty lg-empty' }, icon('history'), h('strong', { text: 'Nothing here yet' }),
        h('span', { text: 'When Switcher switches your account, a chat stops at a limit and carries on, or a message comes from another device, it shows up here.' })))
    } else if (!all.length) {
      body.push(h('div', { class: 'empty lg-empty', text: 'Loading…' }))
    } else if (!list.length) {
      body.push(h('div', { class: 'empty lg-empty' }, h('strong', { text: 'Nothing matches' }),
        h('span', { text: 'Nothing in the log is “' + LOG_FILTERS.find((f) => f[0] === logFilter)[1].toLowerCase() + '” yet.' })))
    } else {
      let day = null
      let ul = null
      const perDay = new Map()
      for (const e of list) { const d = dayLabel(e.at); perDay.set(d, (perDay.get(d) || 0) + 1) }
      for (const e of shown) {
        const d = dayLabel(e.at)
        if (d !== day) {
          day = d
          ul = h('ul', { class: 'lg-list' })
          body.push(h('section', { class: 'lg-day' }, h('h2', { class: 'lg-dayhead' }, d, h('span', { class: 'lg-count', text: plural(perDay.get(d), 'thing', 'things') })), ul))
        }
        ul.append(logRow(e, awayDots !== null && e.at >= awayDots))
      }
      if (list.length > shown.length || (logBox && logBox.more)) {
        body.push(h('div', { class: 'lg-more' }, h('button', { class: 'btn soft', 'data-fk': 'log:more', onclick: () => {
          if (list.length > shown.length) logShow += 100
          else send('logMore', { before: all[all.length - 1].id })
          renderSafely()
        } }, list.length > shown.length ? 'Show earlier entries' : 'Load older days')))
      }
    }
    return [head, awayNotice(), all.length || (logBox && logBox.asking) ? filters : null, h('div', { class: 'lg-body' }, body),
      h('p', { class: 'lg-foot', text: 'Kept for 30 days on this PC. Times are on this PC’s clock.' })]
  }

  function awayLines(a) {
    const es = (a.entries || []).filter((e) => e && (e.until || e.at) >= a.from)
    const lines = []
    const chatsOf = (list) => [...new Set(list.map((e) => txt(e.chat)))]
    const waiting = []
    const settled = new Set()
    for (const e of es) {
      if (e.kind === 'continue' || e.kind === 'waitend') settled.add(e.chat)
      if (e.kind === 'wait' && !settled.has(e.chat)) waiting.push(e)
    }
    const nc = chatsOf(es.filter((e) => e.kind === 'continue' && logWords(e).needs))
    if (nc.length) lines.push({ warn: true, text: nc.length === 1 ? qt(nc[0]) + ' still needs you.' : plural(nc.length, 'chat', 'chats') + ' still need you' + (nc.length <= 3 ? ': ' + nc.map(qt).join(', ') : '') + '.' })
    const stopped = chatsOf(es.filter((e) => e.kind === 'stop'))
    if (stopped.length) lines.push({ text: plural(stopped.length, 'chat', 'chats') + ' stopped at limits' + (stopped.length <= 2 ? ': ' + stopped.map(qt).join(' and ') : '') + '.' })
    const ac = es.filter((e) => e.kind === 'switch' && e.by === 'autocontinue' && !e.asked)
    const cont = chatsOf(es.filter((e) => e.kind === 'continue' && !e.asked && !logWords(e).needs))
    if (ac.length || cont.length) {
      const first = ac.length ? (ac.length > 1 ? 'Auto-continue switched accounts ' + ac.length + ' times, the last to ' : 'Auto-continue switched to ') + who(ac[0], 'to') : ''
      const second = cont.length ? (ac.length ? 'and ' : 'Auto-continue ') + 'continued ' + (cont.length === 1 ? '1 chat' : cont.length + ' chats') : ''
      lines.push({ text: [first, second].filter(Boolean).join(' ') + '.' })
    }
    const early = es.filter((e) => e.kind === 'switch' && e.by === 'early' && !e.asked)
    if (early.length) lines.push({ text: early.length === 1 ? 'Switched early from ' + who(early[0], 'from') + ' to ' + who(early[0], 'to') + '.' : 'Switched early ' + early.length + ' times, last to ' + who(early[0], 'to') + '.' })
    if (waiting.length) lines.push({ text: waiting.length === 1 ? qt(waiting[0].chat) + ' is waiting for a limit to reset, until ' + clockText(waiting[0].resetAt) + '.' : plural(waiting.length, 'chat is', 'chats are') + ' waiting for a limit to reset.' })
    const ph = es.filter((e) => e.kind === 'phone')
    const phn = ph.reduce((n, e) => n + (e.count || 1), 0)
    const phs = es.filter((e) => e.kind === 'phonestart')
    if (phn || phs.length) {
      const pc = chatsOf(ph)
      lines.push({ text: [phn ? plural(phn, 'message', 'messages') + ' came from another device' + (pc.length > 1 ? ', in ' + pc.length + ' chats' : '') : '',
        phs.length ? plural(phs.length, 'chat was', 'chats were') + ' started from another device' : ''].filter(Boolean).join('. ') + '.' })
    }
    const ka = es.filter((e) => e.kind === 'keepalive' && e.ok).length
    if (ka) lines.push({ text: 'Keep alive started ' + plural(ka, 'new 5-hour window', 'new 5-hour windows') + '.' })
    const ld = es.filter((e) => e.kind === 'lastday')
    if (ld.length) lines.push({ text: ld.length === 1 ? poss(who(ld[0], 'accountLabel')) + ' main login swapped places with its pinning login.' : plural(ld.length, 'account swapped', 'accounts swapped') + ' its main login with its pinning login.' })
    const seen = es.filter((e) => e.kind === 'switch' && e.by === 'seen')
    if (seen.length) lines.push({ text: 'The account Claude Code uses was changed outside Switcher. It is now ' + who(seen[0], 'to') + '.' })
    const ra = es.filter((e) => e.kind === 'roomagain')
    if (ra.length) lines.push({ text: ra.length === 1 ? who(ra[0], 'accountLabel') + ' has room again.' : plural(ra.length, 'account has', 'accounts have') + ' room again.' })
    if (lines.length > 6) { const rest = lines.length - 5; lines.length = 5; lines.push({ text: 'And ' + plural(rest, 'more thing', 'more things') + ' in the log.' }) }
    return lines
  }

  function awayNotice() {
    if (ex || !away || away.hidden) return null
    const lines = awayLines(away)
    const dur = span(Math.max(1, (away.to || now()) - away.from))
    const done = (open, dismissed) => {
      away.hidden = true
      if (dismissed) awayDots = null
      send('awayDone', { dismissed })
      if (open && view !== 'log') openLog()
      else renderSafely()
    }
    return noticeEl({ tone: 'info', icon: 'history', cls: 'banner away', attrs: { role: 'region', 'aria-label': 'While you were away' },
      body: h('div', { class: 'notice-text' }, h('strong', { text: 'While you were away (' + dur + ')' }),
        lines.length ? h('ul', { class: 'away-list' }, lines.map((l) => h('li', { class: l.warn ? 'warn' : '', text: l.text })))
          : h('div', { class: 'muted', text: 'Nothing needed you.' })),
      buttons: [{ label: view === 'log' ? 'Got it' : 'See the full log', fk: 'away:open', onclick: () => done(true, false) },
        { label: 'Dismiss', fk: 'away:dismiss', onclick: () => done(false, true) }] })
  }

  function drawLog() {
    const had = app.contains(document.activeElement) ? keyOf(document.activeElement) : null
    app.replaceChildren(...logPage().filter(Boolean))
    if (had) {
      const again = app.querySelector('[data-fk="' + CSS.escape(had) + '"], [data-menu="' + CSS.escape(had) + '"]')
      if (again) again.focus({ preventScroll: true })
    }
    fitLogFilter()
    reattachMenu()
    rendered = true
  }
  function gotLog(msg) {
    const list = Array.isArray(msg.entries) ? msg.entries.filter((e) => e && typeof e === 'object' && typeof e.at === 'number') : []
    logBox = { entries: msg.older && logBox ? logBox.entries.concat(list) : list, more: !!msg.more, asking: false }
    if (msg.older) logShow += 100
    if (view === 'log') renderSafely()
  }
  function gotAway(a, open) {
    away = a && Array.isArray(a.entries) && typeof a.from === 'number' ? { from: a.from, to: typeof a.to === 'number' ? a.to : null, entries: a.entries.filter((e) => e && typeof e.at === 'number'), hidden: false } : null
    awayDots = away ? away.from : null
    if (open === true && away) { away.hidden = true; if (view !== 'log') { openLog(); return } }
    if (rendered && !stack.length && !ex) renderSafely()
  }

  function logButton() {
    const n = state && state.logUnseen > 0 ? state.logUnseen : 0
    return h('button', { class: 'btn ghost icon-only log-btn', 'data-fk': 'log', title: n ? 'Activity log: ' + plural(n, 'new entry', 'new entries') : 'Activity log',
      'aria-label': n ? 'Activity log, ' + plural(n, 'new entry', 'new entries') : 'Activity log', onclick: openLog },
    icon('history', 'sm'), n ? h('span', { class: 'log-dot', 'aria-hidden': 'true' }) : null)
  }

  function render() {
    if (!state) return
    if (cvAnim) { cvPending = true; return }
    docEl.classList.toggle('compact-view', compactWanted())
    docEl.classList.toggle('no-validity', pref('validity') === false)
    docEl.classList.toggle('list-view', pref('listView') === true)
    const s = state
    const updating = s.updating || busy.has('update')
    const accounts = s.accounts || []
    if (view === 'log') { drawLog(); return }

    const remote = remoteButton()
    const quietRemote = !!remote && !remote.classList.contains('remote')
    const toolbar = h('div', { class: 'toolbar' },
      h('div', { class: 'tb-main' },
        quietRemote ? null : remote,
        h('button', { class: 'btn primary', 'data-fk': 'add', title: 'Add account', 'aria-label': 'Add account', onclick: () => send('add') }, icon('plus', 'sm'),
          h('span', { class: 'tb-long', text: 'Add account' }), h('span', { class: 'tb-short', text: 'Account' }))),
      h('div', { class: 'tb-tools' },
        h('button', { class: 'btn ghost icon-only', disabled: updating || null, 'data-fk': 'update', title: updating ? 'Updating…' : 'Update usage',
          'aria-label': updating ? 'Updating…' : 'Update usage', onclick: () => send('update', null, 'update') },
        icon('refresh', updating ? 'sm spin' : 'sm')),
        logButton(),
        quietRemote ? remote : null,
        h('button', { class: 'btn ghost icon-only', 'data-menu': 'settings:x', title: 'Settings', 'aria-label': 'Settings',
          'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => toggleMenu('settings', 'x', e.currentTarget, e) }, icon('gear', 'sm'))))

    const page = [
      SIDEBAR
        ? h('header', { class: 'top' }, toolbar)
        : h('header', { class: 'top' },
          h('div', { class: 'top-text' }, h('h1', { text: 'Switcher for Claude Code' }),
            h('p', { text: 'Your AI, always ready: more accounts, fewer interruptions.' })),
          toolbar),
      ...banners(),
      awayNotice(),
      thisChat(),
      checklistCard(),
      h('section', { class: 'accounts' },
        h('div', { class: 'section-head' },
          h('h2', { text: 'Accounts' }),
          s.tracking ? null : h('span', { class: 'note', text: 'Usage tracking is off' }),
          ex ? h('span', { class: 'ex-mark', text: ex.mark }) : null),
        accounts.length
          ? [tools(accounts), results()]
          : h('div', { class: 'empty' }, h('strong', { text: 'No saved accounts yet' }),
            h('span', { text: 'Add an account, or save the one you’re signed in to now.' }))),
      pinsSection(),
      autoContinueSection(),
      h('footer', { class: 'foot' },
        SIDEBAR
          ? h('button', { class: 'linkbtn', 'data-fk': 'foot:view', onclick: () => send('openTab') }, 'Open as a Tab')
          : h('button', { class: 'linkbtn', 'data-fk': 'foot:view', onclick: () => send('openSidebar') }, 'Show in Sidebar'),
        h('button', { class: 'linkbtn', 'data-fk': 'foot:config', onclick: () => send('openConfig') }, 'Open Settings File')),
    ]
    const had = app.contains(document.activeElement) ? keyOf(document.activeElement) : null
    const before = slideCapture(app, SLIDE_PAGE)
    app.replaceChildren(...page.filter(Boolean))
    fitWhensNow()
    settleDraw()
    slideRun(app, SLIDE_PAGE, before)
    if (had) {
      const again = app.querySelector('[data-fk="' + CSS.escape(had) + '"], [data-menu="' + CSS.escape(had) + '"]')
      if (again) again.focus({ preventScroll: true })
    }

    if (!rendered) {
      app.classList.add('enter')
      setTimeout(() => app.classList.remove('enter'), 260)
    }
    reattachMenu()
    const live = accounts.find((a) => a.active)
    lastLive = live ? live.name : null
    rendered = true
    if (tour) placeTour()
    else maybeWelcome()
  }

  function tick() {
    document.querySelectorAll('.when[data-when]').forEach((el) => {
      const raw = el.getAttribute('data-when')
      setWhen(el, raw ? JSON.parse(raw) : null)
    })
    app.querySelectorAll('.card[data-named]').forEach((el) => {
      const pin = el.dataset.pin === undefined ? null : el.dataset.pin === '' ? '' : Number(el.dataset.pin)
      const days = loginWords(el.dataset.main ? Number(el.dataset.main) : null, pin)
      el.setAttribute('aria-label', el.dataset.named + (days ? '. ' + days : ''))
      const head = el.querySelector('.card-head')
      if (head && days) head.title = days
      const nm = el.querySelector('.card-head .name')
      if (nm) nm.title = [nm.dataset.who || '', days || ''].filter(Boolean).join('\n')
    })
    app.querySelectorAll('svg.vstroke').forEach(drawStroke)
    app.querySelectorAll('.fresh[data-at]').forEach((el) => paintFresh(el, Number(el.dataset.at)))
    app.querySelectorAll('.card[data-acc] > .meters').forEach((el) => {
      const a = accountByName(el.parentElement.dataset.acc)
      if (a) el.classList.toggle('faded', readOf(a).faded)
    })
    fitWhens()
  }
  setInterval(tick, 30000)

  function shapeOf(s) {
    const strip = (l) => (l ? { model: l.model || null } : null)
    const read = (r) => (r && typeof r === 'object' ? { failKind: r.failKind || null, failSince: r.failSince || null } : null)
    return JSON.stringify(Object.assign({}, s, { now: 0, updating: false, accounts: (s.accounts || []).map((a) =>
      Object.assign({}, a, { session: strip(a.session), weekly: strip(a.weekly), scoped: strip(a.scoped), fetchedAtMs: 0, extra: null, read: read(a.read),
        scopedAll: (a.scopedAll || []).map(strip) })) }))
  }

  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.el.contains(e.target) && !menu.btn.contains(e.target)) closeMenu(false)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (tour) endTour()
      else if (stack.length) { e.preventDefault(); cancelPop(stack[stack.length - 1]) }
      else if (menu) closeMenu(true)
      else if (view === 'log') closeLog()
      return
    }
    if (tour && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { tourGo(tour.at + (e.key === 'ArrowRight' ? 1 : -1)); return }
    if (tour && e.key === 'Tab') { trapTab(tour.tip, e); return }
    if (stack.length && !tour) {
      const top = stack[stack.length - 1]
      if (e.key === 'Enter' && !e.defaultPrevented && !e.isComposing && top.box.contains(e.target)) {
        if (e.target.closest('button, a, summary, select, textarea')) return
        if (e.target.matches('input[type="checkbox"], input[type="radio"]')) { e.preventDefault(); e.target.click(); return }
        const main = top.box.querySelector('.actions .btn.primary')
        if (main && !main.disabled) { e.preventDefault(); main.click() }
        return
      }
      if (e.key === 'Tab') { trapTab(top.box, e); return }
    }
    if (!menu || !menu.el.contains(document.activeElement)) return
    const items = [...menu.el.querySelectorAll('[role^="menuitem"]')]
    if (!items.length) return
    const i = items.indexOf(document.activeElement)
    const go = { ArrowDown: i + 1, ArrowUp: i === -1 ? items.length - 1 : i - 1, Home: 0, End: items.length - 1 }[e.key]
    if (go === undefined) return
    e.preventDefault()
    items[(go + items.length) % items.length].focus()
  })
  document.addEventListener('visibilitychange', () => { if (document.hidden && ex) endTour() })
  document.addEventListener('visibilitychange', () => { if (!document.hidden && remotePop && stack.includes(remotePop)) send('remoteOpen') })
  window.addEventListener('resize', () => { cvEnd(); place(); fitBadges(); const top = stack[stack.length - 1]; if (top) fitActions(top.box) })
  window.addEventListener('scroll', () => place(), { passive: true })

  window.addEventListener('message', (e) => {
    const msg = e.data
    if (msg && msg.type === 'note') { showNote(msg); return }
    if (msg && msg.type === 'noteDone') { dropNote(msg.id); return }
    if (msg && msg.type === 'cardNote') { if (!ex) gotCardNote(msg); return }
    if (msg && msg.type === 'ask') { if (ex) endTour(); showAsk(msg.id, msg.spec); return }
    if (msg && msg.type === 'log') { gotLog(msg); return }
    if (msg && msg.type === 'away') { if (ex && msg.open === true) endTour(); gotAway(msg.away, msg.open === true); return }
    if (msg && msg.type === 'askDone') { const p = askPop(msg.id); if (p) settle(p, false); return }
    if (msg && msg.type === 'remote') { gotRemote(msg.remote, typeof msg.open === 'string' && msg.open !== ''); return }
    if (!msg || msg.type !== 'state') return
    if (msg.state && msg.state.remote && typeof msg.state.remote === 'object') remoteNow = msg.state.remote
    if (ex) { ex.held = msg.state; ex.heldAt = Date.now(); return }
    const json = JSON.stringify(Object.assign({}, msg.state, { now: 0 }))
    const same = json === lastJson && !busy.size
    state = msg.state
    receivedAt = Date.now()
    lastJson = json
    busy.clear()
    if (cvLocal && (pref('compact') === cvLocal.on || Date.now() - cvLocal.at > 5000)) cvLocal = null
    if (same) { tick(); return }
    const shape = shapeOf(msg.state)
    const onlyFigures = shape === lastShape
    lastShape = shape
    for (const p of stack) if (p.refresh && !p.box.hidden) p.refresh()
    if (stack.length) return
    if (cvAnim) { cvPending = true; return }
    if (view === 'log' && onlyFigures) return
    if (onlyFigures && rendered && patchMeters()) { tick(); return }
    renderSafely()
  })

  function renderSafely() {
    try { render() } catch (err) {
      app.replaceChildren(noticeEl({ tone: 'warn', cls: 'banner', icon: 'alert',
        body: [h('strong', { text: 'This page couldn’t be drawn' }), h('div', { class: 'muted', text: String((err && err.message) || err) })],
        buttons: [{ label: 'Open Settings File', onclick: () => send('openConfig') }, { label: 'Show Status', onclick: () => send('status') }] }))
    }
  }

  vscode.postMessage({ type: 'ready' })
})()
