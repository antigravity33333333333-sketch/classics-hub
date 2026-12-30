// @ts-check
/**
 * Stufe 4A: Faire Zustands-Rekonstruktion (Determinization) & Zustandsbewertung V(s).
 *
 * - `reconstructSimulationState(obs, catalog, seed)` erzeugt aus einer reinen `PlayerObservation`
 *   einen gültigen `GameState` ohne versteckte Informationen (unbekannte Karten in Deck/Ablage/Gegnerhand
 *   werden zufällig aus den verbleibenden physischen Karten des 128er-Decks bestimmt).
 * - `extractStateFeatures(state, playerId, catalog)` extrahiert 26 normalisierte Zustandsmerkmale ψ(s).
 * - `evaluateState(state, playerId, catalog, weights)` berechnet V(s) = w · ψ(s).
 */

import { buildPhysicalDeck } from "../engine/catalog.js";
import { calculateFinalScores } from "../engine/engine.js";
import { createRng } from "../engine/rng.js";
import { getUsedCitySpaces } from "../engine/state.js";
import { ALL_RESOURCES, Season } from "../types.js";

const SEASON_IDX = {
  [Season.WINTER]: 0,
  [Season.SPRING]: 1,
  [Season.SUMMER]: 2,
  [Season.AUTUMN]: 3,
};

/**
 * 26 benannte Zustandsmerkmale ψ(s) für die Value-Funktion V(s) = w · ψ(s).
 */
export const VALUE_FEATURE_NAMES = Object.freeze([
  // 1. Echte aktuelle Siegpunkte (exakt aus calculateFinalScores)
  "score_cards",
  "score_prosperity",
  "score_tokens",
  "score_basic_events",
  "score_special_events",
  "score_journey",
  // 2. Stadt-Qualität & zukünftige Engine-Power
  "city_used_spaces",
  "prod_power_remaining",
  "gov_power_remaining",
  "dest_power_remaining",
  "free_pair_constructions",
  "free_pair_visible_now",
  // 3. Sofortige Handlungsfähigkeit (Schlüssel für 2-Zug-Kombos!)
  "playable_value_now",
  // 4. Ressourcen (skaliert nach Restzeit) & Verschwendung
  "res_zweige_eff",
  "res_harz_eff",
  "res_kiesel_eff",
  "res_beeren_eff",
  "res_late_waste",
  // 5. Handkarten
  "hand_count",
  "hand_quality",
  // 6. Arbeiter & Saison-Tempo
  "available_workers",
  "remaining_total_worker_turns",
  "season_progress",
  // 7. Ereignis-Fortschritt
  "basic_event_progress",
  "special_event_progress",
  // 8. Relativer Vorsprung gegenüber bestem Gegner
  "opp_points_diff",
  // 9. Erweiterte Stadt-Struktur & Ereignis-Chancen (v6 / ResNet-MLP)
  "city_unique_constructions",
  "city_common_constructions",
  "city_unique_critters",
  "city_common_critters",
  "city_prosperity_cards",
  "city_farms",
  "city_space_left",
  "can_claim_basic_event_now",
  "can_claim_special_event_now",
  "hand_discard_fodder",
  // 10. Stadt-Qualität, Langzeit-Planung & Gegner-Druck (v7 "Schwer")
  "avg_pts_per_city_space",
  "low_value_city_bloat",
  "high_value_card_reachable_1step",
  "prosperity_synergy_potential",
  "event_denial_pressure",
  "autumn_worker_efficiency",
]);

/**
 * Normalisierungs-Skalen für den neuronalen MLP-Eingang (bringt jedes Feature in ca. [-1, +1]).
 */
export const VALUE_FEATURE_SCALES = Object.freeze([
  25, 12, 12, 9, 9, 10, // Scores
  15, 10, 8, 6, 4, 3, // Stadt-Engine
  8, // playable_value_now
  5, 5, 4, 5, 10, // Ressourcen
  8, 10, // Hand
  6, 15, 3, // Arbeiter & Saison
  3, 3, // Event-Fortschritt
  25, // opp_points_diff
  6, 6, 6, 6, 5, 4, 15, 3, 2, 6, // v6 Stadt-Struktur & Event-Chancen
  3, 8, 8, 8, 3, 6, // v7 Stadt-Qualität & Langzeit-Planung
]);

/**
 * Sinnvolle Startgewichte (in etwa in "Siegpunkt-Äquivalenten" skaliert).
 * Werden im Training (Antithetic NES) frei weiteroptimiert!
 */
export const DEFAULT_VALUE_WEIGHTS = Object.freeze({
  score_cards: 1.05,
  score_prosperity: 1.15,
  score_tokens: 1.05,
  score_basic_events: 1.15,
  score_special_events: 1.15,
  score_journey: 1.05,
  city_used_spaces: 0.25,
  prod_power_remaining: 1.6,
  gov_power_remaining: 1.35,
  dest_power_remaining: 0.85,
  free_pair_constructions: 1.3,
  free_pair_visible_now: 3.2,
  playable_value_now: 0.45,
  res_zweige_eff: 1.05,
  res_harz_eff: 1.3,
  res_kiesel_eff: 1.65,
  res_beeren_eff: 1.45,
  res_late_waste: -0.35,
  hand_count: 0.45,
  hand_quality: 0.35,
  available_workers: 0.4,
  remaining_total_worker_turns: 2.8,
  season_progress: -0.3,
  basic_event_progress: 1.4,
  special_event_progress: 1.5,
  opp_points_diff: 0.12,
  city_unique_constructions: 0.0,
  city_common_constructions: 0.0,
  city_unique_critters: 0.0,
  city_common_critters: 0.0,
  city_prosperity_cards: 0.0,
  city_farms: 0.0,
  city_space_left: 0.0,
  can_claim_basic_event_now: 0.0,
  can_claim_special_event_now: 0.0,
  hand_discard_fodder: 0.0,
  avg_pts_per_city_space: 0.0,
  low_value_city_bloat: 0.0,
  high_value_card_reachable_1step: 0.0,
  prosperity_synergy_potential: 0.0,
  event_denial_pressure: 0.0,
  autumn_worker_efficiency: 0.0,
});

/**
 * Konvertiert ein Gewichts-Objekt in ein `Float64Array` in der Reihenfolge von `VALUE_FEATURE_NAMES`.
 * @param {Record<string, number> | Float64Array} weights
 * @returns {Float64Array}
 */
export function valueWeightsToArray(weights) {
  if (weights instanceof Float64Array && weights.length === VALUE_FEATURE_NAMES.length) {
    return weights;
  }
  const arr = new Float64Array(VALUE_FEATURE_NAMES.length);
  for (let i = 0; i < VALUE_FEATURE_NAMES.length; i += 1) {
    const name = VALUE_FEATURE_NAMES[i];
    arr[i] = typeof weights?.[name] === "number" ? weights[name] : DEFAULT_VALUE_WEIGHTS[name] ?? 0;
  }
  return arr;
}

/**
 * Rekonstruiert einen 100 % regelkonformen `GameState` ausschließlich aus `PlayerObservation`
 * (Determinization: unbekannte Karten werden zufällig aus den fehlenden Karten des 128er-Decks befüllt).
 * @param {any} obs
 * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
 * @param {number | string} [detSeed]
 */
export function reconstructSimulationState(obs, catalog, detSeed = "det-0") {
  const rng = createRng(detSeed);
  const fullDeck = buildPhysicalDeck(catalog);

  // Alle bekannten instanceIds sammeln
  const knownIds = new Set();
  for (const c of obs.meadow) knownIds.add(c.instanceId);
  for (const p of obs.players) {
    if (p.hand) {
      for (const c of p.hand) knownIds.add(c.instanceId);
    }
    for (const c of p.city) knownIds.add(c.instanceId);
  }
  if (obs.pendingChoice?.revealedCards) {
    for (const c of obs.pendingChoice.revealedCards) knownIds.add(c.instanceId);
  }
  if (obs.pendingChoice?.drawnCards) {
    for (const c of obs.pendingChoice.drawnCards) knownIds.add(c.instanceId);
  }

  // Unbekannte physische Karten mischen und fair auf verdeckte Zonen verteilen
  const unknownPool = fullDeck.filter((c) => !knownIds.has(c.instanceId));
  rng.shuffleInPlace(unknownPool);
  const takeUnknown = (n) => {
    const out = [];
    for (let i = 0; i < n && unknownPool.length > 0; i += 1) {
      out.push(unknownPool.pop());
    }
    return out;
  };

  const players = obs.players.map((p) => {
    const hand = p.hand ? p.hand.map((c) => ({ ...c })) : takeUnknown(p.handCount);
    const city = p.city.map((c) => ({
      instanceId: c.instanceId,
      cardId: c.cardId,
      occupiedToken: c.occupiedToken,
      pointTokens: c.pointTokens,
      storedResources: { ...c.storedResources },
      tuckedCards: takeUnknown(c.tuckedCount ?? 0),
      workers: c.workers.map((w) => ({ ...w })),
    }));
    return {
      playerId: p.playerId,
      season: p.season,
      passed: p.passed,
      totalWorkers: p.totalWorkers,
      availableWorkers: p.availableWorkers,
      resources: { ...p.resources },
      pointTokens: p.pointTokens,
      hand,
      city,
      basicEventsClaimed: p.basicEventsClaimed.slice(),
      specialEventsClaimed: p.specialEventsClaimed.slice(),
    };
  });

  const specialEvents = {};
  for (const [evId, ev] of Object.entries(obs.board.specialEvents)) {
    specialEvents[evId] = {
      claimedBy: ev.claimedBy,
      workerPlayerId: ev.workerPlayerId,
      tuckedCards: takeUnknown(ev.tuckedCount ?? 0),
      storedResources: { ...ev.storedResources },
    };
  }

  const discardPile = takeUnknown(obs.discardPileCount ?? 0);
  const drawPile = unknownPool; // Rest geht in den Nachziehstapel

  return {
    numPlayers: obs.numPlayers,
    seed: String(detSeed),
    rngState: rng.getState(),
    phase: obs.phase,
    currentPlayer: obs.currentPlayer,
    turnNumber: obs.turnNumber,
    drawPile,
    discardPile,
    meadow: obs.meadow.map((c) => ({ ...c })),
    board: {
      basicLocations: Object.fromEntries(
        Object.entries(obs.board.basicLocations).map(([k, v]) => [k, v.slice()]),
      ),
      forestLocations: obs.board.forestLocations.map((fl) => ({
        cardId: fl.cardId,
        workers: fl.workers.slice(),
        maxSlots: fl.maxSlots,
      })),
      havenWorkers: obs.board.havenWorkers.slice(),
      journeyLocations: Object.fromEntries(
        Object.entries(obs.board.journeyLocations).map(([k, v]) => [k, v.slice()]),
      ),
      basicEvents: Object.fromEntries(
        Object.entries(obs.board.basicEvents).map(([k, v]) => [k, { ...v }]),
      ),
      specialEvents,
    },
    players,
    pendingChoice: obs.pendingChoice ? structuredClone(obs.pendingChoice) : null,
    effectQueue: [],
    rangerBonusTurn: obs.rangerBonusTurn ?? null,
    rangerExcludedFrom: obs.rangerExcludedFrom ?? null,
    finalScores: obs.finalScores ? structuredClone(obs.finalScores) : null,
    winners: obs.winners ? obs.winners.slice() : [],
  };
}

/**
 * Extrahiert die 26 Zustandsmerkmale ψ(s) aus einem `GameState` für `playerId`.
 * @param {any} state
 * @param {number} playerId
 * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
 * @returns {Float64Array}
 */
export function extractStateFeatures(state, playerId, catalog) {
  const f = new Float64Array(VALUE_FEATURE_NAMES.length);
  const player = state.players[playerId];
  const sIdx = SEASON_IDX[player.season] ?? 0;
  const remainingSeasons = player.passed ? 0 : 3 - sIdx; // Winter=3, Frühling=2, Sommer=1, Herbst=0
  const usedSpaces = getUsedCitySpaces(player.city);
  const cityFull = usedSpaces >= 15;

  // 1. Exakte aktuelle Punkte aus der echten Scoring-Engine
  const { scores } = calculateFinalScores(state, catalog);
  const myScore = scores.find((s) => s.playerId === playerId);
  let bestOppTotal = 0;
  for (const s of scores) {
    if (s.playerId !== playerId && s.totalPoints > bestOppTotal) {
      bestOppTotal = s.totalPoints;
    }
  }

  let i = 0;
  f[i++] = myScore?.cardPoints ?? 0;
  f[i++] = myScore?.prosperityPoints ?? 0;
  f[i++] = myScore?.tokenPoints ?? 0;
  f[i++] = myScore?.basicEventPoints ?? 0;
  f[i++] = myScore?.specialEventPoints ?? 0;
  f[i++] = myScore?.journeyPoints ?? 0;

  // 2. Stadt-Qualität & verbleibendes Engine-Potenzial
  const prodTriggersLeft = player.passed ? 0 : sIdx === 0 ? 2 : sIdx === 1 ? 1 : sIdx === 2 ? 1 : 0;
  let prodPower = 0;
  let govPower = 0;
  let destPower = 0;
  let freePairConstructions = 0;
  let freePairVisibleNow = 0;

  const visibleCards = [...player.hand, ...state.meadow];
  const visibleIds = new Set(visibleCards.map((c) => c.cardId));
  const cityIds = new Set(player.city.map((c) => c.cardId));

  for (const c of player.city) {
    const def = catalog.cardsById.get(c.cardId);
    if (!def) continue;

    if (def.card_type === "Produktionskarte") {
      const strong =
        def.id === "construction_farm" ||
        def.id === "construction_mine" ||
        def.id === "construction_harzraffinerie" ||
        def.id === "construction_boot_aus_zweigen" ||
        def.id === "construction_gemischtwarenladen";
      prodPower += (strong ? 1.25 : 0.85) * prodTriggersLeft;
    } else if (def.card_type === "Verwaltungskarte") {
      const strong =
        def.id === "construction_gericht" ||
        def.id === "critter_ladeninhaber" ||
        def.id === "critter_historiker" ||
        def.id === "critter_richterin";
      govPower += (strong ? 1.3 : 0.75) * remainingSeasons;
    } else if (def.card_type === "Zielkarte") {
      const strong = def.id === "construction_kapelle" || def.id === "construction_kloster";
      destPower += (strong ? 1.2 : 0.65) * (remainingSeasons + (player.availableWorkers > 0 ? 0.5 : 0));
    }

    if (def.category === "construction" && def.paired_with && !c.occupiedToken && !cityFull) {
      if (def.paired_with === "any_critter") {
        freePairConstructions += 1;
        if (visibleCards.some((vc) => catalog.cardsById.get(vc.cardId)?.category === "critter")) {
          freePairVisibleNow += 1;
        }
      } else if (!cityIds.has(def.paired_with)) {
        freePairConstructions += 1;
        if (visibleIds.has(def.paired_with)) {
          freePairVisibleNow += 1;
        }
      }
    }
  }

  f[i++] = usedSpaces;
  f[i++] = prodPower;
  f[i++] = govPower;
  f[i++] = destPower;
  f[i++] = freePairConstructions;
  f[i++] = freePairVisibleNow;

  // 3. Sofort spielbare starke Karten (mit aktuellen Ressourcen / freien Paarungen!)
  let playableVal = 0;
  if (!player.passed && !cityFull) {
    for (const vc of visibleCards) {
      const def = catalog.cardsById.get(vc.cardId);
      if (!def || def.id === "construction_ruine") continue;
      if (def.unique && cityIds.has(def.id)) continue;
      const canPay = ALL_RESOURCES.every((r) => (player.resources[r] ?? 0) >= (def.cost?.[r] ?? 0));
      if (canPay) {
        const pts = Math.max(0.5, def.points ?? 0);
        const typeBonus =
          def.card_type === "Wohlstandskarte"
            ? 2.5
            : def.card_type === "Produktionskarte" && sIdx <= 1
              ? 2.0
              : 0;
        playableVal = Math.max(playableVal, pts + typeBonus);
      }
    }
  }
  f[i++] = playableVal;

  // 4. Ressourcen (skaliert nach Nutzbarkeit in Restzeit) & späte Verschwendung
  const totalRes =
    (player.resources.zweige ?? 0) +
    (player.resources.harz ?? 0) +
    (player.resources.kiesel ?? 0) +
    (player.resources.beeren ?? 0);

  const canSpendFactor = player.passed
    ? 0
    : cityFull
      ? 0.08
      : sIdx === 3
        ? player.availableWorkers <= 1
          ? 0.35
          : 0.65
        : 1.0;

  // Abnehmender Grenznutzen oberhalb von 4 pro Sorte
  const capRes = (n) => Math.min(n, 4) + Math.max(0, n - 4) * 0.25;
  f[i++] = capRes(player.resources.zweige ?? 0) * canSpendFactor;
  f[i++] = capRes(player.resources.harz ?? 0) * canSpendFactor;
  f[i++] = capRes(player.resources.kiesel ?? 0) * canSpendFactor;
  f[i++] = capRes(player.resources.beeren ?? 0) * canSpendFactor;

  const lateWaste = player.passed || cityFull || (sIdx === 3 && player.availableWorkers <= 1) ? totalRes : 0;
  f[i++] = lateWaste;

  // 5. Handkarten (im Herbst sind Handkarten für Besuchsorte sogar besonders wertvoll!)
  const handValFactor = player.passed ? 0 : sIdx === 3 ? 0.85 : 1.0;
  let handQuality = 0;
  if (!player.passed) {
    for (const hc of player.hand) {
      const def = catalog.cardsById.get(hc.cardId);
      if (!def || (def.unique && cityIds.has(def.id))) continue;
      handQuality += Math.max(0, (def.points ?? 0) * 0.4 + (def.card_type === "Wohlstandskarte" ? 1.0 : 0));
    }
  }
  f[i++] = player.hand.length * handValFactor;
  f[i++] = Math.min(12, handQuality) * handValFactor;

  // 6. Arbeiter & verbleibende Züge (exakte Summe aller restlichen Arbeiter-Einsätze im gesamten Spiel,
  //    abzüglich permanent gebundener Arbeiter auf Gedenkgarten/Abtei in jeder kommenden Saison!)
  let permanentWorkers = 0;
  for (const p of state.players) {
    for (const c of p.city) {
      for (const w of c.workers) {
        if (w.playerId === playerId && w.permanent) permanentWorkers += 1;
      }
    }
  }
  const futureWorkers =
    player.passed
      ? 0
      : sIdx === 0
        ? Math.max(0, 3 - permanentWorkers) + Math.max(0, 4 - permanentWorkers) + Math.max(0, 6 - permanentWorkers)
        : sIdx === 1
          ? Math.max(0, 4 - permanentWorkers) + Math.max(0, 6 - permanentWorkers)
          : sIdx === 2
            ? Math.max(0, 6 - permanentWorkers)
            : 0;
  f[i++] = player.passed ? 0 : player.availableWorkers;
  f[i++] = player.passed ? 0 : player.availableWorkers + futureWorkers;
  f[i++] = sIdx;

  // 7. Fortschritt Richtung noch offene Spektakel & Bonuskarten
  let basicEvProg = 0;
  if (!player.passed) {
    for (const [evId, slot] of Object.entries(state.board.basicEvents)) {
      if (slot.claimedBy !== null) continue;
      const evDef = catalog.basicEventsById.get(evId);
      const reqType = evDef?.effect_definition?.requirement?.card_type;
      const minCnt = evDef?.effect_definition?.requirement?.min_count ?? 3;
      if (reqType) {
        const have = player.city.filter((c) => catalog.cardsById.get(c.cardId)?.card_type === reqType).length;
        if (have >= minCnt) basicEvProg += 1.0;
        else if (have === minCnt - 1) basicEvProg += 0.45;
      }
    }
  }

  let specialEvProg = 0;
  if (!player.passed) {
    for (const [evId, slot] of Object.entries(state.board.specialEvents)) {
      if (slot.claimedBy !== null) continue;
      const evDef = catalog.specialEventsById.get(evId);
      const reqCards = evDef?.effect_definition?.requirement?.cards ?? [];
      if (reqCards.length > 0) {
        const matched = reqCards.filter((id) => cityIds.has(id)).length;
        if (matched === reqCards.length) specialEvProg += 1.2;
        else if (matched > 0) specialEvProg += 0.35;
      }
    }
  }

  f[i++] = basicEvProg;
  f[i++] = specialEvProg;

  // 8. Relativer Punktevorsprung
  f[i++] = (myScore?.totalPoints ?? 0) - bestOppTotal;

  // 9. Erweiterte Stadt-Struktur & sofortige Event-Chancen (v6)
  let uniqConst = 0;
  let commConst = 0;
  let uniqCrit = 0;
  let commCrit = 0;
  let prospCnt = 0;
  let farmCnt = 0;
  for (const c of player.city) {
    const def = catalog.cardsById.get(c.cardId);
    if (!def) continue;
    if (def.card_type === "Wohlstandskarte") prospCnt += 1;
    if (def.id === "construction_farm") farmCnt += 1;
    if (def.category === "construction") {
      if (def.unique) uniqConst += 1;
      else commConst += 1;
    } else if (def.category === "critter") {
      if (def.unique) uniqCrit += 1;
      else commCrit += 1;
    }
  }

  let canBasicNow = 0;
  let canSpecialNow = 0;
  if (!player.passed && player.availableWorkers > 0) {
    for (const [evId, slot] of Object.entries(state.board.basicEvents)) {
      if (slot.claimedBy !== null) continue;
      const evDef = catalog.basicEventsById.get(evId);
      const reqType = evDef?.effect_definition?.requirement?.card_type;
      const minCnt = evDef?.effect_definition?.requirement?.min_count ?? 3;
      if (reqType) {
        const have = player.city.filter((c) => catalog.cardsById.get(c.cardId)?.card_type === reqType).length;
        if (have >= minCnt) canBasicNow += 1;
      }
    }
    for (const [evId, slot] of Object.entries(state.board.specialEvents)) {
      if (slot.claimedBy !== null) continue;
      const evDef = catalog.specialEventsById.get(evId);
      const reqCards = evDef?.effect_definition?.requirement?.cards ?? [];
      if (reqCards.length > 0 && reqCards.every((id) => cityIds.has(id))) {
        canSpecialNow += 1;
      }
    }
  }

  // Handkarten, die als günstiges Abwurfmaterial taugen (Duplikate oder <= 1 Pkt. ohne freie Paarung)
  let discardFodder = 0;
  if (!player.passed) {
    for (const hc of player.hand) {
      const def = catalog.cardsById.get(hc.cardId);
      if (!def) continue;
      if ((def.unique && cityIds.has(def.id)) || (def.points ?? 0) <= 1) {
        discardFodder += 1;
      }
    }
  }

  f[i++] = uniqConst;
  f[i++] = commConst;
  f[i++] = uniqCrit;
  f[i++] = commCrit;
  f[i++] = prospCnt;
  f[i++] = farmCnt;
  f[i++] = Math.max(0, 15 - usedSpaces);
  f[i++] = canBasicNow;
  f[i++] = canSpecialNow;
  f[i++] = discardFodder;

  // 10. Stadt-Qualität, Langzeit-Planung & Gegner-Druck (v7 "Schwer")
  // 10a) Punkte (Basis + Wohlstand) pro belegtem Stadtplatz -> belohnt hochwertige Städte (2.3 Pkt./Platz statt 1.2!)
  const cityPtsTotal = (myScore?.cardPoints ?? 0) + (myScore?.prosperityPoints ?? 0);
  const avgPtsPerSpace = usedSpaces >= 3 ? cityPtsTotal / usedSpaces : 1.5;

  // 10b) Stadtplatz-Verschwendung: wie viele 0–1-Pkt.-Nicht-Wohlstands-/Nicht-Gratis-Karten in der Stadt liegen
  let lowValBloat = 0;
  if (usedSpaces >= 6) {
    for (const c of player.city) {
      const def = catalog.cardsById.get(c.cardId);
      if (!def) continue;
      if (
        (def.points ?? 0) <= 1 &&
        def.card_type !== "Wohlstandskarte" &&
        def.id !== "critter_wanderin" &&
        def.id !== "construction_farm" &&
        def.id !== "construction_kapelle"
      ) {
        lowValBloat += 1;
      }
    }
  }

  // 10c) Starke Karte (>=3 Pkt. oder Wohlstandskarte) auf Hand/Wiese, der nur noch 0–2 Ressourcen fehlen
  let highValReachable = 0;
  let prospSynergyPot = 0;
  if (!player.passed && !cityFull) {
    for (const vc of visibleCards) {
      const def = catalog.cardsById.get(vc.cardId);
      if (!def || (def.unique && cityIds.has(def.id))) continue;
      let missing = 0;
      for (const r of ALL_RESOURCES) {
        missing += Math.max(0, (def.cost?.[r] ?? 0) - (player.resources[r] ?? 0));
      }
      if (missing <= 2 && ((def.points ?? 0) >= 3 || def.card_type === "Wohlstandskarte")) {
        let est = def.points ?? 0;
        if (def.card_type === "Wohlstandskarte") {
          let pBonus = 2;
          if (def.id === "construction_schloss") pBonus = commConst;
          else if (def.id === "construction_palast") pBonus = uniqConst + 1;
          else if (def.id === "construction_schule") pBonus = commCrit;
          else if (def.id === "construction_theater") pBonus = uniqCrit;
          else if (def.id === "construction_immerbaum") pBonus = prospCnt + 1;
          else if (def.id === "critter_koenig") {
            pBonus = player.basicEventsClaimed.length + player.specialEventsClaimed.length * 2;
          }
          est += pBonus;
          prospSynergyPot = Math.max(prospSynergyPot, pBonus);
        }
        const reachWeight = missing === 0 ? 1.0 : missing === 1 ? 0.65 : 0.35;
        highValReachable = Math.max(highValReachable, est * reachWeight);
      }
    }
  }

  // 10d) Gegner-Event-Druck: wie viele offene Spektakel ein Gegner schon fast erfüllt (Race-Signal!)
  let eventDenial = 0;
  if (!player.passed) {
    for (const [evId, slot] of Object.entries(state.board.basicEvents)) {
      if (slot.claimedBy !== null) continue;
      const evDef = catalog.basicEventsById.get(evId);
      const reqType = evDef?.effect_definition?.requirement?.card_type;
      const minCnt = evDef?.effect_definition?.requirement?.min_count ?? 3;
      if (!reqType) continue;
      for (const opp of state.players) {
        if (opp.playerId === playerId || opp.passed) continue;
        const oppHave = opp.city.filter((c) => catalog.cardsById.get(c.cardId)?.card_type === reqType).length;
        if (oppHave >= minCnt - 1) {
          eventDenial += 1;
          break;
        }
      }
    }
  }

  // 10e) Herbst-Effizienz: Arbeiter im Herbst sinnvoll auf Events/Besuchsorte abstimmen
  const autumnEff =
    !player.passed && sIdx === 3
      ? Math.min(player.availableWorkers, canBasicNow + canSpecialNow + Math.floor(player.hand.length / 3))
      : 0;

  f[i++] = avgPtsPerSpace;
  f[i++] = lowValBloat;
  f[i++] = highValReachable;
  f[i++] = prospSynergyPot;
  f[i++] = eventDenial;
  f[i++] = autumnEff;

  return f;
}

/**
 * Bewertet einen `GameState` für `playerId` mittels V(s) = w · ψ(s).
 * @param {any} state
 * @param {number} playerId
 * @param {Readonly<import("../engine/catalog.js").CardCatalog>} catalog
 * @param {Float64Array} weightArr
 * @returns {number}
 */
export function evaluateState(state, playerId, catalog, weightArr) {
  const feats = extractStateFeatures(state, playerId, catalog);
  let sum = 0;
  for (let i = 0; i < feats.length; i += 1) {
    sum += feats[i] * weightArr[i];
  }
  return sum;
}
