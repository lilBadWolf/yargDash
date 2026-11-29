// "Make a chart": a song's audio (and, if you have one, its Guitar Pro tab) -> a chart YARG plays, to finish by hand
// in the Make view's editor.
//
// The listening is done by maketools.py in the chart tools' own Python environment (installed from Settings / the
// Make view: Demucs, Beat This!, CREPE, Whisper; about 2 GB with PyTorch), the charting by makechart.mjs.
//
// A project is a folder <data>/make/<id>/:
//   project.json   what it is (name, artist…), where each step got to, the lyrics, the tab, where it was exported
//   chart.json     the chart (see makechart.mjs), as generated and then as edited
//   source.*       the audio as given;  cover.jpg  its embedded album art
//   work/          mix.wav (the audio decoded), stems/*.wav, play/*.opus (for listening in the editor and the export),
//                  peaks/*.json (waveforms), and each step's results (beats.json, drums.json, …)
//
// Steps (each kept until asked again): decode → stems → beats → drums, vocalpitch, lyrics → words, basspitch, onsets,
// sections → chart. Only one heavy step runs at a time, for every project.
//
// Exports createMake(...) -> { tools(), installTools(), list(), create(), get(), run(), save(), setTab(), setLyrics(),
//   exportSong(), remove(), file(), peaks() }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as mc from './makechart.mjs';
import { chartToMidi } from './midiwrite.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === 'win32';
const STEPS = ['decode', 'stems', 'beats', 'drums', 'vocalpitch', 'lyrics', 'words', 'basspitch', 'onsets', 'sections', 'chart'];
const STEP_LABEL = { decode: 'Reading the audio', stems: 'Separating the instruments', beats: 'Finding the beats and bars', drums: 'Charting the drums',
  vocalpitch: 'Following the singer\'s pitch', lyrics: 'Finding the lyrics', words: 'Placing the words', basspitch: 'Following the bass',
  onsets: 'Finding note starts', sections: 'Finding the sections', chart: 'Writing the chart' };
const NEEDS = { stems: ['decode'], beats: ['decode'], drums: ['stems'], vocalpitch: ['stems'], lyrics: ['decode'], words: ['stems', 'lyrics'],
  basspitch: ['stems'], onsets: ['stems'], sections: ['beats'], chart: ['beats', 'drums', 'vocalpitch', 'words', 'basspitch', 'onsets', 'sections'] };
const PY_STEPS = new Set(['stems', 'beats', 'drums', 'vocalpitch', 'words', 'basspitch', 'onsets', 'sections']);
const STEMS = ['drums', 'bass', 'vocals', 'guitar', 'piano', 'other'];
// the stems as YARG names them in a song folder
const STEM_OUT = { drums: 'drums', bass: 'bass', vocals: 'vocals', guitar: 'guitar', piano: 'keys', other: 'song' };
const PACKAGES = ['demucs', 'beat_this', 'torchcrepe', 'openai-whisper', 'pyphen', 'soundfile', 'scipy', 'imageio-ffmpeg'];
const AUDIO_EXT = /\.(mp3|m4a|aac|flac|wav|ogg|opus|wma|aiff?)$/i;

const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120);

export function createMake({ dataDir, log, broadcast, library, tabs, songsFolder, version = '' }) {
  const root = path.join(dataDir, 'make');
  fs.mkdirSync(root, { recursive: true });
  const TOOLS = process.env.YARGDASH_TOOLS || path.join(os.homedir(), '.yargdash', 'chart-tools');
  const VENV = path.join(TOOLS, 'venv');
  const PY = IS_WIN ? path.join(VENV, 'Scripts', 'python.exe') : path.join(VENV, 'bin', 'python');

  // ---------------------------------------------------------------- the tools
  const tools = { state: 'unknown', python: '', have: {}, device: '', ffmpeg: '', error: '', log: [] };
  const sendTools = () => broadcast({ type: 'make', tools: toolsInfo() });
  const toolsInfo = () => ({ ...tools, log: tools.log.slice(-40), dir: TOOLS });

  // our scripts next to the environment (the app's own copies sit inside its archive, where Python can't read them)
  function scripts() {
    fs.mkdirSync(TOOLS, { recursive: true });
    for (const f of ['maketools.py', 'makedrums.json', 'makebass.json', 'makeguitar.json']) {
      const src = fs.readFileSync(path.join(HERE, f));
      const dst = path.join(TOOLS, f);
      let same = false;
      try { same = fs.readFileSync(dst).equals(src); } catch {}
      if (!same) fs.writeFileSync(dst, src);
    }
    return path.join(TOOLS, 'maketools.py');
  }
  const run = (cmd, args, opts = {}) => new Promise((resolve) => {
    execFile(cmd, args, { timeout: 120000, maxBuffer: 1 << 24, ...opts }, (e, out, err) => resolve({ ok: !e, out: String(out || ''), err: String(err || e?.message || '') }));
  });
  async function findFfmpeg() {
    const names = IS_WIN ? ['ffmpeg.exe'] : ['ffmpeg'];
    const dirs = [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
    for (const d of dirs) for (const n of names) { const p = path.join(d, n); if (d && fs.existsSync(p)) return p; }
    if (fs.existsSync(PY)) {
      const r = await run(PY, ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']);
      if (r.ok && r.out.trim() && fs.existsSync(r.out.trim())) return r.out.trim();
    }
    return '';
  }
  async function checkTools() {
    if (tools.state === 'installing') return toolsInfo();
    tools.ffmpeg = await findFfmpeg();
    if (!fs.existsSync(PY)) { Object.assign(tools, { state: 'missing', python: '', have: {}, device: '' }); return toolsInfo(); }
    const r = await run(PY, [scripts(), 'check']);
    try {
      const j = JSON.parse(r.out.trim().split('\n').pop());
      const ok = ['demucs', 'beat_this', 'torchcrepe', 'whisper', 'pyphen', 'soundfile', 'torch'].every((m) => j.have[m]);
      Object.assign(tools, { state: ok && tools.ffmpeg ? 'ready' : 'missing', python: j.python, have: j.have, device: j.device, error: tools.ffmpeg ? '' : 'ffmpeg wasn\'t found' });
    } catch { Object.assign(tools, { state: 'broken', error: (r.err || r.out).trim().split('\n').pop() || 'the Python environment doesn\'t start' }); }
    return toolsInfo();
  }
  // a Python 3.9-3.13 to make the environment from
  async function basePython() {
    const cands = IS_WIN ? [['py', ['-3.12']], ['py', ['-3.11']], ['py', ['-3.10']], ['py', ['-3']], ['python', []]]
      : [['python3.12', []], ['python3.11', []], ['python3.10', []], ['python3', []], ['/opt/homebrew/bin/python3', []], ['/usr/local/bin/python3', []], ['/usr/bin/python3', []]];
    for (const [cmd, pre] of cands) {
      const r = await run(cmd, [...pre, '-c', 'import sys;print("%d.%d" % sys.version_info[:2])'], { timeout: 15000 });
      const v = r.ok && r.out.trim().match(/^3\.(\d+)$/);
      if (v && +v[1] >= 9 && +v[1] <= 13) return { cmd, pre, version: r.out.trim() };
    }
    return null;
  }
  function stream(cmd, args, onLine, opts = {}) {
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { ...opts, env: { ...process.env, PYTHONUNBUFFERED: '1', ...(opts.env || {}) } });
      let buf = '';
      const feed = (d) => { buf += d; const parts = buf.split(/\r?\n|\r/); buf = parts.pop(); for (const l of parts) if (l.trim()) onLine(l); };
      p.stdout.on('data', feed); p.stderr.on('data', feed);
      p.on('error', (e) => resolve({ code: -1, error: e.message }));
      p.on('close', (code) => { if (buf.trim()) onLine(buf); resolve({ code }); });
      if (opts.onSpawn) opts.onSpawn(p);
    });
  }
  async function installTools() {
    if (tools.state === 'installing') return toolsInfo();
    tools.state = 'installing'; tools.error = ''; tools.log = [];
    const say = (l) => { tools.log.push(l); if (tools.log.length > 400) tools.log.splice(0, 100); sendTools(); };
    sendTools();
    (async () => {
      try {
        if (!fs.existsSync(PY)) {
          const base = await basePython();
          if (!base) throw new Error('Python 3.9–3.13 is needed to install the chart tools: install it from python.org (or Homebrew), then try again.');
          say(`Making the chart tools' environment with Python ${base.version}…`);
          fs.mkdirSync(TOOLS, { recursive: true });
          const r = await stream(base.cmd, [...base.pre, '-m', 'venv', '--system-site-packages', VENV], say);
          if (r.code !== 0) throw new Error('Couldn\'t make the Python environment');
        }
        say('Installing Demucs, Beat This!, CREPE and Whisper (this can take a while: PyTorch alone is large)…');
        await stream(PY, ['-m', 'pip', 'install', '-U', 'pip'], say);
        const r = await stream(PY, ['-m', 'pip', 'install', ...PACKAGES], say);
        if (r.code !== 0) throw new Error('pip couldn\'t install everything: see the lines above');
        tools.state = 'unknown';
        await checkTools();
        say(tools.state === 'ready' ? 'The chart tools are ready.' : `Installed, but: ${tools.error || 'something is still missing'}`);
      } catch (e) {
        tools.state = 'broken'; tools.error = e.message; say(e.message);
      }
      sendTools();
    })();
    return toolsInfo();
  }

  // ---------------------------------------------------------------- projects
  const dirOf = (id) => path.join(root, String(id).replace(/[^a-z0-9]/gi, ''));
  const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJson = (f, obj) => { fs.writeFileSync(`${f}.part`, JSON.stringify(obj)); fs.renameSync(`${f}.part`, f); };
  const projOf = (id) => readJson(path.join(dirOf(id), 'project.json'));
  function saveProj(p) { p.updated = Date.now(); writeJson(path.join(dirOf(p.id), 'project.json'), p); }
  const summary = (p) => ({ id: p.id, meta: p.meta, created: p.created, updated: p.updated, steps: p.steps, exported: p.exported || null,
    art: !!p.art, tab: p.tab || null, busy: running?.id === p.id ? running.step : queue.some((q) => q.id === p.id) ? 'queued' : null });
  const send = (p) => broadcast({ type: 'make', project: summary(p) });

  function list() {
    const out = [];
    for (const d of fs.readdirSync(root)) { const p = projOf(d); if (p) out.push(summary(p)); }
    return out.sort((a, b) => b.updated - a.updated);
  }

  // a new project from an audio file: name the file had, its bytes
  async function create(fileName, buf) {
    if (!AUDIO_EXT.test(fileName)) throw new Error('That isn\'t an audio file yargDash can read (mp3, m4a, flac, wav, ogg, opus…)');
    const id = crypto.randomBytes(6).toString('hex');
    const dir = dirOf(id);
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
    const ext = path.extname(fileName).toLowerCase();
    fs.writeFileSync(path.join(dir, `source${ext}`), buf);
    // a first guess at the name from the file name: "Artist - Title"
    const base = path.basename(fileName, ext).replace(/_/g, ' ');
    const [artist, name] = base.includes(' - ') ? base.split(' - ', 2).map((x) => x.trim()) : ['', base.trim()];
    const p = { id, created: Date.now(), updated: Date.now(), source: `source${ext}`, sourceName: fileName,
      meta: { name, artist, album: '', genre: '', year: '', charter: '' }, steps: {}, tab: null, lyrics: null, exported: null };
    saveProj(p);
    log(`Make: new chart project ${id} from ${fileName}`);
    send(p);
    // (nothing runs yet: the tab and lyrics can be given first, then Start)
    return summary(p);
  }
  const started = (p) => Object.keys(p.steps || {}).length > 0;
  // the lyrics LRCLIB has for the song, to look at before starting (nothing is kept)
  async function findLyrics(id) {
    const p = projOf(id);
    if (!p) throw new Error('no such project');
    return (await lrclib(p.meta, p.duration || 0)) || null;
  }
  function get(id) {
    const p = projOf(id);
    if (!p) return null;
    const dir = dirOf(id), w = (f) => readJson(path.join(dir, 'work', f));
    return {
      ...summary(p), lyrics: p.lyrics, duration: p.duration || 0, tabInfo: p.tabInfo || null,
      chart: readJson(path.join(dir, 'chart.json')),
      analysis: {
        beats: w('beats.json'), drums: w('drums.json'), sections: w('sections.json'), words: w('words.json'),
        vocalpitch: thin(w('vocalpitch.json')), basspitch: thin(w('basspitch.json')),
      },
      stems: STEMS.filter((s) => fs.existsSync(path.join(dir, 'work', 'play', `${s}.opus`))),
    };
  }
  // a pitch track every 20 ms is plenty to draw
  const thin = (p) => (p ? { hop: p.hop * 2, midi: p.midi.filter((_, i) => i % 2 === 0) } : null);

  function remove(id) {
    if (running?.id === id) running.proc?.kill();
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].id === id) queue.splice(i, 1);
    fs.rmSync(dirOf(id), { recursive: true, force: true });
    broadcast({ type: 'make', removed: id });
    return true;
  }
  function save(id, { chart, meta }) {
    const p = projOf(id);
    if (!p) throw new Error('no such project');
    if (meta) {
      const was = `${p.meta.artist}|${p.meta.name}`;
      p.meta = { ...p.meta, ...pick(meta, ['name', 'artist', 'album', 'genre', 'year', 'charter']) };
      saveProj(p); send(p);
      // renamed: the tab goes with it (it's found by the song's name and artist)
      if (p.tab && p.meta.name && was !== `${p.meta.artist}|${p.meta.name}`) {
        clearTimeout(retab[id]);
        retab[id] = setTimeout(() => fileTab(id).catch((e) => log(`Make: tab: ${e.message}`)), 1500);
      }
    }
    if (chart) { chart.edited = Date.now(); writeJson(path.join(dirOf(id), 'chart.json'), chart); }
    return true;
  }
  // the project's tab, filed in the tab library under the song's name and artist as they are now (so the song sent
  // to YARG has it in the Tab and Keys views): from the project's own copy, else the library's file
  const retab = {};
  async function fileTab(id) {
    const p = projOf(id);
    if (!p?.tab || !p.meta.name) return null;
    const mine = p.tab.copy && path.join(dirOf(id), p.tab.copy), lib = path.join(dataDir, 'tabs', p.tab.file || '');
    const buf = mine && fs.existsSync(mine) ? fs.readFileSync(mine) : p.tab.file && fs.existsSync(lib) ? fs.readFileSync(lib) : null;
    if (!buf) { log(`Make: ${p.meta.name}: its tab file is gone`); return null; }
    const now = { name: p.meta.name, artist: p.meta.artist }, was = p.tab.as;
    const file = await tabs.upload(p.tab.name || p.tab.file, buf, now);
    // the copy filed under the song's old name: taken away (only when it's the file this project put there)
    if (was && `${was.artist}|${was.name}` !== `${now.artist}|${now.name}` && p.tab.file && p.tab.file !== file && tabs.fileFor(was) === p.tab.file) tabs.remove(was);
    const q = projOf(id);
    if (!q) return file;
    q.tab = { ...q.tab, file, as: now };
    if (!q.tab.copy) { q.tab.copy = `tab${path.extname(p.tab.name || p.tab.file).toLowerCase()}`; fs.writeFileSync(path.join(dirOf(id), q.tab.copy), buf); }
    saveProj(q); send(q);
    return file;
  }
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => typeof o[k] === 'string').map((k) => [k, o[k].slice(0, 200)]));

  // a Guitar Pro tab for the song (kept in the tab library under the song's name, so the finished song has it too)
  async function setTab(id, fileName, buf) {
    const p = projOf(id);
    if (!p) throw new Error('no such project');
    const file = await tabs.upload(fileName, buf, { name: p.meta.name, artist: p.meta.artist });
    // (and a copy kept with the project: the tab library files it under the song's name, which can still change)
    const copy = `tab${path.extname(fileName).toLowerCase()}`;
    fs.writeFileSync(path.join(dirOf(id), copy), buf);
    p.tab = { file, name: fileName, copy, as: { name: p.meta.name, artist: p.meta.artist } };
    saveProj(p);
    send(p);
    if (p.steps.chart?.state === 'done') enqueue(id, ['chart'], true, { only: ['drums', 'guitar', 'bass', 'keys'] });
    return summary(p);
  }
  function setLyrics(id, text) {
    const p = projOf(id);
    if (!p) throw new Error('no such project');
    p.lyrics = text?.trim() ? { text: text.trim().slice(0, 20000), from: 'you' } : null;
    saveProj(p);
    if (started(p)) enqueue(id, ['words', 'chart'], true, { only: ['vocals', 'sections'] });
    else send(p);
    return summary(p);
  }

  // ---------------------------------------------------------------- running the steps
  const queue = []; // { id, steps, force, opts }
  let running = null; // { id, step, proc }
  function enqueue(id, steps, force, opts = {}) {
    const ordered = STEPS.filter((s) => steps.includes(s));
    const q = queue.find((x) => x.id === id);
    if (q) { q.steps = STEPS.filter((s) => q.steps.includes(s) || ordered.includes(s)); q.force = q.force || force; Object.assign(q.opts, opts); }
    else queue.push({ id, steps: ordered, force, opts });
    const p = projOf(id);
    if (p) send(p);
    pump();
  }
  async function pump() {
    if (running || !queue.length) return;
    const job = queue[0];
    const p = projOf(job.id);
    if (!p) { queue.shift(); return pump(); }
    const step = job.steps.find((s) => job.force || p.steps[s]?.state !== 'done');
    if (!step) { queue.shift(); send(p); return pump(); }
    // a step whose inputs aren't there: those first
    const missing = (NEEDS[step] || []).filter((s) => p.steps[s]?.state !== 'done');
    if (missing.length && missing.some((s) => p.steps[s]?.state === 'failed')) {
      p.steps[step] = { state: 'failed', error: `needs ${missing.map((s) => STEP_LABEL[s].toLowerCase()).join(', ')} first` };
      saveProj(p); job.steps = job.steps.filter((s) => s !== step); send(p); return pump();
    }
    if (missing.length) { job.steps = STEPS.filter((s) => missing.includes(s) || job.steps.includes(s)); return pump(); }
    running = { id: p.id, step, proc: null };
    p.steps[step] = { state: 'running', progress: 0, text: STEP_LABEL[step] };
    saveProj(p); send(p);
    const t0 = Date.now();
    try {
      await doStep(p, step, job.opts);
      const q = projOf(p.id);
      if (q) { q.steps[step] = { state: 'done', at: Date.now(), secs: Math.round((Date.now() - t0) / 1000) }; Object.assign(q, p.patch || {}); saveProj(q); send(q); }
    } catch (e) {
      log(`Make: ${p.meta.artist} - ${p.meta.name}: ${step} failed: ${e.message}`);
      const q = projOf(p.id);
      if (q) { q.steps[step] = { state: 'failed', error: e.message }; saveProj(q); send(q); }
      // the steps that needed it can't go on
      job.steps = job.steps.filter((s) => s !== step && !(NEEDS[s] || []).includes(step));
    }
    job.steps = job.steps.filter((s) => s !== step);
    if (!job.steps.length) queue.shift();
    running = null;
    setImmediate(pump);
  }
  const progressOf = (p, step) => (f, text) => {
    const q = projOf(p.id);
    if (!q) return;
    q.steps[step] = { state: 'running', progress: Math.round(f * 1000) / 1000, text: text || STEP_LABEL[step] };
    writeJson(path.join(dirOf(p.id), 'project.json'), q);
    send(q);
  };
  async function py(p, step, args) {
    if (tools.state !== 'ready') await checkTools();
    if (tools.state !== 'ready') throw new Error('The chart tools aren\'t installed: install them first (Make → Chart tools)');
    const prog = progressOf(p, step);
    let err = '';
    const tail = [];
    const r = await stream(PY, [scripts(), ...args], (l) => {
      const m = l.match(/^@progress ([\d.]+) ?(.*)$/);
      if (m) prog(Number(m[1]), m[2]);
      else if (l.startsWith('@error ')) err = l.slice(7);
      else { tail.push(l); if (tail.length > 20) tail.shift(); }
    }, { cwd: TOOLS, onSpawn: (proc) => { if (running) running.proc = proc; } });
    if (r.code !== 0) throw new Error(err || r.error || tail.pop() || `stopped (${r.code})`);
  }
  async function ffmpeg(args) {
    if (!tools.ffmpeg) tools.ffmpeg = await findFfmpeg();
    if (!tools.ffmpeg) throw new Error('ffmpeg wasn\'t found: install it (or the chart tools, which bring one)');
    const r = await run(tools.ffmpeg, ['-v', 'error', '-y', ...args], { timeout: 15 * 60000 });
    if (!r.ok) throw new Error(`ffmpeg: ${r.err.trim().split('\n').pop()}`);
    return r;
  }

  async function doStep(p, step, opts) {
    const dir = dirOf(p.id), W = (f) => path.join(dir, 'work', f);
    const prog = progressOf(p, step);
    switch (step) {
      case 'decode': {
        const src = path.join(dir, p.source);
        await ffmpeg(['-i', src, '-map', '0:a:0', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', W('mix.wav')]);
        // tags and cover art
        const probe = tools.ffmpeg.replace(/ffmpeg(\.exe)?$/i, IS_WIN ? 'ffprobe.exe' : 'ffprobe');
        let tags = {}, duration = 0;
        if (fs.existsSync(probe)) {
          const r = await run(probe, ['-v', 'quiet', '-print_format', 'json', '-show_format', src]);
          try { const j = JSON.parse(r.out); duration = Number(j.format.duration) || 0; tags = Object.fromEntries(Object.entries(j.format.tags || {}).map(([k, v]) => [k.toLowerCase(), String(v)])); } catch {}
        }
        if (!duration) duration = wavSeconds(W('mix.wav'));
        const meta = { ...p.meta };
        if (tags.title) meta.name = tags.title;
        if (tags.artist || tags.album_artist) meta.artist = tags.artist || tags.album_artist;
        if (tags.album) meta.album = tags.album;
        if (tags.genre) meta.genre = tags.genre;
        if (tags.date || tags.year) meta.year = String(tags.date || tags.year).slice(0, 4);
        let art = null;
        try { await ffmpeg(['-i', src, '-an', '-frames:v', '1', '-vf', 'scale=512:512:force_original_aspect_ratio=decrease', path.join(dir, 'cover.jpg')]); art = 'cover.jpg'; } catch {}
        p.patch = { meta, duration, art };
        Object.assign(p, p.patch);
        await peaksOf(W('mix.wav'), W('peaks_mix.json'));
        return;
      }
      case 'stems': {
        await py(p, step, ['stems', W('mix.wav'), W('stems')]);
        prog(0.98, 'Making the stems playable');
        fs.mkdirSync(W('play'), { recursive: true });
        for (const s of STEMS) {
          await ffmpeg(['-i', W(`stems/${s}.wav`), '-c:a', 'libopus', '-b:a', '160k', W(`play/${s}.opus`)]);
          await peaksOf(W(`stems/${s}.wav`), W(`peaks_${s}.json`));
        }
        return;
      }
      case 'beats': return py(p, step, ['beats', W('mix.wav'), W('beats.json')]);
      case 'drums': return py(p, step, ['drums', W('stems/drums.wav'), W('drums.json')]);
      case 'vocalpitch': return py(p, step, ['pitch', W('stems/vocals.wav'), W('vocalpitch.json'), '65', '1000']);
      case 'basspitch': await py(p, step, ['pitch', W('stems/bass.wav'), W('basspitch.json'), '33', '400']); return py(p, step, ['bassnotes', W('stems/bass.wav'), W('bassnotes.json')]);
      case 'onsets': {
        for (const [k, s] of [['guitar', 'guitar'], ['bass', 'bass'], ['keys', 'piano']]) await py(p, step, ['onsets', W(`stems/${s}.wav`), W(`onsets_${k}.json`)]);
        // the notes guitar and keys play (for charting them when there's no tab)
        await py(p, step, ['guitarnotes', W('stems/guitar.wav'), W('guitarnotes.json'), '0.3', W('mix.wav')]);
        return py(p, step, ['guitarnotes', W('stems/piano.wav'), W('keysnotes.json'), '0.4', W('mix.wav')]);
      }
      case 'sections': return py(p, step, ['sections', W('mix.wav'), W('beats.json'), W('sections.json')]);
      case 'lyrics': {
        const cur = projOf(p.id);
        if (cur.lyrics?.from === 'you') return;
        const found = await lrclib(cur.meta, cur.duration).catch((e) => { log(`Make: LRCLIB: ${e.message}`); return null; });
        p.patch = { lyrics: found };
        return;
      }
      case 'words': {
        const cur = projOf(p.id);
        const text = cur.lyrics?.text || '';
        fs.writeFileSync(W('lyrics.txt'), text);
        return py(p, step, ['words', W('stems/vocals.wav'), W('words.json'), W('lyrics.txt'), 'small']);
      }
      case 'chart': return buildChart(p, opts);
    }
  }

  // ---------------------------------------------------------------- lyrics from LRCLIB (lrclib.net, free, open)
  async function lrclib(meta, duration) {
    if (!meta.name) return null;
    const q = new URLSearchParams({ track_name: meta.name, artist_name: meta.artist || '' });
    if (meta.album) q.set('album_name', meta.album);
    if (duration) q.set('duration', String(Math.round(duration)));
    const headers = { 'User-Agent': `yargDash/${version}` };
    let r = await fetch(`https://lrclib.net/api/get?${q}`, { headers, signal: AbortSignal.timeout(15000) });
    let j = r.ok ? await r.json() : null;
    if (!j?.plainLyrics) {
      r = await fetch(`https://lrclib.net/api/search?${new URLSearchParams({ q: `${meta.artist || ''} ${meta.name}`.trim() })}`, { headers, signal: AbortSignal.timeout(15000) });
      const list = r.ok ? await r.json() : [];
      j = (list || []).filter((x) => x.plainLyrics).sort((a, b) => (duration ? Math.abs((a.duration || 0) - duration) - Math.abs((b.duration || 0) - duration) : 0))[0] || null;
    }
    if (!j?.plainLyrics) return null;
    return { text: j.plainLyrics.trim(), from: 'lrclib', synced: j.syncedLyrics || null };
  }

  // ---------------------------------------------------------------- the chart
  async function buildChart(p, opts = {}) {
    const cur = projOf(p.id);
    const dir = dirOf(p.id), W = (f) => readJson(path.join(dir, 'work', f));
    const beats = W('beats.json');
    if (!beats) throw new Error('no beats yet');
    const old = readJson(path.join(dir, 'chart.json'));
    const only = opts.only || null; // regenerate just these parts (keeping the rest as edited)
    // (Beat This! hears the beat about 12 ms after Rock Band charts put it: measured on six Harmonix songs)
    const grid = old && only ? old.grid : mc.buildGrid(beats.beats.map((t) => t - 0.012), beats.downbeats.map((t) => t - 0.012), cur.duration || 0);
    const chart = old && only ? old : { version: 1, grid, sections: [], parts: {}, vocals: { notes: [], phrases: [] }, meta: {} };
    const want = (k) => !only || only.includes(k);
    const notes = {};
    const report = [];

    // the tab, laid on the song (lined up by its drums against the drums heard, else its guitar / bass / keys)
    const audioHits = W('drums.json')?.hits || [];
    let tab = null;
    if (['drums', 'guitar', 'bass', 'keys'].some(want) && cur.tab) {
      const chartData = {
        beats: grid.beats.map((t, i) => [t, grid.down[i] ? 0 : 1]),
        onsets: { guitar: W('onsets_guitar.json')?.onsets || [], bass: W('onsets_bass.json')?.onsets || [], keys: W('onsets_keys.json')?.onsets || [],
          drums: [...new Set(audioHits.filter((h) => h[1] === 'kick' || h[1] === 'snare').map((h) => h[0]))].sort((a, b) => a - b) },
      };
      tab = await tabs.layFor({ name: cur.meta.name, artist: cur.meta.artist }, chartData).catch((e) => { log(`Make: tab: ${e.message}`); return null; });
    }
    const vocalName = /vocal|\bvoc\b|voice|vox|sing|choir/i;
    const bestTrack = (kind) => (tab?.tracks || []).filter((t) => t.kind === kind && !vocalName.test(t.name) && t.notes.length).sort((a, b) => b.notes.length - a.notes.length)[0] || null;
    const tabInfo = tab ? { match: tab.match, offset: tab.offset, used: {} } : null;
    // drums: the tab's drum track where it agrees with what's heard, else what's heard
    if (want('drums')) {
      const td = bestTrack('drums');
      if (td) {
        const m = mc.mergeDrumSources(grid, mc.hitsFromTab(td.notes), audioHits);
        notes.drums = mc.drumsFromHits(grid, m.hits);
        tabInfo.used.drums = `${td.name} (${m.tabBars} bars from the tab, ${m.audioBars} from the audio)`;
        report.push(`drums: ${notes.drums.length} notes (tab ${m.tabBars} bars, audio ${m.audioBars})`);
      } else {
        notes.drums = mc.drumsFromHits(grid, audioHits);
        report.push(`drums: ${notes.drums.length} notes`);
      }
    }
    for (const kind of ['guitar', 'bass']) {
      if (!want(kind)) continue;
      const t = bestTrack(kind);
      if (t) { notes[kind] = mc.fiveFromEvents(grid, stringEvents(t), { kind }); tabInfo.used[kind] = t.name; report.push(`${kind}: ${notes[kind].length} notes from the tab's ${t.name}`); }
      else if (kind === 'guitar') {
        const gn = W('guitarnotes.json');
        if (gn?.notes?.length && (gn.level ?? 0) > -20) { notes.guitar = mc.fiveFromEvents(grid, mc.guitarEvents(grid, gn.notes), { kind: 'guitar' }); report.push(`guitar: ${notes.guitar.length} notes from the audio`); }
      } else if (kind === 'bass') {
        const bp = W('basspitch.json');
        if (bp) { notes.bass = mc.fiveFromEvents(grid, mc.bassEvents(bp, W('bassnotes.json')?.starts || W('onsets_bass.json')?.onsets), { kind: 'bass' }); report.push(`bass: ${notes.bass.length} notes from the audio`); }
      }
    }
    if (want('keys')) {
      const t = bestTrack('keys');
      if (t) { notes.keys = mc.fiveFromEvents(grid, keyEvents(t), { kind: 'keys' }); tabInfo.used.keys = t.name; report.push(`keys: ${notes.keys.length} notes from the tab's ${t.name}`); }
      else {
        const kn = W('keysnotes.json');
        if (kn?.notes?.length && (kn.level ?? -99) > -20) { notes.keys = mc.fiveFromEvents(grid, mc.guitarEvents(grid, kn.notes, { chords: false }), { kind: 'keys' }); report.push(`keys: ${notes.keys.length} notes from the audio`); }
      }
    }
    for (const [k, ex] of Object.entries(notes)) {
      if (!ex.length) { delete chart.parts[k]; continue; }
      const diffs = Object.fromEntries(mc.DIFFS.map((d) => [d, k === 'drums' ? mc.reduceDrums(ex, d) : mc.reduceFive(ex, d, k)]));
      chart.parts[k] = { diffs, star: mc.autoStar(grid, ex), solo: [] };
    }
    // vocals
    if (want('vocals')) {
      const words = W('words.json')?.words || [];
      const lines = (cur.lyrics?.text || '').split(/\r?\n/).map((l) => l.replace(/\[.*?\]|\(.*?\)/g, '').trim()).filter(Boolean);
      const placed = lines.length ? mc.alignLyrics(words, lines, mc.roughSyllables) : words.map((w) => ({ ...w, line: null }));
      // words that came with Whisper's syllable split keep it
      const heardSyl = new Map(words.map((w) => [w.w.toLowerCase().replace(/[^a-z']/g, ''), w.syl]));
      for (const w of placed) { const s = heardSyl.get(w.w.toLowerCase().replace(/[^a-z']/g, '')); if (s && s.join('').length >= w.w.replace(/[^A-Za-z']/g, '').length - 1) w.syl = s.length > 1 ? splitLike(w.w, s) : [w.w]; }
      chart.vocals = mc.vocalsFrom(grid, placed, W('vocalpitch.json'));
      report.push(`vocals: ${chart.vocals.notes.length} notes in ${chart.vocals.phrases.length} phrases`);
    }
    if (want('sections')) chart.sections = mc.nameSections(grid, W('sections.json'), chart.vocals);
    chart.grid = grid;
    chart.generated = Date.now();
    writeJson(path.join(dir, 'chart.json'), chart);
    const patch = { tabInfo: tabInfo || (only ? cur.tabInfo : null) };
    p.patch = patch;
    log(`Make: ${cur.meta.artist} - ${cur.meta.name}: ${report.join(', ') || 'nothing new'}`);
  }
  // a word in the lyrics' spelling, cut where Whisper's syllables were
  function splitLike(word, syl) {
    const out = []; let at = 0;
    for (let k = 0; k < syl.length; k++) {
      const n = syl[k].length;
      out.push(k === syl.length - 1 ? word.slice(at) : word.slice(at, at + n));
      at += n;
    }
    return out.filter(Boolean);
  }
  // a tab's strings and frets -> [t, dur, [midi], flags] (ties extend the note before; dead notes are left out)
  function stringEvents(t) {
    const TIE = 64, MUTED = 1, HAMMER = 16, TAP = 256;
    const out = [];
    for (const [time, dur, s, fret, flags] of t.notes) {
      if (flags & MUTED) continue;
      const pitch = (t.tuning[s] ?? 40) + fret + (t.capo || 0);
      if (flags & TIE) { const prev = [...out].reverse().find((e) => e[2].includes(pitch)); if (prev) { prev[1] = Math.max(prev[1], time + dur - prev[0]); continue; } }
      out.push([time, dur, [pitch], (flags & HAMMER ? mc.F.HOPO : 0) | (flags & TAP ? mc.F.TAP : 0)]);
    }
    return out;
  }
  const keyEvents = (t) => t.notes.map(([time, dur, pitch]) => [time, dur, [pitch], 0]);

  // ---------------------------------------------------------------- export: a song folder in YARG's songs
  async function exportSong(id) {
    const p = projOf(id);
    if (!p) throw new Error('no such project');
    const chart = readJson(path.join(dirOf(id), 'chart.json'));
    if (!chart) throw new Error('There\'s no chart yet');
    if (!p.meta.name) throw new Error('Give the song a name first');
    const folder = songsFolder();
    if (!folder) throw new Error('YARG has no song folder to put it in: add one in YARG (Settings → Songs)');
    const dir = path.join(folder, safeName(`${p.meta.artist || 'Unknown'} - ${p.meta.name} (yargDash)`));
    fs.mkdirSync(dir, { recursive: true });
    const work = path.join(dirOf(id), 'work');
    chart.meta = { ...p.meta };
    const last = Math.max(0, ...Object.values(chart.parts).flatMap((pt) => mc.DIFFS.map((d) => { const n = pt.diffs[d]; return n?.length ? n[n.length - 1][0] + n[n.length - 1][1] : 0; })),
      ...chart.vocals.notes.map((n) => n[0] + n[1]));
    chart.endTick = Math.max(mc.tickAt(chart.grid, Math.max(0, (p.duration || 0) - 0.5)), last + mc.RES);
    fs.writeFileSync(path.join(dir, 'notes.mid'), chartToMidi(chart));
    for (const s of STEMS) {
      const src = path.join(work, 'play', `${s}.opus`);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, `${STEM_OUT[s]}.opus`));
    }
    if (p.art && fs.existsSync(path.join(dirOf(id), p.art))) fs.copyFileSync(path.join(dirOf(id), p.art), path.join(dir, 'album.jpg'));
    const tier = (k) => mc.tierOf(chart.grid, chart.parts[k]?.diffs?.expert, k);
    const chorus = chart.sections.find(([, n]) => /chorus/i.test(n));
    const ini = {
      name: p.meta.name, artist: p.meta.artist, album: p.meta.album, genre: p.meta.genre, year: p.meta.year,
      charter: `${p.meta.charter ? `${p.meta.charter}, ` : ''}yargDash`,
      song_length: Math.round((p.duration || 0) * 1000), delay: 0,
      preview_start_time: chorus ? Math.round(mc.secAt(chart.grid, chorus[0]) * 1000) : '',
      diff_guitar: tier('guitar'), diff_bass: tier('bass'), diff_drums: tier('drums'), diff_drums_real: tier('drums'), diff_keys: tier('keys'),
      diff_vocals: chart.vocals.notes.length ? mc.tierOf(chart.grid, chart.vocals.notes, 'vocals') : -1,
      pro_drums: 'True', loading_phrase: 'Charted with yargDash',
    };
    fs.writeFileSync(path.join(dir, 'song.ini'), `[song]\r\n${Object.entries(ini).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k} = ${v}`).join('\r\n')}\r\n`);
    p.exported = { folder: dir, at: Date.now() };
    saveProj(p);
    if (p.tab) { clearTimeout(retab[id]); await fileTab(id).catch((e) => log(`Make: tab: ${e.message}`)); }
    send(p);
    log(`Make: exported ${p.meta.artist} - ${p.meta.name} to ${dir}`);
    library.rescan('a chart was made');
    return { folder: dir };
  }

  // ---------------------------------------------------------------- audio for the editor
  // one of a project's files: source / a stem to play / cover art -> { file, type } or null
  function file(id, what) {
    const dir = dirOf(id);
    if (what === 'cover') { const f = path.join(dir, 'cover.jpg'); return fs.existsSync(f) ? { file: f, type: 'image/jpeg' } : null; }
    if (STEMS.includes(what)) { const f = path.join(dir, 'work', 'play', `${what}.opus`); return fs.existsSync(f) ? { file: f, type: 'audio/ogg' } : null; }
    if (what === 'mix') { const p = projOf(id); const f = p && path.join(dir, p.source); return f && fs.existsSync(f) ? { file: f, type: 'audio/mpeg' } : null; }
    return null;
  }
  const peaks = (id, which) => readJson(path.join(dirOf(id), 'work', `peaks_${which}.json`));

  // a waveform: the loudest sample in each 10 ms (a WAV the decode/stems step wrote: 16-bit, or float from Demucs)
  async function peaksOf(wav, out) {
    const fd = fs.openSync(wav, 'r');
    try {
      const head = Buffer.alloc(4096);
      fs.readSync(fd, head, 0, 4096, 0);
      let pos = 12, fmt = null, dataAt = 0, dataLen = 0;
      while (pos < 4088) {
        const id = head.toString('ascii', pos, pos + 4), len = head.readUInt32LE(pos + 4);
        if (id === 'fmt ') fmt = { tag: head.readUInt16LE(pos + 8), ch: head.readUInt16LE(pos + 10), rate: head.readUInt32LE(pos + 12), bits: head.readUInt16LE(pos + 22) };
        if (id === 'data') { dataAt = pos + 8; dataLen = len; break; }
        pos += 8 + len + (len & 1);
      }
      if (!fmt || !dataAt) return;
      const bps = (fmt.bits / 8) * fmt.ch, per = Math.round(fmt.rate / 100);
      const total = Math.floor(Math.min(dataLen, fs.fstatSync(fd).size - dataAt) / bps);
      const outArr = new Uint8Array(Math.ceil(total / per));
      const chunk = Buffer.alloc(per * bps * 1000);
      for (let f = 0; f < total; f += per * 1000) {
        const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, (total - f) * bps), dataAt + f * bps);
        const frames = Math.floor(n / bps);
        for (let k = 0; k < frames; k += per) {
          let mx = 0;
          for (let j = k; j < Math.min(frames, k + per); j++) {
            const o = j * bps;
            const v = fmt.tag === 3 ? Math.abs(chunk.readFloatLE(o)) : Math.abs(fmt.bits === 16 ? chunk.readInt16LE(o) / 32768 : chunk.readInt32LE(o) / 2147483648);
            if (v > mx) mx = v;
          }
          outArr[(f + k) / per | 0] = Math.min(255, Math.round(Math.sqrt(mx) * 255));
        }
      }
      writeJson(out, { hop: 0.01, peaks: Buffer.from(outArr).toString('base64') });
    } finally { fs.closeSync(fd); }
  }
  function wavSeconds(wav) {
    try { const st = fs.statSync(wav); return (st.size - 44) / (44100 * 4); } catch { return 0; }
  }

  // projects left half-way by a restart: carry on
  for (const s of list()) if (Object.values(s.steps || {}).some((x) => x.state === 'running')) enqueue(s.id, STEPS, false);
  checkTools().then(sendTools);

  return {
    tools: () => toolsInfo(), checkTools, installTools,
    list, create, get, remove, save, setTab, setLyrics, findLyrics, exportSong, file, peaks,
    run: (id, steps, force = true, opts = {}) => { if (!projOf(id)) throw new Error('no such project'); enqueue(id, steps?.length ? steps : STEPS, force, opts); return true; },
    stop: (id) => { for (let i = queue.length - 1; i >= 0; i--) if (queue[i].id === id) queue.splice(i, 1); if (running?.id === id) running.proc?.kill(); return true; },
    STEPS, STEP_LABEL,
  };
}
