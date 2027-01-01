// @ts-check
/**
 * Zentraler Bot-Router für Die Wölfe (mit Aktions-Queue-Cache pro Zug).
 */

import { planTurnV1, planTurnV2, planTurnV3 } from "../ai/searchBot.js";

let cachedTurnKey = "";
let cachedQueue = [];

export function resetBotTurnCache() {
  cachedTurnKey = "";
  cachedQueue = [];
}

/**
 * Liefert die nächste Aktion für den aktuellen Bot-Spieler.
 * @param {any} state
 * @param {any} catalog
 * @param {string} botType - "bot_v1" | "bot_v2" | "bot_v3"
 */
export function chooseBotAction(state, catalog, botType = "bot_v2") {
  if (!state || state.phase === "gameover") return null;

  const key = `${state.phase}:${state.turn}:${state.currentPlayer}:${state.draftStep}`;
  if (state.phase === "play" && cachedTurnKey === key && cachedQueue.length > 0) {
    return cachedQueue.shift();
  }

  let plan = [];
  if (botType === "bot_v1" || botType === "bot_stier") {
    plan = planTurnV1(state, catalog);
  } else if (botType === "bot_v3" || botType === "bot_grandmaster") {
    plan = planTurnV3(state, catalog);
  } else {
    plan = planTurnV2(state, catalog);
  }

  if (!Array.isArray(plan) || plan.length === 0) {
    return state.phase === "play" ? { type: "end_turn" } : null;
  }

  const first = plan.shift();
  if (state.phase === "play") {
    cachedTurnKey = key;
    cachedQueue = plan;
  }
  return first;
}
