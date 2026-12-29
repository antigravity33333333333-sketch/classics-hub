// @ts-check
/**
 * Transport-agnostische Nachrichtenbrücke für Eichental-Multiplayer
 * (`createMemoryTransportHub`, `createBroadcastChannelBridge`, `createCustomAdapterBridge`).
 */

/** @enum {string} */
export const NetMessageType = Object.freeze({
  JOIN_REQUEST: "join_request",
  JOIN_ACCEPTED: "join_accepted",
  JOIN_REJECTED: "join_rejected",
  LEAVE: "leave",
  LOBBY_UPDATE: "lobby_update",
  GAME_STARTED: "game_started",
  OBSERVATION_UPDATE: "observation_update",
  GAME_EVENTS: "game_events",
  ACTION_SUBMIT: "action_submit",
  ACTION_REJECTED: "action_rejected",
  RESYNC_REQUEST: "resync_request",
  HOST_CLOSED: "host_closed",
});

/** @param {string} code */
export function normalizeRoomCode(code) {
  return String(code ?? "").trim().toUpperCase();
}

/** @param {() => number} [rngFloat] */
export function generateRoomCode(rngFloat) {
  const rand =
    rngFloat ??
    (() => {
      if (typeof globalThis.crypto?.getRandomValues === "function") {
        const arr = new Uint32Array(1);
        globalThis.crypto.getRandomValues(arr);
        return arr[0] / 4294967296;
      }
      return Math.random();
    });
  return `EVD-${Math.floor(rand() * 9000) + 1000}`;
}

export function generateClientId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `c-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

export function isBroadcastChannelSupported() {
  return typeof globalThis.BroadcastChannel === "function";
}

function cloneEnvelope(env) {
  return JSON.parse(JSON.stringify(env));
}

export function createMemoryTransportHub() {
  const rooms = new Map();

  function connect(options) {
    const roomCode = normalizeRoomCode(options.roomCode);
    const isHost = Boolean(options.isHost);
    const clientId = isHost ? "host" : (options.clientId ?? generateClientId());
    let closed = false;
    const handlers = new Set();

    const entry = {
      clientId,
      handler: (env) => {
        if (closed) return;
        for (const fn of handlers) fn(env);
      },
    };

    let roomSet = rooms.get(roomCode);
    if (!roomSet) {
      roomSet = new Set();
      rooms.set(roomCode, roomSet);
    }
    roomSet.add(entry);

    function deliver(to, type, payload = {}) {
      if (closed) return;
      const peers = rooms.get(roomCode);
      if (!peers) return;
      const env = cloneEnvelope({ type, from: clientId, to, roomCode, payload });
      for (const peer of peers) {
        if (peer.clientId === clientId) continue;
        if (to === "*" || peer.clientId === to) {
          peer.handler(cloneEnvelope(env));
        }
      }
    }

    return {
      clientId,
      roomCode,
      isHost,
      transportName: "memory",
      send: (to, type, payload = {}) => deliver(to, type, payload),
      broadcast: (type, payload = {}) => deliver("*", type, payload),
      onMessage(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
      close() {
        if (closed) return;
        closed = true;
        handlers.clear();
        const peers = rooms.get(roomCode);
        if (peers) {
          peers.delete(entry);
          if (peers.size === 0) rooms.delete(roomCode);
        }
      },
    };
  }

  return { connect };
}

export function createBroadcastChannelBridge(options) {
  if (!isBroadcastChannelSupported()) {
    throw new Error("BroadcastChannel wird von diesem Browser nicht unterstützt.");
  }
  const roomCode = normalizeRoomCode(options.roomCode);
  const isHost = Boolean(options.isHost);
  const clientId = isHost ? "host" : (options.clientId ?? generateClientId());
  const channel = new globalThis.BroadcastChannel(`eichental-hub:${roomCode}`);
  const handlers = new Set();
  let closed = false;

  channel.addEventListener("message", (event) => {
    if (closed) return;
    const env = event.data;
    if (!env || env.roomCode !== roomCode || env.from === clientId) return;
    if (env.to !== "*" && env.to !== clientId) return;
    for (const fn of handlers) fn(env);
  });

  const dispatch = (to, type, payload = {}) => {
    if (closed) return;
    channel.postMessage({ type, from: clientId, to, roomCode, payload });
  };

  return {
    clientId,
    roomCode,
    isHost,
    transportName: "broadcast",
    send: (to, type, payload = {}) => dispatch(to, type, payload),
    broadcast: (type, payload = {}) => dispatch("*", type, payload),
    onMessage(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    close() {
      if (closed) return;
      closed = true;
      handlers.clear();
      channel.close();
    },
  };
}
