import type { ResKey, Terrain, UnitCategory } from '../types';

export interface TerrainDef {
  name: string;
  /** Movement speed multiplier for land units. */
  speed: number;
  /** Defensive damage reduction for defenders (0..1). */
  defense: number;
  color: string;
  resource: ResKey;
}

export const TERRAIN: Record<Terrain, TerrainDef> = {
  plains: { name: 'Plains', speed: 1, defense: 0, color: '#a9b77a', resource: 'food' },
  forest: { name: 'Forest', speed: 0.8, defense: 0.15, color: '#5f8a4e', resource: 'goods' },
  hills: { name: 'Hills', speed: 0.75, defense: 0.2, color: '#a59a6a', resource: 'metal' },
  mountains: { name: 'Mountains', speed: 0.55, defense: 0.35, color: '#8d867c', resource: 'rare' },
  desert: { name: 'Desert', speed: 0.85, defense: 0, color: '#d8c48d', resource: 'oil' },
  jungle: { name: 'Jungle', speed: 0.65, defense: 0.2, color: '#3f7a46', resource: 'goods' },
  tundra: { name: 'Tundra', speed: 0.8, defense: 0.05, color: '#b8c2c0', resource: 'oil' },
  urban: { name: 'Urban', speed: 1, defense: 0.25, color: '#b9a99a', resource: 'goods' },
  sea: { name: 'Sea', speed: 1, defense: 0, color: '#2f5d7c', resource: 'food' },
};

/** Terrain defence bonuses only apply to some unit categories. */
export function terrainDefenseFor(category: UnitCategory, terrain: Terrain): number {
  if (category === 'infantry' || category === 'support') return TERRAIN[terrain].defense;
  if (category === 'armor') return TERRAIN[terrain].defense * 0.4;
  return 0;
}

export const RES_NAMES: Record<ResKey, string> = {
  money: 'Money',
  food: 'Food',
  goods: 'Goods',
  metal: 'Metal',
  oil: 'Oil',
  rare: 'Rare Materials',
  manpower: 'Manpower',
};

/** Base daily production for a province's main resource. */
export const BASE_PRODUCTION = { rural: 60, city: 130 };
export const BASE_MONEY = { rural: 30, city: 130, capital: 220 };
export const BASE_MANPOWER = { rural: 20, city: 60 };
