// @ts-check
/**
 * Alle 16 Besonderen Ereignisse des Grundspiels:
 * - Voraussetzungsprüfung (`meetsSpecialEventRequirement`)
 * - Soforteffekte beim Erledigen (`executeSpecialEventClaim`)
 * - Dynamische Endwertung (`calculateSpecialEventPoints`)
 */

import { ALL_RESOURCES, ChoiceType, EventType, HAND_LIMIT, Resource } from "../types.js";
import { enqueueAllCityProductionEffects } from "./effects.js";
import { hasResources } from "./state.js";

/**
 * @typedef {import("./state.js").GameState} GameState
 * @typedef {import("./state.js").PlayerState} PlayerState
 * @typedef {import("./catalog.js").CardCatalog} CardCatalog
 * @typedef {import("./rng.js").SeededRng} SeededRng
 * @typedef {import("../types.js").GameEvent} GameEvent
 */

const ALL_CARD_TYPES = [
  "Produktionskarte",
  "Zielkarte",
  "Wohlstandskarte",
  "Bewegungskarte",
  "Verwaltungskarte",
];

/**
 * Prüft, ob ein Spieler alle Voraussetzungen eines Besonderen Ereignisses erfüllt.
 * @param {PlayerState} player
 * @param {any} evDef
 * @param {Readonly<CardCatalog>} catalog
 * @returns {boolean}
 */
export function meetsSpecialEventRequirement(player, evDef, catalog) {
  const req = evDef?.effect_definition?.requirement;
  if (!req) return false;

  if (req.type === "required_cards_in_city") {
    for (const neededId of req.cards) {
      if (!player.city.some((c) => c.cardId === neededId)) {
        return false;
      }
    }
  } else if (req.type === "city_all_card_types_min_count") {
    /** @type {Record<string, number>} */
    const counts = {};
    for (const c of player.city) {
      const def = catalog.cardsById.get(c.cardId);
      if (def?.card_type) {
        counts[def.card_type] = (counts[def.card_type] ?? 0) + 1;
      }
    }
    for (const t of ALL_CARD_TYPES) {
      if ((counts[t] ?? 0) < req.min_per_type) return false;
    }
  }

  // Zusatzkosten bei "Die Warzen-Heilung": 2 Beeren + 2 Karten in der Stadt
  if (evDef.id === "special_event_die_warzen_heilung") {
    if (!hasResources(player.resources, { [Resource.BEEREN]: 2 })) return false;
    if (player.city.length < 2) return false;
  }

  return true;
}

/**
 * Führt den Soforteffekt eines Besonderen Ereignisses aus (bzw. erzeugt ein `pendingChoice`).
 * @param {GameState} state
 * @param {number} playerId
 * @param {string} eventId
 * @param {Record<string, any>} action
 * @param {Readonly<CardCatalog>} catalog
 * @param {SeededRng} rng
 * @param {{
 *   drawCardsForPlayer: Function,
 *   addResources: Function,
 *   spendResources: Function,
 *   recallSingleWorker: Function,
 * }} helpers
 * @param {GameEvent[]} events
 */
export function executeSpecialEventClaim(
  state,
  playerId,
  eventId,
  action,
  catalog,
  rng,
  helpers,
  events,
) {
  const player = state.players[playerId];
  const evSlot = state.board.specialEvents[eventId];

  switch (eventId) {
    case "special_event_abschlusspruefung": {
      const crittersInHand = player.hand.filter(
        (c) => catalog.cardsById.get(c.cardId)?.category === "critter",
      );
      if (crittersInHand.length > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.SPECIAL_EVENT_TUCK_HAND,
            playerId,
            sourceCardId: eventId,
            eventId,
            allowedInstanceIds: crittersInHand.map((c) => c.instanceId),
            maxAmount: Math.min(3, crittersInHand.length),
          },
        });
      }
      break;
    }

    case "special_event_der_fund_antiker_schriftrollen": {
      // Ziehe 5 Karten (vorläufige Liste unabhängig vom Handlimit; Rest kommt auf die Hand bis Limit 8)
      const drawn = [];
      for (let i = 0; i < 5; i += 1) {
        if (state.drawPile.length === 0 && state.discardPile.length > 0) {
          const recycled = state.discardPile.splice(0, state.discardPile.length);
          rng.shuffleInPlace(recycled);
          state.drawPile = recycled;
          state.rngState = rng.getState();
          events.push({
            type: EventType.DECK_RESHUFFLED,
            payload: { newDrawPileCount: state.drawPile.length },
          });
        }
        const card = state.drawPile.pop();
        if (!card) break;
        drawn.push(card);
      }
      if (drawn.length > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.SPECIAL_EVENT_SCROLLS,
            playerId,
            sourceCardId: eventId,
            eventId,
            drawnCards: drawn,
          },
        });
      }
      break;
    }

    case "special_event_die_festnahme_der_eicheldiebe": {
      const crittersInCity = player.city.filter(
        (c) => catalog.cardsById.get(c.cardId)?.category === "critter",
      );
      if (crittersInCity.length > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.SPECIAL_EVENT_TUCK_CITY,
            playerId,
            sourceCardId: eventId,
            eventId,
            allowedInstanceIds: crittersInCity.map((c) => c.instanceId),
            maxAmount: Math.min(2, crittersInCity.length),
          },
        });
      }
      break;
    }

    case "special_event_die_warzen_heilung": {
      const discardIds = /** @type {string[]} */ (action.discardCityInstanceIds ?? []);
      if (discardIds.length !== 2) {
        throw new Error("Die Warzen-Heilung erfordert genau 2 abgeworfene Stadtkarten.");
      }
      helpers.spendResources(player, { [Resource.BEEREN]: 2 });
      const seen = new Set();
      for (const id of discardIds) {
        if (seen.has(id)) throw new Error("Doppelte Stadtkarte angegeben.");
        seen.add(id);
        const idx = player.city.findIndex((c) => c.instanceId === id);
        if (idx === -1) throw new Error(`Stadtkarte "${id}" nicht gefunden.`);
        const [removed] = player.city.splice(idx, 1);
        state.discardPile.push({ instanceId: removed.instanceId, cardId: removed.cardId });
        for (const tucked of removed.tuckedCards) {
          state.discardPile.push(tucked);
        }
      }
      break;
    }

    case "special_event_ein_abend_mit_feuerwerk": {
      const maxTwigs = Math.min(3, player.resources.zweige);
      if (maxTwigs > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.SPECIAL_EVENT_LOCK_RESOURCES,
            playerId,
            sourceCardId: eventId,
            eventId,
            allowedResources: [Resource.ZWEIGE],
            maxAmount: maxTwigs,
          },
        });
      }
      break;
    }

    case "special_event_eine_erfolgreiche_stadt": {
      if (action.recallWorkerFrom) {
        helpers.recallSingleWorker(state, playerId, action.recallWorkerFrom);
      } else {
        // Fallback: holt 1 gerade eingesetzten (nicht-permanenten) Arbeiter zurück — z. B. den von diesem Ereignis
        evSlot.workerPlayerId = null;
        player.availableWorkers += 1;
      }
      break;
    }

    case "special_event_eine_exzellente_marketing_strategie": {
      const totalRes =
        player.resources.zweige +
        player.resources.harz +
        player.resources.kiesel +
        player.resources.beeren;
      const maxGive = Math.min(3, totalRes);
      if (maxGive > 0) {
        const giveList = /** @type {Array<{ resource: string, targetPlayerId?: number }>} */ (
          action.giveResources ?? []
        );
        if (giveList.length > maxGive) {
          throw new Error(`Maximal ${maxGive} Ressourcen abgebbar.`);
        }
        const activeOpps = state.players
          .filter((p) => p.playerId !== playerId && !p.passed)
          .map((p) => p.playerId);

        for (const entry of giveList) {
          if (!ALL_RESOURCES.includes(entry.resource)) {
            throw new Error(`Ungültige Ressource: ${entry.resource}`);
          }
          helpers.spendResources(player, { [entry.resource]: 1 });
          if (activeOpps.length > 0) {
            const target = entry.targetPlayerId ?? activeOpps[0];
            if (!activeOpps.includes(target)) {
              throw new Error(`Ungültiger Zielspieler: ${target}`);
            }
            helpers.addResources(state.players[target], { [entry.resource]: 1 });
          }
          player.pointTokens += 2;
        }
      }
      break;
    }

    case "special_event_makellose_kapellendecke": {
      const chapel = player.city.find((c) => c.cardId === "construction_kapelle");
      const tokens = chapel?.pointTokens ?? 0;
      if (tokens > 0) {
        helpers.drawCardsForPlayer(state, playerId, tokens, rng, events);
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.CHOOSE_ANY_RESOURCE,
            playerId,
            sourceCardId: eventId,
            amount: tokens,
          },
        });
      }
      break;
    }

    case "special_event_neues_management": {
      const totalRes =
        player.resources.zweige +
        player.resources.harz +
        player.resources.kiesel +
        player.resources.beeren;
      const maxLock = Math.min(3, totalRes);
      if (maxLock > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.SPECIAL_EVENT_LOCK_RESOURCES,
            playerId,
            sourceCardId: eventId,
            eventId,
            allowedResources: [...ALL_RESOURCES],
            maxAmount: maxLock,
          },
        });
      }
      break;
    }

    case "special_event_ortsansaessiger_kuenstler": {
      const maxBerries = Math.min(3, player.resources.beeren);
      if (maxBerries > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.SPECIAL_EVENT_LOCK_RESOURCES,
            playerId,
            sourceCardId: eventId,
            eventId,
            allowedResources: [Resource.BEEREN],
            maxAmount: maxBerries,
          },
        });
      }
      break;
    }

    case "special_event_steuererleichterungen": {
      enqueueAllCityProductionEffects(state, playerId, catalog);
      break;
    }

    // Reine Endwertungs-Ereignisse ohne Soforteffekt:
    case "special_event_die_eichental_spiele":
    case "special_event_fliegender_arzt_service":
    case "special_event_gedenktag":
    case "special_event_pfad_der_pilger":
    case "special_event_sich_der_schurken_annehmen":
      break;

    default:
      throw new Error(`Unbekanntes Besonderes Ereignis: "${eventId}".`);
  }
}

/**
 * Berechnet die exakten Endwertungspunkte aller erledigten Besonderen Ereignisse eines Spielers.
 * @param {GameState} state
 * @param {PlayerState} player
 * @returns {number}
 */
export function calculateSpecialEventPoints(state, player) {
  let total = 0;

  for (const evId of player.specialEventsClaimed) {
    const slot = state.board.specialEvents[evId];
    switch (evId) {
      case "special_event_abschlusspruefung":
        total += (slot?.tuckedCards.length ?? 0) * 2;
        break;
      case "special_event_der_fund_antiker_schriftrollen":
        total += (slot?.tuckedCards.length ?? 0) * 1;
        break;
      case "special_event_die_eichental_spiele":
        total += 9;
        break;
      case "special_event_die_festnahme_der_eicheldiebe":
        total += (slot?.tuckedCards.length ?? 0) * 3;
        break;
      case "special_event_die_warzen_heilung":
        total += 6;
        break;
      case "special_event_ein_abend_mit_feuerwerk":
        total += (slot?.storedResources.zweige ?? 0) * 2;
        break;
      case "special_event_eine_erfolgreiche_stadt":
        total += 4;
        break;
      case "special_event_eine_exzellente_marketing_strategie":
        // Punkte wurden bereits sofort als Punkte-Marker vergeben
        break;
      case "special_event_fliegender_arzt_service": {
        let totalPairs = 0;
        for (const p of state.players) {
          const h = p.city.filter((c) => c.cardId === "critter_ehemann").length;
          const w = p.city.filter((c) => c.cardId === "critter_ehefrau").length;
          totalPairs += Math.min(h, w);
        }
        total += totalPairs * 3;
        break;
      }
      case "special_event_gedenktag": {
        const cem = player.city.find((c) => c.cardId === "construction_friedhof");
        const myWorkers = cem?.workers.filter((w) => w.playerId === player.playerId).length ?? 0;
        total += myWorkers * 3;
        break;
      }
      case "special_event_makellose_kapellendecke": {
        const chapel = player.city.find((c) => c.cardId === "construction_kapelle");
        total += (chapel?.pointTokens ?? 0) * 2;
        break;
      }
      case "special_event_neues_management": {
        const s = slot?.storedResources;
        if (s) {
          total += s.beeren * 1 + s.zweige * 1 + s.harz * 2 + s.kiesel * 2;
        }
        break;
      }
      case "special_event_ortsansaessiger_kuenstler":
        total += (slot?.storedResources.beeren ?? 0) * 2;
        break;
      case "special_event_pfad_der_pilger": {
        const mon = player.city.find((c) => c.cardId === "construction_kloster");
        const myWorkers = mon?.workers.filter((w) => w.playerId === player.playerId).length ?? 0;
        total += myWorkers * 3;
        break;
      }
      case "special_event_sich_der_schurken_annehmen": {
        const dungeon = player.city.find((c) => c.cardId === "construction_verlies");
        total += (dungeon?.tuckedCards.length ?? 0) * 3;
        break;
      }
      case "special_event_steuererleichterungen":
        total += 3;
        break;
      default:
        break;
    }
  }

  return total;
}
