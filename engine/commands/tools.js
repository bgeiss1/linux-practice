// The design tools a student can run. Every one of them comes from an Lmod
// module on bgeissgpu-01, so each is on PATH once `module load NAME` has run
// and not before. Each stand-in lives in engine/tools/ and writes small,
// realistic outputs so later steps have something to find. Modules that are
// installed on the real host but not worth simulating for a Linux course get
// notSimulated(), which says so rather than pretending the command is missing.

import { MODULES, REPO_SCRIPTS, envForCommand } from '../cluster.js';
import { joinPath } from '../vfs.js';
import { LIBRARY } from '../library.js';
import { stem, readArgs, needInput, write, hasGpu, noGpu } from '../tools/common.js';
import { boltz } from '../tools/boltz.js';
import { chaiLab } from '../tools/chai.js';
import { MPNN_RUNNERS } from '../tools/mpnn.js';
import { rfd4Generate, rfd4Evaluate } from '../tools/rfd4.js';
import { gmx } from '../tools/gromacs.js';

// Installed on bgeissgpu-01, but outside what this site teaches.
function notSimulated(ctx) {
  ctx.out(`(practice site: \`${ctx.name}\` is installed on bgeissgpu-01 but is not simulated here. The Linux skills are the same; you will run it for real on the server.)\n`, 'dim');
  return 0;
}

// proteinmpnn-helper NAME ... runs one of ProteinMPNN's helper scripts.
function mpnnHelper(ctx) {
  const [which, ...rest] = ctx.args;
  const key = which && !which.startsWith('-') ? (which.endsWith('.py') ? which : `${which}.py`) : null;
  if (!key || !MPNN_RUNNERS[key]) {
    ctx.err(`usage: proteinmpnn-helper {parse_multiple_chains,assign_fixed_chains,make_fixed_positions_dict} [options]\n`);
    ctx.coach('mpnn-helper', 'Name the helper first, then its options: `proteinmpnn-helper parse_multiple_chains --input_path=pdbs/ --output_path=parsed.jsonl`.');
    return 2;
  }
  return MPNN_RUNNERS[key]({ ...ctx, name: key }, rest);
}

const TOOLS = {
  boltz,
  proteinmpnn: (ctx) => MPNN_RUNNERS['protein_mpnn_run.py']({ ...ctx, name: 'proteinmpnn' }, ctx.args),
  'proteinmpnn-helper': mpnnHelper,
  alphafold3: notSimulated,
  bindcraft: notSimulated,
  haddock3: notSimulated,
  'openmm-python': notSimulated,
  'mk_prepare_ligand.py': notSimulated,
  'mk_prepare_receptor.py': notSimulated,
  'chai-lab': chaiLab,
  'rfd4-generate': rfd4Generate,
  'rfd4-evaluate': rfd4Evaluate,
  gmx,
  'relax.linuxgccrelease': rosetta,
  'rosetta_scripts.linuxgccrelease': rosetta,
};

// Rosetta flags are single-dash: relax.linuxgccrelease -s in.pdb
function rosetta(ctx) {
  const i = ctx.args.indexOf('-s');
  const pdb = needInput(ctx, i >= 0 ? ctx.args[i + 1] : null, '-s');
  if (!pdb) return 1;
  write(ctx, joinPath(ctx.sh.cwd, `${stem(pdb)}_0001.pdb`), LIBRARY['pdb:small']());
  write(ctx, joinPath(ctx.sh.cwd, 'score.sc'), `SEQUENCE:\nSCORE: total_score description\nSCORE: -312.48 ${stem(pdb)}_0001\n`);
  ctx.out(`core.init: Rosetta version 3.14\nprotocols.relax.FastRelax: Total score: -312.48\nprotocols.jd2.JobDistributor: ${stem(pdb)}_0001 reported success\n`);
  return 0;
}


// A tool by command name, and whether its module is loaded or its conda
// environment is active.
export function toolFor(name, cluster) {
  if (!TOOLS[name]) return null;
  const mod = MODULES.find((m) => m.provides.includes(name));
  if (mod) return { run: TOOLS[name], available: cluster.modules.includes(mod.name) };
  const env = envForCommand(name);
  if (env) return { run: TOOLS[name], available: cluster.condaEnv === env };
  return null;
}

export function runTool(ctx, name, args) {
  return TOOLS[name]({ ...ctx, name, args });
}

// A repo script (absolute path) run with python: its conda environment must be active.
export function runRepoScript(ctx, path, args) {
  const env = REPO_SCRIPTS[path];
  const { cluster } = ctx.sh;
  if (cluster.condaEnv !== env) {
    ctx.err(`Traceback (most recent call last):\n  File "${path}", line 1, in <module>\n    import torch\nModuleNotFoundError: No module named 'torch'\n`);
    ctx.coach('python-env', `This script needs the \`${env}\` conda environment: \`conda activate ${env}\`.`);
    return 1;
  }
  const name = path.split('/').pop();
  return MPNN_RUNNERS[name]({ ...ctx, name }, args);
}
