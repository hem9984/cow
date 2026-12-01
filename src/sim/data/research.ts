// Research graph (spec 11): a directed acyclic graph of nodes. Unit nodes unlock
// production of a unit level; industry nodes give nation-wide bonuses.

import { BASE_SECOND } from '../constants';
import type { Nation, Resources, UnitCategory, UnitType } from '../types';
import { STARTING_TECH, UNITS, UNIT_TYPES, levelDay } from './units';

export type ResearchCategory = 'infantry' | 'armor' | 'artillery' | 'air' | 'naval' | 'industry';
export const RESEARCH_CATEGORIES: ResearchCategory[] = ['infantry', 'armor', 'artillery', 'air', 'naval', 'industry'];
export const RESEARCH_CATEGORY_NAMES: Record<ResearchCategory, string> = {
  infantry: 'Infantry',
  armor: 'Armour',
  artillery: 'Artillery & support',
  air: 'Air',
  naval: 'Naval',
  industry: 'Industry',
};

export type IndustryBonus = 'output' | 'construction' | 'logistics' | 'medicine';

export interface ResearchNode {
  id: string;
  name: string;
  category: ResearchCategory;
  level: number;
  prereqs: string[];
  cost: Partial<Resources>;
  /** Duration in base seconds. */
  duration: number;
  /** Required match day (optional gate). */
  day: number;
  unlocks: { unit?: UnitType; level?: number; bonus?: IndustryBonus };
  description: string;
}

const CAT: Record<UnitCategory, ResearchCategory> = { infantry: 'infantry', armor: 'armor', support: 'artillery', air: 'air', naval: 'naval' };
const LEVEL_NAMES = ['', 'Early-war', 'Improved', 'Mid-war', 'Advanced', 'Late-war'];

export function unitNodeId(unit: UnitType, level: number): string {
  return `${unit}@${level}`;
}

function unitNodes(): ResearchNode[] {
  const out: ResearchNode[] = [];
  for (const t of UNIT_TYPES) {
    const d = UNITS[t];
    const tier = 1 + Math.max(0, d.day) / 12;
    for (let lvl = 1; lvl <= d.maxLevel; lvl++) {
      const money = Math.round(((d.cost.money ?? 200) * (1.1 + 0.55 * lvl) * tier) / 10) * 10;
      const cost: Partial<Resources> = { money, goods: Math.round((money * 0.35) / 10) * 10 };
      if (d.cost.steel) cost.steel = Math.round((money * 0.25) / 10) * 10;
      if (d.cost.oil && lvl >= 2) cost.oil = Math.round((money * 0.15) / 10) * 10;
      const prereqs = lvl > 1 ? [unitNodeId(t, lvl - 1)] : d.prereq.map((p) => unitNodeId(p, 1));
      out.push({
        id: unitNodeId(t, lvl),
        name: `${d.name} ${['', 'I', 'II', 'III', 'IV', 'V'][lvl]}`,
        category: CAT[d.category],
        level: lvl,
        prereqs,
        cost,
        duration: Math.round((110 + 70 * lvl) * tier),
        day: levelDay(t, lvl),
        unlocks: { unit: t, level: lvl },
        description: `${LEVEL_NAMES[lvl]} ${d.name.toLowerCase()}: ${lvl === 1 ? d.description : `+${12 * (lvl - 1)}% HP and damage over level 1${lvl >= 4 ? ', better mobility' : ''}${lvl === 5 ? ', higher cost' : ''}.`}`,
      });
    }
  }
  return out;
}

const INDUSTRY: { id: IndustryBonus; name: string; levels: number; base: number; desc: (l: number) => string }[] = [
  { id: 'output', name: 'Industrial Efficiency', levels: 3, base: 400, desc: (l) => `+${5 * l}% resource output in all provinces.` },
  { id: 'construction', name: 'Construction Methods', levels: 3, base: 350, desc: (l) => `−${10 * l}% construction and repair time.` },
  { id: 'logistics', name: 'Logistics', levels: 2, base: 450, desc: (l) => `+${5 * l}% land movement speed.` },
  { id: 'medicine', name: 'Field Medicine', levels: 2, base: 300, desc: (l) => `+${25 * l}% healing rate.` },
];

function industryNodes(): ResearchNode[] {
  const out: ResearchNode[] = [];
  for (const ind of INDUSTRY) {
    for (let lvl = 1; lvl <= ind.levels; lvl++) {
      out.push({
        id: `${ind.id}@${lvl}`,
        name: `${ind.name} ${['', 'I', 'II', 'III'][lvl]}`,
        category: 'industry',
        level: lvl,
        prereqs: lvl > 1 ? [`${ind.id}@${lvl - 1}`] : [],
        cost: { money: ind.base * (1 + lvl), goods: ind.base * lvl * 0.5, steel: ind.base * 0.3 * lvl },
        duration: 160 + 140 * lvl,
        day: 1 + (lvl - 1) * 5,
        unlocks: { bonus: ind.id, level: lvl },
        description: ind.desc(lvl),
      });
    }
  }
  return out;
}

export const RESEARCH: ResearchNode[] = [...unitNodes(), ...industryNodes()];
export const RESEARCH_BY_ID: Record<string, ResearchNode> = Object.fromEntries(RESEARCH.map((n) => [n.id, n]));

/** Nodes known at the start of a match. */
export const STARTING_NODES: string[] = STARTING_TECH.map((t) => unitNodeId(t, 1));

/** Research duration in ticks. */
export function researchTicks(node: ResearchNode, mult = 1): number {
  return Math.round(node.duration * BASE_SECOND * mult);
}

/** Validate that the graph is a DAG with known prerequisites. Returns problems found. */
export function validateResearchGraph(nodes: ResearchNode[] = RESEARCH): string[] {
  const errors: string[] = [];
  const byId = new Map<string, ResearchNode>();
  for (const n of nodes) {
    if (byId.has(n.id)) errors.push(`duplicate node ${n.id}`);
    byId.set(n.id, n);
  }
  for (const n of nodes) for (const p of n.prereqs) if (!byId.has(p)) errors.push(`${n.id} requires unknown ${p}`);
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, stack: string[]): void => {
    const st = state.get(id);
    if (st === 2) return;
    if (st === 1) {
      errors.push(`cycle: ${[...stack, id].join(' -> ')}`);
      return;
    }
    state.set(id, 1);
    for (const p of byId.get(id)?.prereqs ?? []) visit(p, [...stack, id]);
    state.set(id, 2);
  };
  for (const n of nodes) visit(n.id, []);
  return errors;
}

/** Industry bonus level for a nation. */
export function bonusLevel(n: Nation | undefined, b: IndustryBonus): number {
  if (!n) return 0;
  let lvl = 0;
  for (const id of n.done) if (id.startsWith(b + '@')) lvl = Math.max(lvl, Number(id.slice(b.length + 1)));
  return lvl;
}

/** Rebuild the per-unit tech cache from completed nodes. */
export function techFromDone(done: string[]): Partial<Record<UnitType, number>> {
  const tech: Partial<Record<UnitType, number>> = {};
  for (const id of done) {
    const node = RESEARCH_BY_ID[id];
    if (node?.unlocks.unit) tech[node.unlocks.unit] = Math.max(tech[node.unlocks.unit] ?? 0, node.level);
  }
  return tech;
}
