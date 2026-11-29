// A chart (server/makechart.mjs) as a Rock Band-style notes.mid, the way YARG / Clone Hero read it:
//   track 0      the song's name, a tempo per beat (from the beat grid), time signatures (beats per bar)
//   PART DRUMS   easy 60-64 · medium 72-76 · hard 84-88 · expert 96-100 (kick, red, yellow, blue, green);
//                yellow/blue/green are cymbals unless a tom marker covers them (110 yellow, 111 blue, 112 green)
//   PART GUITAR / PART BASS / PART KEYS   the same note ranges (green…orange); forced HOPO / strum per difficulty
//                (expert 101/102, hard 89/90, medium 77/78, easy 65/66), taps 104, open notes 95/83/71/59
//                (with [ENHANCED_OPENS])
//   all parts    star power 116, solos 103
//   PART VOCALS  pitches 36-84, each with its syllable (a lyric event), phrases 105
//   EVENTS       [section …], [music_start], [music_end], [end]
//   BEAT         12 on each bar's first beat, 13 on the others
import { RES, F, D, DIFFS, barsOf } from './makechart.mjs';

const BASE = { expert: 96, hard: 84, medium: 72, easy: 60 };
const HOPO_NOTE = { expert: 101, hard: 89, medium: 77, easy: 65 };
const SHORT = RES / 8; // a note with no sustain: a 32nd (sustains start at a third of a beat)

function vlq(n) {
  const out = [n & 0x7f];
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
  return out;
}
const text = (s) => [...Buffer.from(s, 'utf8')];
function meta(type, bytes) { return [0xff, type, ...vlq(bytes.length), ...bytes]; }

// a track: name + events [{ tick, bytes, order }] -> the track's bytes
function track(name, events) {
  const evs = [{ tick: 0, order: -1, bytes: meta(0x03, text(name)) }, ...events].sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body = [];
  let last = 0;
  for (const e of evs) { body.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes); last = Math.max(last, e.tick); }
  body.push(0, 0xff, 0x2f, 0);
  const len = body.length;
  return Buffer.from([0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...body]);
}
// a note's on and off (offs before ons at the same tick, so a note can end where the next starts)
function note(list, tick, len, n, vel = 100, ch = 0) {
  list.push({ tick, order: 1, bytes: [0x90 | ch, n, vel] });
  list.push({ tick: tick + Math.max(1, len), order: 0, bytes: [0x80 | ch, n, 0] });
}
const textEv = (list, tick, s, type = 0x01) => list.push({ tick, order: 0.5, bytes: meta(type, text(s)) });

export function chartToMidi(chart) {
  const { grid } = chart;
  const tracks = [];
  // ---- tempo map
  const t0 = [];
  const b = grid.beats;
  let lastUs = -1;
  for (let i = 0; i < b.length - 1; i++) {
    const us = Math.max(60000, Math.min(4000000, Math.round((b[i + 1] - b[i]) * 1e6)));
    if (us !== lastUs) { t0.push({ tick: i * RES, order: 0, bytes: meta(0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255]) }); lastUs = us; }
  }
  let lastTs = 0;
  for (const bar of barsOf(grid)) {
    const n = Math.max(1, Math.min(32, bar.beats));
    if (n !== lastTs) { t0.push({ tick: bar.tick, order: 0, bytes: meta(0x58, [n, 2, 24, 8]) }); lastTs = n; }
  }
  tracks.push(track(chart.meta?.name || 'yargDash chart', t0));
  const endTick = (b.length - 1) * RES;

  // ---- instruments
  const names = { drums: 'PART DRUMS', bass: 'PART BASS', guitar: 'PART GUITAR', keys: 'PART KEYS' };
  for (const key of ['drums', 'bass', 'guitar', 'keys']) {
    const p = chart.parts?.[key];
    if (!p || !DIFFS.some((d) => p.diffs?.[d]?.length)) continue;
    const ev = [];
    const drums = key === 'drums';
    if (!drums && DIFFS.some((d) => p.diffs[d]?.some((n) => n[2] === 5))) textEv(ev, 0, '[ENHANCED_OPENS]');
    const toms = { 2: [], 3: [], 4: [] };
    for (const d of DIFFS) {
      for (const [tk, len, lane, flags] of p.diffs[d] || []) {
        if (drums) {
          if (lane === 0 && flags & D.KICK2) { if (d === 'expert') note(ev, tk, SHORT, 95); continue; }
          note(ev, tk, SHORT, BASE[d] + lane);
          if (lane >= 2 && !(flags & D.CYM)) toms[lane].push(tk);
        } else {
          const n = lane === 5 ? BASE[d] - 1 : BASE[d] + lane;
          note(ev, tk, len > 0 ? len : SHORT, n);
          if (flags & F.HOPO) note(ev, tk, SHORT, HOPO_NOTE[d]);
          else if (flags & F.STRUM) note(ev, tk, SHORT, HOPO_NOTE[d] + 1);
          if (flags & F.TAP && d === 'expert') note(ev, tk, SHORT, 104);
        }
      }
    }
    // tom markers: one per tom note's moment (the same moment in every difficulty)
    for (const [lane, ticks] of Object.entries(toms)) for (const tk of new Set(ticks)) note(ev, tk, SHORT, 108 + Number(lane));
    for (const [tk, len] of p.star || []) note(ev, tk, Math.max(1, len), 116);
    for (const [tk, len] of p.solo || []) note(ev, tk, Math.max(1, len), 103);
    tracks.push(track(names[key], ev));
  }

  // ---- vocals
  const v = chart.vocals;
  if (v?.notes?.length) {
    const ev = [];
    for (const [tk, len, pitch, lyric] of v.notes) {
      const isSlide = lyric === '+';
      note(ev, tk, Math.max(1, len), pitch ? Math.max(36, Math.min(84, pitch)) : 50);
      textEv(ev, tk, isSlide ? '+' : pitch ? lyric : lyric.endsWith('#') ? lyric : `${lyric}#`, 0x05);
    }
    for (const [tk, len] of v.phrases || []) note(ev, tk, Math.max(1, len), 105);
    tracks.push(track('PART VOCALS', ev));
  }

  // ---- events
  const ev = [];
  for (const [tk, name] of chart.sections || []) textEv(ev, tk, `[section ${name}]`);
  const firstNote = Math.min(...['drums', 'bass', 'guitar', 'keys'].map((k) => chart.parts?.[k]?.diffs?.expert?.[0]?.[0] ?? Infinity), v?.notes?.[0]?.[0] ?? Infinity);
  textEv(ev, isFinite(firstNote) ? Math.max(0, firstNote - RES * 4) : 0, '[music_start]');
  const lastTick = chart.endTick || endTick - RES * 4;
  textEv(ev, lastTick, '[music_end]');
  textEv(ev, lastTick + RES, '[end]');
  tracks.push(track('EVENTS', ev));

  // ---- beat track
  const bt = [];
  grid.beats.slice(0, -1).forEach((_, i) => { if (i * RES <= lastTick) note(bt, i * RES, RES / 4, grid.down[i] ? 12 : 13); });
  tracks.push(track('BEAT', bt));

  const head = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, (RES >> 8) & 255, RES & 255]);
  return Buffer.concat([head, ...tracks]);
}
