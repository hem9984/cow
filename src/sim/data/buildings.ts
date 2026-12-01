import type { BuildingType, Resources } from '../types';

export interface BuildingDef {
  type: BuildingType;
  name: string;
  maxLevel: number;
  /** Maximum level in a non-city province (0 = city only). */
  maxLevelRural: number;
  coastalOnly?: boolean;
  /** Base cost of level 1; scales with level. */
  cost: Partial<Resources>;
  /** Build time in game hours for level 1. */
  time: number;
  description: string;
  /** Short description of the per-level effect. */
  effect: string;
}

export const BUILDINGS: Record<BuildingType, BuildingDef> = {
  industry: {
    type: 'industry', name: 'Industrial Complex', maxLevel: 5, maxLevelRural: 2,
    cost: { money: 300, goods: 200, metal: 150 }, time: 10,
    description: 'Raises all resource production in the province.', effect: '+20% production per level',
  },
  barracks: {
    type: 'barracks', name: 'Barracks', maxLevel: 5, maxLevelRural: 3,
    cost: { money: 200, goods: 150 }, time: 6,
    description: 'Speeds up infantry training in this city.', effect: '-10% infantry build time per level',
  },
  tankFactory: {
    type: 'tankFactory', name: 'Tank Plant', maxLevel: 5, maxLevelRural: 2,
    cost: { money: 350, goods: 150, metal: 250 }, time: 10,
    description: 'Speeds up armour production in this city.', effect: '-10% armour build time per level',
  },
  armsFactory: {
    type: 'armsFactory', name: 'Ordnance Works', maxLevel: 5, maxLevelRural: 2,
    cost: { money: 300, goods: 150, metal: 200 }, time: 8,
    description: 'Speeds up artillery, anti-tank and anti-air production.', effect: '-10% support build time per level',
  },
  airfield: {
    type: 'airfield', name: 'Airfield', maxLevel: 5, maxLevelRural: 3,
    cost: { money: 300, goods: 200, metal: 150, oil: 50 }, time: 8,
    description: 'Speeds up aircraft production, bases aircraft outside cities and extends their range.', effect: '-10% aircraft build time, +8% air range per level',
  },
  navalBase: {
    type: 'navalBase', name: 'Naval Base', maxLevel: 5, maxLevelRural: 2, coastalOnly: true,
    cost: { money: 350, goods: 150, metal: 250 }, time: 10,
    description: 'Speeds up shipbuilding and repairs fleets in port. Coastal provinces only.', effect: '-10% ship build time per level; repairs',
  },
  fortifications: {
    type: 'fortifications', name: 'Fortifications', maxLevel: 5, maxLevelRural: 5,
    cost: { money: 150, goods: 100, metal: 100 }, time: 6,
    description: 'Bunkers that protect defending troops.', effect: '-10% damage taken per level',
  },
  recruitment: {
    type: 'recruitment', name: 'Recruiting Office', maxLevel: 5, maxLevelRural: 3,
    cost: { money: 200, food: 100, goods: 100 }, time: 6,
    description: 'Raises manpower output.', effect: '+25% manpower per level',
  },
  railway: {
    type: 'railway', name: 'Railway', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 150, goods: 100, metal: 150 }, time: 6,
    description: 'Faster troop movement and slightly higher production.', effect: '+20% speed, +5% production per level',
  },
  radar: {
    type: 'radar', name: 'Radar Station', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 250, goods: 100, rare: 80 }, time: 8,
    description: 'Extends vision around the province and detects submarines.', effect: 'Increased vision radius',
  },
  propaganda: {
    type: 'propaganda', name: 'Propaganda Office', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 250, goods: 150 }, time: 6,
    description: 'Improves morale in the province.', effect: '+6 morale per level',
  },
  nuclearFacility: {
    type: 'nuclearFacility', name: 'Nuclear Facility', maxLevel: 1, maxLevelRural: 0,
    cost: { money: 3000, metal: 600, rare: 800 }, time: 36,
    description: 'Required to build nuclear missiles. City only; requires day 14.', effect: 'Nuclear missiles',
  },
};

export const BUILDING_TYPES = Object.keys(BUILDINGS) as BuildingType[];

export const NUCLEAR_FACILITY_DAY = 14;

export function buildingCost(type: BuildingType, level: number): Partial<Resources> {
  const base = BUILDINGS[type].cost;
  const mult = Math.pow(1.6, level - 1);
  const out: Partial<Resources> = {};
  for (const k of Object.keys(base) as (keyof Resources)[]) out[k] = Math.round((base[k]! * mult) / 10) * 10;
  return out;
}

export function buildingTime(type: BuildingType, level: number): number {
  return BUILDINGS[type].time * (1 + 0.4 * (level - 1));
}
