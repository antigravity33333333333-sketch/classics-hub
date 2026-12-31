// @ts-check
/**
 * Lädt die JSON-Kataloge für Hafenspiel (Browser & Node kompatibel).
 */

/** @param {string} [baseUrl] */
export async function loadCatalog(baseUrl = "./data") {
  if (typeof fetch === "function" && typeof window !== "undefined") {
    const [board, tiles, orders] = await Promise.all([
      fetch(`${baseUrl}/board.json`).then((r) => r.json()),
      fetch(`${baseUrl}/tiles.json`).then((r) => r.json()),
      fetch(`${baseUrl}/orders.json`).then((r) => r.json()),
    ]);
    return indexCatalog({ board, tiles, orders });
  }
  // Node.js Fallback für Tests
  const fs = await import("node:fs");
  const path = await import("node:path");
  const url = await import("node:url");
  const dir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../data");
  const board = JSON.parse(fs.readFileSync(path.join(dir, "board.json"), "utf8"));
  const tiles = JSON.parse(fs.readFileSync(path.join(dir, "tiles.json"), "utf8"));
  const orders = JSON.parse(fs.readFileSync(path.join(dir, "orders.json"), "utf8"));
  return indexCatalog({ board, tiles, orders });
}

export function indexCatalog({ board, tiles, orders }) {
  const nodesById = Object.fromEntries(board.map.nodes.map((n) => [n.id, n]));
  const plotsById = Object.fromEntries(board.buildingPlots.map((p) => [p.id, p]));
  const ordersById = Object.fromEntries(orders.map((o) => [o.id, o]));
  const honorsById = Object.fromEntries(tiles.honors.map((h) => [h.id, h]));
  return {
    board,
    tiles,
    orders,
    nodesById,
    plotsById,
    ordersById,
    honorsById,
  };
}
