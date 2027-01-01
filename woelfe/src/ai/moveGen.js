// @ts-check
/**
 * Taktischer Aktionsgenerator für Die Wölfe (inkl. koordinierter Mehrfach-Wolfsbewegungen).
 */

import {
  getPlayerAttributes,
  canPayTerrain,
  getLegalDraftHexes,
  getPlayerWolves,
  getReachableDestinationsForWolf,
  getLegalBuildDenTargets,
  getLegalUpgradeLairTargets,
  getLegalHowlTargets,
  getLegalDominateTargets,
  fastCloneState,
} from "../engine/engine.js";
import { hexDist } from "../engine/hex.js";
import { tallyRegionControl } from "../engine/scoring.js";

/**
 * Bewertet einzelne Zielfelder für eine Wolfsbewegung (schnelle Priorisierung für Move-Kandidaten).
 */
function scoreWolfDestination(state, catalog, playerIdx, wolfType, destHex, regionUrgency, preyHexes, loneWolfHexes) {
  let s = 0;
  const regUrg = regionUrgency.get(destHex.regionId) || 0;
  s += regUrg * (wolfType === "alpha" ? 2.6 : 1.9);

  // Beute umstellen (sehr stark!)
  const player = state.players[playerIdx];
  for (const ph of preyHexes) {
    if (player.huntedPrey.includes(ph.prey.type)) continue;
    if (ph.neighbors.includes(destHex.id)) {
      // Prüfen wie viele eigene Wölfe schon angrenzen
      let already = 0;
      for (const nId of ph.neighbors) {
        const nh = state.hexes[nId];
        if (nh.pieces.some((p) => p.owner === playerIdx && (p.type === "alpha" || p.type === "pack"))) {
          already++;
        }
      }
      s += already >= 2 ? 18 : already === 1 ? 7.5 : 3.2;
    }
  }

  // Alpha-spezifische Positionierung: neben Wasser (für Bau->Lager) und in Heulreichweite von Einzelwölfen
  if (wolfType === "alpha") {
    if (destHex.adjacentToWater && destHex.regionId !== "start") s += 3.5;
    const attrs = getPlayerAttributes(state, catalog, playerIdx);
    for (const lw of loneWolfHexes) {
      if (hexDist(destHex.q, destHex.r, lw.q, lw.r) <= attrs.howlRange) {
        s += 2.8;
      }
    }
    // Alpha auf eigenem Bau neben Wasser (vorbereiten für Lager)
    if (destHex.adjacentToWater && destHex.pieces.some((p) => p.owner === playerIdx && p.type === "den")) {
      s += 4.5;
    }
  }

  // Gegnerischen Rudelwolf verdrängen ist taktisch stark
  if (wolfType === "alpha" && destHex.pieces.length === 1 && destHex.pieces[0].owner !== playerIdx && destHex.pieces[0].type === "pack") {
    s += 5.5;
  }

  // Nicht auf dem Startplan hängen bleiben
  if (destHex.regionId === "start") s -= 3.5;

  return s;
}

/**
 * Berechnet Dringlichkeit jeder Region basierend auf der nächsten Mondphase.
 */
export function computeRegionUrgency(state, catalog, playerIdx) {
  const map = new Map();
  const nextPhase = !state.scoredPhases.crescent
    ? "crescent"
    : !state.scoredPhases.quarter
      ? "quarter"
      : "full";

  for (const reg of state.regions) {
    if (!reg.tokenStack || reg.tokenStack.length === 0) {
      map.set(reg.id, 0.2);
      continue;
    }
    let urg = 0;
    for (let i = 0; i < reg.tokenStack.length; i++) {
      const ph = reg.tokenStack[i];
      const val = catalog.board.scoringTokens[ph].first;
      const mult = ph === nextPhase ? 1.5 : 0.7;
      urg += val * mult * (i === 0 ? 1 : 0.55);
    }
    // Zusätzlicher Fokus wenn Region umkämpft ist
    const standings = tallyRegionControl(state, reg.id);
    const mine = standings.find((x) => x.owner === playerIdx)?.control || 0;
    const bestOpp = standings.find((x) => x.owner !== playerIdx)?.control || 0;
    const diff = mine - bestOpp;
    if (diff >= -2 && diff <= 2) urg *= 1.35;
    else if (diff > 4) urg *= 0.55;
    map.set(reg.id, urg / 4);
  }
  return map;
}

/**
 * Wählt das beste Draft-Feld heuristisch aus.
 */
export function generateDraftCandidates(state, catalog) {
  const pIdx = state.currentPlayer;
  const legal = getLegalDraftHexes(state, pIdx);
  const regionUrgency = computeRegionUrgency(state, catalog, pIdx);
  const loneWolves = Object.values(state.hexes).filter((h) => h.loneWolf);
  const preyHexes = Object.values(state.hexes).filter((h) => h.prey && h.prey.count > 0);

  const scored = legal.map((hexId) => {
    const h = state.hexes[hexId];
    let score = 0;
    // Nähe zu dringenden Regionen (Sichelmond zuerst!)
    for (const reg of state.regions) {
      const d = hexDist(h.q, h.r, reg.centerQ, reg.centerR);
      const urg = regionUrgency.get(reg.id) || 0;
      score += (urg * 6) / Math.max(1, d);
    }
    // Nähe zu Einzelwölfen und Beute
    for (const lw of loneWolves) {
      const d = hexDist(h.q, h.r, lw.q, lw.r);
      if (d <= 3) score += 4 / d;
    }
    for (const ph of preyHexes) {
      const d = hexDist(h.q, h.r, ph.q, ph.r);
      if (d <= 3) score += 3.5 / d;
    }
    if (h.adjacentToWater) score += 2.2;
    return { action: { type: "draft_place", hexId }, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 6).map((x) => x.action);
}

/**
 * Generiert eine fokussierte, hochqualitative Liste legaler Spielaktionen für die KI-Suche.
 * @param {any} state
 * @param {any} catalog
 * @param {{ maxMoves?: number }} [opts]
 */
export function generateCandidateActions(state, catalog, opts = {}) {
  const maxMoves = opts.maxMoves ?? 14;
  if (state.phase === "draft") return generateDraftCandidates(state, catalog);
  if (state.phase === "gameover") return [];

  const pIdx = state.currentPlayer;
  const player = state.players[pIdx];
  const actions = [];

  // Wenn keine Aktionen mehr übrig: Bonus-Aktion oder Zug beenden
  if (state.actionsLeft <= 0) {
    if (player.bonusActions > 0) actions.push({ type: "use_bonus_action" });
    actions.push({ type: "end_turn" });
    return actions;
  }

  // Optional: Bonus-Aktion aktivieren (nur sinnvoll wenn <=1 Aktion übrig oder am Anfang)
  // Wir lassen Bonus-Aktionen erst prüfen wenn actionsLeft === 0, um den Suchbaum nicht künstlich aufzublähen!

  // 1. Lager ausbauen (sehr stark: +5 VP, +3 Kontrolle, +1 Bonus-Gelände)
  for (const t of getLegalUpgradeLairTargets(state, catalog, pIdx)) {
    actions.push({ type: "upgrade_lair", hexId: t.hexId });
  }

  // 2. Heulen (Einzelwolf rekrutieren: +1 Wolf, +VP, +Kontrolle)
  for (const t of getLegalHowlTargets(state, catalog, pIdx)) {
    actions.push({ type: "howl", hexId: t.hexId });
  }

  // 3. Dominieren (Gegner schwächen + selbst stärken)
  for (const t of getLegalDominateTargets(state, catalog, pIdx)) {
    if (t.targetType === "pack") {
      actions.push({ type: "dominate", hexId: t.hexId, targetType: "pack" });
    } else {
      // Beste offene Attribut-Leiste wählen
      for (const tr of t.openTracks) {
        actions.push({ type: "dominate", hexId: t.hexId, targetType: "den", track: tr });
      }
    }
  }

  // 4. Bau errichten (priorisiere Wasser-angrenzende Felder & umkämpfte Regionen)
  const regionUrgency = computeRegionUrgency(state, catalog, pIdx);
  const denTargets = getLegalBuildDenTargets(state, catalog, pIdx);
  denTargets.sort((a, b) => {
    const ha = state.hexes[a.hexId];
    const hb = state.hexes[b.hexId];
    const sa = (ha.adjacentToWater ? 5 : 0) + (regionUrgency.get(ha.regionId) || 0) * 3 - a.minBonusNeeded * 2;
    const sb = (hb.adjacentToWater ? 5 : 0) + (regionUrgency.get(hb.regionId) || 0) * 3 - b.minBonusNeeded * 2;
    return sb - sa;
  });
  for (const t of denTargets.slice(0, 6)) {
    // Wähle alle offenen Tracks (max 3) für die Top-2 Felder, sonst beste Leiste
    const tracks = denTargets.indexOf(t) < 2 ? t.openTracks : [t.openTracks[0]];
    for (const tr of tracks) {
      actions.push({ type: "build_den", hexId: t.hexId, track: tr });
    }
  }

  // 5. Koordinierte Bewegen-Aktionen je bezahlbarem Gelände (nutzt Pack Spread voll aus!)
  const attrs = getPlayerAttributes(state, catalog, pIdx);
  const wolves = getPlayerWolves(state, pIdx);
  const preyHexes = Object.values(state.hexes).filter((h) => h.prey && h.prey.count > 0);
  const loneWolfHexes = Object.values(state.hexes).filter((h) => h.loneWolf);

  const moveCandidates = [];
  for (const terrain of catalog.factions.terrains) {
    const pay = canPayTerrain(player, terrain, 1);
    if (!pay.ok) continue;

    // Für jeden Wolf die besten 2 Ziele auf diesem Gelände finden
    const wolfOptions = [];
    for (const w of wolves) {
      const dests = getReachableDestinationsForWolf(state, catalog, pIdx, w.hexId, w.type, terrain);
      if (dests.length === 0) continue;
      const scoredDests = dests.map((d) => ({
        dest: d,
        score: scoreWolfDestination(state, catalog, pIdx, w.type, state.hexes[d.hexId], regionUrgency, preyHexes, loneWolfHexes),
      }));
      scoredDests.sort((a, b) => b.score - a.score);
      wolfOptions.push({ wolf: w, bestDests: scoredDests.slice(0, 2) });
    }
    if (wolfOptions.length === 0) continue;

    // Sortiere Wölfe nach bestem Ziel-Score
    wolfOptions.sort((a, b) => b.bestDests[0].score - a.bestDests[0].score);

    // Baue koordinierte Multi-Wolf-Bewegung (bis Pack Spread) mit Simulation auf temporärem Klon
    const buildMultiMove = (startVariantIdx) => {
      const sim = fastCloneState(state);
      const chosenMoves = [];
      let totalScore = -pay.minBonusNeeded * 4;
      const usedWolfKeys = new Set();

      for (let wi = 0; wi < wolfOptions.length && chosenMoves.length < attrs.packSpread; wi++) {
        const opt = wolfOptions[wi];
        const wKey = `${opt.wolf.hexId}:${opt.wolf.pieceIdx}`;
        if (usedWolfKeys.has(wKey)) continue;

        const destList = wi === 0 && startVariantIdx === 1 && opt.bestDests.length > 1
          ? [opt.bestDests[1], opt.bestDests[0]]
          : opt.bestDests;

        for (const cand of destList) {
          // Prüfen ob das Ziel im simulierten Zustand noch legal ist
          const liveTargets = getReachableDestinationsForWolf(sim, catalog, pIdx, opt.wolf.hexId, opt.wolf.type, terrain);
          if (!liveTargets.some((lt) => lt.hexId === cand.dest.hexId)) continue;

          // Nur positive/sinnvolle Teilbewegungen anhängen (außer beim 1. Wolf)
          if (chosenMoves.length > 0 && cand.score < 1.0) continue;

          const fromH = sim.hexes[opt.wolf.hexId];
          const toH = sim.hexes[cand.dest.hexId];
          const pi = fromH.pieces.findIndex((p) => p.owner === pIdx && p.type === opt.wolf.type);
          if (pi === -1) continue;
          const [moved] = fromH.pieces.splice(pi, 1);
          toH.pieces.push(moved);

          chosenMoves.push({
            fromHexId: opt.wolf.hexId,
            wolfType: opt.wolf.type,
            toHexId: cand.dest.hexId,
          });
          usedWolfKeys.add(wKey);
          totalScore += cand.score;
          break;
        }
      }

      if (chosenMoves.length > 0) {
        moveCandidates.push({
          action: { type: "move", terrain, moves: chosenMoves },
          score: totalScore,
        });
      }
    };

    buildMultiMove(0);
    if (wolfOptions[0].bestDests.length > 1) buildMultiMove(1);
  }

  moveCandidates.sort((a, b) => b.score - a.score);
  for (const mc of moveCandidates.slice(0, maxMoves)) {
    actions.push(mc.action);
  }

  // Fallback: Falls keine Aktion möglich (extrem selten), Zug beenden erlauben
  if (actions.length === 0) {
    actions.push({ type: "end_turn" });
  }

  return actions;
}
