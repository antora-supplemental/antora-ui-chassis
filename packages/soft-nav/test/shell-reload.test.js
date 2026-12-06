'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')

function makeClassList (initial = []) {
  const classes = new Set(initial)
  return {
    contains: (c) => classes.has(c),
    add: (...cs) => cs.forEach((c) => classes.add(c)),
    remove: (...cs) => cs.forEach((c) => classes.delete(c)),
  }
}

/**
 * Minimal synthetic document supporting:
 * - body.classList (status-404 / article)
 * - .nav-container data-component / data-version
 * - .nav-container [data-panel=menu] with nav links & forest roots
 * - [data-site-root-path] / #site-script[data-ui-root-path]
 * - optional .body + main.article .content to exercise click handler & init
 */
function fakePage ({
  notFound = false,
  links = 0,
  forestRoots = 1,
  component = null,
  version = '',
  siteRootPath = null,
  uiRootPath = null,
  withArticle = true,
  withShellInit = false,
  navAnchors = null,
  brandAnchors = null,
} = {}) {
  const bodyClasses = makeClassList(notFound ? ['status-404'] : ['article'])
  const attrs = new Map()
  if (component !== null) {
    attrs.set('data-component', component)
    attrs.set('data-version', version)
  }
  const navContainer = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
  }
  const anchors = navAnchors || new Array(links).fill(null).map((_, i) => ({
    href: `/page-${i}/`,
    getAttribute: () => `/page-${i}/`,
    setAttribute () {},
  }))
  const menu = {
    scrollTop: 0,
    querySelector: (sel) => (sel === 'nav.nav-menu' ? {} : null),
    querySelectorAll: (sel) => {
      if (sel === 'a.nav-link' || sel === 'a[href]') return anchors
      if (sel === 'li.nav-item[data-depth="0"]') return new Array(forestRoots).fill({})
      if (sel === 'li.nav-item[data-depth="0"] > a.nav-link') return anchors.slice(0, forestRoots)
      return []
    },
  }
  const searchScript = siteRootPath !== null ? { getAttribute: (k) => (k === 'data-site-root-path' ? siteRootPath : null) } : null
  const siteScript = uiRootPath !== null ? { getAttribute: (k) => (k === 'data-ui-root-path' ? uiRootPath : null) } : null
  const articleEl = withArticle ? { innerHTML: '', style: {}, appendChild () {}, scrollTo () {} } : null
  const bodyRoot = withShellInit ? {} : null
  const listeners = {}
  return {
    body: { classList: bodyClasses },
    title: '',
    listeners,
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn) },
    getElementById: (id) => (id === 'site-script' ? siteScript : null),
    querySelector: (sel) => {
      if (sel === '.nav-container [data-panel=menu]') return menu
      if (sel === '.nav-container') return navContainer
      if (sel === '[data-site-root-path]') return searchScript
      if (sel === '.body') return bodyRoot
      if (sel === 'main.article .content') return articleEl
      if (sel === 'title') return { textContent: 'Dest' }
      return null
    },
    querySelectorAll: (sel) => {
      if (sel === '.header .navbar-brand a[href]') return brandAnchors || []
      return []
    },
    importNode: (node) => ({ firstChild: null, querySelectorAll: () => [] }),
    dispatchEvent () {},
  }
}

function sandbox (live, dest, { href = 'http://hub.test/docs/home/', fetchImpl = null } = {}) {
  const calls = { assign: [], replace: [], pushState: [], fetch: [] }
  const document = fakePage(live)
  const u = new URL(href)
  const ctx = {
    document,
    URL,
    console: { warn () {}, log () {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    DOMParser: class { parseFromString () { return fakePage(dest) } },
    fetch: fetchImpl || (async (url) => {
      calls.fetch.push(url)
      return { ok: true, redirected: false, url, text: async () => '<html></html>' }
    }),
    history: { pushState: (...a) => calls.pushState.push(a), replaceState () {}, state: null },
    scrollTo () {},
    location: null,
  }
  ctx.window = ctx
  ctx.location = {
    href: u.href,
    pathname: u.pathname,
    origin: u.origin,
    assign: (target) => calls.assign.push(target),
    replace: (target) => calls.replace.push(target),
  }
  const winListeners = {}
  ctx.addEventListener = (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn) }
  ctx.CustomEvent = class CustomEvent {
    constructor (type, init) {
      this.type = type
      this.detail = init && init.detail
    }
  }
  vm.createContext(ctx)
  vm.runInContext(SRC, ctx)
  return { ctx, calls, SoftNav: ctx.SoftNav, document, winListeners }
}

describe('shell reload, 404 boundary, subpath components, and persistent href freezing', () => {
  it('needsShellReload: 404 live shell (empty sidebar) -> normal destination returns true', () => {
    const { SoftNav } = sandbox({ notFound: true, links: 0 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 18, component: 'home' })), true)
  })

  it('needsShellReload: hydrated 404 shell (site-nav-tree) -> normal destination still returns true', () => {
    const { SoftNav } = sandbox({ notFound: true, links: 18, forestRoots: 3 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 18, forestRoots: 3, component: 'home' })), true)
  })

  it('needsShellReload: normal page -> HTTP-200 404.html returns true', () => {
    const { SoftNav } = sandbox({ notFound: false, links: 18, component: 'home' }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ notFound: true, links: 0 })), true)
  })

  it('needsShellReload: empty live sidebar -> destination with nav returns true', () => {
    const { SoftNav } = sandbox({ links: 0 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 3 })), true)
  })

  it('needsShellReload: same component & version on plain hub returns false', () => {
    const { SoftNav } = sandbox({ links: 18, component: 'home', version: '' }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 18, component: 'home', version: '' })), false)
  })

  it('needsShellReload: cross-component on plain hub returns true', () => {
    const { SoftNav } = sandbox({ links: 18, component: 'home', version: '' }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 2, component: 'densor', version: 'main' })), true)
  })

  it('needsShellReload: cross-version within same component on plain hub returns true', () => {
    const { SoftNav } = sandbox({ links: 6, component: 'densor', version: 'main' }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 6, component: 'densor', version: '0.1' })), true)
  })

  it('needsShellReload: cross-component on multi-root forest hub returns false', () => {
    const { SoftNav } = sandbox({ links: 18, forestRoots: 3, component: 'home', version: '' }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 18, forestRoots: 3, component: 'densor', version: 'main' })), false)
  })

  it('needsShellReload: two nav-less non-404 pages do not loop into hard loads', () => {
    const { SoftNav } = sandbox({ links: 0 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 0 })), false)
  })

  it('navigate(): from 404 hard-loads destination without touching history', async () => {
    const { SoftNav, calls } = sandbox({ notFound: true, links: 0 }, { links: 18, component: 'home' })
    await SoftNav.navigate('http://hub.test/docs/home/')
    assert.deepEqual(calls.assign, ['http://hub.test/docs/home/'])
    assert.deepEqual(calls.pushState, [])
  })

  it('navigate(): from hydrated forest 404 hard-loads so site.js, body.article, and TOC load', async () => {
    const { SoftNav, calls } = sandbox(
      { notFound: true, links: 18, forestRoots: 3 },
      { links: 18, forestRoots: 3, component: 'home' }
    )
    await SoftNav.navigate('http://hub.test/docs/home/')
    assert.deepEqual(calls.assign, ['http://hub.test/docs/home/'])
    assert.deepEqual(calls.pushState, [])
  })

  it('navigate(): missing article in destination hard-loads BEFORE pushState (no bad history entry)', async () => {
    const { SoftNav, calls } = sandbox(
      { links: 18, component: 'home' },
      { links: 18, component: 'home', withArticle: false }
    )
    await SoftNav.navigate('http://hub.test/docs/home/redirect-stub/')
    assert.deepEqual(calls.assign, ['http://hub.test/docs/home/redirect-stub/'])
    assert.deepEqual(calls.pushState, [])
  })

  it('navigate(): failed popstate (push=false) falls back to location.replace, not assign', async () => {
    const { winListeners, calls, ctx } = sandbox(
      { links: 18, component: 'home', withShellInit: true },
      { links: 18, component: 'home' },
      {
        href: 'http://hub.test/docs/home/',
        fetchImpl: async () => ({ ok: false, status: 404, text: async () => '' }),
      }
    )
    // Boot route stays /docs/home/. A different path is a real popstate; a hash-only one is not.
    ctx.location.href = 'http://hub.test/docs/home/missing/'
    winListeners.popstate[0]()
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(calls.replace, ['http://hub.test/docs/home/missing/'])
    assert.deepEqual(calls.assign, [])
  })

  it('click handler: does not intercept clicks on status-404 (avoids double fetch)', () => {
    const { document, calls } = sandbox(
      { notFound: true, links: 0, siteRootPath: '/docs', withShellInit: true },
      { links: 18, component: 'home' },
      { href: 'http://hub.test/docs/missing/' }
    )
    let prevented = false
    const anchor = {
      href: 'http://hub.test/docs/home/',
      target: '',
      classList: { contains: () => false },
      hasAttribute: () => false,
      getAttribute: (k) => (k === 'href' ? '/docs/home/' : null),
      closest: () => null,
    }
    document.listeners.click[0]({
      target: { closest: (sel) => (sel === 'a' ? anchor : null) },
      defaultPrevented: false,
      preventDefault () { prevented = true },
    })
    assert.equal(prevented, false)
    assert.deepEqual(calls.fetch, [])
  })

  it('click handler: strips subpath prefix (/docs/) so cross-component link hard-loads natively', () => {
    const { document, calls } = sandbox(
      { links: 18, component: 'home', siteRootPath: '..', withShellInit: true },
      { links: 2, component: 'densor', version: 'main' },
      { href: 'http://hub.test/docs/home/' }
    )
    let prevented = false
    const anchor = {
      href: 'http://hub.test/docs/densor/main/',
      target: '',
      classList: { contains: () => false },
      hasAttribute: () => false,
      getAttribute: (k) => (k === 'href' ? '../densor/main/' : null),
      closest: () => null,
    }
    document.listeners.click[0]({
      target: { closest: (sel) => (sel === 'a' ? anchor : null) },
      defaultPrevented: false,
      preventDefault () { prevented = true },
    })
    assert.equal(prevented, false)
    assert.deepEqual(calls.fetch, [])
  })

  it('click handler: same-component link under subpath (/docs/home/ -> /docs/home/blog/) DOES soft-nav', () => {
    const { document, calls } = sandbox(
      { links: 18, component: 'home', uiRootPath: '../_', withShellInit: true },
      { links: 18, component: 'home' },
      { href: 'http://hub.test/docs/home/' }
    )
    let prevented = false
    const anchor = {
      href: 'http://hub.test/docs/home/blog/',
      target: '',
      classList: { contains: () => false },
      hasAttribute: () => false,
      getAttribute: (k) => (k === 'href' ? 'blog/' : null),
      closest: () => null,
    }
    document.listeners.click[0]({
      target: { closest: (sel) => (sel === 'a' ? anchor : null) },
      defaultPrevented: false,
      preventDefault () { prevented = true },
    })
    assert.equal(prevented, true)
    assert.deepEqual(calls.fetch, ['http://hub.test/docs/home/blog/'])
  })

  it('click handler: ignores modifier-key clicks (Ctrl/Cmd/Shift/Alt/middle-click)', () => {
    const { document, calls } = sandbox(
      { links: 18, component: 'home', siteRootPath: '..', withShellInit: true },
      { links: 18, component: 'home' },
      { href: 'http://hub.test/docs/home/' }
    )
    const anchor = {
      href: 'http://hub.test/docs/home/blog/',
      target: '',
      classList: { contains: () => false },
      hasAttribute: () => false,
      getAttribute: (k) => (k === 'href' ? 'blog/' : null),
      closest: () => null,
    }
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      let prevented = false
      document.listeners.click[0]({
        ...mod,
        target: { closest: (sel) => (sel === 'a' ? anchor : null) },
        defaultPrevented: false,
        preventDefault () { prevented = true },
      })
      assert.equal(prevented, false)
    }
    assert.deepEqual(calls.fetch, [])
  })

  it('init freezes relative hrefs in nav panel and header brand before any pushState', () => {
    const makeAnchor = (raw) => {
      let cur = raw
      return {
        getAttribute: (k) => (k === 'href' ? cur : null),
        setAttribute: (k, v) => { if (k === 'href') cur = v },
        get current () { return cur },
      }
    }
    const navA1 = makeAnchor('./')
    const navA2 = makeAnchor('blog/')
    const navA3 = makeAnchor('https://example.org/ext')
    const brandA = makeAnchor('./')
    sandbox(
      { links: 3, component: 'home', withShellInit: true, navAnchors: [navA1, navA2, navA3], brandAnchors: [brandA] },
      {},
      { href: 'http://hub.test/docs/home/' }
    )
    assert.equal(navA1.current, '/docs/home/')
    assert.equal(navA2.current, '/docs/home/blog/')
    assert.equal(navA3.current, 'https://example.org/ext')
    assert.equal(brandA.current, '/docs/home/')
  })
})
