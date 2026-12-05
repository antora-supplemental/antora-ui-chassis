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
 * On each successful load the *content* column scrolls to top for reading
 * without resetting the independent nav scrollport.
 *
 * Public API:
 *   SoftNav.registerRegion({ id, extract(doc), apply(fresh, ctx) })
 *   SoftNav.navigate(url)
 *   SoftNav.transition = 'none' | 'crossfade'  (default: none — DeepWiki-like)
 *   SoftNav.replaceNav = false | true          (default: false — patch currents)
 *   SoftNav.crossComponentForest = true | false | 'auto'  (default: 'auto')
 *
 * Lifecycle is published on UiBus (load ui-bus.js first):
 *   UiBus.events.on('nav:before' | 'nav:loaded' | 'nav:failed', fn)   detail = ctx
 */
;(function (global) {
  'use strict'

  var FADE_MS = 180
  var regions = Object.create(null)

  /** Publish lifecycle on the general bus as nav:before | nav:loaded | nav:failed. */
  function emit (event, detail) {
    if (!global.UiBus) {
      console.warn('[soft-nav] UiBus not loaded; load ui-bus.js before soft-nav.js')
      return
    }
    global.UiBus.events.emit('nav:' + event, detail)
  }
  var SoftNav = {
    transition: 'none',
    replaceNav: false,
    crossComponentForest: 'auto',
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
    /** true when soft-navigating to doc would leave the page without its sidebar (404 shell); the runtime hard-loads instead */
    needsShellReload: function (doc) {
      return needsShellReload(doc)
    },
  }

  function pageUrl (url) {
    return new URL(url, window.location.href)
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
      var parts = pageUrl(url).pathname.split('/').filter(Boolean)
      return parts[0] || ''
    } catch (e) {
      return ''
    }
  }

  function sameComponent (url) {
    return componentName(url) === componentName(window.location.href)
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
    if (!matches.length) return
    matches.sort(function (a, b) {
      return (parseInt(b.getAttribute('data-depth'), 10) || 0) - (parseInt(a.getAttribute('data-depth'), 10) || 0)
    })
    menu.querySelectorAll('.nav-item.is-current-page').forEach(function (el) {
      el.classList.remove('is-current-page')
    })
    matches[0].classList.add('is-current-page')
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
      // Forest nav HTML is identical across pages — keep the live DOM (no flash)
      // and retarget is-current-page. Opt into full replace with SoftNav.replaceNav.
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
        window.location.href = ctx.url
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
        scrollContentToTop()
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

  /**
   * Antora renders the 404 page without navigation: <body class="status-404">
   * and an empty sidebar (site-nav-tree hydrates it on forest sites; plain
   * hubs stay empty). Soft navigation keeps the live sidebar, so leaving an
   * empty-sidebar page softly would leave the sidebar empty for the rest of
   * the visit. When the live sidebar has no nav links but the destination
   * does, load the destination for real so the page's own scripts build it.
   */
  function needsShellReload (doc) {
    return navLinkCount(document) === 0 && navLinkCount(doc) > 0
  }

  /** The 404 body class belongs to the 404 page only; drop it once a normal page is swapped in. */
  function syncShellClass (doc) {
    var body = document.body
    if (!body || !body.classList) return
    if (isNotFoundShell(doc)) body.classList.add('status-404')
    else body.classList.remove('status-404')
  }

  function loadShell (dest, push) {
    if (push) window.location.assign(dest)
    else window.location.replace(dest)
  }

  function navigate (url, push) {
    var dest = pageUrl(url).href
    var ctx = { url: dest, push: !!push, navScrollY: readNavScroll() }
    if (typeof window.siteNavTreeSaveScroll === 'function') window.siteNavTreeSaveScroll()
    emit('before', ctx)
    return fetch(dest, { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('fetch failed')
        return res.text()
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html')
        ctx.doc = doc
        if (needsShellReload(doc)) return loadShell(dest, push)
        if (push) history.pushState({ softNav: true, docNav: true }, '', dest)
        document.title = extractTitle(doc)
        syncShellClass(doc)
        applyRegions(doc, ctx)
      })
      .catch(function (err) {
        emit('failed', { url: dest, error: err })
        window.location.href = dest
      })
  }

  global.SoftNav = SoftNav

  var root = document.querySelector('.body')
  var articleHost =
    document.querySelector('main.article .content') ||
    document.querySelector('main.article') ||
    document.querySelector('article.doc')
  if (!root || !articleHost) return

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

  // Capture on document, not bubble on .body: Antora Default UI (01-nav.js)
  // registers a click stopPropagation on .nav-container, so bubble-phase
  // listeners above the nav never see tree clicks (hard page load instead).
  document.addEventListener('click', function (ev) {
    if (!ev.target || !ev.target.closest) return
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

  window.addEventListener('popstate', function () {
    navigate(window.location.href, false)
  })

  if (!history.state || !(history.state.softNav || history.state.docNav)) {
    history.replaceState({ softNav: true, docNav: true }, '', window.location.href)
  }
})(window)