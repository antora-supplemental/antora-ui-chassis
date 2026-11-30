// Programmatic API for @antora-supplemental/contrast-check.
export { run, dedupe, selectPages, globToRegExp, serve } from './run.js'
export { analyze, analyzeFocus, analyzeHover, axeFindings, TOKEN_PAIRS } from './analyze.js'
export { DEFAULTS, mergeConfig, loadConfig, loadSuppressFile, parseFile } from './config.js'
export { readManifest, schemeRuns, tokenBlocks, nearIdentical, checkPaint } from './paint.js'
export { sortFindings, counts, totals, consoleReport, annotations, suppressionAnnotations, markdownSummary, writeSummary, exemptedReport, exemptedAnnotations, suppressedCounts } from './report.js'
export { normalizeSuppressions, applySuppressions, suppressionWarnings, inlineIgnores, ruleMatches, RULE_ALIASES } from './suppress.js'
export * as color from './color.js'
export { resolveEngine, resolveUiCheck, resolveViewCheck, suppressionsToKdl, buildSnapshot, mapReport, mapRule, mapLevel, invokeUiCheck, invokeViewCheck, evaluateSnapshots, solidHex, LEGACY_LIGHT_KDL } from './ui-check.js'
