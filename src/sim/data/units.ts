import type { BuildingType, DmgClass, Domain, Resources, Terrain, UnitCategory, UnitType } from '../types';

export type DmgTable = Record<DmgClass, number>;

export interface UnitDef {
  type: UnitType;
  name: string;
  short: string;
  category: UnitCategory;
  domain: Domain;
  dmg: DmgClass;
  hp: number;
  /** World units per game hour. */
  speed: number;
  view: number;
  /** Ranged attack distance (0 = melee only). */
  range: number;
  /** Air operational radius from base / airdrop range. */
  airRange: number;
  atk: DmgTable;
  def: DmgTable;
  cost: Partial<Resources>;
  /** Build time in game hours. */
  time: number;
  requires: Partial<Record<BuildingType, number>>;
  /** Upkeep per game day. */
  upkeep: Partial<Resources>;
  /** Day on which level 1 can be researched. */
  day: number;
  maxLevel: number;
  /** Unit types that must be researched (level 1) first. */
  prereq: UnitType[];
  /** Multiplier on combat strength per terrain. */
  terrain?: Partial<Record<Terrain, number>>;
  stealth?: boolean;
  description: string;
}

const T = (soft: number, armored: number, air: number, ship: number, sub: number): DmgTable => ({
  soft,
  armored,
  air,
  ship,
  sub,
});

const ROUGH_INF: Partial<Record<Terrain, number>> = { forest: 1.15, hills: 1.15, mountains: 1.25, jungle: 1.15, urban: 1.2 };
const ROUGH_ARMOR: Partial<Record<Terrain, number>> = { forest: 0.8, mountains: 0.7, jungle: 0.75, urban: 0.85, plains: 1.1, desert: 1.1 };
const COMMANDO_T: Partial<Record<Terrain, number>> = { forest: 1.4, hills: 1.3, mountains: 1.5, jungle: 1.5, urban: 1.2 };

export const UNITS: Record<UnitType, UnitDef> = {
  militia: {
    type: 'militia', name: 'Militia', short: 'MIL', category: 'infantry', domain: 'land', dmg: 'soft',
    hp: 12, speed: 12, view: 40, range: 0, airRange: 0,
    atk: T(2, 1, 0.5, 0.5, 0), def: T(3.5, 1.8, 1, 1, 0),
    cost: { money: 60, food: 40, manpower: 60 }, time: 2, requires: {},
    upkeep: { food: 4 }, day: 1, maxLevel: 3, prereq: [], terrain: { ...ROUGH_INF },
    description: 'Cheap defensive infantry. Can be raised in any province without buildings.',
  },
  infantry: {
    type: 'infantry', name: 'Infantry', short: 'INF', category: 'infantry', domain: 'land', dmg: 'soft',
    hp: 15, speed: 14, view: 45, range: 0, airRange: 0,
    atk: T(3, 1.5, 0.8, 0.6, 0), def: T(4.5, 2.5, 1.5, 1, 0),
    cost: { money: 120, food: 80, goods: 40, manpower: 100 }, time: 4, requires: { barracks: 1 },
    upkeep: { food: 6 }, day: 1, maxLevel: 4, prereq: [], terrain: { ...ROUGH_INF },
    description: 'Backbone of every army. Strong defender, especially in rough terrain.',
  },
  motorized: {
    type: 'motorized', name: 'Motorized Infantry', short: 'MOT', category: 'infantry', domain: 'land', dmg: 'soft',
    hp: 17, speed: 24, view: 50, range: 0, airRange: 0,
    atk: T(3.5, 2, 1, 0.8, 0), def: T(4.5, 3, 2, 1, 0),
    cost: { money: 180, food: 80, goods: 80, oil: 40, manpower: 100 }, time: 5, requires: { barracks: 2 },
    upkeep: { food: 6, oil: 3 }, day: 1, maxLevel: 4, prereq: ['infantry'], terrain: { ...ROUGH_INF },
    description: 'Truck-borne infantry. Keeps up with tanks.',
  },
  mechanized: {
    type: 'mechanized', name: 'Mechanized Infantry', short: 'MEC', category: 'infantry', domain: 'land', dmg: 'armored',
    hp: 20, speed: 24, view: 50, range: 0, airRange: 0,
    atk: T(4, 3, 1.5, 1, 0), def: T(5, 4, 2.5, 1.5, 0),
    cost: { money: 240, goods: 100, metal: 80, oil: 60, manpower: 100 }, time: 6, requires: { barracks: 3 },
    upkeep: { food: 6, oil: 5 }, day: 6, maxLevel: 3, prereq: ['motorized'],
    description: 'Armoured personnel carriers. Counts as armoured for damage taken.',
  },
  commando: {
    type: 'commando', name: 'Commando', short: 'CDO', category: 'infantry', domain: 'land', dmg: 'soft',
    hp: 15, speed: 16, view: 60, range: 0, airRange: 0,
    atk: T(5, 3, 1, 1, 0), def: T(5, 3, 1.5, 1, 0),
    cost: { money: 220, food: 80, goods: 80, rare: 40, manpower: 80 }, time: 5, requires: { barracks: 3 },
    upkeep: { food: 6 }, day: 5, maxLevel: 3, prereq: ['infantry'], terrain: COMMANDO_T,
    description: 'Elite troops that excel in forests, jungles, hills and mountains.',
  },
  paratrooper: {
    type: 'paratrooper', name: 'Paratrooper', short: 'PAR', category: 'infantry', domain: 'land', dmg: 'soft',
    hp: 13, speed: 14, view: 50, range: 0, airRange: 320,
    atk: T(3.5, 2, 1, 0.8, 0), def: T(4, 2, 1.5, 1, 0),
    cost: { money: 200, food: 80, goods: 80, oil: 40, manpower: 80 }, time: 5, requires: { barracks: 2, airfield: 1 },
    upkeep: { food: 6 }, day: 4, maxLevel: 3, prereq: ['infantry'], terrain: { ...ROUGH_INF },
    description: 'Can be air-dropped from an airfield into any province in range.',
  },
  armoredCar: {
    type: 'armoredCar', name: 'Armored Car', short: 'ARC', category: 'armor', domain: 'land', dmg: 'armored',
    hp: 15, speed: 30, view: 65, range: 0, airRange: 0,
    atk: T(3.5, 1.5, 0.5, 0.5, 0), def: T(3, 2, 1, 0.5, 0),
    cost: { money: 160, goods: 60, metal: 60, oil: 30, manpower: 40 }, time: 4, requires: { tankFactory: 1 },
    upkeep: { food: 3, oil: 4 }, day: 1, maxLevel: 4, prereq: [], terrain: ROUGH_ARMOR,
    description: 'Fast reconnaissance vehicle with long sight range.',
  },
  lightTank: {
    type: 'lightTank', name: 'Light Tank', short: 'LTK', category: 'armor', domain: 'land', dmg: 'armored',
    hp: 18, speed: 26, view: 50, range: 0, airRange: 0,
    atk: T(4, 3, 0.5, 0.8, 0), def: T(3.5, 3, 1, 0.8, 0),
    cost: { money: 220, goods: 60, metal: 100, oil: 50, manpower: 50 }, time: 5, requires: { tankFactory: 1 },
    upkeep: { food: 3, oil: 5 }, day: 1, maxLevel: 4, prereq: [], terrain: ROUGH_ARMOR,
    description: 'Fast breakthrough tank, good against infantry.',
  },
  mediumTank: {
    type: 'mediumTank', name: 'Medium Tank', short: 'MTK', category: 'armor', domain: 'land', dmg: 'armored',
    hp: 25, speed: 22, view: 50, range: 0, airRange: 0,
    atk: T(6, 5, 0.8, 1, 0), def: T(5, 5, 1.5, 1, 0),
    cost: { money: 320, goods: 80, metal: 160, oil: 80, rare: 20, manpower: 60 }, time: 6, requires: { tankFactory: 2 },
    upkeep: { food: 3, oil: 7 }, day: 2, maxLevel: 4, prereq: ['lightTank'], terrain: ROUGH_ARMOR,
    description: 'Well-rounded main battle tank.',
  },
  heavyTank: {
    type: 'heavyTank', name: 'Heavy Tank', short: 'HTK', category: 'armor', domain: 'land', dmg: 'armored',
    hp: 35, speed: 16, view: 45, range: 0, airRange: 0,
    atk: T(7, 8, 1, 1.5, 0), def: T(7, 8, 2, 1.5, 0),
    cost: { money: 450, metal: 240, oil: 120, rare: 60, manpower: 70 }, time: 8, requires: { tankFactory: 3 },
    upkeep: { food: 3, oil: 10 }, day: 8, maxLevel: 3, prereq: ['mediumTank'], terrain: ROUGH_ARMOR,
    description: 'Slow, heavily armoured spearhead.',
  },
  tankDestroyer: {
    type: 'tankDestroyer', name: 'Tank Destroyer', short: 'TDS', category: 'armor', domain: 'land', dmg: 'armored',
    hp: 22, speed: 20, view: 45, range: 0, airRange: 0,
    atk: T(2.5, 9, 0.5, 1, 0), def: T(3, 7, 1, 1, 0),
    cost: { money: 300, metal: 160, oil: 80, rare: 30, manpower: 50 }, time: 6, requires: { tankFactory: 2 },
    upkeep: { food: 3, oil: 6 }, day: 5, maxLevel: 3, prereq: ['lightTank'], terrain: ROUGH_ARMOR,
    description: 'Specialised anti-armour vehicle.',
  },
  antiTank: {
    type: 'antiTank', name: 'Anti-Tank', short: 'ATG', category: 'support', domain: 'land', dmg: 'soft',
    hp: 14, speed: 14, view: 40, range: 0, airRange: 0,
    atk: T(1.5, 5, 0.3, 0.5, 0), def: T(2, 7, 0.5, 0.5, 0),
    cost: { money: 140, goods: 40, metal: 60, manpower: 60 }, time: 4, requires: { armsFactory: 1 },
    upkeep: { food: 5 }, day: 1, maxLevel: 4, prereq: [],
    description: 'Towed guns that defend well against armour.',
  },
  artillery: {
    type: 'artillery', name: 'Artillery', short: 'ART', category: 'support', domain: 'land', dmg: 'soft',
    hp: 12, speed: 12, view: 45, range: 50, airRange: 0,
    atk: T(6, 3, 0, 3, 0), def: T(1.5, 1, 0.5, 1, 0),
    cost: { money: 180, goods: 60, metal: 80, manpower: 60 }, time: 5, requires: { armsFactory: 1 },
    upkeep: { food: 5 }, day: 1, maxLevel: 4, prereq: [],
    description: 'Ranged support. Bombards enemies from a distance without retaliation.',
  },
  spArtillery: {
    type: 'spArtillery', name: 'SP Artillery', short: 'SPA', category: 'support', domain: 'land', dmg: 'armored',
    hp: 18, speed: 20, view: 45, range: 55, airRange: 0,
    atk: T(7, 4, 0, 3, 0), def: T(2.5, 2.5, 0.5, 1, 0),
    cost: { money: 300, metal: 140, oil: 80, rare: 20, manpower: 50 }, time: 6, requires: { armsFactory: 2 },
    upkeep: { food: 3, oil: 5 }, day: 5, maxLevel: 3, prereq: ['artillery'],
    description: 'Self-propelled artillery that keeps pace with mechanised forces.',
  },
  rocketArtillery: {
    type: 'rocketArtillery', name: 'Rocket Artillery', short: 'RKT', category: 'support', domain: 'land', dmg: 'armored',
    hp: 16, speed: 20, view: 45, range: 65, airRange: 0,
    atk: T(9, 4, 0, 3, 0), def: T(1.5, 1.5, 0.5, 1, 0),
    cost: { money: 380, metal: 160, oil: 80, rare: 60, manpower: 50 }, time: 7, requires: { armsFactory: 3 },
    upkeep: { food: 3, oil: 5 }, day: 9, maxLevel: 3, prereq: ['spArtillery'],
    description: 'Devastating long-range saturation fire.',
  },
  antiAir: {
    type: 'antiAir', name: 'Anti-Air', short: 'AA', category: 'support', domain: 'land', dmg: 'soft',
    hp: 12, speed: 12, view: 50, range: 0, airRange: 0,
    atk: T(1, 1, 4, 0.5, 0), def: T(2, 1, 8, 0.5, 0),
    cost: { money: 150, goods: 50, metal: 60, manpower: 50 }, time: 4, requires: { armsFactory: 1 },
    upkeep: { food: 5 }, day: 1, maxLevel: 4, prereq: [],
    description: 'Protects armies from aircraft.',
  },
  spAntiAir: {
    type: 'spAntiAir', name: 'SP Anti-Air', short: 'SPAA', category: 'support', domain: 'land', dmg: 'armored',
    hp: 16, speed: 22, view: 50, range: 0, airRange: 0,
    atk: T(2, 1, 5, 0.5, 0), def: T(2.5, 2, 9, 0.5, 0),
    cost: { money: 260, metal: 120, oil: 70, rare: 20, manpower: 40 }, time: 5, requires: { armsFactory: 2 },
    upkeep: { food: 3, oil: 4 }, day: 6, maxLevel: 3, prereq: ['antiAir'],
    description: 'Mobile air defence for armoured columns.',
  },
  fighter: {
    type: 'fighter', name: 'Fighter', short: 'FTR', category: 'air', domain: 'air', dmg: 'air',
    hp: 15, speed: 160, view: 70, range: 0, airRange: 300,
    atk: T(1.5, 1, 6, 1, 0.5), def: T(0, 0, 6, 0, 0),
    cost: { money: 250, goods: 60, metal: 80, oil: 80, manpower: 25 }, time: 5, requires: { airfield: 1 },
    upkeep: { food: 2, oil: 8 }, day: 1, maxLevel: 4, prereq: [],
    description: 'Air superiority. Patrols to shoot down enemy aircraft.',
  },
  tacBomber: {
    type: 'tacBomber', name: 'Tactical Bomber', short: 'TBM', category: 'air', domain: 'air', dmg: 'air',
    hp: 18, speed: 140, view: 60, range: 0, airRange: 260,
    atk: T(5, 5, 1, 3, 1), def: T(0, 0, 2.5, 0, 0),
    cost: { money: 320, metal: 120, oil: 100, rare: 30, manpower: 30 }, time: 6, requires: { airfield: 2 },
    upkeep: { food: 2, oil: 10 }, day: 1, maxLevel: 4, prereq: ['fighter'],
    description: 'Close air support against land units.',
  },
  navalBomber: {
    type: 'navalBomber', name: 'Naval Bomber', short: 'NBM', category: 'air', domain: 'air', dmg: 'air',
    hp: 18, speed: 140, view: 70, range: 0, airRange: 340,
    atk: T(2, 1.5, 1, 7, 5), def: T(0, 0, 2.5, 0, 0),
    cost: { money: 320, metal: 120, oil: 100, rare: 30, manpower: 30 }, time: 6, requires: { airfield: 2 },
    upkeep: { food: 2, oil: 10 }, day: 3, maxLevel: 4, prereq: ['fighter'],
    description: 'Hunts ships and submarines.',
  },
  stratBomber: {
    type: 'stratBomber', name: 'Strategic Bomber', short: 'SBM', category: 'air', domain: 'air', dmg: 'air',
    hp: 25, speed: 120, view: 60, range: 0, airRange: 520,
    atk: T(3, 2, 0.5, 2, 0), def: T(0, 0, 4, 0, 0),
    cost: { money: 450, metal: 160, oil: 160, rare: 60, manpower: 40 }, time: 8, requires: { airfield: 3 },
    upkeep: { food: 2, oil: 14 }, day: 6, maxLevel: 3, prereq: ['tacBomber'],
    description: 'Long-range bomber that destroys buildings and morale in enemy provinces.',
  },
  destroyer: {
    type: 'destroyer', name: 'Destroyer', short: 'DD', category: 'naval', domain: 'sea', dmg: 'ship',
    hp: 25, speed: 36, view: 60, range: 0, airRange: 0,
    atk: T(2, 1.5, 3, 4, 6), def: T(2, 2, 4, 4, 6),
    cost: { money: 300, goods: 80, metal: 140, oil: 80, manpower: 60 }, time: 6, requires: { navalBase: 1 },
    upkeep: { food: 4, oil: 8 }, day: 1, maxLevel: 4, prereq: [],
    description: 'Fast escort, the best submarine hunter.',
  },
  submarine: {
    type: 'submarine', name: 'Submarine', short: 'SUB', category: 'naval', domain: 'sea', dmg: 'sub',
    hp: 18, speed: 30, view: 40, range: 0, airRange: 0,
    atk: T(0, 0, 0, 8, 2), def: T(0, 0, 0, 2, 3),
    cost: { money: 280, metal: 120, oil: 80, rare: 20, manpower: 40 }, time: 6, requires: { navalBase: 1 },
    upkeep: { food: 3, oil: 6 }, day: 1, maxLevel: 4, prereq: [], stealth: true,
    description: 'Hidden raider, only visible at close range. Deadly against ships.',
  },
  cruiser: {
    type: 'cruiser', name: 'Cruiser', short: 'CA', category: 'naval', domain: 'sea', dmg: 'ship',
    hp: 40, speed: 32, view: 60, range: 45, airRange: 0,
    atk: T(4, 3, 4, 6, 3), def: T(3, 3, 5, 6, 3),
    cost: { money: 480, goods: 100, metal: 240, oil: 120, rare: 40, manpower: 80 }, time: 9, requires: { navalBase: 2 },
    upkeep: { food: 5, oil: 12 }, day: 3, maxLevel: 4, prereq: ['destroyer'],
    description: 'Versatile warship with shore bombardment and strong anti-air.',
  },
  battleship: {
    type: 'battleship', name: 'Battleship', short: 'BB', category: 'naval', domain: 'sea', dmg: 'ship',
    hp: 70, speed: 26, view: 60, range: 65, airRange: 0,
    atk: T(7, 6, 3, 10, 1), def: T(5, 5, 5, 10, 1),
    cost: { money: 800, metal: 420, oil: 200, rare: 80, manpower: 120 }, time: 14, requires: { navalBase: 3 },
    upkeep: { food: 6, oil: 18 }, day: 6, maxLevel: 3, prereq: ['cruiser'],
    description: 'Floating fortress with long-range guns.',
  },
  carrier: {
    type: 'carrier', name: 'Aircraft Carrier', short: 'CV', category: 'naval', domain: 'sea', dmg: 'ship',
    hp: 50, speed: 30, view: 90, range: 110, airRange: 0,
    atk: T(4, 4, 5, 9, 3), def: T(1, 1, 6, 3, 2),
    cost: { money: 750, metal: 320, oil: 200, rare: 100, manpower: 100 }, time: 14, requires: { navalBase: 3 },
    upkeep: { food: 6, oil: 18 }, day: 7, maxLevel: 3, prereq: ['cruiser'],
    description: 'Its air wing strikes targets at very long range. Vulnerable up close.',
  },
  nuclearMissile: {
    type: 'nuclearMissile', name: 'Nuclear Missile', short: 'NUK', category: 'special', domain: 'air', dmg: 'air',
    hp: 5, speed: 400, view: 20, range: 0, airRange: 700,
    atk: T(0, 0, 0, 0, 0), def: T(0, 0, 0, 0, 0),
    cost: { money: 2500, metal: 300, oil: 300, rare: 600 }, time: 12, requires: { nuclearFacility: 1 },
    upkeep: {}, day: 16, maxLevel: 1, prereq: ['stratBomber'],
    description: 'Single use. Annihilates most units in the target province and wrecks its buildings.',
  },
};

export const UNIT_TYPES = Object.keys(UNITS) as UnitType[];

/** Units every nation starts with researched (level 1). */
export const STARTING_TECH: UnitType[] = ['militia', 'infantry', 'armoredCar', 'lightTank', 'artillery', 'antiTank', 'fighter', 'destroyer'];

/** Day on which a given level may be researched. */
export function levelDay(type: UnitType, level: number): number {
  const d = UNITS[type];
  return Math.min(22, d.day + (level - 1) * 4);
}

export function levelMult(level: number): number {
  return 1 + 0.18 * (level - 1);
}

export function levelSpeedMult(level: number): number {
  return 1 + 0.05 * (level - 1);
}

export function unitMaxHp(type: UnitType, level: number): number {
  return Math.round(UNITS[type].hp * levelMult(level) * 10) / 10;
}

/** Research cost and time (game hours) for a given unit level. */
export function researchCost(type: UnitType, level: number): { cost: Partial<Resources>; time: number } {
  const d = UNITS[type];
  const money = Math.round(((d.cost.money ?? 200) * (1.2 + 0.8 * level)) / 10) * 10;
  const tier = 1 + (d.day - 1) / 10;
  const cost: Partial<Resources> = { money };
  const mat = Math.round((money * 0.4) / 10) * 10;
  if (d.cost.metal) cost.metal = mat;
  else cost.goods = mat;
  if (d.cost.rare || level >= 3) cost.rare = Math.round((money * 0.15) / 10) * 10;
  return { cost, time: Math.round((5 + 3 * level) * tier) };
}

/** Cost to upgrade an existing unit by one level. */
export function upgradeCost(type: UnitType): Partial<Resources> {
  const c = UNITS[type].cost;
  const out: Partial<Resources> = {};
  for (const k of Object.keys(c) as (keyof Resources)[]) {
    if (k === 'manpower') continue;
    out[k] = Math.round((c[k]! * 0.4) / 5) * 5;
  }
  return out;
}
