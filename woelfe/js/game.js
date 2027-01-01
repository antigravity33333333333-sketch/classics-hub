// @ts-check
/**
 * Haupt-UI-Controller für Die Wölfe (The Wolves) — Zero-Build Vanilla ES-Module.
 */

import { loadCatalog } from "../src/engine/catalog.js";
import {
  createInitialState,
  fastCloneState,
  getTileFace,
  getTileBack,
  getPlayerAttributes,
  canPayTerrain,
  getLegalDraftHexes,
  getPlayerWolves,
  getReachableDestinationsForWolf,
  getLegalBuildDenTargets,
  getLegalUpgradeLairTargets,
  getLegalHowlTargets,
  getLegalDominateTargets,
  applyAction,
} from "../src/engine/engine.js";
import { axialToPixel, hexCorners } from "../src/engine/hex.js";
import { tallyRegionControl, computePlayerScore } from "../src/engine/scoring.js";
import { chooseBotAction, resetBotTurnCache } from "../src/bots/bot.js";
import { svgTerrain, svgPiece, svgPrey, svgMoon, svgBonus, ICON_GLOSSARY } from "../src/ui/icons.js";
import { createSoundManager } from "../src/ui/SoundManager.js";
import { createMultiplayerManager } from "../src/network/PeerMultiplayer.js";

const HEX_SIZE = 56;
const TERRAIN_FILLS = {
  forest: "#295c25",
  grass: "#878226",
  desert: "#a85a27",
  rocky: "#5c536b",
  tundra: "#5a97b5",
  water: "#16577a",
  chasm: "#151a24",
};

const TERRAIN_STROKES = {
  forest: "#4c9644",
  grass: "#bfb947",
  desert: "#d98448",
  rocky: "#8c809e",
  tundra: "#98d4f0",
  water: "#38bdf8",
  chasm: "#475569",
};

let catalog = null;
let state = null;
let turnStartSnapshot = null;
let sound = createSoundManager();
let mp = null;
let botTimer = null;
let resultShownForGame = false;
let lastShownScoringId = null;

/**
 * UI-Interaktionszustand für direkte Klicks auf dem Hex-Plan
 */
const ui = {
  mode: null, // null | "move" | "build_den" | "upgrade_lair" | "howl" | "dominate"
  selectedWolf: null, // { hexId, type, pieceIdx }
  moveTerrain: null, // gesperrtes Zielgelände nach dem 1. bewegten Wolf
  queuedMoves: [], // [{ fromHexId, wolfType, toHexId }]
  pendingDenHexId: null, // Hex für Bau/Dominieren-Bau, wartet auf Attribut-Leisten-Klick
  pendingDominateHexId: null,
  selectedTileIndices: [], // manuell gewählte Geländeplättchen (0..5)
  selectedBonusTerrain: 0, // manuell gewählte Bonus-Geländemarker (Joker)
  pendingTileConfirm: null, // { action, terrain, cost, label } wenn Spieler Plättchen zum Umdrehen wählen muss
};

const el = (id) => document.getElementById(id);

function resetUiSelection() {
  ui.mode = null;
  ui.selectedWolf = null;
  ui.moveTerrain = null;
  ui.queuedMoves = [];
  ui.pendingDenHexId = null;
  ui.pendingDominateHexId = null;
  ui.selectedTileIndices = [];
  ui.selectedBonusTerrain = 0;
  ui.pendingTileConfirm = null;
}

/**
 * Prüft vor dem Ausführen einer geländekostenden Aktion, ob der Spieler die umzudrehenden Plättchen
 * selbst auswählen muss (bei mehreren passenden Plättchen oder verfügbarem Joker).
 */
function submitPaidAction(action, terrain, cost, label) {
  const player = state.players[state.currentPlayer];
  const matchingIndices = [];
  for (let i = 0; i < player.tiles.length; i++) {
    if (getTileFace(player.tiles[i]) === terrain) matchingIndices.push(i);
  }

  // Prüfen ob die aktuell manuell gewählten Plättchen + Joker exakt zur Aktion passen
  const validManualTiles = ui.selectedTileIndices.filter((idx) => matchingIndices.includes(idx));
  const manualBonus = Math.min(ui.selectedBonusTerrain, player.bonusTerrain);
  if (validManualTiles.length + manualBonus === cost && validManualTiles.length === ui.selectedTileIndices.length) {
    dispatchAction({ ...action, tileIndices: validManualTiles, bonusTerrainUsed: manualBonus });
    return;
  }

  // Wenn es keine echte Wahl gibt (genau `cost` passende Plättchen und 0 Joker): direkt ausführen
  if (matchingIndices.length === cost && player.bonusTerrain === 0) {
    dispatchAction({ ...action, tileIndices: matchingIndices, bonusTerrainUsed: 0 });
    return;
  }
  // Wenn nur Joker-Einsatz möglich ist (0 passende Plättchen, genau genug Joker): direkt ausführen
  if (matchingIndices.length === 0 && player.bonusTerrain >= cost) {
    dispatchAction({ ...action, tileIndices: [], bonusTerrainUsed: cost });
    return;
  }

  // Sonst: Spieler wählt explizit die umzudrehenden Plättchen (und ggf. Joker) im Seitenpanel!
  ui.selectedTileIndices = validManualTiles.slice(0, cost);
  ui.selectedBonusTerrain = Math.min(manualBonus, Math.max(0, cost - ui.selectedTileIndices.length));
  ui.pendingTileConfirm = { action, terrain, cost, label };
  renderAll();
}

// ---------- Eichental Hover Tooltip ----------
function initHoverTooltips() {
  const tip = el("ev-hover-tooltip");
  const titleEl = tip.querySelector(".ev-tip-title");
  const subEl = tip.querySelector(".ev-tip-sub");
  const bodyEl = tip.querySelector(".ev-tip-body");

  document.addEventListener("pointermove", (e) => {
    const rawTarget = e.target;
    if (!(rawTarget instanceof Element)) {
      tip.hidden = true;
      return;
    }
    // Native title einmalig konvertieren
    const titled = rawTarget.closest("[title]");
    if (titled && !titled.hasAttribute("data-tip-title")) {
      const t = titled.getAttribute("title");
      if (t) {
        titled.setAttribute("data-tip-title", t);
        titled.removeAttribute("title");
      }
    }
    const host = rawTarget.closest("[data-tip-title], [data-tip-body]");
    if (!host) {
      tip.hidden = true;
      return;
    }
    const tTitle = host.getAttribute("data-tip-title") || "";
    const tSub = host.getAttribute("data-tip-sub") || "";
    const tBody = host.getAttribute("data-tip-body") || "";
    if (!tTitle && !tBody) {
      tip.hidden = true;
      return;
    }
    titleEl.textContent = tTitle;
    titleEl.hidden = !tTitle;
    subEl.textContent = tSub;
    subEl.hidden = !tSub;
    bodyEl.textContent = tBody;
    bodyEl.hidden = !tBody;
    tip.hidden = false;

    const pad = 14;
    const w = tip.offsetWidth || 240;
    const h = tip.offsetHeight || 80;
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    if (x + w > window.innerWidth - 8) x = Math.max(8, e.clientX - w - pad);
    if (y + h > window.innerHeight - 8) y = Math.max(8, e.clientY - h - pad);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  });

  document.addEventListener("pointerleave", () => {
    tip.hidden = true;
  });
}

// ---------- Setup Screen ----------
function renderSetupSeats() {
  const count = Number(el("setup-player-count").value);
  const container = el("setup-seats");
  container.innerHTML = "";
  const factions = catalog.factions.factions;

  for (let i = 0; i < count; i++) {
    const f = factions[i];
    const row = document.createElement("div");
    row.className = "seat-row";
    row.innerHTML = `
      <span class="seat-swatch" style="background:${f.color}" data-tip-title="${f.name}" data-tip-body="Heimatgelände: ${catalog.factions.terrainNamesDe[f.habitat]}"></span>
      <input type="text" class="seat-name" value="${i === 0 ? "Du" : `Rudel ${i + 1}`}" maxlength="20" />
      <select class="seat-faction">
        ${factions.map((fac, idx) => `<option value="${fac.id}" ${idx === i ? "selected" : ""}>${fac.name}</option>`).join("")}
      </select>
      <select class="seat-type">
        <option value="human" ${i === 0 ? "selected" : ""}>Mensch</option>
        <option value="bot_v1">Bot: Leicht (V1)</option>
        <option value="bot_v2" ${i > 0 && i % 2 === 1 ? "selected" : ""}>Bot: Mittel (V2)</option>
        <option value="bot_v3" ${i > 0 && i % 2 === 0 ? "selected" : ""}>Bot: Schwer (V3)</option>
      </select>
    `;
    const swatch = row.querySelector(".seat-swatch");
    const facSel = row.querySelector(".seat-faction");
    facSel.addEventListener("change", () => {
      const chosen = catalog.factionsById[facSel.value];
      if (chosen) swatch.style.background = chosen.color;
    });
    container.appendChild(row);
  }
}

function startLocalGame() {
  const count = Number(el("setup-player-count").value);
  const seedRaw = el("setup-seed").value.trim();
  const rows = Array.from(el("setup-seats").querySelectorAll(".seat-row"));
  const seats = rows.map((row, idx) => ({
    name: row.querySelector(".seat-name").value.trim() || `Spieler ${idx + 1}`,
    factionId: row.querySelector(".seat-faction").value,
    type: row.querySelector(".seat-type").value,
  }));

  state = createInitialState(catalog, {
    playerCount: count,
    seats,
    seed: seedRaw || undefined,
  });
  resultShownForGame = false;
  lastShownScoringId = null;
  resetUiSelection();
  resetBotTurnCache();
  captureTurnSnapshotIfNeeded();
  showGameScreen();
  renderAll();
  scheduleBotIfNeeded();
}

function showGameScreen() {
  el("setup-screen").hidden = true;
  el("game-screen").hidden = false;
  el("hud-info").hidden = false;
  el("btn-toggle-log").hidden = false;
  el("btn-new-game").hidden = false;
}

function showSetupScreen() {
  clearTimeout(botTimer);
  el("game-screen").hidden = true;
  el("setup-screen").hidden = false;
  el("hud-info").hidden = true;
  el("btn-toggle-log").hidden = true;
  el("btn-new-game").hidden = true;
  el("btn-show-result").hidden = true;
  el("log-drawer").hidden = true;
  el("modal-result").hidden = true;
  state = null;
}

// ---------- Turn Control & Authority ----------
function getViewingPlayerIdx() {
  if (!state) return 0;
  if (mp && mp.getRole()) {
    const idx = mp.getLocalPlayerIdx();
    return idx >= 0 ? idx : 0;
  }
  const cur = state.players[state.currentPlayer];
  if (cur && cur.type === "human") return state.currentPlayer;
  const firstHuman = state.players.findIndex((p) => p.type === "human");
  return firstHuman >= 0 ? firstHuman : 0;
}

function isLocalHumanTurn() {
  if (!state || state.phase === "gameover") return false;
  const cur = state.players[state.currentPlayer];
  if (!cur || cur.type !== "human") return false;
  if (mp && mp.getRole()) {
    return mp.getLocalPlayerIdx() === state.currentPlayer;
  }
  return true;
}

function captureTurnSnapshotIfNeeded() {
  if (!state || state.phase !== "play") {
    turnStartSnapshot = null;
    return;
  }
  if (isLocalHumanTurn() && state.actionsTakenThisTurn === 0) {
    turnStartSnapshot = fastCloneState(state);
  }
}

function dispatchAction(action) {
  if (!state) return;
  if (mp && mp.getRole() === "client") {
    mp.submitRemoteAction(action);
    resetUiSelection();
    return;
  }
  try {
    const prevMoon = state.moonlightDate;
    const prevPrey = state.players[state.currentPlayer]?.huntedPrey.length ?? 0;
    const prevTurnPlayer = state.currentPlayer;

    state = applyAction(state, catalog, action);
    playSoundForAction(action, prevMoon, prevPrey, prevTurnPlayer);
    resetUiSelection();

    if (mp && mp.getRole() === "host") {
      mp.broadcastState(state);
    }

    if (state.currentPlayer !== prevTurnPlayer || state.phase !== "play") {
      resetBotTurnCache();
      captureTurnSnapshotIfNeeded();
    }

    renderAll();

    if (state.lastScoringEvent && state.lastScoringEvent.id !== lastShownScoringId) {
      lastShownScoringId = state.lastScoringEvent.id;
      openScoringModal(state.lastScoringEvent);
      return;
    }

    if (state.phase === "gameover" && !resultShownForGame) {
      resultShownForGame = true;
      openResultModal();
    } else {
      scheduleBotIfNeeded();
    }
  } catch (err) {
    console.warn("Aktion fehlgeschlagen:", err);
    el("turn-banner").textContent = `⚠️ ${err.message || err}`;
  }
}

function playSoundForAction(action, prevMoon, prevPrey, prevPlayer) {
  if (action.type === "move" || action.type === "draft_place") sound.playMove();
  else if (action.type === "build_den") sound.playDen();
  else if (action.type === "upgrade_lair") sound.playLair();
  else if (action.type === "howl") sound.playHowl();
  else if (action.type === "dominate") sound.playDominate();

  if (state.players[prevPlayer]?.huntedPrey.length > prevPrey) {
    setTimeout(() => sound.playHunt(), 120);
  }
  if (state.moonlightDate > prevMoon) {
    setTimeout(() => sound.playMoon(), 160);
  }
}

function scheduleBotIfNeeded() {
  clearTimeout(botTimer);
  if (!state || state.phase === "gameover") return;
  if (mp && mp.getRole() === "client") return;
  const cur = state.players[state.currentPlayer];
  if (!cur || cur.type === "human") return;

  botTimer = setTimeout(() => {
    if (!state || state.phase === "gameover") return;
    const action = chooseBotAction(state, catalog, cur.type);
    if (action) {
      dispatchAction(action);
    }
  }, state.phase === "draft" ? 260 : 340);
}

// ---------- Effective Preview State (for multi-wolf Move staging) ----------
function getPreviewState() {
  if (!state || ui.mode !== "move" || ui.queuedMoves.length === 0) return state;
  const preview = fastCloneState(state);
  const pIdx = preview.currentPlayer;
  for (const mv of ui.queuedMoves) {
    const fromHex = preview.hexes[mv.fromHexId];
    const toHex = preview.hexes[mv.toHexId];
    const idx = fromHex.pieces.findIndex((p) => p.owner === pIdx && p.type === mv.wolfType);
    if (idx !== -1) {
      const [piece] = fromHex.pieces.splice(idx, 1);
      toHex.pieces.push(piece);
    }
  }
  return preview;
}

function getActiveHighlightHexes() {
  const highlights = new Set();
  if (!state || !isLocalHumanTurn()) return highlights;
  const pIdx = state.currentPlayer;

  if (state.phase === "draft") {
    for (const id of getLegalDraftHexes(state, pIdx)) highlights.add(id);
    return highlights;
  }

  if (state.actionsLeft <= 0) return highlights;

  if (ui.mode === "move" && ui.selectedWolf) {
    const preview = getPreviewState();
    const player = preview.players[pIdx];
    const targets = getReachableDestinationsForWolf(
      preview,
      catalog,
      pIdx,
      ui.selectedWolf.hexId,
      ui.selectedWolf.type,
      ui.moveTerrain
    );
    for (const t of targets) {
      if (canPayTerrain(player, t.terrain, 1).ok) highlights.add(t.hexId);
    }
    return highlights;
  }

  if (ui.mode === "build_den") {
    for (const t of getLegalBuildDenTargets(state, catalog, pIdx)) highlights.add(t.hexId);
    return highlights;
  }
  if (ui.mode === "upgrade_lair") {
    for (const t of getLegalUpgradeLairTargets(state, catalog, pIdx)) highlights.add(t.hexId);
    return highlights;
  }
  if (ui.mode === "howl") {
    for (const t of getLegalHowlTargets(state, catalog, pIdx)) highlights.add(t.hexId);
    return highlights;
  }
  if (ui.mode === "dominate") {
    for (const t of getLegalDominateTargets(state, catalog, pIdx)) highlights.add(t.hexId);
    return highlights;
  }

  return highlights;
}

// ---------- Direct Hex Click Handler ----------
function onHexClick(hexId) {
  if (!state || !isLocalHumanTurn()) return;
  const pIdx = state.currentPlayer;
  const hex = state.hexes[hexId];
  if (!hex) return;

  // 1. Snake Draft: 1 Klick platziert Alpha + Rudelwolf
  if (state.phase === "draft") {
    if (getLegalDraftHexes(state, pIdx).includes(hexId)) {
      dispatchAction({ type: "draft_place", hexId });
    }
    return;
  }

  if (state.actionsLeft <= 0) return;

  // 2. Aktiver Modus: Bau errichten
  if (ui.mode === "build_den") {
    const legal = getLegalBuildDenTargets(state, catalog, pIdx);
    const match = legal.find((t) => t.hexId === hexId);
    if (!match) return;
    if (match.openTracks.length === 1) {
      submitPaidAction({ type: "build_den", hexId, track: match.openTracks[0] }, hex.terrain, 2, "Bau errichten");
    } else {
      ui.pendingDenHexId = hexId;
      renderAll();
    }
    return;
  }

  // 3. Aktiver Modus: Lager ausbauen
  if (ui.mode === "upgrade_lair") {
    const legal = getLegalUpgradeLairTargets(state, catalog, pIdx);
    if (legal.some((t) => t.hexId === hexId)) {
      submitPaidAction({ type: "upgrade_lair", hexId }, hex.terrain, 2, "Lager ausbauen");
    }
    return;
  }

  // 4. Aktiver Modus: Heulen
  if (ui.mode === "howl") {
    const legal = getLegalHowlTargets(state, catalog, pIdx);
    if (legal.some((t) => t.hexId === hexId)) {
      submitPaidAction({ type: "howl", hexId }, hex.terrain, 2, "Heulen");
    }
    return;
  }

  // 5. Aktiver Modus: Dominieren
  if (ui.mode === "dominate") {
    const legal = getLegalDominateTargets(state, catalog, pIdx);
    const match = legal.find((t) => t.hexId === hexId);
    if (!match) return;
    if (match.targetType === "pack") {
      submitPaidAction({ type: "dominate", hexId, targetType: "pack" }, hex.terrain, 3, "Dominieren");
    } else if (match.openTracks.length === 1) {
      submitPaidAction({ type: "dominate", hexId, targetType: "den", track: match.openTracks[0] }, hex.terrain, 3, "Dominieren");
    } else {
      ui.pendingDominateHexId = hexId;
      renderAll();
    }
    return;
  }

  // 6. Bewegen (entweder bereits im Move-Modus ODER direkter Klick auf eigenen Wolf!)
  const preview = getPreviewState();
  const attrs = getPlayerAttributes(state, catalog, pIdx);
  const previewHex = preview.hexes[hexId];

  if (ui.mode === "move" && ui.selectedWolf) {
    const targets = getReachableDestinationsForWolf(
      preview,
      catalog,
      pIdx,
      ui.selectedWolf.hexId,
      ui.selectedWolf.type,
      ui.moveTerrain
    );
    const dest = targets.find((t) => t.hexId === hexId && canPayTerrain(preview.players[pIdx], t.terrain, 1).ok);
    if (dest) {
      ui.moveTerrain = dest.terrain;
      ui.queuedMoves.push({
        fromHexId: ui.selectedWolf.hexId,
        wolfType: ui.selectedWolf.type,
        toHexId: dest.hexId,
      });
      ui.selectedWolf = null;
      // Wenn Rudelbreite erreicht oder keine weiteren beweglichen Wölfe -> direkt ausführen!
      const movedSources = new Set(ui.queuedMoves.map((m) => m.toHexId));
      const remainingWolves = getPlayerWolves(getPreviewState(), pIdx).filter((w) => !movedSources.has(w.hexId));
      if (ui.queuedMoves.length >= attrs.packSpread || remainingWolves.length === 0) {
        submitPaidAction(
          { type: "move", terrain: ui.moveTerrain, moves: ui.queuedMoves },
          ui.moveTerrain,
          1,
          "Bewegen"
        );
      } else {
        renderAll();
      }
      return;
    }
  }

  // Direkter Klick auf eigenen Wolf -> Wolf für Bewegung auswählen (bei Alpha + Rudelwolf auf demselben Feld umschaltbar!)
  const ownWolvesHere = previewHex.pieces.filter((p) => p.owner === pIdx && (p.type === "alpha" || p.type === "pack"));
  if (ownWolvesHere.length > 0 && (ui.mode === null || ui.mode === "move")) {
    // Bereits in diesem Zug hierher gezogene Wölfe ausfiltern
    const availableHere = [];
    const usedCounts = {};
    for (const m of ui.queuedMoves) {
      if (m.toHexId === hexId) usedCounts[m.wolfType] = (usedCounts[m.wolfType] || 0) + 1;
    }
    for (const w of ownWolvesHere) {
      if ((usedCounts[w.type] || 0) > 0) {
        usedCounts[w.type]--;
      } else {
        availableHere.push(w);
      }
    }
    if (availableHere.length > 0 && ui.queuedMoves.length < attrs.packSpread) {
      const distinctTypes = [...new Set(availableHere.map((w) => w.type))];
      let chosenType = distinctTypes[0];
      // Erneuter Klick auf dasselbe Feld wechselt zwischen Alpha und Rudelwolf
      if (ui.mode === "move" && ui.selectedWolf?.hexId === hexId && distinctTypes.length > 1) {
        chosenType = ui.selectedWolf.type === distinctTypes[0] ? distinctTypes[1] : distinctTypes[0];
      }
      ui.mode = "move";
      ui.selectedWolf = { hexId, type: chosenType, availableTypes: distinctTypes };
      renderAll();
      return;
    }
  }

  // Direkter Klick auf Einzelwolf im Idle-Modus -> Heulen!
  if (ui.mode === null && hex.loneWolf) {
    const howlLegal = getLegalHowlTargets(state, catalog, pIdx);
    if (howlLegal.some((t) => t.hexId === hexId)) {
      submitPaidAction({ type: "howl", hexId }, hex.terrain, 2, "Heulen");
      return;
    }
  }
}

// ---------- SVG Terrain Artwork Patterns (Original Placeholder Graphics) ----------
function buildTerrainDefs() {
  const types = ["forest", "grass", "desert", "rocky", "tundra", "water", "chasm"];
  const patterns = types
    .map(
      (t) => `
    <pattern id="tex-${t}" patternUnits="objectBoundingBox" patternContentUnits="objectBoundingBox" width="1" height="1">
      <image href="./assets/art/hex-${t}.jpg?v=2" x="-0.04" y="-0.04" width="1.08" height="1.08" preserveAspectRatio="xMidYMid slice"/>
    </pattern>`
    )
    .join("");
  return `<defs>
    <filter id="piece-shadow" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="2.2" stdDeviation="2" flood-color="#000" flood-opacity="0.82"/>
    </filter>
    <filter id="hex-drop" x="-15%" y="-15%" width="130%" height="130%">
      <feDropShadow dx="0" dy="2" stdDeviation="1.8" flood-color="#040911" flood-opacity="0.55"/>
    </filter>
    <linearGradient id="hex-bevel" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="rgba(255,255,255,0.16)"/>
      <stop offset="50%" stop-color="rgba(255,255,255,0)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.22)"/>
    </linearGradient>
    ${patterns}
  </defs>`;
}

/**
 * Zeichnet detaillierte, illustrierte Gelände-Motive innerhalb eines Hexfeldes (wie im Original).
 */
function renderHexTerrainDetail(terrain, x, y, seedHash) {
  const flip = seedHash % 2 === 0 ? 1 : -1;
  const ox = ((seedHash % 5) - 2) * 1.4;
  const oy = (((seedHash >> 2) % 5) - 2) * 1.2;

  switch (terrain) {
    case "forest":
      return `
        <g pointer-events="none" opacity="0.88">
          <ellipse cx="${(x + ox).toFixed(1)}" cy="${(y + 11).toFixed(1)}" rx="20" ry="7" fill="#133312" opacity="0.55"/>
          <path d="M${(x - 16).toFixed(1)},${(y + 6).toFixed(1)} l7,-16 l7,16 z" fill="#1c4a19" stroke="#0d260b" stroke-width="0.9"/>
          <path d="M${(x - 14).toFixed(1)},${(y - 2).toFixed(1)} l5,-11 l5,11 z" fill="#3b8532"/>
          <path d="M${(x + 2).toFixed(1)},${(y + 8).toFixed(1)} l8,-19 l8,19 z" fill="#1f541c" stroke="#0d260b" stroke-width="0.9"/>
          <path d="M${(x + 4.5).toFixed(1)},${(y - 1).toFixed(1)} l5.5,-12 l5.5,12 z" fill="#4ea840"/>
          <path d="M${(x - 6).toFixed(1)},${(y + 13).toFixed(1)} l6.5,-15 l6.5,15 z" fill="#2c6e26" stroke="#0e290c" stroke-width="0.9"/>
          <path d="M${(x - 4).toFixed(1)},${(y + 6).toFixed(1)} l4.5,-10 l4.5,10 z" fill="#63bd51" opacity="0.85"/>
        </g>`;
    case "grass":
      return `
        <g pointer-events="none" opacity="0.85">
          <path d="M${(x - 24).toFixed(1)},${(y + 10).toFixed(1)} Q${(x - 4).toFixed(1)},${(y - 4 + oy).toFixed(1)} ${(x + 24).toFixed(1)},${(y + 9).toFixed(1)} L${(x + 17).toFixed(1)},${(y + 22).toFixed(1)} L${(x - 17).toFixed(1)},${(y + 22).toFixed(1)} Z" fill="#7c7d1a" opacity="0.52"/>
          <path d="M${(x - 20).toFixed(1)},${(y + 16).toFixed(1)} Q${(x + 3).toFixed(1)},${(y + 4).toFixed(1)} ${(x + 21).toFixed(1)},${(y + 15).toFixed(1)}" fill="none" stroke="#e8e26d" stroke-width="1.4" opacity="0.7"/>
          <path d="M${(x - 12).toFixed(1)},${(y + 5).toFixed(1)} l-2,-8 M${(x - 10).toFixed(1)},${(y + 5).toFixed(1)} l1,-9 M${(x - 8).toFixed(1)},${(y + 5).toFixed(1)} l3,-7" stroke="#f0eb82" stroke-width="1.3" stroke-linecap="round"/>
          <path d="M${(x + 9).toFixed(1)},${(y - 2).toFixed(1)} l-1.5,-7 M${(x + 11).toFixed(1)},${(y - 2).toFixed(1)} l1,-8 M${(x + 13).toFixed(1)},${(y - 2).toFixed(1)} l2.5,-6" stroke="#f0eb82" stroke-width="1.3" stroke-linecap="round"/>
          <circle cx="${(x - 3).toFixed(1)}" cy="${(y - 11).toFixed(1)}" r="1.7" fill="#fef9c3" opacity="0.85"/>
          <circle cx="${(x + 14).toFixed(1)}" cy="${(y + 10).toFixed(1)}" r="1.5" fill="#fef08a" opacity="0.8"/>
        </g>`;
    case "desert":
      return `
        <g pointer-events="none" opacity="0.88">
          <path d="M${(x - 22).toFixed(1)},${(y + 9).toFixed(1)} L${(x - 13).toFixed(1)},${(y - 8).toFixed(1)} L${(x - 3).toFixed(1)},${(y - 8).toFixed(1)} L${(x + 3).toFixed(1)},${(y + 9).toFixed(1)} Z" fill="#9c4519" stroke="#5e2409" stroke-width="1"/>
          <path d="M${(x - 13).toFixed(1)},${(y - 8).toFixed(1)} L${(x - 3).toFixed(1)},${(y - 8).toFixed(1)} L${(x - 6).toFixed(1)},${(y - 2).toFixed(1)} L${(x - 16).toFixed(1)},${(y - 2).toFixed(1)} Z" fill="#f2b272" opacity="0.55"/>
          <path d="M${(x + 2).toFixed(1)},${(y + 11).toFixed(1)} L${(x + 9).toFixed(1)},${(y - 3).toFixed(1)} L${(x + 17).toFixed(1)},${(y - 3).toFixed(1)} L${(x + 23).toFixed(1)},${(y + 11).toFixed(1)} Z" fill="#8c3b13" stroke="#522007" stroke-width="0.9"/>
          <path d="M${(x - 20).toFixed(1)},${(y + 15).toFixed(1)} Q${(x).toFixed(1)},${(y + 8).toFixed(1)} ${(x + 20).toFixed(1)},${(y + 16).toFixed(1)}" fill="none" stroke="#f7ca8c" stroke-width="1.5" opacity="0.7"/>
          <path d="M${(x + 14 * flip).toFixed(1)},${(y - 12).toFixed(1)} v-6 m-2.5,3 h2.5 m0,-1 h2.5 v-2" stroke="#4f7a2d" stroke-width="1.4" stroke-linecap="round" fill="none" opacity="0.85"/>
        </g>`;
    case "rocky":
      return `
        <g pointer-events="none" opacity="0.9">
          <polygon points="${(x - 18).toFixed(1)},${(y + 11).toFixed(1)} ${(x - 7).toFixed(1)},${(y - 13).toFixed(1)} ${(x + 5).toFixed(1)},${(y + 11).toFixed(1)}" fill="#4b4259" stroke="#221d2b" stroke-width="1"/>
          <polygon points="${(x - 7).toFixed(1)},${(y - 13).toFixed(1)} ${(x - 2).toFixed(1)},${(y - 1).toFixed(1)} ${(x - 12).toFixed(1)},${(y + 2).toFixed(1)}" fill="#b6aac7" opacity="0.6"/>
          <polygon points="${(x - 1).toFixed(1)},${(y + 13).toFixed(1)} ${(x + 10).toFixed(1)},${(y - 9).toFixed(1)} ${(x + 21).toFixed(1)},${(y + 13).toFixed(1)}" fill="#5a4f6b" stroke="#221d2b" stroke-width="1"/>
          <polygon points="${(x + 10).toFixed(1)},${(y - 9).toFixed(1)} ${(x + 14).toFixed(1)},${(y + 2).toFixed(1)} ${(x + 5).toFixed(1)},${(y + 4).toFixed(1)}" fill="#c8bfd6" opacity="0.55"/>
          <ellipse cx="${(x - 10).toFixed(1)}" cy="${(y + 15).toFixed(1)}" rx="6" ry="3" fill="#3a3247" opacity="0.7"/>
          <ellipse cx="${(x + 8).toFixed(1)}" cy="${(y + 16).toFixed(1)}" rx="7" ry="3" fill="#322b3d" opacity="0.7"/>
        </g>`;
    case "tundra":
      return `
        <g pointer-events="none" opacity="0.88">
          <path d="M${(x - 22).toFixed(1)},${(y + 12).toFixed(1)} Q${(x - 6).toFixed(1)},${(y - 2).toFixed(1)} ${(x + 14).toFixed(1)},${(y + 10).toFixed(1)} T${(x + 24).toFixed(1)},${(y + 14).toFixed(1)}" fill="none" stroke="#ffffff" stroke-width="2" opacity="0.75"/>
          <polygon points="${(x - 15).toFixed(1)},${(y + 4).toFixed(1)} ${(x - 7).toFixed(1)},${(y - 12).toFixed(1)} ${(x + 2).toFixed(1)},${(y + 4).toFixed(1)}" fill="#c7ecfa" stroke="#5391b0" stroke-width="0.9"/>
          <polygon points="${(x - 7).toFixed(1)},${(y - 12).toFixed(1)} ${(x - 3).toFixed(1)},${(y - 2).toFixed(1)} ${(x - 11).toFixed(1)},${(y - 1).toFixed(1)}" fill="#ffffff" opacity="0.85"/>
          <polygon points="${(x + 4).toFixed(1)},${(y + 7).toFixed(1)} ${(x + 12).toFixed(1)},${(y - 7).toFixed(1)} ${(x + 19).toFixed(1)},${(y + 7).toFixed(1)}" fill="#b3e2f5" stroke="#5391b0" stroke-width="0.9"/>
          <path d="M${(x - 12).toFixed(1)},${(y + 15).toFixed(1)} l8,-2 l5,3" fill="none" stroke="#3c7a99" stroke-width="1" opacity="0.6"/>
        </g>`;
    case "water":
      return `
        <g pointer-events="none" opacity="0.75">
          <ellipse cx="${x.toFixed(1)}" cy="${(y + 2).toFixed(1)}" rx="24" ry="18" fill="none" stroke="#7dd3fc" stroke-width="1.2" stroke-dasharray="6,4" opacity="0.55"/>
          <path d="M${(x - 16).toFixed(1)},${(y + 14).toFixed(1)} Q${x.toFixed(1)},${(y + 18).toFixed(1)} ${(x + 16).toFixed(1)},${(y + 14).toFixed(1)}" fill="none" stroke="#bae6fd" stroke-width="1.3" opacity="0.7"/>
        </g>`;
    case "chasm":
      return `
        <g pointer-events="none">
          <polygon points="${(x - 22).toFixed(1)},${(y - 6).toFixed(1)} ${(x - 8).toFixed(1)},${(y - 20).toFixed(1)} ${(x + 14).toFixed(1)},${(y - 15).toFixed(1)} ${(x + 21).toFixed(1)},${(y + 4).toFixed(1)} ${(x + 7).toFixed(1)},${(y + 19).toFixed(1)} ${(x - 16).toFixed(1)},${(y + 14).toFixed(1)}" fill="#070a10" stroke="#475569" stroke-width="1.4"/>
          <path d="M${(x - 12).toFixed(1)},${(y - 8).toFixed(1)} L${(x - 2).toFixed(1)},${(y + 1).toFixed(1)} L${(x - 7).toFixed(1)},${(y + 12).toFixed(1)} M${(x + 10).toFixed(1)},${(y - 10).toFixed(1)} L${(x + 3).toFixed(1)},${(y + 2).toFixed(1)} L${(x + 9).toFixed(1)},${(y + 11).toFixed(1)}" stroke="#334155" stroke-width="1.3" fill="none"/>
        </g>`;
    default:
      return "";
  }
}

// ---------- SVG Hex Map Rendering ----------
function renderHexMap() {
  const svg = el("hex-map-svg");
  const preview = getPreviewState();
  const hexList = Object.values(preview.hexes);
  const highlights = getActiveHighlightHexes();

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const coords = new Map();
  for (const h of hexList) {
    const p = axialToPixel(h.q, h.r, HEX_SIZE);
    coords.set(h.id, p);
    if (p.x - HEX_SIZE < minX) minX = p.x - HEX_SIZE;
    if (p.x + HEX_SIZE > maxX) maxX = p.x + HEX_SIZE;
    if (p.y - HEX_SIZE < minY) minY = p.y - HEX_SIZE;
    if (p.y + HEX_SIZE > maxY) maxY = p.y + HEX_SIZE;
  }
  const pad = 8;
  const vbW = maxX - minX + pad * 2;
  const vbH = maxY - minY + pad * 2;
  svg.setAttribute("viewBox", `${minX - pad} ${minY - pad} ${vbW} ${vbH}`);

  // Region lookup
  const regionById = Object.fromEntries(preview.regions.map((r) => [r.id, r]));

  let html = buildTerrainDefs();

  // 1. Hex Polygons & Rich Illustrated Terrain Details
  for (const h of hexList) {
    const { x, y } = coords.get(h.id);
    const pts = hexCorners(x, y, HEX_SIZE - 1.0)
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const innerPts = hexCorners(x, y, HEX_SIZE - 3.6)
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const texFill = `url(#tex-${h.terrain})`;
    const stroke = "rgba(245, 250, 255, 0.55)";

    // Tooltip text
    const tName = catalog.factions.terrainNamesDe[h.terrain] || h.terrain;
    const reg = regionById[h.regionId];
    const tipTitle = reg ? `${tName} · ${reg.name}` : `${tName} · Startplan`;
    const tipSub = h.adjacentToWater && h.terrain !== "water" ? "🌊 Angrenzend an Wasserquelle (Lager möglich)" : "";
    const parts = [];
    if (h.terrain === "water" && reg) {
      const tokens = reg.tokenStack.map((t) => catalog.board.scoringTokens[t].label).join(" → ");
      parts.push(tokens ? `Wertung: ${tokens}` : "Bereits gewertet");
      const ctrl = tallyRegionControl(preview, reg.id);
      if (ctrl.length > 0) {
        parts.push(
          "Kontrolle: " +
            ctrl
              .map((c) => `${c.owner < 0 ? "3. KI-Rudel" : preview.players[c.owner].name}: ${c.control}${c.alphas ? ` (${c.alphas}α)` : ""}`)
              .join(", ")
        );
      }
    }
    if (h.loneWolf) parts.push("Einzelwolf (durch Heulen rekrutierbar)");
    if (h.prey && h.prey.count > 0) {
      parts.push(`Beute: ${catalog.preyById[h.prey.type]?.name} (${h.prey.count}×)`);
    }
    if (h.pieces.length > 0) {
      const pDesc = h.pieces.map((p) => {
        const who = p.owner < 0 ? "3. KI-Rudel" : preview.players[p.owner].name;
        const pLabel = p.type === "alpha" ? "Alpha" : p.type === "pack" ? "Rudelwolf" : p.type === "den" ? "Bau" : "Lager";
        return `${who} (${pLabel})`;
      });
      parts.push(`Figuren: ${pDesc.join(" + ")}`);
    }
    const tipBody = parts.join(" · ") || "Freies Geländefeld";

    html += `<g class="hex-cell" data-hex="${h.id}" data-tip-title="${escapeAttr(tipTitle)}" data-tip-sub="${escapeAttr(tipSub)}" data-tip-body="${escapeAttr(tipBody)}">`;
    // Original-Geländegrafik (Platzhalter) mit dezentem 3D-Glanzrand
    html += `<polygon class="hex-poly" points="${pts}" fill="${texFill}" stroke="${stroke}" stroke-width="1.2" filter="url(#hex-drop)"/>`;
    html += `<polygon points="${innerPts}" fill="url(#hex-bevel)" pointer-events="none"/>`;

    // Water Source: Region Scoring Token + Region Name
    if (h.terrain === "water" && reg) {
      if (reg.tokenStack.length > 0) {
        const top = reg.tokenStack[0];
        const tDef = catalog.board.scoringTokens[top];
        html += `<g transform="translate(${(x - 15).toFixed(1)}, ${(y - 19).toFixed(1)})">${svgMoon(top, 30)}</g>`;
        html += `<text x="${x.toFixed(1)}" y="${(y + 20).toFixed(1)}" text-anchor="middle" fill="#fef08a" font-size="10.5" font-weight="800" stroke="#081018" stroke-width="2.5" paint-order="stroke">${tDef.first}/${tDef.second}${reg.tokenStack.length > 1 ? " +" : ""}</text>`;
      } else {
        html += `<g transform="translate(${(x - 11).toFixed(1)}, ${(y - 14).toFixed(1)})" opacity="0.6">${svgTerrain("water", 22)}</g>`;
      }
      html += `<text x="${x.toFixed(1)}" y="${(y - 22).toFixed(1)}" text-anchor="middle" fill="#e2e8f0" font-size="8.2" font-weight="700" stroke="#081018" stroke-width="2.5" paint-order="stroke">${reg.name}</text>`;
    }

    // Lone Wolf Token (+50% größer)
    if (h.loneWolf) {
      html += `<g transform="translate(${(x - 21).toFixed(1)}, ${(y - 21).toFixed(1)})" filter="url(#piece-shadow)">${svgPiece("loneWolf", "#e2e8f0", 42)}</g>`;
    }

    // Prey Token Stack
    if (h.prey && h.prey.count > 0) {
      html += `<g transform="translate(${(x - 18).toFixed(1)}, ${(y - 18).toFixed(1)})" filter="url(#piece-shadow)">${svgPrey(h.prey.type, 36)}</g>`;
      if (h.prey.count > 1) {
        html += `<circle cx="${(x + 15).toFixed(1)}" cy="${(y + 14).toFixed(1)}" r="8.5" fill="#0f172a" stroke="#fde2e6" stroke-width="1.3"/>`;
        html += `<text x="${(x + 15).toFixed(1)}" y="${(y + 17.5).toFixed(1)}" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="800">${h.prey.count}</text>`;
      }
    }

    // Pieces Docking (Wölfe +50% größer; 1 Figur zentriert, 2 Figuren sauber nebeneinander)
    if (h.pieces.length === 1) {
      const p = h.pieces[0];
      const col = p.owner < 0 ? (catalog.factionsById[preview.neutralFactionId]?.color || "#94a3b8") : preview.players[p.owner].color;
      const sz = (p.type === "alpha" || p.type === "pack") ? 46 : 42;
      const half = sz / 2;
      html += `<g transform="translate(${(x - half).toFixed(1)}, ${(y - half).toFixed(1)})" filter="url(#piece-shadow)">${svgPiece(p.type, col, sz)}</g>`;
    } else if (h.pieces.length >= 2) {
      const dx = [-19, 19];
      h.pieces.slice(0, 2).forEach((p, idx) => {
        const col = p.owner < 0 ? (catalog.factionsById[preview.neutralFactionId]?.color || "#94a3b8") : preview.players[p.owner].color;
        const sz = (p.type === "alpha" || p.type === "pack") ? 40 : 36;
        const half = sz / 2;
        html += `<g transform="translate(${(x + dx[idx] - half).toFixed(1)}, ${(y - half).toFixed(1)})" filter="url(#piece-shadow)">${svgPiece(p.type, col, sz)}</g>`;
      });
    }

    // Highlight Overlays (subtle transparent green / selected gold)
    if (ui.selectedWolf?.hexId === h.id || ui.pendingDenHexId === h.id || ui.pendingDominateHexId === h.id) {
      html += `<polygon class="hex-selected-glow" points="${pts}"/>`;
    } else if (highlights.has(h.id)) {
      html += `<polygon class="hex-target-glow" points="${pts}"/>`;
    }

    html += `</g>`;
  }

  // 2. Crisp Beveled Region Borders between different Region Boards (exact flat-top dirToEdge!)
  const dirToEdge = [
    [0, 1], // [1,0]   bottom-right
    [5, 0], // [1,-1]  top-right
    [4, 5], // [0,-1]  top
    [3, 4], // [-1,0]  top-left
    [2, 3], // [-1,1]  bottom-left
    [1, 2], // [0,1]   bottom
  ];
  const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  let bordersBlack = "";
  for (const h of hexList) {
    const { x, y } = coords.get(h.id);
    const corners = hexCorners(x, y, HEX_SIZE);
    for (let d = 0; d < 6; d++) {
      const nId = `${h.q + dirs[d][0]},${h.r + dirs[d][1]}`;
      const nh = preview.hexes[nId];
      if (!nh || nh.regionId !== h.regionId) {
        const [c1, c2] = dirToEdge[d];
        const p1 = corners[c1];
        const p2 = corners[c2];
        bordersBlack += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="#000000" stroke-width="9.2" stroke-linecap="round" pointer-events="none"/>`;
      }
    }
  }
  html += `<g class="region-borders">${bordersBlack}</g>`;

  // 3. Queued Move Arrows
  if (ui.mode === "move" && ui.queuedMoves.length > 0) {
    for (const mv of ui.queuedMoves) {
      const a = coords.get(mv.fromHexId);
      const b = coords.get(mv.toHexId);
      if (a && b) {
        html += `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#facc15" stroke-width="3" stroke-dasharray="6,4" pointer-events="none"/>`;
      }
    }
  }

  svg.innerHTML = html;

  // Bind click events
  svg.querySelectorAll(".hex-cell").forEach((node) => {
    node.addEventListener("click", () => onHexClick(node.getAttribute("data-hex")));
  });

  // Legend
  el("map-legend").innerHTML = `
    <span>${svgPiece("alpha", "#e2e8f0", 16)} Alpha (1·Tiebreak)</span>
    <span>${svgPiece("pack", "#e2e8f0", 16)} Rudelwolf (1)</span>
    <span>${svgPiece("den", "#e2e8f0", 16)} Bau (1)</span>
    <span>${svgPiece("lair", "#e2e8f0", 16)} Lager (3)</span>
    <span>${svgPiece("loneWolf", "#e2e8f0", 16)} Einzelwolf</span>
    <span>${svgPrey("moose", 16)} Beute (3 Wölfe ringsum)</span>
  `;
}

// ---------- Action Panel & Inline Footer ----------
function renderActionPanel() {
  const cur = state.players[state.currentPlayer];
  const myTurn = isLocalHumanTurn();
  const btns = el("action-buttons");
  const sub = el("action-subpanel");
  const pill = el("actions-left-pill");

  if (state.phase === "draft") {
    pill.textContent = "Aufstellung";
    btns.innerHTML = `<div class="muted small" style="grid-column:1/-1;">Klicke direkt auf ein grün markiertes Startfeld auf dem Spielplan, um 1 Alpha + 1 Rudelwolf zu platzieren.</div>`;
    sub.hidden = true;
    el("btn-undo-turn").hidden = true;
    el("btn-bonus-action").hidden = true;
    el("btn-end-turn").hidden = true;
    return;
  }

  if (state.phase === "gameover") {
    pill.textContent = "Beendet";
    btns.innerHTML = `<div class="muted small" style="grid-column:1/-1;">Partie beendet! Nutze „🏆 Ergebnis“ für die Endwertung.</div>`;
    sub.hidden = true;
    el("btn-undo-turn").hidden = true;
    el("btn-bonus-action").hidden = true;
    el("btn-end-turn").hidden = true;
    return;
  }

  pill.textContent = `${state.actionsLeft} übrig`;

  const pIdx = state.currentPlayer;
  const canAct = myTurn && state.actionsLeft > 0;
  const denCount = canAct ? getLegalBuildDenTargets(state, catalog, pIdx).length : 0;
  const lairCount = canAct ? getLegalUpgradeLairTargets(state, catalog, pIdx).length : 0;
  const howlCount = canAct ? getLegalHowlTargets(state, catalog, pIdx).length : 0;
  const domCount = canAct ? getLegalDominateTargets(state, catalog, pIdx).length : 0;

  btns.innerHTML = `
    <button type="button" class="action-btn ${ui.mode === "move" ? "active" : ""}" data-act="move" ${!canAct ? "disabled" : ""} data-tip-title="Bewegen (Kosten: 1 Plättchen)" data-tip-body="Wähle 1 oder mehrere deiner Wölfe (bis Rudelbreite) und ziehe sie auf Felder desselben Geländes. Tipp: Klicke direkt einen Wolf auf der Karte an!">
      <span class="action-btn-title">🐾 Bewegen</span>
      <span class="action-btn-sub">1 Plättchen</span>
    </button>
    <button type="button" class="action-btn ${ui.mode === "build_den" ? "active" : ""}" data-act="build_den" ${!canAct || denCount === 0 ? "disabled" : ""} data-tip-title="Bau errichten (Kosten: 2 Plättchen)" data-tip-body="Baue auf oder neben einem eigenen Alpha-Wolf. Schaltet Attribut-Upgrades & Boni frei.">
      <span class="action-btn-title">🏠 Bau (${denCount})</span>
      <span class="action-btn-sub">2 Plättchen</span>
    </button>
    <button type="button" class="action-btn ${ui.mode === "upgrade_lair" ? "active" : ""}" data-act="upgrade_lair" ${!canAct || lairCount === 0 ? "disabled" : ""} data-tip-title="Lager ausbauen (Kosten: 2 Plättchen)" data-tip-body="Werte einen eigenen Bau neben einer Wasserquelle zum Lager auf (+1 Bonus-Gelände, 3 Kontrolle).">
      <span class="action-btn-title">🏔️ Lager (${lairCount})</span>
      <span class="action-btn-sub">2 Plättchen</span>
    </button>
    <button type="button" class="action-btn ${ui.mode === "howl" ? "active" : ""}" data-act="howl" ${!canAct || howlCount === 0 ? "disabled" : ""} data-tip-title="Heulen (Kosten: 2 Plättchen)" data-tip-body="Rekrutiere einen Einzelwolf in Heulreichweite eines Alphas.">
      <span class="action-btn-title">🌕 Heulen (${howlCount})</span>
      <span class="action-btn-sub">2 Plättchen</span>
    </button>
    <button type="button" class="action-btn ${ui.mode === "dominate" ? "active" : ""}" style="grid-column:1/-1;" data-act="dominate" ${!canAct || domCount === 0 ? "disabled" : ""} data-tip-title="Dominieren (Kosten: 3 Plättchen)" data-tip-body="Ersetze einen alleinstehenden gegnerischen Rudelwolf oder Bau in Heulreichweite durch dein eigenes Stück.">
      <span class="action-btn-title">⚔️ Dominieren (${domCount})</span>
      <span class="action-btn-sub">3 Plättchen · gegn. Rudelwolf oder Bau</span>
    </button>
  `;

  btns.querySelectorAll(".action-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const act = b.getAttribute("data-act");
      if (ui.mode === act) {
        resetUiSelection();
      } else {
        resetUiSelection();
        ui.mode = act;
      }
      renderAll();
    });
  });

  // Contextual subpanel (inline choices — no modal!)
  sub.hidden = true;
  if (myTurn && ui.pendingTileConfirm) {
    const pt = ui.pendingTileConfirm;
    const tName = catalog.factions.terrainNamesDe[pt.terrain] || pt.terrain;
    const totalPicked = ui.selectedTileIndices.length + ui.selectedBonusTerrain;
    const ready = totalPicked === pt.cost;
    sub.hidden = false;
    sub.innerHTML = `
      <div><strong>${pt.label} (${tName}):</strong> Klicke unten exakt <strong>${pt.cost}</strong> passende Plättchen${cur.bonusTerrain > 0 ? " (oder Joker)" : ""} zum Umdrehen an (${totalPicked}/${pt.cost}).</div>
      <div class="row-gap">
        <button id="btn-confirm-tiles" type="button" class="btn btn-primary btn-sm" ${ready ? "" : "disabled"}>✓ Umdrehen &amp; Ausführen</button>
        <button id="btn-cancel-mode" type="button" class="btn btn-ghost btn-sm">Abbrechen</button>
      </div>
    `;
    el("btn-confirm-tiles")?.addEventListener("click", () => {
      if (!ready) return;
      dispatchAction({
        ...pt.action,
        tileIndices: ui.selectedTileIndices.slice(),
        bonusTerrainUsed: ui.selectedBonusTerrain,
      });
    });
    el("btn-cancel-mode")?.addEventListener("click", () => {
      resetUiSelection();
      renderAll();
    });
  } else if (myTurn && ui.mode === "move") {
    const attrs = getPlayerAttributes(state, catalog, pIdx);
    const wolfLabel = ui.selectedWolf
      ? (ui.selectedWolf.type === "alpha" ? "Alpha-Wolf" : "Rudelwolf")
      : "";
    const hasBothTypes = ui.selectedWolf?.availableTypes && ui.selectedWolf.availableTypes.length > 1;
    sub.hidden = false;
    sub.innerHTML = `
      <div><strong>Bewegen (${ui.queuedMoves.length} / ${attrs.packSpread} Wölfe):</strong> ${
        ui.selectedWolf
          ? `Aktiv: <strong>${wolfLabel}</strong> — klicke ein grün markiertes Zielfeld${ui.moveTerrain ? ` (${catalog.factions.terrainNamesDe[ui.moveTerrain]})` : ""}.`
          : ui.queuedMoves.length > 0
            ? `Klicke einen weiteren Wolf für ${catalog.factions.terrainNamesDe[ui.moveTerrain]} oder bestätige.`
            : "Klicke einen deiner Wölfe auf dem Spielplan an."
      }</div>
      ${hasBothTypes ? `
        <div class="row-gap">
          <button type="button" class="btn btn-sm ${ui.selectedWolf.type === "alpha" ? "btn-primary" : "btn-ghost"}" data-pick-wolf="alpha">${svgPiece("alpha", cur.color, 16)} Alpha-Wolf</button>
          <button type="button" class="btn btn-sm ${ui.selectedWolf.type === "pack" ? "btn-primary" : "btn-ghost"}" data-pick-wolf="pack">${svgPiece("pack", cur.color, 16)} Rudelwolf</button>
        </div>
      ` : ""}
      <div class="row-gap">
        ${ui.queuedMoves.length > 0 ? `<button id="btn-confirm-move" type="button" class="btn btn-primary btn-sm">✓ Bewegung ausführen (${ui.queuedMoves.length})</button>` : ""}
        <button id="btn-cancel-mode" type="button" class="btn btn-ghost btn-sm">Abbrechen</button>
      </div>
    `;
    sub.querySelectorAll("[data-pick-wolf]").forEach((b) => {
      b.addEventListener("click", () => {
        if (!ui.selectedWolf) return;
        ui.selectedWolf.type = b.getAttribute("data-pick-wolf");
        renderAll();
      });
    });
    el("btn-confirm-move")?.addEventListener("click", () => {
      submitPaidAction(
        { type: "move", terrain: ui.moveTerrain, moves: ui.queuedMoves },
        ui.moveTerrain,
        1,
        "Bewegen"
      );
    });
    el("btn-cancel-mode")?.addEventListener("click", () => {
      resetUiSelection();
      renderAll();
    });
  } else if (myTurn && (ui.pendingDenHexId || ui.pendingDominateHexId)) {
    const isDom = Boolean(ui.pendingDominateHexId);
    const hexId = isDom ? ui.pendingDominateHexId : ui.pendingDenHexId;
    const targetHex = state.hexes[hexId];
    const open = [];
    if (cur.tracks.packSpread < 4) open.push(["packSpread", "Rudelbreite"]);
    if (cur.tracks.wolfSpeed < 4) open.push(["wolfSpeed", "Geschwindigkeit"]);
    if (cur.tracks.howlRange < 4) open.push(["howlRange", "Heulreichweite"]);
    sub.hidden = false;
    sub.innerHTML = `
      <div><strong>Attribut-Leiste wählen</strong> (Bau entfernen):</div>
      <div class="row-gap">
        ${open.map(([k, lbl]) => `<button type="button" class="btn btn-primary btn-sm" data-track="${k}">${lbl}</button>`).join("")}
        <button id="btn-cancel-mode" type="button" class="btn btn-ghost btn-sm">Abbrechen</button>
      </div>
    `;
    sub.querySelectorAll("[data-track]").forEach((b) => {
      b.addEventListener("click", () => {
        const track = b.getAttribute("data-track");
        ui.pendingDenHexId = null;
        ui.pendingDominateHexId = null;
        if (isDom) submitPaidAction({ type: "dominate", hexId, targetType: "den", track }, targetHex.terrain, 3, "Dominieren");
        else submitPaidAction({ type: "build_den", hexId, track }, targetHex.terrain, 2, "Bau errichten");
      });
    });
    el("btn-cancel-mode")?.addEventListener("click", () => {
      resetUiSelection();
      renderAll();
    });
  }

  // Inline Action Footer
  const canUndo = myTurn && turnStartSnapshot && state.actionsTakenThisTurn > 0 && (!mp || !mp.getRole());
  el("btn-undo-turn").hidden = !canUndo;

  const canBonus = myTurn && cur.bonusActions > 0;
  const bonusBtn = el("btn-bonus-action");
  bonusBtn.hidden = !canBonus;
  bonusBtn.innerHTML = `${svgBonus("action", 16)} Bonus-Aktion (${cur.bonusActions})`;

  const canEnd = myTurn && (state.actionsLeft === 0 || state.actionsTakenThisTurn > 0);
  el("btn-end-turn").hidden = !canEnd;
}

// ---------- Moonlight Board ----------
function renderMoonlight() {
  const cfg = state.moonlightConfig;
  el("moonlight-summary").textContent = `${state.moonlightDate} / ${cfg.full} (Vollmond)`;
  const grid = el("moonlight-grid");
  let html = "";
  for (let d = 1; d <= cfg.maxDate; d++) {
    const isC = d === cfg.crescent;
    const isQ = d === cfg.quarter;
    const isF = d === cfg.full;
    const filled = d <= state.moonlightDate;
    const triggerPhase = isC ? "crescent" : isQ ? "quarter" : isF ? "full" : null;
    const scored = triggerPhase ? state.scoredPhases[triggerPhase] : false;
    const item = state.moonlightItems[d - 1];
    const cls = ["moon-cell", filled ? "filled" : "", triggerPhase ? "trigger" : "", scored ? "scored" : ""].filter(Boolean).join(" ");
    const tip = triggerPhase
      ? `${catalog.board.scoringTokens[triggerPhase].label}-Wertung bei Datum ${d}`
      : `Datum ${d}`;
    html += `<div class="${cls}" data-tip-title="${tip}" data-tip-body="${item ? `Belegt durch: ${item.type}` : "Noch frei"}">`;
    if (triggerPhase) {
      html += svgMoon(triggerPhase, 18);
    } else if (item) {
      const col = item.owner >= 0 ? state.players[item.owner].color : "#cbd5e1";
      html += svgPiece(item.type, col, 16);
    } else {
      html += `<span>${d}</span>`;
    }
    html += `</div>`;
  }
  grid.innerHTML = html;
}

// ---------- Opponents List ----------
function renderOpponents() {
  const list = el("opponents-list");
  list.innerHTML = state.players
    .map((p, idx) => {
      const sc = computePlayerScore(state, catalog, idx);
      const isTurn = idx === state.currentPlayer && state.phase !== "gameover";
      const tilesHtml = p.tiles
        .map((t) => svgTerrain(getTileFace(t), 15))
        .join("");
      return `
        <div class="opp-card ${isTurn ? "active-turn" : ""}">
          <div class="opp-head">
            <span class="opp-name">
              <span class="seat-swatch" style="width:13px;height:13px;background:${p.color}"></span>
              ${escapeHtml(p.name)}
            </span>
            <span class="badge badge-accent">${svgBonus("vp", 13)} ${sc.total} SP</span>
          </div>
          <div class="opp-stats">
            <span>Wölfe: ${sc.wolvesOnBoard}</span>
            <span>Lager: ${p.lairsPlaced}/4</span>
            <span>Beute: ${p.huntedPrey.length}/5</span>
            <span>${svgBonus("action", 13)} ${p.bonusActions}</span>
            <span>${svgBonus("terrain", 13)} ${p.bonusTerrain}</span>
          </div>
          <div class="opp-tiles">${tilesHtml}</div>
        </div>
      `;
    })
    .join("");
}

// ---------- Player Board (Bottom) ----------
function renderPlayerBoard() {
  const vIdx = getViewingPlayerIdx();
  const p = state.players[vIdx];
  const sc = computePlayerScore(state, catalog, vIdx);
  const attrs = getPlayerAttributes(state, catalog, vIdx);
  const boardKey = state.playerCount === 2 ? "twoPlayer" : "standard";
  const pb = catalog.factions.playerBoards[boardKey];
  const fac = catalog.factionsById[p.factionId];

  const pt = ui.pendingTileConfirm;
  const tilesHtml = p.tiles
    .map((t, idx) => {
      const face = getTileFace(t);
      const back = getTileBack(t);
      const fName = catalog.factions.terrainNamesDe[face];
      const bName = catalog.factions.terrainNamesDe[back];
      const isSelected = ui.selectedTileIndices.includes(idx);
      const isEligible = pt ? face === pt.terrain : false;
      const isDimmed = pt ? face !== pt.terrain : false;
      const cls = [
        "terrain-tile-card",
        `tile-bg-${face}`,
        t.isFaction ? "is-faction" : "",
        isSelected ? "tile-selected" : "",
        isEligible && !isSelected ? "tile-eligible" : "",
        isDimmed ? "tile-dimmed" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `
        <div class="${cls}" data-tile-idx="${idx}"
             data-tip-title="Plättchen ${idx + 1}: ${fName}"
             data-tip-sub="${t.isFaction ? "Heimatplättchen (beidseitig " + fName + ")" : "Rückseite: " + bName}"
             data-tip-body="Klicken zum Auswählen/Abwählen. Wird beim Bezahlen einer Aktion auf ${fName} umgedreht und zeigt danach ${bName}.">
          ${isSelected ? `<span class="tile-check-badge">✓</span>` : ""}
          ${svgTerrain(face, 28)}
          <span class="tile-label">${fName}</span>
          <span class="tile-back-corner">${svgTerrain(back, 14)}</span>
        </div>
      `;
    })
    .join("");

  const renderAttrTrack = (title, trackDef, removedCount, currentVal) => {
    const slotsHtml = trackDef.slots
      .map((s, i) => {
        const revealed = i < removedCount;
        return `<span class="track-slot ${revealed ? "revealed" : "covered"}" data-tip-title="${title} · Stufe ${i + 1}" data-tip-body="Wert: ${s.value}${s.vp ? ` · ${s.vp} SP` : ""}${s.bonus ? ` · +1 Bonus-${s.bonus === "action" ? "Aktion" : "Gelände"}` : ""}">
          ${s.value}${s.vp ? `·${s.vp}★` : ""}${s.bonus ? svgBonus(s.bonus, 13) : ""}
        </span>`;
      })
      .join("");
    return `
      <div class="track-box">
        <div class="track-title"><span>${title}</span><span class="badge badge-accent">${currentVal}</span></div>
        <div class="track-slots">${slotsHtml}</div>
      </div>
    `;
  };

  const lairsHtml = pb.lairs
    .map((s, i) => {
      const revealed = i < p.lairsPlaced;
      return `<span class="track-slot ${revealed ? "revealed" : "covered"}">${s.vp}★${svgBonus("terrain", 12)}</span>`;
    })
    .join("");

  const preyHtml = pb.prey
    .map((s, i) => {
      const hunted = p.huntedPrey[i];
      return `<span class="track-slot ${hunted ? "revealed" : "covered"}">${hunted ? svgPrey(hunted, 16) : `${s.vp}★`}${s.bonus ? svgBonus("action", 11) : ""}</span>`;
    })
    .join("");

  const packHtml = pb.packWolves
    .map((s, i) => {
      const placed = i < p.packWolvesPlaced;
      return `<span class="track-slot ${placed ? "revealed" : "covered"}">${s.piece === "alpha" ? "α" : ""}${s.vp}★</span>`;
    })
    .join("");

  // 6 doppelseitige Geländeplättchen direkt unter den Aktionen in der rechten Seitenleiste rendern (klickbar!)
  const sidebarTiles = el("sidebar-tiles");
  if (sidebarTiles) {
    sidebarTiles.innerHTML = tilesHtml;
    sidebarTiles.querySelectorAll("[data-tile-idx]").forEach((node) => {
      node.addEventListener("click", () => {
        if (!isLocalHumanTurn() || state.phase !== "play") return;
        const idx = Number(node.getAttribute("data-tile-idx"));
        const face = getTileFace(p.tiles[idx]);
        if (ui.pendingTileConfirm && face !== ui.pendingTileConfirm.terrain) return;
        const pos = ui.selectedTileIndices.indexOf(idx);
        if (pos !== -1) {
          ui.selectedTileIndices.splice(pos, 1);
        } else {
          if (ui.pendingTileConfirm) {
            const maxTiles = ui.pendingTileConfirm.cost - ui.selectedBonusTerrain;
            if (ui.selectedTileIndices.length >= maxTiles) ui.selectedTileIndices.shift();
          }
          ui.selectedTileIndices.push(idx);
        }
        renderAll();
      });
    });
  }
  const bonusPill = el("tiles-bonus-pill");
  if (bonusPill) {
    const active = ui.selectedBonusTerrain > 0;
    bonusPill.innerHTML = `<button type="button" id="btn-toggle-joker" class="joker-btn ${active ? "active" : ""}" ${p.bonusTerrain <= 0 ? "disabled" : ""} data-tip-title="Bonus-Geländemarker (Joker)" data-tip-body="Klicken, um Joker-Einsatz für die nächste Aktion durchzuschalten (0 bis ${p.bonusTerrain}).">${svgBonus("terrain", 14)} Joker: ${ui.selectedBonusTerrain}/${p.bonusTerrain}</button>`;
    el("btn-toggle-joker")?.addEventListener("click", () => {
      if (!isLocalHumanTurn() || p.bonusTerrain <= 0) return;
      const maxJ = ui.pendingTileConfirm ? Math.min(p.bonusTerrain, ui.pendingTileConfirm.cost) : p.bonusTerrain;
      ui.selectedBonusTerrain = (ui.selectedBonusTerrain + 1) % (maxJ + 1);
      if (ui.pendingTileConfirm) {
        const maxT = Math.max(0, ui.pendingTileConfirm.cost - ui.selectedBonusTerrain);
        while (ui.selectedTileIndices.length > maxT) ui.selectedTileIndices.pop();
      }
      renderAll();
    });
  }

  // Original-Tableau-Platzhalter mit exakten Live-Figuren-Overlays (Baue, Lager, Beute, Rudelwölfe)
  const bgImg = state.playerCount === 2 ? "./assets/art/player-board-2p.jpg?v=de4k" : "./assets/art/player-board-standard.jpg?v=de4k";
  const overlays = [];

  // 1. Baue (Dens) auf den 3 Attribut-Leisten (noch nicht gebaute Plätze sind bedeckt!)
  const denCoords = {
    packSpread: [
      [14.5, 34.5], [20.5, 34.5], [11.5, 43.5], [17.5, 43.5],
    ],
    wolfSpeed: [
      [48.0, 40.5], [53.8, 40.5], [45.2, 49.0], [51.0, 49.0],
    ],
    howlRange: [
      [81.5, 34.5], [87.3, 34.5], [78.8, 43.5], [84.5, 43.5],
    ],
  };
  for (const [trackKey, coords] of Object.entries(denCoords)) {
    const removed = p.tracks[trackKey];
    const label = trackKey === "packSpread" ? "Rudelbreite" : trackKey === "wolfSpeed" ? "Geschwindigkeit" : "Heulreichweite";
    coords.forEach(([lx, ty], i) => {
      if (i >= removed) {
        const slot = pb[trackKey].slots[i];
        overlays.push(
          `<span class="pb-piece-marker" style="left:${lx}%;top:${ty}%;" data-tip-title="Bau auf ${label}" data-tip-body="Wird beim Bau errichten entfernt → schaltet Wert ${slot.value}${slot.vp ? ` (${slot.vp} SP)` : ""}${slot.bonus ? ` + Bonus-${slot.bonus === "action" ? "Aktion" : "Gelände"}` : ""} frei.">${svgPiece("den", p.color, 28)}</span>`
        );
      }
    });
  }

  // 2. Lager (Lairs) unten links (noch nicht gebaute Lager liegen auf dem Tableau)
  const lairXs = [8.8, 13.8, 19.0, 24.2];
  lairXs.forEach((lx, i) => {
    if (i >= p.lairsPlaced) {
      const slot = pb.lairs[i];
      overlays.push(
        `<span class="pb-piece-marker" style="left:${lx}%;top:79.5%;" data-tip-title="Lager ${i + 1}/4" data-tip-body="Wird beim Lager-Ausbau entfernt → sofort +1 Bonus-Gelände & ${slot.vp} SP am Spielende.">${svgPiece("lair", p.color, 30)}</span>`
      );
    }
  });

  // 3. Gejagte Beute unten Mitte (gejagte Tierarten werden auf die 5 Sechsecke gelegt!)
  const preyXs = [33.4, 41.7, 50.0, 58.3, 66.6];
  p.huntedPrey.forEach((preyId, i) => {
    if (i < preyXs.length) {
      const pName = catalog.preyById[preyId]?.name || preyId;
      overlays.push(
        `<span class="pb-piece-marker" style="left:${preyXs[i]}%;top:81.5%;" data-tip-title="Gejagte Beute: ${pName}" data-tip-body="Bereits gejagt (${pb.prey[i]?.vp ?? 0} SP).">${svgPrey(preyId, 34)}</span>`
      );
    }
  });

  // 4. Rudelwölfe & Alphas unten rechts (noch nicht rekrutierte Wölfe liegen auf dem Tableau)
  const wolfCoords = [
    [77.2, 69.5], [81.2, 69.5], [85.2, 69.5], [89.2, 69.5],
    [77.2, 88.0], [81.2, 88.0], [85.2, 88.0], [89.2, 88.0],
  ];
  wolfCoords.forEach(([lx, ty], i) => {
    if (i >= p.packWolvesPlaced) {
      const slot = pb.packWolves[i];
      overlays.push(
        `<span class="pb-piece-marker" style="left:${lx}%;top:${ty}%;" data-tip-title="${slot.piece === "alpha" ? "Alpha-Wolf" : "Rudelwolf"} (${i + 1}/8)" data-tip-body="Wird beim Heulen/Dominieren auf den Spielplan gesetzt (${slot.vp} SP).">${svgPiece(slot.piece, p.color, slot.piece === "alpha" ? 28 : 25)}</span>`
      );
    }
  });

  el("player-board").innerHTML = `
    <div class="pb-header">
      <div class="pb-identity">
        <span class="seat-swatch" style="background:${p.color}"></span>
        <strong>${escapeHtml(p.name)}</strong>
        <span class="muted small">(${fac.name})</span>
        <span class="badge badge-accent">${svgBonus("vp", 15)} ${sc.total} SP</span>
        <span class="badge" data-tip-title="Bonus-Aktionsmarker" data-tip-body="Ermöglicht eine zusätzliche Aktion in deinem Zug.">${svgBonus("action", 15)} ${p.bonusActions}</span>
        <span class="badge" data-tip-title="Bonus-Geländemarker (Joker)" data-tip-body="Zählt bei jeder Aktion als beliebiges Geländeplättchen.">${svgBonus("terrain", 15)} ${p.bonusTerrain}</span>
        <span class="badge">Regionen: ${p.regionVp} SP</span>
      </div>
      <div class="pb-attr-badges">
        <span class="badge">Rudelbreite: <strong>${attrs.packSpread}</strong></span>
        <span class="badge">Geschwindigkeit: <strong>${attrs.wolfSpeed}</strong></span>
        <span class="badge">Heulreichweite: <strong>${attrs.howlRange}</strong></span>
      </div>
    </div>
    <div class="pb-tableau-stage" style="background-image:url('${bgImg}');border-color:${p.color};">
      ${overlays.join("")}
    </div>
  `;
}

// ---------- HUD, Banner & Log ----------
function renderHudAndBanner() {
  const cfg = state.moonlightConfig;
  const nextPhase = !state.scoredPhases.crescent
    ? `Sichelmond (${cfg.crescent})`
    : !state.scoredPhases.quarter
      ? `Halbmond (${cfg.quarter})`
      : !state.scoredPhases.full
        ? `Vollmond (${cfg.full})`
        : "Beendet";

  el("hud-turn").textContent = state.phase === "draft" ? "Startaufstellung" : `Runde ${state.turn}`;
  el("hud-moon").textContent = `Mondlicht: ${state.moonlightDate} / ${cfg.full}`;
  el("hud-next-phase").textContent = `Nächste Wertung: ${nextPhase}`;

  const cur = state.players[state.currentPlayer];
  const banner = el("turn-banner");
  const showResBtn = el("btn-show-result");
  showResBtn.hidden = state.phase !== "gameover";

  if (state.phase === "gameover") {
    const win = state.finalStandings?.[0];
    const winPlayer = win ? state.players[win.playerIdx] : cur;
    banner.innerHTML = `
      <span>🏆 Spielende! <strong>${escapeHtml(winPlayer.name)}</strong> gewinnt mit ${win?.total ?? 0} SP!</span>
      <button id="banner-open-result" type="button" class="btn btn-primary btn-sm">🏆 Ergebnis anzeigen</button>
    `;
    el("banner-open-result")?.addEventListener("click", openResultModal);
  } else if (state.phase === "draft") {
    banner.textContent = isLocalHumanTurn()
      ? `🐺 Startaufstellung (${state.draftStep + 1}/${state.draftOrder.length}): ${cur.name}, wähle ein grün markiertes Feld für 1 Alpha + 1 Rudelwolf.`
      : `⏳ ${cur.name} platziert sein Rudel…`;
  } else {
    banner.textContent = isLocalHumanTurn()
      ? `🌙 Dein Zug (${cur.name}): noch ${state.actionsLeft} Aktion${state.actionsLeft === 1 ? "" : "en"} — klicke direkt auf einen Wolf oder wähle eine Aktion rechts.`
      : `⏳ ${cur.name} ist am Zug…`;
  }

  el("log-list").innerHTML = state.log
    .slice()
    .reverse()
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("");
}

function renderAll() {
  if (!state) return;
  renderHudAndBanner();
  renderHexMap();
  renderActionPanel();
  renderMoonlight();
  renderOpponents();
  renderPlayerBoard();
}

// ---------- Modals ----------
function renderIconGlossary() {
  el("icon-glossary-body").innerHTML = ICON_GLOSSARY.map(
    (g) => `
      <div class="glossary-group">
        <h4>${g.group}</h4>
        <div class="glossary-grid">
          ${g.items
            .map(
              (it) => `
            <div class="glossary-item">
              <div>${it.icon()}</div>
              <div><strong>${it.name}</strong><div class="muted">${it.desc}</div></div>
            </div>
          `
            )
            .join("")}
        </div>
      </div>
    `
  ).join("");
}

function openScoringModal(ev) {
  if (!ev) return;
  el("scoring-modal-title").innerHTML = `${svgMoon(ev.phase, 22)} ${ev.phaseLabel}-Wertung (Runde ${ev.turn})`;
  const tDef = catalog.board.scoringTokens[ev.phase];
  const playerLabel = (ownerIdx) => {
    if (ownerIdx < 0) return `<span class="seat-swatch" style="display:inline-block;width:10px;height:10px;vertical-align:middle;margin-right:4px;background:${catalog.factionsById[state.neutralFactionId]?.color || "#94a3b8"}"></span>3. KI-Rudel`;
    const pl = state.players[ownerIdx];
    return `<span class="seat-swatch" style="display:inline-block;width:10px;height:10px;vertical-align:middle;margin-right:4px;background:${pl.color}"></span>${escapeHtml(pl.name)}`;
  };

  const rows = ev.results
    .map((r) => {
      const ctrlText = (r.standings || [])
        .map((s) => `${playerLabel(s.owner)}: <strong>${s.control}</strong>${s.alphas ? ` (${s.alphas}α)` : ""}`)
        .join(" · ") || "<span class='muted'>Keine Figuren</span>";
      let awardHtml = "<span class='muted'>Keine Punkte</span>";
      if (r.winners && r.winners.length > 0) {
        if (r.tiedFirst) {
          awardHtml = `<strong>Gleichstand 1. Platz:</strong> ${r.winners.map(playerLabel).join(" &amp; ")} → je <strong>+${r.vpAwarded} SP</strong>`;
        } else {
          awardHtml = `🥇 ${playerLabel(r.winners[0])} <strong>+${r.vpAwarded} SP</strong>`;
          if (r.second !== null && r.second !== undefined) {
            awardHtml += `<br/>🥈 ${playerLabel(r.second)} <strong>+${r.secondVp} SP</strong>`;
          }
        }
      }
      return `
        <tr>
          <td><strong>${escapeHtml(r.regionName)}</strong><div class="muted small">${tDef.first} / ${tDef.second} SP</div></td>
          <td style="text-align:left;">${ctrlText}</td>
          <td style="text-align:left;">${awardHtml}</td>
        </tr>
      `;
    })
    .join("");

  el("scoring-modal-body").innerHTML = `
    <table class="result-table">
      <thead>
        <tr>
          <th>Region</th>
          <th style="text-align:left;">Kontrolle (Alphas)</th>
          <th style="text-align:left;">Vergebene Punkte</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
  el("modal-scoring").hidden = false;
}

function closeScoringModal() {
  el("modal-scoring").hidden = true;
  if (state?.phase === "gameover" && !resultShownForGame) {
    resultShownForGame = true;
    openResultModal();
  } else {
    scheduleBotIfNeeded();
  }
}

function openResultModal() {
  if (!state?.finalStandings) return;
  const rows = state.finalStandings
    .map((s, rank) => {
      const p = state.players[s.playerIdx];
      return `
        <tr class="${rank === 0 ? "winner-row" : ""}">
          <td>${rank === 0 ? "🏆 " : `${rank + 1}. `}<span class="seat-swatch" style="display:inline-block;width:11px;height:11px;vertical-align:middle;margin-right:5px;background:${p.color}"></span>${escapeHtml(p.name)}</td>
          <td><strong>${s.total}</strong></td>
          <td>${s.regionVp}</td>
          <td>${s.packSpreadVp + s.wolfSpeedVp + s.howlRangeVp}</td>
          <td>${s.lairsVp}</td>
          <td>${s.preyVp}</td>
          <td>${s.packWolvesVp}</td>
          <td>${s.regionTokensWon} / ${s.wolvesOnBoard}</td>
        </tr>
      `;
    })
    .join("");
  el("result-body").innerHTML = `
    <table class="result-table">
      <thead>
        <tr>
          <th>Rudel</th>
          <th>Gesamt</th>
          <th>Regionen</th>
          <th>Attribute</th>
          <th>Lager</th>
          <th>Beute</th>
          <th>Wölfe</th>
          <th>Tie (Marker/Wölfe)</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
  el("modal-result").hidden = false;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, "&#39;");
}

// ---------- Multiplayer Wiring ----------
function initMultiplayerUI() {
  mp = createMultiplayerManager({
    onLobbyUpdate(lobby) {
      el("mp-entry").hidden = true;
      el("mp-lobby").hidden = false;
      el("mp-room-code").textContent = lobby.roomCode;
      const isHost = mp.getRole() === "host";
      el("mp-host-controls").hidden = !isHost;
      el("mp-client-wait").hidden = isHost;
      el("mp-seat-list").innerHTML = lobby.seats
        .map(
          (s, idx) => `
          <li>
            <span>${idx + 1}. ${escapeHtml(s.name)} <span class="muted small">(${s.type})</span></span>
            ${isHost && idx > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-rm="${idx}">✕</button>` : ""}
          </li>
        `
        )
        .join("");
      el("mp-seat-list")
        .querySelectorAll("[data-rm]")
        .forEach((b) => b.addEventListener("click", () => mp.removeSeat(Number(b.getAttribute("data-rm")))));
    },
    onStateSync(remoteState) {
      state = remoteState;
      resetUiSelection();
      showGameScreen();
      renderAll();
      if (state.phase === "gameover" && !resultShownForGame) {
        resultShownForGame = true;
        openResultModal();
      }
    },
    onError(msg) {
      alert(msg);
    },
    onDisconnect(msg) {
      alert(msg);
      showSetupScreen();
    },
  });

  el("btn-mp-host").addEventListener("click", () => {
    mp.hostRoom(el("mp-name").value.trim() || "Host", (seatIdx, action) => {
      if (state && state.currentPlayer === seatIdx) dispatchAction(action);
    });
  });
  el("btn-mp-join").addEventListener("click", () => {
    mp.joinRoom(el("mp-room-input").value, el("mp-name").value.trim() || "Gast");
  });
  el("btn-mp-copy").addEventListener("click", () => {
    navigator.clipboard?.writeText(mp.getRoomCode()).catch(() => {});
  });
  el("btn-mp-leave").addEventListener("click", () => {
    mp.leave();
    el("mp-lobby").hidden = true;
    el("mp-entry").hidden = false;
  });
  el("btn-mp-add-v3").addEventListener("click", () => mp.addBot("bot_grandmaster"));
  el("btn-mp-add-v2").addEventListener("click", () => mp.addBot("bot_master"));
  el("btn-mp-add-v1").addEventListener("click", () => mp.addBot("bot_stier"));
  el("btn-mp-start").addEventListener("click", () => {
    const lobby = mp.getLobby();
    if (lobby.seats.length < 2) {
      alert("Mindestens 2 Spieler erforderlich.");
      return;
    }
    state = createInitialState(catalog, {
      playerCount: lobby.seats.length,
      seats: lobby.seats.map((s) => ({
        name: s.name,
        type:
          s.type === "bot_grandmaster" ? "bot_v3" :
          s.type === "bot_master" ? "bot_v2" :
          s.type === "bot_stier" ? "bot_v1" : "human",
      })),
    });
    resultShownForGame = false;
    resetUiSelection();
    mp.broadcastState(state);
    showGameScreen();
    renderAll();
    scheduleBotIfNeeded();
  });
}

// ---------- Bootstrap ----------
async function init() {
  catalog = await loadCatalog("./data");
  el("brand-icon").innerHTML = svgPiece("alpha", "#facc15", 22);
  renderSetupSeats();
  renderIconGlossary();
  initHoverTooltips();
  initMultiplayerUI();

  el("setup-player-count").addEventListener("change", renderSetupSeats);
  el("btn-start-game").addEventListener("click", startLocalGame);

  el("tab-local").addEventListener("click", () => {
    el("tab-local").classList.add("active");
    el("tab-mp").classList.remove("active");
    el("setup-local-panel").hidden = false;
    el("setup-mp-panel").hidden = true;
  });
  el("tab-mp").addEventListener("click", () => {
    el("tab-mp").classList.add("active");
    el("tab-local").classList.remove("active");
    el("setup-mp-panel").hidden = false;
    el("setup-local-panel").hidden = true;
  });

  // Topbar & Footer buttons
  el("btn-icon-glossary").addEventListener("click", () => (el("modal-icon-glossary").hidden = false));
  el("btn-rules").addEventListener("click", () => (el("modal-rules").hidden = false));
  el("btn-show-result").addEventListener("click", openResultModal);
  el("btn-new-game").addEventListener("click", showSetupScreen);
  el("btn-result-new-game").addEventListener("click", showSetupScreen);
  el("btn-inspect-board").addEventListener("click", () => (el("modal-result").hidden = true));
  el("btn-scoring-continue").addEventListener("click", closeScoringModal);

  el("btn-toggle-log").addEventListener("click", () => {
    el("log-drawer").hidden = !el("log-drawer").hidden;
  });
  el("btn-close-log").addEventListener("click", () => (el("log-drawer").hidden = true));

  const soundBtn = el("btn-toggle-sound");
  soundBtn.textContent = sound.isMuted() ? "🔇" : "🔊";
  soundBtn.addEventListener("click", () => {
    const muted = sound.toggleMute();
    soundBtn.textContent = muted ? "🔇" : "🔊";
  });

  // Hintergrund-Atmosphäre (Tag / Nacht) umschaltbar & gespeichert
  const BG_KEY = "woelfe-bg-theme";
  const bgBtn = el("btn-toggle-bg");
  const applyBgTheme = (mode) => {
    const isNight = mode === "night";
    document.body.classList.toggle("bg-night", isNight);
    if (bgBtn) bgBtn.textContent = isNight ? "🌙 Nacht" : "☀️ Tag";
    try { localStorage.setItem(BG_KEY, isNight ? "night" : "day"); } catch {}
  };
  let savedBg = "day";
  try { savedBg = localStorage.getItem(BG_KEY) || "day"; } catch {}
  applyBgTheme(savedBg);
  bgBtn?.addEventListener("click", () => {
    applyBgTheme(document.body.classList.contains("bg-night") ? "day" : "night");
  });

  el("btn-undo-turn").addEventListener("click", () => {
    if (!turnStartSnapshot) return;
    state = fastCloneState(turnStartSnapshot);
    resetUiSelection();
    renderAll();
  });

  el("btn-bonus-action").addEventListener("click", () => {
    dispatchAction({ type: "use_bonus_action" });
  });

  el("btn-end-turn").addEventListener("click", () => {
    dispatchAction({ type: "end_turn" });
  });

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        if (backdrop.id === "modal-scoring") closeScoringModal();
        else backdrop.hidden = true;
      }
    });
    backdrop.querySelectorAll(".modal-close").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (backdrop.id === "modal-scoring") closeScoringModal();
        else backdrop.hidden = true;
      });
    });
  });
}

init();
