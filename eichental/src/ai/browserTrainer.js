// @ts-check
/**
 * Browser-Lernmanager für die selbstlernende Eichental-KI (Stufe 3).
 *
 * Verantwortlich für:
 * - Laden der vortrainierten Basisgewichte (`./data/ai_linear_weights.json`)
 * - Persistentes Speichern & Laden der weitertrainierten Gewichte in `localStorage`
 * - Aufzeichnen der Züge des Menschen (Imitation Learning) & der KI (Policy Gradient)
 * - Schnelles In-Browser Self-Play-Training (+50 Spiele auf Knopfdruck)
 */

import { materializeAction } from "../bots/base.js";
import { createHeuristicBot } from "../bots/heuristicBot.js";
import { runMatch } from "../simulation/runner.js";
import { ActionType } from "../types.js";
import { extractActionFeatures, FEATURE_NAMES } from "./features.js";
import { computeTerminalReward, createLinearTdBot, dotProduct } from "./linearTdBot.js";

const STORAGE_KEY = "eichental_linear_ai_model_v3";

/**
 * Erzeugt einen Lern-Manager für den Browser.
 */
export function createBrowserAiManager() {
  const master = createLinearTdBot({ id: "browser-master", epsilon: 0, recordTrajectory: false });
  let baseModelCache = null;

  const stats = {
    humanMatches: 0,
    aiWinsVsHuman: 0,
    humanWinsVsAi: 0,
    tiesVsHuman: 0,
    lastChanges: /** @type {Array<{ feature: string, delta: number }>} */ ([]),
  };

  function saveToStorage() {
    if (typeof localStorage === "undefined") return;
    try {
      const payload = {
        model: master.exportModel(),
        stats,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Speicherlimit / Private Mode ignorieren
    }
  }

  async function init(dataBaseUrl = "./data") {
    // 1) Basismodell vom Server laden (Fallback-Reset-Stand)
    try {
      const res = await fetch(`${dataBaseUrl}/ai_linear_weights.json`);
      if (res.ok) {
        baseModelCache = await res.json();
        master.importModel(baseModelCache);
      }
    } catch {
      // Offline / nicht vorhanden -> startet bei 0
    }

    // 2) Lokal weitergelernte Gewichte aus localStorage laden (überschreibt Basis)
    if (typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.model) master.importModel(parsed.model);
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
   * Erzeugt eine Bot-Instanz für eine Partie mit den aktuell gelernten Gewichten.
   * @param {string} id
   * @param {string | number} seed
   */
  function createPlayingBot(id, seed) {
    return createLinearTdBot({
      id,
      name: "Lern-KI",
      seed,
      weights: master.weights,
      // Minimale Softmax-Temperatur 0 -> spielt gegen Menschen immer bestmöglich (greedy)
      epsilon: 0,
      recordTrajectory: true,
    });
  }

  /**
   * Zeichnet einen einzelnen Zug eines menschlichen Spielers als Lernbeispiel auf
   * (vergleicht den gewählten Menschenzug mit dem, was die KI in derselben Lage gewählt hätte).
   * @param {any} obs
   * @param {Record<string, any>} chosenAction
   * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
   */
  function captureHumanStep(obs, chosenAction, catalog) {
    if (!chosenAction || chosenAction.type === ActionType.RESOLVE_CHOICE) return null;
    const chosenFeatures = extractActionFeatures(obs, chosenAction, catalog);

    // Berechne erwartete Merkmale der aktuellen KI-Policy in genau dieser Situation
    const candidates = [];
    const dummyRng = () => 0.5;
    for (const tmpl of obs.legalActions ?? []) {
      const mat = materializeAction(obs, tmpl, catalog, dummyRng, true);
      if (!mat || mat.type === ActionType.RESOLVE_CHOICE) continue;
      const feat = extractActionFeatures(obs, mat, catalog);
      const score = dotProduct(master.weights, feat);
      candidates.push({ feat, score });
    }
    if (candidates.length === 0) {
      return { features: chosenFeatures };
    }

    const temp = 0.35;
    let maxS = -Infinity;
    for (const c of candidates) if (c.score > maxS) maxS = c.score;
    let sumExp = 0;
    const probs = new Float64Array(candidates.length);
    for (let i = 0; i < candidates.length; i += 1) {
      probs[i] = Math.exp((candidates[i].score - maxS) / temp);
      sumExp += probs[i];
    }
    const expectedFeatures = new Float64Array(FEATURE_NAMES.length);
    for (let i = 0; i < candidates.length; i += 1) {
      const p = probs[i] / sumExp;
      const cf = candidates[i].feat;
      for (let k = 0; k < expectedFeatures.length; k += 1) {
        expectedFeatures[k] += p * cf[k];
      }
    }
    return { features: chosenFeatures, expectedFeatures };
  }

  /**
   * Lernt nach Abschluss einer Partie aus allen KI-Zügen UND aus starken Menschen-Zügen.
   * @param {{
   *   finalScores: Array<{ playerId: number, totalPoints: number }>,
   *   winners: number[],
   *   aiTrajectories: Array<{ seat: number, trajectory: any[] }>,
   *   humanTrajectories: Array<{ seat: number, trajectory: any[] }>,
   * }} matchData
   */
  function learnFromMatch(matchData) {
    const before = new Float64Array(master.weights);
    const { finalScores, winners, aiTrajectories, humanTrajectories } = matchData;

    // 1) Policy-Gradient-Update für jede mitspielende Lern-KI
    for (const entry of aiTrajectories) {
      const reward = computeTerminalReward(finalScores, winners, entry.seat);
      master.learnFromEpisode(entry.trajectory, reward, { alpha: 0.035, gamma: 0.99, l2: 0.0004 });
    }

    // 2) Imitation + RL aus deinen Zügen (wenn du gewonnen oder stark gepunktet hast!)
    for (const entry of humanTrajectories) {
      if (!entry.trajectory.length) continue;
      const reward = computeTerminalReward(finalScores, winners, entry.seat);
      if (reward > 0) {
        // Positiver Vorteil: KI lernt deine starken Züge nachzuahmen
        master.learnFromEpisode(entry.trajectory, Math.min(2.0, reward + 0.4), {
          alpha: 0.028,
          gamma: 0.99,
          l2: 0.0003,
        });
      }
    }

    // Statistik aktualisieren (nur wenn Mensch & Lern-KI gemeinsam gespielt haben)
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
    for (let i = 0; i < FEATURE_NAMES.length; i += 1) {
      const delta = master.weights[i] - before[i];
      if (Math.abs(delta) > 1e-5) {
        diffs.push({ feature: FEATURE_NAMES[i], delta });
      }
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    if (diffs.length > 0) {
      stats.lastChanges = diffs.slice(0, 6);
    }

    saveToStorage();
    return { gamesTrained: master.gamesTrained, lastChanges: stats.lastChanges };
  }

  /**
   * Führt N schnelle Self-Play-Spiele direkt im Browser aus (für sofortiges Weitertrainieren).
   * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
   * @param {number} [count]
   */
  function runQuickSelfPlay(catalog, count = 40) {
    const before = new Float64Array(master.weights);
    const seedPrefix = `browser-sp-${Date.now()}`;

    for (let g = 0; g < count; g += 1) {
      const useHeur = g % 4 === 0;
      const p0 = createLinearTdBot({
        id: "sp-0",
        weights: master.weights,
        epsilon: 0.35,
        recordTrajectory: true,
      });
      const p1 = useHeur
        ? createHeuristicBot({ id: "sp-heur" })
        : createLinearTdBot({
            id: "sp-1",
            weights: master.weights,
            epsilon: 0.35,
            recordTrajectory: true,
          });
      const bots = g % 2 === 0 ? [p0, p1] : [p1, p0];
      const res = runMatch({ bots, seed: `${seedPrefix}-${g}`, catalog });
      for (let seat = 0; seat < bots.length; seat += 1) {
        const b = bots[seat];
        if (typeof b.getTrajectory !== "function") continue;
        const reward = computeTerminalReward(res.finalScores, res.winners, seat);
        master.learnFromEpisode(b.getTrajectory(), reward, { alpha: 0.025, gamma: 0.99, l2: 0.0004 });
      }
    }

    const diffs = [];
    for (let i = 0; i < FEATURE_NAMES.length; i += 1) {
      const delta = master.weights[i] - before[i];
      if (Math.abs(delta) > 1e-5) diffs.push({ feature: FEATURE_NAMES[i], delta });
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    stats.lastChanges = diffs.slice(0, 6);
    saveToStorage();
    return { gamesTrained: master.gamesTrained };
  }

  function resetToBase() {
    if (baseModelCache) {
      master.importModel(baseModelCache);
    } else {
      master.weights.fill(0);
    }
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
    captureHumanStep,
    learnFromMatch,
    runQuickSelfPlay,
    resetToBase,
    getSnapshot() {
      return {
        model: master.exportModel(),
        stats: { ...stats, lastChanges: stats.lastChanges.slice() },
      };
    },
  };
}
