// No scenario may need a command the student has not been shown yet.
//
// Walks the tracks in the order tracks.json lists them, and inside a track walks
// the lessons and practice scenarios in the order a student meets them (a lesson
// sits before the scenario named in its `before`). It collects every command the
// lessons put in front of the student, then checks each scenario against that set.
//
// This is the check that would have caught the find track sitting third, where its
// composite scenarios asked for rm, cp, mkdir and bash several tracks before any
// lesson taught them. Add a scenario that reaches forward and this test names it.
//
// What counts as having been shown a command, in the lesson that introduces it:
//   - a `command` block, which is the proper introduction
//   - a worked `example`, a `flags` table row written as a whole command line, or
//     the solution to a `try` it asks the student to run
//   - a scenario's own "How it works" box, for the scenario that carries it
// A bare one-word row in a flags table does not count: it is a fragment of the line
// being broken down, such as the trailing `bash` in `srun --gres=gpu:1 --pty bash`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const readJson = (p) => JSON.parse(readFileSync(new URL(p, root)));
const manifest = readJson('scenarios/tracks.json');

// Scenarios allowed to reach forward, each with the reason. Keep this empty if you
// can: an entry here is a student meeting a command cold.
const ALLOWED = new Map([]);

// Shell keywords and builtins no lesson introduces as a command of its own.
const NOT_A_COMMAND = new Set(['for', 'do', 'done', 'echo', 'then', 'fi', 'if', 'while', 'sh']);

const heads = (line) =>
  String(line)
    .split(/\|\||&&|[|;\n]/)
    .flatMap((seg) => {
      const toks = seg.trim().split(/\s+/).filter(Boolean);
      while (toks.length && /^[A-Z_][A-Z0-9_]*=/.test(toks[0])) toks.shift();
      if (!toks.length) return [];
      const out = [toks[0]];
      toks.forEach((tk, i) => {
        if ((tk === '-exec' || tk === '-execdir' || tk === 'xargs') && toks[i + 1]) out.push(toks[i + 1]);
      });
      return out;
    })
    .filter(Boolean)
    .map((h) => (h.startsWith('./') ? './' : h));

// The command a check insists on. A list means any one of them will do.
function ranSets(holder) {
  const check = holder?.check;
  if (!check || typeof check !== 'object') return [];
  const out = [];
  const grab = (c) => {
    const r = c?.ran;
    const norm = (x) => (String(x).startsWith('./') ? './' : String(x));
    if (Array.isArray(r)) out.push(new Set(r.map(norm)));
    else if (typeof r === 'string') out.push(new Set([norm(r)]));
  };
  grab(check);
  for (const key of ['all', 'any']) for (const sub of check[key] || []) if (sub && typeof sub === 'object') grab(sub);
  return out;
}

const trackFile = (id) => readJson(`tutorials/${id}.json`);
const tutorials = new Map(manifest.tracks.map((t) => [t.id, trackFile(t.id)]));
const scenarioOf = new Map();
for (const t of manifest.tracks) for (const p of t.scenarios) scenarioOf.set(p, readJson(`scenarios/${p}.json`));

// Everything the site treats as a command somewhere, so a file name or a typed
// answer is never mistaken for one.
const VOCAB = new Set(['uniq']);
for (const t of manifest.tracks) for (const c of t.commands || []) VOCAB.add(String(c).split(/\s+/)[0]);
for (const [, tut] of tutorials) {
  for (const l of tut.lessons || []) {
    for (const b of l.blocks || []) {
      if (b.command) VOCAB.add(String(b.command.name).split(/\s+/)[0]);
      for (const s of ranSets(b.try)) for (const x of s) VOCAB.add(x.split(/\s+/)[0]);
    }
  }
}
for (const [, sc] of scenarioOf) {
  for (const d of [sc, ...(sc.tasks || [])]) for (const s of ranSets(d)) for (const x of s) VOCAB.add(x.split(/\s+/)[0]);
}
for (const k of NOT_A_COMMAND) VOCAB.delete(k);
const isCommand = (tok) => tok === './' || VOCAB.has(String(tok).split(/\s+/)[0]);

// --- what a lesson shows -----------------------------------------------------
function lessonTeaches(lesson) {
  const out = new Set();
  const add = (tok) => { if (tok && isCommand(tok)) out.add(String(tok).split(/\s+/)[0]); };
  for (const b of lesson.blocks || []) {
    if (b.command) add(b.command.name);
    if (b.example?.cmd) for (const h of heads(b.example.cmd)) add(h);
    for (const row of b.flags || []) {
      const label = String(row[0] ?? '');
      // A whole command line teaches; a lone fragment does not.
      if (!(label.startsWith('./') || label.includes(' '))) continue;
      add(heads(label)[0]);
    }
    if (b.try) {
      for (const s of b.try.solution || []) if (typeof s === 'string') add(heads(s)[0]);
      for (const set of ranSets(b.try)) if (set.size === 1) add([...set][0]);
    }
  }
  return out;
}

// A scenario's own "How it works" box breaks one command line across parts, so put
// the fragments back together before reading the head off each line.
function inlineTeaches(sc) {
  const out = new Set();
  const lines = [];
  for (const part of sc.lesson?.parts || []) {
    const code = String(part.code || '').trim();
    if (!code) continue;
    const startsNew = !lines.length || (code.includes(' ') && !/^[-"'|><]/.test(code));
    if (startsNew) lines.push(code);
    else lines[lines.length - 1] += ` ${code}`;
  }
  for (const line of lines) {
    const h = heads(line)[0];
    if (h && isCommand(h)) out.add(h.split(/\s+/)[0]);
  }
  return out;
}

// --- what a scenario asks for ------------------------------------------------
function scenarioNeeds(sc) {
  const needs = [];
  for (const d of [sc, ...(sc.tasks || [])]) {
    for (const s of d.solution || []) {
      // { answer: ... } is a value the student types, not a command they run.
      if (typeof s !== 'string') continue;
      for (const h of heads(s)) if (isCommand(h)) needs.push(new Set([h]));
    }
    for (const set of ranSets(d)) {
      const kept = new Set([...set].filter(isCommand));
      if (kept.size) needs.push(kept);
    }
  }
  return needs;
}

// --- the walk ----------------------------------------------------------------
function steps(track) {
  const tut = tutorials.get(track.id) || { lessons: [] };
  const anchorOf = new Map(track.scenarios.map((p) => [p.replace('/', '-'), p]));
  const byAnchor = new Map();
  const loose = [];
  for (const l of tut.lessons || []) {
    const p = anchorOf.get(l.before);
    if (p) { if (!byAnchor.has(p)) byAnchor.set(p, []); byAnchor.get(p).push(l); }
    else loose.push(l);
  }
  const out = loose.map((l) => ({ kind: 'lesson', l }));
  for (const p of track.scenarios) {
    for (const l of byAnchor.get(p) || []) out.push({ kind: 'lesson', l });
    out.push({ kind: 'scenario', p });
  }
  return out;
}

function gaps() {
  const taught = new Set();
  const found = [];
  for (const track of manifest.tracks) {
    for (const step of steps(track)) {
      if (step.kind === 'lesson') {
        for (const c of lessonTeaches(step.l)) taught.add(c);
        continue;
      }
      const sc = scenarioOf.get(step.p);
      const inline = inlineTeaches(sc);
      const here = new Set([...taught, ...inline]);
      const missing = scenarioNeeds(sc)
        .filter((alts) => ![...alts].some((x) => here.has(String(x).split(/\s+/)[0])))
        .map((alts) => [...alts].sort().join(' or '));
      if (missing.length) found.push({ path: step.p, missing: [...new Set(missing)].sort() });
      for (const c of inline) taught.add(c);
    }
  }
  return found;
}

test('no scenario needs a command no earlier lesson has shown', () => {
  const unexpected = gaps().filter((g) => !ALLOWED.has(g.path));
  const report = unexpected
    .map((g) => `  ${g.path} needs ${g.missing.join(', ')}`)
    .join('\n');
  assert.equal(
    unexpected.length,
    0,
    `Scenarios reaching forward past the lessons:\n${report}\n` +
      'Move the track later in tracks.json, teach the command earlier, give the ' +
      'scenario its own "How it works" box, or add it to ALLOWED with a reason.',
  );
});

test('every allowlisted scenario is still a real gap', () => {
  const open = new Set(gaps().map((g) => g.path));
  for (const [path, why] of ALLOWED) {
    assert.ok(manifest.tracks.some((t) => t.scenarios.includes(path)), `${path} is not in any track`);
    assert.ok(open.has(path), `${path} is allowlisted ("${why}") but no longer reaches forward. Drop the entry.`);
  }
});

test('the teaching order is the one we settled on', () => {
  // A reminder, not a rule: find's composites need read, manage and bash first.
  const core = manifest.tracks.filter((t) => !t.group).map((t) => t.id);
  assert.ok(core.indexOf('read') < core.indexOf('find'), 'find needs a file reader from the read track');
  assert.ok(core.indexOf('manage') < core.indexOf('find'), 'find needs cp, mkdir and rm from the manage track');
  assert.ok(core.indexOf('bash') < core.indexOf('find'), 'find/11 runs a script with bash');
});
