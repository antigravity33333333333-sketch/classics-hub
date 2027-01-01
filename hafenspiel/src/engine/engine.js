// @ts-check
/**
 * Vollständige Regel-Engine für Hafenspiel (Portus / Ostia) — 2 bis 4 Spieler.
 */

import { createRng } from "./rng.js";
import { countDestinationShips, countOpenSeaShips, scoreAllPlayers } from "./scoring.js";

export const PLAYER_COLORS = [
  { id: "crimson", name: "Purpur", hex: "#e11d48" },
  { id: "cobalt", name: "Azur", hex: "#2563eb" },
  { id: "amber", name: "Ocker", hex: "#d97706" },
  { id: "emerald", name: "Smaragd", hex: "#059669" },
];

export const RESOURCE_KEYS = ["permit", "wood", "wheat", "stone", "gold"];

/**
 * Erzeugt einen neuen Spielzustand.
 * @param {any} catalog
 * @param {{ players: Array<{ name: string, type?: string }>, seed?: string | number }} config
 */
export function createGameState(catalog, config) {
  const playerCount = Math.max(2, Math.min(4, config.players.length));
  const seed = config.seed !== undefined && String(config.seed).trim() !== ""
    ? String(config.seed).trim()
    : `PRT-${Math.floor(Math.random() * 900000 + 100000)}`;
  const rng = createRng(seed);

  // Start-Handelshäfen mischen
  const shuffledStartPorts = rng.shuffle(catalog.tiles.startPorts);
  const startPorts = {};
  ["sp_0", "sp_1", "sp_2", "sp_3"].forEach((slotId, i) => {
    const node = catalog.board.map.nodes.find((n) => (n.startPorts || []).includes(slotId));
    startPorts[slotId] = {
      slotId,
      nodeId: node ? node.id : "ostia",
      tile: shuffledStartPorts[i],
      discs: [],
      buildingsLeft: playerCount,
    };
  });

  // Handelshäfen aus den 16 Plättchen zufällig ziehen — genau 1 pro Übersee-Ort auf der Karte
  const shuffledTradePorts = rng.shuffle(catalog.tiles.tradePorts);
  const tradePorts = {};
  let tpIdx = 0;
  for (const node of catalog.board.map.nodes) {
    for (const slotId of node.tradePorts || []) {
      if (tpIdx >= shuffledTradePorts.length) break;
      tradePorts[slotId] = {
        slotId,
        nodeId: node.id,
        tile: shuffledTradePorts[tpIdx++],
        discs: [],
        buildingsLeft: playerCount,
      };
    }
  }

  // 12 Transitfelder mischen
  const transits = rng.shuffle(catalog.tiles.transits).map((tile, idx) => ({
    slotIndex: idx,
    tile,
  }));

  // 4 Zielfelder mischen
  const destinations = rng.shuffle(catalog.tiles.destinations).map((tile, idx) => ({
    slotIndex: idx,
    tile,
    arrivals: [], // playerIdx in Reihenfolge der Ankunft
  }));

  // Entdeckungsplättchen nach Spielerzahl auslegen
  const rewardDiscs = rng.shuffle(catalog.tiles.discoveries.reward);
  const wildCount = playerCount === 2 ? 3 : playerCount === 3 ? 4 : 6;
  const exoticCount = playerCount === 2 ? 3 : playerCount === 3 ? 4 : 6;
  const bothCount = playerCount === 2 ? 2 : 4;
  const animalPool = rng.shuffle([
    ...catalog.tiles.discoveries.wild.slice(0, wildCount),
    ...catalog.tiles.discoveries.exotic.slice(0, exoticCount),
    ...catalog.tiles.discoveries.both.slice(0, bothCount),
  ]);

  const discoveries = {};
  let rewIdx = 0;
  let animIdx = 0;
  for (const slot of catalog.board.map.discoverySlots) {
    if (slot.rewardFixed) {
      discoveries[slot.id] = {
        ...slot,
        tile: rewardDiscs[rewIdx++],
        claimedBy: null,
      };
    } else if (slot.minPlayers <= playerCount && animIdx < animalPool.length) {
      discoveries[slot.id] = {
        ...slot,
        tile: animalPool[animIdx++],
        claimedBy: null,
      };
    }
  }

  // Auftragskarten mischen, 4 offen
  const orderDeck = rng.shuffle(catalog.orders);
  const orderRow = orderDeck.splice(0, 4);

  // Startplatzierungskarten
  const startCards = rng.shuffle(catalog.tiles.startingPlacements);

  // Zufälliger Startspieler
  const startPlayer = rng.int(playerCount);

  // Spieler initialisieren
  const players = config.players.slice(0, playerCount).map((pCfg, idx) => {
    const startCard = startCards[idx];
    const sectors = Array.from({ length: 6 }, () => ({ corbita: 1, ponto: 0 }));
    for (const sIdx of startCard.sectors) {
      sectors[sIdx].corbita += 1;
    }
    return {
      index: idx,
      name: pCfg.name || `Spieler ${idx + 1}`,
      type: pCfg.type || "human", // "human" | "bot_heuristic" | "bot_random"
      color: PLAYER_COLORS[idx].hex,
      colorName: PLAYER_COLORS[idx].name,
      startCard,
      sectors,
      resources: { permit: 2, wood: 2, wheat: 2, stone: 2, gold: 2 },
      rewardLevel: 0,
      amphorae: 0,
      // Slot 0 der Schiffbauleiste wird im Setup nach Ostia gestellt → 1 Schiff-Symbol sichtbar
      shipbuildingBuilt: 1,
      // Slot 0 der Bauleiste wird im Setup auf Start-Handelshafen gelegt → wird in setup_start_port auf 1 gesetzt
      constructionBuilt: 0,
      builtPlots: [], // z.B. ["start", "gold_exchange", ...]
      mapShips: [{ id: `ship_${idx}_0`, nodeId: "ostia", visited: ["ostia"] }],
      nextShipSeq: 1,
      discoveries: [],
      fulfilledOrders: [],
      honors: [],
    };
  });

  // Setup-Reihenfolge: Gegen den Uhrzeigersinn ab rechts vom Startspieler
  const setupOrder = [];
  for (let offset = 1; offset <= playerCount; offset++) {
    setupOrder.push((startPlayer - offset + playerCount * 2) % playerCount);
  }

  return {
    seed,
    turnNumber: 1,
    startPlayer,
    currentPlayer: setupOrder[0],
    phase: "setup_start_port", // "setup_start_port" | "select_sector" | "action_phase" | "game_over"
    setupQueue: setupOrder,
    amphoraSupply: playerCount * 7,
    endTriggered: false,
    endTriggerReason: null,
    actionCtx: null,
    board: {
      startPorts,
      tradePorts,
      transits,
      destinations,
      discoveries,
      orderDeck,
      orderRow,
      honorsAvailable: catalog.tiles.honors.map((h) => h.id),
    },
    players,
    log: [
      {
        turn: 0,
        text: `Partie gestartet (${playerCount} Spieler, Seed ${seed}). Startspieler: ${players[startPlayer].name}.`,
      },
    ],
    finalScores: null,
  };
}

/** @param {any} state @param {string} text */
function pushLog(state, text) {
  state.log.unshift({ turn: state.turnNumber, text });
  if (state.log.length > 160) state.log.length = 160;
}

/** @param {any} state @param {number} playerIdx @param {number} delta */
function addReward(state, playerIdx, delta) {
  if (delta <= 0) return;
  const p = state.players[playerIdx];
  p.rewardLevel = Math.min(12, p.rewardLevel + delta);
}

/** @param {any} player @param {string} plotId */
export function hasPlot(player, plotId) {
  return player.builtPlots.includes(plotId);
}

/**
 * Prüft, ob ein Spieler eine Stadt bereits erreicht oder passiert hat.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {string} nodeId
 */
export function hasReachedOrPassed(state, catalog, playerIdx, nodeId) {
  if (nodeId === "ostia") return true;
  const p = state.players[playerIdx];
  for (const ship of p.mapShips) {
    if (ship.visited.includes(nodeId)) return true;
    // Regel: Palmyra zählt als Damascus passiert
    if (nodeId === "damascus" && ship.visited.includes("palmyra")) return true;
  }
  return false;
}

/**
 * Prüft, ob der Spieler noch eine Corbita im Küstenbereich (Ostia, Athen, Carthago) hat.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function hasCoastalCorbita(state, catalog, playerIdx) {
  const p = state.players[playerIdx];
  return p.mapShips.some((s) => Boolean(catalog.nodesById[s.nodeId]?.coastal));
}

/**
 * Ermittelt erlaubte nächste Knoten für ein bestimmtes Schiff auf der Karte (inkl. Routenbeschränkung).
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {string} shipId
 */
export function getValidNextNodes(state, catalog, playerIdx, shipId) {
  const p = state.players[playerIdx];
  const ship = p.mapShips.find((s) => s.id === shipId);
  if (!ship) return [];
  const curNode = catalog.nodesById[ship.nodeId];
  if (!curNode || !curNode.next || curNode.next.length === 0) return [];

  const otherShips = p.mapShips.filter((s) => s.id !== shipId);

  return curNode.next.filter((nextId) => {
    const nextNode = catalog.nodesById[nextId];
    if (!nextNode) return false;
    // Routenbeschränkung laut Regelbuch:
    // 1. Auf der gemeinsamen Strecke über Athene (Sarmatia & Armenia) dürfen max. 2 eigene Corbitae sein
    if (nextNode.route === "athene_fork") {
      const othersOnAthene = otherShips.filter((s) => {
        const n = catalog.nodesById[s.nodeId];
        return n && (n.route === "athene_fork" || n.route === "sarmatia" || n.route === "armenia");
      });
      return othersOnAthene.length < 2;
    }
    // 2. Auf exklusiven Routen (sarmatia, armenia, parthia, india) darf maximal 1 eigenes Schiff fahren
    if (["sarmatia", "armenia", "parthia", "india"].includes(nextNode.route)) {
      const alreadyOnRoute = otherShips.some((s) => {
        const n = catalog.nodesById[s.nodeId];
        return n && n.route === nextNode.route;
      });
      return !alreadyOnRoute;
    }
    return true;
  });
}

/**
 * Ermittelt alle mehrstufig erreichbaren Zielknoten für ein Schiff im aktuellen Bewegungszug
 * inkl. kürzestem Pfad, Schrittanzahl und benötigten Genehmigungen.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {string} shipId
 * @returns {Record<string, { path: string[], steps: number, permitCost: number }>}
 */
export function getReachablePaths(state, catalog, playerIdx, shipId) {
  const p = state.players[playerIdx];
  const ship = p.mapShips.find((s) => s.id === shipId);
  if (!ship || !state.actionCtx) return {};

  const stepsTaken = state.actionCtx.stepsTaken || 0;
  const maxExtra = 6 - stepsTaken;
  if (maxExtra <= 0) return {};

  const prevCost = catalog.board.movementCosts[stepsTaken];
  const permits = p.resources.permit;
  /** @type {Record<string, { path: string[], steps: number, permitCost: number }>} */
  const best = {};

  /** @param {string} curNodeId @param {string[]} path */
  function dfs(curNodeId, path) {
    if (path.length >= maxExtra) return;
    // Temporär ship.nodeId auf curNodeId setzen für getValidNextNodes
    const orig = ship.nodeId;
    ship.nodeId = curNodeId;
    const nexts = getValidNextNodes(state, catalog, playerIdx, shipId);
    ship.nodeId = orig;

    for (const nextId of nexts) {
      if (path.includes(nextId)) continue;
      const newPath = [...path, nextId];
      const totalSteps = stepsTaken + newPath.length;
      const permitCost = catalog.board.movementCosts[totalSteps] - prevCost;
      if (permitCost > permits) continue;

      if (!best[nextId] || newPath.length < best[nextId].steps) {
        best[nextId] = { path: newPath, steps: newPath.length, permitCost };
      }
      dfs(nextId, newPath);
    }
  }

  dfs(ship.nodeId, []);
  return best;
}

/**
 * Prüft, ob ein Spieler eine Ehrenkarte beanspruchen darf.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {string} honorId
 */
export function meetsHonorCondition(state, catalog, playerIdx, honorId) {
  const h = catalog.honorsById[honorId];
  if (!h) return false;
  const p = state.players[playerIdx];
  if (h.condition === "buildings_track") return p.constructionBuilt >= h.threshold;
  if (h.condition === "ships_track") return p.shipbuildingBuilt >= h.threshold;
  if (h.condition === "open_sea_ships") return countOpenSeaShips(state, catalog, playerIdx) >= h.threshold;
  if (h.condition === "amphorae") return p.amphorae >= h.threshold;
  if (h.condition === "reward_level") return p.rewardLevel >= h.threshold;
  return false;
}

/**
 * Prüft Spielende-Bedingungen.
 * @param {any} state
 * @param {any} catalog
 */
function checkEndTriggers(state, catalog) {
  if (state.endTriggered) return;
  if (state.amphoraSupply <= 0) {
    state.endTriggered = true;
    state.endTriggerReason = "Alle Amphoren aus dem Vorrat wurden genommen";
    pushLog(state, `🏁 Spielende ausgelöst: ${state.endTriggerReason}! Letzte Runde läuft.`);
    return;
  }
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.rewardLevel >= 12) {
      state.endTriggered = true;
      state.endTriggerReason = `${p.name} hat Feld 12 der Belohnungsleiste erreicht`;
    } else if (countDestinationShips(state, catalog, i) >= 3) {
      state.endTriggered = true;
      state.endTriggerReason = `${p.name} hat 3 Corbitae auf Zielfeldern`;
    } else if (p.shipbuildingBuilt >= catalog.board.shipbuildingTrack.length) {
      state.endTriggered = true;
      state.endTriggerReason = `${p.name} hat alle Schiffe der Schiffbauleiste gebaut`;
    } else if (p.constructionBuilt >= catalog.board.constructionTrack.length) {
      state.endTriggered = true;
      state.endTriggerReason = `${p.name} hat alle Bauscheiben der Bauleiste platziert`;
    }
    if (state.endTriggered) {
      pushLog(state, `🏁 Spielende ausgelöst: ${state.endTriggerReason}! Letzte Runde läuft.`);
      return;
    }
  }
}

/**
 * Führt eine Mancala-Verteilung mit expliziten Ponto-Schritt-Indizes (0..total-1) aus.
 * @param {any} player
 * @param {number} startSector
 * @param {number} corbitaCount
 * @param {number} pontoCount
 * @param {number[]} pontoStepIndices
 */
function applyMancalaPlacement(player, startSector, corbitaCount, pontoCount, pontoStepIndices) {
  const total = corbitaCount + pontoCount;
  const pontoSet = new Set(pontoStepIndices);
  let target = startSector;
  for (let step = 0; step < total; step++) {
    target = (startSector + 1 + step) % 6;
    if (pontoSet.has(step)) {
      player.sectors[target].ponto += 1;
    } else {
      player.sectors[target].corbita += 1;
    }
  }
  return target;
}

/**
 * Erzeugt einen frischen Aktions-Kontext für eine bestimmte Sektor-Aktion (0..5).
 * @param {number} sectorIndex
 * @param {boolean} [isAdminSideAction]
 */
function createActionCtx(sectorIndex, isAdminSideAction = false) {
  return {
    sectorIndex, // 0=A, 1=B, 2=C, 3=D, 4=E, 5=F
    isAdminSideAction,
    adminStep: sectorIndex === 5 ? "choose_side" : null, // "choose_side" | "ready_mancala" | null
    // A: Bewegung
    stepsTaken: 0,
    movedShipIds: [],
    // B: Schiffbau
    shipbuildingDiscountUsed: false,
    // C: Aufträge
    ordersDiscountUsed: false,
    ordersTakenCount: 0,
    // D: Bauen
    buildingDiscountUsed: false,
    // E: Handel
    tradePortUses: {}, // slotId -> count
  };
}

/**
 * Wendet eine Spieler-Aktion auf den Zustand an. Mutiert `state` in-place (oder liefert Fehler).
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 * @param {any} action
 * @returns {{ ok: boolean, error?: string }}
 */
export function applyAction(state, catalog, playerIdx, action) {
  if (state.phase === "game_over") {
    return { ok: false, error: "Die Partie ist bereits beendet." };
  }
  if (playerIdx !== state.currentPlayer) {
    return { ok: false, error: "Du bist derzeit nicht am Zug." };
  }
  const p = state.players[playerIdx];

  // ── SETUP: Start-Handelshafen wählen ─────────────────────────────────────
  if (state.phase === "setup_start_port") {
    if (action.type !== "pick_start_port") {
      return { ok: false, error: "Bitte zuerst einen freien Start-Handelshafen wählen." };
    }
    const sp = state.board.startPorts[action.slotId];
    if (!sp || sp.discs.length > 0) {
      return { ok: false, error: "Dieser Start-Handelshafen ist nicht frei." };
    }
    sp.discs.push(playerIdx);
    sp.buildingsLeft = Math.max(0, sp.buildingsLeft - 1);
    p.constructionBuilt = 1;
    p.builtPlots.push("start");
    pushLog(state, `${p.name} wählt Start-Handelshafen „${sp.tile.name}“ und baut das Startgebäude.`);

    state.setupQueue.shift();
    if (state.setupQueue.length > 0) {
      state.currentPlayer = state.setupQueue[0];
    } else {
      state.phase = "select_sector";
      state.currentPlayer = state.startPlayer;
      pushLog(state, `Vorbereitung abgeschlossen! ${state.players[state.currentPlayer].name} beginnt Zug 1.`);
    }
    return { ok: true };
  }

  // ── PHASE 1+2+3a: Sektor wählen → Produktion → Mancala ───────────────────
  if (state.phase === "select_sector") {
    if (action.type !== "select_sector") {
      return { ok: false, error: "Wähle zuerst einen Abschnitt mit mindestens einem Schiff." };
    }
    const secIdx = Number(action.sectorIndex);
    if (!Number.isInteger(secIdx) || secIdx < 0 || secIdx > 5) {
      return { ok: false, error: "Ungültiger Abschnitt." };
    }
    const sec = p.sectors[secIdx];
    const shipCount = sec.corbita + sec.ponto;
    if (shipCount <= 0) {
      return { ok: false, error: "In diesem Abschnitt liegt kein Schiff." };
    }

    // 2. Produktionsphase
    const sectorDef = catalog.board.sectors[secIdx];
    let produced = 0;
    if (sectorDef.resource) {
      produced = sec.corbita + sec.ponto * 2;
      if (
        produced >= 1 &&
        ((hasPlot(p, "prod_permit_wood") && (sectorDef.resource === "permit" || sectorDef.resource === "wood")) ||
          (hasPlot(p, "prod_wheat_stone") && (sectorDef.resource === "wheat" || sectorDef.resource === "stone")))
      ) {
        produced += 1;
      }
      p.resources[sectorDef.resource] += produced;
    }

    // 3. Mancala-Verteilung vorbereiten
    const corbitaCount = sec.corbita;
    const pontoCount = sec.ponto;
    sec.corbita = 0;
    sec.ponto = 0;

    const landed = (secIdx + corbitaCount + pontoCount) % 6;
    const landedDef = catalog.board.sectors[landed];
    const prodText = sectorDef.resource ? `+${produced} ${sectorDef.resourceName}` : "keine Produktion";

    // Wenn sowohl Corbitae als auch Pontos im Abschnitt liegen → Spieler wählt Ponto-Plätze selbst!
    if (corbitaCount > 0 && pontoCount > 0) {
      pushLog(
        state,
        `${p.name} aktiviert ${sectorDef.name} (${prodText}) und verteilt ${pontoCount} Ponto(s) & ${corbitaCount} Corbita(e) → ${landedDef.letter}. ${landedDef.name}.`
      );
      state.phase = "place_pontos";
      state.pendingMancala = {
        startSector: secIdx,
        corbitaCount,
        pontoCount,
        totalSteps: corbitaCount + pontoCount,
        landedSector: landed,
      };
      return { ok: true };
    }

    // Rein Corbitae oder rein Pontos → direkt verteilen
    const pontoIndices = pontoCount > 0 ? Array.from({ length: pontoCount }, (_, i) => i) : [];
    applyMancalaPlacement(p, secIdx, corbitaCount, pontoCount, pontoIndices);
    pushLog(
      state,
      `${p.name} aktiviert ${sectorDef.name} (${prodText}) → landet auf ${landedDef.letter}. ${landedDef.name}.`
    );

    state.phase = "action_phase";
    state.actionCtx = createActionCtx(landed, false);
    return { ok: true };
  }

  // ── PHASE 3a-extra: Spieler wählt exakte Ziel-Positionen für Pontos ──────
  if (state.phase === "place_pontos") {
    if (action.type !== "place_mancala_pontos") {
      return { ok: false, error: "Bitte wähle zuerst die Position(en) für deine Ponto-Schiffe." };
    }
    const pm = state.pendingMancala;
    if (!pm) return { ok: false, error: "Keine offene Ponto-Verteilung." };
    const indices = Array.isArray(action.pontoStepIndices) ? action.pontoStepIndices.map(Number) : [];
    const unique = new Set(indices);
    if (unique.size !== pm.pontoCount) {
      return { ok: false, error: `Bitte genau ${pm.pontoCount} Ziel-Position(en) für Ponto wählen.` };
    }
    for (const idx of unique) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= pm.totalSteps) {
        return { ok: false, error: "Ungültige Schritt-Position für Ponto." };
      }
    }
    applyMancalaPlacement(p, pm.startSector, pm.corbitaCount, pm.pontoCount, Array.from(unique));
    const landed = pm.landedSector;
    state.pendingMancala = null;
    state.phase = "action_phase";
    state.actionCtx = createActionCtx(landed, false);
    return { ok: true };
  }

  // ── PHASE 3b: Aktionsphase ───────────────────────────────────────────────
  if (state.phase === "action_phase") {
    const ctx = state.actionCtx;

    // Freie Aktion: 3 Gold (bzw. 2 Gold mit Wechselstube) → 1 beliebige Ressource außer Gold
    if (action.type === "free_exchange") {
      const targetRes = action.resource;
      if (!["permit", "wood", "wheat", "stone"].includes(targetRes)) {
        return { ok: false, error: "Ungültige Ziel-Ressource." };
      }
      const cost = hasPlot(p, "gold_exchange") ? 2 : 3;
      if (p.resources.gold < cost) {
        return { ok: false, error: `Nicht genug Gold (benötigt ${cost}).` };
      }
      p.resources.gold -= cost;
      p.resources[targetRes] += 1;
      pushLog(state, `${p.name} tauscht (Freie Aktion) ${cost} Gold → 1 ${resLabel(targetRes)}.`);
      return { ok: true };
    }

    // Aktion F: Verwaltung (Nebenaktion wählen oder Mancala-Kette starten)
    if (ctx.sectorIndex === 5) {
      if (action.type === "admin_choose_side") {
        if (ctx.adminStep !== "choose_side") {
          return { ok: false, error: "Nebenaktion bereits gewählt." };
        }
        const sideSector = Number(action.sideSector);
        if (![0, 1, 2, 3].includes(sideSector)) {
          return { ok: false, error: "Verwaltung erlaubt nur A (Bewegung), B (Schiffbau), C (Aufträge) oder D (Bauen)." };
        }
        const sideDef = catalog.board.sectors[sideSector];
        pushLog(state, `${p.name} wählt Verwaltungs-Nebenaktion: ${sideDef.letter}. ${sideDef.name}.`);
        state.actionCtx = createActionCtx(sideSector, true);
        return { ok: true };
      }
      if (action.type === "admin_skip_side") {
        if (ctx.adminStep !== "choose_side") {
          return { ok: false, error: "Nebenaktion bereits abgeschlossen." };
        }
        ctx.adminStep = "ready_mancala";
        return { ok: true };
      }
      if (action.type === "admin_run_mancala") {
        if (ctx.adminStep !== "ready_mancala" && ctx.adminStep !== "choose_side") {
          return { ok: false, error: "Verwaltungs-Hauptaktion nicht verfügbar." };
        }
        const adminSec = p.sectors[5];
        const corbitaCount = adminSec.corbita;
        const pontoCount = adminSec.ponto;
        if (corbitaCount + pontoCount <= 0) {
          return finishTurnOrAdmin(state, catalog);
        }
        adminSec.corbita = 0;
        adminSec.ponto = 0;
        const landed = (5 + corbitaCount + pontoCount) % 6;
        const landedDef = catalog.board.sectors[landed];
        if (corbitaCount > 0 && pontoCount > 0) {
          pushLog(state, `${p.name} startet Verwaltungs-Mancala (${pontoCount} Ponto, ${corbitaCount} Corbita) → ${landedDef.letter}. ${landedDef.name}.`);
          state.phase = "place_pontos";
          state.actionCtx = null;
          state.pendingMancala = {
            startSector: 5,
            corbitaCount,
            pontoCount,
            totalSteps: corbitaCount + pontoCount,
            landedSector: landed,
          };
          return { ok: true };
        }
        const pontoIndices = pontoCount > 0 ? Array.from({ length: pontoCount }, (_, i) => i) : [];
        applyMancalaPlacement(p, 5, corbitaCount, pontoCount, pontoIndices);
        pushLog(state, `${p.name} führt Verwaltungs-Mancala aus → landet auf ${landedDef.letter}. ${landedDef.name}.`);
        state.actionCtx = createActionCtx(landed, false);
        return { ok: true };
      }
    }

    // Aktion A: Bewegung (unterstützt Einzel-Schritt `toNodeId` ODER Direkt-Pfad `path: [...]`)
    if (ctx.sectorIndex === 0 && action.type === "move_ship") {
      const ship = p.mapShips.find((s) => s.id === action.shipId);
      if (!ship) return { ok: false, error: "Schiff nicht gefunden." };

      const stepsPath = Array.isArray(action.path) && action.path.length > 0
        ? action.path
        : action.toNodeId
          ? [action.toNodeId]
          : [];
      if (stepsPath.length === 0) return { ok: false, error: "Kein Ziel gewählt." };
      if (ctx.stepsTaken + stepsPath.length > 6) {
        return { ok: false, error: "Maximal 6 Schritte pro Bewegungsaktion erlaubt." };
      }

      const prevTotalCost = catalog.board.movementCosts[ctx.stepsTaken];
      const newTotalCost = catalog.board.movementCosts[ctx.stepsTaken + stepsPath.length];
      const totalDeltaPermit = newTotalCost - prevTotalCost;
      if (p.resources.permit < totalDeltaPermit) {
        return { ok: false, error: `Benötigt ${totalDeltaPermit} Genehmigung(en).` };
      }

      // Pfad vorab validieren
      const origNodeId = ship.nodeId;
      for (const nextId of stepsPath) {
        const validNext = getValidNextNodes(state, catalog, playerIdx, ship.id);
        if (!validNext.includes(nextId)) {
          ship.nodeId = origNodeId;
          return { ok: false, error: "Ungültiger Weg für dieses Schiff (Routenbeschränkung beachten)." };
        }
        ship.nodeId = nextId;
      }
      ship.nodeId = origNodeId;

      // Pfad Schritt für Schritt abwickeln (inkl. aller Entdeckungs-/Tiermarker unterwegs!)
      p.resources.permit -= totalDeltaPermit;
      if (!ctx.movedShipIds.includes(ship.id)) ctx.movedShipIds.push(ship.id);
      const discMsgs = [];
      let destMsg = "";

      for (const nextId of stepsPath) {
        const fromNodeId = ship.nodeId;
        ctx.stepsTaken += 1;
        ship.nodeId = nextId;
        if (!ship.visited.includes(nextId)) ship.visited.push(nextId);

        // Entdeckungs-/Tiermarker auf dieser überschrittenen Kante einsammeln (bei 2 Markern: Wahl des Spielers!)
        const edgeDiscs = Object.values(state.board.discoveries).filter(
          (d) => d.from === fromNodeId && d.to === nextId && d.claimedBy === null
        );
        let discEntry = null;
        if (edgeDiscs.length === 1) {
          discEntry = edgeDiscs[0];
        } else if (edgeDiscs.length >= 2) {
          const edgeKey = `${fromNodeId}->${nextId}`;
          const chosenId = action.discoveryChoices && action.discoveryChoices[edgeKey];
          discEntry = (chosenId && edgeDiscs.find((d) => d.id === chosenId)) || null;
          if (!discEntry) {
            // Intelligenter Fallback (z. B. für Bots): Doppel-Tier > Engpass-Tier > Belohnung
            let curWild = 0;
            let curExotic = 0;
            for (const d of p.discoveries) {
              curWild += d.wild || 0;
              curExotic += d.exotic || 0;
            }
            const scoreDisc = (d) => {
              const t = d.tile;
              const w = t.wild || 0;
              const ex = t.exotic || 0;
              const needW = curWild <= curExotic ? 1.5 : 1.0;
              const needEx = curExotic <= curWild ? 1.5 : 1.0;
              return w * needW + ex * needEx + (t.reward || 0) * 2.5 + (t.gold || 0) * 0.1;
            };
            edgeDiscs.sort((a, b) => scoreDisc(b) - scoreDisc(a));
            discEntry = edgeDiscs[0];
          }
        }
        if (discEntry) {
          discEntry.claimedBy = playerIdx;
          p.discoveries.push(discEntry.tile);
          if (discEntry.tile.gold > 0) p.resources.gold += discEntry.tile.gold;
          if (discEntry.tile.reward > 0) addReward(state, playerIdx, discEntry.tile.reward);
          discMsgs.push(discEntry.tile.label);
        }

        // Zielfeld erreicht?
        const stepNode = catalog.nodesById[nextId];
        if (stepNode && stepNode.kind === "destination") {
          const destState = state.board.destinations[stepNode.destSlot];
          if (!destState.arrivals.includes(playerIdx)) {
            const isFirst = destState.arrivals.length === 0;
            destState.arrivals.push(playerIdx);
            if (destState.tile.kind === "instant_reward") {
              const rew = isFirst ? destState.tile.first : destState.tile.other;
              addReward(state, playerIdx, rew);
              destMsg = ` · Ziel erreicht (${isFirst ? "1." : "weitere"}): +${rew} Belohnung!`;
            } else {
              destMsg = ` · Ziel ${stepNode.name} erreicht (${isFirst ? "1. Platz" : "2.+ Platz"})!`;
            }
          }
        }
      }

      const finalNode = catalog.nodesById[stepsPath[stepsPath.length - 1]];
      const discText = discMsgs.length ? ` · Entdeckung: ${discMsgs.join(", ")}` : "";
      pushLog(
        state,
        `${p.name} segelt nach ${finalNode.name} (${stepsPath.length} Schritt${stepsPath.length === 1 ? "" : "e"}, -${totalDeltaPermit} Gen.)${discText}${destMsg}.`
      );
      checkEndTriggers(state, catalog);
      return { ok: true };
    }

    // Aktion B: Schiffbau
    if (ctx.sectorIndex === 1 && action.type === "build_ship") {
      if (p.shipbuildingBuilt >= catalog.board.shipbuildingTrack.length) {
        return { ok: false, error: "Alle Schiffe auf der Schiffbauleiste wurden bereits gebaut." };
      }
      const slot = catalog.board.shipbuildingTrack[p.shipbuildingBuilt];
      const sectorIdx = Number(action.targetSector);
      if (!Number.isInteger(sectorIdx) || sectorIdx < 0 || sectorIdx > 5) {
        return { ok: false, error: "Ungültiger Ziel-Abschnitt auf dem Ostia-Hafenplan." };
      }

      // Ponto-Prüfungen
      if (slot.shipType === "ponto") {
        if (hasCoastalCorbita(state, catalog, playerIdx)) {
          return { ok: false, error: "Ponto kann nur gebaut werden, wenn keine eigene Corbita im Küstenbereich liegt." };
        }
        if (p.sectors[sectorIdx].corbita <= 0) {
          return { ok: false, error: "Für ein Ponto muss im gewählten Abschnitt mindestens 1 Corbita liegen." };
        }
      }

      const discount = hasPlot(p, "disc_shipbuilding") && !ctx.shipbuildingDiscountUsed ? 1 : 0;
      const woodCost = Math.max(0, slot.cost - discount);
      if (p.resources.wood < woodCost) {
        return { ok: false, error: `Benötigt ${woodCost} Holz.` };
      }

      p.resources.wood -= woodCost;
      if (discount > 0) ctx.shipbuildingDiscountUsed = true;
      p.shipbuildingBuilt += 1;

      if (slot.shipType === "corbita") {
        p.sectors[sectorIdx].corbita += 1;
      } else {
        p.sectors[sectorIdx].corbita -= 1;
        p.sectors[sectorIdx].ponto += 1;
        p.mapShips.push({
          id: `ship_${playerIdx}_${p.nextShipSeq++}`,
          nodeId: "ostia",
          visited: ["ostia"],
        });
      }

      if (slot.reward > 0) addReward(state, playerIdx, slot.reward);
      const secName = catalog.board.sectors[sectorIdx].name;
      pushLog(
        state,
        `${p.name} baut ${slot.shipType === "ponto" ? "Ponto (+1 Corbita nach Ostia)" : "Corbita"} in ${secName} (-${woodCost} Holz${slot.reward ? `, +${slot.reward} Bel.` : ""}).`
      );
      checkEndTriggers(state, catalog);
      return { ok: true };
    }

    // Aktion C: Aufträge
    if (ctx.sectorIndex === 2 && action.type === "fulfill_order") {
      const idx = state.board.orderRow.findIndex((o) => o && o.id === action.orderId);
      if (idx === -1) return { ok: false, error: "Auftragskarte nicht in der Auslage." };
      const order = state.board.orderRow[idx];

      const discount = hasPlot(p, "disc_orders") && !ctx.ordersDiscountUsed ? 1 : 0;
      const wheatCost = Math.max(0, order.wheatCost - discount);
      const useBonus = Boolean(action.payBonus) && order.extraCost && order.bonusAmphora > 0;

      // Gesamtkosten prüfen
      const needed = { permit: 0, wood: 0, wheat: wheatCost, stone: 0, gold: 0 };
      if (useBonus && order.extraCost) {
        for (const [k, v] of Object.entries(order.extraCost)) {
          needed[k] = (needed[k] || 0) + Number(v);
        }
      }
      for (const k of RESOURCE_KEYS) {
        if (p.resources[k] < needed[k]) {
          return { ok: false, error: `Nicht genug ${resLabel(k)} (benötigt ${needed[k]}).` };
        }
      }

      // Bezahlen
      for (const k of RESOURCE_KEYS) p.resources[k] -= needed[k];
      if (discount > 0) ctx.ordersDiscountUsed = true;

      // Amphoren aus Vorrat
      const wantAmph = order.baseAmphora + (useBonus ? order.bonusAmphora : 0);
      const gainedAmph = Math.min(state.amphoraSupply, wantAmph);
      state.amphoraSupply -= gainedAmph;
      p.amphorae += gainedAmph;

      // Sofort-Belohnung der Karte
      if (order.reward) {
        for (const [k, v] of Object.entries(order.reward)) {
          if (k === "reward") addReward(state, playerIdx, Number(v));
          else if (RESOURCE_KEYS.includes(k)) p.resources[k] += Number(v);
        }
      }

      p.fulfilledOrders.push(order);
      state.board.orderRow[idx] = null; // Erst am Ende der Aktion auffüllen!
      ctx.ordersTakenCount += 1;

      pushLog(
        state,
        `${p.name} erfüllt Auftrag „${order.title}“ (+${gainedAmph} Amphore${gainedAmph === 1 ? "" : "n"}${useBonus ? ", mit Bonus" : ""}).`
      );
      checkEndTriggers(state, catalog);
      return { ok: true };
    }

    // Aktion D: Bauen
    if (ctx.sectorIndex === 3 && action.type === "build_port") {
      if (p.constructionBuilt >= catalog.board.constructionTrack.length) {
        return { ok: false, error: "Alle Bauscheiben wurden bereits platziert." };
      }
      const port = state.board.startPorts[action.slotId] || state.board.tradePorts[action.slotId];
      if (!port) return { ok: false, error: "Handelshafen nicht gefunden." };
      if (port.discs.includes(playerIdx)) {
        return { ok: false, error: "Du hast dort bereits eine Bauscheibe." };
      }
      if (!hasReachedOrPassed(state, catalog, playerIdx, port.nodeId)) {
        return { ok: false, error: "Deine Corbita hat diesen Hafen noch nicht erreicht oder passiert." };
      }
      const plotId = action.plotId;
      if (!catalog.plotsById[plotId] || p.builtPlots.includes(plotId)) {
        return { ok: false, error: "Wähle einen freien Bauplatz auf deinem Ostia-Hafenplan." };
      }

      const slot = catalog.board.constructionTrack[p.constructionBuilt];
      const discount = hasPlot(p, "disc_building") && !ctx.buildingDiscountUsed ? 1 : 0;
      const stoneCost = Math.max(0, slot.cost - discount);
      if (p.resources.stone < stoneCost) {
        return { ok: false, error: `Benötigt ${stoneCost} Stein.` };
      }

      p.resources.stone -= stoneCost;
      if (discount > 0) ctx.buildingDiscountUsed = true;
      p.constructionBuilt += 1;

      // Mitspieler mit Scheibe erhalten +1 Gold
      for (const otherIdx of port.discs) {
        state.players[otherIdx].resources.gold += 1;
      }
      port.discs.push(playerIdx);
      if (port.buildingsLeft > 0) port.buildingsLeft -= 1;

      // Sofort-Effekt des Handelshafens
      if (port.tile.kind === "instant" && port.tile.reward) {
        addReward(state, playerIdx, port.tile.reward);
      }
      // Bauleisten-Belohnung
      if (slot.reward > 0) addReward(state, playerIdx, slot.reward);

      // Gebäude auf Bauplatz setzen
      p.builtPlots.push(plotId);
      if (plotId === "reward_bonus") {
        addReward(state, playerIdx, 1);
      }

      pushLog(
        state,
        `${p.name} baut in „${port.tile.name}“ (-${stoneCost} Stein) & belegt „${catalog.plotsById[plotId].name}“.`
      );
      checkEndTriggers(state, catalog);
      return { ok: true };
    }

    // Aktion E: Handel (Hafen-Tausch)
    if (ctx.sectorIndex === 4 && action.type === "trade_port") {
      const port = state.board.startPorts[action.slotId] || state.board.tradePorts[action.slotId];
      if (!port || !port.discs.includes(playerIdx)) {
        return { ok: false, error: "Du besitzt keine Bauscheibe auf diesem Handelshafen." };
      }
      if (port.tile.kind !== "trade") {
        return { ok: false, error: "Dieser Hafen hat keine Handelsaktion." };
      }
      const used = ctx.tradePortUses[action.slotId] || 0;
      if (used >= port.tile.maxTimes) {
        return { ok: false, error: `Maximal ${port.tile.maxTimes}× pro Handelsaktion nutzbar.` };
      }
      if (p.resources.gold < port.tile.goldCost) {
        return { ok: false, error: `Benötigt ${port.tile.goldCost} Gold.` };
      }
      p.resources.gold -= port.tile.goldCost;
      ctx.tradePortUses[action.slotId] = used + 1;

      for (const [k, v] of Object.entries(port.tile.gain)) {
        if (k === "amphora") {
          const take = Math.min(state.amphoraSupply, Number(v));
          state.amphoraSupply -= take;
          p.amphorae += take;
        } else if (k === "reward") {
          addReward(state, playerIdx, Number(v));
        } else if (RESOURCE_KEYS.includes(k)) {
          p.resources[k] += Number(v);
        }
      }

      pushLog(state, `${p.name} handelt in „${port.tile.name}“ (-${port.tile.goldCost} Gold).`);
      checkEndTriggers(state, catalog);
      return { ok: true };
    }

    // Aktion E: Handel (Ehrenkarte für 4 Gold)
    if (ctx.sectorIndex === 4 && action.type === "claim_honor") {
      const hIdx = state.board.honorsAvailable.indexOf(action.honorId);
      if (hIdx === -1) return { ok: false, error: "Diese Ehrenkarte ist nicht mehr verfügbar." };
      if (p.resources.gold < 4) return { ok: false, error: "Benötigt 4 Gold für eine Ehrenkarte." };
      if (!meetsHonorCondition(state, catalog, playerIdx, action.honorId)) {
        return { ok: false, error: "Bedingung dieser Ehrenkarte ist noch nicht erfüllt." };
      }
      p.resources.gold -= 4;
      state.board.honorsAvailable.splice(hIdx, 1);
      p.honors.push(action.honorId);
      pushLog(state, `${p.name} erwirbt Ehrenkarte „${catalog.honorsById[action.honorId].name}“ (-4 Gold, 12 SP)!`);
      return { ok: true };
    }

    // Aktion beenden
    if (action.type === "end_action") {
      // 1. Falls Bewegung: Transit-Belohnungen für Schiffe auszahlen, die diese Aktion bewegt wurden & auf Transit stehen
      if (ctx.sectorIndex === 0 && ctx.movedShipIds.length > 0) {
        for (const sId of ctx.movedShipIds) {
          const ship = p.mapShips.find((s) => s.id === sId);
          if (!ship) continue;
          const node = catalog.nodesById[ship.nodeId];
          if (node && node.kind === "transit") {
            const tr = state.board.transits[node.transitSlot]?.tile;
            if (tr) {
              p.resources[tr.resource] += tr.amount;
              pushLog(state, `${p.name} erhält Transit-Bonus in ${node.name}: ${tr.label}.`);
            }
          }
        }
      }

      // 2. Falls Aufträge: Auftragsreihe wieder auf 4 auffüllen
      if (ctx.sectorIndex === 2) {
        for (let i = 0; i < state.board.orderRow.length; i++) {
          if (state.board.orderRow[i] === null && state.board.orderDeck.length > 0) {
            state.board.orderRow[i] = state.board.orderDeck.shift();
          }
        }
      }

      // 3. War das die Verwaltungs-Nebenaktion? Dann jetzt zurück zu Sektor 5 für Verwaltungs-Mancala!
      if (ctx.isAdminSideAction) {
        state.actionCtx = createActionCtx(5, false);
        state.actionCtx.adminStep = "ready_mancala";
        return { ok: true };
      }

      return finishTurnOrAdmin(state, catalog);
    }

    return { ok: false, error: `Unbekannte Aktion „${action.type}“ in Sektor ${ctx.sectorIndex}.` };
  }

  return { ok: false, error: "Ungültige Spielphase." };
}

/**
 * Beendet den Zug des aktuellen Spielers (inkl. Spielende-Prüfung).
 * @param {any} state
 * @param {any} catalog
 */
function finishTurnOrAdmin(state, catalog) {
  checkEndTriggers(state, catalog);

  const playerCount = state.players.length;
  const lastPlayerOfRound = (state.startPlayer + playerCount - 1) % playerCount;

  if (state.endTriggered && state.currentPlayer === lastPlayerOfRound) {
    state.phase = "game_over";
    state.actionCtx = null;
    state.finalScores = scoreAllPlayers(state, catalog);
    pushLog(state, `🏆 Partie beendet! Sieger: ${state.finalScores[0].name} mit ${state.finalScores[0].total} SP!`);
    return { ok: true };
  }

  state.currentPlayer = (state.currentPlayer + 1) % playerCount;
  if (state.currentPlayer === state.startPlayer) {
    state.turnNumber += 1;
  }
  state.phase = "select_sector";
  state.actionCtx = null;
  return { ok: true };
}

/** @param {string} key */
export function resLabel(key) {
  const map = {
    permit: "Genehmigung",
    wood: "Holz",
    wheat: "Weizen",
    stone: "Stein",
    gold: "Gold",
  };
  return map[key] || key;
}
