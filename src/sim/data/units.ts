// Unit definitions (spec 04–06). All numbers are prototype balance seeds and
// live here so they can be tuned without touching rules code.

import type { BuildingType, Domain, Resources, TargetClass, Terrain, UnitCategory, UnitType } from '../types';

export type ClassTable = Record<TargetClass, number>;

export interface UnitDef {
  type: UnitType;
  name: string;
  short: string;
  category: UnitCategory;
  domain: Domain;
  /** Target class this unit counts as when attacked. */
  cls: TargetClass;
  /** Role / strengths summary (spec catalog wording). */
  role: string;
  weakness: string;
  hp: number;
  /** World units per game hour. */
  speed: number;
  /** Sight / detection radius. */
  detection: number;
  /** Ranged bombardment distance (0 = melee only). */
  range: number;
  /** Aircraft: one-way operational radius from base. */
  airRange: number;
  /** Aircraft: ferry range for rebasing. */
  ferryRange: number;
  /** Damage per combat round against each target class (attacking). */
  attack: ClassTable;
  /** Damage per combat round against each target class (defending / return fire). */
  defense: ClassTable;
  /** Inherent armour protection (adds to terrain and fortification, total clamped to 0.75). */
  protection: number;
  cost: Partial<Resources>;
  /** Production time in base seconds (real seconds at Standard speed). */
  time: number;
  facility: BuildingType;
  facilityLevel: number;
  /** Upkeep per game day. */
  upkeep: Partial<Resources>;
  /** Match day on which level 1 can be researched (0 = known at start). */
  day: number;
  maxLevel: number;
  /** Unit types that must be researched (level 1) before this one. */
  prereq: UnitType[];
  /** Per-unit terrain attack multipliers; replaces the generic terrain modifier. */
  terrain?: Partial<Record<Terrain, number>>;
  /** Can capture provinces. */
  capture: boolean;
  stealth?: boolean;
  /** Radius within which this unit detects submarines. */
  detectsSubs?: number;
  /** Proximity anti-air radius. */
  aaRange?: number;
  /** Damage to buildings per strike/bombardment. */
  infraDamage?: number;
  /** Land units carried (troop transport) or paratroopers carried (transport aircraft). */
  transportCapacity?: number;
  /** Aircraft carried. */
  carrierCapacity?: number;
  /** May be based on carriers. */
  carrierCapable?: boolean;
  airborne?: boolean;
  amphibious?: boolean;
  /** Fraction of enemy fortification protection ignored when attacking. */
  ignoresFort?: number;
  engineer?: boolean;
  supply?: boolean;
  /** Towed guns move slower than self-propelled variants. */
  towed?: boolean;
  /** Hidden from enemies in these terrains (or on any land) unless a scout reveals it. */
  stealthTerrain?: Terrain[] | 'land';
  /** Scout: reveals terrain-stealthed units (and bunkered army composition) within its detection radius. */
  revealsStealth?: boolean;
  /** Ignores enemy terrain and fortification protection entirely. */
  ignoresDefense?: boolean;
  /** One-use guided weapon launched from any friendly province (no airfield needed). */
  missile?: { interceptable: boolean };
  /** Explosion on arrival: damages friend and foe alike within the radius. */
  warhead?: { radius: number; damage: number; infra: number; morale: number; nuclear?: boolean };
  description: string;
}

const T = (soft: number, light: number, heavy: number, air = 0, surface = 0, sub = 0): ClassTable => ({ soft, light, heavy, air, surface, sub });
const C = (money: number, food: number, manpower: number, steel: number, oil: number, goods: number): Partial<Resources> => {
  const out: Partial<Resources> = {};
  const v = { money, food, manpower, steel, oil, goods };
  for (const k of Object.keys(v) as (keyof typeof v)[]) if (v[k]) out[k] = v[k];
  return out;
};

type Base = Omit<UnitDef, 'type' | 'upkeep' | 'ferryRange' | 'capture' | 'protection' | 'airRange' | 'range' | 'maxLevel' | 'prereq' | 'day'> &
  Partial<Pick<UnitDef, 'upkeep' | 'ferryRange' | 'capture' | 'protection' | 'airRange' | 'range' | 'maxLevel' | 'prereq' | 'day'>>;

const ROUGH: Partial<Record<Terrain, number>> = { forest: 1.4, hills: 1.3, mountains: 1.5, jungle: 1.5, urban: 1.25 };
const MOUNTAIN: Partial<Record<Terrain, number>> = { mountains: 1.5, hills: 1.3, forest: 1.1, tundra: 1.1 };

const RAW: Record<UnitType, Base> = {
  // ---------------------------------------------------------------- infantry
  militia: {
    name: 'Militia', short: 'MIL', category: 'infantry', domain: 'land', cls: 'soft', role: 'Cheap defensive manpower', weakness: 'Low mobility and firepower',
    hp: 30, speed: 12, detection: 40, attack: T(5, 2, 1), defense: T(8, 3, 1.5, 1), cost: C(60, 60, 70, 0, 0, 0), time: 50,
    facility: 'barracks', facilityLevel: 1, maxLevel: 3, stealthTerrain: ['forest', 'hills', 'mountains', 'urban', 'jungle'], description: 'Cheap garrison troops raised quickly in any city with barracks.',
  },
  infantry: {
    name: 'Infantry', short: 'INF', category: 'infantry', domain: 'land', cls: 'soft', role: 'General capture, urban defence', weakness: 'Armour in open ground',
    hp: 40, speed: 14, detection: 45, attack: T(8, 3, 1), defense: T(10, 4, 2, 1), cost: C(100, 80, 100, 20, 0, 0), time: 90,
    facility: 'barracks', facilityLevel: 1, description: 'Backbone of every army. Strong defender, especially in rough terrain and cities.',
  },
  motorized: {
    name: 'Motorized Infantry', short: 'MOT', category: 'infantry', domain: 'land', cls: 'soft', role: 'Fast unarmoured capture', weakness: 'Armour, air attack',
    hp: 45, speed: 24, detection: 50, attack: T(9, 4, 1.5), defense: T(10, 5, 2, 1), cost: C(160, 80, 100, 60, 40, 20), time: 120,
    facility: 'barracks', facilityLevel: 2, day: 1, prereq: ['infantry'], revealsStealth: true, description: 'Truck-borne infantry that keeps pace with tanks.',
  },
  mechanized: {
    name: 'Mechanized Infantry', short: 'MEC', category: 'infantry', domain: 'land', cls: 'light', role: 'Protected mobile infantry', weakness: 'Anti-armour',
    hp: 55, speed: 24, detection: 50, attack: T(10, 6, 3), defense: T(11, 7, 4, 1.5), protection: 0.05, cost: C(220, 60, 100, 140, 60, 40), time: 150,
    facility: 'barracks', facilityLevel: 3, day: 6, prereq: ['motorized'], description: 'Infantry in armoured carriers; counts as light armour.',
  },
  commando: {
    name: 'Commandos', short: 'CDO', category: 'infantry', domain: 'land', cls: 'soft', role: 'Specialised infantry combat', weakness: 'Cost, limited numbers',
    hp: 45, speed: 16, detection: 60, attack: T(14, 6, 2.5), defense: T(12, 6, 2.5, 1), cost: C(220, 80, 80, 40, 0, 40), time: 150,
    facility: 'barracks', facilityLevel: 3, day: 5, prereq: ['infantry'], terrain: ROUGH, stealthTerrain: 'land', ignoresDefense: true, description: 'Elite raiders that excel in forests, jungles, hills, mountains and cities.',
  },
  paratrooper: {
    name: 'Paratroopers', short: 'PAR', category: 'infantry', domain: 'land', cls: 'soft', role: 'Airborne capture', weakness: 'Interception, isolation',
    hp: 38, speed: 14, detection: 50, attack: T(9, 4, 1.5), defense: T(9, 4, 1.5, 1), cost: C(180, 80, 80, 30, 20, 30), time: 130,
    facility: 'barracks', facilityLevel: 2, day: 4, prereq: ['infantry'], airborne: true, stealthTerrain: ['forest', 'jungle'], airRange: 320, description: 'Dropped by transport aircraft into a province within range.',
  },
  marine: {
    name: 'Marines', short: 'MAR', category: 'infantry', domain: 'land', cls: 'soft', role: 'Amphibious capture', weakness: 'Heavy armour',
    hp: 45, speed: 14, detection: 50, attack: T(10, 4, 2), defense: T(10, 5, 2.5, 1), cost: C(170, 80, 100, 40, 20, 20), time: 120,
    facility: 'barracks', facilityLevel: 2, day: 3, prereq: ['infantry'], amphibious: true, description: 'Land from the sea without the usual landing penalty and unload faster.',
  },
  mountainInfantry: {
    name: 'Mountain Infantry', short: 'MTN', category: 'infantry', domain: 'land', cls: 'soft', role: 'Mountain fighting', weakness: 'Open-ground armour',
    hp: 45, speed: 14, detection: 55, attack: T(9, 3, 1), defense: T(11, 4, 2, 1), cost: C(140, 80, 100, 30, 0, 10), time: 110,
    facility: 'barracks', facilityLevel: 2, day: 1, prereq: ['infantry'], terrain: MOUNTAIN, description: 'Specialists that fight and move better in mountains and hills.',
  },
  // ------------------------------------------------------------------ armour
  armoredCar: {
    name: 'Armored Car', short: 'ARC', category: 'armor', domain: 'land', cls: 'light', role: 'Fast scouting', weakness: 'Heavy armour',
    hp: 40, speed: 30, detection: 70, attack: T(8, 4, 1), defense: T(6, 4, 1.5, 0.5), cost: C(150, 0, 40, 80, 40, 20), time: 100,
    facility: 'tankFactory', facilityLevel: 1, maxLevel: 4, revealsStealth: true, description: 'Fast reconnaissance vehicle with long sight range.',
  },
  lightTank: {
    name: 'Light Tank', short: 'LTK', category: 'armor', domain: 'land', cls: 'light', role: 'Fast armoured attack', weakness: 'Anti-tank, heavy armour',
    hp: 50, speed: 26, detection: 50, attack: T(12, 8, 4), defense: T(8, 7, 4, 0.5), protection: 0.05, cost: C(190, 0, 40, 140, 60, 20), time: 140,
    facility: 'tankFactory', facilityLevel: 1, description: 'Fast breakthrough tank, good against infantry.',
  },
  mediumTank: {
    name: 'Medium Tank', short: 'MTK', category: 'armor', domain: 'land', cls: 'heavy', role: 'Balanced armoured combat', weakness: 'Tank destroyers, attack aircraft',
    hp: 70, speed: 22, detection: 50, attack: T(18, 14, 10), defense: T(12, 12, 9, 1), protection: 0.1, cost: C(250, 0, 40, 200, 80, 30), time: 180,
    facility: 'tankFactory', facilityLevel: 2, day: 2, prereq: ['lightTank'], description: 'Well-rounded main battle tank.',
  },
  heavyTank: {
    name: 'Heavy Tank', short: 'HTK', category: 'armor', domain: 'land', cls: 'heavy', role: 'High armour and firepower', weakness: 'Cost, speed, air attack',
    hp: 100, speed: 15, detection: 45, attack: T(22, 18, 16), defense: T(16, 16, 14, 1), protection: 0.2, cost: C(380, 0, 50, 320, 120, 60), time: 260,
    facility: 'tankFactory', facilityLevel: 3, day: 8, prereq: ['mediumTank'], description: 'Slow, heavily armoured spearhead.',
  },
  tankDestroyer: {
    name: 'Tank Destroyer', short: 'TD', category: 'armor', domain: 'land', cls: 'heavy', role: 'Counter heavy armour', weakness: 'Infantry, aircraft',
    hp: 65, speed: 20, detection: 45, attack: T(4, 16, 22), defense: T(5, 14, 20, 0.5), protection: 0.1, cost: C(260, 0, 40, 220, 80, 40), time: 180,
    facility: 'tankFactory', facilityLevel: 2, day: 4, prereq: ['lightTank', 'antiTankGun'], description: 'Specialised anti-armour vehicle.',
  },
  assaultGun: {
    name: 'Assault Gun', short: 'AG', category: 'armor', domain: 'land', cls: 'heavy', role: 'Infantry and fortification support', weakness: 'Specialised anti-armour',
    hp: 75, speed: 18, detection: 45, attack: T(16, 8, 5), defense: T(12, 9, 6, 0.5), protection: 0.12, ignoresFort: 0.5, cost: C(260, 0, 40, 220, 70, 30), time: 180,
    facility: 'tankFactory', facilityLevel: 3, day: 6, prereq: ['mediumTank'], description: 'Heavy direct-fire gun that ignores half of enemy fortification protection.',
  },
  reconTank: {
    name: 'Reconnaissance Tank', short: 'RTK', category: 'armor', domain: 'land', cls: 'light', role: 'Armoured scouting', weakness: 'Heavy armour',
    hp: 45, speed: 30, detection: 85, attack: T(9, 6, 2), defense: T(7, 6, 2, 0.5), protection: 0.05, cost: C(200, 0, 40, 120, 60, 40), time: 150,
    facility: 'tankFactory', facilityLevel: 2, day: 3, prereq: ['armoredCar'], revealsStealth: true, description: 'Fast armoured scout with very long sight.',
  },
  amphibiousTank: {
    name: 'Amphibious Tank', short: 'ATK', category: 'armor', domain: 'land', cls: 'light', role: 'Landing support', weakness: 'Limited armour',
    hp: 50, speed: 22, detection: 50, attack: T(11, 7, 3), defense: T(8, 6, 3, 0.5), cost: C(230, 0, 40, 160, 70, 40), time: 170,
    facility: 'tankFactory', facilityLevel: 2, day: 5, prereq: ['lightTank'], amphibious: true, description: 'Swims ashore with marines; no landing penalty.',
  },
  // ------------------------------------------------------- artillery/support
  fieldArtillery: {
    name: 'Field Artillery', short: 'ART', category: 'support', domain: 'land', cls: 'soft', role: 'Ranged ground bombardment', weakness: 'Slow; vulnerable in close combat',
    hp: 30, speed: 12, detection: 45, range: 50, attack: T(14, 7, 3, 0, 4), defense: T(3, 1.5, 1), cost: C(150, 0, 60, 90, 0, 20), time: 110,
    facility: 'ordnanceFactory', facilityLevel: 1, towed: true, description: 'Towed guns that bombard enemies within range without entering their province.',
  },
  heavyArtillery: {
    name: 'Heavy Artillery', short: 'HAR', category: 'support', domain: 'land', cls: 'soft', role: 'Higher ranged damage', weakness: 'Slow, expensive',
    hp: 35, speed: 10, detection: 45, range: 65, attack: T(20, 10, 6, 0, 6), defense: T(3, 2, 1), cost: C(220, 0, 70, 160, 0, 40), time: 160,
    facility: 'ordnanceFactory', facilityLevel: 2, day: 4, prereq: ['fieldArtillery'], towed: true, description: 'Long-range heavy guns.',
  },
  spArtillery: {
    name: 'Self-Propelled Artillery', short: 'SPA', category: 'support', domain: 'land', cls: 'light', role: 'Mobile ranged support', weakness: 'Oil and steel cost',
    hp: 50, speed: 22, detection: 45, range: 55, attack: T(15, 8, 4, 0, 4), defense: T(5, 4, 3, 0.5), protection: 0.05, cost: C(260, 0, 50, 180, 70, 40), time: 170,
    facility: 'ordnanceFactory', facilityLevel: 2, day: 5, prereq: ['fieldArtillery', 'lightTank'], description: 'Artillery on a tracked chassis that keeps up with armour.',
  },
  rocketArtillery: {
    name: 'Rocket Artillery', short: 'RKT', category: 'support', domain: 'land', cls: 'soft', role: 'Effective against unarmoured groups', weakness: 'Weak close defence',
    hp: 30, speed: 12, detection: 45, range: 60, attack: T(22, 6, 2, 0, 3), defense: T(2, 1, 0.5), cost: C(220, 0, 60, 120, 20, 50), time: 150,
    facility: 'ordnanceFactory', facilityLevel: 2, day: 6, prereq: ['fieldArtillery'], towed: true, description: 'Saturation rocket fire against infantry.',
  },
  spRocketArtillery: {
    name: 'Self-Propelled Rocket Artillery', short: 'SPR', category: 'support', domain: 'land', cls: 'light', role: 'Mobile rocket support', weakness: 'High cost',
    hp: 45, speed: 22, detection: 45, range: 60, attack: T(22, 7, 3, 0, 3), defense: T(4, 3, 2), cost: C(320, 0, 50, 200, 80, 60), time: 200,
    facility: 'ordnanceFactory', facilityLevel: 3, day: 9, prereq: ['rocketArtillery', 'spArtillery'], description: 'Truck-mounted rocket launchers.',
  },
  siegeArtillery: {
    name: 'Siege Artillery', short: 'SIG', category: 'support', domain: 'land', cls: 'soft', role: 'Infrastructure and fortification damage', weakness: 'Slow and specialised',
    hp: 40, speed: 8, detection: 45, range: 70, attack: T(10, 6, 5, 0, 5), defense: T(2, 1, 1), infraDamage: 12, cost: C(300, 0, 80, 240, 0, 50), time: 220,
    facility: 'ordnanceFactory', facilityLevel: 3, day: 8, prereq: ['heavyArtillery'], towed: true, description: 'Super-heavy guns that wreck fortifications and buildings when bombarding a province.',
  },
  antiTankGun: {
    name: 'Anti-Tank Gun', short: 'ATG', category: 'support', domain: 'land', cls: 'soft', role: 'Defensive anti-armour', weakness: 'Weak against infantry',
    hp: 30, speed: 12, detection: 40, attack: T(3, 14, 20), defense: T(4, 16, 22), cost: C(120, 0, 60, 80, 0, 10), time: 90,
    facility: 'ordnanceFactory', facilityLevel: 1, towed: true, stealthTerrain: ['forest', 'hills', 'urban', 'jungle'], description: 'Towed guns that defend well against armour.',
  },
  mobileAntiTank: {
    name: 'Mobile Anti-Tank Gun', short: 'MAT', category: 'support', domain: 'land', cls: 'light', role: 'Mobile anti-armour support', weakness: 'Cost and protection',
    hp: 45, speed: 22, detection: 45, attack: T(3, 14, 18), defense: T(4, 15, 20), cost: C(220, 0, 40, 150, 60, 30), time: 150,
    facility: 'ordnanceFactory', facilityLevel: 2, day: 4, prereq: ['antiTankGun'], description: 'Self-propelled anti-tank gun.',
  },
  aaGun: {
    name: 'Anti-Aircraft Gun', short: 'AA', category: 'support', domain: 'land', cls: 'soft', role: 'Automatic local air defence', weakness: 'Slow ground movement',
    hp: 30, speed: 11, detection: 50, attack: T(2, 1, 0, 18), defense: T(2, 1, 0, 18), aaRange: 35, cost: C(130, 0, 50, 80, 0, 20), time: 90,
    facility: 'ordnanceFactory', facilityLevel: 1, towed: true, description: 'Fires automatically at hostile aircraft crossing its radius.',
  },
  mobileAA: {
    name: 'Mobile Anti-Aircraft', short: 'MAA', category: 'support', domain: 'land', cls: 'light', role: 'Air defence for moving armies', weakness: 'Oil and steel',
    hp: 45, speed: 22, detection: 50, attack: T(3, 2, 0, 16), defense: T(3, 2, 0, 16), aaRange: 30, cost: C(220, 0, 40, 140, 60, 40), time: 150,
    facility: 'ordnanceFactory', facilityLevel: 2, day: 5, prereq: ['aaGun'], description: 'Self-propelled flak that protects armoured columns.',
  },
  engineers: {
    name: 'Combat Engineers', short: 'ENG', category: 'support', domain: 'land', cls: 'soft', role: 'Fortification and repair support', weakness: 'Weak direct combat',
    hp: 35, speed: 14, detection: 45, attack: T(4, 3, 2), defense: T(5, 3, 2), engineer: true, cost: C(140, 60, 80, 40, 0, 40), time: 110,
    facility: 'ordnanceFactory', facilityLevel: 1, maxLevel: 3, description: 'Halve enemy fortification protection when attacking; speed up construction and repairs in friendly provinces.',
  },
  reconUnit: {
    name: 'Reconnaissance Unit', short: 'REC', category: 'support', domain: 'land', cls: 'soft', role: 'Detection and scouting', weakness: 'Low attack',
    hp: 30, speed: 26, detection: 80, attack: T(4, 1, 0.5), defense: T(4, 2, 1), cost: C(110, 40, 50, 30, 20, 10), time: 80,
    facility: 'ordnanceFactory', facilityLevel: 1, maxLevel: 3, revealsStealth: true, description: 'Motorcycle scouts with long sight range.',
  },
  supplyUnit: {
    name: 'Supply Unit', short: 'SUP', category: 'support', domain: 'land', cls: 'soft', role: 'Logistical support', weakness: 'Vulnerable, non-frontline',
    hp: 30, speed: 18, detection: 40, attack: T(0, 0, 0), defense: T(2, 1, 0.5), supply: true, cost: C(150, 80, 50, 40, 40, 40), time: 110,
    facility: 'ordnanceFactory', facilityLevel: 1, maxLevel: 3, description: 'Lets its army heal anywhere and ignore readiness penalties from shortages.',
  },
  // --------------------------------------------------------------------- air
  fighter: {
    name: 'Fighter', short: 'FTR', category: 'air', domain: 'air', cls: 'air', role: 'Air superiority and interception', weakness: 'Ground targets',
    hp: 35, speed: 160, detection: 70, airRange: 300, attack: T(1, 0, 0, 20), defense: T(0, 0, 0, 16), cost: C(220, 0, 30, 120, 90, 40), time: 180,
    facility: 'aircraftFactory', facilityLevel: 1, carrierCapable: true, revealsStealth: true, description: 'Patrols and intercepts to shoot down enemy aircraft.',
  },
  heavyFighter: {
    name: 'Heavy Fighter', short: 'HFT', category: 'air', domain: 'air', cls: 'air', role: 'Longer-range air combat; less agile', weakness: 'Agile fighters',
    hp: 45, speed: 150, detection: 70, airRange: 420, attack: T(4, 2, 1, 16), defense: T(0, 0, 0, 14), cost: C(280, 0, 40, 160, 110, 60), time: 210,
    facility: 'aircraftFactory', facilityLevel: 2, day: 4, prereq: ['fighter'], revealsStealth: true, description: 'Twin-engine escort fighter with long range.',
  },
  attackAircraft: {
    name: 'Attack Aircraft', short: 'ATA', category: 'air', domain: 'air', cls: 'air', role: 'Damage armoured ground targets', weakness: 'Fighters, AA',
    hp: 40, speed: 140, detection: 60, airRange: 260, attack: T(5, 16, 22, 2), defense: T(0, 0, 0, 4), cost: C(260, 0, 30, 150, 100, 50), time: 200,
    facility: 'aircraftFactory', facilityLevel: 2, day: 3, prereq: ['fighter'], carrierCapable: true, description: 'Ground-attack plane specialised against tanks.',
  },
  tacBomber: {
    name: 'Tactical Bomber', short: 'TBM', category: 'air', domain: 'air', cls: 'air', role: 'Damage unarmoured ground forces', weakness: 'Fighters, AA',
    hp: 45, speed: 130, detection: 60, airRange: 300, attack: T(22, 7, 3, 1, 4), defense: T(0, 0, 0, 5), cost: C(280, 0, 40, 150, 110, 50), time: 210,
    facility: 'aircraftFactory', facilityLevel: 2, day: 1, prereq: ['fighter'], description: 'Medium bomber for close air support against infantry and guns.',
  },
  stratBomber: {
    name: 'Strategic Bomber', short: 'SBM', category: 'air', domain: 'air', cls: 'air', role: 'Damage buildings and industrial output', weakness: 'Interception',
    hp: 70, speed: 120, detection: 60, airRange: 560, attack: T(6, 3, 2, 0, 2), defense: T(0, 0, 0, 8), infraDamage: 25, cost: C(420, 0, 60, 260, 180, 100), time: 300,
    facility: 'aircraftFactory', facilityLevel: 3, day: 6, prereq: ['tacBomber'], description: 'Long-range bomber that damages buildings and morale in enemy provinces.',
  },
  navalBomber: {
    name: 'Naval Bomber', short: 'NBM', category: 'air', domain: 'air', cls: 'air', role: 'Attack detected naval targets', weakness: 'Fighters, ship AA',
    hp: 45, speed: 135, detection: 75, airRange: 360, attack: T(2, 2, 1, 1, 22, 12), defense: T(0, 0, 0, 5), detectsSubs: 40, cost: C(290, 0, 40, 150, 110, 60), time: 210,
    facility: 'aircraftFactory', facilityLevel: 2, day: 3, prereq: ['tacBomber'], carrierCapable: true, description: 'Torpedo bomber that hunts ships and spots submarines.',
  },
  reconAircraft: {
    name: 'Reconnaissance Aircraft', short: 'RCA', category: 'air', domain: 'air', cls: 'air', role: 'Reveal hostile forces', weakness: 'Fighters',
    hp: 25, speed: 180, detection: 140, airRange: 450, attack: T(0, 0, 0), defense: T(0, 0, 0, 3), cost: C(180, 0, 20, 80, 80, 40), time: 150,
    facility: 'aircraftFactory', facilityLevel: 1, maxLevel: 3, carrierCapable: true, revealsStealth: true, description: 'Patrols reveal a wide area around them.',
  },
  transportAircraft: {
    name: 'Transport Aircraft', short: 'TRA', category: 'air', domain: 'air', cls: 'air', role: 'Carry airborne infantry', weakness: 'Defenceless',
    hp: 40, speed: 130, detection: 50, airRange: 380, attack: T(0, 0, 0), defense: T(0, 0, 0, 3), transportCapacity: 2, cost: C(220, 0, 30, 120, 100, 40), time: 180,
    facility: 'aircraftFactory', facilityLevel: 2, day: 3, maxLevel: 3, description: 'Each transport carries two paratrooper units on air-drops.',
  },
  jetFighter: {
    name: 'Jet Fighter', short: 'JET', category: 'air', domain: 'air', cls: 'air', role: 'Late-war air superiority', weakness: 'Cost, range',
    hp: 45, speed: 240, detection: 70, airRange: 260, attack: T(2, 1, 0, 30), defense: T(0, 0, 0, 26), cost: C(380, 0, 30, 180, 160, 120), time: 260,
    facility: 'aircraftFactory', facilityLevel: 3, day: 14, prereq: ['heavyFighter'], revealsStealth: true, description: 'Very fast interceptor that outclasses propeller fighters.',
  },
  // ------------------------------------------------------------------- naval
  patrolBoat: {
    name: 'Patrol Boat', short: 'PB', category: 'naval', domain: 'sea', cls: 'surface', role: 'Coastal scouting and light combat', weakness: 'Larger warships',
    hp: 40, speed: 40, detection: 70, attack: T(3, 1, 0.5, 2, 5, 8), defense: T(3, 1, 0.5, 3, 5, 8), detectsSubs: 35, cost: C(160, 0, 30, 120, 50, 20), time: 130,
    facility: 'shipyard', facilityLevel: 1, maxLevel: 3, description: 'Fast coastal craft with sonar.',
  },
  destroyer: {
    name: 'Destroyer', short: 'DD', category: 'naval', domain: 'sea', cls: 'surface', role: 'Submarine detection and attack', weakness: 'Cruisers, battleships',
    hp: 80, speed: 36, detection: 65, attack: T(0, 0, 0, 5, 9, 22), defense: T(0, 0, 0, 6, 9, 20), detectsSubs: 60, cost: C(400, 0, 60, 300, 100, 60), time: 240,
    facility: 'shipyard', facilityLevel: 1, description: 'Fast escort and the best submarine hunter.',
  },
  lightCruiser: {
    name: 'Light Cruiser', short: 'CL', category: 'naval', domain: 'sea', cls: 'surface', role: 'Fleet screening and air defence', weakness: 'Heavy ships, submarines',
    hp: 120, speed: 34, detection: 65, attack: T(2, 1, 0, 10, 14, 6), defense: T(2, 1, 0, 12, 14, 6), aaRange: 30, protection: 0.05, cost: C(520, 0, 80, 400, 150, 80), time: 300,
    facility: 'shipyard', facilityLevel: 2, day: 3, prereq: ['destroyer'], description: 'Screens fleets and shoots down attacking aircraft.',
  },
  heavyCruiser: {
    name: 'Heavy Cruiser', short: 'CA', category: 'naval', domain: 'sea', cls: 'surface', role: 'Surface combat and shore bombardment', weakness: 'Battleships, submarines',
    hp: 160, speed: 31, detection: 60, range: 45, attack: T(8, 5, 3, 5, 18, 3), defense: T(4, 3, 2, 6, 18, 3), protection: 0.1, cost: C(650, 0, 100, 520, 180, 100), time: 360,
    facility: 'shipyard', facilityLevel: 3, day: 5, prereq: ['lightCruiser'], description: 'Long guns that bombard coasts and engage enemy ships at range.',
  },
  battlecruiser: {
    name: 'Battlecruiser', short: 'BC', category: 'naval', domain: 'sea', cls: 'surface', role: 'Fast heavy surface combat', weakness: 'Battleships, aircraft',
    hp: 200, speed: 32, detection: 60, range: 50, attack: T(8, 6, 4, 4, 22, 1), defense: T(5, 4, 3, 5, 20, 1), protection: 0.15, cost: C(800, 0, 120, 650, 240, 120), time: 420,
    facility: 'shipyard', facilityLevel: 3, day: 7, prereq: ['heavyCruiser'], description: 'Battleship guns on a faster, lighter hull.',
  },
  battleship: {
    name: 'Battleship', short: 'BB', category: 'naval', domain: 'sea', cls: 'surface', role: 'Heavy surface firepower and shore bombardment', weakness: 'Submarines, aircraft',
    hp: 260, speed: 26, detection: 60, range: 65, attack: T(12, 8, 6, 4, 25, 0), defense: T(6, 5, 4, 6, 24, 0), protection: 0.25, cost: C(950, 0, 150, 800, 260, 150), time: 480,
    facility: 'shipyard', facilityLevel: 3, day: 8, prereq: ['heavyCruiser'], description: 'Floating fortress with the longest guns afloat.',
  },
  submarine: {
    name: 'Submarine', short: 'SS', category: 'naval', domain: 'sea', cls: 'sub', role: 'Concealed attacks on surface ships', weakness: 'Destroyers',
    hp: 60, speed: 30, detection: 45, attack: T(0, 0, 0, 0, 23, 0), defense: T(0, 0, 0, 0, 12, 6), stealth: true, cost: C(360, 0, 50, 260, 90, 60), time: 220,
    facility: 'shipyard', facilityLevel: 1, day: 1, description: 'Hidden raider, only visible to sonar. Deadly against surface ships.',
  },
  longRangeSub: {
    name: 'Long-Range Submarine', short: 'LRS', category: 'naval', domain: 'sea', cls: 'sub', role: 'Extended maritime endurance', weakness: 'Destroyers',
    hp: 70, speed: 34, detection: 60, attack: T(0, 0, 0, 0, 25, 0), defense: T(0, 0, 0, 0, 13, 7), stealth: true, cost: C(460, 0, 60, 320, 120, 80), time: 270,
    facility: 'shipyard', facilityLevel: 2, day: 6, prereq: ['submarine'], description: 'Ocean-going submarine: faster, sees further.',
  },
  carrier: {
    name: 'Aircraft Carrier', short: 'CV', category: 'naval', domain: 'sea', cls: 'surface', role: 'Mobile aircraft basing', weakness: 'Submarines, surface ships',
    hp: 200, speed: 30, detection: 90, attack: T(0, 0, 0, 6, 4), defense: T(0, 0, 0, 8, 6, 2), carrierCapacity: 6, protection: 0.1, cost: C(900, 0, 140, 700, 250, 180), time: 480,
    facility: 'shipyard', facilityLevel: 3, day: 7, prereq: ['lightCruiser'], description: 'Bases up to six carrier-capable aircraft at sea.',
  },
  escortCarrier: {
    name: 'Escort Carrier', short: 'CVE', category: 'naval', domain: 'sea', cls: 'surface', role: 'Smaller aircraft capacity', weakness: 'Fragile',
    hp: 120, speed: 28, detection: 80, attack: T(0, 0, 0, 4, 3, 2), defense: T(0, 0, 0, 6, 4, 4), carrierCapacity: 3, cost: C(550, 0, 80, 400, 150, 100), time: 330,
    facility: 'shipyard', facilityLevel: 2, day: 5, prereq: ['destroyer', 'troopTransport'], maxLevel: 4, description: 'Converted merchant hull carrying three aircraft.',
  },
  troopTransport: {
    name: 'Troop Transport', short: 'TT', category: 'naval', domain: 'sea', cls: 'surface', role: 'Carry embarked land formations', weakness: 'Defenceless',
    hp: 80, speed: 34, detection: 45, attack: T(0, 0, 0), defense: T(0, 0, 0, 2, 2), transportCapacity: 8, cost: C(260, 0, 40, 200, 80, 30), time: 180,
    facility: 'shipyard', facilityLevel: 1, maxLevel: 3, description: 'Carries up to eight land units. Cargo is lost if the transports sink.',
  },
  // ---------------------------------------------------------- special armour
  flameTank: {
    name: 'Flame Tank', short: 'FLM', category: 'armor', domain: 'land', cls: 'heavy', role: 'Burning out fortified infantry', weakness: 'Anti-tank, short range',
    hp: 70, speed: 18, detection: 40, attack: T(20, 8, 4), defense: T(10, 8, 6, 0.5), protection: 0.1, ignoresDefense: true, cost: C(300, 0, 40, 220, 120, 40), time: 200,
    facility: 'tankFactory', facilityLevel: 3, day: 7, prereq: ['mediumTank'], maxLevel: 4, description: 'Flamethrower tank that ignores terrain and fortification protection.',
  },
  // --------------------------------------------------------- secret weapons
  railroadGun: {
    name: 'Railroad Gun', short: 'RRG', category: 'support', domain: 'land', cls: 'heavy', role: 'Extreme-range bombardment', weakness: 'Immobile off the rails, aircraft',
    hp: 80, speed: 6, detection: 50, range: 120, attack: T(24, 14, 10, 0, 10), defense: T(2, 1, 1), protection: 0.1, ignoresFort: 0.5, infraDamage: 10, cost: C(700, 0, 120, 500, 100, 200), time: 420,
    facility: 'secretLab', facilityLevel: 1, day: 10, prereq: ['heavyArtillery'], maxLevel: 3, description: 'Super-heavy gun with the longest range on land; very slow.',
  },
  rocketFighter: {
    name: 'Rocket Fighter', short: 'RFT', category: 'air', domain: 'air', cls: 'air', role: 'Point-defence interception', weakness: 'Very short range',
    hp: 40, speed: 320, detection: 70, airRange: 160, attack: T(1, 0, 0, 34), defense: T(0, 0, 0, 28), revealsStealth: true, cost: C(420, 0, 20, 160, 220, 140), time: 260,
    facility: 'secretLab', facilityLevel: 1, day: 12, prereq: ['fighter'], maxLevel: 3, description: 'Rocket-powered interceptor: extremely fast and deadly to bombers, but very short-ranged.',
  },
  flyingBomb: {
    name: 'Flying Bomb', short: 'FB', category: 'air', domain: 'air', cls: 'air', role: 'One-use area strike', weakness: 'Can be shot down by AA and fighters',
    hp: 20, speed: 220, detection: 20, airRange: 400, attack: T(0, 0, 0), defense: T(0, 0, 0), missile: { interceptable: true }, warhead: { radius: 22, damage: 0.35, infra: 40, morale: 5 },
    cost: C(350, 0, 0, 120, 120, 120), time: 200, facility: 'secretLab', facilityLevel: 1, day: 8, maxLevel: 3,
    description: 'Pulse-jet cruise missile. Cannot be aborted; damages every unit near the impact, friend or foe. AA can shoot it down.',
  },
  rocket: {
    name: 'Rocket', short: 'RKT', category: 'air', domain: 'air', cls: 'air', role: 'Unstoppable one-use strike', weakness: 'Cost',
    hp: 20, speed: 600, detection: 20, airRange: 700, attack: T(0, 0, 0), defense: T(0, 0, 0), missile: { interceptable: false }, warhead: { radius: 22, damage: 0.45, infra: 60, morale: 8 },
    cost: C(700, 0, 0, 200, 200, 250), time: 300, facility: 'secretLab', facilityLevel: 2, day: 12, prereq: ['flyingBomb'], maxLevel: 3,
    description: 'Ballistic rocket that cannot be shot down or aborted; damages friend and foe near the impact.',
  },
  nuclearBomber: {
    name: 'Nuclear Bomber', short: 'NUB', category: 'air', domain: 'air', cls: 'air', role: 'Nuclear strike', weakness: 'Can be intercepted',
    hp: 80, speed: 130, detection: 50, airRange: 600, attack: T(0, 0, 0), defense: T(0, 0, 0, 6), ignoresDefense: true,
    warhead: { radius: 60, damage: 0.85, infra: 400, morale: 40, nuclear: true }, cost: C(3000, 0, 100, 600, 600, 1200), time: 720,
    facility: 'secretLab', facilityLevel: 3, day: 16, prereq: ['stratBomber', 'rocket'], maxLevel: 1,
    description: 'Delivers an atomic bomb: devastates every unit and building in a huge radius, friend or foe. Single use.',
  },
  nuclearRocket: {
    name: 'Nuclear Rocket', short: 'NUR', category: 'air', domain: 'air', cls: 'air', role: 'Unstoppable nuclear strike', weakness: 'Extreme cost',
    hp: 20, speed: 600, detection: 20, airRange: 900, attack: T(0, 0, 0), defense: T(0, 0, 0), missile: { interceptable: false }, ignoresDefense: true,
    warhead: { radius: 60, damage: 0.85, infra: 400, morale: 40, nuclear: true }, cost: C(4500, 0, 0, 800, 800, 1800), time: 900,
    facility: 'secretLab', facilityLevel: 3, day: 20, prereq: ['nuclearBomber'], maxLevel: 1,
    description: 'Nuclear warhead on a ballistic rocket: cannot be shot down or aborted.',
  },
};

/** Units every nation knows at the start (level 1). */
export const STARTING_TECH: UnitType[] = [
  'militia', 'infantry', 'armoredCar', 'lightTank', 'fieldArtillery', 'antiTankGun', 'aaGun', 'engineers', 'reconUnit', 'supplyUnit',
  'fighter', 'reconAircraft', 'patrolBoat', 'destroyer', 'troopTransport',
];


const CAPTURE: UnitCategory[] = ['infantry', 'armor'];

function upkeepFor(b: Base): Partial<Resources> {
  const food = { infantry: 6, armor: 3, support: 4, air: 2, naval: 4 }[b.category];
  const out: Partial<Resources> = { food, money: Math.round((b.cost.money ?? 0) * 0.015) };
  if (b.cost.oil) out.oil = Math.max(1, Math.round(b.cost.oil * 0.07));
  return out;
}

export const UNITS: Record<UnitType, UnitDef> = Object.fromEntries(
  (Object.keys(RAW) as UnitType[]).map((type) => {
    const b = RAW[type];
    const def: UnitDef = {
      ...b,
      type,
      range: b.range ?? 0,
      airRange: b.airRange ?? 0,
      ferryRange: b.ferryRange ?? (b.airRange ? Math.round(b.airRange * 2.2) : 0),
      protection: b.protection ?? 0,
      capture: b.capture ?? (CAPTURE.includes(b.category) && b.domain === 'land'),
      upkeep: b.upkeep ?? upkeepFor(b),
      day: b.day ?? (STARTING_TECH.includes(type) ? 0 : 1),
      maxLevel: b.maxLevel ?? 5,
      prereq: b.prereq ?? [],
    };
    return [type, def];
  }),
) as Record<UnitType, UnitDef>;

export const UNIT_TYPES = Object.keys(UNITS) as UnitType[];

export const MAX_LEVEL = 5;

/** Day on which a given level may be researched. */
export function levelDay(type: UnitType, level: number): number {
  return Math.min(20, Math.max(UNITS[type].day, 1) + (level - 1) * 3);
}

/** HP and damage scale with level ("modest HP and damage gain" per level). */
export function levelMult(level: number): number {
  return 1 + 0.12 * (level - 1);
}

/** Level 4+ improves mobility. */
export function levelSpeedMult(level: number): number {
  return 1 + 0.03 * (level - 1);
}

/** Later levels cost more ("highest specialisation; increased cost"). */
export function levelCostMult(level: number): number {
  return 1 + 0.08 * (level - 1);
}

export function unitMaxHp(type: UnitType, level: number): number {
  return Math.round(UNITS[type].hp * levelMult(level) * 10) / 10;
}

export function unitCostAt(type: UnitType, level: number): Partial<Resources> {
  const m = levelCostMult(level);
  const out: Partial<Resources> = {};
  const c = UNITS[type].cost;
  for (const k of Object.keys(c) as (keyof Resources)[]) out[k] = Math.round(c[k]! * m);
  return out;
}

/** Cost to upgrade an existing unit by one level. */
export function upgradeCost(type: UnitType, toLevel: number): Partial<Resources> {
  const c = unitCostAt(type, toLevel);
  const out: Partial<Resources> = {};
  for (const k of Object.keys(c) as (keyof Resources)[]) {
    if (k === 'manpower' || k === 'food') continue;
    out[k] = Math.round((c[k]! * 0.35) / 5) * 5;
  }
  return out;
}

export function isAircraft(t: UnitType): boolean {
  return UNITS[t].domain === 'air';
}
