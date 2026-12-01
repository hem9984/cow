import { generateMap } from './mapgen';
import { Rng } from './rng';
import { NATION_COLORS, nationName as genNationName } from './data/names';
import { DOCTRINE_IDS } from './data/doctrines';
import { STARTING_TECH, UNITS, unitMaxHp } from './data/units';
import type { Army, GameSettings, GameState, MapData, Nation, Province, Unit, UnitType } from './types';
import { STATE_VERSION } from './constants';

export const DEFAULT_SETTINGS: GameSettings = {
  name: 'New Game',
  seed: 1,
  nations: 8,
  difficulty: 'normal',
  victoryShare: 0.6,
  days: 24,
  mapSize: 'medium',
};

export const BASE_PRICES = { food: 1.0, goods: 1.3, metal: 1.4, oil: 1.8, rare: 3.0, manpower: 1.6 };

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
    order: { kind: 'idle' },
    embarked: false,
    delay: 0,
    nextRound: 0,
    inCombat: false,
    base: domain === 'air' ? cell : -1,
    lastCombat: -1e9,
  };
  s.armies.push(a);
  return a;
}

export function createGame(settingsIn: Partial<GameSettings> = {}): GameState {
  const settings: GameSettings = { ...DEFAULT_SETTINGS, ...settingsIn };
  settings.nations = Math.max(2, Math.min(16, Math.round(settings.nations)));
  const gen = generateMap(settings.seed, settings.nations, settings.mapSize);
  const rng = new Rng(settings.seed ^ 0x9e3779b9);
  const n = gen.capitals.length;

  const usedNames = new Set<string>();
  const nations: Nation[] = [];
  for (let i = 0; i < n; i++) {
    const nm = genNationName(rng, usedNames);
    const tech: Nation['tech'] = {};
    for (const t of STARTING_TECH) tech[t] = 1;
    nations.push({
      id: i,
      name: nm.name,
      adjective: nm.adjective,
      color: '',
      player: '',
      ai: true,
      difficulty: settings.difficulty,
      capital: gen.capitals[i],
      originalCapital: gen.capitals[i],
      alive: true,
      res: { money: 3000, food: 1800, goods: 1500, metal: 1500, oil: 1000, rare: 600, manpower: 1500 },
      tech,
      research: [],
      spies: [],
      coalition: 0,
      stats: { unitsBuilt: 0, unitsLost: 0, unitsKilled: 0, provincesCaptured: 0, provincesLost: 0 },
      lastActive: 0,
      aggression: rng.range(0.3, 1),
      eliminatedAt: -1,
      shortage: [],
      doctrine: rng.pick(DOCTRINE_IDS),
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
      construction: null,
      queue: [],
      capturedAt: -1e9,
    };
  });

  const s: GameState = {
    version: STATE_VERSION,
    settings,
    map: gen.map,
    tick: 0,
    rng: (settings.seed * 2654435761) >>> 0,
    nextId: 1,
    provinces,
    nations,
    armies: [],
    relations: nations.map(() => nations.map(() => 'peace' as const)),
    rightOfWay: nations.map(() => nations.map(() => false)),
    sharedVision: nations.map(() => nations.map(() => false)),
    coalitions: [],
    proposals: [],
    events: [],
    chat: [],
    market: { price: { ...BASE_PRICES } },
    over: false,
    winner: null,
    warSince: nations.map(() => nations.map(() => -1e9)),
  };

  // Starting buildings and armies.
  for (const nat of nations) {
    const cap = provinces[nat.capital]!;
    const capCell = gen.map.cells[nat.capital];
    cap.buildings = { industry: 2, barracks: 2, tankFactory: 1, armsFactory: 1, airfield: 1, fortifications: 1, recruitment: 1 };
    if (capCell.coastal) cap.buildings.navalBase = 1;
    cap.morale = 90;
    makeArmy(s, nat.id, nat.capital, [
      makeUnit('infantry'), makeUnit('infantry'), makeUnit('infantry'), makeUnit('infantry'),
      makeUnit('armoredCar'), makeUnit('lightTank'), makeUnit('artillery'),
    ]);
    makeArmy(s, nat.id, nat.capital, [makeUnit('fighter'), makeUnit('fighter')]);
    let coastalCityGotNavy = !!cap.buildings.navalBase;
    for (const p of provinces) {
      if (!p || p.owner !== nat.id || p.id === nat.capital) continue;
      const c = gen.map.cells[p.id];
      if (c.isCity) {
        p.buildings = { industry: 1, barracks: 1 };
        if (c.coastal && !coastalCityGotNavy) {
          p.buildings.navalBase = 1;
          coastalCityGotNavy = true;
          makeArmy(s, nat.id, p.id, [makeUnit('destroyer'), makeUnit('destroyer')]);
        }
        makeArmy(s, nat.id, p.id, [makeUnit('infantry'), makeUnit('infantry'), makeUnit('antiTank')]);
      }
    }
    if (cap.buildings.navalBase) makeArmy(s, nat.id, nat.capital, [makeUnit('destroyer'), makeUnit('destroyer')]);
  }
  // Ships start in port: place them at sea next to port.
  for (const a of s.armies) {
    if (a.domain !== 'sea') continue;
    const c = s.map.cells[a.cell];
    const sea = c.neighbors.find((nb) => !s.map.cells[nb].land);
    if (sea !== undefined) {
      a.cell = sea;
      a.x = s.map.cells[sea].x;
      a.y = s.map.cells[sea].y;
    }
  }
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
  const used = new Set<string>();
  const order = [...nations].sort((a, b) => adj[b.id].size - adj[a.id].size);
  for (const n of order) {
    let best = NATION_COLORS[0];
    let bestScore = -1;
    for (const col of NATION_COLORS) {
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

/** Strip the static map for saving; the map is regenerated from the seed on load. */
export function serializeState(s: GameState): string {
  const { map: _map, ...rest } = s;
  return JSON.stringify({ ...rest, mapSeed: s.map.seed });
}

export function deserializeState(json: string, map?: MapData): GameState {
  const raw = JSON.parse(json);
  const m = map ?? generateMap(raw.settings.seed, raw.settings.nations, raw.settings.mapSize).map;
  delete raw.mapSeed;
  return { ...raw, map: m } as GameState;
}
