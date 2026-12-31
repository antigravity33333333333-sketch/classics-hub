// @ts-check
/**
 * Spielbare Browser-UI für Eichental (2–4 Spieler, lokal gegen Bots + Multiplayer via BroadcastChannel).
 * Rendert ausschließlich aus `PlayerObservation` — keine eigene Regellogik.
 */

import { createBrowserAiManager } from "../src/ai/browserTrainer.js";
import { createLinearTdBot } from "../src/ai/linearTdBot.js";
import { createLookaheadBot } from "../src/ai/lookaheadBot.js";
import { createHeuristicBot } from "../src/bots/heuristicBot.js";
import { createRandomBot } from "../src/bots/randomBot.js";
import { BASIC_LOCATIONS, JOURNEY_LOCATIONS } from "../src/engine/board.js";
import { loadCatalogFromUrls } from "../src/engine/catalog.js";
import { applyAction, createGame } from "../src/engine/engine.js";
import { createClientController, createHostController } from "../src/network/HostLogic.js";
import {
  createBroadcastChannelBridge,
  generateRoomCode,
  isBroadcastChannelSupported,
  normalizeRoomCode,
} from "../src/network/SocketBridge.js";
import { buildObservation } from "../src/observations/builder.js";
import { getUsedCitySpaces } from "../src/engine/state.js";
import { ALL_RESOURCES, ActionType, ChoiceType, EventType, GamePhase, Season } from "../src/types.js";
import { buildCardSymbolEffect, buildSpecialEventSymbolEffect } from "../src/ui/cardSymbols.js";
import { createIcon, getCardArtPath } from "../src/ui/icons.js";
import { createSoundManager } from "../src/ui/SoundManager.js";

const RES_TITLES = {
  zweige: "Zweige",
  harz: "Harz",
  kiesel: "Kiesel",
  beeren: "Beeren",
};
const SEASON_LABELS = {
  [Season.WINTER]: "Winter",
  [Season.SPRING]: "Frühling",
  [Season.SUMMER]: "Sommer",
  [Season.AUTUMN]: "Herbst",
};
const DEFAULT_NAMES = ["Du", "Mira", "Bram", "Lina"];

/** Baut eine kompakte Icon-Zeile z. B. für Kosten oder Belohnungen. */
function buildIconRow(items) {
  const row = make("span", "reward-row");
  for (const entry of items) {
    if (entry.text) {
      row.appendChild(make("span", "muted small", entry.text));
      continue;
    }
    const item = make("span", "reward-item");
    if (entry.title) item.title = entry.title;
    if (entry.prefix) item.appendChild(make("span", "", entry.prefix));
    if (entry.amount !== undefined) item.appendChild(make("span", "", String(entry.amount)));
    if (entry.icon) item.appendChild(createIcon(entry.icon));
    row.appendChild(item);
  }
  return row;
}

/** Baut eine Icon-Leiste für ein Ressourcen-Objekt (`{ zweige, harz, kiesel, beeren }`). */
function buildResourceIcons(pool) {
  const items = [];
  for (const r of ALL_RESOURCES) {
    const amt = pool?.[r] ?? 0;
    if (amt > 0) items.push({ amount: amt, icon: r, title: RES_TITLES[r] });
  }
  if (items.length === 0) items.push({ text: "0" });
  return buildIconRow(items);
}

/** Icon-Zusammenfassung für die 11 Zusatzorte. */
function getForestRewardItems(forestCardId) {
  const map = {
    forest_01_kopiere_einfachen_ort: [{ text: "Kopie Ort +" }, { amount: 1, icon: "card", title: "Karte" }],
    forest_02_wiese_zwei_karten_rabatt: [{ amount: 2, icon: "card", title: "Wiese" }, { text: "(-1" }, { icon: "any_resource", title: "Rabatt" }, { text: ")" }],
    forest_03_drei_beeren: [{ amount: 3, icon: "beeren", title: "Beeren" }],
    forest_04_abwerfen_fuer_ressourcen: [{ prefix: "≤3", icon: "card_discard", title: "Handkarten abwerfen" }, { text: "→" }, { prefix: "1", icon: "any_resource", title: "Beliebige Ressource" }],
    forest_05_zwei_karten_eine_ressource: [{ amount: 2, icon: "card", title: "Karten ziehen" }, { amount: 1, icon: "any_resource", title: "Beliebige Ressource" }],
    forest_06_zwei_beliebige_ressourcen: [{ amount: 2, icon: "any_resource", title: "Beliebige Ressourcen" }],
    forest_07_zwei_beeren_eine_karte: [{ amount: 2, icon: "beeren", title: "Beeren" }, { amount: 1, icon: "card", title: "Karte ziehen" }],
    forest_08_abwerfen_und_doppelt_ziehen: [{ prefix: "X", icon: "card_discard", title: "Handkarten abwerfen" }, { text: "→" }, { prefix: "2×", icon: "card", title: "Karten ziehen" }],
    forest_09_zweig_harz_beere: [{ amount: 1, icon: "zweige", title: "Zweig" }, { amount: 1, icon: "harz", title: "Harz" }, { amount: 1, icon: "beeren", title: "Beere" }],
    forest_10_zwei_harz_ein_zweig: [{ amount: 2, icon: "harz", title: "Harz" }, { amount: 1, icon: "zweige", title: "Zweig" }],
    forest_11_drei_karten_ein_kiesel: [{ amount: 3, icon: "card", title: "Karten" }, { amount: 1, icon: "kiesel", title: "Kiesel" }],
  };
  return map[forestCardId] ?? [];
}

const sound = createSoundManager();
const aiManager = createBrowserAiManager();

const app = {
  catalog: null,
  mode: "local", // "local" | "mp_host" | "mp_client"
  seats: [],
  botSpeedMs: 480,
  gameSeed: "",
  state: null,
  bots: [],
  humanTrajectories: {},
  aiLearnedForMatch: false,
  resultDismissed: false,
  undoStack: [],
  botTimer: null,
  toastTimer: null,
  logs: [],
  mpHost: null,
  mpClient: null,
  mpLobby: null,
  mpObs: null,
  mpMyId: null,
  choiceOpenForKey: null,
};

/** @param {string} id */
const el = (id) => document.getElementById(id);
/** @param {string} tag @param {string} [cls] @param {string} [text] */
function make(tag, cls = "", text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function formatCostShort(cost) {
  if (!cost) return "–";
  const parts = [];
  for (const r of ALL_RESOURCES) {
    if ((cost[r] ?? 0) > 0) parts.push(`${cost[r]} ${RES_TITLES[r]}`);
  }
  return parts.length ? parts.join(", ") : "0";
}

function initBrowserApp() {
  const dom = {
    setupScreen: el("setup-screen"),
    gameScreen: el("game-screen"),
    hudInfo: el("hud-info"),
    hudTurn: el("hud-turn"),
    hudDeck: el("hud-deck"),
    hudDiscard: el("hud-discard"),
    btnAiMonitor: el("btn-ai-monitor"),
    btnGlossary: el("btn-glossary"),
    btnSound: el("btn-toggle-sound"),
    btnLog: el("btn-toggle-log"),
    btnNewGame: el("btn-new-game"),
    tabLocal: el("tab-local"),
    tabMp: el("tab-mp"),
    localPanel: el("setup-local-panel"),
    mpPanel: el("setup-mp-panel"),
    playerCount: /** @type {HTMLSelectElement} */ (el("setup-player-count")),
    botSpeed: /** @type {HTMLSelectElement} */ (el("setup-bot-speed")),
    seedInput: /** @type {HTMLInputElement} */ (el("setup-seed")),
    seatsWrap: el("setup-seats"),
    btnStart: el("btn-start-game"),
    mpEntry: el("mp-entry"),
    mpLobby: el("mp-lobby"),
    mpName: /** @type {HTMLInputElement} */ (el("mp-name")),
    mpBotSpeed: /** @type {HTMLSelectElement} */ (el("mp-bot-speed")),
    mpRoomInput: /** @type {HTMLInputElement} */ (el("mp-room-input")),
    btnMpHost: el("btn-mp-host"),
    btnMpJoin: el("btn-mp-join"),
    mpRoomCode: el("mp-room-code"),
    btnMpCopy: el("btn-mp-copy"),
    btnMpLeave: el("btn-mp-leave"),
    mpSeatList: el("mp-seat-list"),
    mpHostControls: el("mp-host-controls"),
    btnMpAddHeur: el("btn-mp-add-heur"),
    btnMpAddRand: el("btn-mp-add-rand"),
    btnMpStart: /** @type {HTMLButtonElement} */ (el("btn-mp-start")),
    mpClientWait: el("mp-client-wait"),
    selfTitle: el("self-title"),
    selfSeason: el("self-season"),
    selfWorkers: el("self-workers"),
    selfCityCap: el("self-city-cap"),
    selfHandCap: el("self-hand-cap"),
    selfResources: el("self-resources"),
    btnSeasonAction: /** @type {HTMLButtonElement} */ (el("btn-season-action")),
    turnBanner: el("turn-banner"),
    boardDeckCount: el("board-deck-count"),
    boardDiscardCount: el("board-discard-count"),
    basicLocs: el("basic-locations"),
    forestLeft: el("forest-left"),
    forestRight: el("forest-right"),
    btnHaven: /** @type {HTMLButtonElement} */ (el("btn-haven")),
    havenReward: el("haven-reward"),
    havenWorkers: el("haven-workers"),
    journeyLocs: el("journey-locations"),
    basicEventsRiver: el("basic-events-river"),
    specialEventsLeft: el("special-events-left"),
    specialEventsRight: el("special-events-right"),
    meadowArea: el("meadow-area"),
    selfCity: el("self-city"),
    selfHand: el("self-hand"),
    opponentsArea: el("opponents-area"),
    logPanel: el("log-panel"),
    btnCloseLog: el("btn-close-log"),
    eventLog: el("event-log"),
    choiceOverlay: el("choice-overlay"),
    choiceTitle: el("choice-title"),
    choiceDesc: el("choice-desc"),
    choiceBody: el("choice-body"),
    choiceActions: el("choice-actions"),
    btnChoiceCancel: el("btn-choice-cancel"),
    resultOverlay: el("result-overlay"),
    resultTitle: el("result-title"),
    resultSubtitle: el("result-subtitle"),
    resultTableWrap: el("result-table-wrap"),
    resultActions: el("result-actions"),
    toast: el("toast"),
  };

  function showToast(msg) {
    clearTimeout(app.toastTimer);
    dom.toast.textContent = msg;
    dom.toast.hidden = false;
    app.toastTimer = setTimeout(() => { dom.toast.hidden = true; }, 2600);
  }

  // --- Einheitlicher Eichental-Hover-Tooltip für alle Felder & Karten (auch bei disabled-Buttons) ---
  const hoverTipEl = make("div", "ev-hover-tooltip");
  hoverTipEl.hidden = true;
  const hoverTipTitle = make("strong", "ev-hover-tip-title");
  const hoverTipSub = make("div", "ev-hover-tip-sub");
  const hoverTipBody = make("p", "ev-hover-tip-body");
  hoverTipEl.append(hoverTipTitle, hoverTipSub, hoverTipBody);
  document.body.appendChild(hoverTipEl);

  let activeTipTarget = null;
  function attachHoverTip(node, { title, sub = "", body }) {
    if (!node || !body) return;
    node.dataset.tipTitle = title ?? "";
    node.dataset.tipSub = sub ?? "";
    node.dataset.tipBody = body;
    node.removeAttribute("title");
  }
  function hideHoverTip() {
    activeTipTarget = null;
    hoverTipEl.hidden = true;
  }
  function positionHoverTip(clientX, clientY) {
    const pad = 14;
    const rect = hoverTipEl.getBoundingClientRect();
    let left = clientX + pad;
    let top = clientY + pad;
    if (left + rect.width > window.innerWidth - 10) {
      left = Math.max(10, clientX - rect.width - pad);
    }
    if (top + rect.height > window.innerHeight - 10) {
      top = Math.max(10, clientY - rect.height - pad);
    }
    hoverTipEl.style.left = `${left}px`;
    hoverTipEl.style.top = `${top}px`;
  }
  document.addEventListener("pointermove", (e) => {
    const stack = document.elementsFromPoint(e.clientX, e.clientY);
    let found = null;
    for (const node of stack) {
      if (node instanceof HTMLElement && node.dataset?.tipBody) {
        found = node;
        break;
      }
    }
    if (!found) {
      if (activeTipTarget) hideHoverTip();
      return;
    }
    if (found !== activeTipTarget) {
      activeTipTarget = found;
      hoverTipTitle.textContent = found.dataset.tipTitle || "";
      hoverTipTitle.hidden = !hoverTipTitle.textContent;
      hoverTipSub.textContent = found.dataset.tipSub || "";
      hoverTipSub.hidden = !hoverTipSub.textContent;
      hoverTipBody.textContent = found.dataset.tipBody || "";
      hoverTipEl.hidden = false;
    }
    positionHoverTip(e.clientX, e.clientY);
  });
  document.addEventListener("pointerdown", hideHoverTip);
  window.addEventListener("scroll", hideHoverTip, true);
  window.addEventListener("blur", hideHoverTip);

  function clearBotTimer() {
    if (app.botTimer !== null) {
      clearTimeout(app.botTimer);
      app.botTimer = null;
    }
  }

  function playerName(id) {
    return app.seats[id]?.name ?? `Spieler ${id + 1}`;
  }

  function isHuman(id) {
    if (app.mode !== "local") return app.mpLobby?.seats[id]?.controller === "human";
    return app.seats[id]?.controller === "human";
  }

  function isSoloVsBots() {
    if (app.mode !== "local") return false;
    const humanCount = app.seats.filter((s) => s.controller === "human").length;
    return humanCount === 1 && app.seats.length >= 2;
  }

  // Dynamischer "↩️ Zurück"-Button in der fixierten Spielerleiste (nur im Spiel gegen Bots sichtbar)
  const btnUndo = make("button", "btn btn-ghost btn-sm", "↩️ Zurück");
  btnUndo.type = "button";
  btnUndo.id = "btn-undo-move";
  btnUndo.hidden = true;
  btnUndo.title = "Letzten eigenen Zug rückgängig machen (nur im Spiel gegen Bots)";
  if (dom.btnSeasonAction?.parentElement) {
    dom.btnSeasonAction.parentElement.insertBefore(btnUndo, dom.btnSeasonAction);
  }

  function performUndo() {
    if (!isSoloVsBots() || app.undoStack.length === 0) return;
    clearBotTimer();
    const snap = app.undoStack.pop();
    app.state = snap.state;
    app.logs = snap.logs;
    app.resultDismissed = false;
    dom.resultOverlay.hidden = true;
    dom.choiceOverlay.hidden = true;
    app.choiceOpenForKey = null;
    if (snap.stateTrajLens) {
      for (const [seatKey, len] of Object.entries(snap.stateTrajLens)) {
        if (Array.isArray(app.humanTrajectories[seatKey])) {
          app.humanTrajectories[seatKey].length = len;
        }
      }
    }
    render();
    showToast("↩️ Zug rückgängig gemacht.");
  }
  btnUndo.addEventListener("click", performUndo);

  function getViewerId() {
    if (app.mode === "mp_host") return 0;
    if (app.mode === "mp_client") return app.mpMyId ?? 0;
    const firstHuman = app.seats.findIndex((s) => s.controller === "human");
    if (firstHuman === -1) return 0;
    const acting =
      app.state?.pendingChoice !== null
        ? app.state?.pendingChoice.playerId
        : app.state?.currentPlayer;
    if (acting !== undefined && isHuman(acting)) return acting;
    return firstHuman;
  }

  function getObs() {
    if (app.mode !== "local") return app.mpObs;
    if (!app.state || !app.catalog) return null;
    return buildObservation(app.state, getViewerId(), app.catalog);
  }

  function formatWorkerSpotLabel(p) {
    if (p.locationId) {
      const bl = BASIC_LOCATIONS.find((b) => b.id === p.locationId);
      return bl ? bl.name : p.locationId;
    }
    if (p.forestCardId) {
      const fDef = app.catalog?.forestById.get(p.forestCardId);
      return `Zusatzort „${fDef?.name ?? p.forestCardId}“`;
    }
    if (p.zone === "haven") return "Das Lagerfeuer";
    if (p.journeyId) {
      const pts = String(p.journeyId).split("_")[1] ?? "";
      return `Besuchsort (${pts} ⭐)`;
    }
    if (p.cardId) {
      const cDef = app.catalog?.cardsById.get(p.cardId);
      const ownerTag =
        p.ownerPlayerId != null && p.ownerPlayerId !== p.playerId
          ? ` (Stadt von ${playerName(p.ownerPlayerId)})`
          : "";
      return `${cDef?.name ?? p.cardId}${ownerTag}`;
    }
    return p.zone ?? "Ort";
  }

  function formatDeltaList(resDiff, cardDiff, tokDiff, cardTokDiff) {
    const parts = [];
    for (const r of ALL_RESOURCES) {
      const d = resDiff[r] ?? 0;
      if (d !== 0) parts.push(`${d > 0 ? "+" : ""}${d} ${RES_TITLES[r]}`);
    }
    if (cardDiff !== 0) {
      parts.push(`${cardDiff > 0 ? "+" : ""}${cardDiff} ${Math.abs(cardDiff) === 1 ? "Karte" : "Karten"}`);
    }
    if (tokDiff !== 0) {
      parts.push(`${tokDiff > 0 ? "+" : ""}${tokDiff} ⭐`);
    }
    if (cardTokDiff !== 0) {
      parts.push(`${cardTokDiff > 0 ? "+" : ""}${cardTokDiff} ⭐ (Karte)`);
    }
    return parts.join(", ");
  }

  function snapshotPlayersForLog(state) {
    return state.players.map((p) => ({
      playerId: p.playerId,
      resources: { ...p.resources },
      handCount: p.hand.length,
      pointTokens: p.pointTokens,
      cardTokens: p.city.reduce((s, c) => s + (c.pointTokens ?? 0), 0),
    }));
  }

  function appendActionDeltas(beforeSnap, afterState, action, pendingBefore) {
    if (!beforeSnap || !afterState) return;
    const srcCardId = pendingBefore?.sourceCardId ?? action.cardId ?? null;
    const srcCardDef = srcCardId ? app.catalog?.cardsById.get(srcCardId) : null;
    const srcEventDef = pendingBefore?.sourceEventId
      ? app.catalog?.specialEventsById.get(pendingBefore.sourceEventId)
      : null;
    const sourceName = srcCardDef?.name ?? srcEventDef?.name ?? null;
    const sourceTag = sourceName ? ` (${sourceName})` : "";

    // Forsthüter-Arbeiter-Rücknahme explizit loggen
    if (
      action.type === ActionType.RESOLVE_CHOICE &&
      pendingBefore?.type === ChoiceType.RANGER_MOVE_WORKER &&
      !action.skip &&
      action.from
    ) {
      const fromLabel = formatWorkerSpotLabel({
        ...action.from,
        playerId: action.playerId,
      });
      app.logs.unshift(`🌲 ${playerName(action.playerId)} nimmt Arbeiter zurück (${fromLabel}) via Forsthüter.`);
    }

    for (let pid = 0; pid < afterState.players.length; pid += 1) {
      const b = beforeSnap[pid];
      const a = afterState.players[pid];
      if (!b || !a) continue;
      const resDiff = {};
      for (const r of ALL_RESOURCES) resDiff[r] = (a.resources[r] ?? 0) - (b.resources[r] ?? 0);
      const cardDiff = a.hand.length - b.handCount;
      const tokDiff = a.pointTokens - b.pointTokens;
      const aCardTok = a.city.reduce((s, c) => s + (c.pointTokens ?? 0), 0);
      const cardTokDiff = aCardTok - b.cardTokens;
      const summary = formatDeltaList(resDiff, cardDiff, tokDiff, cardTokDiff);
      if (!summary) continue;

      const isActor = pid === action.playerId;
      const handTag = cardDiff !== 0 ? ` [Hand: ${b.handCount} → ${a.hand.length}]` : "";
      if (!isActor) {
        // Ein anderer Spieler erhielt/verlor etwas (z. B. Einsiedler, Abtei, Lehrer, offene Zielkarte)
        app.logs.unshift(`🎁 ${playerName(pid)}: ${summary}${handTag}${sourceTag}.`);
      } else if (action.type === ActionType.RESOLVE_CHOICE) {
        const prefix = tokDiff > 0 || cardTokDiff > 0 ? "⭐" : "✨";
        app.logs.unshift(`${prefix} ${playerName(pid)}${sourceTag}: ${summary}${handTag}.`);
      } else if (action.type === ActionType.PREPARE_FOR_SEASON) {
        app.logs.unshift(`🌿 Ertrag ${playerName(pid)}: ${summary}${handTag}.`);
      } else if (tokDiff > 0 || cardTokDiff > 0) {
        app.logs.unshift(`⭐ ${playerName(pid)}: ${summary}${handTag}${sourceTag}.`);
      } else {
        // Lückenlos für ALLE Aktionen: PLAY_CARD (inkl. Chronist/Pfadfinderin/Rummelplatz/Kosten),
        // PLACE_WORKER_JOURNEY (-Karten), CLAIM_EVENT, BASIC/FOREST/HAVEN/CARD!
        app.logs.unshift(`↳ ${playerName(pid)}: ${summary}${handTag}.`);
      }
    }
    if (app.logs.length > 400) app.logs.length = 400;
  }

  function appendEvents(events) {
    for (const ev of events) {
      const p = ev.payload ?? {};
      let text = "";
      if (ev.type === EventType.WORKER_PLACED) {
        text = `🐾 ${playerName(p.playerId)} setzt Arbeiter ein: ${formatWorkerSpotLabel(p)}.`;
        sound.playWorker();
      } else if (ev.type === EventType.CARD_PLAYED) {
        const def = app.catalog?.cardsById.get(p.cardId);
        text = `🃏 ${playerName(p.playerId)} spielt ${def?.name ?? p.cardId} (${p.paymentMode === "occupied_token" ? "kostenlos" : "Ressourcen"}).`;
        sound.playCard();
      } else if (ev.type === EventType.BASIC_EVENT_CLAIMED || ev.type === EventType.SPECIAL_EVENT_CLAIMED) {
        const def =
          app.catalog?.basicEventsById.get(p.eventId) ?? app.catalog?.specialEventsById.get(p.eventId);
        text = `🏆 ${playerName(p.playerId)} erledigt Spektakel/Bonuskarte: ${def?.name ?? p.eventId}!`;
        sound.playEvent();
        showToast(text);
      } else if (ev.type === EventType.SEASON_CHANGED) {
        text = `🍂 ${playerName(p.playerId)} wechselt in ${SEASON_LABELS[p.newSeason] ?? p.newSeason} (+${p.gainedWorkers} Arbeiter).`;
        sound.playSeason();
      } else if (ev.type === EventType.PLAYER_PASSED) {
        text = `🏁 ${playerName(p.playerId)} beendet das Spiel (gepasst).`;
      } else if (ev.type === EventType.GAME_ENDED) {
        text = "🏆 Spielende! Endwertung berechnet.";
        sound.playGameEnd();
      }
      if (text) app.logs.unshift(text);
    }
    if (app.logs.length > 400) app.logs.length = 400;
  }

  function dispatch(action) {
    if (app.mode === "mp_host") {
      app.mpHost?.submitHostAction(action);
      return;
    }
    if (app.mode === "mp_client") {
      app.mpClient?.submitAction(action);
      return;
    }
    if (!app.state || !app.catalog) return;
    let pushedUndo = false;
    try {
      if (isSoloVsBots() && isHuman(action.playerId) && app.state.phase === GamePhase.PLAYING) {
        const stateTrajLens = {};
        for (const [k, arr] of Object.entries(app.humanTrajectories)) {
          stateTrajLens[k] = arr.length;
        }
        app.undoStack.push({
          state: structuredClone(app.state),
          logs: app.logs.slice(),
          stateTrajLens,
        });
        if (app.undoStack.length > 40) app.undoStack.shift();
        pushedUndo = true;
      }

      const beforeSnap = snapshotPlayersForLog(app.state);
      const pendingBefore = app.state.pendingChoice ? structuredClone(app.state.pendingChoice) : null;
      const step = applyAction(app.state, action, app.catalog);
      app.state = step.state;
      appendEvents(step.events);
      appendActionDeltas(beforeSnap, app.state, action, pendingBefore);
      dom.choiceOverlay.hidden = true;
      app.choiceOpenForKey = null;

      // Zeichne erreichten Spielzustand ψ(s) für Mensch & KI v7 (Schwer · MCTS) auf (für Backprop-Learning)
      const seatCtrl = app.seats[action.playerId]?.controller;
      if (
        action.type !== ActionType.RESOLVE_CHOICE &&
        (isHuman(action.playerId) || seatCtrl === "hard")
      ) {
        const psi = aiManager.captureStateStep(app.state, action.playerId, app.catalog);
        if (psi) {
          if (!app.humanTrajectories[action.playerId]) app.humanTrajectories[action.playerId] = [];
          app.humanTrajectories[action.playerId].push(psi);
        }
      }

      // Am Spielende: KI v7 (Schwer · AlphaZero-MCTS) direkt aus dieser Partie lernen lassen & in localStorage speichern
      if (app.state.phase === GamePhase.GAME_END && !app.aiLearnedForMatch && app.state.finalScores) {
        app.aiLearnedForMatch = true;
        const aiTrajectories = [];
        const humanTrajectories = [];
        for (let seat = 0; seat < app.seats.length; seat += 1) {
          const traj = app.humanTrajectories[seat] ?? [];
          if (app.seats[seat]?.controller === "hard") {
            aiTrajectories.push({ seat, trajectory: traj });
          } else if (isHuman(seat) && traj.length > 0) {
            humanTrajectories.push({ seat, trajectory: traj });
          }
        }
        if (aiTrajectories.length > 0) {
          const learned = aiManager.learnFromMatch({
            finalScores: app.state.finalScores,
            winners: app.state.winners,
            aiTrajectories,
            humanTrajectories,
          });
          showToast(`🧠 AlphaZero v8 (Schwer) hat per Backprop gelernt (${learned.gamesTrained} Partien)!`);
        }
      }

      render();
      scheduleBot();
    } catch (err) {
      if (pushedUndo) app.undoStack.pop();
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  function scheduleBot() {
    clearBotTimer();
    if (app.mode !== "local" || !app.state || app.state.phase !== GamePhase.PLAYING) return;
    const acting =
      app.state.pendingChoice !== null ? app.state.pendingChoice.playerId : app.state.currentPlayer;
    const bot = app.bots[acting];
    if (!bot) return;

    app.botTimer = setTimeout(() => {
      app.botTimer = null;
      if (!app.state || app.state.phase !== GamePhase.PLAYING) return;
      const cur =
        app.state.pendingChoice !== null
          ? app.state.pendingChoice.playerId
          : app.state.currentPlayer;
      const curBot = app.bots[cur];
      if (!curBot) return;
      const obs = buildObservation(app.state, cur, app.catalog);
      const chosen = curBot.chooseAction(obs, obs.legalActions, app.catalog);
      dispatch(chosen);
    }, app.botSpeedMs);
  }

  // --- Choice Modal Builder ---
  function openModal({ title, desc, cancellable = true, buildBody, onConfirm, confirmText = "Ausführen" }) {
    hideHoverTip();
    dom.choiceTitle.textContent = title;
    dom.choiceDesc.textContent = desc;
    dom.btnChoiceCancel.hidden = !cancellable;
    dom.choiceBody.replaceChildren();
    dom.choiceActions.replaceChildren();

    const getPayload = buildBody(dom.choiceBody);

    if (cancellable) {
      const cancelBtn = make("button", "btn btn-ghost", "Abbrechen");
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => { dom.choiceOverlay.hidden = true; });
      dom.choiceActions.appendChild(cancelBtn);
    }

    if (onConfirm) {
      const okBtn = make("button", "btn btn-primary", confirmText);
      okBtn.type = "button";
      okBtn.addEventListener("click", () => {
        const res = getPayload ? getPayload() : {};
        if (res === null) return;
        onConfirm(res);
      });
      dom.choiceActions.appendChild(okBtn);
    }
    dom.choiceOverlay.hidden = false;
  }

  function openResourcePickModal(title, desc, count, allowed, onPick) {
    openModal({
      title,
      desc,
      cancellable: true,
      buildBody(container) {
        const chosen = Array.from({ length: count }, () => allowed[0]);
        for (let i = 0; i < count; i += 1) {
          const row = make("div", "res-picker-row");
          const buttons = [];
          for (const r of allowed) {
            const btn = make("button", `res-pick-btn${chosen[i] === r ? " selected" : ""}`);
            btn.type = "button";
            btn.title = RES_TITLES[r];
            btn.append(createIcon(r));
            btn.addEventListener("click", () => {
              chosen[i] = r;
              buttons.forEach((b) => b.classList.remove("selected"));
              btn.classList.add("selected");
            });
            buttons.push(btn);
            row.appendChild(btn);
          }
          container.appendChild(row);
        }
        return () => chosen.slice();
      },
      onConfirm: onPick,
    });
  }

  function openHandDiscardModal({
    title,
    desc,
    hand,
    minCount = 0,
    maxCount = hand.length,
    evenOnly = false,
    resourcesPerCards = 0, // z. B. 1 = 1 Ressource pro Karte (forest_04), 2 = 1 Ressource pro 2 Karten (Lagerfeuer)
    onConfirm,
  }) {
    openModal({
      title,
      desc,
      cancellable: true,
      confirmText: "Ausführen",
      buildBody(container) {
        const picked = new Set();
        const chosenRes = [];
        const grid = make("div", "revealed-cards-grid");
        const resSection = make("div", "choice-list");
        const resHeader = make("div", "muted small");

        const rebuildResPickers = () => {
          if (!resourcesPerCards) return;
          const needed = Math.floor(picked.size / resourcesPerCards);
          while (chosenRes.length < needed) chosenRes.push(ALL_RESOURCES[0]);
          chosenRes.length = needed;
          resSection.replaceChildren();
          if (needed === 0) {
            resHeader.textContent = evenOnly
              ? "Klicke mindestens 2 Handkarten an (oder 0 für keine Ressource)."
              : "Klicke Handkarten an, um Ressourcen zu erhalten.";
            return;
          }
          resHeader.textContent = `Wähle ${needed} beliebige Ressource(n):`;
          for (let i = 0; i < needed; i += 1) {
            const row = make("div", "res-picker-row");
            const btns = [];
            for (const r of ALL_RESOURCES) {
              const b = make("button", `res-pick-btn${chosenRes[i] === r ? " selected" : ""}`);
              b.type = "button";
              b.title = RES_TITLES[r];
              b.appendChild(createIcon(r));
              b.addEventListener("click", () => {
                chosenRes[i] = r;
                btns.forEach((x) => x.classList.remove("selected"));
                b.classList.add("selected");
              });
              btns.push(b);
              row.appendChild(b);
            }
            resSection.appendChild(row);
          }
        };

        for (const c of hand) {
          const cardEl = buildWoodlandCardElement(c, { playable: true });
          cardEl.addEventListener("click", () => {
            if (picked.has(c.instanceId)) {
              picked.delete(c.instanceId);
              cardEl.classList.remove("is-picked");
            } else {
              if (picked.size >= maxCount) {
                showToast(`Maximal ${maxCount} Handkarte(n) wählbar.`);
                return;
              }
              picked.add(c.instanceId);
              cardEl.classList.add("is-picked");
            }
            rebuildResPickers();
          });
          grid.appendChild(cardEl);
        }

        container.appendChild(grid);
        if (resourcesPerCards) {
          rebuildResPickers();
          container.append(resHeader, resSection);
        }

        return () => {
          if (picked.size < minCount) {
            showToast(`Bitte mindestens ${minCount} Handkarte(n) auswählen.`);
            return null;
          }
          if (evenOnly && picked.size % 2 !== 0) {
            showToast("Bitte eine gerade Anzahl Handkarten auswählen (je 2 Karten = 1 Ressource).");
            return null;
          }
          return {
            discardInstanceIds: [...picked],
            chosenResources: chosenRes.slice(),
          };
        };
      },
      onConfirm,
    });
  }

  /** Listet alle aktuell auf dem Brett/Stadt stehenden, nicht-permanenten eigenen Arbeiter für Waldläufer & Erfolgreiche Stadt. */
  function listRecallableOwnWorkers(obs) {
    const pid = obs.viewerId;
    const out = [];
    for (const bl of BASIC_LOCATIONS) {
      if ((obs.board.basicLocations[bl.id] ?? []).includes(pid)) {
        out.push({ label: `Standardort: ${bl.name}`, from: { zone: "basic", locationId: bl.id } });
      }
    }
    for (const fl of obs.board.forestLocations) {
      if (fl.workers.includes(pid)) {
        const def = app.catalog.forestById.get(fl.cardId);
        out.push({ label: `Zusatzort: ${def?.name ?? fl.cardId}`, from: { zone: "forest", forestCardId: fl.cardId } });
      }
    }
    if ((obs.board.havenWorkers ?? []).includes(pid)) {
      out.push({ label: "Das Lagerfeuer", from: { zone: "haven" } });
    }
    for (const [evId, slot] of Object.entries(obs.board.basicEvents)) {
      if (slot.workerPlayerId === pid) {
        const def = app.catalog.basicEventsById.get(evId);
        out.push({ label: `Spektakel: ${def?.name ?? evId}`, from: { zone: "basic_event", eventId: evId } });
      }
    }
    for (const [evId, slot] of Object.entries(obs.board.specialEvents)) {
      if (slot.workerPlayerId === pid) {
        const def = app.catalog.specialEventsById.get(evId);
        out.push({ label: `Bonuskarte: ${def?.name ?? evId}`, from: { zone: "special_event", eventId: evId } });
      }
    }
    for (const p of obs.players) {
      for (const c of p.city) {
        if ((c.workers ?? []).some((w) => w.playerId === pid && !w.permanent)) {
          const cDef = app.catalog.cardsById.get(c.cardId);
          out.push({
            label: `Zielkarte: ${cDef?.name ?? c.cardId} (${playerName(p.playerId)})`,
            from: { zone: "card", ownerPlayerId: p.playerId, cardInstanceId: c.instanceId },
          });
        }
      }
    }
    return out;
  }

  /** Berechnet optimalen Rabatt (deckt zuerst fehlende Ressourcen) für Gastwirt, Kran, Verlies, Gasthaus. */
  function computeOptimalDiscount(cost, pool, maxDiscount) {
    const alloc = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };
    let left = maxDiscount;
    for (const r of ALL_RESOURCES) {
      const need = cost?.[r] ?? 0;
      const have = pool?.[r] ?? 0;
      const use = Math.min(left, Math.max(0, need - have));
      alloc[r] += use;
      left -= use;
    }
    for (const r of ALL_RESOURCES) {
      const remNeed = Math.max(0, (cost?.[r] ?? 0) - alloc[r]);
      const use = Math.min(left, remNeed);
      alloc[r] += use;
      left -= use;
    }
    const finalCost = {};
    let affordable = true;
    for (const r of ALL_RESOURCES) {
      const pay = Math.max(0, (cost?.[r] ?? 0) - alloc[r]);
      finalCost[r] = pay;
      if (pay > (pool?.[r] ?? 0)) affordable = false;
    }
    return { alloc, finalCost, affordable };
  }

  function openPlayCardModal(obs, source, cardInst) {
    const def = app.catalog.cardsById.get(cardInst.cardId);
    const self = obs.players[obs.viewerId];
    const matchingActions = obs.legalActions.filter(
      (a) => a.type === ActionType.PLAY_CARD && a.source === source && a.instanceId === cardInst.instanceId,
    );
    const canPayResDirect = matchingActions.some((a) => a.paymentMode === "resources" && !a.playAbility);
    const freeHosts = matchingActions.filter((a) => a.paymentMode === "occupied_token");

    openModal({
      title: `${def.name} ausspielen`,
      desc: `${def.card_type} · ${def.points} Punkte · Kosten: ${formatCostShort(def.cost)} — ${def.effect_description}`,
      cancellable: true,
      confirmText: null,
      onConfirm: null,
      buildBody(container) {
        const wrap = make("div", "choice-list");

        // Kartenspezifische Ziel-Auswahlen (Narr, Ruine, Hirtin, Waldläufer)
        let narrSel = null;
        if (def.id === "critter_narr") {
          const opps = obs.players.filter((p) => !p.isSelf && getUsedCitySpaces(p.city) < 15);
          if (opps.length > 0) {
            narrSel = make("select");
            for (const o of opps) {
              const opt = make("option", "", `Hofnarr in Stadt von: ${playerName(o.playerId)} (${getUsedCitySpaces(o.city)}/15)`);
              opt.value = String(o.playerId);
              narrSel.appendChild(opt);
            }
            wrap.appendChild(narrSel);
          }
        }

        let ruinsSel = null;
        if (def.id === "construction_ruine") {
          const ownConstructions = self.city.filter(
            (c) => app.catalog.cardsById.get(c.cardId)?.category === "construction",
          );
          if (ownConstructions.length > 0) {
            ruinsSel = make("select");
            for (const c of ownConstructions) {
              const cDef = app.catalog.cardsById.get(c.cardId);
              const opt = make("option", "", `Bauwerk abwerfen: ${cDef?.name ?? c.cardId} (erstattet ${formatCostShort(cDef?.cost)})`);
              opt.value = c.instanceId;
              ruinsSel.appendChild(opt);
            }
            wrap.appendChild(ruinsSel);
          }
        }

        let hirtinSel = null;
        if (def.id === "critter_hirtin") {
          const activeOpps = obs.players.filter((p) => !p.isSelf && !p.passed);
          if (activeOpps.length > 0) {
            hirtinSel = make("select");
            for (const o of activeOpps) {
              const opt = make("option", "", `Gezahlte Beeren an: ${playerName(o.playerId)}`);
              opt.value = String(o.playerId);
              hirtinSel.appendChild(opt);
            }
            wrap.appendChild(hirtinSel);
          }
        }

        const extraFields = (isFree) => {
          const extra = {};
          if (narrSel) extra.targetOpponentId = Number(narrSel.value);
          if (ruinsSel) extra.ruinsTargetInstanceId = ruinsSel.value;
          if (hirtinSel && !isFree) extra.payToOpponentId = Number(hirtinSel.value);
          return extra;
        };

        // 1) Normal mit Ressourcen zahlen
        if (canPayResDirect) {
          const btn = make("button", "btn btn-primary");
          btn.type = "button";
          btn.append(make("span", "", "Zahlen: "), buildResourceIcons(def.cost));
          btn.addEventListener("click", () =>
            dispatch({
              type: ActionType.PLAY_CARD,
              playerId: obs.viewerId,
              source,
              instanceId: cardInst.instanceId,
              paymentMode: "resources",
              ...extraFields(false),
            }),
          );
          wrap.appendChild(btn);
        }

        // 2) Kostenlos über Besetzt-Marker (inkl. Immerbaum)
        for (const fh of freeHosts) {
          const hostCard = self.city.find((c) => c.instanceId === fh.pairedConstructionInstanceId);
          const hostDef = hostCard ? app.catalog.cardsById.get(hostCard.cardId) : null;
          const btn = make(
            "button",
            "btn btn-primary",
            `Kostenlos spielen (Besetzt-Marker auf ${hostDef?.name ?? "Bauwerk"})`,
          );
          btn.type = "button";
          btn.addEventListener("click", () =>
            dispatch({
              type: ActionType.PLAY_CARD,
              playerId: obs.viewerId,
              source,
              instanceId: cardInst.instanceId,
              paymentMode: "occupied_token",
              pairedConstructionInstanceId: fh.pairedConstructionInstanceId,
              ...extraFields(true),
            }),
          );
          wrap.appendChild(btn);
        }

        // 3) Blaue Ausspiel-Vorteile (Gastwirt, Kran, Richterin, Verlies)
        const { alloc: disc3, finalCost: costDisc3, affordable: canAffordDisc3 } = computeOptimalDiscount(
          def.cost,
          self.resources,
          3,
        );

        // Gastwirt (-3 für Wesen)
        if (def.category === "critter" && self.city.some((c) => c.cardId === "critter_gastwirt") && canAffordDisc3) {
          const btn = make("button", "btn btn-primary");
          btn.type = "button";
          btn.append(make("span", "", "Schankwirt abwerfen (−3) · Zahlen: "), buildResourceIcons(costDisc3));
          btn.addEventListener("click", () =>
            dispatch({
              type: ActionType.PLAY_CARD,
              playerId: obs.viewerId,
              source,
              instanceId: cardInst.instanceId,
              paymentMode: "resources",
              playAbility: { type: "innkeeper", discountAllocation: disc3 },
              ...extraFields(false),
            }),
          );
          wrap.appendChild(btn);
        }

        // Kran (-3 für Bauwerk)
        if (def.category === "construction" && self.city.some((c) => c.cardId === "construction_kran") && canAffordDisc3) {
          const btn = make("button", "btn btn-primary");
          btn.type = "button";
          btn.append(make("span", "", "Holzkran abwerfen (−3) · Zahlen: "), buildResourceIcons(costDisc3));
          btn.addEventListener("click", () =>
            dispatch({
              type: ActionType.PLAY_CARD,
              playerId: obs.viewerId,
              source,
              instanceId: cardInst.instanceId,
              paymentMode: "resources",
              playAbility: { type: "crane", discountAllocation: disc3 },
              ...extraFields(false),
            }),
          );
          wrap.appendChild(btn);
        }

        // Richterin (1 Ressource ersetzen)
        const costKeys = ALL_RESOURCES.filter((r) => (def.cost?.[r] ?? 0) > 0);
        if (self.city.some((c) => c.cardId === "critter_richterin") && costKeys.length > 0) {
          const judgeRow = make("div", "choice-option");
          const repSel = make("select");
          for (const r of costKeys) {
            const o = make("option", "", `Ersetze 1 ${RES_TITLES[r]}`);
            o.value = r;
            repSel.appendChild(o);
          }
          const withSel = make("select");
          for (const r of ALL_RESOURCES) {
            const o = make("option", "", `durch 1 ${RES_TITLES[r]}`);
            o.value = r;
            withSel.appendChild(o);
          }
          const jBtn = make("button", "btn btn-ghost btn-sm", "Mit Schöffin");
          jBtn.type = "button";
          jBtn.addEventListener("click", () =>
            dispatch({
              type: ActionType.PLAY_CARD,
              playerId: obs.viewerId,
              source,
              instanceId: cardInst.instanceId,
              paymentMode: "resources",
              playAbility: { type: "judge", replaceResource: repSel.value, withResource: withSel.value },
              ...extraFields(false),
            }),
          );
          judgeRow.append(repSel, withSel, jBtn);
          wrap.appendChild(judgeRow);
        }

        // Verlies (Wesen einsperren -> -3)
        const dungeon = self.city.find((c) => c.cardId === "construction_verlies");
        const hasRanger = self.city.some((c) => c.cardId === "critter_waldlaeufer");
        const maxCells = hasRanger ? 2 : 1;
        if (dungeon && (dungeon.tuckedCount ?? 0) < maxCells && canAffordDisc3) {
          const prisoners = self.city.filter((c) => {
            const cDef = app.catalog.cardsById.get(c.cardId);
            if (cDef?.category !== "critter") return false;
            if ((dungeon.tuckedCount ?? 0) === 1 && c.cardId === "critter_waldlaeufer") return false;
            return true;
          });
          if (prisoners.length > 0) {
            const dRow = make("div", "choice-option");
            const pSel = make("select");
            for (const pCard of prisoners) {
              const pDef = app.catalog.cardsById.get(pCard.cardId);
              const o = make("option", "", `Kerker: ${pDef?.name ?? pCard.cardId}`);
              o.value = pCard.instanceId;
              pSel.appendChild(o);
            }
            const dBtn = make("button", "btn btn-ghost btn-sm");
            dBtn.type = "button";
            dBtn.append(make("span", "", "Einsperren (−3): "), buildResourceIcons(costDisc3));
            dBtn.addEventListener("click", () =>
              dispatch({
                type: ActionType.PLAY_CARD,
                playerId: obs.viewerId,
                source,
                instanceId: cardInst.instanceId,
                paymentMode: "resources",
                playAbility: { type: "dungeon", prisonerInstanceId: pSel.value, discountAllocation: disc3 },
                ...extraFields(false),
              }),
            );
            dRow.append(pSel, dBtn);
            wrap.appendChild(dRow);
          }
        }

        if (wrap.children.length === 0) {
          wrap.appendChild(make("p", "muted", "Aktuell nicht bezahlbar oder kein Platz in der Stadt."));
        }
        container.appendChild(wrap);
      },
    });
  }

  function renderPendingChoiceModal(obs) {
    const choice = obs.pendingChoice;
    if (!choice || !obs.isMyTurn || !isHuman(obs.viewerId)) {
      if (app.choiceOpenForKey) {
        dom.choiceOverlay.hidden = true;
        app.choiceOpenForKey = null;
      }
      return;
    }

    const key = `${obs.turnNumber}:${choice.type}:${choice.sourceCardId}:${choice.sourceInstanceId ?? ""}`;
    if (app.choiceOpenForKey === key && !dom.choiceOverlay.hidden) return;
    app.choiceOpenForKey = key;

    const srcDef =
      app.catalog.cardsById.get(choice.sourceCardId) ??
      app.catalog.specialEventsById.get(choice.sourceCardId) ??
      app.catalog.forestById.get(choice.sourceCardId);
    const title = srcDef?.name ?? "Entscheidung";
    const base = { type: ActionType.RESOLVE_CHOICE, playerId: obs.viewerId };
    const self = obs.players[obs.viewerId];

    switch (choice.type) {
      case ChoiceType.CHOOSE_ANY_RESOURCE:
      case ChoiceType.CHOOSE_RESOURCE_FROM_SET: {
        const allowed = choice.allowedResources ?? ALL_RESOURCES;
        openModal({
          title,
          desc: `Wähle ${choice.amount} Ressource(n):`,
          cancellable: false,
          buildBody(container) {
            const chosen = Array.from({ length: choice.amount }, () => allowed[0]);
            for (let i = 0; i < choice.amount; i += 1) {
              const row = make("div", "res-picker-row");
              const buttons = [];
              for (const r of allowed) {
                const btn = make("button", `res-pick-btn${chosen[i] === r ? " selected" : ""}`);
                btn.type = "button";
                btn.title = RES_TITLES[r];
                btn.append(createIcon(r));
                btn.addEventListener("click", () => {
                  chosen[i] = r;
                  buttons.forEach((b) => b.classList.remove("selected"));
                  btn.classList.add("selected");
                });
                buttons.push(btn);
                row.appendChild(btn);
              }
              container.appendChild(row);
            }
            return () => ({ resources: chosen.slice() });
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.PAY_RESOURCE_FOR_POINTS:
      case ChoiceType.GIVE_RESOURCE_FOR_POINTS: {
        const isGive = choice.type === ChoiceType.GIVE_RESOURCE_FOR_POINTS;
        openModal({
          title,
          desc: `${isGive ? "Gib" : "Zahle"} 0 bis ${choice.maxAmount} (${RES_TITLES[choice.resource]}) für je ${choice.pointsPerUnit} Punkt(e).`,
          cancellable: false,
          buildBody(container) {
            const inp = /** @type {HTMLInputElement} */ (make("input"));
            inp.type = "number";
            inp.min = "0";
            inp.max = String(choice.maxAmount);
            inp.value = String(choice.maxAmount);
            container.appendChild(inp);

            let oppSel = null;
            if (isGive && choice.eligibleOpponents?.length > 0) {
              oppSel = make("select");
              for (const id of choice.eligibleOpponents) {
                const opt = make("option", "", `An ${playerName(id)}`);
                opt.value = String(id);
                oppSel.appendChild(opt);
              }
              container.appendChild(oppSel);
            }
            return () => ({
              amount: Number(inp.value) || 0,
              ...(oppSel ? { targetPlayerId: Number(oppSel.value) } : {}),
            });
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.STOREHOUSE_PRODUCTION: {
        openModal({
          title: "Vorratshaus — Produktion wählen",
          desc: "Welche Ressourcen sollen auf das Vorratshaus gelegt werden?",
          cancellable: false,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const list = make("div", "choice-list");
            choice.options.forEach((opt, idx) => {
              const btn = make("button", "btn btn-primary");
              btn.type = "button";
              btn.appendChild(buildResourceIcons(opt));
              btn.addEventListener("click", () => dispatch({ ...base, optionIndex: idx }));
              list.appendChild(btn);
            });
            container.appendChild(list);
          },
        });
        break;
      }

      case ChoiceType.CHOOSE_PRODUCTION_CARD: {
        openModal({
          title,
          desc: "Klicke auf die Produktionskarte, deren Effekt du aktivieren möchtest:",
          cancellable: false,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const grid = make("div", "revealed-cards-grid");
            for (const t of choice.targets) {
              const cardEl = buildWoodlandCardElement(
                { instanceId: t.instanceId, cardId: t.cardId },
                {
                  playable: true,
                  extraTags: [playerName(t.ownerPlayerId)],
                },
              );
              cardEl.addEventListener("click", () =>
                dispatch({
                  ...base,
                  targetOwnerPlayerId: t.ownerPlayerId,
                  targetInstanceId: t.instanceId,
                }),
              );
              grid.appendChild(cardEl);
            }
            container.appendChild(grid);
          },
        });
        break;
      }

      case ChoiceType.TEACHER_KEEP_AND_GIVE: {
        openModal({
          title: "Schulmeister — 1 Karte behalten",
          desc: "Klicke die gezogene Karte an, die du behalten möchtest (die andere geht an den gewählten Mitspieler):",
          cancellable: false,
          confirmText: "Karte behalten",
          buildBody(container) {
            let keepId = choice.drawnInstanceIds[0] ?? null;
            const grid = make("div", "revealed-cards-grid");
            const cardButtons = [];
            for (const id of choice.drawnInstanceIds) {
              const c = self.hand.find((h) => h.instanceId === id);
              if (!c) continue;
              const cardEl = buildWoodlandCardElement(c, { playable: true });
              if (id === keepId) cardEl.classList.add("is-picked");
              cardEl.addEventListener("click", () => {
                keepId = id;
                cardButtons.forEach((b) => b.classList.remove("is-picked"));
                cardEl.classList.add("is-picked");
              });
              cardButtons.push(cardEl);
              grid.appendChild(cardEl);
            }
            container.appendChild(grid);

            let oppSel = null;
            if (choice.eligibleOpponents?.length > 0) {
              oppSel = make("select");
              for (const pid of choice.eligibleOpponents) {
                const opt = make("option", "", `Andere Karte geben an: ${playerName(pid)}`);
                opt.value = String(pid);
                oppSel.appendChild(opt);
              }
              container.appendChild(oppSel);
            }
            return () => {
              if (!keepId) {
                showToast("Bitte 1 Karte zum Behalten anklicken.");
                return null;
              }
              return {
                keepInstanceId: keepId,
                ...(oppSel ? { targetPlayerId: Number(oppSel.value) } : {}),
              };
            };
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.INN_DISCOUNT_PLAY: {
        const openInnDiscountStep = (cardInst, def, defaultAlloc) => {
          openModal({
            title: `Waldschenke — Rabatt für ${def.name} wählen`,
            desc: `Wähle bis zu 3 Ressourcen, die du bei ${def.name} (Kosten: ${formatCostShort(def.cost)}) einsparen möchtest:`,
            cancellable: false,
            confirmText: "Mit gewähltem Rabatt ausspielen",
            buildBody(container) {
              const alloc = { ...defaultAlloc };
              const list = make("div", "choice-list");
              const summary = make("div", "muted small");

              const updateSummary = () => {
                const used = ALL_RESOURCES.reduce((s, r) => s + (alloc[r] ?? 0), 0);
                const payPool = {};
                let ok = used <= 3;
                for (const r of ALL_RESOURCES) {
                  const p = Math.max(0, (def.cost?.[r] ?? 0) - (alloc[r] ?? 0));
                  payPool[r] = p;
                  if (p > (self.resources?.[r] ?? 0)) ok = false;
                }
                summary.replaceChildren(
                  make("span", "", `Eingespart: ${used}/3 · Restkosten: `),
                  buildResourceIcons(payPool),
                  make("span", "", ok ? " ✓" : " — nicht genug im Vorrat!"),
                );
              };

              for (const r of ALL_RESOURCES) {
                const baseNeed = def.cost?.[r] ?? 0;
                if (baseNeed <= 0) continue;
                const maxSave = Math.min(3, baseNeed);
                const row = make("div", "choice-option");
                const sel = make("select");
                for (let k = 0; k <= maxSave; k += 1) {
                  const o = make("option", "", `−${k} ${RES_TITLES[r]} sparen`);
                  o.value = String(k);
                  if (k === (alloc[r] ?? 0)) o.selected = true;
                  sel.appendChild(o);
                }
                sel.addEventListener("change", () => {
                  alloc[r] = Number(sel.value);
                  updateSummary();
                });
                row.append(
                  createIcon(r),
                  make("span", "", `${RES_TITLES[r]} (Kosten: ${baseNeed}, Vorrat: ${self.resources?.[r] ?? 0})`),
                  sel,
                );
                list.appendChild(row);
              }
              updateSummary();
              container.append(list, summary);

              return () => {
                const used = ALL_RESOURCES.reduce((s, r) => s + (alloc[r] ?? 0), 0);
                if (used > 3) {
                  showToast("Du darfst insgesamt maximal 3 Ressourcen einsparen.");
                  return null;
                }
                for (const r of ALL_RESOURCES) {
                  const pay = Math.max(0, (def.cost?.[r] ?? 0) - (alloc[r] ?? 0));
                  if (pay > (self.resources?.[r] ?? 0)) {
                    showToast(`Nicht genug ${RES_TITLES[r]} für die verbleibenden Kosten.`);
                    return null;
                  }
                }
                return { instanceId: cardInst.instanceId, discountAllocation: { ...alloc } };
              };
            },
            onConfirm: (data) => dispatch({ ...base, ...data }),
          });
        };

        openModal({
          title: "Waldschenke — Wiesenkarte mit −3 Rabatt",
          desc: "Klicke auf eine bezahlbare Wiesenkarte (bei Kosten > 3 wählst du danach genau aus, welche Ressourcen du einsparst):",
          cancellable: false,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const grid = make("div", "revealed-cards-grid");
            const allowedSet = choice.allowedInstanceIds ? new Set(choice.allowedInstanceIds) : null;
            for (const c of obs.meadow) {
              if (allowedSet && !allowedSet.has(c.instanceId)) continue;
              const def = app.catalog.cardsById.get(c.cardId);
              if (!def) continue;
              const { alloc, finalCost, affordable } = computeOptimalDiscount(def.cost, self.resources, 3);
              const totalCost = ALL_RESOURCES.reduce((s, r) => s + (def.cost?.[r] ?? 0), 0);
              const costLabel = formatCostShort(finalCost);
              const cardEl = buildWoodlandCardElement(c, {
                playable: affordable,
                freeTag: affordable && costLabel === "0",
                extraTags: affordable
                  ? costLabel === "0"
                    ? []
                    : [`Ab: ${costLabel}`]
                  : ["Zu teuer"],
              });
              if (affordable) {
                cardEl.addEventListener("click", () => {
                  if (totalCost <= 3) {
                    dispatch({ ...base, instanceId: c.instanceId, discountAllocation: alloc });
                  } else {
                    openInnDiscountStep(c, def, alloc);
                  }
                });
              } else {
                cardEl.disabled = true;
                cardEl.style.opacity = "0.52";
              }
              grid.appendChild(cardEl);
            }
            const skipBtn = make("button", "btn btn-ghost", "Keine Karte spielen");
            skipBtn.type = "button";
            skipBtn.addEventListener("click", () => dispatch({ ...base, instanceId: null }));
            container.append(grid, skipBtn);
          },
        });
        break;
      }

      case ChoiceType.FOREST_MEADOW_DISCOUNT: {
        openModal({
          title: "Zusatzort — 2 Wiesenkarten wählen & optional 1 (−1 Rabatt) spielen",
          desc: "Klicke genau 2 Wiesenkarten an. Unten kannst du optional 1 davon sofort für 1 Ressource weniger ausspielen:",
          cancellable: false,
          confirmText: "Ausführen",
          buildBody(container) {
            const picked = new Set();
            const grid = make("div", "revealed-cards-grid");
            const playSel = make("select");
            const refreshPlaySel = () => {
              playSel.replaceChildren();
              const optNone = make("option", "", "Keine sofort spielen (beide auf die Hand)");
              optNone.value = "";
              playSel.appendChild(optNone);
              for (const id of picked) {
                const c = obs.meadow.find((m) => m.instanceId === id);
                const def = c ? app.catalog.cardsById.get(c.cardId) : null;
                if (!def) continue;
                const { finalCost, affordable } = computeOptimalDiscount(def.cost, self.resources, 1);
                const opt = make(
                  "option",
                  "",
                  `${def.name} sofort spielen (${affordable ? `Kosten: ${formatCostShort(finalCost)}` : "zu teuer"})`,
                );
                opt.value = id;
                opt.disabled = !affordable;
                playSel.appendChild(opt);
              }
            };

            for (const c of obs.meadow) {
              const cardEl = buildWoodlandCardElement(c, { playable: true });
              cardEl.addEventListener("click", () => {
                if (picked.has(c.instanceId)) {
                  picked.delete(c.instanceId);
                  cardEl.classList.remove("is-picked");
                } else {
                  if (picked.size >= 2) {
                    showToast("Genau 2 Wiesenkarten wählen.");
                    return;
                  }
                  picked.add(c.instanceId);
                  cardEl.classList.add("is-picked");
                }
                refreshPlaySel();
              });
              grid.appendChild(cardEl);
            }
            refreshPlaySel();
            container.append(
              grid,
              make("label", "muted small", "Optional 1 der gewählten Karten für −1 Ressource ausspielen:"),
              playSel,
            );

            return () => {
              if (picked.size !== 2) {
                showToast("Bitte genau 2 Wiesenkarten anklicken.");
                return null;
              }
              const playId = playSel.value || null;
              let discountAllocation = {};
              if (playId) {
                const c = obs.meadow.find((m) => m.instanceId === playId);
                const def = c ? app.catalog.cardsById.get(c.cardId) : null;
                if (def) discountAllocation = computeOptimalDiscount(def.cost, self.resources, 1).alloc;
              }
              return {
                takeMeadowInstanceIds: [...picked],
                playInstanceId: playId,
                discountAllocation,
              };
            };
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.QUEEN_FREE_PLAY: {
        openModal({
          title: "Waldkönigin — Karte (≤ 3 Pkt.) kostenlos ausspielen",
          desc: "Wähle eine Karte mit bis zu 3 aufgedruckten Punkten von deiner Hand oder der Wiese:",
          cancellable: false,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const grid = make("div", "revealed-cards-grid");
            const candidates = [
              ...self.hand.map((c) => ({ source: "hand", label: "Hand", card: c })),
              ...obs.meadow.map((c) => ({ source: "meadow", label: "Wiese", card: c })),
            ];
            for (const entry of candidates) {
              const def = app.catalog.cardsById.get(entry.card.cardId);
              if (!def || def.points > 3) continue;
              const cardEl = buildWoodlandCardElement(entry.card, {
                playable: true,
                freeTag: true,
                extraTags: [entry.label],
              });
              cardEl.addEventListener("click", () =>
                dispatch({ ...base, source: entry.source, instanceId: entry.card.instanceId }),
              );
              grid.appendChild(cardEl);
            }
            const skipBtn = make("button", "btn btn-ghost", "Keine Karte spielen");
            skipBtn.type = "button";
            skipBtn.addEventListener("click", () => dispatch({ ...base, source: null, instanceId: null }));
            container.append(grid, skipBtn);
          },
        });
        break;
      }

      case ChoiceType.UNIVERSITY_DISCARD: {
        openModal({
          title: "Akademie — Stadtkarte abwerfen",
          desc: "Wähle 1 Karte aus deiner Stadt (Kosten werden erstattet + 1 beliebige Ressource + 1 Punkt):",
          cancellable: false,
          confirmText: "Abwerfen & erhalten",
          buildBody(container) {
            const sel = make("select");
            for (const c of self.city) {
              if (c.instanceId === choice.sourceInstanceId) continue;
              const def = app.catalog.cardsById.get(c.cardId);
              const opt = make("option", "", `${def?.name ?? c.cardId} (Kosten: ${formatCostShort(def?.cost)})`);
              opt.value = c.instanceId;
              sel.appendChild(opt);
            }
            let bonusRes = ALL_RESOURCES[0];
            const resRow = make("div", "res-picker-row");
            const btns = [];
            for (const r of ALL_RESOURCES) {
              const b = make("button", `res-pick-btn${bonusRes === r ? " selected" : ""}`);
              b.type = "button";
              b.title = RES_TITLES[r];
              b.appendChild(createIcon(r));
              b.addEventListener("click", () => {
                bonusRes = r;
                btns.forEach((x) => x.classList.remove("selected"));
                b.classList.add("selected");
              });
              btns.push(b);
              resRow.appendChild(b);
            }
            container.append(sel, make("div", "muted small", "Bonus-Ressource wählen:"), resRow);
            return () => ({ targetCityInstanceId: sel.value, bonusResource: bonusRes });
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.EXCHANGE_RESOURCES: {
        const maxAmt = choice.maxAmount ?? 2;
        openModal({
          title: `${title} — Ressourcen tauschen (1:1)`,
          desc: `Wähle bis zu ${maxAmt} eigene Ressourcen zum Abgeben und jeweils 1 beliebige Ressource als Ersatz:`,
          cancellable: false,
          confirmText: "Tauschen",
          buildBody(container) {
            const avail = { ...self.resources };
            const give = [];
            const gain = [];
            const countSel = make("select");
            const totalOwned = ALL_RESOURCES.reduce((s, r) => s + (avail[r] ?? 0), 0);
            const limit = Math.min(maxAmt, totalOwned);
            for (let n = 0; n <= limit; n += 1) {
              const opt = make("option", "", n === 0 ? "0 Ressourcen tauschen (überspringen)" : `${n} Ressource(n) tauschen`);
              opt.value = String(n);
              countSel.appendChild(opt);
            }
            const pickWrap = make("div", "choice-list");
            const rebuild = () => {
              const n = Number(countSel.value);
              give.length = 0;
              gain.length = 0;
              pickWrap.replaceChildren();
              if (n === 0) return;
              const ownedPool = [];
              for (const r of ALL_RESOURCES) {
                for (let k = 0; k < (avail[r] ?? 0); k += 1) ownedPool.push(r);
              }
              for (let i = 0; i < n; i += 1) {
                give.push(ownedPool[i] ?? ALL_RESOURCES[0]);
                gain.push(ALL_RESOURCES[0]);
                const row = make("div", "choice-option");
                const gSel = make("select");
                for (const r of ALL_RESOURCES) {
                  if ((avail[r] ?? 0) <= 0) continue;
                  const o = make("option", "", RES_TITLES[r]);
                  o.value = r;
                  if (r === give[i]) o.selected = true;
                  gSel.appendChild(o);
                }
                gSel.addEventListener("change", () => { give[i] = gSel.value; });

                const rSel = make("select");
                for (const r of ALL_RESOURCES) {
                  const o = make("option", "", RES_TITLES[r]);
                  o.value = r;
                  if (r === gain[i]) o.selected = true;
                  rSel.appendChild(o);
                }
                rSel.addEventListener("change", () => { gain[i] = rSel.value; });

                row.append(make("span", "small muted", `Abgeben #${i + 1}:`), gSel, make("span", "", "→"), rSel);
                pickWrap.appendChild(row);
              }
            };
            countSel.addEventListener("change", rebuild);
            rebuild();
            container.append(countSel, pickWrap);
            return () => {
              const counts = {};
              for (const r of give) counts[r] = (counts[r] ?? 0) + 1;
              for (const [r, cnt] of Object.entries(counts)) {
                if (cnt > (avail[r] ?? 0)) {
                  showToast(`Nicht genug ${RES_TITLES[r]} im Vorrat.`);
                  return null;
                }
              }
              return { giveResources: give.slice(), gainResources: gain.slice() };
            };
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.POST_OFFICE_EXCHANGE: {
        const expectedGive = Math.min(2, self.hand.length);
        const activeOpps = obs.players.filter((p) => !p.isSelf && !p.passed);
        openModal({
          title: "Botenamt — 2 Handkarten abgeben & Hand auffüllen",
          desc: `Wähle genau ${expectedGive} Handkarte(n) zum Abgeben an einen Mitspieler und danach optional weitere Karten zum Abwerfen:`,
          cancellable: false,
          confirmText: "Ausführen",
          buildBody(container) {
            let oppSel = null;
            if (activeOpps.length > 0) {
              oppSel = make("select");
              for (const p of activeOpps) {
                const o = make("option", "", `Karten geben an: ${playerName(p.playerId)} (Hand: ${p.handCount}/8)`);
                o.value = String(p.playerId);
                oppSel.appendChild(o);
              }
              container.appendChild(oppSel);
            }

            const giveSet = new Set();
            const discardSet = new Set();
            const list = make("div", "choice-list");
            for (const c of self.hand) {
              const def = app.catalog.cardsById.get(c.cardId);
              const row = make("div", "choice-option");
              const sel = make("select");
              for (const [val, lbl] of [
                ["keep", "Behalten"],
                ["give", "An Gegner geben"],
                ["discard", "Abwerfen"],
              ]) {
                const o = make("option", "", lbl);
                o.value = val;
                sel.appendChild(o);
              }
              sel.addEventListener("change", () => {
                giveSet.delete(c.instanceId);
                discardSet.delete(c.instanceId);
                if (sel.value === "give") {
                  if (giveSet.size >= expectedGive) {
                    sel.value = "keep";
                    showToast(`Maximal ${expectedGive} Karten an Gegner geben.`);
                    return;
                  }
                  giveSet.add(c.instanceId);
                } else if (sel.value === "discard") {
                  discardSet.add(c.instanceId);
                }
              });
              row.append(make("span", "", `${def?.name ?? c.cardId} (${def?.points ?? 0} Pkt.)`), sel);
              list.appendChild(row);
            }
            container.appendChild(list);
            return () => {
              if (giveSet.size !== expectedGive) {
                showToast(`Bitte genau ${expectedGive} Karte(n) auf „An Gegner geben“ stellen.`);
                return null;
              }
              return {
                giveInstanceIds: [...giveSet],
                discardInstanceIds: [...discardSet],
                ...(oppSel ? { targetPlayerId: Number(oppSel.value) } : {}),
              };
            };
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.UNDERTAKER_MEADOW: {
        openModal({
          title: "Grabwächterin (Schritt 1/2) — 3 Wiesenkarten abwerfen",
          desc: "Klicke genau 3 Wiesenkarten zum Abwerfen an. Danach wird die Wiese neu aufgefüllt und du wählst 1 Karte für deine Hand:",
          cancellable: false,
          confirmText: "3 Karten abwerfen & Wiese auffüllen",
          buildBody(container) {
            const discardSet = new Set();
            const grid = make("div", "revealed-cards-grid");
            for (const c of obs.meadow) {
              const cardEl = buildWoodlandCardElement(c, { playable: true });
              cardEl.addEventListener("click", () => {
                if (discardSet.has(c.instanceId)) {
                  discardSet.delete(c.instanceId);
                  cardEl.classList.remove("is-picked");
                } else {
                  if (discardSet.size >= 3) {
                    showToast("Genau 3 Wiesenkarten zum Abwerfen wählen.");
                    return;
                  }
                  discardSet.add(c.instanceId);
                  cardEl.classList.add("is-picked");
                }
              });
              grid.appendChild(cardEl);
            }
            container.appendChild(grid);
            return () => {
              if (discardSet.size !== 3) {
                showToast("Bitte genau 3 Wiesenkarten anklicken.");
                return null;
              }
              return { discardMeadowInstanceIds: [...discardSet] };
            };
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.UNDERTAKER_TAKE_MEADOW: {
        openModal({
          title: "Grabwächterin (Schritt 2/2) — 1 Wiesenkarte auf die Hand nehmen",
          desc: "Die Wiese wurde neu aufgefüllt — klicke 1 beliebige Wiesenkarte an, um sie auf die Hand zu nehmen:",
          cancellable: false,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const grid = make("div", "revealed-cards-grid");
            for (const c of obs.meadow) {
              const cardEl = buildWoodlandCardElement(c, { playable: true });
              cardEl.addEventListener("click", () =>
                dispatch({ ...base, takeMeadowInstanceId: c.instanceId }),
              );
              grid.appendChild(cardEl);
            }
            container.appendChild(grid);
          },
        });
        break;
      }

      case ChoiceType.RANGER_MOVE_WORKER: {
        const list = choice.placedWorkers ?? [];
        openModal({
          title: "🌲 Forsthüter — 1 eingesetzten Arbeiter umsetzen",
          desc: "Wähle einen deiner aktuell eingesetzten Arbeiter, um ihn zurückzunehmen und sofort an einem beliebigen freien Ort neu einzusetzen:",
          cancellable: false,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const btnList = make("div", "choice-btn-list");
            for (const item of list) {
              const btn = make("button", "btn btn-primary", `🐾 ${item.label}`);
              btn.type = "button";
              btn.addEventListener("click", () => dispatch({ ...base, from: item.from }));
              btnList.appendChild(btn);
            }
            const skipBtn = make("button", "btn btn-ghost", "Keinen Arbeiter umsetzen");
            skipBtn.type = "button";
            skipBtn.addEventListener("click", () => dispatch({ ...base, skip: true }));
            btnList.appendChild(skipBtn);
            container.appendChild(btnList);
          },
        });
        break;
      }

      case ChoiceType.SPECIAL_EVENT_TUCK_HAND:
      case ChoiceType.SPECIAL_EVENT_TUCK_CITY: {
        const isHand = choice.type === ChoiceType.SPECIAL_EVENT_TUCK_HAND;
        const pool = isHand ? self.hand : self.city;
        const allowed = new Set(choice.allowedInstanceIds ?? []);
        const candidates = pool.filter((c) => allowed.has(c.instanceId));
        openModal({
          title,
          desc: `Wähle bis zu ${choice.maxAmount} Wesen ${isHand ? "von deiner Hand" : "aus deiner Stadt"}, die du unter diese Bonuskarte schiebst:`,
          cancellable: false,
          confirmText: "Unterschieben",
          buildBody(container) {
            const picked = new Set();
            const list = make("div", "choice-list");
            for (const c of candidates) {
              const def = app.catalog.cardsById.get(c.cardId);
              const row = make("label", "choice-option");
              const cb = make("input");
              cb.type = "checkbox";
              cb.addEventListener("change", () => {
                if (cb.checked) {
                  if (picked.size >= choice.maxAmount) {
                    cb.checked = false;
                    showToast(`Maximal ${choice.maxAmount} Wesen wählbar.`);
                    return;
                  }
                  picked.add(c.instanceId);
                } else {
                  picked.delete(c.instanceId);
                }
              });
              row.append(cb, make("span", "", `${def?.name ?? c.cardId} (${def?.points ?? 0} Pkt.)`));
              list.appendChild(row);
            }
            container.appendChild(list);
            return () => ({ tuckInstanceIds: [...picked] });
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.SPECIAL_EVENT_SCROLLS: {
        openModal({
          title,
          desc: "Markiere alle gezogenen Karten, die du für je 1 Punkt unter die Bonuskarte legen willst (der Rest geht auf deine Hand):",
          cancellable: false,
          confirmText: "Bestätigen",
          buildBody(container) {
            const picked = new Set();
            const list = make("div", "choice-list");
            for (const c of choice.drawnCards ?? []) {
              const def = app.catalog.cardsById.get(c.cardId);
              const row = make("label", "choice-option");
              const cb = make("input");
              cb.type = "checkbox";
              cb.addEventListener("change", () => {
                if (cb.checked) picked.add(c.instanceId);
                else picked.delete(c.instanceId);
              });
              row.append(cb, make("span", "", `${def?.name ?? c.cardId} (${def?.points ?? 0} Pkt. · ${formatCostShort(def?.cost)})`));
              list.appendChild(row);
            }
            container.appendChild(list);
            return () => ({ tuckInstanceIds: [...picked] });
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.SPECIAL_EVENT_LOCK_RESOURCES: {
        const allowedRes = choice.allowedResources ?? ALL_RESOURCES;
        openModal({
          title,
          desc: `Wähle bis zu ${choice.maxAmount} Ressource(n), die du für Bonuspunkte auf diese Bonuskarte legst:`,
          cancellable: false,
          confirmText: "Ablegen",
          buildBody(container) {
            const counts = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };
            const list = make("div", "choice-list");
            for (const r of allowedRes) {
              const maxForRes = Math.min(choice.maxAmount, self.resources?.[r] ?? 0);
              if (maxForRes <= 0) continue;
              const row = make("div", "choice-option");
              const sel = make("select");
              for (let k = 0; k <= maxForRes; k += 1) {
                const o = make("option", "", `${k}× ${RES_TITLES[r]}`);
                o.value = String(k);
                sel.appendChild(o);
              }
              sel.addEventListener("change", () => { counts[r] = Number(sel.value); });
              row.append(createIcon(r), make("span", "", `${RES_TITLES[r]} (Vorrat: ${self.resources[r]})`), sel);
              list.appendChild(row);
            }
            container.appendChild(list);
            return () => {
              const res = [];
              for (const r of allowedRes) {
                for (let k = 0; k < counts[r]; k += 1) res.push(r);
              }
              if (res.length > choice.maxAmount) {
                showToast(`Maximal ${choice.maxAmount} Ressourcen insgesamt ablegbar.`);
                return null;
              }
              return { resources: res };
            };
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }

      case ChoiceType.DISCARD_HAND_FOR_POINTS: {
        const maxAmt = Math.min(choice.maxAmount ?? 5, self.hand.length);
        openHandDiscardModal({
          title: `${title} — Handkarten für Punkte abwerfen`,
          desc: `Wähle bis zu ${maxAmt} Handkarten zum Abwerfen (je 1 Punkte-Marker):`,
          hand: self.hand,
          minCount: 0,
          maxCount: maxAmt,
          onConfirm: ({ discardInstanceIds }) => dispatch({ ...base, discardInstanceIds }),
        });
        break;
      }

      case ChoiceType.PLAY_ONE_OF_REVEALED: {
        openModal({
          title,
          desc: "Aufgedeckte Karten — klicke eine spielbare Karte an, um sie sofort kostenlos auszuspielen, oder wirf alle ab:",
          cancellable: false,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const grid = make("div", "revealed-cards-grid");
            const maxPts = choice.maxPrintedPoints ?? Infinity;
            for (const c of choice.revealedCards) {
              const def = app.catalog.cardsById.get(c.cardId);
              const eligible = def && def.points <= maxPts;
              const cardEl = buildWoodlandCardElement(c, {
                playable: Boolean(eligible),
                freeTag: Boolean(eligible),
                extraTags: eligible ? [] : [`> ${maxPts} Pkt.`],
              });
              if (eligible) {
                cardEl.addEventListener("click", () =>
                  dispatch({ ...base, playInstanceId: c.instanceId }),
                );
              } else {
                cardEl.disabled = true;
                cardEl.style.opacity = "0.58";
              }
              grid.appendChild(cardEl);
            }
            const noneBtn = make("button", "btn btn-ghost", "Keine spielen (alle abwerfen)");
            noneBtn.type = "button";
            noneBtn.addEventListener("click", () => dispatch({ ...base, playInstanceId: null }));
            container.append(grid, noneBtn);
          },
        });
        break;
      }

      default: {
        // Generischer sicherer Fallback (z. B. Hausierer, Barde, Post, Universität, Sonderereignisse)
        openModal({
          title,
          desc: `Offene Entscheidung (${choice.type}) bestätigen.`,
          cancellable: false,
          confirmText: "Standardwahl ausführen",
          buildBody: () => () => {
            if (choice.type === ChoiceType.EXCHANGE_RESOURCES) {
              return { giveResources: [], gainResources: [] };
            }
            if (choice.type === ChoiceType.DISCARD_HAND_FOR_POINTS) {
              return { discardInstanceIds: [] };
            }
            if (choice.type === ChoiceType.SPECIAL_EVENT_TUCK_HAND || choice.type === ChoiceType.SPECIAL_EVENT_TUCK_CITY) {
              return { tuckInstanceIds: choice.allowedInstanceIds.slice(0, choice.maxAmount) };
            }
            if (choice.type === ChoiceType.SPECIAL_EVENT_SCROLLS) {
              return { tuckInstanceIds: choice.drawnCards.slice(0, 3).map((c) => c.instanceId) };
            }
            if (choice.type === ChoiceType.SPECIAL_EVENT_LOCK_RESOURCES) {
              const res = [];
              for (const r of choice.allowedResources) {
                for (let i = 0; i < self.resources[r] && res.length < choice.maxAmount; i += 1) res.push(r);
              }
              return { resources: res };
            }
            if (choice.type === ChoiceType.FOREST_MEADOW_DISCOUNT) {
              return { takeMeadowInstanceIds: obs.meadow.slice(0, 2).map((c) => c.instanceId), playInstanceId: null };
            }
            if (choice.type === ChoiceType.UNDERTAKER_MEADOW) {
              return {
                discardMeadowInstanceIds: obs.meadow.slice(0, 3).map((c) => c.instanceId),
                takeMeadowInstanceId: obs.meadow[3]?.instanceId,
              };
            }
            return {};
          },
          onConfirm: (data) => dispatch({ ...base, ...data }),
        });
        break;
      }
    }
  }

  /** Liefert Arbeiterplatz-Infos für Zielkarten + Vorratshaus in einer Stadt (inkl. 2. Platz bei Gedenkgarten/Abtei). */
  function getCardWorkerSlotInfo(cardInst, cityCards) {
    const def = app.catalog?.cardsById.get(cardInst.cardId);
    if (!def) return null;
    const hasWorkerSpot = def.card_type === "Zielkarte" || def.id === "construction_lager";
    if (!hasWorkerSpot) return null;

    const workers = cardInst.workers ?? [];
    if (def.id === "construction_friedhof") {
      const unlocked = cityCards.some((c) => c.cardId === "critter_totengraeberin") ? 2 : 1;
      return { maxSlots: 2, unlockedSlots: unlocked, lockHint: "Benötigt Grabwächterin", workers };
    }
    if (def.id === "construction_kloster") {
      const unlocked = cityCards.some((c) => c.cardId === "critter_moench") ? 2 : 1;
      return { maxSlots: 2, unlockedSlots: unlocked, lockHint: "Benötigt Ordensbruder", workers };
    }
    return { maxSlots: 1, unlockedSlots: 1, lockHint: "", workers };
  }

  // --- Card Rendering (Eichental-Aufbau im Hochformat 5:7 mit eigenem Waldtal-Stil) ---
  /**
   * Berechnet für die Endwertung exakt, wie viele Gesamtpunkte eine einzelne Stadtkarte
   * beigesteuert hat (Basispunkte + Punkte-Marker auf der Karte + Wohlstandsbonus).
   */
  function computeCityCardEndgamePoints(player, card, cardIndex) {
    const def = app.catalog.cardsById.get(card.cardId);
    const base = def?.points ?? 0;
    const tokens = card.pointTokens ?? 0;
    let prosperity = 0;

    let husbands = 0;
    let prosperityCards = 0;
    let uniqueConstructions = 0;
    let commonConstructions = 0;
    let uniqueCritters = 0;
    let commonCritters = 0;

    for (const c of player.city) {
      const d = app.catalog.cardsById.get(c.cardId);
      if (!d) continue;
      if (c.cardId === "critter_ehemann") husbands += 1;
      if (d.card_type === "Wohlstandskarte") prosperityCards += 1;
      if (d.category === "construction") {
        if (d.unique) uniqueConstructions += 1;
        else commonConstructions += 1;
      } else if (d.category === "critter") {
        if (d.unique) uniqueCritters += 1;
        else commonCritters += 1;
      }
    }

    switch (card.cardId) {
      case "critter_ehefrau": {
        let wifeOrdinal = 0;
        for (let idx = 0; idx <= cardIndex; idx += 1) {
          if (player.city[idx].cardId === "critter_ehefrau") wifeOrdinal += 1;
        }
        if (wifeOrdinal <= husbands) prosperity = 3;
        break;
      }
      case "critter_architekt":
        prosperity = Math.min(6, (player.resources.harz ?? 0) + (player.resources.kiesel ?? 0));
        break;
      case "critter_koenig":
        prosperity = player.basicEventsClaimed.length * 1 + player.specialEventsClaimed.length * 2;
        break;
      case "construction_immerbaum":
        prosperity = prosperityCards;
        break;
      case "construction_palast":
        prosperity = uniqueConstructions;
        break;
      case "construction_schloss":
        prosperity = commonConstructions;
        break;
      case "construction_schule":
        prosperity = commonCritters;
        break;
      case "construction_theater":
        prosperity = uniqueCritters;
        break;
      default:
        break;
    }

    const total = base + tokens + prosperity;
    const parts = [`${base} Basis`];
    if (tokens > 0) parts.push(`+${tokens} Marker`);
    if (prosperity > 0) parts.push(`+${prosperity} Wohlstand`);
    return {
      total,
      base,
      tokens,
      prosperity,
      breakdown: `Gesamt: ${total} Pkt. (${parts.join(" ")})`,
    };
  }

  function buildWoodlandCardElement(
    cardInst,
    {
      playable = false,
      freeTag = false,
      extraTags = [],
      inspect = false,
      workerSlotInfo = null,
      endgamePoints = null,
    } = {},
  ) {
    const def = app.catalog.cardsById.get(cardInst.cardId);
    const tag = inspect ? "div" : "button";
    const elCard = make(
      tag,
      `ev-card cat-${def.category} type-${def.card_type}${def.unique ? " is-unique" : ""}${playable ? " is-playable" : ""}${inspect ? " ev-card-inspect" : ""}`,
    );
    if (!inspect) {
      elCard.type = "button";
      const pairedName =
        def.paired_with === "any_critter"
          ? "Beliebiges Wesen"
          : def.paired_with
            ? app.catalog.cardsById.get(def.paired_with)?.name ?? ""
            : "";
      const subParts = [
        def.category === "critter" ? "Wesen" : "Bauwerk",
        def.card_type,
        def.unique ? "Einzigartig" : "Gewöhnlich",
        `Kosten: ${formatCostShort(def.cost)}`,
      ];
      if (pairedName) subParts.push(`↔ ${pairedName}`);
      if (workerSlotInfo) {
        const occNames = workerSlotInfo.workers.map((w) => `${playerName(w.playerId)}${w.permanent ? " 🔒" : ""}`);
        subParts.push(
          `Arbeiterplätze: ${workerSlotInfo.workers.length}/${workerSlotInfo.unlockedSlots}${workerSlotInfo.maxSlots > workerSlotInfo.unlockedSlots ? ` (max. ${workerSlotInfo.maxSlots})` : ""
          }${occNames.length ? ` · Belegt: ${occNames.join(", ")}` : " · Frei"}`,
        );
      }
      attachHoverTip(elCard, {
        title: `${def.name} (${def.points} Pkt.)`,
        sub: subParts.join(" · "),
        body: def.effect_description,
      });
    }

    // 1) Kopfzeile (wie Eichental): Links Typ-Wappen · Mitte Namensbanner + Art · Rechts Gold-Siegpunkt-Medaillon
    const header = make("div", "ev-card-header");

    const crest = make("div", `ev-type-crest bar-${def.card_type}`);
    crest.title = def.card_type;
    crest.appendChild(createIcon(def.card_type));

    const titleBox = make("div", "ev-card-title-box");
    titleBox.appendChild(make("div", "ev-card-name", def.name));
    const rarityLabel = `${def.unique ? "✦ Einzig." : "Gewöhnl."} ${def.category === "critter" ? "Wesen" : "Bauwerk"}`;
    titleBox.appendChild(make("div", "ev-card-sub", rarityLabel));

    const medal = make("div", "ev-pts-medal", String(def.points));
    medal.title = `${def.points} Siegpunkte`;

    header.append(crest, titleBox, medal);

    // 2) Großes Hochformat-Illustrationsfenster mit linker vertikaler Kostenleiste & Partner-Plakette
    const artFrame = make("div", "ev-card-art-frame");
    const art = make("div", "ev-card-art");
    art.style.backgroundImage = `url("${getCardArtPath(def.card_type, def.id)}")`;

    const costStrip = make("div", "ev-cost-strip");
    let hasAnyCost = false;
    for (const r of ALL_RESOURCES) {
      const amt = def.cost?.[r] ?? 0;
      if (amt > 0) {
        hasAnyCost = true;
        const pill = make("span", "ev-cost-pill");
        pill.title = `${amt} ${RES_TITLES[r]}`;
        pill.append(make("span", "", String(amt)), createIcon(r));
        costStrip.appendChild(pill);
      }
    }
    if (!hasAnyCost) {
      costStrip.appendChild(make("span", "ev-cost-pill", "0"));
    }

    art.appendChild(costStrip);

    if (def.paired_with) {
      const pName =
        def.paired_with === "any_critter"
          ? "Bel. Wesen"
          : app.catalog.cardsById.get(def.paired_with)?.name ?? "";
      if (pName) {
        const pairRibbon = make("span", "ev-pair-ribbon");
        pairRibbon.title =
          def.paired_with === "any_critter"
            ? "Schaltet 1 beliebiges Wesen kostenlos frei"
            : `Verbunden mit: ${pName}`;
        pairRibbon.append(createIcon("occupied"), make("span", "", pName));
        art.appendChild(pairRibbon);
      }
    }

    // Visuelle Arbeiter-Einsatzfelder auf Zielkarten & Vorratshaus in der Auslage (1 oder 2 Felder)
    if (workerSlotInfo) {
      const slotWrap = make("div", "card-worker-slots");
      for (let s = 0; s < workerSlotInfo.maxSlots; s += 1) {
        const w = workerSlotInfo.workers[s];
        if (w) {
          const dot = make(
            "span",
            `worker-slot-dot worker-slot-taken${w.permanent ? " is-perm" : ""}`,
            `${playerName(w.playerId).slice(0, 2)}${w.permanent ? "🔒" : ""}`,
          );
          dot.title = `Belegt von ${playerName(w.playerId)}${w.permanent ? " (bleibt bis Spielende)" : ""}`;
          slotWrap.appendChild(dot);
        } else if (s < workerSlotInfo.unlockedSlots) {
          const dot = make("span", "worker-slot-dot worker-slot-free");
          dot.title = "Freier Arbeiterplatz";
          dot.appendChild(createIcon("worker"));
          slotWrap.appendChild(dot);
        } else {
          const dot = make("span", "worker-slot-dot worker-slot-locked", "🔒");
          dot.title = `2. Platz gesperrt (${workerSlotInfo.lockHint})`;
          slotWrap.appendChild(dot);
        }
      }
      art.appendChild(slotWrap);
    }

    // Live-Status-Badges (⭐ Marker auf Karte, Besetzt, Kostenlos, Lager, 🐾 Ort nutzen) direkt sichtbar über dem Artwork
    const foot = make("div", "ev-card-status-row");
    if (endgamePoints !== null) {
      const eg = make(
        "span",
        `ev-card-endgame-badge${endgamePoints.total < 0 ? " is-negative" : ""}`,
        `🏆 ${endgamePoints.total} Pkt.`,
      );
      eg.title = endgamePoints.breakdown;
      foot.appendChild(eg);
    }
    if (freeTag) {
      const ft = make("span", "mini-tag mini-tag-free");
      ft.append(createIcon("occupied"), make("span", "", "Kostenlos"));
      foot.appendChild(ft);
    }
    for (const tagText of extraTags) {
      const isPts = tagText.startsWith("⭐");
      foot.appendChild(make("span", `mini-tag${isPts ? " mini-tag-pts" : ""}`, tagText));
    }
    if (foot.children.length) art.appendChild(foot);

    artFrame.appendChild(art);

    // 3) Unteres Pergament-Effektfeld: Kompakte Symbol-Kurzform (+ Volltext in Zoom-Ansicht)
    const body = make("div", "ev-card-body");
    const typeLine = make("div", `ev-type-accent bar-${def.card_type}`);
    body.appendChild(typeLine);

    const symEl = buildCardSymbolEffect(def.id, createIcon);
    if (symEl) {
      body.appendChild(symEl);
    } else {
      body.appendChild(make("div", "ev-card-desc", def.effect_description));
    }
    if (inspect) {
      body.appendChild(make("div", "ev-card-desc-full", def.effect_description));
    }

    elCard.append(header, artFrame, body);
    return elCard;
  }

  function openCardInspectModal(cardInst) {
    const def = app.catalog.cardsById.get(cardInst.cardId);
    openModal({
      title: def.name,
      desc: `${def.card_type} · ${def.unique ? "Einzigartig" : "Gewöhnlich"} · Kosten: ${formatCostShort(def.cost)}`,
      cancellable: true,
      confirmText: null,
      onConfirm: null,
      buildBody(container) {
        container.appendChild(buildWoodlandCardElement(cardInst, { inspect: true }));
      },
    });
  }

  function renderCardTile(
    cardInst,
    {
      playable = false,
      freeTag = false,
      extraTags = [],
      workerSlotInfo = null,
      endgamePoints = null,
      onClick = null,
    },
  ) {
    const elCard = buildWoodlandCardElement(cardInst, {
      playable,
      freeTag,
      extraTags,
      workerSlotInfo,
      endgamePoints,
      inspect: false,
    });
    elCard.addEventListener("click", onClick ?? (() => openCardInspectModal(cardInst)));
    return elCard;
  }

  function render() {
    const obs = getObs();
    if (!obs || !app.catalog) return;

    const self = obs.players[obs.viewerId];
    const humanTurn = obs.isMyTurn && isHuman(obs.viewerId) && obs.pendingChoice === null;

    dom.hudTurn.textContent =
      obs.phase === GamePhase.GAME_END ? "Spielende" : `Am Zug: ${playerName(obs.actingPlayer)}`;
    dom.hudDeck.replaceChildren(make("span", "deck-thumb"), make("span", "", `Stapel: ${obs.drawPileCount}`));
    dom.hudDiscard.textContent = `Ablage: ${obs.discardPileCount}`;
    dom.boardDeckCount.textContent = String(obs.drawPileCount);
    dom.boardDiscardCount.textContent = String(obs.discardPileCount);

    dom.selfTitle.textContent = playerName(obs.viewerId);
    dom.selfSeason.replaceChildren(
      createIcon(self.season),
      make("span", "", (SEASON_LABELS[self.season] ?? self.season).replace(/^[^\s]+\s/, "")),
    );
    dom.selfWorkers.replaceChildren(
      createIcon("worker"),
      make("span", "", `${self.availableWorkers} / ${self.totalWorkers}`),
    );
    dom.selfCityCap.textContent = `Stadt: ${getUsedCitySpaces(self.city)} / 15`;
    dom.selfHandCap.textContent = `Hand: ${self.hand.length} / 8`;

    const makeResChip = (iconKey, val) => {
      const chip = make("span", "res-chip");
      chip.append(createIcon(iconKey), make("span", "", String(val)));
      return chip;
    };
    dom.selfResources.replaceChildren(
      makeResChip("zweige", self.resources.zweige),
      makeResChip("harz", self.resources.harz),
      makeResChip("kiesel", self.resources.kiesel),
      makeResChip("beeren", self.resources.beeren),
      makeResChip("points", self.pointTokens),
    );

    const canSeason = humanTurn && obs.legalActions.some((a) => a.type === ActionType.PREPARE_FOR_SEASON);
    const canPass = humanTurn && obs.legalActions.some((a) => a.type === ActionType.PASS);
    dom.btnSeasonAction.textContent =
      self.season === Season.AUTUMN ? "Passen (Spiel beenden)" : "Auf nächste Jahreszeit vorbereiten";
    dom.btnSeasonAction.disabled = !(canSeason || canPass);
    btnUndo.hidden = !isSoloVsBots();
    btnUndo.disabled = app.undoStack.length === 0;

    if (obs.phase === GamePhase.GAME_END) {
      dom.turnBanner.replaceChildren(make("span", "", "Partie abgeschlossen — "));
      const showResBtn = make("button", "btn btn-primary btn-sm", "🏆 Endwertung anzeigen");
      showResBtn.type = "button";
      showResBtn.addEventListener("click", () => {
        app.resultDismissed = false;
        hideHoverTip();
        dom.resultOverlay.hidden = false;
      });
      dom.turnBanner.appendChild(showResBtn);
    } else if (obs.rangerBonusTurn === obs.viewerId) {
      dom.turnBanner.textContent =
        "🌲 Forsthüter-Bonus: Setze deinen zurückgenommenen Arbeiter jetzt direkt auf dem Spielbrett an einem freien Ort ein!";
    } else {
      dom.turnBanner.textContent = humanTurn
        ? "Du bist am Zug: Setze 1 Arbeiter ein, spiele 1 Karte aus oder bereite dich auf die nächste Jahreszeit vor."
        : `${playerName(obs.actingPlayer)} ist am Zug…`;
    }

    // 1) Standardorte — exakt auf den thematischen Zonen des neuen 4:3-Bildes:
    //    Holz/Zweige links · Harzstümpfe Mitte-links · Steinhaufen Mitte-rechts · Beerenbüsche rechts
    const BASIC_SPOT_COORDS = [
      { left: 9, top: 31 },   // 3 Zweige (Holzstapel links)
      { left: 19, top: 38 },  // 2 Zweige + 1 Karte (Holzstapel rechts)
      { left: 31, top: 41 },  // 2 Harz (Harzstumpf links)
      { left: 41, top: 45 },  // 1 Harz + 1 Karte (Harzstumpf rechts)
      { left: 56, top: 45 },  // 2 Karten + 1 Punkt (Flussufer-Steine)
      { left: 68, top: 41 },  // 1 Kiesel (Steinhaufen!)
      { left: 82, top: 35 },  // 1 Beere + 1 Karte (Beerenbüsche links)
      { left: 91, top: 28 },  // 1 Beere (Beerenbüsche rechts)
    ];
    const legalBasic = new Set(
      obs.legalActions
        .filter((a) => a.type === ActionType.PLACE_WORKER_BASIC)
        .map((a) => a.locationId),
    );
    dom.basicLocs.replaceChildren();
    BASIC_LOCATIONS.forEach((loc, idx) => {
      const clickable = humanTurn && legalBasic.has(loc.id);
      const ringCls = loc.shared ? "loc-ring-shared" : "loc-ring-exclusive";
      const btn = make("button", `basic-spot-circle ${ringCls}${clickable ? " is-clickable" : ""}`);
      btn.type = "button";
      btn.disabled = !clickable;
      const placedNames = (obs.board.basicLocations[loc.id] ?? []).map((pid) => playerName(pid));
      attachHoverTip(btn, {
        title: loc.name,
        sub: loc.shared ? "Standardort · Offener Ring (beliebig viele Arbeiter)" : "Standardort · Exklusiv (max. 1 Arbeiter)",
        body: `Erhalte ${loc.name}.${placedNames.length ? ` Aktuell eingesetzt: ${placedNames.join(", ")}.` : ""}`,
      });
      const pos = BASIC_SPOT_COORDS[idx] ?? { left: 10 + idx * 11, top: 42 };
      btn.style.left = `${pos.left}%`;
      btn.style.top = `${pos.top}%`;

      const rewardItems = [];
      for (const r of ALL_RESOURCES) {
        if ((loc.resources[r] ?? 0) > 0) {
          rewardItems.push({ amount: loc.resources[r], icon: r, title: RES_TITLES[r] });
        }
      }
      if (loc.drawCards > 0) rewardItems.push({ amount: loc.drawCards, icon: "card", title: "Karten" });
      if (loc.pointTokens > 0) rewardItems.push({ amount: loc.pointTokens, icon: "points", title: "Punkte" });

      btn.append(buildIconRow(rewardItems));
      const pips = make("span", "worker-pips");
      for (const pid of obs.board.basicLocations[loc.id] ?? []) {
        pips.appendChild(make("span", "pip", playerName(pid)));
      }
      if (pips.children.length) btn.appendChild(pips);
      if (clickable) {
        btn.addEventListener("click", () =>
          dispatch({ type: ActionType.PLACE_WORKER_BASIC, playerId: obs.viewerId, locationId: loc.id }),
        );
      }
      dom.basicLocs.appendChild(btn);
    });

    // 2) Zusatzorte (links 2, rechts 1–2 wie auf dem Eichental-Spielplan)
    const legalForest = new Set(
      obs.legalActions
        .filter((a) => a.type === ActionType.PLACE_WORKER_FOREST)
        .map((a) => a.forestCardId),
    );
    dom.forestLeft.replaceChildren();
    dom.forestRight.replaceChildren();
    obs.board.forestLocations.forEach((fl, fIdx) => {
      const def = app.catalog.forestById.get(fl.cardId);
      const clickable = humanTurn && legalForest.has(fl.cardId);
      const btn = make("button", `loc-tile loc-forest${clickable ? " is-clickable" : ""}`);
      btn.type = "button";
      btn.disabled = !clickable;
      const freeSlots = Math.max(0, fl.maxSlots - fl.workers.length);
      const placedForest = fl.workers.map((pid) => playerName(pid));
      attachHoverTip(btn, {
        title: def?.name ?? "Zusatzort",
        sub: `Zusatzort · ${freeSlots}/${fl.maxSlots} Arbeiterplätze frei${placedForest.length ? ` · Besetzt: ${placedForest.join(", ")}` : ""}`,
        body: def?.effect_description ?? def?.name ?? fl.cardId,
      });

      // Nur Icons + visuelle Arbeiter-Platz-Kreise (kein langer Text!)
      const slotRow = make("div", "forest-slot-row");
      for (let s = 0; s < fl.maxSlots; s += 1) {
        const occupiedBy = fl.workers[s];
        if (occupiedBy !== undefined) {
          const dot = make("span", "worker-slot-dot worker-slot-taken", playerName(occupiedBy).slice(0, 2));
          dot.title = `Besetzt von ${playerName(occupiedBy)}`;
          slotRow.appendChild(dot);
        } else {
          const dot = make("span", "worker-slot-dot worker-slot-free");
          dot.title = "Freier Arbeiterplatz";
          dot.appendChild(createIcon("worker"));
          slotRow.appendChild(dot);
        }
      }

      btn.append(
        buildIconRow(getForestRewardItems(fl.cardId)),
        slotRow,
        make("span", "muted small", `${freeSlots}/${fl.maxSlots} frei`),
      );
      if (clickable) {
        btn.addEventListener("click", () => {
          if (fl.cardId === "forest_05_zwei_karten_eine_ressource") {
            openResourcePickModal(def.name, "Wähle 1 beliebige Ressource:", 1, ALL_RESOURCES, (res) =>
              dispatch({
                type: ActionType.PLACE_WORKER_FOREST,
                playerId: obs.viewerId,
                forestCardId: fl.cardId,
                chosenResources: res,
              }),
            );
          } else if (fl.cardId === "forest_06_zwei_beliebige_ressourcen") {
            openResourcePickModal(def.name, "Wähle 2 beliebige Ressourcen:", 2, ALL_RESOURCES, (res) =>
              dispatch({
                type: ActionType.PLACE_WORKER_FOREST,
                playerId: obs.viewerId,
                forestCardId: fl.cardId,
                chosenResources: res,
              }),
            );
          } else if (fl.cardId === "forest_01_kopiere_einfachen_ort") {
            openModal({
              title: def.name,
              desc: "Welchen Standardort möchtest du kopieren?",
              buildBody(container) {
                const sel = make("select");
                for (const bl of BASIC_LOCATIONS) {
                  const opt = make("option", "", bl.name);
                  opt.value = bl.id;
                  sel.appendChild(opt);
                }
                container.appendChild(sel);
                return () => sel.value;
              },
              onConfirm: (copyBasicLocationId) =>
                dispatch({
                  type: ActionType.PLACE_WORKER_FOREST,
                  playerId: obs.viewerId,
                  forestCardId: fl.cardId,
                  copyBasicLocationId,
                }),
            });
          } else if (fl.cardId === "forest_04_abwerfen_fuer_ressourcen") {
            openHandDiscardModal({
              title: def.name,
              desc: "Wähle bis zu 3 Handkarten zum Abwerfen und für jede abgeworfene Karte 1 beliebige Ressource:",
              hand: self.hand,
              minCount: 0,
              maxCount: Math.min(3, self.hand.length),
              resourcesPerCards: 1,
              onConfirm: ({ discardInstanceIds, chosenResources }) =>
                dispatch({
                  type: ActionType.PLACE_WORKER_FOREST,
                  playerId: obs.viewerId,
                  forestCardId: fl.cardId,
                  discardInstanceIds,
                  chosenResources,
                }),
            });
          } else if (fl.cardId === "forest_08_abwerfen_und_doppelt_ziehen") {
            openHandDiscardModal({
              title: def.name,
              desc: "Wähle beliebig viele Handkarten zum Abwerfen — du ziehst doppelt so viele neue Karten:",
              hand: self.hand,
              minCount: 0,
              maxCount: self.hand.length,
              onConfirm: ({ discardInstanceIds }) =>
                dispatch({
                  type: ActionType.PLACE_WORKER_FOREST,
                  playerId: obs.viewerId,
                  forestCardId: fl.cardId,
                  discardInstanceIds,
                }),
            });
          } else {
            dispatch({
              type: ActionType.PLACE_WORKER_FOREST,
              playerId: obs.viewerId,
              forestCardId: fl.cardId,
            });
          }
        });
      }
      (fIdx < 2 ? dom.forestLeft : dom.forestRight).appendChild(btn);
    });

    // 3) Lagerfeuer & Besuchsorte
    const canHaven = humanTurn && obs.legalActions.some((a) => a.type === ActionType.PLACE_WORKER_HAVEN);
    dom.btnHaven.disabled = !canHaven;
    dom.btnHaven.classList.toggle("is-clickable", canHaven);
    const havenNames = (obs.board.havenWorkers ?? []).map((pid) => playerName(pid));
    attachHoverTip(dom.btnHaven, {
      title: "Das Lagerfeuer",
      sub: `Offener Ort · beliebig viele Arbeiter${havenNames.length ? ` · Vor Ort: ${havenNames.join(", ")}` : ""}`,
      body: "Wirf beliebig viele Handkarten ab. Für je 2 abgeworfene Karten erhältst du 1 beliebige Ressource.",
    });
    dom.havenReward.replaceChildren(
      buildIconRow([
        { amount: 2, icon: "card_discard", title: "2 Handkarten abwerfen" },
        { text: "→" },
        { amount: 1, icon: "any_resource", title: "1 beliebige Ressource" },
      ]),
    );
    dom.havenWorkers.replaceChildren();
    for (const pid of obs.board.havenWorkers) {
      dom.havenWorkers.appendChild(make("span", "pip", playerName(pid)));
    }

    const legalJourney = new Set(
      obs.legalActions
        .filter((a) => a.type === ActionType.PLACE_WORKER_JOURNEY)
        .map((a) => a.journeyId),
    );
    const JOURNEY_COORDS = [
      { left: 5.5, top: 93 },
      { left: 10.5, top: 91 },
      { left: 15.5, top: 89 },
      { left: 20.5, top: 87 },
    ];
    dom.journeyLocs.replaceChildren();
    JOURNEY_LOCATIONS.forEach((jLoc, jIdx) => {
      const clickable = humanTurn && legalJourney.has(jLoc.id);
      const btn = make("button", `journey-stone-circle${clickable ? " is-clickable" : ""}`);
      btn.type = "button";
      btn.disabled = !clickable;
      const journeyNames = (obs.board.journeyLocations[jLoc.id] ?? []).map((pid) => playerName(pid));
      attachHoverTip(btn, {
        title: `Besuchsort (${jLoc.points} Punkte)`,
        sub: `Nur im Herbst · ${jLoc.shared ? "Offener Ort" : "Exklusiv (1 Arbeiter)"}${journeyNames.length ? ` · Vor Ort: ${journeyNames.join(", ")}` : ""}`,
        body: `Wirf ${jLoc.discardCount} Handkarten ab und setze 1 Arbeiter dauerhaft bis zum Spielende ein, um ${jLoc.points} Siegpunkte zu erhalten.`,
      });
      const pos = JOURNEY_COORDS[jIdx];
      btn.style.left = `${pos.left}%`;
      btn.style.top = `${pos.top}%`;
      btn.append(
        buildIconRow([{ amount: jLoc.points, icon: "points", title: "Punkte" }]),
        buildIconRow([{ amount: jLoc.discardCount, icon: "card_discard", title: "Handkarten abwerfen" }]),
      );
      const pips = make("span", "worker-pips");
      for (const pid of obs.board.journeyLocations[jLoc.id] ?? []) {
        pips.appendChild(make("span", "pip", playerName(pid)));
      }
      btn.appendChild(pips);
      if (clickable) {
        btn.addEventListener("click", () =>
          openHandDiscardModal({
            title: `Besuchsort (${jLoc.points} Punkte)`,
            desc: `Wähle genau ${jLoc.discardCount} Handkarten zum Abwerfen:`,
            hand: self.hand,
            minCount: jLoc.discardCount,
            maxCount: jLoc.discardCount,
            onConfirm: ({ discardInstanceIds }) =>
              dispatch({
                type: ActionType.PLACE_WORKER_JOURNEY,
                playerId: obs.viewerId,
                journeyId: jLoc.id,
                discardInstanceIds,
              }),
          }),
        );
      }
      dom.journeyLocs.appendChild(btn);
    });

    // 4) Ereignisse (4 Einfache direkt auf der Flusslinie unter ihren gemalten Bereichen + 4 Besondere in den oberen Ecken)
    const RIVER_EVENT_COORDS = [
      { left: 20.5, top: 24.5 }, // Die große Fahrt (unter dem Segelschiff)
      { left: 36, top: 29.5 },   // Expedition des Kartographen (unter dem Zelt/Kartentisch)
      { left: 64, top: 29.5 },   // Herbstfest (unter dem Erntetisch)
      { left: 77.5, top: 23.5 }, // Monument der Stadt (unter dem Stein-Obelisk)
    ];
    const legalBasicEv = new Set(
      obs.legalActions.filter((a) => a.type === ActionType.CLAIM_BASIC_EVENT).map((a) => a.eventId),
    );
    const legalSpecialEv = new Set(
      obs.legalActions.filter((a) => a.type === ActionType.CLAIM_SPECIAL_EVENT).map((a) => a.eventId),
    );
    dom.basicEventsRiver.replaceChildren();
    dom.specialEventsLeft.replaceChildren();
    dom.specialEventsRight.replaceChildren();

    Object.entries(obs.board.basicEvents).forEach(([evId, slot], bIdx) => {
      const def = app.catalog.basicEventsById.get(evId);
      const clickable = humanTurn && legalBasicEv.has(evId);
      const btn = make(
        "button",
        `loc-tile river-event-pill${clickable ? " is-clickable" : ""}${slot.claimedBy !== null ? " loc-event-claimed" : ""}`,
      );
      btn.type = "button";
      btn.disabled = !clickable;
      attachHoverTip(btn, {
        title: def.name,
        sub: slot.claimedBy !== null ? `Erledigt von ${playerName(slot.claimedBy)}` : `Spektakel · ${def.points} Punkte`,
        body: def.effect_description,
      });
      const pos = RIVER_EVENT_COORDS[bIdx] ?? { left: 25 + bIdx * 16, top: 28 };
      btn.style.left = `${pos.left}%`;
      btn.style.top = `${pos.top}%`;
      btn.append(
        make("strong", "", def.name),
        slot.claimedBy !== null
          ? make("span", "muted small", `✓ ${playerName(slot.claimedBy)}`)
          : buildIconRow([{ amount: def.points, icon: "points", title: "Punkte" }]),
      );
      if (clickable) {
        btn.addEventListener("click", () =>
          dispatch({ type: ActionType.CLAIM_BASIC_EVENT, playerId: obs.viewerId, eventId: evId }),
        );
      }
      dom.basicEventsRiver.appendChild(btn);
    });

    Object.entries(obs.board.specialEvents).forEach(([evId, slot], sIdx) => {
      const def = app.catalog.specialEventsById.get(evId);
      const clickable = humanTurn && legalSpecialEv.has(evId);
      const reqCards = (def.effect_definition?.requirement?.cards ?? [])
        .map((cid) => app.catalog.cardsById.get(cid)?.name ?? cid)
        .filter(Boolean);

      const wrap = make("div", `special-ev-wrap${sIdx >= 2 ? " is-right" : ""}`);
      const btn = make(
        "button",
        `special-ev-card${clickable ? " is-clickable" : ""}${slot.claimedBy !== null ? " is-claimed" : ""}`,
      );
      btn.type = "button";
      btn.disabled = !clickable;
      const specSub = [
        def.points > 0 ? `${def.points} Punkte` : "Variable Endwertung",
        reqCards.length ? `Benötigt: ${reqCards.join(" + ")}` : "",
        slot.claimedBy !== null ? `Erledigt: ${playerName(slot.claimedBy)}` : "",
      ].filter(Boolean).join(" · ");
      attachHoverTip(btn, {
        title: def.name,
        sub: specSub,
        body: def.effect_description,
      });

      // Eichental-Kopfzeile: Links Arbeiter-Kreis · Rechts goldenes Siegpunkt-Siegel
      const topRow = make("div", "special-ev-top");
      const workerSlot = make(
        "span",
        `special-ev-slot${slot.claimedBy !== null ? " is-taken" : ""}`,
        slot.claimedBy !== null ? "✓" : "",
      );
      const ptsMedal = make("span", "special-ev-pts", def.points > 0 ? String(def.points) : "★");
      topRow.append(workerSlot, ptsMedal);

      // Pergament-Plakette mit Event-Titel, benötigter Kartenpaarung & kompakten Effekt-Icons
      const plaque = make("div", "special-ev-plaque");
      plaque.appendChild(make("div", "special-ev-title", def.name));
      if (slot.claimedBy !== null) {
        plaque.appendChild(make("div", "special-ev-claimed-by", `✓ ${playerName(slot.claimedBy)}`));
      } else {
        if (reqCards.length > 0) {
          plaque.appendChild(make("div", "special-ev-req", reqCards.join(" + ")));
        }
        const evSym = buildSpecialEventSymbolEffect(evId, createIcon);
        if (evSym) plaque.appendChild(evSym);
      }

      btn.append(topRow, plaque);
      if (clickable) {
        btn.addEventListener("click", () => {
          if (evId === "special_event_die_warzen_heilung") {
            openModal({
              title: def.name,
              desc: "Zahle 2 Beeren und wähle genau 2 Stadtkarten zum Abwerfen (6 Punkte):",
              cancellable: true,
              confirmText: "Bonuskarte erledigen",
              buildBody(container) {
                const picked = new Set();
                const list = make("div", "choice-list");
                for (const c of self.city) {
                  const cDef = app.catalog.cardsById.get(c.cardId);
                  const row = make("label", "choice-option");
                  const cb = make("input");
                  cb.type = "checkbox";
                  cb.addEventListener("change", () => {
                    if (cb.checked) {
                      if (picked.size >= 2) {
                        cb.checked = false;
                        showToast("Genau 2 Stadtkarten wählen.");
                        return;
                      }
                      picked.add(c.instanceId);
                    } else {
                      picked.delete(c.instanceId);
                    }
                  });
                  row.append(cb, make("span", "", `${cDef?.name ?? c.cardId} (${cDef?.points ?? 0} Pkt.)`));
                  list.appendChild(row);
                }
                container.appendChild(list);
                return () => {
                  if (picked.size !== 2) {
                    showToast("Bitte genau 2 Stadtkarten zum Abwerfen wählen.");
                    return null;
                  }
                  return { discardCityInstanceIds: [...picked] };
                };
              },
              onConfirm: (data) =>
                dispatch({ type: ActionType.CLAIM_SPECIAL_EVENT, playerId: obs.viewerId, eventId: evId, ...data }),
            });
          } else if (evId === "special_event_eine_exzellente_marketing_strategie") {
            const activeOpps = obs.players.filter((p) => !p.isSelf && !p.passed);
            const totalOwned = ALL_RESOURCES.reduce((s, r) => s + (self.resources[r] ?? 0), 0);
            const maxGive = Math.min(3, totalOwned);
            openModal({
              title: def.name,
              desc: `Gib bis zu ${maxGive} Ressource(n) an Mitspieler ab und erhalte je 2 Punkte-Marker:`,
              cancellable: true,
              confirmText: "Ereignis erledigen",
              buildBody(container) {
                const counts = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };
                let oppSel = null;
                if (activeOpps.length > 0) {
                  oppSel = make("select");
                  for (const o of activeOpps) {
                    const opt = make("option", "", `Ressourcen an: ${playerName(o.playerId)}`);
                    opt.value = String(o.playerId);
                    oppSel.appendChild(opt);
                  }
                  container.appendChild(oppSel);
                }
                const list = make("div", "choice-list");
                for (const r of ALL_RESOURCES) {
                  const cap = Math.min(maxGive, self.resources[r] ?? 0);
                  if (cap <= 0) continue;
                  const row = make("div", "choice-option");
                  const sel = make("select");
                  for (let k = 0; k <= cap; k += 1) {
                    const o = make("option", "", `${k}× ${RES_TITLES[r]}`);
                    o.value = String(k);
                    sel.appendChild(o);
                  }
                  sel.addEventListener("change", () => { counts[r] = Number(sel.value); });
                  row.append(createIcon(r), make("span", "", `${RES_TITLES[r]} (Vorrat: ${self.resources[r]})`), sel);
                  list.appendChild(row);
                }
                container.appendChild(list);
                return () => {
                  const giveResources = [];
                  const targetPlayerId = oppSel ? Number(oppSel.value) : undefined;
                  for (const r of ALL_RESOURCES) {
                    for (let k = 0; k < counts[r]; k += 1) {
                      giveResources.push({ resource: r, ...(targetPlayerId !== undefined ? { targetPlayerId } : {}) });
                    }
                  }
                  if (giveResources.length > maxGive) {
                    showToast(`Maximal ${maxGive} Ressourcen abgebbar.`);
                    return null;
                  }
                  return { giveResources };
                };
              },
              onConfirm: (data) =>
                dispatch({ type: ActionType.CLAIM_SPECIAL_EVENT, playerId: obs.viewerId, eventId: evId, ...data }),
            });
          } else if (evId === "special_event_eine_erfolgreiche_stadt") {
            const recallable = listRecallableOwnWorkers(obs);
            if (recallable.length > 0) {
              openModal({
                title: def.name,
                desc: "Wähle 1 deiner eingesetzten Tiere, das du sofort zurückholen möchtest (4 Punkte):",
                cancellable: true,
                confirmText: "Ereignis erledigen",
                buildBody(container) {
                  const sel = make("select");
                  const selfOpt = make("option", "", "Das gerade eingesetzte Tier direkt zurücknehmen");
                  selfOpt.value = "";
                  sel.appendChild(selfOpt);
                  recallable.forEach((w, idx) => {
                    const o = make("option", "", w.label);
                    o.value = String(idx);
                    sel.appendChild(o);
                  });
                  container.appendChild(sel);
                  return () => (sel.value === "" ? {} : { recallWorkerFrom: recallable[Number(sel.value)].from });
                },
                onConfirm: (data) =>
                  dispatch({ type: ActionType.CLAIM_SPECIAL_EVENT, playerId: obs.viewerId, eventId: evId, ...data }),
              });
            } else {
              dispatch({ type: ActionType.CLAIM_SPECIAL_EVENT, playerId: obs.viewerId, eventId: evId });
            }
          } else {
            dispatch({ type: ActionType.CLAIM_SPECIAL_EVENT, playerId: obs.viewerId, eventId: evId });
          }
        });
      }

      wrap.append(btn);
      (sIdx < 2 ? dom.specialEventsLeft : dom.specialEventsRight).appendChild(wrap);
    });

    // Prüft ob eine Karte durch einen blauen Ausspiel-Vorteil (Gastwirt, Kran, Richterin, Verlies) spielbar wird
    const canPlayViaGovernance = (cardInst) => {
      const def = app.catalog.cardsById.get(cardInst.cardId);
      if (!def) return false;
      // Grund-Platz/Einzigartigkeits-Prüfung (Narr geht in fremde Stadt, Ruine ersetzt Bauwerk)
      if (def.id === "critter_narr") {
        if (!obs.players.some((p) => !p.isSelf && getUsedCitySpaces(p.city) < 15)) return false;
      } else if (def.id === "construction_ruine") {
        if (!self.city.some((c) => app.catalog.cardsById.get(c.cardId)?.category === "construction")) return false;
      } else {
        if (def.unique && self.city.some((c) => c.cardId === def.id)) return false;
      }
      const usedSpaces = getUsedCitySpaces(self.city);
      const takesNoSpace =
        def.id === "critter_wanderin" ||
        (def.id === "critter_ehefrau" &&
          self.city.filter((c) => c.cardId === "critter_ehemann").length >
            self.city.filter((c) => c.cardId === "critter_ehefrau").length) ||
        (def.id === "critter_ehemann" &&
          self.city.filter((c) => c.cardId === "critter_ehefrau").length >
            self.city.filter((c) => c.cardId === "critter_ehemann").length);
      const cityFull = def.id !== "critter_narr" && !takesNoSpace && usedSpaces >= 15;

      const { affordable: aff3 } = computeOptimalDiscount(def.cost, self.resources, 3);
      // Schankwirt, Holzkran & Kerker machen beim Ausspielen 1 Stadtplatz frei -> auch bei 15/15 erlaubt!
      if (aff3 && def.category === "critter" && self.city.some((c) => c.cardId === "critter_gastwirt")) return true;
      if (aff3 && def.category === "construction" && self.city.some((c) => c.cardId === "construction_kran")) return true;
      const dungeon = self.city.find((c) => c.cardId === "construction_verlies");
      const hasRanger = self.city.some((c) => c.cardId === "critter_waldlaeufer");
      if (aff3 && dungeon && (dungeon.tuckedCount ?? 0) < (hasRanger ? 2 : 1)) {
        const hasPrisoner = self.city.some((c) => {
          const cDef = app.catalog.cardsById.get(c.cardId);
          if (cDef?.category !== "critter") return false;
          if ((dungeon.tuckedCount ?? 0) === 1 && c.cardId === "critter_waldlaeufer") return false;
          return true;
        });
        if (hasPrisoner) return true;
      }
      if (cityFull) return false;
      if (self.city.some((c) => c.cardId === "critter_richterin")) {
        let deficit = 0;
        let surplus = 0;
        for (const r of ALL_RESOURCES) {
          const need = def.cost?.[r] ?? 0;
          const have = self.resources?.[r] ?? 0;
          if (have < need) deficit += need - have;
          else surplus += have - need;
        }
        if (deficit <= 1 && (deficit === 0 || surplus >= 1)) return true;
      }
      return false;
    };

    // 5) Wiese
    const playableMeadow = new Set(
      obs.legalActions
        .filter((a) => a.type === ActionType.PLAY_CARD && a.source === "meadow")
        .map((a) => a.instanceId),
    );
    const freeMeadow = new Set(
      obs.legalActions
        .filter(
          (a) =>
            a.type === ActionType.PLAY_CARD &&
            a.source === "meadow" &&
            a.paymentMode === "occupied_token",
        )
        .map((a) => a.instanceId),
    );
    dom.meadowArea.replaceChildren();
    for (const card of obs.meadow) {
      const canPlay = humanTurn && (playableMeadow.has(card.instanceId) || canPlayViaGovernance(card));
      dom.meadowArea.appendChild(
        renderCardTile(card, {
          playable: canPlay,
          freeTag: canPlay && freeMeadow.has(card.instanceId),
          onClick: canPlay ? () => openPlayCardModal(obs, "meadow", card) : null,
        }),
      );
    }

    // 6) Eigene Stadt
    const legalOwnDest = new Set(
      obs.legalActions
        .filter((a) => a.type === ActionType.PLACE_WORKER_CARD && a.ownerPlayerId === obs.viewerId)
        .map((a) => a.cardInstanceId),
    );
    dom.selfCity.replaceChildren();
    if (self.city.length === 0) {
      dom.selfCity.appendChild(make("p", "muted", "Noch keine Karten in deiner Stadt."));
    }
    const isGameEnd = obs.phase === GamePhase.GAME_END;
    for (let cIdx = 0; cIdx < self.city.length; cIdx += 1) {
      const card = self.city[cIdx];
      const canWork = humanTurn && legalOwnDest.has(card.instanceId);
      const tags = [];
      if (card.occupiedToken) tags.push("Besetzt");
      if (card.pointTokens > 0 && !isGameEnd) tags.push(`⭐ ${card.pointTokens}`);
      const storedText = formatCostShort(card.storedResources);
      if (storedText !== "0") tags.push(`Vorrat: ${storedText}`);
      if (card.tuckedCount > 0) tags.push(`Darunter: ${card.tuckedCount}`);
      if (canWork) tags.push("🐾 Ort nutzen");

      dom.selfCity.appendChild(
        renderCardTile(card, {
          playable: canWork,
          extraTags: tags,
          workerSlotInfo: getCardWorkerSlotInfo(card, self.city),
          endgamePoints: isGameEnd ? computeCityCardEndgamePoints(self, card, cIdx) : null,
          onClick: canWork
            ? () => {
              if (card.cardId === "construction_ausguck") {
                openModal({
                  title: "Wachturm — Standardort oder Zusatzort kopieren",
                  desc: "Wähle einen beliebigen Standardort oder ausliegenden Zusatzort:",
                  buildBody(container) {
                    const sel = make("select");
                    const opts = [];
                    for (const bl of BASIC_LOCATIONS) {
                      opts.push({ label: `Standardort: ${bl.name}`, target: { zone: "basic", locationId: bl.id } });
                    }
                    for (const fl of obs.board.forestLocations) {
                      const fDef = app.catalog.forestById.get(fl.cardId);
                      opts.push({ label: `Zusatzort: ${fDef?.name ?? fl.cardId}`, target: { zone: "forest", forestCardId: fl.cardId } });
                    }
                    opts.forEach((o, i) => {
                      const opt = make("option", "", o.label);
                      opt.value = String(i);
                      sel.appendChild(opt);
                    });
                    container.appendChild(sel);
                    return () => opts[Number(sel.value)].target;
                  },
                  onConfirm: (copyTarget) => {
                    const send = (extra = {}) =>
                      dispatch({
                        type: ActionType.PLACE_WORKER_CARD,
                        playerId: obs.viewerId,
                        ownerPlayerId: obs.viewerId,
                        cardInstanceId: card.instanceId,
                        copyTarget: { ...copyTarget, ...extra },
                      });
                    if (copyTarget.zone === "forest") {
                      const fid = copyTarget.forestCardId;
                      if (fid === "forest_05_zwei_karten_eine_ressource") {
                        return openResourcePickModal("Wachturm → Zusatzort", "Wähle 1 beliebige Ressource:", 1, ALL_RESOURCES, (res) => send({ chosenResources: res }));
                      }
                      if (fid === "forest_06_zwei_beliebige_ressourcen") {
                        return openResourcePickModal("Wachturm → Zusatzort", "Wähle 2 beliebige Ressourcen:", 2, ALL_RESOURCES, (res) => send({ chosenResources: res }));
                      }
                      if (fid === "forest_04_abwerfen_fuer_ressourcen") {
                        return openHandDiscardModal({
                          title: "Wachturm → Zusatzort",
                          desc: "Wähle bis zu 3 Handkarten zum Abwerfen und je 1 Ressource:",
                          hand: self.hand,
                          minCount: 0,
                          maxCount: Math.min(3, self.hand.length),
                          resourcesPerCards: 1,
                          onConfirm: ({ discardInstanceIds, chosenResources }) => send({ discardInstanceIds, chosenResources }),
                        });
                      }
                      if (fid === "forest_08_abwerfen_und_doppelt_ziehen") {
                        return openHandDiscardModal({
                          title: "Wachturm → Zusatzort",
                          desc: "Wähle Handkarten zum Abwerfen (ziehst doppelt so viele):",
                          hand: self.hand,
                          minCount: 0,
                          maxCount: self.hand.length,
                          onConfirm: ({ discardInstanceIds }) => send({ discardInstanceIds }),
                        });
                      }
                      if (fid === "forest_01_kopiere_einfachen_ort") {
                        return openModal({
                          title: "Wachturm → Zusatzort",
                          desc: "Welchen Standardort kopieren?",
                          buildBody(c2) {
                            const s2 = make("select");
                            for (const bl of BASIC_LOCATIONS) {
                              const o = make("option", "", bl.name);
                              o.value = bl.id;
                              s2.appendChild(o);
                            }
                            c2.appendChild(s2);
                            return () => s2.value;
                          },
                          onConfirm: (copyBasicLocationId) => send({ copyBasicLocationId }),
                        });
                      }
                    }
                    send();
                  },
                });
              } else if (card.cardId === "construction_friedhof") {
                openModal({
                  title: "Gedenkgarten — 4 Karten aufdecken",
                  desc: "Von welchem Stapel möchtest du 4 Karten aufdecken (1 kostenlos ausspielen, Rest abwerfen)?",
                  cancellable: true,
                  confirmText: null,
                  onConfirm: null,
                  buildBody(container) {
                    const list = make("div", "choice-list");
                    const deckBtn = make("button", "btn btn-primary", `Nachziehstapel (${obs.drawPileCount} Karten)`);
                    deckBtn.type = "button";
                    deckBtn.disabled = obs.drawPileCount === 0;
                    deckBtn.addEventListener("click", () =>
                      dispatch({
                        type: ActionType.PLACE_WORKER_CARD,
                        playerId: obs.viewerId,
                        ownerPlayerId: obs.viewerId,
                        cardInstanceId: card.instanceId,
                        pile: "deck",
                      }),
                    );
                    const discBtn = make("button", "btn btn-primary", `Ablagestapel (${obs.discardPileCount} Karten)`);
                    discBtn.type = "button";
                    discBtn.disabled = obs.discardPileCount === 0;
                    discBtn.addEventListener("click", () =>
                      dispatch({
                        type: ActionType.PLACE_WORKER_CARD,
                        playerId: obs.viewerId,
                        ownerPlayerId: obs.viewerId,
                        cardInstanceId: card.instanceId,
                        pile: "discard",
                      }),
                    );
                    list.append(deckBtn, discBtn);
                    container.appendChild(list);
                  },
                });
              } else if (card.cardId === "construction_kloster") {
                const totalRes = ALL_RESOURCES.reduce((s, r) => s + (self.resources[r] ?? 0), 0);
                if (totalRes < 2) {
                  showToast("Abtei erfordert 2 Ressourcen zum Abgeben.");
                  return;
                }
                const activeOpps = obs.players.filter((p) => !p.isSelf && !p.passed);
                openModal({
                  title: "Abtei — 2 Ressourcen abgeben für 4 Punkte",
                  desc: "Wähle genau 2 eigene Ressourcen und einen Empfänger (Arbeiter bleibt bis Spielende in der Abtei):",
                  cancellable: true,
                  confirmText: "Abgeben & 4 ⭐ erhalten",
                  buildBody(container) {
                    let oppSel = null;
                    if (activeOpps.length > 0) {
                      oppSel = make("select");
                      for (const o of activeOpps) {
                        const opt = make("option", "", `Empfänger: ${playerName(o.playerId)}`);
                        opt.value = String(o.playerId);
                        oppSel.appendChild(opt);
                      }
                      container.appendChild(oppSel);
                    }
                    const owned = ALL_RESOURCES.filter((r) => (self.resources[r] ?? 0) > 0);
                    const pick = [owned[0], (self.resources[owned[0]] ?? 0) >= 2 ? owned[0] : (owned[1] ?? owned[0])];
                    for (let i = 0; i < 2; i += 1) {
                      const row = make("div", "res-picker-row");
                      const btns = [];
                      for (const r of owned) {
                        const b = make("button", `res-pick-btn${pick[i] === r ? " selected" : ""}`);
                        b.type = "button";
                        b.title = RES_TITLES[r];
                        b.appendChild(createIcon(r));
                        b.addEventListener("click", () => {
                          pick[i] = r;
                          btns.forEach((x) => x.classList.remove("selected"));
                          b.classList.add("selected");
                        });
                        btns.push(b);
                        row.appendChild(b);
                      }
                      container.appendChild(row);
                    }
                    return () => {
                      const need = {};
                      for (const r of pick) need[r] = (need[r] ?? 0) + 1;
                      for (const [r, cnt] of Object.entries(need)) {
                        if (cnt > (self.resources[r] ?? 0)) {
                          showToast(`Nicht genug ${RES_TITLES[r]} im Vorrat.`);
                          return null;
                        }
                      }
                      return {
                        giveResources: pick.slice(),
                        ...(oppSel ? { targetPlayerId: Number(oppSel.value) } : {}),
                      };
                    };
                  },
                  onConfirm: (data) =>
                    dispatch({
                      type: ActionType.PLACE_WORKER_CARD,
                      playerId: obs.viewerId,
                      ownerPlayerId: obs.viewerId,
                      cardInstanceId: card.instanceId,
                      ...data,
                    }),
                });
              } else {
                dispatch({
                  type: ActionType.PLACE_WORKER_CARD,
                  playerId: obs.viewerId,
                  ownerPlayerId: obs.viewerId,
                  cardInstanceId: card.instanceId,
                });
              }
            }
            : null,
        }),
      );
    }

    // 7) Eigene Hand
    const playableHand = new Set(
      obs.legalActions
        .filter((a) => a.type === ActionType.PLAY_CARD && a.source === "hand")
        .map((a) => a.instanceId),
    );
    const freeHand = new Set(
      obs.legalActions
        .filter(
          (a) =>
            a.type === ActionType.PLAY_CARD &&
            a.source === "hand" &&
            a.paymentMode === "occupied_token",
        )
        .map((a) => a.instanceId),
    );
    dom.selfHand.replaceChildren();
    if (self.hand.length === 0) {
      dom.selfHand.appendChild(make("p", "muted", "Keine Handkarten."));
    }
    for (const card of self.hand) {
      const canPlay = humanTurn && (playableHand.has(card.instanceId) || canPlayViaGovernance(card));
      dom.selfHand.appendChild(
        renderCardTile(card, {
          playable: canPlay,
          freeTag: canPlay && freeHand.has(card.instanceId),
          onClick: canPlay ? () => openPlayCardModal(obs, "hand", card) : null,
        }),
      );
    }

    // 8) Mitspieler
    dom.opponentsArea.replaceChildren();
    for (const p of obs.players) {
      if (p.isSelf) continue;
      const box = make("article", `opp-card${obs.actingPlayer === p.playerId ? " is-active" : ""}`);
      const head = make("div", "opp-head");
      const seasonBadge = make("span", "badge badge-season");
      seasonBadge.append(createIcon(p.season), make("span", "", SEASON_LABELS[p.season] ?? p.season));
      head.append(
        make("strong", "", `${playerName(p.playerId)}${p.passed ? " (Beendet)" : ""}`),
        seasonBadge,
      );
      const stats = make("div", "opp-stats-row");
      const addStat = (icon, text, title) => {
        const s = make("span", "opp-stat");
        if (title) s.title = title;
        s.append(createIcon(icon), make("span", "", text));
        stats.appendChild(s);
      };
      addStat("worker", `${p.availableWorkers}/${p.totalWorkers}`, "Arbeiter");
      addStat("zweige", String(p.resources.zweige), "Zweige");
      addStat("harz", String(p.resources.harz), "Harz");
      addStat("kiesel", String(p.resources.kiesel), "Kiesel");
      addStat("beeren", String(p.resources.beeren), "Beeren");
      addStat("points", String(p.pointTokens), "Punkte-Marker");
      addStat("card", String(p.handCount), "Handkarten");
      const miniGrid = make("div", "opp-city-mini-grid");
      if (p.city.length === 0) {
        miniGrid.appendChild(make("span", "muted small", "Noch keine Karten in der Stadt."));
      }
      for (let cIdx = 0; cIdx < p.city.length; cIdx += 1) {
        const c = p.city[cIdx];
        const canVisit =
          humanTurn &&
          obs.legalActions.some(
            (a) =>
              a.type === ActionType.PLACE_WORKER_CARD &&
              a.ownerPlayerId === p.playerId &&
              a.cardInstanceId === c.instanceId,
          );
        const tags = [];
        if (c.occupiedToken) tags.push("Besetzt");
        if (c.pointTokens > 0 && !isGameEnd) tags.push(`⭐ ${c.pointTokens}`);
        if (canVisit) tags.push("🐾 Besuchen");

        const miniCard = renderCardTile(c, {
          playable: canVisit,
          extraTags: tags,
          workerSlotInfo: getCardWorkerSlotInfo(c, p.city),
          endgamePoints: isGameEnd ? computeCityCardEndgamePoints(p, c, cIdx) : null,
          onClick: canVisit
            ? () =>
              dispatch({
                type: ActionType.PLACE_WORKER_CARD,
                playerId: obs.viewerId,
                ownerPlayerId: p.playerId,
                cardInstanceId: c.instanceId,
              })
            : null,
        });
        miniCard.classList.add("ev-card-mini");
        miniGrid.appendChild(miniCard);
      }
      box.append(head, stats, miniGrid);
      dom.opponentsArea.appendChild(box);
    }

    // 9) Verlauf
    dom.eventLog.replaceChildren();
    for (const line of app.logs) {
      dom.eventLog.appendChild(make("li", "", line));
    }

    // 10) Offene Entscheidung oder Spielende
    renderPendingChoiceModal(obs);
    renderResultModal(obs);
  }

  function renderResultModal(obs) {
    if (obs.phase !== GamePhase.GAME_END || !obs.finalScores) {
      dom.resultOverlay.hidden = true;
      return;
    }
    const winnerNames = obs.winners.map((id) => playerName(id)).join(" & ");
    dom.resultTitle.textContent = "Spielende — Endwertung";
    dom.resultSubtitle.textContent =
      obs.winners.length > 1 ? `Geteilter Sieg: ${winnerNames}!` : `Sieger: ${winnerNames}!`;

    const table = make("table", "score-table");
    const thead = make("thead");
    const hr = make("tr");
    for (const [label, isNum] of [
      ["Spieler", false],
      ["Karten", true],
      ["Marker", true],
      ["Wohlstand", true],
      ["Besuch", true],
      ["Spekt. & Bonus", true],
      ["Gesamt", true],
    ]) {
      hr.appendChild(make("th", isNum ? "num" : "", label));
    }
    thead.appendChild(hr);
    const tbody = make("tbody");
    const winSet = new Set(obs.winners);
    for (const s of obs.finalScores) {
      const tr = make("tr", winSet.has(s.playerId) ? "is-winner" : "");
      tr.append(
        make("td", "", playerName(s.playerId)),
        make("td", "num", String(s.cardPoints)),
        make("td", "num", String(s.tokenPoints)),
        make("td", "num", String(s.prosperityPoints)),
        make("td", "num", String(s.journeyPoints)),
        make("td", "num", String(s.basicEventPoints + s.specialEventPoints)),
        make("td", "num", String(s.totalPoints)),
      );
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    dom.resultTableWrap.replaceChildren(table);

    dom.resultActions.replaceChildren();
    const inspectBoardBtn = make("button", "btn btn-ghost", "🔍 Spielfeld ansehen");
    inspectBoardBtn.type = "button";
    inspectBoardBtn.addEventListener("click", () => {
      app.resultDismissed = true;
      dom.resultOverlay.hidden = true;
    });
    dom.resultActions.appendChild(inspectBoardBtn);

    if (app.mode !== "mp_client") {
      const replayBtn = make("button", "btn btn-ghost", "Gleicher Seed nochmal");
      replayBtn.type = "button";
      replayBtn.addEventListener("click", () => {
        if (app.mode === "mp_host") app.mpHost?.startGame();
        else startLocalGame(app.gameSeed);
      });
      const newBtn = make("button", "btn btn-primary", "Neues Spiel");
      newBtn.type = "button";
      newBtn.addEventListener("click", showSetup);
      dom.resultActions.append(replayBtn, newBtn);
    }
    if (!app.resultDismissed) hideHoverTip();
    dom.resultOverlay.hidden = app.resultDismissed;
  }

  // --- Setup & Lobby ---
  function renderSetupSeats() {
    const count = Number(dom.playerCount.value);
    while (app.seats.length < count) {
      const i = app.seats.length;
      app.seats.push({
        name: DEFAULT_NAMES[i] ?? `Spieler ${i + 1}`,
        controller: i === 0 ? "human" : i === 1 ? "hard" : "medium",
      });
    }
    app.seats.length = count;
    dom.seatsWrap.replaceChildren();
    app.seats.forEach((seat, idx) => {
      const row = make("div", "seat-row");
      const inp = /** @type {HTMLInputElement} */ (make("input"));
      inp.value = seat.name;
      inp.maxLength = 20;
      inp.addEventListener("input", () => { seat.name = inp.value.trim() || `Spieler ${idx + 1}`; });

      const sel = /** @type {HTMLSelectElement} */ (make("select"));
      for (const [val, label] of [
        ["human", "Mensch"],
        ["hard", "Bot: Schwer (AlphaZero v8 · MCTS + Policy/Value)"],
        ["medium", "Bot: Mittel (KI v6 · 2-Ply + MLP)"],
        ["easy", "Bot: Leicht (KI v4 · Linear)"],
        ["heuristic", "Bot: Einsteiger (Heuristik)"],
        ["random", "Bot: Zufall"],
      ]) {
        const opt = make("option", "", label);
        opt.value = val;
        if (val === seat.controller) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener("change", () => { seat.controller = sel.value; });
      row.append(inp, sel);
      dom.seatsWrap.appendChild(row);
    });
  }

  function disconnectMp() {
    app.mpHost?.close();
    app.mpHost = null;
    app.mpClient?.leave();
    app.mpClient = null;
    app.mpLobby = null;
    app.mpObs = null;
    app.mpMyId = null;
    app.mode = "local";
  }

  function switchTab(tab) {
    const isLocal = tab === "local";
    dom.tabLocal.classList.toggle("active", isLocal);
    dom.tabMp.classList.toggle("active", !isLocal);
    dom.localPanel.hidden = !isLocal;
    dom.mpPanel.hidden = isLocal;
  }

  function renderMpLobby() {
    const lobby = app.mpLobby;
    dom.mpEntry.hidden = Boolean(lobby);
    dom.mpLobby.hidden = !lobby;
    if (!lobby) return;
    dom.mpRoomCode.textContent = lobby.roomCode;
    dom.mpSeatList.replaceChildren();
    for (const s of lobby.seats) {
      const li = make("li");
      li.append(
        make("span", "", s.name),
        make("span", "badge", s.isHost ? "Host" : s.controller === "human" ? "Mensch" : `Bot (${s.controller})`),
      );
      dom.mpSeatList.appendChild(li);
    }
    const isHost = app.mode === "mp_host";
    dom.mpHostControls.hidden = !isHost;
    dom.mpClientWait.hidden = isHost;
    if (isHost) dom.btnMpStart.disabled = lobby.seats.length < 2;
  }

  function syncMpLobby(lobby) {
    app.mpLobby = lobby;
    app.seats = lobby.seats.map((s) => ({ name: s.name, controller: s.controller }));
    if (lobby.status === "in_game") {
      dom.setupScreen.hidden = true;
      dom.gameScreen.hidden = false;
      dom.hudInfo.hidden = false;
      dom.btnLog.hidden = false;
      dom.btnNewGame.hidden = false;
    } else {
      dom.gameScreen.hidden = true;
      dom.setupScreen.hidden = false;
      switchTab("mp");
      renderMpLobby();
    }
  }

  function startLocalGame(overrideSeed) {
    if (!app.catalog) return;
    disconnectMp();
    clearBotTimer();
    app.mode = "local";
    app.botSpeedMs = Number(dom.botSpeed.value) || 480;
    app.gameSeed = overrideSeed ?? (dom.seedInput.value.trim() || `evd-${Date.now().toString(36)}`);
    app.logs = [];
    app.humanTrajectories = {};
    app.aiLearnedForMatch = false;
    app.resultDismissed = false;
    app.undoStack = [];
    app.bots = app.seats.map((s, idx) => {
      if (s.controller === "human") return null;
      const b =
        s.controller === "hard"
          ? aiManager.createPlayingBot(`mcts-v7#${idx}`, app.gameSeed)
          : s.controller === "medium"
            ? createLookaheadBot({
              id: `v6-med#${idx}`,
              modelJson: app.mediumModel,
              depth: 2,
              maxPly1: 18,
              beamWidth: 5,
              maxPly2: 7,
              seed: app.gameSeed,
            })
            : s.controller === "easy"
              ? (() => {
                const lin = createLinearTdBot({ id: `v4-easy#${idx}`, epsilon: 0, recordTrajectory: false });
                if (app.linearModel) lin.importModel(app.linearModel);
                return lin;
              })()
              : s.controller === "random"
                ? createRandomBot({ id: `random#${idx}`, seed: app.gameSeed })
                : createHeuristicBot({ id: `heuristic#${idx}`, seed: app.gameSeed });
      b.reset?.(idx, app.gameSeed);
      return b;
    });
    const created = createGame({ numPlayers: app.seats.length, seed: app.gameSeed, catalog: app.catalog });
    app.state = created.state;
    appendEvents(created.events);

    dom.setupScreen.hidden = true;
    dom.gameScreen.hidden = false;
    dom.hudInfo.hidden = false;
    dom.btnLog.hidden = false;
    dom.btnNewGame.hidden = false;
    dom.resultOverlay.hidden = true;
    dom.choiceOverlay.hidden = true;
    render();
    scheduleBot();
  }

  function showSetup() {
    clearBotTimer();
    disconnectMp();
    app.state = null;
    app.undoStack = [];
    dom.gameScreen.hidden = true;
    dom.hudInfo.hidden = true;
    dom.btnLog.hidden = true;
    dom.btnNewGame.hidden = true;
    dom.logPanel.hidden = true;
    dom.choiceOverlay.hidden = true;
    dom.resultOverlay.hidden = true;
    dom.setupScreen.hidden = false;
    renderMpLobby();
  }

  // Event-Bindings
  dom.playerCount.addEventListener("change", renderSetupSeats);
  dom.btnStart.addEventListener("click", () => startLocalGame());
  dom.btnNewGame.addEventListener("click", showSetup);
  dom.tabLocal.addEventListener("click", () => switchTab("local"));
  dom.tabMp.addEventListener("click", () => { switchTab("mp"); renderMpLobby(); });
  dom.btnLog.addEventListener("click", () => { dom.logPanel.hidden = !dom.logPanel.hidden; });
  dom.btnCloseLog.addEventListener("click", () => { dom.logPanel.hidden = true; });
  dom.btnChoiceCancel.addEventListener("click", () => { dom.choiceOverlay.hidden = true; });

  const updateSoundBtn = () => {
    dom.btnSound.textContent = sound.isMuted() ? "🔇" : "🔊";
  };
  dom.btnSound.addEventListener("click", () => { sound.toggleMute(); updateSoundBtn(); });
  updateSoundBtn();

  dom.btnHaven.addEventListener("click", () => {
    const obs = getObs();
    if (!obs) return;
    const self = obs.players[obs.viewerId];
    openHandDiscardModal({
      title: "Das Lagerfeuer",
      desc: "Wähle eine gerade Anzahl Handkarten zum Abwerfen (für je 2 Karten erhältst du 1 beliebige Ressource):",
      hand: self.hand,
      minCount: 0,
      maxCount: self.hand.length,
      evenOnly: true,
      resourcesPerCards: 2,
      onConfirm: ({ discardInstanceIds, chosenResources }) =>
        dispatch({
          type: ActionType.PLACE_WORKER_HAVEN,
          playerId: obs.viewerId,
          discardInstanceIds,
          chosenResources,
        }),
    });
  });

  dom.btnSeasonAction.addEventListener("click", () => {
    const obs = getObs();
    if (!obs) return;
    const self = obs.players[obs.viewerId];
    if (self.season === Season.AUTUMN) {
      dispatch({ type: ActionType.PASS, playerId: obs.viewerId });
      return;
    }

    const launchSeason = (clockTowerReactivate = null) => {
      const dispatchSeason = (meadowInstanceIds = undefined) => {
        const action = { type: ActionType.PREPARE_FOR_SEASON, playerId: obs.viewerId };
        if (meadowInstanceIds) action.meadowInstanceIds = meadowInstanceIds;
        if (clockTowerReactivate) action.clockTowerReactivate = clockTowerReactivate;
        dispatch(action);
      };

      // Frühling -> Sommer: Spieler darf visuell wählen, welche bis zu 2 Wiesenkarten er nimmt!
      if (self.season === Season.SPRING) {
        const maxTake = Math.min(2, Math.max(0, 8 - self.hand.length), obs.meadow.length);
        if (maxTake > 0) {
          openModal({
            title: `Auf Sommer vorbereiten — bis zu ${maxTake} Wiesenkarte(n) nehmen`,
            desc: `Klicke bis zu ${maxTake} Karte(n) von der Wiese an, die du auf deine Hand nehmen möchtest:`,
            cancellable: true,
            confirmText: "In den Sommer wechseln",
            buildBody(container) {
              const picked = new Set();
              const grid = make("div", "revealed-cards-grid");
              for (const c of obs.meadow) {
                const cardEl = buildWoodlandCardElement(c, { playable: true });
                cardEl.addEventListener("click", () => {
                  if (picked.has(c.instanceId)) {
                    picked.delete(c.instanceId);
                    cardEl.classList.remove("is-picked");
                  } else {
                    if (picked.size >= maxTake) {
                      showToast(`Maximal ${maxTake} Wiesenkarte(n) wählbar.`);
                      return;
                    }
                    picked.add(c.instanceId);
                    cardEl.classList.add("is-picked");
                  }
                });
                grid.appendChild(cardEl);
              }
              container.appendChild(grid);
              return () => [...picked];
            },
            onConfirm: (ids) => dispatchSeason(ids),
          });
          return;
        }
        dispatchSeason([]);
        return;
      }

      dispatchSeason();
    };

    // Prüfe ob ein Uhrenturm mit Punkte-Markern + mindestens 1 eigener Arbeiter auf Einfachem/Zusatzort vorliegt
    const tower = self.city.find((c) => c.cardId === "construction_uhrenturm" && c.pointTokens > 0);
    if (tower) {
      const targets = [];
      for (const bl of BASIC_LOCATIONS) {
        if ((obs.board.basicLocations[bl.id] ?? []).includes(obs.viewerId)) {
          targets.push({ label: `Standardort: ${bl.name}`, target: { zone: "basic", locationId: bl.id } });
        }
      }
      for (const fl of obs.board.forestLocations) {
        if (fl.workers.includes(obs.viewerId)) {
          const fDef = app.catalog.forestById.get(fl.cardId);
          targets.push({ label: `Zusatzort: ${fDef?.name ?? fl.cardId}`, target: { zone: "forest", forestCardId: fl.cardId } });
        }
      }
      if (targets.length > 0) {
        openModal({
          title: `Zeitturm aktivieren? (${tower.pointTokens} ⭐ verfügbar)`,
          desc: "Du darfst unmittelbar vor dem Jahreszeitenwechsel 1 Punkte-Marker vom Zeitturm ablegen, um einen deiner besetzten Standardorte oder Zusatzorte erneut auszuführen:",
          cancellable: true,
          confirmText: null,
          onConfirm: null,
          buildBody(container) {
            const list = make("div", "choice-list");
            for (const t of targets) {
              const b = make("button", "btn btn-primary", `−1 ⭐ → ${t.label}`);
              b.type = "button";
              b.addEventListener("click", () => {
                if (t.target.zone === "forest") {
                  const fid = t.target.forestCardId;
                  if (fid === "forest_05_zwei_karten_eine_ressource") {
                    return openResourcePickModal("Zeitturm → Zusatzort", "Wähle 1 beliebige Ressource:", 1, ALL_RESOURCES, (res) =>
                      launchSeason({ ...t.target, chosenResources: res }),
                    );
                  }
                  if (fid === "forest_06_zwei_beliebige_ressourcen") {
                    return openResourcePickModal("Zeitturm → Zusatzort", "Wähle 2 beliebige Ressourcen:", 2, ALL_RESOURCES, (res) =>
                      launchSeason({ ...t.target, chosenResources: res }),
                    );
                  }
                  if (fid === "forest_04_abwerfen_fuer_ressourcen") {
                    return openHandDiscardModal({
                      title: "Zeitturm → Zusatzort",
                      desc: "Wähle bis zu 3 Handkarten zum Abwerfen und je 1 Ressource:",
                      hand: self.hand,
                      minCount: 0,
                      maxCount: Math.min(3, self.hand.length),
                      resourcesPerCards: 1,
                      onConfirm: ({ discardInstanceIds, chosenResources }) =>
                        launchSeason({ ...t.target, discardInstanceIds, chosenResources }),
                    });
                  }
                  if (fid === "forest_08_abwerfen_und_doppelt_ziehen") {
                    return openHandDiscardModal({
                      title: "Zeitturm → Zusatzort",
                      desc: "Wähle Handkarten zum Abwerfen (ziehst doppelt so viele):",
                      hand: self.hand,
                      minCount: 0,
                      maxCount: self.hand.length,
                      onConfirm: ({ discardInstanceIds }) =>
                        launchSeason({ ...t.target, discardInstanceIds }),
                    });
                  }
                  if (fid === "forest_01_kopiere_einfachen_ort") {
                    return openModal({
                      title: "Zeitturm → Zusatzort",
                      desc: "Welchen Standardort kopieren?",
                      buildBody(c2) {
                        const s2 = make("select");
                        for (const bl of BASIC_LOCATIONS) {
                          const o = make("option", "", bl.name);
                          o.value = bl.id;
                          s2.appendChild(o);
                        }
                        c2.appendChild(s2);
                        return () => s2.value;
                      },
                      onConfirm: (copyBasicLocationId) =>
                        launchSeason({ ...t.target, copyBasicLocationId }),
                    });
                  }
                }
                launchSeason(t.target);
              });
              list.appendChild(b);
            }
            const skipBtn = make("button", "btn btn-ghost", "Zeitturm nicht nutzen (Marker behalten)");
            skipBtn.type = "button";
            skipBtn.addEventListener("click", () => launchSeason(null));
            list.appendChild(skipBtn);
            container.appendChild(list);
          },
        });
        return;
      }
    }

    launchSeason(null);
  });

  dom.btnMpHost.addEventListener("click", () => {
    if (!isBroadcastChannelSupported() || !app.catalog) return;
    disconnectMp();
    const roomCode = generateRoomCode();
    const bridge = createBroadcastChannelBridge({ roomCode, isHost: true });
    app.mode = "mp_host";
    app.mpMyId = 0;
    app.logs = [];
    app.mpHost = createHostController({
      bridge,
      hostName: dom.mpName.value.trim() || "Host",
      botSpeedMs: Number(dom.mpBotSpeed.value) || 480,
      catalog: app.catalog,
      onLobbyChange: syncMpLobby,
      onEvents: (evs) => { appendEvents(evs); },
      onHostObservation: (obs) => { app.mpObs = obs; render(); },
      onError: showToast,
    });
    syncMpLobby(app.mpHost.getLobbySnapshot());
    showToast(`Raum ${roomCode} erstellt.`);
  });

  dom.btnMpJoin.addEventListener("click", () => {
    if (!isBroadcastChannelSupported() || !app.catalog) return;
    const code = normalizeRoomCode(dom.mpRoomInput.value);
    if (!code) return showToast("Bitte Raumcode eingeben.");
    disconnectMp();
    const bridge = createBroadcastChannelBridge({ roomCode: code, isHost: false });
    app.mode = "mp_client";
    app.logs = [];
    app.mpClient = createClientController({
      bridge,
      playerName: dom.mpName.value.trim() || "Gast",
      onJoined: (id, lobby) => { app.mpMyId = id; syncMpLobby(lobby); showToast(`Beigetreten: ${code}`); },
      onJoinRejected: (m) => { showToast(m); disconnectMp(); renderMpLobby(); },
      onLobbyChange: syncMpLobby,
      onEvents: (evs) => { appendEvents(evs); },
      onObservation: (obs) => { app.mpObs = obs; render(); },
      onActionRejected: showToast,
      onHostClosed: (m) => { showToast(m); showSetup(); switchTab("mp"); },
    });
    app.mpClient.join();
  });

  dom.btnMpCopy.addEventListener("click", () => {
    const code = app.mpLobby?.roomCode;
    if (code) {
      navigator.clipboard?.writeText(code).catch(() => { });
      showToast(`Code ${code} kopiert.`);
    }
  });
  dom.btnMpLeave.addEventListener("click", () => { disconnectMp(); renderMpLobby(); });
  dom.btnMpAddHeur.addEventListener("click", () => app.mpHost?.addBot("heuristic"));
  dom.btnMpAddRand.addEventListener("click", () => app.mpHost?.addBot("random"));
  dom.btnMpStart.addEventListener("click", () => app.mpHost?.startGame());

  function openGlossaryModal() {
    const sections = [
      {
        heading: "Ressourcen & Spielmaterial",
        items: [
          { icon: "zweige", name: "Zweig", desc: "Grundressource für Bauwerke." },
          { icon: "harz", name: "Harz", desc: "Wertvolle Baumharz-Ressource für Bauwerke." },
          { icon: "kiesel", name: "Kiesel", desc: "Seltene Stein-Ressource für große Bauwerke." },
          { icon: "beeren", name: "Beere", desc: "Nahrungs-Ressource zum Ausspielen von Wesen." },
          { icon: "any_resource", name: "Beliebige Ressource", desc: "Frei wählbar: Zweig, Harz, Kiesel oder Beere." },
          { icon: "points", name: "Siegpunkt-Marker", desc: "Zählt direkt zur Endwertung." },
          { icon: "worker", name: "Arbeiter", desc: "Wird auf Orte, Ereignisse oder Zielkarten eingesetzt." },
          { icon: "card", name: "Karte ziehen", desc: "Karte vom Nachziehstapel (oder der Wiese) nehmen." },
          { icon: "card_discard", name: "Karte abwerfen", desc: "Karte aus Hand, Wiese oder Stadt abwerfen." },
          { icon: "occupied", name: "Besetzt-Marker", desc: "Spielt das zugehörige Wesen eines Bauwerks kostenlos." },
        ],
      },
      {
        heading: "Karteneffekt-Auslöser",
        items: [
          { icon: "trigger_prod", name: "Produktion", desc: "Aktiviert beim Ausspielen sowie beim Vorbereiten auf Frühling & Herbst." },
          { icon: "trigger_play", name: "Beim Ausspielen", desc: "Einmaliger Sofort-Effekt direkt beim Ausspielen." },
          { icon: "trigger_worker", name: "Arbeitsort", desc: "Effekt wird ausgelöst, wenn du 1 Arbeiter auf der Karte einsetzt." },
          { icon: "trigger_gov", name: "Dauerhaft", desc: "Bleibt aktiv, solange die Karte in deiner Stadt liegt." },
          { icon: "trigger_end", name: "Endwertung", desc: "Bringt am Spielende zusätzliche Bonuspunkte." },
          { icon: "open_sign", name: "Offener Ort", desc: "Auch Mitspieler dürfen hier einsetzen (Besitzer erhält +1 Punkt)." },
          { icon: "perm_lock", name: "Dauerhafter Einsatz", desc: "Hier eingesetzte Arbeiter bleiben bis zum Spielende stehen." },
        ],
      },
      {
        heading: "Die 5 Kartentypen",
        items: [
          { icon: "Produktionskarte", name: "Produktionskarte (Grün)", desc: "Löst beim Ausspielen sowie in Frühling & Herbst aus." },
          { icon: "Zielkarte", name: "Zielkarte (Rot)", desc: "Bietet einen eigenen Arbeitsort in deiner Stadt." },
          { icon: "Wohlstandskarte", name: "Wohlstandskarte (Violett)", desc: "Verleiht Bonuspunkte bei der Endwertung." },
          { icon: "Bewegungskarte", name: "Bewegungskarte (Braun)", desc: "Einmaliger, starker Sofort-Effekt beim Ausspielen." },
          { icon: "Verwaltungskarte", name: "Verwaltungskarte (Blau)", desc: "Dauerhafte Vorteile & Rabatte beim Ausspielen." },
        ],
      },
      {
        heading: "Jahreszeiten",
        items: [
          { icon: "winter", name: "Winter", desc: "Startjahreszeit mit 2 Arbeitern." },
          { icon: "spring", name: "Frühling", desc: "+1 Arbeiter & alle grünen Produktionskarten ausführen." },
          { icon: "summer", name: "Sommer", desc: "+1 Arbeiter & bis zu 2 Karten von der Wiese nehmen." },
          { icon: "autumn", name: "Herbst", desc: "+2 Arbeiter, Produktion ausführen & Besuchsorte freigeschaltet." },
        ],
      },
    ];

    openModal({
      title: "📖 Eichental Icon-Glossar",
      desc: "Alle Symbole auf dem Spielbrett und in den Kurztexten der Karten auf einen Blick.",
      cancellable: true,
      confirmText: null,
      onConfirm: null,
      buildBody(container) {
        const wrap = make("div", "glossary-wrap");
        for (const sec of sections) {
          const secEl = make("section", "glossary-section");
          secEl.appendChild(make("h4", "glossary-heading", sec.heading));
          const grid = make("div", "glossary-grid");
          for (const it of sec.items) {
            const row = make("div", "glossary-item");
            const iconBox = make("span", "glossary-icon-box");
            iconBox.appendChild(createIcon(it.icon));
            const txt = make("div", "glossary-text");
            txt.append(make("strong", "", it.name), make("span", "", it.desc));
            row.append(iconBox, txt);
            grid.appendChild(row);
          }
          secEl.appendChild(grid);
          wrap.appendChild(secEl);
        }
        container.appendChild(wrap);
      },
    });
  }

  function openAiMonitorModal() {
    const snap = aiManager.getSnapshot();
    const { model, stats } = snap;
    const entries = Object.entries(model.weights).sort((a, b) => b[1] - a[1]);
    const maxAbs = Math.max(0.25, ...entries.map(([, v]) => Math.abs(v)));

    openModal({
      title: "🧠 AlphaZero v8 (Schwer) — Lern-Monitor",
      desc: `${model.algorithm} (${model.architecture?.totalParams ?? 6305} Parameter) · lernt nach jeder Partie per Backpropagation & speichert lokal im Browser.`,
      cancellable: true,
      confirmText: null,
      onConfirm: null,
      buildBody(container) {
        const statBar = make("div", "ai-monitor-stats");
        const addStat = (lbl, val) => {
          const box = make("div", "ai-stat-card");
          box.append(make("span", "muted small", lbl), make("strong", "", String(val)));
          statBar.appendChild(box);
        };
        addStat("Trainierte Partien", model.gamesTrained);
        addStat("Partien gegen dich", stats.humanMatches);
        addStat("Siege / Remis / Niederl. (Du)", `${stats.humanWinsVsAi} : ${stats.tiesVsHuman ?? 0} : ${stats.aiWinsVsHuman}`);
        addStat("Zustands-Merkmale", model.featureCount);
        container.appendChild(statBar);

        // Detaillierte Duell-Statistik (Du vs. AlphaZero v8): Rekorde & Kategorie-Durchschnitte
        const duellSec = make("div", "ai-monitor-sec");
        duellSec.appendChild(make("h4", "glossary-heading", "📊 Duell-Statistik: Du vs. AlphaZero v8 (Schwer)"));
        const hs = stats.scoreStats?.human;
        const as = stats.scoreStats?.ai;
        if (hs && as && (hs.games > 0 || as.games > 0)) {
          const fmtAvg = (sum, n) => (n > 0 ? (sum / n).toFixed(1) : "–");
          const fmtVal = (v) => (v === null || v === undefined ? "–" : String(v));
          const tableWrap = make("div", "ai-duel-table-wrap");
          const tbl = make("table", "ai-duel-table");
          const thead = make("thead");
          const hr = make("tr");
          for (const col of [
            "Spieler",
            "Spiele",
            "Siege",
            "Niederl.",
            "Max",
            "Min",
            "Ø Gesamt",
            "Ø Karten",
            "Ø Marker",
            "Ø Wohlst.",
            "Ø Besuch",
            "Ø Spekt.",
            "Ø Bonus",
          ]) {
            hr.appendChild(make("th", "", col));
          }
          thead.appendChild(hr);
          const tbody = make("tbody");
          const addRow = (label, side, wins, losses, highlight) => {
            const tr = make("tr", highlight ? "is-human-row" : "");
            const cells = [
              label,
              String(side.games),
              String(wins),
              String(losses),
              fmtVal(side.max),
              fmtVal(side.min),
              fmtAvg(side.total, side.games),
              fmtAvg(side.cards, side.games),
              fmtAvg(side.tokens, side.games),
              fmtAvg(side.prosperity, side.games),
              fmtAvg(side.journey, side.games),
              fmtAvg(side.basicEvents, side.games),
              fmtAvg(side.specialEvents, side.games),
            ];
            cells.forEach((txt, idx) => {
              const td = make("td", idx === 6 ? "is-total-col" : "", txt);
              tr.appendChild(td);
            });
            tbody.appendChild(tr);
          };
          addRow("Du", hs, stats.humanWinsVsAi, stats.aiWinsVsHuman, true);
          addRow("AlphaZero", as, stats.aiWinsVsHuman, stats.humanWinsVsAi, false);
          tbl.append(thead, tbody);
          tableWrap.appendChild(tbl);
          duellSec.appendChild(tableWrap);
        } else {
          duellSec.appendChild(
            make(
              "p",
              "muted small",
              "Noch keine Detail-Werte gespeichert — Höchst-/Tiefstwerte und Kategorie-Durchschnitte werden ab deiner nächsten abgeschlossenen Partie gegen KI v7 automatisch erfasst.",
            ),
          );
        }
        container.appendChild(duellSec);

        if (stats.lastChanges.length > 0) {
          const chSec = make("div", "ai-monitor-sec");
          chSec.appendChild(make("h4", "glossary-heading", "Letzte Lern-Anpassungen"));
          const chList = make("div", "ai-changes-row");
          for (const ch of stats.lastChanges) {
            const sign = ch.delta >= 0 ? "+" : "";
            chList.appendChild(
              make("span", `ai-delta-pill ${ch.delta >= 0 ? "is-pos" : "is-neg"}`, `${ch.feature}: ${sign}${ch.delta.toFixed(4)}`),
            );
          }
          chSec.appendChild(chList);
          container.appendChild(chSec);
        }

        const buildBars = (heading, rows) => {
          const sec = make("div", "ai-monitor-sec");
          sec.appendChild(make("h4", "glossary-heading", heading));
          for (const [feat, val] of rows) {
            const row = make("div", "ai-bar-row");
            const pct = Math.min(100, (Math.abs(val) / maxAbs) * 100);
            const track = make("div", "ai-bar-track");
            const fill = make("div", `ai-bar-fill ${val >= 0 ? "is-pos" : "is-neg"}`);
            fill.style.width = `${pct.toFixed(1)}%`;
            track.appendChild(fill);
            row.append(
              make("span", "ai-bar-name", feat),
              track,
              make("span", "ai-bar-val", `${val >= 0 ? "+" : ""}${val.toFixed(3)}`),
            );
            sec.appendChild(row);
          }
          return sec;
        };

        container.append(
          buildBars("Top 8 positive Merkmale (was die KI anstrebt)", entries.slice(0, 8)),
          buildBars("Top 5 negative Merkmale (was die KI meidet)", entries.slice(-5).reverse()),
        );

        const actionsRow = make("div", "ai-monitor-actions");
        const trainBtn = make("button", "btn btn-primary btn-sm", "⚡ +4 MCTS Self-Play-Spiele trainieren");
        trainBtn.type = "button";
        trainBtn.addEventListener("click", () => {
          if (!app.catalog) return;
          trainBtn.disabled = true;
          trainBtn.textContent = "Trainiere 4 MCTS-Partien…";
          setTimeout(() => {
            const res = aiManager.runQuickSelfPlay(app.catalog, 4);
            showToast(`🧠 4 MCTS Self-Play-Partien abgeschlossen (${res.gamesTrained} Partien)!`);
            openAiMonitorModal();
          }, 30);
        });

        const exportBtn = make("button", "btn btn-ghost btn-sm", "💾 JSON exportieren");
        exportBtn.type = "button";
        exportBtn.addEventListener("click", () => {
          const blob = new Blob([JSON.stringify(aiManager.getSnapshot().model, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "eichental_alphazero_v8.json";
          a.click();
          URL.revokeObjectURL(url);
        });

        const resetBtn = make("button", "btn btn-ghost btn-sm", "↺ Zurücksetzen");
        resetBtn.type = "button";
        resetBtn.addEventListener("click", () => {
          aiManager.resetToBase();
          showToast("KI v7 (Schwer · MCTS) auf Basismodell zurückgesetzt.");
          openAiMonitorModal();
        });

        actionsRow.append(trainBtn, exportBtn, resetBtn);
        container.appendChild(actionsRow);
      },
    });
  }

  dom.btnAiMonitor.addEventListener("click", openAiMonitorModal);
  dom.btnGlossary.addEventListener("click", openGlossaryModal);

  window.addEventListener("beforeunload", disconnectMp);

  renderSetupSeats();
  Promise.all([
    loadCatalogFromUrls("./data"),
    aiManager.init("./data"),
    fetch("./data/ai_mlp_value_v6.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch("./data/ai_linear_weights.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ])
    .then(([cat, , mediumJson, linearJson]) => {
      app.catalog = cat;
      app.mediumModel = mediumJson;
      app.linearModel = linearJson;
    })
    .catch((err) => {
      showToast(`Katalog-Fehler: ${err.message}`);
    });
}

if (typeof document !== "undefined") {
  initBrowserApp();
}
