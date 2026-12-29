// @ts-check
/**
 * Gemeinsame Konstanten und JSDoc-Typen für die Eichental-Spiel-Engine (2–4 Spieler).
 */

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const HAND_LIMIT = 8;
export const CITY_SPACE_LIMIT = 15;
export const MEADOW_SIZE = 8;

/** @enum {string} */
export const Resource = Object.freeze({
  ZWEIGE: "zweige",
  HARZ: "harz",
  KIESEL: "kiesel",
  BEEREN: "beeren",
});

export const ALL_RESOURCES = Object.freeze([
  Resource.ZWEIGE,
  Resource.HARZ,
  Resource.KIESEL,
  Resource.BEEREN,
]);

/** @enum {string} */
export const Season = Object.freeze({
  WINTER: "winter",
  SPRING: "spring",
  SUMMER: "summer",
  AUTUMN: "autumn",
});

export const SEASON_ORDER = Object.freeze([
  Season.WINTER,
  Season.SPRING,
  Season.SUMMER,
  Season.AUTUMN,
]);

/** Zusätzliche Arbeiter beim Wechsel in die jeweilige Jahreszeit. */
export const SEASON_WORKER_GAIN = Object.freeze({
  [Season.SPRING]: 1,
  [Season.SUMMER]: 1,
  [Season.AUTUMN]: 2,
});

/** @enum {string} */
export const GamePhase = Object.freeze({
  PLAYING: "playing",
  GAME_END: "game_end",
});

/** @enum {string} */
export const ActionType = Object.freeze({
  PLACE_WORKER_BASIC: "place_worker_basic",
  PLACE_WORKER_FOREST: "place_worker_forest",
  PLACE_WORKER_HAVEN: "place_worker_haven",
  PLACE_WORKER_JOURNEY: "place_worker_journey",
  PLACE_WORKER_CARD: "place_worker_card",
  CLAIM_BASIC_EVENT: "claim_basic_event",
  CLAIM_SPECIAL_EVENT: "claim_special_event",
  PLAY_CARD: "play_card",
  PREPARE_FOR_SEASON: "prepare_for_season",
  PASS: "pass",
  RESOLVE_CHOICE: "resolve_choice",
});

/** @enum {string} */
export const ChoiceType = Object.freeze({
  CHOOSE_ANY_RESOURCE: "choose_any_resource",
  CHOOSE_RESOURCE_FROM_SET: "choose_resource_from_set",
  PAY_RESOURCE_FOR_POINTS: "pay_resource_for_points",
  EXCHANGE_RESOURCES: "exchange_resources",
  GIVE_RESOURCE_FOR_POINTS: "give_resource_for_points",
  TEACHER_KEEP_AND_GIVE: "teacher_keep_and_give",
  STOREHOUSE_PRODUCTION: "storehouse_production",
  CHOOSE_PRODUCTION_CARD: "choose_production_card",
  DISCARD_HAND_FOR_POINTS: "discard_hand_for_points",
  PLAY_ONE_OF_REVEALED: "play_one_of_revealed",
  UNDERTAKER_MEADOW: "undertaker_meadow",
  UNDERTAKER_TAKE_MEADOW: "undertaker_take_meadow",
  RANGER_MOVE_WORKER: "ranger_move_worker",
  POST_OFFICE_EXCHANGE: "post_office_exchange",
  UNIVERSITY_DISCARD: "university_discard",
  QUEEN_FREE_PLAY: "queen_free_play",
  INN_DISCOUNT_PLAY: "inn_discount_play",
  LOOKOUT_COPY_LOCATION: "lookout_copy_location",
  FOREST_MEADOW_DISCOUNT: "forest_meadow_discount",
  SPECIAL_EVENT_TUCK_HAND: "special_event_tuck_hand",
  SPECIAL_EVENT_SCROLLS: "special_event_scrolls",
  SPECIAL_EVENT_TUCK_CITY: "special_event_tuck_city",
  SPECIAL_EVENT_LOCK_RESOURCES: "special_event_lock_resources",
});

/** @enum {string} */
export const EventType = Object.freeze({
  GAME_STARTED: "game_started",
  WORKER_PLACED: "worker_placed",
  CARD_PLAYED: "card_played",
  BASIC_EVENT_CLAIMED: "basic_event_claimed",
  SPECIAL_EVENT_CLAIMED: "special_event_claimed",
  SEASON_CHANGED: "season_changed",
  PLAYER_PASSED: "player_passed",
  DECK_RESHUFFLED: "deck_reshuffled",
  EFFECT_TRIGGERED: "effect_triggered",
  CHOICE_REQUESTED: "choice_requested",
  CHOICE_RESOLVED: "choice_resolved",
  GAME_ENDED: "game_ended",
});

/**
 * @typedef {Object} ResourcePool
 * @property {number} zweige
 * @property {number} harz
 * @property {number} kiesel
 * @property {number} beeren
 */

/**
 * @typedef {Object} CardInstance
 * @property {string} instanceId - Eindeutige Instanz-ID für jede der 128 physischen Karten.
 * @property {string} cardId - Referenz auf `data/cards.json` (z. B. `construction_farm`).
 */

/**
 * @typedef {Object} CityCard
 * @property {string} instanceId
 * @property {string} cardId
 * @property {boolean} occupiedToken - Wurde der Besetzt-Marker bereits für ein kostenloses Wesen genutzt?
 * @property {number} pointTokens - Auf der Karte liegende Punkte-Marker (z. B. Kapelle, Uhrenturm).
 * @property {ResourcePool} storedResources - Auf der Karte liegende Ressourcen (z. B. Lager).
 * @property {CardInstance[]} tuckedCards - Unter der Karte liegende Karten (z. B. Verlies).
 * @property {Array<{ playerId: number, permanent: boolean }>} workers - Eingesetzte Arbeiter auf Zielkarten.
 */

/**
 * @typedef {Object} GameEvent
 * @property {string} type
 * @property {Record<string, unknown>} payload
 */

export {};
