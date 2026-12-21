'use strict'

const UNSAFE_VALUE_RE = /<\s*\/?\s*style|url\s*\(\s*['"]?\s*(?:javascript|data|vbscript)\s*:|expression\s*\(|@import\b|[;{}]/i

function kebabToCamel (key) {
  return String(key).replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase())
}

function assertSafeValue (key, value) {
  if (typeof value !== 'string') return value
  if (UNSAFE_VALUE_RE.test(value)) {
    throw new Error(`Unsafe CSS value for '${key}': ${value}`)
  }
  return value.trim()
}

function stripKdlComments (source) {
  let out = ''
  let i = 0
  let inString = false
  let escape = false
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (inString) {
      out += ch
      if (escape) {
        escape = false
      } else if (ch === '\\') {
        escape = true
      } else if (ch === '"') {
        inString = false
      }
      i++
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i++
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i += 2
      continue
    }
    out += ch
    i++
  }
  return out
}

function tokenizeKdl (text) {
  const tokens = []
  let i = 0
  const len = text.length
  while (i < len) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++
      continue
    }
    if (ch === '\n' || ch === ';') {
      if (tokens.length && tokens[tokens.length - 1].type !== 'nl') {
        tokens.push({ type: 'nl' })
      }
      i++
      continue
    }
    if (ch === '{' || ch === '}' || ch === '=') {
      tokens.push({ type: ch })
      i++
      continue
    }
    if (ch === '"') {
      let str = ''
      i++
      let closed = false
      while (i < len) {
        const c = text[i]
        if (c === '\\') {
          const n = text[i + 1]
          if (n === 'n') str += '\n'
          else if (n === 'r') str += '\r'
          else if (n === 't') str += '\t'
          else if (n === '"' || n === '\\') str += n
          else str += n || ''
          i += 2
          continue
        }
        if (c === '"') {
          i++
          closed = true
          break
        }
        str += c
        i++
      }
      if (!closed) throw new Error('Unterminated string literal in KDL design-system spec')
      tokens.push({ type: 'string', value: str })
      continue
    }
    let word = ''
    while (i < len && !/[\s;{}=]/.test(text[i])) {
      word += text[i]
      i++
    }
    if (word === '#true' || word === 'true') {
      tokens.push({ type: 'bool', value: true })
    } else if (word === '#false' || word === 'false') {
      tokens.push({ type: 'bool', value: false })
    } else if (word === '#null' || word === 'null') {
      tokens.push({ type: 'null', value: null })
    } else if (/^-?\d+(?:\.\d+)?$/.test(word)) {
      tokens.push({ type: 'number', value: Number(word) })
    } else {
      tokens.push({ type: 'ident', value: word })
    }
  }
  return tokens
}

function parseKdlNodes (tokens, state, stopAtBrace) {
  const nodes = []
  while (state.idx < tokens.length) {
    const tok = tokens[state.idx]
    if (tok.type === 'nl') {
      state.idx++
      continue
    }
    if (tok.type === '}') {
      if (stopAtBrace) {
        state.idx++
        return nodes
      }
      throw new Error('Unexpected closing brace in KDL design-system spec')
    }
    if (tok.type !== 'ident') {
      throw new Error(`Expected node name in KDL, got ${tok.type}`)
    }
    const node = { name: tok.value, args: [], props: {}, children: [] }
    state.idx++
    while (state.idx < tokens.length) {
      const cur = tokens[state.idx]
      if (cur.type === 'nl') {
        state.idx++
        break
      }
      if (cur.type === '}') {
        break
      }
      if (cur.type === '{') {
        state.idx++
        node.children = parseKdlNodes(tokens, state, true)
        continue
      }
      if (cur.type === 'ident' && tokens[state.idx + 1]?.type === '=') {
        const key = cur.value
        const valTok = tokens[state.idx + 2]
        if (!valTok || (valTok.type !== 'string' && valTok.type !== 'number' && valTok.type !== 'bool' && valTok.type !== 'null' && valTok.type !== 'ident')) {
          throw new Error(`Expected property value after '${key}=' in KDL`)
        }
        node.props[key] = valTok.value
        state.idx += 3
        continue
      }
      if (cur.type === 'string' || cur.type === 'number' || cur.type === 'bool' || cur.type === 'null' || cur.type === 'ident') {
        node.args.push(cur.value)
        state.idx++
        continue
      }
      throw new Error(`Unexpected token '${cur.type}' inside KDL node '${node.name}'`)
    }
    nodes.push(node)
  }
  if (stopAtBrace) {
    throw new Error('Unclosed block brace in KDL design-system spec')
  }
  return nodes
}

function kvChildren (node) {
  const out = {}
  for (const child of node.children || []) {
    if (child.args.length > 0) {
      out[kebabToCamel(child.name)] = assertSafeValue(child.name, child.args[0])
    } else if (Object.keys(child.props).length > 0) {
      for (const [k, v] of Object.entries(child.props)) {
        out[kebabToCamel(k)] = assertSafeValue(k, v)
      }
    }
  }
  return out
}

function normalizeJsonSpec (raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Design-system JSON must be an object')
  }
  const sanitizeMap = (obj) => {
    const out = {}
    if (!obj || typeof obj !== 'object') return out
    for (const [k, v] of Object.entries(obj)) {
      out[kebabToCamel(k)] = assertSafeValue(k, v)
    }
    return out
  }
  const schemes = {}
  if (raw.schemes && typeof raw.schemes === 'object') {
    for (const [id, tokens] of Object.entries(raw.schemes)) {
      schemes[id] = sanitizeMap(tokens)
    }
  }
  const surfaces = {}
  if (raw.surfaces && typeof raw.surfaces === 'object') {
    for (const [id, cfg] of Object.entries(raw.surfaces)) {
      surfaces[id] = sanitizeMap(cfg)
    }
  }
  const spec = {
    version: Number(raw.version ?? 1),
    meta: sanitizeMap(raw.meta),
    typography: sanitizeMap(raw.typography),
    shape: sanitizeMap(raw.shape),
    schemes,
    surfaces,
  }
  validateSpec(spec)
  return spec
}

function validateSpec (spec) {
  if (!spec.schemes || (!spec.schemes.light && !spec.schemes.dark)) {
    throw new Error('Design-system spec must define at least a light or dark scheme')
  }
  for (const [schemeId, tokens] of Object.entries(spec.schemes)) {
    for (const [key, val] of Object.entries(tokens)) {
      if (typeof val === 'string') assertSafeValue(`${schemeId}.${key}`, val)
    }
  }
}

function parseDesignSystem (sourceText, formatHint = '') {
  const text = String(sourceText || '').trim()
  if (!text) throw new Error('Design-system spec is empty')
  const looksJson = formatHint === 'json' || (!formatHint && text.startsWith('{'))
  if (looksJson) {
    return normalizeJsonSpec(JSON.parse(text))
  }
  const cleaned = stripKdlComments(text)
  const tokens = tokenizeKdl(cleaned)
  const roots = parseKdlNodes(tokens, { idx: 0 }, false)
  const root = roots.find((n) => n.name === 'design-system')
  if (!root) throw new Error('KDL design-system spec missing root `design-system` node')

  const spec = {
    version: Number(root.props.version ?? 1),
    meta: {},
    typography: {},
    shape: {},
    schemes: {},
    surfaces: {},
  }
  for (const child of root.children) {
    if (child.name === 'meta') {
      spec.meta = kvChildren(child)
    } else if (child.name === 'typography') {
      spec.typography = kvChildren(child)
    } else if (child.name === 'shape') {
      spec.shape = kvChildren(child)
    } else if (child.name === 'scheme') {
      const id = String(child.args[0] || child.props.id || '').trim().toLowerCase()
      if (!id) throw new Error('KDL `scheme` node requires an id argument (e.g. scheme "light")')
      spec.schemes[id] = kvChildren(child)
    } else if (child.name === 'surface') {
      const id = String(child.args[0] || child.props.id || '').trim().toLowerCase()
      if (!id) throw new Error('KDL `surface` node requires an id argument (e.g. surface "antora")')
      spec.surfaces[id] = kvChildren(child)
    }
  }
  validateSpec(spec)
  return spec
}

module.exports = {
  parseDesignSystem,
  assertSafeValue,
}
