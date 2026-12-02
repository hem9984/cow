import { BUILDINGS, BUILDING_TYPES, buildingMaxHp } from '../../sim/data/buildings';
import { TERRAIN, RES_NAMES } from '../../sim/data/terrain';
import { UNITS, UNIT_TYPES, levelMult, unitMaxHp, upgradeCost } from '../../sim/data/units';
import { buildTicks, buildingCostFor, canBuild, canRecruit, moraleTarget, provinceOutput, repairQuote, unitBuildTime, unitCost } from '../../sim/economy';
import { airRange, aircraftAt, airfieldCapacity, basePos, carrierCapacity, carrierLoad, isAirborne } from '../../sim/air';
import { armyRange, cargoUnits, transportCapacity } from '../../sim/military';
import { upgradeLocation } from '../../sim/commands';
import { compositionHidden } from '../../sim/vision';
import { pathTime } from '../../sim/path';
import type { Army, BuildingType, GameState, Resources, TargetClass, UnitType } from '../../sim/types';
import { RES_KEYS, TARGET_CLASSES } from '../../sim/types';
import { addRes, armyPower, bCondition, bHp, bLevel, bStatus, dist, isAtWar, nationName } from '../../sim/util';
import { fmt, h } from '../dom';
import { actionButton, costEl, durationText, flag, progressBar, RES_ICON, relationTag, type UICtx } from './common';

const CLASS_SHORT: Record<TargetClass, string> = { soft: 'Soft', light: 'Light', heavy: 'Heavy', air: 'Air', surface: 'Ship', sub: 'Sub' };

function section(title: string, ...children: (Node | string | null | false | undefined)[]): HTMLElement {
  return h('details', { class: 'section', open: true }, h('summary', null, title), ...children.filter((c): c is Node | string => !!c));
}

// ---------------------------------------------------------------------------
// Province panel

export function provincePanel(ui: UICtx, cell: number): HTMLElement {
  const { session } = ui;
  const s = session.state;
  const me = session.me;
  const c = s.map.cells[cell];
  if (!c.land) {
    const here = s.armies.filter((a) => session.isArmyVisible(a) && dist(a.x, a.y, c.x, c.y) < 20 && a.carriedBy === undefined);
    return h('div', null, h('h3', null, c.name), h('div', { class: 'muted small' }, 'Sea zone. Fleets, transports and embarked troops travel here.'), armyList(ui, here, 'Forces here'));
  }
  const p = s.provinces[cell]!;
  const nat = p.owner >= 0 ? s.nations[p.owner] : null;
  const mine = me >= 0 && p.owner === me;
  const visible = !!session.visible[cell];
  const isCap = nat?.capital === cell;
  const t = TERRAIN[c.terrain];
  const el = h(
    'div',
    null,
    h('div', { class: 'spread' }, h('h3', { style: 'margin:0' }, c.name, isCap ? ' (capital)' : ''), c.stars ? h('span', { class: 'stars', title: 'Victory stars' }, `★ ${c.stars}`) : null),
    h('div', { class: 'row small', style: 'margin:4px 0' }, flag(s, p.owner), h('span', null, nationName(s, p.owner)), relationTag(s, me, p.owner)),
    h('div', { class: 'small muted' }, `${t.name}${c.isCity ? ' · major city' : ''}${c.coastal ? ' · coastal' : ''} · ${t.tendency} · move ×${t.speed}`),
  );
  if (p.core !== p.owner && p.core >= 0) el.append(h('div', { class: 'small warn' }, `Occupied ${s.nations[p.core].adjective} territory (30% output)`));

  if (mine || (visible && p.morale >= 0)) {
    const target = mine ? moraleTarget(s, p) : null;
    el.append(
      h(
        'div',
        { style: 'margin-top:6px' },
        h('div', { class: 'spread small' }, h('span', null, 'Morale'), h('span', null, `${Math.round(p.morale)}%${target !== null ? ` → ${Math.round(target)}%` : ''}`)),
        progressBar(p.morale / 100, ''),
      ),
    );
  }
  if (mine) {
    const out = provinceOutput(s, p);
    el.append(h('div', { class: 'small', style: 'margin-top:6px' }, 'Output/day: ', ...RES_KEYS.filter((k) => out[k] > 0.5).map((k) => h('span', { title: RES_NAMES[k] }, `${RES_ICON[k]}${fmt(out[k])} `))));
  } else el.append(h('div', { class: 'small muted', style: 'margin-top:6px' }, `Main resource: ${RES_NAMES[c.resource]}`));

  // Construction queue
  if (mine && p.construction) {
    const k = p.construction;
    el.append(
      section(
        'Construction',
        h(
          'div',
          { class: 'job' },
          h('div', { class: 'spread small' }, h('span', null, `${k.kind === 'repair' ? 'Repairing' : 'Building'} ${BUILDINGS[k.building].name}${k.kind === 'build' ? ' L' + k.level : ''}`), h('span', null, durationText(k.remaining, session.tps), ' ', h('button', { class: 'small danger', title: 'Cancel (50% of unspent value refunded)', onclick: () => ui.send({ type: 'cancelJob', job: k.id }, 'Construction cancelled') }, '✕'))),
          progressBar(1 - k.remaining / k.total),
        ),
      ),
    );
  }

  // Buildings
  if (mine) el.append(productionSection(ui, cell));
  if (mine || visible) el.append(buildingsSection(ui, cell));

  // Forces here
  const here = s.armies.filter((a) => session.isArmyVisible(a) && dist(a.x, a.y, c.x, c.y) < 16 && a.domain !== 'air' && a.carriedBy === undefined);
  const air = s.armies.filter((a) => session.isArmyVisible(a) && a.domain === 'air' && a.base === cell && a.carrier === undefined && !isAirborne(a));
  if (here.length || air.length) el.append(armyList(ui, [...here, ...air], 'Forces here'));

  if (!mine && me >= 0 && s.nations[me]?.alive && p.owner >= 0 && p.owner !== me) {
    el.append(
      h(
        'div',
        { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'small', onclick: () => ui.openWindow('diplomacy', p.owner) }, `Diplomacy: ${s.nations[p.owner].name}`),
        s.settings.features.espionage ? h('button', { class: 'small', onclick: () => ui.openWindow('intel', cell) }, 'Send spy') : null,
      ),
    );
  }
  return el;
}

function buildingsSection(ui: UICtx, cell: number): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const p = s.provinces[cell]!;
  const c = s.map.cells[cell];
  const mine = p.owner === me;
  const list = h('div', { class: 'build-list' });
  for (const b of BUILDING_TYPES) {
    const def = BUILDINGS[b];
    const lvl = bLevel(p, b);
    if (!mine) {
      if (!lvl) continue;
      list.append(h('div', { class: 'build-row' }, h('span', { class: 'bsym' }, def.symbol), h('span', { class: 'grow' }, `${def.name} L${lvl}`), statusChip(p, b)));
      continue;
    }
    const chk = canBuild(s, me, cell, b);
    if (!lvl && !chk.ok && ['city_only', 'coastal_only'].includes(chk.code ?? '')) continue;
    const cost = buildingCostFor(s, me, b, chk.level);
    const rq = lvl ? repairQuote(s, me, p, b) : null;
    const row = h(
      'div',
      { class: 'build-row', title: `${def.description}\nEffect: ${def.effect}` },
      h('span', { class: 'bsym' }, def.symbol),
      h(
        'div',
        { class: 'grow' },
        h('div', null, def.name, ' ', h('span', { class: lvl ? '' : 'muted' }, lvl ? `L${lvl}` : '—'), lvl ? statusChip(p, b) : null),
        lvl ? hpBar(p, b) : null,
        chk.ok ? h('div', null, costEl(cost, s.nations[me].res), h('span', { class: 'cost' }, ` ⏱${durationText(buildTicks(s, me, b, chk.level), ui.session.tps)}`)) : h('div', { class: 'cost' }, chk.reason ?? ''),
        h('div', { class: 'small muted' }, def.effect),
      ),
      h(
        'div',
        { class: 'col' },
        actionButton(ui, lvl ? `↑ L${chk.level}` : 'Build', chk.ok ? null : chk.reason ?? 'Unavailable', () => ui.send({ type: 'build', cell, building: b }, `${def.name} construction started`), 'small'),
        rq ? actionButton(ui, 'Repair', p.construction ? 'Construction slot busy' : null, () => ui.send({ type: 'repair', cell, building: b }, `Repairing ${def.name}`), 'small') : null,
      ),
    );
    if (rq) row.append(h('div', { class: 'small', style: 'width:100%' }, 'Repair: ', costEl(rq.cost, s.nations[me].res), h('span', { class: 'cost' }, ` ⏱${durationText(rq.ticks, ui.session.tps)}`)));
    list.append(row);
  }
  if (!list.childElementCount) list.append(h('div', { class: 'small muted' }, ui.session.visible[cell] ? 'No buildings.' : 'Unknown (no current intelligence).'));
  void c;
  return section('Buildings', list);
}

function statusChip(p: NonNullable<GameState['provinces'][number]>, b: BuildingType): HTMLElement {
  const st = bStatus(p, b);
  return h('span', { class: 'chip ' + st }, st === 'active' ? 'active' : st === 'damaged' ? 'damaged' : 'disabled');
}

function hpBar(p: NonNullable<GameState['provinces'][number]>, b: BuildingType): HTMLElement {
  const max = buildingMaxHp(b, bLevel(p, b));
  return h('div', { class: 'spread tiny' }, h('span', { class: 'muted' }, `HP ${Math.round(bHp(p, b))}/${max}`), h('span', { style: 'width:60%' }, progressBar(bCondition(p, b), '')));
}

function productionSection(ui: UICtx, cell: number): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const nat = s.nations[me];
  const p = s.provinces[cell]!;
  const facilities: BuildingType[] = ['barracks', 'tankFactory', 'ordnanceFactory', 'aircraftFactory', 'shipyard', 'secretLab'];
  const wrap = h('div');
  for (const f of facilities) {
    const lvl = bLevel(p, f);
    const queue = p.queue.filter((q) => q.facility === f);
    const units = UNIT_TYPES.filter((t) => UNITS[t].facility === f && (nat.tech[t] ?? 0) > 0);
    if (!lvl && !queue.length) continue;
    const box = h('div', { class: 'facility' }, h('div', { class: 'spread' }, h('b', null, `${BUILDINGS[f].name} L${lvl}`), bLevel(p, f) ? statusChip(p, f) : null));
    if (f === 'aircraftFactory') box.append(h('div', { class: 'tiny muted' }, `Airfield capacity ${aircraftAt(s, cell)}/${airfieldCapacity(s, cell)}`));
    queue.forEach((it, i) =>
      box.append(
        h(
          'div',
          { class: 'job' },
          h('div', { class: 'spread small' }, h('span', null, `${UNITS[it.unit].name} L${it.level}`), h('span', null, i === 0 ? durationText(it.remaining, ui.session.tps) : 'queued', ' ', h('button', { class: 'small danger', title: 'Cancel (50% of unspent value refunded)', onclick: () => ui.send({ type: 'cancelJob', job: it.id }) }, '✕'))),
          i === 0 ? progressBar(1 - it.remaining / it.total) : null,
        ),
      ),
    );
    for (const t of units) {
      const chk = canRecruit(s, me, cell, t);
      const def = UNITS[t];
      const lv = nat.tech[t] ?? 1;
      box.append(
        h(
          'div',
          { class: 'unit-row small', title: `${def.role}. Weak vs ${def.weakness.toLowerCase()}.\n${def.description}` },
          h(
            'div',
            { class: 'name' },
            h('div', null, `${def.name} `, h('span', { class: 'muted' }, `L${lv}`)),
            chk.ok ? h('div', null, costEl(unitCost(s, me, t), nat.res), h('span', { class: 'cost' }, ` ⏱${durationText(unitBuildTime(s, cell, t), ui.session.tps)}`)) : h('div', { class: 'cost' }, chk.reason ?? ''),
          ),
          actionButton(ui, '+1', chk.ok ? null : chk.reason ?? '', () => ui.send({ type: 'produce', cell, unit: t, count: 1 }), 'small'),
          actionButton(ui, '+5', chk.ok ? null : chk.reason ?? '', () => ui.send({ type: 'produce', cell, unit: t, count: 5 }), 'small'),
        ),
      );
    }
    wrap.append(box);
  }
  if (!wrap.childElementCount) wrap.append(h('div', { class: 'small muted' }, 'No production facilities here. Build barracks, a tank factory, an ordnance factory, an aircraft factory (with an airfield) or a shipyard.'));
  return section('Production', wrap);
}

export function armyList(ui: UICtx, armies: Army[], title: string): HTMLElement {
  const s = ui.session.state;
  const list = h('div');
  if (!armies.length) list.append(h('div', { class: 'small muted' }, 'None'));
  for (const a of armies) {
    list.append(
      h(
        'div',
        { class: 'spread small', style: 'margin:3px 0' },
        h('span', null, flag(s, a.owner), ' ', armyTitle(a), ` · ${a.units.length} units`),
        h('button', { class: 'small', onclick: () => ui.selectArmies([a.id]) }, 'Select'),
      ),
    );
  }
  return section(title, list);
}

// ---------------------------------------------------------------------------
// Army panel

export function armyTitle(a: Army): string {
  if (a.name) return a.name;
  const kind = a.domain === 'air' ? 'Air Wing' : a.domain === 'sea' ? 'Fleet' : 'Army';
  return `${kind} ${a.id}`;
}

export function armyStatus(s: GameState, a: Army, tps = 1): string {
  const cells = s.map.cells;
  const o = a.order;
  if (a.inCombat) return 'In combat';
  if (a.domain === 'air') {
    const where = a.carrier !== undefined ? 'carrier' : cells[a.base]?.name ?? '?';
    switch (a.air) {
      case 'grounded':
        return o.kind === 'intercept' ? `Intercept duty at ${where}` : `Grounded at ${where}`;
      case 'takingOff':
        return 'Taking off';
      case 'refueling':
        return `Refuelling at ${where}`;
      case 'returning':
        return `Returning to ${where}`;
      case 'emergency':
        return 'Emergency: no base available';
      default:
        if (o.kind === 'patrol') return a.air === 'mission' ? 'Patrolling' : 'Flying to patrol zone';
        if (o.kind === 'airStrike') return o.intercept ? 'Intercepting' : 'Attack mission';
        if (o.kind === 'rebase') return 'Rebasing';
        if (o.kind === 'airdrop') return 'Air-drop mission';
        return 'Airborne';
    }
  }
  if (o.kind === 'airdrop') return `Air-dropping on ${cells[o.cell].name}`;
  if (a.carriedBy !== undefined) return a.busy === 'unload' ? 'Unloading…' : a.busy === 'embark' ? 'Embarking…' : 'Aboard transports';
  if (a.delay > 0) {
    const what = a.busy === 'upgrade' ? 'Upgrading' : a.busy === 'embark' ? 'Embarking' : a.busy === 'land' ? 'Landing' : 'Reorganising';
    return `${what}… ${durationText(a.delay, tps)}`;
  }
  if (a.path.length) {
    const dest = cells[a.path[a.path.length - 1]];
    const eta = pathTime(s, a, a.path);
    return `${o.kind === 'attackArmy' ? 'Attacking toward' : 'Moving to'} ${dest.name} · ETA ${durationText(eta, tps)}${a.waypoints.length ? ` (+${a.waypoints.length} waypoint${a.waypoints.length > 1 ? 's' : ''})` : ''}`;
  }
  if (o.kind === 'attackArmy') return 'Bombarding target';
  if (o.kind === 'bombardCell') return `Bombarding ${cells[o.cell].name}`;
  if (a.embarked) return 'At sea (landing craft)';
  return 'Idle';
}

function statTable(a: Army): HTMLElement {
  const t = h('table', { class: 'stats' }, h('tr', null, h('th', null, ''), ...TARGET_CLASSES.map((c) => h('th', null, CLASS_SHORT[c]))));
  const seen = new Set<UnitType>();
  for (const u of a.units) {
    if (seen.has(u.type)) continue;
    seen.add(u.type);
    const d = UNITS[u.type];
    const m = levelMult(u.level);
    t.append(h('tr', null, h('td', { title: d.name }, d.short + ' atk'), ...TARGET_CLASSES.map((c) => h('td', { class: d.attack[c] ? '' : 'muted' }, d.attack[c] ? (d.attack[c] * m).toFixed(0) : '–'))));
    t.append(h('tr', { class: 'muted' }, h('td', null, d.short + ' def'), ...TARGET_CLASSES.map((c) => h('td', null, d.defense[c] ? (d.defense[c] * m).toFixed(0) : '–'))));
  }
  return t;
}

export function armyPanel(ui: UICtx, ids: number[]): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const armies = ids.map((id) => s.armies.find((a) => a.id === id)).filter((a): a is Army => !!a);
  if (!armies.length) return h('div', { class: 'muted' }, 'Formation destroyed or out of sight.');
  if (armies.length > 1) return multiPanel(ui, armies);
  const a = armies[0];
  // Level-3 bunkers / fortifications hide enemy composition unless a scout is near.
  if (a.owner !== me && (a.concealed !== undefined || compositionHidden(s, me, a))) {
    return h(
      'div',
      null,
      h('h3', { style: 'margin:0' }, 'Fortified position'),
      h('div', { class: 'row small', style: 'margin:4px 0' }, flag(s, a.owner), nationName(s, a.owner), relationTag(s, me, a.owner)),
      h('p', { class: 'small' }, `${a.concealed ?? a.units.length} units behind level-3 fortifications. Bring a scout (armoured car, motorised infantry, recon units or fighters) close to reveal the composition.`),
    );
  }
  const own = me >= 0 && a.owner === me;
  const hp = a.units.reduce((t, u) => t + u.hp, 0);
  const max = a.units.reduce((t, u) => t + unitMaxHp(u.type, u.level), 0);
  let speed = Infinity;
  for (const u of a.units) speed = Math.min(speed, UNITS[u.type].speed);
  const el = h(
    'div',
    null,
    h(
      'div',
      { class: 'spread' },
      h('h3', { style: 'margin:0' }, armyTitle(a)),
      h(
        'span',
        { class: 'row' },
        a.domain !== 'air' && s.map.cells[a.cell]?.land ? h('button', { class: 'small', title: 'Open the province this formation is in', onclick: () => ui.selectCell(a.cell) }, `📍 ${s.map.cells[a.cell].name}`) : null,
        own ? h('button', { class: 'small', 'aria-label': 'Rename', onclick: () => rename(ui, a) }, '✎') : null,
      ),
    ),
    h('div', { class: 'row small', style: 'margin:4px 0' }, flag(s, a.owner), nationName(s, a.owner), relationTag(s, me, a.owner)),
    h('div', { class: 'small' }, armyStatus(s, a, ui.session.tps)),
    h('div', { class: 'spread small', style: 'margin-top:4px' }, h('span', null, `HP ${fmt(hp)} / ${fmt(max)}`), h('span', { class: 'muted' }, `Strength ${armyPower(a).toFixed(0)}`)),
    progressBar(max ? hp / max : 0, ''),
    h(
      'div',
      { class: 'small muted', style: 'margin-top:4px' },
      `Speed ${speed === Infinity ? '–' : speed}${armyRange(a) ? ` · Range ${armyRange(a)}` : ''}${a.domain === 'air' ? ` · Radius ${Math.round(airRange(s, a))}` : ''}${a.domain === 'sea' && transportCapacity(a) ? ` · Cargo ${cargoUnits(s, a.id)}/${transportCapacity(a)}` : ''}${a.domain === 'sea' && carrierCapacity(a) ? ` · Air wing ${carrierLoad(s, a.id)}/${carrierCapacity(a)}` : ''} · Stance ${a.stance}`,
    ),
  );

  // Units
  const sec = h('div');
  const checks: HTMLInputElement[] = [];
  const groups = new Map<string, number[]>();
  a.units.forEach((u, i) => {
    const k = `${u.type}:${u.level}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  });
  for (const [k, idx] of groups) {
    const [type, lvl] = k.split(':');
    const def = UNITS[type as UnitType];
    const uhp = idx.reduce((t, i) => t + a.units[i].hp, 0);
    const umax = idx.reduce((t, i) => t + unitMaxHp(a.units[i].type, a.units[i].level), 0);
    const boxes: HTMLInputElement[] = [];
    if (own && a.units.length > 1) {
      for (const i of idx) {
        const cb = h('input', { type: 'checkbox', 'aria-label': `Select ${def.name}` }) as HTMLInputElement;
        cb.dataset.idx = String(i);
        boxes.push(cb);
        checks.push(cb);
      }
    }
    sec.append(
      h(
        'div',
        { class: 'unit-row small', title: `${def.role}. Weak vs ${def.weakness.toLowerCase()}.` },
        boxes.length ? h('span', { class: 'checks' }, ...boxes) : null,
        h('span', { class: 'name' }, `${idx.length}× ${def.name} `, h('span', { class: 'muted' }, `L${lvl} · ${def.cls}`)),
        h('span', { style: 'width:70px' }, progressBar(uhp / umax, '')),
      ),
    );
  }
  el.append(section(`Units (${a.units.length})`, sec));
  el.append(h('details', { class: 'section' }, h('summary', null, 'Damage by target class'), statTable(a)));

  if (!own) {
    if (me >= 0 && isAtWar(s, me, a.owner)) el.append(h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Select your forces, then use Attack (or right-click this formation) to engage.'));
    return el;
  }
  el.append(section('Orders', orderButtons(ui, [a], checks)));

  // Merge with co-located formations
  const mates = s.armies.filter(
    (o) =>
      o.id !== a.id &&
      o.owner === me &&
      o.domain === a.domain &&
      o.embarked === a.embarked &&
      o.carriedBy === a.carriedBy &&
      (a.domain === 'air' ? o.base === a.base && o.carrier === a.carrier && o.air === 'grounded' && a.air === 'grounded' : dist(o.x, o.y, a.x, a.y) <= 6),
  );
  if (mates.length) {
    el.append(
      section(
        'Nearby formations',
        h('div', { class: 'spread' }, h('span', { class: 'small muted' }, `${mates.length} can merge`), h('button', { class: 'small', onclick: () => ui.send({ type: 'merge', armies: [a.id, ...mates.map((m) => m.id)] }) }, 'Merge all')),
        ...mates.map((m) => h('div', { class: 'spread small', style: 'margin:2px 0' }, h('span', null, `${armyTitle(m)} · ${m.units.length} units`), h('button', { class: 'small', onclick: () => ui.send({ type: 'merge', armies: [a.id, m.id] }) }, 'Merge'))),
      ),
    );
  }
  return el;
}

/** Context actions for the selected own formations: only valid ones, disabled ones explain why. */
export function orderButtons(ui: UICtx, armies: Army[], checks: HTMLInputElement[] = []): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const nat = s.nations[me];
  const act = h('div', { class: 'orders' });
  const ids = armies.map((a) => a.id);
  const ground = armies.filter((a) => a.domain !== 'air');
  const air = armies.filter((a) => a.domain === 'air');
  const one = armies.length === 1 ? armies[0] : null;
  const carried = ground.filter((a) => a.carriedBy !== undefined);
  if (ground.length && carried.length < ground.length) {
    act.append(
      actionButton(ui, 'Move', null, () => ui.startTargeting('move', ground.map((a) => a.id), 'Choose a destination'), 'primary'),
      actionButton(ui, '+ Waypoint', ground.some((a) => a.path.length) ? null : 'Give a move order first', () => ui.startTargeting('waypoint', ground.map((a) => a.id), 'Add a waypoint after the current route')),
      actionButton(ui, 'Attack', null, () => ui.startTargeting('attack', ground.map((a) => a.id), 'Choose an enemy formation'), 'danger'),
    );
    const ranged = ground.filter((a) => armyRange(a) > 0);
    if (ranged.length) act.append(actionButton(ui, 'Bombard', null, () => ui.startTargeting('bombard', ranged.map((a) => a.id), 'Choose an enemy formation or province in range')));
  }
  if (armies.some((a) => a.path.length || a.order.kind === 'attackArmy' || a.order.kind === 'bombardCell' || (a.domain === 'air' && a.order.kind !== 'idle')))
    act.append(actionButton(ui, 'Stop', null, () => ui.send({ type: 'stop', armies: ids })));
  if (ground.length) {
    const hold = ground.every((a) => a.stance === 'hold');
    act.append(actionButton(ui, hold ? 'Stance: hold' : 'Stance: pursue', null, () => ui.send({ type: 'setStance', armies: ground.map((a) => a.id), stance: hold ? 'pursue' : 'hold' }, hold ? 'Ranged units will pursue targets' : 'Ranged units hold position')));
  }
  if (air.length) {
    const grounded = air.every((a) => a.air === 'grounded' || isAirborne(a));
    const why = grounded ? null : 'Aircraft are taking off or refuelling';
    act.append(
      actionButton(ui, 'Patrol', why, () => ui.startTargeting('patrol', air.map((a) => a.id), 'Choose a patrol zone inside the range ring'), 'primary'),
      actionButton(ui, 'Attack', why, () => ui.startTargeting('strike', air.map((a) => a.id), 'Choose an enemy formation or province'), 'danger'),
      actionButton(ui, 'Intercept', air.some((a) => a.units.some((u) => UNITS[u.type].attack.air > 0)) ? null : 'Only fighters intercept', () => Promise.all(air.map((a) => ui.send({ type: 'intercept', army: a.id }))).then(() => ui.toast('Interceptors on standby', 'good'))),
      actionButton(ui, 'Rebase', null, () => ui.startTargeting('rebase', air.map((a) => a.id), 'Choose a friendly airfield or carrier fleet')),
    );
    if (air.some((a) => isAirborne(a))) act.append(actionButton(ui, 'Return', null, () => Promise.all(air.map((a) => ui.send({ type: 'returnBase', army: a.id })))));
  }
  if (one && one.domain === 'land') {
    if (one.units.every((u) => UNITS[u.type].airborne))
      act.append(actionButton(ui, 'Air-drop', null, () => ui.startTargeting('airdrop', [one.id], 'Choose a drop zone within transport range')));
    if (one.carriedBy !== undefined) act.append(actionButton(ui, 'Disembark', null, () => ui.startTargeting('disembark', [one.id], 'Choose an adjacent coastal province'), 'primary'));
    else if (s.map.cells[one.cell].coastal) {
      const fleets = s.armies.filter((f) => f.owner === me && f.domain === 'sea' && transportCapacity(f) > 0 && s.map.cells[one.cell].neighbors.includes(f.cell));
      const fleet = fleets.find((f) => transportCapacity(f) - cargoUnits(s, f.id) >= one.units.length);
      act.append(actionButton(ui, 'Embark', fleet ? null : fleets.length ? 'Not enough free transport capacity' : 'No troop transports in adjacent waters', () => ui.send({ type: 'embark', army: one.id, fleet: fleet!.id }, 'Embarking')));
    }
  }
  if (one && one.domain === 'sea' && transportCapacity(one) > 0) {
    const cargo = s.armies.filter((x) => x.carriedBy === one.id);
    for (const c of cargo) act.append(actionButton(ui, `Unload ${armyTitle(c)}`, null, () => ui.startTargeting('disembark', [c.id], 'Choose an adjacent coastal province')));
  }
  if (one && one.units.length > 1) {
    act.append(
      actionButton(ui, 'Split ½', null, () => ui.send({ type: 'splitEven', army: one.id })),
      actionButton(ui, 'Split ticked', null, () => {
        const idx = checks.filter((c) => c.checked).map((c) => Number(c.dataset.idx));
        if (!idx.length) return ui.toast('Tick the units to split off first', 'warn');
        void ui.send({ type: 'split', army: one.id, units: idx });
      }),
    );
  }
  if (armies.length > 1) act.append(actionButton(ui, 'Merge', null, () => ui.send({ type: 'merge', armies: ids }, 'Formations merged')));
  // Upgrades
  if (one) {
    let cost: Partial<Resources> = {};
    let count = 0;
    for (const u of one.units) {
      const max = nat.tech[u.type] ?? 0;
      if (u.level >= max) continue;
      count++;
      for (let l = u.level + 1; l <= max; l++) cost = addRes(cost, upgradeCost(u.type, l));
    }
    if (count) {
      const loc = upgradeLocation(s, one);
      const why = one.inCombat ? 'Upgrades are not possible in combat' : loc === null ? 'Upgrade at a friendly city (land), airfield with an aircraft factory (air) or next to a shipyard (sea)' : null;
      act.append(h('div', { class: 'full' }, actionButton(ui, `Upgrade ${count} unit(s)`, why, () => ui.send({ type: 'upgrade', army: one.id }, 'Upgrade started')), ' ', costEl(cost, nat.res)));
    }
    act.append(
      actionButton(
        ui,
        'Disband',
        null,
        () => {
          if (confirm('Disband this formation? Its units are lost.')) void ui.send({ type: 'disband', army: one.id });
        },
        'danger small',
      ),
    );
  }
  return act;
}

function multiPanel(ui: UICtx, armies: Army[]): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const own = armies.filter((a) => me >= 0 && a.owner === me);
  const units = armies.reduce((t, a) => t + a.units.length, 0);
  const el = h('div', null, h('h3', null, `${armies.length} formations selected`), h('div', { class: 'small muted' }, `${units} units in total.`));
  const list = h('div');
  for (const a of armies) {
    list.append(
      h(
        'div',
        { class: 'spread small', style: 'margin:2px 0' },
        h('span', null, flag(s, a.owner), ' ', armyTitle(a), ` · ${a.units.length}`),
        h('button', { class: 'small', onclick: () => ui.selectArmies([a.id]) }, 'Only'),
      ),
    );
  }
  el.append(section('Formations', list));
  if (own.length) el.append(section('Orders', orderButtons(ui, own)));
  return el;
}

function rename(ui: UICtx, a: Army): void {
  const name = prompt('Formation name', a.name ?? '');
  if (name !== null) void ui.send({ type: 'rename', army: a.id, name });
}

export { basePos };
