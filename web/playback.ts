import type { SceneRenderer } from '../src/render/renderer.ts';

const SPEEDS = ['Normal', 'Fast', 'Instant'] as const;
const KEY = 'iron-accord.ai-speed.v1';

/** Presentation only. Decisions, game time and combat RNG are independent of this clock. */
export function playback(renderer: SceneRenderer, render: () => void) {
  const toggle = document.querySelector<HTMLButtonElement>('#aiSpeed')!;
  const select = document.querySelector<HTMLSelectElement>('#optSpeed')!;
  let speed = 0;
  let playing = false;
  try { speed = Math.max(0, SPEEDS.findIndex(name => name === localStorage.getItem(KEY))); }
  catch { /* Optional. */ }
  function sync() {
    toggle.textContent = 'AI · ' + SPEEDS[speed];
    toggle.hidden = !playing;
    toggle.title = `Computer speed · tap for ${SPEEDS[(speed + 1) % SPEEDS.length]}`;
    select.value = SPEEDS[speed];
    renderer.durationScale = playing ? [1, 0.3, 0][speed] : 1;
  }
  function change(index: number) {
    speed = index;
    if (playing) renderer.clearAnimations();
    sync();
    render();
    try { localStorage.setItem(KEY, SPEEDS[speed]); } catch { /* Optional. */ }
  }
  toggle.onclick = () => change((speed + 1) % SPEEDS.length);
  select.onchange = () => change(select.selectedIndex);
  sync();
  return {
    active(value: boolean) { playing = value; sync(); },
    get instant() { return playing && speed === 2; },
    get delay() { return [40, 16, 0][speed]; },
  };
}
