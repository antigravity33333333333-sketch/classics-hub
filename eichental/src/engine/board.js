// @ts-check
/**
 * Spielbrett-Definitionen gemäß Eichental-Regelwerk (S. 6–9):
 * - 8 Einfache Orte (individuell vs. gemeinschaftlich)
 * - 4 Besuchsorte (nur im Herbst verfügbar)
 * - Lagerfeuer (gemeinschaftlich)
 */

import { Resource } from "../types.js";

/**
 * @typedef {Object} BasicLocationDef
 * @property {string} id
 * @property {string} name
 * @property {boolean} shared - `false` = individueller Ort (max. 1 Arbeiter), `true` = gemeinschaftlicher Ort (unbegrenzt).
 * @property {Partial<import("../types.js").ResourcePool>} resources
 * @property {number} drawCards
 * @property {number} pointTokens
 */

/** @type {ReadonlyArray<Readonly<BasicLocationDef>>} */
export const BASIC_LOCATIONS = Object.freeze([
  Object.freeze({
    id: "basic_3_zweige",
    name: "3 Zweige",
    shared: false,
    resources: { [Resource.ZWEIGE]: 3 },
    drawCards: 0,
    pointTokens: 0,
  }),
  Object.freeze({
    id: "basic_2_zweige_1_karte",
    name: "2 Zweige & 1 Karte",
    shared: true,
    resources: { [Resource.ZWEIGE]: 2 },
    drawCards: 1,
    pointTokens: 0,
  }),
  Object.freeze({
    id: "basic_2_harz",
    name: "2 Harz",
    shared: false,
    resources: { [Resource.HARZ]: 2 },
    drawCards: 0,
    pointTokens: 0,
  }),
  Object.freeze({
    id: "basic_1_harz_1_karte",
    name: "1 Harz & 1 Karte",
    shared: true,
    resources: { [Resource.HARZ]: 1 },
    drawCards: 1,
    pointTokens: 0,
  }),
  Object.freeze({
    id: "basic_2_karten_1_punkt",
    name: "2 Karten & 1 Punkt",
    shared: true,
    resources: {},
    drawCards: 2,
    pointTokens: 1,
  }),
  Object.freeze({
    id: "basic_1_kiesel",
    name: "1 Kiesel",
    shared: false,
    resources: { [Resource.KIESEL]: 1 },
    drawCards: 0,
    pointTokens: 0,
  }),
  Object.freeze({
    id: "basic_1_beere_1_karte",
    name: "1 Beere & 1 Karte",
    shared: false,
    resources: { [Resource.BEEREN]: 1 },
    drawCards: 1,
    pointTokens: 0,
  }),
  Object.freeze({
    id: "basic_1_beere",
    name: "1 Beere",
    shared: true,
    resources: { [Resource.BEEREN]: 1 },
    drawCards: 0,
    pointTokens: 0,
  }),
]);

export const BASIC_LOCATIONS_BY_ID = new Map(BASIC_LOCATIONS.map((loc) => [loc.id, loc]));

/**
 * @typedef {Object} JourneyLocationDef
 * @property {string} id
 * @property {number} points
 * @property {number} discardCount
 * @property {boolean} shared
 */

/** @type {ReadonlyArray<Readonly<JourneyLocationDef>>} */
export const JOURNEY_LOCATIONS = Object.freeze([
  Object.freeze({ id: "journey_2", points: 2, discardCount: 2, shared: true }),
  Object.freeze({ id: "journey_3", points: 3, discardCount: 3, shared: false }),
  Object.freeze({ id: "journey_4", points: 4, discardCount: 4, shared: false }),
  Object.freeze({ id: "journey_5", points: 5, discardCount: 5, shared: false }),
]);

export const JOURNEY_LOCATIONS_BY_ID = new Map(JOURNEY_LOCATIONS.map((loc) => [loc.id, loc]));
