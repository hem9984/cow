// Core state types for the simulation. Everything in GameState (except `map`)
// is plain JSON-serializable data so it can be saved, sent over the network
// and restored.

export type ResKey = 'money' | 'food' | 'goods' | 'metal' | 'oil' | 'rare' | 'manpower';
export const RES_KEYS: ResKey[] = ['money', 'food', 'goods', 'metal', 'oil', 'rare', 'manpower'];
export type Resources = Record<ResKey, number>;

export type Terrain =
  | 'plains'
  | 'forest'
  | 'hills'
  | 'mountains'
  | 'desert'
  | 'jungle'
  | 'tundra'
  | 'urban'
  | 'sea';

/** Damage class a unit belongs to; attack/defense tables are keyed by this. */
export type DmgClass = 'soft' | 'armored' | 'air' | 'ship' | 'sub';
export const DMG_CLASSES: DmgClass[] = ['soft', 'armored', 'air', 'ship', 'sub'];

export type UnitCategory = 'infantry' | 'armor' | 'support' | 'air' | 'naval' | 'special';
export type Domain = 'land' | 'sea' | 'air';

export type UnitType =
  | 'militia'
  | 'infantry'
  | 'motorized'
  | 'mechanized'
  | 'commando'
  | 'paratrooper'
  | 'armoredCar'
  | 'lightTank'
  | 'mediumTank'
  | 'heavyTank'
  | 'tankDestroyer'
  | 'antiTank'
  | 'artillery'
  | 'spArtillery'
  | 'rocketArtillery'
  | 'antiAir'
  | 'spAntiAir'
  | 'fighter'
  | 'tacBomber'
  | 'navalBomber'
  | 'stratBomber'
  | 'destroyer'
  | 'submarine'
  | 'cruiser'
  | 'battleship'
  | 'carrier'
  | 'nuclearMissile';

export type BuildingType =
  | 'industry'
  | 'barracks'
  | 'tankFactory'
  | 'armsFactory'
  | 'airfield'
  | 'navalBase'
  | 'fortifications'
  | 'recruitment'
  | 'railway'
  | 'radar'
  | 'propaganda'
  | 'nuclearFacility';

export interface Cell {
  id: number;
  x: number;
  y: number;
  /** Flat polygon [x0,y0,x1,y1,...] */
  poly: number[];
  neighbors: number[];
  land: boolean;
  terrain: Terrain;
  coastal: boolean;
  name: string;
  isCity: boolean;
  resource: ResKey;
  /** Victory points this province is worth. */
  vp: number;
  /** Landmass id for land cells, -1 for sea. */
  island: number;
}

export interface MapData {
  seed: number;
  width: number;
  height: number;
  cells: Cell[];
}

export interface Unit {
  type: UnitType;
  level: number;
  hp: number;
}

export type ArmyOrder =
  | { kind: 'idle' }
  | { kind: 'move' }
  | { kind: 'attackArmy'; target: number }
  | { kind: 'patrol'; x: number; y: number }
  | { kind: 'airStrike'; targetArmy?: number; targetCell?: number; struck: boolean }
  | { kind: 'relocate'; cell: number }
  | { kind: 'returnBase' }
  | { kind: 'airdrop'; cell: number }
  | { kind: 'nuke'; cell: number };

export interface Army {
  id: number;
  owner: number;
  units: Unit[];
  domain: Domain;
  x: number;
  y: number;
  /** Cell whose centre the army last reached (or the cell it currently occupies). */
  cell: number;
  /** Remaining cells to visit, path[0] is next waypoint. */
  path: number[];
  order: ArmyOrder;
  /** Land army currently carried by transports. */
  embarked: boolean;
  /** Seconds left before the army may continue (embarking, landing). */
  delay: number;
  /** Tick at which the next combat round may happen for this army. */
  nextRound: number;
  /** True while locked in melee. */
  inCombat: boolean;
  /** Air units: home airfield cell. */
  base: number;
  /** Tick of last combat involvement (for UI / healing). */
  lastCombat: number;
  name?: string;
}

export interface Construction {
  building: BuildingType;
  level: number;
  remaining: number;
  total: number;
}

export interface ProductionItem {
  unit: UnitType;
  level: number;
  remaining: number;
  total: number;
}

export interface Province {
  id: number;
  owner: number; // -1 = no owner (insurgents / neutral)
  core: number;
  morale: number;
  buildings: Partial<Record<BuildingType, number>>;
  construction: Construction | null;
  queue: ProductionItem[];
  /** Ticks when the province was last captured, for morale/insurgency cooldowns. */
  capturedAt: number;
}

export interface ResearchJob {
  unit: UnitType;
  level: number;
  remaining: number;
  total: number;
}

export type Relation = 'peace' | 'war';

export interface Spy {
  id: number;
  cell: number; // -1 = idle at home
  mission: 'intel' | 'sabotage' | 'demoralize' | 'counter';
  arriveAt: number;
}

export interface NationStats {
  unitsBuilt: number;
  unitsLost: number;
  unitsKilled: number;
  provincesCaptured: number;
  provincesLost: number;
}

export interface Nation {
  id: number;
  name: string;
  adjective: string;
  color: string;
  /** Human player name, empty for AI-controlled. */
  player: string;
  /** Controlled by the AI right now (AI nation or inactive human). */
  ai: boolean;
  difficulty: Difficulty;
  capital: number;
  originalCapital: number;
  alive: boolean;
  res: Resources;
  /** Researched level per unit type (0 = not researched). */
  tech: Partial<Record<UnitType, number>>;
  research: ResearchJob[];
  spies: Spy[];
  /** Coalition id or 0. */
  coalition: number;
  stats: NationStats;
  lastActive: number;
  /** AI personality 0..1 (aggression). */
  aggression: number;
  eliminatedAt: number;
  /** Resources currently in shortage (stockpile exhausted). */
  shortage: ResKey[];
  /** Military doctrine (nation-wide bonuses). */
  doctrine?: 'mechanized' | 'defensive' | 'mobilization' | 'industrial';
}

export type Difficulty = 'easy' | 'normal' | 'hard';

export type ProposalKind = 'peace' | 'rightOfWay' | 'sharedVision' | 'coalition' | 'trade';

export interface TradeOffer {
  give: Partial<Resources>;
  get: Partial<Resources>;
}

export interface Proposal {
  id: number;
  from: number;
  to: number;
  kind: ProposalKind;
  trade?: TradeOffer;
  createdAt: number;
}

export interface Coalition {
  id: number;
  name: string;
  members: number[];
  leader: number;
}

export interface GameEvent {
  id: number;
  tick: number;
  /** Nations that can see this event; empty = public. */
  to: number[];
  kind:
    | 'war'
    | 'peace'
    | 'capture'
    | 'capital'
    | 'eliminated'
    | 'battle'
    | 'built'
    | 'construction'
    | 'research'
    | 'diplomacy'
    | 'spy'
    | 'revolt'
    | 'nuke'
    | 'victory'
    | 'info'
    | 'attacked';
  text: string;
  cell?: number;
}

export interface ChatMessage {
  id: number;
  tick: number;
  from: number;
  /** -1 = everyone */
  to: number;
  text: string;
}

export interface MarketState {
  price: Record<Exclude<ResKey, 'money'>, number>;
}

export interface GameSettings {
  name: string;
  seed: number;
  nations: number;
  difficulty: Difficulty;
  /** Fraction of total VP required to win. */
  victoryShare: number;
  /** Game length in game days. */
  days: number;
  /** Map size multiplier. */
  mapSize: 'small' | 'medium' | 'large';
  /** Hand inactive human nations to the AI (multiplayer). */
  aiTakeover?: boolean;
}

export interface GameState {
  version: number;
  settings: GameSettings;
  map: MapData;
  tick: number;
  rng: number;
  nextId: number;
  provinces: (Province | null)[];
  nations: Nation[];
  armies: Army[];
  relations: Relation[][];
  /** rightOfWay[a][b] = a grants b passage. */
  rightOfWay: boolean[][];
  /** sharedVision[a][b] = a shares its map with b. */
  sharedVision: boolean[][];
  coalitions: Coalition[];
  proposals: Proposal[];
  events: GameEvent[];
  chat: ChatMessage[];
  market: MarketState;
  over: boolean;
  winner: { nations: number[]; coalition: number; reason: string } | null;
  /** Tick at which each pair last changed war status (truce timers). */
  warSince: number[][];
}

export type Command =
  | { type: 'move'; armies: number[]; cell: number }
  | { type: 'attackArmy'; armies: number[]; target: number }
  | { type: 'stop'; armies: number[] }
  | { type: 'split'; army: number; units: number[] }
  | { type: 'splitEven'; army: number }
  | { type: 'merge'; armies: number[] }
  | { type: 'disband'; army: number }
  | { type: 'upgrade'; army: number }
  | { type: 'rename'; army: number; name: string }
  | { type: 'patrol'; army: number; x: number; y: number }
  | { type: 'airStrike'; army: number; targetArmy?: number; targetCell?: number }
  | { type: 'relocate'; army: number; cell: number }
  | { type: 'returnBase'; army: number }
  | { type: 'airdrop'; army: number; cell: number }
  | { type: 'nuke'; army: number; cell: number }
  | { type: 'build'; cell: number; building: BuildingType }
  | { type: 'cancelBuild'; cell: number }
  | { type: 'demolish'; cell: number; building: BuildingType }
  | { type: 'recruit'; cell: number; unit: UnitType; count: number }
  | { type: 'cancelRecruit'; cell: number; index: number }
  | { type: 'research'; unit: UnitType }
  | { type: 'cancelResearch'; index: number }
  | { type: 'declareWar'; target: number }
  | { type: 'propose'; to: number; kind: ProposalKind; trade?: TradeOffer }
  | { type: 'respond'; proposal: number; accept: boolean }
  | { type: 'revoke'; target: number; kind: 'rightOfWay' | 'sharedVision' }
  | { type: 'createCoalition'; name: string }
  | { type: 'leaveCoalition' }
  | { type: 'marketBuy'; res: Exclude<ResKey, 'money'>; amount: number }
  | { type: 'marketSell'; res: Exclude<ResKey, 'money'>; amount: number }
  | { type: 'hireSpy' }
  | { type: 'spyAssign'; spy: number; cell: number; mission: Spy['mission'] }
  | { type: 'spyRecall'; spy: number }
  | { type: 'chat'; to: number; text: string }
  | { type: 'setDoctrine'; doctrine: string };

export interface CommandResult {
  ok: boolean;
  error?: string;
}
