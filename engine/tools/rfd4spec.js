// The RFD4-Proteina condition spec: the small YAML subset the spec files use,
// the contig token grammar, the sel() selection language, and the condition
// annotation keys. Kept apart from rfd4.js because this grammar, not the
// command line, is the real skill RFD4 teaches.
//
// Grammar from the RFD4-Proteina docs (reference/yaml-json.html).

// ---------------------------------------------------------------- YAML subset

// Indentation-based block mappings and sequences, plus inline flow mappings
// and lists, which is everything the spec files use. Returns { doc } or
// { error } with a message in PyYAML's shape.
export function parseYaml(text, file = 'input.yaml') {
  const lines = [];
  const raws = String(text).split('\n');
  for (let i = 0; i < raws.length; i++) {
    const raw = raws[i];
    const tab = raw.indexOf('\t');
    if (tab >= 0 && !raw.slice(0, tab).trim()) {
      return { error: `yaml.scanner.ScannerError: while scanning for the next token\nfound character '\\t' that cannot start any token\n  in "${file}", line ${i + 1}, column ${tab + 1}` };
    }
    const body = raw.replace(/\s+#.*$/, '').replace(/^(\s*)#.*$/, '$1');
    if (!body.trim()) continue;
    lines.push({ indent: body.match(/^ */)[0].length, text: body.trim(), no: i + 1 });
  }
  if (!lines.length) return { doc: {} };
  const state = { i: 0, lines, file };
  const out = parseBlock(state, lines[0].indent);
  if (out.error) return out;
  if (state.i < lines.length) return { error: err(file, lines[state.i].no, 'expected <block end>, but found another value') };
  return { doc: out.value };
}

const err = (file, no, what) => `yaml.parser.ParserError: while parsing a block mapping\n  in "${file}", line ${no}, column 1\n${what}`;

function parseBlock(state, indent) {
  const { lines } = state;
  if (lines[state.i].text.startsWith('- ')) return parseSeq(state, indent);
  const value = {};
  while (state.i < lines.length) {
    const line = lines[state.i];
    if (line.indent < indent) break;
    if (line.indent > indent) return { error: err(state.file, line.no, 'found an unexpected indented line') };
    const m = line.text.match(/^([^:\s]+)\s*:\s*(.*)$/);
    if (!m) return { error: err(state.file, line.no, `expected <block end>, but found '${line.text.slice(0, 20)}'`) };
    const [, key, raw] = m;
    state.i++;
    if (raw === '') {
      const next = lines[state.i];
      if (next && next.indent > indent) {
        const inner = parseBlock(state, next.indent);
        if (inner.error) return inner;
        value[key] = inner.value;
      } else if (next && next.indent === indent && next.text.startsWith('- ')) {
        const inner = parseSeq(state, indent);
        if (inner.error) return inner;
        value[key] = inner.value;
      } else value[key] = null;
    } else {
      const scalar = parseScalar(raw, state, line.no);
      if (scalar.error) return scalar;
      value[key] = scalar.value;
    }
  }
  return { value };
}

function parseSeq(state, indent) {
  const { lines } = state;
  const value = [];
  while (state.i < lines.length) {
    const line = lines[state.i];
    if (line.indent < indent || !line.text.startsWith('- ')) break;
    const rest = line.text.slice(2).trim();
    const inlineKey = rest.match(/^([^:\s]+)\s*:\s*(.*)$/);
    if (inlineKey && !rest.startsWith('{')) {
      // "- select: ..." and any further keys indented under it.
      const item = {};
      const scalar = parseScalar(inlineKey[2], state, line.no);
      if (scalar.error) return scalar;
      item[inlineKey[1]] = scalar.value;
      state.i++;
      while (state.i < lines.length && lines[state.i].indent > indent && !lines[state.i].text.startsWith('- ')) {
        const sub = lines[state.i].text.match(/^([^:\s]+)\s*:\s*(.*)$/);
        if (!sub) return { error: err(state.file, lines[state.i].no, 'expected a key') };
        const sv = parseScalar(sub[2], state, lines[state.i].no);
        if (sv.error) return sv;
        item[sub[1]] = sv.value;
        state.i++;
      }
      value.push(item);
      continue;
    }
    const scalar = parseScalar(rest, state, line.no);
    if (scalar.error) return scalar;
    value.push(scalar.value);
    state.i++;
  }
  return { value };
}

// A quoted or bare scalar, or an inline { } mapping or [ ] list.
function parseScalar(raw, state, no) {
  const text = raw.trim();
  if (text[0] === '{' || text[0] === '[') {
    const flow = parseFlow(text);
    if (flow.error) return { error: `yaml.scanner.ScannerError: while parsing a flow node\n  in "${state.file}", line ${no}, column 1\n${flow.error}` };
    return { value: flow.value };
  }
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    if (text.length < 2 || text.at(-1) !== quote) {
      return { error: `yaml.scanner.ScannerError: while scanning a quoted scalar\n  in "${state.file}", line ${no}, column ${raw.indexOf(quote) + 1}\nfound unexpected end of stream` };
    }
    return { value: text.slice(1, -1) };
  }
  if (text === 'true') return { value: true };
  if (text === 'false') return { value: false };
  if (text === 'null' || text === '~') return { value: null };
  if (/^-?\d+$/.test(text)) return { value: Number(text) };
  if (/^-?\d*\.\d+$/.test(text)) return { value: Number(text) };
  return { value: text };
}

// Inline { a: b, c: [d] } and [ a, b ]. Quotes may be single or double, and
// keys may be bare, which is why this isn't JSON.parse.
function parseFlow(text) {
  let i = 0;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  function node() {
    ws();
    if (text[i] === '{') {
      i++;
      const map = {};
      ws();
      if (text[i] === '}') { i++; return map; }
      for (;;) {
        ws();
        const key = scalar(':');
        ws();
        if (text[i] !== ':') throw new Error(`expected ':' at column ${i + 1}`);
        i++;
        map[key] = node();
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return map; }
        throw new Error(`expected ',' or '}' at column ${i + 1}`);
      }
    }
    if (text[i] === '[') {
      i++;
      const list = [];
      ws();
      if (text[i] === ']') { i++; return list; }
      for (;;) {
        list.push(node());
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return list; }
        throw new Error(`expected ',' or ']' at column ${i + 1}`);
      }
    }
    return scalar(',]}');
  }
  function scalar(stop) {
    ws();
    const quote = text[i];
    if (quote === '"' || quote === "'") {
      const end = text.indexOf(quote, i + 1);
      if (end < 0) throw new Error('found unexpected end of stream');
      const out = text.slice(i + 1, end);
      i = end + 1;
      return out;
    }
    let out = '';
    while (i < text.length && !stop.includes(text[i])) out += text[i++];
    const bare = out.trim();
    if (bare === 'true') return true;
    if (bare === 'false') return false;
    if (bare === 'null') return null;
    if (/^-?\d+$/.test(bare)) return Number(bare);
    if (/^-?\d*\.\d+$/.test(bare)) return Number(bare);
    return bare;
  }
  try {
    const value = node();
    ws();
    if (i < text.length) throw new Error(`unexpected '${text[i]}' at column ${i + 1}`);
    return { value };
  } catch (e) {
    return { error: e.message };
  }
}

// --------------------------------------------------------------------- contig

// "50-120, /0, A17-131" ->
//   { runs, segments, preserved, chains, expandable }
// A run is the stretch of tokens between /0 chain breaks. Each run becomes one
// output chain: it takes the chain ID of its preserved segment, or a fresh one.
export function parseContig(contig) {
  const tokens = String(contig).split(',').map((s) => s.trim()).filter(Boolean);
  if (!tokens.length) return { error: 'ValueError: Empty contig. Give at least one preserved segment, like A17-131.' };
  const runs = [[]];
  const segments = [];
  const names = new Set();
  for (const tok of tokens) {
    if (/^\/\d+$/.test(tok)) {
      runs.push([]);
      continue;
    }
    let m;
    let seg;
    if ((m = tok.match(/^([A-Za-z])(\d+)(?:-(\d+))?$/))) {
      const from = Number(m[2]);
      const to = m[3] === undefined ? from : Number(m[3]);
      if (from > to) return { error: `ValueError: Bad contig segment '${tok}': residue ranges go from the lower number to the higher one.` };
      seg = { kind: 'preserved', chain: m[1], from, to, length: to - from + 1, token: tok };
    } else if ((m = tok.match(/^([A-Za-z]\w*):(\d+)(?:-(\d+))?([PRD])?$/))) {
      const lo = Number(m[2]);
      const hi = m[3] === undefined ? lo : Number(m[3]);
      if (lo > hi) return { error: `ValueError: Bad contig segment '${tok}': length ranges go from the lower number to the higher one.` };
      if (m[1] === 'MASKED') return { error: "ValueError: 'MASKED' is reserved and cannot name an expandable segment." };
      if (names.has(m[1])) return { error: `ValueError: Expandable segment name '${m[1]}' is used twice. Names must be unique.` };
      names.add(m[1]);
      seg = { kind: 'expandable', name: m[1], lo, hi, type: m[4] ?? 'P', token: tok };
    } else if ((m = tok.match(/^(\d+)(?:-(\d+))?([PRD])?$/))) {
      const lo = Number(m[1]);
      const hi = m[2] === undefined ? lo : Number(m[2]);
      if (lo > hi) return { error: `ValueError: Bad contig segment '${tok}': length ranges go from the lower number to the higher one.` };
      seg = { kind: 'expandable', name: null, lo, hi, type: m[3] ?? 'P', token: tok };
    } else {
      return { error: `ValueError: Bad contig segment '${tok}'. Use a preserved segment like A17-131 or A52, a length like 50-120, a named length like E1:2-20, or a chain break /0.` };
    }
    runs.at(-1).push(seg);
    segments.push(seg);
  }
  const preserved = segments.filter((s) => s.kind === 'preserved');
  if (!preserved.length) {
    return { error: `ValueError: Contig '${contig}' has no preserved segment. At least one segment must come from the input structure, like A17-131.` };
  }
  // Chain IDs: a run with a preserved segment keeps that segment's chain.
  const used = new Set(preserved.map((s) => s.chain));
  const chains = [];
  for (const run of runs) {
    if (!run.length) continue;
    const keep = run.find((s) => s.kind === 'preserved');
    let id = keep?.chain;
    if (!id) {
      id = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((c) => !used.has(c)) ?? 'Z';
      used.add(id);
    }
    const chain = { id, segments: run, designed: run.filter((s) => s.kind === 'expandable') };
    chains.push(chain);
    for (const seg of run) seg.outChain = id;
  }
  return { runs, segments, preserved, chains, expandable: segments.filter((s) => s.kind === 'expandable') };
}

// The sampled length of a chain, given the lengths picked for its expandable
// segments (an array in segment order).
export const chainLength = (chain, picked) => chain.segments.reduce(
  (n, s, i) => n + (s.kind === 'preserved' ? s.length : picked[i] ?? s.lo),
  0,
);

// ------------------------------------------------------------------- sel()

// sel('A/*/*/N') -> { chain, res_name, res_id, atom }. The fields are
// POSITIONAL, so sel('B/*/N') puts N in the res_id field and fails, which is
// the mistake this site is here to teach.
export function parseSel(expr) {
  const text = String(expr).trim();
  const m = text.match(/^sel\(\s*(['"])(.*)\1\s*\)$/s);
  if (!m) {
    if (/^sel\(/.test(text)) return { error: `SelectionSyntaxError: ${text}: the path inside sel(...) must be quoted, like sel('A/*/*/N').` };
    // Query syntax: a boolean expression over annotations.
    const known = ['chain_id', 'res_id', 'res_name', 'atom_name', 'is_ligand', 'is_protein', 'is_protein_backbone', 'is_polymer', 'is_water', 'chain_type', 'occupancy', 'b_factor'];
    const words = text.match(/[A-Za-z_]\w*/g) ?? [];
    const bad = words.find((w) => !known.includes(w) && !['and', 'or', 'not', 'in', 'True', 'False', 'None'].includes(w));
    if (bad) return { error: `SelectionSyntaxError: ${text}: unknown annotation '${bad}'. Known annotations: ${known.join(', ')}.` };
    return { query: text };
  }
  const path = m[2];
  const fields = splitFields(path);
  if (fields.error) return fields;
  if (fields.parts.length > 4) return { error: `SelectionSyntaxError: sel('${path}'): too many fields. The path is chain/res_name/res_id/atom_name.` };
  const [chain = '*', resName = '*', resId = '*', atom = '*'] = fields.parts.map((p) => (p === '' ? '*' : p));
  const out = { chain, res_name: resName, res_id: resId, atom };
  // The res_id field holds numbers and number ranges only.
  const ids = values(resId);
  for (const v of ids) {
    if (v === '*') continue;
    if (/^\d+$/.test(v)) continue;
    if (/^\d+-\d+$/.test(v)) continue;
    const looksLikeAtom = /^[A-Z]+\d?$/.test(v);
    return {
      error: `SelectionSyntaxError: sel('${path}'): '${v}' is not a residue number.`
        + (looksLikeAtom ? ` The fields are positional: chain/res_name/res_id/atom_name, so an atom name goes last. Did you mean sel('${[chain, resName, '*', v].join('/')}')?` : ''),
    };
  }
  out.resIds = ids;
  return out;
}

function splitFields(path) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of path) {
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (depth < 0) return { error: `SelectionSyntaxError: sel('${path}'): a ']' with no '['.` };
    if (ch === '/' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (depth !== 0) return { error: `SelectionSyntaxError: sel('${path}'): a '[' with no ']'.` };
  parts.push(cur.trim());
  return { parts };
}

const values = (field) => {
  const m = String(field).match(/^\[(.*)\]$/s);
  return (m ? m[1].split(',') : [field]).map((v) => v.trim()).filter((v) => v !== '');
};

// --------------------------------------------------------------- conditions

// Every condition annotation and what values it takes.
export const ANNOTATIONS = {
  C_CRD: { values: [true, false], on: 'atoms' },
  C_SEQ: { values: [true, false], on: 'residues' },
  C_HOT: { values: [true, false], on: 'atoms' },
  C_RAS: { values: ['BURIED', 'INTERMEDIATE', 'EXPOSED', 'UNSPECIFIED'], on: 'atoms' },
  C_HB: { values: ['DONOR', 'ACCEPTOR', 'BOTH'], on: 'atoms' },
  C_PISTACK: { values: [true, false], on: 'aromatic rings' },
  C_PICATION: { values: ['AROMATIC', 'CATION', 'BOTH'], on: 'atoms' },
  C_CATH: { values: 'cath', on: 'residues' },
  C_CENTROID: { values: 'xyz', on: 'whole chains' },
  C_IDX: { values: [false], on: 'residues', group: true },
  C_CRDGRP: { values: 'group', on: 'atoms' },
};

const SEQ_PROB = /^C_SEQ_PROB_[A-Z]{1,3}$/;

// Check a spec's `conditions:` block. Returns { error } or { entries }.
export function checkConditions(conditions, { specName = 'spec' } = {}) {
  if (conditions == null) return { entries: [] };
  if (typeof conditions !== 'object' || Array.isArray(conditions)) {
    return { error: `ValueError: '${specName}': conditions must be a mapping of annotation names, like C_HOT: {true: [{select: "sel('A/*/[43]')"}]}.` };
  }
  const entries = [];
  for (const [key, byValue] of Object.entries(conditions)) {
    if (key === 'C_INTCRD') {
      return { error: "ValueError: C_INTCRD cannot be set directly. Use C_CRDGRP to hold atoms rigid relative to each other." };
    }
    const spec = ANNOTATIONS[key];
    if (!spec && !SEQ_PROB.test(key)) {
      return { error: `ValueError: Unknown condition annotation '${key}'. Known annotations: ${Object.keys(ANNOTATIONS).join(', ')}, C_SEQ_PROB_<TOKEN>.` };
    }
    if (typeof byValue !== 'object' || byValue === null || Array.isArray(byValue)) {
      return { error: `ValueError: '${key}' must map a value to a list of selections, like ${key}: {true: [{select: "sel('A')"}]}.` };
    }
    for (const [rawValue, selects] of Object.entries(byValue)) {
      const value = rawValue === 'true' ? true : rawValue === 'false' ? false : rawValue;
      if (spec && Array.isArray(spec.values) && !spec.values.includes(value)) {
        return { error: `ValueError: '${key}' does not take ${JSON.stringify(rawValue)}. It takes ${spec.values.map((v) => String(v)).join(', ')}.` };
      }
      if (spec?.values === 'xyz' && !/^-?[\d.]+,\s*-?[\d.]+,\s*-?[\d.]+$/.test(String(value))) {
        return { error: `ValueError: '${key}' takes a centroid written "x,y,z".` };
      }
      if (spec?.values === 'group' && value !== 'null' && !/^-?\d+$/.test(String(value))) {
        return { error: `ValueError: '${key}' takes a positive whole-number group ID, or null.` };
      }
      if (spec?.values === 'group' && /^(0|-1)$/.test(String(value))) {
        return { error: `ValueError: Coordinate group IDs 0 and -1 are reserved.` };
      }
      if (SEQ_PROB.test(key)) {
        const p = Number(value);
        if (!Number.isFinite(p) || p < 0 || p > 1) return { error: `ValueError: '${key}' takes a probability between 0 and 1.` };
      }
      if (!Array.isArray(selects)) {
        return { error: `ValueError: '${key}: ${rawValue}' must be a list of selections, like [{select: "sel('A')"}].` };
      }
      for (const entry of selects) {
        if (!entry || typeof entry !== 'object' || !('select' in entry)) {
          return { error: `ValueError: Every selection under '${key}' needs a 'select:' key.` };
        }
        if (spec?.group && !entry.group) {
          return { error: `ValueError: Every selection under '${key}' needs a 'group:' label as well as 'select:'.` };
        }
        const sel = parseSel(entry.select);
        if (sel.error) return { error: sel.error };
        entries.push({ annotation: key, value, select: entry.select, sel });
      }
    }
  }
  return { entries };
}
