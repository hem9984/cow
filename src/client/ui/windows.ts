import { UNITS } from '../../sim/data/units';
import { BUILDINGS } from '../../sim/data/buildings';
import { RESEARCH, RESEARCH_BY_ID, RESEARCH_CATEGORIES, RESEARCH_CATEGORY_NAMES, type ResearchCategory } from '../../sim/data/research';
import { DOCTRINES, DOCTRINE_IDS, doctrineOf } from '../../sim/data/doctrines';
import { buyPrice, incomeBreakdown, researchAvailable, researchDuration, sellPrice, TRADE_RES } from '../../sim/economy';
import { spyCost } from '../../sim/espionage';
import { MAX_SPIES, GAME_DAY, SPEED_NAMES } from '../../sim/constants';
import { coalitionCap, napInForce, proposalLabel, warAllowed } from '../../sim/diplomacy';
import { standings } from '../../sim/victory';
import type { GameEvent, ProposalKind, Resources } from '../../sim/types';
import { RES_KEYS } from '../../sim/types';
import { RES_NAMES } from '../../sim/data/terrain';
import { currentDay, isAllied, isAtWar, nationStars, provinceCount, researchSlots, totalStars } from '../../sim/util';
import { fmt, fmtSigned, h } from '../dom';
import { actionButton, costEl, durationText, flag, gameClock, progressBar, RES_ICON, relationTag, saveSettings, settings, type UICtx } from './common';
import { armyTitle } from './panels';

// ---------------------------------------------------------------------------
// Research (spec 11): DAG with available / locked / in-progress nodes.

export function researchWindow(ui: UICtx, arg?: { cat?: ResearchCategory }): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const nat = s.nations[me];
  const slots = researchSlots(s);
  const cat = arg?.cat ?? 'infantry';
  const el = h('div');
  const active = h('div', { class: 'card' }, h('div', { class: 'spread' }, h('b', null, `Research slots ${nat.research.length}/${slots}`), h('span', { class: 'small muted' }, 'More slots on days 6 and 14')));
  if (!nat.research.length) active.append(h('div', { class: 'small muted' }, 'No research in progress.'));
  for (const j of nat.research) {
    active.append(
      h(
        'div',
        { class: 'job' },
        h('div', { class: 'spread small' }, h('span', null, RESEARCH_BY_ID[j.node]?.name ?? j.node), h('span', null, durationText(j.remaining, ui.session.tps), ' ', h('button', { class: 'small danger', title: 'Cancel (50% of unspent value refunded)', onclick: () => ui.send({ type: 'cancelJob', job: j.id }) }, '✕'))),
        progressBar(1 - j.remaining / j.total),
      ),
    );
  }
  el.append(active);
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  for (const c of RESEARCH_CATEGORIES) tabs.append(h('button', { class: 'small' + (c === cat ? ' active' : ''), role: 'tab', onclick: () => ui.openWindow('research', { cat: c }) }, RESEARCH_CATEGORY_NAMES[c]));
  el.append(tabs);
  // Group nodes by their unit / bonus line.
  const lines = new Map<string, typeof RESEARCH>();
  for (const n of RESEARCH) {
    if (n.category !== cat) continue;
    const key = n.unlocks.unit ?? n.unlocks.bonus ?? n.id;
    lines.set(key, [...(lines.get(key) ?? []), n]);
  }
  const grid = h('div', { class: 'research-grid' });
  for (const [, nodes] of lines) {
    const first = nodes[0];
    const title = first.unlocks.unit ? UNITS[first.unlocks.unit].name : first.name.replace(/ I$/, '');
    const doneLvl = nodes.filter((n) => nat.done.includes(n.id)).length;
    const next = nodes.find((n) => !nat.done.includes(n.id));
    const job = next && nat.research.find((j) => j.node === next.id);
    const chk = next ? researchAvailable(s, me, next.id) : null;
    const lv = h('div', { class: 'lv' });
    for (const n of nodes) lv.append(h('span', { class: nat.done.includes(n.id) ? 'on' : job && job.node === n.id ? 'prog' : '', title: `${n.name}: day ${n.day}` }));
    const card = h(
      'div',
      { class: 'research-card' + (!doneLvl && chk && !chk.ok ? ' locked' : '') },
      h('div', { class: 'spread' }, h('b', null, title), h('span', { class: 'small muted' }, doneLvl ? `L${doneLvl}` : 'Locked')),
      lv,
      h('div', { class: 'tiny muted' }, next ? next.description : 'Fully researched'),
    );
    if (next && !job) {
      const reason = !chk!.ok ? chk!.reason! : nat.research.length >= slots ? 'All research slots are busy' : null;
      card.append(
        h('div', null, costEl(next.cost, nat.res), h('span', { class: 'cost' }, ` ⏱${durationText(researchDuration(s, me, next), ui.session.tps)}`)),
        next.prereqs.length ? h('div', { class: 'tiny muted' }, 'Needs: ' + next.prereqs.map((p) => (nat.done.includes(p) ? '✓ ' : '') + (RESEARCH_BY_ID[p]?.name ?? p)).join(', ')) : '',
        actionButton(ui, reason && !chk!.ok ? chk!.reason! : `Research ${['', 'I', 'II', 'III', 'IV', 'V'][next.level]}`, reason, () => ui.send({ type: 'research', node: next.id }, `Researching ${next.name}`), 'small'),
      );
    } else if (job) card.append(h('div', { class: 'small' }, 'In progress…'));
    grid.append(card);
  }
  el.append(grid, h('p', { class: 'tiny muted' }, 'Researching a level unlocks production of that level. Existing units keep their level until upgraded at a friendly facility.'));
  return el;
}

// ---------------------------------------------------------------------------
// Diplomacy

function treaties(ui: UICtx, o: number): string[] {
  const s = ui.session.state;
  const me = ui.session.me;
  const out: string[] = [];
  if (napInForce(s, me, o)) out.push(s.nap[me][o] === -1 ? 'Non-aggression' : 'NAP (notice given)');
  if (s.rightOfWay[me][o]) out.push('You grant passage');
  if (s.rightOfWay[o][me]) out.push('Passage granted to you');
  if (s.sharedVision[me][o]) out.push('You share intel');
  if (s.sharedVision[o][me]) out.push('Intel received');
  return out;
}

export function diplomacyWindow(ui: UICtx, focus?: number): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const el = h('div');
  const incoming = s.proposals.filter((p) => p.to === me);
  if (incoming.length) {
    const card = h('div', { class: 'card' }, h('h3', null, 'Incoming proposals'));
    for (const p of incoming) {
      let detail = '';
      if (p.kind === 'trade' && p.trade) {
        const give = RES_KEYS.filter((k) => p.trade!.give[k]).map((k) => `${fmt(p.trade!.give[k]!)} ${RES_NAMES[k]}`).join(', ');
        const get = RES_KEYS.filter((k) => p.trade!.get[k]).map((k) => `${fmt(p.trade!.get[k]!)} ${RES_NAMES[k]}`).join(', ');
        detail = ` — they give ${give || 'nothing'} for ${get || 'nothing'}`;
      }
      card.append(
        h(
          'div',
          { class: 'spread', style: 'margin:4px 0' },
          h('span', null, flag(s, p.from), ` ${s.nations[p.from].name} proposes ${proposalLabel(p.kind)}${detail} `, h('span', { class: 'tiny muted' }, `(expires ${gameClock(p.expiresAt)})`)),
          h('span', { class: 'row' }, h('button', { class: 'small primary', onclick: () => ui.send({ type: 'respond', proposal: p.id, accept: true }) }, 'Accept'), h('button', { class: 'small', onclick: () => ui.send({ type: 'respond', proposal: p.id, accept: false }) }, 'Decline')),
        ),
      );
    }
    el.append(card);
  }
  const filter = h('input', { placeholder: 'Filter nations…', class: 'filter' }) as HTMLInputElement;
  const list = h('div', { class: 'nation-rows' });
  const render = () => {
    list.replaceChildren();
    const q = filter.value.trim().toLowerCase();
    const others = s.nations.filter((o) => o.id !== me && (!q || o.name.toLowerCase().includes(q) || o.player.toLowerCase().includes(q)));
    others.sort((a, b) => (b.id === focus ? 1 : 0) - (a.id === focus ? 1 : 0) || Number(b.alive) - Number(a.alive) || Number(isAtWar(s, me, b.id)) - Number(isAtWar(s, me, a.id)) || a.name.localeCompare(b.name));
    for (const o of others.slice(0, 120)) list.append(nationRow(ui, o.id, focus === o.id));
  };
  filter.addEventListener('input', render);
  render();
  el.append(filter, list);
  return el;
}

function nationRow(ui: UICtx, o: number, open: boolean): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const n = s.nations[o];
  const war = isAtWar(s, me, o);
  const ally = isAllied(s, me, o);
  const row = h(
    'details',
    { class: 'nation-row' + (n.alive ? '' : ' dead'), open, 'data-key': `n${o}` },
    h(
      'summary',
      null,
      flag(s, o),
      h('span', { class: 'grow' }, ` ${n.name}`, n.player ? h('span', { class: 'tiny muted' }, ` (${n.player})`) : h('span', { class: 'tiny muted' }, n.passive ? ' (neutral AI)' : ' (AI)')),
      h('span', { class: 'small' }, `★${nationStars(s, o)}`),
      relationTag(s, me, o),
    ),
  );
  if (!n.alive) return row;
  const t = treaties(ui, o);
  row.append(h('div', { class: 'tiny muted' }, t.length ? t.join(' · ') : 'No agreements'));
  const acts = h('div', { class: 'orders' });
  const propose = (kind: ProposalKind, label: string) => actionButton(ui, label, s.proposals.some((p) => p.from === me && p.to === o && p.kind === kind) ? 'Proposal already pending' : null, () => ui.send({ type: 'propose', to: o, kind }, 'Proposal sent'), 'small');
  if (war) acts.append(actionButton(ui, 'Offer peace', null, () => ui.send({ type: 'offerPeace', target: o }, 'Peace offer sent'), 'small primary'));
  else {
    if (!ally) {
      const chk = warAllowed(s, me, o);
      acts.append(actionButton(ui, 'Declare war', chk.ok ? null : chk.reason!, () => ui.confirmWar(o, () => {}), 'small danger'));
    }
    acts.append(
      actionButton(ui, s.rightOfWay[me][o] ? 'Revoke passage' : 'Grant passage', null, () => ui.send({ type: 'grantAccess', target: o, kind: 'rightOfWay', grant: !s.rightOfWay[me][o] }), 'small'),
      actionButton(ui, s.sharedVision[me][o] ? 'Stop sharing intel' : 'Share intel', null, () => ui.send({ type: 'grantAccess', target: o, kind: 'sharedVision', grant: !s.sharedVision[me][o] }), 'small'),
      propose('rightOfWay', 'Ask for passage'),
      propose('sharedVision', 'Ask for intel'),
    );
    if (napInForce(s, me, o)) {
      if (s.nap[me][o] === -1) acts.append(actionButton(ui, 'Cancel pact', null, () => confirm('Give notice on the non-aggression pact? It lapses after 12 game hours.') && ui.send({ type: 'cancelNap', target: o }), 'small'));
    } else acts.append(propose('nap', 'Propose non-aggression'));
    acts.append(actionButton(ui, 'Trade', null, () => ui.openWindow('trade', o), 'small'));
    if (s.settings.coalitions && !ally) acts.append(actionButton(ui, 'Invite to coalition', null, () => ui.send({ type: 'invite', target: o }, 'Invitation sent'), 'small'));
  }
  if (!ui.session.local) acts.append(actionButton(ui, 'Message', null, () => ui.openWindow('news', { tab: 99, chatTo: o }), 'small'));
  if (!ui.session.local && n.player) acts.append(actionButton(ui, 'Report', null, () => reportPlayer(ui, o), 'small'));
  row.append(acts);
  return row;
}

function reportPlayer(ui: UICtx, o: number): void {
  const reason = prompt(`Report ${ui.session.state.nations[o].player || ui.session.state.nations[o].name} to the moderators. Describe the problem:`);
  if (reason) void ui.send({ type: 'report', against: o, reason }, 'Report sent to the moderators');
}

export function tradeWindow(ui: UICtx, target: number): HTMLElement {
  const s = ui.session.state;
  const o = s.nations[target];
  const resSel = () => h('select', null, ...RES_KEYS.map((k) => h('option', { value: k }, RES_NAMES[k]))) as HTMLSelectElement;
  const giveRes = resSel();
  const getRes = resSel();
  getRes.value = 'oil';
  const giveAmt = h('input', { type: 'number', min: 0, value: 500, inputmode: 'numeric' }) as HTMLInputElement;
  const getAmt = h('input', { type: 'number', min: 0, value: 300, inputmode: 'numeric' }) as HTMLInputElement;
  return h(
    'div',
    null,
    h('p', null, 'Propose an explicit resource exchange with ', flag(s, target), ` ${o.name}. Offers expire after one game day; the transfer is atomic on acceptance.`),
    h('div', { class: 'form-grid' }, h('span', null, 'You give'), h('div', { class: 'row' }, giveAmt, giveRes), h('span', null, 'You receive'), h('div', { class: 'row' }, getAmt, getRes)),
    h(
      'button',
      {
        class: 'primary',
        style: 'margin-top:10px',
        onclick: async () => {
          const give = { [giveRes.value]: Math.max(0, Number(giveAmt.value) || 0) } as Partial<Resources>;
          const get = { [getRes.value]: Math.max(0, Number(getAmt.value) || 0) } as Partial<Resources>;
          if (await ui.send({ type: 'trade', to: target, give, get }, 'Trade offer sent')) ui.openWindow('diplomacy', target);
        },
      },
      'Send offer',
    ),
  );
}

// ---------------------------------------------------------------------------
// Coalition (spec 12)

export function coalitionWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const nat = s.nations[me];
  const el = h('div');
  if (!s.settings.coalitions) {
    el.append(h('p', null, 'This is a free-for-all match: formal coalitions are disabled. You can still sign non-aggression pacts, grant passage and share intelligence.'));
    return el;
  }
  const cap = coalitionCap(s);
  const invites = s.coalitions.filter((c) => c.invites.includes(me));
  if (invites.length) {
    const card = h('div', { class: 'card' }, h('h3', null, 'Invitations'));
    for (const c of invites) {
      card.append(
        h(
          'div',
          { class: 'spread' },
          h('span', null, `${c.name} (${c.members.length}/${cap}) led by ${s.nations[c.leader].name}`),
          actionButton(ui, 'Join', nat.coalition ? 'Leave your coalition first' : c.members.length >= cap ? 'Coalition is full' : null, () => ui.send({ type: 'joinCoalition', coalition: c.id }, `Joined ${c.name}`), 'small primary'),
        ),
      );
    }
    el.append(card);
  }
  const co = s.coalitions.find((c) => c.id === nat.coalition);
  if (!co) {
    const name = h('input', { placeholder: 'Coalition name', maxlength: 32 }) as HTMLInputElement;
    el.append(
      h(
        'div',
        { class: 'card' },
        h('p', null, `You are not in a coalition. Coalitions of up to ${cap} nations share intelligence, passage and a separate coalition victory threshold.`),
        h('div', { class: 'row' }, name, h('button', { class: 'primary', onclick: () => ui.send({ type: 'createCoalition', name: name.value }, 'Coalition founded') }, 'Found coalition')),
      ),
    );
  } else {
    const leader = co.leader === me;
    const stars = co.members.reduce((t, m) => t + nationStars(s, m), 0);
    const target = s.settings.victory.coalitionThreshold;
    const card = h(
      'div',
      { class: 'card' },
      h('div', { class: 'spread' }, h('h3', { style: 'margin:0' }, co.name), h('span', null, `${co.members.length}/${cap} members · ★${stars}`)),
      target ? h('div', null, h('div', { class: 'tiny muted' }, `Coalition victory at ★${target}`), progressBar(stars / target)) : null,
    );
    for (const m of co.members) {
      card.append(
        h(
          'div',
          { class: 'spread small', style: 'margin:3px 0' },
          h('span', null, flag(s, m), ` ${s.nations[m].name}${m === co.leader ? ' (leader)' : ''}${m === me ? ' — you' : ''}`, h('span', { class: 'tiny muted' }, ` ★${nationStars(s, m)}`)),
          leader && m !== me
            ? h(
                'span',
                { class: 'row' },
                h('button', { class: 'small', onclick: () => confirm(`Make ${s.nations[m].name} the coalition leader?`) && ui.send({ type: 'transferLeadership', target: m }) }, 'Make leader'),
                h('button', { class: 'small danger', onclick: () => confirm(`Remove ${s.nations[m].name}?`) && ui.send({ type: 'kick', target: m }) }, 'Remove'),
              )
            : null,
        ),
      );
    }
    if (co.invites.length) card.append(h('div', { class: 'tiny muted' }, 'Invited: ' + co.invites.map((i) => s.nations[i].name).join(', ')));
    const acts = h('div', { class: 'orders' });
    if (leader) {
      const sel = h('select', null, ...s.nations.filter((n) => n.alive && !n.coalition && n.id !== me && !isAtWar(s, me, n.id)).map((n) => h('option', { value: n.id }, n.name))) as HTMLSelectElement;
      acts.append(sel, actionButton(ui, 'Invite', co.members.length >= cap ? 'Coalition is full' : sel.options.length ? null : 'No eligible nations', () => ui.send({ type: 'invite', target: Number(sel.value) }, 'Invitation sent'), 'small'));
      acts.append(actionButton(ui, 'Dissolve', null, () => confirm('Dissolve the coalition?') && ui.send({ type: 'dissolveCoalition' }), 'small danger'));
    }
    acts.append(actionButton(ui, 'Leave', null, () => confirm('Leave the coalition?') && ui.send({ type: 'leaveCoalition' }), 'small danger'));
    card.append(acts);
    el.append(card);
    if (!ui.session.local) el.append(chatBox(ui, { coalition: true }));
  }
  // Coalition rankings
  const t = h('table', null, h('tr', null, h('th', null, 'Coalition'), h('th', null, 'Members'), h('th', null, 'Stars')));
  for (const g of standings(s).filter((x) => x.coalition)) t.append(h('tr', null, h('td', null, g.name), h('td', null, String(g.nations.length)), h('td', null, String(g.stars))));
  el.append(h('h3', null, 'Coalition rankings'), t);
  return el;
}

// ---------------------------------------------------------------------------
// Intelligence: spies (optional), fog of war legend and last known enemy forces.

const MISSIONS: { id: 'intel' | 'sabotage' | 'demoralize' | 'counter'; label: string; desc: string }[] = [
  { id: 'intel', label: 'Intelligence', desc: 'Reveals the area around the target province.' },
  { id: 'sabotage', label: 'Sabotage', desc: 'Damages buildings and delays construction.' },
  { id: 'demoralize', label: 'Propaganda', desc: 'Lowers morale in the target and nearby provinces.' },
  { id: 'counter', label: 'Counter-intelligence', desc: 'Hunts enemy spies around one of your provinces.' },
];

export interface LastKnown {
  id: number;
  owner: number;
  x: number;
  y: number;
  units: number;
  domain: string;
  tick: number;
  cell: number;
}

export function intelWindow(ui: UICtx, presetCell: number | undefined, lastKnown: LastKnown[]): HTMLElement {
  const s = ui.session.state;
  const nat = s.nations[ui.session.me];
  const el = h('div');
  el.append(
    h(
      'div',
      { class: 'card' },
      h('b', null, 'Fog of war'),
      h('div', { class: 'legend-row' }, h('span', { class: 'fog-sw visible' }), 'Currently visible'),
      h('div', { class: 'legend-row' }, h('span', { class: 'fog-sw explored' }), 'Explored, not currently observed (information may be stale)'),
      h('div', { class: 'legend-row' }, h('span', { class: 'fog-sw unknown' }), 'Unknown'),
      h('div', { class: 'tiny muted' }, 'Coalition partners and nations sharing intelligence with you extend your view. Submarines are only visible to sonar (destroyers, patrol boats, naval bombers) and radar.'),
    ),
  );
  if (lastKnown.length) {
    const t = h('table', null, h('tr', null, h('th', null, 'Last seen'), h('th', null, 'Force'), h('th', null, 'Where'), h('th', null, '')));
    for (const l of [...lastKnown].sort((a, b) => b.tick - a.tick).slice(0, 40)) {
      t.append(
        h(
          'tr',
          null,
          h('td', null, gameClock(l.tick)),
          h('td', null, flag(s, l.owner), ` ${l.units} ${l.domain === 'air' ? 'aircraft' : l.domain === 'sea' ? 'ships' : 'units'}`),
          h('td', null, s.map.cells[l.cell]?.name ?? '?'),
          h('td', null, h('button', { class: 'small', onclick: () => (ui.centerOn(l.x, l.y), ui.closeWindow()) }, 'Show')),
        ),
      );
    }
    el.append(h('h3', null, 'Last known enemy positions'), t, h('p', { class: 'tiny muted' }, 'Markers show where forces were last observed; they are not guaranteed to be current.'));
  }
  if (!s.settings.features.espionage) return el;
  el.append(
    h('h3', null, 'Espionage'),
    h('div', { class: 'spread' }, h('span', null, `Spies: ${nat.spies.length}/${MAX_SPIES}`), actionButton(ui, `Recruit spy ($${spyCost(nat.spies.length)})`, nat.spies.length >= MAX_SPIES ? 'Maximum spies reached' : null, () => ui.send({ type: 'hireSpy' }, 'Spy recruited'), 'primary small')),
    h('ul', { class: 'small muted' }, ...MISSIONS.map((m) => h('li', null, h('b', null, m.label), ': ', m.desc))),
  );
  for (const sp of nat.spies) {
    const sel = h('select', null, ...MISSIONS.map((m) => h('option', { value: m.id }, m.label))) as HTMLSelectElement;
    sel.value = sp.mission;
    const loc = sp.cell >= 0 ? s.map.cells[sp.cell].name + (sp.arriveAt > s.tick ? ` (arriving in ${durationText(sp.arriveAt - s.tick, ui.session.tps)})` : '') : 'At home';
    el.append(
      h(
        'div',
        { class: 'card small' },
        h('div', { class: 'spread' }, h('b', null, `Agent ${sp.id}`), h('span', null, loc)),
        h(
          'div',
          { class: 'orders' },
          sel,
          presetCell !== undefined ? h('button', { class: 'small', onclick: () => ui.send({ type: 'spyAssign', spy: sp.id, cell: presetCell, mission: sel.value as 'intel' }, 'Spy dispatched') }, `Send to ${s.map.cells[presetCell].name}`) : null,
          h('button', { class: 'small', onclick: () => ui.startTargeting('spy', [], 'Choose the province to send the spy to', { spy: sp.id, mission: sel.value }) }, 'Pick province'),
          sp.cell >= 0 ? h('button', { class: 'small', onclick: () => ui.send({ type: 'spyRecall', spy: sp.id }) }, 'Recall') : null,
        ),
      ),
    );
  }
  return el;
}

// ---------------------------------------------------------------------------
// Construction & production overviews (left rail)

export function constructionWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const mine = s.provinces.filter((p) => p && p.owner === me) as NonNullable<(typeof s.provinces)[number]>[];
  const busy = mine.filter((p) => p.construction);
  const el = h('div', null, h('p', { class: 'small muted' }, 'One construction slot per province. Select a province on the map to choose a building, see its cost, duration, prerequisites and effect.'));
  const t = h('div');
  for (const p of busy) {
    const k = p.construction!;
    t.append(
      h(
        'div',
        { class: 'job' },
        h(
          'div',
          { class: 'spread small' },
          h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), ui.selectCell(p.id), ui.centerOn(s.map.cells[p.id].x, s.map.cells[p.id].y), ui.closeWindow()) }, s.map.cells[p.id].name),
          h('span', null, `${k.kind === 'repair' ? 'Repair' : ''} ${BUILDINGS[k.building].name}${k.kind === 'build' ? ' L' + k.level : ''} · ${durationText(k.remaining, ui.session.tps)} `, h('button', { class: 'small danger', onclick: () => ui.send({ type: 'cancelJob', job: k.id }) }, '✕')),
        ),
        progressBar(1 - k.remaining / k.total),
      ),
    );
  }
  if (!busy.length) t.append(h('div', { class: 'muted small' }, 'No construction in progress.'));
  el.append(h('h3', null, `In progress (${busy.length})`), t);
  const damaged = mine.filter((p) => Object.keys(p.bhp).length);
  if (damaged.length) {
    el.append(h('h3', null, 'Damaged buildings'));
    for (const p of damaged) el.append(h('div', { class: 'small' }, h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), ui.selectCell(p.id), ui.closeWindow()) }, s.map.cells[p.id].name), ': ', Object.keys(p.bhp).map((b) => BUILDINGS[b as keyof typeof BUILDINGS].name).join(', ')));
  }
  return el;
}

export function productionWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const el = h('div', null, h('p', { class: 'small muted' }, 'Each facility has its own production slot. Select a province with facilities to queue units.'));
  const cities = s.provinces.filter((p) => p && p.owner === me && (p.buildings.barracks || p.buildings.tankFactory || p.buildings.ordnanceFactory || p.buildings.aircraftFactory || p.buildings.shipyard)) as NonNullable<(typeof s.provinces)[number]>[];
  for (const p of cities) {
    const c = s.map.cells[p.id];
    const fac = (['barracks', 'tankFactory', 'ordnanceFactory', 'aircraftFactory', 'shipyard'] as const).filter((b) => p.buildings[b]).map((b) => `${BUILDINGS[b].symbol}${p.buildings[b]}`).join(' ');
    const card = h('div', { class: 'card small' }, h('div', { class: 'spread' }, h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), ui.selectCell(p.id), ui.centerOn(c.x, c.y), ui.closeWindow()) }, h('b', null, c.name)), h('span', { class: 'muted' }, fac)));
    const first = new Set<string>();
    for (const q of p.queue) {
      const head = !first.has(q.facility);
      first.add(q.facility);
      card.append(h('div', { class: 'spread' }, h('span', null, `${UNITS[q.unit].name} L${q.level}`), h('span', null, head ? durationText(q.remaining, ui.session.tps) : 'queued', ' ', h('button', { class: 'small danger', onclick: () => ui.send({ type: 'cancelJob', job: q.id }) }, '✕'))));
      if (head) card.append(progressBar(1 - q.remaining / q.total));
    }
    if (!p.queue.length) card.append(h('div', { class: 'muted' }, 'Idle'));
    el.append(card);
  }
  return el;
}

// ---------------------------------------------------------------------------

export function marketWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const nat = s.nations[ui.session.me];
  if (!s.settings.features.market) return h('p', null, 'The market is disabled in this match.');
  const el = h('div', null, h('p', { class: 'small muted' }, `Money: $${fmt(nat.res.money)}. Prices react to supply and demand and drift back toward normal over time.`));
  for (const r of TRADE_RES) {
    const amt = h('input', { type: 'number', min: 1, value: 100, step: 100, inputmode: 'numeric' }) as HTMLInputElement;
    el.append(
      h(
        'div',
        { class: 'card market-row' },
        h('div', { class: 'spread' }, h('b', null, `${RES_ICON[r]} ${RES_NAMES[r]}`), h('span', { class: 'small' }, `stock ${fmt(nat.res[r])}`)),
        h('div', { class: 'small muted' }, `buy $${buyPrice(s, r).toFixed(2)} · sell $${sellPrice(s, r).toFixed(2)}`),
        h(
          'div',
          { class: 'row' },
          amt,
          h('button', { class: 'small', onclick: () => ui.send({ type: 'marketBuy', res: r, amount: Number(amt.value) }, `Bought ${amt.value} ${RES_NAMES[r]}`) }, 'Buy'),
          h('button', { class: 'small', onclick: () => ui.send({ type: 'marketSell', res: r, amount: Number(amt.value) }, `Sold ${amt.value} ${RES_NAMES[r]}`) }, 'Sell'),
        ),
      ),
    );
  }
  return el;
}

// ---------------------------------------------------------------------------

const NEWS_TABS: [string, GameEvent['kind'][] | null][] = [
  ['All', null],
  ['Military', ['battle', 'capture', 'attacked', 'capital', 'eliminated', 'revolt', 'destroyed', 'aa']],
  ['Diplomacy', ['war', 'peace', 'diplomacy', 'coalition', 'victory', 'eliminated', 'spy']],
  ['Economy', ['built', 'construction', 'research']],
];

function chatBox(ui: UICtx, opts: { coalition?: boolean; chatTo?: number }): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const myCo = s.nations[me]?.coalition ?? 0;
  const log = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite' });
  for (const m of s.chat) {
    if (opts.coalition ? m.coalition !== myCo || !myCo : !!m.coalition) continue;
    const from = s.nations[m.from];
    log.append(h('div', { class: 'small' }, h('span', { class: 'muted' }, gameClock(m.tick) + ' '), flag(s, m.from), h('b', null, ` ${from.player || from.name}`), m.to >= 0 ? h('span', { class: 'muted' }, ` → ${s.nations[m.to].name}`) : null, `: ${m.text}`));
  }
  const to = h('select', { 'aria-label': 'Recipient' }, h('option', { value: -1 }, 'Everyone'), ...s.nations.filter((n) => n.id !== me && n.alive).map((n) => h('option', { value: n.id }, n.name))) as HTMLSelectElement;
  if (opts.chatTo !== undefined) to.value = String(opts.chatTo);
  const input = h('input', { maxlength: 300, placeholder: opts.coalition ? 'Message your coalition' : 'Message', style: 'flex:1;min-width:120px' }) as HTMLInputElement;
  const sendMsg = async () => {
    if (!input.value.trim()) return;
    const ok = await ui.send(opts.coalition ? { type: 'chat', to: -1, coalition: true, text: input.value } : { type: 'chat', to: Number(to.value), text: input.value });
    if (ok) input.value = '';
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && sendMsg());
  requestAnimationFrame(() => (log.scrollTop = log.scrollHeight));
  return h('div', { class: 'card' }, h('b', null, opts.coalition ? 'Coalition chat' : 'Messages'), log, h('div', { class: 'row' }, opts.coalition ? null : to, input, h('button', { class: 'primary', onclick: sendMsg }, 'Send')));
}

export function newsWindow(ui: UICtx, arg: { tab?: number; chatTo?: number } = {}): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const el = h('div');
  const tabIdx = arg.tab ?? 0;
  const tabs = h('div', { class: 'tabs' });
  NEWS_TABS.forEach(([name], i) => tabs.append(h('button', { class: 'small' + (i === tabIdx ? ' active' : ''), onclick: () => ui.openWindow('news', { ...arg, tab: i }) }, name)));
  if (!ui.session.local) tabs.append(h('button', { class: 'small' + (tabIdx === 99 ? ' active' : ''), onclick: () => ui.openWindow('news', { ...arg, tab: 99 }) }, 'Chat'));
  el.append(tabs);
  if (tabIdx === 99) {
    el.append(chatBox(ui, { chatTo: arg.chatTo }));
    return el;
  }
  const filter = NEWS_TABS[tabIdx]?.[1];
  const events = s.events.filter((e) => (!e.to.length || e.to.includes(me)) && (!filter || filter.includes(e.kind))).slice(-150).reverse();
  if (!events.length) el.append(h('div', { class: 'muted' }, 'No news yet.'));
  for (const e of events) {
    el.append(
      h(
        'div',
        { class: 'news-item', style: e.cell !== undefined ? 'cursor:pointer' : '', onclick: () => e.cell !== undefined && (ui.centerOn(s.map.cells[e.cell].x, s.map.cells[e.cell].y), ui.closeWindow()) },
        h('span', { class: 't' }, gameClock(e.tick)),
        e.text,
      ),
    );
  }
  return el;
}

// ---------------------------------------------------------------------------

export function victoryText(ui: UICtx): string {
  const s = ui.session.state;
  const v = s.settings.victory;
  const parts: string[] = [];
  if (v.starThreshold) parts.push(`hold ★${v.starThreshold}`);
  if (v.coalitionThreshold && s.settings.coalitions) parts.push(`coalition holds ★${v.coalitionThreshold}`);
  if (v.totalConquest) parts.push('own every province');
  if (v.timeLimitDays) parts.push(`most stars after day ${v.timeLimitDays}`);
  return `Victory: ${parts.join(' · ')}. Each major city (capitals included) is worth 10 stars.`;
}

export function rankingWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const st = standings(s, s.settings.coalitions);
  const target = s.settings.victory.starThreshold || totalStars(s);
  const el = h('div', null, h('p', null, victoryText(ui), ` Total on map: ★${totalStars(s)}. ${gameClock(s.tick)}.`));
  const t1 = h('table', null, h('tr', null, h('th', null, '#'), h('th', null, 'Nation / coalition'), h('th', null, 'Stars'), h('th', null, 'Progress')));
  st.slice(0, 50).forEach((g, i) =>
    t1.append(h('tr', null, h('td', null, String(i + 1)), h('td', null, ...g.nations.slice(0, 10).map((n) => flag(s, n)), ' ', g.name), h('td', null, String(g.stars)), h('td', { style: 'width:35%' }, progressBar(g.stars / ((g.coalition && s.settings.victory.coalitionThreshold) || target))))),
  );
  el.append(t1, h('h3', { style: 'margin-top:14px' }, 'Nations'));
  const t2 = h('table', null, h('tr', null, h('th', null, 'Nation'), h('th', null, 'Prov.'), h('th', null, 'Stars'), h('th', null, 'Built'), h('th', null, 'Kills'), h('th', null, 'Losses')));
  for (const n of [...s.nations].sort((a, b) => nationStars(s, b.id) - nationStars(s, a.id) || provinceCount(s, b.id) - provinceCount(s, a.id)).slice(0, 100)) {
    t2.append(
      h(
        'tr',
        { style: n.alive ? '' : 'opacity:0.5' },
        h('td', null, flag(s, n.id), ` ${n.name}${n.id === ui.session.me ? ' (you)' : ''}`, n.player ? h('span', { class: 'tiny muted' }, ` ${n.player}`) : null),
        h('td', null, String(provinceCount(s, n.id))),
        h('td', null, String(nationStars(s, n.id))),
        h('td', null, String(n.stats.unitsBuilt)),
        h('td', null, String(n.stats.unitsKilled)),
        h('td', null, String(n.stats.unitsLost)),
      ),
    );
  }
  el.append(t2);
  return el;
}

export function economyWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const nat = s.nations[me];
  const b = incomeBreakdown(s, me);
  const t = h('table', null, h('tr', null, h('th', null, 'Resource'), h('th', null, 'Stock'), h('th', null, 'Income'), h('th', null, 'Upkeep'), h('th', null, 'Net/day')));
  for (const k of RES_KEYS) {
    const net = b.net[k];
    t.append(h('tr', null, h('td', null, `${RES_ICON[k]} ${RES_NAMES[k]}`), h('td', null, fmt(nat.res[k])), h('td', null, fmt(b.income[k])), h('td', null, fmt(b.upkeep[k])), h('td', { class: net < 0 ? 'bad' : 'good' }, fmtSigned(net))));
  }
  const notes: HTMLElement[] = [];
  if (nat.shortage.length) notes.push(h('p', { class: 'bad' }, `Shortage of ${nat.shortage.map((k) => RES_NAMES[k]).join(', ')}: unpaid upkeep is paused and units that need it fight with reduced readiness (−25%). Trade, cut forces or build supply units.`));
  // Expenditure by unit category
  const byCat = new Map<string, number>();
  for (const a of s.armies) if (a.owner === me) for (const u of a.units) byCat.set(UNITS[u.type].category, (byCat.get(UNITS[u.type].category) ?? 0) + (UNITS[u.type].upkeep.money ?? 0));
  const top = [...b.byProvince].sort((x, y) => y.out.money - x.out.money).slice(0, 8);
  const el = h('div', null, ...notes, t);
  if (s.settings.features.doctrines) {
    const doc = doctrineOf(nat);
    const docEl = h('div', { class: 'card' }, h('b', null, 'Doctrine: '), doc ? `${doc.name} — ${doc.summary}` : 'None');
    if (s.tick < GAME_DAY) {
      const sel = h('select', null, ...DOCTRINE_IDS.map((d) => h('option', { value: d }, DOCTRINES[d].name))) as HTMLSelectElement;
      if (nat.doctrine) sel.value = nat.doctrine;
      docEl.append(h('div', { class: 'row', style: 'margin-top:6px' }, sel, h('button', { class: 'small', onclick: () => ui.send({ type: 'setDoctrine', doctrine: sel.value }, 'Doctrine changed') }, 'Change (day 1 only)')));
    }
    el.append(docEl);
  }
  el.append(
    h('h3', null, 'Top provinces by money'),
    ...top.map((p) => h('div', { class: 'spread small' }, h('span', null, s.map.cells[p.id].name), h('span', null, ...RES_KEYS.filter((k) => p.out[k] > 0.5).map((k) => `${RES_ICON[k]}${fmt(p.out[k])} `)))),
    h('h3', null, 'Money upkeep by arm'),
    ...[...byCat].map(([c, v]) => h('div', { class: 'spread small' }, h('span', null, c), h('span', null, `$${fmt(v)}/day`))),
    h('p', { class: 'small muted' }, `Day ${currentDay(s)}. Income = base yield × morale × industry × occupation (occupied land yields 30%) − upkeep. Balances never go negative.`),
  );
  return el;
}

export function settingsWindow(ui: UICtx): HTMLElement {
  const box = (label: string, key: 'reduceMotion' | 'sound' | 'names' | 'minimap' | 'legend', desc: string) => {
    const cb = h('input', { type: 'checkbox', checked: settings[key] }) as HTMLInputElement;
    cb.addEventListener('change', () => {
      settings[key] = cb.checked;
      saveSettings();
      ui.refresh();
    });
    return h('label', { class: 'setting' }, cb, h('span', null, h('b', null, label), h('div', { class: 'tiny muted' }, desc)));
  };
  const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: settings.volume, 'aria-label': 'Volume' }) as HTMLInputElement;
  vol.addEventListener('input', () => {
    settings.volume = Number(vol.value);
    saveSettings();
  });
  const s = ui.session.state;
  return h(
    'div',
    null,
    box('Reduce motion', 'reduceMotion', 'Replace animated combat effects with brief static markers.'),
    box('Sound effects', 'sound', 'Gunfire, flak and explosions near the camera.'),
    h('label', { class: 'setting' }, h('span', null, h('b', null, 'Volume')), vol),
    box('Province names', 'names', 'Show labels at close zoom.'),
    box('Minimap', 'minimap', 'Show the minimap in the map corner.'),
    box('Legend', 'legend', 'Show the map legend in the map corner.'),
    h('p', { class: 'tiny muted' }, `Match speed: ${SPEED_NAMES[s.settings.speed]}. Scenario: ${s.settings.scenario}.`),
  );
}

export function helpWindow(): HTMLElement {
  const li = (t: string) => h('li', null, t);
  return h(
    'div',
    null,
    h('h3', null, 'Goal'),
    h('p', null, 'Capture major cities: each one (capitals included) is worth 10 victory stars. Reach the star threshold alone or with your coalition, conquer every province, or hold the most stars when the time limit ends. Match speed presets range from Blitz (under an hour) to Marathon (several days).'),
    h('h3', null, 'Controls'),
    h(
      'ul',
      null,
      li('Desktop: click a province or formation to select it; right-click a destination to move (route and ETA preview on hover); Shift+right-click adds a waypoint; Shift+drag box-selects.'),
      li('Touch: tap to select, then tap Move (or Attack, Patrol…) in the bottom bar, tap the destination, check the route and ETA, and tap Confirm. Pinch to zoom, drag to pan.'),
      li('The left rail (bottom tabs on phones) opens Construction, Production, Research, Diplomacy, Coalition, Intelligence and Rankings.'),
      li('Map corner: zoom buttons, map layers (political, terrain, resources, diplomacy, infrastructure, intelligence, air, naval), minimap and legend.'),
      li('Keyboard: WASD/arrows pan, Esc cancels, Space pauses (single-player), 1–5 change speed.'),
    ),
    h('h3', null, 'Economy'),
    h(
      'ul',
      null,
      li('Six resources: money, food, manpower, steel, oil and industrial goods. Income = base yield × morale × industry × occupation − upkeep.'),
      li('Units are built in facilities: barracks (infantry), tank factories (armour), ordnance factories (artillery and support), aircraft factories (aircraft, need an airfield) and shipyards (ships). Each facility has its own production slot; advanced units need higher facility levels and research.'),
      li('One construction slot per province. Cancelling refunds 50% of the unspent value. Damaged buildings work at reduced effect; disabled ones (below 25% HP) do nothing until repaired.'),
      li('A shortage pauses unpaid upkeep and lowers the readiness of units that need that resource.'),
    ),
    h('h3', null, 'Warfare'),
    h(
      'ul',
      null,
      li('Units belong to target classes: soft, light armour, heavy armour, air, surface and submarine. Each has damage values against every class (see "Damage by target class" on a formation).'),
      li('Damage per round = base damage × HP ratio × terrain × level × stacking efficiency × (1 − protection). Stacks over 10 units lose efficiency. Terrain, fortifications, bunkers and armour give protection (max 75%).'),
      li('Artillery and gunships bombard targets in range without entering their province; bombardment never captures land. Siege artillery and strategic bombers damage buildings.'),
      li('An infantry or armour formation captures an undefended hostile province on reaching its centre.'),
      li('Aircraft take off, fly out, perform their mission, return and refuel. They need a working airfield or a carrier. Anti-aircraft guns, mobile AA, AA emplacements and cruisers fire automatically at hostile aircraft crossing their radius.'),
      li('Land armies cross water on landing craft (vulnerable) or aboard troop transports (Embark / Disembark). Straits can be crossed without ships. Submarines are hidden unless detected by sonar.'),
    ),
    h('h3', null, 'Diplomacy'),
    h('ul', null, li('War and peace are mutual. Passage and intelligence sharing are one-way grants. Non-aggression pacts must be cancelled (12 hours notice) before war. Moving into neutral territory requires declaring war.'), li('Coalitions of up to 10 nations share intelligence and passage and have their own victory threshold. Free-for-all matches disable them.')),
  );
}

export { armyTitle, relationTag };
