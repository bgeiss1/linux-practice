// The RFD4-Proteina stand-in. These lock in the behaviours that the real
// rfd4-generate 0.0.3 has and that are easy to get backwards: metrics off by
// default, out_dir optional, spec paths relative to the spec file, the contig
// grammar, and the positional fields inside sel().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Shell } from '../engine/shell.js';
import { parseYaml, parseContig, parseSel, checkConditions } from '../engine/tools/rfd4spec.js';
import { hydraArgs, metricColumns } from '../engine/tools/rfd4.js';

const SPEC = 'binder:\n  input: il15_cropped.cif\n  contig: "80-130, /0, A17-133"\n';
const text = (r) => r.output.map((s) => s.text).join('');
const err = (r) => r.output.filter((s) => s.cls === 'err').map((s) => s.text).join('');

// A shell standing in a project folder, inside a GPU job, with rfd4 loaded.
function ready({ spec = SPEC, specPath = 'd/binder.yaml' } = {}) {
  const sh = new Shell();
  sh.vfs.mkdir('/home/student/d/inputs', { parents: true });
  sh.vfs.mkdir('/home/student/d/specs', { parents: true });
  sh.vfs.writeFile('/home/student/d/il15_cropped.cif', 'data_x\n_atom_site.group_PDB\nATOM 1 CA GLY A 17 1 1 1\n');
  sh.vfs.writeFile('/home/student/d/inputs/il15_cropped.cif', 'data_x\n_atom_site.group_PDB\nATOM 1 CA GLY A 17 1 1 1\n');
  sh.vfs.writeFile(`/home/student/${specPath}`, spec);
  sh.run('cd d');
  sh.run('module load rfd4');
  sh.run('srun --gres=gpu:1 --mem=48G --pty bash');
  return sh;
}

test('rfd4: inputs is the only mandatory setting, out_dir defaults to ./runs/inference', () => {
  const sh = ready();
  assert.match(err(sh.run('rfd4-generate')), /Missing mandatory value: inputs/);
  sh.run('rfd4-generate inputs=binder.yaml compile_lengths=null');
  assert.ok(sh.vfs.get('/home/student/d/runs/inference/inference_samples/binder_0/binder_0_generated.cif'));
});

test('rfd4: settings are KEY=VALUE, not --flags', () => {
  const sh = ready();
  const r = sh.run('rfd4-generate --inputs binder.yaml');
  assert.match(err(r), /Error parsing override 'binder.yaml'/);
  assert.equal(sh.lastCode, 1);
});

test('rfd4: nothing is scored unless metrics_tags asks for it', () => {
  const sh = ready();
  const plain = text(sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/a compile_lengths=null'));
  assert.match(plain, /No metrics requested/);
  assert.ok(!sh.vfs.get('/home/student/d/runs/a/inference_metrics/per_example_metrics.csv'));

  // A refolding tag with no oracle is an error, not a silent skip.
  assert.match(err(sh.run("rfd4-generate inputs=binder.yaml out_dir=runs/b metrics_tags='[ppi_refolding]' compile_lengths=null")),
    /Missing mandatory value: metrics.refolding_oracles/);

  const scored = text(sh.run("rfd4-generate inputs=binder.yaml out_dir=runs/c metrics_tags='[ppi_refolding]' metrics/refolding_oracles=af2 compile_lengths=null"));
  assert.match(scored, /Refolding 1 design with the af2 oracle/);
  const csv = sh.vfs.get('/home/student/d/runs/c/inference_metrics/per_example_metrics.csv').content;
  assert.equal(csv.split('\n')[0], metricColumns(true).join(','));
  // iPTM is reported 0-100, which is the scale trap against BindCraft2.
  const iptm = Number(csv.split('\n')[1].split(',')[metricColumns(true).indexOf('iptm')]);
  assert.ok(iptm > 1 && iptm <= 100, `iPTM should be on a 0-100 scale, got ${iptm}`);
});

test('rfd4: AlphaFold3 metrics are refused, because only the af2 oracle is installed', () => {
  const sh = ready();
  assert.match(err(sh.run("rfd4-generate inputs=binder.yaml out_dir=runs/d metrics_tags='[sm_binder_refolding]'")), /needs an AlphaFold3 oracle/);
});

test('rfd4: designs are CIF, one folder per example, and the Hydra snapshot stays out of out_dir', () => {
  const sh = ready();
  sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/e num_replicates=2 compile_lengths=null');
  for (const i of [0, 1]) {
    assert.ok(sh.vfs.get(`/home/student/d/runs/e/inference_samples/binder_${i}/binder_${i}_generated.cif`));
    assert.ok(sh.vfs.get(`/home/student/d/runs/e/inference_samples/binder_${i}/binder_${i}_input.cif`));
  }
  assert.ok(!sh.vfs.get('/home/student/d/runs/e/inference_samples/binder_0.pdb'));
  assert.ok(sh.vfs.get('/home/student/d/hydra_outputs/overrides.yaml'));
  assert.ok(!sh.vfs.get('/home/student/d/runs/e/.hydra'));
});

test('rfd4: skip_existing leaves finished designs alone', () => {
  const sh = ready();
  sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/f compile_lengths=null');
  const again = text(sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/f compile_lengths=null'));
  assert.match(again, /already written, skipping/);
  assert.match(again, /Nothing to do/);
  assert.match(text(sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/f skip_existing=false compile_lengths=null')), /Done: 1 design/);
});

test('rfd4: trajectories are off by default, and CA-only unless asked otherwise', () => {
  const sh = ready();
  sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/g compile_lengths=null');
  assert.ok(!sh.vfs.get('/home/student/d/runs/g/inference_samples/binder_0/trajectories'));
  sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/h compile_lengths=null generation.args.save_trajectory_every=2');
  assert.ok(sh.vfs.get('/home/student/d/runs/h/inference_samples/binder_0/trajectories/binder_0_0_bb_ca.xtc'));
  sh.run('rfd4-generate inputs=binder.yaml out_dir=runs/i compile_lengths=null generation.args.save_trajectory_every=2 generation.args.bb_ca_only_trajectories=false');
  assert.ok(sh.vfs.get('/home/student/d/runs/i/inference_samples/binder_0/trajectories/binder_0_0.cif'));
});

test('rfd4: a spec path is read from the spec file folder, not the current folder', () => {
  const sh = ready({ specPath: 'd/specs/binder.yaml' });
  // The structure sits in d/, and the spec in d/specs/, so a bare name fails
  // even though `ls` from d/ shows the file.
  assert.match(err(sh.run('rfd4-generate inputs=specs/binder.yaml out_dir=runs/j compile_lengths=null')), /No such file or directory/);
  sh.saveEdit('/home/student/d/specs/binder.yaml', 'binder:\n  input: ../il15_cropped.cif\n  contig: "80-130, /0, A17-133"\n');
  sh.run('rfd4-generate inputs=specs/binder.yaml out_dir=runs/j compile_lengths=null');
  assert.ok(sh.vfs.get('/home/student/d/runs/j/inference_samples/binder_0/binder_0_generated.cif'));
});

test('rfd4: rfd4-evaluate is a benchmark harness, not a scorer for your own designs', () => {
  const sh = ready();
  assert.match(err(sh.run('rfd4-evaluate')), /Missing mandatory value: out_dir/);
  assert.match(err(sh.run("rfd4-evaluate out_dir=runs/k metrics_tags='[ppi_refolding]'")), /no benchmark task set is installed/);
});

test('rfd4: a GPU is still required', () => {
  const sh = new Shell();
  sh.vfs.writeFile('/home/student/binder.yaml', SPEC);
  sh.vfs.writeFile('/home/student/il15_cropped.cif', 'data_x\n_atom_site.group_PDB\nATOM 1 CA GLY A 17 1 1 1\n');
  sh.run('module load rfd4');
  assert.match(err(sh.run('rfd4-generate inputs=binder.yaml')), /No CUDA GPUs are available/);
});

test('rfd4 contig: tokens, chain breaks and chain IDs', () => {
  const c = parseContig('80-130, /0, A17-133');
  assert.equal(c.error, undefined);
  assert.equal(c.chains.length, 2);
  assert.equal(c.chains[1].id, 'A', 'a run holding a preserved segment keeps its chain ID');
  assert.equal(c.chains[0].id, 'B', 'a run with nothing preserved gets a fresh chain ID');
  assert.equal(c.preserved[0].length, 117);

  const named = parseContig('E1:80-130, /0, A17-133, A52');
  assert.equal(named.expandable[0].name, 'E1');
  assert.equal(named.preserved.length, 2);
  assert.equal(named.preserved[1].from, 52);
  assert.equal(named.preserved[1].to, 52);
});

test('rfd4 contig: the rules that are the opposite of what people assume', () => {
  // A contig of pure lengths is refused: something must be preserved.
  assert.match(parseContig('80-130').error, /no preserved segment/);
  // A length range with no preserved segment is fine only alongside one.
  assert.equal(parseContig('80-130, /0, A17-133').error, undefined);
  assert.match(parseContig('133-17, /0, A17-133').error, /lower number to the higher one/);
  assert.match(parseContig('A133-17').error, /lower number to the higher one/);
  assert.match(parseContig('80-130, /0, Q*').error, /Bad contig segment/);
  assert.match(parseContig('E1:10, E1:20, /0, A1-5').error, /used twice/);
  assert.match(parseContig('MASKED:10, /0, A1-5').error, /reserved/);
});

test('rfd4 sel(): the fields are positional', () => {
  assert.deepEqual(parseSel("sel('A/*/*/N')").atom, 'N');
  const trap = parseSel("sel('B/*/N')");
  assert.match(trap.error, /'N' is not a residue number/);
  assert.match(trap.error, /sel\('B\/\*\/\*\/N'\)/, 'the error should suggest the four-field form');
  assert.deepEqual(parseSel("sel('A/*/[43,62,63]')").resIds, ['43', '62', '63']);
  assert.equal(parseSel("sel('A/*/[17-40]')").error, undefined);
  assert.equal(parseSel('is_ligand and not is_protein_backbone').query, 'is_ligand and not is_protein_backbone');
  assert.match(parseSel('is_hotspot').error, /unknown annotation/);
});

test('rfd4 conditions: known annotations, their values, and C_INTCRD', () => {
  const ok = checkConditions({ C_HOT: { true: [{ select: "sel('A/*/[43]')" }] } });
  assert.equal(ok.error, undefined);
  assert.equal(ok.entries.length, 1);
  assert.match(checkConditions({ C_HOTSPOT: { true: [{ select: "sel('A')" }] } }).error, /Unknown condition annotation/);
  assert.match(checkConditions({ C_INTCRD: { 1: [{ select: "sel('A')" }] } }).error, /Use C_CRDGRP/);
  assert.match(checkConditions({ C_RAS: { HIDDEN: [{ select: "sel('A')" }] } }).error, /BURIED, INTERMEDIATE, EXPOSED/);
  assert.match(checkConditions({ C_CRDGRP: { 0: [{ select: "sel('A')" }] } }).error, /reserved/);
  assert.match(checkConditions({ C_SEQ_PROB_CYS: { 1.4: [{ select: "sel('A')" }] } }).error, /between 0 and 1/);
  assert.equal(checkConditions({ C_SEQ_PROB_CYS: { 0.0: [{ select: "sel('A')" }] } }).error, undefined);
  assert.match(checkConditions({ C_HOT: { true: [{ selected: "sel('A')" }] } }).error, /needs a 'select:' key/);
});

test('rfd4 yaml: block and flow styles, and tabs', () => {
  const block = parseYaml('binder:\n  input: x.cif\n  contig: "80-130, /0, A17-133"\n  conditions:\n    C_HOT:\n      true:\n        - select: "sel(\'A/*/[43]\')"\n');
  assert.equal(block.error, undefined);
  assert.equal(block.doc.binder.input, 'x.cif');
  assert.deepEqual(block.doc.binder.conditions.C_HOT.true, [{ select: "sel('A/*/[43]')" }]);

  const flow = parseYaml('binder:\n  input: x.cif\n  conditions: {C_SEQ: {true: [{select: "sel(\'A\')"}]}}\n');
  assert.equal(flow.error, undefined);
  assert.deepEqual(flow.doc.binder.conditions.C_SEQ.true, [{ select: "sel('A')" }]);

  assert.match(parseYaml('binder:\n\tinput: x.cif\n', 'b.yaml').error, /cannot start any token/);
  assert.match(parseYaml('binder:\n  contig: "80-130\n', 'b.yaml').error, /unexpected end of stream/);
});

test('rfd4 hydra args: dots, slashes, plus and tilde', () => {
  const { opts, deleted, bad } = hydraArgs(['inputs=b.yaml', 'generation.args.nsteps=30', 'metrics/refolding_oracles=af2', '+guidance.scale=2', '~metrics', 'oops']);
  assert.equal(opts.inputs, 'b.yaml');
  assert.equal(opts['generation.args.nsteps'], '30');
  assert.equal(opts['metrics/refolding_oracles'], 'af2');
  assert.equal(opts['guidance.scale'], '2');
  assert.deepEqual(deleted, ['metrics']);
  assert.deepEqual(bad, ['oops']);
});
