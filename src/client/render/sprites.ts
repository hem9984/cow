// Original procedural silhouettes (spec 02): consistent scale and orientation
// (facing right / top-down for aircraft), drawn with canvas paths — no external
// art. See docs/ASSETS.md for the asset manifest.

import { UNITS } from '../../sim/data/units';
import type { Army, UnitType } from '../../sim/types';

export type SilhouetteId =
  | 'soldier'
  | 'truck'
  | 'lightTank'
  | 'mediumTank'
  | 'heavyTank'
  | 'casemate'
  | 'towedGun'
  | 'rocket'
  | 'aaGun'
  | 'spGun'
  | 'fighter'
  | 'bomber'
  | 'heavyBomber'
  | 'jet'
  | 'smallShip'
  | 'warship'
  | 'capitalShip'
  | 'carrier'
  | 'submarine'
  | 'cargoShip'
  | 'missile'
  | 'railGun';

export const SILHOUETTE_OF: Record<UnitType, SilhouetteId> = {
  militia: 'soldier', infantry: 'soldier', motorized: 'truck', mechanized: 'lightTank', commando: 'soldier', paratrooper: 'soldier', marine: 'soldier', mountainInfantry: 'soldier',
  armoredCar: 'truck', lightTank: 'lightTank', mediumTank: 'mediumTank', heavyTank: 'heavyTank', tankDestroyer: 'casemate', assaultGun: 'casemate', reconTank: 'lightTank', amphibiousTank: 'lightTank',
  fieldArtillery: 'towedGun', heavyArtillery: 'towedGun', spArtillery: 'spGun', rocketArtillery: 'rocket', spRocketArtillery: 'rocket', siegeArtillery: 'towedGun',
  antiTankGun: 'towedGun', mobileAntiTank: 'spGun', aaGun: 'aaGun', mobileAA: 'aaGun', engineers: 'soldier', reconUnit: 'truck', supplyUnit: 'truck',
  fighter: 'fighter', heavyFighter: 'fighter', attackAircraft: 'fighter', tacBomber: 'bomber', stratBomber: 'heavyBomber', navalBomber: 'bomber', reconAircraft: 'fighter', transportAircraft: 'bomber', jetFighter: 'jet',
  patrolBoat: 'smallShip', destroyer: 'warship', lightCruiser: 'warship', heavyCruiser: 'capitalShip', battlecruiser: 'capitalShip', battleship: 'capitalShip', submarine: 'submarine', longRangeSub: 'submarine',
  carrier: 'carrier', escortCarrier: 'carrier', troopTransport: 'cargoShip',
  flameTank: 'mediumTank', railroadGun: 'railGun', rocketFighter: 'jet', flyingBomb: 'missile', rocket: 'missile', nuclearBomber: 'heavyBomber', nuclearRocket: 'missile',
};

function dominantType(a: Army): UnitType {
  const counts = new Map<UnitType, number>();
  for (const u of a.units) counts.set(u.type, (counts.get(u.type) ?? 0) + UNITS[u.type].hp);
  let best: UnitType = a.units[0]?.type ?? 'infantry';
  let bv = -1;
  for (const [t, v] of counts) if (v > bv) ((bv = v), (best = t));
  return best;
}

/** Draw the silhouette for an army's dominant unit inside a box. */
export function drawSilhouette(ctx: CanvasRenderingContext2D, a: Army, x: number, y: number, w: number, h: number): void {
  drawSilhouetteId(ctx, a.embarked ? 'cargoShip' : SILHOUETTE_OF[dominantType(a)], x, y, w, h);
}

export function drawSilhouetteId(ctx: CanvasRenderingContext2D, id: SilhouetteId, x: number, y: number, w: number, h: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 20, h / 12);
  ctx.fillStyle = '#1d1f1b';
  ctx.strokeStyle = '#1d1f1b';
  ctx.lineWidth = 1;
  ctx.lineCap = 'round';
  const P = (pts: number[]) => {
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.closePath();
    ctx.fill();
  };
  const L = (x0: number, y0: number, x1: number, y1: number, lw = 1) => {
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  };
  const C = (cx: number, cy: number, r: number) => {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  };
  const tracks = (x0: number, x1: number) => {
    ctx.beginPath();
    ctx.ellipse((x0 + x1) / 2, 9.3, (x1 - x0) / 2, 1.7, 0, 0, Math.PI * 2);
    ctx.fill();
  };
  switch (id) {
    case 'soldier':
      C(10, 2.6, 1.6); // helmet
      P([8.6, 4, 11.4, 4, 12, 8, 11, 8, 11.3, 11.5, 10.2, 11.5, 10, 8.6, 9.6, 11.5, 8.5, 11.5, 8.9, 8, 8, 8]);
      L(11.6, 5, 16, 1.8, 0.9); // rifle
      break;
    case 'truck':
      P([3, 4, 12, 4, 12, 8, 3, 8]);
      P([12, 5, 15, 5, 17, 7, 17, 8, 12, 8]);
      C(5.5, 9, 1.4);
      C(14.5, 9, 1.4);
      break;
    case 'lightTank':
      tracks(3.5, 16.5);
      P([4, 6, 16, 6, 15, 8, 5, 8]);
      P([8, 3.8, 12, 3.8, 12.5, 6, 7.5, 6]);
      L(12, 4.8, 17, 4.8, 0.8);
      break;
    case 'mediumTank':
      tracks(2.5, 17.5);
      P([3, 5.8, 17, 5.8, 16, 8, 4, 8]);
      P([7, 3.2, 12.5, 3.2, 13.5, 5.8, 6.5, 5.8]);
      L(13, 4.3, 19, 4.3, 1);
      break;
    case 'heavyTank':
      tracks(1.5, 18.5);
      P([2, 5.2, 18, 5.2, 17.5, 8, 2.5, 8]);
      P([6, 2.4, 13, 2.4, 14, 5.2, 5.5, 5.2]);
      L(13.5, 3.6, 19.8, 3.6, 1.3);
      break;
    case 'casemate':
      tracks(2.5, 17.5);
      P([3, 4, 13, 4, 17, 6, 16, 8, 4, 8]);
      L(15, 5, 19.8, 5, 1.2);
      break;
    case 'towedGun':
      C(7, 9, 2.2);
      P([4, 8, 11, 6.5, 11.5, 7.6, 5, 9.2]);
      L(10, 6.8, 18.5, 3.2, 1.1);
      L(5, 9, 1, 10.5, 0.8);
      break;
    case 'rocket':
      C(6, 9.4, 1.5);
      C(14, 9.4, 1.5);
      P([3, 7, 17, 7, 17, 8.5, 3, 8.5]);
      ctx.save();
      ctx.translate(10, 6);
      ctx.rotate(-0.45);
      for (let i = 0; i < 3; i++) ctx.fillRect(-5, -2.4 + i * 1.3, 10, 0.9);
      ctx.restore();
      break;
    case 'aaGun':
      C(6, 9.4, 1.5);
      C(14, 9.4, 1.5);
      P([4, 7.5, 16, 7.5, 15, 9, 5, 9]);
      P([8.5, 5.5, 11.5, 5.5, 11.5, 7.5, 8.5, 7.5]);
      L(10.5, 6, 15.5, 0.6, 0.9);
      L(9.5, 6, 14.5, 0.6, 0.9);
      break;
    case 'spGun':
      tracks(3, 17);
      P([3.5, 5, 13, 4, 16, 6, 16, 8, 4, 8]);
      L(12, 4.8, 19, 2.2, 1.1);
      break;
    case 'fighter':
      P([2, 6, 6, 5.3, 13, 5.3, 18, 6, 13, 6.7, 6, 6.7]);
      P([8, 5.5, 10.5, 0.8, 12, 0.8, 11.5, 5.5]);
      P([8, 6.5, 11.5, 6.5, 12, 11.2, 10.5, 11.2]);
      P([2.5, 5.8, 1, 3.6, 1.8, 3.6, 4, 5.6]);
      P([2.5, 6.2, 1, 8.4, 1.8, 8.4, 4, 6.4]);
      break;
    case 'jet':
      P([2, 6, 16, 5.4, 19, 6, 16, 6.6]);
      P([7, 5.6, 13, 1, 14, 1, 12, 5.6]);
      P([7, 6.4, 12, 6.4, 14, 11, 13, 11]);
      break;
    case 'bomber':
      P([2, 6, 6, 5.2, 14, 5.2, 18, 6, 14, 6.8, 6, 6.8]);
      P([7, 5.4, 10, 0.4, 12, 0.4, 12, 5.4]);
      P([7, 6.6, 12, 6.6, 12, 11.6, 10, 11.6]);
      C(10.5, 3, 0.9);
      C(10.5, 9, 0.9);
      break;
    case 'heavyBomber':
      P([1, 6, 5, 5, 15, 5, 19, 6, 15, 7, 5, 7]);
      P([6.5, 5.2, 9, 0, 12.5, 0, 12.5, 5.2]);
      P([6.5, 6.8, 12.5, 6.8, 12.5, 12, 9, 12]);
      for (const yy of [1.6, 3.4, 8.6, 10.4]) C(11, yy, 0.8);
      break;
    case 'smallShip':
      P([3, 7, 17, 7, 15.5, 9.5, 4.5, 9.5]);
      P([8, 5, 12, 5, 12, 7, 8, 7]);
      break;
    case 'warship':
      P([1, 7, 19, 7, 17, 9.5, 3, 9.5]);
      P([7, 4.5, 12, 4.5, 12, 7, 7, 7]);
      L(9.5, 4.5, 9.5, 2, 0.6);
      L(13.5, 6.6, 17, 6.2, 0.7);
      break;
    case 'capitalShip':
      P([0.5, 6.5, 19.5, 6.5, 17.5, 9.8, 2.5, 9.8]);
      P([7, 3.5, 12.5, 3.5, 12.5, 6.5, 7, 6.5]);
      L(9.8, 3.5, 9.8, 1, 0.7);
      P([3, 5.6, 5.5, 5.6, 5.5, 6.5, 3, 6.5]);
      P([14, 5.6, 16.5, 5.6, 16.5, 6.5, 14, 6.5]);
      L(16, 5.9, 19, 5.4, 0.7);
      L(4, 5.9, 1, 5.4, 0.7);
      break;
    case 'carrier':
      P([0.5, 6.2, 19.5, 6.2, 17.5, 9.8, 2.5, 9.8]);
      P([0, 5.4, 20, 5.4, 20, 6.4, 0, 6.4]);
      P([13, 3, 15, 3, 15, 5.4, 13, 5.4]);
      break;
    case 'submarine':
      P([2, 7.5, 16, 7.5, 18.5, 8.5, 16, 9.5, 2, 9.5, 1, 8.5]);
      P([8, 5.5, 11, 5.5, 11.5, 7.5, 7.5, 7.5]);
      L(9.5, 5.5, 9.5, 3.5, 0.5);
      break;
    case 'missile':
      P([2, 5.3, 15, 5.3, 19, 6, 15, 6.7, 2, 6.7]);
      P([3, 5.3, 1, 3, 3.5, 3, 5, 5.3]);
      P([3, 6.7, 1, 9, 3.5, 9, 5, 6.7]);
      break;
    case 'railGun':
      P([1, 8, 19, 8, 19, 9.2, 1, 9.2]);
      for (const x of [3, 7, 13, 17]) C(x, 10, 1.1);
      P([4, 5.5, 14, 5.5, 14, 8, 4, 8]);
      L(12, 6, 19.8, 1.5, 1.4);
      break;
    case 'cargoShip':
      P([1.5, 7, 18.5, 7, 17, 9.8, 3, 9.8]);
      P([3, 4.5, 8, 4.5, 8, 7, 3, 7]);
      P([9, 5, 14, 5, 14, 7, 9, 7]);
      P([15, 3.5, 17, 3.5, 17, 7, 15, 7]);
      break;
  }
  ctx.restore();
}
