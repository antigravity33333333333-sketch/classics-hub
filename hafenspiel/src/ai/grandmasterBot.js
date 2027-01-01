// @ts-check
/**
 * V3 Schwer-KI ("Bot: Schwer (V3)") für Hafenspiel (Portus / Ostia):
 * - Hybrid-Bewertung: Evolutionär per Self-Play optimierte Gewichte + trainiertes Residual-MLP (28→24→12→1)
 * - Gegner-Zug-Simulation (Minimax / Paranoid 1-Ply): simuliert den besten Gegenzug des führenden Gegners,
 *   um Ehrenkarten-, Zielhafen-Erstankunfts- und Auftrags-Wettrennen proaktiv zu gewinnen!
 * - 4-Zug-Beam-Suche + strategisches Handels-Branching mit festem Zeitbudget für flüssiges Browser-Gameplay.
 */

import {
  applyAction,
  getReachablePaths,
  hasCoastalCorbita,
  hasPlot,
  hasReachedOrPassed,
  meetsHonorCondition,
} from "../engine/engine.js";
import { scorePlayer } from "../engine/scoring.js";
import { evaluateStateV3 } from "./stateEvalV3.js";
import { EVOLVED_WEIGHTS, MLP_WEIGHTS } from "./v3Weights.js";

/**
 * Ultraschneller struktureller Klon (ca. 8–10× schneller als JSON.parse(JSON.stringify)):
 * Teilt unveränderliche Katalog-/Tile-Objekte per Referenz und kopiert nur mutierbare Strukturen.
 * @param {any} s
 */
function fastCloneState(s) {
  const b = s.board;
  const startPorts = {};
  for (const k in b.startPorts) {
    const sp = b.startPorts[k];
    startPorts[k] = {
      slotId: sp.slotId,
      nodeId: sp.nodeId,
      tile: sp.tile,
      discs: sp.discs.slice(),
      buildingsLeft: sp.buildingsLeft,
    };
  }
  const tradePorts = {};
  for (const k in b.tradePorts) {
    const tp = b.tradePorts[k];
    tradePorts[k] = {
      slotId: tp.slotId,
      nodeId: tp.nodeId,
      tile: tp.tile,
      discs: tp.discs.slice(),
      buildingsLeft: tp.buildingsLeft,
    };
  }
  const destinations = new Array(b.destinations.length);
  for (let i = 0; i < b.destinations.length; i++) {
    const d = b.destinations[i];
    destinations[i] = { slotIndex: d.slotIndex, nodeId: d.nodeId, tile: d.tile, arrivals: d.arrivals.slice() };
  }
  const discoveries = {};
  for (const k in b.discoveries) {
    const d = b.discoveries[k];
    discoveries[k] = { ...d };
  }

  const players = new Array(s.players.length);
  for (let i = 0; i < s.players.length; i++) {
    const p = s.players[i];
    const sectors = new Array(6);
    for (let j = 0; j < 6; j++) {
      sectors[j] = { corbita: p.sectors[j].corbita, ponto: p.sectors[j].ponto };
    }
    const mapShips = new Array(p.mapShips.length);
    for (let j = 0; j < p.mapShips.length; j++) {
      const ms = p.mapShips[j];
      mapShips[j] = { id: ms.id, nodeId: ms.nodeId, visited: ms.visited.slice() };
    }
    players[i] = {
      index: p.index,
      name: p.name,
      type: p.type,
      color: p.color,
      colorName: p.colorName,
      startCard: p.startCard,
      sectors,
      resources: {
        permit: p.resources.permit,
        wood: p.resources.wood,
        wheat: p.resources.wheat,
        stone: p.resources.stone,
        gold: p.resources.gold,
      },
      rewardLevel: p.rewardLevel,
      amphorae: p.amphorae,
      shipbuildingBuilt: p.shipbuildingBuilt,
      constructionBuilt: p.constructionBuilt,
      builtPlots: p.builtPlots.slice(),
      mapShips,
      nextShipSeq: p.nextShipSeq,
      discoveries: p.discoveries.slice(),
      fulfilledOrders: p.fulfilledOrders.slice(),
      honors: p.honors.slice(),
    };
  }

  const ctx = s.actionCtx
    ? {
        ...s.actionCtx,
        movedShipIds: s.actionCtx.movedShipIds ? s.actionCtx.movedShipIds.slice() : [],
        tradePortUses: s.actionCtx.tradePortUses ? { ...s.actionCtx.tradePortUses } : {},
      }
    : null;

  return {
    seed: s.seed,
    turnNumber: s.turnNumber,
    startPlayer: s.startPlayer,
    currentPlayer: s.currentPlayer,
    phase: s.phase,
    setupQueue: s.setupQueue ? s.setupQueue.slice() : [],
    amphoraSupply: s.amphoraSupply,
    endTriggered: s.endTriggered,
    endTriggerReason: s.endTriggerReason,
    pendingMancala: s.pendingMancala ? { ...s.pendingMancala } : null,
    actionCtx: ctx,
    board: {
      startPorts,
      tradePorts,
      transits: b.transits, // unveränderlich
      destinations,
      discoveries,
      orderDeck: b.orderDeck.slice(),
      orderRow: b.orderRow.slice(),
      honorsAvailable: b.honorsAvailable.slice(),
    },
    players,
    log: [],
    finalScores: s.finalScores,
  };
}

/** @param {any} obj */
function cloneState(obj) {
  return fastCloneState(obj);
}

function generatePontoCandidatesV3(n, k, startSector, fast = false) {
  if (k <= 0) return [[]];
  if (k >= n) return [Array.from({ length: n }, (_, i) => i)];

  const steps = Array.from({ length: n }, (_, step) => ({
    step,
    sec: (startSector + 1 + step) % 6,
  }));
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

function runActions(st, catalog, playerIdx, actions) {
  for (const a of actions) {
    if (!applyAction(st, catalog, playerIdx, a).ok) return false;
  }
  return true;
}

/**
 * Löst eine Aktionsphase optimal mit konfigurierbarem Evaluator-Kontext (`cfg`).
 * @param {any} baseState
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {number} [adminDepth]
 * @param {boolean} [fast]
 * @param {{ weights?: any, mlp?: any }} [cfg]
 */
export function solveActionPhaseV3(baseState, catalog, playerIdx, adminDepth = 0, fast = false, cfg = {}) {
  const evalFn = (st) => evaluateStateV3(st, catalog, playerIdx, cfg.weights || null, cfg.mlp !== undefined ? cfg.mlp : MLP_WEIGHTS);

  if (baseState.phase === "place_pontos" && baseState.pendingMancala) {
    const pm = baseState.pendingMancala;
    const cands = generatePontoCandidatesV3(pm.totalSteps, pm.pontoCount, pm.startSector, fast);
    let best = null;
    for (const pSteps of cands) {
      const sim = cloneState(baseState);
      const act = { type: "place_mancala_pontos", pontoStepIndices: pSteps };
      if (!applyAction(sim, catalog, playerIdx, act).ok) continue;
      const sub = solveActionPhaseV3(sim, catalog, playerIdx, adminDepth, fast, cfg);
      if (!best || sub.score > best.score) {
        best = { actions: [act, ...sub.actions], endState: sub.endState, score: sub.score };
      }
    }
    return best || { actions: [{ type: "end_action" }], endState: baseState, score: -1e9 };
  }

  if (baseState.phase !== "action_phase" || !baseState.actionCtx) {
    return { actions: [], endState: baseState, score: evalFn(baseState) };
  }

  const ctx = baseState.actionCtx;

  // F: Verwaltung
  if (ctx.sectorIndex === 5) {
    if (adminDepth >= (fast ? 1 : 2)) {
      const sim = cloneState(baseState);
      applyAction(sim, catalog, playerIdx, { type: "end_action" });
      return { actions: [{ type: "end_action" }], endState: sim, score: evalFn(sim) };
    }
    if (ctx.adminStep === "choose_side") {
      let best = null;
      for (const side of [0, 1, 2, 3]) {
        const sim = cloneState(baseState);
        const pickAct = { type: "admin_choose_side", sideSector: side };
        if (!applyAction(sim, catalog, playerIdx, pickAct).ok) continue;
        const sideRes = solveActionPhaseV3(sim, catalog, playerIdx, adminDepth, fast, cfg);
        const mainRes = solveActionPhaseV3(sideRes.endState, catalog, playerIdx, adminDepth + 1, fast, cfg);
        if (!best || mainRes.score > best.score) {
          best = { actions: [pickAct, ...sideRes.actions, ...mainRes.actions], endState: mainRes.endState, score: mainRes.score };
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
          const nextRes = solveActionPhaseV3(sim, catalog, playerIdx, adminDepth + 1, fast, cfg);
          return { actions: [act, ...nextRes.actions], endState: nextRes.endState, score: nextRes.score };
        }
      }
      const endAct = { type: "end_action" };
      applyAction(sim, catalog, playerIdx, endAct);
      return { actions: [endAct], endState: sim, score: evalFn(sim) };
    }
  }

  const skipState = cloneState(baseState);
  applyAction(skipState, catalog, playerIdx, { type: "end_action" });
  let bestResult = { actions: [{ type: "end_action" }], endState: skipState, score: evalFn(skipState) };

  // A: Bewegung
  if (ctx.sectorIndex === 0) {
    const p = baseState.players[playerIdx];
    const exchCost = hasPlot(p, "gold_exchange") ? 2 : 3;
    const maxGoldBuys = Math.min(fast ? (p.resources.permit < 2 ? 1 : 0) : 2, Math.floor(p.resources.gold / exchCost));

    for (let buyP = 0; buyP <= maxGoldBuys; buyP++) {
      const preActs = Array.from({ length: buyP }, () => ({ type: "free_exchange", resource: "permit" }));
      const st0 = cloneState(baseState);
      if (!runActions(st0, catalog, playerIdx, preActs)) continue;

      const movable = st0.players[playerIdx].mapShips.filter((s) => catalog.nodesById[s.nodeId]?.kind !== "destination");
      const moveCands = [];
      for (const ship of movable) {
        const reach = getReachablePaths(st0, catalog, playerIdx, ship.id);
        for (const info of Object.values(reach)) {
          const sim = cloneState(st0);
          const mAct = { type: "move_ship", shipId: ship.id, path: info.path };
          if (!applyAction(sim, catalog, playerIdx, mAct).ok) continue;
          const ended = cloneState(sim);
          applyAction(ended, catalog, playerIdx, { type: "end_action" });
          moveCands.push({ actions: [...preActs, mAct], midState: sim, endState: ended, score: evalFn(ended) });
        }
      }

      moveCands.sort((a, b) => b.score - a.score);
      if (moveCands.length > 0 && moveCands[0].score > bestResult.score) {
        bestResult = { actions: [...moveCands[0].actions, { type: "end_action" }], endState: moveCands[0].endState, score: moveCands[0].score };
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
              const sc2 = evalFn(sim2);
              if (sc2 > bestResult.score) {
                bestResult = { actions: [...c1.actions, mAct2, { type: "end_action" }], endState: sim2, score: sc2 };
              }
            }
          }
        }
      }
    }
    return bestResult;
  }

  // B: Schiffbau
  if (ctx.sectorIndex === 1) {
    function searchBuildShips(curSt, seq) {
      const endSt = cloneState(curSt);
      applyAction(endSt, catalog, playerIdx, { type: "end_action" });
      const endSc = evalFn(endSt);
      if (endSc > bestResult.score) bestResult = { actions: [...seq, { type: "end_action" }], endState: endSt, score: endSc };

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
        const sc = evalFn(sim);
        if (!bestStep || sc > bestStep.score) bestStep = { sim, acts: [...seq, ...exchActs, bAct], score: sc };
      }
      if (bestStep && seq.length < 6) searchBuildShips(bestStep.sim, bestStep.acts);
    }
    searchBuildShips(baseState, []);
    return bestResult;
  }

  // C: Aufträge
  if (ctx.sectorIndex === 2) {
    function searchOrders(curSt, seq) {
      const endSt = cloneState(curSt);
      applyAction(endSt, catalog, playerIdx, { type: "end_action" });
      const endSc = evalFn(endSt);
      if (endSc > bestResult.score) bestResult = { actions: [...seq, { type: "end_action" }], endState: endSt, score: endSc };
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
            for (const [k, v] of Object.entries(ord.extraCost)) needed[k] = (needed[k] || 0) + Number(v);
          }
          const exchActs = planFreeExchangesFor(curSt, playerIdx, needed);
          if (!exchActs) continue;
          const sim = cloneState(curSt);
          const oAct = { type: "fulfill_order", orderId: ord.id, payBonus };
          if (!runActions(sim, catalog, playerIdx, [...exchActs, oAct])) continue;
          cands.push({ sim, acts: [...seq, ...exchActs, oAct], score: evalFn(sim) });
        }
      }
      cands.sort((a, b) => b.score - a.score);
      for (const c of cands.slice(0, fast ? 1 : 2)) searchOrders(c.sim, c.acts);
    }
    searchOrders(baseState, []);
    return bestResult;
  }

  // D: Bauen
  if (ctx.sectorIndex === 3) {
    function searchBuildPorts(curSt, seq) {
      const endSt = cloneState(curSt);
      applyAction(endSt, catalog, playerIdx, { type: "end_action" });
      const endSc = evalFn(endSt);
      if (endSc > bestResult.score) bestResult = { actions: [...seq, { type: "end_action" }], endState: endSt, score: endSc };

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

      const plotOrder = ["prod_wheat_stone", "prod_permit_wood", "disc_orders", "gold_exchange", "disc_building", "disc_shipbuilding", "reward_bonus"];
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
          const sc = evalFn(sim);
          if (!bestPair || sc > bestPair.score) bestPair = { sim, acts: [...seq, ...exchActs, bAct], score: sc };
        }
      }
      if (bestPair && seq.length < 6) searchBuildPorts(bestPair.sim, bestPair.acts);
    }
    searchBuildPorts(baseState, []);
    return bestResult;
  }

  // E: Handel
  if (ctx.sectorIndex === 4) {
    const sim = cloneState(baseState);
    const seq = [];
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
    for (let iter = 0; iter < 8; iter++) {
      const curScore = evalFn(sim);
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
        const sc = evalFn(test);
        if (sc > curScore + 0.15 && (!bestTrade || sc > bestTrade.score)) bestTrade = { act: tAct, score: sc };
      }
      if (!bestTrade) break;
      applyAction(sim, catalog, playerIdx, bestTrade.act);
      seq.push(bestTrade.act);
    }
    applyAction(sim, catalog, playerIdx, { type: "end_action" });
    const finalSc = evalFn(sim);
    if (finalSc >= bestResult.score) bestResult = { actions: [...seq, { type: "end_action" }], endState: sim, score: finalSc };
    return bestResult;
  }

  return bestResult;
}

function expandOwnTurnV3(state, catalog, playerIdx, fast = false, cfg = {}) {
  const results = [];
  const p = state.players[playerIdx];
  for (let s = 0; s < 6; s++) {
    if (p.sectors[s].corbita + p.sectors[s].ponto <= 0) continue;
    const sim = cloneState(state);
    sim.currentPlayer = playerIdx;
    sim.phase = "select_sector";
    const selAct = { type: "select_sector", sectorIndex: s };
    if (!applyAction(sim, catalog, playerIdx, selAct).ok) continue;
    const solved = solveActionPhaseV3(sim, catalog, playerIdx, 0, fast, cfg);
    results.push({ sectorIndex: s, actions: [selAct, ...solved.actions], endState: solved.endState, score: solved.score });

    // Strategischer Zusatz-Zweig auf Tiefe 1 für Aktion E
    if (!fast && sim.phase === "action_phase" && sim.actionCtx?.sectorIndex === 4) {
      const ownedResPorts = [...Object.values(sim.board.startPorts), ...Object.values(sim.board.tradePorts)].filter(
        (pt) => pt.discs.includes(playerIdx) && pt.tile.kind === "trade" && pt.tile.goldCost <= 2 && !pt.tile.gain.reward && !pt.tile.gain.amphora
      );
      for (const pt of ownedResPorts.slice(0, 2)) {
        const alt = cloneState(sim);
        const seq = [];
        for (const hId of alt.board.honorsAvailable.slice()) {
          if (alt.players[playerIdx].resources.gold >= 4 && meetsHonorCondition(alt, catalog, playerIdx, hId)) {
            const act = { type: "claim_honor", honorId: hId };
            if (applyAction(alt, catalog, playerIdx, act).ok) seq.push(act);
          }
        }
        let bought = 0;
        while (bought < pt.tile.maxTimes && alt.players[playerIdx].resources.gold >= pt.tile.goldCost) {
          const tAct = { type: "trade_port", slotId: pt.slotId };
          if (!applyAction(alt, catalog, playerIdx, tAct).ok) break;
          seq.push(tAct);
          bought++;
        }
        if (bought > 0) {
          applyAction(alt, catalog, playerIdx, { type: "end_action" });
          const sc = evaluateStateV3(alt, catalog, playerIdx, cfg.weights || null, cfg.mlp !== undefined ? cfg.mlp : MLP_WEIGHTS);
          results.push({ sectorIndex: s, actions: [selAct, ...seq, { type: "end_action" }], endState: alt, score: sc });
        }
      }
    }
  }
  results.sort((a, b) => b.score - a.score);
  return results;
}

/**
 * Simuliert den besten sofortigen 1-Zug-Gegenzug des stärksten Gegners (Minimax/Paranoid-Ply)!
 * Erkennt, wenn der Gegner Ehrenkarten, Zielhäfen-Erstankünfte, Aufträge oder die letzten Amphoren wegschnappt.
 * @param {any} state
 * @param {any} catalog
 * @param {number} selfIdx
 * @param {{ weights?: any, mlp?: any }} [cfg]
 */
function simulateBestOpponentReply(state, catalog, selfIdx, cfg = {}) {
  if (state.phase === "game_over") return state;
  // Stärksten Gegner bestimmen
  let oppIdx = (selfIdx + 1) % state.players.length;
  let bestOppSp = -1;
  for (let i = 0; i < state.players.length; i++) {
    if (i === selfIdx) continue;
    const sp = scorePlayer(state, catalog, i).total;
    if (sp > bestOppSp) {
      bestOppSp = sp;
      oppIdx = i;
    }
  }
  const oppMoves = expandOwnTurnV3(state, catalog, oppIdx, true, cfg);
  if (oppMoves.length === 0) return state;
  const afterOpp = oppMoves[0].endState;
  afterOpp.currentPlayer = selfIdx;
  if (afterOpp.phase !== "game_over") afterOpp.phase = "select_sector";
  return afterOpp;
}

/**
 * Gegner-bewusste 4-Zug-Vorausschau für Bot: Schwer (V3).
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {{ depth?: number, budgetMs?: number, useOppReply?: boolean, weights?: any, mlp?: any }} [opts]
 */
export function planGrandmasterTurn(state, catalog, playerIdx, opts = {}) {
  const depth = opts.depth ?? 4;
  const budgetMs = opts.budgetMs ?? 280;
  // Im 2-Spieler-Spiel ist 1-Gegner-Simulation exakt; bei 3–4 Spielern spart Verzicht Zeit für volle 4-Zug-Tiefe!
  const useOppReply = opts.useOppReply ?? (state.players.length === 2);
  const cfg = { weights: opts.weights || null, mlp: opts.mlp !== undefined ? opts.mlp : MLP_WEIGHTS };

  if (state.phase === "setup_start_port") {
    const p = state.players[playerIdx];
    const freeSlots = Object.values(state.board.startPorts).filter((sp) => sp.discs.length === 0);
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
    return solveActionPhaseV3(state, catalog, playerIdx, 0, false, cfg).actions;
  }

  const deadline = Date.now() + budgetMs;

  // Tiefe 1 (exakt)
  const depth1 = expandOwnTurnV3(state, catalog, playerIdx, false, cfg);
  if (depth1.length === 0) return [{ type: "end_action" }];
  if (depth <= 1 || state.endTriggered) return depth1[0].actions;

  const GAMMA = 0.93;
  let bestChoice = depth1[0];
  let bestTotal = -1e9;
  const isMP = state.players.length >= 3;

  // Dank fastCloneState (8–10× schneller!) kann V3 deutlich breiter & tiefer suchen:
  // - 2P: Top-4 + exakte Gegner-Zug-Simulation + Top-2 → Top-1 → Tiefe 4
  // - 3–4P: Top-6 → Top-3 → Top-2 → Tiefe-4-Rollout (und Tiefe-5-Rollout bei Top-Kandidaten!)
  const beam1 = isMP ? 6 : 4;
  const beam2 = isMP ? 3 : 2;
  const beam3 = isMP ? 2 : 1;

  for (const cand1 of depth1.slice(0, beam1)) {
    if (cand1.endState.phase === "game_over") {
      if (cand1.score > bestTotal) {
        bestTotal = cand1.score;
        bestChoice = cand1;
      }
      continue;
    }

    if (Date.now() > deadline && bestTotal > -1e8) break;

    // Gegner-Zug-Simulation im 2P-Spiel (exakt!)
    const afterOpp = useOppReply && Date.now() <= deadline
      ? simulateBestOpponentReply(cand1.endState, catalog, playerIdx, cfg)
      : cand1.endState;

    const postOppScore = evaluateStateV3(afterOpp, catalog, playerIdx, cfg.weights, cfg.mlp);
    if (afterOpp.phase === "game_over") {
      const scEnd = cand1.score * 0.15 + postOppScore * 0.85;
      if (scEnd > bestTotal) {
        bestTotal = scEnd;
        bestChoice = cand1;
      }
      continue;
    }

    // Tiefe 2 (Fast-Solver)
    const depth2 = expandOwnTurnV3(afterOpp, catalog, playerIdx, true, cfg);
    let bestFuture2 = postOppScore;

    for (const cand2 of depth2.slice(0, beam2)) {
      if (cand2.endState.phase === "game_over" || depth <= 2 || Date.now() > deadline) {
        bestFuture2 = Math.max(bestFuture2, cand2.score);
        continue;
      }

      // Tiefe 3 (Fast-Solver, breiter im 3–4P-Spiel!)
      const depth3 = expandOwnTurnV3(cand2.endState, catalog, playerIdx, true, cfg);
      let bestFuture3 = cand2.score;

      for (const cand3 of depth3.slice(0, beam3)) {
        if (cand3.endState.phase === "game_over" || depth <= 3 || Date.now() > deadline) {
          bestFuture3 = Math.max(bestFuture3, cand3.score);
          continue;
        }
        // Tiefe 4 Rollout
        const depth4 = expandOwnTurnV3(cand3.endState, catalog, playerIdx, true, cfg);
        const best4 = depth4[0];
        let val34 = best4 ? cand3.score * 0.30 + best4.score * 0.70 : cand3.score;

        // Tiefe 5 Rollout im 3–4P-Spiel (solange Budget übrig)
        if (isMP && best4 && best4.endState.phase !== "game_over" && Date.now() <= deadline) {
          const depth5 = expandOwnTurnV3(best4.endState, catalog, playerIdx, true, cfg);
          if (depth5.length > 0) {
            val34 = cand3.score * 0.22 + best4.score * 0.33 + depth5[0].score * 0.45;
          }
        }
        if (val34 > bestFuture3) bestFuture3 = val34;
      }

      const blended = cand2.score * 0.22 + bestFuture3 * 0.78;
      if (blended > bestFuture2) bestFuture2 = blended;
    }

    const totalScore = postOppScore * 0.18 + bestFuture2 * GAMMA * 0.82;
    if (totalScore > bestTotal) {
      bestTotal = totalScore;
      bestChoice = cand1;
    }
  }

  return bestChoice.actions;
}

const cachedGrandmasterPlans = new Map();

/**
 * Einstiegspunkt für UI & Benchmarks.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function chooseGrandmasterBotAction(state, catalog, playerIdx) {
  const key = `V3:${state.seed}:${playerIdx}`;

  if (state.phase === "select_sector" || state.phase === "setup_start_port") {
    const plan = planGrandmasterTurn(state, catalog, playerIdx, {
      depth: 4,
      budgetMs: 280,
      useOppReply: state.players.length === 2,
    });
    const first = plan.shift();
    cachedGrandmasterPlans.set(key, plan);
    return first || { type: "end_action" };
  }

  const queue = cachedGrandmasterPlans.get(key);
  if (queue && queue.length > 0) return queue.shift();

  const plan = planGrandmasterTurn(state, catalog, playerIdx, { depth: 1, budgetMs: 120, useOppReply: false });
  const first = plan.shift();
  cachedGrandmasterPlans.set(key, plan);
  return first || { type: "end_action" };
}
