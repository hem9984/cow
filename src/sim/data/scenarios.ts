// Scenario presets (spec 03/15). A scenario fixes the map, nation count and
// default rules; the host may override rules in Custom mode.

import type { Features, GameSettings, Geography, MapSize, SpeedPreset, VictoryRules } from '../types';

export interface Scenario {
  id: string;
  name: string;
  description: string;
  mapSize: MapSize;
  geography?: Geography;
  nations: number;
  speed: SpeedPreset;
  /** Default star threshold as a share of total stars (rounded to tens). */
  starShare: number;
  coalitionShare: number;
  /** Real 1939 countries, capitals and cities (nation count comes from the map). */
  historic?: boolean;
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'earth-1939',
    name: 'World War 1939 — Historic Earth',
    description: 'The world of September 1939: ~78 real powers, colonies and dominions with their capitals and major cities on the real map.',
    mapSize: 'world', geography: 'earth', nations: 100, speed: 'extended', starShare: 0.3, coalitionShare: 0.6, historic: true,
  },
  {
    id: 'earth',
    name: 'World War — Earth (100 players)',
    description: 'The real world: 100 nations on accurate continents (Natural Earth geography).',
    mapSize: 'world', geography: 'earth', nations: 100, speed: 'extended', starShare: 0.3, coalitionShare: 0.6,
  },
  {
    id: 'earth-small',
    name: 'Earth — Great Powers',
    description: '24 nations on the real-world map.',
    mapSize: 'large', geography: 'earth', nations: 24, speed: 'standard', starShare: 0.4, coalitionShare: 0.65,
  },
  {
    id: 'world',
    name: 'World War (100 players)',
    description: 'The standard world match: 100 nations on a world-sized map with coalitions of up to 10.',
    mapSize: 'world', nations: 100, speed: 'extended', starShare: 0.3, coalitionShare: 0.6,
  },
  {
    id: 'continental',
    name: 'Continental War',
    description: '24 nations on a large map.',
    mapSize: 'large', nations: 24, speed: 'standard', starShare: 0.4, coalitionShare: 0.65,
  },
  {
    id: 'regional',
    name: 'Regional Conflict',
    description: '8 nations on a medium map.',
    mapSize: 'medium', nations: 8, speed: 'standard', starShare: 0.5, coalitionShare: 0.7,
  },
  {
    id: 'skirmish',
    name: 'Skirmish',
    description: '4 nations on a small map — a quick Blitz or Rapid match.',
    mapSize: 'small', nations: 4, speed: 'rapid', starShare: 0.55, coalitionShare: 0.75,
  },
  {
    id: 'duel',
    name: 'Duel (vertical slice)',
    description: 'Two countries on a tiny map: capture the enemy capital and cities.',
    mapSize: 'tiny', nations: 2, speed: 'blitz', starShare: 0.7, coalitionShare: 0,
  },
];

export const SCENARIO_BY_ID: Record<string, Scenario> = Object.fromEntries(SCENARIOS.map((s) => [s.id, s]));

export type VictoryMode = 'standard' | 'coalition' | 'total' | 'ffa' | 'custom';
export const VICTORY_MODE_NAMES: Record<VictoryMode, string> = {
  standard: 'Standard conquest (star threshold)',
  coalition: 'Coalition conquest',
  total: 'Total conquest',
  ffa: 'Free-for-all (no coalitions)',
  custom: 'Custom',
};

export const DEFAULT_FEATURES: Features = {
  doctrines: true,
  espionage: true,
  insurgency: true,
  market: true,
  implicitTransports: true,
  secretWeapons: true,
};

export function roundStars(v: number): number {
  return Math.max(10, Math.round(v / 10) * 10);
}

/** Victory rules for a mode given the total stars on the map. */
export function victoryFor(mode: VictoryMode, sc: Scenario, totalStars: number): { victory: VictoryRules; coalitions: boolean } {
  const ind = roundStars(totalStars * sc.starShare);
  const coal = roundStars(totalStars * (sc.coalitionShare || 0.75));
  switch (mode) {
    case 'coalition':
      return { victory: { starThreshold: 0, coalitionThreshold: Math.min(coal, totalStars), totalConquest: false, timeLimitDays: 24, tieRule: 'lowestId' }, coalitions: true };
    case 'total':
      return { victory: { starThreshold: 0, coalitionThreshold: 0, totalConquest: true, timeLimitDays: 0, tieRule: 'lowestId' }, coalitions: true };
    case 'ffa':
      return { victory: { starThreshold: Math.min(ind, totalStars), coalitionThreshold: 0, totalConquest: true, timeLimitDays: 24, tieRule: 'lowestId' }, coalitions: false };
    default:
      return {
        victory: { starThreshold: Math.min(ind, totalStars), coalitionThreshold: sc.coalitionShare ? Math.min(coal, totalStars) : 0, totalConquest: true, timeLimitDays: 24, tieRule: 'lowestId' },
        coalitions: sc.nations > 2,
      };
  }
}

/** Validate settings against the map's total stars. Returns an error message or null. */
export function validateVictory(settings: GameSettings, totalStars: number): string | null {
  const v = settings.victory;
  if (v.starThreshold < 0 || v.coalitionThreshold < 0) return 'Thresholds cannot be negative';
  if (v.starThreshold > totalStars) return `Star threshold ${v.starThreshold} exceeds the ${totalStars} stars on this map`;
  if (v.coalitionThreshold > totalStars) return `Coalition threshold ${v.coalitionThreshold} exceeds the ${totalStars} stars on this map`;
  if (!v.starThreshold && !v.coalitionThreshold && !v.totalConquest && !v.timeLimitDays) return 'At least one victory condition is required';
  return null;
}
