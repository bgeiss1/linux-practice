import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cloneCopy, diffCopies, addScenario, removeScenario, moveScenario, blankScenario,
  makeBundle, mergeImport, makeZip,
  blankLesson, moveLesson, tutorialChanges,
} from '../js/admin-core.js';
import { ladder } from '../engine/tutorial.js';

const root = new URL('../scenarios/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('tracks.json', root)));
const files = {};
for (const t of manifest.tracks) for (const p of t.scenarios) files[p] = JSON.parse(readFileSync(new URL(`${p}.json`, root)));
const tutorials = {};
for (const t of manifest.tracks) tutorials[t.id] = JSON.parse(readFileSync(new URL(`../tutorials/${t.id}.json`, import.meta.url)));
const live = { manifest, files, tutorials };
const defsOf = (copy, id) => copy.manifest.tracks.find((t) => t.id === id).scenarios.map((p) => copy.files[p]);

test('edits, additions, removals and reordering show up as changes', () => {
  const work = cloneCopy(live);
  assert.equal(diffCopies(live, work).count, 0);
  const first = manifest.tracks[1].scenarios[0];
  work.files[first].title = 'Changed';
  const added = addScenario(work, blankScenario('navigate', 'navigate-new'));
  removeScenario(work, manifest.tracks[2].scenarios[0]);
  const d = diffCopies(live, work);
  assert.deepEqual(d.changed.includes(first), true);
  assert.deepEqual(d.added, [added]);
  assert.equal(d.removed.length, 1);
  assert.ok(d.manifestChanged);
  // Removing renumbers the rest of the find track.
  assert.equal(work.files[work.manifest.tracks[2].scenarios[0]].order, 1);
  moveScenario(work, added, -1);
  const nav = work.manifest.tracks[1].scenarios;
  assert.equal(nav.at(-2), added);
  assert.equal(work.files[added].order, nav.length - 1);
});

test('bundles round-trip and single scenarios import by id', () => {
  const work = cloneCopy(live);
  const bundle = makeBundle(work, 'read');
  bundle.scenarios[bundle.tracks[0].scenarios[0]].title = 'From a TA';
  const r = mergeImport(work, JSON.parse(JSON.stringify(bundle)));
  assert.deepEqual(r.errors, []);
  assert.equal(r.changed.length, 1);
  const single = { ...files[manifest.tracks[3].scenarios[2]], hints: ['new hint'] };
  const r2 = mergeImport(work, single);
  assert.equal(r2.changed.length, 1);
  const fresh = { ...blankScenario('bash', 'bash-99-fresh'), title: 'Fresh one' };
  const r3 = mergeImport(work, fresh);
  assert.equal(r3.added.length, 1);
  assert.ok(r3.next.manifest.tracks.find((t) => t.id === 'bash').scenarios.includes(r3.added[0]));
  assert.match(mergeImport(work, { hello: 1 }).errors[0], /not a scenario/);
});

test('lesson edits show up as changes and can be moved around the track', () => {
  const work = cloneCopy(live);
  const tut = work.tutorials.navigate;
  tut.lessons[0].title = 'Changed';
  assert.deepEqual(diffCopies(live, work).tutorials, ['navigate']);
  assert.equal(diffCopies(live, work).count, 1);
  // Emptying a track's lessons counts as removing its tutorial.
  work.tutorials.read.lessons = [];
  assert.deepEqual(tutorialChanges(live, work).sort(), ['navigate', 'read']);

  const defs = defsOf(work, 'navigate');
  const order = () => ladder(defs, tut).map((x) => (x.kind === 'lesson' ? `L:${x.lesson.id}` : `S:${x.def.id}`));
  tut.lessons.push(blankLesson('extra'));
  assert.equal(order().at(-1), 'L:extra');
  // Up past the last scenario: now it comes before that scenario.
  assert.ok(moveLesson(defs, tut, tut.lessons.length - 1, -1));
  assert.deepEqual(order().slice(-2), ['L:extra', `S:${defs.at(-1).id}`]);
  assert.equal(tut.lessons.find((l) => l.id === 'extra').before, defs.at(-1).id);
  // And back down to the end of the track.
  moveLesson(defs, tut, tut.lessons.findIndex((l) => l.id === 'extra'), 1);
  assert.equal(order().at(-1), 'L:extra');
  assert.equal(tut.lessons.find((l) => l.id === 'extra').before, undefined);
  // The first step can't move up.
  const firstLesson = ladder(defs, tut)[0];
  if (firstLesson.kind === 'lesson') assert.equal(moveLesson(defs, tut, tut.lessons.indexOf(firstLesson.lesson), -1), false);
});

test('tutorials travel in bundles and import on their own', () => {
  const work = cloneCopy(live);
  const bundle = JSON.parse(JSON.stringify(makeBundle(work, 'bash')));
  assert.ok(bundle.tutorials.bash);
  bundle.tutorials.bash.lessons[0].title = 'From a TA';
  assert.deepEqual(mergeImport(work, bundle).changed, ['tutorials/bash']);
  const single = { ...structuredClone(live.tutorials.find), lessons: live.tutorials.find.lessons.slice(1) };
  const r = mergeImport(work, single);
  assert.deepEqual(r.changed, ['tutorials/find']);
  assert.equal(r.next.tutorials.find.lessons.length, live.tutorials.find.lessons.length - 1);
  assert.match(mergeImport(work, { track: 'nope', lessons: [] }).errors[0], /Unknown track/);
});

test('zip files have the right structure', () => {
  const zip = makeZip([{ path: 'scenarios/a.json', text: '{}\n' }, { path: 'scenarios/b.json', text: '[]\n' }]);
  const view = new DataView(zip.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 12, true), 2);
});
