// Everything else: help, history, who/where am I, scripts, and friendly
// stand-ins for things the practice server doesn't do.

import { splitStatements } from '../parser.js';
import { dirname, basename } from '../vfs.js';
import { runRepoScript } from './tools.js';
import { endInteractive } from './slurm.js';
import { MODULES, REPO_SCRIPTS, repoScriptNamed, envForCommand, NODE } from '../cluster.js';
import { HELP, MANUAL } from './help.js';
import { runUserScript, runSnippet } from './python.js';
import { pip } from './packages.js';

export function help(ctx) {
  ctx.out(HELP);
}

export function man(ctx) {
  const topic = ctx.args[0];
  if (!topic) { ctx.out('What manual page do you want?\nFor example, try \'man ls\'.\n'); return 1; }
  const page = MANUAL[topic];
  if (!page) { ctx.err(`No manual entry for ${topic}\n`); return 16; }
  ctx.out(page.trimStart());
  return 0;
}

export function clear(ctx) {
  ctx.clear();
}

export function history(ctx) {
  ctx.sh.history.forEach((h, i) => ctx.out(`${String(i + 1).padStart(5)}  ${h}\n`));
}

export function whoami(ctx) {
  ctx.out(ctx.sh.user + '\n');
}

export function hostname(ctx) {
  ctx.out(ctx.sh.host + '\n');
}

export function id(ctx) {
  ctx.out(`uid=5012(${ctx.sh.user}) gid=662(mip662) groups=662(mip662)\n`);
}

export function date(ctx) {
  const d = new Date(ctx.sh.cluster.clock());
  ctx.out(d.toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, '$1 $3 $2 $5 UTC $4') + '\n');
}

export function exit(ctx) {
  const { sh } = ctx;
  if (sh.cluster.interactive) {
    endInteractive(sh);
    ctx.out('exit\n');
    ctx.coach('exit-job', 'You left the interactive job and gave its GPUs back.');
    return 0;
  }
  ctx.out(`logout\nConnection to ${NODE.name} closed.\n`);
  ctx.coach('exit', 'On a real terminal you\'d now be back on your own computer. Here the session stays open so you can keep practicing.');
  return 0;
}

export function which(ctx) {
  const { cluster } = ctx.sh;
  const all = ctx.args.includes('-a');
  let code = 0;
  for (const name of ctx.args.filter((a) => a !== '-a')) {
    const paths = all ? locateAll(name, cluster) : [locate(name, cluster)].filter(Boolean);
    if (paths.length) for (const p of paths) ctx.out(p + '\n');
    else {
      ctx.err(`which: no ${name} in (${cluster.path()})\n`);
      code = 1;
    }
  }
  return code;
}

// Logging in activates the student's own miniconda base, so python, python3,
// pip and conda all come from their home directory, ahead of the system
// python3 that Ubuntu keeps in /usr/bin.
const CONDA_BIN = ['python', 'python3', 'pip', 'pip3'];

function locate(name, cluster) {
  if (name === 'micromamba' || name === 'mamba') return null;
  if (name === 'conda') return `/home/${cluster.user}/miniconda/condabin/conda`;
  if (CONDA_BIN.includes(name)) return `/home/${cluster.user}/miniconda/bin/${name}`;
  for (const m of MODULES) {
    if (m.provides.includes(name)) return cluster.modules.includes(m.name) ? `/opt/modules/${m.name}/${m.version}/bin/${name}` : null;
  }
  const env = envForCommand(name);
  if (env) return cluster.condaEnv === env ? `/opt/conda/envs/${env}/bin/${name}` : null;
  return COMMANDS_ON_PATH.has(name) ? `/usr/bin/${name}` : null;
}

function locateAll(name, cluster) {
  const first = locate(name, cluster);
  if (!first) return [];
  // Ubuntu's own python3 is still on PATH, just behind the conda one.
  if (name === 'python3') return [first, '/usr/bin/python3', '/bin/python3'];
  return [first];
}

const COMMANDS_ON_PATH = new Set(['ls', 'cat', 'grep', 'find', 'sort', 'head', 'tail', 'wc', 'cut', 'uniq', 'diff', 'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'chmod', 'less', 'more', 'sbatch', 'squeue', 'scancel', 'sacct', 'sinfo', 'srun', 'seff', 'nvidia-smi', 'bash', 'ssh', 'scp', 'date', 'hostname', 'whoami', 'which', 'man', 'ps', 'top', 'htop', 'kill', 'pkill', 'pgrep']);

export function python(ctx) {
  const { cluster } = ctx.sh;
  // `python` and `python3` are the same program here: the one in the student's
  // own miniconda base, which logging in activates.
  if (ctx.args[0] === '--version' || ctx.args[0] === '-V') {
    ctx.out('Python 3.14.10\n');
    return 0;
  }
  if (ctx.args[0] === '-VV') {
    ctx.out('Python 3.14.10 | packaged by Anaconda, Inc. | (main, Oct 27 2026, 01:15:40) [GCC 14.3.0]\n');
    return 0;
  }
  const arg = ctx.args[0];
  if (!arg) {
    ctx.out('(practice site: there is no interactive Python here. Run a script: python3 SCRIPT.py)\n', 'dim');
    return 0;
  }
  if (arg === '-c') {
    if (ctx.args[1] === undefined) { ctx.err('Argument expected for the -c option\n'); return 2; }
    return runSnippet(ctx, ctx.args[1], ctx.args.slice(2));
  }
  // python3 -m MODULE. The two students reach for are the two that aren't here.
  if (arg === '-m') return runModule(ctx, ctx.args[1], ctx.args.slice(2));
  const path = ctx.sh.resolve(arg);
  if (REPO_SCRIPTS[path]) return runRepoScript(ctx, path, ctx.args.slice(1));
  if (!ctx.sh.vfs.get(path)) {
    ctx.err(`${ctx.name}: can't open file '${path}': [Errno 2] No such file or directory\n`);
    const known = repoScriptNamed(arg);
    if (known) ctx.coach('python-path', `${basename(arg)} isn't in this folder. It lives in ${known.slice(0, known.lastIndexOf('/'))}: \`python ${known}\`.`);
    return 2;
  }
  if (/^\s*while True\s*:/m.test(ctx.sh.vfs.get(path).content ?? '')) {
    // A script that never ends: in the background it shows up in ps and htop until killed.
    if (ctx.background) { ctx.sh.cluster.foreverNext = true; return 0; }
    ctx.out(`(practice site: ${basename(arg)} loops forever. On a real server your prompt would not come back until you press Ctrl+C. Start it with & at the end to keep using the terminal, then find it with htop.)\n`, 'dim');
    return 0;
  }
  if (ctx.sh.vfs.get(path).type === 'dir') {
    ctx.err(`${ctx.name}: can't find '__main__' module in '${arg}'\n`);
    return 1;
  }
  return runUserScript(ctx, path, arg, ctx.args.slice(1));
}

// python -m MODULE. pip is the one students reach for, and it is the same pip
// as the `pip` command, installing into their own base environment.
function runModule(ctx, mod, rest) {
  if (mod === undefined) { ctx.err('Argument expected for the -m option\n'); return 2; }
  if (mod === 'pip') return pip({ ...ctx, name: 'pip', args: rest });
  if (mod === 'venv') {
    const target = rest.find((a) => !a.startsWith('-'));
    if (!target) {
      ctx.err('usage: venv [-h] [--system-site-packages] ENV_DIR [ENV_DIR ...]\nvenv: error: the following arguments are required: ENV_DIR\n');
      return 2;
    }
    const dir = ctx.sh.resolve(target);
    ctx.sh.vfs.mkdir(dir + '/bin', { parents: true });
    for (const f of ['python', 'python3', 'pip', 'activate']) ctx.sh.vfs.writeFile(`${dir}/bin/${f}`, '');
    ctx.coach('venv', 'That worked, but you rarely need it here. Your own `base` environment is writable, so `pip install NAME` puts a package where your scripts already look for it. A venv is for keeping one project\'s packages apart from the rest.');
    return 0;
  }
  ctx.out(`(practice site: \`python -m ${mod}\` is not simulated. Only -m pip and -m venv are.)\n`, 'dim');
  return 0;
}

export function sudo(ctx) {
  ctx.err(`[sudo] password for ${ctx.sh.user}: \n${ctx.sh.user} is not in the sudoers file.  This incident will be reported.\n`);
  ctx.coach('sudo', 'Students never get administrator rights on a shared server. Software comes from `module load` instead.');
  return 1;
}

// Opens the in-page editor. The page shows it and calls Shell.saveEdit on save.
export function editor(ctx) {
  const { sh } = ctx;
  const file = ctx.args.find((a) => !a.startsWith('-') && !a.startsWith('+'));
  if (ctx.piped) {
    ctx.err(`${ctx.name}: an editor needs the whole screen, so it can't be piped\n`);
    return 1;
  }
  if (!file) {
    ctx.err(`${ctx.name}: give it a file name, like ${ctx.name} notes.txt\n`);
    ctx.coach('editor-name', `Name the file to open: \`nano run.sh\`. If it doesn't exist yet, nano creates it when you save.`);
    return 1;
  }
  const abs = sh.resolve(file);
  const node = sh.vfs.get(abs);
  if (node?.type === 'dir') {
    ctx.err(`${ctx.name}: ${file} is a directory\n`);
    return 1;
  }
  const parent = sh.vfs.get(dirname(abs));
  if (!parent || parent.type !== 'dir') {
    ctx.err(`${ctx.name}: ${file}: No such file or directory (the folder doesn't exist)\n`);
    ctx.coach('editor-dir', `Make the folder first with \`mkdir -p ${dirname(file) || '.'}\`.`);
    return 1;
  }
  if (node?.archive || node?.gz) {
    ctx.err(`${ctx.name}: ${file} is binary, not text\n`);
    return 1;
  }
  if (ctx.name !== 'nano') {
    ctx.coach('editor-nano', `This practice server opens every editor as nano. Real ${ctx.name} works very differently.`);
  }
  ctx.edit({ path: abs, file, content: node?.content ?? '', isNew: !node });
  return 0;
}

export function ssh(ctx) {
  const target = ctx.args.find((a) => !a.startsWith('-')) ?? '';
  const host = target.split('@').pop();
  if (ctx.sh.kind === 'laptop' && host && ctx.sh.remoteFor(host)) {
    ctx.out(`(practice site: bgeissgpu-01 is in its own tab. Switch to the bgeissgpu-01 tab to work there.)\n`, 'dim');
    ctx.coach('ssh-tab', 'On a real laptop, `ssh` would log you in right here. In this app, use the bgeissgpu-01 tab instead.');
    return 0;
  }
  if (ctx.sh.kind === 'cluster' && (target.includes(NODE.name) || target.includes('geiss'))) {
    ctx.out(`(practice site: you're already logged in to ${NODE.name} in this tab.)\n`, 'dim');
    return 0;
  }
  ctx.err(`ssh: Could not resolve hostname ${host || '(none)'}: Name or service not known\n`);
  return 255;
}


export function sleep() {
  return 0;
}

export const yes = () => 0;
export const trueCmd = () => 0;
export const falseCmd = () => 1;

export function jobs(ctx) {
  const { cluster } = ctx.sh;
  cluster.background.forEach((b, i) => {
    const state = b.signal ?? (cluster.step >= b.doneStep ? 'Done' : 'Running');
    ctx.out(`[${i + 1}]${i === cluster.background.length - 1 ? '+' : '-'}  ${state.padEnd(24)}${b.command}\n`);
  });
}

export function exportCmd(ctx) {
  for (const a of ctx.args) {
    const m = a.match(/^([A-Za-z_]\w*)=(.*)$/s);
    if (m) ctx.sh.vars[m[1]] = m[2];
  }
}

export function env(ctx) {
  for (const [k, v] of Object.entries(ctx.sh.env)) ctx.out(`${k}=${v}\n`);
}

// bash script.sh [args]  or  ./script.sh [args]
export function bash(ctx) {
  const [path, ...args] = ctx.args;
  if (!path) {
    ctx.out('(You\'re already in bash. Give it a script file to run, like `bash hello.sh`.)\n', 'dim');
    return 0;
  }
  return runScript(ctx, path, args, false);
}

export function script(ctx, name) {
  // The repo scripts start with #!/usr/bin/env python, so they run directly too.
  const path = ctx.sh.resolve(name);
  if (REPO_SCRIPTS[path]) {
    if (!ctx.sh.cluster.condaEnv) {
      ctx.err("/usr/bin/env: 'python': No such file or directory\n");
      ctx.coach('python-env', `Load the \`${REPO_SCRIPTS[path]}\` module first.`);
      return 127;
    }
    return runRepoScript(ctx, path, ctx.args);
  }
  const node = ctx.sh.vfs.get(path);
  const shebang = node?.type === 'file' ? (node.content ?? '').match(/^#!\s*(?:\/usr\/bin\/env\s+|\S*\/)(python3?)\b/) : null;
  if (shebang) {
    // #!/usr/bin/env python3 at the top: the system hands the file to that Python.
    if (!(node.mode & 0o100)) {
      ctx.err(`bash: ${name}: Permission denied\n`);
      ctx.coach('noexec', `The file isn't marked as runnable. Either run \`python ${name}\`, or make it executable with \`chmod +x ${name}\` first.`);
      return 126;
    }
    // #!/usr/bin/env python and python3 both reach the same conda Python.
    return python({ ...ctx, name: shebang[1], args: [name, ...ctx.args] });
  }
  return runScript(ctx, name, ctx.args, true);
}

function runScript(ctx, path, args, needExec) {
  const { sh } = ctx;
  const node = sh.vfs.get(sh.resolve(path));
  const label = needExec ? `bash: ${path}` : `bash: ${path}`;
  if (!node) {
    ctx.err(`${label}: No such file or directory\n`);
    return 127;
  }
  if (node.type === 'dir') {
    ctx.err(`${label}: Is a directory\n`);
    return 126;
  }
  if (needExec && !(node.mode & 0o100)) {
    ctx.err(`${label}: Permission denied\n`);
    ctx.coach('noexec', `The file isn't marked as runnable. Either run \`bash ${path}\`, or make it executable with \`chmod +x ${path}\` first.`);
    return 126;
  }
  if ((sh.scriptDepth ?? 0) > 3) {
    ctx.err(`${label}: too many nested scripts\n`);
    return 1;
  }
  // A script runs in its own copy of the environment: cd, module load and
  // conda activate inside it don't change the student's shell afterwards.
  const saved = { cwd: sh.cwd, modules: [...sh.cluster.modules], conda: sh.cluster.condaEnv, vars: { ...sh.vars } };
  sh.scriptDepth = (sh.scriptDepth ?? 0) + 1;
  const positional = { 0: path, '#': String(args.length), '@': args.join(' '), argv: args };
  args.forEach((a, i) => { positional[i + 1] = a; });
  let code = 0;
  try {
    const stmts = splitStatements(node.content).filter((t) => !/^set\s/.test(t));
    const result = { output: [], coach: [], clear: false };
    code = sh.execStatements(stmts, result, { extraEnv: positional, stopOnError: /^set -e/m.test(node.content) });
    for (const seg of result.output) {
      if (seg.cls === 'err') ctx.err(seg.text);
      else ctx.out(seg.text, seg.cls);
    }
    for (const c of result.coach) ctx.coach(c.key, c.text);
  } finally {
    sh.scriptDepth--;
    sh.cwd = saved.cwd;
    sh.cluster.modules = saved.modules;
    sh.cluster.condaEnv = saved.conda;
    sh.vars = saved.vars;
  }
  return code;
}

export function basenameCmd(ctx) {
  const [path, suffix] = ctx.args;
  if (path === undefined) { ctx.err('basename: missing operand\n'); return 1; }
  let b = path.replace(/\/+$/, '').split('/').pop() || '/';
  if (suffix && b.endsWith(suffix) && b !== suffix) b = b.slice(0, -suffix.length);
  ctx.out(b + '\n');
}

export function dirnameCmd(ctx) {
  if (!ctx.args.length) { ctx.err('dirname: missing operand\n'); return 1; }
  ctx.out(dirname(ctx.args[0].replace(/\/+$/, '')).replace(/^$/, '.') + '\n');
}
