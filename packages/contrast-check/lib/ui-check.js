// Adapter: emit ui-check snapshots from Playwright measurements, bridge
// legacy suppressions to KDL, invoke the ui-check CLI (dev-centr/view-check
// until the GitHub repo is renamed), and map ui-check/report@1 back into
// contrast-check's report shape.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseColor, toHex, blend } from './color.js'
import { TOKEN_PAIRS } from './analyze.js'
import { normalizeSuppressions } from './suppress.js'

const UI_CHECK_RULES = Object.freeze({
  'axe-contrast': 'color-contrast',
  'contrast-margin': 'near-threshold',
  'hover-unchanged': 'hover-unchanged',
  'hard-coded-color': 'hard-coded-color',
  'link-not-distinct': 'link-not-distinct',
  'near-identical-colors': 'near-identical-colors',
  'token-pair-drift': 'token-pair',
})

/** contrast-check rule ids (and aliases) → ui-check rule ids for KDL waivers. */
const TO_UI_CHECK_RULES = Object.freeze({
  'color-contrast': 'axe-contrast',
  'axe-contrast': 'axe-contrast',
  'contrast-aa': 'contrast-aa',
  'control-boundary': 'contrast-aa',
  'icon-contrast': 'contrast-aa',
  'icon-on-fill': 'contrast-aa',
  'token-pair': 'token-pair-drift',
  'token-pair-near': 'token-pair-drift',
  'token-boundary': 'token-pair-drift',
  'near-threshold': 'contrast-margin',
  'focus-not-visible': 'focus-visible',
  'focus-indicator': 'focus-visible',
  'focus-too-similar': 'focus-visible',
  'link-not-distinct': 'link-not-distinct',
  'link-distinguishable': 'link-not-distinct',
  'near-identical': 'near-identical-colors',
  'near-identical-colors': 'near-identical-colors',
  'hover-unchanged': 'hover-unchanged',
  'hover-no-change': 'hover-unchanged',
  'hover-too-similar': 'hover-unchanged',
  'hard-coded-color': 'hard-coded-color',
  'hardcoded-color': 'hard-coded-color',
  'faint-border': 'contrast-aa',
})

const EXTS = process.platform === 'win32' ? ['.exe', ''] : ['', '.exe']

function which (name) {
  const pathEnv = process.env.PATH || process.env.Path || ''
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of EXTS) {
      const p = path.join(dir, name + ext)
      if (existsSync(p)) return p
    }
  }
  return null
}

function siblingBin (env = process.env) {
  // Opt-in only: a silent hunt would flip local runs to ui-check unexpectedly.
  if (!/^(1|true|yes)$/i.test(String(env.UI_CHECK_SIBLING || env.VIEW_CHECK_SIBLING || ''))) return null
  const roots = [env.CODE_ROOT, 'Z:\\code', 'C:\\code'].filter(Boolean)
  const repos = ['ui-check', 'view-check']
  const names = process.platform === 'win32'
    ? ['ui-check.exe', 'ui-check', 'view-check.exe', 'view-check']
    : ['ui-check', 'ui-check.exe', 'view-check', 'view-check.exe']
  for (const root of roots) {
    for (const repo of repos) {
      for (const name of names) {
        const p = path.join(root, 'github.com', 'dev-centr', repo, name)
        if (existsSync(p)) return p
      }
    }
  }
  return null
}

/** Resolve the ui-check binary and profiles directory. Returns { bin, profiles } or null. */
export function resolveUiCheck (cfg = {}, env = process.env) {
  const explicit = cfg.uiCheckBin || cfg.viewCheckBin || env.UI_CHECK_BIN || env.VIEW_CHECK_BIN || ''
  const bin = explicit
    ? (existsSync(explicit) ? explicit : null)
    : (which('ui-check') || which('ui-check.exe') || which('view-check') || which('view-check.exe') || siblingBin(env))
  if (!bin) return null
  const profiles = cfg.uiCheckProfiles || cfg.viewCheckProfiles || env.UI_CHECK_PROFILES || env.VIEW_CHECK_PROFILES || path.join(path.dirname(bin), 'profiles')
  return { bin, profiles }
}

/** @deprecated Use resolveUiCheck. */
export const resolveViewCheck = resolveUiCheck

/** Pick the policy engine. auto uses ui-check when the binary is resolvable, else the built-in checker. */
export function resolveEngine (cfg = {}, env = process.env) {
  const raw = String(cfg.engine || env.CONTRAST_CHECK_ENGINE || 'auto').toLowerCase()
  if (raw === 'builtin' || raw === 'built-in') return { engine: 'builtin', uiCheck: null }
  const uiCheck = resolveUiCheck(cfg, env)
  if (raw === 'ui-check' || raw === 'uicheck' || raw === 'view-check' || raw === 'viewcheck') {
    if (!uiCheck) throw new Error('contrast-check: --engine ui-check needs the ui-check binary (set --ui-check-bin or UI_CHECK_BIN, or put ui-check on PATH). Until a published release exists, the default engine is auto and falls back to the built-in checker.')
    return { engine: 'ui-check', uiCheck }
  }
  if (raw !== 'auto') throw new Error(`contrast-check: --engine must be auto, ui-check or builtin (got ${cfg.engine})`)
  return uiCheck ? { engine: 'ui-check', uiCheck } : { engine: 'builtin', uiCheck: null }
}

/** Solid sRGB hex: composite a translucent colour over white (light) or black (dark). */
export function solidHex (c, mode = 'light') {
  const p = parseColor(c)
  if (!p) return c == null ? null : String(c)
  if ((p.a ?? 1) >= 1) return toHex(p)
  const base = mode === 'dark' ? { r: 0, g: 0, b: 0, a: 1 } : { r: 255, g: 255, b: 255, a: 1 }
  return toHex(blend(p, base))
}


/** Finite number or fallback; drops NaN/null so ui-check does not see a non-number. */
function num (v, fallback) {
  const n = typeof v === 'number' ? v : parseFloat(v)
  return Number.isFinite(n) ? n : fallback
}

function compact (obj) {
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue
    if (typeof v === 'number' && !Number.isFinite(v)) continue
    out[k] = v
  }
  return out
}

function kdlString (s) {
  return `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function uiCheckRules (pattern) {
  if (pattern == null || pattern === '' || pattern === 'all' || pattern === '*') return ['*']
  // Builtin axe AA failures were rule color-contrast. ui-check splits them into
  // axe-contrast (axe hits) and contrast-aa (collector colour pairs), so a legacy
  // color-contrast suppression has to clear both.
  if (pattern === 'color-contrast') return ['axe-contrast', 'contrast-aa']
  if (TO_UI_CHECK_RULES[pattern]) return [TO_UI_CHECK_RULES[pattern]]
  return [pattern]
}


/** Expand a collector inline-ignore list into ui-check inlineIgnores (aliases + selector variants). */
export function expandInlineIgnores (list) {
  const out = []
  for (const item of list || []) {
    const selectors = [...new Set([item.selector, ...(item.selectors || [])].filter(Boolean))]
    const raw = item.rules && item.rules.length ? item.rules : ['*']
    const rules = [...new Set(raw.flatMap((r) => r === '*' || r === 'all' ? ['*'] : uiCheckRules(r)))]
    const reason = item.reason || 'data-contrast-check-ignore'
    for (const selector of selectors) out.push({ selector, rules, reason })
  }
  return out
}

/**
 * Bridge normalized contrast-check suppressions (and raw entries) to a KDL
 * exceptions document ui-check can load with --exceptions.
 */
export function suppressionsToKdl (entries, source = 'config') {
  const normalized = Array.isArray(entries) && entries[0] && entries[0].reason && entries[0].rules
    ? entries
    : normalizeSuppressions(entries, source)
  const lines = ['exceptions {']
  for (const s of normalized) {
    const rules = s.rules.length ? s.rules.flatMap(uiCheckRules) : ['*']
    const unique = [...new Set(rules)]
    const pages = s.pages.length ? s.pages : [null]
    const schemes = s.schemes.length ? s.schemes : [null]
    const selectors = s.selectors.length ? s.selectors : [null]
    let n = 0
    for (const rule of unique) {
      for (const page of pages) {
        for (const scheme of schemes) {
          for (const selector of selectors) {
            n++
            const id = unique.length + pages.length + schemes.length + selectors.length > 4 ? `${s.id}:${n}` : s.id
            const attrs = [`reason=${kdlString(s.reason)}`, `id=${kdlString(id)}`]
            if (selector) attrs.push(`node=${kdlString(selector)}`)
            if (page) attrs.push(`page=${kdlString(page)}`)
            if (scheme) attrs.push(`scheme=${kdlString(scheme)}`)
            if (s.fg) attrs.push(`fg=${kdlString(s.fg)}`)
            if (s.bg) attrs.push(`bg=${kdlString(s.bg)}`)
            if (s.expires) attrs.push(`expires=${kdlString(s.expires)}`)
            lines.push(`    waive ${kdlString(rule)} ${attrs.join(' ')}`)
          }
        }
      }
    }
  }
  lines.push('}', '')
  return lines.join('\n')
}

/** Built-in migration-guard waiver for failScope=dark-and-states. */
export const LEGACY_LIGHT_KDL = `exceptions {
    waive "*" id="contrast-check-legacy-light" mode="light" state="default" reason="Migration guard: light-mode static findings are reported through this waiver until failScope is all. Dark mode and dynamic states still block."
}
`

export function isKdlFile (file) {
  return /\.kdl$/i.test(String(file || ''))
}

function shadowColor (s) {
  const m = /rgba?\([^)]+\)|#(?:[0-9a-fA-F]{3,8})\b/.exec(s || '')
  return m && s !== 'none' ? m[0] : null
}

function tokenPairsFrom (tokens, mode) {
  const out = []
  if (!tokens) return out
  for (const [a, b, kind] of TOKEN_PAIRS) {
    const fg = tokens[a]; let bg = tokens[b]
    if (!fg || !bg || !parseColor(fg) || !parseColor(bg)) continue
    const pb = parseColor(bg)
    const canvas = parseColor(tokens['--cs-canvas'] || '')
    if ((pb.a ?? 1) < 1) bg = toHex(blend(pb, canvas && (canvas.a ?? 1) === 1 ? canvas : { r: 255, g: 255, b: 255, a: 1 }))
    out.push({
      name: `${a} on ${b}`,
      fgToken: a,
      bgToken: b,
      fg: solidHex(fg, mode),
      bg: solidHex(bg, mode),
      kind: kind === 'text' ? 'text' : kind === 'boundary' ? 'boundary' : 'nonText',
    })
  }
  return out
}

/**
 * Build one ui-check snapshot from a Playwright probe, axe run, and optional
 * focus/hover rows. Colour-only: no layout nodes, so overflow/inset/target
 * rules that need boxes stay quiet.
 */
export function buildSnapshot ({ ctx, measurements: m, axeRes = [], focusRows = [], hoverRows = [], inlineIgnores = [], declaredSchemes, hasHeaderThemeToggle, viewport, kind = 'rendered' }) {
  const mode = ctx.mode || 'light'
  const colorPairs = []
  const nodesSkipped = true // documented: color pairs, not boxes
  void nodesSkipped
  for (const t of m.text || []) {
    colorPairs.push({
      kind: 'text',
      selector: t.selector,
      fg: solidHex(t.fg, mode),
      bg: solidHex(t.bg, mode),
      fontSize: num(t.size, 16),
      fontWeight: num(t.weight, 400),
      isLargeText: !!t.large,
    })
  }
  for (const l of m.links || []) {
    colorPairs.push({
      kind: 'link-not-distinct',
      selector: l.selector,
      fg: solidHex(l.fg, mode),
      bg: solidHex(l.bg || l.around, mode),
      bodyFg: solidHex(l.around, mode),
      underlined: false,
    })
  }
  for (const i of m.icons || []) {
    colorPairs.push({
      kind: 'icon-on-fill',
      selector: i.selector,
      fg: solidHex(i.fg, mode),
      bg: solidHex(i.bg, mode),
    })
  }
  for (const c of m.controls || []) {
    if (!c.border) continue
    colorPairs.push({
      kind: 'control-boundary',
      selector: c.selector,
      fg: solidHex(c.border, mode),
      bg: solidHex(c.outer, mode),
    })
  }
  const axeHits = []
  for (const v of axeRes || []) {
    for (const n of v.nodes || []) {
      const d = (n.any && n.any[0] && n.any[0].data) || {}
      axeHits.push(compact({
        selector: n.target.join(' '),
        fg: d.fgColor ? solidHex(d.fgColor, mode) : null,
        bg: d.bgColor ? solidHex(d.bgColor, mode) : null,
        fontSize: num(d.fontSize, 0),
        fontWeight: num(d.fontWeight, 400),
        isLargeText: !!d.isLargeText,
        ratio: num(d.contrastRatio, NaN),
        expected: num(d.expectedContrastRatio, NaN),
        message: (n.any && n.any[0] && n.any[0].message) || v.help || '',
      }))
    }
  }
  const focusChecks = []
  for (const row of focusRows) {
    const foc = row.foc || row
    const rest = row.rest || {}
    focusChecks.push(compact({
      selector: foc.selector,
      bg: solidHex(foc.outerBg, mode),
      outlineColor: foc.outlineColor ? solidHex(foc.outlineColor, mode) : null,
      outlineWidth: num(foc.outlineWidth, undefined),
      outlineStyle: foc.outlineStyle,
      boxShadow: foc.boxShadow,
      boxShadowColor: shadowColor(foc.boxShadow) ? solidHex(shadowColor(foc.boxShadow), mode) : null,
      borderColor: (foc.borderColor && foc.borderColor !== rest.borderColor && foc.borderWidth > 0) ? solidHex(foc.borderColor, mode) : null,
    }))
  }
  const hoverChecks = []
  for (const row of hoverRows) {
    const rest = row.rest; const hov = row.hov
    const keys = ['background', 'color', 'textDecoration', 'boxShadow', 'borderColor', 'outlineStyle']
    const changed = !keys.every((k) => rest[k] === hov[k])
    hoverChecks.push({
      selector: hov.selector,
      beforeFg: solidHex(rest.color, mode),
      beforeBg: solidHex(rest.background, mode),
      afterFg: solidHex(hov.color, mode),
      afterBg: solidHex(hov.background, mode),
      borderColor: rest.borderColor !== hov.borderColor ? solidHex(hov.borderColor, mode) : '',
      changed,
    })
  }
  const snap = {
    kind,
    page: ctx.page || '',
    scheme: ctx.scheme || '',
    mode,
    state: ctx.state || 'default',
    viewport: viewport || { width: 1280, height: 900 },
    colorPairs,
    axeHits,
    focusChecks,
    hoverChecks,
    inlineIgnores: expandInlineIgnores(inlineIgnores),
    tokens: tokenPairsFrom(m.tokens, mode),
  }
  if (declaredSchemes) snap.declaredSchemes = declaredSchemes
  if (hasHeaderThemeToggle != null) snap.hasHeaderThemeToggle = !!hasHeaderThemeToggle
  return snap
}

/** Paint-file snapshot: near-identical and hard-coded colour pairs, no page layout. */
export function buildPaintSnapshot (paintFindings, file) {
  const colorPairs = []
  for (const f of paintFindings) {
    if (f.rule === 'near-identical-colors' && f.colors?.length >= 2) {
      colorPairs.push({ kind: 'near-identical-colors', selector: f.selector, fg: f.colors[0], bg: f.colors[1] })
    } else if (f.rule === 'hard-coded-color') {
      colorPairs.push({ kind: 'hard-coded-color', selector: f.selector || file, fg: f.fg || '#000000', bg: f.bg || '#ffffff' })
    }
  }
  return {
    kind: 'source',
    page: `paint:${file}`,
    scheme: '',
    mode: '',
    state: 'default',
    viewport: { width: 0, height: 0 },
    colorPairs,
  }
}

function slug (s) {
  return String(s || 'x').replace(/[^\w.+-]+/g, '_').replace(/^_|_$/g, '').slice(0, 80) || 'x'
}

export function writeSnapshots (snapshots, dir) {
  mkdirSync(dir, { recursive: true })
  const files = []
  snapshots.forEach((snap, i) => {
    const out = { ...snap }
    if (out.width == null && out.viewport?.width == null) {
      out.width = 1280
      out.viewport = { width: 1280, height: out.viewport?.height || 900 }
    }
    const name = `${String(i).padStart(3, '0')}-${slug(out.page)}-${slug(out.scheme)}-${slug(out.mode)}-${slug(out.state)}.json`
    const file = path.join(dir, name)
    writeFileSync(file, JSON.stringify(out) + '\n')
    files.push(file)
  })
  return files
}

export function mapRule (finding) {
  const rule = finding.rule
  const detail = `${finding.detail || ''} ${finding.message || ''}`
  if (rule === 'contrast-aa') {
    if (/control boundary/i.test(detail)) return 'control-boundary'
    if (/\bicon\b/i.test(detail)) return 'icon-contrast'
    return 'color-contrast'
  }
  if (rule === 'focus-visible') {
    if (/no visible focus/i.test(detail)) return 'focus-not-visible'
    return 'focus-indicator'
  }
  return UI_CHECK_RULES[rule] || rule
}

export function mapLevel (tier, severity) {
  if (tier === 'broken' || tier === 'standard' || severity === 'error' || severity === 'required') return 'error'
  if (tier === 'advisory' || severity === 'info' || severity === 'hint') return 'info'
  return 'warning'
}

function mapFinding (f) {
  return {
    page: f.page || undefined,
    scheme: f.scheme || undefined,
    mode: f.mode || undefined,
    state: f.state && f.state !== 'default' ? f.state : undefined,
    level: mapLevel(f.tier, f.severity),
    rule: mapRule(f),
    uiCheckRule: f.rule,
    tier: f.tier,
    selector: f.selector || f.node || undefined,
    fg: f.fg || undefined,
    bg: f.bg || undefined,
    ratio: f.ratio ?? undefined,
    required: f.required ?? undefined,
    suggestion: f.suggestedFg || undefined,
    apca: f.apcaLc ?? undefined,
    message: f.message || f.detail || '',
    blocks: !!f.blocks,
  }
}

function mapExempted (e) {
  return {
    page: e.page || undefined,
    scheme: e.scheme || undefined,
    mode: e.mode || undefined,
    state: e.state && e.state !== 'default' ? e.state : undefined,
    rule: e.rule,
    selector: e.selector || e.node || undefined,
    suppressedBy: e.waiverId || 'ui-check',
    suppressReason: e.reason || '',
    suppressExpires: e.expires || null,
    level: 'error',
    message: `exempted by ${e.waiverId || 'waiver'}`,
  }
}

function mapWaiverWarning (w, kind) {
  return {
    kind,
    id: w.waiverId || w.id,
    message: kind === 'expired'
      ? `suppression ${w.waiverId || w.id} expired on ${w.expires} and is ignored (${w.reason || ''})`
      : `suppression ${w.waiverId || w.id} matched no finding; remove it (${w.reason || ''})`,
  }
}

/** Map a ui-check/report@1 document into contrast-check findings / suppressed / warnings / meta. */
export function mapReport (report, meta = {}) {
  const findings = (report.findings || []).map(mapFinding)
  const suppressed = (report.exempted || []).map(mapExempted)
  const suppressionWarnings = [
    ...(report.expiredWaivers || []).map((w) => mapWaiverWarning(w, 'expired')),
    ...(report.staleWaivers || []).map((w) => mapWaiverWarning(w, 'stale')),
  ]
  const summary = report.summary || {}
  return {
    findings,
    suppressed,
    suppressionWarnings,
    meta: {
      ...meta,
      engine: 'ui-check',
      uiCheck: {
        schema: report.schema || 'ui-check/report@1',
        profile: report.profile,
        pass: report.pass,
        pagesFailed: summary.pagesFailed || [],
        summary,
      },
      pagesFailed: summary.pagesFailed || [],
    },
  }
}

/**
 * Invoke ui-check once on a snapshot directory. Throws on usage/ledger errors (exit 2).
 * Exit 0/1 are both success as far as gathering the report; contrast-check applies failOn itself.
 */
export function invokeUiCheck ({ bin, profiles, snapshotDir, exceptions = [], strict = false, advisory = false, failOnStale = false, profile = 'web', jsonPath }) {
  if (!existsSync(bin)) throw new Error(`contrast-check: ui-check binary not found: ${bin}`)
  const out = jsonPath || path.join(snapshotDir, 'ui-check-report.json')
  const args = ['--profile', profile, '--snapshot-dir', snapshotDir, '--profiles', profiles, '--format', 'json', '--json', out]
  for (const e of exceptions) if (e) args.push('--exceptions', e)
  if (strict) args.push('--strict')
  if (advisory) args.push('--include-advisory')
  if (failOnStale) args.push('--fail-on-stale')
  const r = spawnSync(bin, args, { encoding: 'utf8' })
  if (r.error) throw new Error(`contrast-check: failed to start ui-check: ${r.error.message}`)
  if (r.status === 2) {
    const msg = (r.stderr || r.stdout || 'ui-check usage or ledger error').trim()
    throw new Error(`contrast-check: ui-check exited 2: ${msg}`)
  }
  if (!existsSync(out)) {
    const msg = (r.stderr || r.stdout || '').trim()
    throw new Error(`contrast-check: ui-check did not write a JSON report (exit ${r.status})${msg ? ': ' + msg : ''}`)
  }
  const report = JSON.parse(readFileSync(out, 'utf8'))
  report._exitCode = r.status
  return report
}

/**
 * Write snapshots, optionally a bridged KDL exceptions file and the legacy-light
 * waiver, invoke ui-check, and map the report. Cleans the temp dir unless
 * CONTRAST_CHECK_KEEP_SNAPSHOTS is set.
 */
export function evaluateSnapshots (snapshots, cfg, uiCheck, extraExceptions = []) {
  if (!snapshots.length) {
    return { findings: [], suppressed: [], suppressionWarnings: [], meta: { engine: 'ui-check', uiCheck: { profile: 'web', pass: true, pagesFailed: [] } } }
  }
  const keep = process.env.CONTRAST_CHECK_KEEP_SNAPSHOTS
  const root = keep ? path.resolve(keep) : mkdtempSync(path.join(tmpdir(), 'contrast-check-ui-'))
  mkdirSync(root, { recursive: true })
  try {
    writeSnapshots(snapshots, root)
    const exceptions = [...extraExceptions]
    for (const f of cfg.exceptions || []) exceptions.push(path.resolve(f))
    if ((cfg.suppress || []).length) {
      const kdl = path.join(root, 'bridged-suppressions.kdl')
      writeFileSync(kdl, suppressionsToKdl(cfg.suppress, 'suppress'))
      exceptions.push(kdl)
    }
    if ((cfg.failScope || 'all') === 'dark-and-states') {
      const kdl = path.join(root, 'legacy-light.kdl')
      writeFileSync(kdl, LEGACY_LIGHT_KDL)
      exceptions.push(kdl)
    }
    const report = invokeViewCheck({
      bin: uiCheck.bin,
      profiles: uiCheck.profiles,
      snapshotDir: root,
      exceptions,
      strict: !!cfg.strict || cfg.failOn === 'warning',
      advisory: !!cfg.includeAdvisory,
      failOnStale: !!cfg.failOnStale,
      jsonPath: path.join(root, 'ui-check-report.json'),
    })
    return mapReport(report, {})
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true })
  }
}

export const UI_CHECK_BIN_HELP = 'ui-check binary (default: UI_CHECK_BIN, or ui-check on PATH). When missing, --engine auto uses the built-in checker so CI stays green until a published ui-check release is on PATH.'
export const invokeViewCheck = invokeUiCheck
export const VIEW_CHECK_BIN_HELP = UI_CHECK_BIN_HELP

// Used by tests that want to load this module from a CommonJS context.
export const _url = pathToFileURL
