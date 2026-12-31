// @ts-check
/**
 * Eichental Kern-Engine (Schritt 2.1 — 2 bis 4 Spieler, ohne Solo-Regeln).
 * Reiner Zustandsautomat ohne Mutation der Eingabezustände; nutzt `data/*.json` über `CardCatalog`.
 */

import {
  ALL_RESOURCES,
  ActionType,
  ChoiceType,
  EventType,
  GamePhase,
  HAND_LIMIT,
  MAX_PLAYERS,
  MEADOW_SIZE,
  MIN_PLAYERS,
  SEASON_ORDER,
  SEASON_WORKER_GAIN,
  Season,
} from "../types.js";
import {
  BASIC_LOCATIONS,
  BASIC_LOCATIONS_BY_ID,
  JOURNEY_LOCATIONS,
  JOURNEY_LOCATIONS_BY_ID,
} from "./board.js";
import { buildPhysicalDeck, loadCatalogFromDisk } from "./catalog.js";
import {
  calculateProsperityPoints,
  drainEffectQueue,
  enqueueAllCityProductionEffects,
  enqueueProductionEffect,
  resolvePendingChoice,
} from "./effects.js";
import {
  resolvePlayAbilityCost,
  triggerPostPlayGovernance,
} from "./governance.js";
import { createRng, createRngFromState } from "./rng.js";
import {
  calculateSpecialEventPoints,
  executeSpecialEventClaim,
  meetsSpecialEventRequirement,
} from "./special_events.js";
import {
  canAddCardToCity,
  cloneState,
  countTotalResources,
  createEmptyResources,
  findFreePairingConstructions,
  hasResources,
} from "./state.js";

export { cloneState } from "./state.js";

/**
 * @typedef {import("./catalog.js").CardCatalog} CardCatalog
 * @typedef {import("./state.js").GameState} GameState
 * @typedef {import("./state.js").PlayerState} PlayerState
 * @typedef {import("./state.js").FinalScoreEntry} FinalScoreEntry
 * @typedef {import("./rng.js").SeededRng} SeededRng
 * @typedef {import("../types.js").GameEvent} GameEvent
 * @typedef {import("../types.js").CardInstance} CardInstance
 */

/**
 * Zieht bis zu `amount` Karten vom Nachziehstapel (Handkartenlimit 8 beachten,
 * mischt bei leerem Stapel den Ablagestapel deterministisch neu).
 * @param {GameState} state
 * @param {number} playerId
 * @param {number} amount
 * @param {SeededRng} rng
 * @param {GameEvent[]} events
 * @returns {CardInstance[]}
 */
function drawCardsForPlayer(state, playerId, amount, rng, events) {
  const player = state.players[playerId];
  /** @type {CardInstance[]} */
  const drawn = [];

  for (let i = 0; i < amount; i += 1) {
    if (player.hand.length >= HAND_LIMIT) {
      break;
    }
    if (state.drawPile.length === 0) {
      if (state.discardPile.length === 0) {
        break;
      }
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
    player.hand.push(card);
    drawn.push(card);
  }
  return drawn;
}

/**
 * Zieht eine einzelne Karte vom Nachziehstapel (mischt bei Bedarf die Ablage neu).
 * @param {GameState} state
 * @param {SeededRng} rng
 * @param {GameEvent[]} events
 * @returns {CardInstance | null}
 */
function drawOneForMeadow(state, rng, events) {
  if (state.drawPile.length === 0) {
    if (state.discardPile.length === 0) {
      return null;
    }
    const recycled = state.discardPile.splice(0, state.discardPile.length);
    rng.shuffleInPlace(recycled);
    state.drawPile = recycled;
    state.rngState = rng.getState();
    events.push({
      type: EventType.DECK_RESHUFFLED,
      payload: { newDrawPileCount: state.drawPile.length },
    });
  }
  return state.drawPile.pop() ?? null;
}

/**
 * Füllt die Wiese wieder auf bis zu 8 Karten auf.
 * Freigewordene Plätze (null-Slots) werden an exakt derselben Position ersetzt,
 * damit die übrigen Wiesenkarten ihre Position nicht verschieben.
 * @param {GameState} state
 * @param {SeededRng} rng
 * @param {GameEvent[]} events
 */
function refillMeadow(state, rng, events) {
  // 1. Leere Slots an Ort und Stelle auffüllen
  for (let i = 0; i < state.meadow.length; i += 1) {
    if (!state.meadow[i]) {
      const next = drawOneForMeadow(state, rng, events);
      if (next) {
        state.meadow[i] = next;
      }
    }
  }
  // Falls Nachzieh- und Ablagestapel komplett leer waren, verbleibende null-Slots entfernen
  for (let i = state.meadow.length - 1; i >= 0; i -= 1) {
    if (!state.meadow[i]) {
      state.meadow.splice(i, 1);
    }
  }
  // 2. Falls Wiese noch unter MEADOW_SIZE liegt, hinten auffüllen
  while (state.meadow.length < MEADOW_SIZE) {
    const next = drawOneForMeadow(state, rng, events);
    if (!next) break;
    state.meadow.push(next);
  }
}

/**
 * Addiert Ressourcen auf den Vorrat eines Spielers.
 * @param {PlayerState} player
 * @param {Partial<import("../types.js").ResourcePool>} delta
 */
function addResources(player, delta) {
  for (const res of ALL_RESOURCES) {
    const amount = delta[res] ?? 0;
    if (amount > 0) {
      player.resources[res] += amount;
    }
  }
}

/**
 * Zieht Ressourcen vom Vorrat eines Spielers ab.
 * @param {PlayerState} player
 * @param {Partial<import("../types.js").ResourcePool>} cost
 */
function spendResources(player, cost) {
  if (!hasResources(player.resources, cost)) {
    throw new Error("Nicht genügend Ressourcen vorhanden.");
  }
  for (const res of ALL_RESOURCES) {
    const amount = cost[res] ?? 0;
    if (amount > 0) {
      player.resources[res] -= amount;
    }
  }
}

/**
 * Entfernt genau die angegebenen Karten-Instanzen aus der Hand und legt sie auf den Ablagestapel.
 * @param {GameState} state
 * @param {PlayerState} player
 * @param {string[]} instanceIds
 */
function discardHandCards(state, player, instanceIds) {
  const seen = new Set();
  for (const id of instanceIds) {
    if (seen.has(id)) {
      throw new Error(`Karten-Instanz "${id}" wurde doppelt zum Abwerfen angegeben.`);
    }
    seen.add(id);
    const idx = player.hand.findIndex((c) => c.instanceId === id);
    if (idx === -1) {
      throw new Error(`Karten-Instanz "${id}" befindet sich nicht auf der Hand.`);
    }
    const [removed] = player.hand.splice(idx, 1);
    state.discardPile.push(removed);
  }
}

/**
 * Hol alle nicht-permanenten Arbeiter eines Spielers von sämtlichen Orten zurück.
 * @param {GameState} state
 * @param {number} playerId
 */
function recallNonPermanentWorkers(state, playerId) {
  const player = state.players[playerId];
  let recalled = 0;

  for (const locId of Object.keys(state.board.basicLocations)) {
    const list = state.board.basicLocations[locId];
    const kept = [];
    for (const pid of list) {
      if (pid === playerId) recalled += 1;
      else kept.push(pid);
    }
    state.board.basicLocations[locId] = kept;
  }

  for (const fl of state.board.forestLocations) {
    const kept = [];
    for (const pid of fl.workers) {
      if (pid === playerId) recalled += 1;
      else kept.push(pid);
    }
    fl.workers = kept;
  }

  {
    const kept = [];
    for (const pid of state.board.havenWorkers) {
      if (pid === playerId) recalled += 1;
      else kept.push(pid);
    }
    state.board.havenWorkers = kept;
  }

  for (const ev of Object.values(state.board.basicEvents)) {
    if (ev.workerPlayerId === playerId) {
      ev.workerPlayerId = null;
      recalled += 1;
    }
  }

  for (const ev of Object.values(state.board.specialEvents)) {
    if (ev.workerPlayerId === playerId) {
      ev.workerPlayerId = null;
      recalled += 1;
    }
  }

  for (const other of state.players) {
    for (const card of other.city) {
      const kept = [];
      for (const w of card.workers) {
        if (w.playerId === playerId && !w.permanent) {
          recalled += 1;
        } else {
          kept.push(w);
        }
      }
      card.workers = kept;
    }
  }

  player.availableWorkers += recalled;
}

/**
 * Sammelt alle aktuell beweglichen (nicht-permanenten) eigenen Arbeiter eines Spielers
 * für die Forsthüter-Aktion (`ChoiceType.RANGER_MOVE_WORKER`).
 * @param {GameState} state
 * @param {number} playerId
 * @param {Readonly<CardCatalog>} catalog
 */
function listRecallableWorkers(state, playerId, catalog) {
  /** @type {Array<{ from: Record<string, any>, label: string }>} */
  const list = [];

  for (const loc of BASIC_LOCATIONS) {
    const arr = state.board.basicLocations[loc.id] ?? [];
    if (arr.includes(playerId)) {
      list.push({ from: { zone: "basic", locationId: loc.id }, label: `Standardort: ${loc.name ?? loc.id}` });
    }
  }

  for (const fl of state.board.forestLocations) {
    if (fl.workers.includes(playerId)) {
      const fDef = catalog.forestById.get(fl.cardId);
      list.push({
        from: { zone: "forest", forestCardId: fl.cardId },
        label: `Zusatzort: ${fDef?.name ?? fl.cardId}`,
      });
    }
  }

  if (state.board.havenWorkers.includes(playerId)) {
    list.push({ from: { zone: "haven" }, label: "Das Lagerfeuer" });
  }

  for (const [evId, slot] of Object.entries(state.board.basicEvents)) {
    if (slot.workerPlayerId === playerId) {
      const evDef = catalog.basicEventsById.get(evId);
      list.push({
        from: { zone: "basic_event", eventId: evId },
        label: `Spektakel: ${evDef?.name ?? evId}`,
      });
    }
  }

  for (const [evId, slot] of Object.entries(state.board.specialEvents)) {
    if (slot.workerPlayerId === playerId) {
      const evDef = catalog.specialEventsById.get(evId);
      list.push({
        from: { zone: "special_event", eventId: evId },
        label: `Bonuskarte: ${evDef?.name ?? evId}`,
      });
    }
  }

  for (const owner of state.players) {
    for (const cityCard of owner.city) {
      const movable = cityCard.workers.some((w) => w.playerId === playerId && !w.permanent);
      if (movable) {
        const cDef = catalog.cardsById.get(cityCard.cardId);
        const ownerSuffix = owner.playerId === playerId ? "eigene Stadt" : `Spieler ${owner.playerId + 1}`;
        list.push({
          from: { zone: "card", ownerPlayerId: owner.playerId, cardInstanceId: cityCard.instanceId },
          label: `Zielkarte: ${cDef?.name ?? cityCard.cardId} (${ownerSuffix})`,
        });
      }
    }
  }

  return list;
}

/**
 * Entfernt genau 1 nicht-permanenten Arbeiter von einem angegebenen Ort
 * (für Waldläufer und „Eine erfolgreiche Stadt“).
 * @param {GameState} state
 * @param {number} playerId
 * @param {{ zone: string, locationId?: string, forestCardId?: string, eventId?: string, ownerPlayerId?: number, cardInstanceId?: string }} from
 */
function recallSingleWorker(state, playerId, from) {
  const player = state.players[playerId];
  const removeOne = (arr) => {
    const idx = arr.indexOf(playerId);
    if (idx === -1) throw new Error("Kein eigener Arbeiter an diesem Ursprungsort.");
    arr.splice(idx, 1);
  };

  switch (from.zone) {
    case "basic": {
      const arr = state.board.basicLocations[from.locationId ?? ""];
      if (!arr) throw new Error(`Unbekannter Einfacher Ort: ${from.locationId}`);
      removeOne(arr);
      break;
    }
    case "forest": {
      const fl = state.board.forestLocations.find((f) => f.cardId === from.forestCardId);
      if (!fl) throw new Error(`Unbekannte Waldkarte: ${from.forestCardId}`);
      removeOne(fl.workers);
      break;
    }
    case "haven":
      removeOne(state.board.havenWorkers);
      break;
    case "basic_event": {
      const ev = state.board.basicEvents[from.eventId ?? ""];
      if (!ev || ev.workerPlayerId !== playerId) {
        throw new Error("Kein eigener Arbeiter auf diesem Einfachen Ereignis.");
      }
      ev.workerPlayerId = null;
      break;
    }
    case "special_event": {
      const ev = state.board.specialEvents[from.eventId ?? ""];
      if (!ev || ev.workerPlayerId !== playerId) {
        throw new Error("Kein eigener Arbeiter auf diesem Besonderen Ereignis.");
      }
      ev.workerPlayerId = null;
      break;
    }
    case "card": {
      const owner = state.players[from.ownerPlayerId ?? playerId];
      const card = owner?.city.find((c) => c.instanceId === from.cardInstanceId);
      if (!card) throw new Error("Ursprungs-Zielkarte nicht gefunden.");
      const idx = card.workers.findIndex((w) => w.playerId === playerId && !w.permanent);
      if (idx === -1) {
        throw new Error("Kein versetzbarer (nicht-permanenter) Arbeiter auf dieser Karte.");
      }
      card.workers.splice(idx, 1);
      break;
    }
    default:
      throw new Error(`Unbekannte Ursprungszone: "${from.zone}".`);
  }

  player.availableWorkers += 1;
}

/**
 * Führt den Effekt eines Einfachen Ortes aus (wiederverwendet für Ausguck, forest_01, Uhrenturm).
 * @param {GameState} state
 * @param {number} playerId
 * @param {string} locationId
 * @param {SeededRng} rng
 * @param {GameEvent[]} events
 */
function executeBasicLocationEffect(state, playerId, locationId, rng, events) {
  const loc = BASIC_LOCATIONS_BY_ID.get(locationId);
  if (!loc) throw new Error(`Unbekannter Einfacher Ort: "${locationId}".`);
  const player = state.players[playerId];
  addResources(player, loc.resources);
  if (loc.pointTokens > 0) player.pointTokens += loc.pointTokens;
  if (loc.drawCards > 0) drawCardsForPlayer(state, playerId, loc.drawCards, rng, events);
}

/**
 * Führt den Effekt einer Waldkarte aus (für alle 11 Grundspiel-Waldkarten).
 * @param {GameState} state
 * @param {number} playerId
 * @param {string} forestCardId
 * @param {Record<string, any>} action
 * @param {SeededRng} rng
 * @param {GameEvent[]} events
 */
function executeForestLocationEffect(state, playerId, forestCardId, action, rng, events) {
  const player = state.players[playerId];
  switch (forestCardId) {
    case "forest_01_kopiere_einfachen_ort": {
      if (!action.copyBasicLocationId) {
        throw new Error("forest_01 benötigt copyBasicLocationId.");
      }
      executeBasicLocationEffect(state, playerId, action.copyBasicLocationId, rng, events);
      drawCardsForPlayer(state, playerId, 1, rng, events);
      break;
    }
    case "forest_02_wiese_zwei_karten_rabatt": {
      state.effectQueue.push({
        kind: "choice",
        choice: {
          type: ChoiceType.FOREST_MEADOW_DISCOUNT,
          playerId,
          sourceCardId: forestCardId,
        },
      });
      break;
    }
    case "forest_03_drei_beeren":
      addResources(player, { beeren: 3 });
      break;
    case "forest_04_abwerfen_fuer_ressourcen": {
      const discardIds = /** @type {string[]} */ (action.discardInstanceIds ?? []);
      const chosen = /** @type {string[]} */ (action.chosenResources ?? []);
      if (discardIds.length > 3 || chosen.length !== discardIds.length) {
        throw new Error("forest_04: max. 3 Karten abwerfen und exakt gleich viele Ressourcen wählen.");
      }
      if (chosen.some((r) => !ALL_RESOURCES.includes(r))) {
        throw new Error("Ungültige Ressource für forest_04.");
      }
      discardHandCards(state, player, discardIds);
      for (const r of chosen) addResources(player, { [r]: 1 });
      break;
    }
    case "forest_05_zwei_karten_eine_ressource": {
      const chosen = /** @type {string[]} */ (action.chosenResources ?? []);
      if (chosen.length !== 1 || !ALL_RESOURCES.includes(chosen[0])) {
        throw new Error("forest_05 benötigt genau 1 gewählte Ressource in chosenResources.");
      }
      drawCardsForPlayer(state, playerId, 2, rng, events);
      addResources(player, { [chosen[0]]: 1 });
      break;
    }
    case "forest_06_zwei_beliebige_ressourcen": {
      const chosen = /** @type {string[]} */ (action.chosenResources ?? []);
      if (chosen.length !== 2 || chosen.some((r) => !ALL_RESOURCES.includes(r))) {
        throw new Error("forest_06 benötigt genau 2 gewählte Ressourcen in chosenResources.");
      }
      for (const r of chosen) addResources(player, { [r]: 1 });
      break;
    }
    case "forest_07_zwei_beeren_eine_karte":
      addResources(player, { beeren: 2 });
      drawCardsForPlayer(state, playerId, 1, rng, events);
      break;
    case "forest_08_abwerfen_und_doppelt_ziehen": {
      const discardIds = /** @type {string[]} */ (action.discardInstanceIds ?? []);
      discardHandCards(state, player, discardIds);
      drawCardsForPlayer(state, playerId, discardIds.length * 2, rng, events);
      break;
    }
    case "forest_09_zweig_harz_beere":
      addResources(player, { zweige: 1, harz: 1, beeren: 1 });
      break;
    case "forest_10_zwei_harz_ein_zweig":
      addResources(player, { harz: 2, zweige: 1 });
      break;
    case "forest_11_drei_karten_ein_kiesel":
      drawCardsForPlayer(state, playerId, 3, rng, events);
      addResources(player, { kiesel: 1 });
      break;
    default:
      throw new Error(`Unbekannte Waldkarte: "${forestCardId}".`);
  }
}

/**
 * Legt eine ausgespielte Karte in die eigene Stadt und löst Governance-Trigger,
 * Produktions-, Uhrenturm- und Bewegungseffekte aus.
 * @param {GameState} state
 * @param {number} playerId
 * @param {CardInstance} inst
 * @param {Readonly<CardCatalog>} catalog
 * @param {SeededRng} rng
 * @param {GameEvent[]} events
 * @param {Record<string, any>} [action]
 */
function addCardInstanceToCityAndTrigger(state, playerId, inst, catalog, rng, events, action = {}) {
  const player = state.players[playerId];
  const def = catalog.cardsById.get(inst.cardId);

  const cityCard = {
    instanceId: inst.instanceId,
    cardId: inst.cardId,
    occupiedToken: false,
    pointTokens: inst.cardId === "construction_uhrenturm" ? 3 : 0,
    storedResources: createEmptyResources(),
    tuckedCards: [],
    workers: [],
  };
  player.city.push(cityCard);

  // Blaue Ausspiel-Trigger (Historiker, Ladeninhaber, Gericht)
  triggerPostPlayGovernance(
    state,
    playerId,
    inst.instanceId,
    def,
    rng,
    { drawCardsForPlayer, addResources },
    events,
  );

  // Produktionskarten
  if (def.card_type === "Produktionskarte") {
    enqueueProductionEffect(state, {
      playerId,
      cardId: inst.cardId,
      instanceId: inst.instanceId,
    });
    return;
  }

  // Bewegungskarten (Soforteffekte)
  switch (inst.cardId) {
    case "critter_wanderin":
      drawCardsForPlayer(state, playerId, 3, rng, events);
      break;

    case "critter_barde":
      if (player.hand.length > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.DISCARD_HAND_FOR_POINTS,
            playerId,
            sourceCardId: inst.cardId,
            maxAmount: Math.min(5, player.hand.length),
            pointsPerCard: 1,
          },
        });
      }
      break;

    case "critter_brieftaube": {
      const revealed = [];
      for (let i = 0; i < 2; i += 1) {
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
        const c = state.drawPile.pop();
        if (c) revealed.push(c);
      }
      if (revealed.length > 0) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.PLAY_ONE_OF_REVEALED,
            playerId,
            sourceCardId: inst.cardId,
            revealedCards: revealed,
            maxPrintedPoints: 3,
          },
        });
      }
      break;
    }

    case "critter_hirtin": {
      addResources(player, { beeren: 3 });
      const chapel = player.city.find((c) => c.cardId === "construction_kapelle");
      if (chapel && chapel.pointTokens > 0) {
        player.pointTokens += chapel.pointTokens;
      }
      break;
    }

    case "critter_totengraeberin": {
      if (state.meadow.length >= 3) {
        state.effectQueue.push({
          kind: "choice",
          choice: {
            type: ChoiceType.UNDERTAKER_MEADOW,
            playerId,
            sourceCardId: inst.cardId,
          },
        });
      }
      break;
    }

    case "critter_waldlaeufer": {
      if (action.rangerMove) {
        recallSingleWorker(state, playerId, action.rangerMove.from);
        const dest = action.rangerMove.to;
        if (dest.zone === "basic") {
          const loc = BASIC_LOCATIONS_BY_ID.get(dest.locationId);
          const occ = state.board.basicLocations[dest.locationId];
          if (!loc || (!loc.shared && occ.length > 0)) {
            throw new Error("Ziel-Einfacher-Ort für Waldläufer nicht verfügbar.");
          }
          player.availableWorkers -= 1;
          occ.push(playerId);
          executeBasicLocationEffect(state, playerId, loc.id, rng, events);
        } else if (dest.zone === "forest") {
          const fl = state.board.forestLocations.find((f) => f.cardId === dest.forestCardId);
          if (!fl || fl.workers.includes(playerId) || fl.workers.length >= fl.maxSlots) {
            throw new Error("Ziel-Waldkarte für Waldläufer nicht verfügbar.");
          }
          player.availableWorkers -= 1;
          fl.workers.push(playerId);
          executeForestLocationEffect(state, playerId, fl.cardId, dest, rng, events);
        } else {
          throw new Error(`Ungültige Waldläufer-Zielzone: "${dest.zone}".`);
        }
      } else {
        const placedWorkers = listRecallableWorkers(state, playerId, catalog);
        if (placedWorkers.length > 0) {
          state.effectQueue.push({
            kind: "choice",
            choice: {
              type: ChoiceType.RANGER_MOVE_WORKER,
              playerId,
              sourceCardId: inst.cardId,
              placedWorkers,
            },
          });
        }
      }
      break;
    }

    case "construction_ruine": {
      const targetId = action.ruinsTargetInstanceId;
      const tIdx = player.city.findIndex(
        (c) =>
          c.instanceId === targetId &&
          c.instanceId !== inst.instanceId &&
          catalog.cardsById.get(c.cardId)?.category === "construction",
      );
      if (tIdx === -1) {
        throw new Error("Ruine erfordert ein anderes Bauwerk in deiner Stadt (ruinsTargetInstanceId).");
      }
      const [removed] = player.city.splice(tIdx, 1);
      const removedDef = catalog.cardsById.get(removed.cardId);
      state.discardPile.push({ instanceId: removed.instanceId, cardId: removed.cardId });
      for (const tucked of removed.tuckedCards) {
        state.discardPile.push(tucked);
      }
      for (const w of removed.workers) {
        if (!w.permanent) {
          cityCard.workers.push({ playerId: w.playerId, permanent: false });
        }
      }
      if (removedDef?.cost) {
        addResources(player, removedDef.cost);
      }
      drawCardsForPlayer(state, playerId, 2, rng, events);
      break;
    }

    default:
      break;
  }
}

/**
 * Wechselt zum nächsten noch aktiven (nicht gepassten) Spieler.
 * Falls alle Spieler gepasst haben, wird das Spiel beendet und gewertet.
 * @param {GameState} state
 * @param {Readonly<CardCatalog>} catalog
 * @param {GameEvent[]} events
 */
function advanceTurnOrEndGame(state, catalog, events) {
  const n = state.numPlayers;
  for (let offset = 1; offset <= n; offset += 1) {
    const next = (state.currentPlayer + offset) % n;
    if (!state.players[next].passed) {
      state.currentPlayer = next;
      state.turnNumber += 1;
      return;
    }
  }

  // Alle Spieler haben gepasst -> Endwertung!
  const { scores, winners } = calculateFinalScores(state, catalog);
  state.phase = GamePhase.GAME_END;
  state.finalScores = scores;
  state.winners = winners;
  events.push({
    type: EventType.GAME_ENDED,
    payload: { scores, winners },
  });
}

/**
 * Berechnet die Endwertung aller Spieler inkl. offiziellem Tie-Breaker (Eichental-Regelwerk S. 14):
 * 1. Höchste Gesamtpunktzahl
 * 2. Meiste erledigte Ereignisse
 * 3. Meiste übrige Ressourcen
 * 4. Geteilter Sieg
 * @param {GameState} state
 * @param {Readonly<CardCatalog>} [catalog]
 * @returns {{ scores: FinalScoreEntry[], winners: number[] }}
 */
export function calculateFinalScores(state, catalog = loadCatalogFromDisk()) {
  /** @type {FinalScoreEntry[]} */
  const scores = state.players.map((player) => {
    let cardPoints = 0;
    let cardTokenPoints = 0;
    for (const c of player.city) {
      const def = catalog.cardsById.get(c.cardId);
      cardPoints += def?.points ?? 0;
      cardTokenPoints += c.pointTokens;
    }

    let basicEventPoints = 0;
    for (const evId of player.basicEventsClaimed) {
      basicEventPoints += catalog.basicEventsById.get(evId)?.points ?? 0;
    }

    const specialEventPoints = calculateSpecialEventPoints(state, player);

    let journeyPoints = 0;
    for (const jLoc of JOURNEY_LOCATIONS) {
      const workers = state.board.journeyLocations[jLoc.id] ?? [];
      for (const pid of workers) {
        if (pid === player.playerId) {
          journeyPoints += jLoc.points;
        }
      }
    }

    const tokenPoints = player.pointTokens + cardTokenPoints;
    const prosperityPoints = calculateProsperityPoints(player, catalog);
    const totalPoints =
      cardPoints +
      tokenPoints +
      basicEventPoints +
      specialEventPoints +
      journeyPoints +
      prosperityPoints;

    return {
      playerId: player.playerId,
      cardPoints,
      tokenPoints,
      basicEventPoints,
      specialEventPoints,
      journeyPoints,
      prosperityPoints,
      totalPoints,
      eventsCount: player.basicEventsClaimed.length + player.specialEventsClaimed.length,
      remainingResources: countTotalResources(player.resources),
    };
  });

  // Offizieller Tie-Breaker
  let best = scores[0];
  for (let i = 1; i < scores.length; i += 1) {
    const s = scores[i];
    if (
      s.totalPoints > best.totalPoints ||
      (s.totalPoints === best.totalPoints && s.eventsCount > best.eventsCount) ||
      (s.totalPoints === best.totalPoints &&
        s.eventsCount === best.eventsCount &&
        s.remainingResources > best.remainingResources)
    ) {
      best = s;
    }
  }

  const winners = scores
    .filter(
      (s) =>
        s.totalPoints === best.totalPoints &&
        s.eventsCount === best.eventsCount &&
        s.remainingResources === best.remainingResources,
    )
    .map((s) => s.playerId);

  return { scores, winners };
}

/**
 * Erstellt eine neue Eichental-Partie (2–4 Spieler, ohne Solo-Regeln) gemäß Eichental-Regelwerk S. 6–7.
 * @param {{ numPlayers: number, seed: number | string, catalog?: Readonly<CardCatalog> }} options
 * @returns {{ state: GameState, events: GameEvent[] }}
 */
export function createGame({ numPlayers, seed, catalog = loadCatalogFromDisk() }) {
  if (!Number.isInteger(numPlayers) || numPlayers < MIN_PLAYERS || numPlayers > MAX_PLAYERS) {
    throw new RangeError(
      `Ungültige Spieleranzahl: ${numPlayers} (erlaubt: ${MIN_PLAYERS}..${MAX_PLAYERS}).`,
    );
  }

  const rng = createRng(seed);

  // 128 physische Hauptkarten mischen
  const deck = buildPhysicalDeck(catalog);
  rng.shuffleInPlace(deck);

  // 8 Karten auf die Wiese
  const meadow = [];
  for (let i = 0; i < MEADOW_SIZE; i += 1) {
    const card = deck.pop();
    if (!card) throw new Error("Hauptdeck hat zu wenige Karten für die Wiese.");
    meadow.push(card);
  }

  // Waldkarten: 3 bei 2 Spielern, 4 bei 3–4 Spielern; 2 Slots erst ab 4 Spielern
  const forestPool = catalog.allForestCards.map((f) => f.id);
  rng.shuffleInPlace(forestPool);
  const forestCount = numPlayers === 2 ? 3 : 4;
  const maxForestSlots = numPlayers >= 4 ? 2 : 1;
  const forestLocations = forestPool.slice(0, forestCount).map((cardId) => ({
    cardId,
    workers: [],
    maxSlots: maxForestSlots,
  }));

  // 4 Einfache Ereignisse + 4 zufällige Besondere Ereignisse
  /** @type {Record<string, { claimedBy: number | null, workerPlayerId: number | null }>} */
  const basicEvents = {};
  for (const ev of catalog.allBasicEvents) {
    basicEvents[ev.id] = { claimedBy: null, workerPlayerId: null };
  }

  const specialPool = catalog.allSpecialEvents.map((e) => e.id);
  rng.shuffleInPlace(specialPool);
  /** @type {Record<string, { claimedBy: number | null, workerPlayerId: number | null }>} */
  const specialEvents = {};
  for (const evId of specialPool.slice(0, 4)) {
    specialEvents[evId] = {
      claimedBy: null,
      workerPlayerId: null,
      tuckedCards: [],
      storedResources: createEmptyResources(),
    };
  }

  /** @type {Record<string, number[]>} */
  const basicLocations = {};
  for (const loc of BASIC_LOCATIONS) {
    basicLocations[loc.id] = [];
  }

  /** @type {Record<string, number[]>} */
  const journeyLocations = {};
  for (const loc of JOURNEY_LOCATIONS) {
    journeyLocations[loc.id] = [];
  }

  // Spieler initialisieren: Starthand 5 / 6 / 7 / 8 Karten, je 2 Arbeiter im Winter
  /** @type {PlayerState[]} */
  const players = [];
  for (let p = 0; p < numPlayers; p += 1) {
    const startHandSize = 5 + p;
    /** @type {CardInstance[]} */
    const hand = [];
    for (let i = 0; i < startHandSize; i += 1) {
      const card = deck.pop();
      if (!card) throw new Error("Hauptdeck hat zu wenige Karten für die Starthände.");
      hand.push(card);
    }
    players.push({
      playerId: p,
      season: Season.WINTER,
      passed: false,
      totalWorkers: 2,
      availableWorkers: 2,
      resources: createEmptyResources(),
      pointTokens: 0,
      hand,
      city: [],
      basicEventsClaimed: [],
      specialEventsClaimed: [],
    });
  }

  /** @type {GameState} */
  const state = {
    numPlayers,
    seed,
    rngState: rng.getState(),
    phase: GamePhase.PLAYING,
    currentPlayer: 0,
    turnNumber: 1,
    drawPile: deck,
    discardPile: [],
    meadow,
    board: {
      basicLocations,
      forestLocations,
      havenWorkers: [],
      journeyLocations,
      basicEvents,
      specialEvents,
    },
    players,
    pendingChoice: null,
    effectQueue: [],
    rangerBonusTurn: null,
    rangerExcludedFrom: null,
    finalScores: null,
    winners: [],
  };

  /** @type {GameEvent[]} */
  const events = [
    {
      type: EventType.GAME_STARTED,
      payload: {
        numPlayers,
        forestCardIds: forestLocations.map((f) => f.cardId),
        specialEventIds: Object.keys(specialEvents),
      },
    },
  ];

  return { state, events };
}

/**
 * Prüft, ob ein Spieler ein Einfaches Ereignis erfüllen darf.
 * @param {PlayerState} player
 * @param {any} eventDef
 * @param {Readonly<CardCatalog>} catalog
 * @returns {boolean}
 */
export function meetsBasicEventRequirement(player, eventDef, catalog) {
  const req = eventDef?.effect_definition?.requirement;
  if (!req || req.type !== "city_card_type_count") return false;
  let count = 0;
  for (const cityCard of player.city) {
    const def = catalog.cardsById.get(cityCard.cardId);
    if (def?.card_type === req.card_type) {
      count += 1;
    }
  }
  return count >= req.min_count;
}

/**
 * Liefert eine kompakte Liste der legalen Kernaktionen für den aktiven Spieler.
 * (Bei Aktionen mit Karten-/Ressourcenwahl wie Zuflucht, Reise oder Sommer-Wiese
 * werden die verfügbaren Ziel-Aktionen als Vorlagen mit den zulässigen Parametern geliefert.)
 * @param {GameState} state
 * @param {Readonly<CardCatalog>} [catalog]
 * @returns {Array<Record<string, unknown>>}
 */
export function getLegalActions(state, catalog = loadCatalogFromDisk()) {
  if (state.phase !== GamePhase.PLAYING) {
    return [];
  }

  if (state.pendingChoice !== null) {
    return [
      {
        type: ActionType.RESOLVE_CHOICE,
        playerId: state.pendingChoice.playerId,
        choice: state.pendingChoice,
      },
    ];
  }

  const playerId = state.currentPlayer;
  const player = state.players[playerId];
  if (player.passed) {
    return [];
  }

  /** @type {Array<Record<string, unknown>>} */
  const actions = [];

  // 1) Arbeiter einsetzen
  if (player.availableWorkers > 0) {
    for (const loc of BASIC_LOCATIONS) {
      const occupied = state.board.basicLocations[loc.id];
      if (loc.shared || occupied.length === 0) {
        actions.push({
          type: ActionType.PLACE_WORKER_BASIC,
          playerId,
          locationId: loc.id,
        });
      }
    }

    for (const fl of state.board.forestLocations) {
      const alreadyHere = fl.workers.includes(playerId);
      if (!alreadyHere && fl.workers.length < fl.maxSlots) {
        actions.push({
          type: ActionType.PLACE_WORKER_FOREST,
          playerId,
          forestCardId: fl.cardId,
        });
      }
    }

    // Zuflucht: immer verfügbar, wenn Arbeiter frei (auch 0 Karten abwerfen theoretisch erlaubt)
    actions.push({
      type: ActionType.PLACE_WORKER_HAVEN,
      playerId,
    });

    // Reiseorte: nur im Herbst!
    if (player.season === Season.AUTUMN) {
      for (const jLoc of JOURNEY_LOCATIONS) {
        const occupied = state.board.journeyLocations[jLoc.id];
        if ((jLoc.shared || occupied.length === 0) && player.hand.length >= jLoc.discardCount) {
          actions.push({
            type: ActionType.PLACE_WORKER_JOURNEY,
            playerId,
            journeyId: jLoc.id,
          });
        }
      }
    }

    // Einfache Ereignisse
    for (const evDef of catalog.allBasicEvents) {
      const slot = state.board.basicEvents[evDef.id];
      if (slot && slot.claimedBy === null && meetsBasicEventRequirement(player, evDef, catalog)) {
        actions.push({
          type: ActionType.CLAIM_BASIC_EVENT,
          playerId,
          eventId: evDef.id,
        });
      }
    }

    // Besondere Ereignisse
    for (const evId of Object.keys(state.board.specialEvents)) {
      const slot = state.board.specialEvents[evId];
      const evDef = catalog.specialEventsById.get(evId);
      if (slot && slot.claimedBy === null && evDef && meetsSpecialEventRequirement(player, evDef, catalog)) {
        actions.push({
          type: ActionType.CLAIM_SPECIAL_EVENT,
          playerId,
          eventId: evId,
        });
      }
    }

    // Zielkarten & Lager-Arbeitsort (eigene + offene fremde: Gasthaus, Post)
    for (const owner of state.players) {
      for (const cityCard of owner.city) {
        const def = catalog.cardsById.get(cityCard.cardId);
        const ws = def?.effect_definition?.worker_slots;
        if (!ws) continue;
        const isOwn = owner.playerId === playerId;
        if (!isOwn && !ws.open_to_opponents) continue;
        let maxSlots = ws.count ?? 1;
        if (ws.second_slot_requires_card) {
          const unlocked = owner.city.some((c) => c.cardId === ws.second_slot_requires_card);
          maxSlots = unlocked ? 2 : 1;
        }
        if (cityCard.workers.length < maxSlots) {
          actions.push({
            type: ActionType.PLACE_WORKER_CARD,
            playerId,
            ownerPlayerId: owner.playerId,
            cardInstanceId: cityCard.instanceId,
            cardId: cityCard.cardId,
          });
        }
      }
    }
  }

  // Bei aktivem Forsthüter-Bonus-Zug sind ausschließlich Arbeiter-Einsatzaktionen an einem ANDEREN Ort erlaubt
  if (state.rangerBonusTurn === playerId) {
    const ex = state.rangerExcludedFrom;
    if (!ex) return actions;
    return actions.filter((a) => {
      if (ex.zone === "basic" && a.type === ActionType.PLACE_WORKER_BASIC && a.locationId === ex.locationId) {
        return false;
      }
      if (ex.zone === "forest" && a.type === ActionType.PLACE_WORKER_FOREST && a.forestCardId === ex.forestCardId) {
        return false;
      }
      if (ex.zone === "haven" && a.type === ActionType.PLACE_WORKER_HAVEN) {
        return false;
      }
      if (
        ex.zone === "card" &&
        a.type === ActionType.PLACE_WORKER_CARD &&
        a.ownerPlayerId === ex.ownerPlayerId &&
        a.cardInstanceId === ex.cardInstanceId
      ) {
        return false;
      }
      return true;
    });
  }

  // 2) Karte ausspielen (Hand oder Wiese) inkl. Verwaltungs-Ausspielvorteile (Kran, Schankwirt, Schöffin, Kerker)
  const hasInnkeeper = player.city.some((c) => c.cardId === "critter_gastwirt");
  const hasCrane = player.city.some((c) => c.cardId === "construction_kran");
  const hasJudge = player.city.some((c) => c.cardId === "critter_richterin");
  const dungeonCard = player.city.find((c) => c.cardId === "construction_verlies");
  const hasRangerInCity = player.city.some((c) => c.cardId === "critter_waldlaeufer");
  const canUseDungeon = Boolean(dungeonCard && dungeonCard.tuckedCards.length < (hasRangerInCity ? 2 : 1));

  // Wähle für den Kerker das strategisch verzichtbarste Wesen der eigenen Stadt (niedrigste Punkte, keine Wohlstandskarte)
  let bestDungeonPrisonerId = null;
  if (canUseDungeon) {
    let worstScore = Infinity;
    for (const c of player.city) {
      const cd = catalog.cardsById.get(c.cardId);
      if (cd?.category !== "critter") continue;
      if (dungeonCard.tuckedCards.length === 1 && c.cardId === "critter_waldlaeufer") continue;
      const val =
        (cd.points ?? 0) * 3 +
        (cd.card_type === "Wohlstandskarte" ? 10 : 0) +
        (c.pointTokens ?? 0) * 3 +
        (cd.card_type === "Verwaltungskarte" && player.season !== Season.AUTUMN ? 5 : 0);
      if (val < worstScore) {
        worstScore = val;
        bestDungeonPrisonerId = c.instanceId;
      }
    }
  }

  /** Berechnet optimale −3 Rabatt-Zuteilung (fehlende Ressourcen zuerst, dann Kiesel > Beeren > Harz > Zweige). */
  const computeDiscountAlloc = (cost, maxDisc) => {
    const alloc = { zweige: 0, harz: 0, kiesel: 0, beeren: 0 };
    let left = maxDisc;
    const prioOrder = ["kiesel", "beeren", "harz", "zweige"];
    for (const r of prioOrder) {
      const need = cost?.[r] ?? 0;
      const have = player.resources[r] ?? 0;
      const use = Math.min(left, Math.max(0, need - have));
      alloc[r] += use;
      left -= use;
    }
    for (const r of prioOrder) {
      const rem = Math.max(0, (cost?.[r] ?? 0) - alloc[r]);
      const use = Math.min(left, rem);
      alloc[r] += use;
      left -= use;
    }
    const affordable = ALL_RESOURCES.every(
      (r) => (player.resources[r] ?? 0) >= Math.max(0, (cost?.[r] ?? 0) - alloc[r]),
    );
    return { alloc, affordable };
  };

  /** @param {"hand" | "meadow"} source @param {CardInstance[]} list */
  const collectPlayable = (source, list) => {
    for (const inst of list) {
      const def = catalog.cardsById.get(inst.cardId);
      if (!def) continue;
      if (def.unique && def.id !== "critter_narr" && player.city.some((c) => c.cardId === def.id)) continue;

      const fitsNormally =
        def.id === "critter_narr"
          ? state.players.some((p) => p.playerId !== playerId && canAddCardToCity(p.city, def))
          : def.id === "construction_ruine"
            ? player.city.some((c) => catalog.cardsById.get(c.cardId)?.category === "construction")
            : canAddCardToCity(player.city, def);
      const canPayDirect = fitsNormally && hasResources(player.resources, def.cost);

      if (canPayDirect) {
        actions.push({
          type: ActionType.PLAY_CARD,
          playerId,
          source,
          instanceId: inst.instanceId,
          paymentMode: "resources",
        });
      }

      if (fitsNormally) {
        const freeHosts = findFreePairingConstructions(player.city, def);
        for (const host of freeHosts) {
          actions.push({
            type: ActionType.PLAY_CARD,
            playerId,
            source,
            instanceId: inst.instanceId,
            paymentMode: "occupied_token",
            pairedConstructionInstanceId: host.instanceId,
          });
        }
      }

      // Ausspiel-Vorteile (Kran, Schankwirt, Kerker machen selbst 1 Stadtplatz frei -> auch bei 15/15!)
      const totalCost = ALL_RESOURCES.reduce((s, r) => s + (def.cost?.[r] ?? 0), 0);
      if (totalCost > 0 && def.id !== "critter_narr" && def.id !== "construction_ruine") {
        if (hasInnkeeper && def.category === "critter") {
          const { alloc, affordable } = computeDiscountAlloc(def.cost, 3);
          if (affordable) {
            actions.push({
              type: ActionType.PLAY_CARD,
              playerId,
              source,
              instanceId: inst.instanceId,
              paymentMode: "resources",
              playAbility: { type: "innkeeper", discountAllocation: alloc },
            });
          }
        }
        if (hasCrane && def.category === "construction") {
          const { alloc, affordable } = computeDiscountAlloc(def.cost, 3);
          if (affordable) {
            actions.push({
              type: ActionType.PLAY_CARD,
              playerId,
              source,
              instanceId: inst.instanceId,
              paymentMode: "resources",
              playAbility: { type: "crane", discountAllocation: alloc },
            });
          }
        }
        if (bestDungeonPrisonerId) {
          const { alloc, affordable } = computeDiscountAlloc(def.cost, 3);
          if (affordable) {
            actions.push({
              type: ActionType.PLAY_CARD,
              playerId,
              source,
              instanceId: inst.instanceId,
              paymentMode: "resources",
              playAbility: {
                type: "dungeon",
                prisonerInstanceId: bestDungeonPrisonerId,
                discountAllocation: alloc,
              },
            });
          }
        }
        if (hasJudge && fitsNormally && !canPayDirect) {
          let missingRes = null;
          let missingTotal = 0;
          for (const r of ALL_RESOURCES) {
            const diff = (def.cost?.[r] ?? 0) - (player.resources[r] ?? 0);
            if (diff > 0) {
              missingRes = r;
              missingTotal += diff;
            }
          }
          if (missingTotal === 1 && missingRes) {
            // Finde Ressource mit größtem Überschuss zum Tauschen
            let bestWith = null;
            let bestSurplus = 0;
            for (const r of ALL_RESOURCES) {
              if (r === missingRes) continue;
              const surp = (player.resources[r] ?? 0) - (def.cost?.[r] ?? 0);
              if (surp > bestSurplus) {
                bestSurplus = surp;
                bestWith = r;
              }
            }
            if (bestWith) {
              actions.push({
                type: ActionType.PLAY_CARD,
                playerId,
                source,
                instanceId: inst.instanceId,
                paymentMode: "resources",
                playAbility: { type: "judge", replaceResource: missingRes, withResource: bestWith },
              });
            }
          }
        }
      }
    }
  };

  collectPlayable("hand", player.hand);
  collectPlayable("meadow", state.meadow);

  // 3) Auf nächste Jahreszeit vorbereiten ODER im Herbst passen
  if (player.season !== Season.AUTUMN) {
    actions.push({ type: ActionType.PREPARE_FOR_SEASON, playerId });
  } else {
    actions.push({ type: ActionType.PASS, playerId });
  }

  return actions;
}

/**
 * Wendet eine Aktion deterministisch an und liefert `{ state, events }`,
 * ohne `prevState` zu mutieren.
 * @param {GameState} prevState
 * @param {Record<string, any>} action
 * @param {Readonly<CardCatalog>} [catalog]
 * @returns {{ state: GameState, events: GameEvent[] }}
 */
export function applyAction(prevState, action, catalog = loadCatalogFromDisk()) {
  if (prevState.phase !== GamePhase.PLAYING) {
    throw new Error(`Spiel ist bereits beendet (Phase: "${prevState.phase}").`);
  }
  if (!action || typeof action !== "object") {
    throw new TypeError("Aktion muss ein Objekt sein.");
  }

  const expectedPlayer =
    prevState.pendingChoice !== null ? prevState.pendingChoice.playerId : prevState.currentPlayer;
  if (action.playerId !== expectedPlayer) {
    throw new Error(
      `Spieler ${action.playerId} ist nicht am Zug (aktuell: ${expectedPlayer}).`,
    );
  }

  const state = cloneState(prevState);
  const rng = createRngFromState(state.rngState);
  const playerId = expectedPlayer;
  const player = state.players[playerId];
  /** @type {GameEvent[]} */
  const events = [];
  const effectHelpers = {
    drawCardsForPlayer,
    addResources,
    spendResources,
    discardHandCards,
    refillMeadow,
    addCardInstanceToCityAndTrigger,
    recallSingleWorker,
  };

  if (state.pendingChoice !== null) {
    if (action.type !== ActionType.RESOLVE_CHOICE) {
      throw new Error(
        `Offene Entscheidung (${state.pendingChoice.type}) muss zuerst per "${ActionType.RESOLVE_CHOICE}" aufgelöst werden.`,
      );
    }
    resolvePendingChoice(state, action, catalog, rng, effectHelpers, events);
    state.rngState = rng.getState();
    if (state.pendingChoice === null && state.rangerBonusTurn !== state.currentPlayer) {
      advanceTurnOrEndGame(state, catalog, events);
    }
    return { state, events };
  }

  // Forsthüter-Bonus-Zug: Ursprungsort darf nicht erneut gewählt werden
  if (state.rangerBonusTurn === playerId && state.rangerExcludedFrom) {
    const ex = state.rangerExcludedFrom;
    const sameSpot =
      (ex.zone === "basic" && action.type === ActionType.PLACE_WORKER_BASIC && action.locationId === ex.locationId) ||
      (ex.zone === "forest" && action.type === ActionType.PLACE_WORKER_FOREST && action.forestCardId === ex.forestCardId) ||
      (ex.zone === "haven" && action.type === ActionType.PLACE_WORKER_HAVEN) ||
      (ex.zone === "card" &&
        action.type === ActionType.PLACE_WORKER_CARD &&
        action.ownerPlayerId === ex.ownerPlayerId &&
        action.cardInstanceId === ex.cardInstanceId);
    if (sameSpot) {
      throw new Error("Forsthüter: Der Arbeiter muss an einen anderen Ort umgesetzt werden.");
    }
  }

  switch (action.type) {
    case ActionType.PLACE_WORKER_BASIC: {
      if (player.availableWorkers <= 0) {
        throw new Error("Kein freier Arbeiter verfügbar.");
      }
      const loc = BASIC_LOCATIONS_BY_ID.get(action.locationId);
      if (!loc) {
        throw new Error(`Unbekannter Einfacher Ort: "${action.locationId}".`);
      }
      const occupied = state.board.basicLocations[loc.id];
      if (!loc.shared && occupied.length > 0) {
        throw new Error(`Individueller Ort "${loc.name}" ist bereits besetzt.`);
      }

      player.availableWorkers -= 1;
      occupied.push(playerId);
      executeBasicLocationEffect(state, playerId, loc.id, rng, events);

      events.push({
        type: EventType.WORKER_PLACED,
        payload: { playerId, zone: "basic", locationId: loc.id },
      });
      break;
    }

    case ActionType.PLACE_WORKER_FOREST: {
      if (player.availableWorkers <= 0) {
        throw new Error("Kein freier Arbeiter verfügbar.");
      }
      const fl = state.board.forestLocations.find((f) => f.cardId === action.forestCardId);
      if (!fl) {
        throw new Error(`Waldkarte "${action.forestCardId}" liegt in dieser Partie nicht aus.`);
      }
      if (fl.workers.includes(playerId)) {
        throw new Error("Es dürfen nie 2 eigene Arbeiter auf derselben Waldkarte stehen.");
      }
      if (fl.workers.length >= fl.maxSlots) {
        throw new Error(`Waldkarte "${fl.cardId}" hat keinen freien Platz mehr.`);
      }

      player.availableWorkers -= 1;
      fl.workers.push(playerId);
      executeForestLocationEffect(state, playerId, fl.cardId, action, rng, events);
      drainEffectQueue(state, catalog, rng, effectHelpers, events);

      events.push({
        type: EventType.WORKER_PLACED,
        payload: { playerId, zone: "forest", forestCardId: fl.cardId },
      });
      break;
    }

    case ActionType.PLACE_WORKER_CARD: {
      if (player.availableWorkers <= 0) {
        throw new Error("Kein freier Arbeiter verfügbar.");
      }
      const ownerId = action.ownerPlayerId ?? playerId;
      const owner = state.players[ownerId];
      const cityCard = owner?.city.find((c) => c.instanceId === action.cardInstanceId);
      if (!cityCard) {
        throw new Error(`Zielkarte "${action.cardInstanceId}" nicht in Stadt von Spieler ${ownerId} gefunden.`);
      }
      const def = catalog.cardsById.get(cityCard.cardId);
      const ws = def?.effect_definition?.worker_slots;
      if (!ws) {
        throw new Error(`Karte "${def?.name}" besitzt keinen Arbeitsort.`);
      }
      const isOwn = ownerId === playerId;
      if (!isOwn && !ws.open_to_opponents) {
        throw new Error(`Zielkarte "${def.name}" ist nicht für fremde Arbeiter offen.`);
      }
      let maxSlots = ws.count ?? 1;
      if (ws.second_slot_requires_card) {
        maxSlots = owner.city.some((c) => c.cardId === ws.second_slot_requires_card) ? 2 : 1;
      }
      if (cityCard.workers.length >= maxSlots) {
        throw new Error(`Alle Arbeitsplätze auf "${def.name}" sind bereits besetzt.`);
      }

      player.availableWorkers -= 1;
      cityCard.workers.push({ playerId, permanent: Boolean(ws.workers_stay_permanently) });
      if (!isOwn && ws.owner_reward_when_opponent_visits?.point_tokens) {
        owner.pointTokens += ws.owner_reward_when_opponent_visits.point_tokens;
      }

      switch (cityCard.cardId) {
        case "construction_lager": {
          addResources(player, cityCard.storedResources);
          cityCard.storedResources = createEmptyResources();
          break;
        }
        case "critter_koenigin": {
          state.effectQueue.push({
            kind: "choice",
            choice: {
              type: ChoiceType.QUEEN_FREE_PLAY,
              playerId,
              sourceCardId: cityCard.cardId,
            },
          });
          break;
        }
        case "construction_ausguck": {
          const copy = action.copyTarget;
          if (!copy) throw new Error("Ausguck benötigt copyTarget ({ zone: 'basic'|'forest', ... }).");
          if (copy.zone === "basic") {
            executeBasicLocationEffect(state, playerId, copy.locationId, rng, events);
          } else if (copy.zone === "forest") {
            const exists = state.board.forestLocations.some((f) => f.cardId === copy.forestCardId);
            if (!exists) throw new Error(`Waldkarte "${copy.forestCardId}" liegt nicht aus.`);
            executeForestLocationEffect(state, playerId, copy.forestCardId, copy, rng, events);
          } else {
            throw new Error(`Ausguck darf nur Einfache Orte oder Waldorte kopieren.`);
          }
          break;
        }
        case "construction_friedhof": {
          const pileName = action.pile === "discard" ? "discard" : "deck";
          const pile = pileName === "discard" ? state.discardPile : state.drawPile;
          const revealed = [];
          for (let i = 0; i < 4; i += 1) {
            const c = pile.pop();
            if (!c) break;
            revealed.push(c);
          }
          if (revealed.length > 0) {
            state.effectQueue.push({
              kind: "choice",
              choice: {
                type: ChoiceType.PLAY_ONE_OF_REVEALED,
                playerId,
                sourceCardId: cityCard.cardId,
                revealedCards: revealed,
                maxPrintedPoints: null,
              },
            });
          }
          break;
        }
        case "construction_gasthaus": {
          state.effectQueue.push({
            kind: "choice",
            choice: {
              type: ChoiceType.INN_DISCOUNT_PLAY,
              playerId,
              sourceCardId: cityCard.cardId,
            },
          });
          break;
        }
        case "construction_kapelle": {
          cityCard.pointTokens += 1;
          drawCardsForPlayer(state, playerId, cityCard.pointTokens * 2, rng, events);
          break;
        }
        case "construction_kloster": {
          const give = /** @type {string[]} */ (action.giveResources ?? []);
          if (give.length !== 2 || give.some((r) => !ALL_RESOURCES.includes(r))) {
            throw new Error("Kloster erfordert genau 2 abzugebende Ressourcen.");
          }
          /** @type {Record<string, number>} */
          const cost = {};
          for (const r of give) cost[r] = (cost[r] ?? 0) + 1;
          spendResources(player, cost);
          const activeOpps = state.players
            .filter((p) => p.playerId !== playerId && !p.passed)
            .map((p) => p.playerId);
          if (activeOpps.length > 0) {
            const target = action.targetPlayerId ?? activeOpps[0];
            if (!activeOpps.includes(target)) throw new Error(`Ungültiger Zielspieler: ${target}.`);
            for (const r of give) addResources(state.players[target], { [r]: 1 });
          }
          player.pointTokens += 4;
          break;
        }
        case "construction_post": {
          state.effectQueue.push({
            kind: "choice",
            choice: {
              type: ChoiceType.POST_OFFICE_EXCHANGE,
              playerId,
              sourceCardId: cityCard.cardId,
            },
          });
          break;
        }
        case "construction_universitaet": {
          if (player.city.length <= 1) {
            throw new Error("Universität benötigt eine andere Karte in deiner Stadt zum Abwerfen.");
          }
          state.effectQueue.push({
            kind: "choice",
            choice: {
              type: ChoiceType.UNIVERSITY_DISCARD,
              playerId,
              sourceCardId: cityCard.cardId,
              sourceInstanceId: cityCard.instanceId,
            },
          });
          break;
        }
        default:
          throw new Error(`Zielkarte "${cityCard.cardId}" hat keinen definierten Effekt.`);
      }

      drainEffectQueue(state, catalog, rng, effectHelpers, events);
      events.push({
        type: EventType.WORKER_PLACED,
        payload: { playerId, zone: "card", ownerPlayerId: ownerId, cardId: cityCard.cardId },
      });
      break;
    }

    case ActionType.PLACE_WORKER_HAVEN: {
      if (player.availableWorkers <= 0) {
        throw new Error("Kein freier Arbeiter verfügbar.");
      }
      const discardIds = /** @type {string[]} */ (action.discardInstanceIds ?? []);
      const chosenResources = /** @type {string[]} */ (action.chosenResources ?? []);
      const expectedGain = Math.floor(discardIds.length / 2);
      if (chosenResources.length !== expectedGain) {
        throw new Error(
          `Zuflucht: Bei ${discardIds.length} abgeworfenen Karten müssen genau ${expectedGain} Ressourcen gewählt werden.`,
        );
      }
      if (chosenResources.some((r) => !ALL_RESOURCES.includes(r))) {
        throw new Error("Ungültige Ressource in chosenResources.");
      }

      player.availableWorkers -= 1;
      state.board.havenWorkers.push(playerId);
      discardHandCards(state, player, discardIds);
      for (const r of chosenResources) {
        addResources(player, { [r]: 1 });
      }

      events.push({
        type: EventType.WORKER_PLACED,
        payload: {
          playerId,
          zone: "haven",
          discardedCount: discardIds.length,
          gainedResources: chosenResources,
        },
      });
      break;
    }

    case ActionType.PLACE_WORKER_JOURNEY: {
      if (player.availableWorkers <= 0) {
        throw new Error("Kein freier Arbeiter verfügbar.");
      }
      if (player.season !== Season.AUTUMN) {
        throw new Error("Reiseorte sind nur im Herbst verfügbar.");
      }
      const jLoc = JOURNEY_LOCATIONS_BY_ID.get(action.journeyId);
      if (!jLoc) {
        throw new Error(`Unbekannter Reiseort: "${action.journeyId}".`);
      }
      const occupied = state.board.journeyLocations[jLoc.id];
      if (!jLoc.shared && occupied.length > 0) {
        throw new Error(`Reiseort "${jLoc.id}" ist bereits besetzt.`);
      }
      const discardIds = /** @type {string[]} */ (action.discardInstanceIds ?? []);
      if (discardIds.length !== jLoc.discardCount) {
        throw new Error(
          `Reiseort "${jLoc.id}" erfordert exakt ${jLoc.discardCount} abgeworfene Handkarten.`,
        );
      }

      player.availableWorkers -= 1;
      occupied.push(playerId);
      discardHandCards(state, player, discardIds);

      events.push({
        type: EventType.WORKER_PLACED,
        payload: { playerId, zone: "journey", journeyId: jLoc.id, points: jLoc.points },
      });
      break;
    }

    case ActionType.CLAIM_BASIC_EVENT: {
      if (player.availableWorkers <= 0) {
        throw new Error("Kein freier Arbeiter verfügbar.");
      }
      const evDef = catalog.basicEventsById.get(action.eventId);
      const slot = state.board.basicEvents[action.eventId];
      if (!evDef || !slot) {
        throw new Error(`Unbekanntes Einfaches Ereignis: "${action.eventId}".`);
      }
      if (slot.claimedBy !== null) {
        throw new Error(`Ereignis "${evDef.name}" wurde bereits erledigt.`);
      }
      if (!meetsBasicEventRequirement(player, evDef, catalog)) {
        throw new Error(`Bedingung für Ereignis "${evDef.name}" nicht erfüllt.`);
      }

      player.availableWorkers -= 1;
      slot.claimedBy = playerId;
      slot.workerPlayerId = playerId;
      player.basicEventsClaimed.push(evDef.id);

      events.push({
        type: EventType.BASIC_EVENT_CLAIMED,
        payload: { playerId, eventId: evDef.id, points: evDef.points },
      });
      break;
    }

    case ActionType.CLAIM_SPECIAL_EVENT: {
      if (player.availableWorkers <= 0) {
        throw new Error("Kein freier Arbeiter verfügbar.");
      }
      const evDef = catalog.specialEventsById.get(action.eventId);
      const slot = state.board.specialEvents[action.eventId];
      if (!evDef || !slot) {
        throw new Error(`Besonderes Ereignis "${action.eventId}" liegt in dieser Partie nicht aus.`);
      }
      if (slot.claimedBy !== null) {
        throw new Error(`Ereignis "${evDef.name}" wurde bereits erledigt.`);
      }
      if (!meetsSpecialEventRequirement(player, evDef, catalog)) {
        throw new Error(`Voraussetzung für Besonderes Ereignis "${evDef.name}" nicht erfüllt.`);
      }

      player.availableWorkers -= 1;
      slot.claimedBy = playerId;
      slot.workerPlayerId = playerId;
      player.specialEventsClaimed.push(evDef.id);

      executeSpecialEventClaim(
        state,
        playerId,
        evDef.id,
        action,
        catalog,
        rng,
        effectHelpers,
        events,
      );
      drainEffectQueue(state, catalog, rng, effectHelpers, events);

      events.push({
        type: EventType.SPECIAL_EVENT_CLAIMED,
        payload: { playerId, eventId: evDef.id },
      });
      break;
    }

    case ActionType.PLAY_CARD: {
      const source = action.source;
      if (source !== "hand" && source !== "meadow") {
        throw new Error(`Ungültige Kartenquelle: "${source}".`);
      }
      const sourceList = source === "hand" ? player.hand : state.meadow;
      const cardIdx = sourceList.findIndex((c) => c.instanceId === action.instanceId);
      if (cardIdx === -1) {
        throw new Error(`Karte "${action.instanceId}" nicht in "${source}" gefunden.`);
      }
      const inst = sourceList[cardIdx];
      const def = catalog.cardsById.get(inst.cardId);
      if (!def) {
        throw new Error(`Unbekannte Karten-ID im Katalog: "${inst.cardId}".`);
      }

      // Sonderfall Narr: landet in fremder Stadt (auch wenn Gegner gepasst hat)
      const isFool = inst.cardId === "critter_narr";
      let targetOwnerId = playerId;
      const freesCitySlot =
        action.paymentMode === "resources" &&
        (action.playAbility?.type === "dungeon" ||
          action.playAbility?.type === "crane" ||
          action.playAbility?.type === "innkeeper");

      if (isFool) {
        const oppId = action.targetOpponentId;
        if (
          !Number.isInteger(oppId) ||
          oppId < 0 ||
          oppId >= state.numPlayers ||
          oppId === playerId
        ) {
          throw new Error("Narr erfordert einen gültigen targetOpponentId.");
        }
        if (!canAddCardToCity(state.players[oppId].city, def)) {
          throw new Error(`Narr passt nicht in die Stadt von Spieler ${oppId}.`);
        }
        targetOwnerId = oppId;
      } else {
        if (inst.cardId === "construction_ruine") {
          const hasOtherConstruction = player.city.some(
            (c) => catalog.cardsById.get(c.cardId)?.category === "construction",
          );
          if (!hasOtherConstruction) {
            throw new Error("Ruine darf nicht gespielt werden, wenn kein anderes Bauwerk ausliegt.");
          }
        } else if (!freesCitySlot && !canAddCardToCity(player.city, def)) {
          throw new Error(
            `Karte "${def.name}" kann nicht in die Stadt gelegt werden (Limitierung/Platz).`,
          );
        }
      }

      if (action.paymentMode === "occupied_token") {
        if (action.playAbility) {
          throw new Error("Besetzt-Marker darf nicht mit einem Ausspiel-Vorteil kombiniert werden.");
        }
        const host = findFreePairingConstructions(player.city, def).find(
          (c) => c.instanceId === action.pairedConstructionInstanceId,
        );
        if (!host) {
          throw new Error(
            `Kein passendes freies Bauwerk ("${action.pairedConstructionInstanceId}") für kostenloses Wesen "${def.name}".`,
          );
        }
        host.occupiedToken = true;
      } else if (action.paymentMode === "resources") {
        const finalCost = resolvePlayAbilityCost(state, player, def, action, catalog);
        if (freesCitySlot && !isFool && inst.cardId !== "construction_ruine") {
          if (!canAddCardToCity(player.city, def)) {
            throw new Error(
              `Karte "${def.name}" kann nicht in die Stadt gelegt werden (Limitierung/Platz).`,
            );
          }
        }
        spendResources(player, finalCost);

        // Sonderregel Hirtin (Eichental-Katalog S. 6): Gezahlte Ressourcen gehen an 1 andere Person!
        if (inst.cardId === "critter_hirtin") {
          const activeOpps = state.players
            .filter((p) => p.playerId !== playerId && !p.passed)
            .map((p) => p.playerId);
          if (activeOpps.length > 0) {
            const receiver = action.payToOpponentId ?? activeOpps[0];
            if (!activeOpps.includes(receiver)) {
              throw new Error(`Ungültiger Empfänger für Hirtin-Kosten: ${receiver}.`);
            }
            addResources(state.players[receiver], finalCost);
          }
        }
      } else {
        throw new Error(`Ungültiger paymentMode: "${action.paymentMode}".`);
      }

      if (source === "meadow") {
        /** @type {any[]} */ (state.meadow)[cardIdx] = null;
        refillMeadow(state, rng, events);
      } else {
        sourceList.splice(cardIdx, 1);
      }

      events.push({
        type: EventType.CARD_PLAYED,
        payload: {
          playerId,
          targetOwnerId,
          source,
          instanceId: inst.instanceId,
          cardId: inst.cardId,
          paymentMode: action.paymentMode,
        },
      });

      if (isFool) {
        // Narr löst keine Effekte in der eigenen Stadt aus
        state.players[targetOwnerId].city.push({
          instanceId: inst.instanceId,
          cardId: inst.cardId,
          occupiedToken: false,
          pointTokens: 0,
          storedResources: createEmptyResources(),
          tuckedCards: [],
          workers: [],
        });
      } else {
        addCardInstanceToCityAndTrigger(state, playerId, inst, catalog, rng, events, action);
        drainEffectQueue(state, catalog, rng, effectHelpers, events);
      }
      break;
    }

    case ActionType.PREPARE_FOR_SEASON: {
      const seasonIdx = SEASON_ORDER.indexOf(player.season);
      if (seasonIdx === -1 || seasonIdx >= SEASON_ORDER.length - 1) {
        throw new Error("Im Herbst gibt es keine nächste Jahreszeit — nutze PASS.");
      }

      // Uhrenturm: optional unmittelbar vor Jahreszeitenwechsel 1 Punkte-Marker abwerfen,
      // um einen besetzten Einfachen Ort oder Waldort erneut zu aktivieren.
      if (action.clockTowerReactivate) {
        const tower = player.city.find((c) => c.cardId === "construction_uhrenturm");
        if (!tower || tower.pointTokens < 1) {
          throw new Error("Uhrenturm hat keinen Punkte-Marker mehr verfügbar.");
        }
        const target = action.clockTowerReactivate;
        if (target.zone === "basic") {
          const occ = state.board.basicLocations[target.locationId];
          if (!occ || !occ.includes(playerId)) {
            throw new Error("Uhrenturm: Du hast keinen Arbeiter an diesem Einfachen Ort.");
          }
          tower.pointTokens -= 1;
          executeBasicLocationEffect(state, playerId, target.locationId, rng, events);
        } else if (target.zone === "forest") {
          const fl = state.board.forestLocations.find((f) => f.cardId === target.forestCardId);
          if (!fl || !fl.workers.includes(playerId)) {
            throw new Error("Uhrenturm: Du hast keinen Arbeiter an diesem Waldort.");
          }
          tower.pointTokens -= 1;
          executeForestLocationEffect(state, playerId, fl.cardId, target, rng, events);
        } else {
          throw new Error("Uhrenturm darf nur Einfache Orte oder Waldorte erneut ausführen.");
        }
      }

      const nextSeason = SEASON_ORDER[seasonIdx + 1];
      recallNonPermanentWorkers(state, playerId);
      const gainedWorkers = SEASON_WORKER_GAIN[nextSeason];
      player.totalWorkers += gainedWorkers;
      player.availableWorkers += gainedWorkers;
      player.season = nextSeason;

      if (nextSeason === Season.SUMMER) {
        const meadowIds = /** @type {string[]} */ (action.meadowInstanceIds ?? []);
        if (meadowIds.length > 2) {
          throw new Error("Im Sommer dürfen höchstens 2 Karten von der Wiese genommen werden.");
        }
        const seen = new Set();
        for (const id of meadowIds) {
          if (seen.has(id)) throw new Error(`Wiesenkarte "${id}" doppelt gewählt.`);
          seen.add(id);
          if (player.hand.length >= HAND_LIMIT) {
            throw new Error("Handkartenlimit (8) überschritten.");
          }
          const idx = state.meadow.findIndex((c) => c && c.instanceId === id);
          if (idx === -1) {
            throw new Error(`Wiesenkarte "${id}" nicht auf der Wiese vorhanden.`);
          }
          const taken = state.meadow[idx];
          /** @type {any[]} */ (state.meadow)[idx] = null;
          player.hand.push(taken);
        }
        if (meadowIds.length > 0) {
          refillMeadow(state, rng, events);
        }
      }

      events.push({
        type: EventType.SEASON_CHANGED,
        payload: { playerId, newSeason: nextSeason, gainedWorkers },
      });

      if (nextSeason === Season.SPRING || nextSeason === Season.AUTUMN) {
        enqueueAllCityProductionEffects(state, playerId, catalog);
        drainEffectQueue(state, catalog, rng, effectHelpers, events);
      }
      break;
    }

    case ActionType.PASS: {
      if (player.season !== Season.AUTUMN) {
        throw new Error("Passen (Spielende für dich) ist erst im Herbst erlaubt.");
      }
      player.passed = true;
      events.push({
        type: EventType.PLAYER_PASSED,
        payload: { playerId },
      });
      break;
    }

    default:
      throw new Error(`Unbekannter Aktionstyp: "${action.type}".`);
  }

  // Forsthüter-Bonus-Zug ist nach dem Einsetzen des zurückgenommenen Arbeiters verbraucht
  if (state.rangerBonusTurn === playerId) {
    state.rangerBonusTurn = null;
    state.rangerExcludedFrom = null;
  }

  state.rngState = rng.getState();
  if (state.pendingChoice === null && state.rangerBonusTurn !== state.currentPlayer) {
    advanceTurnOrEndGame(state, catalog, events);
  }
  return { state, events };
}
