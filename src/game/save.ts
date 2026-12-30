import type { Rng } from '../host/globals.ts';
import type { ScriptRegistry } from '../scripts/types.ts';
import type { Scene, SceneTerrain } from '../maps/scene.ts';
import { sanitizeConfig, type GameConfig } from './config.ts';
import type { BattleHistory } from './history.ts';
import type { Game } from './game.ts';
import { restore, snapshot, type GameState } from './snapshot.ts';

export const SAVE_KEY = 'iron-accord.autosave.v1';
export interface Strike {
  x: number;
  y: number;
  target: string;
  source: string;
  loss: number;
  destroyed: boolean;
}
export interface SavedGame {
  history?: BattleHistory;
  reports?: Strike[][];
  passing?: boolean;
  version: 1;
  mapId: string;
  scene: Scene;
  config: GameConfig;
  state: GameState;
  rngState: number;
  savedAt: number;
  agentStates?: Record<string, unknown>;
}
export type SaveStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type SaveReadResult = { status: 'ready'; save: SavedGame }
  | { status: 'empty' | 'invalid' | 'unavailable' };

/**
 * Capture a committed position for immediate serialization. The snapshot owns
 * its rules state and the renderer keeps the original scene immutable. Sharing
 * that scene here avoids a second serialization of the board on every order.
 */
export function captureSave(game: Game, scene: Scene, config: GameConfig, rng: Rng, mapId = scene.id, savedAt = Date.now()): SavedGame {
  return { version: 1, mapId, scene, config: sanitizeConfig(config),
    state: snapshot(game), rngState: rng.getState(), savedAt };
}

/** A detached copy for callers that may edit the scene independently. */
export function createSave(game: Game, scene: Scene, config: GameConfig, rng: Rng, mapId = scene.id, savedAt = Date.now()): SavedGame {
  return captureSave(game, structuredClone(scene), config, rng, mapId, savedAt);
}

const object = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const integer = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number => number(v) && Number.isInteger(v) && v >= min && v <= max;
const string = (v: unknown): v is string => typeof v === 'string';
const scriptId = (v: unknown) => string(v) && /^[A-Z][A-Z_0-9]{0,127}$/.test(v);
const optional = (v: unknown, check: (entry: any) => boolean) => v === undefined || check(v);
const bool = (v: unknown): v is boolean => typeof v === 'boolean';
const array = (v: unknown, check: (entry: any) => boolean): v is any[] => Array.isArray(v) && v.every(check);
const fields = (v: Record<string, any>, keys: string[], check: (entry: any) => boolean) => keys.every(key => check(v[key]));

/** Validate both shape and references before anything reaches the renderer or engine. */
export function isSavedGame(value: unknown): value is SavedGame {
  if (!object(value) || value.version !== 1 || !string(value.mapId) || !integer(value.savedAt)
    || !integer(value.rngState, 0, 0xffffffff)) return false;
  if (!optional(value.passing, bool) || (value.agentStates !== undefined && !object(value.agentStates))) return false;
  const { scene: s, config: c, state: st } = value;
  if (!object(s) || !object(c) || !object(st)
    || !integer(s.width, 1, 256) || !integer(s.height, 1, 256)
    || !fields(s, ['id', 'name', 'author', 'description', 'category'], string)
    || !array(s.players, p => object(p) && fields(p, ['army', 'color', 'colorTable'], string) && integer(p.team) && number(p.funds) && optional(p.defeated, bool))
    || s.players.length < 1 || s.players.length > 16
    || !fields(s, ['spriteIds', 'terrainIds', 'tables'], v => array(v, string)) || !s.terrainIds.length) return false;
  if (value.reports !== undefined && (!array(value.reports, list => array(list, hit =>
    object(hit) && integer(hit.x, 0, s.width - 1) && integer(hit.y, 0, s.height - 1)
    && string(hit.target) && string(hit.source) && number(hit.loss) && bool(hit.destroyed)))
    || value.reports.length !== s.players.length)) return false;
  const seats = s.players.length;
  const owner = (v: unknown) => integer(v, 0, seats - 1);
  const point = (v: any) => object(v) && integer(v.x, 0, s.width - 1) && integer(v.y, 0, s.height - 1);
  const refs = (v: unknown) => array(v, ref => Array.isArray(ref) && ref.length === 2 && integer(ref[0], 0, s.spriteIds.length - 1) && integer(ref[1], -1, s.tables.length - 1));
  const layer = (tile: any, depth = 0): boolean => depth <= 64 && object(tile)
    && scriptId(tile.terrainID) && number(tile.hp) && string(tile.palette)
    && (tile.baseTerrain === null || layer(tile.baseTerrain, depth + 1));
  const supplies = (start: any, depth = 0): boolean => depth <= 16 && object(start)
    && fields(start, ['fuel', 'ammo1', 'ammo2', 'rank', 'capturePoints'], number)
    && bool(start.hasMoved) && bool(start.hidden)
    && array(start.transported, u => supplies(u, depth + 1) && owner(u.playerID) && scriptId(u.unitID) && number(u.hp));
  if (!s.terrainIds.every(scriptId) || !optional(s.terrainDetails, v => array(v, t => layer(t))
      && v.length === s.terrainIds.length && v.every((t, i) => t.terrainID === s.terrainIds[i]))
    || !optional(s.mapFlags, number) || !optional(c.mapFunds, bool) || !optional(c.passDevice, bool)) return false;
  if (!array(s.terrain, row => Array.isArray(row) && row.length === s.width && row.every(v => integer(v, 0, s.terrainIds.length - 1)))
    || s.terrain.length !== s.height || !array(s.tileSprites, refs) || s.tileSprites.length !== s.width * s.height
    || !array(s.units, u => point(u) && scriptId(u.id) && optional(u.start, v => supplies(v)) && owner(u.owner) && number(u.hp) && refs(u.sprites))
    || !array(s.buildings, b => point(b) && scriptId(b.id) && integer(b.owner, -1, seats - 1)
      && optional(b.hp, number) && optional(b.fireCount, number) && refs(b.sprites))) return false;
  if (!['off', 'war', 'shroud'].includes(c.fog) || !fields(c, ['startingFunds', 'fundsModifier', 'unitLimit'], number)
    || !object(c.victoryRules) || !Object.keys(c.victoryRules).every(scriptId) || !Object.values(c.victoryRules).every(v => array(v, number))
    || !array(c.seats, seat => object(seat) && string(seat.army) && owner(seat.team)
      && ['human', 'ai'].includes(seat.controller) && (seat.agent === undefined || string(seat.agent))) || c.seats.length !== seats) return false;
  const uniquePoints = (entries: any[]) => new Set(entries.map(e => `${e.x},${e.y}`)).size === entries.length;
  if (!uniquePoints(s.units) || !uniquePoints(s.buildings)) return false;
  const validState = (st: Record<string, any>) => {
    if (st.visionMemory != null && (!array(st.visionMemory, row => Array.isArray(row)
      && row.length === s.width * s.height && row.every(t => integer(t, 0, 3))) || st.visionMemory.length !== seats)) return false;
    if (!integer(st.day, 1) || !owner(st.currentPlayerIndex) || !integer(st.fogMode, 0, 2) || !integer(st.unitUidCounter)
      || !array(st.players, p => object(p) && string(p.army) && owner(p.team) && number(p.funds) && bool(p.isDefeated)
        && array(p.visionFields, f => point(f) && integer(f.duration) && bool(f.directView) && number(f.visionType))) || st.players.length !== seats
      || !array(st.victoryRules, r => object(r) && scriptId(r.ruleID) && object(r.variables))) return false;
    if (st.over !== null && (!object(st.over) || !integer(st.over.winner, -1, seats - 1)
      || !integer(st.over.winningTeam, -1, seats - 1) || !(st.over.ruleID === null || string(st.over.ruleID))
      || !['hq-captured', 'no-units', 'rule'].includes(st.over.reason))) return false;
    const ids = new Set<number>();
    const unit = (u: any, depth = 0): boolean => {
      if (depth > 16 || !object(u) || !integer(u.uid, 1, st.unitUidCounter) || ids.has(u.uid)
        || !scriptId(u.unitID) || !owner(u.owner) || !fields(u, ['x', 'y'], number)
        || !fields(u, ['hp', 'fuel', 'ammo1', 'ammo2', 'capturePoints', 'rank', 'coUnit', 'aiMode', 'aiPriority'], number)
        || !fields(u, ['hasMoved', 'hidden', 'cloaked'], bool) || !string(u.customName) || !object(u.variables)
        || !fields(u, ['offensiveBonus', 'defensiveBonus', 'movementBonus', 'visionBonus'], v => array(v, b => object(b) && number(b.value) && number(b.duration)))) return false;
      ids.add(u.uid);
      return array(u.loaded, child => unit(child, depth + 1));
    };
    // Some authored bridges have 41 nested terrain layers.
    const terrain = (t: any, depth = 0): boolean => depth <= 64 && point(t) && scriptId(t.terrainID) && number(t.hp)
      && string(t.palette) && number(t.visionHigh) && object(t.variables)
      && (t.baseTerrain === null || (terrain(t.baseTerrain, depth + 1) && t.baseTerrain.x === t.x && t.baseTerrain.y === t.y));
    return array(st.units, u => point(u) && unit(u)) && uniquePoints(st.units)
      && array(st.buildings, b => point(b) && scriptId(b.buildingID) && integer(b.owner, -1, seats - 1)
        && number(b.hp) && number(b.fireCount) && object(b.variables)) && uniquePoints(st.buildings)
      && array(st.terrain, t => terrain(t)) && st.terrain.length === s.width * s.height && uniquePoints(st.terrain);
  };
  if (!validState(st)) return false;
  const h = value.history;
  if (h === undefined) return true;
  if (!object(h) || h.version !== 1 || !optional(h.partial, bool)
    || !object(h.initial) || !validState(h.initial) || !Array.isArray(h.events)) return false;

  const order = (a: any): boolean => {
    if (!object(a)) return false;
    if (a.kind === 'endTurn') return true;
    if (a.kind === 'build') return point(a.at) && scriptId(a.unitId);
    if (!scriptId(a.actionId) || !a.actionId.startsWith('ACTION_')
      || !optional(a.steps, v => array(v, step => string(step) || point(step)) && v.length <= 128)) return false;
    if (a.kind === 'building') return point(a.at);
    return a.kind === 'unit' && integer(a.uid, 1) && point(a.to)
      && (a.actionId === 'ACTION_FIRE' ? point(a.target) : optional(a.target, point));
  };
  return h.events.every(e => object(e) && owner(e.seat) && integer(e.day, 1) && integer(e.rng, 0, 0xffffffff)
    && order(e.action) && optional(e.spent, number) && optional(e.deployed, integer)
    && optional(e.actor, scriptId) && optional(e.captured, scriptId)
    && optional(e.hits, hits => array(hits, hit => object(hit) && owner(hit.seat)
      && scriptId(hit.type) && number(hit.value) && number(hit.hp) && integer(hit.losses))));
}

export function readSave(storage: SaveStorage): SaveReadResult {
  let text: string | null;
  try { text = storage.getItem(SAVE_KEY); } catch { return { status: 'unavailable' }; }
  if (text === null) return { status: 'empty' };
  try {
    const save: unknown = JSON.parse(text);
    return isSavedGame(save) ? { status: 'ready', save } : { status: 'invalid' };
  } catch { return { status: 'invalid' }; }
}
export function writeSave(storage: SaveStorage, save: SavedGame): boolean {
  try {
    if (!isSavedGame(save)) return false;
    storage.setItem(SAVE_KEY, JSON.stringify(save));
    return true;
  } catch { return false; }
}
export function removeSave(storage: SaveStorage): boolean {
  try { storage.removeItem(SAVE_KEY); return true; } catch { return false; }
}

/** Restore into a fresh game made from the saved scene/config, without another beginTurn. */
export function restoreSave(game: Game, rng: Rng, save: SavedGame): void {
  if (!isSavedGame(save) || game.map.width !== save.scene.width || game.map.height !== save.scene.height
    || game.map.players.length !== save.state.players.length) throw new Error('Incompatible saved game');
  requireSaveScripts(game.registry, save);
  restore(game, save.state);
  rng.setState(save.rngState);
}

/** Check file references against the installed rules before constructing a match. */
export function requireSaveScripts(registry: ScriptRegistry, save: SavedGame): void {
  // The registry is shared by all script types. An existing action script,
  // for example, cannot take the place of a unit script during restoration.
  const script = (method: string) => (id: string) => {
    if (!scriptId(id) || !Object.hasOwn(registry, id) || !registry[id]) throw new Error(`Saved game requires missing script: ${id}`);
    if (typeof registry[id][method] !== 'function') throw new Error(`Incompatible saved game script: ${id}`);
  };
  const unit = script('getMovementType');
  const tile = script('getTerrainGroup');
  const building = script('getBuildingGroup');
  const rule = script('getRuleType');
  const order = script('perform');
  const units = (entries: GameState['units']) => {
    for (const u of entries) { unit(u.unitID); units(u.loaded); }
  };
  const terrain = (t: SceneTerrain) => { tile(t.terrainID); if (t.baseTerrain) terrain(t.baseTerrain); };
  const cargo = (data: Scene['units'][number]['start']) => {
    for (const u of data?.transported ?? []) { unit(u.unitID); cargo(u); }
  };
  save.scene.units.forEach(u => { unit(u.id); cargo(u.start); });
  save.scene.buildings.forEach(b => building(b.id));
  save.scene.terrainIds.forEach(tile);
  save.scene.terrainDetails?.forEach(terrain);
  Object.keys(save.config.victoryRules).forEach(rule);
  for (const state of [save.state, save.history?.initial]) {
    if (!state) continue;
    units(state.units);
    state.terrain.forEach(terrain);
    state.buildings.forEach(b => building(b.buildingID));
    state.victoryRules.forEach(r => rule(r.ruleID));
  }
  for (const { action } of save.history?.events ?? []) {
    if (action.kind === 'unit' || action.kind === 'building') order(action.actionId);
    if (action.kind === 'build') unit(action.unitId);
  }
}
