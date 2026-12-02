import { describe, expect, it } from 'vitest';
import { createGame, deserializeState, serializeState } from '../src/sim/setup';
import { validateMap } from '../src/sim/mapgen';
import { fromLonLat } from '../src/sim/earth';
import { step } from '../src/sim/tick';
import { GAME_HOUR } from '../src/sim/constants';
import { HISTORIC_POWERS } from '../src/sim/data/historic';
import type { GameState } from '../src/sim/types';

const game = createGame({ scenario: 'earth-1939', seed: 1939 });

/** Owner code of the city province with that name, else of the province nearest the place. */
function ownerAt(s: GameState, lon: number, lat: number, name = ''): string {
  const named = s.map.cells.find((c) => c.isCity && c.name === name);
  if (named) return s.nations[s.provinces[named.id]!.owner].code;
  const [x, y] = fromLonLat(lon, lat, s.map.width, s.map.height);
  let best = -1;
  let bd = Infinity;
  for (const c of s.map.cells) {
    if (!c.land) continue;
    const d = Math.hypot(c.x - x, c.y - y);
    if (d < bd) {
      bd = d;
      best = c.id;
    }
  }
  return s.nations[s.provinces[best]!.owner].code;
}

describe('historic Earth 1939', () => {
  it('builds a valid map of real powers', () => {
    expect(validateMap(game.map)).toEqual([]);
    expect(game.map.geography).toBe('earth');
    expect(game.nations.length).toBeGreaterThanOrEqual(70);
    expect(game.nations.length).toBeLessThanOrEqual(100);
    expect(game.settings.nations).toBe(game.nations.length);
    for (const code of ['GBR', 'FRA', 'GER', 'ITA', 'POL', 'SOV', 'USA', 'JAP', 'CHN', 'IND', 'AUS', 'CAN', 'BRA']) expect(game.nations.some((n) => n.code === code)).toBe(true);
    // Every nation sits on its real capital.
    for (const n of game.nations) {
      const p = HISTORIC_POWERS.find((h) => h.code === n.code)!;
      expect(game.map.cells[n.capital].name).toBe(p.cities[0][0]);
      expect(game.map.cells[n.capital].isCity).toBe(true);
    }
  });

  it('places real places in the right 1939 hands', () => {
    const cases: [string, number, number, string][] = [
      ['Paris', 2.35, 48.86, 'FRA'],
      ['Vienna', 16.37, 48.21, 'GER'],
      ['Prague', 14.42, 50.08, 'GER'],
      ['Warsaw', 21.01, 52.23, 'POL'],
      ['Lwów', 24.03, 49.84, 'POL'],
      ['Moscow', 37.62, 55.76, 'SOV'],
      ['Kiev', 30.52, 50.45, 'SOV'],
      ['Tripoli', 13.18, 32.89, 'ITA'],
      ['Algiers', 3.06, 36.75, 'FRA'],
      ['Seoul', 126.98, 37.57, 'JAP'],
      ['Harbin', 126.63, 45.76, 'MAN'],
      ['Chongqing', 106.55, 29.56, 'CHN'],
      ['New Delhi', 77.21, 28.61, 'IND'],
      ['Chicago', -87.63, 41.88, 'USA'],
      ['Winnipeg', -97.14, 49.9, 'CAN'],
      ['Nairobi', 36.82, -1.29, 'BEA'],
      ['Léopoldville', 15.27, -4.44, 'BCO'],
      ['Sydney', 151.21, -33.87, 'AUS'],
      ['São Paulo', -46.63, -23.55, 'BRA'],
    ];
    for (const [name, lon, lat, code] of cases) expect(`${name}: ${ownerAt(game, lon, lat, name)}`).toBe(`${name}: ${code}`);
  });

  it('regenerates identically from a save', () => {
    const s2 = deserializeState(serializeState(game));
    expect(s2.map.cells.length).toBe(game.map.cells.length);
    expect(s2.map.cells.map((c) => c.name)).toEqual(game.map.cells.map((c) => c.name));
    expect(serializeState(s2)).toBe(serializeState(game));
  });

  it('runs AI turns without errors and keeps victory reachable', () => {
    const s = createGame({ scenario: 'earth-1939', seed: 7 });
    const best = Math.max(...s.nations.map((n) => s.map.cells.filter((c) => s.provinces[c.id]?.owner === n.id).reduce((t, c) => t + c.stars, 0)));
    expect(s.settings.victory.starThreshold).toBeGreaterThan(best);
    for (let i = 0; i < GAME_HOUR * 6; i++) step(s);
    expect(s.over).toBe(false);
    expect(s.armies.length).toBeGreaterThan(s.nations.length);
  }, 120000);
});
