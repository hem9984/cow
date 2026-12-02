// Core state types for the simulation. Everything in GameState (except `map`)
// is plain JSON-serializable data so it can be saved, sent over the network
// and restored.

/** Streamlined six-resource economy. */
export type ResKey = 'money' | 'food' | 'manpower' | 'steel' | 'oil' | 'goods';
export const RES_KEYS: ResKey[] = ['money', 'food', 'manpower', 'steel', 'oil', 'goods'];
export type Resources = Record<ResKey, number>;

export type Terrain =
  | 'plains'
  | 'forest'
  | 'hills'
  | 'mountains'
  | 'desert'
  | 'marsh'
  | 'jungle'
  | 'tundra'
  | 'urban'
  | 'sea';

/** Target class a unit belongs to; attack/defence tables are keyed by this. */
export type TargetClass = 'soft' | 'light' | 'heavy' | 'air' | 'surface' | 'sub';
export const TARGET_CLASSES: TargetClass[] = ['soft', 'light', 'heavy', 'air', 'surface', 'sub'];

export type UnitCategory = 'infantry' | 'armor' | 'support' | 'air' | 'naval';
export type Domain = 'land' | 'sea' | 'air';

export type UnitType =
  // infantry
  | 'militia'
  | 'infantry'
  | 'motorized'
  | 'mechanized'
  | 'commando'
  | 'paratrooper'
  | 'marine'
  | 'mountainInfantry'
  // armour
  | 'armoredCar'
  | 'lightTank'
  | 'mediumTank'
  | 'heavyTank'
  | 'tankDestroyer'
  | 'assaultGun'
  | 'reconTank'
  | 'amphibiousTank'
  // artillery & support
  | 'fieldArtillery'
  | 'heavyArtillery'
  | 'spArtillery'
  | 'rocketArtillery'
  | 'spRocketArtillery'
  | 'siegeArtillery'
  | 'antiTankGun'
  | 'mobileAntiTank'
  | 'aaGun'
  | 'mobileAA'
  | 'engineers'
  | 'reconUnit'
  | 'supplyUnit'
  // air
  | 'fighter'
  | 'heavyFighter'
  | 'attackAircraft'
  | 'tacBomber'
  | 'stratBomber'
  | 'navalBomber'
  | 'reconAircraft'
  | 'transportAircraft'
  | 'jetFighter'
  // naval
  | 'patrolBoat'
  | 'destroyer'
  | 'lightCruiser'
  | 'heavyCruiser'
  | 'battlecruiser'
  | 'battleship'
  | 'submarine'
  | 'longRangeSub'
  | 'carrier'
  | 'escortCarrier'
  | 'troopTransport'
  // armour (special)
  | 'flameTank'
  // secret weapons (Secret Lab)
  | 'railroadGun'
  | 'rocketFighter'
  | 'flyingBomb'
  | 'rocket'
  | 'nuclearBomber'
  | 'nuclearRocket';

export type BuildingType =
  | 'barracks'
  | 'tankFactory'
  | 'ordnanceFactory'
  | 'aircraftFactory'
  | 'shipyard'
  | 'airfield'
  | 'navalBase'
  | 'industry'
  | 'transport'
  | 'fortifications'
  | 'bunker'
  | 'coastalBattery'
  | 'aaEmplacement'
  | 'recruitment'
  | 'radar'
  | 'propaganda'
  | 'secretLab';

/** Edge type between two neighbouring map nodes. */
export type EdgeType = 'land' | 'sea' | 'embarkation' | 'strait';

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
  /** Victory stars awarded to the owner (10 for eligible major cities, else 0). */
  stars: number;
  /** Landmass id for land cells, water body id for sea cells. */
  island: number;
  /** Extra one-hop crossings (straits) to land cells across narrow water. */
  straits?: number[];
  /** Movement network: roads (land-land), sea lanes (sea-sea), ports (land-sea) and straits. */
  links: number[];
  /** Continent index into MapData.continents (land only, -1 for sea). */
  continent: number;
}

export type Geography = 'random' | 'earth';

export interface MapData {
  seed: number;
  width: number;
  height: number;
  cells: Cell[];
  geography: Geography;
  continents: string[];
}

export interface Unit {
  type: UnitType;
  level: number;
  hp: number;
}

/** Aircraft state machine (spec 08). */
export type AirState = 'grounded' | 'takingOff' | 'outbound' | 'mission' | 'returning' | 'refueling' | 'emergency';

export type ArmyOrder =
  | { kind: 'idle' }
  | { kind: 'move' }
  | { kind: 'attackArmy'; target: number }
  | { kind: 'bombardCell'; cell: number }
  | { kind: 'patrol'; x: number; y: number; r: number }
  | { kind: 'intercept' }
  | { kind: 'airStrike'; targetArmy?: number; targetCell?: number; intercept?: boolean }
  | { kind: 'rebase'; cell: number; carrier?: number }
  | { kind: 'airdrop'; cell: number; transports: number[] };

export type Stance = 'hold' | 'pursue';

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
  /** Additional queued destinations (waypoints) after the current path. */
  waypoints: number[];
  order: ArmyOrder;
  stance: Stance;
  /** Land army currently afloat (implicit landing craft or explicit transport). */
  embarked: boolean;
  /** Fleet id carrying this land army (explicit troop transports). */
  carriedBy?: number;
  /** Ticks left before the army may continue (embarking, landing, upgrading). */
  delay: number;
  /** What the delay is for (UI). */
  busy?: 'embark' | 'land' | 'upgrade' | 'unload';
  /** Pending upgrade completed when the delay ends. */
  upgradeTo?: { index: number; level: number }[];
  /** Tick at which the next combat round may happen for this army. */
  nextRound: number;
  /** Tick at which this army's AA may fire again. */
  aaReady: number;
  /** True while locked in melee. */
  inCombat: boolean;
  /** Air units: home airfield cell (or -1 when on a carrier). */
  base: number;
  /** Air units: carrier fleet id when based at sea. */
  carrier?: number;
  /** Air units: state machine. */
  air?: AirState;
  /** Air units: ticks left in the current timed state (take-off, refuel). */
  airTimer?: number;
  /** Tick of last combat involvement (for UI / healing). */
  lastCombat: number;
  /** Aircraft travelling overland as ground transports (no airfield at the destination). */
  packed?: boolean;
  /** Snapshot only: composition hidden by level-3 bunkers/fortifications; number of units. */
  concealed?: number;
  /** Ticks this army has spent landing (amphibious penalty window). */
  landedAt?: number;
  name?: string;
}

export interface Construction {
  id: number;
  building: BuildingType;
  level: number;
  /** 'build' raises the level; 'repair' restores HP. */
  kind: 'build' | 'repair';
  remaining: number;
  total: number;
  /** Resources spent (for refunds). */
  paid: Partial<Resources>;
}

export interface ProductionItem {
  id: number;
  unit: UnitType;
  level: number;
  facility: BuildingType;
  remaining: number;
  total: number;
  paid: Partial<Resources>;
}

export interface Province {
  id: number;
  owner: number; // -1 = no owner (insurgents / neutral)
  /** Original owner (core). */
  core: number;
  morale: number;
  /** Building levels. */
  buildings: Partial<Record<BuildingType, number>>;
  /** Building hit points (absent = full). */
  bhp: Partial<Record<BuildingType, number>>;
  construction: Construction | null;
  /** Production queue; the first item per facility progresses in parallel. */
  queue: ProductionItem[];
  /** Tick when the province was last captured, for morale/insurgency cooldowns. */
  capturedAt: number;
  /** Tick at which the coastal battery / AA emplacement may fire again. */
  defReady?: number;
}

export interface ResearchJob {
  id: number;
  node: string;
  remaining: number;
  total: number;
  paid: Partial<Resources>;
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
  /** Short code shown on unit markers so colour is never the only cue. */
  code: string;
  /** Human player name, empty for AI-controlled. */
  player: string;
  /** Controlled by the AI right now (AI nation or inactive human). */
  ai: boolean;
  /** Neutral controller: never starts wars, only defends. */
  passive: boolean;
  difficulty: Difficulty;
  capital: number;
  originalCapital: number;
  alive: boolean;
  res: Resources;
  /** Completed research node ids. */
  done: string[];
  /** Highest researched level per unit type (derived from `done`, cached). */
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
  /** Resources whose upkeep cannot be paid (readiness penalty applies). */
  shortage: ResKey[];
  /** Military doctrine (nation-wide bonuses). */
  doctrine?: 'mechanized' | 'defensive' | 'mobilization' | 'industrial';
  /** Explored cells as base64 bitset (fog: unknown vs explored). */
  explored: string;
}

export type Difficulty = 'easy' | 'normal' | 'hard';

export type ProposalKind = 'peace' | 'rightOfWay' | 'sharedVision' | 'nap' | 'coalition' | 'trade';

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
  expiresAt: number;
}

export interface Coalition {
  id: number;
  name: string;
  members: number[];
  leader: number;
  /** Nations invited to join. */
  invites: number[];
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
    | 'coalition'
    | 'spy'
    | 'revolt'
    | 'victory'
    | 'info'
    | 'attacked'
    | 'destroyed'
    | 'aa'
    | 'nuke';
  text: string;
  cell?: number;
  /** Related entity ids (armies). */
  entities?: number[];
}

/** Transient visual effect produced by the simulation (animations never decide damage). */
export interface Fx {
  id: number;
  tick: number;
  kind: 'battle' | 'artillery' | 'flak' | 'airAttack' | 'shipFire' | 'destroyed' | 'bomb' | 'capture' | 'coastal' | 'nuke';
  x: number;
  y: number;
  /** Source position, when the source may be shown. */
  fx?: number;
  fy?: number;
  /** Source/target army ids for visibility filtering. */
  src?: number;
  tgt?: number;
}

export interface ChatMessage {
  id: number;
  tick: number;
  from: number;
  /** -1 = everyone, else a nation id. */
  to: number;
  /** Coalition channel id (to = -1). */
  coalition?: number;
  text: string;
}

export interface MarketState {
  price: Record<Exclude<ResKey, 'money'>, number>;
}

export type SpeedPreset = 'blitz' | 'rapid' | 'standard' | 'extended' | 'marathon';
export type MapSize = 'tiny' | 'small' | 'medium' | 'large' | 'world';

export interface VictoryRules {
  /** Individual star threshold (0 = disabled). */
  starThreshold: number;
  /** Coalition star threshold (0 = disabled). */
  coalitionThreshold: number;
  /** Win by owning every land province (individually or as a coalition). */
  totalConquest: boolean;
  /** Match time limit in game days (0 = none). Highest score wins at the limit. */
  timeLimitDays: number;
  /** Tie rule when several sides qualify with equal score. */
  tieRule: 'lowestId' | 'draw';
}

export interface Features {
  doctrines: boolean;
  espionage: boolean;
  insurgency: boolean;
  market: boolean;
  /** Land armies may board built-in landing craft at any coast. */
  implicitTransports: boolean;
  /** Secret Lab weapons: flying bombs, rockets, rocket fighters, railroad guns and nuclear weapons. */
  secretWeapons: boolean;
}

export interface GameSettings {
  name: string;
  scenario: string;
  seed: number;
  nations: number;
  difficulty: Difficulty;
  mapSize: MapSize;
  /** Random procedural continents or the real Earth. */
  geography: Geography;
  speed: SpeedPreset;
  victory: VictoryRules;
  /** Formal coalitions allowed (false = free-for-all). */
  coalitions: boolean;
  coalitionCap: number;
  features: Features;
  /** Starting resources multiplier and forces preset. */
  startResources: number;
  startForces: 'none' | 'light' | 'standard' | 'heavy';
  /** Unclaimed countries: AI-controlled or neutral (passive). */
  unclaimed: 'ai' | 'neutral';
  /** Hand inactive human nations to the AI (multiplayer). */
  aiTakeover?: boolean;
  /** Maximum human players. */
  playerCap: number;
  /** Guided tutorial match (client shows step-by-step guidance). */
  tutorial?: boolean;
}

export interface CommandRecord {
  cid: string;
  ok: boolean;
  code?: string;
  error?: string;
}

export interface GameState {
  version: number;
  matchId: string;
  settings: GameSettings;
  map: MapData;
  tick: number;
  rng: number;
  nextId: number;
  provinces: (Province | null)[];
  nations: Nation[];
  armies: Army[];
  relations: Relation[][];
  /** rightOfWay[a][b] = a grants b passage (directional). */
  rightOfWay: boolean[][];
  /** sharedVision[a][b] = a shares its intelligence with b (directional). */
  sharedVision: boolean[][];
  /** Non-aggression pacts: 0 none, -1 in force, >0 tick at which a cancelled pact lapses. */
  nap: number[][];
  coalitions: Coalition[];
  proposals: Proposal[];
  events: GameEvent[];
  fx: Fx[];
  chat: ChatMessage[];
  market: MarketState;
  over: boolean;
  winner: { nations: number[]; coalition: number; reason: string; draw?: boolean; tick: number } | null;
  /** Tick at which each pair last changed war status (truce timers). */
  warSince: number[][];
  /** Recently processed command ids per nation (idempotency). */
  cmdSeen: Record<number, CommandRecord[]>;
  /** Player reports (moderation). */
  reports: { tick: number; from: number; against: number; reason: string }[];
}

export type Command = (
  | { type: 'move'; armies: number[]; cell: number; append?: boolean }
  | { type: 'attackArmy'; armies: number[]; target: number }
  | { type: 'bombard'; armies: number[]; target?: number; cell?: number }
  | { type: 'stop'; armies: number[] }
  | { type: 'setStance'; armies: number[]; stance: Stance }
  | { type: 'split'; army: number; units: number[] }
  | { type: 'splitEven'; army: number }
  | { type: 'merge'; armies: number[] }
  | { type: 'disband'; army: number }
  | { type: 'upgrade'; army: number }
  | { type: 'rename'; army: number; name: string }
  | { type: 'patrol'; army: number; x: number; y: number; r?: number }
  | { type: 'intercept'; army: number }
  | { type: 'airStrike'; army: number; targetArmy?: number; targetCell?: number }
  | { type: 'rebase'; army: number; cell?: number; carrier?: number }
  | { type: 'returnBase'; army: number }
  | { type: 'airdrop'; army: number; cell: number }
  | { type: 'embark'; army: number; fleet: number }
  | { type: 'disembark'; army: number; cell: number }
  | { type: 'build'; cell: number; building: BuildingType }
  | { type: 'repair'; cell: number; building: BuildingType }
  | { type: 'demolish'; cell: number; building: BuildingType }
  | { type: 'produce'; cell: number; unit: UnitType; count: number }
  | { type: 'research'; node: string }
  | { type: 'cancelJob'; job: number }
  | { type: 'declareWar'; target: number }
  | { type: 'offerPeace'; target: number }
  | { type: 'grantAccess'; target: number; kind: 'rightOfWay' | 'sharedVision'; grant: boolean }
  | { type: 'propose'; to: number; kind: ProposalKind; trade?: TradeOffer }
  | { type: 'trade'; to: number; give: Partial<Resources>; get: Partial<Resources> }
  | { type: 'respond'; proposal: number; accept: boolean }
  | { type: 'cancelNap'; target: number }
  | { type: 'createCoalition'; name: string }
  | { type: 'invite'; target: number }
  | { type: 'joinCoalition'; coalition: number }
  | { type: 'leaveCoalition' }
  | { type: 'kick'; target: number }
  | { type: 'transferLeadership'; target: number }
  | { type: 'dissolveCoalition' }
  | { type: 'marketBuy'; res: Exclude<ResKey, 'money'>; amount: number }
  | { type: 'marketSell'; res: Exclude<ResKey, 'money'>; amount: number }
  | { type: 'hireSpy' }
  | { type: 'spyAssign'; spy: number; cell: number; mission: Spy['mission'] }
  | { type: 'spyRecall'; spy: number }
  | { type: 'chat'; to: number; coalition?: boolean; text: string }
  | { type: 'report'; against: number; reason: string }
  | { type: 'setDoctrine'; doctrine: string }
) & {
  /** Client-generated unique id: duplicates are not re-applied. */
  cid?: string;
  /** Optimistic protocol/state version check (rejects stale clients after an upgrade). */
  v?: number;
};

export type CommandType = Command['type'];

export interface CommandResult {
  ok: boolean;
  /** Stable machine-readable error code. */
  code?: string;
  /** Human-readable reason. */
  error?: string;
  /** Extra data, e.g. the nation a move would require war with. */
  data?: Record<string, unknown>;
  duplicate?: boolean;
}
