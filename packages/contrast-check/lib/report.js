// Output: console, JSON, GitHub annotations and step summary.
import { appendFileSync } from 'node:fs'

const ORDER = { error: 0, warning: 1, info: 2 }
export function sortFindings (fs) {
  return [...fs].sort((a, b) => (ORDER[a.level] - ORDER[b.level]) || ((a.ratio ?? 99) - (b.ratio ?? 99)) || String(a.rule).localeCompare(b.rule))
}

export function counts (fs) {
  const c = { error: 0, warning: 0, byRule: {}, byScheme: {} }
  let info = 0
  for (const f of fs) {
    if (f.level === 'info') info++
    else c[f.level] = (c[f.level] || 0) + 1
    c.byRule[f.rule] = (c.byRule[f.rule] || 0) + 1
    const s = f.scheme ? `${f.scheme}/${f.mode}` : '(paint)'
    c.byScheme[s] ??= { error: 0, warning: 0 }
    if (f.level === 'info') c.byScheme[s].info = (c.byScheme[s].info || 0) + 1
    else c.byScheme[s][f.level] = (c.byScheme[s][f.level] || 0) + 1
  }
  if (info) c.info = info
  return c
}

const where = (f) => [f.schemes?.length > 1 ? `${f.schemes.length} schemes` : f.scheme && `${f.scheme}/${f.mode}`, f.pages?.length ? f.pages[0] + (f.pages.length > 1 ? ` (+${f.pages.length - 1})` : '') : f.file].filter(Boolean).join(' ')
const colors = (f) => f.fg || f.bg ? `${f.fg ?? '?'} on ${f.bg ?? '?'}` : ''
export function line (f) {
  const bits = [colors(f), f.ratio != null && `${f.ratio}:1${f.required ? (f.ratio < f.required ? ` < ${f.required}:1` : ` (min ${f.required}:1)`) : ''}`, f.suggestion && `try ${f.suggestion}`, f.apca != null && `APCA Lc ${f.apca}`].filter(Boolean)
  return `${f.level === 'error' ? 'error' : f.level === 'info' ? 'info ' : 'warn '} ${f.rule} ${where(f)} ${f.selector ?? ''}${bits.length ? ' | ' + bits.join(', ') : ''}\n        ${f.message}`
}

/** One info line per exempted finding: "exempted: <rule> <scheme> <selector> <fg> on <bg> until <date> (<id>: reason)". */
export function exemptedLine (f) {
  const bits = [f.rule, f.scheme ? `${f.scheme}/${f.mode}${f.state ? ' [' + f.state + ']' : ''}` : (f.file || ''), f.selector || '', colors(f), f.suppressExpires ? `until ${f.suppressExpires}` : (f.suppressedBy === 'inline' ? '' : 'no expiry')].filter(Boolean)
  return `exempted: ${bits.join(' ')} (${f.suppressedBy}: ${f.suppressReason})`
}

/** Exempted findings grouped by suppression id: [{ id, expires, reason, findings }]. */
export function exemptedGroups (sup = []) {
  const m = new Map()
  for (const f of sortFindings(sup)) {
    if (!m.has(f.suppressedBy)) m.set(f.suppressedBy, { id: f.suppressedBy, expires: f.suppressExpires || null, reason: f.suppressReason, findings: [] })
    m.get(f.suppressedBy).findings.push(f)
  }
  return [...m.values()]
}

/**
 * Info block for exempted findings. mode: 'summary' (default: one line per
 * suppression entry, with no instance lines), 'all' (every finding),
 * 'none'. Printed to stdout, so it shows even when a host logger filters
 * info messages (e.g. Antora --log-level warn).
 */
export function exemptedReport (sup = [], mode = 'summary') {
  if (mode === 'none' || !sup.length) return []
  const groups = exemptedGroups(sup)
  const out = [`info  ${sup.length} exempted finding(s) from ${groups.length} suppression(s):`]
  for (const g of groups) {
    const lv = { error: 0, warning: 0 }; for (const f of g.findings) lv[f.level]++
    out.push(`info  ${g.id}: ${g.findings.length} findings suppressed${g.expires ? ` until ${g.expires}` : ''} (${lv.error} error, ${lv.warning} warning): ${g.reason}`)
    const show = mode === 'all' ? g.findings : []
    for (const f of show) out.push('        ' + exemptedLine(f))
  }
  return out
}

/** "stopped at the 540000 ms budget: audited 12 of 40 page(s); 28 pending" */
export function pendingLine (meta) {
  const why = meta.stopReason === 'deadline' ? 'stopped at the total time limit' : `stopped at the ${meta.budgetMs} ms budget`
  return `contrast-check: ${why}: audited ${meta.audited.length} of ${meta.pages.length} page(s); ${meta.pending.length} pending (JSON meta.pending)`
}

const supTail = (x) => x.suppressed?.length ? `, ${x.suppressed.length} suppressed` : ''
/** Totals line: "E error(s), W warning(s)[, N suppressed]". */
export function totals (fs, extra = {}) { const c = counts(fs); return `${c.error} error(s), ${c.warning} warning(s)${supTail(extra)}` }

export function consoleReport (fs, meta, limit = 200, extra = {}) {
  const s = sortFindings(fs); const c = counts(fs)
  const out = [`contrast-check: ${meta.pages.length} page(s) x ${meta.schemes.length} scheme run(s) [${meta.schemes.join(', ')}]${meta.paints.length ? `; paints: ${meta.paints.join(', ')}` : ''}`]
  if (meta.incomplete) out.push(pendingLine(meta))
  for (const f of s.slice(0, limit)) out.push(line(f))
  if (s.length > limit) out.push(`... ${s.length - limit} more (use --json for all)`)
  for (const w of extra.suppressionWarnings || []) out.push(`warn  suppression-${w.kind} ${w.message}`)
  out.push(...exemptedReport(extra.suppressed, extra.showSuppressed ? 'none' : (extra.exempted ?? 'summary')))
  if (extra.showSuppressed && extra.suppressed?.length) {
    out.push('suppressed:')
    for (const f of sortFindings(extra.suppressed)) out.push(line(f).replace(/^(error|warn )/, 'supp ') + `\n        suppressed by ${f.suppressedBy}: ${f.suppressReason}`)
  }
  out.push(`${c.error} error(s), ${c.warning} warning(s)${supTail(extra)}`)
  return out.join('\n')
}

const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C')
export function annotations (fs, max = 50) {
  return sortFindings(fs).slice(0, max).map((f) => {
    const props = [f.file && `file=${escProp(f.file)}`, `title=${escProp(`contrast-check ${f.rule}${f.scheme ? ` (${f.scheme}/${f.mode})` : ''}`)}`].filter(Boolean).join(',')
    const msg = `${f.selector ? f.selector + ': ' : ''}${f.message}${colors(f) ? ` [${colors(f)}${f.suggestion ? `, try ${f.suggestion}` : ''}]` : ''}${f.pages?.length ? ` on ${f.pages.join(', ')}` : ''}`
    return `::${f.level === 'error' ? 'error' : 'warning'} ${props}::${esc(msg)}`
  })
}

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
export function markdownSummary (fs, meta, top = 30, extra = {}) {
  const c = counts(fs); const s = sortFindings(fs)
  const out = [`## Contrast check: ${c.error ? '❌' : '✅'} ${c.error} error(s), ${c.warning} warning(s)${supTail(extra)}`, '',
    `${meta.pages.length} page(s), schemes: ${meta.schemes.map((x) => '`' + x + '`').join(', ')}`, '',
    ...(meta.incomplete ? [pendingLine(meta).replace(/^contrast-check: /, ''), ''] : []),
    '| Scheme | Errors | Warnings |', '| --- | ---: | ---: |',
    ...Object.entries(c.byScheme).map(([k, v]) => `| ${k} | ${v.error} | ${v.warning} |`), '']
  if (s.length) {
    out.push(`### Top ${Math.min(top, s.length)} findings`, '', '| Level | Rule | Scheme | Page | Selector | Colors | Ratio | Suggest |', '| --- | --- | --- | --- | --- | --- | ---: | --- |')
    for (const f of s.slice(0, top)) out.push(`| ${f.level} | ${f.rule} | ${cell(f.scheme ? `${f.scheme}/${f.mode}` : '')} | ${cell(f.pages?.[0] || f.file)} | \`${cell(f.selector)}\` | ${cell(colors(f))} | ${f.ratio != null ? `${f.ratio}:1` : ''} | ${cell(f.suggestion)} |`)
  }
  if (extra.suppressionWarnings?.length) out.push('', '### Suppression warnings', '', ...extra.suppressionWarnings.map((w) => `- **${w.kind}**: ${cell(w.message)}`))
  if (!extra.showSuppressed && extra.suppressed?.length && extra.exempted !== 'none') {
    out.push('', `### ${extra.suppressed.length} exempted`, '', '| Suppression | Until | Findings | Reason |', '| --- | --- | ---: | --- |')
    for (const g of exemptedGroups(extra.suppressed)) out.push(`| ${cell(g.id)} | ${cell(g.expires || '')} | ${g.findings.length} | ${cell(g.reason)} |`)
  }
  if (extra.showSuppressed && extra.suppressed?.length) {
    out.push('', `### ${extra.suppressed.length} suppressed`, '', '| Rule | Scheme | Page | Selector | By | Reason |', '| --- | --- | --- | --- | --- | --- |')
    for (const f of sortFindings(extra.suppressed)) out.push(`| ${f.rule} | ${cell(f.scheme ? `${f.scheme}/${f.mode}` : '')} | ${cell(f.pages?.[0] || f.file)} | \`${cell(f.selector)}\` | ${cell(f.suppressedBy)} | ${cell(f.suppressReason)} |`)
  }
  return out.join('\n') + '\n'
}

/** ::notice lines, one per suppression entry that exempted findings. */
export function exemptedAnnotations (sup = []) {
  return exemptedGroups(sup).map((g) => `::notice title=${escProp(`contrast-check exempted (${g.id})`)}::${esc(`${g.findings.length} finding(s) exempted${g.expires ? ` until ${g.expires}` : ''}: ${g.reason}`)}`)
}

/** ::warning lines for stale and expired suppressions. */
export function suppressionAnnotations (ws = []) { return ws.map((w) => `::warning title=${escProp(`contrast-check suppression-${w.kind}`)}::${esc(w.message)}`) }

export function writeSummary (md, file = process.env.GITHUB_STEP_SUMMARY) { if (file) appendFileSync(file, md) }

/** Machine-readable per-suppression counts, using the same grouped findings as console and notices. */
export function suppressedCounts (sup = []) {
  return Object.fromEntries(exemptedGroups(sup).map((g) => [g.id, { count: g.findings.length, ...counts(g.findings), expires: g.expires, reason: g.reason }]))
}


