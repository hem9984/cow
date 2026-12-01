// Time model: one simulation tick = one real second at 1x speed.
// One game day lasts one real hour, so a full 24-day match takes 24 hours.

export const GAME_HOUR = 150; // ticks
export const GAME_DAY = GAME_HOUR * 24; // 3600 ticks = 1 real hour
export const DEFAULT_DAYS = 24;

export const COMBAT_INTERVAL = GAME_HOUR; // one combat round per game hour
export const ENGAGE_DIST = 9; // world units
export const PATROL_RADIUS = 38;
export const STACK_SOFT_CAP = 10;
export const TRANSPORT_SPEED = 30; // units / game hour
export const EMBARK_DELAY = GAME_HOUR; // ticks to load onto transports
export const CORE_SPEED_BONUS = 1.15;
export const RAILWAY_SPEED_BONUS = 0.2; // per level
export const HEAL_RATE = 0.04; // fraction of max hp per game hour
export const PROVINCE_VIEW = 26;
export const RADAR_VIEW = 45; // per level
export const MAX_SPIES = 5;
export const RESEARCH_SLOTS_BASE = 2;
export const RESEARCH_SLOT_DAYS = [8, 16]; // extra slot unlocks
export const WAR_GRACE_DAYS = 1; // AI won't start wars before this
export const PEACE_TRUCE_HOURS = 12; // cannot redeclare war for this long after peace
export const PROPOSAL_TTL = GAME_DAY;
export const MAX_EVENTS = 400;
export const MAX_CHAT = 300;
export const INACTIVE_AI_TAKEOVER = GAME_DAY * 2; // ticks of inactivity before AI takeover
export const STATE_VERSION = 1;

export const VP_NORMAL = 1;
export const VP_CITY = 4;
export const VP_CAPITAL = 8;
