// RFD4-Proteina (Institute for Protein Design and NVIDIA, from `module load rfd4`).
//
//   rfd4-generate inputs=binder.yaml [out_dir=./runs/first] [num_replicates=8]
//                 [metrics_tags='[ppi_refolding]' metrics/refolding_oracles=af2]
//
// The command line is Hydra: every setting is KEY=VALUE, `+key=value` adds a
// key that has no default, and `~key` deletes one. The YAML file holds one or
// more named design specs:
//
//   binder:
//     input: 5o45_cropped.cif
//     contig: "50-120, /0, A17-131"
//     conditions: {C_HOT: {true: [{select: "sel('A/*/[56,121]')"}]}}
//
// The contig says: a new chain of 50 to 120 residues, a chain break, then
// target chain A residues 17 to 131 kept from the input structure.
//
// Behaviour here follows the RFD4-Proteina 0.0.3 docs and real runs on a
// Blackwell box: nothing is scored unless `metrics_tags` is set, `out_dir`
// defaults to ./runs/inference, designs are CIF (never PDB) in one folder per
// example, and the Hydra snapshot goes to ./hydra_outputs rather than into
// out_dir. Per-design metric values are stand-ins, but their scales are real:
// iPTM and pLDDT run 0-100 and pAE is in Angstroms, which is the trap when
// comparing against BindCraft2's 0-1 numbers.

import { joinPath, basename, dirname } from '../vfs.js';
import { write, useResources, hasGpu, noGpu, pick } from './common.js';
import { chainsOf } from './mpnn.js';
import { parseYaml, parseContig, parseSel, checkConditions, chainLength } from './rfd4spec.js';

export { parseYaml, parseContig, parseSel, checkConditions };

// Residues present in the practice copies of the target structures.
export const TARGETS = {
  '5o45_cropped': { chain: 'A', from: 17, to: 131, name: 'PD-L1' },
  il7ra_cropped: { chain: 'A', from: 22, to: 215, name: 'IL-7 receptor alpha' },
  her2_d4_cropped: { chain: 'A', from: 488, to: 630, name: 'HER2 domain IV' },
  tnfr1_cropped: { chain: 'A', from: 12, to: 160, name: 'TNFR1' },
  rbd_cropped: { chain: 'A', from: 333, to: 527, name: 'Spike RBD' },
  il15_cropped: { chain: 'A', from: 17, to: 133, name: 'IL-15' },
  ns5_mtase_cropped: { chain: 'A', from: 7, to: 265, name: 'dengue NS5 methyltransferase' },
};

// Settings with a default, as `rfd4-generate --cfg job` prints them.
export const DEFAULTS = {
  inputs: '???',
  out_dir: './runs/inference',
  num_replicates: 1,
  batch_size: 1,
  metrics_tags: '[]',
  seed: 'null',
  skip_existing: 'true',
  prevalidate_inputs: 'false',
  compress_outputs: 'false',
  save_chain_of_interest: 'false',
  hf_ckpt_path: 'nvidia/RFD4-Proteina',
  generation: 'inference_base',
  'generation.args.nsteps': 60,
  'generation.args.guidance_w': 1.0,
  'generation.args.save_trajectory_every': 0,
  'generation.args.bb_ca_only_trajectories': 'true',
  'generation.args.dump_noisy_trajectories': 'false',
  recycle_strategy: 'thinking_medium',
  n_recycle: 0,
  precision: 'bf16-mixed',
  gen_njobs: 1,
  inference_backend: 'native',
};

export const HELP = `rfd4-generate is powered by Hydra.

Usage: rfd4-generate [KEY=VALUE ...]

Common settings (with their defaults):
  inputs=FILE.yaml               design specs to run (required)
  out_dir=DIR                    where to write results (./runs/inference)
  num_replicates=N               designs per spec (1)
  batch_size=N                   designs generated together on the GPU (1)
  metrics_tags='[TAG,...]'       which metrics to compute ([], so nothing is
                                 scored unless you ask)
  metrics/refolding_oracles=af2  the oracle refolding metrics use
  seed=N                         random seed (null, a new one each run)
  skip_existing=true|false       leave designs that are already written (true)
  prevalidate_inputs=true|false  check every spec before loading the model (false)
  generation=NAME                inference_base or inverse_folding
  generation.args.nsteps=N       model evaluations per design (60)
  generation.args.save_trajectory_every=N
                                 save a snapshot every N steps (0, off)
  compile_lengths=null           skip the torch.compile warm-up
  hf_ckpt_path=nvidia/RFD4-Proteina
                                 model bundle to use (the default; cached)

Override anything in the config with KEY=VALUE, add a key with +KEY=VALUE, and
delete one with ~KEY. Use --cfg job to print the full config.
`;

// Hydra overrides: KEY=VALUE, +KEY=VALUE, ~KEY. Keys may hold dots (nested
// settings) and slashes (config groups, like metrics/refolding_oracles).
export function hydraArgs(args) {
  const opts = {};
  const deleted = [];
  const bad = [];
  for (const arg of args) {
    if (arg.startsWith('--')) continue;
    if (arg.startsWith('~')) {
      deleted.push(arg.slice(1).split('=')[0]);
      continue;
    }
    const m = arg.match(/^\+?([\w./-]+)=(.*)$/s);
    if (!m) {
      bad.push(arg);
      continue;
    }
    opts[m[1]] = m[2].replace(/^(['"])(.*)\1$/s, '$2');
  }
  return { opts, deleted, bad };
}

// "[a,b]" or "[]" -> ['a', 'b'] / []
const tagList = (raw) => String(raw ?? '[]').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);

// What residues an input structure has, by chain: { A: [from, to] }.
function residuesIn(ctx, abs) {
  const key = basename(abs).replace(/\.(cif|bcif|pdb)(\.zst|\.gz)?$/, '');
  if (TARGETS[key]) return { [TARGETS[key].chain]: [TARGETS[key].from, TARGETS[key].to] };
  const node = ctx.sh.vfs.get(abs);
  const text = node?.binary ? '' : (node?.content ?? '');
  if (!text) return null;
  if (/_atom_site\./.test(text)) {
    // mmCIF: group_PDB id label_atom_id label_comp_id label_asym_id label_seq_id ...
    const by = {};
    for (const line of text.split('\n')) {
      const f = line.trim().split(/\s+/);
      if (f[0] !== 'ATOM' && f[0] !== 'HETATM') continue;
      const chain = f[4];
      const res = Number(f[5]);
      if (!chain || !Number.isFinite(res)) continue;
      by[chain] = by[chain] ? [Math.min(by[chain][0], res), Math.max(by[chain][1], res)] : [res, res];
    }
    return Object.keys(by).length ? by : null;
  }
  if (!/^ATOM/m.test(text)) return null;
  return Object.fromEntries(Object.entries(chainsOf(text)).map(([c, seq]) => [c, [1, seq.length]]));
}

// The length each design's expandable segments get. Scenarios use this to know
// results ahead of time.
export function designLength(spec, i, { lo, hi }) {
  return Math.round(lo + pick(`${spec}:${i}:${lo}-${hi}`, 0, 1, 3) * (hi - lo));
}

// A small multi-model-free mmCIF body, so `head` and `grep` show something real.
function cifBody(id, chains) {
  const head = `data_${id}\n#\n_entry.id ${id}\n#\nloop_\n_atom_site.group_PDB\n_atom_site.id\n_atom_site.label_atom_id\n_atom_site.label_comp_id\n_atom_site.label_asym_id\n_atom_site.label_seq_id\n_atom_site.Cartn_x\n_atom_site.Cartn_y\n_atom_site.Cartn_z\n`;
  let serial = 0;
  const rows = [];
  for (const [chain, n] of chains) {
    for (let res = 1; res <= Math.min(n, 3); res++) {
      for (const atom of ['N', 'CA', 'C', 'O']) {
        serial++;
        const x = (serial * 1.31).toFixed(3);
        const y = (serial * 0.74).toFixed(3);
        const z = (serial * 0.52).toFixed(3);
        rows.push(`ATOM ${serial} ${atom} GLY ${chain} ${res} ${x} ${y} ${z}`);
      }
    }
  }
  return `${head}${rows.join('\n')}\n#\n`;
}

const BASE_COLUMNS = ['example_id', 'task', 'length', 'pre_oracle_pass'];
const REFOLD_COLUMNS = ['ppi.pass', 'iptm', 'plddt', 'pae_interaction', 'rmsd_refolded'];
const RUN_COLUMNS = ['generation.args.nsteps', 'generation.args.guidance_w', 'ckpt_path', 'ckpt_name', 'seed'];
export const metricColumns = (refolded) => [...BASE_COLUMNS, ...(refolded ? REFOLD_COLUMNS : []), ...RUN_COLUMNS];

// Per-design metrics. iPTM and pLDDT are 0-100 and pAE is in Angstroms, as the
// real tool reports them.
export function metricsFor(exampleId, length, { nsteps, guidanceW, seed, refolded }) {
  const iptm = pick(`${exampleId}:iptm`, 6, 62, 1);
  const plddt = pick(`${exampleId}:plddt`, 58, 93, 1);
  const pae = pick(`${exampleId}:pae`, 4.5, 20, 1);
  const rmsd = pick(`${exampleId}:rmsd`, 1.2, 14, 1);
  return {
    example_id: exampleId,
    task: refolded ? 'ppi' : 'design',
    length,
    // Geometry-only screening passes nearly everything, which is the lesson.
    pre_oracle_pass: '1.0',
    'ppi.pass': refolded && iptm >= 50 && rmsd <= 5 ? 1 : 0,
    iptm: refolded ? iptm : '',
    plddt: refolded ? plddt : '',
    pae_interaction: refolded ? pae : '',
    rmsd_refolded: refolded ? rmsd : '',
    'generation.args.nsteps': nsteps,
    'generation.args.guidance_w': Number(guidanceW).toFixed(1),
    ckpt_path: 'nvidia/RFD4-Proteina',
    ckpt_name: 'rfd4_proteina_0.0.3',
    seed,
  };
}

export function rfd4Generate(ctx) {
  if (ctx.args.includes('--help') || ctx.args.includes('-h')) {
    ctx.out(HELP);
    return 0;
  }
  const { opts, deleted, bad } = hydraArgs(ctx.args);
  if (ctx.args.includes('--cfg')) {
    const all = { ...DEFAULTS, ...opts };
    ctx.out(Object.entries(all).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n');
    return 0;
  }
  if (bad.length) {
    ctx.err(`Error parsing override '${bad[0]}'\nmissing EQUAL at '<EOF>'\nSee https://hydra.cc/docs/1.2/advanced/override_grammar/basic for details\n`);
    ctx.coach('rfd4-args', 'Settings are written KEY=VALUE with no spaces, like `inputs=binder.yaml num_replicates=8`. There are no `--flags` except `--help` and `--cfg`.');
    return 1;
  }
  if (!opts.inputs) {
    ctx.err(`Error executing job with overrides: [${ctx.args.map((a) => `'${a}'`).join(', ')}]\nomegaconf.errors.MissingMandatoryValue: Missing mandatory value: inputs\n    full_key: inputs\n    object_type=GenerateConfig\n`);
    ctx.coach('rfd4-args', 'Add `inputs=...`: rfd4-generate needs the YAML file holding your design specs. `out_dir=` is optional and defaults to ./runs/inference.');
    return 1;
  }

  // The spec file.
  const yamlPath = ctx.sh.resolve(String(opts.inputs));
  const yamlNode = ctx.sh.vfs.get(yamlPath);
  if (!yamlNode || yamlNode.type !== 'file') {
    ctx.err(`FileNotFoundError: [Errno 2] No such file or directory: '${opts.inputs}'\n`);
    ctx.coach('rfd4-input', `There is no ${opts.inputs} in the folder you are in. Check with \`ls\`, or give the path to where the spec file really is.`);
    return 1;
  }
  const parsed = parseYaml(yamlNode.content, String(opts.inputs));
  if (parsed.error) {
    ctx.err(parsed.error + '\n');
    ctx.coach('rfd4-yaml', 'YAML is picky: indent with spaces (never tabs), put a colon and a space after each key, and close every quote.');
    return 1;
  }
  const specs = Object.entries(parsed.doc ?? {})
    .filter(([name]) => name !== 'global_args')
    .map(([name, body]) => ({ name, ...(body ?? {}) }));
  if (!specs.length) {
    ctx.err(`ValueError: No design specs found in ${opts.inputs}\n`);
    ctx.coach('rfd4-yaml', 'A spec file has one top-level name per design, and `input:` and `contig:` indented under it.');
    return 1;
  }

  // Every spec is checked before the model is loaded, like the real tool.
  const plans = [];
  for (const spec of specs) {
    if (!spec.input) {
      ctx.err(`omegaconf.errors.ConfigKeyError: Spec '${spec.name}' has no 'input'\n`);
      ctx.coach('rfd4-yaml', `Each design needs an \`input:\` line naming a structure file (.cif, .cif.gz or .bcif).`);
      return 1;
    }
    // Paths inside a spec resolve against the SPEC FILE's folder, not the
    // folder you ran the command from. This catches people out constantly.
    const specDir = dirname(yamlPath);
    const input = ctx.sh.vfs.resolve(String(spec.input), specDir, ctx.sh.home);
    if (!ctx.sh.vfs.get(input)) {
      ctx.err(`FileNotFoundError: [Errno 2] No such file or directory: '${input.replace(ctx.sh.home, '~')}'\n`);
      const fromCwd = ctx.sh.resolve(String(spec.input));
      ctx.coach('rfd4-input', ctx.sh.vfs.get(fromCwd)
        ? `That file exists where you are standing, but paths in a spec file resolve against the spec file's own folder (${dirname(String(opts.inputs)) === '.' ? 'here' : dirname(String(opts.inputs))}), not the folder you ran the command from. Give a path relative to ${basename(String(opts.inputs))}, or an absolute one.`
        : `The \`input:\` line in ${opts.inputs} names a file that isn't there. Paths resolve against the spec file's own folder, so check with \`ls ${dirname(joinPath(dirname(String(opts.inputs)), String(spec.input))) || '.'}\`.`);
      return 1;
    }
    const has = residuesIn(ctx, input);
    let contig = null;
    if (spec.contig != null) {
      contig = parseContig(spec.contig);
      if (contig.error) {
        ctx.err(contig.error + '\n');
        ctx.coach('rfd4-contig', 'A contig is a comma-separated list: lengths like `80-130` for the chain being designed, `/0` for a chain break, and segments like `A17-133` for residues kept from the input.');
        return 1;
      }
      for (const t of contig.preserved) {
        const range = has?.[t.chain];
        if (has && (!range || t.from < range[0] || t.to > range[1])) {
          ctx.err(`ValueError: Contig segment ${t.token} asks for residues that aren't in ${basename(String(spec.input))}. ${range ? `Chain ${t.chain} has residues ${range[0]}-${range[1]}.` : `It has no chain ${t.chain}.`}\n`);
          ctx.coach('rfd4-contig', 'Preserved segments use the residue numbers of the input structure, so check them in the file before guessing.');
          return 1;
        }
      }
    }
    const conds = checkConditions(spec.conditions, { specName: spec.name });
    if (conds.error) {
      ctx.err(conds.error + '\n');
      ctx.coach('rfd4-sel', "Inside `sel()` the fields are positional: chain/res_name/res_id/atom_name. Residues 43 and 62 of chain A are `sel('A/*/[43,62]')`, and backbone N atoms are `sel('A/*/*/N')`.");
      return 1;
    }
    // Conditions can only select chains the contig keeps.
    if (contig) {
      for (const entry of conds.entries) {
        const chain = entry.sel.chain;
        if (!chain || chain === '*' || entry.sel.query) continue;
        if (!contig.chains.some((c) => c.id === chain)) {
          const named = contig.expandable.find((s) => s.name === chain);
          ctx.err(`ValueError: '${spec.name}': condition ${entry.annotation} selects chain ${chain}, which the contig does not keep. The contig makes chain${contig.chains.length === 1 ? '' : 's'} ${contig.chains.map((c) => c.id).join(', ')}.\n`);
          if (named) {
            ctx.coach('rfd4-sel', `${chain} is the name of an expandable segment, and a segment name lives in the res_name field, not the chain field: write \`sel('*/${chain}')\`.`);
          }
          return 1;
        }
      }
    }
    plans.push({ ...spec, contig, conditions: conds.entries, inputAbs: input, residues: has });
  }

  // Metrics are off unless asked for.
  const tags = tagList(opts.metrics_tags);
  const oracle = opts['metrics/refolding_oracles'];
  const wantsRefolding = tags.some((t) => /refolding/.test(t));
  if (tags.includes('sm_binder_refolding')) {
    ctx.err("ValueError: metric tag 'sm_binder_refolding' needs an AlphaFold3 oracle, which is not installed on this machine.\n");
    ctx.coach('rfd4-metrics', 'Only the AlphaFold2 oracle is installed here, so small-molecule refolding is out. Protein-protein interfaces use `metrics_tags=\'[ppi_refolding]\'`.');
    return 1;
  }
  if (wantsRefolding && !oracle) {
    ctx.err(`omegaconf.errors.MissingMandatoryValue: Missing mandatory value: metrics.refolding_oracles\n    full_key: metrics.refolding_oracles\n`);
    ctx.coach('rfd4-metrics', "Refolding metrics need an oracle: add `metrics/refolding_oracles=af2` beside `metrics_tags='[ppi_refolding]'`.");
    return 1;
  }
  if (oracle && !wantsRefolding) {
    ctx.out(`[rfd4-generate] Warning: metrics/refolding_oracles=${oracle} is set but metrics_tags has no refolding tag, so nothing will be refolded\n`, 'warn');
  }

  if (!hasGpu(ctx)) return noGpu(ctx);
  const replicates = Math.max(1, Number(opts.num_replicates ?? 1));
  const nsteps = Number(opts['generation.args.nsteps'] ?? 60);
  const guidanceW = Number(opts['generation.args.guidance_w'] ?? 1.0);
  const everyN = Number(opts['generation.args.save_trajectory_every'] ?? 0);
  const caOnly = String(opts['generation.args.bb_ca_only_trajectories'] ?? 'true') !== 'false';
  const compress = String(opts.compress_outputs ?? 'false') === 'true';
  const chainOfInterest = String(opts.save_chain_of_interest ?? 'false') === 'true';
  const skipExisting = String(opts.skip_existing ?? 'true') !== 'false';
  const warmup = !deleted.includes('compile_lengths') && String(opts.compile_lengths ?? '') !== 'null';
  const seed = opts.seed !== undefined && opts.seed !== 'null' ? Number(opts.seed) : 1000 + (pick('seed:' + ctx.sh.cluster.step, 0, 8999, 0) | 0);

  const longest = Math.max(...plans.map((p) => (p.contig
    ? Math.max(...p.contig.chains.map((c) => chainLength(c, c.segments.map((s) => s.hi ?? 0))))
      + p.contig.preserved.reduce((n, s) => n + s.length, 0)
    : 200)));
  const perDesign = (0.4 * nsteps) / 60 + (wantsRefolding ? 1.5 : 0);
  const minutes = (warmup ? 4 : 0.3) + plans.length * replicates * perDesign;
  if (!useResources(ctx, { memGB: 10 + longest / 25, minutes })) return 137;

  const outOpt = String(opts.out_dir ?? './runs/inference');
  const out = ctx.sh.resolve(outOpt);
  const shown = outOpt.replace(/\/$/, '');
  ctx.out(`[rfd4-generate] Loading ${opts.hf_ckpt_path ?? 'nvidia/RFD4-Proteina'} (cached)\n`);
  if (String(opts.prevalidate_inputs ?? 'false') === 'true') ctx.out(`[rfd4-generate] Pre-validated ${plans.length} spec${plans.length === 1 ? '' : 's'}: all inputs readable\n`);
  if (warmup) ctx.out('[rfd4-generate] Compiling the model for these lengths (torch.compile warm-up)\n');
  ctx.out(`[rfd4-generate] seed=${seed}, ${plans.length} design spec${plans.length === 1 ? '' : 's'} in ${opts.inputs}: ${plans.map((p) => p.name).join(', ')}\n`);

  const rows = [];
  let count = 0;
  let skipped = 0;
  for (const p of plans) {
    const kept = p.contig ? p.contig.preserved.map((s) => s.token).join(' + ') : 'everything in the input';
    const designed = p.contig ? p.contig.expandable.map((s) => `${s.name ? `${s.name}:` : ''}${s.lo}${s.hi !== s.lo ? `-${s.hi}` : ''}`).join(' + ') || 'none' : 'none';
    ctx.out(`[rfd4-generate] ${p.name}: keeping ${kept} from ${basename(String(p.input))}, designing ${designed}, ${replicates} replicate${replicates === 1 ? '' : 's'}\n`);
    if (p.conditions.length) ctx.out(`[rfd4-generate] ${p.name}: ${p.conditions.length} condition${p.conditions.length === 1 ? '' : 's'} (${[...new Set(p.conditions.map((c) => c.annotation))].join(', ')})\n`);
    for (let i = 0; i < replicates; i++) {
      const id = `${p.name}_${i}`;
      const dir = joinPath(out, 'inference_samples', id);
      const ext = compress ? '.cif.zst' : '.cif';
      const file = joinPath(dir, `${id}_generated${ext}`);
      if (skipExisting && ctx.sh.vfs.get(file)) {
        ctx.out(`[rfd4-generate] ${id}: already written, skipping (skip_existing=true)\n`, 'dim');
        skipped++;
        continue;
      }
      const designedChains = p.contig
        ? p.contig.chains.map((c) => [c.id, chainLength(c, c.segments.map((s, k) => (s.kind === 'expandable' ? designLength(id, k, s) : 0)))])
        : [['A', 100]];
      const length = designedChains.reduce((n, [, l]) => n + l, 0);
      write(ctx, file, cifBody(id, designedChains), compress ? { binary: 'zstd-compressed mmCIF' } : {});
      write(ctx, joinPath(dir, `${id}_input${ext}`), cifBody(`${id}_input`, Object.entries(p.residues ?? { A: [1, 100] }).map(([c, [f, t]]) => [c, t - f + 1])), compress ? { binary: 'zstd-compressed mmCIF' } : {});
      if (chainOfInterest) write(ctx, joinPath(dir, `${id}_chain${ext}`), cifBody(`${id}_chain`, [designedChains[0]]));
      if (everyN > 0) {
        const frames = Math.max(1, Math.floor(nsteps / everyN));
        const trajName = caOnly ? `${id}_0_bb_ca.xtc` : `${id}_0.cif`;
        write(ctx, joinPath(dir, 'trajectories', trajName), caOnly ? '' : cifBody(`${id}_traj`, designedChains), caOnly ? { binary: 'XTC trajectory (CA atoms only)' } : {});
        if (String(opts['generation.args.dump_noisy_trajectories'] ?? 'false') === 'true') {
          write(ctx, joinPath(dir, 'trajectories', caOnly ? `${id}_0_noisy_bb_ca.xtc` : `${id}_0_noisy.cif`), caOnly ? '' : cifBody(`${id}_noisy`, designedChains), caOnly ? { binary: 'XTC trajectory (CA atoms only)' } : {});
        }
        ctx.out(`[rfd4-generate] ${id}: ${frames} trajectory frame${frames === 1 ? '' : 's'} -> ${shown}/inference_samples/${id}/trajectories/${trajName}\n`);
      }
      const chainNote = designedChains.map(([c, l]) => `${c}:${l}`).join(' ');
      ctx.out(`[rfd4-generate] wrote ${shown}/inference_samples/${id}/${id}_generated${ext} (chains ${chainNote})\n`);
      rows.push(metricsFor(id, length, { nsteps, guidanceW, seed, refolded: wantsRefolding }));
      count++;
    }
  }

  if (tags.length) {
    if (wantsRefolding) ctx.out(`[rfd4-generate] Refolding ${rows.length} design${rows.length === 1 ? '' : 's'} with the ${oracle} oracle (apptainer)\n`);
    const columns = metricColumns(wantsRefolding);
    const header = columns.join(',');
    const body = rows.map((r) => columns.map((c) => r[c]).join(',')).join('\n');
    write(ctx, joinPath(out, 'inference_metrics', 'per_example_metrics.csv'), `${header}\n${body}\n`);
    ctx.out(`[rfd4-generate] metrics for tags [${tags.join(',')}] -> ${shown}/inference_metrics/per_example_metrics.csv\n`);
    if (wantsRefolding) {
      const passes = rows.filter((r) => r['ppi.pass'] === 1).length;
      ctx.out(`[rfd4-generate] ppi.pass: ${passes}/${rows.length}  (iPTM and pLDDT are reported 0-100, pAE in Angstroms)\n`);
    }
  } else if (count) {
    ctx.out("[rfd4-generate] No metrics requested, so nothing was scored (metrics_tags=[])\n", 'dim');
  }
  // The Hydra snapshot goes beside where you ran the command, not into out_dir.
  write(ctx, ctx.sh.resolve('hydra_outputs/overrides.yaml'), ctx.args.map((a) => `- ${a}`).join('\n') + '\n');
  if (!count && skipped) {
    ctx.out(`[rfd4-generate] Nothing to do: all ${skipped} design${skipped === 1 ? '' : 's'} were already written\n`);
    ctx.coach('rfd4-skip', 'Designs that already exist are left alone. Write to a new `out_dir=`, or pass `skip_existing=false`, to generate them again.');
    return 0;
  }
  ctx.out(`[rfd4-generate] Done: ${count} design${count === 1 ? '' : 's'} in ${shown}/inference_samples/\n`);
  return 0;
}

// The real rfd4-evaluate is a Hydra benchmark harness: it runs a benchmark task
// set end to end. It is not a "score this folder of designs" tool, which is
// what everyone expects it to be.
export function rfd4Evaluate(ctx) {
  if (ctx.args.includes('--help') || ctx.args.includes('-h')) {
    ctx.out(`rfd4-evaluate is powered by Hydra.\n\nUsage: rfd4-evaluate out_dir=DIR metrics_tags='[TAG,...]' [benchmark=NAME]\n\nIt runs one of the packaged benchmarks and scores it. To score designs you\nmade yourself, ask for metrics on the rfd4-generate run that makes them.\n`);
    return 0;
  }
  const { opts } = hydraArgs(ctx.args);
  for (const key of ['out_dir', 'metrics_tags']) {
    if (!opts[key]) {
      ctx.err(`Error executing job with overrides: [${ctx.args.map((a) => `'${a}'`).join(', ')}]\nomegaconf.errors.MissingMandatoryValue: Missing mandatory value: ${key}\n    full_key: ${key}\n`);
      ctx.coach('rfd4-evaluate', 'rfd4-evaluate runs a packaged benchmark and needs both `out_dir=` and `metrics_tags=`. To score your own designs instead, add `metrics_tags` to the `rfd4-generate` command that makes them.');
      return 1;
    }
  }
  ctx.err('ValueError: no benchmark task set is installed on this machine.\n');
  ctx.coach('rfd4-evaluate', "The benchmarks were skipped when rfd4 was installed here. Score your own designs with `metrics_tags='[ppi_refolding]' metrics/refolding_oracles=af2` on the rfd4-generate run that makes them.");
  return 1;
}
