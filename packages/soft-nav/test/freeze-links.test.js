'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'soft-nav.js'), 'utf8')
const LOAD = 'http://hub.test/docs/home/'

function hrefNode (raw) {
  let cur = raw
  const node = {
    sets: 0,
    getAttribute (k) { return k === 'href' ? cur : null },
    setAttribute (k, v) {
      if (k !== 'href') return
      node.sets += 1
      cur = v
    },
    get current () { return cur },
  }
  return node
}

function iconLink (rel, raw) {
  const node = hrefNode(raw)
  node.rel = rel
  const baseGet = node.getAttribute.bind(node)
  node.getAttribute = (k) => (k === 'rel' ? rel : baseGet(k))
  return node
}

/**
 * Boots soft-nav.js against a tiny document. Lunr's search-ui.js (not deferred)
 * appends `.search-result-dropdown-menu` to `#search-input`'s parent before
 * footer soft-nav runs; hits are filled in later. Pass withMenu:false to cover
 * the "dropdown not mounted yet" fallback.
 */
function boot (opts = {}) {
  const withMenu = opts.withMenu !== false
  const withInput = opts.withInput !== false
  const withSearchBox = !!opts.withSearchBox
  const withObserver = opts.withObserver !== false
  const menuLinks = opts.menuLinks || []
  const icons = opts.icons || []
  const dropdownLinks = opts.dropdownLinks || []
  const strayLinks = opts.strayLinks || []
  const searchBoxLinks = opts.searchBoxLinks || []

  const menu = {
    links: menuLinks,
    querySelectorAll (sel) {
      if (sel === 'a[href]') return this.links.slice()
      if (sel === '.search-result-dropdown-menu a[href]') return []
      return []
    },
  }
  const parent = {
    querySelectorAll (sel) {
      if (sel === '.search-result-dropdown-menu a[href]') return dropdownLinks.slice()
      if (sel === 'a[href]') return strayLinks.slice()
      return []
    },
  }
  const input = { parentNode: parent, id: 'search-input' }
  const searchBox = {
    querySelectorAll (sel) {
      if (sel === '.search-result-dropdown-menu a[href]') return searchBoxLinks.slice()
      return []
    },
  }

  const observed = []
  let observerCb = null
  class MutationObserver {
    constructor (cb) { observerCb = cb }
    observe (target, options) {
      if (opts.observerThrows) throw new Error('observe failed')
      observed.push({ target, options })
    }
    disconnect () {}
  }

  const document = {
    body: { classList: { contains () { return false } } },
    title: '',
    addEventListener () {},
    getElementById (id) {
      if (id === 'search-input' && withInput) return input
      return null
    },
    querySelector (sel) {
      if (sel === '.body' || sel === 'main.article .content') return {}
      if (sel === '.nav-container [data-panel=menu]') return { querySelectorAll () { return [] } }
      if (sel === '.search-result-dropdown-menu') return withMenu ? menu : null
      if (sel === '.search') return withSearchBox ? searchBox : null
      return null
    },
    querySelectorAll (sel) {
      if (sel === '.header .navbar-brand a[href]') return []
      if (sel === 'head link[rel*="icon"][href]') {
        return icons.filter((link) => link.rel && link.rel.indexOf('icon') !== -1 && link.getAttribute('href'))
      }
      return []
    },
  }

  const u = new URL(opts.href || LOAD)
  const ctx = {
    document,
    URL,
    console: { warn () {}, log () {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    history: { state: null, pushState () {}, replaceState () {} },
    scrollTo () {},
    fetch: async () => ({ ok: true, text: async () => '' }),
    DOMParser: class { parseFromString () { return document } },
    CustomEvent: class CustomEvent {},
    UiBus: { events: { emit () {}, on () {} } },
  }
  if (withObserver) ctx.MutationObserver = MutationObserver
  ctx.window = ctx
  ctx.location = {
    href: u.href,
    pathname: u.pathname,
    origin: u.origin,
    assign () {},
    replace () {},
  }
  ctx.addEventListener = () => {}
  vm.createContext(ctx)
  vm.runInContext(SRC, ctx)
  return {
    menu,
    parent,
    searchBox,
    observed,
    fire () { if (observerCb) observerCb([]) },
  }
}

describe('freeze persistent icon and Lunr search hrefs', () => {
  it('freezes relative icon links against the load URL and skips absolute, root-relative, hash, and scheme hrefs', () => {
    const svg = iconLink('icon', '../_/img/favicon.svg')
    const ico = iconLink('shortcut icon', '../_/img/favicon.ico')
    const apple = iconLink('apple-touch-icon', '../_/img/apple-touch-icon.png')
    const sheet = iconLink('stylesheet', '../_/css/site.css')
    const rooted = iconLink('icon', '/_/img/favicon.svg')
    const absolute = iconLink('icon', 'https://cdn.example/favicon.svg')
    const hash = iconLink('icon', '#ignored')
    const proto = iconLink('mask-icon', '//cdn.example/icon.svg')
    boot({
      icons: [svg, ico, apple, sheet, rooted, absolute, hash, proto],
      withMenu: false,
      withInput: false,
    })
    assert.equal(svg.current, '/docs/_/img/favicon.svg')
    assert.equal(ico.current, '/docs/_/img/favicon.ico')
    assert.equal(apple.current, '/docs/_/img/apple-touch-icon.png')
    assert.equal(svg.sets, 1)
    assert.equal(sheet.current, '../_/css/site.css')
    assert.equal(sheet.sets, 0)
    assert.equal(rooted.current, '/_/img/favicon.svg')
    assert.equal(rooted.sets, 0)
    assert.equal(absolute.current, 'https://cdn.example/favicon.svg')
    assert.equal(absolute.sets, 0)
    assert.equal(hash.current, '#ignored')
    assert.equal(hash.sets, 0)
    assert.equal(proto.current, '//cdn.example/icon.svg')
    assert.equal(proto.sets, 0)
  })

  it('freezes Lunr hits already in .search-result-dropdown-menu and keeps search plus hash', () => {
    const densor = hrefNode('../densor/main/')
    const changelog = hrefNode('../asciidoctor-d/changelog/')
    const homeHash = hrefNode('../home/#_components')
    const queried = hrefNode('../densor/main/?x=1#intro')
    const rooted = hrefNode('/docs/home/changelog/')
    const external = hrefNode('https://example.org/docs/')
    const hashOnly = hrefNode('#section')
    const { observed, menu, fire } = boot({
      menuLinks: [densor, changelog, homeHash, queried, rooted, external, hashOnly],
    })
    assert.equal(densor.current, '/docs/densor/main/')
    assert.equal(changelog.current, '/docs/asciidoctor-d/changelog/')
    assert.equal(homeHash.current, '/docs/home/#_components')
    assert.equal(queried.current, '/docs/densor/main/?x=1#intro')
    assert.equal(rooted.current, '/docs/home/changelog/')
    assert.equal(rooted.sets, 0)
    assert.equal(external.current, 'https://example.org/docs/')
    assert.equal(external.sets, 0)
    assert.equal(hashOnly.current, '#section')
    assert.equal(hashOnly.sets, 0)
    assert.equal(observed.length, 1)
    assert.equal(observed[0].target, menu)
    assert.equal(observed[0].options.childList, true)
    assert.equal(observed[0].options.subtree, true)
    const before = densor.sets
    fire()
    assert.equal(densor.sets, before)
    assert.equal(densor.current, '/docs/densor/main/')
  })

  it('freezes search hits added after init and does not setAttribute again for the same href', () => {
    const menuLinks = []
    const { menu, fire } = boot({ menuLinks })
    const late = hrefNode('../densor/main/')
    menu.links.push(late)
    fire()
    assert.equal(late.current, '/docs/densor/main/')
    assert.equal(late.sets, 1)
    fire()
    assert.equal(late.sets, 1)
    assert.equal(late.current, '/docs/densor/main/')
  })

  it('observes #search-input parent when the dropdown is not mounted yet', () => {
    const dropdownLinks = []
    const stray = hrefNode('../not-a-hit/')
    const { parent, observed, fire } = boot({
      withMenu: false,
      dropdownLinks,
      strayLinks: [stray],
    })
    assert.equal(observed.length, 1)
    assert.equal(observed[0].target, parent)
    assert.equal(observed[0].options.childList, true)
    assert.equal(observed[0].options.subtree, true)
    fire()
    assert.equal(stray.current, '../not-a-hit/')
    assert.equal(stray.sets, 0)
    const late = hrefNode('../home/changelog/')
    dropdownLinks.push(late)
    fire()
    assert.equal(late.current, '/docs/home/changelog/')
    assert.equal(late.sets, 1)
    assert.equal(stray.current, '../not-a-hit/')
    fire()
    assert.equal(late.sets, 1)
  })

  it('observes .search when neither the dropdown nor #search-input is present', () => {
    const hit = hrefNode('../densor/main/')
    const { searchBox, observed } = boot({
      withMenu: false,
      withInput: false,
      withSearchBox: true,
      searchBoxLinks: [hit],
    })
    assert.equal(hit.current, '/docs/densor/main/')
    assert.equal(observed.length, 1)
    assert.equal(observed[0].target, searchBox)
  })

  it('prefers the dropdown over #search-input parent and .search', () => {
    const { menu, parent, searchBox, observed } = boot({ withSearchBox: true })
    assert.equal(observed.length, 1)
    assert.equal(observed[0].target, menu)
    assert.notEqual(observed[0].target, parent)
    assert.notEqual(observed[0].target, searchBox)
  })

  it('still freezes hits that are already rendered when MutationObserver is missing', () => {
    const hit = hrefNode('../densor/main/')
    const svg = iconLink('icon', '../_/img/favicon.svg')
    const { observed } = boot({
      withObserver: false,
      menuLinks: [hit],
      icons: [svg],
    })
    assert.equal(hit.current, '/docs/densor/main/')
    assert.equal(svg.current, '/docs/_/img/favicon.svg')
    assert.equal(observed.length, 0)
  })

  it('keeps already-frozen hits when MutationObserver.observe throws', () => {
    const hit = hrefNode('../densor/main/')
    const svg = iconLink('icon', '../_/img/favicon.svg')
    const { observed } = boot({
      observerThrows: true,
      menuLinks: [hit],
      icons: [svg],
    })
    assert.equal(hit.current, '/docs/densor/main/')
    assert.equal(svg.current, '/docs/_/img/favicon.svg')
    assert.equal(observed.length, 0)
  })

  it('freezes icons when the page has no search chrome', () => {
    const svg = iconLink('icon', '../_/img/favicon.svg')
    const { observed } = boot({
      withMenu: false,
      withInput: false,
      icons: [svg],
    })
    assert.equal(svg.current, '/docs/_/img/favicon.svg')
    assert.equal(observed.length, 0)
  })
})
