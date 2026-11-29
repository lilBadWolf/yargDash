// "Make a chart" (server/make.mjs): the projects, the chart tools, and the calls the Make view makes.
// The server says when a project or the tools change ({type:'make'}).
import { reactive } from 'vue';

export const make = reactive({
  loaded: false,
  error: '',
  projects: [],   // [{ id, meta, created, updated, steps: { step: { state, progress, text, error } }, exported, art, tab, busy }]
  tools: null,    // { state: unknown|missing|installing|ready|broken, python, have, device, ffmpeg, error, log, dir }
  folder: '',     // where exported songs go (YARG's song folder)
  uploading: null, // { name, loaded, total } while a new song's audio is sent
});

export const STEPS = ['decode', 'stems', 'beats', 'drums', 'vocalpitch', 'lyrics', 'words', 'basspitch', 'onsets', 'sections', 'chart'];
export const STEP_LABEL = { decode: 'Audio', stems: 'Stems', beats: 'Beats', drums: 'Drums', vocalpitch: 'Vocal pitch', lyrics: 'Lyrics',
  words: 'Words', basspitch: 'Bass', onsets: 'Note starts', sections: 'Sections', chart: 'Chart' };

const call = async (url, body, raw = false) => {
  const r = await fetch(url, raw ? { method: 'POST', body } : { method: 'POST', body: JSON.stringify(body || {}), headers: { 'Content-Type': 'text/plain' } });
  const j = await r.json().catch(() => ({ error: `failed (${r.status})` }));
  if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
  return j;
};

export async function loadMake() {
  try {
    const r = await fetch('/make/list');
    if (r.status === 404) throw new Error('The server is out of date: restart it (Settings → Restart server).');
    if (r.status === 403) throw new Error('Charts are made on the YARG computer: open yargDash there.');
    const j = await r.json();
    Object.assign(make, { projects: j.projects, tools: j.tools, folder: j.folder, loaded: true, error: '' });
  } catch (e) { make.error = e.message; }
}

export function onMakeMessage(msg) {
  if (msg.type !== 'make') return;
  if (msg.tools) make.tools = msg.tools;
  if (msg.project) {
    const i = make.projects.findIndex((p) => p.id === msg.project.id);
    if (i >= 0) make.projects[i] = msg.project; else make.projects.unshift(msg.project);
    for (const f of listeners) f(msg.project);
  }
  if (msg.removed) make.projects = make.projects.filter((p) => p.id !== msg.removed);
}
const listeners = new Set();
export const onProject = (f) => { listeners.add(f); return () => listeners.delete(f); };

// a new project from an audio file (a File from a file picker or a drop)
export function newProject(file) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/make/new?name=${encodeURIComponent(file.name)}`);
    make.uploading = { name: file.name, loaded: 0, total: file.size };
    x.upload.onprogress = (e) => { make.uploading = { name: file.name, loaded: e.loaded, total: e.total }; };
    x.onload = () => {
      make.uploading = null;
      let j = {}; try { j = JSON.parse(x.responseText); } catch {}
      if (x.status !== 200) reject(new Error(j.error || `failed (${x.status})`)); else resolve(j);
    };
    x.onerror = () => { make.uploading = null; reject(new Error('Couldn\'t send the file')); };
    x.send(file);
  });
}
export async function fetchProject(id) {
  const r = await fetch(`/make/project?id=${encodeURIComponent(id)}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
  return j;
}
export async function fetchPeaks(id, which) {
  const r = await fetch(`/make/peaks?id=${encodeURIComponent(id)}&which=${which}`);
  const j = await r.json().catch(() => ({}));
  if (!j.peaks) return null;
  const bin = atob(j.peaks), a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return { hop: j.hop, peaks: a };
}
export const saveProject = (id, data) => call('/make/save', { id, ...data });
export const setLyrics = (id, text) => call('/make/lyrics', { id, text });
export const findLyrics = (id) => call('/make/lyrics/find', { id }).then((r) => r.lyrics);
// everything that isn't done yet (starting, or carrying on after a stop)
export const startProject = (id) => call('/make/run', { id, force: false });
export const runSteps = (id, steps, only = null) => call('/make/run', { id, steps, only });
export const stopProject = (id) => call('/make/stop', { id });
export const exportProject = (id) => call('/make/export', { id });
export const deleteProject = (id) => call('/make/delete', { id });
export const installTools = () => call('/make/tools/install', {});
export const checkTools = () => call('/make/tools/check', {});
export const uploadTab = (id, file) => call(`/make/tab?id=${encodeURIComponent(id)}&name=${encodeURIComponent(file.name)}`, file, true);
export const fileUrl = (id, what) => `/make/file?id=${encodeURIComponent(id)}&what=${what}`;

// ---------------------------------------------------------------- the editor's player
// The stems (or the whole song before there are any) as <audio> elements kept in step with the longest, like
// practice; a metronome and a tick on each note of the part being edited, scheduled with Web Audio.
export function createPlayer() {
  const st = reactive({ playing: false, t: 0, length: 0, speed: 1, stems: [], ready: false, click: false, ticks: true });
  let els = [], master = null, timer = 0, ctx = null, lastT = 0;
  let events = () => ({ beats: [], notes: [] }); // what to click on: set by the editor

  function load(id, names) {
    teardown();
    const list = names.length ? names : ['mix'];
    st.stems = list.map((n) => ({ name: n, muted: false, solo: false }));
    els = list.map((n) => { const el = new Audio(); el.preload = 'auto'; el.preservesPitch = true; el.src = fileUrl(id, n); return el; });
    let n = 0;
    for (const el of els) el.addEventListener('loadedmetadata', () => {
      if (++n < els.length) return;
      master = els.reduce((a, b) => ((b.duration || 0) > (a.duration || 0) ? b : a));
      st.length = master.duration || 0;
      st.ready = true;
    }, { once: true });
    timer = setInterval(tick, 30);
  }
  function teardown() {
    clearInterval(timer);
    for (const el of els) { el.pause(); el.removeAttribute('src'); el.load(); }
    els = []; master = null;
    Object.assign(st, { playing: false, t: 0, length: 0, ready: false, stems: [] });
  }
  const now = () => (master ? master.currentTime : st.t);
  function tick() {
    if (!master) return;
    const t = master.currentTime;
    if (st.playing && master.ended) { pause(); return; }
    if (st.playing) {
      for (const el of els) {
        if (el === master || t >= (el.duration || 0)) continue;
        if (el.paused) { el.currentTime = t; el.play().catch(() => {}); continue; }
        const d = el.currentTime - t;
        if (Math.abs(d) > 0.2) el.currentTime = t;
        else el.playbackRate = st.speed * (Math.abs(d) > 0.01 ? 1 - Math.max(-0.05, Math.min(0.05, d * 2)) : 1);
      }
      schedule(lastT, t + 0.12);
      lastT = Math.max(lastT, t + 0.12);
    }
    st.t = t;
  }
  // clicks between song times a and b (each only once)
  function schedule(a, b) {
    if (!st.click && !st.ticks) return;
    ctx ||= new AudioContext();
    const ev = events(), at = ctx.currentTime, t = now();
    const fire = (when, freq, vol, len = 0.03) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq; o.type = 'square';
      g.gain.setValueAtTime(vol, when); g.gain.exponentialRampToValueAtTime(0.0001, when + len);
      o.connect(g).connect(ctx.destination); o.start(when); o.stop(when + len + 0.01);
    };
    const when = (x) => at + Math.max(0, (x - t) / st.speed);
    if (st.click) for (const [x, down] of ev.beats) if (x >= a && x < b) fire(when(x), down ? 1600 : 1000, 0.12);
    if (st.ticks) for (const x of ev.notes) if (x >= a && x < b) fire(when(x), 2600, 0.06, 0.015);
  }
  function play() {
    if (!master || st.playing) return;
    if (master.ended) seek(0);
    ctx ||= new AudioContext(); ctx.resume();
    st.playing = true; lastT = now();
    const t = now();
    for (const el of els) if (t < (el.duration || 0)) { el.playbackRate = st.speed; el.play().catch(() => {}); }
  }
  function pause() {
    st.playing = false;
    for (const el of els) el.pause();
    const t = now();
    for (const el of els) el.currentTime = Math.min(t, (el.duration || t));
  }
  function seek(t) {
    t = Math.max(0, Math.min(st.length || t, t));
    for (const el of els) el.currentTime = Math.min(t, Math.max(0, (el.duration || t) - 0.01));
    st.t = t; lastT = t;
    if (st.playing) for (const el of els) if (t < (el.duration || 0)) el.play().catch(() => {});
  }
  function mix() {
    const solo = st.stems.some((s) => s.solo);
    st.stems.forEach((s, i) => { if (els[i]) els[i].muted = solo ? !s.solo : s.muted; });
  }
  return {
    st, load, teardown, play, pause, seek, now,
    toggle: () => (st.playing ? pause() : play()),
    setSpeed: (x) => { st.speed = Math.round(Math.min(1, Math.max(0.25, x)) * 100) / 100; for (const el of els) el.playbackRate = st.speed; },
    toggleMute: (i) => { st.stems[i].muted = !st.stems[i].muted; mix(); },
    toggleSolo: (i) => { st.stems[i].solo = !st.stems[i].solo; mix(); },
    setEvents: (f) => { events = f; },
  };
}
