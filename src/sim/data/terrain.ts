import type { ResKey, TargetClass, Terrain } from '../types';

export interface TerrainDef {
  name: string;
  /** Movement multiplier for land units (spec 01). */
  speed: number;
  /** Protection for defenders by target class (0..0.75 after clamping). */
  protection: Partial<Record<TargetClass, number>>;
  /** Attack multiplier for units of a class fighting in this terrain. */
  attack: Partial<Record<TargetClass, number>>;
  /** Short description of the combat tendency. */
  tendency: string;
  color: string;
  resource: ResKey;
}

const ARMOR = (v: number): Partial<Record<TargetClass, number>> => ({ light: v, heavy: v });

export const TERRAIN: Record<Terrain, TerrainDef> = {
  plains: { name: 'Plains', speed: 1, protection: {}, attack: ARMOR(1.15), tendency: 'Armour favoured', color: '#a7b27c', resource: 'food' },
  forest: {
    name: 'Forest', speed: 0.7, protection: { soft: 0.2, light: 0.1, heavy: 0.1 }, attack: { soft: 1.1, light: 0.85, heavy: 0.8 },
    tendency: 'Infantry favoured', color: '#627f52', resource: 'goods',
  },
  hills: {
    name: 'Hills', speed: 0.75, protection: { soft: 0.2, light: 0.1, heavy: 0.1 }, attack: { light: 0.9, heavy: 0.9 },
    tendency: 'Defence favoured', color: '#a39a70', resource: 'steel',
  },
  mountains: {
    name: 'Mountains', speed: 0.45, protection: { soft: 0.35, light: 0.15, heavy: 0.15 }, attack: { soft: 0.9, light: 0.7, heavy: 0.65 },
    tendency: 'Mountain infantry favoured', color: '#8e877d', resource: 'steel',
  },
  desert: { name: 'Desert', speed: 0.8, protection: {}, attack: {}, tendency: 'Open ground', color: '#d3c08e', resource: 'oil' },
  marsh: {
    name: 'Marsh', speed: 0.5, protection: { soft: 0.1 }, attack: { light: 0.7, heavy: 0.6 },
    tendency: 'Armour disadvantaged', color: '#7d8f74', resource: 'food',
  },
  jungle: {
    name: 'Jungle', speed: 0.6, protection: { soft: 0.25, light: 0.1, heavy: 0.1 }, attack: { soft: 1.05, light: 0.75, heavy: 0.7 },
    tendency: 'Infantry favoured', color: '#4c7a4e', resource: 'goods',
  },
  tundra: { name: 'Tundra', speed: 0.8, protection: { soft: 0.05 }, attack: {}, tendency: 'Open ground', color: '#b6bfbc', resource: 'oil' },
  urban: {
    name: 'Urban', speed: 0.65, protection: { soft: 0.3, light: 0.15, heavy: 0.15 }, attack: { soft: 1.1, light: 0.8, heavy: 0.8 },
    tendency: 'Infantry and defence favoured', color: '#b4a797', resource: 'goods',
  },
  sea: { name: 'Sea', speed: 1, protection: {}, attack: {}, tendency: 'Naval', color: '#2f5d7c', resource: 'food' },
};

export const RES_NAMES: Record<ResKey, string> = {
  money: 'Money',
  food: 'Food',
  manpower: 'Manpower',
  steel: 'Steel',
  oil: 'Oil',
  goods: 'Industrial goods',
};

/** Base daily production of a province's main resource. */
export const BASE_PRODUCTION = { rural: 70, city: 150 };
export const BASE_MONEY = { rural: 30, city: 130, capital: 220 };
export const BASE_MANPOWER = { rural: 26, city: 72 };
