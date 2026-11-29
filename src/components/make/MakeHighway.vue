<script setup>
// The part being edited as a note highway (as YARG shows it), in time with the editor's player: to see how it plays.
import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue';
import { RES, F, D, secAt } from '../../../server/makechart.mjs';

const props = defineProps({ chart: Object, part: String, diff: String, player: Object });
const FRET = ['#3ec34b', '#e5413b', '#f2d02c', '#3a8df0', '#f39a2a'];
const PADS = ['#e5413b', '#f2d02c', '#3a8df0', '#3ec34b'];
const KICK = '#f08a24', OPEN = '#b45cf0', STAR = '#8ff0ff';
const canvas = ref(null), box = ref(null);
let raf = 0;

function draw() {
  raf = requestAnimationFrame(draw);
  const cv = canvas.value, el = box.value, c = props.chart;
  if (!cv || !el || !c) return;
  const W = el.clientWidth, H = el.clientHeight, dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (props.part === 'vocals') { ctx.fillStyle = '#7d8794'; ctx.font = '13px system-ui'; ctx.textAlign = 'center'; ctx.fillText('(no highway for vocals)', W / 2, H / 2); return; }
  const p = c.parts[props.part], ns = p?.diffs?.[props.diff] || [];
  const drums = props.part === 'drums', nl = drums ? 4 : 5;
  const now = props.player.st.t, T = 1.5, y0 = 6, strikeY = H - 30, bw = W * 0.86, cx = W / 2, TOP = 0.42, K = 1 / TOP - 1;
  const at = (dt) => { const s = 1 / (1 + K * Math.max(-0.1, dt / T)); return { s, y: y0 + (strikeY - y0) * ((s - TOP) / (1 - TOP)) }; };
  const X = (u, s) => cx + u * bw * s;
  const laneU = (l) => -0.5 + (l + 0.5) / nl;
  // highway
  const a = at(T), b = at(-0.1);
  ctx.fillStyle = '#161b22'; ctx.beginPath(); ctx.moveTo(X(-0.5, a.s), a.y); ctx.lineTo(X(0.5, a.s), a.y); ctx.lineTo(X(0.5, b.s), b.y); ctx.lineTo(X(-0.5, b.s), b.y); ctx.fill();
  const inStar = (p?.star || []).some(([s, l]) => { const t0 = secAt(c.grid, s), t1 = secAt(c.grid, s + l); return now >= t0 && now < t1; });
  ctx.strokeStyle = inStar ? STAR : '#ffffff30'; ctx.lineWidth = 2;
  for (const u of [-0.5, 0.5]) { ctx.beginPath(); ctx.moveTo(X(u, a.s), a.y); ctx.lineTo(X(u, b.s), b.y); ctx.stroke(); }
  // beat lines
  const g = c.grid;
  for (let i = 0; i < g.beats.length; i++) {
    const dt = g.beats[i] - now; if (dt < -0.1) continue; if (dt > T) break;
    const q = at(dt); ctx.fillStyle = g.down[i] ? '#ffffff44' : '#ffffff18'; ctx.fillRect(X(-0.5, q.s), q.y, bw * q.s, g.down[i] ? 2 : 1);
  }
  ctx.fillStyle = '#ffffffb0'; ctx.fillRect(X(-0.5, 1), strikeY - 1.5, bw, 3);
  const lw = bw / nl;
  for (let l = 0; l < nl; l++) { ctx.strokeStyle = drums ? PADS[l] : FRET[l]; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.ellipse(X(laneU(l), 1), strikeY, lw * 0.4, lw * 0.18, 0, 0, Math.PI * 2); ctx.stroke(); }
  // notes, far to near; natural HOPOs as the games work them out
  const list = [];
  let prev = null;
  const groups = new Map();
  for (const n of ns) { if (!groups.has(n[0])) groups.set(n[0], []); groups.get(n[0]).push(n); }
  for (const [tk, gr] of groups) {
    const t = secAt(g, tk), dt = t - now;
    const lanes = gr.map((n) => n[2]);
    let hopo = !drums && !!prev && gr.length === 1 && tk - prev.tk <= (RES * 170) / 480 && !prev.lanes.includes(lanes[0]);
    if (gr.some((n) => n[3] & F.HOPO)) hopo = true;
    if (gr.some((n) => n[3] & F.STRUM)) hopo = false;
    prev = { tk, lanes };
    if (dt > T || dt + (drums ? 0 : secAt(g, tk + Math.max(...gr.map((n) => n[1]))) - t) < -0.1) continue;
    for (const n of gr) list.push({ n, t, dt, hopo });
  }
  for (const { n, t, dt } of list) { // sustains
    if (drums || !n[1]) continue;
    const e = secAt(g, n[0] + n[1]) - now; const q0 = at(Math.max(0, dt)), q1 = at(Math.min(T, e));
    const u = n[2] === 5 ? 0 : laneU(n[2]), w = 0.035;
    ctx.fillStyle = (n[2] === 5 ? OPEN : FRET[n[2]]) + 'aa';
    ctx.beginPath(); ctx.moveTo(X(u - w, q0.s), q0.y); ctx.lineTo(X(u + w, q0.s), q0.y); ctx.lineTo(X(u + w, q1.s), q1.y); ctx.lineTo(X(u - w, q1.s), q1.y); ctx.fill();
    void t;
  }
  list.sort((p1, p2) => p2.dt - p1.dt || (drums ? (p1.n[2] === 0 ? -1 : 1) : 0));
  for (const { n, dt, hopo } of list) {
    if (dt < 0) continue;
    const q = at(dt), s = q.s, lwS = lw * s;
    const star = (p?.star || []).some(([st, l]) => n[0] >= st && n[0] <= st + l);
    if (drums && n[2] === 0) { ctx.fillStyle = star ? STAR : KICK; ctx.fillRect(X(-0.47, s), q.y - lwS * 0.05, bw * s * 0.94, lwS * 0.1); continue; }
    if (!drums && n[2] === 5) { ctx.fillStyle = star ? STAR : OPEN; ctx.fillRect(X(-0.47, s), q.y - lwS * 0.07, bw * s * 0.94, lwS * 0.14); continue; }
    const l = drums ? n[2] - 1 : n[2], col = star ? STAR : drums ? PADS[l] : FRET[l], x = X(laneU(l), s);
    ctx.beginPath(); ctx.ellipse(x, q.y, lwS * 0.42, lwS * (drums && n[3] & D.CYM ? 0.14 : 0.2), 0, 0, Math.PI * 2);
    if (!drums && n[3] & F.TAP) { ctx.fillStyle = '#111'; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = Math.max(1.5, lwS * 0.08); ctx.stroke(); continue; }
    ctx.fillStyle = col; ctx.fill();
    ctx.strokeStyle = '#ffffffdd'; ctx.lineWidth = Math.max(1, lwS * (hopo ? 0.1 : 0.03)); ctx.stroke();
    if (drums && n[3] & D.CYM) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.ellipse(x, q.y, lwS * 0.07, lwS * 0.04, 0, 0, Math.PI * 2); ctx.fill(); }
  }
}
const run = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); };
onMounted(run); onActivated(run);
onDeactivated(() => cancelAnimationFrame(raf));
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template><div ref="box" class="hw"><canvas ref="canvas" /></div></template>

<style scoped>
.hw { position: relative; width: 100%; height: 100%; border-radius: 10px; border: 1px solid var(--line); background: #0b0d10; overflow: hidden; }
canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
</style>
