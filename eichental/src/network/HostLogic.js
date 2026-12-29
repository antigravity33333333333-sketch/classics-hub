// @ts-check
/**
 * Autoritative Multiplayer-Host- & Client-Logik für Eichental (2–4 Spieler).
 * Der vollständige `GameState` verbleibt strikt beim Host; jeder Client erhält
 * ausschließlich seine eigene `PlayerObservation` (`buildObservation(state, seat.playerId)`).
 */

import { createHeuristicBot } from "../bots/heuristicBot.js";
import { createRandomBot } from "../bots/randomBot.js";
import { loadCatalogFromDisk } from "../engine/catalog.js";
import { applyAction, createGame } from "../engine/engine.js";
import { buildObservation } from "../observations/builder.js";
import { GamePhase, MAX_PLAYERS } from "../types.js";
import { NetMessageType } from "./SocketBridge.js";

function makeBot(controller, playerId, seed) {
  const bot =
    controller === "random"
      ? createRandomBot({ id: `random#${playerId}`, seed })
      : createHeuristicBot({ id: `heuristic#${playerId}`, seed });
  bot.reset?.(playerId, seed);
  return bot;
}

export function createHostController(options) {
  const {
    bridge,
    hostName = "Host",
    maxPlayers = MAX_PLAYERS,
    catalog = loadCatalogFromDisk(),
    seedFactory = () => `evd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    scheduler = {
      set: (fn, ms) => globalThis.setTimeout(fn, ms),
      clear: (h) => globalThis.clearTimeout(/** @type {any} */ (h)),
    },
  } = options;

  if (!bridge.isHost) throw new Error("HostController benötigt isHost: true.");

  let botSpeedMs = options.botSpeedMs ?? 480;
  let status = "lobby";
  let seats = [
    {
      playerId: 0,
      name: hostName.trim() || "Host",
      controller: "human",
      clientId: "host",
      isHost: true,
      connected: true,
    },
  ];
  let gameState = null;
  let bots = [];
  let gameSeed = "";
  let botTimer = null;
  let closed = false;

  const getLobbySnapshot = () => ({
    roomCode: bridge.roomCode,
    status,
    maxPlayers,
    botSpeedMs,
    seats: seats.map((s) => ({ ...s })),
  });

  const clearBotTimer = () => {
    if (botTimer !== null) {
      scheduler.clear(botTimer);
      botTimer = null;
    }
  };

  const emitLobby = () => {
    const snap = getLobbySnapshot();
    bridge.broadcast(NetMessageType.LOBBY_UPDATE, { lobby: snap });
    options.onLobbyChange?.(snap);
  };

  const emitEvents = (events) => {
    if (!events.length) return;
    bridge.broadcast(NetMessageType.GAME_EVENTS, { events });
    options.onEvents?.(events);
  };

  const emitObservations = () => {
    if (!gameState) return;
    for (const seat of seats) {
      if (seat.controller !== "human" || !seat.clientId) continue;
      const obs = buildObservation(gameState, seat.playerId, catalog);
      if (seat.clientId === "host") {
        options.onHostObservation?.(obs);
      } else if (seat.connected) {
        bridge.send(seat.clientId, NetMessageType.OBSERVATION_UPDATE, { observation: obs });
      }
    }
  };

  const scheduleBotIfNeeded = () => {
    clearBotTimer();
    if (closed || !gameState || gameState.phase !== GamePhase.PLAYING) return;
    const acting =
      gameState.pendingChoice !== null ? gameState.pendingChoice.playerId : gameState.currentPlayer;
    const bot = bots[acting];
    if (!bot) return;

    botTimer = scheduler.set(() => {
      botTimer = null;
      if (closed || !gameState || gameState.phase !== GamePhase.PLAYING) return;
      const cur =
        gameState.pendingChoice !== null
          ? gameState.pendingChoice.playerId
          : gameState.currentPlayer;
      const curBot = bots[cur];
      if (!curBot) return;
      const obs = buildObservation(gameState, cur, catalog);
      const chosen = curBot.chooseAction(obs, obs.legalActions, catalog);
      applyVerifiedAction(cur, chosen);
    }, botSpeedMs);
  };

  const applyVerifiedAction = (playerId, action, replyToClientId) => {
    if (!gameState) return;
    try {
      if (action.playerId !== playerId) {
        throw new Error("Aktion gehört nicht zu diesem Spielerplatz.");
      }
      const step = applyAction(gameState, action, catalog);
      gameState = step.state;
      emitEvents(step.events);
      emitObservations();
      scheduleBotIfNeeded();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (replyToClientId && replyToClientId !== "host") {
        bridge.send(replyToClientId, NetMessageType.ACTION_REJECTED, { message });
      } else {
        options.onError?.(message);
      }
    }
  };

  const unsubscribe = bridge.onMessage((env) => {
    if (closed) return;
    if (env.type === NetMessageType.JOIN_REQUEST) {
      const existing = seats.find((s) => s.clientId === env.from);
      if (existing) {
        existing.connected = true;
        bridge.send(env.from, NetMessageType.JOIN_ACCEPTED, {
          playerId: existing.playerId,
          lobby: getLobbySnapshot(),
        });
        if (status === "in_game" && gameState) {
          bridge.send(env.from, NetMessageType.OBSERVATION_UPDATE, {
            observation: buildObservation(gameState, existing.playerId, catalog),
          });
        }
        emitLobby();
        return;
      }
      if (status !== "lobby") {
        bridge.send(env.from, NetMessageType.JOIN_REJECTED, { message: "Das Spiel läuft bereits." });
        return;
      }
      if (seats.length >= maxPlayers) {
        bridge.send(env.from, NetMessageType.JOIN_REJECTED, {
          message: `Der Raum ist voll (max. ${maxPlayers} Spieler).`,
        });
        return;
      }
      const newSeat = {
        playerId: seats.length,
        name: String(env.payload.name ?? "").trim().slice(0, 20) || `Spieler ${seats.length + 1}`,
        controller: "human",
        clientId: env.from,
        isHost: false,
        connected: true,
      };
      seats.push(newSeat);
      bridge.send(env.from, NetMessageType.JOIN_ACCEPTED, {
        playerId: newSeat.playerId,
        lobby: getLobbySnapshot(),
      });
      emitLobby();
    } else if (env.type === NetMessageType.LEAVE) {
      const idx = seats.findIndex((s) => s.clientId === env.from);
      if (idx === -1) return;
      if (status === "lobby") {
        seats.splice(idx, 1);
        seats.forEach((s, i) => { s.playerId = i; });
        emitLobby();
      } else {
        const seat = seats[idx];
        seat.connected = false;
        seat.controller = "heuristic";
        seat.name = `${seat.name} (Bot)`;
        if (gameState) {
          bots[seat.playerId] = makeBot("heuristic", seat.playerId, `${gameSeed}:rep-${seat.playerId}`);
        }
        emitLobby();
        scheduleBotIfNeeded();
      }
    } else if (env.type === NetMessageType.ACTION_SUBMIT) {
      const seat = seats.find((s) => s.clientId === env.from && s.connected);
      if (!seat || status !== "in_game") {
        bridge.send(env.from, NetMessageType.ACTION_REJECTED, { message: "Kein aktiver Sitz." });
        return;
      }
      applyVerifiedAction(seat.playerId, env.payload.action, env.from);
    } else if (env.type === NetMessageType.RESYNC_REQUEST) {
      const seat = seats.find((s) => s.clientId === env.from);
      if (!seat) return;
      bridge.send(env.from, NetMessageType.LOBBY_UPDATE, { lobby: getLobbySnapshot() });
      if (status === "in_game" && gameState) {
        bridge.send(env.from, NetMessageType.OBSERVATION_UPDATE, {
          observation: buildObservation(gameState, seat.playerId, catalog),
        });
      }
    }
  });

  return {
    getLobbySnapshot,
    isInGame: () => status === "in_game",
    setBotSpeedMs(ms) {
      botSpeedMs = Math.max(0, Number(ms) || 0);
      emitLobby();
    },
    addBot(type = "heuristic") {
      if (status !== "lobby" || seats.length >= maxPlayers) return;
      seats.push({
        playerId: seats.length,
        name: `Bot ${type === "random" ? "Zufall" : "Heuristik"} ${seats.length}`,
        controller: type,
        clientId: null,
        isHost: false,
        connected: true,
      });
      emitLobby();
    },
    removeSeat(playerId) {
      if (status !== "lobby" || playerId === 0) return;
      const seat = seats.find((s) => s.playerId === playerId);
      if (seat?.clientId && seat.clientId !== "host") {
        bridge.send(seat.clientId, NetMessageType.HOST_CLOSED, {
          message: "Du wurdest vom Host entfernt.",
        });
      }
      seats = seats.filter((s) => s.playerId !== playerId);
      seats.forEach((s, i) => { s.playerId = i; });
      emitLobby();
    },
    startGame(overrideSeed) {
      if (seats.length < 2) throw new Error("Mindestens 2 Spieler erforderlich.");
      clearBotTimer();
      gameSeed = overrideSeed ?? seedFactory();
      status = "in_game";
      bots = seats.map((s) =>
        s.controller === "human" ? null : makeBot(s.controller, s.playerId, `${gameSeed}:b-${s.playerId}`),
      );
      const created = createGame({ numPlayers: seats.length, seed: gameSeed, catalog });
      gameState = created.state;
      const snap = getLobbySnapshot();
      bridge.broadcast(NetMessageType.GAME_STARTED, { lobby: snap });
      options.onLobbyChange?.(snap);
      emitEvents(created.events);
      emitObservations();
      scheduleBotIfNeeded();
    },
    submitHostAction(action) {
      applyVerifiedAction(0, action, "host");
    },
    returnToLobby() {
      clearBotTimer();
      status = "lobby";
      gameState = null;
      bots = [];
      emitLobby();
    },
    close() {
      if (closed) return;
      closed = true;
      clearBotTimer();
      unsubscribe();
      bridge.broadcast(NetMessageType.HOST_CLOSED, { message: "Host hat den Raum geschlossen." });
      bridge.close();
    },
  };
}

export function createClientController(options) {
  const { bridge, playerName } = options;
  if (bridge.isHost) throw new Error("ClientController benötigt isHost: false.");
  let myPlayerId = null;
  let closed = false;

  const unsubscribe = bridge.onMessage((env) => {
    if (closed) return;
    switch (env.type) {
      case NetMessageType.JOIN_ACCEPTED:
        myPlayerId = env.payload.playerId;
        options.onJoined?.(myPlayerId, env.payload.lobby);
        break;
      case NetMessageType.JOIN_REJECTED:
        options.onJoinRejected?.(env.payload.message);
        break;
      case NetMessageType.LOBBY_UPDATE:
      case NetMessageType.GAME_STARTED:
        options.onLobbyChange?.(env.payload.lobby);
        break;
      case NetMessageType.OBSERVATION_UPDATE:
        options.onObservation?.(env.payload.observation);
        break;
      case NetMessageType.GAME_EVENTS:
        options.onEvents?.(env.payload.events ?? []);
        break;
      case NetMessageType.ACTION_REJECTED:
        options.onActionRejected?.(env.payload.message);
        break;
      case NetMessageType.HOST_CLOSED:
        options.onHostClosed?.(env.payload.message);
        break;
      default:
        break;
    }
  });

  return {
    getPlayerId: () => myPlayerId,
    join: () => bridge.send("host", NetMessageType.JOIN_REQUEST, { name: playerName }),
    submitAction: (action) => bridge.send("host", NetMessageType.ACTION_SUBMIT, { action }),
    requestResync: () => bridge.send("host", NetMessageType.RESYNC_REQUEST, {}),
    leave() {
      if (closed) return;
      bridge.send("host", NetMessageType.LEAVE, {});
      this.close();
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      bridge.close();
    },
  };
}
