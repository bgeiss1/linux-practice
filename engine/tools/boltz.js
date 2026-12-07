// boltz (Boltz-2 2.2.0, from `module load boltz-2`).
//   boltz predict DATA --out_dir out --use_msa_server --diffusion_samples 3
// DATA is a FASTA file whose headers are CHAIN|ENTITY (">A|protein"), or a
// folder of them. Output lands in <out_dir>/boltz_results_<name>/.
//
// The flags, the output tree and the confidence keys here were copied from a
// real run on bgeissgpu-01 (Module_testing/boltz_test), so what students see in
// practice is what they will see on the server.

import { joinPath } from '../vfs.js';
import { proteinPdb } from '../library.js';
import { stem, pick, readArgs, needInput, readText, write, useResources, hasGpu, parseFasta } from './common.js';

const FLAGS = ['use_msa_server', 'override', 'write_full_pae', 'write_full_pde', 'help'];

export const HELP = `Usage: boltz predict [OPTIONS] DATA

  Run predictions with Boltz.

Options:
  --out_dir PATH                  The path where to save the predictions.
  --cache PATH                    The directory where to download the data and
                                  model. Default is ~/.boltz, or $BOLTZ_CACHE
                                  if set.
  --devices INTEGER               The number of devices to use for prediction.
                                  Default is 1.
  --accelerator [gpu|cpu|tpu]     The accelerator to use for prediction.
                                  Default is gpu.
  --recycling_steps INTEGER       The number of recycling steps to use for
                                  prediction. Default is 3.
  --sampling_steps INTEGER        The number of sampling steps to use for
                                  prediction. Default is 200.
  --diffusion_samples INTEGER     The number of diffusion samples to use for
                                  prediction. Default is 1.
  --output_format [pdb|mmcif]     The output format to use for the
                                  predictions. Default is mmcif.
  --override                      Whether to override existing found
                                  predictions. Default is False.
  --seed INTEGER                  Seed to use for random number generator.
                                  Default is None (no seeding).
  --use_msa_server                Whether to use the MMSeqs2 server for MSA
                                  generation. Default is False.
  --model [boltz1|boltz2]         The model to use for prediction. Default is
                                  boltz2.
  --help                          Show this message and exit.
`;

// Chains from a Boltz FASTA: headers look like "A|protein" or "E|protein|empty".
export function chainsFrom(text) {
  return parseFasta(text)
    .map((r) => {
      const [id, entity = 'protein'] = r.header.split('|');
      return { id: (id || 'A').trim(), entity: entity.trim(), seq: r.seq };
    })
    .filter((c) => c.seq);
}

// The confidence numbers Boltz reports for one diffusion sample. Scenarios use
// this to know ahead of time which sample ranks first.
export function scoreSample(name, chains, sample) {
  const multi = chains.length > 1;
  const base = pick(`${name}:${sample}`, 0.62, 0.89, 4);
  const plddt = Number(Math.min(0.95, base + pick(`${name}:p${sample}`, 0.02, 0.12, 4)).toFixed(4));
  const ptm = Number(pick(`${name}:ptm${sample}`, 0.55, 0.88, 4).toFixed(4));
  const iptm = multi ? Number(pick(`${name}:iptm${sample}`, 0.42, 0.86, 4).toFixed(4)) : 0;
  const score = Number((0.8 * (multi ? iptm : ptm) + 0.2 * plddt).toFixed(4));
  return {
    confidence_score: score,
    ptm,
    iptm,
    ligand_iptm: 0,
    protein_iptm: iptm,
    complex_plddt: plddt,
    complex_iplddt: Number((plddt - 0.009).toFixed(4)),
    complex_pde: Number(pick(`${name}:pde${sample}`, 1.4, 3.6, 4).toFixed(4)),
    complex_ipde: Number(pick(`${name}:ipde${sample}`, 4.2, 11.8, 4).toFixed(4)),
  };
}

export function boltz(ctx) {
  const [sub, ...rest0] = ctx.args;
  if (!sub || sub === '--help') {
    ctx.out('Usage: boltz [OPTIONS] COMMAND [ARGS]...\n\n  Boltz.\n\nOptions:\n  --help  Show this message and exit.\n\nCommands:\n  predict  Run predictions with Boltz.\n');
    return sub ? 0 : 2;
  }
  if (sub !== 'predict') {
    ctx.err(`Usage: boltz [OPTIONS] COMMAND [ARGS]...\nTry 'boltz --help' for help.\n\nError: No such command '${sub}'.\n`);
    return 2;
  }
  const { opts, rest } = readArgs(rest0, { flags: FLAGS });
  if (opts.help) {
    ctx.out(HELP);
    return 0;
  }
  if (!rest.length) {
    ctx.err("Usage: boltz predict [OPTIONS] DATA\nTry 'boltz predict --help' for help.\n\nError: Missing argument 'DATA'.\n");
    ctx.coach('boltz-args', 'Give `boltz predict` the input file: `boltz predict target.fasta --out_dir out --use_msa_server`.');
    return 2;
  }
  const input = needInput(ctx, rest[0], 'DATA');
  if (!input) return 1;

  const accelerator = opts.accelerator ?? 'gpu';
  if (accelerator === 'gpu' && !hasGpu(ctx)) {
    ctx.err('GPU available: False (cuda), used: False\n');
    ctx.out('(practice site: Boltz-2 on a CPU would take hours, so the run stops here. Submit it with sbatch and ask for a GPU.)\n', 'dim');
    ctx.coach('tool-gpu', 'Boltz-2 needs a GPU. Put it in a job script with `#SBATCH --gres=gpu:1` and submit it with `sbatch`.');
    return 1;
  }

  const name = stem(rest[0]);
  const chains = chainsFrom(readText(ctx, input));
  if (!chains.length) {
    ctx.err(`ValueError: No valid records found in ${rest[0]}.\n`);
    ctx.coach('boltz-fasta', 'Each Boltz record header is the chain and the entity, like `>A|protein`, with the sequence on the next line.');
    return 1;
  }
  if (!opts.use_msa_server) {
    ctx.err(`ValueError: Missing MSA for chain ${chains[0].id}. Either provide an MSA in the input, or pass --use_msa_server to generate one.\n`);
    ctx.coach('boltz-msa', 'Boltz needs an alignment. Add `--use_msa_server` and it asks the ColabFold MMseqs2 server for one.');
    return 1;
  }

  const samples = Number(opts.diffusion_samples ?? 1);
  const recycles = Number(opts.recycling_steps ?? 3);
  const format = opts.output_format ?? 'mmcif';
  const ext = format === 'pdb' ? 'pdb' : 'cif';
  const residues = chains.reduce((n, c) => n + c.seq.length, 0);
  const memGB = 8 + residues / 60;
  const minutes = 1.5 + samples * (0.6 + (residues / 100) ** 2 * 0.25) * ((recycles + 1) / 4);
  if (!useResources(ctx, { memGB, minutes })) return 137;

  const root = joinPath(ctx.sh.resolve(opts.out_dir ?? '.'), `boltz_results_${name}`);
  const preds = joinPath(root, 'predictions', name);
  if (ctx.sh.vfs.get(joinPath(preds, `confidence_${name}_model_0.json`)) && !opts.override) {
    ctx.out(`Found existing predictions for ${name}, skipping.\n`);
    ctx.coach('boltz-override', 'Boltz leaves finished predictions alone. Pass `--override` to run them again.');
    return 0;
  }

  ctx.out(`Checking input data.\nRunning structure prediction for 1 input.\n`);
  ctx.out('GPU available: True (cuda), used: True\n');
  ctx.out(`You are using a CUDA device ('NVIDIA RTX PRO 6000 Blackwell Server Edition') that has Tensor Cores.\n`);
  ctx.out('Generating MSA with the ColabFold MMseqs2 server (api.colabfold.com)\n');
  write(ctx, joinPath(root, 'msa', `${name}_0.csv`), `key,sequence\n0,${chains[0].seq}\n`);
  write(ctx, joinPath(root, 'processed', 'manifest.json'), JSON.stringify({ records: [{ id: name, chains: chains.length }] }) + '\n');

  const pdb = proteinPdb({ title: `BOLTZ-2 PREDICTION ${name.toUpperCase()}`, chains: chains.map((c) => ({ id: c.id, seq: c.seq })) });
  const scored = [];
  for (let i = 0; i < samples; i++) {
    const conf = scoreSample(name, chains, i);
    scored.push({ i, ...conf });
    write(ctx, joinPath(preds, `${name}_model_${i}.${ext}`), pdb);
    write(ctx, joinPath(preds, `confidence_${name}_model_${i}.json`), JSON.stringify(conf, null, 4) + '\n');
    write(ctx, joinPath(preds, `plddt_${name}_model_${i}.npz`), null, { binary: 'npz', size: 12400 + residues * 8 });
    if (opts.write_full_pae !== false) write(ctx, joinPath(preds, `pae_${name}_model_${i}.npz`), null, { binary: 'npz', size: 9800 + residues * residues });
    if (opts.write_full_pde) write(ctx, joinPath(preds, `pde_${name}_model_${i}.npz`), null, { binary: 'npz', size: 9800 + residues * residues });
  }
  ctx.out(`Predicting DataLoader 0: 100%|##########| 1/1 [00:${String(Math.round(minutes * 6)).padStart(2, '0')}<00:00]\n`);
  ctx.out('Number of failed examples: 0\n');
  const best = [...scored].sort((a, b) => b.confidence_score - a.confidence_score)[0];
  ctx.out(`Wrote ${samples} sample${samples === 1 ? '' : 's'} to ${opts.out_dir ?? '.'}/boltz_results_${name}/predictions/${name}\n`);
  ctx.out(`Best sample: model_${best.i}, confidence_score ${best.confidence_score}\n`);
  return 0;
}
