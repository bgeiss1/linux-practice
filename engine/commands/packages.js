// pip and conda. Every student account on bgeissgpu-01 logs in with its own
// miniconda base environment already active, and that environment lives in
// their home directory, so it is theirs to install into. `pip install` and
// `conda install` both add a package here, and a script can import it
// afterwards. The Lmod modules are separate and still do not add packages.

// pip name -> what you import, the version pip reports, and what comes with it.
const PACKAGES = {
  numpy: { import: 'numpy', version: '2.3.4' },
  scipy: { import: 'scipy', version: '1.16.2', deps: ['numpy'] },
  pandas: { import: 'pandas', version: '2.3.3', deps: ['numpy', 'python-dateutil', 'pytz'] },
  matplotlib: { import: 'matplotlib', version: '3.10.7', deps: ['numpy', 'pillow', 'cycler'] },
  seaborn: { import: 'seaborn', version: '0.13.2', deps: ['numpy', 'pandas', 'matplotlib'] },
  biopython: { import: 'Bio', version: '1.85', deps: ['numpy'] },
  biotite: { import: 'biotite', version: '1.6.0', deps: ['numpy'] },
  mdanalysis: { import: 'MDAnalysis', version: '2.9.0', deps: ['numpy', 'scipy'] },
  mdtraj: { import: 'mdtraj', version: '1.11.0', deps: ['numpy', 'scipy'] },
  'scikit-learn': { import: 'sklearn', version: '1.7.2', deps: ['numpy', 'scipy'] },
  pyyaml: { import: 'yaml', version: '6.0.3' },
  requests: { import: 'requests', version: '2.32.5' },
  tqdm: { import: 'tqdm', version: '4.67.1' },
  pillow: { import: 'PIL', version: '12.0.0' },
  'python-dateutil': { import: 'dateutil', version: '2.9.0' },
  pytz: { import: 'pytz', version: '2026.2' },
  cycler: { import: 'cycler', version: '0.12.1' },
  torch: { import: 'torch', version: '2.9.1', deps: ['numpy'] },
};

// What a fresh miniconda base already has, so `pip list` isn't empty.
const BASE = { pip: '26.2.2', setuptools: '80.9.0', wheel: '0.45.1', conda: '26.9.4', certifi: '2026.10.5' };

const PY = '3.14';
const PREFIX = (cluster) => `/home/${cluster.user}/miniconda`;
const SITE = (cluster) => `${PREFIX(cluster)}/lib/python${PY}/site-packages`;

// "biopython==1.85" or "numpy>=2" -> "biopython"
const bare = (spec) => spec.split(/[<>=!~[]/)[0].trim().toLowerCase();

function entry(name) {
  return PACKAGES[name] ?? { import: name.replace(/-/g, '_'), version: '1.0.0' };
}

// Everything `name` drags in, deepest first, without repeats.
function withDeps(name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const out = [];
  for (const dep of entry(name).deps ?? []) out.push(...withDeps(dep, seen));
  out.push(name);
  return out;
}

// What `import NAME` can find: the import names of everything installed.
// `pip install biopython` is what makes `import Bio` work.
export function importNames(cluster) {
  return new Set([...(cluster?.pipInstalled ?? [])].map((n) => entry(n).import));
}

function versionsOf(cluster) {
  const all = { ...BASE };
  for (const name of cluster.pipInstalled) all[name] = entry(name).version;
  return all;
}

function install(ctx, specs, viaConda) {
  const { cluster } = ctx.sh;
  const wanted = specs.map(bare).filter(Boolean);
  if (!wanted.length) {
    ctx.err(`ERROR: You must give at least one requirement to install\n`);
    return 1;
  }
  const todo = [];
  for (const name of wanted) for (const n of withDeps(name)) if (!todo.includes(n)) todo.push(n);

  const fresh = todo.filter((n) => !cluster.pipInstalled.has(n) && !BASE[n]);
  for (const n of todo) {
    if (cluster.pipInstalled.has(n) || BASE[n]) {
      const have = cluster.pipInstalled.has(n) ? entry(n).version : BASE[n];
      ctx.out(`Requirement already satisfied: ${n} in ${SITE(cluster)} (${have})\n`);
    } else if (!viaConda) {
      ctx.out(`Collecting ${n}\n  Downloading ${n}-${entry(n).version}-cp314-cp314-manylinux_2_17_x86_64.whl.metadata (12 kB)\n`);
    }
  }
  if (!fresh.length) {
    if (viaConda) ctx.out('\n# All requested packages already installed.\n\n');
    return 0;
  }
  for (const n of fresh) cluster.pipInstalled.add(n);

  if (viaConda) {
    ctx.out(`\nThe following NEW packages will be INSTALLED:\n\n`);
    for (const n of fresh) ctx.out(`  ${n.padEnd(22)}pkgs/main/linux-64::${n}-${entry(n).version}\n`);
    ctx.out(`\nPreparing transaction: done\nVerifying transaction: done\nExecuting transaction: done\n`);
  } else {
    ctx.out(`Installing collected packages: ${fresh.join(', ')}\n`);
    ctx.out(`Successfully installed ${fresh.map((n) => `${n}-${entry(n).version}`).join(' ')}\n`);
  }
  ctx.coach('pip-install', `\`${fresh[fresh.length - 1]}\` is now in your own base environment, so your scripts can import it. It stays installed for your account, and nobody else's.`);
  return 0;
}

function listPackages(ctx, conda) {
  const { cluster } = ctx.sh;
  const all = versionsOf(cluster);
  const names = Object.keys(all).sort();
  const width = Math.max(7, ...names.map((n) => n.length));
  if (conda) {
    ctx.out(`# packages in environment at ${PREFIX(cluster)}:\n#\n# ${'Name'.padEnd(width)}  Version\n`);
    for (const n of names) ctx.out(`${n.padEnd(width + 2)}  ${all[n]}\n`);
  } else {
    ctx.out(`${'Package'.padEnd(width)} Version\n${'-'.repeat(width)} ${'-'.repeat(9)}\n`);
    for (const n of names) ctx.out(`${n.padEnd(width)} ${all[n]}\n`);
  }
  return 0;
}

const USAGE = `
Usage:
  pip <command> [options]

Commands:
  install                     Install packages.
  uninstall                   Uninstall packages.
  list                        List installed packages.
  show                        Show information about installed packages.
  freeze                      Output installed packages in requirements format.
`;

export function pip(ctx) {
  const { cluster } = ctx.sh;
  const args = ctx.args.filter((a) => a !== '--quiet' && a !== '-q');
  const sub = args[0];
  const rest = args.slice(1).filter((a) => !a.startsWith('-'));

  if (!sub || sub === '-h' || sub === '--help' || sub === 'help') { ctx.out(USAGE.slice(1)); return sub ? 0 : 1; }
  if (sub === '-V' || sub === '--version') {
    ctx.out(`pip ${BASE.pip} from ${SITE(cluster)}/pip (python ${PY})\n`);
    return 0;
  }
  if (sub === 'install') return install(ctx, rest, false);
  if (sub === 'list') return listPackages(ctx, false);
  if (sub === 'freeze') {
    const all = versionsOf(cluster);
    for (const n of Object.keys(all).sort()) ctx.out(`${n}==${all[n]}\n`);
    return 0;
  }
  if (sub === 'show') {
    const all = versionsOf(cluster);
    let code = 0;
    for (const spec of rest) {
      const n = bare(spec);
      if (!all[n]) { ctx.err(`WARNING: Package(s) not found: ${n}\n`); code = 1; continue; }
      ctx.out(`Name: ${n}\nVersion: ${all[n]}\nLocation: ${SITE(cluster)}\n`);
    }
    return code;
  }
  if (sub === 'uninstall') {
    let code = 0;
    for (const spec of rest) {
      const n = bare(spec);
      if (!cluster.pipInstalled.has(n)) { ctx.err(`WARNING: Skipping ${n} as it is not installed.\n`); code = 1; continue; }
      cluster.pipInstalled.delete(n);
      ctx.out(`Successfully uninstalled ${n}-${entry(n).version}\n`);
    }
    return code;
  }
  ctx.err(`ERROR: unknown command "${sub}"\n`);
  return 1;
}

export function conda(ctx) {
  const { cluster } = ctx.sh;
  const args = ctx.args.filter((a) => a !== '-y' && a !== '--yes');
  const sub = args[0];
  const rest = args.slice(1).filter((a) => !a.startsWith('-'));

  if (!sub || sub === '-h' || sub === '--help') {
    ctx.out('usage: conda [-h] [-V] COMMAND ...\n\nconda is already active here: your prompt starts with (base).\nTry `conda list`, `conda install NAME`, or `conda env list`.\n');
    return 0;
  }
  if (sub === '-V' || sub === '--version') { ctx.out(`conda ${BASE.conda}\n`); return 0; }
  if (sub === 'list') return listPackages(ctx, true);
  if (sub === 'install') return install(ctx, rest, true);
  if (sub === 'env' && rest[0] === 'list') { return conda({ ...ctx, args: ['info', '--envs'] }); }
  if (sub === 'info') {
    if (args.includes('--envs') || args.includes('-e')) {
      ctx.out(`# conda environments:\n#\nbase                  *  ${PREFIX(cluster)}\n`);
      return 0;
    }
    ctx.out(`     active environment : base\n    active env location : ${PREFIX(cluster)}\n       python version : ${PY}.10\n`);
    return 0;
  }
  if (sub === 'activate') {
    const name = rest[0] ?? 'base';
    if (name !== 'base') {
      ctx.err(`EnvironmentNameNotFound: Could not find conda environment: ${name}\n`);
      ctx.coach('conda-env', 'Your account has one environment, `base`, and you are already in it. You do not need to activate anything to use python or pip.');
      return 1;
    }
    ctx.out('');
    ctx.coach('conda-env', 'You are already in `base`: your prompt says so. Logging in activates it for you.');
    return 0;
  }
  if (sub === 'deactivate') {
    ctx.coach('conda-env', 'Leaving base would take python and pip off your PATH. Logging in puts you back in it next time.');
    return 0;
  }
  if (sub === 'create') {
    ctx.out('(practice site: making a second environment is not simulated. Your own `base` is writable, so `conda install NAME` or `pip install NAME` is all you need here.)\n', 'dim');
    return 0;
  }
  ctx.err(`CommandNotFoundError: No command 'conda ${sub}'.\n`);
  return 1;
}
