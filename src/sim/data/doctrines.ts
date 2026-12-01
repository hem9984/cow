import type { BuildingType, Nation, UnitCategory } from '../types';

export type DoctrineId = 'mechanized' | 'defensive' | 'mobilization' | 'industrial';

export interface DoctrineDef {
  id: DoctrineId;
  name: string;
  summary: string;
  /** Attack multiplier for a unit category. */
  attack?: Partial<Record<UnitCategory, number>>;
  /** Defence multiplier for a unit category. */
  defense?: Partial<Record<UnitCategory, number>>;
  /** Build time multiplier for a unit category. */
  buildTime?: Partial<Record<UnitCategory, number>>;
  /** Cost multiplier for a unit category. */
  cost?: Partial<Record<UnitCategory, number>>;
  /** Building cost multipliers. */
  buildingCost?: Partial<Record<BuildingType, number>>;
  production?: number;
  manpower?: number;
  research?: number;
}

export const DOCTRINES: Record<DoctrineId, DoctrineDef> = {
  mechanized: {
    id: 'mechanized',
    name: 'Mechanized Warfare',
    summary: 'Armour attacks 12% harder and is built 15% faster.',
    attack: { armor: 1.12 },
    buildTime: { armor: 0.85 },
  },
  defensive: {
    id: 'defensive',
    name: 'Defence in Depth',
    summary: 'Infantry and support units defend 15% better; fortifications cost 30% less.',
    defense: { infantry: 1.15, support: 1.15 },
    buildingCost: { fortifications: 0.7 },
  },
  mobilization: {
    id: 'mobilization',
    name: 'Mass Mobilization',
    summary: '+25% manpower; infantry costs 15% less and trains 15% faster.',
    manpower: 1.25,
    cost: { infantry: 0.85 },
    buildTime: { infantry: 0.85 },
  },
  industrial: {
    id: 'industrial',
    name: 'Industrial Supremacy',
    summary: '+10% resource production, 15% faster research, aircraft and ships attack 8% harder.',
    production: 1.1,
    research: 0.85,
    attack: { air: 1.08, naval: 1.08 },
  },
};

export const DOCTRINE_IDS = Object.keys(DOCTRINES) as DoctrineId[];

export function doctrineOf(n: Nation | undefined): DoctrineDef | null {
  return n?.doctrine ? DOCTRINES[n.doctrine] ?? null : null;
}
