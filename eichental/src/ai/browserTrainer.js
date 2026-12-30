// @ts-check
/**
 * Browser-Lernmanager für KI v6 (Mini-AlphaZero: 2-Ply Beam-Search + ResNet-MLP 36→24→1).
 *
 * Verantwortlich für:
 * - Laden des vortrainierten Basismodells (`./data/ai_mlp_value_v6.json`, 949 Parameter)
 * - Persistentes Speichern & Laden der weitertrainierten Gewichte in `localStorage`
 * - Online-Lernen nach jeder Partie gegen dich mittels echter Backpropagation (`mlpModel.trainStep`)
 * - Schnelles In-Browser Self-Play-Training (+8 2-Ply-Partien auf Knopfdruck)
 */

import { runMatch } from "../simulation/runner.js";
import { createLookaheadBot } from "./lookaheadBot.js";
import { createMlpValueModel } from "./mlpValue.js";
import { VALUE_FEATURE_NAMES, extractStateFeatures } from "./stateEval.js";

const STORAGE_KEY = "eichental_mlp_ai_model_v6";

/**
 * Erzeugt den Browser-Lernmanager für KI v6 (Mini-AlphaZero).
 */
export function createBrowserAiManager() {
  const model = createMlpValueModel({ hiddenDim: 24 });
  let baseFlat = model.getFlatParams();
  let baseLinear = new Float64Array(model.wLin);
  let gamesTrained = 4032;
  let baseGamesTrained = 4032;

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
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          model: model.exportJson({ gamesTrained }),
          stats,
        }),
      );
    } catch {
      // Speicherlimit / Private Mode ignorieren
    }
  }

  async function init(dataBaseUrl = "./data") {
    // 1) Vortrainiertes v6 ResNet-MLP-Basismodell vom Server laden
    try {
      const res = await fetch(`${dataBaseUrl}/ai_mlp_value_v6.json`);
      if (res.ok) {
        const baseJson = await res.json();
        model.importJson(baseJson);
        if (typeof baseJson.gamesTrained === "number") gamesTrained = baseJson.gamesTrained;
        baseFlat = model.getFlatParams();
        baseLinear = new Float64Array(model.wLin);
        baseGamesTrained = gamesTrained;
      }
    } catch {
      // Fallback: Default-Gewichte bleiben aktiv
    }

    // 2) Lokal weitergelerntes Modell aus localStorage laden
    if (typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.model) {
            model.importJson(parsed.model);
            if (typeof parsed.model.gamesTrained === "number") {
              gamesTrained = parsed.model.gamesTrained;
            }
          }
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
   * Erzeugt eine spielbereite KI-v6-Instanz (2-Ply Beam-Search + ResNet-MLP).
   * @param {string} id
   * @param {string | number} seed
   */
  function createPlayingBot(id, seed) {
    const clone = createMlpValueModel({ hiddenDim: model.hiddenDim });
    clone.setFlatParams(model.getFlatParams());
    return createLookaheadBot({
      id,
      mlpModel: clone,
      depth: 2,
      maxPly1: 18,
      beamWidth: 5,
      maxPly2: 7,
      seed,
    });
  }

  /**
   * Extrahiert die 36 Zustandsmerkmale ψ(s) für das Online-Backpropagation-Lernen.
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
   * Trainiert das ResNet-MLP per Backpropagation rückwärts über eine Zustands-Trajektorie.
   * @param {Float64Array[]} trajectory
   * @param {number} targetValue
   * @param {{ lrLin?: number, lrMlp?: number, gamma?: number }} [opts]
   */
  function trainTrajectory(trajectory, targetValue, opts = {}) {
    if (!trajectory || trajectory.length === 0) return;
    const lrLin = opts.lrLin ?? 0.012;
    const lrMlp = opts.lrMlp ?? 0.003;
    const gamma = opts.gamma ?? 0.96;
    const T = trajectory.length;
    const scale = 1 / Math.sqrt(T);

    for (let t = T - 1; t >= 0; t -= 1) {
      const disc = Math.pow(gamma, T - 1 - t);
      model.trainStep(trajectory[t], targetValue, {
        lrLin: lrLin * scale,
        lrMlp: lrMlp * scale,
        weight: disc,
        baseLinear,
      });
    }
    gamesTrained += 1;
  }

  /**
   * Lernt nach Abschluss einer Partie per Backpropagation aus KI-v6-Zuständen UND deinen Zuständen.
   */
  function learnFromMatch(matchData) {
    const beforeLin = new Float64Array(model.wLin);
    const { finalScores, winners, aiTrajectories, humanTrajectories } = matchData;

    const targetForSeat = (seat) => {
      const sc = finalScores.find((s) => s.playerId === seat)?.totalPoints ?? 0;
      const won = winners.includes(seat);
      const bonus = won ? (winners.length === 1 ? 6 : 1) : -3;
      return sc + bonus;
    };

    for (const entry of aiTrajectories) {
      trainTrajectory(entry.trajectory, targetForSeat(entry.seat), { lrLin: 0.014, lrMlp: 0.0035 });
    }

    for (const entry of humanTrajectories) {
      if (!entry.trajectory.length) continue;
      const isWinner = winners.includes(entry.seat);
      trainTrajectory(entry.trajectory, targetForSeat(entry.seat), {
        lrLin: isWinner ? 0.016 : 0.009,
        lrMlp: isWinner ? 0.004 : 0.002,
      });
    }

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

    const diffs = [];
    for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
      const delta = model.wLin[i] - beforeLin[i];
      if (Math.abs(delta) > 1e-5) diffs.push({ feature: VALUE_FEATURE_NAMES[i], delta });
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    if (diffs.length > 0) stats.lastChanges = diffs.slice(0, 6);

    saveToStorage();
    return { gamesTrained, lastChanges: stats.lastChanges };
  }

  /**
   * Führt N schnelle 2-Ply Self-Play-Partien direkt im Browser aus (Antithetic Perturbation auf allen 949 Parametern).
   */
  function runQuickSelfPlay(catalog, count = 8) {
    const beforeLin = new Float64Array(model.wLin);
    const seedPrefix = `browser-v6-sp-${Date.now()}`;
    const P = model.totalParams;
    const inputDim = VALUE_FEATURE_NAMES.length;

    for (let g = 0; g < count; g += 1) {
      const cur = model.getFlatParams();
      const wA = new Float64Array(P);
      const wB = new Float64Array(P);
      for (let k = 0; k < P; k += 1) {
        const sig = k < inputDim ? 0.1 : 0.04;
        const eps = (Math.random() * 2 - 1) * sig;
        wA[k] = cur[k] + eps;
        wB[k] = cur[k] - eps;
      }

      const mA = createMlpValueModel({ hiddenDim: model.hiddenDim });
      const mB = createMlpValueModel({ hiddenDim: model.hiddenDim });
      mA.setFlatParams(wA);
      mB.setFlatParams(wB);

      const b0 = createLookaheadBot({ id: "sp-a", mlpModel: mA, depth: 2, maxPly1: 10, beamWidth: 2, maxPly2: 3 });
      const b1 = createLookaheadBot({ id: "sp-b", mlpModel: mB, depth: 2, maxPly1: 10, beamWidth: 2, maxPly2: 3 });
      const res = runMatch({ bots: [b0, b1], seed: `${seedPrefix}-${g}`, catalog, maxSteps: 900 });

      const s0 = res.finalScores.find((s) => s.playerId === 0)?.totalPoints ?? 0;
      const s1 = res.finalScores.find((s) => s.playerId === 1)?.totalPoints ?? 0;
      const step = Math.max(-0.08, Math.min(0.08, ((s0 - s1) / 25) * 0.12));

      for (let k = 0; k < P; k += 1) {
        const dir = wA[k] - cur[k];
        cur[k] += step * dir + 0.001 * (baseFlat[k] - cur[k]);
        const lim = k < inputDim ? 8 : 3.5;
        if (cur[k] > lim) cur[k] = lim;
        else if (cur[k] < -lim) cur[k] = -lim;
      }
      model.setFlatParams(cur);
      gamesTrained += 1;
    }

    const diffs = [];
    for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
      const delta = model.wLin[i] - beforeLin[i];
      if (Math.abs(delta) > 1e-5) diffs.push({ feature: VALUE_FEATURE_NAMES[i], delta });
    }
    diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    stats.lastChanges = diffs.slice(0, 6);
    saveToStorage();
    return { gamesTrained };
  }

  function resetToBase() {
    model.setFlatParams(baseFlat);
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
        model: model.exportJson({ gamesTrained }),
        stats: { ...stats, lastChanges: stats.lastChanges.slice() },
      };
    },
  };
}
