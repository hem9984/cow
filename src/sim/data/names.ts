import { Rng } from '../rng';

const START = ['Ar', 'Bel', 'Cor', 'Dar', 'El', 'Fen', 'Gal', 'Hal', 'Is', 'Kar', 'Lor', 'Mar', 'Nor', 'Os', 'Pra', 'Ros', 'Sal', 'Tor', 'Ul', 'Val', 'Wes', 'Zan', 'Bra', 'Kel', 'Mon', 'Tre', 'Vor', 'Ast', 'Dun', 'Gor'];
const MID = ['a', 'e', 'i', 'o', 'u', 'an', 'el', 'or', 'is', 'ar', 'en', 'ir', 'ov', 'ad', 'em'];
const END = ['ia', 'land', 'stan', 'mark', 'heim', 'ova', 'ena', 'ar', 'is', 'ora', 'eth', 'grad', 'burg', 'ton', 'via', 'mor', 'dal', 'ica'];
const CITY_END = ['ville', 'burg', 'grad', 'port', 'ford', 'stad', 'polis', 'mouth', 'haven', 'ton', 'dorf', 'by', 'vik', 'holm', 'field', 'cester'];

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function nationName(rng: Rng, used: Set<string>): { name: string; adjective: string } {
  for (let i = 0; i < 100; i++) {
    const base = rng.pick(START) + (rng.chance(0.5) ? rng.pick(MID) : '');
    const name = cap(base + rng.pick(END));
    if (used.has(name) || name.length > 12) continue;
    used.add(name);
    const adjective = name.endsWith('ia') ? name + 'n' : name.endsWith('a') ? name + 'n' : name + 'ian';
    return { name, adjective };
  }
  const n = 'Nation ' + used.size;
  used.add(n);
  return { name: n, adjective: n };
}

export function provinceName(rng: Rng, used: Set<string>, city: boolean): string {
  for (let i = 0; i < 200; i++) {
    let name = rng.pick(START) + rng.pick(MID);
    name += city ? rng.pick(CITY_END) : rng.chance(0.5) ? rng.pick(END) : rng.pick(MID) + rng.pick(['n', 's', 'r', 'k', 'th', 'l']);
    name = cap(name.toLowerCase());
    if (!used.has(name) && name.length <= 14) {
      used.add(name);
      return name;
    }
  }
  const n = 'Region ' + used.size;
  used.add(n);
  return n;
}

export const NATION_COLORS = [
  '#b03a2e', '#2e78b0', '#c9a227', '#7d4a9e', '#d9772b', '#2f8f57',
  '#c2508a', '#6f7d7e', '#7b5a45', '#1f9aa6', '#8f9b32', '#3c5370',
  '#e07a5f', '#5b3a73', '#5fb8a6', '#d8b48c',
];

function hslHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

/** A palette of at least `count` distinguishable, muted nation colours. */
export function nationPalette(count: number): string[] {
  const out = [...NATION_COLORS];
  let i = 0;
  while (out.length < count) {
    const hue = (i * 137.508) % 360;
    const ring = Math.floor(i / 12) % 3;
    out.push(hslHex(hue, [48, 38, 58][ring], [46, 58, 36][ring]));
    i++;
  }
  return out;
}

/** Short unique code for a nation name (shown on unit markers). */
export function nationCode(name: string, used: Set<string>): string {
  const letters = name.toUpperCase().replace(/[^A-Z]/g, '');
  const cands = [letters.slice(0, 3), letters[0] + letters.slice(-2), letters.slice(0, 2) + letters.slice(-1)];
  for (const c of cands) if (c.length === 3 && !used.has(c)) return used.add(c), c;
  for (let n = 0; n < 1000; n++) {
    const c = letters.slice(0, 2) + String(n % 10);
    if (!used.has(c)) return used.add(c), c;
  }
  return letters.slice(0, 3);
}
