'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { ensureLightDarkMode, labelsOf } = require('../lib/index.js')

function catalog (partials) {
  const files = Object.entries(partials).map(([stem, body]) => ({ type: 'partial', stem, contents: Buffer.from(body) }))
  return {
    files,
    findByType: (t) => files.filter((f) => f.type === t),
    addFile: (f) => files.push(f),
    partial: (stem) => files.find((f) => f.stem === stem).contents.toString(),
  }
}

describe('Antora extension', () => {
  it('applies color-scheme first, then its own hook after the contract stylesheet and runtime after ui-bus.js, once', () => {
    const c = catalog({
      'head-styles': '<link rel="stylesheet" href="{{{uiRootPath}}}/css/site.css">\n<link href="x.css">',
      'footer-scripts': '<script src="{{{uiRootPath}}}/js/site.js"></script>\n<script src="{{{uiRootPath}}}/js/ui-bus.js" defer></script>\n<script src="late.js"></script>',
    })
    assert.ok(ensureLightDarkMode(c, '_', { navbar: 'light' }))
    assert.ok(ensureLightDarkMode(c, '_', {}))
    const head = c.partial('head-styles').split('\n')
    assert.match(head[0], /site\.css/)
    assert.match(head[1], /color-scheme\.css/)
    assert.match(head[2], /light-dark-mode\.css/)
    assert.match(head[3], /dm-navbar" content="light"/)
    assert.match(head[4], /data-light-dark-mode-head/)
    assert.equal(c.partial('head-styles').split('data-light-dark-mode-head').length, 2)
    assert.doesNotMatch(c.partial('head-styles'), /<meta name="light-dark-mode-follow-system"/)
    const foot = c.partial('footer-scripts').split('\n')
    assert.match(foot[2], /light-dark-mode\.js" data-light-dark-mode-toggle="auto" data-light-dark-mode-placement="navbar" data-light-dark-mode-labels='[^']*' defer/)
    assert.deepEqual(c.findByType('asset').map((f) => f.path).sort(), ['css/color-scheme.css', 'css/light-dark-mode.css', 'js/light-dark-mode.js'])
  })
  it('falls back to head-meta, honours toggle: placed and follow_system: false', () => {
    const c = catalog({ 'head-meta': '<meta x>', 'footer-scripts': '<script src="site.js"></script>' })
    assert.ok(ensureLightDarkMode(c, '_', { toggle: 'placed', followSystem: false }))
    assert.match(c.partial('head-meta'), /color-scheme\.css[^\n]*\n<link[^\n]*light-dark-mode\.css/)
    assert.match(c.partial('head-meta'), /<meta name="light-dark-mode-follow-system" content="off">/)
    assert.match(c.partial('footer-scripts'), /data-light-dark-mode-toggle="placed"/)
  })
  it('labels option: defaults, per-key override, escaped into the script tag', () => {
    assert.deepEqual(labelsOf({}), { light: 'Light', dark: 'Dark', auto: 'Auto', group: 'Theme' })
    assert.deepEqual(labelsOf({ labels: { dark: 'Sombre', auto: '' } }), { light: 'Light', dark: 'Sombre', auto: 'Auto', group: 'Theme' })
    const c = catalog({ 'head-meta': '<meta x>', 'footer-scripts': '<script src="site.js"></script>' })
    assert.ok(ensureLightDarkMode(c, '_', { togglePlacement: 'footer', labels: { light: "Clair l'été", auto: 'Système <auto>' } }))
    const m = c.partial('footer-scripts').match(/data-light-dark-mode-labels='([^']*)'/)
    assert.ok(m, 'labels attribute present')
    const decoded = m[1].replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    assert.deepEqual(JSON.parse(decoded), { light: "Clair l'été", dark: 'Dark', auto: 'Système <auto>', group: 'Theme' })
  })
  it('passes color_scheme options through (live paint runtime loads before this one)', () => {
    const c = catalog({ 'head-styles': '<link href="css/site.css">', 'footer-scripts': '<script src="js/ui-bus.js"></script>' })
    assert.ok(ensureLightDarkMode(c, '_', { colorScheme: { livePaint: { enabled: true, paints: { a: 'css/a.css' } } } }))
    const foot = c.partial('footer-scripts')
    assert.ok(foot.indexOf('js/color-scheme.js') < foot.indexOf('js/light-dark-mode.js'))
  })
})

describe('transition option', () => {
  const { transitionOf } = require('../lib/index.js')
  it('is none by default and only adds the attribute for css or view', () => {
    assert.equal(transitionOf({}), 'none')
    const c = catalog({ 'head-meta': '<meta x>', 'footer-scripts': '<script src="site.js"></script>' })
    assert.ok(ensureLightDarkMode(c, '_', {}))
    assert.doesNotMatch(c.partial('footer-scripts'), /data-light-dark-mode-transition/)
    const css = catalog({ 'head-meta': '<meta x>', 'footer-scripts': '<script src="site.js"></script>' })
    assert.ok(ensureLightDarkMode(css, '_', { transition: 'css' }))
    assert.match(css.partial('footer-scripts'), /data-light-dark-mode-labels='[^']*' data-light-dark-mode-transition="css" defer/)
    const v = catalog({ 'head-meta': '<meta x>', 'footer-scripts': '<script src="site.js"></script>' })
    assert.ok(ensureLightDarkMode(v, '_', { transition: 'view' }))
    assert.match(v.partial('footer-scripts'), /data-light-dark-mode-labels='[^']*' data-light-dark-mode-transition="view" defer/)
  })
  it('rejects unknown values', () => {
    assert.throws(() => transitionOf({ transition: 'spin' }), /transition must be none, css or view/)
  })
})

describe('CSS', () => {
  it('sets no color values', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'light-dark-mode.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|--[\w-]+\s*:/i)
  })
})

function sandbox ({ store = {}, systemDark = false, follow = true, button = null, transition = null, withViewTransition = false, rejectTransition = false, raf = false } = {}) {
  const classes = new Set()
  const attrs = {}
  const html = {
    classList: {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    setAttribute: (k, v) => { attrs[k] = v },
    getAttribute: (k) => attrs[k] ?? null,
    dataset: {},
    offsetWidth: 0,
  }
  const mqs = []
  const mq = (q) => {
    const m = {
      query: q,
      matches: q.includes('prefers-color-scheme') ? systemDark : false,
      listeners: [],
      addEventListener: (_e, fn) => m.listeners.push(fn),
    }
    mqs.push(m)
    return m
  }
  const windowListeners = []
  const documentListeners = []
  const ctx = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v) },
      removeItem: (k) => { delete store[k] },
    },
    document: {
      documentElement: html, readyState: 'complete', visibilityState: 'visible',
      currentScript: transition === null ? null : { getAttribute: (k) => (k === 'data-light-dark-mode-transition' ? transition : null) },
      querySelector: (q) => (q.includes('follow-system') && !follow ? { content: 'off' } : null),
      getElementById: (id) => (id === 'theme-toggle' ? button : null),
      addEventListener: (type, fn) => documentListeners.push([type, fn]),
      querySelectorAll: () => [],
    },
    setTimeout: () => 0, clearTimeout: () => {},
  }
  ctx.window = ctx
  ctx.window.matchMedia = mq
  ctx.window.addEventListener = (type, fn) => windowListeners.push([type, fn])
  const rafQueue = []
  if (raf) {
    let nextId = 0
    ctx.requestAnimationFrame = (fn) => {
      nextId += 1
      rafQueue.push([nextId, fn])
      return nextId
    }
    ctx.cancelAnimationFrame = (id) => {
      const i = rafQueue.findIndex(([n]) => n === id)
      if (i >= 0) rafQueue.splice(i, 1)
    }
  }
  const transitions = []
  if (withViewTransition) {
    ctx.document.startViewTransition = (update) => {
      transitions.push('view')
      update()
      if (rejectTransition) {
        const reason = new Error('Transition was aborted because of invalid state. Document hidden')
        reason.name = 'InvalidStateError'
        return { ready: Promise.reject(reason), finished: Promise.reject(reason) }
      }
      return {
        ready: { catch () {} },
        finished: { finally (fn) { if (fn) fn(); return { catch () {} } } },
      }
    }
  }
  vm.createContext(ctx)
  const run = (file) => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8'), ctx)
  const emit = (list, type, event) => {
    const ev = Object.assign({ type }, event || {})
    for (const [t, fn] of list) if (t === type) fn(ev)
  }
  return {
    ctx, classes, attrs, store, run, mqs, transitions,
    fireWindow: (type, event) => emit(windowListeners, type, event),
    fireDocument: (type, event) => emit(documentListeners, type, event),
    flushRaf: () => { const batch = rafQueue.splice(0); for (const [, fn] of batch) fn() },
    setSystem: (dark) => {
      mqs.forEach((m) => {
        if (!String(m.query).includes('prefers-color-scheme')) return
        m.matches = dark
        m.listeners.forEach((fn) => fn())
      })
    },
  }
}

describe('switch animation', () => {
  function toggled (opts) {
    const s = sandbox({ withViewTransition: true, ...opts })
    s.run('light-dark-mode-head.js')
    s.run('light-dark-mode.js')
    // the runtime adds the class synchronously; capture what is set right after the click
    const seen = new Set()
    const add = s.classes.add.bind(s.classes)
    s.classes.add = (c) => { seen.add(c); return add(c) }
    s.ctx.LightDarkMode.toggle()
    return { s, seen }
  }
  it('defaults to atomic instant switch with light-dark-mode-switching suppression (no VT, no paint storm)', () => {
    const { s, seen } = toggled({})
    assert.equal(s.ctx.LightDarkMode.transition(), 'none')
    assert.deepEqual(s.transitions, [])
    assert.ok(seen.has('light-dark-mode-switching'))
    assert.ok(!s.classes.has('light-dark-mode-switching'))
    assert.ok(!seen.has('light-dark-mode-animating') && !seen.has('light-dark-mode-vt'))
    assert.ok(s.classes.has('dark-theme'))
  })
  it('transition=css opts into the CSS cross-fade', () => {
    const { s, seen } = toggled({ transition: 'css' })
    assert.equal(s.ctx.LightDarkMode.transition(), 'css')
    assert.deepEqual(s.transitions, [])
    assert.ok(seen.has('light-dark-mode-animating'))
    assert.ok(!seen.has('light-dark-mode-vt'))
    assert.ok(s.classes.has('dark-theme'))
  })
  it('transition=view opts back into the root View Transition', () => {
    const { s, seen } = toggled({ transition: 'view' })
    assert.equal(s.ctx.LightDarkMode.transition(), 'view')
    assert.deepEqual(s.transitions, ['view'])
    assert.ok(seen.has('light-dark-mode-vt'))
    assert.ok(s.classes.has('dark-theme'))
  })
  it('transition=none switches atomically with light-dark-mode-switching suppression', () => {
    const { s, seen } = toggled({ transition: 'none' })
    assert.deepEqual(s.transitions, [])
    assert.ok(seen.has('light-dark-mode-switching'))
    assert.ok(!s.classes.has('light-dark-mode-switching'))
    assert.ok(!seen.has('light-dark-mode-animating') && !seen.has('light-dark-mode-vt'))
    assert.ok(s.classes.has('dark-theme'))
  })
  it('ignores an unknown transition value', () => {
    const { s } = toggled({ transition: 'spin' })
    assert.equal(s.ctx.LightDarkMode.transition(), 'none')
  })
})

describe('head hook', () => {
  it('follows the system when nothing is stored', () => {
    const s = sandbox({ systemDark: true })
    s.run('light-dark-mode-head.js')
    assert.ok(s.classes.has('dark-theme'))
    assert.equal(s.attrs['data-theme'], 'dark')
    assert.equal(s.attrs['data-light-dark-mode'], 'system')
  })
  it('keeps a saved antora-dark-mode choice (antora-theme-mode and legacy antora-theme)', () => {
    const a = sandbox({ store: { 'antora-theme-mode': 'light' }, systemDark: true })
    a.run('light-dark-mode-head.js')
    assert.equal(a.attrs['data-theme'], 'light')
    const b = sandbox({ store: { 'antora-theme': 'dark' } })
    b.run('light-dark-mode-head.js')
    assert.equal(b.attrs['data-theme'], 'dark')
  })
})

describe('runtime', () => {
  it('set, toggle and subscribe', () => {
    const s = sandbox()
    s.run('light-dark-mode-head.js')
    s.run('light-dark-mode.js')
    const seen = []
    s.ctx.LightDarkMode.subscribe((x) => seen.push(x.dark))
    s.ctx.LightDarkMode.toggle()
    assert.equal(s.store['antora-theme-mode'], 'dark')
    assert.equal(s.store['antora-theme-system-snapshot'], 'light')
    assert.ok(s.classes.has('dark-theme'))
    s.ctx.LightDarkMode.set('system')
    assert.equal(s.ctx.LightDarkMode.mode(), 'system')
    assert.deepEqual(seen, [false, true, false])
    assert.throws(() => s.ctx.LightDarkMode.set('blue'))
  })
  it('migrates the legacy antora-theme key', () => {
    const s = sandbox({ store: { 'antora-theme': 'dark' } })
    s.run('light-dark-mode.js')
    assert.equal(s.store['antora-theme-mode'], 'dark')
    assert.equal(s.store['antora-theme'], undefined)
    assert.ok(s.classes.has('dark-theme'))
  })
  it('an explicit choice expires when the OS preference changes', () => {
    const s = sandbox({ store: { 'antora-theme-mode': 'dark', 'antora-theme-system-snapshot': 'light' } })
    s.run('light-dark-mode.js')
    assert.ok(s.classes.has('dark-theme'))
    s.setSystem(true)
    assert.equal(s.ctx.LightDarkMode.mode(), 'system')
    assert.ok(s.classes.has('dark-theme'))
    s.setSystem(false)
    assert.ok(!s.classes.has('dark-theme'))
  })
  it('publishes on UiBus when present', () => {
    const s = sandbox()
    const state = {}
    s.ctx.UiBus = { state: { set: (k, v) => { state[k] = v } } }
    s.run('light-dark-mode.js')
    s.ctx.LightDarkMode.set('dark')
    assert.deepEqual(state, { 'light-dark-mode.mode': 'dark', 'light-dark-mode.dark': true, 'light-dark-mode.auto': true })
  })
})

describe('hidden document and back-forward cache', () => {
  const savedDark = { 'antora-theme-mode': 'dark', 'antora-theme-system-snapshot': 'light' }

  it('does not call startViewTransition when the document is hidden', () => {
    const s = sandbox({ withViewTransition: true, transition: 'view' })
    s.run('light-dark-mode-head.js')
    s.run('light-dark-mode.js')
    s.ctx.document.visibilityState = 'hidden'
    s.ctx.LightDarkMode.toggle()
    assert.deepEqual(s.transitions, [])
    assert.ok(s.classes.has('dark-theme'))
    assert.ok(!s.classes.has('light-dark-mode-vt'))
    assert.ok(!s.classes.has('light-dark-mode-animating'))
  })

  it('a rejected view transition does not leak an unhandled rejection', async () => {
    const leaks = []
    const onLeak = (reason) => leaks.push(reason)
    process.on('unhandledRejection', onLeak)
    try {
      const s = sandbox({ withViewTransition: true, transition: 'view', rejectTransition: true })
      s.run('light-dark-mode-head.js')
      s.run('light-dark-mode.js')
      s.ctx.LightDarkMode.toggle()
      await new Promise((resolve) => setImmediate(resolve))
      assert.deepEqual(leaks, [])
      assert.deepEqual(s.transitions, ['view'])
      assert.ok(s.classes.has('dark-theme'))
      assert.ok(!s.classes.has('light-dark-mode-vt'))
    } finally {
      process.off('unhandledRejection', onLeak)
    }
  })

  it('a spurious change after pagehide does not reset the override', () => {
    const s = sandbox({ raf: true, store: { ...savedDark } })
    s.run('light-dark-mode.js')
    assert.equal(s.ctx.LightDarkMode.mode(), 'dark')
    // Chrome can fire the change a few milliseconds before pagehide, while the
    // document is still visible. The handler defers to a frame that pagehide cancels.
    s.setSystem(true)
    s.fireWindow('pagehide')
    s.flushRaf()
    assert.equal(s.store['antora-theme-mode'], 'dark')
    // A change that arrives after pagehide is ignored outright.
    s.setSystem(true)
    s.flushRaf()
    assert.equal(s.ctx.LightDarkMode.mode(), 'dark')
    assert.equal(s.store['antora-theme-mode'], 'dark')
    // pageshow clears the flag and re-syncs against the restored scheme.
    s.mqs.forEach((m) => { if (String(m.query).includes('prefers-color-scheme')) m.matches = false })
    s.fireWindow('pageshow')
    s.flushRaf()
    assert.equal(s.ctx.LightDarkMode.mode(), 'dark')
    assert.equal(s.store['antora-theme-system-snapshot'], 'light')
  })

  it('a genuine change while the page is visible still expires the override', () => {
    const s = sandbox({ raf: true, store: { ...savedDark } })
    s.run('light-dark-mode.js')
    assert.equal(s.ctx.document.visibilityState, 'visible')
    s.setSystem(true)
    assert.equal(s.ctx.LightDarkMode.mode(), 'dark')
    s.flushRaf()
    assert.equal(s.ctx.LightDarkMode.mode(), 'system')
    assert.ok(s.classes.has('dark-theme'))
    assert.equal(s.store['antora-theme-mode'], 'system')
  })

  it('ignores a prefers-color-scheme change while the document is hidden', () => {
    const s = sandbox({ raf: true, store: { ...savedDark } })
    s.run('light-dark-mode.js')
    s.ctx.document.visibilityState = 'hidden'
    s.setSystem(true)
    s.flushRaf()
    assert.equal(s.ctx.LightDarkMode.mode(), 'dark')
    assert.equal(s.store['antora-theme-mode'], 'dark')
  })
})

describe('follow_system off', () => {
  it('defaults to light and ignores the OS preference', () => {
    const s = sandbox({ systemDark: true, follow: false })
    s.run('light-dark-mode-head.js')
    assert.equal(s.attrs['data-theme'], 'light')
    s.run('light-dark-mode.js')
    assert.equal(s.ctx.LightDarkMode.followsSystem(), false)
    assert.ok(!s.classes.has('dark-theme'))
    assert.equal(s.mqs.some((m) => m.listeners.length), false)
  })
  it('a saved choice never expires', () => {
    const s = sandbox({ store: { 'antora-theme-mode': 'dark', 'antora-theme-system-snapshot': 'dark' }, follow: false })
    s.run('light-dark-mode.js')
    assert.equal(s.ctx.LightDarkMode.mode(), 'dark')
    assert.ok(s.classes.has('dark-theme'))
  })
})

function button (children = 0) {
  const attrs = {}
  return {
    tagName: 'BUTTON', dataset: {}, innerHTML: children ? '<svg class="mine"></svg>' : '',
    children: { length: children }, classList: { add () {} },
    setAttribute: (k, v) => { attrs[k] = v }, attrs, listeners: [],
    addEventListener (t, fn) { this.listeners.push(fn) },
  }
}

describe('toggle', () => {
  it('keeps a placed button\'s own icons and still tracks aria state', () => {
    const b = button(1)
    const s = sandbox({ button: b })
    s.run('light-dark-mode.js')
    assert.equal(b.innerHTML, '<svg class="mine"></svg>')
    assert.equal(b.dataset.lightDarkModeIcons, 'own')
    b.listeners[0]()
    assert.equal(b.innerHTML, '<svg class="mine"></svg>')
    assert.equal(b.attrs['aria-pressed'], 'true')
    assert.equal(b.attrs['aria-label'], 'Switch to light mode')
  })
  it('fills an empty placed button with the built-in icon', () => {
    const b = button(0)
    const s = sandbox({ button: b })
    s.run('light-dark-mode.js')
    assert.match(b.innerHTML, /theme-icon/)
    b.listeners[0]()
    assert.match(b.innerHTML, /<circle/)
  })
})

describe('saved theme resync', () => {
  const savedDark = { 'antora-theme-mode': 'dark', 'antora-theme-system-snapshot': 'light' }

  function boot (store) {
    const b = button(0)
    const s = sandbox({
      store: { ...store },
      button: b,
      withViewTransition: true,
      transition: 'view',
    })
    s.run('light-dark-mode.js')
    return { s, b }
  }

  function watchHtml (s) {
    const ops = []
    const cl = s.ctx.document.documentElement.classList
    for (const name of ['add', 'remove', 'toggle']) {
      const orig = cl[name]
      cl[name] = (...args) => { ops.push(name); return orig.apply(cl, args) }
    }
    const setAttribute = s.ctx.document.documentElement.setAttribute
    s.ctx.document.documentElement.setAttribute = (k, v) => {
      ops.push('attr')
      return setAttribute(k, v)
    }
    return ops
  }

  function assertSilent (s) {
    assert.deepEqual(s.transitions, [])
    assert.equal(s.classes.has('light-dark-mode-animating'), false)
    assert.equal(s.classes.has('light-dark-mode-vt'), false)
    assert.equal(s.classes.has('light-dark-mode-switching'), false)
  }

  it('pageshow persisted with a changed stored override applies it silently', () => {
    const { s, b } = boot(savedDark)
    assert.equal(b.attrs['aria-label'], 'Switch to light mode')
    s.store['antora-theme-mode'] = 'light'
    s.store['antora-theme-system-snapshot'] = 'light'
    s.fireWindow('pageshow', { persisted: true })
    assert.equal(s.classes.has('dark-theme'), false)
    assert.equal(s.attrs['data-theme'], 'light')
    assert.equal(s.attrs['data-light-dark-mode'], 'light')
    assert.equal(b.attrs['aria-label'], 'Switch to dark mode')
    assert.equal(b.attrs['aria-pressed'], 'false')
    assertSilent(s)
  })

  it('storage event from another tab applies the saved override silently', () => {
    const { s, b } = boot(savedDark)
    s.store['antora-theme-mode'] = 'light'
    s.store['antora-theme-system-snapshot'] = 'light'
    s.fireWindow('storage', { key: 'antora-theme', newValue: 'light' })
    assert.equal(s.classes.has('dark-theme'), true)
    assert.equal(s.attrs['data-light-dark-mode'], 'dark')
    s.fireWindow('storage', { key: 'antora-theme-mode', newValue: 'light' })
    assert.equal(s.classes.has('dark-theme'), false)
    assert.equal(s.attrs['data-theme'], 'light')
    assert.equal(s.attrs['data-light-dark-mode'], 'light')
    assert.equal(b.attrs['aria-label'], 'Switch to dark mode')
    assert.equal(b.attrs['aria-pressed'], 'false')
    assertSilent(s)
  })

  it('focus and visibility re-sync a changed stored override', () => {
    const visible = boot(savedDark)
    visible.s.store['antora-theme-mode'] = 'light'
    visible.s.ctx.document.visibilityState = 'hidden'
    visible.s.fireDocument('visibilitychange')
    assert.equal(visible.s.classes.has('dark-theme'), true)
    visible.s.ctx.document.visibilityState = 'visible'
    visible.s.fireDocument('visibilitychange')
    assert.equal(visible.s.classes.has('dark-theme'), false)
    assert.equal(visible.s.attrs['data-light-dark-mode'], 'light')
    assert.equal(visible.b.attrs['aria-label'], 'Switch to dark mode')
    assertSilent(visible.s)

    const focused = boot(savedDark)
    focused.s.store['antora-theme-mode'] = 'light'
    focused.s.fireWindow('focus')
    assert.equal(focused.s.classes.has('dark-theme'), false)
    assert.equal(focused.s.attrs['data-theme'], 'light')
    assert.equal(focused.s.attrs['data-light-dark-mode'], 'light')
    assert.equal(focused.b.attrs['aria-pressed'], 'false')
    assertSilent(focused.s)
  })

  it('unchanged state does nothing (no flicker, no class churn)', () => {
    const { s, b } = boot(savedDark)
    const ops = watchHtml(s)
    const btnOps = []
    const setAttribute = b.setAttribute
    b.setAttribute = (k, v) => { btnOps.push(k); return setAttribute(k, v) }
    const icon = b.innerHTML
    s.fireWindow('pageshow', { persisted: true })
    s.fireWindow('pageshow', { persisted: false })
    s.ctx.document.visibilityState = 'visible'
    s.fireDocument('visibilitychange')
    s.fireWindow('focus')
    s.fireWindow('storage', { key: 'antora-theme-mode', newValue: 'dark' })
    s.fireWindow('storage', { key: 'unrelated', newValue: '1' })
    assert.deepEqual(ops, [])
    assert.deepEqual(btnOps, [])
    assert.equal(b.innerHTML, icon)
    assert.equal(s.classes.has('dark-theme'), true)
    assert.equal(s.attrs['data-light-dark-mode'], 'dark')
    assertSilent(s)
  })

  it('cleared storage falls back to system', () => {
    const { s, b } = boot(savedDark)
    delete s.store['antora-theme-mode']
    s.fireWindow('storage', { key: 'antora-theme-mode', newValue: null })
    assert.equal(s.ctx.LightDarkMode.mode(), 'system')
    assert.equal(s.attrs['data-light-dark-mode'], 'system')
    assert.equal(s.attrs['data-theme'], 'light')
    assert.equal(s.classes.has('dark-theme'), false)
    assert.equal(b.attrs['aria-label'], 'Switch to dark mode')
    assert.equal(b.attrs['aria-pressed'], 'false')
    assertSilent(s)
  })

  it('pageshow still expires a saved override when the visible system theme changed, without animation', () => {
    const { s } = boot(savedDark)
    s.mqs.forEach((m) => {
      if (String(m.query).includes('prefers-color-scheme')) m.matches = true
    })
    s.fireWindow('pageshow', { persisted: true })
    assert.equal(s.ctx.LightDarkMode.mode(), 'system')
    assert.equal(s.store['antora-theme-mode'], 'system')
    assert.equal(s.classes.has('dark-theme'), true)
    assert.equal(s.attrs['data-light-dark-mode'], 'system')
    assertSilent(s)
  })

  it('a storage event while hidden does not let a spurious scheme change wipe the override', () => {
    const { s } = boot(savedDark)
    s.ctx.document.visibilityState = 'hidden'
    s.mqs.forEach((m) => {
      if (String(m.query).includes('prefers-color-scheme')) m.matches = true
    })
    s.fireWindow('pagehide')
    s.fireWindow('storage', { key: 'antora-theme-mode', newValue: 'dark' })
    assert.equal(s.store['antora-theme-mode'], 'dark')
    assert.equal(s.ctx.LightDarkMode.mode(), 'dark')
    assert.equal(s.classes.has('dark-theme'), true)
    assert.equal(s.attrs['data-light-dark-mode'], 'dark')
    assertSilent(s)
  })
})
