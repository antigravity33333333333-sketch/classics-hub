// @ts-check
/**
 * Strikte Informationstrennung für Eichental (`GameState + viewerId -> PlayerObservation`).
 *
 * Garantien:
 * - Gegnerische Handkarten werden niemals preisgegeben (nur `handCount`).
 * - Nachziehstapel und verdeckter Ablagestapel werden nur als Anzahl exponiert.
 * - `pendingChoice` (inkl. aufgedeckter Karten bei Lehrer/Brieftaube/Schriftrollen)
 *   und `legalActions` sind ausschließlich für den handelnden Spieler sichtbar.
 * - Kein `seed`, kein `rngState`, und tief eingefroren (`deepFreeze`).
 */

import { loadCatalogFromDisk } from "../engine/catalog.js";
import { getLegalActions } from "../engine/engine.js";

/**
 * @typedef {import("../engine/state.js").GameState} GameState
 * @typedef {import("../engine/catalog.js").CardCatalog} CardCatalog
 */

/**
 * Friert ein Objekt rekursiv ein.
 * @template T
 * @param {T} obj
 * @returns {Readonly<T>}
 */
function deepFreeze(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj)) {
    if (val !== null && typeof val === "object" && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

/**
 * Projiziert `GameState` aus Sicht von `viewerId` in eine unveränderliche `PlayerObservation`.
 * @param {GameState} state
 * @param {number} viewerId
 * @param {Readonly<CardCatalog>} [catalog]
 */
export function buildObservation(state, viewerId, catalog = loadCatalogFromDisk()) {
  if (!Number.isInteger(viewerId) || viewerId < 0 || viewerId >= state.numPlayers) {
    throw new RangeError(`Ungültige viewerId: ${viewerId} (erlaubt: 0..${state.numPlayers - 1}).`);
  }

  const actingPlayer =
    state.pendingChoice !== null ? state.pendingChoice.playerId : state.currentPlayer;
  const isMyTurn = state.phase === "playing" && actingPlayer === viewerId;

  const players = state.players.map((p) => {
    const isSelf = p.playerId === viewerId;
    return {
      playerId: p.playerId,
      isSelf,
      season: p.season,
      passed: p.passed,
      totalWorkers: p.totalWorkers,
      availableWorkers: p.availableWorkers,
      resources: { ...p.resources },
      pointTokens: p.pointTokens,
      handCount: p.hand.length,
      hand: isSelf ? p.hand.map((c) => ({ ...c })) : null,
      city: p.city.map((c) => ({
        instanceId: c.instanceId,
        cardId: c.cardId,
        occupiedToken: c.occupiedToken,
        pointTokens: c.pointTokens,
        storedResources: { ...c.storedResources },
        tuckedCount: c.tuckedCards.length,
        workers: c.workers.map((w) => ({ ...w })),
      })),
      basicEventsClaimed: p.basicEventsClaimed.slice(),
      specialEventsClaimed: p.specialEventsClaimed.slice(),
    };
  });

  const board = {
    basicLocations: Object.fromEntries(
      Object.entries(state.board.basicLocations).map(([k, v]) => [k, v.slice()]),
    ),
    forestLocations: state.board.forestLocations.map((fl) => ({
      cardId: fl.cardId,
      workers: fl.workers.slice(),
      maxSlots: fl.maxSlots,
    })),
    havenWorkers: state.board.havenWorkers.slice(),
    journeyLocations: Object.fromEntries(
      Object.entries(state.board.journeyLocations).map(([k, v]) => [k, v.slice()]),
    ),
    basicEvents: Object.fromEntries(
      Object.entries(state.board.basicEvents).map(([k, v]) => [k, { ...v }]),
    ),
    specialEvents: Object.fromEntries(
      Object.entries(state.board.specialEvents).map(([k, v]) => [
        k,
        {
          claimedBy: v.claimedBy,
          workerPlayerId: v.workerPlayerId,
          tuckedCount: v.tuckedCards.length,
          storedResources: { ...v.storedResources },
        },
      ]),
    ),
  };

  const pendingChoice =
    state.pendingChoice !== null && state.pendingChoice.playerId === viewerId
      ? structuredClone(state.pendingChoice)
      : null;

  const legalActions = isMyTurn ? structuredClone(getLegalActions(state, catalog)) : [];

  return deepFreeze({
    viewerId,
    numPlayers: state.numPlayers,
    phase: state.phase,
    currentPlayer: state.currentPlayer,
    actingPlayer,
    isMyTurn,
    turnNumber: state.turnNumber,
    drawPileCount: state.drawPile.length,
    discardPileCount: state.discardPile.length,
    meadow: state.meadow.map((c) => ({ ...c })),
    board,
    players,
    pendingChoice,
    rangerBonusTurn: state.rangerBonusTurn ?? null,
    rangerExcludedFrom: state.rangerExcludedFrom ? structuredClone(state.rangerExcludedFrom) : null,
    legalActions,
    finalScores: state.finalScores ? structuredClone(state.finalScores) : null,
    winners: state.winners.slice(),
  });
}
