// @ts-check
/**
 * Feature-Extraktor für die selbstlernende Eichental-KI (Stufe 1).
 *
 * Übersetzt ein Paar aus `(PlayerObservation, legalAction)` in einen festen Zahlenvektor.
 * Verwendet ausschließlich Informationen aus `PlayerObservation` — niemals versteckten Zustand!
 */

import { BASIC_LOCATIONS_BY_ID } from "../engine/board.js";
import { getUsedCitySpaces } from "../engine/state.js";
import { ALL_RESOURCES, ActionType, Season } from "../types.js";

/**
 * Alle benannten Merkmale in fester Reihenfolge.
 * Jedes Merkmal bekommt im linearen Modell exakt ein eigenes, lesbares Gewicht w_i.
 */
export const FEATURE_NAMES = Object.freeze([
  "bias",
  // Aktionstyp
  "act_play_card",
  "act_play_free_occupied",
  "act_play_from_meadow",
  "act_basic_loc",
  "act_forest_loc",
  "act_haven",
  "act_journey",
  "act_card_dest",
  "act_basic_event",
  "act_special_event",
  "act_prepare_season",
  "act_pass",
  // Karten-Qualität bei PLAY_CARD
  "card_printed_pts",
  "card_prod_early",
  "card_prod_autumn",
  "card_prosperity_early",
  "card_prosperity_late",
  "card_destination",
  "card_governance",
  "card_traveler",
  "card_unique",
  "card_unlocks_free_critter",
  "card_is_ruins",
  "card_cost_total",
  "card_city_fill_ratio",
  // Ressourcen-, Karten- & Punkte-Ertrag bei Arbeiter-Orten
  "gain_zweige",
  "gain_harz",
  "gain_kiesel",
  "gain_beeren",
  "gain_any_res",
  "gain_cards_weighted",
  "gain_pts",
  "gain_res_early_bonus",
  // Timing & Sonderaktionen
  "journey_pts",
  "haven_hand_pressure",
  "season_workers_remaining",
  "season_workers_empty",
  "event_pts",
]);

/** Grobe Ressourcen-/Karten-Erträge der 11 Zusatzorte für schnelle Feature-Bewertung. */
const FOREST_PROFILE = {
  forest_01_kopiere_einfachen_ort: { any: 2, cards: 1 },
  forest_02_wiese_zwei_karten_rabatt: { any: 1, cards: 2 },
  forest_03_drei_beeren: { beeren: 3 },
  forest_04_abwerfen_fuer_ressourcen: { any: 2.5 },
  forest_05_zwei_karten_eine_ressource: { any: 1, cards: 2 },
  forest_06_zwei_beliebige_ressourcen: { any: 2 },
  forest_07_zwei_beeren_eine_karte: { beeren: 2, cards: 1 },
  forest_08_abwerfen_und_doppelt_ziehen: { cards: 2 },
  forest_09_zweig_harz_beere: { zweige: 1, harz: 1, beeren: 1 },
  forest_10_zwei_harz_ein_zweig: { harz: 2, zweige: 1 },
  forest_11_drei_karten_ein_kiesel: { kiesel: 1, cards: 3 },
};

/**
 * Extrahiert den normalisierten Merkmalsvektor für eine konkrete (materialisierte) Aktion.
 * @param {any} obs - PlayerObservation
 * @param {Record<string, any>} action - materialisierte legale Aktion
 * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
 * @returns {Float64Array}
 */
export function extractActionFeatures(obs, action, catalog) {
  const f = new Float64Array(FEATURE_NAMES.length);
  const self = obs.players[obs.viewerId];
  const isEarly = self.season === Season.WINTER || self.season === Season.SPRING;
  const isAutumn = self.season === Season.AUTUMN;
  const handRoom = Math.max(0, 8 - self.hand.length) / 8;

  let i = 0;
  f[i++] = 1.0; // bias

  // Aktionstyp-Indikatoren
  const isPlay = action.type === ActionType.PLAY_CARD;
  f[i++] = isPlay ? 1 : 0;
  f[i++] = isPlay && action.paymentMode === "occupied_token" ? 1 : 0;
  f[i++] = isPlay && action.source === "meadow" ? 1 : 0;
  f[i++] = action.type === ActionType.PLACE_WORKER_BASIC ? 1 : 0;
  f[i++] = action.type === ActionType.PLACE_WORKER_FOREST ? 1 : 0;
  f[i++] = action.type === ActionType.PLACE_WORKER_HAVEN ? 1 : 0;
  f[i++] = action.type === ActionType.PLACE_WORKER_JOURNEY ? 1 : 0;
  f[i++] = action.type === ActionType.PLACE_WORKER_CARD ? 1 : 0;
  f[i++] = action.type === ActionType.CLAIM_BASIC_EVENT ? 1 : 0;
  f[i++] = action.type === ActionType.CLAIM_SPECIAL_EVENT ? 1 : 0;
  f[i++] = action.type === ActionType.PREPARE_FOR_SEASON ? 1 : 0;
  f[i++] = action.type === ActionType.PASS ? 1 : 0;

  // Karten-Qualität (nur bei PLAY_CARD aktiv)
  let cardPts = 0;
  let prodEarly = 0;
  let prodAutumn = 0;
  let prospEarly = 0;
  let prospLate = 0;
  let isDest = 0;
  let isGov = 0;
  let isTrav = 0;
  let isUniq = 0;
  let unlocksCritter = 0;
  let isRuins = 0;
  let costTotal = 0;
  let cityFill = 0;

  if (isPlay) {
    const list = action.source === "hand" ? self.hand : obs.meadow;
    const inst = list.find((c) => c.instanceId === action.instanceId);
    const def = inst ? catalog.cardsById.get(inst.cardId) : null;
    if (def) {
      cardPts = (def.points ?? 0) / 6;
      if (def.card_type === "Produktionskarte") {
        if (isAutumn) prodAutumn = 1;
        else prodEarly = isEarly ? 1 : 0.65;
      } else if (def.card_type === "Wohlstandskarte") {
        if (isAutumn || self.season === Season.SUMMER) prospLate = 1;
        else prospEarly = 1;
      } else if (def.card_type === "Zielkarte") {
        isDest = 1;
      } else if (def.card_type === "Verwaltungskarte") {
        isGov = 1;
      } else if (def.card_type === "Bewegungskarte") {
        isTrav = 1;
      }
      isUniq = def.unique ? 1 : 0;
      unlocksCritter = def.category === "construction" && def.paired_with ? 1 : 0;
      isRuins = def.id === "construction_ruine" ? 1 : 0;
      if (action.paymentMode !== "occupied_token") {
        costTotal = ALL_RESOURCES.reduce((s, r) => s + (def.cost?.[r] ?? 0), 0) / 6;
      }
      cityFill = getUsedCitySpaces(self.city) / 15;
    }
  }

  f[i++] = cardPts;
  f[i++] = prodEarly;
  f[i++] = prodAutumn;
  f[i++] = prospEarly;
  f[i++] = prospLate;
  f[i++] = isDest;
  f[i++] = isGov;
  f[i++] = isTrav;
  f[i++] = isUniq;
  f[i++] = unlocksCritter;
  f[i++] = isRuins;
  f[i++] = costTotal;
  f[i++] = cityFill;

  // Ressourcen-/Karten-/Punkte-Ertrag bei Arbeiter-Orten
  let gZweige = 0;
  let gHarz = 0;
  let gKiesel = 0;
  let gBeeren = 0;
  let gAny = 0;
  let gCards = 0;
  let gPts = 0;

  if (action.type === ActionType.PLACE_WORKER_BASIC) {
    const loc = BASIC_LOCATIONS_BY_ID.get(action.locationId);
    if (loc) {
      gZweige = (loc.resources.zweige ?? 0) / 3;
      gHarz = (loc.resources.harz ?? 0) / 2;
      gKiesel = loc.resources.kiesel ?? 0;
      gBeeren = loc.resources.beeren ?? 0;
      gCards = (loc.drawCards ?? 0) / 3;
      gPts = (loc.pointTokens ?? 0) / 4;
    }
  } else if (action.type === ActionType.PLACE_WORKER_FOREST) {
    const prof = FOREST_PROFILE[action.forestCardId] ?? {};
    gZweige = (prof.zweige ?? 0) / 3;
    gHarz = (prof.harz ?? 0) / 2;
    gKiesel = prof.kiesel ?? 0;
    gBeeren = (prof.beeren ?? 0) / 3;
    gAny = (prof.any ?? 0) / 2;
    gCards = (prof.cards ?? 0) / 3;
  } else if (action.type === ActionType.PLACE_WORKER_HAVEN) {
    gAny = (action.chosenResources?.length ?? 0) / 2;
  } else if (action.type === ActionType.PLACE_WORKER_CARD) {
    if (action.cardId === "construction_kloster") gPts = 1.0;
    else if (action.cardId === "construction_kapelle") {
      gPts = 0.25;
      gCards = 0.67;
    } else if (action.cardId === "construction_lager") {
      gAny = 1.0;
    }
  }

  f[i++] = gZweige;
  f[i++] = gHarz;
  f[i++] = gKiesel;
  f[i++] = gBeeren;
  f[i++] = gAny;
  f[i++] = gCards * (0.25 + 0.75 * handRoom);
  f[i++] = gPts;
  f[i++] = isEarly ? (gZweige + gHarz + gKiesel + gBeeren + gAny) * 0.5 : 0;

  // Timing & Sonderaktionen
  let journeyPts = 0;
  if (action.type === ActionType.PLACE_WORKER_JOURNEY) {
    journeyPts = (Number(String(action.journeyId).split("_")[1]) || 0) / 5;
  }
  f[i++] = journeyPts;
  f[i++] = action.type === ActionType.PLACE_WORKER_HAVEN ? self.hand.length / 8 : 0;

  const isSeasonOrPass =
    action.type === ActionType.PREPARE_FOR_SEASON || action.type === ActionType.PASS;
  f[i++] = isSeasonOrPass && self.availableWorkers > 0 ? self.availableWorkers / 6 : 0;
  f[i++] = isSeasonOrPass && self.availableWorkers === 0 ? 1 : 0;

  let eventPts = 0;
  if (action.type === ActionType.CLAIM_BASIC_EVENT) {
    eventPts = 3 / 9;
  } else if (action.type === ActionType.CLAIM_SPECIAL_EVENT) {
    const ev = catalog.specialEventsById.get(action.eventId);
    eventPts = ((ev?.points ?? 0) > 0 ? ev.points : 5) / 9;
  }
  f[i++] = eventPts;

  return f;
}
