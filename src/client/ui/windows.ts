import { UNITS, UNIT_TYPES, levelDay, researchCost } from '../../sim/data/units';
import { researchAvailable } from '../../sim/commands';
import { DOCTRINES, DOCTRINE_IDS, doctrineOf } from '../../sim/data/doctrines';
import { buyPrice, sellPrice, nationIncome, nationUpkeep, type TradeRes } from '../../sim/economy';
import { spyCost } from '../../sim/espionage';
import { MAX_SPIES, GAME_DAY, GAME_HOUR } from '../../sim/constants';
import { proposalLabel, warAllowed, MAX_COALITION } from '../../sim/diplomacy';
import { standings, victoryTarget } from '../../sim/victory';
import type { GameEvent, ProposalKind, ResKey, UnitCategory } from '../../sim/types';
import { RES_KEYS } from '../../sim/types';
import { RES_NAMES } from '../../sim/data/terrain';
import { currentDay, isAllied, isAtWar, nationVP, provinceCount, researchSlots, totalVP } from '../../sim/util';
import { fmt, fmtSigned, h } from '../dom';
import { costEl, durationText, gameClock, progressBar, RES_ICON, swatch, type UICtx } from './common';

const CATS: [UnitCategory, string][] = [
  ['infantry', 'Infantry'],
  ['armor', 'Armour'],
  ['support', 'Support'],
  ['air', 'Air'],
  ['naval', 'Naval'],
  ['special', 'Secret Weapons'],
];

export function researchWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const nat = s.nations[me];
  const slots = researchSlots(s);
  const el = h('div');
  const active = h('div', { class: 'card' }, h('div', { class: 'spread' }, h('b', null, `Research slots (${nat.research.length}/${slots})`), h('span', { class: 'small muted' }, 'Extra slots unlock on days 8 and 16')));
  if (!nat.research.length) active.append(h('div', { class: 'small muted' }, 'No research in progress.'));
  nat.research.forEach((j, i) =>
    active.append(
      h(
        'div',
        { style: 'margin:6px 0' },
        h('div', { class: 'spread small' }, h('span', null, `${UNITS[j.unit].name} level ${j.level}`), h('span', null, durationText(j.remaining), ' ', h('button', { class: 'small danger', onclick: () => ui.send({ type: 'cancelResearch', index: i }) }, '✕'))),
        progressBar(1 - j.remaining / j.total),
      ),
    ),
  );
  el.append(active);
  for (const [cat, label] of CATS) {
    el.append(h('h3', { style: 'margin-top:12px' }, label));
    const grid = h('div', { class: 'research-grid' });
    for (const t of UNIT_TYPES) {
      const d = UNITS[t];
      if (d.category !== cat) continue;
      const lvl = nat.tech[t] ?? 0;
      const chk = researchAvailable(s, me, t);
      const job = nat.research.find((j) => j.unit === t);
      const rc = chk.level <= d.maxLevel ? researchCost(t, chk.level) : null;
      const lv = h('div', { class: 'lv' });
      for (let i = 1; i <= d.maxLevel; i++) lv.append(h('span', { class: i <= lvl ? 'on' : job && job.level === i ? 'prog' : '', title: `Level ${i}: day ${levelDay(t, i)}` }));
      grid.append(
        h(
          'div',
          { class: 'research-card' + (!lvl && !chk.ok ? ' locked' : ''), title: d.description },
          h('div', { class: 'spread' }, h('b', null, d.name), h('span', { class: 'small muted' }, lvl ? `L${lvl}` : 'Locked')),
          lv,
          rc && !job && lvl < d.maxLevel
            ? h(
                'div',
                null,
                h('div', null, costEl(rc.cost, nat.res), h('span', { class: 'cost' }, ` ⏱${durationText(rc.time * GAME_HOUR * (doctrineOf(nat)?.research ?? 1))}`)),
                h(
                  'button',
                  { class: 'small', style: 'margin-top:4px', disabled: !chk.ok || nat.research.length >= slots, title: chk.reason ?? '', onclick: () => ui.send({ type: 'research', unit: t }, `Researching ${d.name} L${chk.level}`) },
                  chk.ok ? `Research L${chk.level}` : chk.reason,
                ),
              )
            : h('div', { class: 'small muted' }, job ? 'In progress…' : 'Complete'),
        ),
      );
    }
    el.append(grid);
  }
  return el;
}

// ---------------------------------------------------------------------------

export function diplomacyWindow(ui: UICtx, focus?: number): HTMLElement {
  const s = ui.session.state;
  const me = ui.session.me;
  const nat = s.nations[me];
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
          h('span', null, swatch(s.nations[p.from].color), ` ${s.nations[p.from].name} proposes ${proposalLabel(p.kind)}${detail}`),
          h('span', { class: 'row' }, h('button', { class: 'small primary', onclick: () => ui.send({ type: 'respond', proposal: p.id, accept: true }) }, 'Accept'), h('button', { class: 'small', onclick: () => ui.send({ type: 'respond', proposal: p.id, accept: false }) }, 'Decline')),
        ),
      );
    }
    el.append(card);
  }

  // Coalition
  const co = s.coalitions.find((c) => c.id === nat.coalition);
  const coCard = h('div', { class: 'card' }, h('h3', null, 'Coalition'));
  if (co) {
    coCard.append(
      h('div', null, `${co.name}: `, ...co.members.map((m) => h('span', null, swatch(s.nations[m].color), ` ${s.nations[m].name}  `))),
      h('div', { class: 'small muted' }, `Coalition members share vision, right of way and victory points. Max ${MAX_COALITION} members.`),
      h('button', { class: 'small danger', style: 'margin-top:6px', onclick: () => confirm('Leave the coalition?') && ui.send({ type: 'leaveCoalition' }) }, 'Leave coalition'),
    );
  } else {
    const name = h('input', { placeholder: 'Coalition name', maxlength: 32 }) as HTMLInputElement;
    coCard.append(h('div', { class: 'small muted' }, 'You are not in a coalition. Found one, or invite a nation below.'), h('div', { class: 'row', style: 'margin-top:6px' }, name, h('button', { class: 'small', onclick: () => ui.send({ type: 'createCoalition', name: name.value }) }, 'Found coalition')));
  }
  el.append(coCard);

  const table = h('table', null, h('tr', null, h('th', null, 'Nation'), h('th', null, 'VP'), h('th', null, 'Relation'), h('th', null, 'Treaties'), h('th', null, 'Actions')));
  for (const o of s.nations) {
    if (o.id === me) continue;
    const war = isAtWar(s, me, o.id);
    const ally = isAllied(s, me, o.id);
    const row = h('tr', { style: focus === o.id ? 'background:#2a2516' : '' });
    const treaties: string[] = [];
    if (s.rightOfWay[me][o.id]) treaties.push('RoW given');
    if (s.rightOfWay[o.id][me]) treaties.push('RoW received');
    if (s.sharedVision[o.id][me]) treaties.push('Intel received');
    const acts = h('div', { class: 'row' });
    const propose = (kind: ProposalKind, label: string) => h('button', { class: 'small', onclick: () => ui.send({ type: 'propose', to: o.id, kind }, 'Proposal sent') }, label);
    if (o.alive) {
      if (war) acts.append(propose('peace', 'Offer peace'));
      else {
        const wa = warAllowed(s, me, o.id);
        acts.append(
          ...[
          h('button', { class: 'small danger', disabled: !wa.ok, title: wa.reason ?? '', onclick: () => confirm(`Declare war on ${o.name}?`) && ui.send({ type: 'declareWar', target: o.id }) }, 'Declare war'),
          !(s.rightOfWay[me][o.id] && s.rightOfWay[o.id][me]) ? propose('rightOfWay', 'Right of way') : null,
          !(s.sharedVision[me][o.id] && s.sharedVision[o.id][me]) ? propose('sharedVision', 'Share intel') : null,
          !ally && !o.coalition ? propose('coalition', 'Invite to coalition') : null,
          h('button', { class: 'small', onclick: () => ui.openWindow('trade', o.id) }, 'Trade'),
          ].filter((x): x is HTMLButtonElement => !!x),
        );
        if (s.rightOfWay[me][o.id]) acts.append(h('button', { class: 'small', onclick: () => ui.send({ type: 'revoke', target: o.id, kind: 'rightOfWay' }) }, 'Revoke RoW'));
        if (s.sharedVision[me][o.id]) acts.append(h('button', { class: 'small', onclick: () => ui.send({ type: 'revoke', target: o.id, kind: 'sharedVision' }) }, 'Stop intel'));
      }
      if (!ui.session.local) acts.append(h('button', { class: 'small', onclick: () => ui.openWindow('news', { chatTo: o.id }) }, 'Message'));
    }
    const pending = s.proposals.filter((p) => p.from === me && p.to === o.id).map((p) => proposalLabel(p.kind));
    row.append(
      h('td', null, swatch(o.color), ' ', h('b', null, o.name), h('div', { class: 'small muted' }, o.player ? `Player: ${o.player}${o.ai ? ' (AI controlled)' : ''}` : 'AI', o.doctrine ? ` · ${DOCTRINES[o.doctrine].name}` : '', o.coalition ? ` · ${s.coalitions.find((c) => c.id === o.coalition)?.name ?? ''}` : '')),
      h('td', null, o.alive ? String(nationVP(s, o.id)) : '—'),
      h('td', null, !o.alive ? h('span', { class: 'tag' }, 'Eliminated') : ally ? h('span', { class: 'tag ally' }, 'Coalition') : war ? h('span', { class: 'tag war' }, 'War') : h('span', { class: 'tag peace' }, 'Peace')),
      h('td', { class: 'small' }, treaties.join(', ') || '—', pending.length ? h('div', { class: 'muted' }, 'Pending: ' + pending.join(', ')) : null),
      h('td', null, acts),
    );
    table.append(row);
  }
  el.append(table);
  return el;
}

export function tradeWindow(ui: UICtx, target: number): HTMLElement {
  const s = ui.session.state;
  const o = s.nations[target];
  const resSel = () => h('select', null, ...RES_KEYS.map((k) => h('option', { value: k }, RES_NAMES[k]))) as HTMLSelectElement;
  const giveRes = resSel();
  const getRes = resSel();
  getRes.value = 'oil';
  const giveAmt = h('input', { type: 'number', min: 0, value: 500 }) as HTMLInputElement;
  const getAmt = h('input', { type: 'number', min: 0, value: 300 }) as HTMLInputElement;
  return h(
    'div',
    null,
    h('p', null, 'Propose a resource exchange with ', swatch(o.color), ` ${o.name}. AI nations accept fair deals at market value.`),
    h('div', { class: 'form-grid' }, h('span', null, 'You give'), h('div', { class: 'row' }, giveAmt, giveRes), h('span', null, 'You receive'), h('div', { class: 'row' }, getAmt, getRes)),
    h(
      'button',
      {
        class: 'primary',
        style: 'margin-top:10px',
        onclick: async () => {
          const give = { [giveRes.value]: Math.max(0, Number(giveAmt.value) || 0) };
          const get = { [getRes.value]: Math.max(0, Number(getAmt.value) || 0) };
          if (await ui.send({ type: 'propose', to: target, kind: 'trade', trade: { give, get } }, 'Trade offer sent')) ui.openWindow('diplomacy', target);
        },
      },
      'Send offer',
    ),
  );
}

// ---------------------------------------------------------------------------

export function marketWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const nat = s.nations[ui.session.me];
  const table = h('table', null, h('tr', null, h('th', null, 'Resource'), h('th', null, 'Stock'), h('th', null, 'Buy price'), h('th', null, 'Sell price'), h('th', null, 'Trade')));
  for (const r of ['food', 'goods', 'metal', 'oil', 'rare', 'manpower'] as TradeRes[]) {
    const amt = h('input', { type: 'number', min: 1, value: 100, step: 100 }) as HTMLInputElement;
    table.append(
      h(
        'tr',
        null,
        h('td', null, `${RES_ICON[r]} ${RES_NAMES[r]}`),
        h('td', null, fmt(nat.res[r])),
        h('td', null, `$${buyPrice(s, r).toFixed(2)}`),
        h('td', null, `$${sellPrice(s, r).toFixed(2)}`),
        h(
          'td',
          { class: 'row' },
          amt,
          h('button', { class: 'small', onclick: () => ui.send({ type: 'marketBuy', res: r, amount: Number(amt.value) }, `Bought ${amt.value} ${RES_NAMES[r]}`) }, 'Buy'),
          h('button', { class: 'small', onclick: () => ui.send({ type: 'marketSell', res: r, amount: Number(amt.value) }, `Sold ${amt.value} ${RES_NAMES[r]}`) }, 'Sell'),
        ),
      ),
    );
  }
  return h('div', null, h('p', { class: 'small muted' }, `Money: $${fmt(nat.res.money)}. Prices react to supply and demand and drift back toward normal over time.`), table);
}

// ---------------------------------------------------------------------------

const MISSIONS: { id: 'intel' | 'sabotage' | 'demoralize' | 'counter'; label: string; desc: string }[] = [
  { id: 'intel', label: 'Intelligence', desc: 'Reveals the area around the target province.' },
  { id: 'sabotage', label: 'Sabotage', desc: 'Damages buildings and delays construction.' },
  { id: 'demoralize', label: 'Propaganda', desc: 'Lowers morale in the target and nearby provinces.' },
  { id: 'counter', label: 'Counter-intelligence', desc: 'Hunts enemy spies around one of your provinces.' },
];

export function spiesWindow(ui: UICtx, presetCell?: number): HTMLElement {
  const s = ui.session.state;
  const nat = s.nations[ui.session.me];
  const el = h(
    'div',
    null,
    h(
      'div',
      { class: 'spread' },
      h('span', null, `Spies: ${nat.spies.length}/${MAX_SPIES}`),
      h('button', { class: 'primary small', disabled: nat.spies.length >= MAX_SPIES, onclick: () => ui.send({ type: 'hireSpy' }, 'Spy recruited') }, `Recruit spy ($${spyCost(nat.spies.length)})`),
    ),
    h('ul', { class: 'small muted' }, ...MISSIONS.map((m) => h('li', null, h('b', null, m.label), ': ', m.desc))),
  );
  const table = h('table', null, h('tr', null, h('th', null, 'Spy'), h('th', null, 'Location'), h('th', null, 'Mission'), h('th', null, 'Orders')));
  for (const sp of nat.spies) {
    const sel = h('select', null, ...MISSIONS.map((m) => h('option', { value: m.id }, m.label))) as HTMLSelectElement;
    sel.value = sp.mission;
    const loc = sp.cell >= 0 ? s.map.cells[sp.cell].name + (sp.arriveAt > s.tick ? ` (arriving in ${durationText(sp.arriveAt - s.tick)})` : '') : 'At home';
    table.append(
      h(
        'tr',
        null,
        h('td', null, `Agent ${sp.id}`),
        h('td', null, loc),
        h('td', null, sp.cell >= 0 ? MISSIONS.find((m) => m.id === sp.mission)!.label : '—'),
        h(
          'td',
          { class: 'row' },
          sel,
          presetCell !== undefined
            ? h('button', { class: 'small', onclick: () => ui.send({ type: 'spyAssign', spy: sp.id, cell: presetCell, mission: sel.value as 'intel' }, 'Spy dispatched') }, `Send to ${s.map.cells[presetCell].name}`)
            : null,
          h('button', { class: 'small', onclick: () => ui.startTargeting('spy', [], 'Click the province to send the spy to', { spy: sp.id, mission: sel.value }) }, 'Pick province'),
          sp.cell >= 0 ? h('button', { class: 'small', onclick: () => ui.send({ type: 'spyRecall', spy: sp.id }) }, 'Recall') : null,
        ),
      ),
    );
  }
  if (!nat.spies.length) table.append(h('tr', null, h('td', { colspan: 4, class: 'muted' }, 'No spies recruited yet.')));
  el.append(table);
  return el;
}

// ---------------------------------------------------------------------------

const NEWS_TABS: [string, GameEvent['kind'][] | null][] = [
  ['All', null],
  ['Military', ['battle', 'capture', 'attacked', 'nuke', 'capital', 'eliminated', 'revolt']],
  ['Diplomacy', ['war', 'peace', 'diplomacy', 'victory', 'eliminated', 'spy']],
  ['Economy', ['built', 'construction', 'research']],
];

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
    const log = h('div', { class: 'chat-log' });
    for (const m of s.chat) {
      const from = s.nations[m.from];
      log.append(h('div', { class: 'small' }, h('span', { class: 'muted' }, gameClock(m.tick) + ' '), swatch(from.color), h('b', null, ` ${from.player || from.name}`), m.to >= 0 ? h('span', { class: 'muted' }, ` → ${s.nations[m.to].name}`) : null, `: ${m.text}`));
    }
    const to = h('select', null, h('option', { value: -1 }, 'Everyone'), ...s.nations.filter((n) => n.id !== me && n.alive).map((n) => h('option', { value: n.id }, n.name))) as HTMLSelectElement;
    if (arg.chatTo !== undefined) to.value = String(arg.chatTo);
    const input = h('input', { maxlength: 300, placeholder: 'Message', style: 'flex:1' }) as HTMLInputElement;
    const sendMsg = async () => {
      if (!input.value.trim()) return;
      if (await ui.send({ type: 'chat', to: Number(to.value), text: input.value })) {
        input.value = '';
        ui.openWindow('news', { tab: 99, chatTo: Number(to.value) });
      }
    };
    input.addEventListener('keydown', (e) => e.key === 'Enter' && sendMsg());
    el.append(log, h('div', { class: 'row' }, to, input, h('button', { class: 'primary', onclick: sendMsg }, 'Send')));
    requestAnimationFrame(() => (log.scrollTop = log.scrollHeight));
    return el;
  }
  const filter = NEWS_TABS[tabIdx]?.[1];
  const events = s.events.filter((e) => (!e.to.length || e.to.includes(me)) && (!filter || filter.includes(e.kind))).slice(-150).reverse();
  if (!events.length) el.append(h('div', { class: 'muted' }, 'No news yet.'));
  for (const e of events) {
    el.append(
      h(
        'div',
        { class: 'news-item', style: e.cell !== undefined ? 'cursor:pointer' : '', onclick: () => e.cell !== undefined && ui.centerOn(s.map.cells[e.cell].x, s.map.cells[e.cell].y) },
        h('span', { class: 't' }, gameClock(e.tick)),
        e.text,
      ),
    );
  }
  return el;
}

// ---------------------------------------------------------------------------

export function rankingWindow(ui: UICtx): HTMLElement {
  const s = ui.session.state;
  const st = standings(s);
  const target = victoryTarget(s);
  const el = h(
    'div',
    null,
    h('p', null, `Victory: control ${target} of ${totalVP(s)} victory points (${Math.round(s.settings.victoryShare * 100)}%) as a nation or coalition, or hold the most when day ${s.settings.days} ends. Current: ${gameClock(s.tick)}.`),
  );
  const t1 = h('table', null, h('tr', null, h('th', null, '#'), h('th', null, 'Nation / Coalition'), h('th', null, 'VP'), h('th', null, 'Progress')));
  st.forEach((g, i) =>
    t1.append(h('tr', null, h('td', null, String(i + 1)), h('td', null, ...g.nations.map((n) => swatch(s.nations[n].color)), ' ', g.name), h('td', null, String(g.vp)), h('td', { style: 'width:40%' }, progressBar(g.vp / target)))),
  );
  el.append(t1, h('h3', { style: 'margin-top:14px' }, 'Nations'));
  const t2 = h('table', null, h('tr', null, h('th', null, 'Nation'), h('th', null, 'Provinces'), h('th', null, 'VP'), h('th', null, 'Units built'), h('th', null, 'Kills'), h('th', null, 'Losses'), h('th', null, 'Captured')));
  for (const n of [...s.nations].sort((a, b) => nationVP(s, b.id) - nationVP(s, a.id))) {
    t2.append(
      h(
        'tr',
        { style: n.alive ? '' : 'opacity:0.5' },
        h('td', null, swatch(n.color), ` ${n.name}${n.id === ui.session.me ? ' (you)' : ''}`, n.player ? h('span', { class: 'small muted' }, ` ${n.player}`) : null),
        h('td', null, String(provinceCount(s, n.id))),
        h('td', null, String(nationVP(s, n.id))),
        h('td', null, String(n.stats.unitsBuilt)),
        h('td', null, String(n.stats.unitsKilled)),
        h('td', null, String(n.stats.unitsLost)),
        h('td', null, String(n.stats.provincesCaptured)),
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
  const inc = nationIncome(s, me);
  const up = nationUpkeep(s, me);
  const t = h('table', null, h('tr', null, h('th', null, 'Resource'), h('th', null, 'Stock'), h('th', null, 'Production / day'), h('th', null, 'Upkeep / day'), h('th', null, 'Net / day')));
  for (const k of RES_KEYS) {
    const net = inc[k] - up[k];
    t.append(h('tr', null, h('td', null, `${RES_ICON[k]} ${RES_NAMES[k]}`), h('td', null, fmt(nat.res[k])), h('td', null, fmt(inc[k])), h('td', null, fmt(up[k])), h('td', { class: net < 0 ? 'bad' : 'good' }, fmtSigned(net))));
  }
  const notes: HTMLElement[] = [];
  if (nat.shortage.length) notes.push(h('p', { class: 'bad' }, `Shortage of ${nat.shortage.map((k: ResKey) => RES_NAMES[k]).join(', ')}! Units suffer attrition and morale drops. Trade on the market or reduce your army.`));
  const doc = doctrineOf(nat);
  const docEl = h('div', { class: 'card' }, h('b', null, 'Doctrine: '), doc ? `${doc.name} — ${doc.summary}` : 'None');
  if (s.tick < GAME_DAY) {
    const sel = h('select', null, ...DOCTRINE_IDS.map((d) => h('option', { value: d }, DOCTRINES[d].name))) as HTMLSelectElement;
    if (nat.doctrine) sel.value = nat.doctrine;
    docEl.append(h('div', { class: 'row', style: 'margin-top:6px' }, sel, h('button', { class: 'small', onclick: () => ui.send({ type: 'setDoctrine', doctrine: sel.value }, 'Doctrine changed') }, 'Change (day 1 only)')));
  }
  return h('div', null, ...notes, docEl, t, h('p', { class: 'small muted' }, `Day ${currentDay(s)}. Production depends on morale and whether provinces are core territory (occupied land yields 30%). Industrial Complexes boost output.`));
}

export function helpWindow(): HTMLElement {
  const li = (t: string) => h('li', null, t);
  return h(
    'div',
    null,
    h('h3', null, 'Goal'),
    h('p', null, 'Lead your nation to victory within 24 days of game time (one game day is one real hour, so a full match lasts 24 hours). Capture provinces to gain victory points (VP): cities are worth more and capitals the most. Reach the VP target alone or with your coalition, or hold the most VP when time runs out.'),
    h('h3', null, 'Controls'),
    h(
      'ul',
      null,
      li('Left-click a province or army to select it. Shift-click or Shift-drag a box to select several armies, then Merge them into one army.'),
      li('Right-click (or use "Move / Attack") to send selected armies to a province or to attack an enemy army. Hover first to preview the route and travel time.'),
      li('Drag to pan, mouse wheel or pinch to zoom. WASD / arrow keys also pan. Esc clears the selection.'),
      li('Space pauses a single-player game; keys 1–6 change speed.'),
    ),
    h('h3', null, 'Economy'),
    h(
      'ul',
      null,
      li('Each province produces one main resource plus money and manpower. Morale and core status scale production.'),
      li('Cities (■, capital ★) train units: select one of your cities and queue troops. New units join the army stationed there. Production buildings make training faster.'),
      li('Construct buildings in provinces: Industrial Complex, Barracks, Tank Plant, Ordnance Works, Airfield, Naval Base, Fortifications and more. One construction per province at a time.'),
      li('Units cost resources and need upkeep (food, oil). Shortages cause attrition and lower morale.'),
      li('Trade surplus resources on the market or directly with other nations.'),
    ),
    h('h3', null, 'Warfare'),
    h(
      'ul',
      null,
      li('Armies are stacks of units. Each unit has attack and defence values against soft, armoured, air, naval and submarine targets.'),
      li('Combat resolves once per game hour. Attackers use attack values; stationary defenders use defence values. Terrain and fortifications protect defenders.'),
      li('Artillery, rocket artillery and some ships bombard enemies in range without retaliation. Keep them behind the front line.'),
      li('Moving land units onto the sea embarks them on transports, which are very vulnerable. Escort them with your navy.'),
      li('Aircraft fly from cities and airfields: patrol an area to intercept enemy planes and attack ground forces, launch attack missions, or relocate. Strategic bombers damage buildings.'),
      li('Troops march along the roads that link province centres (sea lanes for fleets). Capture a province by moving a land army into its centre when it is undefended. Low morale in occupied provinces can cause insurgencies — keep garrisons.'),
      li('Research unlocks new units and upgrades. Higher levels become available on later days. Upgrade existing units in provinces with the right production building.'),
    ),
    h('h3', null, 'Diplomacy'),
    h('ul', null, li('Declare war, offer peace, exchange right of way and shared intelligence, trade resources and form coalitions of up to 4 nations who share victory.'), li('Spies gather intelligence, sabotage buildings, spread propaganda or hunt enemy agents.')),
  );
}

export { CATS };
