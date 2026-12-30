import type { Game } from '../game/game.ts';
import type { Unit } from '../host/unit.ts';
import type { SpriteStore } from '../render/sprites.ts';
import { address, el, icon } from './visuals.ts';
import { portrait } from './portrait.ts';
import { displayName } from './display-name.ts';

type Tile = { x: number; y: number };
const number = (value: number) => Number(value.toFixed(1)).toString();

/** Damage previews use percentage points; units store health on a 0–10 scale. */
export function forecastHealth(hp: number, damagePercent: number): number {
  return Math.max(0, Math.min(10, hp - Math.max(0, damagePercent) / 10));
}

/** Buildings and destructible terrain store raw durability, not unit HP. */
export function forecastDurability(hp: number, damage: number): number {
  return Math.max(0, hp - Math.max(0, damage));
}

/** Caller controls visibility: only pass units/targets already revealed to the viewer. */
export class TacticalPanel {
  readonly element: HTMLElement;
  colorTableForPlayer: (index: number) => string | undefined = () => undefined;
  colorForPlayer: (index: number) => string = () => 'var(--text)';
  private generation = 0;
  private readonly sprites: SpriteStore;

  constructor(parent: HTMLElement, sprites: SpriteStore) {
    this.sprites = sprites;
    this.element = el('section', 'tactical-panel');
    this.element.setAttribute('aria-label', 'Unit information');
    this.element.hidden = true;
    parent.append(this.element);
  }

  hide(): void {
    this.generation++;
    this.element.hidden = true;
    this.element.replaceChildren();
  }

  private reset(battle: boolean): void {
    this.generation++;
    this.element.replaceChildren();
    this.element.hidden = false;
    this.element.classList.toggle('tactical-panel--battle', battle);
    this.element.setAttribute('aria-label', battle ? 'Combat preview' : 'Unit information');
  }

  private unitHeading(game: Game, unit: Unit, caption: string): HTMLElement {
    const seat = unit.getOwner().getPlayerID();
    const header = el('div', 'tactical-unit');
    header.style.setProperty('--seat', this.colorForPlayer(seat));
    const titles = el('div', 'tactical-unit-titles');
    titles.append(el('div', 'eyebrow', 'P' + (seat + 1) + ' · ' + caption),
      el('h2', 'tactical-name', unit.customName || displayName(unit.getUnitID(), game.registry)));
    const art = el('div', 'portrait');
    art.append(portrait(this.sprites, unit.sprites, this.colorTableForPlayer(seat), 'tactical-portrait'));
    header.append(art, titles);
    return header;
  }

  destination(name: string | null, defence?: number) {
    const output = this.element.querySelector<HTMLElement>('.destination');
    if (!output) return;
    output.hidden = !name;
    if (name) {
      output.replaceChildren(el('span', 'eyebrow', 'Destination'), el('b', '', name));
      if (defence !== undefined) output.append(el('span', 'cover', defence + ' ★ defence'));
    }
  }

  private stat(parent: HTMLElement, label: string, value: string, low = false): void {
    const stat = el('div', `tactical-stat${low ? ' tactical-stat--low' : ''}`);
    stat.append(el('dt', 'tactical-stat-label', label), el('dd', 'tactical-stat-value', value));
    parent.append(stat);
  }

  showUnit(game: Game, unit: Unit, tile: Tile = unit): void {
    this.reset(false);
    const heading = this.unitHeading(game, unit, (unit.hasMoved ? 'Done · ' : '') + address(tile));
    const target = el('div', 'destination');
    target.hidden = true;
    heading.append(target);
    this.element.append(heading);
    const stats = el('dl', 'tactical-stats');
    this.stat(stats, 'HP', `${number(Math.max(0, unit.getHp()))} / 10`, unit.getHp() <= 3);
    this.stat(stats, 'Fuel', unit.maxFuel > 0 ? `${number(unit.fuel)} / ${unit.maxFuel}` : '—', unit.maxFuel > 0 && unit.fuel <= unit.maxFuel / 3);
    const ammo = [
      unit.weapon1ID ? (unit.maxAmmo1 > 0 ? `${unit.ammo1}/${unit.maxAmmo1}` : '∞') : '',
      unit.weapon2ID ? (unit.maxAmmo2 > 0 ? `${unit.ammo2}/${unit.maxAmmo2}` : '∞') : '',
    ].filter(Boolean);
    if (unit.getUnitID() === 'APC') {
      this.stat(stats, 'Materials', `${unit.ammo1}/${unit.maxAmmo1}`, unit.ammo1 === 0);
    } else this.stat(stats, 'Ammo', ammo.join(' · ') || '—', unit.maxAmmo1 > 0 && unit.ammo1 === 0);
    this.element.append(stats);
    const terrain = game.map.getTerrain(tile.x, tile.y);
    const terrainName = displayName(terrain.getBuilding()?.getBuildingID() ?? terrain.terrainID, game.registry);
    const details = el('div', 'tactical-details');
    const army = unit.getOwner().getArmy();
    details.append(el('span', '', terrainName + ' · ' + unit.getTerrainDefense(tile.x, tile.y) + ' ★ defence'));
    if (army) details.append(el('span', '', army.toUpperCase()));
    const capacity = unit.getLoadingPlace();
    if (capacity > 0) {
      const names = unit.getOwner() === game.currentPlayer && unit.loaded.length > 0
        ? ` · ${unit.loaded.map(cargo => cargo.customName || displayName(cargo.getUnitID(), game.registry)).join(', ')}` : '';
      details.append(el('span', '', `Cargo ${unit.getLoadedUnitCount()} / ${capacity}${names}`));
    }
    if (unit.getCapturePoints() > 0) details.append(el('span', '', `${unit.canCapture() ? 'Capture' : 'Construction'} ${unit.getCapturePoints()} / 20`));
    this.element.append(details);
  }

  showBattle(
    game: Game, attacker: Unit, from: Tile, target: Tile,
    onConfirm: (reveal: () => void) => void, onCancel: () => void, onSkip: () => void,
  ): void {
    this.reset(true);
    const preview = game.previewBattle(attacker, from, target);
    const defender = game.unitAt(target.x, target.y);
    const title = el('div', 'forecast-title');
    const heading = el('h2', '', 'Combat forecast');
    const hint = el('span', 'muted', preview ? 'Estimated damage' : 'Unavailable');
    title.append(icon('aim'), heading, hint);
    const exchange = el('div', 'tactical-exchange');
    const left = el('div', 'combatant'), right = el('div', 'combatant');
    left.append(this.unitHeading(game, attacker, 'Attacker'));
    const terrain = game.map.getTerrain(target.x, target.y);
    const building = terrain.getBuilding();
    if (defender) right.append(this.unitHeading(game, defender, 'Target'));
    else {
      const field = el('div', 'tactical-unit');
      const labels = el('div', 'tactical-unit-titles');
      labels.append(el('div', 'eyebrow', 'Target · ' + address(target)),
        el('h2', 'tactical-name', displayName(building?.getBuildingID() ?? terrain.terrainID, game.registry)));
      field.append(icon('aim'), labels);
      right.append(field);
    }
    const defending = defender ?? (building && building.getHp() > 0 ? building : terrain);
    const fromHP = attacker.getHp(), targetHP = defending.getHp();
    if (preview) {
      this.outcome(left, 'Counter', fromHP, forecastHealth(fromHP, preview.defender), true);
      this.outcome(right, 'Strike', targetHP, defender
        ? forecastHealth(targetHP, preview.attacker) : forecastDurability(targetHP, preview.attacker), !!defender);
    }
    exchange.append(left, right);
    this.element.append(title, exchange);
    const note = el('p', 'tactical-note', preview ? 'Average damage shown. Actual results vary.' : 'No damage forecast available.');
    this.element.append(note);
    const controls = el('div', 'tactical-controls');
    const back = el('button', 'chip tactical-button', 'Back');
    const fire = el('button', 'chip chip--primary tactical-button tactical-button--fire', 'Fire');
    back.prepend(icon('back'));
    fire.prepend(icon('aim'));
    back.type = fire.type = 'button';
    fire.disabled = !preview;
    const generation = this.generation;
    // Keep the dock and portraits in place during the shot. Use the original
    // units even when the rules have already removed one from the tile.
    const reveal = () => {
      if (generation !== this.generation) return;
      this.element.setAttribute('aria-label', 'Combat result');
      heading.textContent = 'Combat result';
      hint.textContent = 'Actual damage';
      note.textContent = attacker.getHp() <= 0 ? 'Attacker destroyed.'
        : defending.getHp() <= 0 ? 'Target destroyed.' : defender ? 'Both sides survived.' : 'Target still standing.';
      exchange.querySelectorAll('.projected, .health-bar, .forecast-loss').forEach(node => node.remove());
      this.outcome(left, 'Counter', fromHP, Math.max(0, attacker.getHp()), true);
      this.outcome(right, 'Strike', targetHP, Math.max(0, defending.getHp()), !!defender);
    };
    let submitted = false;
    back.addEventListener('click', () => {
      if (submitted || generation !== this.generation) return;
      submitted = true;
      onCancel();
    });
    fire.addEventListener('click', () => {
      if (submitted || !preview || generation !== this.generation) return;
      submitted = true;
      const skip = el('button', 'chip tactical-button', 'Continue');
      skip.append(icon('next'));
      skip.onclick = onSkip;
      controls.classList.add('result-controls');
      controls.removeAttribute('style');
      controls.replaceChildren(skip);
      onConfirm(reveal);
    });
    controls.append(back, fire);
    this.element.append(controls);
  }

  private outcome(column: HTMLElement, label: string, before: number, after: number, unit: boolean) {
    const health = el('div', 'projected');
    const metric = unit ? 'HP' : 'durability';
    if (unit || before > 0) {
      health.append(el('span', '', number(before)), icon('arrow'), el('b', '', number(after)), el('small', '', metric));
      health.setAttribute('aria-label', metric + ' from ' + number(before) + ' to ' + number(after));
      const bar = el('div', 'health-bar' + (unit ? '' : ' durability'));
      const scale = unit ? 10 : before;
      bar.style.setProperty('--start', 100 * Math.max(0, Math.min(1, before / scale)) + '%');
      bar.style.setProperty('--finish', 100 * Math.min(1, after / scale) + '%');
      bar.setAttribute('aria-hidden', 'true');
      column.append(health, bar);
    }
    const loss = el('div', 'forecast-loss', label);
    // A fatal strike can only remove the health that's still on the board.
    const amount = before - after;
    loss.append(el('b', '', amount > 0 ? '−' + number(amount) + (unit ? ' HP' : ' damage') : 'None'));
    column.append(loss);
  }
}
