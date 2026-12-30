import { battleSummary } from '../src/game/history.ts';
import type { SavedGame } from '../src/game/save.ts';
import { description } from '../src/ui/replay-orders.ts';
import { insignia } from '../src/ui/visuals.ts';
import type { ScriptRegistry } from '../src/scripts/types.ts';
import { downloadReplay } from './library.ts';

const $ = (id: string) => document.getElementById(id)!;
const dialog = $('summary') as HTMLDialogElement;
$('summaryClose').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  $('highlights').replaceChildren();
  $('summaryWatch').onclick = $('summaryExport').onclick = null;
});

export function showResults(save: SavedGame, watch: (save: SavedGame, index?: number) => void, registry?: ScriptRegistry) {
  const { history, scene, state } = save;
  if (!state.over || !history) return;
  const { totals, highlights } = battleSummary(history, state);
  const winners = state.over.winner < 0 ? [] : state.players.filter(p => p.team === state.over!.winningTeam);
  const title = state.over.winner < 0 ? 'Draw'
    : winners.length > 1 ? 'Team ' + (state.over.winningTeam + 1) + ' wins' : 'Player ' + (state.over.winner + 1) + ' wins';
  $('summaryTitle').textContent = title;
  $('battleInfo').textContent = [
    scene.name, 'Day ' + state.day, history.events.length.toLocaleString() + (history.events.length === 1 ? ' order' : ' orders'),
    history.partial && 'Recorded from day ' + history.initial.day,
  ].filter(Boolean).join(' · ');
  $('resultsBody').replaceChildren(...totals.map((entry, seat) => {
    const row = document.createElement('tr');
    const name = document.createElement('th');
    name.scope = 'row';
    name.style.setProperty('--seat', scene.players[seat].color);
    name.textContent = 'P' + (seat + 1);
    name.prepend(insignia(seat, scene.players[seat].color));
    row.append(name);
    if (winners.includes(state.players[seat])) row.classList.add('winner');
    for (const value of [entry.deployed, entry.lost, entry.spent, entry.captured, entry.start + ' → ' + entry.held]) {
      const cell = document.createElement('td');
      cell.textContent = value.toLocaleString('en-US');
      row.append(cell);
    }
    return row;
  }));
  $('keyOrders').hidden = !highlights.length;
  $('highlights').replaceChildren(...highlights.map(({ event, index }) => {
    const button = document.createElement('button');
    const day = document.createElement('strong');
    day.textContent = 'Day ' + event.day + ' · P' + (event.seat + 1);
    const line = document.createElement('span');
    line.textContent = description(event, null, registry);
    const arrow = document.createElement('b');
    arrow.textContent = '›';
    button.append(day, line, arrow);
    button.onclick = () => watch(save, index);
    return button;
  }));
  $('summaryActions').hidden = !history.events.length;
  $('summaryWatch').onclick = () => watch(save);
  $('summaryExport').onclick = () => downloadReplay(save);
  dialog.showModal();
  dialog.querySelector('.summary-content')!.scrollTop = 0;
}
