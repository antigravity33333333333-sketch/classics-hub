import { PrismaGame } from '../engine/gameState.js';
import { PHASES } from '../engine/constants.js';
import { chooseBotWhiteAction, chooseBotColorAction } from '../engine/botAi.js';

const PEER_PREFIX = 'PRISMA-HUB-';
const SESSION_KEY = 'prisma_roll_session_v1';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

function normalizeRoomCode(code) {
  const cleaned = String(code || '').trim().toUpperCase();
  return cleaned.startsWith(PEER_PREFIX) ? cleaned.slice(PEER_PREFIX.length) : cleaned;
}

function saveSession(session) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore
  }
}

export function getSavedSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

/**
 * PeerJS / WebRTC multiplayer manager (Host-authoritative, zero backend required).
 */
export class PrismaPeerNetwork {
  constructor({ onState, onConnectionChange, onError } = {}) {
    this.onState = onState || (() => {});
    this.onConnectionChange = onConnectionChange || (() => {});
    this.onError = onError || (() => {});

    this.mode = null; // 'host' | 'guest'
    this.peer = null;
    this.roomCode = null;
    this.myPlayerId = null;
    this.myToken = null;

    // Host-only state
    this.game = null;
    this.guestConns = new Map(); // playerId -> DataConnection
    this.connToPlayer = new Map(); // DataConnection -> playerId
    this.botTimer = null;

    // Guest-only state
    this.hostConn = null;
    this.pendingRequests = new Map(); // reqId -> { resolve, reject, timer }
    this.reqCounter = 0;
  }

  _ensurePeerJs() {
    if (typeof window.Peer !== 'function') {
      throw new Error('PeerJS konnte nicht geladen werden. Bitte prüfe deine Internetverbindung.');
    }
  }

  async createRoom(playerName) {
    this._ensurePeerJs();
    this.disconnect();

    const roomCode = generateRoomCode();
    const hostPeerId = PEER_PREFIX + roomCode;

    const game = new PrismaGame(roomCode);
    const hostPlayer = game.addPlayer(playerName);

    await new Promise((resolve, reject) => {
      const peer = new window.Peer(hostPeerId);
      let settled = false;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          peer.destroy();
          reject(new Error('Zeitüberschreitung beim Erstellen des Online-Raums.'));
        }
      }, 12000);

      peer.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.peer = peer;
        this.mode = 'host';
        this.roomCode = roomCode;
        this.game = game;
        this.myPlayerId = hostPlayer.id;
        this.myToken = hostPlayer.token;
        this.onConnectionChange(true);
        resolve();
      });

      peer.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Verbindungsfehler: ${err.type || err.message}`));
        } else {
          this.onError(`Netzwerkfehler: ${err.type || err.message}`);
        }
      });

      peer.on('disconnected', () => {
        this.onConnectionChange(false);
        if (!peer.destroyed) {
          peer.reconnect();
        }
      });

      peer.on('connection', (conn) => this._handleIncomingGuest(conn));
    });

    this._broadcastState();
    return { roomCode, playerId: hostPlayer.id, token: hostPlayer.token };
  }

  _handleIncomingGuest(conn) {
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      const { reqId, action, payload } = msg;

      const reply = (res) => {
        if (conn.open) {
          conn.send({ type: 'ack', reqId, ...res });
        }
      };

      try {
        if (action === 'room:join') {
          const player = this.game.addPlayer(payload?.name);
          this.guestConns.set(player.id, conn);
          this.connToPlayer.set(conn, player.id);
          reply({
            ok: true,
            roomCode: this.roomCode,
            playerId: player.id,
            token: player.token,
          });
          this._broadcastState();
          return;
        }

        if (action === 'room:reconnect') {
          const player = this.game.getPlayerByToken(payload?.token);
          if (!player) throw new Error('Sitzung ungültig oder abgelaufen.');
          const prevConn = this.guestConns.get(player.id);
          if (prevConn && prevConn !== conn) {
            this.connToPlayer.delete(prevConn);
          }
          this.guestConns.set(player.id, conn);
          this.connToPlayer.set(conn, player.id);
          this.game.setConnected(player.id, true);
          reply({
            ok: true,
            roomCode: this.roomCode,
            playerId: player.id,
            token: player.token,
          });
          this._broadcastState();
          return;
        }

        const playerId = this.connToPlayer.get(conn);
        if (!playerId) throw new Error('Nicht im Raum angemeldet.');

        this._executeHostAction(playerId, action, payload);
        reply({ ok: true });
        this._broadcastState();
      } catch (err) {
        reply({ ok: false, error: err.message });
      }
    });

    conn.on('close', () => {
      const playerId = this.connToPlayer.get(conn);
      if (!playerId) return;
      this.connToPlayer.delete(conn);
      if (this.guestConns.get(playerId) === conn) {
        this.guestConns.delete(playerId);
      }
      if (this.game) {
        if (this.game.phase === PHASES.LOBBY) {
          this.game.removePlayer(playerId);
        } else {
          this.game.setConnected(playerId, false);
        }
        this._broadcastState();
      }
    });
  }

  /**
   * Start an offline Solo game against 1-4 bots (zero network needed).
   * @param {string} playerName
   * @param {number} botCount
   * @param {'mixed'|'cautious'|'balanced'} [botType='mixed']
   */
  async createSoloGame(playerName, botCount = 2, botType = 'mixed') {
    this.disconnect();
    const count = Math.max(1, Math.min(4, Number(botCount) || 2));
    const game = new PrismaGame('SOLO');
    const human = game.addPlayer(playerName);
    for (let i = 0; i < count; i++) {
      if (botType === 'cautious' || botType === 'balanced') {
        game.addBot(null, botType);
      } else {
        game.addBot();
      }
    }

    this.mode = 'solo';
    this.roomCode = 'SOLO';
    this.game = game;
    this.myPlayerId = human.id;
    this.myToken = human.token;
    this.onConnectionChange(true);

    game.startGame(human.id);
    this._broadcastState();
    return { roomCode: 'SOLO', playerId: human.id, token: human.token };
  }

  _clearBotTimer() {
    if (this.botTimer) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  _scheduleBotActions() {
    this._clearBotTimer();
    if ((this.mode !== 'host' && this.mode !== 'solo') || !this.game) return;

    const g = this.game;
    if (g.phase === PHASES.ROLL) {
      const active = g.getActivePlayer();
      if (active && active.isBot) {
        this.botTimer = setTimeout(() => {
          if (!this.game || this.game.phase !== PHASES.ROLL) return;
          this.game.roll(active.id);
          this._broadcastState();
        }, 700);
      }
    } else if (g.phase === PHASES.ACTION_WHITE) {
      const pendingBot = g.players.find((p) => p.isBot && !g.whiteDecisions.has(p.id));
      if (pendingBot) {
        this.botTimer = setTimeout(() => {
          if (!this.game || this.game.phase !== PHASES.ACTION_WHITE) return;
          if (this.game.whiteDecisions.has(pendingBot.id)) return;
          const decision = chooseBotWhiteAction(
            pendingBot.sheet,
            this.game.dice,
            this.game.lockedRows,
            pendingBot.botProfile
          );
          this.game.submitWhiteAction(pendingBot.id, decision);
          this._broadcastState();
        }, 420);
      }
    } else if (g.phase === PHASES.ACTION_COLOR) {
      const active = g.getActivePlayer();
      if (active && active.isBot) {
        this.botTimer = setTimeout(() => {
          if (!this.game || this.game.phase !== PHASES.ACTION_COLOR) return;
          const decision = chooseBotColorAction(
            active.sheet,
            this.game.dice,
            this.game.lockedRows,
            this.game.activePlayerCrossedThisTurn,
            active.botProfile
          );
          this.game.submitColorAction(active.id, decision);
          this._broadcastState();
        }, 650);
      }
    }
  }

  _executeHostAction(playerId, action, payload) {
    switch (action) {
      case 'lobby:ready':
        this.game.setReady(playerId, payload?.ready);
        break;
      case 'lobby:addBot': {
        const req = this.game.getPlayer(playerId);
        if (!req || !req.isHost) throw new Error('Nur der Host kann Bots hinzufügen.');
        this.game.addBot(null, payload?.profileId || null);
        break;
      }
      case 'lobby:removeBot': {
        const req = this.game.getPlayer(playerId);
        if (!req || !req.isHost) throw new Error('Nur der Host kann Bots entfernen.');
        this.game.removeLastBot();
        break;
      }
      case 'lobby:start':
        this.game.startGame(playerId);
        break;
      case 'game:rematch':
        this.game.resetToLobby(playerId);
        break;
      case 'game:roll':
        this.game.roll(playerId);
        break;
      case 'game:whiteAction':
        this.game.submitWhiteAction(playerId, payload);
        break;
      case 'game:colorAction':
        this.game.submitColorAction(playerId, payload);
        break;
      case 'room:leave':
        this.game.removePlayer(playerId);
        break;
      default:
        throw new Error(`Unbekannte Aktion: ${action}`);
    }
  }

  _broadcastState() {
    if ((this.mode !== 'host' && this.mode !== 'solo') || !this.game) return;
    // Update host's own UI
    this.onState(this.game.getStateForPlayer(this.myPlayerId));
    // Send tailored state to each connected guest
    for (const [playerId, conn] of this.guestConns.entries()) {
      if (conn && conn.open) {
        conn.send({
          type: 'state',
          state: this.game.getStateForPlayer(playerId),
        });
      }
    }
    this._scheduleBotActions();
  }

  async joinRoom(rawCode, playerName) {
    return this._connectAsGuest(rawCode, 'room:join', { name: playerName });
  }

  async reconnectGuest(rawCode, token) {
    return this._connectAsGuest(rawCode, 'room:reconnect', { token });
  }

  async _connectAsGuest(rawCode, initAction, initPayload) {
    this._ensurePeerJs();
    this.disconnect();

    const roomCode = normalizeRoomCode(rawCode);
    if (!roomCode) throw new Error('Bitte gib einen gültigen Raumcode ein.');
    const hostPeerId = PEER_PREFIX + roomCode;

    await new Promise((resolve, reject) => {
      const peer = new window.Peer();
      let settled = false;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          peer.destroy();
          reject(new Error('Raum nicht erreichbar. Prüfe den Code oder ob der Host online ist.'));
        }
      }, 12000);

      peer.on('open', () => {
        const conn = peer.connect(hostPeerId, { reliable: true });

        conn.on('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          this.peer = peer;
          this.hostConn = conn;
          this.mode = 'guest';
          this.roomCode = roomCode;
          this.onConnectionChange(true);
          resolve();
        });

        conn.on('data', (msg) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'state') {
            this.onState(msg.state);
          } else if (msg.type === 'ack') {
            const pending = this.pendingRequests.get(msg.reqId);
            if (pending) {
              clearTimeout(pending.timer);
              this.pendingRequests.delete(msg.reqId);
              if (msg.ok) pending.resolve(msg);
              else pending.reject(new Error(msg.error || 'Aktion abgelehnt.'));
            }
          }
        });

        conn.on('close', () => {
          this.onConnectionChange(false);
          this.onError('Verbindung zum Host wurde unterbrochen.');
        });

        conn.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error(`Verbindungsfehler: ${err.message || err.type}`));
          }
        });
      });

      peer.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Raum konnte nicht gefunden werden (${err.type || err.message}).`));
        }
      });
    });

    const res = await this._sendGuestRequest(initAction, initPayload);
    this.myPlayerId = res.playerId;
    this.myToken = res.token;
    saveSession({
      roomCode: res.roomCode,
      playerId: res.playerId,
      token: res.token,
    });
    return res;
  }

  _sendGuestRequest(action, payload) {
    return new Promise((resolve, reject) => {
      if (!this.hostConn || !this.hostConn.open) {
        reject(new Error('Keine Verbindung zum Host.'));
        return;
      }
      const reqId = `r-${++this.reqCounter}`;
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        reject(new Error('Zeitüberschreitung bei der Antwort vom Host.'));
      }, 8000);

      this.pendingRequests.set(reqId, { resolve, reject, timer });
      this.hostConn.send({ reqId, action, payload });
    });
  }

  async dispatch(action, payload) {
    if (this.mode === 'host' || this.mode === 'solo') {
      this._executeHostAction(this.myPlayerId, action, payload);
      this._broadcastState();
      return { ok: true };
    }
    if (this.mode === 'guest') {
      return this._sendGuestRequest(action, payload);
    }
    throw new Error('Nicht in einem Spielraum.');
  }

  disconnect() {
    this._clearBotTimer();
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Verbindung getrennt.'));
    }
    this.pendingRequests.clear();

    if (this.hostConn) {
      try { this.hostConn.close(); } catch { /* ignore */ }
      this.hostConn = null;
    }
    for (const conn of this.guestConns.values()) {
      try { conn.close(); } catch { /* ignore */ }
    }
    this.guestConns.clear();
    this.connToPlayer.clear();

    if (this.peer) {
      try { this.peer.destroy(); } catch { /* ignore */ }
      this.peer = null;
    }

    this.mode = null;
    this.game = null;
    this.roomCode = null;
    this.myPlayerId = null;
    this.myToken = null;
    this.onConnectionChange(false);
  }
}
