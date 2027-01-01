// @ts-check
/**
 * Lädt die JSON-Kataloge für Die Wölfe (Browser-fetch + Node-fs-Fallback).
 */

/** @param {string} [baseUrl] */
export async function loadCatalog(baseUrl = "./data") {
  if (typeof fetch === "function" && typeof window !== "undefined") {
    const [board, factions] = await Promise.all([
      fetch(`${baseUrl}/board.json`).then((r) => r.json()),
      fetch(`${baseUrl}/factions.json`).then((r) => r.json()),
    ]);
    return indexCatalog({ board, factions });
  }
  const fs = await import("node:fs");
  const path = await import("node:path");
  const url = await import("node:url");
  const dir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../data");
  const board = JSON.parse(fs.readFileSync(path.join(dir, "board.json"), "utf8"));
  const factions = JSON.parse(fs.readFileSync(path.join(dir, "factions.json"), "utf8"));
  return indexCatalog({ board, factions });
}

export function indexCatalog({ board, factions }) {
  const factionsById = Object.fromEntries(factions.factions.map((f) => [f.id, f]));
  const preyById = Object.fromEntries(factions.preyTypes.map((p) => [p.id, p]));
  return {
    board,
    factions,
    factionsById,
    preyById,
  };
}
