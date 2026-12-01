import { generateMap } from './mapgen';
import { Rng } from './rng';
import { nationCode, nationName as genNationName, nationPalette } from './data/names';
import { DOCTRINE_IDS } from './data/doctrines';
import { STARTING_NODES, techFromDone } from './data/research';
import { DEFAULT_FEATURES, SCENARIO_BY_ID, victoryFor, type VictoryMode } from './data/scenarios';
import { UNITS, unitMaxHp } from './data/units';
import type { Army, GameSettings, GameState, MapData, Nation, Province, Unit, UnitType } from './types';
import { CITY_STARS, STATE_VERSION } from './constants';
import { encodeBits } from './util';

export const DEFAULT_SETTINGS: GameSettings = {
  name: 'New Game',
  scenario: 'regional',
  seed: 1,
  nations: 8,
  difficulty: 'normal',
  mapSize: 'medium',
  geography: 'random',
  speed: 'standard',
  victory: { starThreshold: 0, coalitionThreshold: 0, totalConquest: true, timeLimitDays: 24, tieRule: 'lowestId' },
  coalitions: true,
  coalitionCap: 10,
  features: { ...DEFAULT_FEATURES },
  startResources: 1,
  startForces: 'standard',
  unclaimed: 'ai',
  playerCap: 8,
};

export const BASE_PRICES = { food: 1.0, manpower: 1.6, steel: 1.4, oil: 1.8, goods: 1.5 };

export function makeUnit(type: UnitType, level = 1): Unit {
  return { type, level, hp: unitMaxHp(type, level) };
}

export function makeArmy(s: GameState, owner: number, cell: number, units: Unit[]): Army {
  const c = s.map.cells[cell];
  const domain = UNITS[units[0].type].domain;
  const a: Army = {
    id: s.nextId++,
    owner,
    units,
    domain,
    x: c.x,
    y: c.y,
    cell,
    path: [],
    waypoints: [],
    order: { kind: 'idle' },
    stance: 'pursue',
    embarked: false,
    delay: 0,
    nextRound: 0,
    aaReady: 0,
    inCombat: false,
    base: domain === 'air' ? cell : -1,
    lastCombat: -1e9,
  };
  if (domain === 'air') {
    a.air = 'grounded';
    a.airTimer = 0;
  }
  s.armies.push(a);
  return a;
}

export interface CreateOptions extends Partial<GameSettings> {
  /** Victory preset applied before explicit `victory` overrides. */
  mode?: VictoryMode;
}

/** Fill in scenario defaults and derived victory thresholds. */
export function resolveSettings(input: CreateOptions): GameSettings {
  const sc = SCENARIO_BY_ID[input.scenario ?? ''] ?? null;
  const settings: GameSettings = {
    ...DEFAULT_SETTINGS,
    ...(sc ? { scenario: sc.id, mapSize: sc.mapSize, geography: sc.geography ?? 'random', nations: sc.nations, speed: sc.speed, playerCap: sc.nations } : {}),
    ...input,
    features: { ...DEFAULT_FEATURES, ...(input.features ?? {}) },
  };
  settings.nations = Math.max(2, Math.min(100, Math.round(settings.nations)));
  settings.playerCap = Math.max(1, Math.min(settings.nations, Math.round(settings.playerCap || settings.nations)));
  settings.coalitionCap = Math.max(2, Math.min(100, Math.round(settings.coalitionCap || 10)));
  return settings;
}

export function createGame(input: CreateOptions = {}): GameState {
  const settings = resolveSettings(input);
  const gen = generateMap(settings.seed, settings.nations, settings.mapSize, settings.geography);
  const total = gen.map.cells.reduce((t, c) => t + c.stars, 0);
  // Victory defaults derive from the scenario and the map's total stars.
  const sc = SCENARIO_BY_ID[settings.scenario] ?? SCENARIO_BY_ID.regional;
  const preset = victoryFor(input.mode ?? (settings.coalitions ? 'standard' : 'ffa'), { ...sc, nations: settings.nations }, total);
  if (!input.victory) settings.victory = preset.victory;
  else {
    // Negative thresholds mean "derive from the map" (auto).
    settings.victory = { ...preset.victory, ...input.victory };
    if (settings.victory.starThreshold < 0) settings.victory.starThreshold = preset.victory.starThreshold;
    if (settings.victory.coalitionThreshold < 0) settings.victory.coalitionThreshold = preset.victory.coalitionThreshold;
  }
  if (input.coalitions === undefined) settings.coalitions = preset.coalitions;
  // Explicit thresholds are validated (not clamped) against total stars by the lobby: validateVictory().

  const rng = new Rng(settings.seed ^ 0x9e3779b9);
  const n = gen.capitals.length;

  const usedNames = new Set<string>();
  const usedCodes = new Set<string>();
  const nations: Nation[] = [];
  const startRes = settings.startResources;
  const empty = encodeBits(new Uint8Array(gen.map.cells.length));
  for (let i = 0; i < n; i++) {
    const nm = genNationName(rng, usedNames);
    const done = [...STARTING_NODES];
    nations.push({
      id: i,
      name: nm.name,
      adjective: nm.adjective,
      color: '',
      code: nationCode(nm.name, usedCodes),
      player: '',
      ai: true,
      passive: settings.unclaimed === 'neutral',
      difficulty: settings.difficulty,
      capital: gen.capitals[i],
      originalCapital: gen.capitals[i],
      alive: true,
      res: {
        money: 3000 * startRes,
        food: 2000 * startRes,
        manpower: 1600 * startRes,
        steel: 1600 * startRes,
        oil: 1000 * startRes,
        goods: 1500 * startRes,
      },
      done,
      tech: techFromDone(done),
      research: [],
      spies: [],
      coalition: 0,
      stats: { unitsBuilt: 0, unitsLost: 0, unitsKilled: 0, provincesCaptured: 0, provincesLost: 0 },
      lastActive: 0,
      aggression: rng.range(0.3, 1),
      eliminatedAt: -1,
      shortage: [],
      doctrine: settings.features.doctrines ? rng.pick(DOCTRINE_IDS) : undefined,
      explored: empty,
    });
  }

  assignColors(nations, gen.map, gen.owners);

  const provinces: (Province | null)[] = gen.map.cells.map((c) => {
    if (!c.land) return null;
    const owner = gen.owners[c.id];
    return {
      id: c.id,
      owner,
      core: owner,
      morale: 75,
      buildings: {},
      bhp: {},
      construction: null,
      queue: [],
      capturedAt: -1e9,
    };
  });

  const matrix = <T>(v: T): T[][] => nations.map(() => nations.map(() => v));
  const s: GameState = {
    version: STATE_VERSION,
    matchId: `m${settings.seed.toString(36)}`,
    settings,
    map: gen.map,
    tick: 0,
    rng: (settings.seed * 2654435761) >>> 0,
    nextId: 1,
    provinces,
    nations,
    armies: [],
    relations: matrix<'peace' | 'war'>('peace'),
    rightOfWay: matrix(false),
    sharedVision: matrix(false),
    nap: matrix(0),
    coalitions: [],
    proposals: [],
    events: [],
    fx: [],
    chat: [],
    market: { price: { ...BASE_PRICES } },
    over: false,
    winner: null,
    warSince: matrix(-1e9),
    cmdSeen: {},
    reports: [],
  };

  const forces = settings.startForces;
  const U = (t: UnitType, k: number) => Array.from({ length: k }, () => makeUnit(t));
  // Starting buildings and armies.
  for (const nat of nations) {
    const cap = provinces[nat.capital]!;
    const capCell = gen.map.cells[nat.capital];
    cap.buildings = { industry: 2, barracks: 2, tankFactory: 1, ordnanceFactory: 1, aircraftFactory: 1, airfield: 1, fortifications: 1, recruitment: 1 };
    if (capCell.coastal) Object.assign(cap.buildings, { shipyard: 1, navalBase: 1 });
    cap.morale = 90;
    if (forces !== 'none') {
      const k = forces === 'light' ? 0.5 : forces === 'heavy' ? 1.6 : 1;
      makeArmy(s, nat.id, nat.capital, [
        ...U('infantry', Math.round(4 * k)), ...U('armoredCar', 1), ...U('lightTank', Math.max(1, Math.round(k))), ...U('fieldArtillery', 1),
        ...U('antiTankGun', 1), ...U('aaGun', 1),
      ]);
      makeArmy(s, nat.id, nat.capital, U('fighter', Math.max(1, Math.round(2 * k))));
    }
    let navy = !!cap.buildings.shipyard;
    for (const p of provinces) {
      if (!p || p.owner !== nat.id || p.id === nat.capital) continue;
      const c = gen.map.cells[p.id];
      if (!c.isCity) continue;
      p.buildings = { industry: 1, barracks: 1 };
      if (c.coastal && !navy) {
        Object.assign(p.buildings, { shipyard: 1, navalBase: 1 });
        navy = true;
        if (forces !== 'none') makeArmy(s, nat.id, p.id, [...U('destroyer', 1), ...U('patrolBoat', 1)]);
      }
      if (forces !== 'none') makeArmy(s, nat.id, p.id, [...U('infantry', forces === 'heavy' ? 3 : 2), ...U('antiTankGun', 1)]);
    }
    if (cap.buildings.shipyard && forces !== 'none') makeArmy(s, nat.id, nat.capital, [...U('destroyer', 2), ...U('troopTransport', 1)]);
  }
  // Ships start in port: place them at sea next to port.
  for (const a of s.armies) {
    if (a.domain !== 'sea') continue;
    const c = s.map.cells[a.cell];
    const sea = c.links.find((nb) => !s.map.cells[nb].land) ?? c.neighbors.find((nb) => !s.map.cells[nb].land);
    if (sea !== undefined) {
      a.cell = sea;
      a.x = s.map.cells[sea].x;
      a.y = s.map.cells[sea].y;
    }
  }
  void CITY_STARS;
  return s;
}

function rgb(hex: string): number[] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** Greedy colouring so that neighbouring nations get clearly different colours. */
function assignColors(nations: Nation[], map: MapData, owners: number[]): void {
  const adj = nations.map(() => new Set<number>());
  for (const c of map.cells) {
    if (!c.land) continue;
    for (const nb of c.neighbors) {
      const a = owners[c.id];
      const b = owners[nb];
      if (a >= 0 && b >= 0 && a !== b) adj[a].add(b);
    }
  }
  const palette = nationPalette(Math.max(16, nations.length));
  const used = new Set<string>();
  const order = [...nations].sort((a, b) => adj[b.id].size - adj[a.id].size);
  for (const n of order) {
    let best = palette.find((c) => !used.has(c)) ?? palette[0];
    let bestScore = -1;
    for (const col of palette) {
      if (used.has(col)) continue;
      const c = rgb(col);
      let minD = 1e9;
      for (const o of adj[n.id]) {
        if (!nations[o].color) continue;
        const oc = rgb(nations[o].color);
        minD = Math.min(minD, Math.hypot(c[0] - oc[0], c[1] - oc[1], c[2] - oc[2]));
      }
      if (minD > bestScore) {
        bestScore = minD;
        best = col;
      }
    }
    n.color = best;
    used.add(best);
  }
}

/** Strip the static map (and transient effects) for saving; the map is regenerated from the seed on load. */
export function serializeState(s: GameState): string {
  const { map: _map, fx: _fx, ...rest } = s;
  return JSON.stringify({ ...rest, fx: [], mapSeed: s.map.seed });
}

export function deserializeState(json: string, map?: MapData): GameState {
  const raw = JSON.parse(json);
  const m = map ?? generateMap(raw.settings.seed, raw.settings.nations, raw.settings.mapSize, raw.settings.geography ?? 'random').map;
  delete raw.mapSeed;
  return { ...raw, fx: raw.fx ?? [], map: m } as GameState;
}
