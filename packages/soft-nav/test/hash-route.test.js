'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')
const FRAGMENT_PAD = Number((SRC.match(/var FRAGMENT_PAD = (\d+)/) || [])[1])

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

function makeDocument ({ headerHeight = null, fragment = null } = {}) {
  const menu = makeMenu()
  const attrs = new Map([['data-component', 'home'], ['data-version', '']])
  const navContainer = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
  }
  const article = { innerHTML: '', style: {}, scrollTop: 0, appendChild () {}, scrollTo () {} }
  const header = headerHeight == null ? null : { offsetHeight: headerHeight }
  return {
    body: { classList: classList(['article']), scrollTop: 0 },
    title: '',
    scrollingElement: null,
    documentElement: { scrollTop: 0 },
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

function sandbox ({ href, headerHeight = null, fragment = null, fetchImpl = null } = {}) {
  const calls = { assign: [], replace: [], pushState: [], fetch: [], scroll: [] }
  const u = new URL(href)
  const ctx = {
    document: makeDocument({ headerHeight, fragment }),
    URL,
    console: { warn () {}, log () {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    DOMParser: class { parseFromString () { return makeDocument({ headerHeight, fragment }) } },
    fetch: fetchImpl || (async (url) => {
      calls.fetch.push(String(url))
      return { ok: true, redirected: false, url, text: async () => '<html></html>' }
    }),
    history: { pushState: (...a) => calls.pushState.push(a), replaceState () {}, state: null },
    scrollTo (...args) { calls.scroll.push(args) },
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
    assert.deepEqual(calls.scroll[0], [0, targetTop - headerHeight - FRAGMENT_PAD])
    assert.notEqual(calls.scroll[0][1], 0)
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
