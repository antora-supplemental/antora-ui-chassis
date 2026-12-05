'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')

/** Minimal page: a body class and a sidebar with `links` nav links. */
function fakePage ({ notFound = false, links = 0 } = {}) {
  const classes = new Set(notFound ? ['status-404'] : [])
  const menu = { scrollTop: 0, querySelectorAll: (sel) => (sel === 'a.nav-link' ? new Array(links).fill({}) : []) }
  return {
    body: { classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) } },
    title: '',
    querySelector: (sel) => (sel === '.nav-container [data-panel=menu]' ? menu : null),
    querySelectorAll: () => [],
  }
}

/** Run soft-nav.js against a fake live page; the init guard (no .body) returns right after SoftNav is published. */
function sandbox (live, dest) {
  const calls = { assign: [], replace: [], pushState: [], regions: 0 }
  const document = fakePage(live)
  const ctx = {
    document,
    URL,
    console: { warn () {}, log () {} },
    setTimeout,
    clearTimeout,
    DOMParser: class { parseFromString () { return fakePage(dest) } },
    fetch: async () => ({ ok: true, text: async () => '<html></html>' }),
    history: { pushState: (...a) => calls.pushState.push(a), replaceState () {}, state: null },
    location: null,
  }
  ctx.window = ctx
  ctx.location = {
    href: 'http://hub.test/docs/live/',
    pathname: '/docs/live/',
    origin: 'http://hub.test',
    assign: (u) => calls.assign.push(u),
    replace: (u) => calls.replace.push(u),
  }
  ctx.addEventListener = () => {}
  ctx.UiBus = { events: { emit () {}, on () {} } }
  vm.createContext(ctx)
  vm.runInContext(SRC, ctx)
  return { ctx, calls, SoftNav: ctx.SoftNav }
}

describe('404 shell is reloaded, not soft-swapped', () => {
  it('needsShellReload: 404 live shell with an empty sidebar, normal destination', () => {
    const { SoftNav } = sandbox({ notFound: true, links: 0 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 18 })), true)
  })
  it('needsShellReload: 404 shell whose sidebar was hydrated (site-nav-tree) keeps the soft swap', () => {
    const { SoftNav } = sandbox({ notFound: true, links: 18 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 18 })), false)
  })
  it('needsShellReload: empty live sidebar, destination with nav', () => {
    const { SoftNav } = sandbox({ links: 0 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 3 })), true)
  })
  it('needsShellReload: normal page to normal page keeps the soft swap', () => {
    const { SoftNav } = sandbox({ links: 18 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 18 })), false)
  })
  it('needsShellReload: two nav-less pages do not loop into hard loads', () => {
    const { SoftNav } = sandbox({ links: 0 }, {})
    assert.equal(SoftNav.needsShellReload(fakePage({ links: 0 })), false)
  })
  it('navigate() from a hydrated 404 shell swaps softly and drops the stale status-404 body class', async () => {
    const { SoftNav, calls, ctx } = sandbox({ notFound: true, links: 18 }, { links: 18 })
    assert.ok(ctx.document.body.classList.contains('status-404'))
    await SoftNav.navigate('http://hub.test/docs/home/').catch(() => {})
    assert.deepEqual(calls.assign, [])
    assert.equal(calls.pushState.length, 1)
    assert.ok(!ctx.document.body.classList.contains('status-404'))
  })
  it('navigate() from the 404 page hard-loads the destination and does not touch history', async () => {
    const { SoftNav, calls } = sandbox({ notFound: true, links: 0 }, { links: 18 })
    await SoftNav.navigate('http://hub.test/docs/home/')
    assert.deepEqual(calls.assign, ['http://hub.test/docs/home/'])
    assert.deepEqual(calls.pushState, [])
  })
})