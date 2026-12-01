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
  '#c0392b', '#2e86c1', '#d4ac0d', '#8e44ad', '#e67e22', '#27ae60',
  '#e84393', '#7f8c8d', '#795548', '#00a8b5', '#9aa82b', '#34495e',
  '#ff7f50', '#5b2c6f', '#76d7c4', '#f5cba7',
];
