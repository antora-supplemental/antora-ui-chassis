'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { parseDesignSystem } = require('./parser')
const { compileDesignSystemCss } = require('./compile-css')

const HEAD_STEMS = ['head-styles', 'head-meta']
const LINK_MARKER = 'data-design-system-css'

function sha256Hex (buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function bodyOf (file) {
  return Buffer.isBuffer(file.contents) ? file.contents.toString('utf8') : String(file.contents || '')
}

function addOrReplaceAsset (uiCatalog, uiOutputDir, relPath, contents) {
  const existing = uiCatalog.findByType('asset').find((f) => f.path === relPath)
  if (existing) {
    existing.contents = contents
    return
  }
  const dirname = path.posix.dirname(relPath)
  const basename = path.posix.basename(relPath)
  const outDir = dirname === '.' ? uiOutputDir : `${uiOutputDir}/${dirname}`
  uiCatalog.addFile({
    contents,
    type: 'asset',
    path: relPath,
    out: { dirname: outDir, path: `${outDir}/${basename}`, basename },
  })
}

function injectStylesheetLink (uiCatalog, relPath, logger) {
  const partials = uiCatalog.findByType('partial')
  let target = null
  for (const stem of HEAD_STEMS) {
    target = partials.find((f) => f.stem === stem)
    if (target) break
  }
  if (!target) {
    logger?.warn?.(`@antora-supplemental/design-system: no head-styles/head-meta partial found; skipping link injection for ${relPath}`)
    return false
  }
  const html = bodyOf(target)
  if (html.includes(LINK_MARKER)) return false
  const tag = `<link rel="stylesheet" href="{{{uiRootPath}}}/${relPath}" ${LINK_MARKER}>`
  const next = html.trimEnd() + `\n    ${tag}\n`
  target.contents = Buffer.from(next, 'utf8')
  return true
}

function formatHintFor (source) {
  if (/\.json(?:5)?(?:[?#]|$)/i.test(source)) return 'json'
  if (/\.kdl(?:[?#]|$)/i.test(source)) return 'kdl'
  return ''
}

async function readSourceBytes (source, playbookDir, fetchImpl) {
  if (/^https?:\/\//i.test(source)) {
    const fn = fetchImpl || globalThis.fetch
    if (typeof fn !== 'function') throw new Error('fetch is not available in this Node runtime')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10000)
    try {
      const res = await fn(source, { signal: controller.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${source}`)
      return Buffer.from(await res.arrayBuffer())
    } finally {
      clearTimeout(timer)
    }
  }
  const resolved = path.isAbsolute(source) ? source : path.resolve(playbookDir || process.cwd(), source)
  return fs.readFileSync(resolved)
}

async function loadDesignSystemSpec ({ source, fallback, sha256, strict, playbookDir, logger, fetchImpl }) {
  if (!source) throw new Error('@antora-supplemental/design-system requires a `source` option (URL or file path)')
  const isStrict = strict !== undefined ? Boolean(strict) : !fallback
  let bytes
  let usedSource = source
  try {
    bytes = await readSourceBytes(source, playbookDir, fetchImpl)
  } catch (err) {
    if (!isStrict && fallback) {
      logger?.warn?.(`@antora-supplemental/design-system: failed to load '${source}' (${err.message}); using fallback '${fallback}'`)
      bytes = await readSourceBytes(fallback, playbookDir, fetchImpl)
      usedSource = fallback
    } else {
      throw err
    }
  }
  if (sha256) {
    const actual = sha256Hex(bytes)
    const expected = String(sha256).trim().toLowerCase()
    if (actual !== expected) {
      throw new Error(`@antora-supplemental/design-system: sha256 mismatch for '${usedSource}' (expected ${expected}, got ${actual})`)
    }
  }
  return parseDesignSystem(bytes.toString('utf8'), formatHintFor(usedSource))
}

function register ({ config = {} } = {}) {
  const logger = typeof this.getLogger === 'function' ? this.getLogger('@antora-supplemental/design-system') : console
  this.on('uiLoaded', async ({ playbook, uiCatalog }) => {
    const outputPath = String(config.outputPath || 'css/design-system.css').replace(/^\/+/, '')
    const playbookDir = playbook?.dir || process.cwd()
    const uiOutputDir = playbook?.ui?.outputDir || '_'
    const spec = await loadDesignSystemSpec({
      source: config.source,
      fallback: config.fallback,
      sha256: config.sha256,
      strict: config.strict,
      playbookDir,
      logger,
    })
    const css = compileDesignSystemCss(spec)
    addOrReplaceAsset(uiCatalog, uiOutputDir, outputPath, Buffer.from(css, 'utf8'))
    injectStylesheetLink(uiCatalog, outputPath, logger)
  })
}

module.exports = {
  register,
  loadDesignSystemSpec,
  parseDesignSystem,
  compileDesignSystemCss,
  sha256Hex,
  LINK_MARKER,
}
