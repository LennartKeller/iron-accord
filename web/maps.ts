import type { Scene } from '../src/maps/scene.ts';
import { RECOMMENDATIONS, type MapEntry } from '../src/maps/catalogue.ts';
import { drawOverview, overviewCell } from '../src/ui/minimap.ts';

const STAR_KEY = 'iron-accord.favourites.v1';
const categoryLabel = (category: string) => {
  const players = /^(\d+)_player$/.exec(category);
  if (players) return `${players[1]} players`;
  const words = category.replace(/\.camp$/, '').replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function mapBrowser(
  entries: MapEntry[], asset: (name: string) => string, pick: (entry: MapEntry) => Promise<void>,
) {
  const dialog = document.querySelector<HTMLDialogElement>('#picker')!;
  const list = dialog.querySelector<HTMLUListElement>('#list')!;
  const get = <T extends HTMLElement>(id: string) => dialog.querySelector<T>('#' + id)!;
  const search = get<HTMLInputElement>('search');
  const players = get<HTMLSelectElement>('filterPlayers');
  const category = get<HTMLSelectElement>('filterCategory');
  const size = get<HTMLSelectElement>('filterSize');
  const length = get<HTMLSelectElement>('filterLength');
  const count = get('filterCount');
  const filters = ['recommended', 'favourites', 'naval', 'deployed'] as const;
  const active = new Set<typeof filters[number]>();
  const favourites = new Set<string>();
  try {
    const ids = JSON.parse(localStorage.getItem(STAR_KEY) ?? '[]');
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') favourites.add(id);
  } catch { /* Optional, including in browsers without storage. */ }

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

  const observer = new IntersectionObserver(records => {
    for (const record of records) {
      if (!record.isIntersecting || !record.target.isConnected) continue;
      const preview = record.target as HTMLCanvasElement;
      observer.unobserve(preview);
      void fetchScene(preview.dataset.map!).then(scene => {
        if (!preview.isConnected) return;
        const cell = overviewCell(scene, preview.width, preview.height);
        const ctx = preview.getContext('2d')!;
        ctx.translate((preview.width - scene.width * cell) / 2, (preview.height - scene.height * cell) / 2);
        drawOverview(ctx, scene, cell);
        preview.classList.add('map-preview--ready');
      }).catch(() => { preview.classList.add('map-preview--missing'); });
    }
  }, { root: list, rootMargin: '170px' });

  function matches(entry: MapEntry, needle: string) {
    if (needle && ![entry.name, entry.author, categoryLabel(entry.category), entry.id]
      .some(text => text.toLowerCase().includes(needle))) return false;
    if (players.value && Number(players.value) !== entry.playerCount) return false;
    if (category.value && category.value !== entry.category) return false;
    if (length.value && length.value !== entry.length) return false;
    const extent = Math.max(entry.width, entry.height);
    if (size.value && size.value !== (extent <= 20 ? 'small' : extent <= 40 ? 'medium' : 'large')) return false;
    for (const key of active) {
      if (key === 'favourites' ? !favourites.has(entry.id) : !entry[key]) return false;
    }
    return true;
  }

  function row(entry: MapEntry) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'map-choice';
    const preview = document.createElement('canvas');
    preview.className = 'map-preview';
    preview.width = 144;
    preview.height = 108;
    preview.dataset.map = entry.id;
    preview.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = entry.name;
    const detail = document.createElement('small');
    detail.textContent = [`${entry.width}×${entry.height}`, categoryLabel(entry.category),
      entry.length, entry.naval && 'naval', entry.deployed && 'deployed'].filter(Boolean).join(' · ');
    text.append(detail);
    if (active.has('recommended') && entry.recommended) {
      const tip = document.createElement('small');
      tip.textContent = RECOMMENDATIONS[entry.id];
      text.append(tip);
    } else if (entry.author) {
      const by = document.createElement('small');
      by.textContent = entry.author;
      text.append(by);
    }
    button.append(preview, text);
    button.addEventListener('click', () => { void pick(entry); });
    const star = document.createElement('button');
    star.className = 'map-star';
    star.type = 'button';
    star.setAttribute('aria-label', `Favourite ${entry.name}`);
    const updateStar = () => {
      const on = favourites.has(entry.id);
      star.setAttribute('aria-pressed', String(on));
      star.textContent = on ? '★' : '☆';
    };
    updateStar();
    star.addEventListener('click', () => {
      if (!favourites.delete(entry.id)) favourites.add(entry.id);
      updateStar();
      if (active.has('favourites')) render();
      try { localStorage.setItem(STAR_KEY, JSON.stringify([...favourites])); }
      catch { count.textContent = 'Favourites kept in this tab only'; }
    });
    li.append(button, star);
    observer.observe(preview);
    return li;
  }

  function render() {
    observer.disconnect();
    const needle = search.value.toLowerCase().trim();
    const results = entries.filter(entry => matches(entry, needle));
    count.textContent = results.length ? `${results.length} map${results.length === 1 ? '' : 's'}` : 'No matches';
    list.replaceChildren(...results.map(row));
    list.scrollTop = 0;
  }
  search.addEventListener('input', render);
  for (const control of [players, category, length, size]) control.addEventListener('change', render);
  for (const key of filters) get(key).addEventListener('click', () => {
    if (!active.delete(key)) active.add(key);
    get(key).setAttribute('aria-pressed', String(active.has(key)));
    render();
  });
  get('clearFilters').addEventListener('click', () => {
    for (const control of [players, category, length, size, search]) control.value = '';
    for (const key of active) get(key).setAttribute('aria-pressed', 'false');
    active.clear();
    render();
  });
  get('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => observer.disconnect());
  return {
    fetchScene,
    open() { render(); dialog.showModal(); },
    error(message: string) { count.textContent = message; },
  };
}
