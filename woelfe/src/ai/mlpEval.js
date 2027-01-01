// @ts-check
/**
 * Reines JS Residual-MLP (20 -> 24 -> 12 -> 1) für V3 Hybrid-Bewertung in Die Wölfe.
 */

import { extractFeatures, evaluateLinear, FEATURE_COUNT } from "./stateEval.js";
import { V3_WEIGHTS } from "./v3Weights.js";

// 3–5P Gewichte: verifiziert im sitzplatz-rotierten 4P-Benchmark (37,5 % Siege vs. 25 % Erwartung, +1,5 SP/Partie vs. 3×V2).
const TUNED_MP_WEIGHTS = [
  1.5, -0.35, 1.8, 0.9, 4.5, 2.2, 0.6, 2.5, 1.6, 4.0,
  1.5, 3.2, 2.2, 1.5, 1.2, 1.5, 0.8, 0.9, -0.4, 0,
];

/**
 * Forward-Pass des trainierten Residual-MLP auf normierten Features.
 * @param {Float64Array} rawFeatures
 * @param {any} mlp
 */
export function mlpForward(rawFeatures, mlp) {
  if (!mlp || !mlp.w1) return 0;
  const x = new Float64Array(FEATURE_COUNT);
  for (let i = 0; i < FEATURE_COUNT; i++) {
    const std = mlp.std[i] || 1;
    x[i] = (rawFeatures[i] - (mlp.mean[i] || 0)) / std;
  }

  const h1Size = mlp.b1.length;
  const h1 = new Float64Array(h1Size);
  for (let j = 0; j < h1Size; j++) {
    let s = mlp.b1[j];
    const row = mlp.w1[j];
    for (let i = 0; i < FEATURE_COUNT; i++) s += row[i] * x[i];
    h1[j] = s > 0 ? s : 0; // ReLU
  }

  const h2Size = mlp.b2.length;
  const h2 = new Float64Array(h2Size);
  for (let j = 0; j < h2Size; j++) {
    let s = mlp.b2[j];
    const row = mlp.w2[j];
    for (let i = 0; i < h1Size; i++) s += row[i] * h1[i];
    h2[j] = s > 0 ? s : 0; // ReLU
  }

  let out = mlp.b3;
  for (let i = 0; i < h2Size; i++) out += mlp.w3[i] * h2[i];
  return out;
}

/**
 * Hybrid-Bewertung für V3: Evolvierte 2P/3–5P Linear-Gewichte + Residual-MLP-Korrektur.
 */
export function evaluateV3Hybrid(state, catalog, playerIdx) {
  if (state.phase === "gameover" && state.finalStandings) {
    const myRank = state.finalStandings.findIndex((s) => s.playerIdx === playerIdx);
    const myScore = state.finalStandings[myRank]?.total ?? 0;
    const bestOpp = state.finalStandings.find((s) => s.playerIdx !== playerIdx)?.total ?? 0;
    return (myRank === 0 ? 500 : -200) + (myScore - bestOpp) * 8;
  }
  const is2P = state.playerCount === 2;
  const linWeights = is2P ? V3_WEIGHTS.linear2P : TUNED_MP_WEIGHTS;
  const base = evaluateLinear(state, catalog, playerIdx, linWeights);
  if (!V3_WEIGHTS.mlp || !V3_WEIGHTS.mlp.w1) return base;
  const feats = extractFeatures(state, catalog, playerIdx);
  const residual = mlpForward(feats, V3_WEIGHTS.mlp);
  return base + residual * (is2P ? (V3_WEIGHTS.mlpScale ?? 0.35) : 0.04);
}
