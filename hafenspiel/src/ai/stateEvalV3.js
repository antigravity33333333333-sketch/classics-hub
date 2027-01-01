// @ts-check
/**
 * V3 Hybrid-Zustandsbewertung (Bot: Schwer V3):
 * Kombiniert evolutionär optimierte Domänengewichte + trainiertes Residual-MLP (28→24→12→1).
 */

import { hasCoastalCorbita, hasReachedOrPassed, meetsHonorCondition } from "../engine/engine.js";
import { countDestinationShips, countOpenSeaShips, getOwnedPortTiles, scorePlayer } from "../engine/scoring.js";
import { extractFeatures, mlpForward } from "./mlpEval.js";
import { EVOLVED_WEIGHTS, EVOLVED_WEIGHTS_MP, MLP_WEIGHTS } from "./v3Weights.js";

/**
 * Wählt automatisch das passende Gewichtsset (2P vs. 3–4P).
 * @param {any} state
 * @param {any} [override]
 */
export function selectV3Weights(state, override = null) {
  if (override) return override;
  return state.players.length >= 3 ? EVOLVED_WEIGHTS_MP : EVOLVED_WEIGHTS;
}

/**
 * @param {any} state
 * @param {any} catalog
 */
function estimateProgressV3(state, catalog) {
  if (state.endTriggered || state.phase === "game_over") return 1.0;
  const maxAmph = state.players.length * 7;
  const amphProg = 1 - state.amphoraSupply / Math.max(1, maxAmph);
  let maxTrack = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    maxTrack = Math.max(
      maxTrack,
      p.rewardLevel / 12,
      p.constructionBuilt / catalog.board.constructionTrack.length,
      p.shipbuildingBuilt / catalog.board.shipbuildingTrack.length,
      countDestinationShips(state, catalog, i) / 3
    );
  }
  return Math.min(1, Math.max(amphProg, maxTrack));
}

/**
 * @param {any} state
 * @param {number} playerIdx
 */
function computeEngineMultipliers(state, playerIdx) {
  const mult = { building: 0, ship: 0, amphora: 0, set: 0, open_sea_ship: 0 };
  for (const port of getOwnedPortTiles(state, playerIdx)) {
    if (port.kind === "endgame_sp_per" && mult[port.per] !== undefined) {
      mult[port.per] += port.sp;
    }
  }
  for (const dest of state.board.destinations) {
    const idx = dest.arrivals.indexOf(playerIdx);
    if (idx !== -1 && dest.tile.kind === "endgame_sp_per" && mult[dest.tile.per] !== undefined) {
      mult[dest.tile.per] += idx === 0 ? dest.tile.first : dest.tile.other;
    }
  }
  return mult;
}

/**
 * Parameterisierte Basis-Bewertung (für Evolution & Hybrid-Inferenz).
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {typeof EVOLVED_WEIGHTS} [w]
 * @param {any} [preSc]
 */
export function evaluateBaseV3(state, catalog, playerIdx, w = EVOLVED_WEIGHTS, preSc = null) {
  const p = state.players[playerIdx];
  const sc = preSc || scorePlayer(state, catalog, playerIdx);
  const prog = estimateProgressV3(state, catalog);
  const isMP = state.players.length >= 3;
  // Im 3–4-Spieler-Spiel leeren 2–3 Gegner den Amphoren-Vorrat viel schneller → echte Restzüge schätzen!
  const estTurnsLeft = state.endTriggered
    ? 1
    : Math.max(1, state.amphoraSupply / (state.players.length * 0.85));
  const early = isMP
    ? Math.min(1 - prog, Math.max(0, Math.min(1, (estTurnsLeft - 1.5) / 6.5)))
    : 1 - prog;

  let bestOppSp = 0;
  for (let i = 0; i < state.players.length; i++) {
    if (i !== playerIdx) {
      bestOppSp = Math.max(bestOppSp, scorePlayer(state, catalog, i).total);
    }
  }

  if (state.phase === "game_over") {
    const margin = sc.total - bestOppSp;
    return sc.total * 12 + margin * 8 + (margin > 0 ? 500 : 0) + p.resources.gold * 0.15;
  }

  let val = 0;

  // 1. Echte aktuelle SP
  val += sc.total * (w.spBase + prog * w.spProg);

  // 2. Belohnungsleiste bis Stufe 12
  const engineMass = sc.totalBuildings + sc.totalShips + sc.totalAmphorae;
  const projectedMass = Math.max(engineMass, 16 + prog * 6);
  val += p.rewardLevel * (w.rewardBase + projectedMass * w.rewardMass) * (w.rewardLateFloor + (1 - w.rewardLateFloor) * early);
  if (p.rewardLevel >= 9) val += (p.rewardLevel - 8) * (projectedMass * w.rewardHighBoost);
  if (p.rewardLevel === 11) val += projectedMass * w.reward11Bonus;
  if (p.rewardLevel === 12) val += w.reward12Bonus;

  // 3. Dynamische Board-Synergie
  const mult = computeEngineMultipliers(state, playerIdx);
  if (p.constructionBuilt >= 4) val += (p.constructionBuilt - 3) * (w.trackConstHigh + mult.building * 0.9);
  if (p.constructionBuilt === 6) val += w.trackTopReady;
  if (p.shipbuildingBuilt >= 5) val += (p.shipbuildingBuilt - 4) * (w.trackShipHigh + mult.ship * 0.9);
  if (p.shipbuildingBuilt === 7) val += w.trackTopReady;
  val += sc.totalAmphorae * (w.amphoraScale + mult.amphora * 0.65) * (0.35 + 0.65 * early);

  // 4. Mancala-Flotte & Pontos
  let totalPontos = 0;
  let totalCorbitae = 0;
  let pontoOnProductive = 0;
  let activeSectors = 0;
  for (let s = 0; s < 6; s++) {
    const cnt = p.sectors[s].corbita + p.sectors[s].ponto;
    if (cnt > 0) activeSectors++;
    totalPontos += p.sectors[s].ponto;
    totalCorbitae += p.sectors[s].corbita;
    if (s !== 5) pontoOnProductive += p.sectors[s].ponto;
  }
  val += totalPontos * (w.pontoEarly * early + w.pontoBase);
  val += pontoOnProductive * w.pontoProd * early;
  val += totalCorbitae * (3.2 * early + 0.8);
  val += Math.min(5, activeSectors) * 1.4 * early;
  if (p.sectors[5].corbita >= 1 && p.sectors[5].corbita <= 2) val += 2.2 * early;

  // 5. Küsten-Räumung & Seefahrt
  const nextShipSlot =
    p.shipbuildingBuilt < catalog.board.shipbuildingTrack.length
      ? catalog.board.shipbuildingTrack[p.shipbuildingBuilt]
      : null;
  const needClearCoast = Boolean(nextShipSlot && nextShipSlot.shipType === "ponto");
  const hasCoastShip = hasCoastalCorbita(state, catalog, playerIdx);

  if (needClearCoast && !hasCoastShip) val += w.coastClear * early + 8;
  else if (needClearCoast && hasCoastShip) val -= w.coastBlockPen * early;

  const openSea = countOpenSeaShips(state, catalog, playerIdx);
  const destShips = countDestinationShips(state, catalog, playerIdx);
  val += openSea * (w.openSeaEarly * early + 3.5 + mult.open_sea_ship * 0.7);
  val += destShips * (w.destBase + prog * 4);

  for (const ship of p.mapShips) {
    const node = catalog.nodesById[ship.nodeId];
    if (!node) continue;
    val += Math.min(8, ship.visited.length) * (2.5 * early + 1.1);
    if (!node.coastal) val += 5.5;
    if (node.kind === "destination") {
      const destState = state.board.destinations.find((d) => d.nodeId === node.id);
      const isFirst = destState && destState.arrivals[0] === playerIdx;
      val += isFirst ? w.destFirst : 8;
    }
  }

  // 6. Übersee-Handelshäfen
  let portAccessScore = 0;
  for (const tp of Object.values(state.board.tradePorts)) {
    if (!tp.discs.includes(playerIdx) && hasReachedOrPassed(state, catalog, playerIdx, tp.nodeId)) {
      let pv = 4.0;
      if (tp.tile.kind === "endgame_sp_per" || tp.tile.kind === "endgame_symbol") pv = 6.2;
      else if (tp.tile.kind === "instant") pv = 5.5;
      portAccessScore += pv;
    }
  }
  val += Math.min(w.portAccessCap, portAccessScore) * (0.35 + 0.65 * early);

  // 7. Bauplätze
  const ps = w.plotProdScale;
  const plotWeights = {
    reward_bonus: 4,
    prod_wheat_stone: 16 * ps * early + 2,
    prod_permit_wood: 14.5 * ps * early + 2,
    gold_exchange: 12 * ps * early + 2,
    disc_orders: 12 * ps * early + 2.5,
    disc_building: 10.5 * ps * early + 2,
    disc_shipbuilding: 10 * ps * early + 2,
    start: 0,
  };
  for (const pid of p.builtPlots) val += plotWeights[pid] || 0;

  // 8. 4er-Sets
  const setSpVal = 12 + mult.set;
  const minSet = Math.min(sc.wild, sc.exotic, sc.nobleGreen, sc.noblePurple);
  const partialNext =
    Math.min(sc.wild, minSet + 1) +
    Math.min(sc.exotic, minSet + 1) +
    Math.min(sc.nobleGreen, minSet + 1) +
    Math.min(sc.noblePurple, minSet + 1) -
    minSet * 4;
  const partialNext2 =
    Math.min(sc.wild, minSet + 2) +
    Math.min(sc.exotic, minSet + 2) +
    Math.min(sc.nobleGreen, minSet + 2) +
    Math.min(sc.noblePurple, minSet + 2) -
    (minSet * 4 + partialNext);
  val += partialNext * (setSpVal * w.setPartial1) + partialNext2 * (setSpVal * w.setPartial2);

  // 9. Ehrenkarten (inkl. 3-Gegner-Bedrohungsradar im 3–4P-Spiel!)
  val += p.honors.length * w.honorLockIn;
  for (const hId of state.board.honorsAvailable) {
    if (meetsHonorCondition(state, catalog, playerIdx, hId)) {
      let oppThreat = 0;
      if (isMP) {
        for (let i = 0; i < state.players.length; i++) {
          if (i !== playerIdx && state.players[i].resources.gold >= 2 && meetsHonorCondition(state, catalog, i, hId)) {
            oppThreat++;
          }
        }
      }
      // Wenn ein Gegner die Ehrenkarte wegschnappen kann, ist Liegenlassen gefährlich → lieber sofort sichern!
      val += (p.resources.gold >= 4 ? 2.0 : 1.2) - oppThreat * 1.8;
    }
  }

  // 10. Ressourcen (Anti-Hoarding)
  const resVal = (amt, wt) => {
    const first = Math.min(amt, 4) * wt;
    const mid = Math.max(0, Math.min(amt - 4, 4)) * (wt * 0.48);
    const excess = Math.max(0, amt - 8) * (wt * 0.12);
    return first + mid + excess;
  };
  const resScale = state.endTriggered ? 0.25 : 1.0;
  val += resVal(p.resources.wheat, (2.5 * early + 0.7) * resScale);
  val += resVal(p.resources.stone, (2.3 * early + 0.6) * resScale);
  val += resVal(p.resources.wood, (2.1 * early + 0.5) * resScale);
  val += resVal(p.resources.permit, (2.2 * early + 0.6) * resScale);
  val += resVal(p.resources.gold, (2.0 * early + 0.6) * resScale);

  // 11. Vorsprung & Endgame-Tempo
  const lead = sc.total - bestOppSp;
  val += lead * (w.leadWeight + prog * 0.22);
  if (state.endTriggered && lead < 20 && p.rewardLevel < 12) {
    val -= w.prematureEndPen;
  }

  return val;
}

/**
 * Vollständige Hybrid-Bewertung V3: Evolutionäre Basis + trainiertes Residual-MLP!
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {typeof EVOLVED_WEIGHTS} [weightsOverride]
 * @param {any} [mlpOverride]
 */
export function evaluateStateV3(state, catalog, playerIdx, weightsOverride = null, mlpOverride = MLP_WEIGHTS) {
  const sc = scorePlayer(state, catalog, playerIdx);
  const w = selectV3Weights(state, weightsOverride);
  const base = evaluateBaseV3(state, catalog, playerIdx, w, sc);
  if (state.phase === "game_over" || !mlpOverride || !mlpOverride.scale) return base;
  const feats = extractFeatures(state, catalog, playerIdx, sc);
  return base + mlpForward(feats, mlpOverride);
}
