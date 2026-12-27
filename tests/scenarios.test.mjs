// Every scenario must be well formed and solvable by its reference solution
// for many random draws. GitHub Actions runs this before the site updates.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validate } from '../engine/validate.js';

const root = new URL('../scenarios/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('tracks.json', root)));
const seen = new Set();

for (const track of manifest.tracks) {
  for (const path of track.scenarios) {
    test(`${path}`, () => {
      const def = JSON.parse(readFileSync(new URL(`${path}.json`, root)));
      assert.equal(def.track, track.id, 'scenario "track" must match the track it is listed under');
      assert.ok(!seen.has(def.id), `duplicate scenario id ${def.id}`);
      seen.add(def.id);
      const { errors } = validate(def, { seeds: 25 });
      assert.deepEqual(errors, []);
    });
  }
}

test('track ids are unique', () => {
  const ids = manifest.tracks.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('tracks.json names the term', () => {
  assert.ok(manifest.term, 'tracks.json names the term');
});

test('answers go in the answer box, not the terminal', async () => {
  const { Session } = await import('../engine/scenario.js');
  const def = JSON.parse(readFileSync(new URL('find/02-wildcard.json', root)));
  const s = new Session(def, { seed: 7 });
  assert.match(s.run('answer 3').output.map((o) => o.text).join(''), /command not found/);
  for (const step of s.def.solution) if (typeof step === 'string') s.run(step);
  assert.ok(s.wantsAnswer);
  assert.equal(s.submitAnswer('999').correct, false);
  assert.equal(s.submitAnswer(s.def.solution.at(-1).answer).correct, true);
  assert.ok(s.complete);
});

// Every tutorial lesson must be well formed, and every Try it solvable.
for (const track of manifest.tracks) {
  const file = new URL(`../tutorials/${track.id}.json`, import.meta.url);
  test(`tutorial ${track.id}`, async () => {
    const { validateTutorial } = await import('../engine/tutorial.js');
    const tut = JSON.parse(readFileSync(file));
    assert.equal(tut.track, track.id);
    const ids = track.scenarios.map((p) => JSON.parse(readFileSync(new URL(`${p}.json`, root))).id);
    assert.deepEqual(validateTutorial(tut, ids, { seeds: 5 }), []);
  });
}

test('tracks open and close by date', async () => {
  const { trackOpen } = await import('../engine/tutorial.js');
  const day = new Date(2026, 10, 3);
  assert.equal(trackOpen({}, day), true);
  assert.equal(trackOpen({ available: false }, day), false);
  assert.equal(trackOpen({ available: false, opens: '2026-11-03' }, day), true);
  assert.equal(trackOpen({ available: false, opens: '2026-11-04' }, day), false);
});

test('the tools shown in Fold Lab are open there and stay off this site', async () => {
  globalThis.location = { search: '', origin: 'http://x', hash: '' };
  const here = await import('../js/host.js');
  globalThis.location = { search: '?in=fold-lab', origin: 'http://x', hash: '' };
  const there = await import('../js/host.js?in-fold-lab');
  delete globalThis.location;
  const moved = manifest.tracks.filter((t) => t.site === 'fold-lab');
  assert.deepEqual(moved.map((t) => t.id), ['boltz', 'chai', 'mpnn']);
  for (const t of manifest.tracks) {
    assert.equal(here.belongsHere(t), !moved.includes(t), `${t.id} on Linux Practice`);
    assert.equal(there.belongsHere(t), moved.includes(t), `${t.id} in Fold Lab`);
  }
});

test('every rule in the Fold Lab stylesheet applies only inside Fold Lab', () => {
  const css = readFileSync(new URL('../css/in-fold-lab.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith('@')).flatMap((s) => s.split(','));
  assert.ok(selectors.length > 40);
  for (const s of selectors) assert.match(s.trim(), /^\.in-fold-lab /, s);
});
