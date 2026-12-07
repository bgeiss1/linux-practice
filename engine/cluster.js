// Simulated bgeissgpu-01: one machine with 8 GPUs and 188 GB RAM, Slurm and
// Lmod environment modules. Time moves forward one step per command.
// The numbers here come from the real host (nvidia-smi, sinfo -N -l,
// scontrol show partition) so the practice terminal matches what students see.

export const NODE = {
  name: 'bgeissgpu-01',
  fqdn: 'bgeissgpu-01.cvmbs.colostate.edu',
  gpus: 8,
  gpuModel: 'NVIDIA RTX PRO 6000 Blackwell',
  gpuMemMiB: 97887,
  memGB: 188,
  // What Slurm reports for the node, in MB.
  memMB: 193106,
  // Slurm keeps 16 GB for the system (MemSpecLimit), so jobs share the rest.
  jobMemGB: 174,
  cpus: 64,
  // Memory a job gets without --mem: 16 GB per GPU (DefMemPerGPU), 4 GB with no GPU.
  defMemPerGpuGB: 16,
  defMemGB: 4,
};

export const defaultMemGB = (gpus) => (gpus > 0 ? gpus * NODE.defMemPerGpuGB : NODE.defMemGB);

// bgeissgpu-01 has exactly one partition and no time limit on it.
export const PARTITIONS = {
  compute: { limitMin: Infinity, default: true },
};

export const MODULES = [
  { name: 'alphafold3', version: 'v3.0.5', provides: ['alphafold3'] },
  { name: 'autodock_vina', version: '1.2.7', provides: ['mk_prepare_ligand.py', 'mk_prepare_receptor.py'] },
  { name: 'bindcraft2', version: '1.0.4', provides: ['bindcraft'] },
  { name: 'boltz-2', version: '2.2.0', provides: ['boltz'] },
  { name: 'chai-1', version: '0.6.1', provides: ['chai-lab'] },
  { name: 'gromacs', version: '2026.4', provides: ['gmx'] },
  { name: 'haddock', version: '2026.11.0', provides: ['haddock3'] },
  { name: 'openmm', version: '8.6.1', provides: ['openmm-python'] },
  { name: 'proteinmpnn', version: '1.0.1', provides: ['proteinmpnn', 'proteinmpnn-helper'] },
  { name: 'rfd4', version: '2026.11', provides: ['rfd4-generate', 'rfd4-evaluate'] },
  { name: 'rosetta', version: '1.0.0', provides: ['relax.linuxgccrelease', 'rosetta_scripts.linuxgccrelease'] },
];

// bgeissgpu-01 has no conda and no micromamba for students: every tool comes
// from an Lmod module. These stay as empty stubs so the shell keeps compiling.
export const CONDA_ENVS = {};

export const REPO_SCRIPTS = Object.fromEntries(
  Object.entries(CONDA_ENVS).flatMap(([env, e]) => (e.scripts ?? []).map((p) => [p, env])),
);
export const repoScriptNamed = (name) => Object.keys(REPO_SCRIPTS).find((p) => p.endsWith('/' + name.split('/').pop()));
// The conda environment that provides a command, if any.
export const envForCommand = (name) => Object.keys(CONDA_ENVS).find((env) => CONDA_ENVS[env].commands?.includes(name)) ?? null;

const MINUTE = 60_000;

export class Cluster {
  constructor({ user = 'student', now = Date.now(), modules = [], conda = null, jobs = [], gpusBusy = 2, jobRules = [], liveJobs = false } = {}) {
    // jobRules let a scenario decide how a submitted script behaves, e.g.
    // { "match": "run_mpnn.sh", "needsGpu": true, "needsTimeMin": 90, "creates": ["outputs/seqs.fa"] }
    this.jobRules = jobRules;
    // With liveJobs, a job script no rule matches really runs when the job
    // ends: its commands write the log, and they decide how the job ends.
    this.liveJobs = liveJobs;
    this.user = user;
    this.start = now;
    this.step = 0;
    this.modules = [...modules];
    this.condaEnv = conda;
    this.nextJobId = 48213;
    this.jobs = [];
    this.background = [];
    this.interactive = null; // an srun session: { jobId, gpus }
    // Other people's jobs keep some GPUs busy so the queue looks real.
    const others = [
      { user: 'ahernandez', name: 'rfdiff', gpus: 1, memGB: 16 },
      { user: 'kpatel', name: 'af2_screen', gpus: 1, memGB: 32 },
      { user: 'mlee', name: 'boltz', gpus: 2, memGB: 48 },
      { user: 'jnguyen', name: 'relax', gpus: 1, memGB: 16 },
      { user: 'tbrooks', name: 'gmx_md', gpus: 1, memGB: 16 },
      { user: 'rsingh', name: 'chai_fold', gpus: 1, memGB: 24 },
    ];
    let busy = 0;
    for (const o of others) {
      if (busy + o.gpus > gpusBusy) break;
      busy += o.gpus;
      this.jobs.push(this.makeJob({ ...o, state: 'R', startStep: -30, runSteps: 10_000, timeMin: 24 * 60 }));
    }
    for (const j of jobs) this.jobs.push(this.makeJob({ user, ...j }));
  }

  clock() {
    return this.start + this.step * MINUTE;
  }

  makeJob(spec) {
    return {
      id: spec.id ?? this.nextJobId++,
      name: spec.name ?? 'job',
      user: spec.user ?? this.user,
      partition: spec.partition ?? 'gpu',
      state: spec.state ?? 'PD',
      gpus: spec.gpus ?? 0,
      memGB: spec.memGB ?? defaultMemGB(spec.gpus ?? 0),
      timeMin: spec.timeMin ?? 60,
      submitStep: spec.submitStep ?? this.step,
      startStep: spec.startStep ?? null,
      runSteps: spec.runSteps ?? 3,
      result: spec.result ?? 'COMPLETED',
      exitCode: spec.exitCode ?? null,
      output: spec.output ?? null,
      log: spec.log ?? null,
      creates: spec.creates ?? [],
      cwd: spec.cwd ?? null,
      reason: spec.reason ?? null,
      memUsedGB: spec.memUsedGB ?? null,
      dependency: spec.dependency ?? null,
      afterJob: spec.dependency ?? null, // kept after the dependency is met
      interactive: spec.interactive ?? false,
      live: spec.live ?? false,
      script: spec.script ?? null,
      env: spec.env ?? null,
      cpus: spec.cpus ?? 1,
      elapsedMin: spec.elapsedMin ?? null,
    };
  }

  gpusInUse() {
    return this.jobs.filter((j) => j.state === 'R').reduce((n, j) => n + j.gpus, 0);
  }

  ruleFor(scriptPath, scriptText) {
    return this.jobRules.find((r) => !r.match || scriptPath.endsWith(r.match) || scriptText.includes(r.match)) ?? {};
  }

  path() {
    const bins = ['/usr/local/bin', '/usr/bin', '/bin'];
    for (const m of this.modules) bins.unshift(`/opt/modules/${m}/${this.findModule(m)?.version}/bin`);
    if (this.condaEnv) bins.unshift(`/opt/conda/envs/${this.condaEnv}/bin`);
    return bins.join(':');
  }

  findModule(spec) {
    const [name, version] = spec.split('/');
    return MODULES.find((m) => m.name === name && (!version || m.version === version)) ?? null;
  }

  missingCommandTip(cmd) {
    if (cmd === 'conda' || cmd === 'micromamba' || cmd === 'mamba') return 'There is no conda on bgeissgpu-01. Every tool comes from an Lmod module: run `module avail` to see them, then `module load NAME`.';
    const mod = MODULES.find((m) => m.provides.includes(cmd));
    if (mod) return `\`${cmd}\` comes from a module. Try \`module avail\`, then \`module load ${mod.name}\`.`;
    const script = repoScriptNamed(cmd);
    if (script) return `\`${cmd.split('/').pop()}\` is a Python script in ${script.slice(0, script.lastIndexOf('/'))}. Activate the \`${REPO_SCRIPTS[script]}\` environment, then run \`python ${script}\`.`;
    return null;
  }

  startBackground(name, args) {
    const pid = 31000 + this.background.length * 7 + this.step;
    this.background.push({ pid, command: [name, ...args].join(' '), doneStep: this.step + 3 });
    return pid;
  }

  // Advance simulated time by one step after every command.
  tick(sh) {
    this.step++;
    for (const job of this.jobs) {
      if (job.user !== this.user) continue;
      if (job.state === 'PD' && job.dependency) {
        const [kind, depId] = job.dependency.split(':');
        const dep = this.jobs.find((j) => String(j.id) === depId);
        if (!dep || ['F', 'TO', 'OOM', 'CA'].includes(dep.state)) job.reason = 'DependencyNeverSatisfied';
        else if (dep.state === 'CD' || (kind === 'afterany' && dep.endStep)) { job.dependency = null; job.submitStep = this.step - 1; }
        else job.reason = 'Dependency';
        if (job.dependency) continue;
        if (job.reason === 'Dependency') job.reason = null;
      }
      if (job.state === 'PD' && this.step - job.submitStep >= 2) {
        const gpuFree = NODE.gpus - this.gpusInUse() >= job.gpus;
        if (job.reason === 'Resources') job.reason = null;
        if (gpuFree && !job.reason) {
          job.state = 'R';
          job.startStep = this.step;
        } else {
          job.reason = job.reason ?? 'Resources';
        }
      } else if (job.state === 'R' && this.step - job.startStep >= job.runSteps) {
        this.finish(job, sh);
      }
    }
  }

  finish(job, sh) {
    // A live job runs its script now; the commands decide how it ends.
    if (job.live && sh) Object.assign(job, sh.runJob(job));
    const states = { COMPLETED: ['CD', 0], FAILED: ['F', 1], TIMEOUT: ['TO', 0], OUT_OF_MEMORY: ['OOM', 0] };
    const [state, code] = states[job.result] ?? ['CD', 0];
    job.state = state;
    job.exitCode = job.exitCode ?? code;
    job.endStep = this.step;
    if (job.output && sh) {
      const tail = {
        COMPLETED: '',
        FAILED: job.live ? '' : 'Error: job script exited with status 1\n',
        TIMEOUT: `slurmstepd: error: *** JOB ${job.id} ON bgeissgpu-01 CANCELLED DUE TO TIME LIMIT ***\n`,
        OUT_OF_MEMORY: `slurmstepd: error: Detected 1 oom_kill event in StepId=${job.id}.batch. Some of the step tasks have been OOM Killed.\n`,
      }[job.result] ?? '';
      try {
        sh.vfs.writeFile(job.output, (job.log ?? '') + tail, { mtime: this.clock() });
        for (const path of job.creates) {
          if (job.result === 'COMPLETED') {
            sh.vfs.mkdir(path.slice(0, path.lastIndexOf('/')) || '/', { parents: true, mtime: this.clock() });
            sh.vfs.writeFile(path, '', { mtime: this.clock() });
          }
        }
      } catch {
        // Output folder was deleted; real Slurm would silently lose the log too.
      }
    }
  }

  fmtElapsed(job) {
    if (job.startStep === null) return '0:00';
    const end = job.endStep ?? this.step;
    const secs = job.endStep && job.elapsedMin !== null ? Math.round(job.elapsedMin * 60) : Math.max(0, end - job.startStep) * 37;
    const m = Math.floor(secs / 60);
    const h = Math.floor(m / 60);
    const s = String(secs % 60).padStart(2, '0');
    return h ? `${h}:${String(m % 60).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }
}
