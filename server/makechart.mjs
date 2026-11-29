// Chart maker: turning the audio analysis (server/maketools.py) and a Guitar Pro tab into a chart, and the chart
// helpers the editor shares (src/lib/makechart.js imports this file too: no Node-only code here).
//
// A chart (saved as <project>/chart.json, edited in the Make view):
//   grid      { beats: [s…], down: [bool…] }   the beats in the song's audio (beats[0] = 0) and which start a bar;
//             one beat = RES ticks, so the tempo follows the band, and notes are kept in ticks (they stay on the
//             beat when the grid is moved).
//   sections  [[tick, name]]
//   parts     { guitar|bass|keys|drums: { diffs: { expert|hard|medium|easy: [[tick, len, lane, flags]] },
//               star: [[tick, len]], solo: [[tick, len]] } }
//               five-lane: lane 0-4 green…orange, 5 open; flags F.HOPO / F.STRUM (forced) / F.TAP
//               drums: lane 0 kick, 1 red, 2 yellow, 3 blue, 4 green; flags D.CYM (a cymbal), D.KICK2 (2nd kick)
//   vocals    { notes: [[tick, len, pitch, text]], phrases: [[tick, len]] }   pitch 36-84, 0 = spoken (#);
//             text: a syllable, "-" = the word goes on, "+" = a slide from the note before
//   meta      { name, artist, album, genre, year, charter }
export const RES = 480;
export const F = { HOPO: 1, STRUM: 2, TAP: 4 };
export const D = { CYM: 1, KICK2: 2 };
export const DIFFS = ['expert', 'hard', 'medium', 'easy'];
export const FIVE = ['guitar', 'bass', 'keys'];

// ---------------------------------------------------------------- the grid (tempo map)
// beats/downbeats from the beat tracker -> { beats, down } starting at 0 s and running past `end` s
export function buildGrid(beats, downbeats = [], end = 0) {
  let b = (beats || []).filter((x) => x >= 0).sort((x, y) => x - y);
  if (b.length < 4) { const n = Math.ceil(Math.max(end, 10) / 0.5) + 4; b = Array.from({ length: n }, (_, i) => i * 0.5); downbeats = b.filter((_, i) => i % 4 === 0); }
  const near = (t) => { let lo = 0, hi = b.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (b[m] < t) lo = m + 1; else hi = m; } return lo > 0 && Math.abs(b[lo - 1] - t) < Math.abs(b[lo] - t) ? lo - 1 : lo; };
  let down = b.map(() => false);
  for (const d of downbeats) { const i = near(d); if (Math.abs(b[i] - d) < 0.08) down[i] = true; }
  // the usual bar length, to carry the bars back over the lead-in and on past the end
  const firsts = down.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
  const gaps = firsts.slice(1).map((x, i) => x - firsts[i]);
  const per = mode(gaps) || 4;
  if (!firsts.length) down = b.map((_, i) => i % per === 0);
  // lead-in: beats back to 0 at the first beat's pace
  const g0 = b[1] - b[0];
  const before = b[0] < 0.08 ? 0 : Math.ceil(b[0] / g0 - 0.15);
  const d0 = down.indexOf(true);
  if (b[0] < 0.08) b[0] = 0;
  const pre = [], preDown = [];
  for (let k = before; k >= 1; k--) { pre.push(Math.max(0, b[0] - k * g0)); preDown.push((d0 + k) % per === 0); }
  if (pre.length) pre[0] = 0;
  b = [...pre, ...b]; down = [...preDown, ...down];
  // past the end: on at the last beats' pace, a bar beyond the audio
  const gl = median(b.slice(-9).map((x, i, a) => (i ? x - a[i - 1] : null)).filter((x) => x)) || 0.5;
  let lastDown = down.lastIndexOf(true);
  while (b[b.length - 1] < end + gl * per) { b.push(b[b.length - 1] + gl); down.push((b.length - 1 - lastDown) % per === 0); }
  return { beats: b.map((x) => Math.round(x * 10000) / 10000), down };
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
function mode(a) { const c = new Map(); for (const x of a) c.set(x, (c.get(x) || 0) + 1); let best = 0, n = 0; for (const [k, v] of c) if (v > n) { best = k; n = v; } return best; }

// seconds -> ticks and back (straight lines between beats; before 0 / after the last beat at the end's pace)
export function tickAt(grid, t) {
  const b = grid.beats, n = b.length;
  if (t <= 0) return Math.round((t / Math.max(1e-3, b[1] - b[0])) * RES);
  let lo = 0, hi = n - 1;
  if (t >= b[n - 1]) return Math.round((n - 1 + (t - b[n - 1]) / (b[n - 1] - b[n - 2])) * RES);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; }
  return Math.round((lo + (t - b[lo]) / (b[lo + 1] - b[lo])) * RES);
}
export function secAt(grid, tick) {
  const b = grid.beats, n = b.length, x = tick / RES;
  if (x <= 0) return x * (b[1] - b[0]);
  const i = Math.floor(x);
  if (i >= n - 1) return b[n - 1] + (x - (n - 1)) * (b[n - 1] - b[n - 2]);
  return b[i] + (x - i) * (b[i + 1] - b[i]);
}
// bars: [{ tick, beats }] (a bar = a downbeat to the next)
export function barsOf(grid) {
  const out = [];
  grid.down.forEach((d, i) => { if (d) out.push({ tick: i * RES, beat: i }); });
  if (!out.length || out[0].beat !== 0) out.unshift({ tick: 0, beat: 0 });
  for (let k = 0; k < out.length; k++) out[k].beats = (out[k + 1]?.beat ?? grid.beats.length - 1) - out[k].beat;
  return out;
}

// ---------------------------------------------------------------- snapping to the grid
// Times -> ticks on the grid, beat by beat in whichever division fits that beat's notes best (straight 16ths,
// triplets, 8ths…), so a shuffle stays a shuffle. times: [s…] -> [tick…] (same order)
const DIVS = [[1, 0], [2, 0.004], [4, 0.01], [3, 0.014], [6, 0.03], [8, 0.035]];
export function snapTimes(grid, times, divs = DIVS) {
  const raw = times.map((t) => tickAt(grid, t) / RES);
  const byBeat = new Map();
  raw.forEach((x, i) => { const b = Math.floor(x + 0.5 / 16); if (!byBeat.has(b)) byBeat.set(b, []); byBeat.get(b).push(i); });
  const out = new Array(times.length);
  for (const [b, idx] of byBeat) {
    let best = null;
    for (const [d, pen] of divs) {
      let cost = pen * idx.length;
      for (const i of idx) cost += Math.abs(raw[i] - b - Math.round((raw[i] - b) * d) / d);
      if (!best || cost < best.cost) best = { d, cost };
    }
    for (const i of idx) out[i] = Math.round((b + Math.round((raw[i] - b) * best.d) / best.d) * RES);
  }
  return out;
}
const snapTick = (tick, step) => Math.round(tick / step) * step;

// ---------------------------------------------------------------- drums
const DRUM_LANE = { kick: [0, 0], snare: [1, 0], hat: [2, D.CYM], ride: [3, D.CYM], crash: [4, D.CYM], tom1: [2, 0], tom2: [3, 0], tom3: [4, 0] };
// hits [[t, kind, strength]] -> expert notes
export function drumsFromHits(grid, hits) {
  const ticks = snapTimes(grid, hits.map((h) => h[0]));
  const at = new Map(); // tick -> Map lane -> {flags, s}
  hits.forEach(([, kind, s], i) => {
    const m = DRUM_LANE[kind]; if (!m) return;
    const tk = ticks[i];
    if (!at.has(tk)) at.set(tk, new Map());
    const cur = at.get(tk).get(m[0]);
    if (!cur || s > cur.s) at.get(tk).set(m[0], { flags: m[1], s });
  });
  const notes = [];
  for (const [tk, lanes] of at) {
    // two hands and a foot: at most two pads (the strongest) with the kick
    const pads = [...lanes].filter(([l]) => l > 0).sort((a, b) => b[1].s - a[1].s).slice(0, 2);
    if (lanes.has(0)) notes.push([tk, 0, 0, 0]);
    for (const [l, v] of pads) notes.push([tk, 0, l, v.flags]);
  }
  return notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}
// A Guitar Pro drum track's notes (laid on the song: [t, dur, General MIDI drum, 0, flags]) -> hits like the
// listening's: [[t, kind, strength]] (ghost notes weak, so they're the first to go when there are too many at once)
const GM_DRUM = { 35: 'kick', 36: 'kick', 37: 'snare', 38: 'snare', 39: 'snare', 40: 'snare', 42: 'hat', 44: 'hat', 46: 'hat',
  51: 'ride', 53: 'ride', 59: 'ride', 49: 'crash', 57: 'crash', 52: 'crash', 55: 'crash', 48: 'tom1', 50: 'tom1', 45: 'tom2', 47: 'tom2', 41: 'tom3', 43: 'tom3' };
export function hitsFromTab(notes) {
  const out = [];
  for (const [t, , midi, , flags] of notes) { const k = GM_DRUM[midi]; if (k) out.push([t, k, flags & 2 ? 0.3 : 1]); }
  return out.sort((a, b) => a[0] - b[0]);
}
// The tab's drums where they agree with what's heard, bar by bar; the audio's where the tab has nothing there or
// plays something else (tabs skip repeats, simplify fills…). -> { hits, tabBars, audioBars }
export function mergeDrumSources(grid, tabHits, audioHits) {
  const bars = barsOf(grid).map((b) => [secAt(grid, b.tick), secAt(grid, b.tick + b.beats * RES)]);
  const heard = audioHits.filter((h) => h[1] === 'kick' || h[1] === 'snare').map((h) => h[0]).sort((a, b) => a - b);
  const near = (t) => { let lo = 0, hi = heard.length; while (lo < hi) { const m = (lo + hi) >> 1; if (heard[m] < t) lo = m + 1; else hi = m; } return (lo < heard.length && heard[lo] - t < 0.06) || (lo > 0 && t - heard[lo - 1] < 0.06); };
  const inBar = (list, [a, b]) => { const out = []; let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m][0] < a) lo = m + 1; else hi = m; } for (let i = lo; i < list.length && list[i][0] < b; i++) out.push(list[i]); return out; };
  const audio = [...audioHits].sort((a, b) => a[0] - b[0]);
  const hits = [];
  let tabBars = 0, audioBars = 0;
  for (const bar of bars) {
    const T = inBar(tabHits, bar), A = inBar(audio, bar);
    const key = T.filter((h) => h[1] === 'kick' || h[1] === 'snare');
    const agree = key.length ? key.filter((h) => near(h[0])).length / key.length : 0;
    const aKey = A.filter((h) => h[1] === 'kick' || h[1] === 'snare').length;
    if (T.length && (agree >= 0.5 || aKey < 3)) { hits.push(...T); tabBars++; }
    else if (A.length) { hits.push(...A); audioBars++; }
  }
  return { hits, tabBars, audioBars };
}
export function reduceDrums(expert, diff) {
  if (diff === 'expert') return expert.map((n) => [...n]);
  const step = diff === 'hard' ? RES / 2 : diff === 'medium' ? RES / 2 : RES;
  const kickStep = diff === 'hard' ? RES / 2 : diff === 'medium' ? RES : RES * 2;
  const maxPads = diff === 'easy' ? 1 : diff === 'medium' ? 1 : 2;
  const byTick = groupBy(expert);
  const out = [];
  for (const [tk, ns] of byTick) {
    if (tk % step) continue;
    let pads = ns.filter((n) => n[2] > 0);
    // keep the snare, then cymbals, then toms
    pads.sort((a, b) => (a[2] === 1 ? -1 : 0) - (b[2] === 1 ? -1 : 0) || (b[3] & D.CYM) - (a[3] & D.CYM));
    pads = pads.slice(0, maxPads);
    const kick = ns.find((n) => n[2] === 0 && !(tk % kickStep));
    if (diff === 'easy' && pads.length && kick) { out.push([...pads[0]]); continue; } // easy: one thing at a time
    if (kick) out.push([...kick]);
    for (const p of pads) out.push([...p]);
  }
  return out;
}
function groupBy(notes) {
  const m = new Map();
  for (const n of notes) { if (!m.has(n[0])) m.set(n[0], []); m.get(n[0]).push(n); }
  return m;
}

// ---------------------------------------------------------------- five-lane parts
// events [[t, dur, [midi…], flags]] (flags: F.HOPO = hammer-on/pull-off in the tab, F.TAP) -> expert notes.
// The lanes follow the line's shape, phrase by phrase: the same note is the same lane, up is further right, a bigger
// leap moves further, and a chord is a shape (two notes side by side, three spread) that changes when the chord does.
export function fiveFromEvents(grid, events, { kind = 'guitar' } = {}) {
  if (!events.length) return [];
  const starts = snapTimes(grid, events.map((e) => e[0]));
  const ev = events.map((e, i) => ({ tick: starts[i], end: tickAt(grid, e[0] + e[1]), pitches: [...new Set(e[2])].sort((a, b) => a - b), flags: e[3] || 0 }))
    .filter((e) => e.pitches.length);
  // notes starting together are one chord
  const groups = [];
  for (const e of ev.sort((a, b) => a.tick - b.tick)) {
    const g = groups[groups.length - 1];
    if (g && g.tick === e.tick) { g.pitches = [...new Set([...g.pitches, ...e.pitches])].sort((a, b) => a - b); g.end = Math.max(g.end, e.end); g.flags |= e.flags; }
    else groups.push({ ...e });
  }
  // the pitch a chord moves by: its lowest note for a power chord / bass, its top for a melody with harmony
  const ref = (g) => (g.pitches.length > 1 ? g.pitches[0] + (kind === 'keys' ? (g.pitches[g.pitches.length - 1] - g.pitches[0]) / 2 : 0) : g.pitches[0]);
  const win = RES * 8; // the window the range is taken over (two bars of 4/4)
  let prev = null;
  const out = [];
  for (let k = 0; k < groups.length; k++) {
    const g = groups[k];
    // the local range
    let lo = Infinity, hi = -Infinity;
    for (let j = k; j >= 0 && groups[j].tick > g.tick - win; j--) { lo = Math.min(lo, ref(groups[j])); hi = Math.max(hi, ref(groups[j])); }
    for (let j = k + 1; j < groups.length && groups[j].tick < g.tick + win; j++) { lo = Math.min(lo, ref(groups[j])); hi = Math.max(hi, ref(groups[j])); }
    const span = Math.max(7, hi - lo);
    const width = g.pitches.length === 1 ? 1 : g.pitches.length === 2 ? 2 : 3;
    const top = 5 - width; // the highest a shape can start
    let lane = Math.round(((ref(g) - (hi + lo) / 2) / span) * top + top / 2);
    lane = Math.max(0, Math.min(top, lane));
    if (prev) {
      const d = ref(g) - prev.ref, same = sameNotes(g.pitches, prev.pitches);
      if (same) lane = Math.min(top, prev.lane);
      else if (d > 0 && lane <= prev.lane) lane = Math.min(top, prev.lane + (d >= 5 ? 2 : 1));
      else if (d < 0 && lane >= prev.lane) lane = Math.max(0, prev.lane - (d <= -5 ? 2 : 1));
      else if (d === 0 && lane === prev.lane && width === prev.width) lane = Math.max(0, Math.min(top, lane + (lane >= top ? -1 : 1))); // a different chord on the same root: another shape
    }
    const lanes = width === 1 ? [lane] : width === 2 ? [lane, lane + 1] : [lane, lane + 1, lane + 2];
    // sustain: a note held at least half a beat, up to just before the next
    const next = groups[k + 1]?.tick ?? Infinity;
    let len = Math.min(g.end, next - RES / 8) - g.tick;
    len = len >= RES / 2 ? snapTick(len, RES / 8) : 0;
    let flags = 0;
    if (kind !== 'keys') {
      if (g.flags & F.TAP) flags = F.TAP;
      else if (g.flags & F.HOPO && !(prev && naturalHopo(prev, g.tick, lanes))) flags = F.HOPO;
    }
    for (const l of lanes) out.push([g.tick, len, l, flags]);
    prev = { tick: g.tick, ref: ref(g), pitches: g.pitches, lane, lanes, width };
  }
  return out;
}
const sameNotes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// the games' rule: a single note close after the one before, on another fret
const naturalHopo = (prev, tick, lanes) => lanes.length === 1 && tick - prev.tick <= (RES * 170) / 480 && !prev.lanes.includes(lanes[0]);

// easier difficulties of a five-lane part
export function reduceFive(expert, diff, kind = 'guitar') {
  if (diff === 'expert') return expert.map((n) => [...n]);
  const step = diff === 'hard' ? RES / 2 : diff === 'medium' ? RES / 2 : RES;
  const maxW = diff === 'hard' ? 2 : diff === 'medium' ? 2 : 1;
  const lanes = diff === 'hard' ? 5 : diff === 'medium' ? 4 : 3;
  const byTick = [...groupBy(expert)].sort((a, b) => a[0] - b[0]);
  const out = [];
  let lastTick = -Infinity;
  for (const [tk, ns] of byTick) {
    if (tk % step && !(diff === 'hard' && tk - lastTick >= RES / 2)) continue;
    if (tk - lastTick < (diff === 'easy' ? RES : RES / 2) && diff !== 'hard') continue;
    lastTick = tk;
    let ls = [...new Set(ns.map((n) => n[2]))].sort((a, b) => a - b);
    if (ls.length > maxW) ls = maxW === 1 ? [ls[0]] : [ls[0], ls[ls.length - 1]];
    ls = [...new Set(ls.map((l) => (l === 5 ? 5 : Math.round((l * (lanes - 1)) / 4))))];
    if (ls.length > 1 && ls[0] === ls[1]) ls = [ls[0]];
    const len = ns[0][1] >= (diff === 'easy' ? RES : RES / 2) ? ns[0][1] : 0;
    const flags = diff === 'hard' ? ns[0][3] & (F.TAP | F.HOPO) : 0;
    for (const l of ls) out.push([tk, len, l, kind === 'keys' ? 0 : flags]);
  }
  return out;
}

// A bassline heard (no tab): where each note starts (bassnotes) and the pitch every 10 ms -> events for fiveFromEvents.
// A note's pitch: the middle of what's heard from just after its attack (the pitch wobbles there) to the next note;
// it lasts while that pitch holds. Octave slips (the tracker hearing the note an octave off) are folded back toward
// the notes around it.
export function bassEvents(pitch, starts) {
  const hop = pitch.hop || 0.01, m = pitch.midi;
  const st = [...(starts || [])].sort((a, b) => a - b);
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const out = [];
  for (let k = 0; k < st.length; k++) {
    const t = st[k], next = st[k + 1] ?? t + 1;
    const a = Math.round((t + 0.035) / hop), b = Math.round(Math.min(next, t + 0.35) / hop);
    const v = []; for (let i = a; i < b && i < m.length; i++) if (m[i] > 0) v.push(m[i]);
    if (v.length < 2) continue;
    const p = Math.round(med(v));
    let e = a; while (e < m.length && e * hop < next && (m[e] === 0 ? e - a < 3 : Math.abs(m[e] - p) < 1)) e++;
    out.push([t, Math.max(0.05, e * hop - t), [p], 0]);
  }
  for (let k = 0; k < out.length; k++) {
    const around = out.slice(Math.max(0, k - 6), k + 7).filter((_, j) => j !== Math.min(6, k)).map((e) => e[2][0]);
    if (!around.length) continue;
    const c = med(around);
    let p = out[k][2][0];
    while (p - c > 7) p -= 12;
    while (c - p > 7) p += 12;
    out[k][2] = [p];
  }
  return out;
}

// A guitar (or keys) part heard (no tab): guitarnotes rows [t, dur, pitch, same, fifth, conf] -> events for fiveFromEvents.
// A note the same sound as the one before keeps its pitch (so its lane); octave slips are folded toward the notes around
// it; chords by the rule below. Notes that snap onto one grid line keep the
// surer one (two starts heard that close are one note, not a chord).
export function guitarEvents(grid, rows, { chords = true } = {}) {
  const r = [...(rows || [])].sort((a, b) => a[0] - b[0]);
  if (!r.length) return [];
  const ticks = snapTimes(grid, r.map((x) => x[0]));
  const kept = [];
  for (let k = 0; k < r.length; k++) {
    const last = kept[kept.length - 1];
    if (last && last.tick === ticks[k]) { if (r[k][5] > last.row[5]) { last.row = r[k]; } continue; }
    kept.push({ tick: ticks[k], row: r[k] });
  }
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const pitch = kept.map((x) => x.row[2]);
  for (let k = 0; k < pitch.length; k++) {
    const around = pitch.slice(Math.max(0, k - 8), k + 9);
    const c = med(around);
    while (pitch[k] - c > 7) pitch[k] -= 12;
    while (c - pitch[k] > 7) pitch[k] += 12;
  }
  for (let k = 1; k < kept.length; k++) if (kept[k].row[3]) pitch[k] = pitch[k - 1];
  // chords: what charters do (measured on 55 Rock Band charts) rather than what's heard (a distorted guitar always
  // has its fifth): fast runs are single notes, notes with room around them or held are chords, and a note
  // repeated keeps the shape of the one before
  const out = [];
  let prevChord = false;
  for (let k = 0; k < kept.length; k++) {
    const [t, dur] = kept[k].row;
    const gap = Math.min(k ? t - kept[k - 1].row[0] : 9, k + 1 < kept.length ? kept[k + 1].row[0] - t : 9);
    let chord = chords && (gap >= 0.2 || (gap >= 0.13 && dur >= 0.25));
    if (chords && k && kept[k].row[3] && gap >= 0.13) chord = prevChord;
    prevChord = chord;
    out.push([t, dur, chord ? [pitch[k], pitch[k] + 7] : [pitch[k]], 0]);
  }
  return out;
}

// ---------------------------------------------------------------- vocals
// words [{ w, s, e, syl: [..], line }] (times from Whisper, lined up with the lyrics), pitch { hop, midi[] }
export function vocalsFrom(grid, words, pitch) {
  const hop = pitch?.hop || 0.01, f0 = pitch?.midi || [];
  const notes = [];
  const voiced = (s, e) => { const a = []; for (let k = Math.max(0, Math.floor(s / hop)); k < Math.min(f0.length, Math.ceil(e / hop)); k++) if (f0[k] > 0) a.push(f0[k]); return a; };
  for (const w of words) {
    const syl = w.syl?.length ? w.syl : [w.w];
    // syllable edges: where the voice dips or jumps inside the word, else in proportion to their letters
    const edges = splitWord(w, syl, f0, hop);
    syl.forEach((text, k) => {
      const s = edges[k], e = edges[k + 1];
      const v = voiced(s, e);
      const last = k === syl.length - 1;
      const word = text.replace(/[^\p{L}\p{N}'’,.!?&]/gu, '') || text;
      if (v.length < Math.max(2, ((e - s) / hop) * 0.3)) { notes.push({ s, e, pitch: 0, text: `${word}${last ? '' : '-'}#`, line: w.line }); return; }
      // a held syllable that moves to another note: the note, then a slide (+) to each next one
      const segs = pitchRuns(v, s, hop);
      segs.forEach((g, j) => notes.push({ s: g.s, e: g.e, pitch: g.p, text: j === 0 ? `${word}${last ? '' : '-'}` : '+', line: w.line }));
    });
  }
  // to the grid: starts on 32nds, at least a 32nd long, no overlaps
  const step = RES / 8;
  const out = [];
  for (const n of notes.sort((a, b) => a.s - b.s)) {
    let tk = snapTick(tickAt(grid, n.s), step), end = snapTick(tickAt(grid, n.e), step);
    const prev = out[out.length - 1];
    if (prev && tk <= prev[0]) tk = prev[0] + step;
    if (prev && prev[0] + prev[1] > tk) prev[1] = Math.max(step / 2, tk - prev[0]);
    if (end - tk < step) end = tk + step;
    let p = n.pitch;
    if (p) { while (p < 36) p += 12; while (p > 84) p -= 12; }
    out.push([tk, end - tk, p, n.text, n.line ?? null]);
  }
  // phrases: a lyric line each (or split at gaps of more than two beats)
  const phrases = [];
  let cur = null;
  for (const n of out) {
    const gap = cur ? n[0] - cur.end : Infinity;
    if (!cur || (n[4] != null ? n[4] !== cur.line : gap > RES * 2) || (n[4] == null && n[0] - cur.start > RES * 16)) {
      if (cur) phrases.push(cur);
      cur = { start: n[0], end: n[0] + n[1], line: n[4] };
    } else cur.end = n[0] + n[1];
  }
  if (cur) phrases.push(cur);
  const ph = phrases.map((p, i) => {
    const nextStart = phrases[i + 1]?.start ?? Infinity;
    const s = Math.max(0, p.start - RES / 4), e = Math.min(nextStart - 1, p.end + RES / 4);
    return [s, e - s];
  });
  return { notes: out.map((n) => n.slice(0, 4)), phrases: ph };
}
function splitWord(w, syl, f0, hop) {
  const n = syl.length, s = w.s, e = Math.max(w.e, w.s + 0.06);
  if (n === 1) return [s, e];
  const letters = syl.map((x) => Math.max(1, x.length)), tot = letters.reduce((a, b) => a + b, 0);
  const edges = [s];
  let acc = 0;
  for (let k = 0; k < n - 1; k++) {
    acc += letters[k];
    let t = s + ((e - s) * acc) / tot;
    // look ±60 ms for a dip in the voice or a jump in pitch
    let best = t, score = -1;
    for (let x = t - 0.06; x <= t + 0.06; x += hop) {
      const i = Math.round(x / hop);
      if (i <= 0 || i >= f0.length - 1) continue;
      const sc = (!f0[i] ? 2 : 0) + (f0[i - 1] && f0[i + 1] ? Math.abs(f0[i + 1] - f0[i - 1]) : 0);
      if (sc > score) { score = sc; best = x; }
    }
    edges.push(score >= 1 ? best : t);
  }
  edges.push(e);
  return edges;
}
// runs of steady pitch inside a syllable: [{ s, e, p }] (a run is at least 120 ms, else it joins the one before)
function pitchRuns(v, s, hop) {
  const rounded = v.map((x) => Math.round(x));
  const runs = [];
  for (let i = 0; i < rounded.length; i++) {
    const r = runs[runs.length - 1];
    if (r && Math.abs(rounded[i] - r.p) <= 1) { r.n++; r.vals.push(v[i]); }
    else runs.push({ p: rounded[i], n: 1, vals: [v[i]], i });
  }
  const merged = [];
  for (const r of runs) {
    const m = merged[merged.length - 1];
    if (m && (r.n * hop < 0.12 || Math.abs(r.p - m.p) < 1)) { m.n += r.n; m.vals.push(...r.vals); }
    else merged.push({ ...r });
  }
  if (merged.length > 1 && merged[0].n * hop < 0.12) { merged[1].n += merged[0].n; merged[1].vals.unshift(...merged[0].vals); merged[1].i = merged[0].i; merged.shift(); }
  const total = v.length;
  let at = 0;
  return merged.map((m) => {
    const p = Math.round(median(m.vals));
    const a = s + (at / total) * (total * hop), b = s + ((at + m.n) / total) * (total * hop);
    at += m.n;
    return { s: a, e: b, p };
  });
}

// ---------------------------------------------------------------- lyrics: the words heard, lined up with the real ones
// heard [{ w, s, e, syl }], lines ['…'] -> words with the lyrics' spelling and line numbers (times from what was heard;
// words not heard get times between their neighbours)
const tok = (w) => w.toLowerCase().normalize('NFKD').replace(/[^a-z0-9']/g, '').replace(/'/g, '');
export function alignLyrics(heard, lines, syllabify) {
  const want = [];
  lines.forEach((l, li) => l.split(/\s+/).filter(Boolean).forEach((w) => want.push({ w, line: li })));
  if (!want.length) return heard.map((h) => ({ ...h, line: null }));
  const A = heard.map((h) => tok(h.w)), B = want.map((x) => tok(x.w));
  const n = A.length, m = B.length;
  // edit-distance alignment (match 0, substitute 1 with partial credit for similar words, skip 1)
  const sim = (a, b) => (a === b ? 0 : a && b && (a.startsWith(b) || b.startsWith(a)) ? 0.5 : 1);
  const dp = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  const bt = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  for (let i = 1; i <= n; i++) { dp[i][0] = i * 0.6; bt[i][0] = 1; }
  for (let j = 1; j <= m; j++) { dp[0][j] = j; bt[0][j] = 2; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const a = dp[i - 1][j - 1] + sim(A[i - 1], B[j - 1]), b = dp[i - 1][j] + 0.6, c = dp[i][j - 1] + 1;
    if (a <= b && a <= c) { dp[i][j] = a; bt[i][j] = 0; } else if (b <= c) { dp[i][j] = b; bt[i][j] = 1; } else { dp[i][j] = c; bt[i][j] = 2; }
  }
  const timeOf = new Array(m).fill(null);
  for (let i = n, j = m; i > 0 || j > 0;) {
    const k = bt[i][j];
    if (k === 0) { if (sim(A[i - 1], B[j - 1]) < 1) timeOf[j - 1] = heard[i - 1]; i--; j--; }
    else if (k === 1) i--;
    else j--;
  }
  // words not heard: squeezed in between the heard ones around them
  const out = [];
  for (let j = 0; j < m; j++) {
    const h = timeOf[j];
    if (h) { out.push({ w: want[j].w, s: h.s, e: h.e, syl: syllabify ? syllabify(want[j].w) : h.syl, line: want[j].line }); continue; }
    let a = j - 1; while (a >= 0 && !timeOf[a]) a--;
    let b = j + 1; while (b < m && !timeOf[b]) b++;
    if (a < 0 || b >= m) continue; // before the first / after the last word heard: no idea where
    const t0 = timeOf[a].e, t1 = timeOf[b].s, k = j - a, of = b - a;
    const s = t0 + ((t1 - t0) * (k - 0.5)) / of, e = t0 + ((t1 - t0) * (k + 0.4)) / of;
    if (e - s < 0.05 || t1 - t0 > 6) continue; // a long gap: that bit's probably not sung where we'd guess
    out.push({ w: want[j].w, s, e, syl: syllabify ? syllabify(want[j].w) : [want[j].w], line: want[j].line });
  }
  return out;
}
// a rough English syllable split (Whisper's words come split already; this is for lyrics it didn't hear)
export function roughSyllables(word) {
  const w = word.replace(/[^A-Za-z']/g, '');
  if (w.length <= 3) return [word];
  const parts = w.match(/[^aeiouy]*[aeiouy]+(?:[^aeiouy]*$|[^aeiouy](?=[^aeiouy]))?/gi) || [w];
  if (parts.length > 1 && /^[^aeiouy]*e$/i.test(parts[parts.length - 1])) { parts[parts.length - 2] += parts.pop(); }
  return parts.join('') === w ? parts : [word];
}

// ---------------------------------------------------------------- sections, star power, solos
// bounds: bar numbers where a section starts, labels: which repeat which; named by where the singing is
export function nameSections(grid, analysis, vocals) {
  const bars = barsOf(grid);
  const { bounds = [], labels = [] } = analysis || {};
  if (!bounds.length) return [[0, 'Song']];
  // analysis bar k = the k-th downbeat the beat tracker found; ours may have lead-in bars before it
  const firstDown = grid.down.indexOf(true);
  const barTick = (k) => { const b = bars.find((x) => x.beat >= firstDown) ; const i = bars.indexOf(b) + k; return bars[Math.min(bars.length - 1, Math.max(0, i))].tick; };
  const segs = bounds.map((b, i) => ({ start: barTick(b), end: i + 1 < bounds.length ? barTick(bounds[i + 1]) : Infinity, label: labels[i] }));
  const notes = vocals?.notes || [];
  const sung = (s) => notes.filter((n) => n[0] >= s.start && n[0] < s.end).length;
  const vocalLabels = new Map();
  for (const s of segs) { s.sung = sung(s) > 4; if (s.sung) vocalLabels.set(s.label, (vocalLabels.get(s.label) || 0) + 1); }
  // the sung label that comes back most is the chorus (ties: the later one in the song)
  let chorus = null, most = 1;
  for (const [l, c] of vocalLabels) if (c > most || (c === most && chorus !== null)) { chorus = l; most = c; }
  const count = {};
  const out = [];
  segs.forEach((s, i) => {
    let name;
    if (!s.sung) name = i === 0 ? 'Intro' : i === segs.length - 1 ? 'Outro' : (segs[i - 1]?.sung && segs[i + 1]?.sung ? 'Break' : 'Instrumental');
    else name = s.label === chorus ? 'Chorus' : 'Verse';
    count[name] = (count[name] || 0) + 1;
    out.push([s.start, name, count[name]]);
  });
  // number the ones that come more than once
  const total = {}; for (const [, n] of out) total[n] = (total[n] || 0) + 1;
  return out.map(([t, n, k]) => [t, total[n] > 1 ? `${n} ${k}` : n]);
}
// star power: a phrase every 8-12 bars where there's something to play (on a bar, two bars long at most)
export function autoStar(grid, notes) {
  if (!notes.length) return [];
  const bars = barsOf(grid);
  const out = [];
  let i = 4;
  while (i < bars.length - 2) {
    const b = bars[i], e = bars[Math.min(bars.length - 1, i + (bars[i].beats <= 2 ? 2 : 1) + 1)];
    const inside = notes.filter((n) => n[0] >= b.tick && n[0] < e.tick).length;
    if (inside >= 4) { out.push([b.tick, e.tick - b.tick - 1]); i += 10; } else i += 1;
  }
  return out;
}

// ---------------------------------------------------------------- difficulty tiers for song.ini (0-6)
export function tierOf(grid, notes, kind) {
  if (!notes?.length) return -1;
  const ticks = [...new Set(notes.map((n) => n[0]))];
  const secs = secAt(grid, ticks[ticks.length - 1]) - secAt(grid, ticks[0]);
  const nps = ticks.length / Math.max(10, secs);
  const scale = kind === 'drums' ? [1.5, 2.5, 3.5, 4.5, 5.5, 7] : kind === 'vocals' ? [1, 1.6, 2.2, 2.8, 3.4, 4] : [1, 2, 3, 4, 5.5, 7];
  let t = 0; while (t < 6 && nps > scale[t]) t++;
  return t;
}
