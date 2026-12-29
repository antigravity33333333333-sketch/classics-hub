// @ts-check
/**
 * Regelbasierter Heuristik-Bot für Eichental (nutzt ausschließlich `PlayerObservation`).
 */

import { ActionType, Season } from "../types.js";
import { createBotRng, materializeAction } from "./base.js";

/**
 * @param {{ id?: string, seed?: number | string }} [options]
 */
export function createHeuristicBot(options = {}) {
  const id = options.id ?? "heuristic";
  let nextFloat = createBotRng(options.seed ?? "heuristic-default");

  return {
    id,
    name: "Heuristik",
    reset(playerId, seed) {
      nextFloat = createBotRng(`${id}:${seed}:${playerId}`);
    },
    chooseAction(obs, legalActions, catalog) {
      const self = obs.players[obs.viewerId];
      let bestAction = null;
      let bestScore = -Infinity;

      for (const tmpl of legalActions) {
        const mat = materializeAction(obs, tmpl, catalog, nextFloat, true);
        if (!mat) continue;

        let score = 0;
        switch (mat.type) {
          case ActionType.RESOLVE_CHOICE:
            return mat;
          case ActionType.CLAIM_SPECIAL_EVENT:
            score = 95;
            break;
          case ActionType.CLAIM_BASIC_EVENT:
            score = 88;
            break;
          case ActionType.PLAY_CARD: {
            const list = mat.source === "hand" ? self.hand : obs.meadow;
            const inst = list.find((c) => c.instanceId === mat.instanceId);
            const def = inst ? catalog.cardsById.get(inst.cardId) : null;
            score = 50 + (def?.points ?? 0) * 6;
            if (mat.paymentMode === "occupied_token") score += 22;
            if (def?.card_type === "Produktionskarte" && self.season !== Season.AUTUMN) score += 14;
            if (def?.card_type === "Wohlstandskarte" && self.season === Season.AUTUMN) score += 16;
            if (def?.id === "construction_ruine") score -= 35;
            break;
          }
          case ActionType.PLACE_WORKER_JOURNEY:
            score = 45 + Number(mat.journeyId.split("_")[1]) * 7;
            break;
          case ActionType.PLACE_WORKER_FOREST:
            score = 38;
            break;
          case ActionType.PLACE_WORKER_BASIC: {
            const bonus = {
              basic_3_zweige: 36,
              basic_2_harz: 35,
              basic_1_kiesel: 33,
              basic_1_beere_1_karte: 34,
              basic_2_zweige_1_karte: 31,
              basic_1_harz_1_karte: 30,
              basic_2_karten_1_punkt: 28,
              basic_1_beere: 26,
            };
            score = bonus[mat.locationId] ?? 25;
            break;
          }
          case ActionType.PLACE_WORKER_CARD:
            score = mat.cardId === "construction_kapelle" ? 42 : 34;
            break;
          case ActionType.PLACE_WORKER_HAVEN:
            score = self.hand.length >= 6 ? 24 : 8;
            break;
          case ActionType.PREPARE_FOR_SEASON:
            score = self.availableWorkers === 0 ? 15 : -20;
            break;
          case ActionType.PASS:
            score = self.availableWorkers === 0 ? 10 : -50;
            break;
          default:
            score = 0;
        }

        // Kleiner deterministischer Tie-Break
        score += nextFloat() * 0.05;
        if (score > bestScore) {
          bestScore = score;
          bestAction = mat;
        }
      }

      return bestAction ?? legalActions[0];
    },
  };
}
