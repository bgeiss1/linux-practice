// Student site: track list, each track's ladder of lessons and practice
// scenarios, the lesson pages, and the practice terminal.

import { Session, TIERS } from '../engine/scenario.js';
import { Terminal, esc, fmt, h, lessonHTML } from './terminal.js';
import { guideHTML } from './guide.js';
import { ladder, tryDef, trackOpen } from '../engine/tutorial.js';
import { lessonPageHTML, wireLesson } from './lesson.js';
import { host, HOST_HOME, belongsHere, tellHost } from './host.js';
import { emptyProgress, progressFile, readProgressFile, mergeProgress, progressCounts } from './progress.js';

const app = document.getElementById('app');
const STORE_KEY = 'linux-practice:v1';

// ---------- progress (this browser only) ----------

function loadProgress() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (saved && typeof saved === 'object') return { ...emptyProgress(), ...saved };
  } catch {
    // Private windows and blocked storage land here; start fresh.
  }
  return emptyProgress();
}

const progress = loadProgress();

function saveProgress() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(progress));
  } catch {
    // Nothing to do: progress just won't survive a reload.
  }
  askToKeep();
}

// Asks the browser not to clear this site's storage when space runs low or
// the site goes unused. Chrome and Firefox honor it; Safari may still clear
// it after a week away, which is what the progress file is for.
let askedToKeep = false;
function askToKeep() {
  if (askedToKeep) return;
  askedToKeep = true;
  navigator.storage?.persist?.().catch(() => {});
}

function downloadProgress() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([progressFile(progress)], { type: 'application/json' }));
  a.download = `linux-practice-progress-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

// ---------- data ----------

let manifest;
const scenarios = new Map(); // id -> def

async function loadData() {
  const res = await fetch('scenarios/tracks.json', { cache: 'no-cache' });
  manifest = await res.json();
  if (host) manifest.tracks = manifest.tracks.filter(belongsHere);
  const v = encodeURIComponent(manifest.version ?? '');
  await Promise.all(
    manifest.tracks.flatMap((t) =>
      t.scenarios.map(async (path) => {
        const def = await (await fetch(`scenarios/${path}.json?v=${v}`, { cache: 'no-cache' })).json();
        scenarios.set(def.id, def);
        (t.defs ??= []).push(def);
      }),
    ),
  );
  for (const t of manifest.tracks) (t.defs ??= []).sort((a, b) => a.order - b.order);
  // Tutorials are optional: a track without one is just its scenarios.
  await Promise.all(
    manifest.tracks.map(async (t) => {
      try {
        const res = await fetch(`tutorials/${t.id}.json?v=${v}`, { cache: 'no-cache' });
        if (res.ok) t.tutorial = await res.json();
      } catch {
        // No tutorial for this track.
      }
    }),
  );
}

// ?preview on the address shows every track, open or not, for instructors.
const preview = new URLSearchParams(location.search).has('preview');
const isOpen = (t) => preview || (belongsHere(t) && trackOpen(t));
const lessonsRequired = () => manifest.lessonsRequired !== false;

const lessonKey = (t, lesson) => `${t.id}/${lesson.id}`;
const lessonDone = (t, lesson) => !!progress.lessons[lessonKey(t, lesson)];
const steps = (t) => ladder(t.defs, t.tutorial);
const stepDone = (t, s) => (s.kind === 'lesson' ? lessonDone(t, s.lesson) : isDone(s.def.id));
const stepHref = (t, s) => (s.kind === 'lesson' ? `#/learn/${esc(t.id)}/${esc(s.lesson.id)}` : `#/s/${esc(s.def.id)}`);
const stepTitle = (s) => (s.kind === 'lesson' ? `Lesson: ${s.lesson.title}` : s.def.title);

// Every lesson and practice step is open from the start, so students can go straight to any of them.
function stepOpen() {
  return true;
}

// The first step in a track that isn't done yet.
function nextStep(t) {
  const all = steps(t);
  const i = all.findIndex((s) => !stepDone(t, s));
  return i < 0 ? null : { step: all[i], i };
}

const isDone = (id) => !!progress.done[id];
const trackDone = (t) => t.defs.length > 0 && t.defs.every((d) => isDone(d.id));
const finishedTracks = () => manifest.tracks.filter(trackDone).map((t) => t.id);

// ---------- helpers ----------

function starsHTML(n) {
  return `<span class="stars" aria-label="${n} of 3 stars">${'★'.repeat(n)}<span class="off">${'★'.repeat(3 - n)}</span></span>`;
}


// ---------- home ----------

function renderHome() {
  if (host) return renderNotHere();
  // Laid out like VMD Lab's front page: the intro, the numbered cards, the extra cards, and the
  // progress file controls in small print at the bottom.
  app.replaceChildren(
    h(`
    <section class="home">
      <div class="intro">
        <h1>Practice the command line without breaking anything</h1>
        <p class="lede">Each track mixes short lessons, which explain what each command means and how its options work, with practice on a pretend copy of bgeissgpu-01. Early practice walks you through every step. Later practice gives you a goal and gets out of the way.</p>
        <div class="row"><a class="btn" href="#/sandbox">Free play terminal</a></div>
      </div>

      <section class="home-group" aria-labelledby="tracks-title">
        <h2 id="tracks-title">Linux and Slurm</h2>
        <ol class="tracks">
          ${manifest.tracks.filter((t) => t.group !== 'tools').map(trackCard).join('')}
        </ol>
      </section>



      ${GUIDE_LINK}

      <div class="backup">
        <p class="muted small">Your progress is saved in this browser, and stays until you clear its history. Other browsers can't see it, and Safari clears it if you don't visit for about a week. Save a progress file now and then, and restore it here if your progress goes missing or you switch computers.</p>
        <div class="row">
          <button type="button" class="linkish" id="pg-save">Save my progress</button>
          <button type="button" class="linkish" id="pg-restore">Restore from a file</button>
          <input type="file" id="pg-file" accept=".json,application/json" hidden>
          <span class="small" id="pg-msg" role="status"></span>
        </div>
      </div>
    </section>`),
  );

  app.querySelector('#pg-save').addEventListener('click', downloadProgress);
  const file = app.querySelector('#pg-file');
  app.querySelector('#pg-restore').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files[0];
    if (!f) return;
    try {
      Object.assign(progress, mergeProgress(progress, readProgressFile(await f.text())));
      saveProgress();
      const c = progressCounts(progress);
      renderHome();
      const msg = app.querySelector('#pg-msg');
      msg.className = 'small good-text';
      msg.textContent = `Restored. You've finished ${c.scenarios} practice scenario${c.scenarios === 1 ? '' : 's'} and ${c.lessons} lesson${c.lessons === 1 ? '' : 's'}.`;
    } catch (e) {
      const msg = app.querySelector('#pg-msg');
      msg.className = 'small warn-text';
      msg.textContent = e.message;
    }
  });
}

function opensText(t) {
  if (!t.opens) return 'Not open yet';
  const d = new Date(`${t.opens}T00:00:00`);
  return `Opens ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

function trackCard(t) {
  const total = t.defs.length;
  if (!total || !isOpen(t)) {
    return `<li class="track-card soon"><div class="tc"><span class="num"></span><span class="body"><span class="label">${total ? opensText(t) : 'Coming soon'}</span><strong>${esc(t.title)}</strong><span class="muted">${esc(t.blurb)}</span><span class="cmds">${t.commands.map(esc).join(' · ')}</span></span><span class="count"></span></div></li>`;
  }
  const n = t.defs.filter((d) => isDone(d.id)).length;
  return `<li class="track-card${n === total ? ' complete' : ''}"><a class="tc" href="#/track/${esc(t.id)}">
    <span class="num"></span>
    <span class="body"><strong>${esc(t.title)}</strong><span class="muted">${esc(t.blurb)}</span><span class="cmds">${t.commands.map(esc).join(' · ')}</span></span>
    <span class="count">${n}/${total}</span>
  </a></li>`;
}

const GUIDE_LINK = `<a class="guide-link" href="#/guide">
  <span style="display:grid;gap:2px"><span class="label">Guide</span><strong>Asking Slurm for GPUs, memory and time</strong><span class="muted">What --gres, --mem and --time mean, why they matter, and what happens if you leave them out.</span></span>
  <span aria-hidden="true">→</span>
</a>`;

// Inside Fold Lab there is no home page of ours to fall back on.
function renderNotHere() {
  app.replaceChildren(h(`<section class="track"><h1>Not open yet</h1><p>These exercises are not open yet.</p><p><a class="btn" href="${HOST_HOME}" target="_top">Back to Fold Lab</a></p></section>`));
}

// ---------- track ----------

function renderTrack(trackId) {
  const t = manifest.tracks.find((x) => x.id === trackId);
  if (!t || !t.defs.length || !isOpen(t)) return renderHome();
  const all = steps(t);
  let num = 0;
  let lessonNum = 0;
  // Laid out like VMD Lab's lessons: each lesson is a card, and the practice that follows it
  // sits inside that card as numbered tabs. Practice before the first lesson gets a card too.
  const groups = [];
  all.forEach((s, i) => {
    const open = stepOpen(t, i);
    const done = stepDone(t, s);
    if (s.kind === 'lesson') {
      lessonNum++;
      groups.push({ lesson: { s, open, done, n: lessonNum }, ex: [] });
      return;
    }
    if (!groups.length) groups.push({ lesson: null, ex: [] });
    num = groups[groups.length - 1].ex.length + 1;
    const d = s.def;
    const rec = progress.done[d.id];
    const inner = `<span class="n">${num}</span><span class="ex-title">${esc(d.title)}</span>${rec ? starsHTML(rec.stars) : open ? '<span class="muted">Start</span>' : '<span class="muted">Locked</span>'}`;
    groups[groups.length - 1].ex.push(open
      ? `<li><a class="ex${rec ? ' done' : ''}" href="${stepHref(t, s)}">${inner}</a></li>`
      : `<li><div class="ex locked" aria-disabled="true">${inner}</div></li>`);
  });
  const rows = groups.map(({ lesson, ex }) => {
    let head = '';
    if (lesson) {
      const { s, open, done, n } = lesson;
      const status = done ? '<span class="good-text">Done ✓</span>' : open ? `<a class="btn" href="${stepHref(t, s)}">Read</a>` : '<span class="muted">Locked</span>';
      const title = open ? `<a href="${stepHref(t, s)}">${esc(s.lesson.title)}</a>` : esc(s.lesson.title);
      head = `<div class="lg-head"><span class="lg-num">${n}</span><div class="lg-body"><span class="label">Lesson ${n}</span><h2>${title}</h2>${s.lesson.summary ? `<p class="muted">${esc(s.lesson.summary)}</p>` : ''}</div><div class="lg-status">${status}</div></div>`;
    }
    const cls = `lesson-group${lesson && !lesson.open ? ' locked' : ''}${lesson && lesson.done ? ' done' : ''}`;
    return `<li class="${cls}">${head}${ex.length ? `<ol class="ex-list">${ex.join('')}</ol>` : ''}</li>`;
  });
  app.replaceChildren(
    h(`
    <section class="track">
      <div style="display:grid;gap:8px;max-width:68ch">
        <h1>${esc(t.title)}</h1>
        <p class="muted">${esc(t.blurb)} ${t.tutorial ? 'Each lesson explains the commands the practice after it uses.' : ''} Hints get shorter as you go.</p>
      </div>
      ${t.id === 'session' || t.id === 'slurm' || t.group === 'tools' ? GUIDE_LINK : ''}
      <ol class="lesson-groups">${rows.join('')}</ol>
    </section>`),
  );
}

// ---------- lesson exercise tabs ----------

// The steps that belong to the lesson at or before step i: the lesson itself, then the practice
// up to the next lesson. VMD Lab shows a lesson's exercises as numbered tabs, and so do we.
function lessonGroup(t, i) {
  const all = steps(t);
  let a = i;
  while (a > 0 && all[a].kind !== 'lesson') a--;
  let b = a + 1;
  while (b < all.length && all[b].kind !== 'lesson') b++;
  return all.slice(a, b).map((s, k) => ({ s, i: a + k }));
}

// Fold Lab opens every lesson page with a small line of context and the lesson's title, so the
// exercises shown there do too. It is also the way back to the list of lessons.
function hostIntroHTML(t, i) {
  const lessons = steps(t).filter((s) => s.kind === 'lesson');
  const at = lessonGroup(t, i)[0].s;
  const n = at.kind === 'lesson' ? lessons.findIndex((s) => s.lesson.id === at.lesson.id) + 1 : 0;
  return `<section class="intro"><p class="eyebrow"><a href="#/track/${esc(t.id)}">${esc(t.title)}</a>${n ? ` · Lesson ${n} of ${lessons.length}` : ''}</p><h1>${esc(n ? at.lesson.title : t.title)}</h1></section>`;
}

function exTabsHTML(t, i) {
  let n = 0;
  const tabs = lessonGroup(t, i).filter(({ s }) => host || s.kind !== 'lesson').map(({ s, i: j }) => {
    const open = stepOpen(t, j);
    const done = stepDone(t, s);
    const on = j === i;
    if (s.kind !== 'lesson') n++;
    // Fold Lab ticks a finished exercise and leaves its number off.
    const badge = host && done ? '<span class="n">✓</span>' : s.kind === 'lesson' ? '' : `<span class="n">${n}</span>`;
    const text = s.kind === 'lesson' ? 'Lesson' : esc(s.def.title);
    const cls = `${done ? 'done' : ''}${s.kind === 'lesson' ? ' lesson-tab' : ''}`;
    return open
      ? `<a class="${cls}" href="${stepHref(t, s)}"${on ? ' aria-selected="true" aria-current="page"' : ''}>${badge}${text}</a>`
      : `<span class="${cls} locked" aria-disabled="true">${badge}${text}</span>`;
  });
  return tabs.length ? `<nav class="ex-tabs" aria-label="This lesson's exercises">${tabs.join('')}</nav>` : '';
}

// ---------- lesson ----------

function renderLesson(trackId, lessonId) {
  const t = manifest.tracks.find((x) => x.id === trackId);
  const all = t ? steps(t) : [];
  const i = all.findIndex((s) => s.kind === 'lesson' && s.lesson.id === lessonId);
  if (!t || i < 0 || !isOpen(t)) return renderHome();
  if (!stepOpen(t, i)) return renderTrack(t.id);
  const lesson = all[i].lesson;
  const n = all.slice(0, i + 1).filter((s) => s.kind === 'lesson').length;
  const next = all[i + 1];
  app.replaceChildren(h(lessonPageHTML(t, lesson, n, { done: lessonDone(t, lesson) })));
  if (host) {
    // Fold Lab's order: the title, the reading under it, then the tabs and the work.
    app.querySelector('.lz-head').outerHTML = hostIntroHTML(t, i) + exTabsHTML(t, i);
    const reading = app.querySelector('.lz > .reading');
    if (reading) app.querySelector('.lz > .intro').append(reading);
  }
  else app.querySelector('.lz').insertAdjacentHTML('afterbegin', exTabsHTML(t, i));
  const finish = () => {
    if (!lessonDone(t, lesson)) {
      progress.lessons[lessonKey(t, lesson)] = { at: new Date().toISOString() };
      saveProgress();
    }
    const box = document.getElementById('lesson-end');
    box.innerHTML = `<p class="good-text"><strong>Lesson done.</strong></p>${
      next ? `<a class="btn primary" href="${stepHref(t, next)}">Next: ${esc(stepTitle(next))}</a>` : `<a class="btn primary" href="#/track/${esc(t.id)}">Back to ${esc(t.title)}</a>`
    }`;
  };
  wireLesson(app, lesson, { makeDef: (bi, block) => tryDef(t.id, lesson, bi, block), onComplete: finish, done: lessonDone(t, lesson) });
}

// ---------- scenario ----------

const SANDBOX = {
  id: 'sandbox',
  track: null,
  tier: 1,
  title: 'Free play',
  story: 'No tasks, no score. Try anything: make folders, submit jobs, delete everything. Restart puts it all back. A harmless dummy program, `dummy_spin.py`, is running in the background: find it with `htop`, stop it with `kill`, and open `htop` again to see it gone. Start another with `python3 practice/dummy_spin.py &`.',
  vars: {},
  machines: {
    cluster: {
      cwd: '~',
      files: {
        '~/README.txt': { lib: 'text:readme' },
        '~/binder_design/inputs/target.pdb': { lib: 'pdb:complex' },
        '~/binder_design/inputs/designs.fasta': { lib: 'fasta:designs' },
        '~/binder_design/scripts/run_mpnn.sh': { lib: 'slurm:mpnn', exec: true },
        '~/binder_design/outputs/': {},
        '~/practice/dummy_spin.py': '# dummy_spin.py: a harmless practice program that never finishes.\n# It just keeps one CPU core busy so you can find it in htop and kill it.\nimport time\n\nn = 0\nwhile True:\n    n += 1\n',
      },
      processes: [{ pid: 32768, command: 'python3 practice/dummy_spin.py', cpu: 99.6, memGB: 0.01, startStep: -45 }],
      jobRules: [{ match: 'run_mpnn.sh', needsGpu: true, creates: ['outputs/seqs/target.fa'], log: 'Loading proteinmpnn\nDesigning 8 sequences for inputs/target.pdb\nJob finished in 41.2 s\n' }],
    },
  },
  tasks: [],
  hints: [],
};

let current = null; // { def, session, track, index }

function renderScenario(id) {
  const def = id === 'sandbox' ? SANDBOX : scenarios.get(id);
  if (!def) return renderHome();
  const t = manifest.tracks.find((x) => x.id === def.track);
  const index = t ? t.defs.indexOf(def) : -1;
  if (t && !isOpen(t)) return renderHome();
  if (t && !stepOpen(t, steps(t).findIndex((s) => s.def === def))) return renderTrack(t.id);
  current = { def, track: t, index, session: new Session(def, { seed: (Math.random() * 2 ** 32) >>> 0 }) };

  app.replaceChildren(
    h(`
    <div class="bench">
      <aside class="panel" id="panel"></aside>
      <div class="term">
        <div class="term-bar">${
          current.session.laptop
            ? `<div class="tabs" role="tablist"><button type="button" role="tab" data-m="cluster" aria-selected="true">bgeissgpu-01</button><button type="button" role="tab" data-m="laptop" aria-selected="false">Laptop</button></div>`
            : '<span>student@bgeissgpu-01</span>'
        }<span>practice copy · safe to break</span></div>
        ${screenHTML('cluster')}
        ${current.session.laptop ? screenHTML('laptop', true) : ''}
      </div>
    </div>`),
  );
  if (t) {
    const at = steps(t).findIndex((s) => s.def === def);
    app.querySelector('.bench').insertAdjacentHTML('beforebegin', (host ? hostIntroHTML(t, at) : '') + exTabsHTML(t, at));
  }
  const opts = { session: current.session, afterRun };
  const term = new Terminal(document.getElementById('screen-cluster'), { ...opts, machine: 'cluster' });
  renderPanel();
  term.write([{ text: 'Practice copy of bgeissgpu-01. Type `help` to see commands. Stuck? Press the Hint button.\n', cls: 'dim' }]);
  if (current.session.laptop) {
    const lap = new Terminal(document.getElementById('screen-laptop'), { ...opts, machine: 'laptop' });
    lap.write([{ text: 'Your own laptop. Run `scp` here to copy files to and from bgeissgpu-01.\n', cls: 'dim' }]);
    const terms = { cluster: term, laptop: lap };
    for (const tab of app.querySelectorAll('[role=tab]')) {
      tab.addEventListener('click', () => {
        for (const t of app.querySelectorAll('[role=tab]')) t.setAttribute('aria-selected', String(t === tab));
        for (const [m, t] of Object.entries(terms)) t.screen.hidden = m !== tab.dataset.m;
        terms[tab.dataset.m].focus();
      });
    }
  }
  term.focus();
}

function screenHTML(machine, hidden = false) {
  return `<div class="screen" id="screen-${machine}" data-machine="${machine}"${hidden ? ' hidden' : ''}>
    <div class="log"></div>
    <div class="inrow"><span class="prompt"></span><input class="cmd" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="${machine === 'laptop' ? 'Laptop' : 'bgeissgpu-01'} terminal command"></div>
  </div>`;
}

function renderPanel(coach = null) {
  const { def, session, track, index } = current;
  const panel = document.getElementById('panel');
  if (!panel) return;
  const cur = session.current;
  const all = track ? steps(track) : [];
  const next = all[all.findIndex((s) => s.def === def) + 1];
  let doneCard = '';
  if (session.complete && track) {
    const finishedTrack = trackDone(track);
    doneCard = `<div class="done-card" role="status">
      <strong>Scenario complete</strong> ${starsHTML(session.stars)}
      ${finishedTrack ? `<p>That finishes ${esc(track.title)}.</p>${host ? `<a class="btn" href="${HOST_HOME}" target="_top">Back to Fold Lab</a>` : '<a class="btn" href="#/">See your progress</a>'}` : ''}
      ${next ? `<a class="btn primary" href="${stepHref(track, next)}">Next: ${esc(stepTitle(next))}</a>` : track ? `<a class="btn" href="#/track/${esc(track.id)}">Back to ${esc(track.title)}</a>` : ''}
    </div>`;
  }
  panel.replaceChildren(
    h(`
    <div style="display:grid;gap:6px">
      ${track ? `<div class="row"><span class="label">${host ? 'Exercise ' : ''}${index + 1} of ${track.defs.length}</span></div>` : ''}
      <h2>${esc(session.def.title)}</h2>
    </div>
    <p class="story">${fmt(session.def.story)}</p>
    ${lessonHTML(session.def.lesson, { open: current.lessonOpen ?? (session.def.lesson?.open || session.tier <= 2) })}
    ${
      session.tasks.length
        ? `<div style="display:grid;gap:6px"><span class="label">Tasks</span><ol class="tasks">${session.tasks
            .map((tk, i) => `<li class="${tk.done ? 'done' : i === cur ? 'current' : ''}"><span class="box">${tk.done ? '✓' : ''}</span><span>${fmt(tk.text)}${i === cur && session.wantsAnswer ? answerFormHTML() : ''}</span></li>`)
            .join('')}</ol></div>`
        : ''
    }
    ${doneCard}
    <div style="display:grid;gap:6px">
      <span class="label">Coach</span>
      <div class="coach" id="coach" aria-live="polite">${coach ? coach.html : session.complete ? 'Nice work.' : defaultCoach(session)}</div>
    </div>
    ${
      session.shownHints.length
        ? `<div style="display:grid;gap:6px">
      <span class="label">Hints</span>
      <ol class="coach hint hint-list" id="hints" aria-live="polite">${session.shownHints.map((h) => `<li>${fmt(h)}</li>`).join('')}</ol>
    </div>`
        : ''
    }
    <div class="row">
      ${session.tasks.length ? `<button type="button" id="hint-btn">Hint (${session.hintsUsed}/${session.maxHints})</button>` : ''}
      <button type="button" id="restart-btn" title="Start over with new names and files">Restart</button>
    </div>`),
  );
  document.getElementById('answer-form')?.addEventListener('submit', onAnswer);
  // The panel redraws after every command, so remember whether the lesson is open.
  panel.querySelector('.lesson')?.addEventListener('toggle', (e) => { current.lessonOpen = e.target.open; });
  document.getElementById('hint-btn')?.addEventListener('click', () => showHint());
  document.getElementById('restart-btn').addEventListener('click', () => renderScenario(def.id));
}

// Tasks that ask what the student found take the answer here, not in the
// terminal: Linux has no command for reporting an answer.
function answerFormHTML() {
  return `<form class="answer-form" id="answer-form" autocomplete="off">
    <input id="answer-in" name="answer" placeholder="Type your answer" aria-label="Your answer" autocapitalize="off" spellcheck="false">
    <button type="submit">Check</button>
  </form>`;
}

function onAnswer(e) {
  e.preventDefault();
  const input = document.getElementById('answer-in');
  if (!input.value.trim()) return input.focus();
  const wasComplete = current.session.complete;
  const r = current.session.submitAnswer(input.value);
  if (r.correct) {
    afterRun({ ...r, coach: [] }, wasComplete);
    document.querySelector('.screen:not([hidden]) .cmd')?.focus({ preventScroll: true });
    return;
  }
  renderPanel({ html: `<strong>${esc(input.value.trim())}</strong> isn't it. Look again at what the terminal printed.` });
  const again = document.getElementById('answer-in');
  again.value = input.value;
  again.select();
}

function defaultCoach(session) {
  if (!session.tasks.length) return 'Anything goes here. Type `help` to see what this server understands.';
  if (session.tier === 1) return 'Type commands in the terminal and press Enter. Use the Hint button whenever you want.';
  if (session.tier === 4) return 'You\'re on your own for this one.';
  return 'Work through the tasks in order.';
}

// Hints stay listed under the coach. The coach box changes with every tip, so a hint shown
// there was gone for good after the next one.
function showHint() {
  const r = current.session.nextHint();
  renderPanel({ html: r.text ? 'Give that hint a try.' : fmt(r.message) });
}

// Update the lesson panel after a command or an editor save.
function afterRun(r, wasComplete) {
  if (r.complete && !wasComplete) recordCompletion();
  const tip = r.coach?.at(-1);
  if (tip || r.newlyDone.length || (r.complete && !wasComplete)) {
    renderPanel(tip ? { html: fmt(tip.text) } : r.complete ? null : { html: `Done. Next: ${fmt(current.session.tasks[current.session.current]?.text ?? '')}${current.session.wantsAnswer ? ' (type it in the answer box)' : ''}` });
  }
}

function recordCompletion() {
  const { def, session } = current;
  if (!def.track) return;
  const prev = progress.done[def.id];
  if (!prev || session.stars > prev.stars) {
    progress.done[def.id] = { stars: session.stars, at: new Date().toISOString() };
    saveProgress();
  }
}

// ---------- routing ----------

// The numbered track bar under the header, the same circles as the other MIP 662 labs.
function trackBar(currentId) {
  let bar = document.querySelector('nav.lessonbar');
  if (!bar) {
    bar = document.createElement('nav');
    bar.className = 'lessonbar';
    bar.setAttribute('aria-label', 'Lessons');
    document.querySelector('header.top').after(bar);
  }
  bar.innerHTML = `<div class="lessonbar-inner"><span class="label">Lessons</span><span class="tools">${manifest.tracks.filter((t) => t.group !== 'tools').map((t, i) => {
    const on = t.id === currentId;
    const cls = `tool${on ? ' on' : ''}${trackDone(t) ? ' done' : ''}`;
    if (!t.defs.length || !isOpen(t)) return `<span class="${cls} later" title="${esc(t.title)}">${i + 1}</span>`;
    return `<a class="${cls}" href="#/track/${esc(t.id)}" title="${esc(t.title)}"${on ? ' aria-current="page"' : ''}>${i + 1}</a>`;
  }).join('')}</span></div>`;
}

function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [kind, id, sub] = hash.split('/');
  if (!host) trackBar(kind === 'track' || kind === 'learn' ? id : kind === 's' ? scenarios.get(id)?.track : null);
  if (kind === 'track') renderTrack(id);
  else if (kind === 'learn') renderLesson(id, sub);
  else if (kind === 's') renderScenario(id);
  else if (kind === 'sandbox') renderScenario('sandbox');
  else if (kind === 'guide') {
    app.replaceChildren(h(guideHTML()));
    // The practice the guide points to is on Linux Practice's own pages.
    if (host) for (const a of app.querySelectorAll('a[href^="#/"]')) { a.target = '_top'; a.href = `./${a.getAttribute('href')}`; }
  }
  else renderHome();
  window.scrollTo(0, 0);
  tellHost();
}

loadData()
  .then(() => {
    window.addEventListener('hashchange', route);
    route();
  })
  .catch((e) => {
    app.replaceChildren(h(`<p class="loading">Couldn't load the scenarios (${esc(e.message)}). Try reloading the page.</p>`));
  });
