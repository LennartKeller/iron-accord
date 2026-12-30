import { GameEnums } from '../host/enums.ts';
import type { GameMap } from '../host/gamemap.ts';
import type { Scene } from './scene.ts';

export const DEFAULT_MAP_ID = 'pre-deployed-8-bridge-isles';
export const QUICK_MAP_ID = 'pre-deployed-crosspaths';
/** Each recommendation is playable from a fresh offline installation. */
export const RECOMMENDATIONS: Record<string, string> = {
  [QUICK_MAP_ID]: 'Four units apiece. A quick duel with no production.',
  [DEFAULT_MAP_ID]: 'Defend narrow bridges with a ready-made army.',
  '2-player-basin-forest': 'Learn to build and capture on a tiny map.',
  '2-player-wing-cape': 'Both players start with a factory and three towns.',
  '2-player-eerie-lake': 'Build a fleet from matching ports on the lake.',
  'pre-deployed-coast-assault': 'Try a landing against a larger defending force.',
  '4-player-art-of-war-2vs2': 'Two teams of two on a large battlefield.',
};
export const STARTER_MAPS = Object.keys(RECOMMENDATIONS);

export interface MapEntry {
  id: string;
  name: string;
  author: string;
  width: number;
  height: number;
  playerCount: number;
  category: string;
  naval: boolean;
  deployed: boolean;
  length: 'short' | 'standard' | 'long';
  recommended: boolean;
}

/** An estimate of the amount to manage, never a promise about minutes or turns. */
export function catalogueEntry(scene: Scene, map: GameMap): MapEntry {
  const { id, name, author, width, height, category, players, units, buildings } = scene;
  const playerCount = players.length;
  const deployed = units.length > 0;
  const naval = !!((scene.mapFlags ?? 0) & GameEnums.MapFilterFlags_Naval)
    || buildings.some(b => b.id === 'HARBOUR' || b.id === 'TEMPORARY_HARBOUR')
    || map.units.some(unit => unit.getUnitType() & GameEnums.UnitType_Naval);
  const size = width * height + Math.max(0, playerCount - 2) * 100 + units.length * 3;
  const length = size <= 180 ? 'short' : size <= 480 ? 'standard' : 'long';
  return { id, name, author, width, height, playerCount, category, naval, deployed, length,
    recommended: STARTER_MAPS.includes(id) };
}
