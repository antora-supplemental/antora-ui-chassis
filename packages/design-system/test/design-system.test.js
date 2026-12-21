'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  register,
  loadDesignSystemSpec,
  parseDesignSystem,
  compileDesignSystemCss,
  sha256Hex,
  LINK_MARKER,
} = require('../lib/index')

const SAMPLE_KDL = `
// Sample DevCentr design system spec
design-system version=1 {
  meta {
    name "DevCentr"
    url "https://devcentr.org"
    identity "https://devcentr.org/.well-known/identity.json"
  }

  typography {
    sans "Space Grotesk Variable"
    display "Space Grotesk Variable"
    mono "Source Code Pro"
  }

  shape {
    radius-sm "0.125rem"
    radius-md "0.25rem"
    radius-lg "0.375rem"
  }

  scheme "light" {
    canvas "#f0f4f8"
    elevated "#f8fafc"
    ink "#0c141d"
    ink-muted "#56616d"
    border "#cfd6de"
    accent "#127266"
    accent-hover "#0f766e"
    accent-soft "rgba(18, 114, 102, 0.05)"
    link "#127266"
    link-hover "#0f766e"
    code-bg "#e9eef3"
    code-fg "#0c141d"
  }

  scheme "dark" {
    canvas "#090d11"
    elevated "#10151b"
    ink "#e7eded"
    ink-muted "#89949f"
    border "#232a31"
    accent "#2dd4bf"
    accent-hover "#5eead4"
    accent-soft "rgba(45, 212, 191, 0.12)"
    link "#2dd4bf"
    link-hover "#5eead4"
    code-bg "#161c22"
    code-fg "#e7eded"
  }

  surface "antora" {
    preserve-admonition-semantics #true
    nav-root-accent #true
  }
}
`

function createMockUiCatalog () {
  const assets = []
  const partials = [
    {
      stem: 'head-styles',
      path: 'partials/head-styles.hbs',
      contents: Buffer.from('<link rel="stylesheet" href="{{{uiRootPath}}}/css/site.css">\n', 'utf8'),
    },
  ]
  return {
    assets,
    partials,
    findByType (type) {
      if (type === 'asset') return assets
      if (type === 'partial') return partials
      return []
    },
    addFile (file) {
      if (file.type === 'asset') assets.push(file)
    },
  }
}

test('parses KDL and JSON design-system specs and compiles --cs-*, --valentus-*, --hybrid-* vars', () => {
  const spec = parseDesignSystem(SAMPLE_KDL, 'kdl')
  assert.equal(spec.version, 1)
  assert.equal(spec.meta.name, 'DevCentr')
  assert.equal(spec.schemes.light.accent, '#127266')
  assert.equal(spec.schemes.dark.accent, '#2dd4bf')
  assert.equal(spec.surfaces.antora.preserveAdmonitionSemantics, true)

  const css = compileDesignSystemCss(spec)
  assert.match(css, /--cs-accent:\s*#127266;/)
  assert.match(css, /--valentus-accent:\s*#127266;/)
  assert.match(css, /--hybrid-accent:\s*#127266;/)
  assert.match(css, /html\.dark-theme \{[\s\S]*--cs-accent:\s*#2dd4bf;/)
  assert.match(css, /--valentus-font-sans:\s*"Space Grotesk Variable"/)
  assert.match(css, /--valentus-radius:\s*0\.25rem;/)
  assert.match(css, /nav\.nav-menu\.nav-tree-only/)
  assert.doesNotMatch(css, /--cs-admonition-|--valentus-admonition-/)

  const jsonSpec = parseDesignSystem(JSON.stringify({
    version: 1,
    meta: { name: 'Example' },
    schemes: { light: { accent: '#334455', canvas: '#ffffff' } },
  }), 'json')
  assert.equal(jsonSpec.schemes.light.accent, '#334455')
})

test('rejects unsafe CSS injection payloads', () => {
  const bad = SAMPLE_KDL.replace('"#127266"', '"red; background: url(javascript:alert(1))"')
  assert.throws(() => parseDesignSystem(bad, 'kdl'), /Unsafe CSS value/)
  const styleBreak = SAMPLE_KDL.replace('"#127266"', '"#000</style><script>alert(1)</script>"')
  assert.throws(() => parseDesignSystem(styleBreak, 'kdl'), /Unsafe CSS value/)
})

test('parses live devcentr.org design-system.kdl fixture when present', (t) => {
  const livePath = path.resolve(__dirname, '../../../../../dev-centr/devcentr.org/public/.well-known/design-system.kdl')
  if (!fs.existsSync(livePath)) {
    t.skip('devcentr.org sibling checkout not present')
    return
  }
  const spec = parseDesignSystem(fs.readFileSync(livePath, 'utf8'), 'kdl')
  assert.equal(spec.meta.name, 'DevCentr')
  assert.equal(spec.schemes.light.accent, '#127266')
  assert.equal(spec.schemes.dark.accent, '#2dd4bf')
})

test('loads from local file, HTTP server, offline fallback, and verifies SHA-256', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-test-'))
  try {
    const filePath = path.join(tmpDir, 'design-system.kdl')
    fs.writeFileSync(filePath, SAMPLE_KDL, 'utf8')
    const digest = sha256Hex(Buffer.from(SAMPLE_KDL, 'utf8'))

    const okSpec = await loadDesignSystemSpec({ source: filePath, sha256: digest })
    assert.equal(okSpec.meta.name, 'DevCentr')

    await assert.rejects(
      () => loadDesignSystemSpec({ source: filePath, sha256: '0'.repeat(64) }),
      /sha256 mismatch/
    )

    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(SAMPLE_KDL)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    try {
      const httpSpec = await loadDesignSystemSpec({ source: `http://127.0.0.1:${port}/.well-known/design-system.kdl`, sha256: digest })
      assert.equal(httpSpec.schemes.dark.accent, '#2dd4bf')
    } finally {
      server.close()
    }

    const fbSpec = await loadDesignSystemSpec({
      source: 'http://127.0.0.1:1/unreachable.kdl',
      fallback: filePath,
      strict: false,
      logger: { warn () {} },
    })
    assert.equal(fbSpec.meta.name, 'DevCentr')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Antora uiLoaded hook adds css/design-system.css and injects head-styles link idempotently', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-hook-'))
  try {
    const filePath = path.join(tmpDir, 'design-system.kdl')
    fs.writeFileSync(filePath, SAMPLE_KDL, 'utf8')

    let handler
    const ctx = {
      getLogger: () => ({ warn () {} }),
      on (event, fn) {
        if (event === 'uiLoaded') handler = fn
      },
    }
    register.call(ctx, { config: { source: filePath } })
    assert.equal(typeof handler, 'function')

    const uiCatalog = createMockUiCatalog()
    const playbook = { dir: tmpDir, ui: { outputDir: '_' } }
    await handler({ playbook, uiCatalog })
    await handler({ playbook, uiCatalog })

    assert.equal(uiCatalog.assets.length, 1)
    assert.equal(uiCatalog.assets[0].path, 'css/design-system.css')
    assert.equal(uiCatalog.assets[0].out.path, '_/css/design-system.css')
    assert.match(uiCatalog.assets[0].contents.toString('utf8'), /--valentus-accent:\s*#127266;/)
    const partialHtml = uiCatalog.partials[0].contents.toString('utf8')
    const matches = partialHtml.match(new RegExp(LINK_MARKER, 'g')) || []
    assert.equal(matches.length, 1)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
