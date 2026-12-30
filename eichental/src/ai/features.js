// @ts-check
/**
 * Kontext- & Synergie-Feature-Extraktor für die selbstlernende Eichental-KI (v2).
 *
 * Übersetzt ein Paar aus `(PlayerObservation, legalAction)` in einen normalisierten Zahlenvektor
 * mit 48 spielrelevanten Merkmalen (Aktionstyp, Kartenqualität, Ressourcen-Bedarf, Synergien,
 * Spektakel-/Bonuskarten-Fortschritt und Jahreszeiten-Timing).
 *
 * Verwendet ausschließlich Informationen aus `PlayerObservation` — niemals versteckten Zustand!
 */

import { BASIC_LOCATIONS_BY_ID } from "../engine/board.js";
import { getUsedCitySpaces } from "../engine/state.js";
import { ALL_RESOURCES, ActionType, Season } from "../types.js";

/**
 * Alle 48 benannten Merkmale in fester Reihenfolge.
 * Jedes Merkmal hat im linearen Modell exakt ein eigenes, direkt ablesbares Gewicht w_i.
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
  "card_governance_early",
  "card_governance_late",
  "card_traveler",
  "card_unique",
  "card_unlocks_free_critter",
  "card_is_ruins",
  "card_cost_total",
  "card_city_fill_ratio",
  // Kontext- & Synergie-Merkmale für Karten (v2!)
  "card_free_pair_visible",
  "card_synergy_city",
  "card_prosperity_est_pts",
  "card_advances_basic_event",
  "card_advances_special_event",
  "card_zero_space",
  "card_low_pts_late_city",
  // Ressourcen-, Karten- & Punkte-Ertrag bei Arbeiter-Orten
  "gain_zweige",
  "gain_harz",
  "gain_kiesel",
  "gain_beeren",
  "gain_any_res",
  "gain_cards_weighted",
  "gain_pts",
  "gain_res_early_bonus",
  // Ressourcen-Bedarf & Knappheit (v2/v3!)
  "gain_scarce_zero",
  "gain_needed_for_cards",
  "gain_surplus_waste",
  "gain_res_late_autumn",
  "city_full_gain_res_waste",
  // Timing & Sonderaktionen
  "journey_pts",
  "journey_endgame_bonus",
  "haven_hand_pressure",
  "season_workers_remaining",
  "season_workers_empty",
  "event_pts",
  "act_claim_event_any",
]);

/** Grobe Ressourcen-/Karten-Erträge der 11 Zusatzorte. */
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
 * Berechnet, welche Ressourcen für die aktuellen Hand- und Wiesenkarten fehlen.
 * @param {any} self
 * @param {any[]} meadow
 * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
 */
function computeResourceDemand(self, meadow, catalog) {
  const demand = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };
  const visible = [...self.hand, ...meadow];
  for (const inst of visible) {
    const def = catalog.cardsById.get(inst.cardId);
    if (!def?.cost) continue;
    let totalDeficit = 0;
    for (const r of ALL_RESOURCES) {
      const need = def.cost[r] ?? 0;
      const have = self.resources[r] ?? 0;
      if (need > have) totalDeficit += need - have;
    }
    // Besonders Karten, denen nur 1–3 Ressourcen fehlen, erzeugen starken konkreten Bedarf!
    if (totalDeficit > 0 && totalDeficit <= 3) {
      const weight = 1 / totalDeficit;
      for (const r of ALL_RESOURCES) {
        const need = def.cost[r] ?? 0;
        const have = self.resources[r] ?? 0;
        if (need > have) demand[r] += weight * (need - have);
      }
    }
  }
  return demand;
}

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

  // Karten-Qualität & Synergien (nur bei PLAY_CARD aktiv)
  let cardPts = 0;
  let prodEarly = 0;
  let prodAutumn = 0;
  let prospEarly = 0;
  let prospLate = 0;
  let isDest = 0;
  let govEarly = 0;
  let govLate = 0;
  let isTrav = 0;
  let isUniq = 0;
  let unlocksCritter = 0;
  let isRuins = 0;
  let costTotal = 0;
  let cityFill = 0;
  let freePairVisible = 0;
  let synergyCity = 0;
  let prospEstPts = 0;
  let advBasicEv = 0;
  let advSpecEv = 0;
  let zeroSpace = 0;
  let lowPtsLateCity = 0;
  const usedCitySpaces = getUsedCitySpaces(self.city);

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
        if (isEarly) govEarly = 1;
        else govLate = 1;
      } else if (def.card_type === "Bewegungskarte") {
        isTrav = 1;
      }
      isUniq = def.unique ? 1 : 0;
      unlocksCritter = def.category === "construction" && def.paired_with ? 1 : 0;
      isRuins = def.id === "construction_ruine" ? 1 : 0;
      if (action.paymentMode !== "occupied_token") {
        costTotal = ALL_RESOURCES.reduce((s, r) => s + (def.cost?.[r] ?? 0), 0) / 6;
      }
      cityFill = usedCitySpaces / 15;
      if (
        usedCitySpaces >= 10 &&
        (def.points ?? 0) <= 1 &&
        def.card_type !== "Wohlstandskarte" &&
        !zeroSpace &&
        def.id !== "critter_wanderin"
      ) {
        lowPtsLateCity = (usedCitySpaces - 9) / 6;
      }

      // Liegt das passende kostenlose Wesen für dieses Bauwerk schon auf Hand oder Wiese?
      if (def.category === "construction" && def.paired_with) {
        const visibleIds = new Set([...self.hand, ...obs.meadow].map((c) => c.cardId));
        if (def.paired_with === "any_critter" || visibleIds.has(def.paired_with)) {
          freePairVisible = 1;
        }
      }

      // Direkte Stadt-Synergien (Gehöft <-> Bauer/Bäuerin/Fährkröte/Krämerladen, Waldkapelle <-> Schäferin)
      const cityIds = new Set(self.city.map((c) => c.cardId));
      const farmCount = self.city.filter((c) => c.cardId === "construction_farm").length;
      if (def.id === "critter_ehefrau" && cityIds.has("critter_ehemann")) synergyCity += 1.0;
      if (def.id === "critter_ehemann" && cityIds.has("critter_ehefrau")) synergyCity += 0.8;
      if (def.id === "critter_bootskroete" && farmCount > 0) synergyCity += Math.min(1.0, farmCount * 0.5);
      if (def.id === "construction_gemischtwarenladen" && farmCount > 0) synergyCity += 0.6;
      if (def.id === "construction_farm" && (cityIds.has("critter_bootskroete") || cityIds.has("critter_ehemann"))) {
        synergyCity += 0.7;
      }
      if (def.id === "critter_hirtin" && cityIds.has("construction_kapelle")) synergyCity += 0.8;
      if (def.id === "critter_wanderin") zeroSpace = 1;
      if (
        (def.id === "critter_ehefrau" && cityIds.has("critter_ehemann")) ||
        (def.id === "critter_ehemann" && cityIds.has("critter_ehefrau"))
      ) {
        zeroSpace = 1;
      }

      // Geschätzte Bonuspunkte von Wohlstandskarten anhand der aktuellen Stadt
      if (def.card_type === "Wohlstandskarte") {
        let bonus = 0;
        if (def.id === "construction_immerbaum") {
          bonus = self.city.filter((c) => catalog.cardsById.get(c.cardId)?.card_type === "Wohlstandskarte").length + 1;
        } else if (def.id === "construction_palast") {
          bonus = self.city.filter((c) => {
            const d = catalog.cardsById.get(c.cardId);
            return d?.category === "construction" && d?.unique;
          }).length + 1;
        } else if (def.id === "construction_schloss") {
          bonus = self.city.filter((c) => {
            const d = catalog.cardsById.get(c.cardId);
            return d?.category === "construction" && !d?.unique;
          }).length;
        } else if (def.id === "construction_schule") {
          bonus = self.city.filter((c) => {
            const d = catalog.cardsById.get(c.cardId);
            return d?.category === "critter" && !d?.unique;
          }).length;
        } else if (def.id === "construction_theater") {
          bonus = self.city.filter((c) => {
            const d = catalog.cardsById.get(c.cardId);
            return d?.category === "critter" && d?.unique;
          }).length;
        } else if (def.id === "critter_ehefrau" && cityIds.has("critter_ehemann")) {
          bonus = 3;
        } else if (def.id === "critter_architekt") {
          bonus = Math.min(6, (self.resources.harz ?? 0) + (self.resources.kiesel ?? 0));
        } else if (def.id === "critter_koenig") {
          bonus = 2;
        }
        prospEstPts = Math.min(1.5, bonus / 4);
      }

      // Hilft diese Karte bei einem noch offenen Spektakel?
      for (const [evId, slot] of Object.entries(obs.board.basicEvents)) {
        if (slot.claimedBy !== null) continue;
        const evDef = catalog.basicEventsById.get(evId);
        const reqType = evDef?.effect_definition?.requirement?.card_type;
        if (reqType && reqType === def.card_type) {
          const have = self.city.filter((c) => catalog.cardsById.get(c.cardId)?.card_type === reqType).length;
          const minCnt = evDef?.effect_definition?.requirement?.min_count ?? 3;
          if (have < minCnt) advBasicEv = Math.max(advBasicEv, (have + 1) / minCnt);
        }
      }

      // Wird diese Karte für eine noch offene Bonuskarte benötigt?
      for (const [evId, slot] of Object.entries(obs.board.specialEvents)) {
        if (slot.claimedBy !== null) continue;
        const evDef = catalog.specialEventsById.get(evId);
        const reqCards = evDef?.effect_definition?.requirement?.cards ?? [];
        if (reqCards.includes(def.id)) {
          const other = reqCards.find((id) => id !== def.id);
          advSpecEv = other && cityIds.has(other) ? 1.0 : 0.45;
        }
      }
    }
  }

  f[i++] = cardPts;
  f[i++] = prodEarly;
  f[i++] = prodAutumn;
  f[i++] = prospEarly;
  f[i++] = prospLate;
  f[i++] = isDest;
  f[i++] = govEarly;
  f[i++] = govLate;
  f[i++] = isTrav;
  f[i++] = isUniq;
  f[i++] = unlocksCritter;
  f[i++] = isRuins;
  f[i++] = costTotal;
  f[i++] = cityFill;
  f[i++] = freePairVisible;
  f[i++] = synergyCity;
  f[i++] = prospEstPts;
  f[i++] = advBasicEv;
  f[i++] = advSpecEv;
  f[i++] = zeroSpace;
  f[i++] = lowPtsLateCity;

  // Ressourcen-, Karten- & Punkte-Ertrag bei Arbeiter-Orten
  const gained = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };
  let gAny = 0;
  let gCards = 0;
  let gPts = 0;

  if (action.type === ActionType.PLACE_WORKER_BASIC) {
    const loc = BASIC_LOCATIONS_BY_ID.get(action.locationId);
    if (loc) {
      gained.zweige = loc.resources.zweige ?? 0;
      gained.harz = loc.resources.harz ?? 0;
      gained.kiesel = loc.resources.kiesel ?? 0;
      gained.beeren = loc.resources.beeren ?? 0;
      gCards = (loc.drawCards ?? 0) / 3;
      gPts = (loc.pointTokens ?? 0) / 4;
    }
  } else if (action.type === ActionType.PLACE_WORKER_FOREST) {
    const prof = FOREST_PROFILE[action.forestCardId] ?? {};
    gained.zweige = prof.zweige ?? 0;
    gained.harz = prof.harz ?? 0;
    gained.kiesel = prof.kiesel ?? 0;
    gained.beeren = prof.beeren ?? 0;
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

  const gZweige = gained.zweige / 3;
  const gHarz = gained.harz / 2;
  const gKiesel = gained.kiesel;
  const gBeeren = gained.beeren / 3;

  // Kontext-Features für Ressourcen-Knappheit & konkreten Kartenbedarf (v2!)
  let scarceZero = 0;
  let neededForCards = 0;
  let surplusWaste = 0;
  const anyResourceGained = gained.zweige + gained.harz + gained.kiesel + gained.beeren + gAny > 0;
  if (anyResourceGained) {
    const demand = computeResourceDemand(self, obs.meadow, catalog);
    for (const r of ALL_RESOURCES) {
      const amt = gained[r];
      if (amt <= 0) continue;
      if ((self.resources[r] ?? 0) === 0) scarceZero += 0.5;
      if (demand[r] > 0) neededForCards += Math.min(1.0, (amt * demand[r]) / 2);
      if ((self.resources[r] ?? 0) >= 3) surplusWaste += amt / 3;
    }
    if (gAny > 0) {
      const maxDem = Math.max(demand.zweige, demand.harz, demand.kiesel, demand.beeren);
      if (maxDem > 0) neededForCards += Math.min(1.0, gAny * maxDem * 0.5);
      if (ALL_RESOURCES.some((r) => (self.resources[r] ?? 0) === 0)) scarceZero += 0.5;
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
  f[i++] = Math.min(1.5, scarceZero);
  f[i++] = Math.min(1.5, neededForCards);
  f[i++] = Math.min(1.5, surplusWaste);
  // Spät-Herbst-Ressourcen (wenn nur noch 1–2 Arbeiter im Herbst übrig sind -> oft nicht mehr ausgabefähig!)
  const lateAutumnRes =
    isAutumn && anyResourceGained && self.availableWorkers <= 2
      ? (gZweige + gHarz + gKiesel + gBeeren + gAny) * (self.availableWorkers === 1 ? 1.0 : 0.5)
      : 0;
  f[i++] = Math.min(1.5, lateAutumnRes);
  // Stadt (fast) voll -> neue Ressourcen können kaum noch verbaut werden!
  const cityFullResWaste =
    anyResourceGained && usedCitySpaces >= 14
      ? (gZweige + gHarz + gKiesel + gBeeren + gAny) * (usedCitySpaces >= 15 ? 1.0 : 0.5)
      : 0;
  f[i++] = Math.min(1.5, cityFullResWaste);

  // Timing & Sonderaktionen
  let journeyPts = 0;
  if (action.type === ActionType.PLACE_WORKER_JOURNEY) {
    journeyPts = (Number(String(action.journeyId).split("_")[1]) || 0) / 5;
  }
  f[i++] = journeyPts;
  // Besuchsort besonders mit den letzten 1–2 Arbeitern im Herbst (garantierte Siegpunkte statt toter Ressourcen!)
  f[i++] = journeyPts > 0 && self.availableWorkers <= 2 ? journeyPts : 0;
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
  f[i++] =
    action.type === ActionType.CLAIM_BASIC_EVENT || action.type === ActionType.CLAIM_SPECIAL_EVENT
      ? 1
      : 0;

  return f;
}
