// @ts-check
/**
 * Browser-Lernmanager für die selbstlernende Eichental-KI v5 (Stufe 4A: 2-Ply Vorausschau + Value-Funktion V(s)).
 *
 * Verantwortlich für:
 * - Laden der vortrainierten Basisgewichte (`./data/ai_value_weights.json`)
 * - Persistentes Speichern & Laden der weitertrainierten Gewichte in `localStorage`
 * - Aufzeichnen der erreichten Spielzustände ψ(s) von KI v5 UND Mensch
 * - Stabiles Monte-Carlo / TD-Value-Update nach jeder Partie gegen dich
 * - Schnelles In-Browser Self-Play-Training (+8 Partien auf Knopfdruck)
 */

import { runMatch } from "../simulation/runner.js";
import { createLookaheadBot } from "./lookaheadBot.js";
import {
  DEFAULT_VALUE_WEIGHTS,
  VALUE_FEATURE_NAMES,
  extractStateFeatures,
  valueWeightsToArray,
} from "./stateEval.js";

const STORAGE_KEY = "eichental_lookahead_ai_model_v5";

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
}

/**
 * Erzeugt den Browser-Lernmanager für KI v5 (2-Ply Vorausschau).
 */
export function createBrowserAiManager() {
  let weights = valueWeightsToArray(DEFAULT_VALUE_WEIGHTS);
  let baseWeights = new Float64Array(weights);
  let gamesTrained = 1440;
  let baseGamesTrained = 1440;

  const stats = {
    humanMatches: 0,
    aiWinsVsHuman: 0,
    humanWinsVsAi: 0,
    tiesVsHuman: 0,
    lastChanges: /** @type {Array<{ feature: string, delta: number }>} */ ([]),
  };

  function exportModel() {
    const weightObj = {};
    for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
      weightObj[VALUE_FEATURE_NAMES[i]] = Number(weights[i].toFixed(5));
    }
    return {
      version: "5.0.0",
      algorithm: "KI v5: 2-Ply Beam-Search + gelernte Zustandsbewertung V(s)",
      depth: 2,
      gamesTrained,
      featureCount: VALUE_FEATURE_NAMES.length,
      weights: weightObj,
    };
  }

  function importModel(json) {
    if (!json?.weights) return;
    weights = valueWeightsToArray(json.weights);
    if (typeof json.gamesTrained === "number" && Number.isFinite(json.gamesTrained)) {
      gamesTrained = json.gamesTrained;
    }
  }

  function saveToStorage() {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          model: exportModel(),
          stats,
        }),
      );
    } catch {
      // Speicherlimit / Private Mode ignorieren
    }
  }

  async function init(dataBaseUrl = "./data") {
    // 1) Vortrainiertes Basismodell v5 vom Server laden
    try {
      const res = await fetch(`${dataBaseUrl}/ai_value_weights.json`);
      if (res.ok) {
        const baseJson = await res.json();
        importModel(baseJson);
        baseWeights = new Float64Array(weights);
        baseGamesTrained = gamesTrained;
      }
    } catch {
      // Fallback: DEFAULT_VALUE_WEIGHTS bleiben aktiv
    }

    // 2) Lokal weitergelernte Gewichte aus localStorage laden (überschreibt Basis)
    if (typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.model) importModel(parsed.model);
          if (parsed?.stats) {
            stats.humanMatches = Number(parsed.stats.humanMatches) || 0;
            stats.aiWinsVsHuman = Number(parsed.stats.aiWinsVsHuman) || 0;
            stats.humanWinsVsAi = Number(parsed.stats.humanWinsVsAi) || 0;
            stats.tiesVsHuman = Number(parsed.stats.tiesVsHuman) || 0;
            stats.lastChanges = Array.isArray(parsed.stats.lastChanges) ? parsed.stats.lastChanges : [];
          }
        }
      } catch {
        // Beschädigter Storage -> Basis behalten
      }
    }
  }

  /**
   * Erzeugt eine KI-v5-Instanz mit den aktuell gelernten Zustandsgewichten V(s).
   * @param {string} id
   * @param {string | number} seed
   */
  function createPlayingBot(id, seed) {
    return createLookaheadBot({
      id,
      weights: new Float64Array(weights),
      depth: 2,
      seed,
    });
  }

  /**
   * Extrahiert die 26 Zustandsmerkmale ψ(s) für das Online-Lernen nach einem Zug.
   * @param {any} state
   * @param {number} playerId
   * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
   */
  function captureStateStep(state, playerId, catalog) {
    if (!state || !catalog) return null;
    try {
      return extractStateFeatures(state, playerId, catalog);
    } catch {
      return null;
    }
  }

  /**
   * Führt ein stabiles Monte-Carlo / TD-Value-Update auf einer Zustands-Trajektorie aus.
   * Verschiebt V(s_t) = w · ψ(s_t) sanft Richtung realem End-Zielwert (Endpunkte + Siegbonus).
   * @param {Float64Array[]} trajectory
   * @param {number} targetValue
   * @param {{ alpha?: number, gamma?: number }} [opts]
   */
  function updateValueWeights(trajectory, targetValue, opts = {}) {
    if (!trajectory || trajectory.length === 0) return;
    const alpha = opts.alpha ?? 0.018;
    const gamma = opts.gamma ?? 0.96;
    const T = trajectory.length;

    const grad = new Float64Array(VALUE_FEATURE_NAMES.length);
    for (let t = 0; t < T; t += 1) {
      const psi = trajectory[t];
      const pred = dot(weights, psi);
      // Clipping verhindert Ausreißer-Sprünge bei extremen Einzelpartien
      const rawErr = targetValue - pred;
      const err = Math.max(-14, Math.min(14, rawErr));
      const disc = Math.pow(gamma, T - 1 - t);

      let normSq = 25;
      for (let k = 0; k < psi.length; k += 1) normSq += psi[k] * psi[k];
      const scale = (disc * err) / normSq;
      for (let k = 0; k < psi.length; k += 1) {
        grad[k] += scale * psi[k];
      }
    }

    for (let k = 0; k < weights.length; k += 1) {
      // Durchschnittlicher Schritt + winziger Anker Richtung vortrainiertem Basismodell (kein Collapse!)
      const step = (alpha * grad[k]) / Math.sqrt(T) + 0.002 * (baseWeights[k] - weights[k]);
      weights[k] += Math.max(-0.18, Math.min(0.18, step));
      if (weights[k] > 8) weights[k] = 8;
      else if (weights[k] < -8) weights[k] = -8;
    }
    gamesTrained += 1;
  }

  /**
   * Lernt nach Abschluss einer Partie aus den Zustands-Trajektorien von KI v5 UND Mensch.
   * @param {{
   *   finalScores: Array<{ playerId: number, totalPoints: number }>,
   *   winners: number[],
   *   aiTrajectories: Array<{ seat: number, trajectory: Float64Array[] }>,
   *   humanTrajectories: Array<{ seat: number, trajectory: Float64Array[] }>,
   * }} matchData
   */
  function learnFromMatch(matchData) {
    const before = new Float64Array(weights);
    const { finalScores, winners, aiTrajectories, humanTrajectories } = matchData;

    const targetForSeat = (seat) => {
      const sc = finalScores.find((s) => s.playerId === seat)?.totalPoints ?? 0;
      const won = winners.includes(seat);
      const bonus = won ? (winners.length === 1 ? 6 : 1) : -3;
      return sc + bonus;
    };

    // 1) Value-Update aus allen KI-v5-Zuständen
    for (const entry of aiTrajectories) {
      updateValueWeights(entry.trajectory, targetForSeat(entry.seat), { alpha: 0.022, gamma: 0.96 });
    }

    // 2) Value-Update aus deinen Zuständen (lernt besonders stark, wenn du viele Punkte holst!)
    for (const entry of humanTrajectories) {
      if (!entry.trajectory.length) continue;
      const isWinner = winners.includes(entry.seat);
      updateValueWeights(entry.trajectory, targetForSeat(entry.seat), {
        alpha: isWinner ? 0.024 : 0.014,
        gamma: 0.96,
      });
    }

    // Statistik aktualisieren (wenn Mensch & KI v5 gemeinsam gespielt haben)
    if (humanTrajectories.length > 0 && aiTrajectories.length > 0) {
      stats.humanMatches += 1;
      const humanSeats = new Set(humanTrajectories.map((h) => h.seat));
      const aiSeats = new Set(aiTrajectories.map((a) => a.seat));
      const aiWon = winners.some((w) => aiSeats.has(w));
      const humanWon = winners.some((w) => humanSeats.has(w));
      if (aiWon && humanWon) stats.tiesVsHuman += 1;
      else if (aiWon) stats.aiWinsVsHuman += 1;
      else if (humanWon) stats.humanWinsVsAi += 1;
    }

    // Top-Änderungen dieser Partie für den KI-Monitor berechnen
    const diffs = [];
    for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
      const delta = weights[i] - before[i];
      if (Math.abs(delta) > 1e-5) {
        diffs.push({ feature: VALUE_FEATURE_NAMES[i], delta });
      }
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    if (diffs.length > 0) {
      stats.lastChanges = diffs.slice(0, 6);
    }

    saveToStorage();
    return { gamesTrained, lastChanges: stats.lastChanges };
  }

  /**
   * Führt N schnelle Self-Play-Partien direkt im Browser aus (Antithetic Perturbation + Value-Update).
   * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
   * @param {number} [count]
   */
  function runQuickSelfPlay(catalog, count = 8) {
    const before = new Float64Array(weights);
    const seedPrefix = `browser-v5-sp-${Date.now()}`;

    for (let g = 0; g < count; g += 1) {
      // Leichte Exploration auf den Kopien, damit das Self-Play neue Linien entdeckt
      const wA = new Float64Array(weights);
      const wB = new Float64Array(weights);
      for (let k = 0; k < weights.length; k += 1) {
        const eps = (Math.random() * 2 - 1) * 0.14;
        wA[k] += eps;
        wB[k] -= eps;
      }

      // Im schnellen Browser-Batch nutzen wir leichtes 2-Ply (beamWidth: 2, maxPly2: 3) -> ~0.2s pro Partie
      const b0 = createLookaheadBot({ id: "sp-a", weights: wA, depth: 2, maxPly1: 10, beamWidth: 2, maxPly2: 3 });
      const b1 = createLookaheadBot({ id: "sp-b", weights: wB, depth: 2, maxPly1: 10, beamWidth: 2, maxPly2: 3 });
      const res = runMatch({ bots: [b0, b1], seed: `${seedPrefix}-${g}`, catalog, maxSteps: 900 });

      const s0 = res.finalScores.find((s) => s.playerId === 0)?.totalPoints ?? 0;
      const s1 = res.finalScores.find((s) => s.playerId === 1)?.totalPoints ?? 0;
      const diff = (s0 - s1) / 25;
      const step = Math.max(-0.08, Math.min(0.08, diff * 0.12));

      // Antithetisches Evolutions-Update: verschiebe w Richtung des stärkeren Kandidaten!
      for (let k = 0; k < weights.length; k += 1) {
        const dir = wA[k] - weights[k];
        weights[k] += step * dir + 0.001 * (baseWeights[k] - weights[k]);
        if (weights[k] > 8) weights[k] = 8;
        else if (weights[k] < -8) weights[k] = -8;
      }
      gamesTrained += 1;
    }

    const diffs = [];
    for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
      const delta = weights[i] - before[i];
      if (Math.abs(delta) > 1e-5) diffs.push({ feature: VALUE_FEATURE_NAMES[i], delta });
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    stats.lastChanges = diffs.slice(0, 6);
    saveToStorage();
    return { gamesTrained };
  }

  function resetToBase() {
    weights = new Float64Array(baseWeights);
    gamesTrained = baseGamesTrained;
    stats.humanMatches = 0;
    stats.aiWinsVsHuman = 0;
    stats.humanWinsVsAi = 0;
    stats.tiesVsHuman = 0;
    stats.lastChanges = [];
    saveToStorage();
  }

  return {
    init,
    createPlayingBot,
    captureStateStep,
    learnFromMatch,
    runQuickSelfPlay,
    resetToBase,
    getSnapshot() {
      return {
        model: exportModel(),
        stats: { ...stats, lastChanges: stats.lastChanges.slice() },
      };
    },
  };
}
