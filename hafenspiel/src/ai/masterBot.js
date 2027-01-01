// @ts-check
/**
 * V2 Großmeister-KI ("Bot: Mittel (V2)") für Hafenspiel (Portus / Ostia):
 * - 4-Zug-Tiefen-Vorausschau (3-Ply Beam-Search + 4. Zug Rollout auf dem Mancala-Rad)
 * - Strategisches Handelshafen-Branching in Aktion E (Gold gezielt in Weizen/Stein/Holz/Gen. für Folgezüge!)
 * - Bonus-Amphoren- & Mehrfach-Kombo-Solver in A/B/C/D/E/F
 * - Setup-Bewertung des Start-Handelshafens passend zur eigenen Start-Aufbaukarte
 */

import {
  applyAction,
  getReachablePaths,
  hasCoastalCorbita,
  hasPlot,
  hasReachedOrPassed,
  meetsHonorCondition,
} from "../engine/engine.js";
import { evaluateStateV2 } from "./stateEvalV2.js";

/** @param {any} obj */
function cloneState(obj) {
  const savedLog = obj.log;
  obj.log = [];
  const copy = JSON.parse(JSON.stringify(obj));
  obj.log = savedLog;
  return copy;
}

/**
 * Erzeugt sinnvolle Kombinationen für `k` Ponto-Indizes aus `0..n-1`.
 * @param {number} n
 * @param {number} k
 * @param {number} startSector
 * @param {boolean} [fast]
 */
function generatePontoCandidatesV2(n, k, startSector, fast = false) {
  if (k <= 0) return [[]];
  if (k >= n) return [Array.from({ length: n }, (_, i) => i)];

  const steps = Array.from({ length: n }, (_, step) => ({
    step,
    sec: (startSector + 1 + step) % 6,
  }));
  // Weizen (C=2), Stein (D=3), Holz (B=1), Gen. (A=0), Gold (E=4) bevorzugen, Verwaltung (F=5) vermeiden
  const prio = { 2: 6, 3: 5.5, 1: 5, 0: 4.5, 4: 4, 5: 0 };
  const sorted = steps.slice().sort((a, b) => (prio[b.sec] || 0) - (prio[a.sec] || 0));

  if (fast || n > 6) {
    const best = sorted.slice(0, k).map((x) => x.step).sort((a, b) => a - b);
    if (fast || n <= k) return [best];
    const alt = sorted.slice(1, k + 1).map((x) => x.step).sort((a, b) => a - b);
    return alt.length === k ? [best, alt] : [best];
  }

  /** @type {number[][]} */
  const all = [];
  /** @param {number} idx @param {number[]} cur */
  function comb(idx, cur) {
    if (all.length >= 12) return;
    if (cur.length === k) {
      all.push(cur.slice());
      return;
    }
    if (idx >= n) return;
    comb(idx + 1, [...cur, idx]);
    comb(idx + 1, cur);
  }
  comb(0, []);
  return all;
}

/**
 * Plant fehlende Ressourcen via Freier Aktion (2 oder 3 Gold → 1 Res.).
 * @param {any} st
 * @param {number} playerIdx
 * @param {Record<string, number>} needed
 */
function planFreeExchangesFor(st, playerIdx, needed) {
  const p = st.players[playerIdx];
  const exchCost = hasPlot(p, "gold_exchange") ? 2 : 3;
  let goldLeft = p.resources.gold - (needed.gold || 0);
  if (goldLeft < 0) return null;

  const actions = [];
  for (const key of ["permit", "wood", "wheat", "stone"]) {
    const deficit = (needed[key] || 0) - p.resources[key];
    if (deficit > 0) {
      const cost = deficit * exchCost;
      if (goldLeft < cost) return null;
      goldLeft -= cost;
      for (let i = 0; i < deficit; i++) {
        actions.push({ type: "free_exchange", resource: key });
      }
    }
  }
  return actions;
}

/**
 * @param {any} st
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {any[]} actions
 */
function runActions(st, catalog, playerIdx, actions) {
  for (const a of actions) {
    if (!applyAction(st, catalog, playerIdx, a).ok) return false;
  }
  return true;
}

/**
 * Löst eine komplette Aktionsphase optimal (V2-Evaluator).
 * Gibt bei Bedarf (Aktion E auf Tiefe 1) auch strategische Alternativ-Zweige zurück (`alts`).
 * @param {any} baseState
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {number} [adminDepth]
 * @param {boolean} [fast]
 */
export function solveActionPhaseV2(baseState, catalog, playerIdx, adminDepth = 0, fast = false) {
  if (baseState.phase === "place_pontos" && baseState.pendingMancala) {
    const pm = baseState.pendingMancala;
    const cands = generatePontoCandidatesV2(pm.totalSteps, pm.pontoCount, pm.startSector, fast);
    let best = null;
    for (const pSteps of cands) {
      const sim = cloneState(baseState);
      const act = { type: "place_mancala_pontos", pontoStepIndices: pSteps };
      if (!applyAction(sim, catalog, playerIdx, act).ok) continue;
      const sub = solveActionPhaseV2(sim, catalog, playerIdx, adminDepth, fast);
      if (!best || sub.score > best.score) {
        best = {
          actions: [act, ...sub.actions],
          endState: sub.endState,
          score: sub.score,
        };
      }
    }
    return best || { actions: [{ type: "end_action" }], endState: baseState, score: -1e9 };
  }

  if (baseState.phase !== "action_phase" || !baseState.actionCtx) {
    return {
      actions: [],
      endState: baseState,
      score: evaluateStateV2(baseState, catalog, playerIdx),
    };
  }

  const ctx = baseState.actionCtx;

  // ── F: VERWALTUNG ──
  if (ctx.sectorIndex === 5) {
    if (adminDepth >= (fast ? 1 : 2)) {
      const sim = cloneState(baseState);
      applyAction(sim, catalog, playerIdx, { type: "end_action" });
      return { actions: [{ type: "end_action" }], endState: sim, score: evaluateStateV2(sim, catalog, playerIdx) };
    }
    if (ctx.adminStep === "choose_side") {
      let best = null;
      for (const side of [0, 1, 2, 3]) {
        const sim = cloneState(baseState);
        const pickAct = { type: "admin_choose_side", sideSector: side };
        if (!applyAction(sim, catalog, playerIdx, pickAct).ok) continue;
        const sideRes = solveActionPhaseV2(sim, catalog, playerIdx, adminDepth, fast);
        const mainRes = solveActionPhaseV2(sideRes.endState, catalog, playerIdx, adminDepth + 1, fast);
        if (!best || mainRes.score > best.score) {
          best = {
            actions: [pickAct, ...sideRes.actions, ...mainRes.actions],
            endState: mainRes.endState,
            score: mainRes.score,
          };
        }
      }
      return best;
    }
    if (ctx.adminStep === "ready_mancala") {
      const p = baseState.players[playerIdx];
      const hasShips = p.sectors[5].corbita + p.sectors[5].ponto > 0;
      const sim = cloneState(baseState);
      if (hasShips) {
        const act = { type: "admin_run_mancala" };
        if (applyAction(sim, catalog, playerIdx, act).ok) {
          const nextRes = solveActionPhaseV2(sim, catalog, playerIdx, adminDepth + 1, fast);
          return {
            actions: [act, ...nextRes.actions],
            endState: nextRes.endState,
            score: nextRes.score,
          };
        }
      }
      const endAct = { type: "end_action" };
      applyAction(sim, catalog, playerIdx, endAct);
      return { actions: [endAct], endState: sim, score: evaluateStateV2(sim, catalog, playerIdx) };
    }
  }

  const skipState = cloneState(baseState);
  applyAction(skipState, catalog, playerIdx, { type: "end_action" });
  let bestResult = {
    actions: [{ type: "end_action" }],
    endState: skipState,
    score: evaluateStateV2(skipState, catalog, playerIdx),
  };

  // ── A: BEWEGUNG ──
  if (ctx.sectorIndex === 0) {
    const p = baseState.players[playerIdx];
    const exchCost = hasPlot(p, "gold_exchange") ? 2 : 3;
    const maxGoldBuys = Math.min(fast ? (p.resources.permit < 2 ? 1 : 0) : 2, Math.floor(p.resources.gold / exchCost));

    for (let buyP = 0; buyP <= maxGoldBuys; buyP++) {
      const preActs = Array.from({ length: buyP }, () => ({ type: "free_exchange", resource: "permit" }));
      const st0 = cloneState(baseState);
      if (!runActions(st0, catalog, playerIdx, preActs)) continue;

      const movable = st0.players[playerIdx].mapShips.filter(
        (s) => catalog.nodesById[s.nodeId]?.kind !== "destination"
      );

      const moveCands = [];
      for (const ship of movable) {
        const reach = getReachablePaths(st0, catalog, playerIdx, ship.id);
        for (const info of Object.values(reach)) {
          const sim = cloneState(st0);
          const mAct = { type: "move_ship", shipId: ship.id, path: info.path };
          if (!applyAction(sim, catalog, playerIdx, mAct).ok) continue;
          const ended = cloneState(sim);
          applyAction(ended, catalog, playerIdx, { type: "end_action" });
          const sc = evaluateStateV2(ended, catalog, playerIdx);
          moveCands.push({ actions: [...preActs, mAct], midState: sim, endState: ended, score: sc });
        }
      }

      moveCands.sort((a, b) => b.score - a.score);
      if (moveCands.length > 0 && moveCands[0].score > bestResult.score) {
        bestResult = {
          actions: [...moveCands[0].actions, { type: "end_action" }],
          endState: moveCands[0].endState,
          score: moveCands[0].score,
        };
      }

      if (movable.length >= 2) {
        for (const c1 of moveCands.slice(0, fast ? 2 : 4)) {
          if (c1.midState.actionCtx.stepsTaken >= 5) continue;
          const otherShips = c1.midState.players[playerIdx].mapShips.filter(
            (s) => !c1.midState.actionCtx.movedShipIds.includes(s.id) && catalog.nodesById[s.nodeId]?.kind !== "destination"
          );
          for (const ship2 of otherShips) {
            const reach2 = getReachablePaths(c1.midState, catalog, playerIdx, ship2.id);
            for (const info2 of Object.values(reach2)) {
              const sim2 = cloneState(c1.midState);
              const mAct2 = { type: "move_ship", shipId: ship2.id, path: info2.path };
              if (!applyAction(sim2, catalog, playerIdx, mAct2).ok) continue;
              applyAction(sim2, catalog, playerIdx, { type: "end_action" });
              const sc2 = evaluateStateV2(sim2, catalog, playerIdx);
              if (sc2 > bestResult.score) {
                bestResult = {
                  actions: [...c1.actions, mAct2, { type: "end_action" }],
                  endState: sim2,
                  score: sc2,
                };
              }
            }
          }
        }
      }
    }
    return bestResult;
  }

  // ── B: SCHIFFBAU ──
  if (ctx.sectorIndex === 1) {
    /** @param {any} curSt @param {any[]} seq */
    function searchBuildShips(curSt, seq) {
      const endSt = cloneState(curSt);
      applyAction(endSt, catalog, playerIdx, { type: "end_action" });
      const endSc = evaluateStateV2(endSt, catalog, playerIdx);
      if (endSc > bestResult.score) {
        bestResult = { actions: [...seq, { type: "end_action" }], endState: endSt, score: endSc };
      }

      const pl = curSt.players[playerIdx];
      if (pl.shipbuildingBuilt >= catalog.board.shipbuildingTrack.length) return;
      const slot = catalog.board.shipbuildingTrack[pl.shipbuildingBuilt];
      if (slot.shipType === "ponto" && hasCoastalCorbita(curSt, catalog, playerIdx)) return;

      const disc = hasPlot(pl, "disc_shipbuilding") && !curSt.actionCtx.shipbuildingDiscountUsed ? 1 : 0;
      const cost = Math.max(0, slot.cost - disc);
      const exchActs = planFreeExchangesFor(curSt, playerIdx, { wood: cost });
      if (!exchActs) return;

      let bestStep = null;
      for (let s = 0; s < 6; s++) {
        if (slot.shipType === "ponto" && pl.sectors[s].corbita <= 0) continue;
        const sim = cloneState(curSt);
        const bAct = { type: "build_ship", targetSector: s };
        if (!runActions(sim, catalog, playerIdx, [...exchActs, bAct])) continue;
        const sc = evaluateStateV2(sim, catalog, playerIdx);
        if (!bestStep || sc > bestStep.score) {
          bestStep = { sim, acts: [...seq, ...exchActs, bAct], score: sc };
        }
      }
      if (bestStep && seq.length < 6) {
        searchBuildShips(bestStep.sim, bestStep.acts);
      }
    }
    searchBuildShips(baseState, []);
    return bestResult;
  }

  // ── C: AUFTRÄGE ──
  if (ctx.sectorIndex === 2) {
    /** @param {any} curSt @param {any[]} seq */
    function searchOrders(curSt, seq) {
      const endSt = cloneState(curSt);
      applyAction(endSt, catalog, playerIdx, { type: "end_action" });
      const endSc = evaluateStateV2(endSt, catalog, playerIdx);
      if (endSc > bestResult.score) {
        bestResult = { actions: [...seq, { type: "end_action" }], endState: endSt, score: endSc };
      }
      if (seq.length >= 6) return;

      const pl = curSt.players[playerIdx];
      const disc = hasPlot(pl, "disc_orders") && !curSt.actionCtx.ordersDiscountUsed ? 1 : 0;
      const cands = [];

      for (const ord of curSt.board.orderRow) {
        if (!ord) continue;
        const wCost = Math.max(0, ord.wheatCost - disc);
        for (const payBonus of ord.extraCost && ord.bonusAmphora > 0 ? [true, false] : [false]) {
          const needed = { wheat: wCost };
          if (payBonus && ord.extraCost) {
            for (const [k, v] of Object.entries(ord.extraCost)) {
              needed[k] = (needed[k] || 0) + Number(v);
            }
          }
          const exchActs = planFreeExchangesFor(curSt, playerIdx, needed);
          if (!exchActs) continue;
          const sim = cloneState(curSt);
          const oAct = { type: "fulfill_order", orderId: ord.id, payBonus };
          if (!runActions(sim, catalog, playerIdx, [...exchActs, oAct])) continue;
          cands.push({ sim, acts: [...seq, ...exchActs, oAct], score: evaluateStateV2(sim, catalog, playerIdx) });
        }
      }
      cands.sort((a, b) => b.score - a.score);
      for (const c of cands.slice(0, fast ? 1 : 2)) {
        searchOrders(c.sim, c.acts);
      }
    }
    searchOrders(baseState, []);
    return bestResult;
  }

  // ── D: BAUEN ──
  if (ctx.sectorIndex === 3) {
    /** @param {any} curSt @param {any[]} seq */
    function searchBuildPorts(curSt, seq) {
      const endSt = cloneState(curSt);
      applyAction(endSt, catalog, playerIdx, { type: "end_action" });
      const endSc = evaluateStateV2(endSt, catalog, playerIdx);
      if (endSc > bestResult.score) {
        bestResult = { actions: [...seq, { type: "end_action" }], endState: endSt, score: endSc };
      }

      const pl = curSt.players[playerIdx];
      if (pl.constructionBuilt >= catalog.board.constructionTrack.length) return;
      const slot = catalog.board.constructionTrack[pl.constructionBuilt];
      const disc = hasPlot(pl, "disc_building") && !curSt.actionCtx.buildingDiscountUsed ? 1 : 0;
      const cost = Math.max(0, slot.cost - disc);
      const exchActs = planFreeExchangesFor(curSt, playerIdx, { stone: cost });
      if (!exchActs) return;

      const ports = [...Object.values(curSt.board.startPorts), ...Object.values(curSt.board.tradePorts)].filter(
        (pt) => !pt.discs.includes(playerIdx) && hasReachedOrPassed(curSt, catalog, playerIdx, pt.nodeId)
      );
      const freePlots = catalog.board.buildingPlots.filter((bp) => !pl.builtPlots.includes(bp.id));
      if (ports.length === 0 || freePlots.length === 0) return;

      const plotOrder = [
        "prod_wheat_stone",
        "prod_permit_wood",
        "disc_orders",
        "gold_exchange",
        "disc_building",
        "disc_shipbuilding",
        "reward_bonus",
      ];
      const plotsToTest = fast
        ? freePlots.slice().sort((a, b) => plotOrder.indexOf(a.id) - plotOrder.indexOf(b.id)).slice(0, 2)
        : freePlots;
      const portsToTest = fast ? ports.slice(0, 4) : ports;

      let bestPair = null;
      for (const port of portsToTest) {
        for (const plot of plotsToTest) {
          const sim = cloneState(curSt);
          const bAct = { type: "build_port", slotId: port.slotId, plotId: plot.id };
          if (!runActions(sim, catalog, playerIdx, [...exchActs, bAct])) continue;
          const sc = evaluateStateV2(sim, catalog, playerIdx);
          if (!bestPair || sc > bestPair.score) {
            bestPair = { sim, acts: [...seq, ...exchActs, bAct], score: sc };
          }
        }
      }
      if (bestPair && seq.length < 6) {
        searchBuildPorts(bestPair.sim, bestPair.acts);
      }
    }
    searchBuildPorts(baseState, []);
    return bestResult;
  }

  // ── E: HANDEL (Ehrenkarten + Belohnungs/Amphoren-Häfen + smarte Ressourcen-Käufe!) ──
  if (ctx.sectorIndex === 4) {
    const sim = cloneState(baseState);
    const seq = [];

    // 1. Alle bezahlbaren 12-SP-Ehrenkarten sichern!
    let claimedAny = true;
    while (claimedAny) {
      claimedAny = false;
      for (const hId of sim.board.honorsAvailable.slice()) {
        if (sim.players[playerIdx].resources.gold >= 4 && meetsHonorCondition(sim, catalog, playerIdx, hId)) {
          const act = { type: "claim_honor", honorId: hId };
          if (applyAction(sim, catalog, playerIdx, act).ok) {
            seq.push(act);
            claimedAny = true;
          }
        }
      }
    }

    // 2. Eigene Handelshäfen (Reward / Amphora / Ressourcen) gierig optimieren
    for (let iter = 0; iter < 8; iter++) {
      const curScore = evaluateStateV2(sim, catalog, playerIdx);
      let bestTrade = null;
      const owned = [...Object.values(sim.board.startPorts), ...Object.values(sim.board.tradePorts)].filter((pt) => {
        if (!pt.discs.includes(playerIdx) || pt.tile.kind !== "trade") return false;
        const used = sim.actionCtx.tradePortUses[pt.slotId] || 0;
        return used < pt.tile.maxTimes && sim.players[playerIdx].resources.gold >= pt.tile.goldCost;
      });
      for (const pt of owned) {
        const test = cloneState(sim);
        const tAct = { type: "trade_port", slotId: pt.slotId };
        if (!applyAction(test, catalog, playerIdx, tAct).ok) continue;
        const sc = evaluateStateV2(test, catalog, playerIdx);
        if (sc > curScore + 0.15 && (!bestTrade || sc > bestTrade.score)) {
          bestTrade = { act: tAct, score: sc };
        }
      }
      if (!bestTrade) break;
      applyAction(sim, catalog, playerIdx, bestTrade.act);
      seq.push(bestTrade.act);
    }

    applyAction(sim, catalog, playerIdx, { type: "end_action" });
    const finalSc = evaluateStateV2(sim, catalog, playerIdx);
    if (finalSc >= bestResult.score) {
      bestResult = { actions: [...seq, { type: "end_action" }], endState: sim, score: finalSc };
    }
    return bestResult;
  }

  return bestResult;
}

/**
 * Simuliert einen kompletten Zug (Sektorwahl + Aktionsphase) für `playerIdx`.
 * Auf Tiefe 1 (`!fast`) wird bei Aktion E zusätzlich ein aggressiver Ressourcen-Kauf-Zweig
 * (z. B. 1:1 Weizen/Stein-Kauf für den Folgezug) getestet, damit Tiefe 2–4 ihn bewerten können!
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {boolean} [fast]
 */
function expandOwnTurnV2(state, catalog, playerIdx, fast = false) {
  const results = [];
  const p = state.players[playerIdx];
  for (let s = 0; s < 6; s++) {
    if (p.sectors[s].corbita + p.sectors[s].ponto <= 0) continue;
    const sim = cloneState(state);
    sim.currentPlayer = playerIdx;
    sim.phase = "select_sector";
    const selAct = { type: "select_sector", sectorIndex: s };
    if (!applyAction(sim, catalog, playerIdx, selAct).ok) continue;
    const solved = solveActionPhaseV2(sim, catalog, playerIdx, 0, fast);
    results.push({
      sectorIndex: s,
      actions: [selAct, ...solved.actions],
      endState: solved.endState,
      score: solved.score,
    });

    // Strategischer Zusatz-Zweig auf Tiefe 1 für Aktion E:
    // Wenn wir Gold >= 3 und einen 1:1-Ressourcen-Handelshafen haben, teste auch "maximal einkaufen"
    // für den 2./3./4.-Zug-Kombo (z.B. 4 Gold → 4 Weizen → nächste Runde 2 Aufträge!)
    if (!fast && sim.phase === "action_phase" && sim.actionCtx?.sectorIndex === 4) {
      const ownedResPorts = [...Object.values(sim.board.startPorts), ...Object.values(sim.board.tradePorts)].filter(
        (pt) => pt.discs.includes(playerIdx) && pt.tile.kind === "trade" && pt.tile.goldCost <= 2 && !pt.tile.gain.reward && !pt.tile.gain.amphora
      );
      for (const pt of ownedResPorts.slice(0, 2)) {
        const alt = cloneState(sim);
        const seq = [];
        // Ehrenkarten zuerst sichern
        for (const hId of alt.board.honorsAvailable.slice()) {
          if (alt.players[playerIdx].resources.gold >= 4 && meetsHonorCondition(alt, catalog, playerIdx, hId)) {
            const act = { type: "claim_honor", honorId: hId };
            if (applyAction(alt, catalog, playerIdx, act).ok) seq.push(act);
          }
        }
        // Bis zu maxTimes günstig einkaufen
        let bought = 0;
        while (bought < pt.tile.maxTimes && alt.players[playerIdx].resources.gold >= pt.tile.goldCost) {
          const tAct = { type: "trade_port", slotId: pt.slotId };
          if (!applyAction(alt, catalog, playerIdx, tAct).ok) break;
          seq.push(tAct);
          bought++;
        }
        if (bought > 0) {
          applyAction(alt, catalog, playerIdx, { type: "end_action" });
          results.push({
            sectorIndex: s,
            actions: [selAct, ...seq, { type: "end_action" }],
            endState: alt,
            score: evaluateStateV2(alt, catalog, playerIdx),
          });
        }
      }
    }
  }
  results.sort((a, b) => b.score - a.score);
  return results;
}

/**
 * 4-Zug-Tiefen-Vorausschau (Beam-Search + 4. Zug Rollout):
 * Plant den kompletten Zug als optimale Aktionssequenz.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {number} [depth]
 * @param {number} [budgetMs]
 */
export function planMasterTurn(state, catalog, playerIdx, depth = 4, budgetMs = 260) {
  // Setup: besten Start-Handelshafen passend zur eigenen Start-Sektorverteilung wählen!
  if (state.phase === "setup_start_port") {
    const p = state.players[playerIdx];
    const freeSlots = Object.values(state.board.startPorts).filter((sp) => sp.discs.length === 0);
    // Wenn Sektor C (Weizen) nur 1 Schiff hat, ist Kornhafen noch wertvoller; sonst Stein/Weizen
    const basePrio = {
      start_wheat: 5.5 + (p.sectors[2].corbita <= 1 ? 1.2 : 0),
      start_stone: 5.0 + (p.sectors[3].corbita <= 1 ? 1.0 : 0),
      start_wood: 3.5,
      start_permit: 2.5,
    };
    freeSlots.sort((a, b) => (basePrio[b.tile.id] || 0) - (basePrio[a.tile.id] || 0));
    return [{ type: "pick_start_port", slotId: freeSlots[0].slotId }];
  }

  if (state.phase === "place_pontos" || state.phase === "action_phase") {
    const solved = solveActionPhaseV2(state, catalog, playerIdx, 0, false);
    return solved.actions;
  }

  const deadline = Date.now() + budgetMs;

  // Tiefe 1 (exakt, alle 6 Sektoren + strategische Handels-Zweige)
  const depth1 = expandOwnTurnV2(state, catalog, playerIdx, false);
  if (depth1.length === 0) return [{ type: "end_action" }];
  if (depth <= 1 || state.endTriggered) {
    return depth1[0].actions;
  }

  const GAMMA = 0.93;
  let bestChoice = depth1[0];
  let bestTotal = -1e9;

  // Ausgewogene 4-Zug-Beam-Suche (Top-4 → Top-2 → Top-1 → Tiefe-4-Rollout):
  // Alle 4 Hauptkandidaten bekommen faire, volle 4-Zug-Tiefe ohne vorzeitigen Deadline-Abbruch!
  for (const cand1 of depth1.slice(0, 4)) {
    if (cand1.endState.phase === "game_over") {
      if (cand1.score > bestTotal) {
        bestTotal = cand1.score;
        bestChoice = cand1;
      }
      continue;
    }

    if (Date.now() > deadline && bestTotal > -1e8) break;

    // Tiefe 2 (Fast-Solver, Top-2 Zweige)
    const depth2 = expandOwnTurnV2(cand1.endState, catalog, playerIdx, true);
    let bestFuture2 = cand1.score;

    for (const cand2 of depth2.slice(0, 2)) {
      if (cand2.endState.phase === "game_over" || depth <= 2 || Date.now() > deadline) {
        bestFuture2 = Math.max(bestFuture2, cand2.score);
        continue;
      }

      // Tiefe 3 (Fast-Solver, bester Zweig + Tiefe-4-Rollout → echte 4-Zug-Kette!)
      const depth3 = expandOwnTurnV2(cand2.endState, catalog, playerIdx, true);
      const best3 = depth3[0];
      if (!best3) {
        bestFuture2 = Math.max(bestFuture2, cand2.score);
        continue;
      }

      let val34 = best3.score;
      if (best3.endState.phase !== "game_over" && depth >= 4 && Date.now() <= deadline) {
        const depth4 = expandOwnTurnV2(best3.endState, catalog, playerIdx, true);
        const best4 = depth4.length > 0 ? depth4[0].score : best3.score;
        val34 = best3.score * 0.32 + best4 * 0.68;
      }

      const blended = cand2.score * 0.22 + val34 * 0.78;
      if (blended > bestFuture2) bestFuture2 = blended;
    }

    const totalScore = cand1.score * 0.18 + bestFuture2 * GAMMA * 0.82;
    if (totalScore > bestTotal) {
      bestTotal = totalScore;
      bestChoice = cand1;
    }
  }

  return bestChoice.actions;
}

const cachedMasterPlans = new Map();

/**
 * Einstiegspunkt für UI & Benchmarks: gibt pro Aufruf genau 1 legale Aktion zurück.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function chooseMasterBotAction(state, catalog, playerIdx) {
  const key = `V2:${state.seed}:${playerIdx}`;

  if (state.phase === "select_sector" || state.phase === "setup_start_port") {
    const plan = planMasterTurn(state, catalog, playerIdx, 4, 260);
    const first = plan.shift();
    cachedMasterPlans.set(key, plan);
    return first || { type: "end_action" };
  }

  const queue = cachedMasterPlans.get(key);
  if (queue && queue.length > 0) {
    return queue.shift();
  }

  const plan = planMasterTurn(state, catalog, playerIdx, 1, 150);
  const first = plan.shift();
  cachedMasterPlans.set(key, plan);
  return first || { type: "end_action" };
}
