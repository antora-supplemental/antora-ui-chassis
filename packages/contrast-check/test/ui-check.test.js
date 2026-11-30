import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  resolveEngine, resolveUiCheck, suppressionsToKdl, buildSnapshot, mapReport, mapRule, mapLevel,
  invokeUiCheck, evaluateSnapshots, solidHex, LEGACY_LIGHT_KDL, writeSnapshots,
} from '../lib/ui-check.js'
import { normalizeSuppressions } from '../lib/suppress.js'
import { mergeConfig } from '../lib/config.js'

const DEFAULT_BIN = process.env.UI_CHECK_BIN || process.env.VIEW_CHECK_BIN || 'Z:\\code\\github.com\\dev-centr\\view-check\\ui-check.exe'
const DEFAULT_PROFILES = process.env.UI_CHECK_PROFILES || process.env.VIEW_CHECK_PROFILES || path.join(path.dirname(DEFAULT_BIN), 'profiles')
const hasBin = existsSync(DEFAULT_BIN) && existsSync(path.join(DEFAULT_PROFILES, 'web.kdl'))

describe('ui-check adapter (unit)', () => {
  it('solidHex composites translucent colours over white or black', () => {
    assert.equal(solidHex('#ffffff'), '#ffffff')
    assert.equal(solidHex('rgba(0, 0, 0, 0.5)', 'light').toLowerCase(), '#808080')
    assert.equal(solidHex('rgba(255, 255, 255, 0.5)', 'dark').toLowerCase(), '#808080')
  })

  it('maps ui-check rules and tiers onto contrast-check names and levels', () => {
    assert.equal(mapRule({ rule: 'axe-contrast' }), 'color-contrast')
    assert.equal(mapRule({ rule: 'contrast-aa', detail: 'control boundary 2.1:1' }), 'control-boundary')
    assert.equal(mapRule({ rule: 'contrast-aa', detail: 'icon 2.1:1' }), 'icon-contrast')
    assert.equal(mapRule({ rule: 'contrast-aa', detail: 'text 2.1:1' }), 'color-contrast')
    assert.equal(mapRule({ rule: 'focus-visible', detail: 'no visible focus indicator' }), 'focus-not-visible')
    assert.equal(mapRule({ rule: 'focus-visible', detail: 'strongest focus indicator 2.1:1' }), 'focus-indicator')
    assert.equal(mapRule({ rule: 'token-pair-drift' }), 'token-pair')
    assert.equal(mapRule({ rule: 'contrast-margin' }), 'near-threshold')
    assert.equal(mapLevel('broken', 'error'), 'error')
    assert.equal(mapLevel('standard', 'required'), 'error')
    assert.equal(mapLevel('quality', 'warning'), 'warning')
    assert.equal(mapLevel('advisory', 'info'), 'info')
  })

  it('bridges legacy suppressions into KDL waivers with rule aliases', () => {
    const entries = normalizeSuppressions([
      { id: 'facto-search-input-boundary', rule: 'control-boundary', selector: '#search-input', reason: 'Rim lives on the compound.', expires: '2027-01-31' },
      { rule: 'color-contrast', selector: 'p', reason: 'Muted until the next paint.' },
      { rule: 'link-distinguishable', page: 'docs/**', reason: 'Footer links are being reworked.' },
    ], 'suppress.json')
    const kdl = suppressionsToKdl(entries)
    assert.match(kdl, /waive "contrast-aa".*id="facto-search-input-boundary".*node="#search-input".*expires="2027-01-31"/)
    assert.match(kdl, /waive "axe-contrast".*node="p"/)
    assert.match(kdl, /waive "contrast-aa".*node="p"/)
    assert.match(kdl, /waive "link-not-distinct".*page="docs\/\*\*"/)
    assert.match(kdl, /reason="Rim lives on the compound."/)
  })

  it('maps a ui-check/report@1 document into contrast-check findings and warnings', () => {
    const report = {
      schema: 'ui-check/report@1',
      profile: 'web',
      pass: false,
      findings: [{
        tier: 'broken', severity: 'error', rule: 'axe-contrast', page: '/index.html', scheme: 'light', mode: 'light',
        state: 'default', selector: 'p', node: 'p', fg: '#999999', bg: '#ffffff', ratio: 2.85, required: 4.5,
        suggestedFg: '#767676', detail: 'axe=color-contrast 2.85:1', message: 'low contrast', blocks: true,
      }, {
        tier: 'quality', severity: 'warning', rule: 'contrast-margin', page: '/index.html', scheme: 'dark', mode: 'dark',
        state: 'search-results', selector: 'h1', fg: '#ccc', bg: '#111', ratio: 4.6, required: 4.5, apcaLc: 40,
        message: 'thin APCA margin', blocks: false,
      }],
      exempted: [{ waiverId: 'inline:p', rule: 'contrast-aa', page: '/index.html', selector: 'p', reason: 'annotated' }],
      staleWaivers: [{ waiverId: 'old-header', rule: 'focus-visible', reason: 'gone' }],
      expiredWaivers: [{ waiverId: 'tmp', rule: 'link-not-distinct', expires: '2026-01-31', reason: 'done' }],
      summary: { broken: 1, standard: 0, quality: 1, advisory: 0, blocking: 1, pagesChecked: 1, pagesFailed: ['/index.html'] },
    }
    const mapped = mapReport(report, { pages: ['index.html'] })
    assert.equal(mapped.findings[0].rule, 'color-contrast')
    assert.equal(mapped.findings[0].level, 'error')
    assert.equal(mapped.findings[0].suggestion, '#767676')
    assert.equal(mapped.findings[1].rule, 'near-threshold')
    assert.equal(mapped.findings[1].level, 'warning')
    assert.equal(mapped.findings[1].state, 'search-results')
    assert.equal(mapped.suppressed[0].suppressedBy, 'inline:p')
    assert.deepEqual(mapped.suppressionWarnings.map((w) => w.kind).sort(), ['expired', 'stale'])
    assert.deepEqual(mapped.meta.pagesFailed, ['/index.html'])
    assert.equal(mapped.meta.engine, 'ui-check')
  })

  it('resolves engine auto to builtin when no binary is configured', () => {
    const cfg = mergeConfig({ engine: 'auto', uiCheckBin: '' })
    const r = resolveEngine(cfg, { ...process.env, UI_CHECK_BIN: '', VIEW_CHECK_BIN: '', PATH: '', Path: '', UI_CHECK_SIBLING: '', VIEW_CHECK_SIBLING: '' })
    assert.equal(r.engine, 'builtin')
    assert.equal(r.uiCheck, null)
  })

  it('resolveEngine ui-check throws when the binary is missing', () => {
    assert.throws(() => resolveEngine({ engine: 'ui-check' }, { UI_CHECK_BIN: path.join(tmpdir(), 'no-such-ui-check.exe'), PATH: '', Path: '' }), /needs the ui-check binary/)
  })

  it('builds a colour-only snapshot from probe measurements', () => {
    const snap = buildSnapshot({
      ctx: { page: '/index.html', scheme: 'light', mode: 'light' },
      measurements: {
        text: [{ selector: 'p', fg: '#1a1a1a', bg: '#ffffff', large: false, size: 16, weight: '400' }],
        links: [{ selector: 'a', fg: '#333333', around: '#222222', bg: '#ffffff' }],
        icons: [],
        controls: [{ selector: '#search-input', border: '#acced2', outer: '#ffffff' }],
        tokens: { '--cs-ink': '#1a1a1a', '--cs-canvas': '#ffffff' },
      },
      axeRes: [],
      declaredSchemes: ['light', 'dark'],
      viewport: { width: 1280, height: 900 },
    })
    assert.equal(snap.page, '/index.html')
    assert.ok(!('nodes' in snap) && !snap.boxes)
    assert.equal(snap.colorPairs[0].kind, 'text')
    assert.equal(snap.colorPairs[1].kind, 'link-not-distinct')
    assert.equal(snap.colorPairs[1].bodyFg, '#222222')
    assert.equal(snap.colorPairs[2].kind, 'control-boundary')
    assert.equal(snap.tokens[0].name, '--cs-ink on --cs-canvas')
    assert.deepEqual(snap.declaredSchemes, ['light', 'dark'])
  })
})

describe('ui-check CLI (real binary)', { skip: hasBin ? false : 'ui-check.exe not found (set UI_CHECK_BIN)' }, () => {
  const bin = DEFAULT_BIN
  const profiles = DEFAULT_PROFILES

  it('invokes ui-check on a passing snapshot and maps a clean report', () => {
    const snap = {
      kind: 'rendered', page: '/pass.html', scheme: 'light', mode: 'light', state: 'default',
      viewport: { width: 1280, height: 900 },
      declaredSchemes: ['light', 'dark'],
      hasHeaderThemeToggle: true,
      colorPairs: [{ kind: 'text', selector: 'p', fg: '#1a1a1a', bg: '#ffffff', fontSize: 16, fontWeight: 400 }],
    }
    const mapped = evaluateSnapshots([snap], { suppress: [], exceptions: [], failScope: 'all' }, { bin, profiles })
    assert.equal(mapped.meta.engine, 'ui-check')
    const contrast = mapped.findings.filter((f) => ['color-contrast', 'control-boundary', 'icon-contrast'].includes(f.rule) || f.uiCheckRule === 'contrast-aa' || f.uiCheckRule === 'axe-contrast')
    assert.equal(contrast.length, 0, JSON.stringify(mapped.findings, null, 2))
  })

  it('fails contrast-aa on low-contrast text and maps suggestedFg', () => {
    const snap = {
      kind: 'rendered', page: '/fail.html', scheme: 'light', mode: 'light', state: 'default',
      viewport: { width: 1280, height: 900 },
      declaredSchemes: ['light', 'dark'],
      colorPairs: [{ kind: 'text', selector: 'p.low', fg: '#999999', bg: '#ffffff', fontSize: 16, fontWeight: 400 }],
    }
    const mapped = evaluateSnapshots([snap], { suppress: [], failScope: 'all' }, { bin, profiles })
    const f = mapped.findings.find((x) => x.rule === 'color-contrast' || x.uiCheckRule === 'contrast-aa')
    assert.ok(f, JSON.stringify(mapped.findings, null, 2))
    assert.equal(f.level, 'error')
    assert.ok(f.ratio < 4.5)
    assert.ok(f.suggestion, 'suggestedFg should map to suggestion')
  })

  it('reports link-not-distinct as a quality/warning finding (web.kdl tier)', () => {
    const snap = {
      kind: 'rendered', page: '/warn.html', scheme: 'light', mode: 'light', state: 'default',
      viewport: { width: 1280, height: 900 },
      colorPairs: [{ kind: 'link-not-distinct', selector: 'a.quiet', fg: '#333333', bg: '#ffffff', bodyFg: '#222222', underlined: false }],
    }
    const mapped = evaluateSnapshots([snap], { suppress: [], failScope: 'all' }, { bin, profiles })
    const f = mapped.findings.find((x) => x.rule === 'link-not-distinct')
    assert.ok(f, JSON.stringify(mapped.findings, null, 2))
    assert.equal(f.level, 'warning')
    assert.equal(f.tier, 'quality')
    assert.equal(f.blocks, false)
    assert.equal(mapped.meta.uiCheck.pass, true)
    const strict = evaluateSnapshots([snap], { suppress: [], failScope: 'all', strict: true }, { bin, profiles })
    const sf = strict.findings.find((x) => x.rule === 'link-not-distinct')
    assert.ok(sf, JSON.stringify(strict.findings, null, 2))
    assert.equal(sf.tier, 'quality')
    assert.equal(sf.blocks, true)
    assert.equal(strict.meta.uiCheck.pass, false)
  })

  it('reports near-identical-colors as a quality/warning finding (web.kdl tier)', () => {
    const snap = {
      kind: 'source', page: 'paint:site.css', scheme: '', mode: '', state: 'default',
      colorPairs: [{ kind: 'near-identical-colors', selector: ':root', fg: '#ffffff', bg: '#fefefe' }],
    }
    const mapped = evaluateSnapshots([snap], { suppress: [], failScope: 'all' }, { bin, profiles })
    const f = mapped.findings.find((x) => x.rule === 'near-identical-colors')
    assert.ok(f, JSON.stringify(mapped.findings, null, 2))
    assert.equal(f.level, 'warning')
    assert.equal(f.tier, 'quality')
    assert.equal(f.blocks, false)
    assert.equal(mapped.meta.uiCheck.pass, true)
    const strict = evaluateSnapshots([snap], { suppress: [], failScope: 'all', strict: true }, { bin, profiles })
    const sf = strict.findings.find((x) => x.rule === 'near-identical-colors')
    assert.ok(sf, JSON.stringify(strict.findings, null, 2))
    assert.equal(sf.tier, 'quality')
    assert.equal(sf.blocks, true)
    assert.equal(strict.meta.uiCheck.pass, false)
  })

  it('applies a bridged suppression and a skittles novelty waiver', () => {
    const low = {
      kind: 'rendered', page: '/docs/guide.html', scheme: 'skittles', mode: 'light', state: 'default',
      viewport: { width: 1280, height: 900 },
      colorPairs: [{ kind: 'text', selector: 'p.candy', fg: '#ff00ff', bg: '#ffff00', fontSize: 16, fontWeight: 400 }],
    }
    const novelty = `exceptions {
    waive "contrast-*" id="skittles-novelty" scheme="skittles" reason="Skittles is an opt-in novelty theme. The clash is the point."
}
`
    const dir = mkdtempSync(path.join(tmpdir(), 'cc-vc-'))
    try {
      const kdl = path.join(dir, 'skittles.kdl')
      writeFileSync(kdl, novelty)
      const mapped = evaluateSnapshots([low], { suppress: [], exceptions: [kdl], failScope: 'all' }, { bin, profiles })
      assert.ok(!mapped.findings.some((f) => f.uiCheckRule === 'contrast-aa' || f.rule === 'color-contrast'), JSON.stringify(mapped.findings, null, 2))
      assert.ok(mapped.suppressed.some((s) => s.suppressedBy === 'skittles-novelty' || String(s.suppressedBy).includes('skittles')), JSON.stringify(mapped.suppressed, null, 2))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('legacy-light failScope waiver clears default light findings but keeps dark and states', () => {
    const snaps = [
      { kind: 'rendered', page: '/a.html', scheme: 'light', mode: 'light', state: 'default', colorPairs: [{ kind: 'text', selector: 'p', fg: '#999999', bg: '#ffffff', fontSize: 16, fontWeight: 400 }] },
      { kind: 'rendered', page: '/a.html', scheme: 'dark', mode: 'dark', state: 'default', colorPairs: [{ kind: 'text', selector: 'p', fg: '#5a5a5a', bg: '#121212', fontSize: 16, fontWeight: 400 }] },
      { kind: 'rendered', page: '/a.html', scheme: 'light', mode: 'light', state: 'search-results', colorPairs: [{ kind: 'text', selector: '.hit', fg: '#999999', bg: '#ffffff', fontSize: 16, fontWeight: 400 }] },
    ]
    const mapped = evaluateSnapshots(snaps, { suppress: [], failScope: 'dark-and-states' }, { bin, profiles })
    const kept = mapped.findings.filter((f) => f.rule === 'color-contrast' || f.uiCheckRule === 'contrast-aa')
    assert.ok(kept.some((f) => f.mode === 'dark'), 'dark still reported: ' + JSON.stringify(kept))
    assert.ok(kept.some((f) => f.state === 'search-results'), 'state still reported: ' + JSON.stringify(kept))
    assert.ok(!kept.some((f) => f.mode === 'light' && !f.state), 'light/default should be waived: ' + JSON.stringify(kept))
    assert.ok(mapped.suppressed.some((s) => s.suppressedBy === 'contrast-check-legacy-light'))
  })

  it('invokeUiCheck throws on a ledger/usage error (exit 2)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cc-vc-bad-'))
    try {
      writeFileSync(path.join(dir, 'x.json'), '{}\n')
      assert.throws(() => invokeUiCheck({ bin, profiles, snapshotDir: dir, profile: 'no-such-profile', jsonPath: path.join(dir, 'out.json') }), /exited 2/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('bridges a suppress.json entry so a matching finding is exempted', () => {
    const snap = {
      kind: 'rendered', page: '/index.html', scheme: 'light', mode: 'light', state: 'default',
      colorPairs: [{ kind: 'text', selector: 'p', fg: '#999999', bg: '#ffffff', fontSize: 16, fontWeight: 400 }],
    }
    const mapped = evaluateSnapshots([snap], {
      suppress: [{ rule: 'color-contrast', selector: 'p', reason: 'Muted grey goes in the next paint.', id: 'mute-p' }],
      failScope: 'all',
    }, { bin, profiles })
    // Bridged color-contrast → axe-contrast, but this finding is contrast-aa (not from axeHits).
    // A control-boundary/text AA failure needs a contrast-aa waive. Document this alias gap if it fails.
    assert.ok(!mapped.findings.some((f) => f.selector === 'p' && (f.rule === 'color-contrast' || f.uiCheckRule === 'contrast-aa')), JSON.stringify(mapped.findings, null, 2))
    assert.ok(mapped.suppressed.some((s) => s.selector === 'p'), JSON.stringify(mapped.suppressed, null, 2))
  })
})

describe('config keys for the ui-check engine', () => {
  it('accepts the new keys and rejects a bad engine name', () => {
    const c = mergeConfig({ engine: 'ui-check', uiCheckBin: '/bin/ui-check', exceptions: ['a.kdl'], includeAdvisory: true, failScope: 'dark-and-states' })
    assert.equal(c.engine, 'ui-check')
    assert.equal(c.uiCheckBin, '/bin/ui-check')
    assert.equal(c.failScope, 'dark-and-states')
    const legacy = mergeConfig({ engine: 'view-check', viewCheckBin: '/bin/view-check' })
    assert.equal(legacy.engine, 'view-check')
    assert.equal(legacy.uiCheckBin, '/bin/view-check')
    assert.throws(() => mergeConfig({ engine: 'nope' }), /engine must be/)
  })
})

void LEGACY_LIGHT_KDL
void writeSnapshots
void resolveUiCheck
