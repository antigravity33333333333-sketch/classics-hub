// @ts-check
/**
 * Interaktive Browser-UI für Hafenspiel (Portus / Ostia)
 * Solo gegen Bots, Lokal (2–4 Spieler) & Online-Multiplayer via PeerJS.
 */

import { loadCatalog } from "../src/engine/catalog.js";
import {
  applyAction,
  createGameState,
  getReachablePaths,
  getValidNextNodes,
  hasCoastalCorbita,
  hasPlot,
  hasReachedOrPassed,
  meetsHonorCondition,
  PLAYER_COLORS,
  resLabel,
} from "../src/engine/engine.js";
import { scorePlayer } from "../src/engine/scoring.js";
import { chooseBotAction } from "../src/bots/bot.js";
import { createMultiplayerManager } from "../src/network/PeerMultiplayer.js";
import { createSoundManager } from "../src/ui/SoundManager.js";
import { ICON_GLOSSARY, renderIconHtml, renderResMap, renderResPill, renderShipSvg, renderSvgResInner, RES_META } from "../src/ui/icons.js";

const $ = (id) => document.getElementById(id);

const app = {
  catalog: null,
  state: null,
  mode: "local", // "local" | "mp"
  mp: null,
  sound: createSoundManager(),
  selectedShipId: null,
  selectedPontoSteps: [],
  turnStartSnapshot: null,
  resultDismissed: false,
  botTimer: null,
  toastTimer: null,
};

// ── Initialisierung ──────────────────────────────────────────────────────────
async function init() {
  app.catalog = await loadCatalog("./data");
  initHoverTooltips();
  setupControls();
  renderLocalSeats();
  setupMultiplayer();
  updateSoundButton();
}

function initHoverTooltips() {
  const tipEl = document.createElement("div");
  tipEl.className = "ev-hover-tooltip";
  tipEl.hidden = true;
  const tipTitle = document.createElement("strong");
  tipTitle.className = "ev-hover-tip-title";
  const tipSub = document.createElement("div");
  tipSub.className = "ev-hover-tip-sub";
  const tipBody = document.createElement("p");
  tipBody.className = "ev-hover-tip-body";
  tipEl.append(tipTitle, tipSub, tipBody);
  document.body.appendChild(tipEl);

  let activeTarget = null;
  function hideTip() {
    activeTarget = null;
    tipEl.hidden = true;
  }
  function positionTip(clientX, clientY) {
    const pad = 14;
    const rect = tipEl.getBoundingClientRect();
    let left = clientX + pad;
    let top = clientY + pad;
    if (left + rect.width > window.innerWidth - 10) {
      left = Math.max(10, clientX - rect.width - pad);
    }
    if (top + rect.height > window.innerHeight - 10) {
      top = Math.max(10, clientY - rect.height - pad);
    }
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${top}px`;
  }

  document.addEventListener("pointermove", (e) => {
    const stack = document.elementsFromPoint(e.clientX, e.clientY);
    let found = null;
    let titleText = "";
    let subText = "";
    let bodyText = "";

    for (const node of stack) {
      if (!(node instanceof Element)) continue;
      const dtBody = node.getAttribute("data-tip-body");
      if (dtBody) {
        found = node;
        titleText = node.getAttribute("data-tip-title") || "";
        subText = node.getAttribute("data-tip-sub") || "";
        bodyText = dtBody;
        break;
      }
      const nativeTitle = node.getAttribute("title");
      if (nativeTitle) {
        // Native Browser-Tooltip einmalig in data-tip umwandeln, damit kein Doppel-Tooltip erscheint
        const parts = nativeTitle.split(": ");
        if (parts.length >= 2) {
          node.setAttribute("data-tip-title", parts[0]);
          node.setAttribute("data-tip-body", parts.slice(1).join(": "));
        } else {
          node.setAttribute("data-tip-body", nativeTitle);
        }
        node.removeAttribute("title");
        found = node;
        titleText = node.getAttribute("data-tip-title") || "";
        subText = node.getAttribute("data-tip-sub") || "";
        bodyText = node.getAttribute("data-tip-body") || "";
        break;
      }
    }

    if (!found || !bodyText) {
      if (activeTarget) hideTip();
      return;
    }
    if (found !== activeTarget) {
      activeTarget = found;
      tipTitle.textContent = titleText;
      tipTitle.hidden = !titleText;
      tipSub.textContent = subText;
      tipSub.hidden = !subText;
      tipBody.textContent = bodyText;
      tipEl.hidden = false;
    }
    positionTip(e.clientX, e.clientY);
  });

  document.addEventListener("pointerdown", hideTip);
  window.addEventListener("scroll", hideTip, true);
  window.addEventListener("blur", hideTip);
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
}

function updateSoundButton() {
  $("btn-toggle-sound").textContent = app.sound.isMuted() ? "🔇" : "🔊";
}

function setupControls() {
  $("tab-local").addEventListener("click", () => {
    $("tab-local").classList.add("active");
    $("tab-mp").classList.remove("active");
    $("setup-local-panel").hidden = false;
    $("setup-mp-panel").hidden = true;
  });

  $("tab-mp").addEventListener("click", () => {
    $("tab-mp").classList.add("active");
    $("tab-local").classList.remove("active");
    $("setup-mp-panel").hidden = false;
    $("setup-local-panel").hidden = true;
  });

  $("setup-player-count").addEventListener("change", renderLocalSeats);

  $("btn-start-game").addEventListener("click", () => {
    const count = Number($("setup-player-count").value);
    const players = [];
    for (let i = 0; i < count; i++) {
      const name = /** @type {HTMLInputElement} */ ($(`seat-name-${i}`)).value.trim() || `Spieler ${i + 1}`;
      const type = /** @type {HTMLSelectElement} */ ($(`seat-type-${i}`)).value;
      players.push({ name, type });
    }
    const seed = /** @type {HTMLInputElement} */ ($("setup-seed")).value.trim();
    app.mode = "local";
    startGame(players, seed);
  });

  $("btn-toggle-sound").addEventListener("click", () => {
    app.sound.toggleMute();
    updateSoundButton();
  });

  $("btn-toggle-log").addEventListener("click", () => {
    $("log-panel").hidden = !$("log-panel").hidden;
  });
  $("btn-close-log").addEventListener("click", () => { $("log-panel").hidden = true; });

  $("btn-new-game").addEventListener("click", () => {
    stopBotTimer();
    if (app.mode === "mp" && app.mp) app.mp.leave();
    app.state = null;
    app.resultDismissed = false;
    $("game-screen").hidden = true;
    $("hud-info").hidden = true;
    $("btn-toggle-log").hidden = true;
    $("btn-show-result").hidden = true;
    $("btn-new-game").hidden = true;
    $("result-overlay").hidden = true;
    $("setup-screen").hidden = false;
  });

  $("btn-show-result").addEventListener("click", () => {
    if (!app.state || app.state.phase !== "game_over") return;
    app.resultDismissed = false;
    renderResultModal();
  });
  $("result-overlay").addEventListener("click", (e) => {
    if (e.target === $("result-overlay")) {
      app.resultDismissed = true;
      $("result-overlay").hidden = true;
    }
  });

  $("btn-end-action").addEventListener("click", () => dispatchAction({ type: "end_action" }));
  $("btn-undo-turn").addEventListener("click", undoCurrentTurn);
  $("btn-free-exchange").addEventListener("click", openFreeExchangeModal);
  $("btn-icon-glossary").addEventListener("click", openIconGlossaryModal);
  $("btn-glossary").addEventListener("click", openGlossaryModal);
  $("btn-choice-cancel").addEventListener("click", closeChoiceModal);
  $("choice-overlay").addEventListener("click", (e) => {
    if (e.target === $("choice-overlay")) closeChoiceModal();
  });
}

function renderLocalSeats() {
  const count = Number($("setup-player-count").value);
  const wrap = $("setup-seats");
  wrap.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const row = document.createElement("div");
    row.className = "seat-row";
    const defName = i === 0 ? "Du" : `Bot ${i}`;
    const defType = i === 0 ? "human" : "bot_grandmaster";
    row.innerHTML = `
      <span class="color-dot" style="background:${PLAYER_COLORS[i].hex}"></span>
      <input id="seat-name-${i}" type="text" value="${defName}" maxlength="20" />
      <select id="seat-type-${i}">
        <option value="human" ${defType === "human" ? "selected" : ""}>Mensch (Lokal)</option>
        <option value="bot_grandmaster" ${defType === "bot_grandmaster" ? "selected" : ""}>Bot: Schwer (V3 Hybrid+MLP)</option>
        <option value="bot_master" ${defType === "bot_master" ? "selected" : ""}>Bot: Mittel (V2)</option>
        <option value="bot_stier" ${defType === "bot_stier" ? "selected" : ""}>Bot: Leicht (V1)</option>
        <option value="bot_heuristic" ${defType === "bot_heuristic" ? "selected" : ""}>Bot: Einsteiger</option>
        <option value="bot_random" ${defType === "bot_random" ? "selected" : ""}>Bot: Zufall</option>
      </select>
    `;
    wrap.appendChild(row);
  }
}

// ── Online-Multiplayer (PeerJS) ──────────────────────────────────────────────
function setupMultiplayer() {
  app.mp = createMultiplayerManager({
    onLobbyUpdate(lobby) {
      $("mp-entry").hidden = true;
      $("mp-lobby").hidden = false;
      $("mp-room-code").textContent = lobby.roomCode;
      const list = $("mp-seat-list");
      list.innerHTML = lobby.seats
        .map((s, idx) => {
          const isHost = app.mp.getRole() === "host";
          const kickBtn = isHost && idx > 0
            ? `<button type="button" class="btn btn-ghost btn-sm" data-kick="${idx}">✕</button>`
            : "";
          const typeLabel =
            s.type === "human" ? "Spieler" :
            s.type === "bot_grandmaster" ? "Bot: Schwer (V3)" :
            s.type === "bot_master" ? "Bot: Mittel (V2)" :
            s.type === "bot_stier" ? "Bot: Leicht (V1)" :
            s.type === "bot_heuristic" ? "Bot: Einsteiger" :
            "Bot: Zufall";
          return `<li><span><span class="color-dot" style="background:${PLAYER_COLORS[idx].hex}"></span> <strong>${escapeHtml(s.name)}</strong> <span class="muted small">(${typeLabel})</span></span>${kickBtn}</li>`;
        })
        .join("");
      list.querySelectorAll("[data-kick]").forEach((btn) => {
        btn.addEventListener("click", () => app.mp.removeSeat(Number(btn.getAttribute("data-kick"))));
      });
      const isHost = app.mp.getRole() === "host";
      $("mp-host-controls").hidden = !isHost;
      $("mp-client-wait").hidden = isHost;
      $("btn-mp-start").disabled = lobby.seats.length < 2;
    },
    onStateSync(newState) {
      app.state = newState;
      app.mode = "mp";
      $("setup-screen").hidden = true;
      $("game-screen").hidden = false;
      $("hud-info").hidden = false;
      $("btn-toggle-log").hidden = false;
      $("btn-new-game").hidden = false;
      renderAll();
    },
    onError(msg) { showToast(msg); },
    onDisconnect(msg) {
      showToast(msg);
      $("mp-lobby").hidden = true;
      $("mp-entry").hidden = false;
    },
  });

  $("btn-mp-host").addEventListener("click", () => {
    const name = /** @type {HTMLInputElement} */ ($("mp-name")).value.trim() || "Host";
    app.mode = "mp";
    app.mp.hostRoom(name, (remoteIdx, action) => {
      if (!app.state) return;
      const res = applyAction(app.state, app.catalog, remoteIdx, action);
      if (res.ok) {
        app.mp.broadcastState(app.state);
        renderAll();
        scheduleBotIfNeeded();
      }
    });
  });

  $("btn-mp-join").addEventListener("click", () => {
    const name = /** @type {HTMLInputElement} */ ($("mp-name")).value.trim() || "Gast";
    const code = /** @type {HTMLInputElement} */ ($("mp-room-input")).value.trim();
    app.mode = "mp";
    app.mp.joinRoom(code, name);
  });

  $("btn-mp-copy").addEventListener("click", () => {
    navigator.clipboard?.writeText(app.mp.getRoomCode()).then(() => showToast("Raumcode kopiert!"));
  });

  $("btn-mp-leave").addEventListener("click", () => {
    app.mp.leave();
    $("mp-lobby").hidden = true;
    $("mp-entry").hidden = false;
  });

  $("btn-mp-add-grandmaster").addEventListener("click", () => app.mp.addBot("bot_grandmaster"));
  $("btn-mp-add-master").addEventListener("click", () => app.mp.addBot("bot_master"));
  $("btn-mp-add-stier").addEventListener("click", () => app.mp.addBot("bot_stier"));
  $("btn-mp-start").addEventListener("click", () => {
    const lobby = app.mp.getLobby();
    if (lobby.seats.length < 2) return;
    startGame(lobby.seats.map((s) => ({ name: s.name, type: s.type })), "");
    app.mp.broadcastState(app.state);
  });
}

// ── Spielstart & Aktionen ────────────────────────────────────────────────────
function startGame(players, seed) {
  stopBotTimer();
  app.state = createGameState(app.catalog, { players, seed });
  app.selectedShipId = null;
  app.selectedPontoSteps = [];
  app.turnStartSnapshot = null;
  app.resultDismissed = false;
  $("btn-show-result").hidden = true;
  $("setup-screen").hidden = true;
  $("game-screen").hidden = false;
  $("hud-info").hidden = false;
  $("btn-toggle-log").hidden = false;
  $("btn-new-game").hidden = false;
  $("result-overlay").hidden = true;
  renderAll();
  scheduleBotIfNeeded();
}

function getPerspectivePlayerIdx() {
  if (!app.state) return 0;
  if (app.mode === "mp") {
    return Math.max(0, app.mp.getLocalPlayerIdx());
  }
  // Im Lokal-Modus: falls aktueller Spieler Mensch ist, diesen zeigen; sonst den ersten Menschen
  const cur = app.state.players[app.state.currentPlayer];
  if (cur && cur.type === "human") return cur.index;
  const firstHuman = app.state.players.find((p) => p.type === "human");
  return firstHuman ? firstHuman.index : 0;
}

function canLocalAct() {
  if (!app.state || app.state.phase === "game_over") return false;
  const cur = app.state.players[app.state.currentPlayer];
  if (cur.type !== "human") return false;
  if (app.mode === "mp") return app.state.currentPlayer === app.mp.getLocalPlayerIdx();
  return true;
}

function undoCurrentTurn() {
  if (!app.turnStartSnapshot || !canLocalAct()) return;
  if (app.mode === "mp" && app.mp.getRole() === "client") return;
  app.state = JSON.parse(app.turnStartSnapshot);
  app.selectedShipId = null;
  app.selectedPontoSteps = [];
  if (app.mode === "mp" && app.mp.getRole() === "host") {
    app.mp.broadcastState(app.state);
  }
  showToast("↩️ Zug zurückgesetzt — du kannst neu wählen!");
  renderAll();
}

function dispatchAction(action) {
  if (!app.state || !canLocalAct()) return;

  if (app.mode === "mp" && app.mp.getRole() === "client") {
    app.mp.submitRemoteAction(action);
    return;
  }

  // Zu Beginn eines menschlichen Zuges (vor Sektorwahl) Snapshot für "Zug abbrechen" sichern
  if (app.state.phase === "select_sector" && action.type === "select_sector") {
    app.turnStartSnapshot = JSON.stringify(app.state);
  }

  const res = applyAction(app.state, app.catalog, app.state.currentPlayer, action);
  if (!res.ok) {
    showToast(res.error || "Aktion nicht möglich.");
    return;
  }

  // Sobald der Zug beendet ist (nächster Spieler oder Spielende), Snapshot leeren
  if (app.state.phase === "select_sector" || app.state.phase === "game_over") {
    app.turnStartSnapshot = null;
  }

  playActionSound(action.type);
  if (app.mode === "mp" && app.mp.getRole() === "host") {
    app.mp.broadcastState(app.state);
  }
  renderAll();
  scheduleBotIfNeeded();
}

function playActionSound(type) {
  if (type === "select_sector" || type === "admin_run_mancala") app.sound.playMancala();
  else if (type === "move_ship") app.sound.playSail();
  else if (type === "build_ship" || type === "build_port" || type === "pick_start_port") app.sound.playBuild();
  else if (type === "trade_port" || type === "free_exchange") app.sound.playCoin();
  else if (type === "fulfill_order" || type === "claim_honor") app.sound.playReward();
}

function stopBotTimer() {
  clearTimeout(app.botTimer);
  app.botTimer = null;
}

function scheduleBotIfNeeded() {
  stopBotTimer();
  if (!app.state || app.state.phase === "game_over") return;
  if (app.mode === "mp" && app.mp.getRole() !== "host") return;

  const cur = app.state.players[app.state.currentPlayer];
  if (cur.type === "human") return;

  app.botTimer = setTimeout(() => {
    if (!app.state || app.state.phase === "game_over") return;
    const p = app.state.players[app.state.currentPlayer];
    if (p.type === "human") return;
    const act = chooseBotAction(app.state, app.catalog, p.index, /** @type {any} */(p.type));
    const res = applyAction(app.state, app.catalog, p.index, act);
    if (!res.ok) {
      applyAction(app.state, app.catalog, p.index, { type: "end_action" });
    }
    if (app.mode === "mp" && app.mp.getRole() === "host") {
      app.mp.broadcastState(app.state);
    }
    renderAll();
    scheduleBotIfNeeded();
  }, 420);
}

// ── Rendering ────────────────────────────────────────────────────────────────
function renderAll() {
  const st = app.state;
  if (!st) return;

  const viewIdx = getPerspectivePlayerIdx();
  const vp = st.players[viewIdx];
  const score = scorePlayer(st, app.catalog, viewIdx);

  // HUD
  $("hud-turn").textContent = st.endTriggered ? `Runde ${st.turnNumber} · Letzte Runde!` : `Runde ${st.turnNumber}`;
  $("hud-amphora").textContent = `🏺 Vorrat: ${st.amphoraSupply}`;
  $("hud-deck").textContent = `📜 Stapel: ${st.board.orderDeck.length}`;

  // Player Bar
  $("self-color-dot").style.background = vp.color;
  $("self-title").textContent = vp.name;
  $("self-sp").textContent = `★ ${score.total} SP`;
  $("self-reward").textContent = `🌿 Bel. ${vp.rewardLevel}`;
  $("self-amphora").textContent = `🏺 ${vp.amphorae}`;
  $("self-sets").innerHTML = `${renderIconHtml("wild")}${score.wild} ${renderIconHtml("exotic")}${score.exotic} · ${renderIconHtml("noble_green")}${score.nobleGreen} ${renderIconHtml("noble_purple")}${score.noblePurple} (${score.sets} Set${score.sets === 1 ? "" : "s"})`;
  $("self-resources").innerHTML = ["permit", "wood", "wheat", "stone", "gold"]
    .map((k) => renderResPill(k, vp.resources[k]))
    .join("");

  const localTurn = canLocalAct();
  const inAction = st.phase === "action_phase";
  const canUndo = localTurn && Boolean(app.turnStartSnapshot) && (st.phase === "action_phase" || st.phase === "place_pontos") && !(app.mode === "mp" && app.mp.getRole() === "client");
  const exchCost = hasPlot(vp, "gold_exchange") ? 2 : 3;
  $("btn-undo-turn").hidden = !canUndo;
  $("btn-free-exchange").hidden = !(localTurn && inAction);
  $("btn-free-exchange").innerHTML = `${renderIconHtml("gold")} Tausch (${exchCost}→1)`;
  $("btn-free-exchange").disabled = vp.resources.gold < exchCost;

  $("btn-end-action").hidden = !(localTurn && inAction && !(st.actionCtx?.sectorIndex === 5 && st.actionCtx?.adminStep === "choose_side"));
  if (st.actionCtx?.isAdminSideAction) {
    $("btn-end-action").textContent = "Nebenaktion fertig → Verwaltung";
  } else {
    $("btn-end-action").textContent = "Aktion / Zug beenden";
  }

  renderTurnBanner();
  renderMap(viewIdx, localTurn);
  renderRewardTrack();
  renderActionPanel(viewIdx, localTurn);
  renderMancalaWheel(viewIdx, localTurn);
  renderTracks(viewIdx);
  renderOrderRow(viewIdx, localTurn);
  renderHonorsRow(viewIdx, localTurn);
  renderOpponents();
  renderLog();

  $("btn-show-result").hidden = st.phase !== "game_over";
  if (st.phase === "game_over" && !app.resultDismissed) {
    renderResultModal();
  }
}

function renderTurnBanner() {
  const st = app.state;
  const cur = st.players[st.currentPlayer];
  const el = $("turn-banner");
  if (st.phase === "game_over") {
    el.innerHTML = `🏆 Spielende! Sieger: <strong>${escapeHtml(st.finalScores[0].name)}</strong> (${st.finalScores[0].total} SP) <button type="button" class="btn btn-primary btn-sm" id="btn-banner-result" style="margin-left:10px;padding:3px 10px;">🏆 Ergebnis anzeigen</button>`;
    const btn = $("btn-banner-result");
    if (btn) {
      btn.addEventListener("click", () => {
        app.resultDismissed = false;
        renderResultModal();
      });
    }
    return;
  }
  const prefix = canLocalAct() ? "Du bist am Zug" : `${cur.name} ist am Zug`;
  if (st.phase === "setup_start_port") {
    el.textContent = `⚓ Vorbereitung · ${prefix}: Wähle einen freien Start-Handelshafen.`;
  } else if (st.phase === "select_sector") {
    el.textContent = `🎡 ${prefix}: Wähle einen Abschnitt auf dem Ostia-Hafenplan (Produktion + Mancala).`;
  } else if (st.phase === "place_pontos") {
    el.textContent = `⛵ ${prefix}: Wähle die Ziel-Abschnitte für deine ${st.pendingMancala?.pontoCount || 1} Ponto-Schiff(e)!`;
  } else if (st.phase === "action_phase") {
    const secDef = app.catalog.board.sectors[st.actionCtx.sectorIndex];
    el.textContent = `⚡ ${prefix} — Aktion ${secDef.letter}. ${secDef.name}${st.actionCtx.isAdminSideAction ? " (Verwaltungs-Nebenaktion)" : ""}`;
  }
}

function renderPortTileCompact(tile) {
  if (tile.kind === "trade") {
    const [gKey, gVal] = Object.entries(tile.gain || {})[0] || ["gold", 1];
    return `${renderIconHtml("gold")}<b>${tile.goldCost}</b>→${renderIconHtml(gKey)}<b>${gVal}</b>`;
  }
  if (tile.kind === "instant") {
    return `⚡+${tile.reward}${renderIconHtml("reward")}`;
  }
  if (tile.kind === "endgame_symbol") {
    const sym = tile.symbol === "building" ? "🏛️" : tile.symbol === "ship" ? "⛵" : renderIconHtml("amphora");
    return `🌙+${tile.amount}${sym}`;
  }
  if (tile.kind === "endgame_animals") {
    return `🌙${renderIconHtml("wild")}${renderIconHtml("exotic")}`;
  }
  if (tile.kind === "endgame_sp_per") {
    const sym =
      tile.per === "building" ? "🏛️" :
      tile.per === "ship" ? "⛵" :
      tile.per === "amphora" ? renderIconHtml("amphora") :
      tile.per === "set" ? "Set" : "🌊⛵";
    return `🌙+${tile.sp}/${sym}`;
  }
  return tile.name;
}

function renderDestBonus(tile, isFirst) {
  const val = isFirst ? tile.first : tile.other;
  if (tile.kind === "instant_reward") {
    return `⚡+${val}${renderIconHtml("reward")}`;
  }
  const sym = tile.per === "building" ? "🏛️" : tile.per === "ship" ? "⛵" : renderIconHtml("amphora");
  return `+${val}/${sym}`;
}

function renderMap(viewIdx, localTurn) {
  const st = app.state;
  const nodes = app.catalog.board.map.nodes;
  const nodesById = app.catalog.nodesById;

  // 1. SVG-Linien (Seewege + gestrichelte Küstenbereich-Grenze nach dem jeweils 1. Transit auf 1600x900)
  const lines = [
    `<path d="M 605 140 Q 615 480 555 835" fill="none" stroke="rgba(255,250,235,0.78)" stroke-width="4" stroke-dasharray="12 10"/>`,
    `<text x="535" y="852" text-anchor="end" fill="rgba(255,250,235,0.82)" font-size="18" font-family="Georgia, serif" font-weight="700" letter-spacing="2">KÜSTENBEREICH</text>`,
  ];
  for (const n of nodes) {
    for (const nextId of n.next || []) {
      const target = nodesById[nextId];
      if (!target) continue;
      lines.push(
        `<line x1="${n.x * 16}" y1="${n.y * 9}" x2="${target.x * 16}" y2="${target.y * 9}" stroke="rgba(18,38,48,0.45)" stroke-width="6.5" stroke-linecap="round"/>`,
        `<line x1="${n.x * 16}" y1="${n.y * 9}" x2="${target.x * 16}" y2="${target.y * 9}" stroke="rgba(255,248,225,0.88)" stroke-width="3.2" stroke-linecap="round"/>`
      );
    }
  }
  $("map-routes-svg").innerHTML = lines.join("");

  // 2. Alle direkt erreichbaren Ziele bestimmen (wenn in Aktion A)
  const inMove = localTurn && st.phase === "action_phase" && st.actionCtx.sectorIndex === 0;
  const p = st.players[viewIdx];
  if (inMove) {
    const movableShips = p.mapShips.filter((s) => app.catalog.nodesById[s.nodeId]?.kind !== "destination");
    if (!app.selectedShipId || !movableShips.some((s) => s.id === app.selectedShipId)) {
      app.selectedShipId = movableShips[0]?.id || null;
    }
  }
  const reachableMap = inMove && app.selectedShipId
    ? getReachablePaths(st, app.catalog, viewIdx, app.selectedShipId)
    : {};

  // 3. Knoten rendern
  const layer = $("map-nodes-layer");
  layer.innerHTML = "";
  for (const n of nodes) {
    const reachInfo = reachableMap[n.id] || null;
    const div = document.createElement("div");
    div.className = `map-node kind-${n.kind}${reachInfo ? " can-move-target" : ""}`;
    div.style.left = `${n.x}%`;
    div.style.top = `${n.y}%`;
    if (reachInfo) {
      div.setAttribute("data-tip-title", `⛵ Segeln nach ${n.name}`);
      div.setAttribute("data-tip-sub", `${reachInfo.steps} Schritt${reachInfo.steps === 1 ? "" : "e"} · ${reachInfo.permitCost} Genehmigung${reachInfo.permitCost === 1 ? "" : "en"}`);
      div.setAttribute("data-tip-body", "Klicken, um direkt dorthin zu segeln (alle Entdeckungs-/Tiermarker unterwegs werden automatisch eingesammelt).");
    }

    // Schiffe auf diesem Knoten
    const shipsHtml = [];
    for (const pl of st.players) {
      for (const s of pl.mapShips) {
        if (s.nodeId === n.id) {
          const isSel = inMove && pl.index === viewIdx && s.id === app.selectedShipId;
          shipsHtml.push(
            `<span class="map-ship-token${isSel ? " is-selected" : ""}" title="${escapeHtml(pl.name)}">${renderShipSvg(pl.color, "corbita")}</span>`
          );
        }
      }
    }
    const shipCountClass = shipsHtml.length >= 4 ? " ships-crowded" : shipsHtml.length >= 2 ? " ships-multi" : "";
    const shipsDockHtml = shipsHtml.length
      ? `<div class="node-ships${shipCountClass}">${shipsHtml.join("")}</div>`
      : "";

    // Ports / Transit / Ziel-Info
    if (n.kind === "transit") {
      const tr = st.board.transits[n.transitSlot]?.tile;
      const iconsHtml = tr
        ? Array.from({ length: tr.amount }, () => renderIconHtml(tr.resource)).join("")
        : "";
      div.title = tr ? `Transitfeld: ${tr.label} (bei Halt)` : "Transitfeld";
      div.innerHTML = `
        <div class="transit-hex-body">
          <div class="transit-hex-icons">${iconsHtml}</div>
        </div>
        ${shipsDockHtml}
      `;
    } else {
      let subHtml = "";
      if (n.kind === "destination") {
        const dest = st.board.destinations[n.destSlot];
        const firstIdx = dest.arrivals.length > 0 ? dest.arrivals[0] : null;
        const otherIdxs = dest.arrivals.slice(1);
        const firstPip = firstIdx !== null
          ? `<span class="dest-player-tag" style="background:${st.players[firstIdx].color}" title="1. Platz: ${escapeHtml(st.players[firstIdx].name)}">${escapeHtml(st.players[firstIdx].name.slice(0, 3))}</span>`
          : `<span class="dest-slot-empty">○</span>`;
        const otherPips = otherIdxs.length > 0
          ? otherIdxs.map((pi) => `<span class="dest-player-tag" style="background:${st.players[pi].color}" title="2.+ Platz: ${escapeHtml(st.players[pi].name)}">${escapeHtml(st.players[pi].name.slice(0, 3))}</span>`).join("")
          : `<span class="dest-slot-empty">○</span>`;
        subHtml = `
          <div class="dest-split" data-tip-title="🏆 Zielfeld: ${escapeHtml(n.name)}" data-tip-sub="1. Ankunft oben · Weitere unten" data-tip-body="${escapeHtml(dest.tile.desc)}">
            <div class="dest-tier dest-tier-1">
              <span class="dest-tier-rank">1.</span>
              <span class="dest-tier-val">${renderDestBonus(dest.tile, true)}</span>
              <span class="dest-tier-players">${firstPip}</span>
            </div>
            <div class="dest-tier dest-tier-2">
              <span class="dest-tier-rank">2.+</span>
              <span class="dest-tier-val">${renderDestBonus(dest.tile, false)}</span>
              <span class="dest-tier-players">${otherPips}</span>
            </div>
          </div>
        `;
      }

      const portIds = [...(n.startPorts || []), ...(n.tradePorts || [])];
      const inBuild = localTurn && st.phase === "action_phase" && st.actionCtx.sectorIndex === 3;
      const portsHtml = portIds
        .map((pid) => {
          const port = st.board.startPorts[pid] || st.board.tradePorts[pid];
          if (!port) return "";
          const discs = port.discs
            .map((pi) => `<span class="disc-pip" style="background:${st.players[pi].color}" title="${st.players[pi].name}"></span>`)
            .join("");
          const buildable =
            inBuild &&
            p.constructionBuilt < app.catalog.board.constructionTrack.length &&
            !port.discs.includes(viewIdx) &&
            hasReachedOrPassed(st, app.catalog, viewIdx, port.nodeId);
          return `<div class="port-tile-badge${buildable ? " buildable" : ""}" data-map-port="${port.slotId}" data-tip-title="⚓ ${escapeHtml(n.name)}" data-tip-sub="${discs ? `${port.discs.length} Scheibe(n)` : "Noch frei"}" data-tip-body="${escapeHtml(port.tile.desc)}">
            <span class="port-tile-sym">${renderPortTileCompact(port.tile)}</span>
            ${discs ? `<span class="port-tile-discs">${discs}</span>` : ""}
          </div>`;
        })
        .join("");

      div.innerHTML = `
        <div class="node-title">${n.name}</div>
        ${subHtml}
        ${portsHtml ? `<div class="node-ports">${portsHtml}</div>` : ""}
        ${shipsDockHtml}
      `;

      // Direktklick auf baubares Hafen-Plättchen in Aktion D öffnet Bauplatz-Auswahl!
      div.querySelectorAll(".port-tile-badge.buildable").forEach((ptEl) => {
        ptEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const slot = app.catalog.board.constructionTrack[p.constructionBuilt];
          const disc = hasPlot(p, "disc_building") && !st.actionCtx.buildingDiscountUsed ? 1 : 0;
          const cost = Math.max(0, slot.cost - disc);
          if (p.resources.stone < cost) {
            showToast(`Nicht genug Stein (benötigt ${cost}).`);
            return;
          }
          openPlotChoiceModal(ptEl.getAttribute("data-map-port"));
        });
      });
    }

    div.addEventListener("click", () => {
      if (inMove && reachInfo) {
        initiateShipMove(app.selectedShipId, reachInfo.path);
        return;
      }
      // Falls eigenes Schiff hier steht, in Aktion A auswählen
      if (inMove) {
        const ownShip = p.mapShips.find((s) => s.nodeId === n.id);
        if (ownShip) {
          app.selectedShipId = ownShip.id;
          renderAll();
          return;
        }
      }
      // Sonst Stadt-Details anzeigen
      openNodeInfoModal(n);
    });
    layer.appendChild(div);
  }

  // 4. Entdeckungsplättchen leicht seitlich versetzt zur Kante (kein Überlappen mit Häfen!)
  const discLayer = $("map-discoveries-layer");
  discLayer.innerHTML = "";
  /** @type {Map<string, any[]>} */
  const discByEdge = new Map();
  for (const d of Object.values(st.board.discoveries)) {
    const key = `${d.from}->${d.to}`;
    if (!discByEdge.has(key)) discByEdge.set(key, []);
    discByEdge.get(key).push(d);
  }
  for (const list of discByEdge.values()) {
    list.forEach((d, idx) => {
      const a = nodesById[d.from];
      const b = nodesById[d.to];
      if (!a || !b) return;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      // Senkrechter Versatz weg von der Hafen-Mitte (oben/unten je nach Kartenhälfte)
      let nx = -dy / len;
      let ny = dx / len;
      const midY = (a.y + b.y) / 2;
      // Nach außen/ins freie Wasser schieben
      if ((midY < 50 && ny < 0) || (midY >= 50 && ny > 0)) {
        nx = -nx;
        ny = -ny;
      }
      const perpDist = 3.8;
      const alongShift = list.length > 1 ? (idx === 0 ? -2.2 : 2.2) : 0;
      const px = (a.x + b.x) / 2 + nx * perpDist + (dx / len) * alongShift;
      const py = (a.y + b.y) / 2 + ny * perpDist + (dy / len) * alongShift;

      const badge = document.createElement("div");
      badge.className = `discovery-badge${d.claimedBy !== null ? " claimed" : ""}`;
      badge.style.left = `${px.toFixed(2)}%`;
      badge.style.top = `${py.toFixed(2)}%`;
      badge.title = `Entdeckung (${a.name} → ${b.name}): ${d.tile.label}`;
      badge.innerHTML =
        d.tile.kind === "reward"
          ? `${renderIconHtml("reward")}<b>+1</b>`
          : d.tile.kind === "both"
            ? `<span class="disc-gold">${renderIconHtml("gold")}<b>2</b></span>${renderIconHtml("wild")}${renderIconHtml("exotic")}`
            : d.tile.kind === "wild"
              ? `<span class="disc-gold">${renderIconHtml("gold")}<b>2</b></span>${renderIconHtml("wild")}`
              : `<span class="disc-gold">${renderIconHtml("gold")}<b>2</b></span>${renderIconHtml("exotic")}`;
      discLayer.appendChild(badge);
    });
  }
}

function renderRewardTrack() {
  const st = app.state;
  const wrap = $("reward-track");
  wrap.innerHTML = app.catalog.board.rewardTrack
    .map((row) => {
      const markers = st.players
        .filter((pl) => pl.rewardLevel === row.level)
        .map((pl) => `<span class="disc-pip" style="background:${pl.color};width:11px;height:11px" title="${pl.name}"></span>`)
        .join("");
      const isMilestone = [2, 5, 8, 10, 12].includes(row.level);
      return `<div class="rt-row${isMilestone ? " rt-milestone" : ""}">
        <span class="rt-lvl">${row.level}</span>
        <span class="rt-mult">${row.building} / ${row.ship} / ${row.amphora}</span>
        <span class="rt-markers">${markers}</span>
      </div>`;
    })
    .join("");
}

function renderActionPanel(viewIdx, localTurn) {
  const st = app.state;
  const panel = $("action-panel");
  if (!localTurn || (st.phase !== "setup_start_port" && st.phase !== "action_phase" && st.phase !== "place_pontos")) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const p = st.players[viewIdx];

  // Ponto-Positionierung direkt im 6-Eck (ohne Schritt-Buttons im Panel)
  if (st.phase === "place_pontos" && st.pendingMancala) {
    const pm = st.pendingMancala;
    app.selectedPontoSteps = app.selectedPontoSteps.filter((i) => i >= 0 && i < pm.totalSteps);
    if (app.selectedPontoSteps.length > pm.pontoCount) {
      app.selectedPontoSteps = app.selectedPontoSteps.slice(0, pm.pontoCount);
    }
    const selSet = new Set(app.selectedPontoSteps);
    const remaining = pm.pontoCount - selSet.size;

    panel.innerHTML = `
      <div class="action-panel-head">
        <h3 class="panel-title">⛵ Ponto-Verteilung (${selSet.size}/${pm.pontoCount}): Klicke direkt auf die blau markierten Wasser-Abschnitte im 6-Eck</h3>
        <div class="action-panel-footer">
          ${app.turnStartSnapshot ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-panel-undo">↩️ Zug abbrechen</button>` : ""}
          <button type="button" class="btn btn-primary btn-sm" id="btn-confirm-pontos" ${remaining !== 0 ? "disabled" : ""}>
            ✓ Verteilung bestätigen
          </button>
        </div>
      </div>
      <p class="muted small" style="margin:0">Wähle genau <strong>${pm.pontoCount}</strong> Ziel-Abschnitt(e) im Ostia-Hafenplan für deine Ponto-Schiffe (alle übrigen Ziel-Abschnitte erhalten automatisch eine Corbita).</p>
    `;

    const undoP = $("btn-panel-undo");
    if (undoP) undoP.addEventListener("click", undoCurrentTurn);
    $("btn-confirm-pontos").addEventListener("click", () => {
      const chosen = app.selectedPontoSteps.slice();
      app.selectedPontoSteps = [];
      dispatchAction({ type: "place_mancala_pontos", pontoStepIndices: chosen });
    });
    return;
  }

  // Setup: Start-Handelshafen
  if (st.phase === "setup_start_port") {
    const freePorts = Object.values(st.board.startPorts).filter((sp) => sp.discs.length === 0);
    panel.innerHTML = `
      <h3 class="panel-title">⚓ Vorbereitung: Wähle deinen Start-Handelshafen</h3>
      <div class="action-controls">
        ${freePorts
        .map(
          (sp) => {
            const cityName = app.catalog.nodesById[sp.nodeId]?.name || sp.nodeId;
            return `<button type="button" class="btn btn-primary" data-sp="${sp.slotId}">
              ${cityName} (${sp.tile.desc})
            </button>`;
          }
        )
        .join("")}
      </div>
    `;
    panel.querySelectorAll("[data-sp]").forEach((btn) => {
      btn.addEventListener("click", () => dispatchAction({ type: "pick_start_port", slotId: btn.getAttribute("data-sp") }));
    });
    return;
  }

  const ctx = st.actionCtx;
  const endBtnLabel = ctx.isAdminSideAction ? "✓ Nebenaktion fertig → Verwaltung" : "✓ Aktion / Zug beenden";
  const exchCost = hasPlot(p, "gold_exchange") ? 2 : 3;
  const canUndoPanel = Boolean(app.turnStartSnapshot) && !(app.mode === "mp" && app.mp.getRole() === "client");
  const inlineFooterHtml = ctx.sectorIndex !== 5
    ? `<div class="action-panel-footer">
        ${canUndoPanel ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-panel-undo">↩️ Zug abbrechen</button>` : ""}
        <button type="button" class="btn btn-ghost btn-sm" id="btn-panel-exchange" ${p.resources.gold < exchCost ? "disabled" : ""}>${renderIconHtml("gold")} Tausch (${exchCost}→1)</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-panel-end-action">${endBtnLabel}</button>
      </div>`
    : "";

  const bindInlineFooter = () => {
    const undoBtn = $("btn-panel-undo");
    if (undoBtn) undoBtn.addEventListener("click", undoCurrentTurn);
    const endBtn = $("btn-panel-end-action");
    if (endBtn) endBtn.addEventListener("click", () => dispatchAction({ type: "end_action" }));
    const exBtn = $("btn-panel-exchange");
    if (exBtn) exBtn.addEventListener("click", openFreeExchangeModal);
  };

  // A: Bewegung
  if (ctx.sectorIndex === 0) {
    const nextStep = ctx.stepsTaken + 1;
    const nextCost = nextStep <= 6 ? app.catalog.board.movementCosts[nextStep] - app.catalog.board.movementCosts[ctx.stepsTaken] : null;
    const movableShips = p.mapShips
      .map((s, i) => ({ s, num: i + 1, node: app.catalog.nodesById[s.nodeId] }))
      .filter((x) => x.node?.kind !== "destination");
    panel.innerHTML = `
      <div class="action-panel-head">
        <h3 class="panel-title">📜 Aktion A: Bewegung (${ctx.stepsTaken}/6 Schritte · Nächster Schritt: ${nextCost !== null ? `${nextCost} Gen.` : "Max"})</h3>
        ${inlineFooterHtml}
      </div>
      <div class="action-controls">
        ${movableShips.length === 0
          ? `<span class="muted small">Alle eigenen Schiffe haben bereits ein Zielfeld erreicht.</span>`
          : `<span class="muted small">Schiff wählen, dann grün markiertes Ziel auf der Karte anklicken:</span>
            ${movableShips
              .map(({ s, num, node }) => {
                const active = s.id === app.selectedShipId;
                return `<button type="button" class="btn btn-sm ${active ? "btn-primary" : ""}" data-sel-ship="${s.id}">
                  ⛵ Corbita #${num} (${node?.name || s.nodeId})
                </button>`;
              })
              .join("")}`}
      </div>
    `;
    panel.querySelectorAll("[data-sel-ship]").forEach((btn) => {
      btn.addEventListener("click", () => {
        app.selectedShipId = btn.getAttribute("data-sel-ship");
        renderAll();
      });
    });
    bindInlineFooter();
    return;
  }

  // B: Schiffbau
  if (ctx.sectorIndex === 1) {
    if (p.shipbuildingBuilt >= app.catalog.board.shipbuildingTrack.length) {
      panel.innerHTML = `<div class="action-panel-head"><h3 class="panel-title">${renderIconHtml("wood")} Aktion B: Schiffbau</h3>${inlineFooterHtml}</div><p class="muted">Alle Schiffe auf deiner Schiffbauleiste sind bereits gebaut.</p>`;
      bindInlineFooter();
      return;
    }
    const slot = app.catalog.board.shipbuildingTrack[p.shipbuildingBuilt];
    const disc = hasPlot(p, "disc_shipbuilding") && !ctx.shipbuildingDiscountUsed ? 1 : 0;
    const cost = Math.max(0, slot.cost - disc);
    const coastalBlocked = slot.shipType === "ponto" && hasCoastalCorbita(st, app.catalog, viewIdx);
    const notEnoughWood = p.resources.wood < cost;
    panel.innerHTML = `
      <div class="action-panel-head">
        <h3 class="panel-title">${renderIconHtml("wood")} Aktion B: Schiffbau — Nächstes Schiff: ${slot.shipType === "ponto" ? "Ponto (ersetzt 1 Corbita → Ostia)" : "Corbita"} (${cost} Holz${slot.reward ? `, +${slot.reward} Bel.` : ""})</h3>
        ${inlineFooterHtml}
      </div>
      ${coastalBlocked
        ? `<p class="muted small" style="margin:0">⚠️ Ponto gesperrt: Du hast noch eine Corbita im Küstenbereich (Ostia / Athene / Caesarea / Carthago).</p>`
        : notEnoughWood
          ? `<p class="muted small" style="margin:0">Du hast aktuell <strong>${p.resources.wood} Holz</strong> (benötigt ${cost}) — tausche Gold oder klicke oben rechts auf „${endBtnLabel}“.</p>`
          : `<p class="muted small" style="margin:0">⛵ Klicke direkt auf einen <strong>grün markierten Wasser-Abschnitt</strong> im Ostia-Hafenplan, um ${slot.shipType === "ponto" ? "das Ponto (ersetzt 1 Corbita → Ostia)" : "die Corbita"} dort einzusetzen.</p>`}
    `;
    bindInlineFooter();
    return;
  }

  // C: Aufträge
  if (ctx.sectorIndex === 2) {
    panel.innerHTML = `<div class="action-panel-head"><h3 class="panel-title">🌾 Aktion C: Aufträge</h3>${inlineFooterHtml}</div>
      <p class="muted small" style="margin:0">Wähle unten in der Auftragsreihe eine oder mehrere Auftragskarten aus. Die Auslage wird erst am Ende der Aktion wieder auf 4 aufgefüllt.</p>`;
    bindInlineFooter();
    return;
  }

  // D: Bauen
  if (ctx.sectorIndex === 3) {
    if (p.constructionBuilt >= app.catalog.board.constructionTrack.length) {
      panel.innerHTML = `<div class="action-panel-head"><h3 class="panel-title">${renderIconHtml("stone")} Aktion D: Bauen</h3>${inlineFooterHtml}</div><p class="muted">Alle Bauscheiben wurden bereits platziert.</p>`;
      bindInlineFooter();
      return;
    }
    const slot = app.catalog.board.constructionTrack[p.constructionBuilt];
    const disc = hasPlot(p, "disc_building") && !ctx.buildingDiscountUsed ? 1 : 0;
    const cost = Math.max(0, slot.cost - disc);
    const buildable = [...Object.values(st.board.startPorts), ...Object.values(st.board.tradePorts)].filter(
      (port) => !port.discs.includes(viewIdx) && hasReachedOrPassed(st, app.catalog, viewIdx, port.nodeId)
    );
    const notEnoughStone = p.resources.stone < cost;
    panel.innerHTML = `
      <div class="action-panel-head">
        <h3 class="panel-title">${renderIconHtml("stone")} Aktion D: Bauen — Kosten: ${cost} Stein${slot.reward ? ` (+${slot.reward} Bel.)` : ""}</h3>
        ${inlineFooterHtml}
      </div>
      ${notEnoughStone
        ? `<p class="muted small" style="margin:0">Du hast aktuell <strong>${p.resources.stone} Stein</strong> (benötigt ${cost}) — tausche Gold oder klicke auf „${endBtnLabel}“.</p>`
        : `<div class="action-controls">
            ${buildable.length === 0
          ? `<span class="muted small">Keine weiteren erreichbaren Häfen frei.</span>`
          : buildable
            .map(
              (port) => {
                const cityName = app.catalog.nodesById[port.nodeId]?.name || port.nodeId;
                return `<button type="button" class="btn btn-sm btn-primary" data-bport="${port.slotId}">
                    ⚓ ${cityName} (${port.tile.desc})
                  </button>`;
              }
            )
            .join("")}
          </div>`}
    `;
    panel.querySelectorAll("[data-bport]").forEach((btn) => {
      btn.addEventListener("click", () => openPlotChoiceModal(btn.getAttribute("data-bport")));
    });
    bindInlineFooter();
    return;
  }

  // E: Handel
  if (ctx.sectorIndex === 4) {
    const ownedTrade = [...Object.values(st.board.startPorts), ...Object.values(st.board.tradePorts)].filter(
      (port) => port.discs.includes(viewIdx) && port.tile.kind === "trade"
    );
    panel.innerHTML = `
      <div class="action-panel-head">
        <h3 class="panel-title">${renderIconHtml("gold")} Aktion E: Handel (Eigene Handelshäfen &amp; Ehrenkarten für 4 Gold)</h3>
        ${inlineFooterHtml}
      </div>
      <div class="action-controls">
        ${ownedTrade
        .map((port) => {
          const used = ctx.tradePortUses[port.slotId] || 0;
          const disabled = p.resources.gold < port.tile.goldCost || used >= port.tile.maxTimes;
          const cityName = app.catalog.nodesById[port.nodeId]?.name || port.nodeId;
          return `<button type="button" class="btn btn-sm btn-primary" data-tport="${port.slotId}" ${disabled ? "disabled" : ""}>
              ${cityName}: ${port.tile.desc} (${used}/${port.tile.maxTimes === 99 ? "∞" : port.tile.maxTimes})
            </button>`;
        })
        .join("")}
      </div>
    `;
    panel.querySelectorAll("[data-tport]").forEach((btn) => {
      btn.addEventListener("click", () => dispatchAction({ type: "trade_port", slotId: btn.getAttribute("data-tport") }));
    });
    bindInlineFooter();
    return;
  }

  // F: Verwaltung
  if (ctx.sectorIndex === 5) {
    if (ctx.adminStep === "choose_side") {
      panel.innerHTML = `
        <h3 class="panel-title">🏛️ Aktion F: Verwaltung — Schritt 1: Nebenaktion wählen (A–D)</h3>
        <div class="action-controls">
          <button type="button" class="btn btn-primary" data-side="0">A. Bewegung</button>
          <button type="button" class="btn btn-primary" data-side="1">B. Schiffbau</button>
          <button type="button" class="btn btn-primary" data-side="2">C. Aufträge</button>
          <button type="button" class="btn btn-primary" data-side="3">D. Bauen</button>
          <button type="button" class="btn btn-ghost" id="btn-skip-side">Überspringen → direkt Mancala</button>
        </div>
      `;
      panel.querySelectorAll("[data-side]").forEach((btn) => {
        btn.addEventListener("click", () => dispatchAction({ type: "admin_choose_side", sideSector: Number(btn.getAttribute("data-side")) }));
      });
      $("btn-skip-side").addEventListener("click", () => dispatchAction({ type: "admin_skip_side" }));
    } else {
      const adminShips = p.sectors[5].corbita + p.sectors[5].ponto;
      const landed = adminShips > 0 ? (5 + adminShips) % 6 : null;
      const landedName = landed !== null ? `${app.catalog.board.sectors[landed].letter}. ${app.catalog.board.sectors[landed].name}` : "—";
      panel.innerHTML = `
        <h3 class="panel-title">🏛️ Aktion F: Verwaltung — Schritt 2: Verwaltungs-Mancala</h3>
        <div class="action-controls">
          <button type="button" class="btn btn-primary" id="btn-run-admin-mancala" ${adminShips <= 0 ? "disabled" : ""}>
            🎡 ${adminShips} Schiff(e) aus Verwaltung verteilen → ${landedName}
          </button>
        </div>
      `;
      $("btn-run-admin-mancala").addEventListener("click", () => {
        app.selectedPontoSteps = [];
        dispatchAction({ type: "admin_run_mancala" });
      });
    }
  }
}

function renderMancalaWheel(viewIdx, localTurn) {
  const st = app.state;
  const p = st.players[viewIdx];
  const canSelect = localTurn && st.phase === "select_sector";
  const inPlacePontos = localTurn && st.phase === "place_pontos" && Boolean(st.pendingMancala);
  /** @type {Map<number, number[]>} */
  const pontoStepsBySector = new Map();
  if (inPlacePontos) {
    const pm = st.pendingMancala;
    for (let step = 0; step < pm.totalSteps; step++) {
      const secId = (pm.startSector + 1 + step) % 6;
      if (!pontoStepsBySector.has(secId)) pontoStepsBySector.set(secId, []);
      pontoStepsBySector.get(secId).push(step);
    }
  }
  const selectedPontoSet = new Set(app.selectedPontoSteps);
  const inShipbuild = localTurn && st.phase === "action_phase" && st.actionCtx?.sectorIndex === 1;
  let shipbuildReady = false;
  let shipbuildIsPonto = false;
  if (inShipbuild && p.shipbuildingBuilt < app.catalog.board.shipbuildingTrack.length) {
    const sbSlot = app.catalog.board.shipbuildingTrack[p.shipbuildingBuilt];
    const sbDisc = hasPlot(p, "disc_shipbuilding") && !st.actionCtx.shipbuildingDiscountUsed ? 1 : 0;
    const sbCost = Math.max(0, sbSlot.cost - sbDisc);
    shipbuildIsPonto = sbSlot.shipType === "ponto";
    const blocked = shipbuildIsPonto && hasCoastalCorbita(st, app.catalog, viewIdx);
    shipbuildReady = !blocked && p.resources.wood >= sbCost;
  }
  const wrap = $("mancala-wheel");

  const cx = 400;
  const cy = 300;
  const rSea = 222;
  const rHub = 58;

  const pt = (r, deg) => {
    const rad = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  };

  let wedgesSvg = "";
  for (let sIdx = 0; sIdx < 6; sIdx++) {
    const def = app.catalog.board.sectors[sIdx];
    const sec = p.sectors[sIdx];
    const total = sec.corbita + sec.ponto;
    const prod = def.resource ? sec.corbita + sec.ponto * 2 : 0;
    const landed = total > 0 ? (sIdx + total) % 6 : null;
    const landedDef = landed !== null ? app.catalog.board.sectors[landed] : null;
    const isActiveAction = st.phase === "action_phase" && st.actionCtx?.sectorIndex === sIdx;
    const clickable = canSelect && total > 0;
    const buildTarget = shipbuildReady && (!shipbuildIsPonto || sec.corbita > 0);
    const sectorPontoSteps = inPlacePontos ? (pontoStepsBySector.get(sIdx) || []) : [];
    const isPontoTarget = sectorPontoSteps.length > 0;
    const chosenPontosHere = sectorPontoSteps.filter((stIdx) => selectedPontoSet.has(stIdx)).length;

    // Exakte Winkel passend zum gemalten Sechseck (-90° = Nordspitze)
    const a1 = -90 + sIdx * 60;
    const a2 = a1 + 60;
    const aMid = a1 + 30;

    const [sx1, sy1] = pt(rSea, a1);
    const [sx2, sy2] = pt(rSea, a2);
    const [hx1, hy1] = pt(rHub, a1);
    const [hx2, hy2] = pt(rHub, a2);

    const seaPts = `${hx1.toFixed(1)},${hy1.toFixed(1)} ${sx1.toFixed(1)},${sy1.toFixed(1)} ${sx2.toFixed(1)},${sy2.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}`;

    // Kai-Label weiter nach außen auf den Kai-Ring, damit im Wasserbecken voller Platz für Schiffe bleibt
    const [dx, dy] = pt(244, aMid);
    const [wx, wy] = pt(132, aMid);

    // 5er-Schiffe (je 5 Corbitae gebündelt) + einzelne Corbitae + Pontos klar voneinander abgegrenzt!
    const fiveCount = Math.floor(sec.corbita / 5);
    const singleCorbita = sec.corbita % 5;
    const shipTokens = [
      ...Array.from({ length: sec.ponto }, () => "ponto"),
      ...Array.from({ length: fiveCount }, () => "corbita5"),
      ...Array.from({ length: singleCorbita }, () => "corbita"),
    ];
    let shipsSvg = "";
    const maxDraw = Math.min(shipTokens.length, 6);
    for (let k = 0; k < maxDraw; k++) {
      const cols = Math.min(3, maxDraw);
      const row = Math.floor(k / 3);
      const colIdx = k % 3;
      const sx = wx + (colIdx - (cols - 1) / 2) * 28;
      const sy = wy + (row - (maxDraw > 3 ? 0.5 : 0)) * 24 - 6;
      const kind = shipTokens[k];
      if (kind === "ponto") {
        // Ponto: Doppelsegel + türkis-weißes "P"-Abzeichen (produziert 2!)
        shipsSvg += `<g transform="translate(${(sx - 14).toFixed(1)},${(sy - 11).toFixed(1)})" filter="url(#shipShadow)">
          <path d="M1 14 L27 14 L22 22 L6 22 Z" fill="${p.color}" stroke="#38bdf8" stroke-width="1.8"/>
          <path d="M14 1 L14 14" stroke="#e0f2fe" stroke-width="1.9"/>
          <path d="M14 1 Q24 6 22 13 L14 13 Z" fill="#e0f2fe"/>
          <path d="M13 4 Q5 7 6 13 L13 13 Z" fill="#bae6fd"/>
          <circle cx="22" cy="5" r="5.5" fill="#0284c7" stroke="#fff" stroke-width="1"/>
          <text x="22" y="8" text-anchor="middle" fill="#fff" font-size="7.5" font-weight="900">P</text>
        </g>`;
      } else if (kind === "corbita5") {
        // 5er-Schiff (5 Corbitae): Breiter goldumrandeter Galeeren-Rumpf + goldenes "5"-Siegel
        shipsSvg += `<g transform="translate(${(sx - 15).toFixed(1)},${(sy - 11).toFixed(1)})" filter="url(#shipShadow)">
          <path d="M1 13 L29 13 L24 22 L6 22 Z" fill="${p.color}" stroke="#facc15" stroke-width="2"/>
          <line x1="6" y1="17.5" x2="24" y2="17.5" stroke="#fef08a" stroke-width="1.2" stroke-dasharray="2.5 2"/>
          <path d="M11 3 L11 13 M19 3 L19 13" stroke="#fef3c7" stroke-width="1.5"/>
          <path d="M11 3 Q16 6 15 12 L11 12 Z" fill="#fef3c7"/>
          <path d="M19 3 Q24 6 23 12 L19 12 Z" fill="#fde68a"/>
          <circle cx="24" cy="5" r="6" fill="#ca8a04" stroke="#fef9c3" stroke-width="1.1"/>
          <text x="24" y="8.2" text-anchor="middle" fill="#1c1502" font-size="8.5" font-weight="900">5</text>
        </g>`;
      } else {
        // Einzelne Corbita
        shipsSvg += `<g transform="translate(${(sx - 11).toFixed(1)},${(sy - 10).toFixed(1)})" filter="url(#shipShadow)">
          <path d="M2 13 L20 13 L16 20 L6 20 Z" fill="${p.color}" stroke="#fff" stroke-width="1.3"/>
          <path d="M11 2 L11 13" stroke="#fef3c7" stroke-width="1.6"/>
          <path d="M11 2 Q18 6 16 12 L11 12 Z" fill="#fef3c7"/>
        </g>`;
      }
    }
    if (shipTokens.length > 6) {
      shipsSvg += `<text x="${wx.toFixed(1)}" y="${(wy + 28).toFixed(1)}" text-anchor="middle" fill="#fef08a" font-size="13" font-weight="900">+${shipTokens.length - 6}</text>`;
    }

    const resVal = def.resource ? p.resources[def.resource] : "—";
    const previewTxt = isPontoTarget
      ? (chosenPontosHere > 0 ? `✓ ${chosenPontosHere}× Ponto` : "Klick: Ponto")
      : (landedDef ? `+${prod} → ${landedDef.letter}` : "");

    wedgesSvg += `
      <g class="hex-wedge${clickable ? " clickable" : ""}${buildTarget ? " build-target" : ""}${isPontoTarget ? " ponto-target" : ""}${chosenPontosHere > 0 ? " ponto-selected" : ""}${isActiveAction ? " active-action" : ""}" data-sector="${sIdx}" data-landed="${landed ?? ""}">
        <polygon class="hex-sea" points="${seaPts}" fill="rgba(10,30,42,0.06)" stroke="${isActiveAction ? "#facc15" : "rgba(254,243,199,0.26)"}" stroke-width="${isActiveAction ? 4.2 : 1.5}"/>
        ${shipsSvg}
        ${previewTxt ? `<rect x="${(wx - 34).toFixed(1)}" y="${(wy + 18).toFixed(1)}" width="68" height="20" rx="10" fill="rgba(7,20,27,0.88)" stroke="rgba(134,239,172,0.55)" stroke-width="1.2"/>
        <text x="${wx.toFixed(1)}" y="${(wy + 32).toFixed(1)}" text-anchor="middle" fill="${clickable ? "#86efac" : "#cbd5e1"}" font-size="11.5" font-weight="800">${previewTxt}</text>` : ""}
        <g transform="translate(${dx.toFixed(1)},${dy.toFixed(1)})">
          <rect x="-56" y="-21" width="112" height="42" rx="10" fill="rgba(9,24,32,0.92)" stroke="${isActiveAction ? "#facc15" : "rgba(250,204,21,0.65)"}" stroke-width="${isActiveAction ? 2.6 : 1.4}"/>
          <text x="0" y="-4" text-anchor="middle" fill="#fef9c3" font-size="11.5" font-weight="800">${def.letter}. ${def.name}</text>
          <g transform="translate(-20, 1)">${renderSvgResInner(def.resource)}</g>
          <text x="6" y="14.5" text-anchor="start" fill="#fde047" font-size="13.5" font-weight="900">${resVal}</text>
        </g>
      </g>
    `;
  }

  // Exakte Original-Anordnung der 8 Bauplätze laut Regelbuch Seite 15:
  // prod_permit_wood liegt exakt auf der Grenze A/B (-30°), prod_wheat_stone exakt auf der Grenze C/D (+90°)!
  const [bABx, bABy] = pt(rSea, -30);
  const [bCDx, bCDy] = pt(rSea, 90);
  const plotCoords = {
    reward_bonus: { x: 245, y: 36, anchor: pt(rSea, -110) },
    start: { x: 555, y: 36, anchor: pt(rSea, -70) },
    prod_permit_wood: { x: 716, y: 126, anchor: [bABx, bABy], isBorder: true },
    disc_shipbuilding: { x: 724, y: 398, anchor: pt(rSea, 16) },
    disc_orders: { x: 696, y: 530, anchor: pt(rSea, 54) },
    prod_wheat_stone: { x: 400, y: 564, anchor: [bCDx, bCDy], isBorder: true },
    disc_building: { x: 104, y: 530, anchor: pt(rSea, 126) },
    gold_exchange: { x: 76, y: 204, anchor: pt(rSea, 172) },
  };

  let plotsSvg = "";
  for (const pl of app.catalog.board.buildingPlots) {
    const pos = plotCoords[pl.id];
    if (!pos) continue;
    const built = p.builtPlots.includes(pl.id);
    plotsSvg += `
      <g class="hex-plot${built ? " built" : ""}" data-tip-title="${escapeHtml(pl.name)}" data-tip-sub="${built ? "Bebaut (Aktiv)" : "Freier Bauplatz (Aktion D)"}" data-tip-body="${escapeHtml(pl.desc)}">
        <g transform="translate(${pos.x},${pos.y})">
          <rect x="-64" y="-23" width="128" height="46" rx="10"
            fill="${built ? "rgba(120, 53, 15, 0.94)" : "rgba(9, 22, 30, 0.88)"}"
            stroke="${built ? "#facc15" : pos.isBorder ? "#60a5fa" : "rgba(254, 243, 199, 0.6)"}"
            stroke-width="${built ? 2.6 : 1.5}"
            stroke-dasharray="${built ? "none" : "5 3"}"/>
          <text x="0" y="-4" text-anchor="middle" fill="${built ? "#fef08a" : "#f1f5f9"}" font-size="11" font-weight="800">${built ? "🏛️ " : ""}${pl.name}</text>
          <text x="0" y="13" text-anchor="middle" fill="${built ? "#fde68a" : "#93c5fd"}" font-size="10.5" font-weight="700">${pl.short}</text>
        </g>
      </g>
    `;
  }

  wrap.innerHTML = `
    <svg class="hex-harbor-svg" viewBox="0 0 800 600" role="group" aria-label="Ostia-Hafenplan Sechseck mit Original-Bauplätzen">
      <defs>
        <filter id="shipShadow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="1.5" stdDeviation="1.6" flood-color="#000" flood-opacity="0.8"/>
        </filter>
      </defs>
      <image href="./assets/art/ostia-hex-board.jpg?v=5" x="0" y="0" width="800" height="600" preserveAspectRatio="xMidYMid slice"/>
      ${wedgesSvg}
      ${plotsSvg}
    </svg>
    <div id="hex-hover-hint" class="hex-hover-hint muted small">${canSelect ? "Klicke auf einen Wasser-Abschnitt mit Schiff(en), um zu produzieren & zu verteilen." : "Übersicht deiner Schiffe, Ressourcen & 8 Bauplätze (Original-Anordnung, inkl. Grenz-Bauplätze A/B und C/D)."}</div>
  `;

  wrap.querySelectorAll(".hex-wedge.clickable").forEach((el) => {
    const sIdx = Number(el.getAttribute("data-sector"));
    const landed = Number(el.getAttribute("data-landed"));
    el.addEventListener("mouseenter", () => {
      wrap.querySelectorAll(".hex-wedge.landing-preview").forEach((n) => n.classList.remove("landing-preview"));
      const target = wrap.querySelector(`.hex-wedge[data-sector="${landed}"]`);
      if (target) target.classList.add("landing-preview");
      const sDef = app.catalog.board.sectors[sIdx];
      const lDef = app.catalog.board.sectors[landed];
      const sec = p.sectors[sIdx];
      const prod = sDef.resource ? sec.corbita + sec.ponto * 2 : 0;
      const hint = $("hex-hover-hint");
      if (hint) {
        hint.textContent = `Aktiviert ${sDef.letter}. ${sDef.name} (${sDef.resource ? `+${prod} ${sDef.resourceName}` : "0 Res."}) → landet auf ${lDef.letter}. ${lDef.name}!`;
      }
    });
    el.addEventListener("mouseleave", () => {
      wrap.querySelectorAll(".hex-wedge.landing-preview").forEach((n) => n.classList.remove("landing-preview"));
    });
    el.addEventListener("click", () => {
      app.selectedPontoSteps = [];
      dispatchAction({ type: "select_sector", sectorIndex: sIdx });
    });
  });

  wrap.querySelectorAll(".hex-wedge.build-target").forEach((el) => {
    const sIdx = Number(el.getAttribute("data-sector"));
    el.addEventListener("click", () => {
      dispatchAction({ type: "build_ship", targetSector: sIdx });
    });
  });

  if (inPlacePontos) {
    const pm = st.pendingMancala;
    wrap.querySelectorAll(".hex-wedge.ponto-target").forEach((el) => {
      const sIdx = Number(el.getAttribute("data-sector"));
      el.addEventListener("click", () => {
        const stepsHere = pontoStepsBySector.get(sIdx) || [];
        const unselectedHere = stepsHere.find((step) => !selectedPontoSet.has(step));
        if (unselectedHere !== undefined && app.selectedPontoSteps.length < pm.pontoCount) {
          app.selectedPontoSteps.push(unselectedHere);
        } else if (unselectedHere !== undefined && pm.pontoCount === 1) {
          app.selectedPontoSteps = [unselectedHere];
        } else {
          // Alle Ponto-Auswahlen in diesem Sektor wieder abwählen
          app.selectedPontoSteps = app.selectedPontoSteps.filter((step) => !stepsHere.includes(step));
        }
        renderActionPanel(viewIdx, localTurn);
        renderMancalaWheel(viewIdx, localTurn);
      });
    });
  }
}

function renderTracks(viewIdx) {
  const p = app.state.players[viewIdx];
  const bSlots = app.catalog.board.constructionTrack.slice().reverse();
  const sSlots = app.catalog.board.shipbuildingTrack.slice().reverse();
  const maxB = app.catalog.board.constructionTrack.length;
  const maxS = app.catalog.board.shipbuildingTrack.length;

  $("player-tracks").innerHTML = `
    <div class="track-col">
      <h4>${renderIconHtml("stone")} Bauleiste (${p.constructionBuilt}/${maxB})</h4>
      ${bSlots
      .map((sl) => {
        const built = sl.slot < p.constructionBuilt;
        const next = sl.slot === p.constructionBuilt;
        const leftLabel = sl.setupUsed
          ? `<span class="ico-inline">Start</span>`
          : `<span class="ico-inline">#${sl.slot} · ${sl.cost} ${renderIconHtml("stone")}</span>`;
        return `<div class="track-slot${built ? " built" : ""}${next ? " next-slot" : ""}">
            ${leftLabel}
            <span>${built ? "✓ 🏛️" : sl.reward ? `🌿+${sl.reward}` : "○"}</span>
          </div>`;
      })
      .join("")}
    </div>
    <div class="track-col">
      <h4>${renderIconHtml("wood")} Schiffbau (${p.shipbuildingBuilt}/${maxS})</h4>
      ${sSlots
      .map((sl) => {
        const built = sl.slot < p.shipbuildingBuilt;
        const next = sl.slot === p.shipbuildingBuilt;
        const leftLabel = sl.setupUsed
          ? `<span class="ico-inline">⛵C · Start</span>`
          : `<span class="ico-inline">${sl.shipType === "ponto" ? "⛵P" : "⛵C"} · ${sl.cost} ${renderIconHtml("wood")}</span>`;
        return `<div class="track-slot${built ? " built" : ""}${next ? " next-slot" : ""}">
            ${leftLabel}
            <span>${built ? "✓ ⛵" : sl.reward ? `🌿+${sl.reward}` : "○"}</span>
          </div>`;
      })
      .join("")}
    </div>
  `;
}

function renderOrderRow(viewIdx, localTurn) {
  const st = app.state;
  const p = st.players[viewIdx];
  const inOrders = localTurn && st.phase === "action_phase" && st.actionCtx.sectorIndex === 2;
  const disc = inOrders && hasPlot(p, "disc_orders") && !st.actionCtx.ordersDiscountUsed ? 1 : 0;

  $("order-row").innerHTML = st.board.orderRow
    .map((o) => {
      if (!o) {
        return `<div class="order-card order-empty"><span class="muted small">📜 Erfüllt<br/>(wird am Aktionsende aufgefüllt)</span></div>`;
      }
      const wCost = Math.max(0, o.wheatCost - disc);
      const canBase = inOrders && p.resources.wheat >= wCost;
      let canBonus = Boolean(canBase && o.extraCost && o.bonusAmphora > 0);
      if (canBonus) {
        for (const [k, v] of Object.entries(o.extraCost)) {
          const req = Number(v) + (k === "wheat" ? wCost : 0);
          if (p.resources[k] < req) canBonus = false;
        }
      }

      const rewKey = Object.keys(o.reward || {})[0] || "gold";
      const rewVal = o.reward?.[rewKey] ?? 0;
      const extraEntry = o.extraCost ? Object.entries(o.extraCost)[0] : null;
      const rewardIconsHtml = Array.from({ length: rewVal }, () => renderIconHtml(rewKey)).join("");

      const nobleBusts = [
        ...(o.nobles.green ? Array.from({ length: o.nobles.green }, () => `<span class="ord-bust-pill is-green" title="Grüner Adliger (12-SP-Set)">${renderIconHtml("noble_green")}</span>`) : []),
        ...(o.nobles.purple ? Array.from({ length: o.nobles.purple }, () => `<span class="ord-bust-pill is-purple" title="Lila Adliger (12-SP-Set)">${renderIconHtml("noble_purple")}</span>`) : []),
      ].join("");

      return `<article class="order-card ord-theme-${rewKey}${canBase ? " can-fulfill" : ""}">
        <header class="ord-header">
          <div class="ord-crest ord-bar-${rewKey}" title="${resLabel(rewKey)}">${renderIconHtml(rewKey)}</div>
          <div class="ord-amph-medal" title="Basis-Amphoren${o.bonusAmphora ? ` (+${o.bonusAmphora} mit Zusatzkosten)` : ""}">
            ${renderIconHtml("amphora")}
            <span>${o.baseAmphora}${o.bonusAmphora ? `<small>+${o.bonusAmphora}</small>` : ""}</span>
          </div>
        </header>

        <div class="ord-art-frame">
          <div class="ord-art"></div>
          <div class="ord-cost-strip">
            <span class="ord-cost-pill${disc ? " has-discount" : ""}" title="${disc ? `Originalkosten: ${o.wheatCost} Weizen (-1 durch Kornspeicher = ${wCost})` : `Pflichtkosten: ${o.wheatCost} Weizen`}">${renderIconHtml("wheat")}${disc ? `<s class="ord-cost-orig">${o.wheatCost}</s><strong class="ord-cost-disc">${wCost}</strong>` : `<strong>${o.wheatCost}</strong>`}</span>
            ${extraEntry
              ? `<span class="ord-cost-pill is-bonus" title="Optionale Zusatzkosten für +${o.bonusAmphora} Amphore">+${renderIconHtml(extraEntry[0])}<strong>${extraEntry[1]}</strong></span>`
              : ""}
          </div>
          <div class="ord-center-reward" title="Sofort-Belohnung: ${rewVal}× ${resLabel(rewKey)}">
            ${rewardIconsHtml}
          </div>
        </div>

        <div class="ord-body">
          <div class="ord-accent ord-bar-${rewKey}"></div>
          <div class="ord-busts-row">${nobleBusts}</div>
          ${inOrders
            ? `<div class="order-actions">
                <button type="button" class="btn btn-sm btn-primary" data-ord="${o.id}" data-bonus="0" ${!canBase ? "disabled" : ""}>Erfüllen</button>
                ${o.extraCost && o.bonusAmphora > 0
                  ? `<button type="button" class="btn btn-sm btn-primary" data-ord="${o.id}" data-bonus="1" ${!canBonus ? "disabled" : ""}>+ Bonus</button>`
                  : ""}
              </div>`
            : ""}
        </div>
      </article>`;
    })
    .join("");

  $("order-row").querySelectorAll("[data-ord]").forEach((btn) => {
    btn.addEventListener("click", () => {
      dispatchAction({
        type: "fulfill_order",
        orderId: btn.getAttribute("data-ord"),
        payBonus: btn.getAttribute("data-bonus") === "1",
      });
    });
  });
}

function getHonorProgress(st, p, h) {
  let cur = 0;
  if (h.condition === "buildings_track") cur = p.constructionBuilt;
  else if (h.condition === "ships_track") cur = p.shipbuildingBuilt;
  else if (h.condition === "open_sea_ships") {
    cur = p.mapShips.filter((s) => !app.catalog.nodesById[s.nodeId]?.coastal).length;
  } else if (h.condition === "amphorae") cur = p.amphorae;
  else if (h.condition === "reward_level") cur = p.rewardLevel;
  return { cur, req: h.threshold, met: cur >= h.threshold };
}

function renderHonorsRow(viewIdx, localTurn) {
  const st = app.state;
  const p = st.players[viewIdx];
  const inTrade = localTurn && st.phase === "action_phase" && st.actionCtx.sectorIndex === 4;

  const honorCondSymbol = {
    honor_buildings: `<span class="honor-sym-req">🏛️ <strong>≥ 4</strong></span>`,
    honor_ships: `<span class="honor-sym-req">⛵ <strong>≥ 4</strong></span>`,
    honor_voyage: `<span class="honor-sym-req">⛵→🌊 <strong>≥ 2</strong></span>`,
    honor_amphorae: `<span class="honor-sym-req">${renderIconHtml("amphora")} <strong>≥ 4</strong></span>`,
    honor_reward: `<span class="honor-sym-req">${renderIconHtml("reward")} <strong>≥ 5</strong></span>`,
  };

  $("honors-row").innerHTML = app.catalog.tiles.honors
    .map((h) => {
      const avail = st.board.honorsAvailable.includes(h.id);
      const owner = st.players.find((pl) => pl.honors.includes(h.id));
      const prog = getHonorProgress(st, p, h);
      const eligible = avail && inTrade && p.resources.gold >= 4 && meetsHonorCondition(st, app.catalog, viewIdx, h.id);
      return `<article class="honor-card${eligible ? " eligible" : ""}${!avail ? " claimed" : ""}" title="${h.name}: ${h.desc}">
        <div class="honor-body">
          <div class="honor-sp-coin" title="12 Siegpunkte">
            <span>12</span>
            <small>SP</small>
          </div>
          <div class="honor-cond-box">
            ${honorCondSymbol[h.id] || ""}
            <span class="honor-progress${prog.met ? " met" : ""}">${prog.met ? "✓" : `${prog.cur} / ${prog.req}`}</span>
          </div>
        </div>
        <div class="honor-footer">
          ${!avail && owner
          ? `<span class="honor-owner" style="border-color:${owner.color};color:${owner.color}">✓ ${escapeHtml(owner.name)}</span>`
          : eligible
            ? `<button type="button" class="btn btn-sm btn-primary honor-claim-btn" data-honor="${h.id}">${renderIconHtml("gold")} 4 → 🏅</button>`
            : `<span class="honor-cost-seal">${renderIconHtml("gold")} <strong>4</strong></span>`}
        </div>
      </article>`;
    })
    .join("");

  $("honors-row").querySelectorAll("[data-honor]").forEach((btn) => {
    btn.addEventListener("click", () => dispatchAction({ type: "claim_honor", honorId: btn.getAttribute("data-honor") }));
  });
}

function renderOpponents() {
  const st = app.state;
  $("opponents-area").innerHTML = st.players
    .map((pl) => {
      const sc = scorePlayer(st, app.catalog, pl.index);
      const active = pl.index === st.currentPlayer && st.phase !== "game_over";
      return `<div class="opp-card${active ? " active-turn" : ""}">
        <div class="opp-head">
          <span><span class="color-dot" style="background:${pl.color}"></span> <strong>${escapeHtml(pl.name)}</strong> ${active ? "⚡" : ""}</span>
          <span class="badge badge-accent">★ ${sc.total} SP</span>
        </div>
        <div class="row-gap">${["permit", "wood", "wheat", "stone", "gold"].map((k) => renderResPill(k, pl.resources[k])).join("")}</div>
        <div class="muted small">🌿 Bel. ${pl.rewardLevel} · 🏛️ ${pl.constructionBuilt}/${app.catalog.board.constructionTrack.length} · ⛵ ${pl.shipbuildingBuilt}/${app.catalog.board.shipbuildingTrack.length} · 🏺 ${pl.amphorae} · Sets: ${sc.sets} · 🏅 ${pl.honors.length}</div>
      </div>`;
    })
    .join("");
}

function renderLog() {
  $("event-log").innerHTML = app.state.log
    .map((entry) => `<li><span class="muted small">[R${entry.turn}]</span> ${escapeHtml(entry.text)}</li>`)
    .join("");
}

// ── Modals ───────────────────────────────────────────────────────────────────
function initiateShipMove(shipId, path) {
  const st = app.state;
  const p = st.players[getPerspectivePlayerIdx()];
  const ship = p.mapShips.find((s) => s.id === shipId);
  if (!ship || !Array.isArray(path) || path.length === 0) return;

  // Prüfen, ob auf einer der überquerten Kanten 2 verschiedene offene Entdeckungs-/Tiermarker liegen
  const choiceEdges = [];
  let cur = ship.nodeId;
  for (const nextId of path) {
    const edgeDiscs = Object.values(st.board.discoveries).filter(
      (d) => d.from === cur && d.to === nextId && d.claimedBy === null
    );
    if (edgeDiscs.length >= 2) {
      const distinctLabels = new Set(edgeDiscs.map((d) => d.tile.label));
      if (distinctLabels.size >= 2) {
        choiceEdges.push({ from: cur, to: nextId, edgeKey: `${cur}->${nextId}`, discs: edgeDiscs });
      }
    }
    cur = nextId;
  }

  if (choiceEdges.length === 0) {
    dispatchAction({ type: "move_ship", shipId, path });
    return;
  }
  openDiscoveryChoiceModal(shipId, path, choiceEdges, 0, {});
}

function renderDiscoveryTileChoiceHtml(tile) {
  const parts = [];
  if (tile.gold > 0) parts.push(`${tile.gold} ${renderIconHtml("gold")}`);
  if (tile.wild > 0) parts.push(renderIconHtml("wild"));
  if (tile.exotic > 0) parts.push(renderIconHtml("exotic"));
  if (tile.reward > 0) parts.push(`+${tile.reward} ${renderIconHtml("reward")}`);
  return `${parts.join(" ")} <strong>${escapeHtml(tile.label)}</strong>`;
}

function openDiscoveryChoiceModal(shipId, path, choiceEdges, stepIdx, chosenMap) {
  const edge = choiceEdges[stepIdx];
  const fromName = app.catalog.nodesById[edge.from]?.name || edge.from;
  const toName = app.catalog.nodesById[edge.to]?.name || edge.to;

  $("choice-title").innerHTML = `${renderIconHtml("wild")} Tiermarker wählen${choiceEdges.length > 1 ? ` (${stepIdx + 1}/${choiceEdges.length})` : ""}`;
  $("choice-desc").textContent = `Auf dem Abschnitt ${fromName} → ${toName} liegen mehrere Marker. Welchen möchtest du einsammeln?`;
  $("choice-body").innerHTML = edge.discs
    .map(
      (d) => `<button type="button" class="btn btn-primary" style="display:flex;align-items:center;justify-content:center;gap:8px;padding:10px 14px;" data-pick-disc="${d.id}">
        ${renderDiscoveryTileChoiceHtml(d.tile)}
      </button>`
    )
    .join("");
  $("choice-actions").innerHTML = "";
  $("choice-overlay").hidden = false;

  $("choice-body").querySelectorAll("[data-pick-disc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextChosen = { ...chosenMap, [edge.edgeKey]: btn.getAttribute("data-pick-disc") };
      if (stepIdx + 1 < choiceEdges.length) {
        openDiscoveryChoiceModal(shipId, path, choiceEdges, stepIdx + 1, nextChosen);
      } else {
        closeChoiceModal();
        dispatchAction({ type: "move_ship", shipId, path, discoveryChoices: nextChosen });
      }
    });
  });
}

function openPlotChoiceModal(portSlotId) {
  const st = app.state;
  const p = st.players[getPerspectivePlayerIdx()];
  const port = st.board.startPorts[portSlotId] || st.board.tradePorts[portSlotId];
  const cityName = app.catalog.nodesById[port.nodeId]?.name || port.nodeId;
  const freePlots = app.catalog.board.buildingPlots.filter((pl) => !p.builtPlots.includes(pl.id));

  $("choice-title").innerHTML = `${renderIconHtml("stone")} Bauen in ${cityName}`;
  $("choice-desc").textContent = `${port.tile.desc} — Wähle jetzt einen freien Bauplatz auf deinem Ostia-Hafenplan für das Gebäude:`;
  $("choice-body").innerHTML = freePlots
    .map(
      (pl) => `<button type="button" class="btn" style="text-align:left" data-pick-plot="${pl.id}">
        <strong>${pl.name}</strong> — <span class="muted small">${pl.desc}</span>
      </button>`
    )
    .join("");
  $("choice-actions").innerHTML = "";
  $("choice-overlay").hidden = false;

  $("choice-body").querySelectorAll("[data-pick-plot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const plotId = btn.getAttribute("data-pick-plot");
      closeChoiceModal();
      dispatchAction({ type: "build_port", slotId: portSlotId, plotId });
    });
  });
}

function openFreeExchangeModal() {
  const p = app.state.players[getPerspectivePlayerIdx()];
  const cost = hasPlot(p, "gold_exchange") ? 2 : 3;
  $("choice-title").innerHTML = `${renderIconHtml("gold")} Freie Aktion: ${cost} Gold → 1 Ressource`;
  $("choice-desc").textContent = "Jederzeit während deiner Aktionsphase nutzbar.";
  $("choice-body").innerHTML = ["permit", "wood", "wheat", "stone"]
    .map(
      (k) => `<button type="button" class="btn btn-primary" data-exch="${k}" ${p.resources.gold < cost ? "disabled" : ""}>
        ${renderIconHtml(k)} +1 ${resLabel(k)} (für ${cost} Gold)
      </button>`
    )
    .join("");
  $("choice-actions").innerHTML = "";
  $("choice-overlay").hidden = false;

  $("choice-body").querySelectorAll("[data-exch]").forEach((btn) => {
    btn.addEventListener("click", () => {
      closeChoiceModal();
      dispatchAction({ type: "free_exchange", resource: btn.getAttribute("data-exch") });
    });
  });
}

function openNodeInfoModal(node) {
  const st = app.state;
  const portIds = [...(node.startPorts || []), ...(node.tradePorts || [])];
  const lines = [];
  if (node.kind === "transit") {
    const tr = st.board.transits[node.transitSlot]?.tile;
    lines.push(`<p><strong>Transitfeld:</strong> ${tr?.label || "—"} (erhältst du, wenn dein Schiff hier seine Bewegung beendet).</p>`);
  }
  if (node.kind === "destination") {
    const dest = st.board.destinations[node.destSlot];
    lines.push(`<p><strong>Zielfeld:</strong> ${dest.tile.desc}</p>`);
  }
  for (const pid of portIds) {
    const port = st.board.startPorts[pid] || st.board.tradePorts[pid];
    if (!port) continue;
    const owners = port.discs.map((i) => st.players[i].name).join(", ") || "noch frei";
    lines.push(`<div class="plot-card"><strong>⚓ ${node.name}</strong><span>${port.tile.desc}</span><span>Bauscheiben: ${owners}</span></div>`);
  }
  $("choice-title").textContent = `${node.name}${node.coastal ? " (Küstenbereich)" : ""}`;
  $("choice-desc").textContent = lines.length ? "Details zu diesem Ort auf dem Mittelmeer-Spielplan:" : "Wegpunkt auf dem Mittelmeer.";
  $("choice-body").innerHTML = lines.join("");
  $("choice-actions").innerHTML = `<button type="button" class="btn btn-primary" id="btn-ok-info">Schließen</button>`;
  $("choice-overlay").hidden = false;
  $("btn-ok-info").addEventListener("click", closeChoiceModal);
}

function openIconGlossaryModal() {
  $("choice-title").textContent = "🔎 Icon-Glossar — Alle Symbole";
  $("choice-desc").textContent = "Eindeutige Erklärung aller Ressourcen-, Schiffs-, Karten- und Spielplan-Symbole in Hafenspiel:";
  $("choice-body").innerHTML = ICON_GLOSSARY.map(
    (sec) => `
      <div class="glossary-group">
        <h4 class="glossary-group-title">${sec.group}</h4>
        <div class="glossary-list">
          ${sec.items
        .map(
          (it) => `<div class="glossary-item">
                <span class="glossary-ico">${it.iconHtml || it.icon}</span>
                <div><strong>${it.name}</strong><div class="muted small">${it.desc}</div></div>
              </div>`
        )
        .join("")}
        </div>
      </div>
    `
  ).join("");
  $("choice-actions").innerHTML = `<button type="button" class="btn btn-primary" id="btn-ok-icongloss">Schließen</button>`;
  $("choice-overlay").hidden = false;
  $("btn-ok-icongloss").addEventListener("click", closeChoiceModal);
}

function openGlossaryModal() {
  $("choice-title").textContent = "📖 Hafenspiel — Kurzregeln (Portus)";
  $("choice-desc").textContent = "Ablauf, Aktionen A–F und Wertung im Überblick:";
  $("choice-body").innerHTML = `
    <div class="plot-card"><strong>1. Mancala-Zug</strong><span>Wähle 1 Abschnitt mit Schiff(en) → produziere dessen Ressource (Corbita = 1, Ponto = 2; Verwaltung = 0) → verteile alle Schiffe im Uhrzeigersinn → führe die Aktion des Ziel-Abschnitts aus.</span></div>
    <div class="plot-card"><strong>A. Bewegung (📜)</strong><span>1–6 Schritte kosten 0/2/4/6/10/15 Genehmigungen. Jede eigene Corbita fährt zu einem anderen Ziel (max. 2 über Athen). Entdeckungen beim Überqueren, Transit bei Halt.</span></div>
    <div class="plot-card"><strong>B. Schiffbau (${renderIconHtml("wood")})</strong><span>Von unten nach oben bauen. Ponto ersetzt 1 Corbita auf dem Hafenplan (diese geht nach Ostia), aber nur wenn keine eigene Corbita mehr im Küstenbereich liegt!</span></div>
    <div class="plot-card"><strong>C. Aufträge (${renderIconHtml("wheat")})</strong><span>Auftrag mit Weizen (+ optional Bonus-Kosten) erfüllen → Amphoren, Sofort-Belohnung & Adligen-Symbole sichern.</span></div>
    <div class="plot-card"><strong>D. Bauen (${renderIconHtml("stone")})</strong><span>Bauscheibe auf erreichten Handelshafen setzen (Mitspieler dort erhalten +1 Gold) & Gebäude auf freien Bauplatz legen.</span></div>
    <div class="plot-card"><strong>E. Handel (${renderIconHtml("gold")})</strong><span>Eigene Handelshäfen mit Gold nutzen und/oder Ehrenkarten für je 4 Gold (12 SP) sichern.</span></div>
    <div class="plot-card"><strong>F. Verwaltung (🏛️)</strong><span>Erst Nebenaktion (A–D), danach alle Schiffe aus Verwaltung per Mancala verteilen und Zielaktion ausführen!</span></div>
    <div class="plot-card"><strong>Spielende &amp; Wertung</strong><span>Ausgelöst bei Belohnung 12, 3 Schiffen auf Zielen, leerer Bau-/Schiffbauleiste oder leerem Amphoren-Vorrat. Wertung: Belohnungsleiste × (Gebäude, Schiffe, Amphoren) + 12 SP je 4er-Set (🦁🐴🟢🟣) + Handelshäfen + Zielfelder + Ehrenkarten (12 SP).</span></div>
  `;
  $("choice-actions").innerHTML = `<button type="button" class="btn btn-primary" id="btn-ok-gloss">Verstanden</button>`;
  $("choice-overlay").hidden = false;
  $("btn-ok-gloss").addEventListener("click", closeChoiceModal);
}

function closeChoiceModal() {
  $("choice-overlay").hidden = true;
}

function renderResultModal() {
  const st = app.state;
  const rows = st.finalScores || [];
  $("result-title").textContent = `🏆 ${rows[0]?.name || "Spielende"} gewinnt!`;
  $("result-subtitle").textContent = st.endTriggerReason ? `Auslöser: ${st.endTriggerReason}` : "Endwertung";
  $("result-table-wrap").innerHTML = `
    <table class="result-table">
      <thead>
        <tr>
          <th>Familie</th>
          <th>🏛️ Geb.</th>
          <th>⛵ Schiffe</th>
          <th>🏺 Amph.</th>
          <th>🎭 Sets</th>
          <th>⚓ Häfen</th>
          <th>🏆 Ziele</th>
          <th>🏅 Ehre</th>
          <th>Gesamt</th>
        </tr>
      </thead>
      <tbody>
        ${rows
      .map(
        (r) => `<tr>
              <td><span class="color-dot" style="background:${r.color}"></span> <strong>${escapeHtml(r.name)}</strong></td>
              <td>${r.buildingPoints}</td>
              <td>${r.shipPoints}</td>
              <td>${r.amphoraPoints}</td>
              <td>${r.setPoints}</td>
              <td>${r.tradePortPoints}</td>
              <td>${r.destinationPoints}</td>
              <td>${r.honorPoints}</td>
              <td><strong>${r.total} SP</strong></td>
            </tr>`
      )
      .join("")}
      </tbody>
    </table>
  `;
  $("result-actions").innerHTML = `
    <button type="button" class="btn btn-ghost" id="btn-res-close">Brett inspizieren</button>
    <button type="button" class="btn btn-primary" id="btn-res-new">Neue Partie</button>
  `;
  $("result-overlay").hidden = false;
  $("btn-res-close").addEventListener("click", () => {
    app.resultDismissed = true;
    $("result-overlay").hidden = true;
  });
  $("btn-res-new").addEventListener("click", () => $("btn-new-game").click());
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

init();
