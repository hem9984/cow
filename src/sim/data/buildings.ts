// Infrastructure definitions (spec 09).

import type { BuildingType, Resources } from '../types';

export interface BuildingDef {
  type: BuildingType;
  name: string;
  /** Map symbol shown at appropriate zoom. */
  symbol: string;
  maxLevel: number;
  /** Maximum level in a non-city province (0 = city only). */
  maxLevelRural: number;
  coastalOnly?: boolean;
  /** Base cost of level 1; scales with level. */
  cost: Partial<Resources>;
  /** Build time in base seconds for level 1. */
  time: number;
  /** Max HP at level 1 (scales with level). */
  hp: number;
  /** Buildings required in the same province (type → level). */
  requires?: Partial<Record<BuildingType, number>>;
  description: string;
  /** Short description of the per-level effect. */
  effect: string;
  /** Is a production facility (one production slot). */
  facility?: boolean;
  /** Stationary defence: radius and per-level damage table index. */
  defence?: { range: number; attack: number };
}

export const BUILDINGS = {
  barracks: {
    type: 'barracks', name: 'Barracks', symbol: 'B', maxLevel: 5, maxLevelRural: 2, facility: true,
    cost: { money: 200, goods: 100, steel: 50 }, time: 240, hp: 100,
    description: 'Trains infantry. Higher levels unlock advanced infantry and train faster.', effect: 'Infantry production; −10% time per level above the requirement',
  },
  tankFactory: {
    type: 'tankFactory', name: 'Tank Factory', symbol: 'T', maxLevel: 5, maxLevelRural: 2, facility: true,
    cost: { money: 350, goods: 150, steel: 250 }, time: 400, hp: 120,
    description: 'Builds armoured vehicles.', effect: 'Armour production; −10% time per extra level',
  },
  ordnanceFactory: {
    type: 'ordnanceFactory', name: 'Ordnance Factory', symbol: 'O', maxLevel: 5, maxLevelRural: 2, facility: true,
    cost: { money: 300, goods: 150, steel: 200 }, time: 320, hp: 110,
    description: 'Builds artillery, anti-tank and anti-air guns and support units.', effect: 'Artillery and support production',
  },
  aircraftFactory: {
    type: 'aircraftFactory', name: 'Aircraft Factory', symbol: 'A', maxLevel: 5, maxLevelRural: 1, facility: true,
    cost: { money: 400, goods: 200, steel: 200, oil: 50 }, time: 400, hp: 110, requires: { airfield: 1 },
    description: 'Builds aircraft. Needs an airfield in the same province to deliver them.', effect: 'Aircraft production',
  },
  shipyard: {
    type: 'shipyard', name: 'Shipyard', symbol: 'S', maxLevel: 5, maxLevelRural: 1, coastalOnly: true, facility: true,
    cost: { money: 400, goods: 150, steel: 300 }, time: 400, hp: 130,
    description: 'Builds warships and transports. Coastal provinces only.', effect: 'Naval production',
  },
  airfield: {
    type: 'airfield', name: 'Airfield', symbol: '✈', maxLevel: 5, maxLevelRural: 3,
    cost: { money: 250, goods: 150, steel: 100, oil: 30 }, time: 300, hp: 100,
    description: 'Aircraft launch, recovery and capacity. Aircraft cannot launch from a disabled airfield.', effect: '8 aircraft capacity and +6% range per level',
  },
  navalBase: {
    type: 'navalBase', name: 'Naval Base', symbol: '⚓', maxLevel: 5, maxLevelRural: 2, coastalOnly: true,
    cost: { money: 300, goods: 120, steel: 200 }, time: 360, hp: 120,
    description: 'Fleet support: repairs ships in adjacent waters and speeds up embarkation.', effect: 'Ship repair, faster embarking',
  },
  industry: {
    type: 'industry', name: 'Industrial Complex', symbol: 'I', maxLevel: 5, maxLevelRural: 2,
    cost: { money: 300, goods: 200, steel: 150 }, time: 400, hp: 120,
    description: 'Multiplies all resource output in the province.', effect: '+20% output per level',
  },
  transport: {
    type: 'transport', name: 'Transport Network', symbol: '≡', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 150, goods: 80, steel: 120 }, time: 240, hp: 80,
    description: 'Roads and rail: faster movement through the province and slightly higher output.', effect: '+20% movement, +5% output per level',
  },
  fortifications: {
    type: 'fortifications', name: 'Fortifications', symbol: '▲', maxLevel: 5, maxLevelRural: 5,
    cost: { money: 150, goods: 80, steel: 100 }, time: 240, hp: 120,
    description: 'Trenches and strongpoints that reduce ground damage to defenders. Shares a protection cap with bunkers.', effect: '+8% protection per level',
  },
  bunker: {
    type: 'bunker', name: 'Bunker', symbol: '■', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 250, goods: 100, steel: 250 }, time: 320, hp: 200,
    description: 'Concrete bunkers; strong protection that shares a cap with fortifications.', effect: '+12% protection per level',
  },
  coastalBattery: {
    type: 'coastalBattery', name: 'Coastal Battery', symbol: '⊕', maxLevel: 3, maxLevelRural: 3, coastalOnly: true,
    cost: { money: 300, goods: 100, steel: 250 }, time: 320, hp: 150, defence: { range: 55, attack: 18 },
    description: 'Fixed guns that automatically fire on hostile ships within range.', effect: '18 damage per level vs ships',
  },
  aaEmplacement: {
    type: 'aaEmplacement', name: 'AA Emplacement', symbol: '✶', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 200, goods: 80, steel: 150 }, time: 240, hp: 120, defence: { range: 40, attack: 16 },
    description: 'Fixed flak batteries that automatically fire on hostile aircraft crossing their radius.', effect: '16 damage per level vs aircraft',
  },
  recruitment: {
    type: 'recruitment', name: 'Recruiting Office', symbol: 'R', maxLevel: 5, maxLevelRural: 3,
    cost: { money: 200, food: 100, goods: 100 }, time: 240, hp: 80,
    description: 'Raises manpower output.', effect: '+25% manpower per level',
  },
  radar: {
    type: 'radar', name: 'Radar Station', symbol: '◎', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 250, goods: 150, steel: 60 }, time: 320, hp: 80,
    description: 'Extends detection around the province and detects submarines nearby.', effect: '+45 vision per level',
  },
  propaganda: {
    type: 'propaganda', name: 'Propaganda Office', symbol: 'P', maxLevel: 3, maxLevelRural: 3,
    cost: { money: 250, goods: 150 }, time: 240, hp: 80,
    description: 'Improves morale in the province.', effect: '+6 morale per level',
  },
} as Record<BuildingType, BuildingDef>;

BUILDINGS.secretLab = {
  type: 'secretLab', name: 'Secret Lab', symbol: 'Σ', maxLevel: 3, maxLevelRural: 0, facility: true,
  cost: { money: 900, goods: 400, steel: 400, oil: 100 }, time: 600, hp: 140,
  description: 'Develops secret weapons: rocket fighters, railroad guns, flying bombs, rockets and nuclear weapons. Major cities only; its level is hidden from other nations.',
  effect: 'Secret weapon production',
};

export const BUILDING_TYPES = Object.keys(BUILDINGS) as BuildingType[];

export function buildingCost(type: BuildingType, level: number): Partial<Resources> {
  const base = BUILDINGS[type].cost;
  const mult = Math.pow(1.6, level - 1);
  const out: Partial<Resources> = {};
  for (const k of Object.keys(base) as (keyof Resources)[]) out[k] = Math.round((base[k]! * mult) / 10) * 10;
  return out;
}

/** Build time in base seconds. */
export function buildingTime(type: BuildingType, level: number): number {
  return BUILDINGS[type].time * (1 + 0.4 * (level - 1));
}

export function buildingMaxHp(type: BuildingType, level: number): number {
  return Math.round(BUILDINGS[type].hp * (1 + 0.5 * (level - 1)));
}
