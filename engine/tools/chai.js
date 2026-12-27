// chai-lab (Chai-1 0.6.1, from `module load chai-1`).
// chai-lab fold [OPTIONS] FASTA_FILE OUTPUT_DIR. Every FASTA header names an
// entity type and a name, like >protein|name=binder or >ligand|name=ATP, and a
// ligand's "sequence" is its SMILES string.

import { joinPath } from '../vfs.js';
import { missingTip } from '../commands/util.js';
import { readArgs, write, useResources, hasGpu, noGpu, hash, pick } from './common.js';

const FLAGS = ['help', 'use-msa-server', 'no-use-msa-server', 'use-templates-server', 'no-use-templates-server', 'use-esm-embeddings', 'no-use-esm-embeddings', 'low-memory', 'no-low-memory'];
const TYPES = ['protein', 'ligand', 'dna', 'rna', 'glycan'];

// Both screens are copied from the installed program (0.6.1, in an 80 column window).
export const MAIN_HELP = `
 Usage: chai-lab [OPTIONS] COMMAND [ARGS]...

╭─ Options ────────────────────────────────────────────────────────────────────╮
│ --install-completion        <bool>  Install completion for the current       │
│                                     shell.                                   │
│ --show-completion           <bool>  Show completion for the current shell,   │
│                                     to copy it or customize the              │
│                                     installation.                            │
│ --help                      <bool>  Show this message and exit.              │
╰──────────────────────────────────────────────────────────────────────────────╯
╭─ Commands ───────────────────────────────────────────────────────────────────╮
│ fold        Run Chai-1 to fold a complex.                                    │
│ a3m-to-pqt  Convert all a3m files in a directory for a *single sequence*     │
│             into a aligned parquet file                                      │
│ citation    Print citation information                                       │
╰──────────────────────────────────────────────────────────────────────────────╯

`;

export const FOLD_HELP = `
 Usage: chai-lab fold [OPTIONS] {fasta_file} {output_dir}

 Run Chai-1 to fold a complex.

╭─ Arguments ──────────────────────────────────────────────────────────────────╮
│ *    fasta_file      <path>  [required]                                      │
│ *    output_dir      <path>  [required]                                      │
╰──────────────────────────────────────────────────────────────────────────────╯
╭─ Options ────────────────────────────────────────────────────────────────────╮
│ --use-esm-embeddings    --no-use-esm-embedd…    <bool>  [default:            │
│                                                         use-esm-embeddings]  │
│ --use-msa-server        --no-use-msa-server     <bool>  [default:            │
│                                                         no-use-msa-server]   │
│ --msa-server-url                                <str>   [default:            │
│                                                         https://api.colabfo… │
│ --msa-directory                                 <path>                       │
│ --constraint-path                               <path>                       │
│ --use-templates-ser…    --no-use-templates-…    <bool>  [default:            │
│                                                         no-use-templates-se… │
│ --template-hits-path                            <path>                       │
│ --recycle-msa-subsa…                            <int>   [default: 0]         │
│ --num-trunk-recycles                            <int>   [default: 3]         │
│ --num-diffn-timeste…                            <int>   [default: 200]       │
│ --num-diffn-samples                             <int>   [default: 5]         │
│ --num-trunk-samples                             <int>   [default: 1]         │
│ --seed                                          <int>                        │
│ --device                                        <str>                        │
│ --low-memory            --no-low-memory         <bool>  [default:            │
│                                                         low-memory]          │
│ --help                                          <bool>  Show this message    │
│                                                         and exit.            │
╰──────────────────────────────────────────────────────────────────────────────╯

`;

function usageError(ctx, message) {
  ctx.err(`Usage: chai-lab fold [OPTIONS] {fasta_file} {output_dir}\nTry 'chai-lab fold --help' for help.\n╭─ Error ${'─'.repeat(70)}╮\n│ ${message.padEnd(77)}│\n╰${'─'.repeat(78)}╯\n`);
  return 2;
}

const SITE = '/opt/apps/envs/chai-1/lib/python3.12/site-packages/chai_lab';
const traceback = (file, line, fn, error) => `Traceback (most recent call last):\n  File "${SITE}/${file}", line ${line}, in ${fn}\n${error}\n`;

// Chai-1 names each alignment after the SHA-256 of the sequence. This makes a steady name of
// the same shape, without the real hash.
const seqHash = (seq) => Array.from({ length: 8 }, (_, i) => hash(`${i}${seq}`).toString(16).padStart(8, '0')).join('');

// Chai-1 FASTA: [{ type, name, seq }], or a string saying what's wrong.
export function parseChaiFasta(text) {
  const entities = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('>')) {
      const header = line.slice(1);
      // The same tests, in the same order, as read_inputs() in the real program.
      const [type, ...rest] = header.split('|');
      if (!TYPES.includes(type.toLowerCase().trim())) return `ValueError: ${type} is not a valid entity type`;
      if (!rest.length) return `ValueError: label is not provided in desc='${header}'`;
      if (rest.length > 1) return `ValueError: Unsupported inputs: desc='${header}'`;
      const label = rest[0].trim();
      const [field, value] = label.split('=');
      if (value !== undefined && field !== 'name') return 'AssertionError';
      const name = value ?? label;
      entities.push({ type: type.toLowerCase().trim(), name, seq: '' });
    } else if (entities.length) {
      entities.at(-1).seq += line;
    } else {
      return 'AssertionError: No inputs found in fasta file';
    }
  }
  if (!entities.length) return 'AssertionError: No inputs found in fasta file';
  for (const e of entities) {
    if (e.type === 'protein' && !/^[ACDEFGHIKLMNPQRSTVWYX]+$/.test(e.seq)) return `ValueError: Protein '${e.name}' has letters that aren't amino acids: ${e.seq.slice(0, 30)}`;
  }
  const twice = entities.find((e, i) => entities.findIndex((o) => o.name === e.name) < i);
  if (twice) return `UnsupportedInputError: name='${twice.name}' used more than once in inputs. Each entity must have a unique name`;
  return entities;
}

const PAPER = 'https://www.biorxiv.org/content/early/2024/10/11/2024.10.10.615955';
const CITATION = `@article{Chai-1-Technical-Report,
	title        = {Chai-1: Decoding the molecular interactions of life},
	author       = {{Chai Discovery}},
	year         = 2024,
	journal      = {bioRxiv},
	publisher    = {Cold Spring Harbor Laboratory},
	doi          = {10.1101/2024.10.10.615955},
	url          = {${PAPER}},
	elocation-id = {2024.10.10.615955},
	eprint       = {${PAPER}.full.pdf}
}
`;

const tokensOf = (entities) => entities.reduce((n, e) => n + (e.type === 'ligand' ? (e.seq.match(/[A-Z]/gi) ?? []).length : e.seq.length), 0);

export function chaiLab(ctx) {
  const [sub, ...args] = ctx.args;
  if (!sub || sub === '--help') {
    ctx.out(MAIN_HELP);
    return sub ? 0 : 2;
  }
  if (sub === 'citation') {
    ctx.out(CITATION);
    return 0;
  }
  if (sub !== 'fold') {
    ctx.err(`Usage: chai-lab [OPTIONS] COMMAND [ARGS]...\nTry 'chai-lab --help' for help.\n\nError: No such command '${sub}'.\n`);
    return 2;
  }
  const { opts, rest } = readArgs(args, { flags: FLAGS });
  if (opts.help) {
    ctx.out(FOLD_HELP);
    return 0;
  }
  const known = ['msa-server-url', 'msa-directory', 'constraint-path', 'num-trunk-recycles', 'num-diffn-timesteps', 'num-diffn-samples', 'seed', 'device', 'template-hits-path', 'recycle-msa-subsample', 'num-trunk-samples', ...FLAGS];
  const unknown = Object.keys(opts).find((k) => !known.includes(k));
  if (unknown) return usageError(ctx, `No such option: --${unknown}`);
  if (!rest[0]) return usageError(ctx, "Missing argument 'fasta_file'.");
  if (!rest[1]) return usageError(ctx, "Missing argument 'output_dir'.");
  const outDir = ctx.sh.resolve(rest[1]);
  const existing = ctx.sh.vfs.get(outDir);
  if (existing?.type === 'dir' && Object.keys(existing.children).length) {
    ctx.err(traceback('chai1.py', 506, 'run_inference', `AssertionError: Output directory ${rest[1].replace(/\/$/, '')} is not empty.`));
    ctx.coach('chai-empty', 'Chai-1 refuses to write into a folder that already has files, so old results never get mixed with new ones. Pick a new folder name.');
    return 1;
  }
  const fasta = ctx.sh.resolve(rest[0]);
  if (!ctx.sh.vfs.get(fasta)) {
    ctx.err(traceback('chai1.py', 346, 'make_all_atom_feature_context', `AssertionError: ${rest[0]}`));
    missingTip(ctx, rest[0]);
    return 1;
  }
  const entities = parseChaiFasta(ctx.sh.vfs.get(fasta).content);
  if (typeof entities === 'string') {
    ctx.err(/^ValueError|^AssertionError$/.test(entities) ? traceback('data/dataset/inference_dataset.py', 257, 'read_inputs', entities) : traceback('chai1.py', 353, 'make_all_atom_feature_context', entities));
    ctx.coach('chai-header', 'Every Chai-1 header says what the molecule is and names it, like `>protein|name=binder`.');
    return 1;
  }
  if (opts.device === 'cpu') {
    ctx.out('(practice site: Chai-1 on a CPU would take many hours, so the run stops here. Leave out --device and run it on a GPU.)\n', 'dim');
    return 1;
  }
  if (!hasGpu(ctx)) return noGpu(ctx);
  const samples = Number(opts['num-diffn-samples'] ?? 5);
  const recycles = Number(opts['num-trunk-recycles'] ?? 3);
  const steps = Number(opts['num-diffn-timesteps'] ?? 200);
  const tokens = tokensOf(entities);
  const memGB = 8 + tokens / 50;
  const minutes = 2 + (tokens / 100) * (recycles * 0.5 + (samples * steps) / 400);
  if (!useResources(ctx, { memGB, minutes })) return 137;

  const msa = opts['use-msa-server'] && !opts['no-use-msa-server'];
  // What the real run shows: its log lines, two progress bars, then a score for each structure.
  const bar = (what, n) => `${what}: 100%|██████████| ${n}/${n}\n`;
  ctx.out(entities.map((e) => `INFO:chai_lab.data.dataset.inference_dataset:[fasta] [${rest[0]}] ${e.type}|name=${e.name} ${e.seq.length}\n`).join(''));
  const proteins = entities.filter((e) => e.type === 'protein');
  if (msa && proteins.length) {
    ctx.out(`INFO:chai_lab.data.dataset.msas.colabfold:Running MSA generation for ${proteins.length} protein sequences\n`);
    for (const p of proteins) write(ctx, joinPath(outDir, 'msas', `${seqHash(p.seq)}.aligned.pqt`), null, { binary: 'parquet', size: 81234 + p.seq.length * 410 });
    write(ctx, joinPath(outDir, 'msa_depth.pdf'), null, { binary: 'pdf', size: 21540 });
  }
  ctx.out(`INFO:root:Trunk sample 1/1\n${bar('Trunk recycles', recycles)}${bar('Diffusion steps', steps - 1)}`);
  for (let i = 0; i < samples; i++) {
    write(ctx, joinPath(outDir, `pred.model_idx_${i}.cif`), `data_pred.model_idx_${i}\n#\n_entry.id pred.model_idx_${i}\n#\nloop_\n_atom_site.group_PDB\n_atom_site.id\n_atom_site.type_symbol\n_atom_site.label_atom_id\n_atom_site.label_comp_id\n_atom_site.label_asym_id\n_atom_site.label_seq_id\n_atom_site.Cartn_x\n_atom_site.Cartn_y\n_atom_site.Cartn_z\nATOM 1 N N MET A 1 1.404 -0.767 -0.600\nATOM 2 C CA MET A 1 2.300 0.000 0.000\n#\n`);
    write(ctx, joinPath(outDir, `scores.model_idx_${i}.npz`), null, { binary: 'npz', size: 2210 + tokens * 8 });
    // aggregate score = 0.2 pTM + 0.8 ipTM, and a single chain has no ipTM to add.
    const key = `${i}${entities.map((e) => e.name).join()}${opts.seed ?? ''}${msa}`;
    const score = 0.2 * pick(`${key}p`, 0.7, 0.92, 4) + (entities.length > 1 ? 0.8 * pick(`${key}i`, 0.55, 0.9, 4) : 0);
    ctx.out(`Score=${score.toFixed(4)}, writing output to ${joinPath(rest[1], `pred.model_idx_${i}.cif`)}\n`);
  }
  return 0;
}
