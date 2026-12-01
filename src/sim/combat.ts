// Deterministic combat resolution (spec 07).
//
// Per attacking unit: damage = base[class] × HP ratio × terrain × research level
//   × stacking efficiency × (1 − target protection)
// with protection clamped to [0, 0.75]. An attacker spends one attack budget per
// round, split across the target's classes by HP share (renormalised over the
// classes it can damage); within a class damage is allocated proportionally to
// current HP. Intents are computed from an immutable snapshot and applied
// together so processing order never matters.

import { FORT_SHARED_CAP, GAME_HOUR, LANDING_PENALTY, PROTECTION_CAP, READINESS_PENALTY, STACK_SOFT_CAP } from './constants';
import { doctrineOf } from './data/doctrines';
import { TERRAIN } from './data/terrain';
import { UNITS, levelMult, unitMaxHp } from './data/units';
import type { Army, GameState, TargetClass, Terrain, Unit } from './types';
import { TARGET_CLASSES } from './types';
import { addEvent, addFx, bEff, clamp, isAllied, nationName } from './util';

export type Mode = 'attack' | 'defense';

/** Damage by class, bucketed by the fraction of fortification protection that applies. */
export interface DamageIntent {
  src: Army | null; // null for static defences
  srcOwner: number;
  tgt: Army;
  /** fortFactor → class → damage before protection */
  buckets: Map<number, Record<TargetClass, number>>;
  /** Attack is ranged (no landing/terrain changes), for UI only. */
  kind: 'melee' | 'ranged' | 'air' | 'aa' | 'static';
}

export function zeroTable(): Record<TargetClass, number> {
  return { soft: 0, light: 0, heavy: 0, air: 0, surface: 0, sub: 0 };
}

/** Class a unit counts as inside this army (embarked land units count as surface targets). */
export function unitClass(a: Army, u: Unit): TargetClass {
  if (a.packed) return 'soft'; // aircraft on the road
  if (a.embarked && a.domain === 'land') return 'surface';
  if (a.domain === 'land' && a.order.kind === 'airdrop' && a.delay <= 0) return 'air';
  return UNITS[u.type].cls;
}

/** Current HP per class of an army. */
export function classHp(a: Army): Record<TargetClass, number> {
  const out = zeroTable();
  for (const u of a.units) if (u.hp > 0) out[unitClass(a, u)] += u.hp;
  return out;
}

export function isStationary(s: GameState, a: Army): boolean {
  const c = s.map.cells[a.cell];
  return !!c && Math.abs(c.x - a.x) < 0.5 && Math.abs(c.y - a.y) < 0.5;
}

/** Whether the army's owner suffers a readiness penalty for this unit. */
function unready(s: GameState, a: Army, u: Unit): boolean {
  if (a.owner < 0) return false;
  const nat = s.nations[a.owner];
  if (!nat?.shortage.length) return false;
  if (a.units.some((x) => UNITS[x.type].supply)) return false;
  const up = UNITS[u.type].upkeep;
  return nat.shortage.some((k) => (up[k] ?? 0) > 0);
}

export interface DamageOptions {
  /** Only units passing this filter attack (e.g. those in range). */
  filter?: (u: Unit) => boolean;
  /** Classes the attacker may hit (e.g. undetected submarines are excluded). */
  allowed?: (c: TargetClass) => boolean;
  /** Terrain where the fight happens (land battles). */
  terrain?: Terrain;
  kind?: DamageIntent['kind'];
}

/** Compute the damage intent of `src` against `tgt` from the current (snapshot) state. */
export function computeIntent(s: GameState, src: Army, tgt: Army, mode: Mode, opt: DamageOptions = {}): DamageIntent | null {
  if (src.packed) return null; // packed aircraft cannot fight
  const hpByClass = classHp(tgt);
  const valid = TARGET_CLASSES.filter((c) => hpByClass[c] > 0 && (!opt.allowed || opt.allowed(c)));
  if (!valid.length) return null;
  const doc = src.owner >= 0 && s.settings.features.doctrines ? doctrineOf(s.nations[src.owner]) : null;
  const attackers = src.units.filter((u) => u.hp > 0 && (!opt.filter || opt.filter(u)));
  if (!attackers.length) return null;
  const stackEff = Math.min(1, STACK_SOFT_CAP / attackers.length);
  const engineers = src.units.some((u) => UNITS[u.type].engineer);
  const landed = src.landedAt !== undefined && s.tick - src.landedAt < GAME_HOUR;
  const buckets = new Map<number, Record<TargetClass, number>>();
  for (const u of attackers) {
    const d = UNITS[u.type];
    const table = mode === 'attack' ? d.attack : d.defense;
    let budget = 0;
    for (const c of valid) if (table[c] > 0) budget += hpByClass[c];
    if (budget <= 0) continue;
    let m = clamp(u.hp / unitMaxHp(u.type, u.level), 0, 1) * levelMult(u.level) * stackEff;
    if (opt.terrain && d.domain === 'land' && !src.embarked) {
      const override = d.terrain?.[opt.terrain];
      m *= override ?? TERRAIN[opt.terrain].attack[d.cls] ?? 1;
    }
    if (doc) m *= (mode === 'attack' ? doc.attack?.[d.category] : doc.defense?.[d.category]) ?? 1;
    if (unready(s, src, u)) m *= 1 - READINESS_PENALTY;
    if (landed && !d.amphibious && d.domain === 'land') m *= LANDING_PENALTY;
    if (src.embarked && d.domain === 'land') m *= 0.15; // troops at sea barely fight back
    // -1 marks units that ignore terrain and fortification protection entirely.
    const fortFactor = d.ignoresDefense ? -1 : (1 - (d.ignoresFort ?? 0)) * (engineers ? 0.5 : 1);
    let row = buckets.get(fortFactor);
    if (!row) buckets.set(fortFactor, (row = zeroTable()));
    for (const c of valid) {
      if (table[c] <= 0) continue;
      row[c] += table[c] * (hpByClass[c] / budget) * m;
    }
  }
  if (!buckets.size) return null;
  return { src, srcOwner: src.owner, tgt, buckets, kind: opt.kind ?? 'melee' };
}

/** Protection of a target unit excluding fortifications. */
function baseProtection(s: GameState, tgt: Army, u: Unit, stationary: boolean): number {
  const d = UNITS[u.type];
  let p = d.protection;
  if (tgt.domain === 'land' && !tgt.embarked && stationary) {
    const t = s.map.cells[tgt.cell].terrain;
    p += TERRAIN[t].protection[d.cls] ?? 0;
  }
  return p;
}

/** Fortification + bunker protection for land defenders standing in a friendly province. */
export function fortProtection(s: GameState, tgt: Army): number {
  if (tgt.domain !== 'land' || tgt.embarked || !isStationary(s, tgt)) return 0;
  const p = s.provinces[tgt.cell];
  if (!p || !(p.owner === tgt.owner || isAllied(s, p.owner, tgt.owner))) return 0;
  const v = 0.08 * bEff(p, 'fortifications') + 0.12 * bEff(p, 'bunker');
  return Math.min(FORT_SHARED_CAP, v);
}

export interface ApplyResult {
  kills: number;
  damage: number;
}

/**
 * Apply a set of intents simultaneously. Allocation weights come from the HP
 * snapshot taken before any intent is applied.
 */
export function applyIntents(s: GameState, intents: DamageIntent[]): void {
  if (!intents.length) return;
  // Snapshot allocation weights per target army.
  const snap = new Map<Army, { hp: number[]; byClass: Record<TargetClass, number>; prot: number[]; fort: number }>();
  for (const it of intents) {
    if (snap.has(it.tgt)) continue;
    const stationary = isStationary(s, it.tgt);
    snap.set(it.tgt, {
      hp: it.tgt.units.map((u) => Math.max(0, u.hp)),
      byClass: classHp(it.tgt),
      prot: it.tgt.units.map((u) => baseProtection(s, it.tgt, u, stationary)),
      fort: fortProtection(s, it.tgt),
    });
  }
  const dealt = new Map<Army, Map<number, number>>(); // tgt → srcOwner → damage
  for (const it of intents) {
    const sn = snap.get(it.tgt)!;
    let total = 0;
    it.tgt.units.forEach((u, i) => {
      const h0 = sn.hp[i];
      if (h0 <= 0) return;
      const cls = unitClass(it.tgt, u);
      const clsHp = sn.byClass[cls];
      if (clsHp <= 0) return;
      let d = 0;
      for (const [fortFactor, row] of it.buckets) {
        if (!row[cls]) continue;
        const prot = fortFactor < 0 ? clamp(UNITS[u.type].protection, 0, PROTECTION_CAP) : clamp(sn.prot[i] + sn.fort * fortFactor, 0, PROTECTION_CAP);
        d += row[cls] * (h0 / clsHp) * (1 - prot);
      }
      if (d > 0) {
        u.hp -= d;
        total += d;
      }
    });
    let m = dealt.get(it.tgt);
    if (!m) dealt.set(it.tgt, (m = new Map()));
    m.set(it.srcOwner, (m.get(it.srcOwner) ?? 0) + total);
  }
  // Resolve deaths after all damage is in.
  for (const [tgt, bySrc] of dealt) {
    const before = tgt.units.length;
    const stealthy = tgt.units.every((u) => UNITS[u.type].stealth);
    tgt.units = tgt.units.filter((u) => u.hp > 0.01);
    const kills = before - tgt.units.length;
    if (kills > 0) {
      let killer = -1;
      let best = -1;
      for (const [o, d] of bySrc) if (d > best) ((best = d), (killer = o));
      recordKills(s, killer, tgt.owner, kills);
      if (!tgt.units.length) {
        if (!stealthy) addFx(s, { kind: 'destroyed', x: tgt.x, y: tgt.y, tgt: tgt.id });
        if (tgt.owner >= 0) addEvent(s, 'destroyed', `${armyLabel(tgt)} of ${nationName(s, tgt.owner)} was destroyed near ${s.map.cells[tgt.cell].name}.`, [tgt.owner, killer].filter((x) => x >= 0), tgt.cell, [tgt.id]);
      }
    }
  }
}

function armyLabel(a: Army): string {
  if (a.name) return a.name;
  return a.domain === 'air' ? 'An air wing' : a.domain === 'sea' ? 'A fleet' : 'An army';
}

export function recordKills(s: GameState, killer: number, victim: number, kills: number): void {
  if (kills <= 0) return;
  if (killer >= 0 && s.nations[killer]) s.nations[killer].stats.unitsKilled += kills;
  if (victim >= 0 && s.nations[victim]) s.nations[victim].stats.unitsLost += kills;
}

/** Expected damage (for UI/AI estimates) of src against tgt in one round, after protection. */
export function estimateDamage(s: GameState, src: Army, tgt: Army, mode: Mode): number {
  const it = computeIntent(s, src, tgt, mode, { terrain: s.map.cells[tgt.cell]?.terrain });
  if (!it) return 0;
  const fort = fortProtection(s, tgt);
  const stationary = isStationary(s, tgt);
  const byClass = classHp(tgt);
  let t = 0;
  tgt.units.forEach((u) => {
    const cls = unitClass(tgt, u);
    if (!byClass[cls]) return;
    for (const [ff, row] of it.buckets) t += row[cls] * (u.hp / byClass[cls]) * (1 - (ff < 0 ? clamp(UNITS[u.type].protection, 0, PROTECTION_CAP) : clamp(baseProtection(s, tgt, u, stationary) + fort * ff, 0, PROTECTION_CAP)));
  });
  return t;
}
