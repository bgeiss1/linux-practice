# Writing a scenario

Each scenario is one JSON file in `scenarios/<track>/`, listed in order in
`scenarios/tracks.json`. Run `npm test` after any change: it fails if the reference
solution doesn't finish the scenario.

```json
{
  "id": "navigate-04-one-path",
  "track": "navigate",
  "order": 4,
  "tier": 2,
  "title": "Three folders in one move",
  "story": "Your outputs for {{run}} are in {{project}}/runs/{{run}}/outputs. Get there in a single cd.",
  "vars": {
    "project": ["binder_design", "il7r_binders"],
    "runs": { "pick": 3, "from": ["run_01", "run_02", "run_03", "run_04"] },
    "run": { "fromVar": "runs" }
  },
  "machines": {
    "cluster": {
      "cwd": "~",
      "files": {
        "~/{{project}}/runs/{{runs.0}}/outputs/seqs.fa": { "lib": "fasta:designs" }
      }
    }
  },
  "tasks": [
    { "text": "Go to {{project}}/runs/{{run}}/outputs", "check": { "cwd": "~/{{project}}/runs/{{run}}/outputs" } }
  ],
  "hints": ["A path can hold several folders separated by slashes.", "Use cd with the whole path."],
  "solution": ["cd {{project}}/runs/{{run}}/outputs"]
}
```

## Tiers

| Tier | Name | Hints shown | Coach tips |
| --- | --- | --- | --- |
| 1 | Guided | up to 3; the last can give the full command | every tip |
| 2 | Practice | up to 2 | every tip |
| 3 | Applied | 1, naming the command | only tips about mistakes |
| 4 | Independent | 1 terse nudge, only after a mistake or a second click | none |

Write hints from vague to specific. Stars: 3 with no hints, 2 with one, 1 with more.

## Variables

Anything in `{{double braces}}` is filled in when the scenario starts, everywhere: story,
file paths, file contents, tasks, hints, and solution.

| Form | Result |
| --- | --- |
| `["a", "b", "c"]` | one value |
| `{ "pick": 3, "from": [...] }` | 3 different values in random order, used as `{{name.0}}`, `{{name.1}}` |
| `{ "fromVar": "runs" }` | one value from another list variable |
| `{ "from": [...], "excluding": "other" }` | one value that isn't the other variable's |
| `{ "range": [3, 7] }` | a whole number |

`{{user}}` (student) and `{{home}}` (/home/student) are always available. Don't name a
variable `i` or `n`: those are the counters for `count` and `repeat`.

## Files

Keys are paths (`~` is the home folder). A key ending in `/` is a folder.

| Value | Result |
| --- | --- |
| `"text"` | a file with that content |
| `{}` | an empty folder |
| `{ "lib": "pdb:small" }` | a file from the shared library (`pdb:small`, `pdb:complex`, `cif:target`, `fasta:designs`, `text:readme`, `slurm:mpnn`, `log:finished`) |
| `{ "count": 5 }` with `{{i}}` in the key | 5 files, `{{i}}` = 01..05 |
| `"age": "3d"` | modified 3 days ago (`30m`, `2h`, `3d`, `1w`) |
| `"size": "150M"` | reports that size to `ls -l` and `find -size` |
| `"exec": true` | executable |
| `{ "archive": { "gz": true, "files": { "run/a.pdb": { "lib": "pdb:small" } } } }` | a .tar.gz (or .tar with `"gz": false`) holding those files, for `tar -tzf` / `tar -xzf` |
| `{ "repeat": { "n": 40, "text": "step {{n}}: ok\n", "before": "...", "after": "...", "insert": { "at": 12, "text": "WARNING ...\n" } } }` | a long file: `text` repeated `n` times with `{{n}}` = 1..n, plus an optional line dropped in at position `at` |

Other `cluster` settings: `cwd`, `modules` (preloaded), `gpusBusy`
(GPUs other users hold: 1, 2, 4 or 5; default 2), `jobs` (the student's existing jobs, e.g.
`{ "id": 47911, "name": "af2", "gpus": 1, "state": "PD", "reason": "PartitionTimeLimit" }`),
and `jobRules`, which decide what happens when a script is submitted:

```json
"jobRules": [
  { "match": "run_mpnn.sh", "needsGpu": true, "needsTimeMin": 90, "needsMemGB": 64,
    "creates": ["outputs/seqs/{{task}}.fa"], "log": "Designing 8 sequences\n", "runSteps": 3 }
]
```

A job that asks for too little time, memory, or no GPU fails the way real Slurm would
(TIMEOUT, OUT_OF_MEMORY, or a CUDA error in its log). `logStart` is what the log shows
before it fails. `{{task}}` (array task number) and `{{job}}` (job ID) are filled in per job.

### The laptop

Transfer scenarios add a second machine, the student's own laptop, shown as a Laptop tab
next to the bgeissgpu-01 terminal. Its home is `/Users/student` and it starts with Desktop,
Documents and Downloads. `scp` works only there.

```json
"machines": {
  "cluster": { "cwd": "~/project", "files": { ... } },
  "laptop": { "cwd": "~/Downloads", "files": { "~/Documents/target.pdb": { "lib": "pdb:small" } } }
}
```

### Design tools

Each tool has a stand-in in `engine/tools/` that takes the real command line, prints
output close to the real tool's, and writes small outputs with the real file names:

- `chai-lab fold IN.fasta OUT` (module chai-1): headers like `>protein|name=X` and
  `>ligand|name=Y` (SMILES on the next line); `pred.model_idx_N.cif` out. OUT must be empty.
- `proteinmpnn` and `proteinmpnn-helper` (module proteinmpnn): reads real chains from the
  PDB; writes `OUT/seqs/NAME.fa`. Runs on a CPU.
- `rfd4-generate inputs=X.yaml [out_dir=DIR]` (module rfd4): Hydra settings, so `KEY=VALUE`
  only. `inputs=` is the one mandatory setting; `out_dir` defaults to `./runs/inference`.
  The spec file holds one named block per design with `input`, `contig` and optional
  `conditions` (see `engine/tools/rfd4spec.js` for the contig tokens, the `sel()` fields and
  the condition annotations). Designs are mmCIF, one folder per design:
  `DIR/inference_samples/<id>/<id>_generated.cif`. Nothing is scored unless `metrics_tags`
  asks for it, and refolding tags also need `metrics/refolding_oracles=af2`; metrics land in
  `DIR/inference_metrics/per_example_metrics.csv` with iPTM and pLDDT on a 0-100 scale and
  pAE in Angstroms. The Hydra snapshot goes to `./hydra_outputs`, not into `out_dir`.
  `skip_existing` is true, so a second run over the same `out_dir` writes nothing.
  `rfd4-evaluate` is a benchmark harness, not a way to score your own designs. Per-design
  metric values are stand-ins; the scales, file layout and error messages are real.
- `gmx` (module gromacs): pdb2gmx, editconf, solvate, grompp, genion, mdrun and energy, as
  in the lysozyme tutorial. Atom counts and charges are checked like the real thing, so a
  missing `-p topol.top` or skipped genion fails at grompp. Menus need a pipe
  (`echo SOL | gmx genion ...`).

GPU tools need a GPU from Slurm, and memory: runs are killed if they need more than the job
asked for (default 16 GB per GPU, 4 GB with no GPU; bgeissgpu-01 has about 190 GB, 174 GB of it for
jobs).

Scores are repeatable: the same input always gives the same pLDDT, ProteinMPNN score or
energy, so a scenario can ask for one in the answer box. The tool tracks are generated by
running the tools themselves, so their answers match.

#### Live batch jobs

With `"liveJobs": true` in `machines.cluster`, a submitted script that no `jobRules` entry
matches really runs when the job ends: in the folder it was submitted from, with the modules
active at submission, and with only the GPUs, memory and time it asked
for. Its output becomes the log, and it ends as COMPLETED, FAILED (last command failed),
OUT_OF_MEMORY or TIMEOUT. mdrun saves a checkpoint before a TIMEOUT so `-cpi` can continue.

#### Python scripts

Students' own Python scripts don't really run. `python3 FILE.py` checks the script's imports
against what the server's only Python can import: the standard library and nothing else, which
is what /usr/bin/python3 on bgeissgpu-01 actually has. No module and no environment adds to it
(see `packagesFor` in engine/commands/python.js). A missing import prints a real-looking
`ModuleNotFoundError` traceback. A script that only prints string literals, numbers or `sys.argv[N]` prints for
real. Anything else needs a `pythonRules` entry in `machines.cluster`:

```json
"pythonRules": [{
  "match": "count_residues.py",
  "args": 1, "usage": "usage: count_residues.py [-h] fasta", "help": "longer -h text",
  "inputs": [1], "outDir": 2,
  "out": "$1: 1 sequence(s), 226 residues\n",
  "creates": { "$2/a.fasta": ">a\nMK\n" },
  "error": { "line": 8, "type": "KeyError", "message": "'pLDDT'" }
}]
```

Every key but `match` is optional. Too few arguments gives an argparse-style usage error;
`inputs` are argument numbers that must be existing files (else `FileNotFoundError` pointing at
the script's `open(` line); `outDir` must be an existing folder; `$1`, `$2` are the script's
arguments; `error` makes it crash with a traceback at that line. A script starting with
`#!/usr/bin/env python3` runs as `./script.py` once it is `chmod +x`. Rules also apply inside
`liveJobs` batch jobs, so `sbatch --wrap="python3 script.py"` writes `out` to the log.

#### Running processes

`"processes"` in `machines.cluster` starts programs that are already running when the
scenario opens, for `htop`, `ps` and `kill` practice:

```json
"processes": [
  { "pid": "{{pid}}", "command": "python train_loop.py", "cpu": 99.8, "memGB": 6, "ignoresTerm": true },
  { "pid": 29874, "user": "mlee", "command": "python plot_scores.py", "cpu": 97 }
]
```

Every key but `command` is optional. `user` defaults to the student (anyone else's process
can't be killed: "Operation not permitted"). `ignoresTerm` makes a plain `kill` do nothing, so
it takes `kill -9`. `tty` defaults to `"?"` (started from a terminal that has since closed), so
plain `ps` doesn't list it but `ps ux`, `ps -u student` and `htop` do. `startStep` is how many
minutes ago it started, as a negative number. A Python file with a `while True:` loop, started with `python3 FILE &`, also stays in the list until it is killed (see `dummy_spin.py` in Free play). The list also holds the system daemons, a
process for every running Slurm job, the student's login shell, and anything they start with `&`.

#### Binary files

`{ "binary": "what it is", "meta": { ... } }` makes a binary file such as a GROMACS .tpr or
checkpoint; `{ "lib": "binary" }` is a plain binary placeholder (like a .cif.zst).

## Lesson cards

A scenario can carry a `lesson`: a "How it works" card above the tasks that takes one
command (or a few `#SBATCH` lines) apart, piece by piece. It's open by default at tiers
1 and 2, folded at 3 and 4 unless `"open": true`.

```json
"lesson": {
  "title": "Asking for one GPU",
  "intro": "Optional sentence before the breakdown.",
  "parts": [
    { "code": "srun", "note": "Ask Slurm to run something now." },
    { "code": "--gres=gpu:1", "note": "One GPU." }
  ],
  "lines": false,
  "why": "Why it matters on a shared machine.",
  "without": "What happens if you leave it out."
}
```

`"lines": true` puts each part on its own line, for `#SBATCH` headers. Every card links
to the guide page (`#/guide`), which explains requesting GPUs, memory and time in full.

## Only real commands

Everything a scenario asks students to type, in tasks, hints and solutions, must work
the same way on the real bgeissgpu-01. Practice-site features live outside the terminal:
the Hint button, Restart, and the answer box for reporting what you found.

## Checks

Tasks complete in order and stay complete. Pick checks that look at the outcome.

| Check | Passes when |
| --- | --- |
| `{ "cwd": "~/x" }` | the student is in that folder |
| `{ "exists": path }`, `notExists`, `isDir`, `isFile`, `executable` | the path is in that state |
| `{ "fileContains": { "path": p, "text": t } }` | the file contains the text |
| `{ "dirHas": { "path": p, "names": [...], "only": true } }` | the folder has those entries (and only those) |
| `{ "moduleLoaded": "proteinmpnn" }` | environment state |
| `{ "inInteractiveJob": 1 }`, `{ "inInteractiveJob": { "gpus": 2, "memGB": 64 } }`, `{ "notInInteractiveJob": true }` | inside an `srun --pty` job with at least that much, or not |
| `{ "jobSubmitted": { "name": "mpnn", "gpus": 1, "memGB": 32, "timeMin": 60, "partition": "gpu", "array": 4, "dependency": true, "after": "rfd" } }` | the student submitted a batch job like that (every key optional; numbers are minimums; `after` names the job it waits for) |
| `{ "jobState": { "name": "mpnn", "state": "CD" } }` | same keys, plus the state: PD, R, CD, F, TO, OOM, CA |
| `{ "processGone": "score.py" }`, `{ "processRunning": "score.py" }` | none / at least one of the student's processes has that text in its command line; `{ "processRunning": { "match": "plot.py", "user": "mlee" } }` looks at someone else's |
| `{ "archiveHas": { "path": p, "names": ["run/a.pdb"], "gz": true, "only": false } }` | p is a tar archive holding those files |
| `{ "isCompressed": path }`, `{ "modeIs": { "path": p, "mode": "755" } }` | gzip'd file; exact permissions |
| `{ "laptop": { ...any check... } }` | the check passes on the laptop instead (`~` = /Users/student there) |
| `{ "ran": "ls", "flags": "a", "arg": "~/x", "argHas": "..", "lineHas": "*.pdb", "ok": true, "inDir": "~/x", "times": 2 }` | the student ran that command (all keys but `ran` optional; `lineHas` checks the line as typed, before wildcards expand; `times` means at least that many times) |
| `{ "answer": "value" }` | the student typed that value in the answer box under the task (case doesn't matter; numbers match by value, so 017 = 17). The box appears only while that task is current. There is no `answer` command in the terminal, so hints should say "type it in the answer box". Use this only when the result can't be checked another way; if running the command is the whole point, use `ran` instead |
| `{ "all": [...] }`, `{ "any": [...] }`, `{ "not": {...} }` | combine checks |

## Solutions

`solution` lists what a student would type, in order. The test suite runs it for 25
random draws and fails if the scenario doesn't finish. Besides plain command lines:

| Step | Does |
| --- | --- |
| `{ "nano": "run.sh", "text": "#!/bin/bash\n..." }` | opens the editor on run.sh and saves that text |
| `{ "laptop": "scp student@bgeissgpu-01:~/a.pdb ~/Downloads/" }` | runs the line in the Laptop tab |
| `{ "answer": "{{count}}" }` | types that value in the answer box |

Slurm jobs need a few commands to pass before they finish, so follow `sbatch` with a few
`squeue --me` lines when a later task waits for the job.
