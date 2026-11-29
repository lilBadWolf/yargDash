<script setup>
// The chart editor's timeline: time runs left to right. From the top: bars and sections, the waveform of the part's
// stem, then the part (five frets / drum pads / a piano roll for vocals over the singer's pitch), then star power and
// solos (vocals: phrases). Drawn on a canvas each frame while shown.
//
// Mouse (tool "notes"): click a lane to add a note (on the snap), click a note to select it (shift: add to the
// selection), drag notes to move them (across lanes / pitches too), drag a sustain's end (or a vocal note's right edge)
// to lengthen it, drag on empty space to select a box, right-click a note to delete it. Double-click a vocal note to
// type its syllable. Tool "beats": drag a beat line to where the beat is in the waveform (shift: move every beat
// after it too), alt-click one to make it (or stop it being) a bar's first beat, double-click to add a beat, right-click
// to remove one. Sections: double-click the ruler to add one, drag its flag, click it to rename, right-click to remove.
// Wheel scrolls, ctrl/⌘ + wheel zooms, click the ruler to move the playhead.
import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue';
import { RES, F, D, secAt, tickAt } from '../../../server/makechart.mjs';

const props = defineProps({
  chart: Object, part: String, diff: String, tool: String, snap: Number,
  player: Object, peaks: Object, pitch: Object, hits: Array, sel: Object,
});
const emit = defineEmits(['change', 'seek', 'lyric', 'select']);

const FRET = ['#3ec34b', '#e5413b', '#f2d02c', '#3a8df0', '#f39a2a'];
const PAD = ['#f08a24', '#e5413b', '#f2d02c', '#3a8df0', '#3ec34b']; // kick, red, yellow, blue, green
const OPEN = '#b45cf0', STAR = '#8ff0ff', GUT = 64;
const view = { start: -0.5, pps: 160, follow: true };
const canvas = ref(null), box = ref(null);
let raf = 0, W = 0, H = 0, layout = null;
let drag = null, hover = null;

const x = (t) => (t - view.start) * view.pps + GUT;
const tAt = (px) => (px - GUT) / view.pps + view.start;
const tx = (tick) => x(secAt(props.chart.grid, tick));
const tickX = (px) => tickAt(props.chart.grid, tAt(px));
const snapT = (tick) => (props.snap > 0 ? Math.round(tick / (RES / props.snap)) * (RES / props.snap) : Math.round(tick / 10) * 10);
const isVocals = () => props.part === 'vocals';
const isDrums = () => props.part === 'drums';
function notesNow() {
  const c = props.chart;
  if (!c) return [];
  if (isVocals()) return c.vocals.notes;
  return c.parts[props.part]?.diffs?.[props.diff] || [];
}
const lowerBound = (a, tick) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m][0] < tick) lo = m + 1; else hi = m; } return lo; };

// rows: five frets top to bottom green…orange; drums red, yellow, blue, green, then the kick; vocals by pitch
function rows() {
  const top = 22 + 58 + 8, bottom = H - 26;
  if (isVocals()) {
    const ns = props.chart.vocals.notes.filter((n) => n[2] > 0);
    let lo = Math.min(...ns.map((n) => n[2]), 60), hi = Math.max(...ns.map((n) => n[2]), 67);
    lo = Math.max(36, lo - 3); hi = Math.min(84, hi + 3);
    const talkH = 16, rh = (bottom - top - talkH) / (hi - lo + 1);
    return { top, bottom, lo, hi, rh, talkY: bottom - talkH, y: (p) => (p > 0 ? top + (hi - p) * rh : bottom - talkH), h: (p) => (p > 0 ? rh : talkH) };
  }
  const n = 5, rh = Math.min(40, (bottom - top) / n);
  const order = isDrums() ? [1, 2, 3, 4, 0] : [0, 1, 2, 3, 4];
  const yOf = (lane) => top + order.indexOf(lane === 5 ? 2 : lane) * rh;
  return { top, bottom: top + rh * n, rh, order, y: yOf, laneAt: (py) => { const i = Math.floor((py - top) / rh); return i >= 0 && i < n ? order[i] : null; } };
}

function draw() {
  raf = requestAnimationFrame(draw);
  const cv = canvas.value, el = box.value;
  if (!cv || !el || !props.chart) return;
  W = el.clientWidth; H = el.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const now = props.player.st.t;
  if (props.player.st.playing && view.follow && !drag) {
    const want = now - (W - GUT) * 0.3 / view.pps;
    if (Math.abs(view.start - want) > 0.001) view.start = want;
  }
  const t0 = tAt(GUT), t1 = tAt(W);
  const grid = props.chart.grid;
  ctx.fillStyle = '#0d1014'; ctx.fillRect(0, 0, W, H);
  layout = rows();
  const L = layout;

  // waveform
  const wy = 22, wh = 58;
  ctx.fillStyle = '#11151b'; ctx.fillRect(GUT, wy, W - GUT, wh);
  if (props.peaks?.peaks) {
    const pk = props.peaks.peaks, hop = props.peaks.hop;
    ctx.fillStyle = '#3dd6c655';
    for (let px = GUT; px < W; px++) {
      const a = Math.floor(tAt(px) / hop), b = Math.max(a + 1, Math.floor(tAt(px + 1) / hop));
      let m = 0; for (let i = Math.max(0, a); i < Math.min(pk.length, b); i++) if (pk[i] > m) m = pk[i];
      const h = (m / 255) * (wh - 4);
      ctx.fillRect(px, wy + wh / 2 - h / 2, 1, Math.max(1, h));
    }
  }
  // detected drum hits under the waveform (what the listening found), to check the chart against
  if (isDrums() && props.hits) {
    for (const [ht, kind] of props.hits) {
      if (ht < t0 || ht > t1) continue;
      ctx.fillStyle = kind === 'kick' ? PAD[0] : kind === 'snare' ? PAD[1] : /tom/.test(kind) ? '#9aa5b1' : '#f2d02c';
      ctx.fillRect(x(ht) - 0.5, wy + wh - 6, 1.5, 6);
    }
  }

  // lane backgrounds
  if (isVocals()) {
    for (let p = L.lo; p <= L.hi; p++) { const black = [1, 3, 6, 8, 10].includes(p % 12); ctx.fillStyle = black ? '#0f1217' : '#141920'; ctx.fillRect(GUT, L.y(p), W - GUT, L.rh); }
    ctx.fillStyle = '#1a1420'; ctx.fillRect(GUT, L.talkY, W - GUT, 16);
  } else {
    L.order.forEach((lane, i) => { ctx.fillStyle = i % 2 ? '#12161c' : '#151a21'; ctx.fillRect(GUT, L.top + i * L.rh, W - GUT, L.rh); });
  }
  // beats and the snap
  const b = grid.beats;
  const firstBeat = Math.max(0, lowerBoundT(b, t0) - 1);
  let barNo = grid.down.slice(0, firstBeat).filter(Boolean).length;
  ctx.font = '600 11px -apple-system, system-ui, sans-serif'; ctx.textBaseline = 'middle';
  for (let i = firstBeat; i < b.length && b[i] <= t1; i++) {
    const bx = x(b[i]);
    if (grid.down[i]) barNo++;
    const isBar = grid.down[i];
    ctx.fillStyle = isBar ? '#ffffff38' : '#ffffff16';
    ctx.fillRect(bx, 22, isBar ? 1.5 : 1, H - 22);
    if (props.tool === 'beats') { ctx.fillStyle = isBar ? '#f5c542' : '#f5c54288'; ctx.fillRect(bx - 1, 22, 3, 58); }
    if (isBar) { ctx.fillStyle = '#9aa5b1'; ctx.fillText(String(barNo), bx + 3, 8); }
    // snap lines
    if (props.snap > 1 && i + 1 < b.length && (b[i + 1] - b[i]) * view.pps / props.snap > 7) {
      ctx.fillStyle = '#ffffff08';
      for (let k = 1; k < props.snap; k++) ctx.fillRect(x(b[i] + ((b[i + 1] - b[i]) * k) / props.snap), L.top, 1, L.bottom - L.top);
    }
  }
  // sections on the ruler
  for (const [tk, name] of props.chart.sections || []) {
    const sx = tx(tk);
    if (sx < GUT - 200 || sx > W) continue;
    ctx.fillStyle = '#b48cff'; ctx.fillRect(sx, 0, 2, 22);
    const w = ctx.measureText(name).width + 10;
    ctx.fillStyle = '#b48cff33'; ctx.fillRect(sx + 2, 13, w, 9);
    ctx.fillStyle = '#d4bcff'; ctx.font = '700 10px -apple-system, system-ui, sans-serif'; ctx.fillText(name, sx + 6, 17.5);
    ctx.font = '600 11px -apple-system, system-ui, sans-serif';
  }

  const ns = notesNow();
  const startTick = tickAt(grid, t0) - RES * 16, endTick = tickAt(grid, t1);
  const sel = props.sel.set;
  if (isVocals()) drawVocals(ctx, ns, startTick, endTick, sel, L, t0, t1);
  else drawLanes(ctx, ns, startTick, endTick, sel, L);

  // star power / solos (vocals: phrases)
  const sy = H - 22;
  ctx.fillStyle = '#0a0c10'; ctx.fillRect(GUT, sy, W - GUT, 18);
  if (isVocals()) {
    for (const [tk, len] of props.chart.vocals.phrases) { const a = tx(tk), z = tx(tk + len); if (z < GUT || a > W) continue; ctx.fillStyle = '#3dd6c655'; ctx.fillRect(a, sy + 3, z - a, 12); ctx.fillStyle = '#3dd6c6'; ctx.fillRect(a, sy + 3, 2, 12); }
  } else {
    const p = props.chart.parts[props.part];
    for (const [tk, len] of p?.solo || []) { const a = tx(tk), z = tx(tk + len); ctx.fillStyle = '#3a8df044'; ctx.fillRect(a, L.top, z - a, L.bottom - L.top); ctx.fillStyle = '#3a8df0'; ctx.fillRect(a, sy + 10, z - a, 6); }
    for (const [tk, len] of p?.star || []) { const a = tx(tk), z = tx(tk + len); ctx.fillStyle = STAR; ctx.fillRect(a, sy + 3, z - a, 6); }
  }

  // gutter labels
  ctx.fillStyle = '#0d1014'; ctx.fillRect(0, 0, GUT, H);
  ctx.fillStyle = '#7d8794'; ctx.font = '600 10px -apple-system, system-ui, sans-serif';
  ctx.fillText('BAR', 8, 8); ctx.fillText('AUDIO', 8, 51);
  if (isVocals()) {
    for (let p = L.lo; p <= L.hi; p++) if (p % 12 === 0 || L.rh > 9) { ctx.fillStyle = p % 12 === 0 ? '#c9d1db' : '#5c6672'; ctx.fillText(noteName(p), 8, L.y(p) + L.rh / 2); }
    ctx.fillStyle = '#b48cff'; ctx.fillText('spoken', 8, L.talkY + 8);
    ctx.fillStyle = '#7d8794'; ctx.fillText('PHRASE', 8, sy + 9);
  } else {
    const names = isDrums() ? ['Kick', 'Red', 'Yellow', 'Blue', 'Green'] : ['Green', 'Red', 'Yellow', 'Blue', 'Orange'];
    L.order.forEach((lane, i) => { ctx.fillStyle = isDrums() ? PAD[lane] : FRET[lane]; ctx.fillText(`${lane + 1 - (isDrums() ? 0 : 0)} ${names[lane]}`, 8, L.top + i * L.rh + L.rh / 2); });
    ctx.fillStyle = '#7d8794'; ctx.fillText('★ / SOLO', 8, sy + 9);
  }
  // playhead
  const px = x(now);
  if (px >= GUT && px <= W) { ctx.fillStyle = '#ff4d4d'; ctx.fillRect(px - 1, 0, 2, H); }
  // box selection
  if (drag?.kind === 'box') {
    ctx.strokeStyle = '#ffffffaa'; ctx.setLineDash([4, 3]); ctx.lineWidth = 1;
    ctx.strokeRect(Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1), Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
    ctx.setLineDash([]);
  }
}
const lowerBoundT = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < t) lo = m + 1; else hi = m; } return lo; };
const NN = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteName = (p) => `${NN[p % 12]}${Math.floor(p / 12) - 1}`;

function drawLanes(ctx, ns, a, z, sel, L) {
  const r = Math.min(L.rh * 0.36, 12);
  for (let i = lowerBound(ns, a); i < ns.length && ns[i][0] <= z; i++) {
    const n = ns[i], [tk, len, lane, fl] = n;
    const nx = tx(tk), y = L.y(lane) + L.rh / 2;
    const col = isDrums() ? PAD[lane] : lane === 5 ? OPEN : FRET[lane];
    if (len > 0 && !isDrums()) { const ex = tx(tk + len); ctx.fillStyle = col + 'aa'; ctx.fillRect(nx, y - 3, ex - nx, 6); if (sel.has(n)) { ctx.fillStyle = '#fff'; ctx.fillRect(ex - 2, y - 6, 3, 12); } }
    if (nx < GUT - 20) continue;
    if (lane === 5) { ctx.fillStyle = OPEN; ctx.fillRect(nx - 4, L.top + 2, 8, L.bottom - L.top - 4); if (sel.has(n)) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(nx - 5, L.top + 1, 10, L.bottom - L.top - 2); } continue; }
    if (isDrums() && lane === 0) { // the kick: a bar
      ctx.fillStyle = col; ctx.fillRect(nx - 3, y - L.rh * 0.38, 6, L.rh * 0.76);
      if (fl & D.KICK2) { ctx.fillStyle = '#fff'; ctx.fillRect(nx - 1, y - 4, 2, 8); }
      if (sel.has(n)) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(nx - 5, y - L.rh * 0.42, 10, L.rh * 0.84); }
      continue;
    }
    ctx.beginPath();
    if (isDrums() && fl & D.CYM) { // a cymbal: a diamond
      ctx.moveTo(nx, y - r * 1.1); ctx.lineTo(nx + r * 1.1, y); ctx.lineTo(nx, y + r * 1.1); ctx.lineTo(nx - r * 1.1, y); ctx.closePath();
    } else ctx.arc(nx, y, r, 0, Math.PI * 2);
    if (fl & F.TAP && !isDrums()) { ctx.fillStyle = '#111'; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.stroke(); }
    else { ctx.fillStyle = col; ctx.fill(); }
    if (!isDrums() && fl & F.HOPO) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke(); }
    if (!isDrums() && fl & F.STRUM) { ctx.fillStyle = '#000a'; ctx.fillRect(nx - r * 0.7, y - 1.5, r * 1.4, 3); }
    if (sel.has(n)) { ctx.beginPath(); ctx.arc(nx, y, r + 4, 0, Math.PI * 2); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); }
  }
}

function drawVocals(ctx, ns, a, z, sel, L, t0, t1) {
  // the singer's pitch (what the listening heard)
  const pt = props.pitch;
  if (pt?.midi) {
    ctx.strokeStyle = '#ffffff55'; ctx.lineWidth = 1.5; ctx.beginPath();
    let pen = false;
    const i0 = Math.max(0, Math.floor(t0 / pt.hop)), i1 = Math.min(pt.midi.length, Math.ceil(t1 / pt.hop));
    for (let i = i0; i < i1; i++) {
      const m = pt.midi[i];
      if (!m || m < L.lo - 1 || m > L.hi + 1) { pen = false; continue; }
      const px = x(i * pt.hop), py = L.y(m) + L.rh / 2 - (m - Math.round(m)) * L.rh;
      if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      pen = true;
    }
    ctx.stroke();
  }
  ctx.font = '700 11px -apple-system, system-ui, sans-serif'; ctx.textBaseline = 'bottom';
  for (let i = lowerBound(ns, a); i < ns.length && ns[i][0] <= z; i++) {
    const n = ns[i], [tk, len, p, text] = n;
    const nx = tx(tk), ex = tx(tk + len), y = L.y(p), h = L.h(p);
    if (ex < GUT) continue;
    ctx.fillStyle = p ? (text === '+' ? '#3dd6c699' : '#3dd6c6') : '#b48cff';
    roundRect(ctx, nx, y + 1, Math.max(3, ex - nx - 1), Math.max(3, h - 2), 3); ctx.fill();
    if (sel.has(n)) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; roundRect(ctx, nx - 1, y, Math.max(3, ex - nx + 1), h, 4); ctx.stroke(); }
    if (text !== '+') { ctx.fillStyle = '#e8eaed'; ctx.fillText(text.replace(/#$/, ''), nx + 1, (p ? y : L.talkY) - 1); }
  }
  ctx.textBaseline = 'middle';
}
function roundRect(ctx, x0, y0, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x0, y0, w, h, r) : ctx.rect(x0, y0, w, h); }

// ---------------------------------------------------------------- hit testing
function noteAt(px, py) {
  const L = layout, ns = notesNow();
  if (!L || py < L.top - 4 || py > L.bottom + 4) return null;
  const tick = tickX(px), slack = (RES * 2);
  const from = lowerBound(ns, tick - slack - (isVocals() ? RES * 16 : RES * 64));
  let best = null, bd = 1e9;
  for (let i = from; i < ns.length && ns[i][0] <= tick + slack; i++) {
    const n = ns[i], nx = tx(n[0]);
    if (isVocals()) {
      const y = L.y(n[2]), h = L.h(n[2]), ex = tx(n[0] + n[1]);
      if (px >= nx - 2 && px <= ex + 2 && py >= y && py <= y + h) {
        const edge = Math.abs(px - ex) < 6 && ex - nx > 14;
        return { n, edge };
      }
      continue;
    }
    if (n[2] === 5) { if (Math.abs(px - nx) < 7) return { n, edge: false }; continue; }
    const y = L.y(n[2]) + L.rh / 2;
    if (Math.abs(py - y) > L.rh / 2) continue;
    if (n[1] > 0 && !isDrums()) { const ex = tx(n[0] + n[1]); if (Math.abs(px - ex) < 6 && ex - nx > 12) return { n, edge: true }; }
    const d = Math.abs(px - nx);
    if (d < Math.max(8, L.rh * 0.4) && d < bd) { best = { n, edge: false }; bd = d; }
  }
  return best;
}
function beatAt(px) {
  const b = props.chart.grid.beats;
  const i = lowerBoundT(b, tAt(px));
  for (const j of [i - 1, i]) if (j >= 0 && j < b.length && Math.abs(x(b[j]) - px) < 6) return j;
  return -1;
}
function sectionAt(px, py) {
  if (py > 22) return -1;
  const s = props.chart.sections || [];
  for (let i = s.length - 1; i >= 0; i--) { const sx = tx(s[i][0]); if (px >= sx - 3 && px <= sx + 90) return i; }
  return -1;
}

// ---------------------------------------------------------------- mouse
function pos(e) { const r = canvas.value.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
function down(e) {
  if (!props.chart) return;
  const [px, py] = pos(e);
  canvas.value.setPointerCapture(e.pointerId);
  const L = layout;
  if (px < GUT) return;
  // the ruler: sections / the playhead
  if (py <= 22) {
    const si = sectionAt(px, py);
    if (e.button === 2 && si >= 0) { emit('change', 'Remove section'); props.chart.sections.splice(si, 1); return; }
    if (si >= 0) { drag = { kind: 'section', i: si, x0: px, moved: false }; return; }
    emit('seek', Math.max(0, tAt(px)));
    drag = { kind: 'scrub' };
    return;
  }
  if (props.tool === 'beats') {
    const bi = beatAt(px);
    if (e.button === 2) { if (bi > 0) { emit('change', 'Remove beat'); removeBeat(bi); } return; }
    if (bi >= 0 && e.altKey) { emit('change', 'Bar line'); props.chart.grid.down[bi] = !props.chart.grid.down[bi]; return; }
    if (bi > 0) { emit('change', 'Move beat'); drag = { kind: 'beat', i: bi, orig: [...props.chart.grid.beats], all: e.shiftKey, x0: px }; return; }
    drag = { kind: 'scrub' }; emit('seek', Math.max(0, tAt(px)));
    return;
  }
  // notes
  const hit = noteAt(px, py);
  const sel = props.sel.set;
  if (e.button === 2) {
    if (hit) { emit('change', 'Delete note'); const ns = notesNow(); const victims = sel.has(hit.n) ? [...sel] : [hit.n]; for (const v of victims) { const k = ns.indexOf(v); if (k >= 0) ns.splice(k, 1); } sel.clear(); emit('select'); }
    return;
  }
  if (hit) {
    if (e.shiftKey) { if (sel.has(hit.n)) sel.delete(hit.n); else sel.add(hit.n); emit('select'); return; }
    if (!sel.has(hit.n)) { sel.clear(); sel.add(hit.n); emit('select'); }
    if (hit.edge) { emit('change', 'Note length'); drag = { kind: 'len', n: hit.n, chord: isVocals() ? [hit.n] : notesNow().filter((m) => m[0] === hit.n[0]) }; return; }
    emit('change', 'Move notes');
    drag = { kind: 'move', x0: px, y0: py, anchor: hit.n[0], orig: [...sel].map((m) => [m, [...m]]), moved: false, row0: rowValue(py) };
    return;
  }
  // empty: a box, or (no drag) a new note
  drag = { kind: 'box', x0: px, y0: py, x1: px, y1: py, add: e.shiftKey };
  if (!e.shiftKey) { sel.clear(); emit('select'); }
}
function rowValue(py) {
  const L = layout;
  if (isVocals()) { if (py >= L.talkY) return 0; return Math.max(L.lo, Math.min(L.hi, L.hi - Math.floor((py - L.top) / L.rh))); }
  return L.laneAt(py);
}
function move(e) {
  const [px, py] = pos(e);
  hover = [px, py];
  if (!drag) { canvas.value.style.cursor = cursorAt(px, py); return; }
  const grid = props.chart.grid;
  if (drag.kind === 'scrub') { emit('seek', Math.max(0, tAt(px))); return; }
  if (drag.kind === 'section') {
    if (Math.abs(px - drag.x0) > 3) drag.moved = true;
    if (drag.moved) props.chart.sections[drag.i][0] = Math.max(0, snapT(tickX(px)));
    return;
  }
  if (drag.kind === 'beat') {
    const b = grid.beats, t = tAt(px), dt = t - drag.orig[drag.i];
    const lo = drag.orig[drag.i - 1] + 0.03, hi = drag.all ? Infinity : (drag.orig[drag.i + 1] ?? Infinity) - 0.03;
    const nt = Math.max(lo, Math.min(hi, t));
    if (drag.all) for (let k = drag.i; k < b.length; k++) b[k] = Math.round((drag.orig[k] + (nt - drag.orig[drag.i])) * 10000) / 10000;
    else b[drag.i] = Math.round(nt * 10000) / 10000;
    void dt;
    return;
  }
  if (drag.kind === 'box') { drag.x1 = px; drag.y1 = py; return; }
  if (drag.kind === 'len') {
    const end = snapT(tickX(px));
    for (const n of drag.chord) n[1] = Math.max(isVocals() ? RES / 16 : 0, end - n[0]);
    return;
  }
  if (drag.kind === 'move') {
    if (Math.abs(px - drag.x0) + Math.abs(py - drag.y0) > 3) drag.moved = true;
    if (!drag.moved) return;
    const dTick = snapT(tickX(px)) - snapT(tickX(drag.x0));
    const r1 = rowValue(py), r0 = drag.row0;
    for (const [n, o] of drag.orig) {
      n[0] = Math.max(0, o[0] + dTick);
      if (isVocals()) { if (o[2] && r1 && r0) n[2] = Math.max(36, Math.min(84, o[2] + (r1 - r0))); }
      else if (r1 != null && r0 != null && o[2] !== 5) {
        const order = layout.order, i = order.indexOf(o[2]) + (order.indexOf(r1) - order.indexOf(r0));
        n[2] = order[Math.max(0, Math.min(4, i))];
      }
    }
  }
}
function up(e) {
  if (!drag) return;
  const [px, py] = pos(e);
  const d = drag; drag = null;
  if (d.kind === 'section' && !d.moved) { emit('change', 'Rename section'); const s = props.chart.sections[d.i]; const name = prompt('Section name', s[1]); if (name?.trim()) s[1] = name.trim(); }
  if (d.kind === 'section' || d.kind === 'beat' || d.kind === 'len' || d.kind === 'move') { sortNotes(); emit('select'); if (d.kind === 'section') props.chart.sections.sort((a, b) => a[0] - b[0]); return; }
  if (d.kind === 'box') {
    if (Math.abs(d.x1 - d.x0) < 4 && Math.abs(d.y1 - d.y0) < 4) { addAt(px, py); return; }
    const ta = tickX(Math.min(d.x0, d.x1)), tb = tickX(Math.max(d.x0, d.x1)), ya = Math.min(d.y0, d.y1), yb = Math.max(d.y0, d.y1);
    const L = layout;
    for (const n of notesNow()) {
      if (n[0] < ta || n[0] > tb) continue;
      const y = isVocals() ? L.y(n[2]) + L.h(n[2]) / 2 : n[2] === 5 ? (L.top + L.bottom) / 2 : L.y(n[2]) + L.rh / 2;
      if (y >= ya && y <= yb) props.sel.set.add(n);
    }
    emit('select');
  }
}
function dbl(e) {
  const [px, py] = pos(e);
  if (py <= 22) { emit('change', 'Add section'); const name = prompt('New section here, named', 'Verse'); if (name?.trim()) { props.chart.sections.push([snapT(tickX(px)), name.trim()]); props.chart.sections.sort((a, b) => a[0] - b[0]); } return; }
  if (props.tool === 'beats') { emit('change', 'Add beat'); addBeat(tAt(px)); return; }
  if (isVocals()) { const hit = noteAt(px, py); if (hit) emit('lyric', hit.n); }
}
function addAt(px, py) {
  const tick = Math.max(0, snapT(tickX(px)));
  const r = rowValue(py);
  if (r == null) return;
  const ns = notesNow();
  emit('change', 'Add note');
  let n;
  if (isVocals()) {
    n = [tick, Math.max(RES / 8, RES / Math.max(1, props.snap)), r, '?'];
  } else {
    if (ns.some((m) => m[0] === tick && m[2] === r)) return;
    const flags = isDrums() && r >= 2 ? D.CYM : 0;
    n = [tick, 0, r, flags];
    if (!props.chart.parts[props.part]) props.chart.parts[props.part] = { diffs: { expert: [], hard: [], medium: [], easy: [] }, star: [], solo: [] };
  }
  const list = isVocals() ? props.chart.vocals.notes : (props.chart.parts[props.part].diffs[props.diff] ||= []);
  list.splice(lowerBound(list, tick), 0, n);
  props.sel.set.clear(); props.sel.set.add(n);
  emit('select');
  if (isVocals()) emit('lyric', n);
}
function sortNotes() { const ns = notesNow(); ns.sort((a, b) => a[0] - b[0] || (isVocals() ? 0 : a[2] - b[2])); }
function cursorAt(px, py) {
  if (py <= 22) return sectionAt(px, py) >= 0 ? 'grab' : 'col-resize';
  if (props.tool === 'beats') return beatAt(px) > 0 ? 'ew-resize' : 'default';
  const hit = noteAt(px, py);
  return hit ? (hit.edge ? 'ew-resize' : 'move') : 'crosshair';
}
function wheel(e) {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const [px] = pos(e), t = tAt(px);
    view.pps = Math.max(15, Math.min(2000, view.pps * Math.exp(-e.deltaY * 0.0025)));
    view.start = t - (px - GUT) / view.pps;
  } else {
    view.start += (e.deltaX || e.deltaY) / view.pps;
    view.follow = false;
  }
}

// ---------------------------------------------------------------- the grid
function removeBeat(i) {
  const g = props.chart.grid;
  if (i <= 0 || i >= g.beats.length - 1) return;
  keepTimes(() => { g.beats.splice(i, 1); g.down.splice(i, 1); });
}
function addBeat(t) {
  const g = props.chart.grid, b = g.beats;
  const i = lowerBoundT(b, t);
  if (i <= 0 || i >= b.length) return;
  keepTimes(() => { b.splice(i, 0, Math.round(t * 10000) / 10000); g.down.splice(i, 0, false); });
}
// change the grid but keep every note, phrase and section where it is in the song
function keepTimes(change) {
  const c = props.chart, g = c.grid;
  const items = [];
  const take = (arr, withLen) => { for (const n of arr) items.push([n, secAt(g, n[0]), withLen ? secAt(g, n[0] + n[1]) : null]); };
  for (const p of Object.values(c.parts)) { for (const ns of Object.values(p.diffs)) take(ns, true); take(p.star, true); take(p.solo, true); }
  take(c.vocals.notes, true); take(c.vocals.phrases, true); take(c.sections, false);
  change();
  for (const [n, s, e] of items) { n[0] = Math.max(0, tickAt(g, s)); if (e !== null) n[1] = Math.max(0, tickAt(g, e) - n[0]); }
}

// ---------------------------------------------------------------- outside
defineExpose({
  notesNow,
  view,
  centre(t) { view.start = t - (W - GUT) * 0.3 / view.pps; },
  zoom(f) { const c = tAt((W + GUT) / 2); view.pps = Math.max(15, Math.min(2000, view.pps * f)); view.start = c - (W - GUT) / 2 / view.pps; },
  follow(on) { view.follow = on; },
  visible: () => [tAt(GUT), tAt(W)],
});
const ctxMenu = (e) => e.preventDefault();
const run = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); };
onMounted(run); onActivated(run);
onDeactivated(() => cancelAnimationFrame(raf));
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <div ref="box" class="tl">
    <canvas ref="canvas" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @dblclick="dbl" @wheel="wheel" @contextmenu="ctxMenu" />
  </div>
</template>

<style scoped>
.tl { position: relative; width: 100%; height: 100%; min-height: 0; overflow: hidden; border-radius: 10px; border: 1px solid var(--line); }
canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
</style>
