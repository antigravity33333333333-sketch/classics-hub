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
import { ALL_RESOURCES, ActionType, ChoiceType, GamePhase, Season } from "../types.js";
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
 *   determinizations?: number,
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
  const determinizations = Math.max(1, options.determinizations ?? 1);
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

      // 1) Volle Choice-Suche per V_θ(s) für ALLE großen Karteneffekte
      if (legalActions.length === 1 && legalActions[0].type === ActionType.RESOLVE_CHOICE && obs.pendingChoice) {
        const ch = obs.pendingChoice;
        const self = obs.players[viewerId];
        const baseChoice = { type: ActionType.RESOLVE_CHOICE, playerId: viewerId };
        const choiceOpts = [];

        const calcDisc = (cost, maxDisc) => {
          const alloc = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };
          let left = maxDisc;
          for (const r of ["kiesel", "beeren", "harz", "zweige"]) {
            const use = Math.min(left, Math.max(0, (cost?.[r] ?? 0) - (self.resources[r] ?? 0)));
            alloc[r] += use;
            left -= use;
          }
          for (const r of ["kiesel", "beeren", "harz", "zweige"]) {
            const use = Math.min(left, Math.max(0, (cost?.[r] ?? 0) - alloc[r]));
            alloc[r] += use;
            left -= use;
          }
          const ok = ALL_RESOURCES.every((r) => (self.resources[r] ?? 0) >= Math.max(0, (cost?.[r] ?? 0) - alloc[r]));
          return { alloc, ok };
        };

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
        } else if (ch.type === ChoiceType.QUEEN_FREE_PLAY) {
          const maxPts = ch.maxPoints ?? 3;
          for (const [src, list] of [
            ["meadow", obs.meadow],
            ["hand", self.hand],
          ]) {
            for (const c of list) {
              const def = catalog.cardsById.get(c.cardId);
              if (!def || (def.points ?? 99) > maxPts || def.id === "critter_narr" || def.id === "construction_ruine") continue;
              choiceOpts.push({ ...baseChoice, source: src, instanceId: c.instanceId });
            }
          }
          choiceOpts.push({ ...baseChoice, skip: true });
        } else if (ch.type === ChoiceType.INN_DISCOUNT_PLAY) {
          for (const m of obs.meadow) {
            const def = catalog.cardsById.get(m.cardId);
            if (!def || def.id === "critter_narr" || def.id === "construction_ruine") continue;
            const { alloc, ok } = calcDisc(def.cost, ch.discount ?? 3);
            if (ok) {
              choiceOpts.push({ ...baseChoice, instanceId: m.instanceId, discountAllocation: alloc });
            }
          }
          choiceOpts.push({ ...baseChoice, skip: true });
        } else if (ch.type === ChoiceType.FOREST_MEADOW_DISCOUNT) {
          // Teste jede Wiesenkarte als gespielte Karte (-1 Rabatt) + beste weitere auf die Hand
          const mList = obs.meadow;
          if (mList.length >= 2) {
            for (let a = 0; a < mList.length; a += 1) {
              const playCard = mList[a];
              const def = catalog.cardsById.get(playCard.cardId);
              const other = mList[a === 0 ? 1 : 0];
              if (def && def.id !== "critter_narr" && def.id !== "construction_ruine") {
                const { alloc, ok } = calcDisc(def.cost, 1);
                if (ok) {
                  choiceOpts.push({
                    ...baseChoice,
                    takeMeadowInstanceIds: [playCard.instanceId, other.instanceId],
                    playInstanceId: playCard.instanceId,
                    discountAllocation: alloc,
                  });
                }
              }
            }
            choiceOpts.push({
              ...baseChoice,
              takeMeadowInstanceIds: [mList[0].instanceId, mList[1].instanceId],
              playInstanceId: null,
            });
          }
        } else if (ch.type === ChoiceType.DISCARD_HAND_FOR_POINTS) {
          // Spielmann: teste 0, 1, ..., maxAmount schwächste Karten abwerfen!
          const maxAmt = Math.min(ch.maxAmount ?? 5, self.hand.length);
          const sortedHand = [...self.hand].sort((a, b) => {
            const da = catalog.cardsById.get(a.cardId);
            const db = catalog.cardsById.get(b.cardId);
            return (da?.points ?? 0) - (db?.points ?? 0);
          });
          for (let cnt = 0; cnt <= maxAmt; cnt += 1) {
            choiceOpts.push({
              ...baseChoice,
              discardInstanceIds: sortedHand.slice(0, cnt).map((c) => c.instanceId),
            });
          }
        } else if (ch.type === ChoiceType.PAY_RESOURCE_FOR_POINTS) {
          const have = self.resources[ch.resource] ?? 0;
          const maxAmt = Math.min(ch.maxAmount ?? 3, have);
          for (let amt = 0; amt <= maxAmt; amt += 1) {
            choiceOpts.push({ ...baseChoice, amount: amt });
          }
        } else if (ch.type === ChoiceType.GIVE_RESOURCE_FOR_POINTS) {
          const have = self.resources[ch.resource] ?? 0;
          const maxAmt = Math.min(ch.maxAmount ?? 2, have);
          const opp = obs.players.find((p) => !p.isSelf && !p.passed)?.playerId;
          for (let amt = 0; amt <= maxAmt; amt += 1) {
            choiceOpts.push({ ...baseChoice, amount: amt, targetPlayerId: opp });
          }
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

      // 2) Materialisiere alle legalen Wurzel-Aktionen einmalig (stabil über alle Determinizations!)
      const materializedRootActions = [];
      for (const tmpl of legalActions) {
        const mat = materializeAction(obs, tmpl, catalog, nextFloat, true);
        if (mat) materializedRootActions.push(mat);
      }
      if (materializedRootActions.length === 0) return legalActions[0];
      if (materializedRootActions.length === 1) return materializedRootActions[0];

      // 3) Multi-Determinization (IS-MCTS): D verschiedene faire Nachziehstapel-Welten mitteln!
      const deadline = timeBudgetMs > 0 ? Date.now() + timeBudgetMs : Infinity;
      const simsPerDet = Math.max(12, Math.ceil(simulations / determinizations));
      /** @type {Map<string, { action: Record<string, any>, visits: number, valueSum: number }>} */
      const aggregated = new Map();
      const baseSeedPrefix = `${id}-r-${obs.turnNumber}-${stepCounter}-${Math.floor(nextFloat() * 1e9)}`;

      for (let d = 0; d < determinizations; d += 1) {
        if (d > 0 && Date.now() >= deadline) break;

        const rootState = reconstructSimulationState(obs, catalog, `${baseSeedPrefix}-w${d}`);
        const rootBaseVals = [];
        for (let p = 0; p < rootState.numPlayers; p += 1) {
          rootBaseVals.push(rawEval(rootState, p, catalog));
        }

        const rootCands = [];
        for (const mat of materializedRootActions) {
          const st1 = stepSimulation(rootState, mat, catalog, nextFloat);
          if (!st1) continue;
          const v1 = evalPlayerNormalized(st1, viewerId, rootBaseVals, catalog);
          rootCands.push({ action: mat, state1: st1, v1 });
        }
        if (rootCands.length === 0) continue;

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

        for (let sim = 0; sim < simsPerDet; sim += 1) {
          if (sim > 12 && sim % 8 === 0 && Date.now() >= deadline) break;

          let cur = root;
          /** @type {Array<{ parent: any, edge: any }>} */
          const path = [];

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
            if (path.length >= 8) break;
          }

          if (!cur) continue;

          const leafState = cur.state;
          const leafValByPlayer = new Map();
          const getLeafVal = (pid) => {
            if (!leafValByPlayer.has(pid)) {
              leafValByPlayer.set(pid, evalPlayerNormalized(leafState, pid, rootBaseVals, catalog));
            }
            return leafValByPlayer.get(pid);
          };

          cur.visits += 1;
          for (let idx = path.length - 1; idx >= 0; idx -= 1) {
            const { parent, edge } = path[idx];
            const v = getLeafVal(parent.actingPlayer);
            parent.visits += 1;
            edge.visits += 1;
            edge.valueSum += v;
          }
        }

        // Ergebnisse dieser Determinization in die Gesamt-Statistik aggregieren
        for (const c of root.children) {
          const key = JSON.stringify(c.action);
          const prev = aggregated.get(key);
          if (prev) {
            prev.visits += c.visits;
            prev.valueSum += c.valueSum;
          } else {
            aggregated.set(key, { action: c.action, visits: c.visits, valueSum: c.valueSum });
          }
        }
      }

      const aggChildren = [...aggregated.values()];
      if (aggChildren.length === 0) return materializedRootActions[0];

      // 4) Optional: Aggregierte IS-MCTS-Besuchsverteilung π_MCTS(s, a) für das Policy-Netz aufzeichnen
      if (recordPolicyTargets && aggChildren.length >= 2) {
        let totalV = 0;
        for (const c of aggChildren) totalV += c.visits;
        if (totalV > 0) {
          const featuresList = aggChildren.map((c) => extractActionFeatures(obs, c.action, catalog));
          const targetProbs = aggChildren.map((c) => c.visits / totalV);
          recordedPolicies.push({ featuresList, targetProbs });
        }
      }

      // 5) Zugwahl über alle Determinizations gemittelt
      if (temperature > 0 && aggChildren.length > 1) {
        const weightsT = aggChildren.map((c) => Math.pow(Math.max(1, c.visits), 1 / temperature));
        const sumW = weightsT.reduce((a, b) => a + b, 0);
        let r = nextFloat() * sumW;
        for (let i = 0; i < aggChildren.length; i += 1) {
          r -= weightsT[i];
          if (r <= 0) return aggChildren[i].action;
        }
      }

      let best = aggChildren[0];
      let bestRank = -Infinity;
      for (const c of aggChildren) {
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
