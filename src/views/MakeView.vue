<script setup>
// Make a chart: drop in a song's audio (and its Guitar Pro tab if you have one); yargDash listens to it (stems, beats,
// drums, vocals, bass, sections) and writes a chart, which you finish in the editor and send to YARG's songs.
// #make lists the projects; #make/<id> is one project's editor.
import { ref, computed, onActivated } from 'vue';
import { route } from '../lib/router.js';
import { make, loadMake, newProject, deleteProject, installTools, checkTools, STEPS, STEP_LABEL, fileUrl } from '../lib/make.js';
import MakeEditor from '../components/make/MakeEditor.vue';

const err = ref('');
const over = ref(false);
const picker = ref(null);
onActivated(() => loadMake());
loadMake();

const tools = computed(() => make.tools || { state: 'unknown' });
const ready = computed(() => tools.value.state === 'ready');
const open = (id) => { location.hash = `#make/${id}`; };

async function add(files) {
  err.value = '';
  const f = [...(files || [])].find((x) => /\.(mp3|m4a|aac|flac|wav|ogg|opus|wma|aiff?)$/i.test(x.name));
  if (!f) { err.value = 'Drop a song\'s audio file (mp3, m4a, flac, wav, ogg…)'; return; }
  try { const p = await newProject(f); open(p.id); } catch (e) { err.value = e.message; }
}
const drop = (e) => { over.value = false; add(e.dataTransfer?.files); };
async function remove(p) {
  if (!confirm(`Delete the chart project for “${p.meta.name || 'this song'}”? (A song you already sent to YARG stays.)`)) return;
  try { await deleteProject(p.id); } catch (e) { err.value = e.message; }
}

function stateOf(p) {
  const s = p.steps || {};
  const run = STEPS.find((k) => s[k]?.state === 'running');
  if (run) return { kind: 'run', text: `${s[run].text || STEP_LABEL[run]}${s[run].progress ? ` · ${Math.round(s[run].progress * 100)}%` : ''}` };
  const failed = STEPS.filter((k) => s[k]?.state === 'failed');
  if (failed.length) return { kind: 'fail', text: `${STEP_LABEL[failed[0]]}: ${s[failed[0]].error}` };
  if (p.busy === 'queued') return { kind: 'run', text: 'Waiting its turn…' };
  if (s.chart?.state === 'done') return { kind: 'ok', text: p.exported ? `In YARG's songs · ${new Date(p.exported.at).toLocaleDateString()}` : 'Chart ready to edit' };
  return { kind: 'idle', text: Object.keys(s).length ? 'Stopped' : 'Not started: add a tab and lyrics, then Start' };
}
const dot = (p, k) => p.steps?.[k]?.state || 'todo';
const pct = (p) => Math.round((STEPS.filter((k) => p.steps?.[k]?.state === 'done').length / STEPS.length) * 100);
</script>

<template>
  <MakeEditor v-if="route.project" :id="route.project" :key="route.project" />
  <div v-else class="make" @dragover.prevent="over = true" @dragleave.self="over = false" @drop.prevent="drop">
    <div class="head">
      <h1>Make a chart</h1>
      <p class="lead">Give yargDash a song's audio and it listens for the beat, the drums, the bass, the singer's notes and words, and the song's sections, and writes a chart for YARG. Add the song's <b>Guitar Pro tab</b> and guitar, bass and keys are charted from its real notes. Then fix it up in the editor and send it to YARG.</p>
    </div>

    <div v-if="make.error" class="msg bad">{{ make.error }}</div>

    <!-- the chart tools -->
    <section v-if="make.loaded && !ready" class="card tools">
      <div class="row">
        <div>
          <h2>Chart tools</h2>
          <p v-if="tools.state === 'installing'">Installing… this takes a few minutes (PyTorch and the listening models are large, about 2 GB).</p>
          <p v-else-if="tools.state === 'broken'" class="bad">{{ tools.error }}</p>
          <p v-else>The listening is done by a few open-source tools (Demucs, Beat This!, CREPE, Whisper) in their own Python environment on this computer. They need installing once (about 2 GB).<span v-if="tools.error"> <b>{{ tools.error }}</b></span></p>
          <p class="small">Goes in <code>{{ tools.dir }}</code>. Needs Python 3.9–3.13{{ tools.ffmpeg ? '' : ' and ffmpeg (the install brings one if you have none)' }}.</p>
        </div>
        <div class="btns">
          <button class="primary" :disabled="tools.state === 'installing'" @click="installTools().catch((e) => (err = e.message))">{{ tools.state === 'installing' ? 'Installing…' : tools.state === 'broken' ? 'Try again' : 'Install the chart tools' }}</button>
          <button @click="checkTools()">Check again</button>
        </div>
      </div>
      <pre v-if="tools.log?.length" class="log">{{ tools.log.join('\n') }}</pre>
    </section>
    <section v-else-if="ready" class="ready small">Chart tools ready · Python {{ tools.python }} · listening on the {{ tools.device === 'mps' ? 'Apple GPU' : tools.device === 'cuda' ? 'NVIDIA GPU' : 'CPU (slower)' }}</section>

    <!-- a new song -->
    <div class="drop" :class="{ over }" @click="picker.click()">
      <input ref="picker" type="file" accept="audio/*,.mp3,.m4a,.flac,.wav,.ogg,.opus" hidden @change="add($event.target.files); $event.target.value = ''" />
      <template v-if="make.uploading">Sending {{ make.uploading.name }}… {{ Math.round((make.uploading.loaded / (make.uploading.total || 1)) * 100) }}%</template>
      <template v-else><b>＋ New chart</b><span>Drop a song's audio here, or click to pick one</span></template>
    </div>
    <div v-if="err" class="msg bad">{{ err }}</div>

    <div class="list">
      <div v-for="p in make.projects" :key="p.id" class="proj" @click="open(p.id)">
        <div class="art"><img v-if="p.art" :src="fileUrl(p.id, 'cover')" alt="" /><span v-else>♪</span></div>
        <div class="info">
          <div class="name">{{ p.meta.name || 'Untitled' }}</div>
          <div class="artist">{{ p.meta.artist || 'Unknown artist' }}<span v-if="p.tab"> · tab</span></div>
          <div class="dots" :title="STEPS.map((k) => `${STEP_LABEL[k]}: ${dot(p, k)}`).join('\n')">
            <i v-for="k in STEPS" :key="k" :class="dot(p, k)" />
            <span>{{ pct(p) }}%</span>
          </div>
          <div class="state" :class="stateOf(p).kind">{{ stateOf(p).text }}</div>
        </div>
        <button class="x" title="Delete this project" @click.stop="remove(p)">✕</button>
      </div>
      <p v-if="make.loaded && !make.projects.length" class="empty">No charts yet.</p>
    </div>
  </div>
</template>

<style scoped>
.make { height: 100%; overflow-y: auto; padding: 4px 2px 40px; display: flex; flex-direction: column; gap: 14px; max-width: 1100px; margin: 0 auto; width: 100%; }
h1 { margin: 0 0 6px; font-size: 22px; }
h2 { margin: 0 0 6px; font-size: 16px; }
.lead { margin: 0; color: var(--muted); max-width: 780px; line-height: 1.45; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; }
.tools .row { display: flex; gap: 16px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; }
.tools p { margin: 4px 0; color: var(--muted); max-width: 640px; }
.btns { display: flex; gap: 8px; }
button { height: 36px; padding: 0 14px; border-radius: 9px; border: 1px solid var(--line); background: var(--btn); color: var(--text); font-weight: 600; }
button.primary { background: #3dd6c622; border-color: #3dd6c688; color: var(--accent); }
.log { margin: 10px 0 0; max-height: 220px; overflow: auto; background: var(--groove); border-radius: 8px; padding: 8px 10px; font-size: 11px; color: #9aa5b1; white-space: pre-wrap; }
.ready { color: var(--ok); }
.small { font-size: 12px; }
.bad { color: #ff7a6e; }
.msg { padding: 8px 12px; border-radius: 10px; background: #2a1414; }
.drop { border: 2px dashed var(--line); border-radius: 14px; padding: 22px; display: flex; flex-direction: column; align-items: center; gap: 4px; cursor: pointer; color: var(--muted); transition: border-color .15s, background .15s; }
.drop b { color: var(--text); font-size: 16px; }
.drop:hover, .drop.over { border-color: var(--accent); background: #3dd6c60d; }
.list { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 10px; }
.proj { position: relative; display: flex; gap: 12px; padding: 10px; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; cursor: pointer; }
.proj:hover { border-color: #3a424e; }
.art { width: 76px; height: 76px; flex: none; border-radius: 8px; overflow: hidden; background: var(--panel-2); display: grid; place-items: center; color: var(--muted); font-size: 26px; }
.art img { width: 100%; height: 100%; object-fit: cover; }
.info { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.name { font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding-right: 24px; }
.artist { color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dots { display: flex; gap: 3px; align-items: center; margin-top: 2px; }
.dots i { width: 14px; height: 5px; border-radius: 3px; background: #2a303a; }
.dots i.done { background: var(--ok); }
.dots i.running { background: var(--accent); animation: pulse 1s infinite alternate; }
.dots i.failed { background: #ff5a4a; }
.dots span { margin-left: 6px; font-size: 11px; color: var(--muted); }
@keyframes pulse { from { opacity: .4; } to { opacity: 1; } }
.state { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.state.run { color: var(--accent); }
.state.fail { color: #ff7a6e; }
.state.ok { color: var(--ok); }
.x { position: absolute; top: 6px; right: 6px; height: 24px; width: 24px; padding: 0; border: 0; background: transparent; color: var(--muted); }
.x:hover { color: #ff7a6e; }
.empty { color: var(--muted); }
</style>
