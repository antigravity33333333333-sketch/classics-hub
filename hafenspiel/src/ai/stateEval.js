// @ts-check
/**
 * Strategische Zustandsbewertung für die S-Tier Portus-KI.
 * Bewertet reale SP, Belohnungs-Multiplikatoren, Küsten-Räumung für Pontos,
 * Set-Synergien, Ehrenkarten, Handelshäfen, Bauplätze & Anti-Hoarding.
 */

import { hasCoastalCorbita, hasPlot, hasReachedOrPassed, meetsHonorCondition } from "../engine/engine.js";
import { countDestinationShips, countOpenSeaShips, scorePlayer } from "../engine/scoring.js";

/**
 * Schätzt den Fortschritt der Partie (0.0 = Start, 1.0 = Spielende).
 * @param {any} state
 * @param {any} catalog
 */
export function estimateProgress(state, catalog) {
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
 * Strategische Gesamtbewertung eines Spielzustands aus Sicht von `playerIdx`.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function evaluateState(state, catalog, playerIdx) {
  const p = state.players[playerIdx];
  const sc = scorePlayer(state, catalog, playerIdx);
  const prog = estimateProgress(state, catalog);
  const early = 1 - prog; // 1.0 früh im Spiel, 0.0 am Ende

  // Wenn Spiel vorbei: reiner Punktevorsprung zählt!
  if (state.phase === "game_over") {
    let bestOpp = 0;
    for (let i = 0; i < state.players.length; i++) {
      if (i !== playerIdx) {
        bestOpp = Math.max(bestOpp, scorePlayer(state, catalog, i).total);
      }
    }
    return sc.total * 10 + (sc.total - bestOpp) * 6 + p.resources.gold * 0.2;
  }

  let val = 0;

  // 1. Echte aktuelle Siegpunkte (Basis-Anker)
  val += sc.total * 1.15;

  // 2. Belohnungsleiste-Potenzial (je mehr Gebäude/Schiffe/Amphoren, desto wertvoller!)
  const engineMass = sc.totalBuildings + sc.totalShips + sc.totalAmphorae;
  val += p.rewardLevel * (1.2 + engineMass * 0.18) * early;

  // 3. Schiffe & Pontos auf dem Ostia-Hafenplan (starker Engine-Wert früh im Spiel)
  let totalPontos = 0;
  let totalCorbitae = 0;
  let pontoOnProductive = 0;
  for (let s = 0; s < 6; s++) {
    totalPontos += p.sectors[s].ponto;
    totalCorbitae += p.sectors[s].corbita;
    if (s !== 5) pontoOnProductive += p.sectors[s].ponto;
  }
  val += totalPontos * (16 * early + 5);
  val += pontoOnProductive * 3.5 * early;
  val += totalCorbitae * (3.5 * early + 1);

  // 4. ENTSCHEIDEND: Küsten-Räumung & Seefahrt-Fortschritt!
  const nextShipSlot =
    p.shipbuildingBuilt < catalog.board.shipbuildingTrack.length
      ? catalog.board.shipbuildingTrack[p.shipbuildingBuilt]
      : null;
  const needClearCoast = Boolean(nextShipSlot && nextShipSlot.shipType === "ponto");
  const hasCoastShip = hasCoastalCorbita(state, catalog, playerIdx);

  if (needClearCoast && !hasCoastShip) {
    val += 24 * early + 8; // Ponto ist freigeschaltet!
  } else if (needClearCoast && hasCoastShip) {
    val -= 14 * early; // Starkes Signal: Schiff aus der Küste bewegen!
  }

  const openSea = countOpenSeaShips(state, catalog, playerIdx);
  const destShips = countDestinationShips(state, catalog, playerIdx);
  val += openSea * (9 * early + 4);
  val += destShips * 14;

  // Fortschritt jeder einzelnen Corbita entlang ihrer Route (Tiefe Richtung Übersee & Ziel)
  for (const ship of p.mapShips) {
    const node = catalog.nodesById[ship.nodeId];
    if (!node) continue;
    val += Math.min(8, ship.visited.length) * (2.6 * early + 1.2);
    if (!node.coastal) val += 5.5;
    if (node.kind === "destination") val += 10;
  }

  // 5. Erreichte unbebaute Übersee-Handelshäfen (ermöglichen starke Bauaktionen!)
  let reachableValuablePorts = 0;
  for (const tp of Object.values(state.board.tradePorts)) {
    if (!tp.discs.includes(playerIdx) && hasReachedOrPassed(state, catalog, playerIdx, tp.nodeId)) {
      reachableValuablePorts++;
    }
  }
  val += Math.min(4, reachableValuablePorts) * 4.5 * early;

  // 6. Bauplätze auf dem Ostia-Hafenplan (starke permanente Effekte!)
  const plotWeights = {
    reward_bonus: 4, // Sofort-Belohnung ist schon in rewardLevel
    prod_wheat_stone: 14 * early + 2,
    prod_permit_wood: 13 * early + 2,
    gold_exchange: 11 * early + 2,
    disc_orders: 10 * early + 2,
    disc_building: 9 * early + 2,
    disc_shipbuilding: 9 * early + 2,
    start: 0,
  };
  for (const pid of p.builtPlots) {
    val += plotWeights[pid] || 0;
  }

  // 7. Symbol-Set-Synergie (4er-Sets = 12 SP! Belohne ausgewogenes Sammeln)
  const minSet = Math.min(sc.wild, sc.exotic, sc.nobleGreen, sc.noblePurple);
  const partialSet =
    Math.min(sc.wild, minSet + 1) +
    Math.min(sc.exotic, minSet + 1) +
    Math.min(sc.nobleGreen, minSet + 1) +
    Math.min(sc.noblePurple, minSet + 1) -
    minSet * 4;
  val += partialSet * 3.2; // Starkes Signal für das fehlende Teil im nächsten 12-SP-Set!

  // 8. Ehrenkarten-Fortschritt (12 SP für nur 4 Gold — sofort sichern bevor Gegner sie nehmen!)
  val += p.honors.length * 4.5;
  for (const hId of state.board.honorsAvailable) {
    if (meetsHonorCondition(state, catalog, playerIdx, hId)) {
      val += p.resources.gold >= 4 ? 2.5 : 1.5;
    }
  }

  // 9. Ressourcen mit stark abnehmendem Grenznutzen (ANTI-HOARDING!)
  // Erste 1-5 Einheiten sind wertvoll, darüber hinaus kaum noch Wert → KI gibt Ressourcen aus!
  const resVal = (amt, w) => {
    const first = Math.min(amt, 4) * w;
    const mid = Math.max(0, Math.min(amt - 4, 4)) * (w * 0.45);
    const excess = Math.max(0, amt - 8) * (w * 0.1);
    return first + mid + excess;
  };
  val += resVal(p.resources.wheat, 2.3 * early + 0.6);
  val += resVal(p.resources.stone, 2.1 * early + 0.5);
  val += resVal(p.resources.wood, 2.1 * early + 0.5);
  val += resVal(p.resources.permit, 2.2 * early + 0.6);
  val += resVal(p.resources.gold, 1.9 * early + 0.5);

  // 10. Relativer Vorsprung gegenüber bestem Mitspieler (leicht gewichtet)
  let bestOppSp = 0;
  for (let i = 0; i < state.players.length; i++) {
    if (i !== playerIdx) {
      bestOppSp = Math.max(bestOppSp, scorePlayer(state, catalog, i).total);
    }
  }
  val += (sc.total - bestOppSp) * 0.18;

  return val;
}
