// @ts-check
/**
 * Multi-Tier Beam-Search-Planer für Die Wölfe (V1 Leicht, V2 Mittel, V3 Schwer Hybrid+MLP).
 * Nutzt fastCloneState, striktes Zeitbudget (<= 240 ms) und 2P-Minimax / MP-Bedrohungsradar.
 */

import { applyAction, fastCloneState } from "../engine/engine.js";
import { generateCandidateActions } from "./moveGen.js";
import { evaluateLinear, DEFAULT_WEIGHTS } from "./stateEval.js";
import { evaluateV3Hybrid } from "./mlpEval.js";

/**
 * Plant eine vollständige Zug-Aktionsfolge (alle Aktionen + ggf. Bonus-Aktionen bis Zugende)
 * mittels Beam-Search für `playerIdx`.
 */
function searchTurnSequences(rootState, catalog, playerIdx, evalFn, opts) {
  const { beamWidth = 8, maxMoves = 10, maxSteps = 5, deadlineMs = Infinity } = opts;
  const startTurn = rootState.turn;

  // Draft-Phase: Einzelaktion
  if (rootState.phase === "draft") {
    const cands = generateCandidateActions(rootState, catalog);
    let bestAct = cands[0];
    let bestScore = -Infinity;
    for (const act of cands) {
      const next = applyAction(rootState, catalog, act, false);
      const sc = evalFn(next, catalog, playerIdx);
      if (sc > bestScore) {
        bestScore = sc;
        bestAct = act;
      }
    }
    return [{ actions: bestAct ? [bestAct] : [], state: bestAct ? applyAction(rootState, catalog, bestAct, false) : rootState, score: bestScore }];
  }

  let frontier = [{ state: rootState, actions: [], score: evalFn(rootState, catalog, playerIdx) }];
  const completed = [];

  for (let step = 0; step < maxSteps && frontier.length > 0; step++) {
    if (Date.now() > deadlineMs && completed.length > 0) break;
    const nextFrontier = [];

    for (const node of frontier) {
      if (Date.now() > deadlineMs && completed.length > 0) break;
      const st = node.state;
      if (st.phase === "gameover" || st.currentPlayer !== playerIdx || st.turn !== startTurn) {
        completed.push(node);
        continue;
      }

      const cands = generateCandidateActions(st, catalog, { maxMoves });
      for (const act of cands) {
        let next;
        try {
          next = applyAction(st, catalog, act, false);
        } catch {
          continue;
        }
        const sc = evalFn(next, catalog, playerIdx);
        const child = { state: next, actions: [...node.actions, act], score: sc };
        if (next.phase === "gameover" || next.currentPlayer !== playerIdx || next.turn !== startTurn) {
          completed.push(child);
        } else {
          nextFrontier.push(child);
        }
      }
    }

    nextFrontier.sort((a, b) => b.score - a.score);
    frontier = nextFrontier.slice(0, beamWidth);
  }

  // Falls noch unvollständige Knoten in frontier sind, mit end_turn abschließen
  for (const node of frontier) {
    if (node.state.phase !== "gameover" && node.state.currentPlayer === playerIdx) {
      try {
        const fin = applyAction(node.state, catalog, { type: "end_turn" }, false);
        completed.push({
          state: fin,
          actions: [...node.actions, { type: "end_turn" }],
          score: evalFn(fin, catalog, playerIdx),
        });
      } catch {
        completed.push(node);
      }
    } else {
      completed.push(node);
    }
  }

  completed.sort((a, b) => b.score - a.score);
  return completed;
}

/**
 * V1 (Leicht): Flacher, schneller Beam-Planer (Breite 3, einfache Basis-Heuristik).
 */
export function planTurnV1(state, catalog, weights = DEFAULT_WEIGHTS) {
  const pIdx = state.currentPlayer;
  const evalFn = (s, c, p) => evaluateLinear(s, c, p, weights);
  const res = searchTurnSequences(state, catalog, pIdx, evalFn, {
    beamWidth: 3,
    maxMoves: 5,
    maxSteps: 3,
    deadlineMs: Date.now() + 60,
  });
  return res[0]?.actions ?? [{ type: "end_turn" }];
}

/**
 * V2 (Mittel): Voller Zug-Beam-Search (Breite 7, inkl. Bonus-Aktionen & koordinierte Züge).
 */
export function planTurnV2(state, catalog, weights = DEFAULT_WEIGHTS) {
  const pIdx = state.currentPlayer;
  const evalFn = (s, c, p) => evaluateLinear(s, c, p, weights);
  const res = searchTurnSequences(state, catalog, pIdx, evalFn, {
    beamWidth: 7,
    maxMoves: 9,
    maxSteps: 5,
    deadlineMs: Date.now() + 130,
  });
  return res[0]?.actions ?? [{ type: "end_turn" }];
}

/**
 * V3 (Schwer Hybrid+MLP):
 * - Evolvierte 2P/MP Gewichte + Residual-MLP
 * - Im 2P-Spiel: 1-Ply Gegner-Antwort-Simulation (Minimax/Paranoid) auf den Top-Kandidaten
 * - Im 3–5P-Spiel: Breiterer Beam-Search + Multi-Gegner-Kontroll-Stabilitäts-Prüfung
 */
export function planTurnV3(state, catalog, customEvalFn = null) {
  const pIdx = state.currentPlayer;
  const evalFn = customEvalFn || evaluateV3Hybrid;
  const deadlineMs = Date.now() + 240;

  if (state.phase === "draft") {
    const res = searchTurnSequences(state, catalog, pIdx, evalFn, {
      beamWidth: 6,
      maxMoves: 8,
      maxSteps: 1,
      deadlineMs,
    });
    return res[0]?.actions ?? [];
  }

  const is2P = state.playerCount === 2;
  const candidates = searchTurnSequences(state, catalog, pIdx, evalFn, {
    beamWidth: is2P ? 10 : 12,
    maxMoves: is2P ? 11 : 13,
    maxSteps: 5,
    deadlineMs: is2P ? Date.now() + 140 : deadlineMs,
  });

  if (candidates.length === 0) return [{ type: "end_turn" }];
  if (candidates.length === 1) {
    return candidates[0].actions;
  }

  // 3–5P: Mondphasen-Timing-Radar (sanft) auf Top-6 Kandidaten ohne die Kern-Bewertung zu verzerren
  if (!is2P) {
    const topMP = candidates.slice(0, 6);
    let bestNode = topMP[0];
    let bestVal = -Infinity;

    for (const cand of topMP) {
      let adj = cand.score;
      const st = cand.state;
      const triggeredNow =
        (!state.scoredPhases.crescent && st.scoredPhases.crescent) ||
        (!state.scoredPhases.quarter && st.scoredPhases.quarter) ||
        (!state.scoredPhases.full && st.scoredPhases.full);
      if (triggeredNow) {
        const myGain = st.players[pIdx].regionVp - state.players[pIdx].regionVp;
        let avgOppGain = 0;
        for (let o = 0; o < st.playerCount; o++) {
          if (o !== pIdx) avgOppGain += st.players[o].regionVp - state.players[o].regionVp;
        }
        avgOppGain /= Math.max(1, st.playerCount - 1);
        adj += (myGain - avgOppGain) * 1.1;
      }
      if (adj > bestVal) {
        bestVal = adj;
        bestNode = cand;
      }
    }
    return bestNode.actions;
  }

  // 2P Minimax / Paranoid 1-Ply Gegner-Antwort auf Top-4 Kandidaten
  const topK = candidates.slice(0, 4);
  let bestNode = topK[0];
  let bestMinimax = -Infinity;
  const oppIdx = 1 - pIdx;

  for (const cand of topK) {
    if (Date.now() > deadlineMs) break;
    if (cand.state.phase === "gameover") {
      if (cand.score > bestMinimax) {
        bestMinimax = cand.score;
        bestNode = cand;
      }
      continue;
    }
    const oppReplies = searchTurnSequences(
      fastCloneState(cand.state),
      catalog,
      oppIdx,
      evalFn,
      {
        beamWidth: 4,
        maxMoves: 7,
        maxSteps: 3,
        deadlineMs: Math.min(deadlineMs, Date.now() + 25),
      }
    );
    const worstAfterOpp = oppReplies.length > 0 ? evalFn(oppReplies[0].state, catalog, pIdx) : cand.score;
    const blended = cand.score * 0.35 + worstAfterOpp * 0.65;
    if (blended > bestMinimax) {
      bestMinimax = blended;
      bestNode = cand;
    }
  }

  return bestNode.actions;
}
