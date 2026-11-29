// Minimal hash router.
//   #            the dashboard (all controls)       #library    YARG's songs      #settings   settings
//   #make[/<project id>]   make a chart from a song's audio (the list, or one project's editor)
// Performer pages (no controls, for phones and screens; the QR button makes these):
//   #stage[/harm1|harm2|harm3]  lyrics      #tab[/<track id>]  tablature
//   #lanes                      every part's note highway (an audience screen)      #click  the drummer's click
//   #keys[/<track id>]          a keyboard part falling onto piano keys
import { reactive } from 'vue';

const MODES = { stage: 'lyrics', tab: 'tab', lanes: 'lanes', click: 'click', keys: 'keys' };
function parse() {
  const h = decodeURIComponent(location.hash.slice(1)).replace(/^yarg\/?/, ''); // old Live Console links (#yarg/stage) work too
  const m = h.match(/^(stage|click|tab|lanes|keys)(?:\/([\w-]+))?$/);
  if (m) return { project: null, view: 'dash', artist: true, mode: MODES[m[1]], part: m[1] === 'stage' ? m[2] || null : null, tabTrack: m[1] === 'tab' || m[1] === 'keys' ? m[2] || null : null };
  const mk = h.match(/^make(?:\/(\w+))?$/);
  if (mk) return { view: 'make', artist: false, mode: null, part: null, tabTrack: null, project: mk[1] || null };
  return { view: ['settings', 'library'].includes(h) ? h : 'dash', artist: false, mode: null, part: null, tabTrack: null, project: null };
}
export const route = reactive(parse());
window.addEventListener('hashchange', () => Object.assign(route, parse()));

export function go(view) { location.hash = view === 'dash' ? '' : view; }
