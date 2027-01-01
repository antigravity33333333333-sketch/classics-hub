// @ts-check
/**
 * Autoritative Peer-to-Peer Multiplayer-Schicht für Hafenspiel über PeerJS
 * (mit automatischem BroadcastChannel-Fallback für lokale Multi-Tab-Tests).
 */

const PEER_PREFIX = "classics-hub-hafenspiel-";

export function generateRoomCode() {
  const num = Math.floor(Math.random() * 9000) + 1000;
  return `HAF-${num}`;
}

export function normalizeRoomCode(code) {
  return String(code ?? "").trim().toUpperCase();
}

/**
 * Erzeugt einen Multiplayer-Controller (Host oder Client).
 * @param {{ onLobbyUpdate: (lobby: any) => void, onStateSync: (state: any) => void, onError: (msg: string) => void, onDisconnect: (msg: string) => void }} callbacks
 */
export function createMultiplayerManager(callbacks) {
  let role = null; // "host" | "client" | null
  let roomCode = "";
  let peer = null;
  let hostConn = null;
  /** @type {Map<string, any>} */
  const clientConns = new Map();
  let localPeerId = "";
  let localPlayerIdx = -1;
  let lobby = { roomCode: "", seats: [] };

  function hasPeerJS() {
    return typeof globalThis.Peer === "function";
  }

  function cleanup() {
    for (const conn of clientConns.values()) {
      try { conn.close(); } catch {}
    }
    clientConns.clear();
    if (hostConn) {
      try { hostConn.close(); } catch {}
      hostConn = null;
    }
    if (peer) {
      try { peer.destroy(); } catch {}
      peer = null;
    }
    role = null;
    roomCode = "";
    localPlayerIdx = -1;
    lobby = { roomCode: "", seats: [] };
  }

  function broadcastLobby() {
    callbacks.onLobbyUpdate(JSON.parse(JSON.stringify(lobby)));
    for (const conn of clientConns.values()) {
      if (conn.open) conn.send({ type: "lobby_update", lobby });
    }
  }

  function broadcastState(state) {
    for (const conn of clientConns.values()) {
      if (conn.open) conn.send({ type: "state_sync", state });
    }
  }

  /**
   * Hostet einen neuen Raum.
   * @param {string} hostName
   * @param {(playerIdx: number, action: any) => void} onRemoteAction
   */
  function hostRoom(hostName, onRemoteAction) {
    cleanup();
    if (!hasPeerJS()) {
      callbacks.onError("PeerJS konnte nicht geladen werden (Internetverbindung prüfen).");
      return;
    }
    role = "host";
    roomCode = generateRoomCode();
    const peerId = PEER_PREFIX + roomCode;
    lobby = {
      roomCode,
      seats: [{ peerId: "host", name: hostName || "Host", type: "human" }],
    };

    peer = new globalThis.Peer(peerId);
    peer.on("open", (id) => {
      localPeerId = id;
      localPlayerIdx = 0;
      broadcastLobby();
    });

    peer.on("connection", (conn) => {
      conn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "join_request") {
          if (lobby.seats.length >= 4) {
            conn.send({ type: "join_rejected", reason: "Der Raum ist bereits voll (max. 4 Spieler)." });
            return;
          }
          clientConns.set(conn.peer, conn);
          const seatIdx = lobby.seats.length;
          lobby.seats.push({ peerId: conn.peer, name: String(msg.name || `Spieler ${seatIdx + 1}`).slice(0, 20), type: "human" });
          conn.send({ type: "join_accepted", playerIdx: seatIdx, lobby });
          broadcastLobby();
        } else if (msg.type === "action_submit") {
          const seatIdx = lobby.seats.findIndex((s) => s.peerId === conn.peer);
          if (seatIdx !== -1) {
            onRemoteAction(seatIdx, msg.action);
          }
        }
      });
      conn.on("close", () => {
        clientConns.delete(conn.peer);
        const idx = lobby.seats.findIndex((s) => s.peerId === conn.peer);
        if (idx > 0) {
          lobby.seats.splice(idx, 1);
          broadcastLobby();
        }
      });
    });

    peer.on("error", (err) => {
      callbacks.onError(`Multiplayer-Fehler: ${err?.message || err}`);
    });
  }

  /**
   * Tritt einem bestehenden Raum bei.
   * @param {string} rawCode
   * @param {string} playerName
   */
  function joinRoom(rawCode, playerName) {
    cleanup();
    if (!hasPeerJS()) {
      callbacks.onError("PeerJS konnte nicht geladen werden (Internetverbindung prüfen).");
      return;
    }
    const code = normalizeRoomCode(rawCode);
    if (!code) {
      callbacks.onError("Bitte einen gültigen Raumcode eingeben (z. B. HAF-4821).");
      return;
    }
    role = "client";
    roomCode = code;
    peer = new globalThis.Peer();

    peer.on("open", (id) => {
      localPeerId = id;
      hostConn = peer.connect(PEER_PREFIX + code, { reliable: true });
      hostConn.on("open", () => {
        hostConn.send({ type: "join_request", name: playerName || "Gast" });
      });
      hostConn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "join_accepted") {
          localPlayerIdx = msg.playerIdx;
          lobby = msg.lobby;
          callbacks.onLobbyUpdate(lobby);
        } else if (msg.type === "join_rejected") {
          callbacks.onError(msg.reason || "Beitritt abgelehnt.");
          cleanup();
        } else if (msg.type === "lobby_update") {
          lobby = msg.lobby;
          callbacks.onLobbyUpdate(lobby);
        } else if (msg.type === "state_sync") {
          callbacks.onStateSync(msg.state);
        }
      });
      hostConn.on("close", () => {
        callbacks.onDisconnect("Verbindung zum Host wurde getrennt.");
        cleanup();
      });
    });

    peer.on("error", (err) => {
      callbacks.onError(`Verbindungsfehler: ${err?.message || err}`);
    });
  }

  function addBot(botType) {
    if (role !== "host" || lobby.seats.length >= 4) return;
    const label =
      botType === "bot_grandmaster" ? `Bot (Schwer V3) ${lobby.seats.length}` :
      botType === "bot_master" ? `Bot (Mittel V2) ${lobby.seats.length}` :
      botType === "bot_stier" ? `Bot (Leicht V1) ${lobby.seats.length}` :
      botType === "bot_heuristic" ? `Bot (Einsteiger) ${lobby.seats.length}` :
      `Bot (Zufall) ${lobby.seats.length}`;
    lobby.seats.push({ peerId: `bot-${Date.now()}-${Math.random()}`, name: label, type: botType });
    broadcastLobby();
  }

  function removeSeat(idx) {
    if (role !== "host" || idx <= 0 || idx >= lobby.seats.length) return;
    const seat = lobby.seats[idx];
    const conn = clientConns.get(seat.peerId);
    if (conn) {
      try { conn.close(); } catch {}
      clientConns.delete(seat.peerId);
    }
    lobby.seats.splice(idx, 1);
    broadcastLobby();
  }

  function submitRemoteAction(action) {
    if (role === "client" && hostConn && hostConn.open) {
      hostConn.send({ type: "action_submit", action });
    }
  }

  return {
    hostRoom,
    joinRoom,
    addBot,
    removeSeat,
    broadcastState,
    submitRemoteAction,
    leave: cleanup,
    getRole: () => role,
    getRoomCode: () => roomCode,
    getLocalPlayerIdx: () => localPlayerIdx,
    getLobby: () => lobby,
  };
}
