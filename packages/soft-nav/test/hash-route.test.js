'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')
const FRAGMENT_PAD = Number((SRC.match(/var FRAGMENT_PAD = (\d+)/) || [])[1])

function scrolledTop (args) {
  if (args && args.length === 1 && args[0] && typeof args[0] === 'object') return args[0].top
  return args[1]
}

function classList (initial) {
  const classes = new Set(initial || [])
  return {
    contains: (c) => classes.has(c),
    add: (...cs) => cs.forEach((c) => classes.add(c)),
    remove: (...cs) => cs.forEach((c) => classes.delete(c)),
  }
}

function makeMenu () {
  const link = { href: '/docs/home/', getAttribute: () => '/docs/home/', setAttribute () {} }
  return {
    scrollTop: 0,
    innerHTML: '',
    firstChild: null,
    appendChild () {},
    removeAttribute () {},
    querySelector: (sel) => (sel === 'nav.nav-menu' ? { tagName: 'NAV' } : null),
    querySelectorAll: (sel) => {
      if (sel === 'a.nav-link' || sel === 'a[href]') return [link]
      if (sel === 'li.nav-item[data-depth="0"]') return [{}]
      return []
    },
  }
}

function makeDocument ({ headerHeight = null, fragment = null, media = null } = {}) {
  const menu = makeMenu()
  const attrs = new Map([['data-component', 'home'], ['data-version', '']])
  const navContainer = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
  }
  const nodes = media || []
  const article = {
    innerHTML: '',
    style: {},
    scrollTop: 0,
    appendChild () {},
    scrollTo () {},
    querySelectorAll (sel) {
      if (sel === 'img, themed-svg') return nodes
      return []
    },
  }
  const header = headerHeight == null ? null : { offsetHeight: headerHeight }
  return {
    body: { classList: classList(['article']), scrollTop: 0 },
    title: '',
    scrollingElement: null,
    documentElement: { scrollTop: 0, style: { scrollBehavior: 'smooth' } },
    addEventListener () {},
    dispatchEvent () {},
    getElementById: (id) => (fragment && id === fragment.id ? fragment : null),
    importNode: () => ({ firstChild: null, querySelectorAll: () => [] }),
    querySelector (sel) {
      if (sel === '.nav-container [data-panel=menu]') return menu
      if (sel === '.nav-container') return navContainer
      if (sel === '.body') return {}
      if (sel === 'main.article .content') return article
      if (sel === 'title') return { textContent: 'Dest' }
      if (sel === '.header' || sel === '.valentus-header') return header
      return null
    },
    querySelectorAll: () => [],
  }
}

function sandbox ({ href, headerHeight = null, fragment = null, fetchImpl = null, media = null, ResizeObserver = null, timer = null } = {}) {
  const calls = { assign: [], replace: [], pushState: [], fetch: [], scroll: [] }
  const u = new URL(href)
  const docOpts = { headerHeight, fragment, media }
  const ctx = {
    document: makeDocument(docOpts),
    URL,
    console: { warn () {}, log () {} },
    setTimeout: timer ? timer.setTimeout : setTimeout,
    clearTimeout: timer ? timer.clearTimeout : clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    DOMParser: class { parseFromString () { return makeDocument(docOpts) } },
    fetch: fetchImpl || (async (url) => {
      calls.fetch.push(String(url))
      return { ok: true, redirected: false, url, text: async () => '<html></html>' }
    }),
    history: { pushState: (...a) => calls.pushState.push(a), replaceState () {}, state: null },
    scrollTo (...args) {
      calls.scroll.push(args)
      const style = ctx.document.documentElement && ctx.document.documentElement.style
      if (style) calls.scrollBehaviorDuring = style.scrollBehavior
    },
    pageYOffset: 0,
    location: null,
    CustomEvent: class CustomEvent {
      constructor (type, init) {
        this.type = type
        this.detail = init && init.detail
      }
    },
    UiBus: { events: { emit () {}, on () {} } },
  }
  if (ResizeObserver) ctx.ResizeObserver = ResizeObserver
  ctx.window = ctx
  ctx.location = {
    href: u.href,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
    origin: u.origin,
    assign: (target) => calls.assign.push(target),
    replace: (target) => calls.replace.push(target),
  }
  const winListeners = {}
  ctx.addEventListener = (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn) }
  vm.createContext(ctx)
  vm.runInContext(SRC, ctx)
  return { ctx, calls, SoftNav: ctx.SoftNav, winListeners }
}

describe('hash-only history and fragment commit', () => {
  it('hash-only popstate does not navigate or scroll to top', async () => {
    assert.ok(FRAGMENT_PAD > 0)
    const { ctx, calls, winListeners } = sandbox({
      href: 'http://hub.test/docs/home/news/',
      headerHeight: 113,
      fragment: { id: '_latest', getBoundingClientRect: () => ({ top: 500, bottom: 520 }) },
    })
    assert.equal(typeof winListeners.popstate[0], 'function')
    ctx.location.href = 'http://hub.test/docs/home/news/#_latest'
    ctx.location.hash = '#_latest'
    winListeners.popstate[0]()
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(calls.fetch, [])
    assert.deepEqual(calls.scroll, [])
    assert.deepEqual(calls.assign, [])
    assert.deepEqual(calls.replace, [])
  })

  it('commit with a fragment scrolls to that element, not the top', async () => {
    const targetTop = 500
    const headerHeight = 113
    const { calls, SoftNav } = sandbox({
      href: 'http://hub.test/docs/home/',
      headerHeight,
      fragment: { id: '_latest', getBoundingClientRect: () => ({ top: targetTop, bottom: targetTop + 20 }) },
    })
    await SoftNav.navigate('http://hub.test/docs/home/news/#_latest')
    assert.equal(calls.fetch.length, 1)
    assert.equal(calls.scroll.length, 1)
    assert.equal(scrolledTop(calls.scroll[0]), targetTop - headerHeight - FRAGMENT_PAD)
    assert.equal(calls.scroll[0][0].behavior, 'instant')
    assert.notEqual(scrolledTop(calls.scroll[0]), 0)
  })

  it('commit without a fragment still scrolls to the top', async () => {
    const { calls, SoftNav } = sandbox({
      href: 'http://hub.test/docs/home/',
      headerHeight: 113,
      fragment: { id: '_latest', getBoundingClientRect: () => ({ top: 500, bottom: 520 }) },
    })
    await SoftNav.navigate('http://hub.test/docs/home/news/')
    assert.equal(calls.fetch.length, 1)
    assert.deepEqual(calls.scroll, [[0, 0]])
  })
})

describe('fragment reanchor while media loads', () => {
  const REANCHOR_MS = Number((SRC.match(/var FRAGMENT_REANCHOR_MS = (\d+)/) || [])[1])

  function listenNode () {
    const listeners = {}
    return {
      listeners,
      addEventListener (type, fn) { (listeners[type] = listeners[type] || []).push(fn) },
      removeEventListener (type, fn) {
        listeners[type] = (listeners[type] || []).filter((item) => item !== fn)
      },
    }
  }

  function fakeClock () {
    const queued = []
    return {
      queued,
      setTimeout (fn, ms) {
        const id = queued.push({ fn, ms, cleared: false }) - 1
        return id
      },
      clearTimeout (id) {
        if (queued[id]) queued[id].cleared = true
      },
    }
  }

  function world ({ rectTop = 500 } = {}) {
    const img = listenNode()
    const svg = listenNode()
    const pos = { top: rectTop }
    let ro = null
    class RO {
      constructor (cb) { this.cb = cb; ro = this }
      observe () {}
      disconnect () { this.dead = true }
    }
    const timer = fakeClock()
    const box = sandbox({
      href: 'http://hub.test/docs/home/',
      headerHeight: 113,
      fragment: {
        id: '_latest',
        getBoundingClientRect: () => ({ top: pos.top, bottom: pos.top + 20 }),
      },
      media: [img, svg],
      ResizeObserver: RO,
      timer,
    })
    return { img, svg, pos, ro: () => ro, timer, ...box }
  }

  it('re-aligns on image load, themed-svg error, and resize, and ignores its own scroll', async () => {
    assert.equal(REANCHOR_MS, 2000)
    const w = world()
    await w.SoftNav.navigate('http://hub.test/docs/home/news/#_latest')
    const first = 500 - 113 - FRAGMENT_PAD
    assert.equal(w.calls.scroll.length, 1)
    assert.equal(scrolledTop(w.calls.scroll[0]), first)
    assert.equal(w.calls.scroll[0][0].behavior, 'instant')
    assert.equal(w.timer.queued[0].ms, REANCHOR_MS)
    w.pos.top = 640
    w.img.listeners.load[0]()
    assert.equal(w.calls.scroll.length, 2)
    assert.equal(scrolledTop(w.calls.scroll[1]), 640 - 113 - FRAGMENT_PAD)
    w.ctx.pageYOffset = scrolledTop(w.calls.scroll[1])
    w.winListeners.scroll[0]()
    w.pos.top = 700
    w.svg.listeners.error[0]()
    assert.equal(w.calls.scroll.length, 3)
    w.ro().cb()
    assert.ok(w.calls.scroll.length >= 3)
    const loadAfter = w.img.listeners.load[0]
    const resizeAfter = w.ro().cb
    w.winListeners.wheel[0]()
    const frozen = w.calls.scroll.length
    w.pos.top = 900
    loadAfter()
    resizeAfter()
    assert.equal(w.calls.scroll.length, frozen)
    assert.equal(w.ro().dead, true)
  })

  it('cancels on touch, page, and arrow keys, not on space in a field, and stops at the bound', async () => {
    const w = world()
    await w.SoftNav.navigate('http://hub.test/docs/home/news/#_latest')
    w.winListeners.keydown[0]({ key: ' ', target: { tagName: 'INPUT' } })
    w.pos.top = 560
    w.img.listeners.load[0]()
    assert.equal(w.calls.scroll.length, 2)
    const load = w.img.listeners.load[0]
    w.winListeners.keydown[0]({ key: 'ArrowDown', target: { tagName: 'BODY' } })
    w.pos.top = 620
    load()
    assert.equal(w.calls.scroll.length, 2)

    const touch = world()
    await touch.SoftNav.navigate('http://hub.test/docs/home/news/#_latest')
    const svgLoad = touch.svg.listeners.load[0]
    touch.winListeners.touchmove[0]()
    touch.pos.top = 640
    svgLoad()
    assert.equal(touch.calls.scroll.length, 1)

    const page = world()
    await page.SoftNav.navigate('http://hub.test/docs/home/news/#_latest')
    const pageError = page.img.listeners.error[0]
    page.winListeners.keydown[0]({ key: 'PageDown', target: { tagName: 'BODY' } })
    page.pos.top = 640
    pageError()
    assert.equal(page.calls.scroll.length, 1)

    const bounded = world()
    await bounded.SoftNav.navigate('http://hub.test/docs/home/news/#_latest')
    const boundedLoad = bounded.img.listeners.load[0]
    const boundedResize = bounded.ro().cb
    bounded.timer.queued[0].fn()
    bounded.pos.top = 640
    boundedLoad()
    boundedResize()
    assert.equal(bounded.calls.scroll.length, 1)
  })

  it('ignores its own smooth-scroll event and still realigns after a spacer', async () => {
    const w = world()
    await w.SoftNav.navigate('http://hub.test/docs/home/news/#_latest')
    const first = 500 - 113 - FRAGMENT_PAD
    assert.equal(scrolledTop(w.calls.scroll[0]), first)
    assert.equal(w.calls.scroll[0][0].behavior, 'instant')
    assert.equal(w.calls.scrollBehaviorDuring, 'auto')
    assert.equal(w.ctx.document.documentElement.style.scrollBehavior, 'smooth')
    w.ctx.pageYOffset = 0
    w.winListeners.scroll[0]()
    w.pos.top = 500 + 480
    w.ro().cb()
    assert.equal(scrolledTop(w.calls.scroll.at(-1)), 980 - 113 - FRAGMENT_PAD)
    w.winListeners.scroll[0]()
    w.ctx.pageYOffset = 0
    w.winListeners.scroll[0]()
    const frozen = w.calls.scroll.length
    w.pos.top = 2000
    w.ro().cb()
    assert.equal(w.calls.scroll.length, frozen)
  })
})
