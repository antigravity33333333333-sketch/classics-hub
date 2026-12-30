// @ts-check
/**
 * Browser-Lernmanager für KI v7 ("Schwer": AlphaZero-MCTS + ResNet-MLP 42→28→1, 1.275 Parameter).
 *
 * Verantwortlich für:
 * - Laden des vortrainierten Basismodells (`./data/ai_mlp_value_v7.json`)
 * - Persistentes Speichern & Laden der weitertrainierten Gewichte in `localStorage`
 * - Online-Lernen nach jeder Partie gegen dich mittels echter Backpropagation (`model.trainStep`)
 * - Schnelles In-Browser MCTS-Self-Play-Training (+4 MCTS-Partien auf Knopfdruck)
 */

import { runMatch } from "../simulation/runner.js";
import { createMctsBot } from "./mctsBot.js";
import { createMlpValueModel } from "./mlpValue.js";
import { VALUE_FEATURE_NAMES, extractStateFeatures } from "./stateEval.js";

const STORAGE_KEY = "eichental_mcts_ai_model_v7";

/**
 * Erzeugt den Browser-Lernmanager für KI v7 (Schwer · AlphaZero-MCTS).
 */
export function createBrowserAiManager() {
  const inputDim = VALUE_FEATURE_NAMES.length;
  const model = createMlpValueModel({ inputDim, hiddenDim: 28 });
  let baseFlat = model.getFlatParams();
  let baseLinear = new Float64Array(model.wLin);
  let gamesTrained = 1280;
  let baseGamesTrained = 1280;

  const createEmptySideStats = () => ({
    games: 0,
    max: null,
    min: null,
    total: 0,
    cards: 0,
    tokens: 0,
    prosperity: 0,
    journey: 0,
    basicEvents: 0,
    specialEvents: 0,
  });

  const normalizeSideStats = (raw) => {
    const base = createEmptySideStats();
    if (!raw || typeof raw !== "object") return base;
    base.games = Number(raw.games) || 0;
    base.max = typeof raw.max === "number" ? raw.max : null;
    base.min = typeof raw.min === "number" ? raw.min : null;
    base.total = Number(raw.total) || 0;
    base.cards = Number(raw.cards) || 0;
    base.tokens = Number(raw.tokens) || 0;
    base.prosperity = Number(raw.prosperity) || 0;
    base.journey = Number(raw.journey) || 0;
    base.basicEvents = Number(raw.basicEvents) || 0;
    base.specialEvents = Number(raw.specialEvents) || 0;
    return base;
  };

  const recordSideScore = (bucket, scoreEntry) => {
    if (!scoreEntry) return;
    const pts = Number(scoreEntry.totalPoints) || 0;
    bucket.games += 1;
    bucket.max = bucket.max === null ? pts : Math.max(bucket.max, pts);
    bucket.min = bucket.min === null ? pts : Math.min(bucket.min, pts);
    bucket.total += pts;
    bucket.cards += Number(scoreEntry.cardPoints) || 0;
    bucket.tokens += Number(scoreEntry.tokenPoints) || 0;
    bucket.prosperity += Number(scoreEntry.prosperityPoints) || 0;
    bucket.journey += Number(scoreEntry.journeyPoints) || 0;
    bucket.basicEvents += Number(scoreEntry.basicEventPoints) || 0;
    bucket.specialEvents += Number(scoreEntry.specialEventPoints) || 0;
  };

  const stats = {
    humanMatches: 0,
    aiWinsVsHuman: 0,
    humanWinsVsAi: 0,
    tiesVsHuman: 0,
    scoreStats: {
      human: createEmptySideStats(),
      ai: createEmptySideStats(),
    },
    lastChanges: /** @type {Array<{ feature: string, delta: number }>} */ ([]),
  };

  function exportV7Model() {
    const json = model.exportJson({ gamesTrained });
    json.version = "7.0.0";
    json.algorithm = "KI v7 (Schwer): AlphaZero-MCTS (PUCT + Gegner-Züge + ResNet-MLP 42→28→1)";
    return json;
  }

  function saveToStorage() {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          model: exportV7Model(),
          stats,
        }),
      );
    } catch {
      // Speicherlimit / Private Mode ignorieren
    }
  }

  async function init(dataBaseUrl = "./data") {
    // 1) Vortrainiertes v7 AlphaZero-MCTS-Basismodell vom Server laden
    try {
      const res = await fetch(`${dataBaseUrl}/ai_mlp_value_v7.json`);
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
            stats.scoreStats = {
              human: normalizeSideStats(parsed.stats.scoreStats?.human),
              ai: normalizeSideStats(parsed.stats.scoreStats?.ai),
            };
            stats.lastChanges = Array.isArray(parsed.stats.lastChanges) ? parsed.stats.lastChanges : [];
          }
        }
      } catch {
        // Beschädigter Storage -> Basis behalten
      }
    }
  }

  /**
   * Erzeugt eine spielbereite KI-v7-Instanz (AlphaZero-MCTS mit 180 Simulationen / 420ms Budget).
   * @param {string} id
   * @param {string | number} seed
   */
  function createPlayingBot(id, seed) {
    const clone = createMlpValueModel({ inputDim: model.inputDim, hiddenDim: model.hiddenDim });
    clone.setFlatParams(model.getFlatParams());
    return createMctsBot({
      id,
      mlpModel: clone,
      simulations: 180,
      timeBudgetMs: 420,
      cPuct: 0.65,
      maxBranching: 10,
      seed,
    });
  }

  /**
   * Extrahiert die 42 Zustandsmerkmale ψ(s) für das Online-Backpropagation-Lernen.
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
   * Lernt nach Abschluss einer Partie per Backpropagation aus KI-v7-Zuständen UND deinen Zuständen.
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

      for (const h of humanTrajectories) {
        recordSideScore(stats.scoreStats.human, finalScores.find((s) => s.playerId === h.seat));
      }
      for (const a of aiTrajectories) {
        recordSideScore(stats.scoreStats.ai, finalScores.find((s) => s.playerId === a.seat));
      }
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
   * Führt N schnelle MCTS-Self-Play-Partien direkt im Browser aus (Antithetic Perturbation).
   */
  function runQuickSelfPlay(catalog, count = 4) {
    const beforeLin = new Float64Array(model.wLin);
    const seedPrefix = `browser-v7-mcts-${Date.now()}`;
    const P = model.totalParams;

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

      const mA = createMlpValueModel({ inputDim: model.inputDim, hiddenDim: model.hiddenDim });
      const mB = createMlpValueModel({ inputDim: model.inputDim, hiddenDim: model.hiddenDim });
      mA.setFlatParams(wA);
      mB.setFlatParams(wB);

      const b0 = createMctsBot({ id: "sp-a", mlpModel: mA, simulations: 45, timeBudgetMs: 0, maxBranching: 8 });
      const b1 = createMctsBot({ id: "sp-b", mlpModel: mB, simulations: 45, timeBudgetMs: 0, maxBranching: 8 });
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
    stats.scoreStats = {
      human: createEmptySideStats(),
      ai: createEmptySideStats(),
    };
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
        model: exportV7Model(),
        stats: {
          ...stats,
          scoreStats: {
            human: { ...stats.scoreStats.human },
            ai: { ...stats.scoreStats.ai },
          },
          lastChanges: stats.lastChanges.slice(),
        },
      };
    },
  };
}
