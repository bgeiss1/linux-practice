// Realistic file contents scenarios can reuse with { "lib": "name" }.
// Keep these short: students should be able to read them in the terminal.

const ATOMS = [
  ['N', 'MET', 1, 27.34, 24.43, 2.614],
  ['CA', 'MET', 1, 26.266, 25.413, 2.842],
  ['C', 'MET', 1, 26.913, 26.639, 3.531],
  ['O', 'MET', 1, 27.886, 26.463, 4.263],
  ['N', 'LYS', 2, 26.335, 27.77, 3.258],
  ['CA', 'LYS', 2, 26.85, 29.021, 3.898],
  ['C', 'LYS', 2, 26.1, 29.253, 5.202],
  ['O', 'LYS', 2, 24.865, 29.024, 5.33],
  ['N', 'GLU', 3, 26.849, 29.656, 6.217],
  ['CA', 'GLU', 3, 26.235, 30.058, 7.497],
];

function pdbLines(chain = 'A', offset = 0) {
  return ATOMS.map(([atom, res, num, x, y, z], i) => {
    const serial = String(i + 1 + offset).padStart(5);
    const name = (atom.length < 4 ? ' ' + atom : atom).padEnd(4);
    const coords = [x, y + offset, z].map((v) => v.toFixed(3).padStart(8)).join('');
    return `ATOM  ${serial} ${name} ${res} ${chain}${String(num).padStart(4)}    ${coords}  1.00 10.00           ${atom[0]}`;
  });
}

export const LIBRARY = {
  // Compressed or binary data, like a .cif.zst structure.
  binary: () => '\u0000\u0000(binary data)\u0000\n',

  'pdb:small': () =>
    [
      'HEADER    DE NOVO PROTEIN                         24-OCT-26   XXXX',
      'TITLE     DESIGN TARGET (TEACHING EXAMPLE)',
      'REMARK   2 RESOLUTION. 2.10 ANGSTROMS.',
      ...pdbLines('A'),
      'TER',
      'END',
    ].join('\n') + '\n',

  'pdb:complex': () =>
    [
      'HEADER    PROTEIN BINDING                         24-OCT-26   XXXX',
      'TITLE     TARGET (CHAIN A) WITH DESIGNED BINDER (CHAIN B)',
      ...pdbLines('A'),
      'TER',
      ...pdbLines('B', 10),
      'TER',
      'END',
    ].join('\n') + '\n',

  // A cropped target structure as mmCIF, which is what RFD4 reads and writes.
  'cif:target': () => {
    const res = [[17, 'ASN'], [18, 'TRP'], [19, 'VAL'], [131, 'SER'], [132, 'PHE'], [133, 'VAL']];
    const rows = [];
    let id = 0;
    for (const [num, name] of res) {
      for (const atom of ['N', 'CA', 'C', 'O']) {
        id++;
        const x = (12.418 + id * 1.27).toFixed(3);
        const y = (4.202 + id * 0.61).toFixed(3);
        const z = (31.07 + id * 0.44).toFixed(3);
        rows.push(`ATOM ${id} ${atom} ${name} A ${num} ${x} ${y} ${z} 1.00 42.11`);
      }
    }
    return [
      'data_TARGET',
      '#',
      '_entry.id TARGET_CROPPED',
      '#',
      "_struct.title 'Design target, cropped (teaching example)'",
      '#',
      'loop_',
      '_atom_site.group_PDB',
      '_atom_site.id',
      '_atom_site.label_atom_id',
      '_atom_site.label_comp_id',
      '_atom_site.label_asym_id',
      '_atom_site.label_seq_id',
      '_atom_site.Cartn_x',
      '_atom_site.Cartn_y',
      '_atom_site.Cartn_z',
      '_atom_site.occupancy',
      '_atom_site.B_iso_or_equiv',
      ...rows,
      '#',
    ].join('\n') + '\n';
  },

  'fasta:designs': () =>
    [
      '>design_001 score=-1.42',
      'MSEELLKKAEELIKRAKELGDPELVKRAL',
      '>design_002 score=-1.18',
      'MSKEELIRKAAELAKKLLEGNPELAKEAL',
      '>design_003 score=-1.67',
      'MTEEALRLAEEALRLAKEGDLEKVKEIL',
    ].join('\n') + '\n',

  'text:readme': () =>
    [
      'Welcome to bgeissgpu-01.',
      '',
      'This is a practice copy of the MIP662 server, bgeissgpu-01. Nothing here',
      'is real,',
      'so experiment freely. If you get lost, the Restart button puts every',
      'file back the way it started.',
    ].join('\n') + '\n',

  'slurm:mpnn': () =>
    [
      '#!/bin/bash',
      '#SBATCH --job-name=mpnn',
      '#SBATCH --partition=compute',
      '#SBATCH --gres=gpu:1',
      '#SBATCH --time=00:30:00',
      '#SBATCH --mem=16G',
      '#SBATCH --output=slurm-%j.out',
      '',
      'module load proteinmpnn',
      '',
      'proteinmpnn \\',
      '  --pdb_path inputs/target.pdb \\',
      '  --out_folder outputs/ \\',
      '  --num_seq_per_target 8',
    ].join('\n') + '\n',

  'log:finished': () =>
    [
      'Job started on bgeissgpu-01',
      'Loading model weights',
      'Designing 8 sequences',
      'Wrote outputs/seqs/target.fa',
      'Job finished in 41.2 s',
    ].join('\n') + '\n',
};

// A whole protein, one helix per chain, with N, CA, C and O for every residue:
// enough for ProteinMPNN and GROMACS to read. chains: [{ id, seq }].
const THREE = { A: 'ALA', R: 'ARG', N: 'ASN', D: 'ASP', C: 'CYS', Q: 'GLN', E: 'GLU', G: 'GLY', H: 'HIS', I: 'ILE', L: 'LEU', K: 'LYS', M: 'MET', F: 'PHE', P: 'PRO', S: 'SER', T: 'THR', W: 'TRP', Y: 'TYR', V: 'VAL' };
export const ONE = Object.fromEntries(Object.entries(THREE).map(([k, v]) => [v, k]));

export function proteinPdb({ title = 'DESIGN TARGET (TEACHING EXAMPLE)', header = 'DE NOVO PROTEIN', chains, waters = 0 }) {
  const out = [`HEADER    ${header.padEnd(40)}24-OCT-26   XXXX`, `TITLE     ${title}`];
  let serial = 0;
  const atom = (rec, name, res, chain, num, x, y, z, el) =>
    `${rec.padEnd(6)}${String(++serial).padStart(5)} ${(name.length < 4 ? ' ' + name : name).padEnd(4)} ${res} ${chain}${String(num).padStart(4)}    ${[x, y, z].map((v) => v.toFixed(3).padStart(8)).join('')}  1.00 20.00           ${el}`;
  chains.forEach(({ id, seq }, c) => {
    [...seq].forEach((aa, i) => {
      const t = (i * 100 * Math.PI) / 180;
      const x0 = c * 12;
      const z = i * 1.5;
      for (const [name, r, dt, dz] of [['N', 1.6, -0.5, -0.6], ['CA', 2.3, 0, 0], ['C', 1.7, 0.45, 0.6], ['O', 1.4, 0.7, 1.4]]) {
        out.push(atom('ATOM', name, THREE[aa] ?? 'GLY', id, i + 1, x0 + r * Math.cos(t + dt), r * Math.sin(t + dt), z + dz, name[0]));
      }
    });
    out.push('TER');
  });
  for (let w = 0; w < waters; w++) out.push(atom('HETATM', 'O', 'HOH', 'A', 201 + w, 8 + w, -6, w * 2.1, 'O'));
  return out.join('\n') + '\nEND\n';
}

// A made-up but steady sequence for a chain, mostly helix-forming residues.
export function designSeq(key, length) {
  const letters = 'AEELLKKLAERIKELAKKAEEAIRRGDPELVKKALEL';
  let h = 7;
  for (const ch of key) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  let seq = 'M';
  for (let i = 1; i < length; i++) {
    h = (Math.imul(h, 1103515245) + 12345) >>> 0;
    seq += letters[(h >>> 8) % letters.length];
  }
  return seq;
}

export const LYSOZYME = 'KVFGRCELAAAMKRHGLDNYRGYSLGNWVCAAKFESNFNTQATNRNTDGSTDYGILQINSRWWCNDGRTPGSRNLCNIPCSALLSSDITASVNCAKKIVSDGNGMNAWVAWRNRCKGTDVQAWIRGCRL';

// Library names with settings: "pdb:chains A:60,B:45" builds a design target
// with those chain lengths; "pdb:1aki" is hen lysozyme with crystal waters.
function parametric(name) {
  const m = name.match(/^pdb:chains\s+(.+)$/);
  if (m) {
    const chains = m[1].split(',').map((part) => {
      const [id, len] = part.trim().split(':');
      return { id, seq: designSeq(m[1] + id, Number(len)) };
    });
    return () => proteinPdb({ chains, title: chains.length > 1 ? `TARGET (CHAIN A) WITH PARTNER CHAIN${chains.length > 2 ? 'S' : ''} ${chains.slice(1).map((c) => c.id).join(', ')}` : 'DESIGN TARGET (TEACHING EXAMPLE)' });
  }
  if (name === 'pdb:1aki') return () => proteinPdb({ header: 'HYDROLASE', title: 'LYSOZYME (PRACTICE COPY OF 1AKI)', chains: [{ id: 'A', seq: LYSOZYME }], waters: 6 });
  return null;
}

export function fromLibrary(name) {
  const make = LIBRARY[name] ?? parametric(name);
  if (!make) throw new Error(`Unknown library file "${name}"`);
  return make();
}
