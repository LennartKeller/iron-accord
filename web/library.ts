import { isSavedGame, requireSaveScripts, type SavedGame } from '../src/game/save.ts';
import type { ScriptRegistry } from '../src/scripts/types.ts';

interface Slot {
  id?: number;
  name: string;
  save: SavedGame;
}

const storeName = 'matches';

/** Keep each archive in its own transaction, independent of the live autosave. */
async function slots<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('iron-accord.library', 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName, { keyPath: 'id', autoIncrement: true });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

function download(save: SavedGame, replay: boolean) {
  // A replay contains the starting position and the order log. Omit private
  // agent queues, inboxes, and the final game's live RNG state.
  const data = replay ? {
    format: 'iron-accord-replay', version: 1,
    battle: { version: 1, savedAt: save.savedAt, scene: save.scene, config: save.config,
      mapId: save.mapId, history: save.history, state: save.state, rngState: 0 },
  } : save;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const button = document.createElement('a');
  button.href = URL.createObjectURL(blob);
  button.download = `${save.mapId.replace(/[^a-z0-9_-]/gi, '-')}-day-${save.state.day}.${replay ? 'replay' : 'save'}.json`;
  button.click();
  setTimeout(() => URL.revokeObjectURL(button.href), 30000);
}

export const downloadReplay = (save: SavedGame) => download(save, true);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dialog = $<HTMLDialogElement>('library');
const nameInput = $<HTMLInputElement>('saveName');
const notice = $('libraryNotice');
const files = $<HTMLInputElement>('importFile');
const list = $('saveList');
const playable = (save: SavedGame) => !!save.history?.events.length;

function ask(title: string, label: string, rename?: string): Promise<string | null> {
  const confirm = $<HTMLDialogElement>('slotChoice');
  const input = $<HTMLInputElement>('slotRename');
  $('slotQuestion').textContent = title;
  $('slotAccept').textContent = label;
  input.hidden = rename === undefined;
  input.required = !input.hidden;
  input.value = rename ?? '';
  confirm.returnValue = '';
  confirm.showModal();
  if (!input.hidden) input.select();
  return new Promise(resolve => {
    confirm.addEventListener('close', () => resolve(confirm.returnValue === 'ok' ? input.value.trim() : null), { once: true });
  });
}

function describe(save: SavedGame) {
  const { state, scene } = save;
  return `${scene.name} · Day ${state.day} · ${state.over ? 'Finished' : 'P' + (state.currentPlayerIndex + 1)}`;
}

export function library(options: {
  current: () => SavedGame | null;
  load: (save: SavedGame) => Promise<void>;
  watch: (save: SavedGame) => void;
  results: (save: SavedGame) => void;
  registry: () => ScriptRegistry | null;
  beforeOpen: () => void;
}) {
  let active: SavedGame | null = null;
  let revision = 0;
  const problem = () => { notice.textContent = 'Could not access saved games. You can still export a file.'; };

  async function refresh() {
    const request = ++revision;
    try {
      const all = await slots<Slot[]>('readonly', store => store.getAll());
      if (request !== revision || !dialog.open) return;
      all.sort((a, b) => b.save.savedAt - a.save.savedAt || b.id! - a.id!);
      list.replaceChildren(...all.map(row));
      $('emptySaves').hidden = !!all.length;
    } catch { problem(); }
  }

  async function put(slot: Slot) {
    try {
      await slots('readwrite', store => store.put(slot));
      notice.textContent = `“${slot.name}” saved on this device.`;
      nameInput.value = '';
      await refresh();
    } catch { problem(); }
  }

  function row(slot: Slot) {
    const { save, name, id } = slot;
    const li = document.createElement('li');
    const heading = document.createElement('strong');
    heading.textContent = name;
    const subtitle = document.createElement('small');
    subtitle.textContent = describe(save) + ' · ' + new Date(save.savedAt).toLocaleString();
    const actions = document.createElement('div');
    actions.className = 'slot-actions';
    function action(text: string, run: () => void | Promise<void>) {
      const b = document.createElement('button');
      b.className = 'chip';
      b.textContent = text;
      b.onclick = () => { void run(); };
      actions.append(b);
    }
    action('Load', async () => {
      if (await ask(`Load “${name}” and replace the current autosave?`, 'Load') === null) return;
      try {
        await options.load(save);
        dialog.close();
      } catch {
        notice.textContent = 'Could not load this save. The current autosave has been kept.';
      }
    });
    if (playable(save)) action('Replay', () => options.watch(save));
    if (save.state.over && save.history) action('Results', () => options.results(save));
    action('Export', () => download(save, false));
    action('Rename', async () => {
      const next = await ask('Rename this save', 'Rename', name);
      if (next) await put({ ...slot, name: next });
    });
    if (active) action('Update', async () => {
      if (await ask(`Replace “${name}” with the current position?`, 'Update') !== null && active) {
        await put({ id, name, save: active });
      }
    });
    action('Delete', async () => {
      if (await ask(`Delete “${name}” from this device?`, 'Delete') === null) return;
      try {
        await slots('readwrite', store => store.delete(id!));
        notice.textContent = 'Save deleted.';
        await refresh();
      } catch { problem(); }
    });
    li.append(heading, subtitle, actions);
    return li;
  }

  $('libraryOpen').onclick = () => {
    options.beforeOpen();
    active = options.current();
    $('currentName').textContent = active ? describe(active) : 'No active match';
    $('saveAs').hidden = !active;
    $('exportSave').hidden = !active;
    $('results').hidden = !active?.state.over;
    $('replayOpen').hidden = $('exportReplay').hidden = !active || !playable(active);
    nameInput.placeholder = active ? `${active.scene.name} · Day ${active.state.day}` : 'Save name';
    nameInput.value = '';
    notice.textContent = '';
    dialog.showModal();
    void refresh();
  };
  $('libraryClose').onclick = () => dialog.close();
  $('saveAs').onsubmit = e => {
    e.preventDefault();
    if (active) void put({ name: nameInput.value.trim() || nameInput.placeholder, save: active });
  };
  $('exportSave').onclick = () => { if (active) download(active, false); };
  $('exportReplay').onclick = () => { if (active) downloadReplay(active); };
  $('replayOpen').onclick = () => { if (active) options.watch(active); };
  $('results').onclick = () => { if (active) options.results(active); };
  $('importGame').onclick = () => files.click();
  files.onchange = async () => {
    const file = files.files?.[0];
    files.value = '';
    if (!file) return;
    if (file.size > 32 * 1024 * 1024) { notice.textContent = 'Choose a game file smaller than 32 MB.'; return; }
    try {
      const data = JSON.parse(await file.text());
      const replay = data?.format === 'iron-accord-replay' && data.version === 1;
      const save = replay ? data.battle : data;
      const registry = options.registry();
      if (!registry || !isSavedGame(save) || (replay && !playable(save))) throw Error();
      requireSaveScripts(registry, save);
      if (replay) options.watch(save);
      else {
        const name = file.name.replace(/(\.save)?\.json$/i, '').trim().slice(0, 64);
        await put({ name: name || save.scene.name, save });
      }
    } catch { notice.textContent = 'Invalid or incompatible game file. Your matches are unchanged.'; }
  };
  dialog.addEventListener('close', () => {
    ++revision;
    active = null;
    // Each row owns an entire match, including its initial board and log.
    list.replaceChildren();
  });
}
