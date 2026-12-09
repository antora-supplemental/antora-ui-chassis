/**
 * SoftNav — same-origin soft navigation bus for Antora UI chrome.
 *
 * Intercepts in-article (and same-component nav) links, fetches the next page,
 * swaps registered regions (mast / article; nav prefers in-place current sync),
 * then emits lifecycle events so consumers rebind without SoftNav naming them.
 *
 * Same-component links soft-navigate in place. With site-nav-tree (multi-root
 * forest), nav-panel `.nav-link` clicks soft-navigate across components too;
 * other cross-component links still hard-load.
 *
 * On each successful load the content column scrolls to the URL fragment when
 * that id is in the new document (below the sticky header); otherwise it
 * scrolls to the top. For a short window after a fragment scroll, the target
 * is re-aligned if images or themed-svg change the article height. Fragment
 * scrolls are instant, so a smooth `scroll-behavior` on `html` does not cancel
 * the watch. A user scroll does. The nav scrollport is left alone. A
 * hash-only history change (same pathname and search) is not a navigation.
 *
 * Public API:
 *   SoftNav.on('before'|'loaded'|'failed', handler) -> unsubscribe
 *   SoftNav.registerRegion({ id, extract(doc), apply(fresh, ctx) })
 *   SoftNav.navigate(url)
 *   SoftNav.needsShellReload(doc)
 *   SoftNav.transition = 'none' | 'crossfade'  (default: none — DeepWiki-like)
 *   SoftNav.replaceNav = false | true          (default: false — patch currents)
 *   SoftNav.crossComponentForest = true | false | 'auto'  (default: 'auto')
 *
 * DOM events (detail = ctx): soft-nav:before | soft-nav:loaded | soft-nav:failed
 * Compat: also fires doc-nav:loaded on successful swaps.
 */
;(function (global) {
  'use strict'

  var FADE_MS = 180
  var listeners = { before: [], loaded: [], failed: [] }
  var regions = Object.create(null)

  function emit (event, detail) {
    var list = listeners[event] || []
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](detail)
      } catch (err) {
        console.warn('[soft-nav] listener error on ' + event, err)
      }
    }
    document.dispatchEvent(new CustomEvent('soft-nav:' + event, { detail: detail }))
    if (event === 'loaded') {
      document.dispatchEvent(new CustomEvent('doc-nav:loaded', { detail: detail }))
    }
  }

  var SoftNav = {
    transition: 'none',
    replaceNav: false,
    crossComponentForest: 'auto',
    on: function (event, handler) {
      if (!listeners[event]) listeners[event] = []
      listeners[event].push(handler)
      return function unsubscribe () {
        var list = listeners[event]
        if (!list) return
        var i = list.indexOf(handler)
        if (i >= 0) list.splice(i, 1)
      }
    },
    registerRegion: function (spec) {
      if (!spec || !spec.id || typeof spec.extract !== 'function' || typeof spec.apply !== 'function') {
        throw new Error('SoftNav.registerRegion requires { id, extract, apply }')
      }
      regions[spec.id] = spec
      return SoftNav
    },
    navigate: function (url) {
      return navigate(url, true)
    },
    needsShellReload: function (doc) {
      return needsShellReload(doc)
    },
  }

  function pageUrl (url) {
    return new URL(url, window.location.href)
  }

  /** Pathname + search, no hash. Same-document fragment changes compare equal. */
  function documentRoute (url) {
    try {
      var u = pageUrl(url)
      return u.pathname + u.search
    } catch (e) {
      return ''
    }
  }

  // Last document SoftNav committed. Boot value is the loaded location.
  var currentRoute = documentRoute(window.location.href)

  function rememberRoute (url) {
    var route = documentRoute(url)
    if (route) currentRoute = route
  }

  // A few pixels under the sticky header so a target is not flush with the chrome.
  var FRAGMENT_PAD = 12

  function stickyHeaderClearance () {
    var el = null
    if (document.querySelector) {
      el =
        document.querySelector('.header') ||
        document.querySelector('.valentus-header') ||
        document.querySelector('.valentus-doc-mast')
    }
    var h = el && typeof el.offsetHeight === 'number' && el.offsetHeight > 0 ? el.offsetHeight : 0
    return h + FRAGMENT_PAD
  }

  function fragmentId (url) {
    var hash
    try {
      hash = pageUrl(url).hash
    } catch (e) {
      return ''
    }
    if (!hash || hash.length < 2) return ''
    var id = hash.slice(1)
    try {
      id = decodeURIComponent(id)
    } catch (e2) { /* keep the raw id */ }
    return id
  }

  // How long to follow a fragment while images and themed-svg finish loading.
  var FRAGMENT_REANCHOR_MS = 2000
  var fragmentWatch = null
  // html { scroll-behavior: smooth } makes our scrollTo look like a user scroll.
  var fragmentScrollDepth = 0
  var fragmentScrollLeftover = 0

  function currentScrollY () {
    if (document.scrollingElement && typeof document.scrollingElement.scrollTop === 'number') {
      return document.scrollingElement.scrollTop
    }
    if (typeof window.pageYOffset === 'number') return window.pageYOffset
    return 0
  }

  function fragmentTargetTop (el) {
    if (!el) return null
    try {
      var y = currentScrollY()
      var top = 0
      if (typeof el.getBoundingClientRect === 'function') {
        top = el.getBoundingClientRect().top + y - stickyHeaderClearance()
      } else if (typeof el.offsetTop === 'number') {
        top = el.offsetTop - stickyHeaderClearance()
      } else {
        return null
      }
      if (top < 0) top = 0
      return top
    } catch (e) {
      return null
    }
  }

  function writeWindowScroll (top) {
    fragmentScrollDepth++
    var root = document.documentElement
    var prevBehavior = ''
    if (root && root.style) {
      prevBehavior = root.style.scrollBehavior || ''
      root.style.scrollBehavior = 'auto'
    }
    try {
      if (document.scrollingElement) document.scrollingElement.scrollTop = top
      if (root) root.scrollTop = top
      if (document.body) document.body.scrollTop = top
      if (typeof window.scrollTo === 'function') {
        try {
          window.scrollTo({ left: 0, top: top, behavior: 'instant' })
        } catch (e) {
          window.scrollTo(0, top)
        }
      }
    } finally {
      if (root && root.style) root.style.scrollBehavior = prevBehavior
      fragmentScrollDepth--
      fragmentScrollLeftover = 1
    }
  }

  function stopFragmentWatch () {
    if (!fragmentWatch) return
    var watch = fragmentWatch
    fragmentWatch = null
    watch.stop()
  }

  function isUserScrollKey (ev) {
    if (!ev) return false
    var k = ev.key
    if (k !== ' ' && k !== 'Spacebar' && k !== 'PageUp' && k !== 'PageDown' &&
        k !== 'ArrowUp' && k !== 'ArrowDown' && k !== 'ArrowLeft' && k !== 'ArrowRight') return false
    var t = ev.target
    var tag = t && t.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return false
    return true
  }

  function armFragmentReanchor (el, alignedTo) {
    stopFragmentWatch()
    if (!el || alignedTo == null) return
    var cancelled = false
    var cleaners = []
    var observer = null
    var timer = null
    var deadline = Date.now() + FRAGMENT_REANCHOR_MS

    function listen (target, type, fn) {
      if (!target || typeof target.addEventListener !== 'function') return
      target.addEventListener(type, fn)
      cleaners.push(function () {
        if (typeof target.removeEventListener === 'function') target.removeEventListener(type, fn)
      })
    }

    function stop () {
      if (cancelled) return
      cancelled = true
      if (observer && typeof observer.disconnect === 'function') observer.disconnect()
      observer = null
      if (timer != null && typeof window.clearTimeout === 'function') window.clearTimeout(timer)
      timer = null
      var i
      for (i = 0; i < cleaners.length; i++) cleaners[i]()
      cleaners = []
      if (fragmentWatch && fragmentWatch.stop === stop) fragmentWatch = null
    }

    function realign () {
      if (cancelled) return
      if (Date.now() > deadline) { stop(); return }
      var top = fragmentTargetTop(el)
      if (top == null || top === alignedTo) return
      alignedTo = top
      writeWindowScroll(top)
    }

    function onScroll () {
      if (cancelled) return
      if (fragmentScrollDepth) return
      if (fragmentScrollLeftover) { fragmentScrollLeftover = 0; return }
      if (Math.abs(currentScrollY() - alignedTo) <= 1) return
      stop()
    }

    function onKey (ev) {
      if (isUserScrollKey(ev)) stop()
    }

    listen(window, 'wheel', stop)
    listen(document, 'wheel', stop)
    listen(window, 'touchmove', stop)
    listen(document, 'touchmove', stop)
    listen(window, 'keydown', onKey)
    listen(document, 'keydown', onKey)
    listen(window, 'scroll', onScroll)

    var root = document.querySelector && (
      document.querySelector('article.doc') ||
      document.querySelector('main.article .content') ||
      document.querySelector('main.article') ||
      document.querySelector('article')
    )
    if (root && typeof window.ResizeObserver === 'function') {
      try {
        observer = new window.ResizeObserver(function () { realign() })
        observer.observe(root)
      } catch (e) {
        observer = null
      }
    }
    if (root && typeof root.querySelectorAll === 'function') {
      var nodes = root.querySelectorAll('img, themed-svg')
      var n
      for (n = 0; nodes && n < nodes.length; n++) {
        listen(nodes[n], 'load', realign)
        listen(nodes[n], 'error', realign)
      }
    }
    if (typeof window.setTimeout === 'function') {
      timer = window.setTimeout(stop, FRAGMENT_REANCHOR_MS)
      if (timer && typeof timer.unref === 'function') timer.unref()
    }
    fragmentWatch = { stop: stop }
  }

  function scrollFragmentIntoView (el) {
    var top = fragmentTargetTop(el)
    if (top == null) top = 0
    writeWindowScroll(top)
    armFragmentReanchor(el, top)
  }

  function scrollToUrlFragment (url) {
    var id = fragmentId(url)
    if (!id || !document.getElementById) return false
    var el = document.getElementById(id)
    if (!el) return false
    scrollFragmentIntoView(el)
    return true
  }

  var initialHref = window.location.href
  var cachedSiteBasePrefix = null

  function siteBasePrefix () {
    if (cachedSiteBasePrefix !== null) return cachedSiteBasePrefix
    try {
      var searchEl = document.querySelector && document.querySelector('[data-site-root-path]')
      if (searchEl) {
        var siteRoot = searchEl.getAttribute('data-site-root-path')
        if (siteRoot !== null) {
          var sp = new URL((siteRoot.replace(/\/+$/, '') || '') + '/', initialHref).pathname
          cachedSiteBasePrefix = sp.charAt(sp.length - 1) === '/' ? sp : sp + '/'
          return cachedSiteBasePrefix
        }
      }
      var siteEl = document.getElementById && document.getElementById('site-script')
      var uiRoot = siteEl && siteEl.getAttribute('data-ui-root-path')
      if (uiRoot) {
        var uiPath = new URL(uiRoot.replace(/\/+$/, '') + '/', initialHref).pathname
        var segs = uiPath.split('/').filter(Boolean)
        segs.pop()
        cachedSiteBasePrefix = segs.length ? '/' + segs.join('/') + '/' : '/'
        return cachedSiteBasePrefix
      }
    } catch (e) { /* fall through */ }
    return '/'
  }

  function sameOrigin (url) {
    try {
      return pageUrl(url).origin === window.location.origin
    } catch (e) {
      return false
    }
  }

  function samePath (url) {
    try {
      return pageUrl(url).pathname === window.location.pathname
    } catch (e) {
      return false
    }
  }

  function componentName (url) {
    try {
      var path = pageUrl(url).pathname
      var prefix = siteBasePrefix()
      if (prefix !== '/') {
        if (path.indexOf(prefix) !== 0) return ''
        path = path.slice(prefix.length)
      }
      var parts = path.split('/').filter(Boolean)
      return parts[0] || ''
    } catch (e) {
      return ''
    }
  }

  function sameComponent (url) {
    var a = componentName(url)
    var b = componentName(window.location.href)
    return !!(a && b && a === b)
  }

  function navForestMenuLink (a) {
    return (
      a &&
      a.classList &&
      a.classList.contains('nav-link') &&
      a.closest &&
      a.closest('.nav-container [data-panel=menu]')
    )
  }

  function siteForestEnabled () {
    var mode = SoftNav.crossComponentForest
    if (mode === false) return false
    if (mode === true) return true
    var menu = document.querySelector('.nav-container [data-panel=menu]')
    if (!menu) return false
    return menu.querySelectorAll('li.nav-item[data-depth="0"]').length > 1
  }

  function targetInForest (url) {
    if (!siteForestEnabled()) return false
    var targetComp = componentName(url)
    if (!targetComp) return false
    var menu = document.querySelector('.nav-container [data-panel=menu]')
    if (!menu) return false
    var roots = menu.querySelectorAll('li.nav-item[data-depth="0"] > a.nav-link')
    for (var i = 0; i < roots.length; i++) {
      var href = resolveForestNavHref(roots[i])
      if (href && componentName(href) === targetComp) return true
    }
    return false
  }

  function resolveForestNavHref (a) {
    if (!a) return ''
    if (typeof window.siteNavTreePrepareNavMenu === 'function') {
      window.siteNavTreePrepareNavMenu(document.querySelector('.nav-container [data-panel=menu]'))
    }
    var raw = a.getAttribute('href') || a.href
    if (typeof window.siteNavTreeResolveNavLink === 'function') {
      var resolved = window.siteNavTreeResolveNavLink(raw)
      if (resolved) return resolved
    }
    try {
      return pageUrl(raw).href
    } catch (e) {
      return a.href
    }
  }

  function normalizePath (href) {
    try {
      var u = pageUrl(href)
      var path = u.pathname || '/'
      path = path.replace(/\/index\.html$/i, '/')
      if (path.length > 1) path = path.replace(/\/+$/, '/') || '/'
      return path
    } catch (e) {
      return String(href || '').split(/[?#]/)[0]
    }
  }

  function absolutize (rootEl, destHref) {
    if (!rootEl) return
    var base = pageUrl(destHref)
    ;['href', 'src'].forEach(function (attr) {
      ;[].forEach.call(rootEl.querySelectorAll('[' + attr + ']'), function (el) {
        var raw = el.getAttribute(attr)
        if (!raw || raw.charAt(0) === '#' || raw.indexOf('mailto:') === 0 || raw.indexOf('javascript:') === 0) {
          return
        }
        try {
          el.setAttribute(attr, new URL(raw, base).href)
        } catch (e) {
          /* leave as-is */
        }
      })
    })
  }

  /**
   * Freeze relative hrefs inside persistent chrome (live nav panel, header brand,
   * document icons, and Lunr search results) against the initial document URL
   * before pushState changes directory depth.
   */
  function freezePersistentRelativeHrefs () {
    var base
    try {
      base = new URL(initialHref)
    } catch (e) {
      return
    }
    function freezeHref (a) {
      if (!a || !a.getAttribute || !a.setAttribute) return
      var raw = a.getAttribute('href')
      if (!raw || raw.charAt(0) === '#' || raw.charAt(0) === '/' || /^[a-z][a-z0-9+.-]*:/i.test(raw)) {
        return
      }
      try {
        var resolved = new URL(raw, base)
        if (resolved.origin !== base.origin) return
        var next = resolved.pathname + resolved.search + resolved.hash
        if (next !== raw) a.setAttribute('href', next)
      } catch (e) { /* leave as-is */ }
    }
    var panel = document.querySelector('.nav-container [data-panel=menu]')
    if (panel && panel.querySelectorAll) {
      ;[].forEach.call(panel.querySelectorAll('a[href]'), freezeHref)
    }
    if (document.querySelectorAll) {
      ;[].forEach.call(document.querySelectorAll('.header .navbar-brand a[href]'), freezeHref)
      ;[].forEach.call(document.querySelectorAll('head link[rel*="icon"][href]'), freezeHref)
    }
    function canQuery (el) {
      return !!(el && el.querySelectorAll)
    }
    var searchMenu = document.querySelector('.search-result-dropdown-menu')
    var searchInput = document.getElementById && document.getElementById('search-input')
    var searchParent = searchInput && searchInput.parentNode
    var searchBox = document.querySelector('.search')
    var searchScope = canQuery(searchMenu) ? searchMenu : (canQuery(searchParent) ? searchParent : (canQuery(searchBox) ? searchBox : null))
    if (!searchScope) return
    var freezeSearchLinks = function () {
      try {
        var links = searchScope.querySelectorAll('.search-result-dropdown-menu a[href]')
        if ((!links || !links.length) && canQuery(searchMenu)) links = searchMenu.querySelectorAll('a[href]')
        if (links) ;[].forEach.call(links, freezeHref)
      } catch (e) { /* leave hrefs as-is */ }
    }
    freezeSearchLinks()
    if (typeof MutationObserver === 'function') {
      try {
        new MutationObserver(freezeSearchLinks).observe(searchScope, { childList: true, subtree: true })
      } catch (e) { /* hits already in the tree stay frozen */ }
    }
  }

  function bindBreadcrumbDropdowns (scope) {
    if (!scope) return
    ;[].forEach.call(scope.querySelectorAll('.valentus-bc-dropdown'), function (el) {
      el.addEventListener('click', function (e) {
        e.stopPropagation()
      })
    })
    ;[].forEach.call(scope.querySelectorAll('[data-valentus-toggle]'), function (button) {
      if (button.getAttribute('data-valentus-bound')) return
      button.setAttribute('data-valentus-bound', '1')
      var id = button.getAttribute('data-valentus-toggle')
      if (!id) return
      var list = document.getElementById(id)
      if (!list) return
      button.addEventListener('click', function (e) {
        e.preventDefault()
        e.stopPropagation()
        var isHidden = list.hasAttribute('hidden')
        ;[].forEach.call(document.querySelectorAll('.valentus-bc-dropdown'), function (dd) {
          if (dd === list) return
          dd.setAttribute('hidden', 'hidden')
        })
        ;[].forEach.call(document.querySelectorAll('[data-valentus-toggle]'), function (b) {
          b.setAttribute('aria-expanded', 'false')
        })
        if (isHidden) {
          list.removeAttribute('hidden')
          button.setAttribute('aria-expanded', 'true')
        } else {
          list.setAttribute('hidden', 'hidden')
          button.setAttribute('aria-expanded', 'false')
        }
      })
    })
  }

  function extractTitle (doc) {
    var t = doc.querySelector('title')
    return t ? t.textContent : document.title
  }

  function navScrollEl () {
    return document.querySelector('.nav-container [data-panel=menu]')
  }

  function readNavScroll () {
    var el = navScrollEl()
    return el ? el.scrollTop || 0 : 0
  }

  function writeNavScroll (y) {
    var el = navScrollEl()
    if (!el) return
    el.scrollTop = y
    if (typeof window.siteNavTreeSaveScroll === 'function') window.siteNavTreeSaveScroll()
  }

  function scrollContentToTop () {
    stopFragmentWatch()
    var articleHost =
      document.querySelector('main.article .content') ||
      document.querySelector('main.article') ||
      document.querySelector('article.doc') ||
      document.querySelector('.valentus-article .content')
    if (articleHost && typeof articleHost.scrollTo === 'function') {
      try {
        articleHost.scrollTo(0, 0)
      } catch (e) {
        articleHost.scrollTop = 0
      }
    } else if (articleHost) {
      articleHost.scrollTop = 0
    }
    window.scrollTo(0, 0)
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0
    if (document.documentElement) document.documentElement.scrollTop = 0
    if (document.body) document.body.scrollTop = 0
  }

  function markNavCurrentByUrl (url) {
    if (typeof window.siteNavTreeMarkCurrentByPath === 'function') {
      window.siteNavTreeMarkCurrentByPath(url)
      return
    }
    var menu = document.querySelector('.nav-container [data-panel=menu]')
    if (!menu) return
    var want = normalizePath(url)
    var matches = []
    menu.querySelectorAll('a.nav-link').forEach(function (a) {
      if (normalizePath(a.getAttribute('href') || a.href) === want) {
        var li = a.closest('li.nav-item')
        if (li) matches.push(li)
      }
    })
    // Drop the previous page's current markers before deciding there is no match.
    // An unlisted page (changelog detail, proposal, keyword) would otherwise
    // leave them in place. .is-active stays so an expanded section stays open.
    menu.querySelectorAll('.nav-item.is-current-page').forEach(function (el) {
      el.classList.remove('is-current-page')
    })
    menu.querySelectorAll('.nav-item.is-current-path').forEach(function (el) {
      el.classList.remove('is-current-path')
    })
    if (!matches.length) return
    matches.sort(function (a, b) {
      return (parseInt(b.getAttribute('data-depth'), 10) || 0) - (parseInt(a.getAttribute('data-depth'), 10) || 0)
    })
    var best = matches[0]
    best.classList.add('is-current-page', 'is-active')
    var node = best.parentNode
    while (node && !(node.classList && node.classList.contains('nav-menu'))) {
      if (node.tagName === 'LI' && node.classList.contains('nav-item')) {
        node.classList.add('is-active', 'is-current-path')
      }
      node = node.parentNode
    }
  }

  SoftNav.registerRegion({
    id: 'mast',
    extract: function (doc) {
      return doc.querySelector('.valentus-doc-mast-center') || doc.querySelector('nav.breadcrumbs')
    },
    apply: function (fresh, ctx) {
      var host = document.querySelector('.valentus-doc-mast-center')
      if (!host) host = document.querySelector('nav.breadcrumbs')
      if (!host || !fresh) return
      var node = document.importNode(fresh, true)
      absolutize(node, ctx.url)
      host.replaceWith(node)
      bindBreadcrumbDropdowns(node)
    },
  })

  SoftNav.registerRegion({
    id: 'nav',
    extract: function (doc) {
      return doc.querySelector('.nav-container [data-panel=menu]')
    },
    apply: function (fresh, ctx) {
      if (!fresh) return
      var panel = document.querySelector('.nav-container [data-panel=menu]')
      if (!panel) return
      if (!SoftNav.replaceNav && panel.querySelector('nav.nav-menu')) {
        markNavCurrentByUrl(ctx.url)
        if (typeof ctx.navScrollY === 'number') writeNavScroll(ctx.navScrollY)
        return
      }
      var savedY = typeof ctx.navScrollY === 'number' ? ctx.navScrollY : readNavScroll()
      var node = document.importNode(fresh, true)
      absolutize(node, ctx.url)
      panel.innerHTML = ''
      while (node.firstChild) panel.appendChild(node.firstChild)
      panel.removeAttribute('data-snt-hrefs-absolutized')
      if (typeof window.siteNavTreePrepareNavMenu === 'function') {
        window.siteNavTreePrepareNavMenu(panel)
      }
      writeNavScroll(savedY)
      requestAnimationFrame(function () {
        writeNavScroll(savedY)
      })
    },
  })

  SoftNav.registerRegion({
    id: 'article',
    extract: function (doc) {
      return (
        doc.querySelector('main.article .content') ||
        doc.querySelector('main.article') ||
        doc.querySelector('article.doc')
      )
    },
    apply: function (fresh, ctx) {
      var articleHost =
        document.querySelector('main.article .content') ||
        document.querySelector('main.article') ||
        document.querySelector('article.doc')
      if (!articleHost || !fresh) {
        loadShell(ctx.url, ctx.push)
        return
      }
      var node = document.importNode(fresh, true)
      absolutize(node, ctx.url)
      var fade = SoftNav.transition !== 'none'
      function commit () {
        articleHost.innerHTML = ''
        while (node.firstChild) articleHost.appendChild(node.firstChild)
        if (fade) {
          articleHost.style.opacity = '1'
          window.setTimeout(function () {
            articleHost.style.transition = ''
          }, FADE_MS)
        }
        articleHost.scrollTop = 0
        rememberRoute(ctx.url)
        if (!scrollToUrlFragment(ctx.url)) scrollContentToTop()
        if (typeof ctx.navScrollY === 'number') writeNavScroll(ctx.navScrollY)
        else if (typeof window.siteNavTreeRestoreScroll === 'function') window.siteNavTreeRestoreScroll()
        ctx.articleHost = articleHost
        emit('loaded', ctx)
      }
      if (fade) {
        articleHost.style.transition = 'opacity ' + FADE_MS + 'ms ease'
        articleHost.style.opacity = '0'
        window.setTimeout(commit, FADE_MS)
      } else {
        commit()
      }
    },
  })

  function applyRegions (doc, ctx) {
    var order = ['mast', 'nav', 'article']
    var i
    for (i = 0; i < order.length; i++) {
      var id = order[i]
      var spec = regions[id]
      if (!spec) continue
      var fresh = spec.extract(doc)
      if (id === 'article' && !fresh) throw new Error('no article')
      spec.apply(fresh, ctx)
    }
    Object.keys(regions).forEach(function (id) {
      if (order.indexOf(id) >= 0) return
      var spec = regions[id]
      spec.apply(spec.extract(doc), ctx)
    })
  }

  function navLinkCount (root) {
    var menu = root && root.querySelector ? root.querySelector('.nav-container [data-panel=menu]') : null
    return menu ? menu.querySelectorAll('a.nav-link').length : 0
  }

  function isNotFoundShell (root) {
    var body = root && (root.body || (root.querySelector && root.querySelector('body')))
    return !!(body && body.classList && body.classList.contains('status-404'))
  }

  function navShellIdentity (root) {
    var nc = root && root.querySelector ? root.querySelector('.nav-container') : null
    if (!nc || typeof nc.hasAttribute !== 'function' || !nc.hasAttribute('data-component')) return null
    return (nc.getAttribute('data-component') || '') + '\0' + (nc.getAttribute('data-version') || '')
  }

  /**
   * True when keeping the live document shell would leave a broken/wrong sidebar
   * or missing page chrome:
   * - crossing into or out of Antora's 404 shell (even when site-nav-tree
   *   hydrated links into 404.html, site.js toggle bindings, body.article, and
   *   contentCatalog-injected scripts like soft-nav-page-toc/linkinator are absent);
   * - leaving an empty-sidebar page for one with nav links;
   * - switching Antora component or version on a non-forest hub.
   */
  function needsShellReload (doc) {
    if (isNotFoundShell(document) !== isNotFoundShell(doc)) return true
    if (navLinkCount(document) === 0 && navLinkCount(doc) > 0) return true
    if (!siteForestEnabled()) {
      var liveId = navShellIdentity(document)
      var destId = navShellIdentity(doc)
      if (liveId !== destId) return true
    }
    return false
  }

  function loadShell (dest, push) {
    if (push) window.location.assign(dest)
    else window.location.replace(dest)
  }

  function resolveFinalUrl (dest, resUrl) {
    if (!resUrl) return dest
    try {
      var orig = new URL(dest)
      var fin = new URL(resUrl)
      if (orig.hash && !fin.hash) fin.hash = orig.hash
      return fin.href
    } catch (e) {
      return resUrl
    }
  }

  function navigate (url, push) {
    var dest = pageUrl(url).href
    var ctx = { url: dest, push: !!push, navScrollY: readNavScroll() }
    if (typeof window.siteNavTreeSaveScroll === 'function') window.siteNavTreeSaveScroll()
    emit('before', ctx)
    return fetch(dest, { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('fetch failed')
        if (res.redirected && res.url) {
          dest = resolveFinalUrl(dest, res.url)
          ctx.url = dest
        }
        return res.text()
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html')
        ctx.doc = doc
        if (needsShellReload(doc)) return loadShell(dest, push)
        if (regions.article && !regions.article.extract(doc)) return loadShell(dest, push)
        if (push) history.pushState({ softNav: true, docNav: true }, '', dest)
        document.title = extractTitle(doc)
        applyRegions(doc, ctx)
      })
      .catch(function (err) {
        emit('failed', { url: dest, error: err })
        loadShell(dest, push)
      })
  }

  global.SoftNav = SoftNav

  var root = document.querySelector('.body')
  var articleHost =
    document.querySelector('main.article .content') ||
    document.querySelector('main.article') ||
    document.querySelector('article.doc')
  if (!root || !articleHost) return

  freezePersistentRelativeHrefs()

  function markNavCurrentFromLink (a) {
    var li = a && a.closest && a.closest('li.nav-item')
    var menu = document.querySelector('.nav-container [data-panel=menu]')
    if (!li || !menu) return
    menu.querySelectorAll('.nav-item.is-current-page').forEach(function (el) {
      el.classList.remove('is-current-page')
    })
    li.classList.add('is-current-page')
    if (typeof window.siteNavTreeCurrent === 'function') window.siteNavTreeCurrent()
  }

  function hasClickModifier (ev) {
    return !!(ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || (ev.button && ev.button !== 0))
  }

  document.addEventListener('click', function (ev) {
    if (!ev.target || !ev.target.closest || hasClickModifier(ev)) return
    if (isNotFoundShell(document)) return
    var a = ev.target.closest('a')
    if (!a || ev.defaultPrevented || a.target === '_blank' || a.hasAttribute('download') || a.getAttribute('data-soft-nav') === 'false') return
    var href = a.getAttribute('href')
    if (!href || href.charAt(0) === '#') return
    if (sameOrigin(a.href) && samePath(a.href)) {
      if (a.classList.contains('nav-link') && a.closest('.nav-container')) {
        ev.preventDefault()
        markNavCurrentFromLink(a)
      }
      return
    }
    var forestNav = navForestMenuLink(a) && siteForestEnabled()
    var destHref = forestNav ? resolveForestNavHref(a) : a.href
    if (!sameOrigin(destHref)) return
    if (!sameComponent(destHref) && !forestNav && !targetInForest(destHref)) {
      if (a.closest('.nav-container') && typeof window.siteNavTreeSaveScroll === 'function') {
        window.siteNavTreeSaveScroll()
      }
      return
    }
    ev.preventDefault()
    navigate(destHref, true)
  }, true)

  currentRoute = documentRoute(window.location.href)

  var busRouteBound = false
  function bindUiBusRoute () {
    if (busRouteBound) return
    if (global.UiBus && global.UiBus.events && typeof global.UiBus.events.on === 'function') {
      busRouteBound = true
      global.UiBus.events.on('nav:route', function (detail) {
        if (detail && detail.url) rememberRoute(detail.url)
      })
    }
  }
  bindUiBusRoute()
  if (!busRouteBound && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindUiBusRoute)
  }

  window.addEventListener('popstate', function (ev) {
    bindUiBusRoute()
    // Same document, hash only: leave scrolling to the browser and the theme jumper.
    if (documentRoute(window.location.href) === currentRoute) return
    if (global.UiBus && global.UiBus.events && typeof global.UiBus.events.emit === 'function') {
      var claim = { url: window.location.href, state: ev && ev.state, handled: false }
      global.UiBus.events.emit('nav:popstate', claim)
      if (claim.handled) {
        rememberRoute(claim.url)
        return
      }
    }
    navigate(window.location.href, false)
  })

  if (!history.state || !(history.state.softNav || history.state.docNav)) {
    history.replaceState({ softNav: true, docNav: true }, '', window.location.href)
  }
})(window)
