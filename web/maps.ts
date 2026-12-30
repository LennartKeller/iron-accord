import type { Scene } from '../src/maps/scene.ts';
import { RECOMMENDATIONS, STARTER_MAPS, type MapEntry } from '../src/maps/catalogue.ts';
import { SceneRenderer } from '../src/render/renderer.ts';
import type { SpriteStore } from '../src/render/sprites.ts';
import { drawOverview } from '../src/ui/minimap.ts';
import { el, icon } from '../src/ui/visuals.ts';

const STAR_KEY = 'iron-accord.favourites.v1';
const TAB_KEY = 'iron-accord.map-collection';
const collections = ['recommended', 'allMaps', 'favourites'] as const;
type Collection = typeof collections[number];

const categoryLabel = (category: string) => {
  const players = /^(\d+)_player$/.exec(category);
  if (players) return `${players[1]} players`;
  const words = category.replace(/\.camp$/, '').replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Scrolling through the catalogue shouldn't request hundreds of scenes or
 * keep a full-size canvas for every map the user has passed. */
function thumbnails(list: HTMLElement, sprites: SpriteStore, fetchScene: (id: string) => Promise<Scene>) {
  const cache = new Map<string, HTMLCanvasElement>();
  const pending = new Set<HTMLCanvasElement>();
  const visible = new Set<HTMLCanvasElement>();
  let running = 0;

  async function paint(canvas: HTMLCanvasElement) {
    const id = canvas.dataset.map!;
    canvas.classList.remove('map-preview--missing');
    let still = cache.get(id);
    const ctx = canvas.getContext('2d')!;
    if (!still) {
      const scene = await fetchScene(id);
      if (!visible.has(canvas)) return;
      // The overview is useful immediately, including when only the scene is cached.
      const cell = Math.max(1, Math.ceil(240 / Math.max(scene.width, scene.height)));
      canvas.width = cell * scene.width;
      canvas.height = cell * scene.height;
      drawOverview(ctx, scene, cell);
      canvas.classList.add('map-preview--ready');
      if (!navigator.onLine && !STARTER_MAPS.includes(id)) return;
      still = document.createElement('canvas');
      const art = await new SceneRenderer(still, sprites).preview(scene);
      still.width = cell * scene.width;
      still.height = cell * scene.height;
      const small = still.getContext('2d')!;
      small.imageSmoothingEnabled = art.width > still.width;
      small.drawImage(art, 0, 0, still.width, still.height);
      if (cache.size >= 32) cache.delete(cache.keys().next().value!);
      cache.set(id, still);
    }
    if (!visible.has(canvas)) return;
    canvas.width = still.width;
    canvas.height = still.height;
    ctx.drawImage(still, 0, 0);
    canvas.classList.add('map-preview--ready', 'map-preview--art');
  }

  function pump() {
    while (running < 3 && pending.size) {
      const canvas = pending.values().next().value!;
      pending.delete(canvas);
      running++;
      void paint(canvas).catch(() => canvas.classList.add('map-preview--missing')).finally(() => {
        running--;
        pump();
      });
    }
  }

  const observer = new IntersectionObserver(records => {
    for (const record of records) {
      const canvas = record.target as HTMLCanvasElement;
      if (record.isIntersecting && canvas.isConnected) {
        visible.add(canvas);
        pending.add(canvas);
      } else {
        pending.delete(canvas);
        if (!visible.delete(canvas)) continue;
        canvas.width = canvas.height = 1;
        canvas.classList.remove('map-preview--ready', 'map-preview--art');
      }
    }
    pump();
  }, { root: list, rootMargin: '100px 0px' });
  window.addEventListener('online', () => {
    for (const canvas of visible) if (!canvas.classList.contains('map-preview--art')) pending.add(canvas);
    pump();
  });
  return {
    add(canvas: HTMLCanvasElement) { observer.observe(canvas); },
    reset() { observer.disconnect(); pending.clear(); visible.clear(); },
  };
}

export function mapBrowser(
  entries: MapEntry[], asset: (name: string) => string, pick: (entry: MapEntry) => Promise<void>, sprites: SpriteStore,
) {
  const dialog = document.querySelector<HTMLDialogElement>('#picker')!;
  const list = dialog.querySelector<HTMLUListElement>('#list')!;
  const get = <T extends HTMLElement>(id: string) => dialog.querySelector<T>('#' + id)!;
  const search = get<HTMLInputElement>('search');
  const players = get<HTMLSelectElement>('filterPlayers');
  const category = get<HTMLSelectElement>('filterCategory');
  const size = get<HTMLSelectElement>('filterSize');
  const length = get<HTMLSelectElement>('filterLength');
  const selectors = [players, category, length, size];
  const count = get('filterCount');
  const tags = ['naval', 'deployed'] as const;
  const active = new Set<typeof tags[number]>();
  const favourites = new Set<string>();
  let collection: Collection = 'recommended';
  try {
    const tab = localStorage.getItem(TAB_KEY);
    collection = collections.find(name => name === tab) ?? 'recommended';
    const ids = JSON.parse(localStorage.getItem(STAR_KEY) ?? '[]');
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') favourites.add(id);
  } catch { /* Optional, including in browsers without storage. */ }

  search.placeholder = 'Search ' + entries.length + ' maps';
  for (const n of [...new Set(entries.map(e => e.playerCount))].sort((a, b) => a - b)) {
    players.add(new Option(String(n), String(n)));
  }
  for (const group of [...new Set(entries.map(e => e.category))].sort()) {
    category.add(new Option(categoryLabel(group), group));
  }

  // Fetch only thumbnails in view, sharing requests with the setup dialog.
  const recent = new Map<string, Promise<Scene>>();
  function fetchScene(id: string): Promise<Scene> {
    let request = recent.get(id);
    if (!request) {
      request = fetch(asset(`scenes/${encodeURIComponent(id)}.json`)).then(async response => {
        if (!response.ok) throw Error(`Map unavailable (${response.status})`);
        const loaded = await response.json() as Scene;
        if (loaded.id !== id) throw Error('Wrong map returned');
        return loaded;
      });
      if (recent.size >= 48) recent.delete(recent.keys().next().value!);
      recent.set(id, request);
      request.catch(() => { if (recent.get(id) === request) recent.delete(id); });
    }
    return request;
  }

  const previews = thumbnails(list, sprites, fetchScene);
  function matches(entry: MapEntry, needle: string) {
    if (collection === 'recommended' && !entry.recommended) return false;
    if (collection === 'favourites' && !favourites.has(entry.id)) return false;
    if (needle && ![entry.name, entry.author, categoryLabel(entry.category), entry.id]
      .some(text => text.toLowerCase().includes(needle))) return false;
    if (players.value && Number(players.value) !== entry.playerCount) return false;
    if (category.value && category.value !== entry.category) return false;
    if (length.value && length.value !== entry.length) return false;
    const extent = Math.max(entry.width, entry.height);
    if (size.value && size.value !== (extent <= 20 ? 'small' : extent <= 40 ? 'medium' : 'large')) return false;
    for (const key of active) if (!entry[key]) return false;
    return true;
  }

  function row(entry: MapEntry) {
    const li = el('li', 'maprow');
    const button = el('button', 'map-choice');
    const preview = el('canvas', 'map-preview');
    preview.width = preview.height = 1;
    preview.style.aspectRatio = entry.width + ' / ' + entry.height;
    preview.dataset.map = entry.id;
    preview.setAttribute('aria-hidden', 'true');
    const text = el('span', 'map-info');
    text.append(el('strong', '', entry.name));
    if (entry.author) text.append(el('small', 'map-author', 'by ' + entry.author));
    if (collection === 'recommended') text.append(el('span', 'map-tip', RECOMMENDATIONS[entry.id]));
    const detail = [entry.playerCount + ' players', `${entry.width}×${entry.height}`, entry.length,
      entry.naval && 'naval', entry.deployed && 'deployed'];
    text.append(el('small', 'map-stats', detail.filter(Boolean).join(' · ')));
    button.append(preview, text);
    button.onclick = () => { void pick(entry); };
    const star = el('button', 'map-star');
    star.setAttribute('aria-label', `Favourite ${entry.name}`);
    star.append(icon('star'));
    const updateStar = () => star.setAttribute('aria-pressed', String(favourites.has(entry.id)));
    updateStar();
    star.onclick = () => {
      if (!favourites.delete(entry.id)) favourites.add(entry.id);
      updateStar();
      if (collection === 'favourites') {
        const next = li.nextElementSibling ?? li.previousElementSibling;
        li.remove();
        if (next) {
          next.querySelector('button')?.focus({ preventScroll: true });
          showCount(list.childElementCount);
        } else {
          render();
          get(collection).focus();
        }
      }
      try { localStorage.setItem(STAR_KEY, JSON.stringify([...favourites])); }
      catch { count.textContent = 'Favourites kept in this tab only'; }
    };
    li.append(button, star);
    previews.add(preview);
    return li;
  }

  function showCount(amount: number) {
    const starters = collection === 'recommended' ? 'starter ' : '';
    count.textContent = amount ? `${amount} ${starters}map${amount === 1 ? '' : 's'}` : 'No matches';
  }
  function render() {
    previews.reset();
    for (const key of collections) get(key).setAttribute('aria-pressed', String(key === collection));
    const needle = search.value.toLowerCase().trim();
    const results = entries.filter(entry => matches(entry, needle));
    const recommended = collection === 'recommended';
    if (recommended) results.sort((a, b) => STARTER_MAPS.indexOf(a.id) - STARTER_MAPS.indexOf(b.id));
    const filters = selectors.filter(control => control.value).length + active.size;
    get('clearFilters').hidden = !filters && !needle;
    get('starterNote').hidden = !recommended || !!filters || !!needle;
    get('filterToggle').classList.toggle('applied', !!filters);
    list.classList.toggle('featured', recommended);
    showCount(results.length);
    list.replaceChildren(...results.map(row));
    if (!results.length) {
      list.append(el('li', 'map-empty', collection === 'favourites' && !favourites.size
        ? 'Star a map to keep it here.' : 'Try a different search or reset your filters.'));
    }
    list.scrollTop = 0;
  }
  search.oninput = () => {
    if (search.value.trim() && collection === 'recommended') collection = 'allMaps';
    render();
  };
  get('filterToggle').onclick = () => {
    const panel = get('filters');
    panel.hidden = !panel.hidden;
    get('filterToggle').setAttribute('aria-expanded', String(!panel.hidden));
  };
  for (const control of selectors) control.onchange = render;
  for (const key of collections) get(key).onclick = () => {
    collection = key;
    render();
    try { localStorage.setItem(TAB_KEY, key); } catch { /* Optional. */ }
  };
  for (const key of tags) get(key).onclick = () => {
    if (!active.delete(key)) active.add(key);
    get(key).setAttribute('aria-pressed', String(active.has(key)));
    render();
  };
  get('clearFilters').onclick = () => {
    for (const control of [...selectors, search]) control.value = '';
    for (const key of active) get(key).setAttribute('aria-pressed', 'false');
    active.clear();
    render();
  };
  get('close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => previews.reset());
  return {
    fetchScene,
    open() { render(); dialog.showModal(); get(collection).focus({ preventScroll: true }); },
    error(message: string) { count.textContent = message; },
  };
}
