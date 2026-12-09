'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SOFT_NAV_SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')
const ORIGIN = 'http://hub.test'

function createMiniBus () {
  const map = Object.create(null)
  return {
    events: {
      on (name, fn) {
        ;(map[name] || (map[name] = [])).push(fn)
        return () => {}
      },
      emit (name, detail) {
        for (const fn of (map[name] || []).slice()) fn(detail)
      },
    },
  }
}

function boot (initialPath, lateBus) {
  const fetches = []
  const listeners = {}
  const docListeners = {}
  const article = { innerHTML: '<p>live</p>', style: {}, scrollTop: 0, appendChild () {}, scrollTo () {} }
  const document = {
    readyState: lateBus ? 'loading' : 'complete',
    body: { classList: { contains: () => false }, scrollTop: 0 },
    documentElement: { scrollTop: 0 },
    scrollingElement: { scrollTop: 0 },
    title: 'Glossary',
    addEventListener (name, fn) {
      ;(docListeners[name] || (docListeners[name] = [])).push(fn)
    },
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
  if (!lateBus) ctx.UiBus = createMiniBus()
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
  vm.runInContext(SOFT_NAV_SRC, ctx)
  if (lateBus) {
    ctx.UiBus = createMiniBus()
    document.readyState = 'interactive'
    for (const fn of docListeners.DOMContentLoaded || []) fn()
  }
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

describe('SoftNav 0.1.x UiBus nav:route and nav:popstate', () => {
  it('updates currentRoute on nav:route even when UiBus loads after soft-nav before DOMContentLoaded', () => {
    const s = boot('/home/glossary/', true)
    s.UiBus.events.emit('nav:route', { url: ORIGIN + '/home/glossary/entity/' })
    s.triggerPopstate('/home/glossary/entity/#_details', { glossary: true })
    assert.deepEqual(s.fetches, [])
  })

  it('emits nav:popstate and skips fetch when claimed', () => {
    const s = boot('/home/glossary/', false)
    s.UiBus.events.emit('nav:route', { url: ORIGIN + '/home/glossary/entity/' })
    s.UiBus.events.on('nav:popstate', (claim) => {
      if (claim.url.includes('/home/glossary/')) claim.handled = true
    })
    s.triggerPopstate('/home/glossary/letters/e/', { glossary: true })
    assert.deepEqual(s.fetches, [])
    s.triggerPopstate('/home/glossary/letters/e/#top', { glossary: true })
    assert.deepEqual(s.fetches, [])
  })

  it('falls through to fetch navigate when unclaimed', () => {
    const s = boot('/home/glossary/', false)
    s.UiBus.events.on('nav:popstate', () => {})
    s.triggerPopstate('/home/nomenclature/', { softNav: true })
    assert.deepEqual(s.fetches, [ORIGIN + '/home/nomenclature/'])
  })
})
