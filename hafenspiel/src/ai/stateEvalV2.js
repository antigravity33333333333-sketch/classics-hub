// @ts-check
/**
 * V2 Großmeister-Zustandsbewertung für Hafenspiel (Portus / Ostia).
 * Verbesserungen gegenüber V1:
 * - Durchgehende Belohnungsleisten-Skalierung bis Stufe 12 (inkl. +2-Sprung bei Stufe 12!)
 * - Dynamische Board-Synergie (liest echte Zielhäfen & Handelshafen-Multiplikatoren des Spiels)
 * - Gezielte 3./4.-Set-Jagd auf das exakte Engpass-Symbol
 * - Erstankunfts-Rennen auf Zielhäfen & Ehrenkarten-Sicherung
 * - Endgame-Tempo-Steuerung & Mancala-Rad-Qualität
 */

import { hasCoastalCorbita, hasPlot, hasReachedOrPassed, meetsHonorCondition } from "../engine/engine.js";
import { countDestinationShips, countOpenSeaShips, getOwnedPortTiles, scorePlayer } from "../engine/scoring.js";

/**
 * Schätzt den Fortschritt der Partie (0.0 = Start, 1.0 = Spielende).
 * @param {any} state
 * @param {any} catalog
 */
export function estimateProgressV2(state, catalog) {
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
 * Berechnet die dynamischen Multiplikatoren (SP pro Gebäude / Schiff / Amphore / Set)
 * auf Basis des aktuellen Boards (eigene Häfen + erreichte Zielhäfen).
 * @param {any} state
 * @param {number} playerIdx
 */
function computeEngineMultipliers(state, playerIdx) {
  const mult = { building: 0, ship: 0, amphora: 0, set: 0, open_sea_ship: 0 };
  const ownedPorts = getOwnedPortTiles(state, playerIdx);
  for (const port of ownedPorts) {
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
 * Großmeister-Bewertung eines Spielzustands aus Sicht von `playerIdx`.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function evaluateStateV2(state, catalog, playerIdx) {
  const p = state.players[playerIdx];
  const sc = scorePlayer(state, catalog, playerIdx);
  const prog = estimateProgressV2(state, catalog);
  const early = 1 - prog;

  let bestOppSp = 0;
  for (let i = 0; i < state.players.length; i++) {
    if (i !== playerIdx) {
      bestOppSp = Math.max(bestOppSp, scorePlayer(state, catalog, i).total);
    }
  }

  // Spielende: reine SP + Siegmargin zählen maximal
  if (state.phase === "game_over") {
    const margin = sc.total - bestOppSp;
    return sc.total * 12 + margin * 8 + (margin > 0 ? 500 : 0) + p.resources.gold * 0.15;
  }

  let val = 0;

  // 1. Echte aktuelle Siegpunkte (starker Kern-Anker, wächst im Endgame)
  val += sc.total * (1.18 + prog * 0.22);

  // 2. BELOHNUNGSLEISTE BIS STUFE 12! (Das Herzstück von 280–360+ SP in Portus!)
  // Jeder Schritt Richtung Stufe 12 bringt im Schnitt +9–10 SP (Stufe 12 = +2 auf ALLE Symbole!)
  const engineMass = sc.totalBuildings + sc.totalShips + sc.totalAmphorae;
  const projectedMass = Math.max(engineMass, 16 + prog * 6);
  // Stetiger Fortschrittswert bis Stufe 12 (kompensiert die "flachen" Zwischenstufen 1, 3, 4, 6, 7, 9, 11)
  val += p.rewardLevel * (3.2 + projectedMass * 0.24) * (0.55 + 0.45 * early);
  // Zusätzlicher Schub kurz vor den großen Schwellen (8, 10, 12)
  if (p.rewardLevel >= 9) val += (p.rewardLevel - 8) * (projectedMass * 0.22);
  if (p.rewardLevel === 11) val += projectedMass * 1.1; // 1 Schritt vor +45 SP!
  if (p.rewardLevel === 12) val += 22;

  // 3. Dynamische Board-Synergie (Gebäude / Schiffe / Amphoren-Multiplikatoren)
  const mult = computeEngineMultipliers(state, playerIdx);
  // Leisten-Spitzenplätze (Slot 5/+1, 7/+2 Bau; Slot 6/+1, 8/+2 Schiff) gezielt ansteuern!
  if (p.constructionBuilt >= 4) val += (p.constructionBuilt - 3) * (4.2 + mult.building * 0.9);
  if (p.constructionBuilt === 6) val += 14; // 1 Schritt vor Slot 7 (+2 Belohnung!)
  if (p.shipbuildingBuilt >= 5) val += (p.shipbuildingBuilt - 4) * (3.8 + mult.ship * 0.9);
  if (p.shipbuildingBuilt === 7) val += 14; // 1 Schritt vor Slot 8 (+2 Belohnung!)

  // Amphoren-Skalierung (bei hoher Belohnung stark, aber nicht blind Vorrat bei niedriger Belohnung leeren!)
  val += sc.totalAmphorae * (0.9 + mult.amphora * 0.65) * (0.35 + 0.65 * early);

  // 4. Schiffe & Pontos auf dem Ostia-Hafenplan (Mancala-Engine)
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
  val += totalPontos * (17 * early + 5.5);
  val += pontoOnProductive * 4.0 * early;
  val += totalCorbitae * (3.2 * early + 0.8);
  // Mancala-Flexibilität: mindestens 3–4 besetzte Sektoren + Corbitae in F (Verwaltung) für Doppelzüge!
  val += Math.min(5, activeSectors) * 1.4 * early;
  if (p.sectors[5].corbita >= 1 && p.sectors[5].corbita <= 2) {
    val += 2.2 * early;
  }

  // 5. KÜSTEN-RÄUMUNG & SEEFAHRT-FORTSCHRITT (Zielhäfen-Erstankunfts-Rennen!)
  const nextShipSlot =
    p.shipbuildingBuilt < catalog.board.shipbuildingTrack.length
      ? catalog.board.shipbuildingTrack[p.shipbuildingBuilt]
      : null;
  const needClearCoast = Boolean(nextShipSlot && nextShipSlot.shipType === "ponto");
  const hasCoastShip = hasCoastalCorbita(state, catalog, playerIdx);

  if (needClearCoast && !hasCoastShip) {
    val += 26 * early + 8;
  } else if (needClearCoast && hasCoastShip) {
    val -= 16 * early;
  }

  const openSea = countOpenSeaShips(state, catalog, playerIdx);
  const destShips = countDestinationShips(state, catalog, playerIdx);
  val += openSea * (8.5 * early + 3.5 + mult.open_sea_ship * 0.7);
  val += destShips * (14 + prog * 4);

  // Routentiefe & Erstankunfts-Bonus auf unbesetzten Zielhäfen
  for (const ship of p.mapShips) {
    const node = catalog.nodesById[ship.nodeId];
    if (!node) continue;
    val += Math.min(8, ship.visited.length) * (2.5 * early + 1.1);
    if (!node.coastal) val += 5.5;
    if (node.kind === "destination") {
      const destState = state.board.destinations.find((d) => d.nodeId === node.id);
      const isFirst = destState && destState.arrivals[0] === playerIdx;
      val += isFirst ? 13 : 8;
    }
  }

  // 6. Erreichte unbebaute Übersee-Handelshäfen (insb. Multiplikator- & Sofort-Häfen!)
  let portAccessScore = 0;
  for (const tp of Object.values(state.board.tradePorts)) {
    if (!tp.discs.includes(playerIdx) && hasReachedOrPassed(state, catalog, playerIdx, tp.nodeId)) {
      let pv = 4.0;
      if (tp.tile.kind === "endgame_sp_per" || tp.tile.kind === "endgame_symbol") pv = 6.2;
      else if (tp.tile.kind === "instant") pv = 5.5;
      portAccessScore += pv;
    }
  }
  val += Math.min(24, portAccessScore) * (0.35 + 0.65 * early);

  // 7. Bauplätze auf dem Ostia-Hafenplan (frühe Produktions- & Rabatt-Engine!)
  const plotWeights = {
    reward_bonus: 4, // Sofort-+1 Belohnung steckt schon in rewardLevel
    prod_wheat_stone: 16 * early + 2,
    prod_permit_wood: 14.5 * early + 2,
    gold_exchange: 12 * early + 2,
    disc_orders: 12 * early + 2.5,
    disc_building: 10.5 * early + 2,
    disc_shipbuilding: 10 * early + 2,
    start: 0,
  };
  for (const pid of p.builtPlots) {
    val += plotWeights[pid] || 0;
  }

  // 8. ENGPASS-BASIERTE 4er-SET-JAGD (12 SP pro Set + evtl. Set-Handelshafen!)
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
  val += partialNext * (setSpVal * 0.34) + partialNext2 * (setSpVal * 0.14);

  // 9. EHRENKARTEN-SICHERUNG (12 SP für 4 Gold — sofort schnappen bevor Gegner sie nehmen!)
  val += p.honors.length * 6.5;
  for (const hId of state.board.honorsAvailable) {
    if (meetsHonorCondition(state, catalog, playerIdx, hId)) {
      val += p.resources.gold >= 4 ? 2.0 : 1.2;
    }
  }

  // 10. Ressourcen mit abnehmendem Grenznutzen (ANTI-HOARDING, skaliert mit Spielphase)
  const resVal = (amt, w) => {
    const first = Math.min(amt, 4) * w;
    const mid = Math.max(0, Math.min(amt - 4, 4)) * (w * 0.48);
    const excess = Math.max(0, amt - 8) * (w * 0.12);
    return first + mid + excess;
  };
  const resScale = state.endTriggered ? 0.25 : 1.0;
  val += resVal(p.resources.wheat, (2.5 * early + 0.7) * resScale);
  val += resVal(p.resources.stone, (2.3 * early + 0.6) * resScale);
  val += resVal(p.resources.wood, (2.1 * early + 0.5) * resScale);
  val += resVal(p.resources.permit, (2.2 * early + 0.6) * resScale);
  val += resVal(p.resources.gold, (2.0 * early + 0.6) * resScale);

  // 11. Relativer Vorsprung & Endgame-Tempo-Steuerung
  const lead = sc.total - bestOppSp;
  val += lead * (0.22 + prog * 0.22);
  if (state.endTriggered && lead < 20 && p.rewardLevel < 12) {
    // Spielende nicht vorzeitig auslösen, wenn wir unsere Belohnung noch auf 12 pushen können
    val -= 8;
  }

  return val;
}
