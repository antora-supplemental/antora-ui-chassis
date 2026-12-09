'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const BUS_SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'ui-bus', 'js', 'ui-bus.js'), 'utf8')
const SOFT_NAV_SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')
const ORIGIN = 'http://hub.test'

function boot (initialPath) {
  const fetches = []
  const listeners = {}
  const article = { innerHTML: '<p>live</p>', style: {}, scrollTop: 0, appendChild () {}, scrollTo () {} }
  const document = {
    body: { classList: { contains: () => false }, scrollTop: 0 },
    documentElement: { scrollTop: 0 },
    scrollingElement: { scrollTop: 0 },
    title: 'Glossary',
    addEventListener () {},
    dispatchEvent () {},
    getElementById () { return null },
    importNode () { return { firstChild: null, querySelectorAll () { return [] } } },
    querySelector (sel) {
      if (sel === '.body') return {}
      if (sel === 'main.article .content') return article
      if (sel === 'title') return { textContent: 'Next' }
      return null
    },
    querySelectorAll () { return [] },
  }
  const u = new URL(ORIGIN + (initialPath || '/home/glossary/'))
  const ctx = {
    document,
    URL,
    console: { warn () {}, log () {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    CustomEvent: class CustomEvent {},
    history: {
      state: { softNav: true, docNav: true },
      pushState () {},
      replaceState () {},
    },
    scrollTo () {},
    fetch: async (url) => {
      fetches.push(url)
      return { ok: true, redirected: false, url, text: async () => '<html><title>Next</title></html>' }
    },
    DOMParser: class { parseFromString () { return document } },
  }
  ctx.window = ctx
  ctx.location = {
    href: u.href,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
    origin: u.origin,
    assign () {},
    replace () {},
  }
  ctx.addEventListener = (name, fn) => {
    ;(listeners[name] || (listeners[name] = [])).push(fn)
  }
  vm.createContext(ctx)
  vm.runInContext(BUS_SRC, ctx)
  vm.runInContext(SOFT_NAV_SRC, ctx)
  return {
    ctx,
    UiBus: ctx.UiBus,
    fetches,
    triggerPopstate (nextPath, state) {
      const next = new URL(ORIGIN + nextPath)
      ctx.location.href = next.href
      ctx.location.pathname = next.pathname
      ctx.location.search = next.search
      ctx.location.hash = next.hash
      for (const fn of listeners.popstate || []) fn({ state })
    },
  }
}

describe('SoftNav UiBus nav:route and nav:popstate', () => {
  it('updates currentRoute on nav:route so hash-only popstate on that route does not fetch', () => {
    const s = boot('/home/glossary/')
    s.UiBus.events.emit('nav:route', { url: ORIGIN + '/home/glossary/entity/' })
    s.triggerPopstate('/home/glossary/entity/#_details', { glossary: true })
    assert.deepEqual(s.fetches, [])
  })

  it('emits nav:popstate and skips fetch when an in-page app claims the route', () => {
    const s = boot('/home/glossary/')
    s.UiBus.events.emit('nav:route', { url: ORIGIN + '/home/glossary/entity/' })
    const seen = []
    s.UiBus.events.on('nav:popstate', (claim) => {
      seen.push(claim.url)
      if (claim.url.includes('/home/glossary/')) claim.handled = true
    })
    s.triggerPopstate('/home/glossary/letters/e/', { glossary: true })
    assert.deepEqual(seen, [ORIGIN + '/home/glossary/letters/e/'])
    assert.deepEqual(s.fetches, [])

    // Also verifies currentRoute updated to letters/e/
    s.triggerPopstate('/home/glossary/letters/e/#top', { glossary: true })
    assert.deepEqual(s.fetches, [])
  })

  it('falls through to fetch navigate when no listener claims nav:popstate', () => {
    const s = boot('/home/glossary/')
    s.UiBus.events.on('nav:popstate', () => {})
    s.triggerPopstate('/home/nomenclature/', { softNav: true })
    assert.deepEqual(s.fetches, [ORIGIN + '/home/nomenclature/'])
  })
})
