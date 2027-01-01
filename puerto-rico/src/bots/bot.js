// Zentraler Bot-Router für Puerto Rico 1897: V1 (Leicht), V2 (Mittel), V3 (Schwer).
import {
  fastCloneState,
  getLegalActions,
  applyActionInPlace,
  getCurrentPlayerId,
} from '../engine/engine.js';
import { evaluateState, DEFAULT_WEIGHTS } from '../ai/stateEval.js';

function scoreActionImmediate(state, catalog, playerId, action, w = DEFAULT_WEIGHTS) {
  const s = fastCloneState(state);
  applyActionInPlace(s, catalog, action);
  return evaluateState(s, catalog, playerId, w);
}

function searchBestAction(state, catalog, playerId, depth, beamWidth, timeBudgetMs, w = DEFAULT_WEIGHTS) {
  const acts = getLegalActions(state, catalog);
  if (acts.length <= 1) return acts[0] || null;
  const deadline = Date.now() + timeBudgetMs;

  let bestAct = acts[0];
  let bestVal = -Infinity;

  // Erstbewertung für Move-Ordering
  const scored = acts.map((a) => {
    const s = fastCloneState(state);
    applyActionInPlace(s, catalog, a);
    return { a, s, v: evaluateState(s, catalog, playerId, w) };
  });
  scored.sort((x, y) => y.v - x.v);

  if (depth <= 1) return scored[0].a;

  const candidates = scored.slice(0, beamWidth);
  for (const cand of candidates) {
    if (Date.now() > deadline) break;
    const val = rollout(cand.s, catalog, playerId, depth - 1, Math.max(2, beamWidth - 2), deadline, w);
    if (val > bestVal) {
      bestVal = val;
      bestAct = cand.a;
    }
  }
  return bestAct;
}

function rollout(state, catalog, playerId, depth, width, deadline, w) {
  if (depth <= 0 || state.phase === 'game_over' || Date.now() > deadline) {
    return evaluateState(state, catalog, playerId, w);
  }
  const actorId = getCurrentPlayerId(state);
  const acts = getLegalActions(state, catalog);
  if (acts.length === 0) return evaluateState(state, catalog, playerId, w);

  const isMe = actorId === playerId;
  const scored = acts.map((a) => {
    const s = fastCloneState(state);
    applyActionInPlace(s, catalog, a);
    return { s, v: evaluateState(s, catalog, actorId, w) };
  });
  // Gegner wählt aus seiner Sicht den besten Zug
  scored.sort((x, y) => y.v - x.v);

  const top = scored.slice(0, Math.min(width, scored.length));
  if (isMe) {
    let best = -Infinity;
    for (const t of top) {
      const val = rollout(t.s, catalog, playerId, depth - 1, Math.max(2, width - 1), deadline, w);
      if (val > best) best = val;
      if (Date.now() > deadline) break;
    }
    return best;
  } else {
    // Annahme: Gegner spielt seinen heuristisch besten Zug (schnell & stabil)
    return rollout(top[0].s, catalog, playerId, depth - 1, width, deadline, w);
  }
}

export function chooseBotAction(state, catalog, level = 'v2') {
  const pid = getCurrentPlayerId(state);
  if (pid === null) return null;
  const acts = getLegalActions(state, catalog);
  if (acts.length <= 1) return acts[0] || null;

  if (level === 'v1') {
    // Leicht: 1-Ply mit leichter Zufallsstreuung
    const scored = acts.map((a) => ({
      a,
      v: scoreActionImmediate(state, catalog, pid, a) + (Math.random() - 0.5) * 1.4,
    }));
    scored.sort((x, y) => y.v - x.v);
    return scored[0].a;
  }

  if (level === 'v3') {
    // Schwer: tiefere Beam-Suche mit höherer Breite
    return searchBestAction(state, catalog, pid, 4, 7, 260);
  }

  // Mittel (v2): 2-Ply Beam-Suche
  return searchBestAction(state, catalog, pid, 2, 5, 140);
}
