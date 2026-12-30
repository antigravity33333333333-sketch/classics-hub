// @ts-check
/**
 * Verwaltungskarten (8 blaue Karten):
 * - Ausspiel-Vorteile (nicht kombinierbar): Gastwirt, Kran, Richterin, Verlies
 * - Ausspiel-Trigger: Historiker, Ladeninhaber, Gericht
 * - Jahreszeiten-Trigger: Uhrenturm
 */

import { ALL_RESOURCES, ChoiceType, EventType, Resource } from "../types.js";
import { hasResources } from "./state.js";

/**
 * @typedef {import("./state.js").GameState} GameState
 * @typedef {import("./state.js").PlayerState} PlayerState
 * @typedef {import("./catalog.js").CardCatalog} CardCatalog
 * @typedef {import("./rng.js").SeededRng} SeededRng
 * @typedef {import("../types.js").GameEvent} GameEvent
 * @typedef {import("../types.js").ResourcePool} ResourcePool
 */

/**
 * Berechnet die tatsächlich zu zahlenden Kosten nach Anwendung eines Rabatts
 * (z. B. -3 beliebige Ressourcen bei Gastwirt, Kran, Verlies, Gasthaus oder -1 bei Waldort).
 * @param {Partial<ResourcePool>} baseCost
 * @param {Partial<ResourcePool>} discountAllocation - vom Spieler gewählte Reduktion je Ressource
 * @param {number} maxDiscount
 * @returns {ResourcePool}
 */
export function applyResourceDiscount(baseCost, discountAllocation, maxDiscount) {
  let used = 0;
  /** @type {ResourcePool} */
  const finalCost = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };

  for (const res of ALL_RESOURCES) {
    const base = baseCost[res] ?? 0;
    const red = discountAllocation[res] ?? 0;
    if (!Number.isInteger(red) || red < 0 || red > base) {
      throw new RangeError(`Ungültige Rabatt-Zuweisung für ${res}: ${red} (Kosten: ${base}).`);
    }
    used += red;
    finalCost[res] = base - red;
  }

  if (used > maxDiscount) {
    throw new RangeError(`Rabatt (${used}) überschreitet Maximum (${maxDiscount}).`);
  }
  return finalCost;
}

/**
 * Wendet den Effekt der Richterin an: ersetzt genau 1 geforderte Ressource durch 1 beliebige.
 * @param {Partial<ResourcePool>} baseCost
 * @param {string} replaceResource - welche Kosten-Ressource ersetzt wird
 * @param {string} withResource - welche Ressource stattdessen gezahlt wird
 * @returns {ResourcePool}
 */
export function applyJudgeSubstitution(baseCost, replaceResource, withResource) {
  if (!ALL_RESOURCES.includes(replaceResource) || !ALL_RESOURCES.includes(withResource)) {
    throw new RangeError("Ungültige Ressource für Richterin-Austausch.");
  }
  const baseAmt = baseCost[/** @type {keyof ResourcePool} */ (replaceResource)] ?? 0;
  if (baseAmt < 1) {
    throw new Error(`Karte erfordert kein ${replaceResource}, kann nicht ersetzt werden.`);
  }
  /** @type {ResourcePool} */
  const finalCost = {
    zweige: baseCost.zweige ?? 0,
    harz: baseCost.harz ?? 0,
    kiesel: baseCost.kiesel ?? 0,
    beeren: baseCost.beeren ?? 0,
  };
  finalCost[/** @type {keyof ResourcePool} */ (replaceResource)] -= 1;
  finalCost[/** @type {keyof ResourcePool} */ (withResource)] += 1;
  return finalCost;
}

/**
 * Prüft, ob ein Spieler eine Karte mit Hilfe eines Rabatts (`maxDiscount`) bezahlen kann.
 * @param {ResourcePool} pool
 * @param {Partial<ResourcePool>} baseCost
 * @param {number} maxDiscount
 * @returns {boolean}
 */
export function canAffordWithDiscount(pool, baseCost, maxDiscount) {
  let deficit = 0;
  for (const res of ALL_RESOURCES) {
    const needed = baseCost[res] ?? 0;
    const have = pool[res] ?? 0;
    if (have < needed) {
      deficit += needed - have;
    }
  }
  return deficit <= maxDiscount;
}

/**
 * Prüft, ob ein Spieler eine Karte mithilfe der Richterin (1 Ressource ersetzen) bezahlen kann.
 * @param {ResourcePool} pool
 * @param {Partial<ResourcePool>} baseCost
 * @returns {boolean}
 */
export function canAffordWithJudge(pool, baseCost) {
  if (hasResources(pool, baseCost)) return true;
  let deficit = 0;
  let surplus = 0;
  for (const res of ALL_RESOURCES) {
    const needed = baseCost[res] ?? 0;
    const have = pool[res] ?? 0;
    if (have < needed) deficit += needed - have;
    else surplus += have - needed;
  }
  return deficit === 1 && surplus >= 1;
}

/**
 * Verarbeitet einen Ausspiel-Vorteil (Gastwirt, Kran, Richterin, Verlies) vor Bezahlung einer Karte.
 * Gibt die angepassten Ressourcenkosten zurück.
 * @param {GameState} state
 * @param {PlayerState} player
 * @param {any} cardDef
 * @param {Record<string, any>} action
 * @param {Readonly<CardCatalog>} catalog
 * @returns {ResourcePool}
 */
export function resolvePlayAbilityCost(state, player, cardDef, action, catalog) {
  const ability = action.playAbility;
  const baseCost = cardDef.cost ?? {};

  if (!ability) {
    return {
      zweige: baseCost.zweige ?? 0,
      harz: baseCost.harz ?? 0,
      kiesel: baseCost.kiesel ?? 0,
      beeren: baseCost.beeren ?? 0,
    };
  }

  switch (ability.type) {
    case "innkeeper": {
      if (cardDef.category !== "critter") {
        throw new Error("Gastwirt darf nur beim Ausspielen eines Wesens genutzt werden.");
      }
      const idx = player.city.findIndex((c) => c.cardId === "critter_gastwirt");
      if (idx === -1) throw new Error("Kein Gastwirt in der Stadt vorhanden.");
      const [removed] = player.city.splice(idx, 1);
      state.discardPile.push({ instanceId: removed.instanceId, cardId: removed.cardId });
      return applyResourceDiscount(baseCost, ability.discountAllocation ?? {}, 3);
    }

    case "crane": {
      if (cardDef.category !== "construction") {
        throw new Error("Kran darf nur beim Ausspielen eines Bauwerks genutzt werden.");
      }
      const idx = player.city.findIndex((c) => c.cardId === "construction_kran");
      if (idx === -1) throw new Error("Kein Kran in der Stadt vorhanden.");
      const [removed] = player.city.splice(idx, 1);
      state.discardPile.push({ instanceId: removed.instanceId, cardId: removed.cardId });
      return applyResourceDiscount(baseCost, ability.discountAllocation ?? {}, 3);
    }

    case "judge": {
      if (!player.city.some((c) => c.cardId === "critter_richterin")) {
        throw new Error("Keine Richterin in der Stadt vorhanden.");
      }
      return applyJudgeSubstitution(baseCost, ability.replaceResource, ability.withResource);
    }

    case "dungeon": {
      const dungeon = player.city.find((c) => c.cardId === "construction_verlies");
      if (!dungeon) throw new Error("Kein Verlies in der Stadt vorhanden.");
      const hasRanger = player.city.some((c) => c.cardId === "critter_waldlaeufer");
      const maxCells = hasRanger ? 2 : 1;
      if (dungeon.tuckedCards.length >= maxCells) {
        throw new Error(`Verlies ist voll (max. ${maxCells} Wesen).`);
      }
      const prisonerIdx = player.city.findIndex((c) => c.instanceId === ability.prisonerInstanceId);
      if (prisonerIdx === -1) {
        throw new Error(`Wesen "${ability.prisonerInstanceId}" nicht in der Stadt gefunden.`);
      }
      const prisoner = player.city[prisonerIdx];
      const prisonerDef = catalog.cardsById.get(prisoner.cardId);
      if (prisonerDef?.category !== "critter") {
        throw new Error("Unter das Verlies darf nur ein Wesen gelegt werden.");
      }
      if (dungeon.tuckedCards.length === 1 && prisoner.cardId === "critter_waldlaeufer") {
        throw new Error("Der Waldläufer darf nicht als zweites Wesen unter das Verlies gelegt werden.");
      }
      player.city.splice(prisonerIdx, 1);
      // Falls auf dem eingesperrten Wesen (z. B. Waldkönigin) ein nicht-permanenter Arbeiter stand,
      // auf den Kerker retten, damit er beim nächsten Saisonwechsel sauber zurückkehrt.
      for (const w of prisoner.workers ?? []) {
        if (!w.permanent) {
          dungeon.workers.push({ playerId: w.playerId, permanent: false });
        }
      }
      dungeon.tuckedCards.push({ instanceId: prisoner.instanceId, cardId: prisoner.cardId });
      return applyResourceDiscount(baseCost, ability.discountAllocation ?? {}, 3);
    }

    default:
      throw new Error(`Unbekannter Ausspiel-Vorteil: "${ability.type}".`);
  }
}

/**
 * Löst die blauen Ausspiel-Trigger (Historiker, Ladeninhaber, Gericht) nach dem Ausspielen
 * einer Karte in der eigenen Stadt aus (nicht für sich selbst, nicht für Narr in fremder Stadt).
 * @param {GameState} state
 * @param {number} playerId
 * @param {string} playedInstanceId
 * @param {any} playedDef
 * @param {SeededRng} rng
 * @param {{ drawCardsForPlayer: Function, addResources: Function }} helpers
 * @param {GameEvent[]} events
 */
export function triggerPostPlayGovernance(
  state,
  playerId,
  playedInstanceId,
  playedDef,
  rng,
  helpers,
  events,
) {
  const player = state.players[playerId];
  for (const cityCard of player.city) {
    if (cityCard.instanceId === playedInstanceId) continue;

    if (cityCard.cardId === "critter_historiker") {
      const drawn = helpers.drawCardsForPlayer(state, playerId, 1, rng, events);
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId: "critter_historiker", drawnCount: drawn.length },
      });
    } else if (cityCard.cardId === "critter_ladeninhaber" && playedDef.category === "critter") {
      helpers.addResources(player, { [Resource.BEEREN]: 1 });
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId: "critter_ladeninhaber", gained: { beeren: 1 } },
      });
    } else if (
      cityCard.cardId === "construction_gericht" &&
      playedDef.category === "construction"
    ) {
      state.effectQueue.push({
        kind: "choice",
        choice: {
          type: ChoiceType.CHOOSE_RESOURCE_FROM_SET,
          playerId,
          sourceCardId: "construction_gericht",
          sourceInstanceId: cityCard.instanceId,
          allowedResources: [Resource.ZWEIGE, Resource.HARZ, Resource.KIESEL],
          amount: 1,
        },
      });
    }
  }
}
