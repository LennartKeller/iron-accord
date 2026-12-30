import type { Game } from '../src/game/game.ts';
import type { Player, Unit } from '../src/host/index.ts';
import type { Scene } from '../src/maps/scene.ts';
import type { SpriteStore } from '../src/render/sprites.ts';
import { unitVisibleToViewer } from '../src/render/visibility.ts';
import { address, el, funds, icon, insignia, type Icon } from '../src/ui/visuals.ts';
import { portrait } from '../src/ui/portrait.ts';
import { displayName } from '../src/ui/display-name.ts';
import type { Point } from '../src/ui/building-orders.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function gameTools() {
  const menu = $<HTMLDialogElement>('gameMenu');
  document.querySelectorAll<HTMLElement>('[data-icon]').forEach(node => {
    node.prepend(icon(node.dataset.icon as Icon));
  });
  $('gameMenuOpen').onclick = $('turn').onclick = () => menu.showModal();
  $('gameMenuClose').onclick = () => menu.close();
  menu.querySelector('.tool-grid')!.addEventListener('click', event => {
    if ((event.target as Element).closest('button:enabled')) menu.close();
  }, true);
  $('mapShortcut').onclick = () => $('pick').click();
  $('saveShortcut').onclick = () => $('libraryOpen').click();
  $('menuFit').onclick = () => { menu.close(); $('fit').click(); };

  const toggle = $('railToggle');
  const wide = matchMedia('(min-width: 960px) and (min-height: 580px)');
  const setSidebar = (open: boolean) => {
    $('workspace').classList.toggle('collapsed', !open && wide.matches);
    toggle.setAttribute('aria-pressed', String(open));
    toggle.title = open ? 'Hide sidebar' : 'Show sidebar';
  };
  const key = 'iron-accord.sidebar';
  wide.onchange = () => setSidebar(toggle.getAttribute('aria-pressed') !== 'false');
  try { setSidebar(localStorage.getItem(key) !== 'closed'); } catch { /* Optional. */ }
  toggle.onclick = () => {
    const open = toggle.getAttribute('aria-pressed') !== 'true';
    setSidebar(open);
    try { localStorage.setItem(key, open ? 'open' : 'closed'); } catch { /* Optional. */ }
  };
  return menu;
}

/** Keep all balances in the menu even when only the active one fits the HUD. */
export function renderTurn(game: Game, scene: Scene, viewer: Player | null) {
  const seat = game.currentPlayerIndex;
  const player = game.currentPlayer;
  const name = el('b', 'hud-seat', 'P' + (seat + 1));
  name.append(insignia(seat, scene.players[seat].color));
  const balance = el('b', 'balance', funds(player.funds));
  balance.prepend(icon('coin'));
  const day = el('b', 'hud-day', 'Day ' + game.day);
  const income = el('span', 'income', '+' + Math.round(game.calcIncome(player)).toLocaleString('en-US'));
  income.title = 'Income per day';
  $('turn').replaceChildren(name, day, balance, income);
  $('players').replaceChildren(...game.map.players.map((member, index) => {
    const row = el('div', 'player-row');
    const seen = member.units.filter(u => unitVisibleToViewer(u, viewer)).length;
    row.classList.toggle('active', index === seat);
    row.classList.toggle('out', member.isDefeated);
    const count = member.isDefeated ? 'Defeated' : seen + ' visible unit' + (seen === 1 ? '' : 's');
    row.append(insignia(index, scene.players[index].color), el('b', '', 'P' + (index + 1)),
      el('span', '', count), el('strong', '', funds(member.funds)));
    return row;
  }));
}

export function mapTitle(scene: Scene) {
  const title = $('title');
  title.textContent = scene.name;
  if (scene.author) title.append(el('span', '', 'by ' + scene.author));
  title.title = [scene.name, scene.author].filter(Boolean).join(' — ');
  const info = $('mapInfo');
  info.textContent = scene.name;
  info.append(el('small', '', [scene.author, scene.width + '×' + scene.height, scene.players.length + ' players'].filter(Boolean).join(' · ')));
}

/** Only human, controllable units belong here, never a computer opponent's pending orders. */
export function renderRoster(
  game: Game, scene: Scene, sprites: SpriteStore, pending: Unit[], bases: Point[], disabled: boolean,
  choose: (tile: Point) => void,
) {
  const list = $('roster');
  const count = pending.length || bases.length;
  $('readyPanel').hidden = !count;
  $('readyTitle').textContent = pending.length ? 'Ready to move' : 'Available bases';
  $('readyCount').textContent = String(count) + (pending.length ? ' ready' : ' sites');
  const table = scene.players[game.currentPlayerIndex].colorTable;
  const buttons = (pending.length ? pending : bases).map(point => {
    const unit = pending.length ? point as Unit : undefined;
    const type = unit?.getUnitID() ?? game.map.getTerrain(point.x, point.y).getBuilding()!.getBuildingID();
    const label = unit?.customName || displayName(type, game.registry);
    const row = el('button', 'ready-unit');
    row.dataset.tile = address(point);
    row.disabled = disabled;
    row.title = label + ' · ' + address(point);
    row.setAttribute('aria-label', row.title + (unit ? ' · ' + Math.ceil(unit.getHp()) + ' HP' : ''));
    row.append(unit ? portrait(sprites, unit.sprites, table, 'ready-art') : icon('flag'),
      el('b', 'ready-name', label), el('span', 'ready-at', address(point)));
    if (unit) row.append(el('span', 'ready-hp', Math.ceil(unit.getHp()) + ' HP'));
    row.append(icon('next'));
    row.onclick = () => choose(point);
    return row;
  });
  list.replaceChildren(...buttons);
}

export function markReadyUnit(selected: Point | null) {
  const list = $('roster');
  const active = list.querySelector('[aria-current]');
  const row = selected && list.querySelector(`[data-tile="${address(selected)}"]`);
  if (active === row) return;
  active?.removeAttribute('aria-current');
  if (row) {
    row.setAttribute('aria-current', 'true');
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
