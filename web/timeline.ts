import type { BattleEvent } from '../src/game/history.ts';
import type { Scene } from '../src/maps/scene.ts';
import type { ScriptRegistry } from '../src/scripts/types.ts';
import { displayName } from '../src/ui/display-name.ts';
import { groupMarkers, timelineData, type Moment, type Perspective } from '../src/ui/replay-timeline.ts';
import { el, icon } from '../src/ui/visuals.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pageSize = 40;

/** One track per replay. Marker positions are order counts, on the same scale
 * as the native range control, including its initial position at zero. */
export function replayTimeline(jump: (order: number) => void, pause: () => void) {
  const panel = $('moments');
  const list = $('momentsList');
  const toggle = $('momentsToggle');
  const track = $('timeline');
  const dots = $('markers');
  const days = $('timelineDays');
  const bands = $<HTMLCanvasElement>('turnBands');
  const earlier = $<HTMLButtonElement>('earlierMoments');
  const later = $<HTMLButtonElement>('laterMoments');
  let data = timelineData([], 'all');
  let players: Scene['players'] = [];
  let scripts: ScriptRegistry | undefined;
  let index = 0, page = 0, activeIndex = -1;
  let buttons: Array<() => void> = [];

  function drawer(open: boolean) {
    panel.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      pause();
      follow();
      $('momentsClose').focus({ preventScroll: true });
    } else if (panel.contains(document.activeElement)) toggle.focus({ preventScroll: true });
  }
  function closeDrawer() {
    if (panel.classList.contains('open')) drawer(false);
  }
  matchMedia('(max-width: 930px), (max-height: 560px)').addEventListener('change', closeDrawer);
  toggle.onclick = () => drawer(!panel.classList.contains('open'));
  $('momentsClose').onclick = () => drawer(false);
  $('replay').addEventListener('cancel', event => {
    if (!panel.classList.contains('open')) return;
    event.preventDefault();
    drawer(false);
  });

  function describe(moment: Moment) {
    const { captured, hit, actor, day, seat, order } = moment;
    const label = (id: string) => displayName(id, scripts);
    const title = captured ? 'Captured ' + label(captured) : hit
      ? (hit.losses ? 'Destroyed ' : 'Hit ') + label(hit.type) : 'Attack';
    const detail = ['Day ' + day, 'P' + (seat + 1), actor && label(actor)].filter(Boolean).join(' · ');
    const loss = hit ? '−' + hit.hp + ' HP' : '';
    const hint = ['Order ' + order, title, loss, detail].filter(Boolean).join(' · ');
    return { title, detail, loss, hint };
  }

  function showPage(pageNumber: number) {
    page = pageNumber;
    const first = pageNumber * pageSize;
    const end = Math.min(data.moments.length, first + pageSize);
    const rows = data.moments.slice(first, end).map((moment, i) => {
      const row = el('button', 'event');
      const caption = el('span', 'event-caption');
      const { title, detail, loss, hint } = describe(moment);
      caption.append(el('strong', '', title), el('small', '', detail));
      const tag = el('span', 'event-kind', loss);
      tag.append(icon(moment.captured ? 'flag' : 'aim'));
      row.classList.toggle('capture', !!moment.captured);
      row.append(el('span', 'event-number', String(first + i + 1).padStart(2, '0')), caption, tag);
      row.title = hint;
      row.dataset.order = String(moment.order);
      row.setAttribute('aria-label', hint);
      if (index === moment.order) row.setAttribute('aria-current', 'true');
      row.onclick = () => jump(moment.order);
      return row;
    });
    list.replaceChildren(...rows);
    list.scrollTop = 0;
    $('momentPages').hidden = data.moments.length <= pageSize;
    $('momentRange').textContent = (first + 1) + '–' + end + ' / ' + data.moments.length;
    earlier.disabled = first === 0;
    later.disabled = end === data.moments.length;
  }
  earlier.onclick = () => { pause(); showPage(page - 1); };
  later.onclick = () => { pause(); showPage(page + 1); };

  function follow() {
    if (!data.moments.length) return;
    // Find the next event in a long recording without scanning every event on every step.
    let low = 0, high = data.moments.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (data.moments[mid].order < index) low = mid + 1;
      else high = mid;
    }
    const nextPage = Math.floor(low / pageSize);
    activeIndex = data.moments[low].order === index ? low : -1;
    if (nextPage !== page) showPage(nextPage);
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const active = list.children[low % pageSize] as HTMLElement;
    if (activeIndex !== -1) active.setAttribute('aria-current', 'true');
    const y = active.offsetTop;
    if (y < list.scrollTop || y + active.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = y - list.clientHeight / 3;
    }
  }

  function draw() {
    dots.replaceChildren();
    days.replaceChildren();
    buttons = [];
    const width = track.clientWidth;
    const { length, moments, turns } = data;
    if (!width || !length) return;
    bands.width = Math.round(width * Math.min(devicePixelRatio || 1, 3));
    bands.height = 8;
    const ctx = bands.getContext('2d')!;
    let lastDay = -1, lastLabel = -Infinity;
    for (const turn of turns) {
      const start = turn.start / length, end = turn.end / length;
      const left = Math.round(start * bands.width);
      ctx.fillStyle = players[turn.seat]?.color ?? '#8ba3ac';
      ctx.fillRect(left, 0, Math.max(1, Math.round(end * bands.width) - left - 2), 8);
      if (turn.day === lastDay) continue;
      lastDay = turn.day;
      const x = Math.min(width - 54, start * width);
      if (x - lastLabel < 62) continue;
      const day = el('span', 'eyebrow', 'Day ' + turn.day);
      day.style.left = x + 'px';
      days.append(day);
      lastLabel = x;
    }
    for (const { first, last, position } of groupMarkers(moments, length, width)) {
      const button = el('button', 'marker');
      button.style.left = position * 100 + '%';
      const count = last - first + 1;
      const clustered = count > 1;
      const marker = moments[first];
      const message = describe(marker).hint;
      button.classList.toggle('capture', !!marker.captured && !clustered);
      button.classList.toggle('group', clustered);
      button.textContent = clustered ? (count > 99 ? '99+' : '×' + count) : String(first + 1);
      if (button.textContent.length > 3) button.replaceChildren(icon(marker.captured ? 'flag' : 'aim'));
      button.dataset.order = String(marker.order);
      let next = -1;
      buttons.push(() => {
        const selected = activeIndex >= first && activeIndex <= last;
        if (selected) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
        button.classList.toggle('past', index > moments[last].order);
        const target = selected && activeIndex < last ? activeIndex + 1 : first;
        if (target === next) return;
        next = target;
        const hint = clustered ? count + ' moments · Next ' + describe(moments[next]).hint : message;
        button.title = hint;
        button.setAttribute('aria-label', hint);
      });
      button.onclick = () => jump(moments[next].order);
      dots.append(button);
    }
    buttons.forEach(update => update());
  }
  new ResizeObserver(draw).observe(track);

  function reset() {
    data = timelineData([], 'all');
    players = [];
    scripts = undefined;
    index = page = 0;
    activeIndex = -1;
    panel.hidden = toggle.hidden = true;
    closeDrawer();
    list.replaceChildren();
    $('momentRange').textContent = $('momentTotal').textContent = '';
    bands.width = 0;
    draw();
  }

  return {
    reset,
    closeDrawer,
    load(events: BattleEvent[], seats: Scene['players'], registry: ScriptRegistry, perspective: Perspective) {
      reset();
      data = timelineData(events, perspective);
      players = seats;
      scripts = registry;
      const count = data.moments.length;
      panel.hidden = toggle.hidden = count === 0;
      $('momentsTitle').textContent = typeof perspective === 'number' ? 'P' + (perspective + 1) + ' orders' : 'Key moments';
      $('momentTotal').textContent = count + (count === 1 ? ' moment' : ' moments');
      if (count) showPage(0);
      draw();
    },
    select(order: number) {
      index = order;
      follow();
      buttons.forEach(update => update());
    },
  };
}
