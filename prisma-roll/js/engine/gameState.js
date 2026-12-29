import {
  COLORS,
  COLOR_LABELS,
  PHASES,
  MIN_PLAYERS,
  MAX_PLAYERS,
} from './constants.js';
import {
  createEmptySheet,
  applyCross,
  calculateScore,
  getLegalWhiteMoves,
  getLegalColorMoves,
  checkGameEnd,
  rankPlayers,
  rollDice,
} from './rules.js';
import { BOT_PROFILES } from './botAi.js';

function randomHex(bytes = 8) {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const arr = new Uint8Array(bytes);
    globalThis.crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let out = '';
  for (let i = 0; i < bytes * 2; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

export class PrismaGame {
  constructor(roomCode, rng = Math.random) {
    this.roomCode = roomCode;
    this.rng = rng;
    this.phase = PHASES.LOBBY;
    this.players = [];
    this.activePlayerIndex = 0;
    this.round = 0;
    this.rollId = 0;
    this.dice = null;
    this.lockedRows = new Set();

    this.whiteDecisions = new Map();
    this.pendingLocks = new Set();
    this.activePlayerCrossedThisTurn = false;
    this.activeUsedColor = false;

    this.endReason = null;
    this.endMessage = null;
    this.rankings = null;
    this.log = [];
  }

  addLog(message) {
    this.log.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      message,
    });
    if (this.log.length > 20) {
      this.log.shift();
    }
  }

  getPlayer(playerId) {
    return this.players.find((p) => p.id === playerId) || null;
  }

  getPlayerByToken(token) {
    return this.players.find((p) => p.token === token) || null;
  }

  getActivePlayer() {
    if (this.players.length === 0) return null;
    return this.players[this.activePlayerIndex] || null;
  }

  addPlayer(name) {
    if (this.phase !== PHASES.LOBBY) {
      throw new Error('Das Spiel hat bereits begonnen. Ein Beitritt ist nicht mehr möglich.');
    }
    if (this.players.length >= MAX_PLAYERS) {
      throw new Error(`Der Raum ist voll (maximal ${MAX_PLAYERS} Spieler).`);
    }

    let cleanName = String(name || '').trim().slice(0, 20) || 'Spieler';

    if (this.players.some((p) => p.name.toLowerCase() === cleanName.toLowerCase())) {
      let suffix = 2;
      while (this.players.some((p) => p.name.toLowerCase() === `${cleanName} ${suffix}`.toLowerCase())) {
        suffix += 1;
      }
      cleanName = `${cleanName} ${suffix}`.slice(0, 20);
    }

    const isHost = this.players.length === 0;
    const player = {
      id: randomHex(6),
      token: randomHex(12),
      name: cleanName,
      ready: isHost,
      connected: true,
      isHost,
      isBot: false,
      sheet: createEmptySheet(),
    };

    this.players.push(player);
    this.addLog(`${cleanName} ist dem Raum beigetreten.`);
    return player;
  }

  addBot(customName, customProfileId) {
    if (this.phase !== PHASES.LOBBY) {
      throw new Error('Bots können nur in der Lobby hinzugefügt werden.');
    }
    if (this.players.length >= MAX_PLAYERS) {
      throw new Error(`Der Raum ist voll (maximal ${MAX_PLAYERS} Spieler).`);
    }

    const usedProfiles = new Set(this.players.filter((p) => p.isBot).map((p) => p.botProfile));
    const profile =
      (customProfileId && BOT_PROFILES.find((p) => p.id === customProfileId)) ||
      BOT_PROFILES.find((p) => !usedProfiles.has(p.id)) ||
      BOT_PROFILES[this.players.length % BOT_PROFILES.length];

    let name = customName || profile.name;
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      name = `${profile.name} ${this.players.length + 1}`;
    }

    const bot = {
      id: randomHex(6),
      token: randomHex(12),
      name,
      ready: true,
      connected: true,
      isHost: false,
      isBot: true,
      botProfile: profile.id,
      botStyleLabel: profile.label,
      sheet: createEmptySheet(),
    };

    this.players.push(bot);
    this.addLog(`${name} (${profile.label}) ist beigetreten.`);
    return bot;
  }

  removeLastBot() {
    if (this.phase !== PHASES.LOBBY) {
      throw new Error('Bots können nur in der Lobby entfernt werden.');
    }
    for (let i = this.players.length - 1; i >= 0; i--) {
      if (this.players[i].isBot) {
        const [removed] = this.players.splice(i, 1);
        this.addLog(`${removed.name} wurde entfernt.`);
        return removed;
      }
    }
    return null;
  }

  removePlayer(playerId) {
    const idx = this.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return null;

    if (this.phase !== PHASES.LOBBY) {
      this.players[idx].connected = false;
      this.addLog(`${this.players[idx].name} hat die Verbindung verloren.`);
      return this.players[idx];
    }

    const [removed] = this.players.splice(idx, 1);
    this.addLog(`${removed.name} hat die Lobby verlassen.`);

    if (removed.isHost && this.players.length > 0) {
      this.players[0].isHost = true;
      this.players[0].ready = true;
    }
    return removed;
  }

  setConnected(playerId, connected) {
    const player = this.getPlayer(playerId);
    if (!player || player.connected === connected) return;
    player.connected = connected;
    this.addLog(
      connected
        ? `${player.name} ist wieder verbunden.`
        : `${player.name} hat die Verbindung verloren.`
    );
  }

  setReady(playerId, ready) {
    if (this.phase !== PHASES.LOBBY) {
      throw new Error('Bereitschaftsstatus kann nur in der Lobby geändert werden.');
    }
    const player = this.getPlayer(playerId);
    if (!player) throw new Error('Spieler nicht gefunden.');
    player.ready = Boolean(ready);
  }

  canStart() {
    if (this.phase !== PHASES.LOBBY) return false;
    if (this.players.length < MIN_PLAYERS || this.players.length > MAX_PLAYERS) return false;
    return this.players.every((p) => p.ready && p.connected);
  }

  startGame(requesterId) {
    if (this.phase !== PHASES.LOBBY) {
      throw new Error('Das Spiel läuft bereits.');
    }
    const requester = this.getPlayer(requesterId);
    if (!requester || !requester.isHost) {
      throw new Error('Nur der Host kann das Spiel starten.');
    }
    if (this.players.length < MIN_PLAYERS) {
      throw new Error(`Es werden mindestens ${MIN_PLAYERS} Spieler benötigt.`);
    }
    if (!this.players.every((p) => p.ready)) {
      throw new Error('Alle Spieler müssen bereit sein.');
    }

    for (const p of this.players) {
      p.sheet = createEmptySheet();
    }
    this.activePlayerIndex = 0;
    this.round = 1;
    this.rollId = 0;
    this.dice = null;
    this.lockedRows = new Set();
    this.whiteDecisions.clear();
    this.pendingLocks.clear();
    this.activePlayerCrossedThisTurn = false;
    this.activeUsedColor = false;
    this.endReason = null;
    this.endMessage = null;
    this.rankings = null;
    this.phase = PHASES.ROLL;

    this.addLog(`Partie gestartet! ${this.getActivePlayer().name} beginnt.`);
  }

  resetToLobby(requesterId) {
    if (this.phase !== PHASES.FINISHED) {
      throw new Error('Ein neues Spiel kann erst nach Spielende gestartet werden.');
    }
    const requester = this.getPlayer(requesterId);
    if (!requester || !requester.isHost) {
      throw new Error('Nur der Host kann eine neue Runde starten.');
    }

    this.phase = PHASES.LOBBY;
    this.dice = null;
    this.lockedRows = new Set();
    this.whiteDecisions.clear();
    this.pendingLocks.clear();
    this.activePlayerCrossedThisTurn = false;
    this.activeUsedColor = false;
    this.endReason = null;
    this.endMessage = null;
    this.rankings = null;

    for (const p of this.players) {
      p.sheet = createEmptySheet();
      p.ready = p.isHost || p.isBot;
    }

    this.addLog('Zurück in der Lobby für eine neue Partie!');
  }

  roll(playerId) {
    if (this.phase !== PHASES.ROLL) {
      throw new Error('Aktuell kann nicht gewürfelt werden.');
    }
    const active = this.getActivePlayer();
    if (!active || active.id !== playerId) {
      throw new Error('Nur der aktive Spieler darf würfeln.');
    }

    this.dice = rollDice(this.lockedRows, this.rng);
    this.rollId += 1;
    this.whiteDecisions.clear();
    this.pendingLocks.clear();
    this.activePlayerCrossedThisTurn = false;
    this.activeUsedColor = false;
    this.phase = PHASES.ACTION_WHITE;

    const whiteSum = this.dice.white1 + this.dice.white2;
    this.addLog(`${active.name} würfelt (Elfenbein: ${this.dice.white1} + ${this.dice.white2} = ${whiteSum}).`);
    return this.dice;
  }

  submitWhiteAction(playerId, payload) {
    if (this.phase !== PHASES.ACTION_WHITE) {
      throw new Error('Aktion 1 ist aktuell nicht aktiv.');
    }
    const player = this.getPlayer(playerId);
    if (!player) throw new Error('Spieler nicht gefunden.');

    if (this.whiteDecisions.has(playerId)) {
      throw new Error('Du hast für Aktion 1 bereits entschieden.');
    }

    const action = payload && payload.action;
    if (action !== 'cross' && action !== 'pass') {
      throw new Error('Ungültige Aktion.');
    }

    if (action === 'pass') {
      this.whiteDecisions.set(playerId, { action: 'pass' });
    } else {
      const color = payload.color;
      const whiteSum = this.dice.white1 + this.dice.white2;
      const result = applyCross(player.sheet, color, whiteSum, this.lockedRows);

      this.whiteDecisions.set(playerId, {
        action: 'cross',
        color,
        number: whiteSum,
        lockedRow: result.lockedRow,
      });

      if (player.id === this.getActivePlayer().id) {
        this.activePlayerCrossedThisTurn = true;
      }

      const label = COLOR_LABELS[color] || color;
      if (result.lockedRow) {
        this.pendingLocks.add(color);
        this.addLog(`${player.name} markiert ${whiteSum} (${label}) und versiegelt die Reihe!`);
      } else {
        this.addLog(`${player.name} markiert ${whiteSum} (${label}).`);
      }
    }

    if (this.whiteDecisions.size >= this.players.length) {
      this._finishWhitePhase();
    }
  }

  _finishWhitePhase() {
    for (const color of this.pendingLocks) {
      this.lockedRows.add(color);
      if (this.dice) {
        this.dice[color] = null;
      }
    }
    this.pendingLocks.clear();

    const endCheck = checkGameEnd(this.players, this.lockedRows);
    if (endCheck.ended) {
      this._finishGame(endCheck);
      return;
    }

    // If active player already finished their color action (or ended turn early), finish turn
    if (this.activeUsedColor) {
      const active = this.getActivePlayer();
      if (active && !this.activePlayerCrossedThisTurn) {
        active.sheet.penalties += 1;
        this.addLog(`${active.name} hat nichts markiert → Fehlwurf (${active.sheet.penalties}/4)!`);
        const penEnd = checkGameEnd(this.players, this.lockedRows);
        if (penEnd.ended) {
          this._finishGame(penEnd);
          return;
        }
      }
      this._advanceTurn();
      return;
    }

    this.phase = PHASES.ACTION_COLOR;
  }

  _advanceTurn() {
    this.activePlayerIndex = (this.activePlayerIndex + 1) % this.players.length;
    if (this.activePlayerIndex === 0) {
      this.round += 1;
    }
    this.phase = PHASES.ROLL;
  }

  submitColorAction(playerId, payload) {
    if (this.phase !== PHASES.ACTION_COLOR && this.phase !== PHASES.ACTION_WHITE) {
      throw new Error('Aktion 2 ist aktuell nicht aktiv.');
    }
    const active = this.getActivePlayer();
    if (!active || active.id !== playerId) {
      throw new Error('Nur der aktive Spieler darf Aktion 2 ausführen.');
    }
    if (this.activeUsedColor) {
      throw new Error('Du hast die Farbkombination in diesem Zug bereits genutzt.');
    }

    const action = payload && payload.action;
    if (action !== 'cross' && action !== 'pass') {
      throw new Error('Ungültige Aktion.');
    }

    // Active player ending their turn directly during ACTION_WHITE:
    // auto-pass white if not yet decided, and mark color as done.
    if (action === 'pass' && this.phase === PHASES.ACTION_WHITE) {
      this.activeUsedColor = true;
      if (!this.whiteDecisions.has(active.id)) {
        this.whiteDecisions.set(active.id, { action: 'pass' });
      }
      if (this.whiteDecisions.size >= this.players.length) {
        this._finishWhitePhase();
      }
      return;
    }

    if (action === 'cross') {
      const { color, number } = payload;
      const legalMoves = getLegalColorMoves(active.sheet, this.dice, this.lockedRows);
      const match = legalMoves.find((m) => m.color === color && m.number === number);
      if (!match) {
        throw new Error('Diese Kombination ist regeltechnisch nicht erlaubt.');
      }

      const result = applyCross(active.sheet, color, number, this.lockedRows);
      this.activePlayerCrossedThisTurn = true;
      this.activeUsedColor = true;
      const label = COLOR_LABELS[color] || color;

      if (result.lockedRow) {
        if (this.phase === PHASES.ACTION_WHITE) {
          this.pendingLocks.add(color);
        } else {
          this.lockedRows.add(color);
          if (this.dice) {
            this.dice[color] = null;
          }
        }
        this.addLog(`${active.name} markiert ${number} (${label}) und versiegelt die Reihe!`);
      } else {
        this.addLog(`${active.name} markiert ${number} (${label}).`);
      }

      // If done during ACTION_WHITE, stay in ACTION_WHITE so player can still use white sum
      if (this.phase === PHASES.ACTION_WHITE) {
        return;
      }
    } else {
      if (!this.activePlayerCrossedThisTurn) {
        active.sheet.penalties += 1;
        this.addLog(`${active.name} hat nichts markiert → Fehlwurf (${active.sheet.penalties}/4)!`);
      } else {
        this.addLog(`${active.name} beendet den Zug.`);
      }
    }

    const endCheck = checkGameEnd(this.players, this.lockedRows);
    if (endCheck.ended) {
      this._finishGame(endCheck);
      return;
    }

    this._advanceTurn();
  }

  _finishGame(endCheck) {
    this.phase = PHASES.FINISHED;
    this.endReason = endCheck.reason;
    this.endMessage = endCheck.message;
    this.rankings = rankPlayers(this.players);
    this.addLog(`Spiel beendet: ${endCheck.message}`);
  }

  getStateForPlayer(playerId) {
    const activePlayer = this.getActivePlayer();
    const me = this.getPlayer(playerId);
    const lockedArray = Array.from(this.lockedRows);

    let legalWhiteMoves = [];
    let legalColorMoves = [];
    let myWhiteDecision = null;

    if (me) {
      if (this.phase === PHASES.ACTION_WHITE) {
        myWhiteDecision = this.whiteDecisions.get(me.id) || null;
        if (!myWhiteDecision) {
          legalWhiteMoves = getLegalWhiteMoves(me.sheet, this.dice, this.lockedRows);
        }
        if (activePlayer && activePlayer.id === me.id && !this.activeUsedColor) {
          legalColorMoves = getLegalColorMoves(me.sheet, this.dice, this.lockedRows);
        }
      } else if (this.phase === PHASES.ACTION_COLOR && activePlayer && activePlayer.id === me.id) {
        legalColorMoves = getLegalColorMoves(me.sheet, this.dice, this.lockedRows);
      }
    }

    return {
      roomCode: this.roomCode,
      phase: this.phase,
      round: this.round,
      rollId: this.rollId,
      activePlayerId: activePlayer ? activePlayer.id : null,
      activePlayerCrossedThisTurn: this.activePlayerCrossedThisTurn,
      activeUsedColor: this.activeUsedColor,
      dice: this.dice ? { ...this.dice } : null,
      lockedRows: lockedArray,
      canStart: this.canStart(),
      myPlayerId: me ? me.id : null,
      mySheet: me ? JSON.parse(JSON.stringify(me.sheet)) : null,
      myScore: me ? calculateScore(me.sheet) : null,
      myWhiteDecision,
      legalWhiteMoves,
      legalColorMoves,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        ready: p.ready,
        connected: p.connected,
        isHost: p.isHost,
        isBot: Boolean(p.isBot),
        botStyleLabel: p.botStyleLabel || null,
        penalties: p.sheet.penalties,
        hasDecidedWhite: this.whiteDecisions.has(p.id),
        whiteDecisionAction: this.whiteDecisions.has(p.id)
          ? this.whiteDecisions.get(p.id).action
          : null,
        totalScore: this.phase === PHASES.FINISHED ? calculateScore(p.sheet).total : null,
        rowCounts: COLORS.reduce((acc, c) => {
          acc[c] = p.sheet.rows[c].crossed.length + (p.sheet.rows[c].locked ? 1 : 0);
          return acc;
        }, {}),
        rows: COLORS.reduce((acc, c) => {
          acc[c] = {
            crossed: [...p.sheet.rows[c].crossed],
            locked: p.sheet.rows[c].locked,
          };
          return acc;
        }, {}),
      })),
      endReason: this.endReason,
      endMessage: this.endMessage,
      rankings: this.rankings,
      log: this.log.slice(-12),
    };
  }
}
