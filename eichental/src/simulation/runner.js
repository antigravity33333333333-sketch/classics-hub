// @ts-check
/**
 * Deterministischer Simulations-Runner für Eichental (2–4 Spieler).
 * Steuert den vollständigen Spielablauf streng über `buildObservation -> Bot -> applyAction`.
 */

import { loadCatalogFromDisk } from "../engine/catalog.js";
import { applyAction, createGame } from "../engine/engine.js";
import { buildObservation } from "../observations/builder.js";
import { GamePhase } from "../types.js";

/**
 * Zählt alle physischen Hauptdeck-Karten im gesamten `GameState` (muss stets 128 sein).
 * @param {import("../engine/state.js").GameState} state
 * @returns {number}
 */
export function countAllPhysicalCards(state) {
  const seen = new Set();
  const add = (c) => {
    if (seen.has(c.instanceId)) {
      throw new Error(`Doppelte Karteninstanz entdeckt: ${c.instanceId}`);
    }
    seen.add(c.instanceId);
  };
  state.drawPile.forEach(add);
  state.discardPile.forEach(add);
  state.meadow.forEach(add);
  for (const p of state.players) {
    p.hand.forEach(add);
    for (const c of p.city) {
      add(c);
      c.tuckedCards.forEach(add);
    }
  }
  for (const ev of Object.values(state.board.specialEvents)) {
    ev.tuckedCards.forEach(add);
  }
  if (state.pendingChoice?.revealedCards) {
    state.pendingChoice.revealedCards.forEach(add);
  }
  if (state.pendingChoice?.drawnCards) {
    state.pendingChoice.drawnCards.forEach(add);
  }
  return seen.size;
}

/**
 * Führt eine vollständige Eichental-Partie deterministisch aus.
 * @param {{
 *   bots: any[],
 *   seed: number | string,
 *   catalog?: Readonly<import("../engine/catalog.js").CardCatalog>,
 *   verifyCardConservation?: boolean,
 *   maxSteps?: number,
 * }} options
 */
export function runMatch(options) {
  const {
    bots,
    seed,
    catalog = loadCatalogFromDisk(),
    verifyCardConservation = false,
    maxSteps = 4000,
  } = options;

  for (let p = 0; p < bots.length; p += 1) {
    bots[p].reset?.(p, seed);
  }

  let { state } = createGame({ numPlayers: bots.length, seed, catalog });
  let steps = 0;

  while (state.phase !== GamePhase.GAME_END) {
    if (steps >= maxSteps) {
      throw new Error(`Partie (Seed: ${seed}) überschritt Sicherheitsgrenze von ${maxSteps} Zügen.`);
    }
    if (verifyCardConservation) {
      const total = countAllPhysicalCards(state);
      if (total !== 128) {
        throw new Error(`Kartenerhaltung verletzt bei Schritt ${steps}: ${total} statt 128!`);
      }
    }

    const actingPlayer =
      state.pendingChoice !== null ? state.pendingChoice.playerId : state.currentPlayer;
    const obs = buildObservation(state, actingPlayer, catalog);
    const chosen = bots[actingPlayer].chooseAction(obs, obs.legalActions, catalog);
    state = applyAction(state, chosen, catalog).state;
    steps += 1;
  }

  if (verifyCardConservation) {
    const total = countAllPhysicalCards(state);
    if (total !== 128) {
      throw new Error(`Kartenerhaltung am Spielende verletzt: ${total} statt 128!`);
    }
  }

  return {
    seed,
    numPlayers: bots.length,
    botIds: bots.map((b) => b.id),
    steps,
    finalScores: state.finalScores,
    winners: state.winners,
    citySizes: state.players.map((p) => p.city.length),
    handSizes: state.players.map((p) => p.hand.length),
  };
}
