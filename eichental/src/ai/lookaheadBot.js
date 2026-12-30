// @ts-check
/**
 * Stufe 4A: 2-Ply Beam-Search Lookahead-KI mit gelernter Zustandsbewertung V(s).
 *
 * Wie ein Mini-AlphaZero für Eichental:
 * 1. Faire Determinization aus `PlayerObservation` (kein Zugriff auf verstecktes Deck/Gegnerhand).
 * 2. Ply 1: Simuliert die vielversprechendsten legalen Züge über die echte Engine und bewertet V(s1).
 * 3. Ply 2 (Beam-Search): Für die Top-Kandidaten aus Ply 1 wird der beste eigene Folgezug
 *    simuliert (entdeckt automatisch Ketten wie "Ressource holen -> Bauwerk -> Gratis-Wesen"
 *    oder "Karte spielen -> Spektakel sichern").
 * 4. Die 26 Gewichte von V(s) werden selbstlernend per Antithetic NES optimiert.
 */

import { createBotRng, materializeAction } from "../bots/base.js";
import { applyAction, getLegalActions } from "../engine/engine.js";
import { buildObservation } from "../observations/builder.js";
import { ActionType, ChoiceType, GamePhase } from "../types.js";
import { createMlpValueModel } from "./mlpValue.js";
import {
  DEFAULT_VALUE_WEIGHTS,
  VALUE_FEATURE_NAMES,
  evaluateState,
  extractStateFeatures,
  reconstructSimulationState,
  valueWeightsToArray,
} from "./stateEval.js";

/**
 * Schnelle Vor-Priorisierung, falls sehr viele legale Aktionen gleichzeitig existieren.
 */
function quickActionPriority(act, obs, catalog) {
  switch (act.type) {
    case ActionType.CLAIM_SPECIAL_EVENT:
      return 100;
    case ActionType.CLAIM_BASIC_EVENT:
      return 95;
    case ActionType.PLAY_CARD: {
      const self = obs.players[obs.viewerId];
      const list = act.source === "hand" ? self.hand : obs.meadow;
      const inst = list.find((c) => c.instanceId === act.instanceId);
      const def = inst ? catalog.cardsById.get(inst.cardId) : null;
      const free = act.paymentMode === "occupied_token" ? 30 : 0;
      return 50 + free + (def?.points ?? 0) * 5 + (def?.card_type === "Wohlstandskarte" ? 10 : 0);
    }
    case ActionType.PLACE_WORKER_JOURNEY:
      return 65 + Number(String(act.journeyId).split("_")[1] || 0) * 4;
    case ActionType.PLACE_WORKER_FOREST:
      return 48;
    case ActionType.PLACE_WORKER_CARD:
      return 44;
    case ActionType.PLACE_WORKER_BASIC:
      return 40;
    case ActionType.PLACE_WORKER_HAVEN:
      return 25;
    case ActionType.PREPARE_FOR_SEASON:
      return 35;
    case ActionType.PASS:
      return 10;
    default:
      return 0;
  }
}

/**
 * Simuliert einen einzelnen Zug (inkl. automatischer Auflösung direkter pendingChoices)
 * auf einer Kopie von `baseState`. Gibt den resultierenden `GameState` oder `null` bei Fehler zurück.
 */
function simulateMove(baseState, action, playerId, catalog, nextFloat) {
  try {
    let st = applyAction(baseState, action, catalog).state;
    let guard = 0;
    while (st.phase === GamePhase.PLAYING && st.pendingChoice !== null && guard < 5) {
      const chPlayer = st.pendingChoice.playerId;
      const chObs = buildObservation(st, chPlayer, catalog);
      const chTmpl = chObs.legalActions[0];
      if (!chTmpl) break;
      const chMat = materializeAction(chObs, chTmpl, catalog, nextFloat, true);
      if (!chMat) break;
      st = applyAction(st, chMat, catalog).state;
      guard += 1;
    }
    return st;
  } catch {
    return null;
  }
}

/**
 * Erstellt die Stufe-4A/4B Lookahead-KI (unterstützt sowohl lineares V(s) als auch ResNet-MLP V_θ(s)).
 * @param {{
 *   id?: string,
 *   weights?: Record<string, number> | Float64Array,
 *   mlpModel?: ReturnType<typeof createMlpValueModel> | null,
 *   modelJson?: Record<string, any> | null,
 *   depth?: 1 | 2,
 *   maxPly1?: number,
 *   beamWidth?: number,
 *   maxPly2?: number,
 *   seed?: number | string,
 * }} [options]
 */
export function createLookaheadBot(options = {}) {
  const id = options.id ?? "lookahead_ai";
  const depth = options.depth ?? 2;
  const maxPly1 = options.maxPly1 ?? 18;
  const beamWidth = options.beamWidth ?? 5;
  const maxPly2 = options.maxPly2 ?? 7;
  let mlpModel = options.mlpModel ?? null;
  let weights = valueWeightsToArray(options.weights ?? DEFAULT_VALUE_WEIGHTS);
  if (!mlpModel && options.modelJson?.mlp) {
    mlpModel = createMlpValueModel({ hiddenDim: options.modelJson.architecture?.hiddenDim ?? 24 });
    mlpModel.importJson(options.modelJson);
  } else if (options.modelJson?.weights && !options.weights) {
    weights = valueWeightsToArray(options.modelJson.weights);
  }
  let nextFloat = createBotRng(options.seed ?? "lookahead-default");
  let stepCounter = 0;

  const evalStateFor = (state, viewerId, catalog) => {
    if (mlpModel) {
      return mlpModel.forward(extractStateFeatures(state, viewerId, catalog));
    }
    return evaluateState(state, viewerId, catalog, weights);
  };

  return {
    id,
    name: mlpModel
      ? "KI v6 (Mini-AlphaZero)"
      : depth >= 2
        ? "KI v5 (2-Ply Vorausschau)"
        : "KI v5 (1-Ply Vorausschau)",
    reset(playerId, seed) {
      nextFloat = createBotRng(`${id}:${seed}:${playerId}`);
      stepCounter = 0;
    },
    getWeights() {
      return mlpModel ? mlpModel.wLin : weights;
    },
    exportModel() {
      if (mlpModel) return mlpModel.exportJson();
      const weightObj = {};
      for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
        weightObj[VALUE_FEATURE_NAMES[i]] = Number(weights[i].toFixed(5));
      }
      return {
        version: "5.0.0",
        algorithm: "Lookahead Value-KI (2-Ply Beam-Search + Antithetic NES)",
        depth,
        featureCount: VALUE_FEATURE_NAMES.length,
        weights: weightObj,
      };
    },
    importModel(json) {
      if (json?.mlp) {
        mlpModel = createMlpValueModel({ hiddenDim: json.architecture?.hiddenDim ?? 24 });
        mlpModel.importJson(json);
      } else if (json?.weights) {
        mlpModel = null;
        weights = valueWeightsToArray(json.weights);
      }
    },
    chooseAction(obs, legalActions, catalog) {
      stepCounter += 1;
      const viewerId = obs.viewerId;

      // Bei wertvollen Karten-Entscheidungen (Brieftaube, Königin, Waldschenke, Fegerhörnchen)
      // echte Optionen per V(s) vergleichen statt blind erste Karte zu nehmen!
      if (legalActions.length === 1 && legalActions[0].type === ActionType.RESOLVE_CHOICE && obs.pendingChoice) {
        const ch = obs.pendingChoice;
        const baseChoice = { type: ActionType.RESOLVE_CHOICE, playerId: viewerId };
        const choiceOpts = [];
        if (ch.type === ChoiceType.PLAY_ONE_OF_REVEALED) {
          for (const c of ch.revealedCards ?? []) {
            choiceOpts.push({ ...baseChoice, playInstanceId: c.instanceId });
          }
          choiceOpts.push({ ...baseChoice, playInstanceId: null });
        } else if (ch.type === ChoiceType.CHOOSE_PRODUCTION_CARD) {
          for (const t of ch.targets ?? []) {
            choiceOpts.push({
              ...baseChoice,
              targetOwnerPlayerId: t.ownerPlayerId,
              targetInstanceId: t.instanceId,
            });
          }
        } else if (ch.type === ChoiceType.UNDERTAKER_TAKE_MEADOW) {
          for (const m of obs.meadow) {
            choiceOpts.push({ ...baseChoice, takeMeadowInstanceId: m.instanceId });
          }
        }
        if (choiceOpts.length > 1) {
          const detSeed = `${id}-ch-${obs.turnNumber}-${stepCounter}`;
          const baseState = reconstructSimulationState(obs, catalog, detSeed);
          let bestOpt = null;
          let bestVal = -Infinity;
          for (const opt of choiceOpts) {
            const st = simulateMove(baseState, opt, viewerId, catalog, nextFloat);
            if (!st) continue;
            const v = evalStateFor(st, viewerId, catalog);
            if (v > bestVal) {
              bestVal = v;
              bestOpt = opt;
            }
          }
          if (bestOpt) return bestOpt;
        }
        return materializeAction(obs, legalActions[0], catalog, nextFloat, true) ?? legalActions[0];
      }

      // Offene Entscheidung direkt auflösen (oder wenn nur 1 Aktion legal ist)
      if (legalActions.length === 1) {
        return materializeAction(obs, legalActions[0], catalog, nextFloat, true) ?? legalActions[0];
      }

      // Materialisiere alle legalen Aktionen
      /** @type {Array<{ mat: Record<string, any>, prio: number }>} */
      const candidates = [];
      for (const tmpl of legalActions) {
        const mat = materializeAction(obs, tmpl, catalog, nextFloat, true);
        if (!mat) continue;
        if (mat.type === ActionType.RESOLVE_CHOICE) return mat;
        candidates.push({ mat, prio: quickActionPriority(mat, obs, catalog) });
      }
      if (candidates.length === 0) return legalActions[0];
      if (candidates.length === 1) return candidates[0].mat;

      // Begrenze Ply 1 auf die vielversprechendsten `maxPly1` Kandidaten
      if (candidates.length > maxPly1) {
        candidates.sort((a, b) => b.prio - a.prio);
        candidates.length = maxPly1;
      }

      // Faire Determinization aus PlayerObservation
      const detSeed = `${id}-${obs.turnNumber}-${stepCounter}-${Math.floor(nextFloat() * 1e9)}`;
      const baseState = reconstructSimulationState(obs, catalog, detSeed);

      // --- PLY 1: Alle Kandidaten simulieren & mit V(s1) bewerten ---
      /** @type {Array<{ mat: Record<string, any>, state1: any, v1: number, score: number }>} */
      const ply1Results = [];
      for (const { mat } of candidates) {
        const state1 = simulateMove(baseState, mat, viewerId, catalog, nextFloat);
        if (!state1) continue;
        const v1 = evalStateFor(state1, viewerId, catalog);
        ply1Results.push({ mat, state1, v1, score: v1 });
      }

      if (ply1Results.length === 0) return candidates[0].mat;

      // Sortiere nach V(s1) absteigend
      ply1Results.sort((a, b) => b.v1 - a.v1);

      // --- PLY 2 (Beam-Search): Für Top-`beamWidth` Kandidaten besten eigenen Folgezug prüfen ---
      if (depth >= 2 && ply1Results.length > 1) {
        const topK = Math.min(beamWidth, ply1Results.length);
        for (let b = 0; b < topK; b += 1) {
          const item = ply1Results[b];
          const p1 = item.state1.players[viewerId];

          // Wenn Spiel vorbei oder Spieler hat gepasst -> kein Folgezug
          if (item.state1.phase !== GamePhase.PLAYING || p1.passed) {
            item.score = item.v1;
            continue;
          }

          // Eigenen nächsten Zug simulieren (Self-Beam)
          const sim2Base = structuredClone(item.state1);
          sim2Base.currentPlayer = viewerId;
          const nextLegal = getLegalActions(sim2Base, catalog);
          if (nextLegal.length === 0) {
            item.score = item.v1;
            continue;
          }

          const obs2 = buildObservation(sim2Base, viewerId, catalog);
          const ply2Cands = [];
          for (const t2 of nextLegal) {
            // In Ply 2 kein vorzeitiges PASS bevorzugen, solange noch echte Züge da sind
            if (t2.type === ActionType.PASS && nextLegal.length > 1) continue;
            const m2 = materializeAction(obs2, t2, catalog, nextFloat, true);
            if (!m2) continue;
            ply2Cands.push({ mat: m2, prio: quickActionPriority(m2, obs2, catalog) });
          }

          if (ply2Cands.length === 0) {
            item.score = item.v1;
            continue;
          }

          if (ply2Cands.length > maxPly2) {
            ply2Cands.sort((a, b) => b.prio - a.prio);
            ply2Cands.length = maxPly2;
          }

          let bestV2 = item.v1;
          for (const c2 of ply2Cands) {
            const state2 = simulateMove(sim2Base, c2.mat, viewerId, catalog, nextFloat);
            if (!state2) continue;
            const v2 = evalStateFor(state2, viewerId, catalog);
            if (v2 > bestV2) bestV2 = v2;
          }

          // Kombiniere sofortigen Zustandsgewinn V(s1) + 2-Zug-Kombo-Potenzial V(s2)
          item.score = 0.35 * item.v1 + 0.65 * bestV2;
        }
      }

      // Wähle Aktion mit höchstem Gesamtscore (+ winziger Tie-Break)
      let best = ply1Results[0];
      for (let k = 1; k < ply1Results.length; k += 1) {
        if (ply1Results[k].score > best.score + 1e-6) {
          best = ply1Results[k];
        }
      }
      return best.mat;
    },
  };
}
