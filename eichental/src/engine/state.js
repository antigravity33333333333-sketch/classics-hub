// @ts-check
/**
 * Vollständiger interner `GameState` für Eichental (2–4 Spieler)
 * sowie reine Hilfsfunktionen für Stadtplätze, Ressourcen und Besetzt-Marker.
 */

import {
  ALL_RESOURCES,
  CITY_SPACE_LIMIT,
  Resource,
} from "../types.js";

/**
 * @typedef {import("../types.js").ResourcePool} ResourcePool
 * @typedef {import("../types.js").CardInstance} CardInstance
 * @typedef {import("../types.js").CityCard} CityCard
 */

/**
 * @typedef {Object} PlayerState
 * @property {number} playerId
 * @property {string} season - `winter` | `spring` | `summer` | `autumn`
 * @property {boolean} passed
 * @property {number} totalWorkers
 * @property {number} availableWorkers
 * @property {ResourcePool} resources
 * @property {number} pointTokens
 * @property {CardInstance[]} hand
 * @property {CityCard[]} city
 * @property {string[]} basicEventsClaimed
 * @property {string[]} specialEventsClaimed
 */

/**
 * @typedef {Object} BoardState
 * @property {Record<string, number[]>} basicLocations - locationId -> Array eingesetzter playerIds
 * @property {Array<{ cardId: string, workers: number[], maxSlots: number }>} forestLocations
 * @property {number[]} havenWorkers
 * @property {Record<string, number[]>} journeyLocations - journeyId -> Array eingesetzter playerIds
 * @property {Record<string, { claimedBy: number | null, workerPlayerId: number | null }>} basicEvents
 * @property {Record<string, { claimedBy: number | null, workerPlayerId: number | null, tuckedCards: CardInstance[], storedResources: ResourcePool }>} specialEvents
 */

/**
 * @typedef {Object} FinalScoreEntry
 * @property {number} playerId
 * @property {number} cardPoints
 * @property {number} tokenPoints
 * @property {number} basicEventPoints
 * @property {number} specialEventPoints
 * @property {number} journeyPoints
 * @property {number} prosperityPoints
 * @property {number} totalPoints
 * @property {number} eventsCount
 * @property {number} remainingResources
 */

/**
 * @typedef {Object} GameState
 * @property {number} numPlayers
 * @property {number | string} seed
 * @property {number} rngState
 * @property {string} phase
 * @property {number} currentPlayer
 * @property {number} turnNumber
 * @property {CardInstance[]} drawPile
 * @property {CardInstance[]} discardPile
 * @property {CardInstance[]} meadow
 * @property {BoardState} board
 * @property {PlayerState[]} players
 * @property {Record<string, any> | null} pendingChoice
 * @property {Array<Record<string, any>>} effectQueue
 * @property {FinalScoreEntry[] | null} finalScores
 * @property {number[]} winners
 */

/** @returns {ResourcePool} */
export function createEmptyResources() {
  return {
    [Resource.ZWEIGE]: 0,
    [Resource.HARZ]: 0,
    [Resource.KIESEL]: 0,
    [Resource.BEEREN]: 0,
  };
}

/** @param {ResourcePool} pool */
export function countTotalResources(pool) {
  return pool.zweige + pool.harz + pool.kiesel + pool.beeren;
}

/**
 * Prüft, ob ein Spieler mindestens die geforderten Ressourcen besitzt.
 * @param {ResourcePool} pool
 * @param {Partial<ResourcePool>} cost
 * @returns {boolean}
 */
export function hasResources(pool, cost) {
  for (const res of ALL_RESOURCES) {
    const needed = cost[res] ?? 0;
    if ((pool[res] ?? 0) < needed) {
      return false;
    }
  }
  return true;
}

/**
 * Berechnet die tatsächlich belegten Stadtplätze unter Berücksichtigung der Sonderregeln:
 * - `Wanderin` belegt 0 Plätze
 * - `Ehemann` + `Ehefrau` teilen sich paarweise 1 Platz
 * @param {CityCard[]} city
 * @returns {number}
 */
export function getUsedCitySpaces(city) {
  let total = 0;
  let husbands = 0;
  let wives = 0;
  for (const card of city) {
    if (card.cardId === "critter_wanderin") {
      continue;
    }
    total += 1;
    if (card.cardId === "critter_ehemann") husbands += 1;
    if (card.cardId === "critter_ehefrau") wives += 1;
  }
  return total - Math.min(husbands, wives);
}

/**
 * Prüft, ob eine Karte (gemäß Limitierung & 15-Plätze-Limit) in die Stadt gespielt werden darf.
 * @param {CityCard[]} city
 * @param {{ id: string, unique: boolean }} cardDef
 * @returns {boolean}
 */
export function canAddCardToCity(city, cardDef) {
  if (cardDef.unique && city.some((c) => c.cardId === cardDef.id)) {
    return false;
  }
  if (cardDef.id === "critter_wanderin") {
    return true;
  }
  if (cardDef.id === "critter_ehemann") {
    const husbands = city.filter((c) => c.cardId === "critter_ehemann").length;
    const wives = city.filter((c) => c.cardId === "critter_ehefrau").length;
    if (wives > husbands) return true;
  }
  if (cardDef.id === "critter_ehefrau") {
    const husbands = city.filter((c) => c.cardId === "critter_ehemann").length;
    const wives = city.filter((c) => c.cardId === "critter_ehefrau").length;
    if (husbands > wives) return true;
  }
  return getUsedCitySpaces(city) < CITY_SPACE_LIMIT;
}

/**
 * Findet alle Bauwerke in der Stadt, deren Besetzt-Marker ein Wesen kostenlos freischalten kann.
 * @param {CityCard[]} city
 * @param {{ category: string, paired_with?: string | null }} cardDef
 * @returns {CityCard[]}
 */
export function findFreePairingConstructions(city, cardDef) {
  if (cardDef.category !== "critter") {
    return [];
  }
  return city.filter(
    (c) =>
      !c.occupiedToken &&
      (c.cardId === cardDef.paired_with || c.cardId === "construction_immerbaum"),
  );
}

/**
 * Tiefe, unabhängige Kopie eines `GameState`.
 * @param {GameState} state
 * @returns {GameState}
 */
export function cloneState(state) {
  return structuredClone(state);
}
