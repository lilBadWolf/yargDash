<script setup>
// One chart project: the song's details and how far the listening got, and the chart editor (MakeTimeline) with a
// player for its stems. Edits are saved as you go (and can be undone); "Send to YARG" writes the song folder.
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, markRaw, nextTick } from 'vue';
import { make, fetchProject, fetchPeaks, saveProject, setLyrics, findLyrics, startProject, runSteps, stopProject, exportProject, uploadTab, createPlayer, fileUrl, STEPS, STEP_LABEL } from '../../lib/make.js';
import { RES, F, D, DIFFS, secAt, tickAt, reduceFive, reduceDrums, barsOf } from '../../../server/makechart.mjs';
import MakeTimeline from './MakeTimeline.vue';
import MakeHighway from './MakeHighway.vue';

const props = defineProps({ id: String });
const proj = ref(null), chart = ref(null), err = ref(''), note = ref('');
const peaks = reactive({});
const player = createPlayer();
const tl = ref(null);
const sel = reactive({ set: markRaw(new Set()), n: 0 });
const ui = reactive({ part: 'drums', diff: 'expert', tool: 'notes', snap: 4, help: false, lyricsOpen: false, lyricsText: '', lyric: null, lyricText: '', info: false, preview: true });
const version = ref(0);
// before the first run: the tab and lyrics to start with
const setup = reactive({ lyrics: '', touched: false, finding: false, found: '', starting: false });

// ---------------------------------------------------------------- loading
let loadedGen = 0;
async function load(keepView = false) {
  try {
    const p = await fetchProject(props.id);
    proj.value = p;
    if (!setup.touched) setup.lyrics = p.lyrics?.text || '';
    if (p.chart && (!chart.value || p.chart.generated !== loadedGen || !keepView)) {
      chart.value = markRaw(p.chart);
      loadedGen = p.chart.generated;
      history.length = 0; future.length = 0; sel.set.clear();
      if (!chart.value.parts[ui.part] && ui.part !== 'vocals') ui.part = ['drums', 'guitar', 'bass', 'keys'].find((k) => chart.value.parts[k]) || 'vocals';
    }
    const stems = p.stems || [];
    if (!player.st.stems.length || player.st.stems.length !== (stems.length || 1)) player.load(props.id, stems);
    for (const w of ['mix', ...stems]) if (!peaks[w]) fetchPeaks(props.id, w).then((x) => { if (x) peaks[w] = markRaw(x); });
    version.value++;
  } catch (e) { err.value = e.message; }
}
onMounted(() => load());
const live = computed(() => make.projects.find((p) => p.id === props.id) || proj.value);
// the server finished a step: fetch what's new (the chart when it was (re)written)
watch(() => live.value && JSON.stringify(live.value.steps), (now, before) => {
  if (!now || now === before) return;
  const s = live.value.steps;
  const chartDone = s.chart?.state === 'done' && s.chart.at !== proj.value?.steps?.chart?.at;
  const stemsDone = s.stems?.state === 'done' && proj.value?.steps?.stems?.state !== 'done';
  if (chartDone || stemsDone || STEPS.some((k) => s[k]?.state === 'done' && proj.value?.steps?.[k]?.state !== 'done')) load(true);
});

// ---------------------------------------------------------------- what's being edited
const PARTS = [['drums', 'Drums'], ['guitar', 'Guitar'], ['bass', 'Bass'], ['keys', 'Keys'], ['vocals', 'Vocals']];
const count = (k) => { void version.value; const c = chart.value; if (!c) return 0; return k === 'vocals' ? c.vocals.notes.length : c.parts[k]?.diffs?.expert?.length || 0; };
const stemFor = computed(() => ({ drums: 'drums', guitar: 'guitar', bass: 'bass', keys: 'piano', vocals: 'vocals' }[ui.part]));
const wave = computed(() => peaks[stemFor.value] || peaks.mix || null);
const hits = computed(() => proj.value?.analysis?.drums?.hits || null);
const pitch = computed(() => proj.value?.analysis?.vocalpitch || null);
watch(() => [ui.part, ui.diff], () => { sel.set.clear(); sel.n++; });

// what the metronome and note ticks click on
const clickData = computed(() => {
  void version.value;
  const c = chart.value;
  if (!c) return { beats: [], notes: [] };
  const beats = c.grid.beats.map((t, i) => [t, c.grid.down[i]]);
  const ns = ui.part === 'vocals' ? c.vocals.notes : c.parts[ui.part]?.diffs?.[ui.diff] || [];
  const notes = [...new Set(ns.map((n) => n[0]))].map((tk) => secAt(c.grid, tk));
  return { beats, notes };
});
player.setEvents(() => clickData.value);

// ---------------------------------------------------------------- undo, saving
const history = [], future = [];
let dirty = false, saveTimer = 0;
function changed(what) {
  history.push(JSON.stringify(chart.value));
  if (history.length > 200) history.shift();
  future.length = 0;
  note.value = what || '';
  touch();
}
function touch() { dirty = true; version.value++; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 1200); }
async function flush() {
  clearTimeout(saveTimer);
  if (!dirty || !chart.value) return;
  dirty = false;
  try { await saveProject(props.id, { chart: chart.value }); } catch (e) { err.value = `Not saved: ${e.message}`; dirty = true; }
}
function undo() { if (!history.length) return; future.push(JSON.stringify(chart.value)); chart.value = markRaw(JSON.parse(history.pop())); sel.set.clear(); touch(); }
function redo() { if (!future.length) return; history.push(JSON.stringify(chart.value)); chart.value = markRaw(JSON.parse(future.pop())); sel.set.clear(); touch(); }
const onSelect = () => { sel.n++; touch(); };
const canUndo = computed(() => version.value >= 0 && history.length > 0);
const canRedo = computed(() => version.value >= 0 && future.length > 0);

// ---------------------------------------------------------------- editing commands
const notes = () => (ui.part === 'vocals' ? chart.value.vocals.notes : (partOf().diffs[ui.diff] ||= []));
function partOf() { return (chart.value.parts[ui.part] ||= { diffs: { expert: [], hard: [], medium: [], easy: [] }, star: [], solo: [] }); }
const selected = () => notes().filter((n) => sel.set.has(n));
const snapT = (tick) => (ui.snap > 0 ? Math.round(tick / (RES / ui.snap)) * (RES / ui.snap) : tick);
function delSel() {
  const s = selected(); if (!s.length) return;
  changed('Delete');
  const ns = notes(); for (const n of s) ns.splice(ns.indexOf(n), 1);
  sel.set.clear();
}
function toggleAt(lane, tick) {
  if (ui.part === 'vocals') return;
  const ns = notes(), have = ns.find((n) => n[0] === tick && n[2] === lane);
  changed('Note');
  if (have) ns.splice(ns.indexOf(have), 1);
  else { const n = [tick, 0, lane, ui.part === 'drums' && lane >= 2 ? D.CYM : 0]; ns.push(n); ns.sort((a, b) => a[0] - b[0] || a[2] - b[2]); }
}
function flagSel(fn, what) { const s = selected(); if (!s.length) return; changed(what); for (const n of s) fn(n); }
function spanSel() { const s = selected(); if (!s.length) return null; return [Math.min(...s.map((n) => n[0])), Math.max(...s.map((n) => n[0] + Math.max(n[1], 1)))]; }
function toggleSpan(list, what) {
  const sp = spanSel(); if (!sp) return;
  changed(what);
  const i = list.findIndex(([a, l]) => a <= sp[1] && a + l >= sp[0]);
  if (i >= 0) list.splice(i, 1); else { list.push([sp[0], sp[1] - sp[0]]); list.sort((a, b) => a[0] - b[0]); }
}
function nudge(dTick, dRow) {
  const s = selected(); if (!s.length) return false;
  changed('Move');
  for (const n of s) {
    n[0] = Math.max(0, n[0] + dTick);
    if (dRow && ui.part === 'vocals') { if (n[2]) n[2] = Math.max(36, Math.min(84, n[2] + dRow)); }
    else if (dRow && n[2] !== 5) {
      const order = ui.part === 'drums' ? [1, 2, 3, 4, 0] : [0, 1, 2, 3, 4];
      n[2] = order[Math.max(0, Math.min(4, order.indexOf(n[2]) + dRow))];
    }
  }
  notes().sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  return true;
}
let clip = null;
function copy() { const s = selected(); if (!s.length) return; const a = Math.min(...s.map((n) => n[0])); clip = { part: ui.part, notes: s.map((n) => [n[0] - a, ...n.slice(1)]) }; note.value = `Copied ${s.length}`; }
function paste() {
  if (!clip || (clip.part === 'vocals') !== (ui.part === 'vocals')) return;
  changed('Paste');
  const at = snapT(tickAt(chart.value.grid, player.st.t)), ns = notes();
  sel.set.clear();
  for (const n of clip.notes) { const m = [n[0] + at, ...n.slice(1)]; ns.push(m); sel.set.add(m); }
  ns.sort((a, b) => a[0] - b[0] || (ui.part === 'vocals' ? 0 : a[2] - b[2]));
}
function rebuildEasier() {
  const p = chart.value.parts[ui.part]; if (!p?.diffs.expert?.length) return;
  if (!confirm('Rebuild Hard, Medium and Easy from Expert? (What you changed in them is replaced.)')) return;
  changed('Rebuild easier');
  for (const d of DIFFS.slice(1)) p.diffs[d] = ui.part === 'drums' ? reduceDrums(p.diffs.expert, d) : reduceFive(p.diffs.expert, d, ui.part);
}
async function recharge(part) {
  const names = { drums: 'the drums', guitar: 'the guitar', bass: 'the bass', keys: 'the keys', vocals: 'the vocals' };
  if (!confirm(`Chart ${names[part]} again from the audio${proj.value?.tab && part !== 'vocals' ? ' and the tab' : ''} (with the beat grid as it is now)? What you changed in ${names[part]} is replaced.`)) return;
  changed(`Re-chart ${part}`);
  await flush();
  await runSteps(props.id, ['chart'], [part, ...(part === 'vocals' ? ['sections'] : [])]).catch((e) => (err.value = e.message));
}
// tempo tools (the beat tracker sometimes hears twice or half the real tempo, or the bars a beat off)
function keepTimes(change) {
  const c = chart.value, g = c.grid, items = [];
  const take = (arr, len) => { for (const n of arr) items.push([n, secAt(g, n[0]), len ? secAt(g, n[0] + n[1]) : null]); };
  for (const p of Object.values(c.parts)) { for (const ns of Object.values(p.diffs)) take(ns, true); take(p.star, true); take(p.solo, true); }
  take(c.vocals.notes, true); take(c.vocals.phrases, true); take(c.sections, false);
  change(g);
  for (const [n, s, e] of items) { n[0] = Math.max(0, tickAt(g, s)); if (e !== null) n[1] = Math.max(0, tickAt(g, e) - n[0]); }
}
function doubleTempo() {
  changed('Double tempo');
  keepTimes((g) => { const b = [], d = []; g.beats.forEach((t, i) => { b.push(t); d.push(g.down[i]); if (i + 1 < g.beats.length) { b.push(Math.round(((t + g.beats[i + 1]) / 2) * 10000) / 10000); d.push(false); } }); g.beats = b; g.down = d; });
}
function halfTempo() {
  changed('Half tempo');
  keepTimes((g) => { g.beats = g.beats.filter((_, i) => i % 2 === 0); g.down = g.down.filter((_, i) => i % 2 === 0).map((x, i, a) => x || false); });
}
function shiftBars(d) {
  changed('Move bar lines');
  const g = chart.value.grid, n = g.down.length;
  g.down = g.down.map((_, i) => g.down[(i - d + n) % n]);
}
function setBeatsPerBar() {
  const n = Number(prompt('Beats in each bar, from the playhead on', '4'));
  if (!(n >= 1 && n <= 16)) return;
  changed('Beats per bar');
  const g = chart.value.grid, from = Math.max(0, Math.round(tickAt(g, player.st.t) / RES));
  let k = from; while (k > 0 && !g.down[k]) k--;
  for (let i = k; i < g.down.length; i++) g.down[i] = (i - k) % n === 0;
}

// vocals
function editLyric(n) { ui.lyric = n; ui.lyricText = n[3].replace(/#$/, ''); nextTick(() => document.getElementById('lyric-in')?.select()); }
function saveLyric(next) {
  const n = ui.lyric; if (!n) return;
  changed('Lyric');
  const spoken = n[2] === 0;
  n[3] = ui.lyricText.trim() === '' ? '?' : `${ui.lyricText.trim()}${spoken && !ui.lyricText.endsWith('#') ? '#' : ''}`;
  if (next) { const ns = chart.value.vocals.notes; const i = ns.indexOf(n); const m = ns.slice(i + 1).find((x) => x[3] !== '+'); if (m) { sel.set.clear(); sel.set.add(m); editLyric(m); tl.value?.centre(secAt(chart.value.grid, m[0])); return; } }
  ui.lyric = null;
}
function phraseSel() {
  const sp = spanSel(); if (!sp) return;
  changed('Phrase');
  const ph = chart.value.vocals.phrases;
  for (let i = ph.length - 1; i >= 0; i--) if (ph[i][0] < sp[1] && ph[i][0] + ph[i][1] > sp[0]) ph.splice(i, 1);
  ph.push([Math.max(0, sp[0] - RES / 8), sp[1] - sp[0] + RES / 4]); ph.sort((a, b) => a[0] - b[0]);
}
function spokenSel() {
  flagSel((n) => {
    if (n[2] === 0) { // back to sung: the pitch the singer was at
      const pt = pitch.value, t = secAt(chart.value.grid, n[0]), e = secAt(chart.value.grid, n[0] + n[1]);
      const v = pt ? pt.midi.slice(Math.floor(t / pt.hop), Math.ceil(e / pt.hop)).filter((x) => x > 0) : [];
      n[2] = v.length ? Math.round(v.sort((a, b) => a - b)[v.length >> 1]) : 60; n[3] = n[3].replace(/#$/, '');
    } else { n[2] = 0; if (!n[3].endsWith('#') && n[3] !== '+') n[3] += '#'; }
  }, 'Spoken');
}

// ---------------------------------------------------------------- keys
function key(e) {
  if (!chart.value || e.target.closest?.('input, textarea, select')) return;
  const mod = e.metaKey || e.ctrlKey, k = e.key;
  const g = chart.value.grid;
  const step = RES / Math.max(1, ui.snap);
  const at = () => snapT(tickAt(g, player.st.t));
  let done = true;
  if (k === ' ') { if (!player.st.playing) tl.value?.follow(true); player.toggle(); }
  else if (mod && k.toLowerCase() === 'z') e.shiftKey ? redo() : undo();
  else if (mod && k.toLowerCase() === 'y') redo();
  else if (mod && k.toLowerCase() === 'a') { for (const n of notes()) sel.set.add(n); sel.n++; }
  else if (mod && k.toLowerCase() === 'c') copy();
  else if (mod && k.toLowerCase() === 'v') paste();
  else if (mod && k.toLowerCase() === 's') flush();
  else if (k === 'Delete' || k === 'Backspace') delSel();
  else if (k === 'Escape') { sel.set.clear(); sel.n++; ui.lyric = null; }
  else if (/^[1-5]$/.test(k) && !mod) toggleAt(Number(k) - 1, at());
  else if (k === 'ArrowLeft' || k === 'ArrowRight') { const d = (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? RES : step); if (!nudge(d, 0)) player.seek(secAt(g, Math.max(0, at() + d))); }
  else if (k === 'ArrowUp' || k === 'ArrowDown') nudge(0, ui.part === 'vocals' ? (k === 'ArrowUp' ? 1 : -1) : (k === 'ArrowUp' ? -1 : 1));
  else if (k === '[') tl.value?.zoom(1 / 1.4);
  else if (k === ']') tl.value?.zoom(1.4);
  else if (k === 'Home') player.seek(0);
  else if (k.toLowerCase() === 'h' && ui.part !== 'drums' && ui.part !== 'vocals') flagSel((n) => { n[3] = n[3] & F.HOPO ? (n[3] & ~F.HOPO) | F.STRUM : n[3] & F.STRUM ? n[3] & ~F.STRUM : n[3] | F.HOPO; }, 'HOPO');
  else if (k.toLowerCase() === 't' && ui.part !== 'drums' && ui.part !== 'vocals') flagSel((n) => { n[3] ^= F.TAP; }, 'Tap');
  else if (k.toLowerCase() === 'o' && ui.part !== 'drums' && ui.part !== 'vocals') flagSel((n) => { n[2] = n[2] === 5 ? 0 : 5; }, 'Open');
  else if (k.toLowerCase() === 'c' && ui.part === 'drums') flagSel((n) => { if (n[2] >= 2) n[3] ^= D.CYM; }, 'Cymbal');
  else if (k.toLowerCase() === 's' && ui.part !== 'vocals') toggleSpan(partOf().star, 'Star power');
  else if (k.toLowerCase() === 'l' && ui.part !== 'vocals') toggleSpan(partOf().solo, 'Solo');
  else if (k.toLowerCase() === 'p' && ui.part === 'vocals') phraseSel();
  else if (k === '#' && ui.part === 'vocals') spokenSel();
  else if (k === 'Enter' && ui.part === 'vocals') { const s = selected()[0]; if (s) editLyric(s); }
  else if (k === '?') ui.help = !ui.help;
  else done = false;
  if (done) e.preventDefault();
}
const on = () => window.addEventListener('keydown', key);
const off = () => window.removeEventListener('keydown', key);
onMounted(on); onActivated(on);
onDeactivated(() => { off(); player.pause(); flush(); });
onBeforeUnmount(() => { off(); flush(); player.teardown(); });

// ---------------------------------------------------------------- the song, the steps, export
const m = computed(() => live.value?.meta || {});
let metaTimer = 0;
function setMeta(k, v) { proj.value.meta = { ...proj.value.meta, [k]: v }; clearTimeout(metaTimer); metaTimer = setTimeout(() => saveProject(props.id, { meta: proj.value.meta }).catch((e) => (err.value = e.message)), 700); }
// (the name and artist are what the lyrics are looked up by: saved before looking)
async function flushMeta() { if (!metaTimer) return; clearTimeout(metaTimer); metaTimer = 0; await saveProject(props.id, { meta: proj.value.meta }); }
const stepState = (k) => live.value?.steps?.[k] || {};
const running = computed(() => STEPS.find((k) => stepState(k).state === 'running'));
const failed = computed(() => STEPS.filter((k) => stepState(k).state === 'failed'));
const tabPick = ref(null);
async function addTab(files) {
  const f = files?.[0]; if (!f) return;
  try { await flush(); await uploadTab(props.id, f); note.value = notStarted.value ? '' : `Tab added: ${f.name} · charting from it…`; } catch (e) { err.value = e.message; }
}
const notStarted = computed(() => !!live.value && !Object.keys(live.value.steps || {}).length && !live.value.busy);
async function lookLyrics() {
  setup.finding = true; setup.found = ''; err.value = '';
  try { await flushMeta(); const l = await findLyrics(props.id); if (l?.text) { setup.lyrics = l.text; setup.touched = true; setup.found = 'Found on LRCLIB: check they\'re the right song.'; } else setup.found = 'LRCLIB doesn\'t have them: paste them in, or leave it empty for the words to be heard from the vocals.'; }
  catch (e) { err.value = e.message; }
  finally { setup.finding = false; }
}
async function start() {
  setup.starting = true; err.value = '';
  try {
    await flushMeta();
    if (setup.lyrics.trim() !== (proj.value?.lyrics?.text || '')) { await setLyrics(props.id, setup.lyrics); proj.value.lyrics = setup.lyrics.trim() ? { text: setup.lyrics.trim(), from: 'you' } : null; }
    await startProject(props.id);
  } catch (e) { err.value = e.message; }
  finally { setup.starting = false; }
}
function openLyrics() { ui.lyricsText = proj.value?.lyrics?.text || ''; ui.lyricsOpen = true; }
async function saveLyrics() {
  ui.lyricsOpen = false;
  await flush();
  try { await setLyrics(props.id, ui.lyricsText); note.value = 'Placing the words again…'; } catch (e) { err.value = e.message; }
}
const exporting = ref(false);
async function doExport() {
  exporting.value = true; err.value = '';
  try { await flush(); const r = await exportProject(props.id); note.value = `Sent to YARG's songs: ${r.folder}`; await load(true); }
  catch (e) { err.value = e.message; }
  finally { exporting.value = false; }
}
const back = () => { flush(); location.hash = '#make'; };
const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}.${Math.floor((t % 1) * 10)}`;
const barBeat = computed(() => {
  void version.value;
  const c = chart.value; if (!c) return '';
  const tk = tickAt(c.grid, player.st.t), bars = barsOf(c.grid);
  let i = bars.length - 1; while (i > 0 && bars[i].tick > tk) i--;
  return `${i + 1}.${Math.floor((tk - bars[i].tick) / RES) + 1}`;
});
const SNAPS = [[1, '1/4'], [2, '1/8'], [3, '1/8 trip'], [4, '1/16'], [6, '1/16 trip'], [8, '1/32'], [0, 'Off']];
</script>

<template>
  <div class="ed">
    <!-- the song -->
    <div class="top">
      <button class="back" title="All charts" @click="back">‹</button>
      <div class="art"><img v-if="live?.art" :src="fileUrl(id, 'cover')" alt="" /></div>
      <div class="meta">
        <input class="name" :value="m.name" placeholder="Song name" @input="setMeta('name', $event.target.value)" />
        <input class="artist" :value="m.artist" placeholder="Artist" @input="setMeta('artist', $event.target.value)" />
      </div>
      <button class="ghost" @click="ui.info = !ui.info">Details</button>
      <div class="steps">
        <span v-for="k in STEPS" :key="k" class="st" :class="stepState(k).state || 'todo'" :title="stepState(k).error || stepState(k).text || STEP_LABEL[k]"
          @click="stepState(k).state === 'failed' && runSteps(id, [k])">{{ STEP_LABEL[k] }}<b v-if="stepState(k).state === 'running' && stepState(k).progress"> {{ Math.round(stepState(k).progress * 100) }}%</b></span>
        <button v-if="running" class="ghost small" @click="stopProject(id)">Stop</button>
      </div>
      <div class="acts">
        <input ref="tabPick" type="file" accept=".gp,.gpx,.gp5,.gp4,.gp3" hidden @change="addTab($event.target.files); $event.target.value = ''" />
        <button :title="live?.tab ? `Tab: ${live.tab.name}` : 'Add the song\'s Guitar Pro tab: guitar, bass and keys get charted from its notes'" @click="tabPick.click()">{{ live?.tab ? 'Tab ✓' : '+ Tab' }}</button>
        <button @click="openLyrics">Lyrics{{ proj?.lyrics ? ' ✓' : '' }}</button>
        <button class="primary" :disabled="!chart || exporting" @click="doExport">{{ exporting ? 'Sending…' : live?.exported ? 'Send to YARG again' : 'Send to YARG' }}</button>
      </div>
    </div>
    <div v-if="ui.info" class="info">
      <label>Album <input :value="m.album" @input="setMeta('album', $event.target.value)" /></label>
      <label>Year <input :value="m.year" @input="setMeta('year', $event.target.value)" /></label>
      <label>Genre <input :value="m.genre" @input="setMeta('genre', $event.target.value)" /></label>
      <label>Charter <input :value="m.charter" placeholder="you" @input="setMeta('charter', $event.target.value)" /></label>
      <span v-if="proj?.tabInfo" class="small">Tab lined up {{ proj.tabInfo.match != null ? `(${Math.round(proj.tabInfo.match * 100)}% of its notes on the audio's)` : '' }}: {{ Object.entries(proj.tabInfo.used || {}).map(([k, v]) => `${k} from “${v}”`).join(', ') || 'no tracks used' }}</span>
      <span v-if="live?.exported" class="small">In YARG's songs: <code>{{ live.exported.folder }}</code></span>
    </div>
    <div v-if="err" class="msg bad" @click="err = ''">{{ err }}</div>
    <div v-for="k in failed" :key="k" class="msg bad">{{ STEP_LABEL[k] }} failed: {{ stepState(k).error }} <button class="ghost small" @click="runSteps(id, [k])">Try again</button></div>

    <div v-if="!chart && notStarted" class="setup">
      <h3>Before it starts listening</h3>
      <p class="small">Check the song name and artist at the top: the lyrics are looked up by them. Both of these are optional (and can be added later), but they make a better chart.</p>
      <div class="opt">
        <div class="head"><b>Guitar Pro tab</b><button @click="tabPick.click()">{{ live?.tab ? 'Change…' : 'Choose a tab…' }}</button></div>
        <span v-if="live?.tab" class="ok">✓ {{ live.tab.name }}</span>
        <span class="small">Guitar, bass and keys are charted from its notes (the right notes, chords and lanes), and a drum track in it helps place the drum hits. Without one they're charted from what's heard: the timing is close, the lanes and chords are a guess to fix up.</span>
      </div>
      <div class="opt">
        <div class="head"><b>Lyrics</b><button :disabled="setup.finding" @click="lookLyrics">{{ setup.finding ? 'Looking…' : 'Look them up' }}</button></div>
        <span v-if="setup.found" class="small">{{ setup.found }}</span>
        <textarea v-model="setup.lyrics" rows="9" placeholder="Paste the lyrics, one line per sung line. Leave empty and they're looked up (LRCLIB) when it starts." @input="setup.touched = true" />
      </div>
      <div class="go"><button class="primary" :disabled="setup.starting" @click="start">{{ setup.starting ? 'Starting…' : 'Start' }}</button><span class="small">A few minutes for a song. You can leave this page: it carries on.</span></div>
    </div>

    <div v-else-if="!chart" class="wait">
      <div v-if="running">{{ stepState(running).text || STEP_LABEL[running] }}{{ stepState(running).progress ? ` · ${Math.round(stepState(running).progress * 100)}%` : '' }}</div>
      <div v-else-if="live?.busy === 'queued'">Waiting its turn…</div>
      <div v-else-if="!failed.length">Stopped. <button class="primary" @click="startProject(id)">Carry on</button></div>
      <p class="small">The chart appears here when the listening is done (a few minutes for a song). You can leave this page: it carries on.</p>
    </div>

    <template v-else>
      <!-- what to edit -->
      <div class="bar">
        <div class="seg">
          <button v-for="[k, label] in PARTS" :key="k" :class="{ on: ui.part === k }" @click="ui.part = k">{{ label }}<small>{{ count(k) || '–' }}</small></button>
        </div>
        <div v-if="ui.part !== 'vocals'" class="seg">
          <button v-for="d in DIFFS" :key="d" :class="{ on: ui.diff === d }" @click="ui.diff = d">{{ d[0].toUpperCase() + d.slice(1) }}</button>
        </div>
        <div class="seg">
          <button :class="{ on: ui.tool === 'notes' }" @click="ui.tool = 'notes'">Notes</button>
          <button :class="{ on: ui.tool === 'beats' }" title="Fix the beat grid: drag beats onto the waveform" @click="ui.tool = 'beats'">Beats</button>
        </div>
        <label class="snap">Snap <select v-model.number="ui.snap"><option v-for="[v, l] in SNAPS" :key="v" :value="v">{{ l }}</option></select></label>
        <template v-if="ui.tool === 'beats'">
          <button class="ghost small" title="The tracker heard half the tempo" @click="doubleTempo">×2 tempo</button>
          <button class="ghost small" title="The tracker heard twice the tempo" @click="halfTempo">÷2 tempo</button>
          <button class="ghost small" title="Bar lines a beat earlier" @click="shiftBars(-1)">Bars ←</button>
          <button class="ghost small" title="Bar lines a beat later" @click="shiftBars(1)">Bars →</button>
          <button class="ghost small" @click="setBeatsPerBar">Beats per bar…</button>
        </template>
        <template v-else>
          <button v-if="ui.part !== 'vocals' && ui.diff === 'expert'" class="ghost small" @click="rebuildEasier">Rebuild easier from Expert</button>
          <button class="ghost small" @click="recharge(ui.part)">Chart again from the audio</button>
        </template>
        <span class="grow" />
        <span class="note">{{ note }}</span>
        <button class="ghost small" :disabled="!canUndo" title="Undo (⌘Z)" @click="undo">↶</button>
        <button class="ghost small" :disabled="!canRedo" title="Redo (⇧⌘Z)" @click="redo">↷</button>
        <button class="ghost small" :class="{ on: ui.preview }" title="The part as a note highway, as it plays" @click="ui.preview = !ui.preview">Highway</button>
        <button class="ghost small" @click="ui.help = !ui.help">?</button>
      </div>

      <div v-if="ui.part !== 'vocals' && !count(ui.part)" class="hint">
        <template v-if="ui.part === 'guitar' || ui.part === 'keys'">No {{ ui.part }} chart: {{ ui.part === 'keys' ? 'no keys were heard in the song. Add' : 'add' }} the song's <b>Guitar Pro tab</b> (+ Tab, above) and it's charted from the tab's notes, or click in the lanes to place notes yourself.</template>
        <template v-else>Nothing here yet: click in the lanes to place notes, or chart it again from the audio.</template>
      </div>

      <div class="main" :class="{ split: ui.preview && ui.part !== 'vocals' }">
        <MakeHighway v-if="ui.preview && ui.part !== 'vocals'" class="hwy" :chart="chart" :part="ui.part" :diff="ui.diff" :player="player" />
        <MakeTimeline ref="tl" :chart="chart" :part="ui.part" :diff="ui.diff" :tool="ui.tool" :snap="ui.snap" :player="player"
          :peaks="wave" :pitch="ui.part === 'vocals' ? pitch : null" :hits="ui.part === 'drums' ? hits : null" :sel="sel"
          @change="changed" @seek="player.seek" @select="onSelect" @lyric="editLyric" />
        <div v-if="ui.lyric" class="lyricbox">
          Syllable <input id="lyric-in" v-model="ui.lyricText" @keydown.enter.prevent="saveLyric(false)" @keydown.tab.prevent="saveLyric(true)" @keydown.esc="ui.lyric = null" />
          <small>Enter: done · Tab: next note · end a syllable with - when the word goes on · # for spoken · + for a slide</small>
        </div>
        <div v-if="ui.help" class="help" @click="ui.help = false">
          <h3>Editing</h3>
          <p><b>Click</b> a lane: add a note · <b>drag</b> notes to move them · drag a sustain's <b>end</b> to lengthen it · <b>right-click</b>: delete · drag on empty space: select a box (<b>shift</b>: add to it)</p>
          <p><b>1–5</b> a note at the playhead (drums: 1 kick, 2 red, 3 yellow, 4 blue, 5 green; while playing: as you hear them) · <b>Delete</b> · <b>←/→</b> move by the snap (shift: a beat) · <b>↑/↓</b> lane / pitch</p>
          <p><b>H</b> forced HOPO / strum · <b>T</b> tap · <b>O</b> open · <b>C</b> cymbal / tom · <b>S</b> star power · <b>L</b> solo · <b>⌘C/⌘V</b> copy, paste at the playhead · <b>⌘Z</b> undo</p>
          <p>Vocals: click to add a note at that pitch, <b>double-click</b> or <b>Enter</b> to type its syllable (Tab: the next), <b>P</b> a phrase from the selection, <b>#</b> spoken / sung</p>
          <p>Beats tool: drag a beat line onto the beat in the waveform (<b>shift</b>: move all after it too) · <b>alt-click</b>: bar line on/off · double-click: add a beat · right-click: remove</p>
          <p><b>Space</b> play · <b>[ ]</b> zoom (or ⌘ + wheel) · click the bar ruler to move the playhead, double-click it to add a section, click a section to rename it</p>
        </div>
      </div>

      <!-- the player -->
      <div class="transport">
        <button class="play" @click="tl?.follow(true); player.toggle()">{{ player.st.playing ? '❚❚' : '▶' }}</button>
        <span class="time">{{ fmt(player.st.t) }} <small>bar {{ barBeat }}</small></span>
        <label class="spd">Speed <input type="range" min="0.25" max="1" step="0.05" :value="player.st.speed" @input="player.setSpeed(+$event.target.value)" /> {{ Math.round(player.st.speed * 100) }}%</label>
        <button class="tog" :class="{ on: player.st.click }" @click="player.st.click = !player.st.click">Metronome</button>
        <button class="tog" :class="{ on: player.st.ticks }" @click="player.st.ticks = !player.st.ticks">Note ticks</button>
        <span class="grow" />
        <span class="stems">
          <span v-for="(s, i) in player.st.stems" :key="s.name" class="stem" :class="{ muted: s.muted, solo: s.solo }">
            <button @click="player.toggleMute(i)">{{ { piano: 'keys', other: 'rest', mix: 'song' }[s.name] || s.name }}</button><button class="s" title="Solo" @click="player.toggleSolo(i)">S</button>
          </span>
        </span>
        <button class="ghost small" @click="tl?.zoom(1 / 1.4)">−</button><button class="ghost small" @click="tl?.zoom(1.4)">+</button>
      </div>
    </template>

    <div v-if="ui.lyricsOpen" class="modal" @click.self="ui.lyricsOpen = false">
      <div class="box">
        <h3>Lyrics</h3>
        <p class="small">{{ proj?.lyrics?.from === 'lrclib' ? 'Found on LRCLIB.' : proj?.lyrics ? 'Yours.' : 'None found: paste them here.' }} One line per sung line. The words heard in the vocals are matched to these, so the spelling and lines come from here.</p>
        <textarea v-model="ui.lyricsText" rows="18" placeholder="Paste the song's lyrics" />
        <div class="row"><button @click="ui.lyricsOpen = false">Cancel</button><button class="primary" @click="saveLyrics">Save and place the words again</button></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ed { height: 100%; display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.top { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.back { width: 34px; height: 34px; border-radius: 9px; border: 1px solid var(--line); background: var(--btn); color: var(--text); font-size: 20px; padding: 0; }
.art { width: 40px; height: 40px; border-radius: 7px; overflow: hidden; background: var(--panel-2); flex: none; }
.art img { width: 100%; height: 100%; object-fit: cover; }
.meta { display: flex; flex-direction: column; min-width: 180px; }
.meta input { background: transparent; border: 0; color: var(--text); padding: 1px 4px; border-radius: 5px; font: inherit; }
.meta input:hover, .meta input:focus { background: var(--panel); outline: none; }
.meta .name { font-weight: 700; font-size: 15px; }
.meta .artist { color: var(--muted); font-size: 13px; }
.steps { display: flex; gap: 3px; flex-wrap: wrap; align-items: center; flex: 1; min-width: 260px; }
.st { font-size: 10px; font-weight: 700; padding: 3px 6px; border-radius: 6px; background: #1d2229; color: #5c6672; letter-spacing: .02em; }
.st.done { background: #10291c; color: var(--ok); }
.st.running { background: #0e2a28; color: var(--accent); animation: pulse 1s infinite alternate; }
.st.failed { background: #2a1414; color: #ff7a6e; cursor: pointer; }
@keyframes pulse { from { opacity: .55; } to { opacity: 1; } }
.acts { display: flex; gap: 6px; }
button { height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--btn); color: var(--text); font-weight: 600; font-size: 13px; }
button:disabled { opacity: .45; }
button.primary { background: #3dd6c622; border-color: #3dd6c688; color: var(--accent); }
button.ghost { background: transparent; }
button.small { height: 28px; padding: 0 9px; font-size: 12px; }
.info { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; }
.info label { display: flex; gap: 5px; align-items: center; font-size: 12px; color: var(--muted); }
.info input { background: var(--groove); border: 1px solid var(--line); color: var(--text); border-radius: 6px; padding: 4px 6px; width: 130px; }
.small { font-size: 12px; color: var(--muted); }
.msg { padding: 6px 10px; border-radius: 8px; background: #2a1414; font-size: 13px; }
.bad { color: #ff7a6e; }
.wait { flex: 1; display: grid; place-content: center; text-align: center; gap: 6px; font-size: 16px; color: var(--accent); }
.bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.seg { display: flex; gap: 2px; background: var(--panel); border: 1px solid var(--line); padding: 2px; border-radius: 9px; }
.seg button { height: 28px; border: 0; background: transparent; color: var(--muted); padding: 0 10px; display: flex; gap: 5px; align-items: baseline; }
.seg button small { font-size: 10px; opacity: .7; }
.seg button.on { background: var(--btn); color: var(--text); box-shadow: inset 0 -2px 0 #b48cff; }
.snap { font-size: 12px; color: var(--muted); display: flex; gap: 4px; align-items: center; }
.snap select { background: var(--panel); color: var(--text); border: 1px solid var(--line); border-radius: 6px; height: 28px; }
.grow { flex: 1; }
.note { font-size: 12px; color: var(--muted); max-width: 360px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hint { font-size: 13px; color: var(--muted); background: var(--panel); border: 1px dashed var(--line); padding: 6px 10px; border-radius: 8px; }
.main { position: relative; flex: 1; min-height: 240px; display: grid; grid-template-columns: 1fr; }
.main.split { grid-template-columns: 1fr 230px; gap: 8px; }
.main.split .hwy { order: 2; }
button.on { color: var(--accent); border-color: #3dd6c688; }
.lyricbox { position: absolute; left: 70px; bottom: 30px; display: flex; gap: 8px; align-items: center; background: #14171cee; border: 1px solid var(--accent); border-radius: 10px; padding: 6px 10px; font-size: 13px; }
.lyricbox input { background: var(--groove); color: var(--text); border: 1px solid var(--line); border-radius: 6px; padding: 4px 8px; font-size: 15px; width: 160px; }
.lyricbox small { color: var(--muted); }
.help { position: absolute; inset: 20px 40px auto auto; max-width: 620px; background: #14171cf2; border: 1px solid var(--line); border-radius: 12px; padding: 10px 16px; font-size: 13px; line-height: 1.5; }
.help h3 { margin: 4px 0; }
.help p { margin: 6px 0; color: #c9d1db; }
.transport { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.play { width: 44px; height: 36px; font-size: 15px; background: #3dd6c622; border-color: #3dd6c688; color: var(--accent); }
.time { font-variant-numeric: tabular-nums; font-weight: 700; min-width: 120px; }
.time small { color: var(--muted); font-weight: 600; margin-left: 4px; }
.spd { font-size: 12px; color: var(--muted); display: flex; gap: 6px; align-items: center; }
.tog.on { background: #3dd6c622; color: var(--accent); border-color: #3dd6c688; }
.stems { display: flex; gap: 4px; flex-wrap: wrap; }
.stem { display: flex; }
.stem button { height: 28px; font-size: 12px; padding: 0 8px; border-radius: 7px 0 0 7px; }
.stem button.s { border-radius: 0 7px 7px 0; border-left: 0; padding: 0 6px; color: var(--muted); }
.stem.muted button:first-child { color: #ff7a6e; text-decoration: line-through; }
.stem.solo button.s { background: #f5c54233; color: var(--solo); }
.setup { align-self: center; width: min(680px, 100%); display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 14px; background: var(--panel); overflow: auto; }
.setup h3 { margin: 0; }
.setup p { margin: 0; }
.setup .opt { display: flex; flex-direction: column; gap: 5px; padding: 10px 12px; border-radius: 10px; background: var(--panel-2); }
.setup .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.setup .ok { color: var(--accent); font-size: 13px; }
.setup textarea { background: var(--groove); color: var(--text); border: 1px solid var(--line); border-radius: 8px; padding: 8px; font: 13px/1.4 inherit; resize: vertical; }
.setup .go { display: flex; align-items: center; gap: 12px; }
.setup .go .primary { font-size: 15px; padding: 8px 26px; }
.modal { position: fixed; inset: 0; background: #000a; display: grid; place-items: center; z-index: 50; }
.modal .box { width: min(640px, 92vw); background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.modal h3 { margin: 0; }
.modal textarea { background: var(--groove); color: var(--text); border: 1px solid var(--line); border-radius: 8px; padding: 8px; font: 13px/1.4 inherit; resize: vertical; }
.modal .row { display: flex; gap: 8px; justify-content: flex-end; }
</style>
