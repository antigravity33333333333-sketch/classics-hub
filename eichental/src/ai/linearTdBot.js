// @ts-check
/**
 * Selbstlernende Lineare TD(λ)-KI für Eichental (Stufe 2).
 *
 * Didaktisches Prinzip:
 *   Q(s, a) = Σ_i (w_i * φ_i(s, a))
 * Jedes Gewicht w_i entspricht direkt einem benannten Spielmerkmal aus `FEATURE_NAMES`.
 * Durch Temporal-Difference-Lernen (TD-λ) passt die KI ihre Gewichte nach jeder Partie
 * an — sowohl im schnellen Self-Play als auch (Stufe 3) in Partien gegen Menschen!
 */

import { createBotRng, materializeAction } from "../bots/base.js";
import { ActionType } from "../types.js";
import { extractActionFeatures, FEATURE_NAMES } from "./features.js";

/**
 * Skalarprodukt w · φ.
 * @param {Float64Array} weights
 * @param {Float64Array} features
 */
export function dotProduct(weights, features) {
  let sum = 0;
  for (let i = 0; i < weights.length; i += 1) {
    sum += weights[i] * features[i];
  }
  return sum;
}

/**
 * Berechnet den normierten Belohnungswert R am Spielende für einen Spieler.
 * Kombiniert Punktedifferenz zum besten Gegner mit einem klaren Sieg-/Niederlage-Signal.
 * @param {Array<{ playerId: number, totalPoints: number }>} finalScores
 * @param {number[]} winners
 * @param {number} playerId
 * @returns {number}
 */
export function computeTerminalReward(finalScores, winners, playerId) {
  const myEntry = finalScores.find((s) => s.playerId === playerId);
  if (!myEntry) return 0;
  const oppScores = finalScores.filter((s) => s.playerId !== playerId).map((s) => s.totalPoints);
  const bestOpp = oppScores.length > 0 ? Math.max(...oppScores) : myEntry.totalPoints;
  const margin = (myEntry.totalPoints - bestOpp) / 25;
  const winBonus = winners.includes(playerId) ? (winners.length === 1 ? 1.0 : 0.4) : -0.5;
  // Begrenzung für stabile Gradienten
  return Math.max(-2.5, Math.min(2.5, winBonus + margin));
}

/**
 * Erzeugt eine lernfähige Lineare TD-KI.
 * @param {{
 *   id?: string,
 *   name?: string,
 *   seed?: number | string,
 *   weights?: Float64Array | number[] | Record<string, number>,
 *   epsilon?: number,
 *   recordTrajectory?: boolean,
 * }} [options]
 */
export function createLinearTdBot(options = {}) {
  const id = options.id ?? "linear-td";
  const name = options.name ?? "Lern-KI (Linear TD)";
  let epsilon = options.epsilon ?? 0.0;
  let recordTrajectory = options.recordTrajectory ?? false;
  let nextFloat = createBotRng(options.seed ?? "linear-td-default");

  const weights = new Float64Array(FEATURE_NAMES.length);
  if (options.weights) {
    loadWeightsInto(weights, options.weights);
  }

  /** @type {Array<{ features: Float64Array, expectedFeatures: Float64Array }>} */
  let trajectory = [];

  /** @type {number} */
  let gamesTrained = 0;

  /** Laufender Durchschnitt der Rewards als Baseline b (reduziert Varianz beim Lernen). */
  let rewardBaseline = 0;

  return {
    id,
    name,
    get weights() {
      return weights;
    },
    get gamesTrained() {
      return gamesTrained;
    },
    setEpsilon(val) {
      epsilon = Math.max(0, Math.min(1, val));
    },
    setRecordTrajectory(flag) {
      recordTrajectory = Boolean(flag);
    },
    getTrajectory() {
      return trajectory;
    },
    reset(playerId, seed) {
      nextFloat = createBotRng(`${id}:${seed}:${playerId}`);
      trajectory = [];
    },
    /**
     * Wählt eine legale Aktion aus `PlayerObservation`:
     * - Im Training (`epsilon > 0`): Softmax-Sampling (Temperatur = epsilon) für gezielte Exploration.
     * - Im Turnier / Spiel (`epsilon === 0`): Greedy argmax über Score = w · φ(s, a).
     */
    chooseAction(obs, legalActions, catalog) {
      const candidates = [];
      for (const tmpl of legalActions) {
        const mat = materializeAction(obs, tmpl, catalog, nextFloat, true);
        if (!mat) continue;
        if (mat.type === ActionType.RESOLVE_CHOICE) {
          return mat;
        }
        const features = extractActionFeatures(obs, mat, catalog);
        const score = dotProduct(weights, features);
        candidates.push({ action: mat, features, score });
      }

      if (candidates.length === 0) {
        return legalActions[0];
      }

      // Softmax-Wahrscheinlichkeiten π(a | s) über alle legalen Alternativen berechnen
      const temp = epsilon > 0 ? Math.max(0.15, epsilon) : 0.25;
      let maxS = -Infinity;
      for (const c of candidates) if (c.score > maxS) maxS = c.score;
      const probs = new Float64Array(candidates.length);
      let sumExp = 0;
      for (let i = 0; i < candidates.length; i += 1) {
        const e = Math.exp((candidates[i].score - maxS) / temp);
        probs[i] = e;
        sumExp += e;
      }
      for (let i = 0; i < probs.length; i += 1) probs[i] /= sumExp;

      let chosen;
      if (epsilon > 0) {
        // Softmax-Exploration: bessere Züge werden häufiger gewählt, aber Alternativen werden getestet
        let r = nextFloat();
        let idx = candidates.length - 1;
        for (let i = 0; i < probs.length; i += 1) {
          r -= probs[i];
          if (r <= 0) {
            idx = i;
            break;
          }
        }
        chosen = candidates[idx];
      } else {
        // Greedy Exploitation im Wettkampf
        chosen = candidates[0];
        let best = chosen.score + nextFloat() * 1e-4;
        for (let i = 1; i < candidates.length; i += 1) {
          const val = candidates[i].score + nextFloat() * 1e-4;
          if (val > best) {
            best = val;
            chosen = candidates[i];
          }
        }
      }

      if (recordTrajectory) {
        // Erwarteter Merkmalsvektor E_π[φ(s, a')] = Σ_a' π(a'|s) · φ(s, a') für Policy-Gradient
        const expectedFeatures = new Float64Array(FEATURE_NAMES.length);
        for (let i = 0; i < candidates.length; i += 1) {
          const p = probs[i];
          const cf = candidates[i].features;
          for (let k = 0; k < expectedFeatures.length; k += 1) {
            expectedFeatures[k] += p * cf[k];
          }
        }
        trajectory.push({ features: chosen.features, expectedFeatures });
      }
      return chosen.action;
    },
    /**
     * Policy-Gradient-Update (REINFORCE mit Baseline b):
     *   Δw = α · (R - b) · (φ(s, a_gewählt) - E_π[φ(s, a')])
     *
     * Vergleicht jeden gewählten Zug direkt mit den Alternativen in derselben Situation —
     * verhindert Policy-Kollaps und liefert direkt interpretierbare Gewichte!
     * @param {Array<{ features: Float64Array, expectedFeatures?: Float64Array }>} episode
     * @param {number} terminalReward
     * @param {{ alpha?: number, gamma?: number, l2?: number }} [hp]
     * @returns {{ advantage: number, steps: number }}
     */
    learnFromEpisode(episode, terminalReward, hp = {}) {
      const alpha = hp.alpha ?? 0.015;
      const gamma = hp.gamma ?? 0.99;
      const l2 = hp.l2 ?? 0.0005;

      if (!episode || episode.length === 0) {
        return { advantage: 0, steps: 0 };
      }

      const advantage = terminalReward - rewardBaseline;
      rewardBaseline = 0.95 * rewardBaseline + 0.05 * terminalReward;

      // Rückwärts durch die Partie mit leichtem Discount γ^(T-1-t)
      const invSteps = 1 / Math.sqrt(episode.length);
      let discount = 1.0;
      for (let t = episode.length - 1; t >= 0; t -= 1) {
        const feat = episode[t].features;
        const expFeat = episode[t].expectedFeatures;
        const stepScale = alpha * advantage * discount * invSteps;

        for (let k = 0; k < weights.length; k += 1) {
          const grad = expFeat ? feat[k] - expFeat[k] : feat[k];
          weights[k] += stepScale * grad - alpha * l2 * weights[k];
          if (weights[k] > 8) weights[k] = 8;
          else if (weights[k] < -8) weights[k] = -8;
        }
        discount *= gamma;
      }

      gamesTrained += 1;
      return { advantage, steps: episode.length };
    },
    /** Exportiert das gelernte Modell als lesbares JSON-Objekt. */
    exportModel() {
      /** @type {Record<string, number>} */
      const named = {};
      for (let i = 0; i < FEATURE_NAMES.length; i += 1) {
        named[FEATURE_NAMES[i]] = Number(weights[i].toFixed(5));
      }
      return {
        version: "1.1.0",
        algorithm: "Linear Softmax Policy Gradient (REINFORCE + Baseline)",
        gamesTrained,
        featureCount: FEATURE_NAMES.length,
        weights: named,
      };
    },
    /** Importiert gespeicherte Gewichte. */
    importModel(model) {
      if (model?.weights) loadWeightsInto(weights, model.weights);
      if (typeof model?.gamesTrained === "number") gamesTrained = model.gamesTrained;
    },
  };
}

/**
 * @param {Float64Array} target
 * @param {Float64Array | number[] | Record<string, number>} src
 */
function loadWeightsInto(target, src) {
  if (Array.isArray(src) || src instanceof Float64Array) {
    for (let i = 0; i < Math.min(target.length, src.length); i += 1) {
      target[i] = Number(src[i]) || 0;
    }
    return;
  }
  for (let i = 0; i < FEATURE_NAMES.length; i += 1) {
    const val = src[FEATURE_NAMES[i]];
    target[i] = typeof val === "number" && Number.isFinite(val) ? val : 0;
  }
}
