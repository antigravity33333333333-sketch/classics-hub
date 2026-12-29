// @ts-check
/**
 * Deterministischer Zufalls-Bot für Eichental (Baseline & Stress-Test).
 */

import { ActionType } from "../types.js";
import { createBotRng, materializeAction } from "./base.js";

/**
 * @param {{ id?: string, seed?: number | string }} [options]
 */
export function createRandomBot(options = {}) {
  const id = options.id ?? "random";
  let nextFloat = createBotRng(options.seed ?? "random-default");

  return {
    id,
    name: "Zufall",
    reset(playerId, seed) {
      nextFloat = createBotRng(`${id}:${seed}:${playerId}`);
    },
    chooseAction(obs, legalActions, catalog) {
      const candidates = [];
      for (const tmpl of legalActions) {
        const mat = materializeAction(obs, tmpl, catalog, nextFloat, false);
        if (mat) candidates.push(mat);
      }
      if (candidates.length === 0) {
        const fallback = legalActions.find(
          (a) => a.type === ActionType.PREPARE_FOR_SEASON || a.type === ActionType.PASS,
        );
        return fallback ?? legalActions[0];
      }
      return candidates[Math.floor(nextFloat() * candidates.length)];
    },
  };
}
