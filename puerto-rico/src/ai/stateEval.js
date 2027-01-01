// Domänen-Heuristik für Puerto Rico 1897 (V1 / V2 / V3).
import {
  countOccupiedQuarries,
  countPlayerGoods,
  countPlayerWorkers,
  hasActiveBuilding,
  scoreExpandedBonus,
} from '../engine/scoring.js';
import { computeProduction, GOOD_PRICE, GOODS, getBuildingSlotsUsed } from '../engine/engine.js';

export const DEFAULT_WEIGHTS = {
  vpToken: 3.6,
  buildingVp: 3.2,
  expandedBonus: 2.9,
  coin: 0.95,
  goodsVal: 0.55,
  prodCorn: 2.1,
  prodFruit: 2.2,
  prodSugar: 2.6,
  prodTobacco: 3.0,
  prodCoffee: 3.3,
  quarryActive: 2.4,
  quarryIdle: 1.0,
  worker: 1.05,
  estateIdle: 0.55,
  activeMarketSmall: 1.8,
  activeMarketLarge: 3.0,
  activeOffice: 2.1,
  activeFactory: 3.4,
  activeHarbor: 3.8,
  activeWharf: 4.2,
  activeSchool: 2.7,
  activeHospital: 1.9,
  activeHacienda: 1.6,
  activeWarehouse: 1.7,
  oppPenalty: 0.35,
};

export function evaluatePlayer(player, state, catalog, w = DEFAULT_WEIGHTS) {
  let score = 0;
  score += (player.vpTokens || 0) * w.vpToken;
  score += (player.coins || 0) * w.coin;
  score += countPlayerWorkers(player) * w.worker;

  // Waren im Lager
  for (const g of GOODS) {
    const cnt = player.goods[g] || 0;
    if (cnt > 0) score += cnt * (0.9 + GOOD_PRICE[g] * 0.25) * w.goodsVal;
  }

  // Gebäude
  for (const b of player.buildings) {
    const def = catalog.buildings[b.id];
    if (!def) continue;
    score += def.vp * w.buildingVp;
    if (def.size === 2 && b.workers > 0) {
      score += scoreExpandedBonus(player, catalog, b.id) * w.expandedBonus;
    }
    if (b.workers > 0) {
      if (b.id === 'smallMarket') score += w.activeMarketSmall;
      else if (b.id === 'largeMarket') score += w.activeMarketLarge;
      else if (b.id === 'office') score += w.activeOffice;
      else if (b.id === 'factory') score += w.activeFactory;
      else if (b.id === 'harbor') score += w.activeHarbor;
      else if (b.id === 'wharf') score += w.activeWharf;
      else if (b.id === 'school') score += w.activeSchool;
      else if (b.id === 'hospital') score += w.activeHospital;
      else if (b.id === 'hacienda') score += w.activeHacienda;
      else if (b.id === 'smallWarehouse') score += w.activeWarehouse;
      else if (b.id === 'largeWarehouse') score += w.activeWarehouse * 1.4;
    }
  }

  // Steinbrüche & Plantagen
  const occQ = countOccupiedQuarries(player);
  const totalQ = player.estates.filter((e) => e.type === 'quarry').length;
  score += occQ * w.quarryActive + (totalQ - occQ) * w.quarryIdle;

  const idleEst = player.estates.filter((e) => e.type !== 'quarry' && e.workers === 0).length;
  score += idleEst * w.estateIdle;

  // Produktionskraft
  const prod = computeProduction(player, catalog);
  score += prod.corn * w.prodCorn;
  score += prod.fruit * w.prodFruit;
  score += prod.sugar * w.prodSugar;
  score += prod.tobacco * w.prodTobacco;
  score += prod.coffee * w.prodCoffee;

  // Tempo-Bonus bei fast voller Stadt
  const used = getBuildingSlotsUsed(player, catalog);
  if (used >= 10) score += (used - 9) * 1.2;

  return score;
}

export function evaluateState(state, catalog, playerId, w = DEFAULT_WEIGHTS) {
  if (state.phase === 'game_over' && state.standings) {
    const me = state.standings.find((r) => r.playerId === playerId);
    const bestOpp = Math.max(...state.standings.filter((r) => r.playerId !== playerId).map((r) => r.total));
    const margin = me.total - bestOpp;
    return me.rank === 1 ? 10000 + margin * 20 : -10000 + margin * 20;
  }
  const myScore = evaluatePlayer(state.players[playerId], state, catalog, w);
  let maxOpp = -Infinity;
  let sumOpp = 0;
  let oppCount = 0;
  for (const p of state.players) {
    if (p.id === playerId) continue;
    const sc = evaluatePlayer(p, state, catalog, w);
    if (sc > maxOpp) maxOpp = sc;
    sumOpp += sc;
    oppCount++;
  }
  const oppRef = oppCount === 1 ? maxOpp : (maxOpp * 0.65 + (sumOpp / oppCount) * 0.35);
  return myScore - oppRef * w.oppPenalty;
}
