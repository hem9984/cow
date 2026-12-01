// Time model: one simulation tick = one "sim second". Matches run at a speed
// preset that sets how many ticks pass per real second (see SPEED_TPS).
// At Extended speed (1 tick/s) one game day lasts one real hour and the
// default 24-day match takes 24 hours.

import type { SpeedPreset } from './types';

export const GAME_HOUR = 150; // ticks
export const GAME_DAY = GAME_HOUR * 24; // 3600 ticks
export const DEFAULT_DAYS = 24;

/** The spec's "base seconds" are real seconds at Standard speed (6 ticks/s). */
export const BASE_SECOND = 6;

/** Ticks per real second for each speed preset. */
export const SPEED_TPS: Record<SpeedPreset, number> = {
  blitz: 36, // 24-day limit ≈ 40 min
  rapid: 12, // ≈ 2 h
  standard: 6, // ≈ 4 h
  extended: 1, // ≈ 24 h
  marathon: 0.25, // ≈ 4 days
};
export const SPEED_NAMES: Record<SpeedPreset, string> = {
  blitz: 'Blitz (30–60 min)',
  rapid: 'Rapid (1–3 h)',
  standard: 'Standard (3–6 h)',
  extended: 'Extended (12–24 h)',
  marathon: 'Marathon (multiple days)',
};

/** Server simulation tick (spec 13: prototype 250 ms). */
export const SERVER_TICK_MS = 250;

export const COMBAT_INTERVAL = GAME_HOUR / 2; // one combat round per half game hour
export const ENGAGE_DIST = 9; // world units
export const PATROL_RADIUS = 38;
export const STACK_SOFT_CAP = 10; // stacking efficiency = min(1, 10 / units)
export const PROTECTION_CAP = 0.75;
export const FORT_SHARED_CAP = 0.5; // fortifications + bunkers combined
export const TRANSPORT_SPEED = 26; // implicit landing craft, units / game hour
export const EMBARK_DELAY = GAME_HOUR; // ticks to board
export const UNLOAD_DELAY = Math.round(GAME_HOUR * 0.75);
export const LANDING_PENALTY = 0.7; // combat output right after an amphibious landing
export const CORE_SPEED_BONUS = 1.1;
export const TRANSPORT_NET_BONUS = 0.2; // per level of transport network
export const HEAL_RATE = 0.04; // fraction of max hp per game hour
export const PROVINCE_VIEW = 26;
export const RADAR_VIEW = 45; // per level
export const MAX_SPIES = 5;
export const RESEARCH_SLOTS_BASE = 2;
export const RESEARCH_SLOT_DAYS = [6, 14]; // extra slot unlocks
export const WAR_GRACE_DAYS = 1; // AI won't start wars before this
export const PEACE_TRUCE_HOURS = 12; // cannot redeclare war for this long after peace
export const NAP_NOTICE_HOURS = 12; // a cancelled non-aggression pact lapses after this
export const PROPOSAL_TTL = GAME_DAY;
export const MAX_EVENTS = 400;
export const MAX_FX = 300;
export const MAX_CHAT = 300;
export const INACTIVE_AI_TAKEOVER = GAME_DAY * 2; // ticks of inactivity before AI takeover
export const STATE_VERSION = 2;
export const CMD_MEMORY = 64; // processed command ids remembered per nation

export const CITY_STARS = 10;

// Air operations
export const TAKEOFF_TICKS = 20;
export const REFUEL_TICKS = Math.round(GAME_HOUR * 0.5);
export const AA_COOLDOWN = Math.round(GAME_HOUR / 3);
export const AIRFIELD_CAPACITY = 8; // aircraft per airfield level
export const EMERGENCY_HP_LOSS = 0.05; // fraction of max hp lost per game hour without a base
export const INTERCEPT_RADIUS_FRAC = 0.6; // of operational radius

// Economy
export const REFUND_RATE = 0.5; // of unspent value on cancellation
export const CAPTURE_BUILDING_DAMAGE = 0.25; // fraction of max HP lost when captured
export const READINESS_PENALTY = 0.25; // combat output lost when upkeep is unpaid
export const UPGRADE_TIME = GAME_HOUR * 2;
