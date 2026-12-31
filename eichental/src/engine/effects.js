// @ts-check
/**
 * Effekt-System (Schritt 2.2a):
 * - Alle 8 Wohlstandskarten (`calculateProsperityPoints`)
 * - Alle 16 Produktionskarten (`enqueueProductionEffects` + `drainEffectQueue` + `resolvePendingChoice`)
 *
 * Arbeitet rein funktional über `state.effectQueue` und `state.pendingChoice`,
 * sodass mehrstufige Entscheidungen (Doktor, Holzschnitzer, Hausierer, Mönch, Lehrer,
 * Ehemann, Lager, Fegehörnchen, Minenmaulwurf) pausierbar für Bots, UI und Multiplayer bleiben.
 */

import {
  ALL_RESOURCES,
  ChoiceType,
  EventType,
  HAND_LIMIT,
  Resource,
} from "../types.js";
import { applyResourceDiscount } from "./governance.js";
import { canAddCardToCity, createEmptyResources } from "./state.js";

/**
 * @typedef {import("./state.js").GameState} GameState
 * @typedef {import("./state.js").PlayerState} PlayerState
 * @typedef {import("./catalog.js").CardCatalog} CardCatalog
 * @typedef {import("./rng.js").SeededRng} SeededRng
 * @typedef {import("../types.js").GameEvent} GameEvent
 * @typedef {import("../types.js").CardInstance} CardInstance
 */

/**
 * @typedef {Object} EffectHelpers
 * @property {(state: GameState, playerId: number, amount: number, rng: SeededRng, events: GameEvent[]) => CardInstance[]} drawCardsForPlayer
 * @property {(player: PlayerState, delta: Partial<import("../types.js").ResourcePool>) => void} addResources
 * @property {(player: PlayerState, cost: Partial<import("../types.js").ResourcePool>) => void} spendResources
 */

/**
 * Berechnet alle Bonuspunkte der 8 Wohlstandskarten in der Stadt eines Spielers.
 * @param {PlayerState} player
 * @param {Readonly<CardCatalog>} catalog
 * @returns {number}
 */
export function calculateProsperityPoints(player, catalog) {
  let bonus = 0;

  let husbands = 0;
  let wives = 0;
  let prosperityCards = 0;
  let uniqueConstructions = 0;
  let commonConstructions = 0;
  let uniqueCritters = 0;
  let commonCritters = 0;

  for (const c of player.city) {
    const def = catalog.cardsById.get(c.cardId);
    if (!def) continue;
    if (c.cardId === "critter_ehemann") husbands += 1;
    if (c.cardId === "critter_ehefrau") wives += 1;
    if (def.card_type === "Wohlstandskarte") prosperityCards += 1;
    if (def.category === "construction") {
      if (def.unique) uniqueConstructions += 1;
      else commonConstructions += 1;
    } else if (def.category === "critter") {
      if (def.unique) uniqueCritters += 1;
      else commonCritters += 1;
    }
  }

  // Ehefrau: 3 Bonuspunkte pro Ehefrau, die sich einen Platz mit einem Ehemann teilt
  bonus += Math.min(husbands, wives) * 3;

  for (const c of player.city) {
    switch (c.cardId) {
      case "critter_architekt":
        bonus += Math.min(6, player.resources.harz + player.resources.kiesel);
        break;
      case "critter_koenig":
        bonus += player.basicEventsClaimed.length * 1 + player.specialEventsClaimed.length * 2;
        break;
      case "construction_immerbaum":
        bonus += prosperityCards;
        break;
      case "construction_palast":
        bonus += uniqueConstructions;
        break;
      case "construction_schloss":
        bonus += commonConstructions;
        break;
      case "construction_schule":
        bonus += commonCritters;
        break;
      case "construction_theater":
        bonus += uniqueCritters;
        break;
      default:
        break;
    }
  }

  return bonus;
}

/**
 * Zählt Farmen in einer bestimmten Stadt.
 * @param {PlayerState} cityOwner
 * @returns {number}
 */
function countFarms(cityOwner) {
  let count = 0;
  for (const c of cityOwner.city) {
    if (c.cardId === "construction_farm") count += 1;
  }
  return count;
}

/**
 * Prüft, ob ein Ehemann in der jeweiligen Stadt einen Platz mit einer Ehefrau teilt.
 * @param {PlayerState} cityOwner
 * @param {string} husbandInstanceId
 * @returns {boolean}
 */
function isHusbandPairedWithWife(cityOwner, husbandInstanceId) {
  const husbands = cityOwner.city.filter((c) => c.cardId === "critter_ehemann");
  const wives = cityOwner.city.filter((c) => c.cardId === "critter_ehefrau");
  const idx = husbands.findIndex((h) => h.instanceId === husbandInstanceId);
  return idx !== -1 && idx < wives.length;
}

/**
 * Findet alle anderen nicht-gepassten Spieler.
 * @param {GameState} state
 * @param {number} playerId
 * @returns {number[]}
 */
function getActiveOpponents(state, playerId) {
  return state.players
    .filter((p) => p.playerId !== playerId && !p.passed)
    .map((p) => p.playerId);
}

/**
 * Stellt eine einzelne Produktionskarte in die Effekt-Warteschlange ein.
 * @param {GameState} state
 * @param {{
 *   playerId: number,
 *   cardId: string,
 *   instanceId: string,
 *   contextPlayerId?: number,
 *   allowOwnLagerCopy?: boolean,
 * }} task
 */
export function enqueueProductionEffect(state, task) {
  state.effectQueue.push({
    kind: "production",
    playerId: task.playerId,
    cardId: task.cardId,
    instanceId: task.instanceId,
    contextPlayerId: task.contextPlayerId ?? task.playerId,
    allowOwnLagerCopy: Boolean(task.allowOwnLagerCopy),
  });
}

/**
 * Stellt alle Produktionskarten eines Spielers für Frühling/Herbst in die Warteschlange.
 * @param {GameState} state
 * @param {number} playerId
 * @param {Readonly<CardCatalog>} catalog
 */
export function enqueueAllCityProductionEffects(state, playerId, catalog) {
  const player = state.players[playerId];
  for (const cityCard of player.city) {
    const def = catalog.cardsById.get(cityCard.cardId);
    if (def?.card_type === "Produktionskarte") {
      enqueueProductionEffect(state, {
        playerId,
        cardId: cityCard.cardId,
        instanceId: cityCard.instanceId,
      });
    }
  }
}

/**
 * Verarbeitet die `state.effectQueue`, bis sie leer ist oder eine Spielerentscheidung
 * (`state.pendingChoice`) erforderlich wird.
 * @param {GameState} state
 * @param {Readonly<CardCatalog>} catalog
 * @param {SeededRng} rng
 * @param {EffectHelpers} helpers
 * @param {GameEvent[]} events
 */
export function drainEffectQueue(state, catalog, rng, helpers, events) {
  while (state.pendingChoice === null && state.effectQueue.length > 0) {
    const task = state.effectQueue.shift();
    if (!task) break;
    if (task.kind === "production") {
      executeProductionTask(state, task, catalog, rng, helpers, events);
    } else if (task.kind === "choice") {
      state.pendingChoice = task.choice;
      events.push({
        type: EventType.CHOICE_REQUESTED,
        payload: {
          playerId: task.choice.playerId,
          choiceType: task.choice.type,
          sourceCardId: task.choice.sourceCardId,
        },
      });
    }
  }
}

/**
 * Führt eine einzelne Produktions-Aufgabe aus (oder erzeugt ein `pendingChoice`).
 * @param {GameState} state
 * @param {Record<string, any>} task
 * @param {Readonly<CardCatalog>} catalog
 * @param {SeededRng} rng
 * @param {EffectHelpers} helpers
 * @param {GameEvent[]} events
 */
function executeProductionTask(state, task, catalog, rng, helpers, events) {
  const playerId = task.playerId;
  const player = state.players[playerId];
  const contextPlayer = state.players[task.contextPlayerId ?? playerId];
  const cardId = task.cardId;
  const instanceId = task.instanceId;

  /** @param {Record<string, any>} choice */
  const requestChoice = (choice) => {
    state.pendingChoice = choice;
    events.push({
      type: EventType.CHOICE_REQUESTED,
      payload: { playerId, choiceType: choice.type, sourceCardId: cardId },
    });
  };

  switch (cardId) {
    case "construction_farm":
      helpers.addResources(player, { [Resource.BEEREN]: 1 });
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId, gained: { beeren: 1 } },
      });
      break;

    case "construction_harzraffinerie":
      helpers.addResources(player, { [Resource.HARZ]: 1 });
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId, gained: { harz: 1 } },
      });
      break;

    case "construction_mine":
      helpers.addResources(player, { [Resource.KIESEL]: 1 });
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId, gained: { kiesel: 1 } },
      });
      break;

    case "construction_boot_aus_zweigen":
      helpers.addResources(player, { [Resource.ZWEIGE]: 2 });
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId, gained: { zweige: 2 } },
      });
      break;

    case "construction_festplatz": {
      const drawn = helpers.drawCardsForPlayer(state, playerId, 2, rng, events);
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId, drawnCount: drawn.length },
      });
      break;
    }

    case "construction_gemischtwarenladen": {
      const berries = countFarms(contextPlayer) >= 1 ? 2 : 1;
      helpers.addResources(player, { [Resource.BEEREN]: berries });
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId, gained: { beeren: berries } },
      });
      break;
    }

    case "critter_bootskroete": {
      const twigs = countFarms(contextPlayer) * 2;
      if (twigs > 0) {
        helpers.addResources(player, { [Resource.ZWEIGE]: twigs });
      }
      events.push({
        type: EventType.EFFECT_TRIGGERED,
        payload: { playerId, cardId, gained: { zweige: twigs } },
      });
      break;
    }

    case "critter_ehemann": {
      const paired = isHusbandPairedWithWife(contextPlayer, instanceId);
      const hasFarm = countFarms(contextPlayer) >= 1;
      if (paired && hasFarm) {
        requestChoice({
          type: ChoiceType.CHOOSE_ANY_RESOURCE,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          amount: 1,
        });
      }
      break;
    }

    case "critter_doktor": {
      const maxPay = Math.min(3, player.resources.beeren);
      if (maxPay > 0) {
        requestChoice({
          type: ChoiceType.PAY_RESOURCE_FOR_POINTS,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          resource: Resource.BEEREN,
          maxAmount: maxPay,
          pointsPerUnit: 1,
        });
      }
      break;
    }

    case "critter_holzschnitzer": {
      const maxPay = Math.min(3, player.resources.zweige);
      if (maxPay > 0) {
        requestChoice({
          type: ChoiceType.PAY_RESOURCE_FOR_POINTS,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          resource: Resource.ZWEIGE,
          maxAmount: maxPay,
          pointsPerUnit: 1,
        });
      }
      break;
    }

    case "critter_hausierer": {
      const totalRes =
        player.resources.zweige +
        player.resources.harz +
        player.resources.kiesel +
        player.resources.beeren;
      const maxTrade = Math.min(2, totalRes);
      if (maxTrade > 0) {
        requestChoice({
          type: ChoiceType.EXCHANGE_RESOURCES,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          maxAmount: maxTrade,
        });
      }
      break;
    }

    case "critter_moench": {
      const maxGive = Math.min(2, player.resources.beeren);
      if (maxGive > 0) {
        requestChoice({
          type: ChoiceType.GIVE_RESOURCE_FOR_POINTS,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          resource: Resource.BEEREN,
          maxAmount: maxGive,
          pointsPerUnit: 2,
          eligibleOpponents: getActiveOpponents(state, playerId),
        });
      }
      break;
    }

    case "critter_lehrer": {
      // Ziehe 2 Karten (Handkartenlimit beachten). Bei nur 1 gezogener Karte direkt behalten.
      const drawn = helpers.drawCardsForPlayer(state, playerId, 2, rng, events);
      if (drawn.length <= 1) {
        events.push({
          type: EventType.EFFECT_TRIGGERED,
          payload: { playerId, cardId, drawnCount: drawn.length, keptAll: true },
        });
      } else {
        const opponentsWithRoom = getActiveOpponents(state, playerId).filter(
          (oppId) => state.players[oppId].hand.length < HAND_LIMIT,
        );
        requestChoice({
          type: ChoiceType.TEACHER_KEEP_AND_GIVE,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          drawnInstanceIds: drawn.map((c) => c.instanceId),
          eligibleOpponents: opponentsWithRoom,
        });
      }
      break;
    }

    case "construction_lager": {
      requestChoice({
        type: ChoiceType.STOREHOUSE_PRODUCTION,
        playerId,
        sourceCardId: cardId,
        sourceInstanceId: instanceId,
        options: [
          { zweige: 3 },
          { harz: 2 },
          { kiesel: 1 },
          { beeren: 2 },
        ],
      });
      break;
    }

    case "critter_fegehoernchen": {
      const targets = player.city
        .filter((c) => {
          if (c.instanceId === instanceId || c.cardId === "critter_fegehoernchen") return false;
          const def = catalog.cardsById.get(c.cardId);
          return def?.card_type === "Produktionskarte";
        })
        .map((c) => ({
          ownerPlayerId: playerId,
          instanceId: c.instanceId,
          cardId: c.cardId,
        }));

      if (targets.length > 0) {
        requestChoice({
          type: ChoiceType.CHOOSE_PRODUCTION_CARD,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          targets,
        });
      }
      break;
    }

    case "critter_minenmaulwurf": {
      /** @type {Array<{ ownerPlayerId: number, instanceId: string, cardId: string }>} */
      const targets = [];
      for (const opp of state.players) {
        if (opp.playerId === playerId) continue;
        for (const c of opp.city) {
          if (c.cardId === "construction_lager") continue;
          const def = catalog.cardsById.get(c.cardId);
          if (def?.card_type === "Produktionskarte") {
            targets.push({
              ownerPlayerId: opp.playerId,
              instanceId: c.instanceId,
              cardId: c.cardId,
            });
          }
        }
      }

      if (targets.length > 0) {
        requestChoice({
          type: ChoiceType.CHOOSE_PRODUCTION_CARD,
          playerId,
          sourceCardId: cardId,
          sourceInstanceId: instanceId,
          targets,
        });
      }
      break;
    }

    default:
      break;
  }
}

/**
 * Löst das aktuelle `state.pendingChoice` mit der Spielerwahl aus `action` auf.
 * @param {GameState} state
 * @param {Record<string, any>} action
 * @param {Readonly<CardCatalog>} catalog
 * @param {SeededRng} rng
 * @param {EffectHelpers} helpers
 * @param {GameEvent[]} events
 */
export function resolvePendingChoice(state, action, catalog, rng, helpers, events) {
  const choice = state.pendingChoice;
  if (!choice) {
    throw new Error("Es liegt keine offene Entscheidung (pendingChoice) vor.");
  }
  if (action.playerId !== choice.playerId) {
    throw new Error(
      `Spieler ${action.playerId} ist nicht für die offene Entscheidung zuständig (erwartet: ${choice.playerId}).`,
    );
  }

  const player = state.players[choice.playerId];
  state.pendingChoice = null;

  switch (choice.type) {
    case ChoiceType.CHOOSE_ANY_RESOURCE: {
      const resources = /** @type {string[]} */ (action.resources ?? []);
      if (resources.length !== choice.amount || resources.some((r) => !ALL_RESOURCES.includes(r))) {
        throw new Error(`Es müssen exakt ${choice.amount} gültige Ressourcen gewählt werden.`);
      }
      for (const r of resources) {
        helpers.addResources(player, { [r]: 1 });
      }
      break;
    }

    case ChoiceType.CHOOSE_RESOURCE_FROM_SET: {
      const resources = /** @type {string[]} */ (action.resources ?? []);
      if (
        resources.length !== choice.amount ||
        resources.some((r) => !choice.allowedResources.includes(r))
      ) {
        throw new Error(
          `Es müssen exakt ${choice.amount} Ressourcen aus [${choice.allowedResources.join(", ")}] gewählt werden.`,
        );
      }
      for (const r of resources) {
        helpers.addResources(player, { [r]: 1 });
      }
      break;
    }

    case ChoiceType.DISCARD_HAND_FOR_POINTS: {
      const discardIds = /** @type {string[]} */ (action.discardInstanceIds ?? []);
      if (discardIds.length > choice.maxAmount) {
        throw new Error(`Maximal ${choice.maxAmount} Karten abwerfbar.`);
      }
      helpers.discardHandCards(state, player, discardIds);
      player.pointTokens += discardIds.length * choice.pointsPerCard;
      break;
    }

    case ChoiceType.PLAY_ONE_OF_REVEALED: {
      const playId = action.playInstanceId ?? null;
      const revealed = /** @type {CardInstance[]} */ (choice.revealedCards);
      if (playId !== null) {
        const picked = revealed.find((c) => c.instanceId === playId);
        if (!picked) {
          throw new Error(`Karte "${playId}" gehört nicht zu den aufgedeckten Karten.`);
        }
        const def = catalog.cardsById.get(picked.cardId);
        if (
          choice.maxPrintedPoints !== null &&
          choice.maxPrintedPoints !== undefined &&
          (def?.points ?? 99) > choice.maxPrintedPoints
        ) {
          throw new Error(`Karte "${def?.name}" hat mehr als ${choice.maxPrintedPoints} Punkte.`);
        }
        if (!canAddCardToCity(player.city, def)) {
          throw new Error(`Karte "${def?.name}" passt nicht in die Stadt.`);
        }
        helpers.addCardInstanceToCityAndTrigger(state, choice.playerId, picked, catalog, rng, events);
      }
      for (const c of revealed) {
        if (c.instanceId !== playId) {
          state.discardPile.push(c);
        }
      }
      break;
    }

    case ChoiceType.UNDERTAKER_MEADOW: {
      const discardIds = /** @type {string[]} */ (action.discardMeadowInstanceIds ?? []);
      if (discardIds.length !== 3) {
        throw new Error("Totengräberin erfordert exakt 3 abgeworfene Wiesenkarten.");
      }
      const seen = new Set();
      for (const id of discardIds) {
        if (seen.has(id)) throw new Error("Doppelte Wiesenkarte angegeben.");
        seen.add(id);
        const idx = state.meadow.findIndex((c) => c && c.instanceId === id);
        if (idx === -1) throw new Error(`Wiesenkarte "${id}" nicht auf der Wiese.`);
        const removed = state.meadow[idx];
        /** @type {any[]} */ (state.meadow)[idx] = null;
        state.discardPile.push(removed);
      }
      helpers.refillMeadow(state, rng, events);
      if (action.takeMeadowInstanceId !== undefined) {
        const takeId = action.takeMeadowInstanceId;
        if (takeId && player.hand.length < HAND_LIMIT) {
          const tIdx = state.meadow.findIndex((c) => c && c.instanceId === takeId);
          if (tIdx === -1) throw new Error(`Wiesenkarte "${takeId}" nicht auf der Wiese.`);
          const taken = state.meadow[tIdx];
          /** @type {any[]} */ (state.meadow)[tIdx] = null;
          player.hand.push(taken);
          helpers.refillMeadow(state, rng, events);
        }
      } else if (player.hand.length < HAND_LIMIT && state.meadow.length > 0) {
        state.effectQueue.unshift({
          kind: "choice",
          choice: {
            type: ChoiceType.UNDERTAKER_TAKE_MEADOW,
            playerId: choice.playerId,
            sourceCardId: choice.sourceCardId,
          },
        });
      }
      break;
    }

    case ChoiceType.UNDERTAKER_TAKE_MEADOW: {
      const takeId = action.takeMeadowInstanceId ?? null;
      if (takeId && player.hand.length < HAND_LIMIT) {
        const tIdx = state.meadow.findIndex((c) => c && c.instanceId === takeId);
        if (tIdx === -1) throw new Error(`Wiesenkarte "${takeId}" nicht auf der Wiese.`);
        const taken = state.meadow[tIdx];
        /** @type {any[]} */ (state.meadow)[tIdx] = null;
        player.hand.push(taken);
        helpers.refillMeadow(state, rng, events);
      }
      break;
    }

    case ChoiceType.RANGER_MOVE_WORKER: {
      if (!action.skip && action.from) {
        helpers.recallSingleWorker(state, choice.playerId, action.from);
        state.rangerBonusTurn = choice.playerId;
        state.rangerExcludedFrom = structuredClone(action.from);
      }
      break;
    }

    case ChoiceType.POST_OFFICE_EXCHANGE: {
      const giveIds = /** @type {string[]} */ (action.giveInstanceIds ?? []);
      const activeOpps = getActiveOpponents(state, choice.playerId);
      const expectedGive = Math.min(2, player.hand.length);
      if (giveIds.length !== expectedGive) {
        throw new Error(`Post erfordert das Abgeben von ${expectedGive} Handkarten.`);
      }
      for (const id of giveIds) {
        const idx = player.hand.findIndex((c) => c.instanceId === id);
        if (idx === -1) throw new Error(`Handkarte "${id}" nicht gefunden.`);
        const [card] = player.hand.splice(idx, 1);
        if (activeOpps.length > 0) {
          const target = action.targetPlayerId ?? activeOpps[0];
          if (!activeOpps.includes(target)) throw new Error(`Ungültiger Zielspieler: ${target}.`);
          if (state.players[target].hand.length < HAND_LIMIT) {
            state.players[target].hand.push(card);
          } else {
            state.discardPile.push(card);
          }
        } else {
          state.discardPile.push(card);
        }
      }
      const discardIds = /** @type {string[]} */ (action.discardInstanceIds ?? []);
      helpers.discardHandCards(state, player, discardIds);
      helpers.drawCardsForPlayer(state, choice.playerId, HAND_LIMIT - player.hand.length, rng, events);
      break;
    }

    case ChoiceType.UNIVERSITY_DISCARD: {
      const targetId = action.targetCityInstanceId;
      if (targetId === choice.sourceInstanceId) {
        throw new Error("Die Universität darf sich selbst nicht abwerfen.");
      }
      const idx = player.city.findIndex((c) => c.instanceId === targetId);
      if (idx === -1) throw new Error(`Stadtkarte "${targetId}" nicht gefunden.`);
      const [removed] = player.city.splice(idx, 1);
      const def = catalog.cardsById.get(removed.cardId);
      state.discardPile.push({ instanceId: removed.instanceId, cardId: removed.cardId });
      for (const tucked of removed.tuckedCards) {
        state.discardPile.push(tucked);
      }
      // Normale Arbeiter von der abgeworfenen Karte wechseln auf die Universität (nicht-permanent)
      const uni = player.city.find((c) => c.instanceId === choice.sourceInstanceId);
      for (const w of removed.workers) {
        if (!w.permanent && uni) {
          uni.workers.push({ playerId: w.playerId, permanent: false });
        }
      }
      if (def?.cost) {
        helpers.addResources(player, def.cost);
      }
      const bonusRes = action.bonusResource;
      if (!ALL_RESOURCES.includes(bonusRes)) {
        throw new Error(`Universität benötigt eine gültige bonusResource (erhalten: ${bonusRes}).`);
      }
      helpers.addResources(player, { [bonusRes]: 1 });
      player.pointTokens += 1;
      break;
    }

    case ChoiceType.QUEEN_FREE_PLAY: {
      if (action.instanceId === null) break;
      const source = action.source;
      const list = source === "hand" ? player.hand : source === "meadow" ? state.meadow : null;
      if (!list) throw new Error(`Ungültige Quelle für Königin: "${source}".`);
      const idx = list.findIndex((c) => c.instanceId === action.instanceId);
      if (idx === -1) throw new Error(`Karte "${action.instanceId}" nicht in "${source}" gefunden.`);
      const inst = list[idx];
      const def = catalog.cardsById.get(inst.cardId);
      if (!def || (def.points ?? 99) > 3) {
        throw new Error("Königin darf nur Karten mit bis zu 3 aufgedruckten Punkten ausspielen.");
      }
      if (!canAddCardToCity(player.city, def)) {
        throw new Error(`Karte "${def.name}" passt nicht in die Stadt.`);
      }
      if (source === "meadow") {
        /** @type {any[]} */ (state.meadow)[idx] = null;
        helpers.refillMeadow(state, rng, events);
      } else {
        list.splice(idx, 1);
      }
      helpers.addCardInstanceToCityAndTrigger(state, choice.playerId, inst, catalog, rng, events);
      break;
    }

    case ChoiceType.INN_DISCOUNT_PLAY: {
      if (action.instanceId === null) break;
      const idx = state.meadow.findIndex((c) => c && c.instanceId === action.instanceId);
      if (idx === -1) throw new Error(`Wiesenkarte "${action.instanceId}" nicht gefunden.`);
      const inst = state.meadow[idx];
      const def = catalog.cardsById.get(inst.cardId);
      if (!def || !canAddCardToCity(player.city, def)) {
        throw new Error(`Karte "${def?.name}" passt nicht in die Stadt.`);
      }
      const discounted = applyResourceDiscount(def.cost ?? {}, action.discountAllocation ?? {}, 3);
      helpers.spendResources(player, discounted);
      /** @type {any[]} */ (state.meadow)[idx] = null;
      helpers.refillMeadow(state, rng, events);
      helpers.addCardInstanceToCityAndTrigger(state, choice.playerId, inst, catalog, rng, events);
      break;
    }

    case ChoiceType.FOREST_MEADOW_DISCOUNT: {
      const takenIds = /** @type {string[]} */ (action.takeMeadowInstanceIds ?? []);
      if (takenIds.length !== 2 || takenIds[0] === takenIds[1]) {
        throw new Error("Dieser Waldort erfordert genau 2 verschiedene Wiesenkarten.");
      }
      /** @type {CardInstance[]} */
      const taken = [];
      for (const id of takenIds) {
        const idx = state.meadow.findIndex((c) => c && c.instanceId === id);
        if (idx === -1) throw new Error(`Wiesenkarte "${id}" nicht auf der Wiese.`);
        taken.push(state.meadow[idx]);
        /** @type {any[]} */ (state.meadow)[idx] = null;
      }
      helpers.refillMeadow(state, rng, events);

      const playId = action.playInstanceId ?? null;
      for (const card of taken) {
        if (card.instanceId === playId) {
          const def = catalog.cardsById.get(card.cardId);
          if (!def || !canAddCardToCity(player.city, def)) {
            throw new Error(`Karte "${def?.name}" passt nicht in die Stadt.`);
          }
          const discounted = applyResourceDiscount(def.cost ?? {}, action.discountAllocation ?? {}, 1);
          helpers.spendResources(player, discounted);
          helpers.addCardInstanceToCityAndTrigger(state, choice.playerId, card, catalog, rng, events);
        } else if (player.hand.length < HAND_LIMIT) {
          player.hand.push(card);
        } else {
          state.discardPile.push(card);
        }
      }
      break;
    }

    case ChoiceType.SPECIAL_EVENT_TUCK_HAND: {
      const ids = /** @type {string[]} */ (action.tuckInstanceIds ?? []);
      if (ids.length > choice.maxAmount) {
        throw new Error(`Maximal ${choice.maxAmount} Wesen unterschiebbar.`);
      }
      const evSlot = state.board.specialEvents[choice.eventId];
      const seen = new Set();
      for (const id of ids) {
        if (seen.has(id) || !choice.allowedInstanceIds.includes(id)) {
          throw new Error(`Ungültiges Wesen "${id}".`);
        }
        seen.add(id);
        const idx = player.hand.findIndex((c) => c.instanceId === id);
        if (idx === -1) throw new Error(`Handkarte "${id}" nicht gefunden.`);
        evSlot.tuckedCards.push(player.hand.splice(idx, 1)[0]);
      }
      break;
    }

    case ChoiceType.SPECIAL_EVENT_SCROLLS: {
      const tuckIds = new Set(/** @type {string[]} */ (action.tuckInstanceIds ?? []));
      const evSlot = state.board.specialEvents[choice.eventId];
      for (const card of choice.drawnCards) {
        if (tuckIds.has(card.instanceId)) {
          evSlot.tuckedCards.push(card);
        } else if (player.hand.length < HAND_LIMIT) {
          player.hand.push(card);
        } else {
          state.discardPile.push(card);
        }
      }
      break;
    }

    case ChoiceType.SPECIAL_EVENT_TUCK_CITY: {
      const ids = /** @type {string[]} */ (action.tuckInstanceIds ?? []);
      if (ids.length > choice.maxAmount) {
        throw new Error(`Maximal ${choice.maxAmount} Wesen aus der Stadt unterschiebbar.`);
      }
      const evSlot = state.board.specialEvents[choice.eventId];
      const seen = new Set();
      for (const id of ids) {
        if (seen.has(id) || !choice.allowedInstanceIds.includes(id)) {
          throw new Error(`Ungültiges Stadtwesen "${id}".`);
        }
        seen.add(id);
        const idx = player.city.findIndex((c) => c.instanceId === id);
        if (idx === -1) throw new Error(`Stadtwesen "${id}" nicht gefunden.`);
        const [removed] = player.city.splice(idx, 1);
        evSlot.tuckedCards.push({ instanceId: removed.instanceId, cardId: removed.cardId });
      }
      break;
    }

    case ChoiceType.SPECIAL_EVENT_LOCK_RESOURCES: {
      const resList = /** @type {string[]} */ (action.resources ?? []);
      if (resList.length > choice.maxAmount) {
        throw new Error(`Maximal ${choice.maxAmount} Ressourcen ablegbar.`);
      }
      const evSlot = state.board.specialEvents[choice.eventId];
      /** @type {Record<string, number>} */
      const cost = {};
      for (const r of resList) {
        if (!choice.allowedResources.includes(r)) {
          throw new Error(`Ressource "${r}" für dieses Ereignis nicht erlaubt.`);
        }
        cost[r] = (cost[r] ?? 0) + 1;
      }
      helpers.spendResources(player, cost);
      for (const r of resList) {
        evSlot.storedResources[/** @type {keyof import("../types.js").ResourcePool} */ (r)] += 1;
      }
      break;
    }

    case ChoiceType.PAY_RESOURCE_FOR_POINTS: {
      const amount = Number(action.amount ?? 0);
      if (!Number.isInteger(amount) || amount < 0 || amount > choice.maxAmount) {
        throw new Error(`Ungültige Anzahl: ${amount} (erlaubt: 0..${choice.maxAmount}).`);
      }
      if (amount > 0) {
        helpers.spendResources(player, { [choice.resource]: amount });
        player.pointTokens += amount * choice.pointsPerUnit;
      }
      break;
    }

    case ChoiceType.EXCHANGE_RESOURCES: {
      const give = /** @type {string[]} */ (action.giveResources ?? []);
      const gain = /** @type {string[]} */ (action.gainResources ?? []);
      if (give.length !== gain.length || give.length > choice.maxAmount) {
        throw new Error(
          `Hausierer: giveResources und gainResources müssen gleich lang und <= ${choice.maxAmount} sein.`,
        );
      }
      if (
        give.some((r) => !ALL_RESOURCES.includes(r)) ||
        gain.some((r) => !ALL_RESOURCES.includes(r))
      ) {
        throw new Error("Ungültige Ressource beim Hausierer-Tausch.");
      }
      /** @type {Record<string, number>} */
      const cost = {};
      for (const r of give) cost[r] = (cost[r] ?? 0) + 1;
      helpers.spendResources(player, cost);
      for (const r of gain) helpers.addResources(player, { [r]: 1 });
      break;
    }

    case ChoiceType.GIVE_RESOURCE_FOR_POINTS: {
      const amount = Number(action.amount ?? 0);
      if (!Number.isInteger(amount) || amount < 0 || amount > choice.maxAmount) {
        throw new Error(`Ungültige Anzahl: ${amount} (erlaubt: 0..${choice.maxAmount}).`);
      }
      if (amount > 0) {
        helpers.spendResources(player, { [choice.resource]: amount });
        if (choice.eligibleOpponents.length > 0) {
          if (!choice.eligibleOpponents.includes(action.targetPlayerId)) {
            throw new Error(`Ungültiger Zielspieler: ${action.targetPlayerId}.`);
          }
          helpers.addResources(state.players[action.targetPlayerId], {
            [choice.resource]: amount,
          });
        }
        player.pointTokens += amount * choice.pointsPerUnit;
      }
      break;
    }

    case ChoiceType.TEACHER_KEEP_AND_GIVE: {
      const keepId = action.keepInstanceId;
      if (!choice.drawnInstanceIds.includes(keepId)) {
        throw new Error(`keepInstanceId "${keepId}" gehört nicht zu den gezogenen Karten.`);
      }
      const otherId = choice.drawnInstanceIds.find((id) => id !== keepId);
      const otherIdx = player.hand.findIndex((c) => c.instanceId === otherId);
      if (otherIdx === -1) {
        throw new Error(`Abzugebende Karte "${otherId}" nicht auf der Hand gefunden.`);
      }
      const [givenCard] = player.hand.splice(otherIdx, 1);

      if (choice.eligibleOpponents.length > 0) {
        if (!choice.eligibleOpponents.includes(action.targetPlayerId)) {
          throw new Error(`Ungültiger Zielspieler für Lehrer: ${action.targetPlayerId}.`);
        }
        state.players[action.targetPlayerId].hand.push(givenCard);
      } else {
        // Alle anderen Personen haben bereits Handkartenlimit erreicht (oder gepasst) -> abwerfen
        state.discardPile.push(givenCard);
      }
      break;
    }

    case ChoiceType.STOREHOUSE_PRODUCTION: {
      const optionIndex = Number(action.optionIndex);
      if (
        !Number.isInteger(optionIndex) ||
        optionIndex < 0 ||
        optionIndex >= choice.options.length
      ) {
        throw new Error(`Ungültiger Lager-Optionsindex: ${action.optionIndex}.`);
      }
      const lagerCard = player.city.find((c) => c.instanceId === choice.sourceInstanceId);
      if (!lagerCard) {
        throw new Error(`Lager "${choice.sourceInstanceId}" nicht in der Stadt gefunden.`);
      }
      const selected = choice.options[optionIndex];
      for (const res of ALL_RESOURCES) {
        const amt = selected[res] ?? 0;
        if (amt > 0) {
          lagerCard.storedResources[res] += amt;
        }
      }
      break;
    }

    case ChoiceType.CHOOSE_PRODUCTION_CARD: {
      const target = choice.targets.find(
        (t) =>
          t.instanceId === action.targetInstanceId &&
          t.ownerPlayerId === action.targetOwnerPlayerId,
      );
      if (!target) {
        throw new Error("Ungültige Ziel-Produktionskarte gewählt.");
      }

      // Sonderregel Eichental-Katalog S. 7: Minenmaulwurf kopiert fremden Minenmaulwurf
      // -> erlaubt Aktivierung 1 eigenen Produktionskarte (inkl. eigenem Lager!).
      if (
        choice.sourceCardId === "critter_minenmaulwurf" &&
        target.cardId === "critter_minenmaulwurf" &&
        target.ownerPlayerId !== choice.playerId
      ) {
        const ownTargets = player.city
          .filter((c) => {
            if (
              c.instanceId === choice.sourceInstanceId ||
              c.cardId === "critter_minenmaulwurf" ||
              c.cardId === "critter_fegehoernchen"
            ) {
              return false;
            }
            const def = catalog.cardsById.get(c.cardId);
            return def?.card_type === "Produktionskarte";
          })
          .map((c) => ({
            ownerPlayerId: choice.playerId,
            instanceId: c.instanceId,
            cardId: c.cardId,
          }));
        if (ownTargets.length > 0) {
          state.pendingChoice = {
            type: ChoiceType.CHOOSE_PRODUCTION_CARD,
            playerId: choice.playerId,
            sourceCardId: "critter_minenmaulwurf_mirror",
            sourceInstanceId: choice.sourceInstanceId,
            targets: ownTargets,
          };
          events.push({
            type: EventType.CHOICE_REQUESTED,
            payload: {
              playerId: choice.playerId,
              choiceType: ChoiceType.CHOOSE_PRODUCTION_CARD,
              sourceCardId: "critter_minenmaulwurf_mirror",
            },
          });
        }
      } else {
        // Gewählte Produktionskarte vorne in die Queue stellen
        state.effectQueue.unshift({
          kind: "production",
          playerId: choice.playerId,
          cardId: target.cardId,
          instanceId: target.instanceId,
          contextPlayerId: target.ownerPlayerId,
        });
      }
      break;
    }

    default:
      throw new Error(`Unbekannter ChoiceType: "${choice.type}".`);
  }

  events.push({
    type: EventType.CHOICE_RESOLVED,
    payload: {
      playerId: choice.playerId,
      choiceType: choice.type,
      sourceCardId: choice.sourceCardId,
    },
  });

  drainEffectQueue(state, catalog, rng, helpers, events);
}
