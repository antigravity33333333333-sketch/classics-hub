// @ts-check
/**
 * KI-Bots für Hafenspiel (Heuristik-Bot & Zufalls-Bot).
 * Liefert pro Aufruf genau eine gültige Aktion für `applyAction`.
 */

import {
  getValidNextNodes,
  hasCoastalCorbita,
  hasPlot,
  hasReachedOrPassed,
  meetsHonorCondition,
  RESOURCE_KEYS,
} from "../engine/engine.js";
import { chooseSTierBotAction } from "../ai/sTierBot.js";
import { chooseMasterBotAction } from "../ai/masterBot.js";
import { chooseGrandmasterBotAction } from "../ai/grandmasterBot.js";

/**
 * Wählt die nächste legale Aktion für den Bot.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {"bot_grandmaster" | "bot_master" | "bot_stier" | "bot_heuristic" | "bot_random"} [mode]
 */
export function chooseBotAction(state, catalog, playerIdx, mode = "bot_grandmaster") {
  if (mode === "bot_grandmaster") {
    return chooseGrandmasterBotAction(state, catalog, playerIdx);
  }
  if (mode === "bot_master") {
    return chooseMasterBotAction(state, catalog, playerIdx);
  }
  if (mode === "bot_stier") {
    return chooseSTierBotAction(state, catalog, playerIdx);
  }
  const p = state.players[playerIdx];
  const isHeur = mode !== "bot_random";

  // 1. Setup: freien Start-Handelshafen wählen
  if (state.phase === "setup_start_port") {
    const freeSlots = Object.values(state.board.startPorts).filter((sp) => sp.discs.length === 0);
    if (!isHeur) {
      const pick = freeSlots[Math.floor(Math.random() * freeSlots.length)];
      return { type: "pick_start_port", slotId: pick.slotId };
    }
    // Präferenz: Stein / Weizen / Holz / Genehmigung
    const prio = { start_stone: 4, start_wheat: 3, start_wood: 2, start_permit: 1 };
    freeSlots.sort((a, b) => (prio[b.tile.id] || 0) - (prio[a.tile.id] || 0));
    return { type: "pick_start_port", slotId: freeSlots[0].slotId };
  }

  // 2. Sektor wählen (Mancala)
  if (state.phase === "select_sector") {
    const candidates = [];
    for (let s = 0; s < 6; s++) {
      const total = p.sectors[s].corbita + p.sectors[s].ponto;
      if (total > 0) candidates.push({ s, total, landed: (s + total) % 6 });
    }
    if (!isHeur) {
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      return { type: "select_sector", sectorIndex: pick.s, shipOrder: "corbita_first" };
    }

    let best = candidates[0];
    let bestScore = -1e9;
    for (const c of candidates) {
      const sec = p.sectors[c.s];
      const secDef = catalog.board.sectors[c.s];
      const prod = secDef.resource ? sec.corbita + sec.ponto * 2 : 0;
      let sc = prod * 3;
      const resSim = { ...p.resources };
      if (secDef.resource) resSim[secDef.resource] += prod;

      // Bewerten, wie nützlich die Ziel-Aktion ist
      if (c.landed === 0) {
        sc += resSim.permit >= 2 ? 12 : 6;
      } else if (c.landed === 1 && p.shipbuildingBuilt < catalog.board.shipbuildingTrack.length) {
        const nextShip = catalog.board.shipbuildingTrack[p.shipbuildingBuilt];
        const canPonto = nextShip.shipType !== "ponto" || !hasCoastalCorbita(state, catalog, playerIdx);
        if (canPonto && resSim.wood >= nextShip.cost - (hasPlot(p, "disc_shipbuilding") ? 1 : 0)) {
          sc += 18 + nextShip.reward * 8;
        }
      } else if (c.landed === 2) {
        const affordable = state.board.orderRow.some(
          (o) => o && resSim.wheat >= Math.max(0, o.wheatCost - (hasPlot(p, "disc_orders") ? 1 : 0))
        );
        sc += affordable ? 20 : 2;
      } else if (c.landed === 3 && p.constructionBuilt < catalog.board.constructionTrack.length) {
        const nextBld = catalog.board.constructionTrack[p.constructionBuilt];
        if (resSim.stone >= nextBld.cost - (hasPlot(p, "disc_building") ? 1 : 0)) {
          sc += 19 + nextBld.reward * 8;
        }
      } else if (c.landed === 4) {
        const canHonor =
          resSim.gold >= 4 &&
          state.board.honorsAvailable.some((hId) => meetsHonorCondition(state, catalog, playerIdx, hId));
        if (canHonor) sc += 28;
        else if (resSim.gold >= 2) sc += 10;
      } else if (c.landed === 5) {
        sc += 14; // Verwaltung ist flexibel
      }

      sc += Math.random() * 1.5;
      if (sc > bestScore) {
        bestScore = sc;
        best = c;
      }
    }
    return { type: "select_sector", sectorIndex: best.s };
  }

  // 2b. Ponto-Positionierung nach Aktivierung eines gemischten Abschnitts
  if (state.phase === "place_pontos" && state.pendingMancala) {
    const pm = state.pendingMancala;
    const steps = Array.from({ length: pm.totalSteps }, (_, step) => ({
      step,
      sector: (pm.startSector + 1 + step) % 6,
    }));
    if (!isHeur) {
      steps.sort(() => Math.random() - 0.5);
    } else {
      // Pontos bevorzugt auf wertvolle Ressourcen-Sektoren (Weizen/Stein/Holz/Gold/Gen.), nicht Verwaltung (5)
      const prio = { 2: 6, 3: 5, 1: 4, 4: 3, 0: 2, 5: 0 };
      steps.sort((a, b) => (prio[b.sector] || 0) - (prio[a.sector] || 0));
    }
    return {
      type: "place_mancala_pontos",
      pontoStepIndices: steps.slice(0, pm.pontoCount).map((x) => x.step),
    };
  }

  // 3. Aktionsphase
  if (state.phase === "action_phase") {
    const ctx = state.actionCtx;

    // F: Verwaltung
    if (ctx.sectorIndex === 5) {
      if (ctx.adminStep === "choose_side") {
        // Wähle beste Nebenaktion aus A(0), B(1), C(2), D(3)
        if (!isHeur) {
          return { type: "admin_choose_side", sideSector: Math.floor(Math.random() * 4) };
        }
        if (p.constructionBuilt < catalog.board.constructionTrack.length) {
          const bSlot = catalog.board.constructionTrack[p.constructionBuilt];
          if (p.resources.stone >= bSlot.cost && getBuildablePorts(state, catalog, playerIdx).length > 0) {
            return { type: "admin_choose_side", sideSector: 3 };
          }
        }
        if (state.board.orderRow.some((o) => o && p.resources.wheat >= o.wheatCost)) {
          return { type: "admin_choose_side", sideSector: 2 };
        }
        if (p.shipbuildingBuilt < catalog.board.shipbuildingTrack.length) {
          const sSlot = catalog.board.shipbuildingTrack[p.shipbuildingBuilt];
          if (
            p.resources.wood >= sSlot.cost &&
            (sSlot.shipType !== "ponto" || !hasCoastalCorbita(state, catalog, playerIdx))
          ) {
            return { type: "admin_choose_side", sideSector: 1 };
          }
        }
        return { type: "admin_choose_side", sideSector: 0 };
      }
      if (ctx.adminStep === "ready_mancala") {
        const hasAdminShips = p.sectors[5].corbita + p.sectors[5].ponto > 0;
        if (hasAdminShips) {
          return { type: "admin_run_mancala", shipOrder: "corbita_first" };
        }
        return { type: "end_action" };
      }
    }

    // A: Bewegung
    if (ctx.sectorIndex === 0) {
      if (ctx.stepsTaken < 6) {
        const nextStep = ctx.stepsTaken + 1;
        const deltaPermit = catalog.board.movementCosts[nextStep] - catalog.board.movementCosts[ctx.stepsTaken];
        // Heuristik: max 3-4 Schritte außer wir haben viele Genehmigungen
        const maxBudgetSteps = isHeur ? (p.resources.permit >= 6 ? 4 : 3) : 2;
        if (p.resources.permit >= deltaPermit && nextStep <= maxBudgetSteps) {
          const moves = [];
          for (const ship of p.mapShips) {
            for (const nextId of getValidNextNodes(state, catalog, playerIdx, ship.id)) {
              let val = 5;
              const toNode = catalog.nodesById[nextId];
              if (toNode.kind === "destination") val += 30;
              if (toNode.kind === "transit") val += 10;
              if (toNode.kind === "city") val += 12;
              if (catalog.nodesById[ship.nodeId]?.coastal && !toNode.coastal) val += 14; // Küste verlassen!
              const hasDisc = Object.values(state.board.discoveries).some(
                (d) => d.from === ship.nodeId && d.to === nextId && d.claimedBy === null
              );
              if (hasDisc) val += 18;
              moves.push({ shipId: ship.id, toNodeId: nextId, val });
            }
          }
          if (moves.length > 0) {
            moves.sort((a, b) => b.val - a.val);
            const pick = isHeur ? moves[0] : moves[Math.floor(Math.random() * moves.length)];
            return { type: "move_ship", shipId: pick.shipId, toNodeId: pick.toNodeId };
          }
        }
      }
      return { type: "end_action" };
    }

    // B: Schiffbau
    if (ctx.sectorIndex === 1) {
      if (p.shipbuildingBuilt < catalog.board.shipbuildingTrack.length) {
        const slot = catalog.board.shipbuildingTrack[p.shipbuildingBuilt];
        const disc = hasPlot(p, "disc_shipbuilding") && !ctx.shipbuildingDiscountUsed ? 1 : 0;
        const cost = Math.max(0, slot.cost - disc);
        const canPonto = slot.shipType !== "ponto" || !hasCoastalCorbita(state, catalog, playerIdx);
        if (canPonto && p.resources.wood >= cost) {
          const validSectors = [];
          for (let s = 0; s < 6; s++) {
            if (slot.shipType === "corbita" || p.sectors[s].corbita > 0) validSectors.push(s);
          }
          if (validSectors.length > 0) {
            // Bevorzuge Holz/Weizen/Stein/Gold für Ponto, oder wenig besetzte Sektoren
            validSectors.sort((a, b) => {
              const scoreA = (a === 2 || a === 3 || a === 1 ? 3 : 1) + (slot.shipType === "ponto" && a !== 5 ? 4 : 0);
              const scoreB = (b === 2 || b === 3 || b === 1 ? 3 : 1) + (slot.shipType === "ponto" && b !== 5 ? 4 : 0);
              return scoreB - scoreA;
            });
            const sec = isHeur ? validSectors[0] : validSectors[Math.floor(Math.random() * validSectors.length)];
            return { type: "build_ship", targetSector: sec };
          }
        }
      }
      return { type: "end_action" };
    }

    // C: Aufträge
    if (ctx.sectorIndex === 2) {
      const disc = hasPlot(p, "disc_orders") && !ctx.ordersDiscountUsed ? 1 : 0;
      const playable = [];
      for (const order of state.board.orderRow) {
        if (!order) continue;
        const wCost = Math.max(0, order.wheatCost - disc);
        if (p.resources.wheat < wCost) continue;
        let canBonus = Boolean(order.extraCost && order.bonusAmphora > 0);
        if (canBonus) {
          for (const [k, v] of Object.entries(order.extraCost)) {
            const req = Number(v) + (k === "wheat" ? wCost : 0);
            if (p.resources[k] < req) canBonus = false;
          }
        }
        const amph = order.baseAmphora + (canBonus ? order.bonusAmphora : 0);
        const val = amph * 10 + (order.reward?.reward ? 12 : 3) + (order.nobles.green + order.nobles.purple) * 4;
        playable.push({ order, payBonus: canBonus, val });
      }
      if (playable.length > 0) {
        playable.sort((a, b) => b.val - a.val);
        const pick = isHeur ? playable[0] : playable[Math.floor(Math.random() * playable.length)];
        return { type: "fulfill_order", orderId: pick.order.id, payBonus: pick.payBonus };
      }
      return { type: "end_action" };
    }

    // D: Bauen
    if (ctx.sectorIndex === 3) {
      if (p.constructionBuilt < catalog.board.constructionTrack.length) {
        const slot = catalog.board.constructionTrack[p.constructionBuilt];
        const disc = hasPlot(p, "disc_building") && !ctx.buildingDiscountUsed ? 1 : 0;
        const cost = Math.max(0, slot.cost - disc);
        if (p.resources.stone >= cost) {
          const ports = getBuildablePorts(state, catalog, playerIdx);
          const freePlots = catalog.board.buildingPlots.filter((pl) => !p.builtPlots.includes(pl.id));
          if (ports.length > 0 && freePlots.length > 0) {
            ports.sort((a, b) => scorePort(b.tile) - scorePort(a.tile));
            const plotPrio = {
              reward_bonus: 10,
              prod_wheat_stone: 9,
              prod_permit_wood: 8,
              disc_orders: 7,
              disc_building: 6,
              disc_shipbuilding: 5,
              gold_exchange: 4,
              start: 1,
            };
            freePlots.sort((a, b) => (plotPrio[b.id] || 0) - (plotPrio[a.id] || 0));
            const portPick = isHeur ? ports[0] : ports[Math.floor(Math.random() * ports.length)];
            const plotPick = isHeur ? freePlots[0] : freePlots[Math.floor(Math.random() * freePlots.length)];
            return { type: "build_port", slotId: portPick.slotId, plotId: plotPick.id };
          }
        }
      }
      return { type: "end_action" };
    }

    // E: Handel
    if (ctx.sectorIndex === 4) {
      // 1. Zuerst Ehrenkarten für 4 Gold sichern!
      if (p.resources.gold >= 4) {
        for (const hId of state.board.honorsAvailable) {
          if (meetsHonorCondition(state, catalog, playerIdx, hId)) {
            return { type: "claim_honor", honorId: hId };
          }
        }
      }
      // 2. Eigene Handelshäfen nutzen
      const ownedTradePorts = [
        ...Object.values(state.board.startPorts),
        ...Object.values(state.board.tradePorts),
      ].filter((port) => {
        if (!port.discs.includes(playerIdx)) return false;
        if (port.tile.kind !== "trade") return false;
        const used = ctx.tradePortUses[port.slotId] || 0;
        if (used >= port.tile.maxTimes) return false;
        return p.resources.gold >= port.tile.goldCost;
      });

      if (ownedTradePorts.length > 0 && p.resources.gold >= 2) {
        ownedTradePorts.sort((a, b) => scoreTradePortUse(b.tile, p) - scoreTradePortUse(a.tile, p));
        const pick = isHeur ? ownedTradePorts[0] : ownedTradePorts[Math.floor(Math.random() * ownedTradePorts.length)];
        if (!isHeur || scoreTradePortUse(pick.tile, p) > 2) {
          return { type: "trade_port", slotId: pick.slotId };
        }
      }
      return { type: "end_action" };
    }
  }

  return { type: "end_action" };
}

function getBuildablePorts(state, catalog, playerIdx) {
  const all = [...Object.values(state.board.startPorts), ...Object.values(state.board.tradePorts)];
  return all.filter(
    (port) => !port.discs.includes(playerIdx) && hasReachedOrPassed(state, catalog, playerIdx, port.nodeId)
  );
}

function scorePort(tile) {
  if (tile.kind === "instant") return 30;
  if (tile.kind === "endgame_symbol") return 26;
  if (tile.kind === "endgame_sp_per") return 24;
  if (tile.kind === "endgame_animals") return 22;
  if (tile.kind === "trade" && tile.goldCost >= 4) return 20;
  if (tile.kind === "trade" && tile.goldCost === 2) return 16;
  return 10;
}

function scoreTradePortUse(tile, player) {
  if (tile.gain.reward) return 25;
  if (tile.gain.amphora) return 22;
  for (const k of RESOURCE_KEYS) {
    if (tile.gain[k]) {
      const need = Math.max(0, 5 - player.resources[k]);
      return tile.gain[k] * 3 + need * 2;
    }
  }
  return 1;
}
