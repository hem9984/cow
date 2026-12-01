import { BUILDINGS, BUILDING_TYPES, buildingCost, buildingTime } from '../../sim/data/buildings';
import { TERRAIN, RES_NAMES } from '../../sim/data/terrain';
import { UNITS, UNIT_TYPES, levelMult, unitMaxHp, upgradeCost } from '../../sim/data/units';
import { buildingCostFor, unitCost, canBuild, canRecruit, moraleTarget, provinceOutput, unitBuildTime } from '../../sim/economy';
import { GAME_HOUR } from '../../sim/constants';
import { pathTime } from '../../sim/path';
import type { Army, GameState, Resources, UnitType } from '../../sim/types';
import { RES_KEYS } from '../../sim/types';
import { armyPower, dist, isAllied, isAtWar, nationName } from '../../sim/util';
import { fmt, h } from '../dom';
import { costEl, durationText, progressBar, RES_ICON, swatch, type UICtx } from './common';

function relationTag(s: GameState, me: number, other: number): HTMLElement {
  if (other < 0) return h('span', { class: 'tag war' }, 'Insurgents');
  if (me < 0) return h('span', { class: 'tag' }, s.nations[other]?.alive ? 'Active' : 'Eliminated');
  if (other === me) return h('span', { class: 'tag ally' }, 'You');
  if (isAllied(s, me, other)) return h('span', { class: 'tag ally' }, 'Coalition');
  if (isAtWar(s, me, other)) return h('span', { class: 'tag war' }, 'War');
  return h('span', { class: 'tag peace' }, 'Peace');
}

// ---------------------------------------------------------------------------
// Province panel

export function provincePanel(ui: UICtx, cell: number): HTMLElement {
  const { session } = ui;
  const s = session.state;
  const me = session.me;
  const c = s.map.cells[cell];
  if (!c.land) {
    const own = s.armies.filter((a) => me >= 0 && a.owner === me && dist(a.x, a.y, c.x, c.y) < 20);
    return h(
      'div',
      null,
      h('h3', null, c.name),
      h('div', { class: 'muted' }, 'Open sea. Fleets and embarked troops travel here.'),
      armyList(ui, own, 'Your forces here'),
    );
  }
  const p = s.provinces[cell]!;
  const nat = p.owner >= 0 ? s.nations[p.owner] : null;
  const mine = me >= 0 && p.owner === me;
  const visible = !!session.visible[cell];
  const isCap = nat?.capital === cell;
  const el = h(
    'div',
    null,
    h(
      'div',
      { class: 'spread' },
      h('h3', { style: 'margin:0' }, c.name, isCap ? ' ★' : ''),
      h('span', { class: 'small muted' }, `${c.vp} VP`),
    ),
    h(
      'div',
      { class: 'row small', style: 'margin:4px 0' },
      nat ? swatch(nat.color) : swatch('#777'),
      h('span', null, nationName(s, p.owner)),
      relationTag(s, me, p.owner),
      h('span', { class: 'muted' }, `· ${TERRAIN[c.terrain].name}${c.isCity ? ' (city)' : ''}${c.coastal ? ' · coastal' : ''}`),
    ),
  );
  if (p.core !== p.owner && p.core >= 0) el.append(h('div', { class: 'small warn' }, `Occupied ${s.nations[p.core].adjective} territory (30% output)`));

  if (mine || (visible && p.morale >= 0)) {
    const target = mine ? moraleTarget(s, p) : null;
    el.append(
      h(
        'div',
        { class: 'section' },
        h('div', { class: 'spread small' }, h('span', null, 'Morale'), h('span', null, `${Math.round(p.morale)}%${target !== null ? ` → ${Math.round(target)}%` : ''}`)),
        progressBar(p.morale / 100, ''),
      ),
    );
  }
  if (mine) {
    const out = provinceOutput(s, p);
    el.append(
      h(
        'div',
        { class: 'small', style: 'margin-top:6px' },
        'Daily output: ',
        ...RES_KEYS.filter((k) => out[k] > 0.5).map((k) => h('span', { title: RES_NAMES[k] }, `${RES_ICON[k]}${fmt(out[k])} `)),
      ),
    );
  } else {
    el.append(h('div', { class: 'small muted', style: 'margin-top:6px' }, `Produces ${RES_NAMES[c.resource]}`));
  }

  // Buildings
  if (mine || visible) {
    const sec = h('div', { class: 'section' }, h('div', { class: 'spread' }, h('b', null, 'Buildings')));
    if (mine && p.construction) {
      const k = p.construction;
      sec.append(
        h(
          'div',
          { style: 'margin:4px 0' },
          h(
            'div',
            { class: 'spread small' },
            h('span', null, `Building ${BUILDINGS[k.building].name} L${k.level}`),
            h('span', null, durationText(k.remaining), ' ', h('button', { class: 'small danger', onclick: () => ui.send({ type: 'cancelBuild', cell }) }, '✕')),
          ),
          progressBar(1 - k.remaining / k.total),
        ),
      );
    }
    const grid = h('div', { class: 'build-grid' });
    const nat2 = s.nations[me];
    for (const b of BUILDING_TYPES) {
      const lvl = p.buildings[b] ?? 0;
      if (!mine) {
        if (lvl) grid.append(h('span', { class: 'small' }, `${BUILDINGS[b].name} L${lvl}`), h('span'));
        continue;
      }
      const chk = canBuild(s, me, cell, b);
      if (!lvl && !chk.ok && (chk.reason === 'Cities only' || chk.reason === 'Coastal provinces only')) continue;
      const cost = buildingCostFor(s, me, b, chk.level);
      grid.append(
        h(
          'div',
          { class: 'small', title: `${BUILDINGS[b].description}\n${BUILDINGS[b].effect}` },
          h('span', null, `${BUILDINGS[b].name} `),
          h('span', { class: lvl ? '' : 'muted' }, lvl ? `L${lvl}` : '—'),
          chk.ok ? h('div', null, costEl(cost, nat2.res), h('span', { class: 'cost' }, ` ⏱${durationText(buildingTime(b, chk.level) * GAME_HOUR)}`)) : h('div', { class: 'cost' }, chk.reason ?? ''),
        ),
        h(
          'button',
          {
            class: 'small',
            disabled: !chk.ok,
            title: chk.ok ? `Build level ${chk.level}` : chk.reason,
            onclick: () => ui.send({ type: 'build', cell, building: b }, `${BUILDINGS[b].name} construction started`),
          },
          lvl ? `↑ L${chk.level}` : 'Build',
        ),
      );
    }
    if (!mine && !grid.childElementCount) grid.append(h('span', { class: 'small muted' }, visible ? 'None' : 'Unknown (no intelligence)'), h('span'));
    sec.append(grid);
    el.append(sec);
  }

  // Production
  if (mine) {
    const nat2 = s.nations[me];
    const sec = h('div', { class: 'section' }, h('b', null, 'Production'));
    p.queue.forEach((it, i) => {
      sec.append(
        h(
          'div',
          { style: 'margin:3px 0' },
          h(
            'div',
            { class: 'spread small' },
            h('span', null, `${UNITS[it.unit].name} L${it.level}`),
            h('span', null, i === 0 ? durationText(it.remaining) : 'queued', ' ', h('button', { class: 'small danger', onclick: () => ui.send({ type: 'cancelRecruit', cell, index: i }) }, '✕')),
          ),
          i === 0 ? progressBar(1 - it.remaining / it.total) : null,
        ),
      );
    });
    const list = h('div', { style: 'margin-top:6px' });
    if (!c.isCity) {
      list.append(h('div', { class: 'small muted' }, 'Units are produced in cities (■ or ★ on the map). Select one of your cities to train troops.'));
    } else {
      for (const t of UNIT_TYPES) {
        const lvl = nat2.tech[t] ?? 0;
        if (!lvl) continue;
        const chk = canRecruit(s, me, cell, t);
        if (!chk.ok && chk.reason === 'Coastal city required') continue;
        const def = UNITS[t];
        list.append(
          h(
            'div',
            { class: 'unit-row small', title: def.description },
            h(
              'div',
              { class: 'name' },
              h('div', null, `${def.name} `, h('span', { class: 'muted' }, `L${lvl}`)),
              chk.ok ? h('div', null, costEl(unitCost(s, me, t), nat2.res), h('span', { class: 'cost' }, ` ⏱${durationText(unitBuildTime(s, cell, t))}`)) : h('div', { class: 'cost' }, chk.reason ?? ''),
            ),
            h('button', { class: 'small', disabled: !chk.ok, onclick: () => ui.send({ type: 'recruit', cell, unit: t, count: 1 }) }, '+1'),
            h('button', { class: 'small', disabled: !chk.ok, onclick: () => ui.send({ type: 'recruit', cell, unit: t, count: 5 }) }, '+5'),
          ),
        );
      }
      list.append(h('div', { class: 'small muted', style: 'margin-top:4px' }, 'New units join the army garrisoned in this city. Barracks, Tank Plants, Ordnance Works, Airfields and Naval Bases speed up production.'));
    }
    sec.append(list);
    el.append(sec);
  }

  // Armies here
  const here = s.armies.filter((a) => session.isArmyVisible(a) && dist(a.x, a.y, c.x, c.y) < 16 && a.domain !== 'air');
  const air = s.armies.filter((a) => session.isArmyVisible(a) && a.domain === 'air' && a.base === cell && a.order.kind === 'idle');
  if (here.length || air.length) el.append(armyList(ui, [...here, ...air], 'Forces here'));

  // Quick actions for foreign provinces
  if (!mine && me >= 0 && s.nations[me]?.alive && p.owner >= 0 && p.owner !== me) {
    el.append(
      h(
        'div',
        { class: 'section row' },
        h('button', { class: 'small', onclick: () => ui.openWindow('diplomacy', p.owner) }, `Diplomacy with ${s.nations[p.owner].name}`),
        h('button', { class: 'small', onclick: () => ui.openWindow('spies', cell) }, 'Send spy'),
      ),
    );
  }
  return el;
}

function armyList(ui: UICtx, armies: Army[], title: string): HTMLElement {
  const s = ui.session.state;
  const sec = h('div', { class: 'section' }, h('b', null, title));
  if (!armies.length) {
    sec.append(h('div', { class: 'small muted' }, 'None'));
    return sec;
  }
  for (const a of armies) {
    sec.append(
      h(
        'div',
        { class: 'spread small', style: 'margin:3px 0' },
        h('span', null, a.owner >= 0 ? swatch(s.nations[a.owner].color) : swatch('#555'), ' ', armyTitle(a), ` · ${a.units.length} units`),
        h('button', { class: 'small', onclick: () => ui.selectArmies([a.id]) }, 'Select'),
      ),
    );
  }
  return sec;
}

// ---------------------------------------------------------------------------
// Army panel

export function armyTitle(a: Army): string {
  if (a.name) return a.name;
  const kind = a.domain === 'air' ? 'Air Wing' : a.domain === 'sea' ? 'Fleet' : 'Army';
  return `${kind} ${a.id}`;
}

function armyStatus(s: GameState, a: Army): string {
  const cells = s.map.cells;
  const o = a.order;
  if (a.inCombat) return 'In combat';
  if (a.domain === 'air' || o.kind === 'airdrop' || o.kind === 'nuke') {
    switch (o.kind) {
      case 'idle':
        return `At base: ${cells[a.base].name}`;
      case 'patrol':
        return 'Patrolling';
      case 'airStrike':
        return 'Attack mission';
      case 'relocate':
        return `Relocating to ${cells[o.cell].name}`;
      case 'returnBase':
        return 'Returning to base';
      case 'airdrop':
        return `Air-dropping on ${cells[o.cell].name}`;
      case 'nuke':
        return `Missile inbound to ${cells[o.cell].name}`;
      default:
        return 'Airborne';
    }
  }
  if (a.delay > 0) return a.embarked ? 'Embarking…' : 'Reorganising…';
  if (a.path.length) {
    const dest = cells[a.path[a.path.length - 1]];
    const eta = pathTime(s, a, a.path);
    return `${o.kind === 'attackArmy' ? 'Attacking toward' : 'Moving to'} ${dest.name} (${durationText(eta)})`;
  }
  if (o.kind === 'attackArmy') return 'Bombarding target';
  if (a.embarked) return 'At sea (embarked)';
  return 'Idle';
}

export function armyPanel(ui: UICtx, ids: number[]): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const armies = ids.map((id) => s.armies.find((a) => a.id === id)).filter((a): a is Army => !!a);
  if (!armies.length) return h('div', { class: 'muted' }, 'Army destroyed.');
  if (armies.length > 1) return multiPanel(ui, armies);
  const a = armies[0];
  const own = me >= 0 && a.owner === me;
  const nat = a.owner >= 0 ? s.nations[a.owner] : null;
  const hp = a.units.reduce((t, u) => t + u.hp, 0);
  const max = a.units.reduce((t, u) => t + unitMaxHp(u.type, u.level), 0);
  const el = h(
    'div',
    null,
    h('div', { class: 'spread' }, h('h3', { style: 'margin:0' }, armyTitle(a)), own ? h('button', { class: 'small', onclick: () => rename(ui, a) }, '✎') : null),
    h('div', { class: 'row small', style: 'margin:4px 0' }, nat ? swatch(nat.color) : swatch('#555'), nationName(s, a.owner), relationTag(s, me, a.owner)),
    h('div', { class: 'small' }, armyStatus(s, a)),
    h('div', { class: 'spread small', style: 'margin-top:4px' }, h('span', null, `HP ${fmt(hp)} / ${fmt(max)}`), h('span', { class: 'muted' }, `Strength ${armyPower(a).toFixed(0)}`)),
    progressBar(max ? hp / max : 0, ''),
  );

  // Units
  const sec = h('div', { class: 'section' }, h('b', null, `Units (${a.units.length})`));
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
    const tip = `${def.name} L${lvl}\nHP ${def.hp * levelMult(+lvl)} · Speed ${def.speed}${def.range ? ' · Range ' + def.range : ''}\nAttack soft/armour/air/ship/sub: ${Object.values(def.atk).join('/')}\nDefence: ${Object.values(def.def).join('/')}`;
    if (own && a.units.length > 1) {
      for (const i of idx) {
        const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
        cb.dataset.idx = String(i);
        checks.push(cb);
      }
    }
    sec.append(
      h(
        'div',
        { class: 'unit-row small', title: tip },
        own && a.units.length > 1 ? h('span', { style: 'display:flex;gap:2px;flex-wrap:wrap;max-width:90px' }, ...checks.slice(-idx.length)) : null,
        h('span', { class: 'name' }, `${idx.length}× ${def.name} `, h('span', { class: 'muted' }, `L${lvl}`)),
        h('span', { style: 'width:70px' }, progressBar(uhp / umax, '')),
      ),
    );
  }
  el.append(sec);

  if (!own) {
    if (me >= 0 && isAtWar(s, me, a.owner)) {
      el.append(h('div', { class: 'section small muted' }, 'Select your units and right-click this army (or use "Attack") to engage it.'));
    }
    return el;
  }

  // Actions
  const act = h('div', { class: 'section row' });
  const isNuke = a.units.some((u) => u.type === 'nuclearMissile');
  if (a.domain === 'air') {
    if (isNuke) {
      act.append(h('button', { class: 'danger', onclick: () => ui.startTargeting('nuke', [a.id], 'Choose a province to strike with the nuclear missile') }, '☢ Launch strike'));
      act.append(h('button', { onclick: () => ui.startTargeting('relocate', [a.id], 'Choose a friendly city or airfield') }, 'Relocate'));
    } else {
      act.append(
        h('button', { onclick: () => ui.startTargeting('patrol', [a.id], 'Click a location to patrol (within range circle)') }, 'Patrol'),
        h('button', { onclick: () => ui.startTargeting('strike', [a.id], 'Click an enemy army or province to attack') }, 'Attack'),
        h('button', { onclick: () => ui.startTargeting('relocate', [a.id], 'Click a friendly city or airfield') }, 'Relocate'),
      );
      if (a.order.kind !== 'idle') act.append(h('button', { onclick: () => ui.send({ type: 'returnBase', army: a.id }) }, 'Return'));
    }
  } else {
    act.append(h('button', { class: 'primary', onclick: () => ui.startTargeting('move', [a.id], 'Click a destination or an enemy army') }, 'Move / Attack'));
    if (a.path.length || a.order.kind === 'attackArmy') act.append(h('button', { onclick: () => ui.send({ type: 'stop', armies: [a.id] }) }, 'Stop'));
    if (a.units.length && a.units.every((u) => u.type === 'paratrooper'))
      act.append(h('button', { onclick: () => ui.startTargeting('airdrop', [a.id], 'Choose a drop zone within range') }, 'Air-drop'));
  }
  if (a.units.length > 1) {
    act.append(
      h('button', { onclick: () => ui.send({ type: 'splitEven', army: a.id }) }, 'Split ½'),
      h(
        'button',
        {
          onclick: () => {
            const idx = checks.filter((c) => c.checked).map((c) => Number(c.dataset.idx));
            if (!idx.length) return ui.toast('Tick the units to split off first', 'warn');
            void ui.send({ type: 'split', army: a.id, units: idx });
          },
        },
        'Split ticked',
      ),
    );
  }
  // Upgrades
  const nat2 = s.nations[me];
  const upCost: Partial<Resources> = {};
  let upCount = 0;
  for (const u of a.units) {
    const max = nat2.tech[u.type] ?? 0;
    if (u.level < max) {
      upCount++;
      const c = upgradeCost(u.type);
      for (const k of RES_KEYS) if (c[k]) upCost[k] = (upCost[k] ?? 0) + c[k]! * (max - u.level);
    }
  }
  if (upCount) {
    act.append(
      h(
        'div',
        { style: 'width:100%' },
        h('button', { onclick: () => ui.send({ type: 'upgrade', army: a.id }, 'Units upgraded'), title: 'Upgrade in a province with the required production building' }, `Upgrade ${upCount} unit(s)`),
        ' ',
        costEl(upCost, nat2.res),
      ),
    );
  }
  act.append(
    h(
      'button',
      {
        class: 'danger small',
        onclick: () => {
          if (confirm('Disband this army? Units are lost.')) void ui.send({ type: 'disband', army: a.id });
        },
      },
      'Disband',
    ),
  );
  el.append(act);

  // Merge with co-located armies
  const mates = s.armies.filter(
    (o) =>
      o.id !== a.id &&
      o.owner === me &&
      o.domain === a.domain &&
      o.embarked === a.embarked &&
      (a.domain === 'air' ? o.base === a.base && o.order.kind === 'idle' && a.order.kind === 'idle' : dist(o.x, o.y, a.x, a.y) <= 6),
  );
  if (mates.length) {
    el.append(
      h(
        'div',
        { class: 'section' },
        h('div', { class: 'spread' }, h('b', null, 'Nearby forces'), h('button', { class: 'small', onclick: () => ui.send({ type: 'merge', armies: [a.id, ...mates.map((m) => m.id)] }) }, 'Merge all')),
        ...mates.map((m) =>
          h(
            'div',
            { class: 'spread small', style: 'margin:2px 0' },
            h('span', null, `${armyTitle(m)} · ${m.units.length} units`),
            h('button', { class: 'small', onclick: () => ui.send({ type: 'merge', armies: [a.id, m.id] }) }, 'Merge'),
          ),
        ),
      ),
    );
  }
  return el;
}

function multiPanel(ui: UICtx, armies: Army[]): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const own = armies.filter((a) => me >= 0 && a.owner === me);
  const units = armies.reduce((t, a) => t + a.units.length, 0);
  const el = h('div', null, h('h3', null, `${armies.length} armies selected`), h('div', { class: 'small muted' }, `${units} units in total. Right-click to move or attack together.`));
  const list = h('div', { class: 'section' });
  for (const a of armies) {
    list.append(
      h(
        'div',
        { class: 'spread small', style: 'margin:2px 0' },
        h('span', null, swatch(a.owner >= 0 ? s.nations[a.owner].color : '#555'), ' ', armyTitle(a), ` · ${a.units.length}`),
        h('button', { class: 'small', onclick: () => ui.selectArmies([a.id]) }, 'Only'),
      ),
    );
  }
  el.append(list);
  if (own.length) {
    const ground = own.filter((a) => a.domain !== 'air');
    el.append(
      h(
        'div',
        { class: 'section row' },
        ground.length ? h('button', { class: 'primary', onclick: () => ui.startTargeting('move', ground.map((a) => a.id), 'Click a destination or an enemy army') }, 'Move / Attack') : null,
        h('button', { onclick: () => ui.send({ type: 'stop', armies: own.map((a) => a.id) }) }, 'Stop'),
        h('button', { onclick: () => ui.send({ type: 'merge', armies: own.map((a) => a.id) }, 'Armies merged') }, 'Merge'),
      ),
    );
  }
  return el;
}

function rename(ui: UICtx, a: Army): void {
  const name = prompt('Army name', a.name ?? '');
  if (name !== null) void ui.send({ type: 'rename', army: a.id, name });
}
