// @ts-check
/**
 * Domänen-Heuristik & 20-Feature-Extraktor für Die Wölfe (V1/V2/V3 + MLP).
 */

import { getPlayerAttributes, getTileFace } from "../engine/engine.js";
import { hexDist } from "../engine/hex.js";
import { tallyRegionControl, computePlayerScore } from "../engine/scoring.js";

export const FEATURE_COUNT = 20;

/**
 * Standard-Gewichtsvektor für die lineare Heuristik (20 Features).
 */
export const DEFAULT_WEIGHTS = [
  1.0,   // 0: eigener aktueller SP-Stand (Regionen + 6 Leisten)
  -0.75, // 1: bester Gegner SP-Stand (Differenz-Druck)
  1.35,  // 2: erwartete SP aus nächster Mondphasen-Wertung
  0.85,  // 3: erwartete SP aus späteren Mondphasen-Wertungen
  3.2,   // 4: eigene Lager auf dem Brett
  1.8,   // 5: eigene Baue neben Wasser (Lager-Potenzial)
  1.1,   // 6: eigene Baue (sonstige)
  2.4,   // 7: eigene Alpha-Wölfe auf dem Brett
  1.5,   // 8: eigene Rudelwölfe auf dem Brett
  2.8,   // 9: gejagte Beute-Arten
  1.4,   // 10: Beute-Umstellungs-Fortschritt (2 Wölfe neben neuer Beute)
  2.6,   // 11: Bonus-Aktionsmarker auf Lager
  1.7,   // 12: Bonus-Geländemarker (Joker) auf Lager
  1.6,   // 13: Attribut Rudelbreite (Pack Spread)
  1.3,   // 14: Attribut Geschwindigkeit (Wolf Speed)
  1.4,   // 15: Attribut Heulreichweite (Howl Range)
  0.9,   // 16: Alpha-Positionierung (Nähe zu Einzelwölfen / Wasser)
  0.8,   // 17: Plättchen-Paar-Flexibilität (Anzahl Gelände mit >=2 Plättchen)
  -0.6,  // 18: Gegner-Kontroll-Bedrohung in bald wertenden Regionen
  0.0,   // 19: Spieleranzahl-Kontext (für MLP)
];

/**
 * Extrahiert 20 numerische Features aus `state` aus Sicht von `playerIdx`.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @returns {Float64Array}
 */
export function extractFeatures(state, catalog, playerIdx) {
  const f = new Float64Array(FEATURE_COUNT);
  const player = state.players[playerIdx];
  const myScore = computePlayerScore(state, catalog, playerIdx);

  let bestOppScore = 0;
  for (let i = 0; i < state.playerCount; i++) {
    if (i === playerIdx) continue;
    const sc = computePlayerScore(state, catalog, i);
    if (sc.total > bestOppScore) bestOppScore = sc.total;
  }

  // Nächste noch offene Mondphase bestimmen
  const nextPhase = !state.scoredPhases.crescent
    ? "crescent"
    : !state.scoredPhases.quarter
      ? "quarter"
      : "full";

  let expNextVp = 0;
  let expLaterVp = 0;
  let oppThreat = 0;

  for (const reg of state.regions) {
    if (!reg.tokenStack || reg.tokenStack.length === 0) continue;
    const standings = tallyRegionControl(state, reg.id);
    if (standings.length === 0) continue;

    const myEntry = standings.find((s) => s.owner === playerIdx);
    const myRank = myEntry ? standings.indexOf(myEntry) : -1;
    const best = standings[0];

    for (let ti = 0; ti < reg.tokenStack.length; ti++) {
      const ph = reg.tokenStack[ti];
      const def = catalog.board.scoringTokens[ph];
      let ev = 0;
      if (myEntry) {
        const tiedFirst = standings.filter((s) => s.control === best.control && s.alphas === best.alphas);
        if (tiedFirst.some((s) => s.owner === playerIdx)) {
          ev = tiedFirst.length === 1 ? def.first : def.second;
        } else if (myRank === 1) {
          const tiedSec = standings.filter((s) => s.control === myEntry.control && s.alphas === myEntry.alphas);
          ev = tiedSec.length === 1 ? def.second : 0;
        } else if (best.control - myEntry.control <= 2) {
          ev = def.second * 0.35;
        }
      }
      if (ph === nextPhase && ti === 0) {
        expNextVp += ev;
        if (best.owner !== playerIdx) oppThreat += def.first * 0.35;
      } else {
        expLaterVp += ev * 0.7;
      }
    }
  }

  // Brett-Präsenz & Taktik zählen
  let lairs = 0;
  let waterDens = 0;
  let otherDens = 0;
  let alphas = 0;
  let packs = 0;
  const alphaHexes = [];
  const loneWolfHexes = [];
  const preyHexes = [];
  const regionsWithLair = new Set();

  for (const hex of Object.values(state.hexes)) {
    if (hex.loneWolf) loneWolfHexes.push(hex);
    if (hex.prey && hex.prey.count > 0) preyHexes.push(hex);
    for (const p of hex.pieces) {
      if (p.owner !== playerIdx) continue;
      if (p.type === "lair") {
        lairs++;
        regionsWithLair.add(hex.regionId);
      } else if (p.type === "den") {
        if (hex.adjacentToWater && !regionsWithLair.has(hex.regionId)) waterDens++;
        else otherDens++;
      } else if (p.type === "alpha") {
        alphas++;
        alphaHexes.push(hex);
      } else if (p.type === "pack") {
        packs++;
      }
    }
  }

  // Beute-Umstellungs-Fortschritt
  let preyProgress = 0;
  for (const ph of preyHexes) {
    if (player.huntedPrey.includes(ph.prey.type)) continue;
    let adj = 0;
    for (const nId of ph.neighbors) {
      if (state.hexes[nId].pieces.some((p) => p.owner === playerIdx && (p.type === "alpha" || p.type === "pack"))) {
        adj++;
      }
    }
    if (adj >= 2) preyProgress += 1.5;
    else if (adj === 1) preyProgress += 0.35;
  }

  // Alpha-Positionierung (Nähe zu Einzelwölfen / Wasser)
  const attrs = getPlayerAttributes(state, catalog, playerIdx);
  let alphaPos = 0;
  for (const aHex of alphaHexes) {
    if (aHex.adjacentToWater && aHex.regionId !== "start") alphaPos += 0.8;
    for (const lw of loneWolfHexes) {
      if (hexDist(aHex.q, aHex.r, lw.q, lw.r) <= attrs.howlRange) {
        alphaPos += 0.9;
      }
    }
  }

  // Plättchen-Paar-Flexibilität (wie viele Gelände haben >=2 sichtbare Plättchen)
  const tileCounts = {};
  for (const t of player.tiles) {
    const face = getTileFace(t);
    tileCounts[face] = (tileCounts[face] || 0) + 1;
  }
  let pairs = 0;
  for (const c of Object.values(tileCounts)) {
    if (c >= 2) pairs += 1;
    if (c >= 3) pairs += 0.5;
  }

  // Fortschrittsfaktor (gegen Spielende zählen direkte SP stärker, Ressourcen schwächer)
  const progress = Math.min(1, state.moonlightDate / Math.max(1, state.moonlightConfig.full));
  const remFactor = 1 - progress * 0.65;

  f[0] = myScore.total;
  f[1] = bestOppScore;
  f[2] = expNextVp;
  f[3] = expLaterVp;
  f[4] = lairs;
  f[5] = waterDens * remFactor;
  f[6] = otherDens * remFactor;
  f[7] = alphas * remFactor;
  f[8] = packs * remFactor;
  f[9] = player.huntedPrey.length;
  f[10] = preyProgress * remFactor;
  f[11] = player.bonusActions * remFactor;
  f[12] = player.bonusTerrain * remFactor;
  f[13] = (attrs.packSpread - 2) * remFactor;
  f[14] = (attrs.wolfSpeed - 3) * remFactor;
  f[15] = (attrs.howlRange - 2) * remFactor;
  f[16] = alphaPos * remFactor;
  f[17] = pairs * remFactor;
  f[18] = oppThreat;
  f[19] = (state.playerCount - 2) / 3; // 0.0 (2P) .. 1.0 (5P)

  return f;
}

/**
 * Lineare Bewertung mit beliebigem Gewichtsvektor `weights`.
 */
export function evaluateLinear(state, catalog, playerIdx, weights = DEFAULT_WEIGHTS) {
  if (state.phase === "gameover" && state.finalStandings) {
    const myRank = state.finalStandings.findIndex((s) => s.playerIdx === playerIdx);
    const myScore = state.finalStandings[myRank]?.total ?? 0;
    const bestOpp = state.finalStandings.find((s) => s.playerIdx !== playerIdx)?.total ?? 0;
    return (myRank === 0 ? 500 : -200) + (myScore - bestOpp) * 8;
  }
  const f = extractFeatures(state, catalog, playerIdx);
  let sum = 0;
  for (let i = 0; i < FEATURE_COUNT; i++) {
    sum += f[i] * (weights[i] ?? 0);
  }
  return sum;
}
