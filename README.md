# Linux Practice

Safe Linux and Slurm practice for MIP662. Students work through short scenarios on a
pretend copy of **bgeissgpu-01** (8 RTX PRO 6000 Blackwell GPUs, about 190 GB RAM) right in
the browser. There is no real shell or server behind it, so nothing a student types can
break anything.

- **Tracks:** Start a session, Navigate, Find files, Read files, Manage files, Run bash
  jobs, Run Slurm jobs, Transfer files. Each track has 12 scenarios in four tiers, from
  fully guided to a short problem the student solves alone.
- **No memorizing:** file names, folders, and numbers are drawn fresh on every attempt,
  and tasks check the result (where you are, what exists, what's in the queue), not the
  exact command typed.
- **Hints get shorter** as students climb: up to three at tier 1, one terse nudge at tier 4.
- **Progress stays in the browser:** the home page shows how far each track has got, and
  a progress file can be saved and restored.

## Run it locally

You need [Node.js](https://nodejs.org) 18 or newer. From the repo folder:

```bash
npm run serve        # same as: node serve.mjs
```

- Practice site: http://localhost:8000
- Instructor dashboard: http://localhost:8000/admin.html

The server only answers this computer. When the dashboard runs from it, **Publish** has
two steps: **Save** writes your drafts into `scenarios/` and `tutorials/` here (reload the
practice site to try them), and **Publish to the live site** commits what you saved and
pushes it to `main`, which GitHub Pages deploys, and to `local-sync`. Use
`PORT=9000 npm run serve` for another port.

If `node` is not on your PATH, VS Code ships one:

```bash
ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Code" serve.mjs
```

### Desktop app (Mac)

```bash
bash tools/make_app.sh
```

That puts **Linux Practice Dashboard.app** on the Desktop. Double click it to start the
server (on port 8000, or the next free port if something else holds it) and open the
dashboard, like the GROMACS and RFD4 dashboards. Run it again after moving the folder.

## Tests

```bash
npm test
```

This replays every scenario's reference solution 25 times with different random values,
and checks the shell commands behave like bash. GitHub Actions runs the same tests on
every push, and only publishes the site when they pass.

## Layout

| Path | What's there |
| --- | --- |
| `index.html`, `css/app.css`, `js/app.js` | The student site |
| `admin.html`, `css/admin.css`, `js/admin.js`, `js/admin-core.js` | The instructor dashboard |
| `js/terminal.js` | The terminal and nano editor, shared by both pages |
| `engine/` | The pretend shell: file system, parser, commands, Slurm and module simulation, scenario runner |
| `scenarios/tracks.json` | Track list, order, and the term |
| `scenarios/<track>/NN-name.json` | One scenario per file |
| `tests/` | Engine tests and the scenario solution check |
| `docs/scenarios.md` | How to write a scenario |

## Instructor dashboard

Open `admin.html` on the site (https://bgeiss1.github.io/linux-practice/admin.html). It isn't
linked from the student pages. The instructor and TAs can:

- **Scenarios:** browse every track, reorder, duplicate, remove, or add scenarios, and
  set the term.
- **Edit:** a form (or raw JSON) for each scenario, with a validator that replays the
  solution for 20 random draws and a preview terminal where you can play as a student or
  watch the solution run.
- **Import & export:** download everything, one track, or one scenario as JSON, and
  upload files from a TA. You see what's new, changed, or removed before anything merges.
- **Publish:** commits your drafts to GitHub in one commit. It needs a fine-grained
  token limited to this repo with **Contents: Read and write**, which stays in your
  browser. It refuses to overwrite scenarios someone else published after you opened the
  page. Without a token you can download the changed files and upload them on GitHub.
- **History:** recent scenario commits; load any of them as drafts to roll back.

Drafts are saved in your browser as you type. Students only see changes after you publish
and the tests pass (about two minutes).

## Publishing

The site deploys from `main` through GitHub Actions. In the repo's **Settings → Pages**,
set **Source** to **GitHub Actions** once. After that, every merge to `main` that passes
the tests updates the site at `https://bgeiss1.github.io/linux-practice/`.

## Tutorials and opening tracks

Each track has a tutorial in `tutorials/<track>.json`: lessons that explain what each
command means and what its options do, with small live terminals ("Try it") and quick
checks. The track page puts each lesson just before the practice it prepares for, so
students learn, practice, then learn the next thing. Edit lessons in the dashboard
(**Lessons** on each track on the Scenarios page), or by hand: `docs/tutorials.md`
describes the format. The tests replay every Try it.

On the dashboard's Scenarios page, **What students can open** sets each track to Open,
Closed, or Opens on a date, and whether students must finish each lesson before the
practice after it. **Preview as a student** shows every track, open or not.
