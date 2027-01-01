// @ts-check
/**
 * Reines JavaScript Residual-MLP (28 → 24 → 12 → 1) für Hafenspiel Bot V3 (Schwer).
 * Extrahiert 28 normierte strategische Spielmerkmale und liefert in <0,02 ms
 * eine nicht-lineare Residual-Korrektur (in SP-Einheiten) zur Basis-Bewertung.
 */

import { hasCoastalCorbita, hasPlot, meetsHonorCondition } from "../engine/engine.js";
import { countDestinationShips, countOpenSeaShips, scorePlayer } from "../engine/scoring.js";

export const FEATURE_COUNT = 29;
export const H1_SIZE = 24;
export const H2_SIZE = 12;

/**
 * Extrahiert 28 normierte Features für `playerIdx` aus dem Spielzustand.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {any} [preSc] optional vorberechnetes scorePlayer-Objekt
 * @returns {Float32Array}
 */
export function extractFeatures(state, catalog, playerIdx, preSc = null) {
  const f = new Float32Array(FEATURE_COUNT);
  const p = state.players[playerIdx];
  const sc = preSc || scorePlayer(state, catalog, playerIdx);

  const maxAmph = Math.max(1, state.players.length * 7);
  const amphRatio = state.amphoraSupply / maxAmph;
  let maxTrack = 0;
  let bestOppSp = 0;
  let bestOppReward = 0;
  let oppReadyHonors = 0;

  for (let i = 0; i < state.players.length; i++) {
    const pl = state.players[i];
    const t = Math.max(
      pl.rewardLevel / 12,
      pl.constructionBuilt / catalog.board.constructionTrack.length,
      pl.shipbuildingBuilt / catalog.board.shipbuildingTrack.length,
      countDestinationShips(state, catalog, i) / 3
    );
    if (t > maxTrack) maxTrack = t;
    if (i !== playerIdx) {
      const osc = scorePlayer(state, catalog, i);
      if (osc.total > bestOppSp) bestOppSp = osc.total;
      if (pl.rewardLevel > bestOppReward) bestOppReward = pl.rewardLevel;
      for (const hId of state.board.honorsAvailable) {
        if (pl.resources.gold >= 4 && meetsHonorCondition(state, catalog, i, hId)) {
          oppReadyHonors++;
        }
      }
    }
  }

  const prog = state.endTriggered || state.phase === "game_over" ? 1 : Math.min(1, Math.max(1 - amphRatio, maxTrack));

  let pontos = 0;
  let corbitae = 0;
  let activeSectors = 0;
  for (let s = 0; s < 6; s++) {
    pontos += p.sectors[s].ponto;
    corbitae += p.sectors[s].corbita;
    if (p.sectors[s].corbita + p.sectors[s].ponto > 0) activeSectors++;
  }

  const nextShipSlot =
    p.shipbuildingBuilt < catalog.board.shipbuildingTrack.length
      ? catalog.board.shipbuildingTrack[p.shipbuildingBuilt]
      : null;
  const needClearCoast = nextShipSlot && nextShipSlot.shipType === "ponto" ? 1 : 0;
  const coastBlocked = needClearCoast && hasCoastalCorbita(state, catalog, playerIdx) ? 1 : 0;

  const minSet = Math.min(sc.wild, sc.exotic, sc.nobleGreen, sc.noblePurple);
  const partialNext =
    Math.min(sc.wild, minSet + 1) +
    Math.min(sc.exotic, minSet + 1) +
    Math.min(sc.nobleGreen, minSet + 1) +
    Math.min(sc.noblePurple, minSet + 1) -
    minSet * 4;

  let ownReadyHonors = 0;
  for (const hId of state.board.honorsAvailable) {
    if (meetsHonorCondition(state, catalog, playerIdx, hId)) ownReadyHonors++;
  }

  let k = 0;
  f[k++] = prog;                                           // 0: Spiel-Fortschritt
  f[k++] = state.endTriggered ? 1 : 0;                     // 1: Endphase aktiv
  f[k++] = amphRatio;                                      // 2: Rest-Amphoren-Quote
  f[k++] = p.rewardLevel / 12;                             // 3: Eigene Belohnungsstufe
  f[k++] = p.constructionBuilt / 7;                        // 4: Bauleiste
  f[k++] = p.shipbuildingBuilt / 8;                        // 5: Schiffbauleiste
  f[k++] = Math.min(1.5, sc.totalAmphorae / 8);            // 6: Eigene Amphoren
  f[k++] = p.honors.length / 4;                            // 7: Eigene Ehrenkarten
  f[k++] = sc.sets / 4;                                    // 8: Vollständige 4er-Sets
  f[k++] = partialNext / 3;                                // 9: Teil-Set-Fortschritt
  f[k++] = countOpenSeaShips(state, catalog, playerIdx) / 4; // 10: Hochsee-Schiffe
  f[k++] = countDestinationShips(state, catalog, playerIdx) / 3; // 11: Zielhafen-Schiffe
  f[k++] = coastBlocked;                                   // 12: Küste blockiert Ponto
  f[k++] = pontos / 3;                                     // 13: Pontos im Hafen
  f[k++] = corbitae / 6;                                   // 14: Corbitae im Hafen
  f[k++] = activeSectors / 6;                              // 15: Aktive Sektoren
  f[k++] = Math.min(1, p.sectors[5].corbita / 2);          // 16: Verwaltung-Ladung
  f[k++] = Math.min(1.5, p.resources.permit / 6);          // 17: Genehmigungen
  f[k++] = Math.min(1.5, p.resources.wood / 6);            // 18: Holz
  f[k++] = Math.min(1.5, p.resources.wheat / 6);           // 19: Weizen
  f[k++] = Math.min(1.5, p.resources.stone / 6);           // 20: Stein
  f[k++] = Math.min(1.5, p.resources.gold / 8);            // 21: Gold
  f[k++] = p.builtPlots.length / 8;                        // 22: Gebaute Bauplätze
  f[k++] = (hasPlot(p, "prod_wheat_stone") ? 0.5 : 0) + (hasPlot(p, "prod_permit_wood") ? 0.5 : 0); // 23: Prod-Bauplätze
  f[k++] = Math.max(-1.5, Math.min(1.5, (sc.total - bestOppSp) / 80)); // 24: SP-Vorsprung
  f[k++] = bestOppReward / 12;                             // 25: Beste Gegner-Belohnung
  f[k++] = Math.min(1, ownReadyHonors / 2);                // 26: Eigene bereite Ehrenkarten
  f[k++] = Math.min(1, oppReadyHonors / 2);                // 27: Gegnerische bereite Ehrenkarten
  f[k++] = (state.players.length - 2) / 2;                 // 28: Spieleranzahl (0=2P, 0.5=3P, 1=4P)

  return f;
}

/**
 * Schneller Forward-Pass durch das 28 → 24 → 12 → 1 Residual-MLP.
 * @param {Float32Array | number[]} x
 * @param {{ w1: number[], b1: number[], w2: number[], b2: number[], w3: number[], b3: number, scale: number }} net
 * @returns {number} Residual-Korrektur in SP-Einheiten
 */
export function mlpForward(x, net) {
  if (!net || !net.w1 || net.scale === 0) return 0;
  const h1 = new Float32Array(H1_SIZE);
  for (let j = 0; j < H1_SIZE; j++) {
    let sum = net.b1[j];
    const off = j * FEATURE_COUNT;
    for (let i = 0; i < FEATURE_COUNT; i++) {
      sum += net.w1[off + i] * x[i];
    }
    h1[j] = Math.tanh(sum);
  }

  const h2 = new Float32Array(H2_SIZE);
  for (let j = 0; j < H2_SIZE; j++) {
    let sum = net.b2[j];
    const off = j * H1_SIZE;
    for (let i = 0; i < H1_SIZE; i++) {
      sum += net.w2[off + i] * h1[i];
    }
    h2[j] = Math.tanh(sum);
  }

  let out = net.b3;
  for (let i = 0; i < H2_SIZE; i++) {
    out += net.w3[i] * h2[i];
  }
  // Geklemmte Residual-Korrektur für hohe Stabilität
  const clamped = Math.max(-25, Math.min(25, out * net.scale));
  return clamped;
}
