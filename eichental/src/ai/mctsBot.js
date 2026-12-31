// @ts-check
/**
 * KI v7 ("Schwer"): Echtes AlphaZero-MCTS (Monte-Carlo Tree Search mit PUCT + ResNet-MLP V_θ(s)).
 *
 * Unterschiede zu KI v6 (2-Ply Self-Beam):
 * 1. Echter Suchbaum mit PUCT-Exploration:
 *      PUCT(s, a) = Q(s, a) + c_puct * P(s, a) * sqrt(N(s)) / (1 + N(s, a))
 * 2. Echte Gegner-Züge im Suchbaum (2-Spieler-Interaktion!):
 *      Jeder Knoten wertet aus Sicht des gerade handelnden Spielers mittels
 *      v_rel(s, p) = tanh((V_θ(s, p) - V_θ(s, opp)) / 22).
 *      Dadurch erkennt MCTS von selbst:
 *      - Langzeit-Kombos über 3–6 eigene Züge (über den Saisonwechsel hinaus!)
 *      - Gegner-Blockaden (knappe Spektakel, Zusatzorte, starke Wiesenkarten wegschnappen)
 * 3. Faire Determinization aus `PlayerObservation` (kein Zugriff auf versteckte Karten!).
 * 4. Volle Choice-Suche für wertvolle Karteneffekte (Brieftaube, Fegerhörnchen, Grabwächterin,
 *    Waldschenke, Waldkönigin, Spielmann).
 */

import { createBotRng, materializeAction } from "../bots/base.js";
import { applyAction, calculateFinalScores, getLegalActions } from "../engine/engine.js";
import { buildObservation } from "../observations/builder.js";
import { ActionType, ChoiceType, GamePhase, Season } from "../types.js";
import { extractActionFeatures } from "./features.js";
import { createMlpValueModel } from "./mlpValue.js";
import { createPolicyNet } from "./policyNet.js";
import {
  DEFAULT_VALUE_WEIGHTS,
  VALUE_FEATURE_NAMES,
  evaluateState,
  extractStateFeatures,
  reconstructSimulationState,
  valueWeightsToArray,
} from "./stateEval.js";

/**
 * Schnelle Prior-Bewertung P(s, a) für PUCT-Exploration.
 * Sorgt dafür, dass MCTS vielversprechende Züge (Events, Wohlstandskarten, Gratis-Paarungen,
 * starke Ressourcen-Orte) zuerst tief durchsucht, ohne andere Züge auszuschließen.
 */
function actionPriorLogit(act, obs, catalog) {
  const self = obs.players[obs.viewerId];
  switch (act.type) {
    case ActionType.CLAIM_SPECIAL_EVENT:
      return 3.4;
    case ActionType.CLAIM_BASIC_EVENT:
      return 3.1;
    case ActionType.PLAY_CARD: {
      const list = act.source === "hand" ? self.hand : obs.meadow;
      const inst = list.find((c) => c.instanceId === act.instanceId);
      const def = inst ? catalog.cardsById.get(inst.cardId) : null;
      if (!def) return 0.5;
      let logit = 1.4 + (def.points ?? 0) * 0.32;
      if (act.paymentMode === "occupied_token") logit += 1.4;
      if (def.card_type === "Wohlstandskarte") logit += 0.9;
      if (def.card_type === "Produktionskarte" && self.season !== Season.AUTUMN) logit += 0.55;
      if (def.id === "construction_ruine") logit -= 2.2;
      return logit;
    }
    case ActionType.PLACE_WORKER_JOURNEY:
      return 1.6 + Number(String(act.journeyId).split("_")[1] || 0) * 0.25;
    case ActionType.PLACE_WORKER_FOREST:
      return 1.5;
    case ActionType.PLACE_WORKER_CARD:
      return 1.35;
    case ActionType.PLACE_WORKER_BASIC:
      return 1.15;
    case ActionType.PLACE_WORKER_HAVEN:
      return 0.45;
    case ActionType.PREPARE_FOR_SEASON:
      return self.availableWorkers === 0 ? 1.8 : -0.6;
    case ActionType.PASS:
      return self.availableWorkers === 0 ? 0.6 : -2.5;
    default:
      return 0.0;
  }
}

/**
 * Simuliert einen einzelnen Zug auf `baseState` (inkl. Auflösung direkter pendingChoices).
 */
function stepSimulation(baseState, action, catalog, nextFloat) {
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
 * Erstellt die KI v7 ("Schwer") mit echtem AlphaZero-MCTS (PUCT + Gegner-Züge + ResNet-MLP).
 * @param {{
 *   id?: string,
 *   weights?: Record<string, number> | Float64Array,
 *   mlpModel?: ReturnType<typeof createMlpValueModel> | null,
 *   policyNet?: ReturnType<typeof createPolicyNet> | null,
 *   modelJson?: Record<string, any> | null,
 *   simulations?: number,
 *   timeBudgetMs?: number,
 *   cPuct?: number,
 *   maxBranching?: number,
 *   temperature?: number,
 *   recordPolicyTargets?: boolean,
 *   seed?: number | string,
 * }} [options]
 */
export function createMctsBot(options = {}) {
  const id = options.id ?? "mcts_v7";
  const simulations = options.simulations ?? 160;
  const timeBudgetMs = options.timeBudgetMs ?? 350;
  const cPuct = options.cPuct ?? 0.65;
  const maxBranching = options.maxBranching ?? 10;
  const temperature = options.temperature ?? 0;
  const recordPolicyTargets = Boolean(options.recordPolicyTargets);

  let mlpModel = options.mlpModel ?? null;
  let policyNet = options.policyNet ?? null;
  let weights = valueWeightsToArray(options.weights ?? DEFAULT_VALUE_WEIGHTS);
  if (!mlpModel && options.modelJson?.mlp) {
    mlpModel = createMlpValueModel({
      inputDim: options.modelJson.architecture?.inputDim ?? VALUE_FEATURE_NAMES.length,
      hiddenDim: options.modelJson.architecture?.hiddenDim ?? 28,
      hiddenDim2: options.modelJson.architecture?.hiddenDim2 ?? 0,
    });
    mlpModel.importJson(options.modelJson);
  } else if (options.modelJson?.weights && !options.weights) {
    weights = valueWeightsToArray(options.modelJson.weights);
  }
  if (!policyNet && options.modelJson?.policy) {
    policyNet = createPolicyNet({ hiddenDim: options.modelJson.policy.hiddenDim ?? 24 });
    policyNet.importJson(options.modelJson.policy);
  }

  let nextFloat = createBotRng(options.seed ?? "mcts-v7-default");
  let stepCounter = 0;
  /** @type {Array<{ featuresList: Float64Array[], targetProbs: number[] }>} */
  let recordedPolicies = [];

  /** Bewertet einen Zustand für einen einzelnen Spieler p mittels ResNet-MLP oder Linear. */
  const rawEval = (state, pid, catalog) => {
    if (mlpModel) {
      return mlpModel.forward(extractStateFeatures(state, pid, catalog));
    }
    return evaluateState(state, pid, catalog, weights);
  };

  /**
   * Paritäts-freie Max^n-Bewertung in [-1, +1] für Spieler `pid`, zentriert auf den Wurzel-Zustand `rootBaseVals`.
   * Warum das bei Eurogames wie Eichental so viel stärker ist als Nullsummen-(V_me - V_opp):
   * - Keine Oszillation zwischen ungerader Tiefe (nach eigenem Zug) und gerader Tiefe (nach Gegner-Zug)!
   * - Der Gegner maximiert im Baum sein eigenes V_opp -> schnappt uns also realistisch Wiesenkarten,
   *   Zusatzorte & Spektakel weg!
   * - Bei GAME_END zählt das echte Endergebnis (Punkte + Siegbonus).
   */
  const evalPlayerNormalized = (state, playerId, rootBaseVals, catalog) => {
    if (state.phase === GamePhase.GAME_END && state.finalScores) {
      const mySc = state.finalScores.find((s) => s.playerId === playerId)?.totalPoints ?? 0;
      const won = state.winners.includes(playerId);
      const winBonus = won ? (state.winners.length === 1 ? 8 : 0) : -8;
      return Math.tanh((mySc + winBonus - rootBaseVals[playerId]) / 14);
    }

    const myVal = rawEval(state, playerId, catalog);
    return Math.tanh((myVal - rootBaseVals[playerId]) / 14);
  };

  /**
   * Bereitet alle expandierbaren Kinder (materialisierte Aktionen + Softmax-Priors) für einen Knoten vor.
   */
  const buildNodeChildren = (state, catalog, branchLimit) => {
    if (state.phase !== GamePhase.PLAYING) return [];
    const actingPlayer = state.pendingChoice ? state.pendingChoice.playerId : state.currentPlayer;
    const legal = getLegalActions(state, catalog);
    if (legal.length === 0) return [];

    const obs = buildObservation(state, actingPlayer, catalog);
    const items = [];
    for (const tmpl of legal) {
      const mat = materializeAction(obs, tmpl, catalog, nextFloat, true);
      if (!mat) continue;
      // Nutze das gelernte AlphaZero Policy-Netz P_φ(s, a) für tiefere Baumebenen (Fallback: Heuristik-Prior)
      const logit = policyNet
        ? policyNet.scoreAction(obs, mat, catalog) * 0.8 + actionPriorLogit(mat, obs, catalog) * 0.2
        : actionPriorLogit(mat, obs, catalog);
      items.push({ action: mat, logit });
    }
    if (items.length === 0) return [];

    if (items.length > branchLimit) {
      items.sort((a, b) => b.logit - a.logit);
      items.length = branchLimit;
    }

    // Softmax über die Prior-Logits -> P(s, a)
    let maxL = -Infinity;
    for (const it of items) if (it.logit > maxL) maxL = it.logit;
    let sumExp = 0;
    for (const it of items) {
      it.prior = Math.exp((it.logit - maxL) * 0.75);
      sumExp += it.prior;
    }

    return items.map((it) => ({
      action: it.action,
      prior: it.prior / sumExp,
      visits: 0,
      valueSum: 0,
      node: null,
    }));
  };

  const createNode = (state, catalog, branchLimit) => {
    const actingPlayer = state.pendingChoice ? state.pendingChoice.playerId : state.currentPlayer;
    return {
      state,
      actingPlayer,
      visits: 0,
      children: buildNodeChildren(state, catalog, branchLimit),
      expandedCount: 0,
    };
  };

  return {
    id,
    name: "KI v7 (Schwer · AlphaZero-MCTS)",
    reset(playerId, seed) {
      nextFloat = createBotRng(`${id}:${seed}:${playerId}`);
      stepCounter = 0;
      recordedPolicies = [];
    },
    getRecordedPolicies() {
      return recordedPolicies;
    },
    getWeights() {
      return mlpModel ? mlpModel.wLin : weights;
    },
    exportModel() {
      if (mlpModel) {
        const json = mlpModel.exportJson();
        json.version = policyNet ? "8.0.0" : "7.0.0";
        json.algorithm = policyNet
          ? "Eichental AlphaZero (MCTS + Policy-Netz 54→24→1 + Value-Netz 42→64→32→1)"
          : "KI v7: AlphaZero-MCTS (PUCT + Gegner-Züge + ResNet-MLP)";
        if (policyNet) json.policy = policyNet.exportJson();
        return json;
      }
      const weightObj = {};
      for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
        weightObj[VALUE_FEATURE_NAMES[i]] = Number(weights[i].toFixed(5));
      }
      return {
        version: "7.0.0",
        algorithm: "KI v7: AlphaZero-MCTS (PUCT + Gegner-Züge)",
        featureCount: VALUE_FEATURE_NAMES.length,
        weights: weightObj,
      };
    },
    importModel(json) {
      if (json?.mlp) {
        mlpModel = createMlpValueModel({
          inputDim: json.architecture?.inputDim ?? VALUE_FEATURE_NAMES.length,
          hiddenDim: json.architecture?.hiddenDim ?? 28,
          hiddenDim2: json.architecture?.hiddenDim2 ?? 0,
        });
        mlpModel.importJson(json);
      } else if (json?.weights) {
        mlpModel = null;
        weights = valueWeightsToArray(json.weights);
      }
      if (json?.policy) {
        policyNet = createPolicyNet({ hiddenDim: json.policy.hiddenDim ?? 24 });
        policyNet.importJson(json.policy);
      }
    },
    chooseAction(obs, legalActions, catalog) {
      stepCounter += 1;
      const viewerId = obs.viewerId;

      // 1) Bei einzelnen wertvollen Karteneffekt-Choices echte Optionen per V_θ(s) vergleichen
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
        } else if (ch.type === ChoiceType.RANGER_MOVE_WORKER) {
          for (const pw of ch.placedWorkers ?? []) {
            choiceOpts.push({ ...baseChoice, from: pw.from });
          }
          choiceOpts.push({ ...baseChoice, skip: true });
        }
        if (choiceOpts.length > 1) {
          const baseState = reconstructSimulationState(obs, catalog, `${id}-ch-${obs.turnNumber}-${stepCounter}`);
          let bestOpt = null;
          let bestVal = -Infinity;
          for (const opt of choiceOpts) {
            const st = stepSimulation(baseState, opt, catalog, nextFloat);
            if (!st) continue;
            const v = rawEval(st, viewerId, catalog);
            if (v > bestVal) {
              bestVal = v;
              bestOpt = opt;
            }
          }
          if (bestOpt) return bestOpt;
        }
        return materializeAction(obs, legalActions[0], catalog, nextFloat, true) ?? legalActions[0];
      }

      if (legalActions.length === 1) {
        return materializeAction(obs, legalActions[0], catalog, nextFloat, true) ?? legalActions[0];
      }

      // 2) Faire Determinization aus PlayerObservation -> Wurzelknoten mit 1-Ply Value-Priors aufbauen!
      const detSeed = `${id}-r-${obs.turnNumber}-${stepCounter}-${Math.floor(nextFloat() * 1e9)}`;
      const rootState = reconstructSimulationState(obs, catalog, detSeed);

      // Basis-Werte an der Wurzel für paritäts-freie Max^n-Normalisierung
      const rootBaseVals = [];
      for (let p = 0; p < rootState.numPlayers; p += 1) {
        rootBaseVals.push(rawEval(rootState, p, catalog));
      }

      // Wurzel-Kandidaten mit echtem 1-Ply ResNet-MLP bewerten -> extrem starke Priors P(s, a) & null Zeitverlust!
      const rootCands = [];
      for (const tmpl of legalActions) {
        const mat = materializeAction(obs, tmpl, catalog, nextFloat, true);
        if (!mat) continue;
        const st1 = stepSimulation(rootState, mat, catalog, nextFloat);
        if (!st1) continue;
        const v1 = evalPlayerNormalized(st1, viewerId, rootBaseVals, catalog);
        rootCands.push({ action: mat, state1: st1, v1 });
      }
      if (rootCands.length === 0) return legalActions[0];
      if (rootCands.length === 1) return rootCands[0].action;

      // Top-`maxBranching` stärkste Wurzel-Kandidaten für tiefe MCTS-Suche behalten
      rootCands.sort((a, b) => b.v1 - a.v1);
      if (rootCands.length > maxBranching) rootCands.length = maxBranching;

      let maxV1 = -Infinity;
      for (const rc of rootCands) if (rc.v1 > maxV1) maxV1 = rc.v1;
      let sumPrior = 0;
      for (const rc of rootCands) {
        rc.prior = Math.exp((rc.v1 - maxV1) * 4.0);
        sumPrior += rc.prior;
      }

      const root = {
        state: rootState,
        actingPlayer: viewerId,
        visits: rootCands.length,
        children: rootCands.map((rc) => ({
          action: rc.action,
          prior: rc.prior / sumPrior,
          visits: 1,
          valueSum: rc.v1,
          node: createNode(rc.state1, catalog, Math.max(6, Math.floor(maxBranching * 0.7))),
        })),
      };

      // 3) Echte MCTS-Schleife: SELECTION (PUCT) -> EXPANSION -> EVALUATION (Max^n ResNet-MLP) -> BACKPROPAGATION
      const deadline = timeBudgetMs > 0 ? Date.now() + timeBudgetMs : Infinity;

      for (let sim = 0; sim < simulations; sim += 1) {
        if (sim > 16 && sim % 8 === 0 && Date.now() >= deadline) break;

        let cur = root;
        /** @type {Array<{ parent: any, edge: any }>} */
        const path = [];

        // --- SELECTION ---
        while (cur.state.phase === GamePhase.PLAYING && cur.children.length > 0) {
          let bestEdge = null;
          let bestScore = -Infinity;
          const sqrtParent = Math.sqrt(cur.visits + 1);

          for (const edge of cur.children) {
            const q = edge.visits > 0 ? edge.valueSum / edge.visits : 0;
            const u = cPuct * edge.prior * (sqrtParent / (1 + edge.visits));
            const score = q + u;
            if (score > bestScore) {
              bestScore = score;
              bestEdge = edge;
            }
          }

          if (!bestEdge) break;
          path.push({ parent: cur, edge: bestEdge });

          // --- EXPANSION ---
          if (bestEdge.node === null) {
            const nextState = stepSimulation(cur.state, bestEdge.action, catalog, nextFloat);
            if (!nextState) {
              bestEdge.visits += 1;
              bestEdge.valueSum -= 1.0;
              cur = null;
              break;
            }
            const childBranch = path.length >= 2 ? 5 : 7;
            bestEdge.node = createNode(nextState, catalog, childBranch);
            cur = bestEdge.node;
            break;
          }

          cur = bestEdge.node;
          // Maximale Baumtiefe 8 Halbzüge (4 komplette Runden inkl. Gegner!)
          if (path.length >= 8) break;
        }

        if (!cur) continue;

        // --- EVALUATION (Max^n ResNet-MLP V_θ(s) für jeden Spieler auf dem Pfad!) ---
        const leafState = cur.state;
        const leafValByPlayer = new Map();
        const getLeafVal = (pid) => {
          if (!leafValByPlayer.has(pid)) {
            leafValByPlayer.set(pid, evalPlayerNormalized(leafState, pid, rootBaseVals, catalog));
          }
          return leafValByPlayer.get(pid);
        };

        // --- BACKPROPAGATION ---
        cur.visits += 1;
        for (let idx = path.length - 1; idx >= 0; idx -= 1) {
          const { parent, edge } = path[idx];
          const v = getLeafVal(parent.actingPlayer);
          parent.visits += 1;
          edge.visits += 1;
          edge.valueSum += v;
        }
      }

      // 4) Optional: MCTS-Besuchsverteilung π_MCTS(s, a) für das Policy-Netz-Training aufzeichnen
      if (recordPolicyTargets && root.children.length >= 2) {
        let totalV = 0;
        for (const c of root.children) totalV += c.visits;
        if (totalV > 0) {
          const featuresList = root.children.map((c) => extractActionFeatures(obs, c.action, catalog));
          const targetProbs = root.children.map((c) => c.visits / totalV);
          recordedPolicies.push({ featuresList, targetProbs });
        }
      }

      // 5) Zugwahl: bei Training (temperature > 0) probabilistisch für Exploration, sonst bestmöglich
      if (temperature > 0 && root.children.length > 1) {
        const weightsT = root.children.map((c) => Math.pow(Math.max(1, c.visits), 1 / temperature));
        const sumW = weightsT.reduce((a, b) => a + b, 0);
        let r = nextFloat() * sumW;
        for (let i = 0; i < root.children.length; i += 1) {
          r -= weightsT[i];
          if (r <= 0) return root.children[i].action;
        }
      }

      let best = root.children[0];
      let bestRank = -Infinity;
      for (const c of root.children) {
        const q = c.valueSum / Math.max(1, c.visits);
        const rank = q + 0.08 * Math.log(c.visits + 1);
        if (rank > bestRank) {
          bestRank = rank;
          best = c;
        }
      }
      return best.action;
    },
  };
}
