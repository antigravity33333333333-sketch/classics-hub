// @ts-check
/**
 * Gemeinsame Bot-Hilfsfunktionen (kein Import von `engine/` — reine `PlayerObservation`-Nutzung!).
 */

import { ALL_RESOURCES, ActionType, ChoiceType, HAND_LIMIT, Season } from "../types.js";

/**
 * Lokaler Mulberry32-PRNG für Bots.
 * @param {number | string} seed
 * @returns {() => number}
 */
export function createBotRng(seed) {
  let state = 0x811c9dc5;
  const text = String(seed);
  for (let i = 0; i < text.length; i += 1) {
    state ^= text.charCodeAt(i);
    state = Math.imul(state, 0x01000193);
  }
  state >>>= 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Vervollständigt eine gewählte Basis-Aktion um alle ggf. erforderlichen Parameter
 * (z. B. Ressourcenwahl, Abwurfkarten, Zielspieler) rein anhand von `PlayerObservation`.
 * Gibt `null` zurück, falls die Aktion im aktuellen Kontext nicht sinnvoll parametrierbar ist.
 * @param {any} obs
 * @param {Record<string, any>} template
 * @param {any} catalog
 * @param {() => number} nextFloat
 * @param {boolean} greedy
 * @returns {Record<string, any> | null}
 */
export function materializeAction(obs, template, catalog, nextFloat, greedy) {
  const self = obs.players[obs.viewerId];
  const pickRand = (arr) => arr[Math.floor(nextFloat() * arr.length)];
  const activeOpps = obs.players.filter((p) => !p.isSelf && !p.passed).map((p) => p.playerId);
  const allOpps = obs.players.filter((p) => !p.isSelf).map((p) => p.playerId);

  // Bedarfsorientierte Ressourcenwahl für greedy Bots (schaut auf fehlende Kosten sichtbarer Karten)
  const computeDemand = () => {
    const demand = { zweige: 1.0, harz: 1.2, kiesel: 1.45, beeren: 1.25 };
    const visible = [...self.hand, ...obs.meadow];
    for (const inst of visible) {
      const def = catalog.cardsById.get(inst.cardId);
      if (!def?.cost || def.id === "construction_ruine") continue;
      if (def.unique && self.city.some((c) => c.cardId === def.id)) continue;
      let deficit = 0;
      for (const r of ALL_RESOURCES) {
        deficit += Math.max(0, (def.cost[r] ?? 0) - (self.resources[r] ?? 0));
      }
      if (deficit > 0 && deficit <= 3) {
        const w = (1 + (def.points ?? 0) * 0.4) / deficit;
        for (const r of ALL_RESOURCES) {
          const miss = Math.max(0, (def.cost[r] ?? 0) - (self.resources[r] ?? 0));
          if (miss > 0) demand[r] += miss * w;
        }
      }
    }
    return demand;
  };

  let cachedDemand = null;
  const getDemand = () => (cachedDemand ??= computeDemand());

  const pickBestResource = (extraHave = {}) => {
    if (!greedy) return pickRand(ALL_RESOURCES);
    const demand = getDemand();
    let best = "beeren";
    let bestScore = -Infinity;
    for (const r of ALL_RESOURCES) {
      const have = (self.resources[r] ?? 0) + (extraHave[r] ?? 0);
      const score = demand[r] * 2.2 - have * 0.85;
      if (score > bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  };

  const pickBestResources = (count) => {
    const chosen = [];
    const extra = {};
    for (let k = 0; k < count; k += 1) {
      const r = pickBestResource(extra);
      chosen.push(r);
      extra[r] = (extra[r] ?? 0) + 1;
    }
    return chosen;
  };

  const cardKeepValue = (inst) => {
    const def = catalog.cardsById.get(inst.cardId);
    if (!def) return -10;
    if (def.id === "construction_ruine") return -12;
    if (def.unique && self.city.some((c) => c.cardId === def.id)) return -20;
    // Kostenloses Wesen für vorhandenes Bauwerk unbedingt behalten!
    const isFreeCritter =
      def.category === "critter" &&
      self.city.some((c) => {
        const cd = catalog.cardsById.get(c.cardId);
        return !c.occupiedToken && cd?.category === "construction" && (cd.paired_with === def.id || cd.paired_with === "any_critter");
      });
    let val = (def.points ?? 0) * 3.0 + (isFreeCritter ? 14 : 0);
    if (def.card_type === "Wohlstandskarte") val += 4.5;
    if (def.card_type === "Produktionskarte" && self.season !== Season.AUTUMN) val += 3.0;
    if (def.category === "construction" && def.paired_with) {
      const pairedVisible = [...self.hand, ...obs.meadow].some((c) => c.cardId === def.paired_with);
      if (pairedVisible) val += 6.0;
    }
    // Fehlende Ressourcen abziehen (unerreichbare teure Karten lieber abwerfen)
    let deficit = 0;
    for (const r of ALL_RESOURCES) {
      deficit += Math.max(0, (def.cost?.[r] ?? 0) - (self.resources[r] ?? 0));
    }
    val -= isFreeCritter ? 0 : deficit * 1.1;
    return val;
  };

  const rankHandForDiscard = () => {
    if (!greedy) return self.hand;
    return [...self.hand].sort((a, b) => cardKeepValue(a) - cardKeepValue(b));
  };

  const pickBestBasicLocationId = () => {
    if (!greedy) return "basic_3_zweige";
    const d = getDemand();
    const room = Math.max(0, HAND_LIMIT - self.hand.length);
    const options = [
      { id: "basic_3_zweige", score: d.zweige * 3 },
      { id: "basic_2_harz", score: d.harz * 2 },
      { id: "basic_1_kiesel", score: d.kiesel * 1.25 },
      { id: "basic_1_beere_1_karte", score: d.beeren * 1.2 + (room >= 1 ? 1.5 : 0) },
      { id: "basic_2_zweige_1_karte", score: d.zweige * 2 + (room >= 1 ? 1.4 : 0) },
      { id: "basic_1_harz_1_karte", score: d.harz * 1.2 + (room >= 1 ? 1.4 : 0) },
      { id: "basic_2_karten_1_punkt", score: 2.8 + Math.min(2, room) * 1.3 },
    ];
    options.sort((a, b) => b.score - a.score);
    return options[0].id;
  };

  switch (template.type) {
    case ActionType.PLACE_WORKER_BASIC:
    case ActionType.CLAIM_BASIC_EVENT:
    case ActionType.PASS:
      return { ...template };

    case ActionType.PREPARE_FOR_SEASON: {
      if (self.season === Season.SPRING) {
        const room = Math.max(0, HAND_LIMIT - self.hand.length);
        const takeCount = Math.min(2, room, obs.meadow.length);
        const rankedMeadow = greedy
          ? [...obs.meadow].sort((a, b) => cardKeepValue(b) - cardKeepValue(a))
          : obs.meadow;
        const meadowIds = rankedMeadow.slice(0, takeCount).map((c) => c.instanceId);
        return { ...template, meadowInstanceIds: meadowIds };
      }
      return { ...template };
    }

    case ActionType.PLACE_WORKER_HAVEN: {
      const pairs = Math.floor(self.hand.length / 2);
      const usePairs = greedy ? Math.min(pairs, 2) : Math.floor(nextFloat() * (pairs + 1));
      const ranked = rankHandForDiscard();
      const discardInstanceIds = ranked.slice(0, usePairs * 2).map((c) => c.instanceId);
      const chosenResources = pickBestResources(usePairs);
      return { ...template, discardInstanceIds, chosenResources };
    }

    case ActionType.PLACE_WORKER_JOURNEY: {
      const count = Number(template.journeyId.split("_")[1]);
      if (self.hand.length < count) return null;
      const ranked = rankHandForDiscard();
      return {
        ...template,
        discardInstanceIds: ranked.slice(0, count).map((c) => c.instanceId),
      };
    }

    case ActionType.PLACE_WORKER_FOREST: {
      switch (template.forestCardId) {
        case "forest_01_kopiere_einfachen_ort":
          return { ...template, copyBasicLocationId: pickBestBasicLocationId() };
        case "forest_04_abwerfen_fuer_ressourcen": {
          const max = Math.min(3, self.hand.length);
          const count = greedy ? max : Math.floor(nextFloat() * (max + 1));
          const ranked = rankHandForDiscard();
          return {
            ...template,
            discardInstanceIds: ranked.slice(0, count).map((c) => c.instanceId),
            chosenResources: pickBestResources(count),
          };
        }
        case "forest_05_zwei_karten_eine_ressource":
          return { ...template, chosenResources: pickBestResources(1) };
        case "forest_06_zwei_beliebige_ressourcen":
          return { ...template, chosenResources: pickBestResources(2) };
        case "forest_08_abwerfen_und_doppelt_ziehen": {
          const count = Math.min(2, self.hand.length);
          const ranked = rankHandForDiscard();
          return {
            ...template,
            discardInstanceIds: ranked.slice(0, count).map((c) => c.instanceId),
          };
        }
        default:
          return { ...template };
      }
    }

    case ActionType.PLACE_WORKER_CARD: {
      switch (template.cardId) {
        case "construction_ausguck":
          return {
            ...template,
            copyTarget: { zone: "basic", locationId: pickBestBasicLocationId() },
          };
        case "construction_friedhof":
          return { ...template, pile: obs.drawPileCount > 0 ? "deck" : "discard" };
        case "construction_kloster": {
          const pool = [];
          for (const r of ALL_RESOURCES) {
            for (let i = 0; i < self.resources[r]; i += 1) pool.push(r);
          }
          if (pool.length < 2) return null;
          return {
            ...template,
            giveResources: pool.slice(0, 2),
            targetPlayerId: activeOpps[0],
          };
        }
        case "construction_universitaet":
          return self.city.length > 1 ? { ...template } : null;
        case "construction_gasthaus": {
          // Nur nutzen, wenn mindestens eine Wiesenkarte (außer Narr/Ruine) mit -3 Rabatt spielbar ist
          const hasAffordable = obs.meadow.some((m) => {
            const def = catalog.cardsById.get(m.cardId);
            if (!def || def.id === "critter_narr" || def.id === "construction_ruine") return false;
            if (def.unique && self.city.some((cc) => cc.cardId === def.id)) return false;
            if (self.city.length >= 15) return false;
            let deficit = 0;
            for (const r of ALL_RESOURCES) {
              deficit += Math.max(0, (def.cost?.[r] ?? 0) - self.resources[r]);
            }
            return deficit <= 3;
          });
          return hasAffordable ? { ...template } : null;
        }
        case "critter_koenigin": {
          const hasEligible = [...self.hand, ...obs.meadow].some((c) => {
            const def = catalog.cardsById.get(c.cardId);
            if (!def || (def.points ?? 99) > 3) return false;
            if (def.id === "critter_narr" || def.id === "construction_ruine") return false;
            if (def.unique && self.city.some((cc) => cc.cardId === def.id)) return false;
            return self.city.length < 15;
          });
          return hasEligible ? { ...template } : null;
        }
        default:
          return { ...template };
      }
    }

    case ActionType.CLAIM_SPECIAL_EVENT: {
      if (template.eventId === "special_event_die_warzen_heilung") {
        if (self.city.length < 2) return null;
        return {
          ...template,
          discardCityInstanceIds: self.city.slice(0, 2).map((c) => c.instanceId),
        };
      }
      if (template.eventId === "special_event_eine_exzellente_marketing_strategie") {
        const giveResources = [];
        for (const r of ALL_RESOURCES) {
          for (let i = 0; i < self.resources[r] && giveResources.length < 3; i += 1) {
            giveResources.push({ resource: r, targetPlayerId: activeOpps[0] });
          }
        }
        return { ...template, giveResources };
      }
      return { ...template };
    }

    case ActionType.PLAY_CARD: {
      const list = template.source === "hand" ? self.hand : obs.meadow;
      const inst = list.find((c) => c.instanceId === template.instanceId);
      if (!inst) return null;
      if (inst.cardId === "critter_narr") {
        const validOpp = allOpps.find(
          (oppId) =>
            !obs.players[oppId].city.some((c) => c.cardId === "critter_narr") &&
            obs.players[oppId].city.length < 15,
        );
        if (validOpp === undefined) return null;
        return { ...template, targetOpponentId: validOpp };
      }
      if (inst.cardId === "construction_ruine") {
        const otherConst = self.city.find(
          (c) => catalog.cardsById.get(c.cardId)?.category === "construction",
        );
        if (!otherConst) return null;
        return { ...template, ruinsTargetInstanceId: otherConst.instanceId };
      }
      return { ...template };
    }

    case ActionType.RESOLVE_CHOICE:
      return resolveChoiceForBot(obs, template.choice, catalog, nextFloat, greedy, pickBestResource);

    default:
      return null;
  }
}

/**
 * Erzeugt eine gültige `RESOLVE_CHOICE`-Antwort für alle `ChoiceType`s.
 */
function resolveChoiceForBot(obs, choice, catalog, nextFloat, greedy, pickBestResource) {
  const self = obs.players[obs.viewerId];
  const base = { type: ActionType.RESOLVE_CHOICE, playerId: obs.viewerId };
  const activeOpps = obs.players.filter((p) => !p.isSelf && !p.passed).map((p) => p.playerId);

  switch (choice.type) {
    case ChoiceType.CHOOSE_ANY_RESOURCE:
      return {
        ...base,
        resources: Array.from({ length: choice.amount }, () => pickBestResource()),
      };

    case ChoiceType.CHOOSE_RESOURCE_FROM_SET:
      return {
        ...base,
        resources: Array.from({ length: choice.amount }, () => choice.allowedResources[0]),
      };

    case ChoiceType.PAY_RESOURCE_FOR_POINTS:
      return {
        ...base,
        amount: greedy ? choice.maxAmount : Math.floor(nextFloat() * (choice.maxAmount + 1)),
      };

    case ChoiceType.EXCHANGE_RESOURCES:
      return { ...base, giveResources: [], gainResources: [] };

    case ChoiceType.GIVE_RESOURCE_FOR_POINTS:
      return {
        ...base,
        amount: greedy ? choice.maxAmount : Math.floor(nextFloat() * (choice.maxAmount + 1)),
        targetPlayerId: choice.eligibleOpponents[0],
      };

    case ChoiceType.TEACHER_KEEP_AND_GIVE:
      return {
        ...base,
        keepInstanceId: choice.drawnInstanceIds[0],
        targetPlayerId: choice.eligibleOpponents[0],
      };

    case ChoiceType.STOREHOUSE_PRODUCTION:
      return {
        ...base,
        optionIndex: greedy ? 0 : Math.floor(nextFloat() * choice.options.length),
      };

    case ChoiceType.CHOOSE_PRODUCTION_CARD: {
      const target = choice.targets[Math.floor(nextFloat() * choice.targets.length)];
      return {
        ...base,
        targetOwnerPlayerId: target.ownerPlayerId,
        targetInstanceId: target.instanceId,
      };
    }

    case ChoiceType.DISCARD_HAND_FOR_POINTS: {
      const count = greedy ? Math.min(choice.maxAmount, self.hand.length) : 0;
      return {
        ...base,
        discardInstanceIds: self.hand.slice(0, count).map((c) => c.instanceId),
      };
    }

    case ChoiceType.PLAY_ONE_OF_REVEALED: {
      const playable = choice.revealedCards.find((c) => {
        const def = catalog.cardsById.get(c.cardId);
        if (!def) return false;
        if (def.id === "critter_narr" || def.id === "construction_ruine") return false;
        if (
          choice.maxPrintedPoints !== null &&
          choice.maxPrintedPoints !== undefined &&
          (def.points ?? 99) > choice.maxPrintedPoints
        ) {
          return false;
        }
        if (def.unique && self.city.some((cc) => cc.cardId === def.id)) return false;
        return self.city.length < 15;
      });
      return { ...base, playInstanceId: playable ? playable.instanceId : null };
    }

    case ChoiceType.UNDERTAKER_MEADOW: {
      const discardMeadowInstanceIds = obs.meadow.slice(0, 3).map((c) => c.instanceId);
      const remaining = obs.meadow.slice(3);
      return {
        ...base,
        discardMeadowInstanceIds,
        takeMeadowInstanceId: remaining[0]?.instanceId,
      };
    }

    case ChoiceType.UNDERTAKER_TAKE_MEADOW: {
      return {
        ...base,
        takeMeadowInstanceId: obs.meadow[0]?.instanceId ?? null,
      };
    }

    case ChoiceType.RANGER_MOVE_WORKER: {
      const list = choice.placedWorkers ?? [];
      if (list.length === 0) return { ...base, skip: true };
      const pick = greedy ? list[0] : list[Math.floor(nextFloat() * list.length)];
      return { ...base, from: pick.from };
    }

    case ChoiceType.POST_OFFICE_EXCHANGE: {
      const giveCount = Math.min(2, self.hand.length);
      return {
        ...base,
        giveInstanceIds: self.hand.slice(0, giveCount).map((c) => c.instanceId),
        targetPlayerId: activeOpps[0],
        discardInstanceIds: [],
      };
    }

    case ChoiceType.UNIVERSITY_DISCARD: {
      const target = self.city.find((c) => c.instanceId !== choice.sourceInstanceId);
      return {
        ...base,
        targetCityInstanceId: target?.instanceId,
        bonusResource: pickBestResource(),
      };
    }

    case ChoiceType.QUEEN_FREE_PLAY: {
      for (const [source, list] of [
        ["meadow", obs.meadow],
        ["hand", self.hand],
      ]) {
        const found = list.find((c) => {
          const def = catalog.cardsById.get(c.cardId);
          if (!def || (def.points ?? 99) > 3) return false;
          if (def.id === "critter_narr" || def.id === "construction_ruine") return false;
          if (def.unique && self.city.some((cc) => cc.cardId === def.id)) return false;
          return self.city.length < 15;
        });
        if (found) return { ...base, source, instanceId: found.instanceId };
      }
      return base;
    }

    case ChoiceType.INN_DISCOUNT_PLAY: {
      const found = obs.meadow.find((c) => {
        const def = catalog.cardsById.get(c.cardId);
        if (!def || def.id === "critter_narr" || def.id === "construction_ruine") return false;
        if (def.unique && self.city.some((cc) => cc.cardId === def.id)) return false;
        let deficit = 0;
        for (const r of ALL_RESOURCES) {
          deficit += Math.max(0, (def.cost?.[r] ?? 0) - self.resources[r]);
        }
        return deficit <= 3 && self.city.length < 15;
      });
      if (!found) return base;
      const def = catalog.cardsById.get(found.cardId);
      let rem = 3;
      /** @type {Record<string, number>} */
      const discountAllocation = {};
      // 1) Zuerst fehlende Ressourcen (Defizit) abdecken
      for (const r of ALL_RESOURCES) {
        const need = def.cost?.[r] ?? 0;
        const deficit = Math.max(0, need - self.resources[r]);
        const take = Math.min(deficit, rem);
        if (take > 0) {
          discountAllocation[r] = take;
          rem -= take;
        }
      }
      // 2) Restlichen Rabatt auf übrige Kosten anwenden
      for (const r of ALL_RESOURCES) {
        const need = (def.cost?.[r] ?? 0) - (discountAllocation[r] ?? 0);
        const take = Math.min(need, rem);
        if (take > 0) {
          discountAllocation[r] = (discountAllocation[r] ?? 0) + take;
          rem -= take;
        }
      }
      return { ...base, instanceId: found.instanceId, discountAllocation };
    }

    case ChoiceType.FOREST_MEADOW_DISCOUNT: {
      return {
        ...base,
        takeMeadowInstanceIds: obs.meadow.slice(0, 2).map((c) => c.instanceId),
        playInstanceId: null,
      };
    }

    case ChoiceType.SPECIAL_EVENT_TUCK_HAND:
    case ChoiceType.SPECIAL_EVENT_TUCK_CITY:
      return {
        ...base,
        tuckInstanceIds: choice.allowedInstanceIds.slice(0, choice.maxAmount),
      };

    case ChoiceType.SPECIAL_EVENT_SCROLLS:
      return {
        ...base,
        tuckInstanceIds: choice.drawnCards.slice(0, 3).map((c) => c.instanceId),
      };

    case ChoiceType.SPECIAL_EVENT_LOCK_RESOURCES: {
      const res = [];
      for (const r of choice.allowedResources) {
        for (let i = 0; i < self.resources[r] && res.length < choice.maxAmount; i += 1) {
          res.push(r);
        }
      }
      return { ...base, resources: res };
    }

    default:
      return base;
  }
}
