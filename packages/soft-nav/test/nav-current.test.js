'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')
const ORIGIN = 'http://hub.test'

function makeClassList (initial) {
  const classes = new Set(initial)
  return {
    contains: (c) => classes.has(c),
    add: (...cs) => { for (const c of cs) classes.add(c) },
    remove: (...cs) => { for (const c of cs) classes.delete(c) },
  }
}

function navItem (href, classNames, depth) {
  const li = {
    tagName: 'LI',
    depth,
    classList: makeClassList(classNames),
    parentNode: null,
    getAttribute (k) { return k === 'data-depth' ? String(depth) : null },
  }
  li.link = {
    href,
    classList: makeClassList(['nav-link']),
    getAttribute (k) { return k === 'href' ? href : null },
    setAttribute (k, v) { if (k === 'href') this.href = v },
    closest (sel) { return sel === 'li.nav-item' ? li : null },
  }
  return li
}

function flags (el) {
  return ['is-current-page', 'is-current-path', 'is-active'].filter((c) => el.classList.contains(c))
}

/**
 * Boots soft-nav.js against a tiny sidebar and soft-navigates. The nav region
 * keeps the live menu and calls markNavCurrentByUrl when nav.nav-menu exists.
 */
function boot () {
  const items = []
  const menu = {
    classList: makeClassList(['nav-menu']),
    scrollTop: 0,
    querySelector (sel) { return sel === 'nav.nav-menu' ? menu : null },
    querySelectorAll (sel) {
      if (sel === 'a.nav-link' || sel === 'a[href]') return items.map((i) => i.link)
      if (sel === '.nav-item.is-current-page') return items.filter((i) => i.classList.contains('is-current-page'))
      if (sel === '.nav-item.is-current-path') return items.filter((i) => i.classList.contains('is-current-path'))
      if (sel === 'li.nav-item[data-depth="0"]') return items.filter((i) => i.depth === 0)
      if (sel === 'li.nav-item[data-depth="0"] > a.nav-link') return items.filter((i) => i.depth === 0).map((i) => i.link)
      return []
    },
  }
  const section = navItem('/docs/home/blog/', ['nav-item', 'is-active', 'is-current-path'], 0)
  const blog = navItem('/docs/home/blog/thread-local-gc-tgc/', ['nav-item', 'is-active', 'is-current-page'], 1)
  const overview = navItem('/docs/home/', ['nav-item', 'is-active'], 0)
  section.parentNode = menu
  blog.parentNode = section
  overview.parentNode = menu
  items.push(section, blog, overview)

  const article = { innerHTML: '<p>live</p>', style: {}, scrollTop: 0, appendChild () {}, scrollTo () {} }
  const calls = { assign: [], replace: [], pushState: [] }
  const document = {
    body: { classList: makeClassList(['article']), scrollTop: 0 },
    documentElement: { scrollTop: 0 },
    scrollingElement: { scrollTop: 0 },
    title: 'Home',
    addEventListener () {},
    dispatchEvent () {},
    getElementById () { return null },
    importNode () { return { firstChild: null, querySelectorAll () { return [] } } },
    querySelector (sel) {
      if (sel === '.nav-container [data-panel=menu]') return menu
      if (sel === '.nav-container') return { hasAttribute () { return false }, getAttribute () { return null } }
      if (sel === '.body') return {}
      if (sel === 'main.article .content') return article
      if (sel === 'title') return { textContent: 'Dest' }
      return null
    },
    querySelectorAll () { return [] },
  }
  const href = ORIGIN + '/docs/home/blog/thread-local-gc-tgc/'
  const u = new URL(href)
  const ctx = {
    document,
    URL,
    console: { warn () {}, log () {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    CustomEvent: class CustomEvent {},
    history: {
      state: null,
      pushState: (...args) => { calls.pushState.push(args) },
      replaceState () {},
    },
    scrollTo () {},
    fetch: async () => ({ ok: true, redirected: false, url: href, text: async () => '<html></html>' }),
    DOMParser: class { parseFromString () { return document } },
    UiBus: { events: { emit () {}, on () {} } },
  }
  ctx.window = ctx
  ctx.location = {
    href: u.href,
    pathname: u.pathname,
    origin: u.origin,
    assign: (target) => calls.assign.push(target),
    replace: (target) => calls.replace.push(target),
  }
  ctx.addEventListener = () => {}
  vm.createContext(ctx)
  vm.runInContext(SRC, ctx)
  return { SoftNav: ctx.SoftNav, section, blog, overview, calls }
}

async function go (url) {
  const s = boot()
  await s.SoftNav.navigate(url)
  assert.deepEqual(s.calls.assign, [], 'soft nav hard-loaded instead of patching the current page')
  assert.equal(s.calls.pushState.length, 1)
  return s
}

describe('markNavCurrentByUrl', () => {
  it('clears the previous current page when nothing in the sidebar matches, and leaves expansion alone', async () => {
    const s = await go(ORIGIN + '/docs/home/proposals/tgc-design-0.1.0/')
    assert.deepEqual(flags(s.section), ['is-active'])
    assert.deepEqual(flags(s.blog), ['is-active'])
    assert.deepEqual(flags(s.overview), ['is-active'])
  })

  it('still matches the same link when the URL has a hash', async () => {
    const s = await go(ORIGIN + '/docs/home/blog/thread-local-gc-tgc/#_design')
    assert.deepEqual(flags(s.blog), ['is-current-page', 'is-active'])
    assert.deepEqual(flags(s.section), ['is-current-path', 'is-active'])
    assert.deepEqual(flags(s.overview), ['is-active'])
  })

  it('still matches after trailing-slash and index.html normalisation', async () => {
    const slashes = await go(ORIGIN + '/docs/home/blog/thread-local-gc-tgc///')
    assert.deepEqual(flags(slashes.blog), ['is-current-page', 'is-active'])
    assert.deepEqual(flags(slashes.section), ['is-current-path', 'is-active'])
    const index = await go(ORIGIN + '/docs/home/blog/thread-local-gc-tgc/index.html')
    assert.deepEqual(flags(index.blog), ['is-current-page', 'is-active'])
    assert.deepEqual(flags(index.section), ['is-current-path', 'is-active'])
  })

  it('moves the current markers onto the matched page and keeps is-active on the page that was left', async () => {
    const s = await go(ORIGIN + '/docs/home/#_blog')
    assert.deepEqual(flags(s.overview), ['is-current-page', 'is-active'])
    assert.deepEqual(flags(s.blog), ['is-active'])
    assert.deepEqual(flags(s.section), ['is-active'])
  })
})
