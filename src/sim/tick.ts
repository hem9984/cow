import { stepAI } from './ai/ai';
import { INACTIVE_AI_TAKEOVER } from './constants';
import { expireProposals } from './diplomacy';
import { stepEconomy } from './economy';
import { stepEspionage } from './espionage';
import { stepMilitary } from './military';
import type { GameState } from './types';
import { addEvent } from './util';
import { checkVictory } from './victory';

function inactivityTakeover(s: GameState): void {
  if (!s.settings.aiTakeover || s.tick % 60 !== 0) return;
  for (const n of s.nations) {
    if (!n.alive || !n.player || n.ai) continue;
    if (s.tick - n.lastActive > INACTIVE_AI_TAKEOVER) {
      n.ai = true;
      addEvent(s, 'info', `${n.name} is inactive; the AI has taken temporary control.`, [n.id]);
    }
  }
}

/** Mark a human nation as active (returns control from the AI if needed). */
export function touchPlayer(s: GameState, n: number): void {
  const nat = s.nations[n];
  if (!nat) return;
  nat.lastActive = s.tick;
  if (nat.player && nat.ai) nat.ai = false;
}

/**
 * Advance the simulation by one tick. Commands are validated and applied
 * before the tick (applyCommand); then: timers and movement → visibility →
 * engagements → simultaneous damage → capture (stepMilitary) → economy and
 * queues → victory evaluation at the end of the tick.
 */
export function step(s: GameState): void {
  if (s.over) return;
  s.tick++;
  stepMilitary(s);
  stepEconomy(s);
  if (s.settings.features.espionage) stepEspionage(s);
  expireProposals(s);
  inactivityTakeover(s);
  stepAI(s);
  checkVictory(s);
}
