// @ts-check
/**
 * Lädt und indexiert die validierte Eichental-Kartendatenbank (`data/*.json`).
 * 100 % Browser- und Node.js-kompatibel (keine statischen `node:*`-Imports!).
 */

/**
 * @typedef {Object} CardCatalog
 * @property {ReadonlyMap<string, any>} cardsById
 * @property {ReadonlyMap<string, any>} forestById
 * @property {ReadonlyMap<string, any>} specialEventsById
 * @property {ReadonlyMap<string, any>} basicEventsById
 * @property {ReadonlyArray<any>} allCards
 * @property {ReadonlyArray<any>} allForestCards
 * @property {ReadonlyArray<any>} allSpecialEvents
 * @property {ReadonlyArray<any>} allBasicEvents
 */

/** @type {Readonly<CardCatalog> | null} */
let defaultCatalog = null;

/**
 * Setzt einen vorab geladenen Katalog (z. B. im Browser nach `loadCatalogFromUrls`).
 * @param {Readonly<CardCatalog>} catalog
 */
export function setDefaultCatalog(catalog) {
  defaultCatalog = catalog;
}

/**
 * Erzeugt einen unveränderlichen Katalog aus bereits geladenen JSON-Objekten.
 * @param {{
 *   cards: { cards: any[] },
 *   forest_cards: { cards: any[] },
 *   special_events: { events: any[] },
 *   basic_events: { events: any[] },
 * }} data
 * @returns {Readonly<CardCatalog>}
 */
export function createCatalogFromData(data) {
  const cardsById = new Map(data.cards.cards.map((c) => [c.id, c]));
  const forestById = new Map(data.forest_cards.cards.map((c) => [c.id, c]));
  const specialEventsById = new Map(data.special_events.events.map((e) => [e.id, e]));
  const basicEventsById = new Map(data.basic_events.events.map((e) => [e.id, e]));

  return Object.freeze({
    cardsById,
    forestById,
    specialEventsById,
    basicEventsById,
    allCards: Object.freeze(data.cards.cards.slice()),
    allForestCards: Object.freeze(data.forest_cards.cards.slice()),
    allSpecialEvents: Object.freeze(data.special_events.events.slice()),
    allBasicEvents: Object.freeze(data.basic_events.events.slice()),
  });
}

/**
 * Lädt die 4 JSON-Dateien im Browser über `fetch()` und registriert den Standard-Katalog.
 * @param {string} [baseUrl]
 * @returns {Promise<Readonly<CardCatalog>>}
 */
export async function loadCatalogFromUrls(baseUrl = "./data") {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const fetchJson = async (file) => {
    const resp = await fetch(`${cleanBase}/${file}`);
    if (!resp.ok) {
      throw new Error(`Konnte ${cleanBase}/${file} nicht laden (HTTP ${resp.status}).`);
    }
    return resp.json();
  };

  const [cards, forest_cards, special_events, basic_events] = await Promise.all([
    fetchJson("cards.json"),
    fetchJson("forest_cards.json"),
    fetchJson("special_events.json"),
    fetchJson("basic_events.json"),
  ]);

  const catalog = createCatalogFromData({
    cards,
    forest_cards,
    special_events,
    basic_events,
  });
  setDefaultCatalog(catalog);
  return catalog;
}

/**
 * Lädt die 4 JSON-Dateien synchron in Node.js (nutzt `process.getBuiltinModule` statt
 * statischer `node:*`-Imports, damit Browser das Modul ohne Bundler laden können).
 * @returns {Readonly<CardCatalog>}
 */
export function loadCatalogFromDisk() {
  if (defaultCatalog) return defaultCatalog;

  const getBuiltin = /** @type {any} */ (globalThis.process)?.getBuiltinModule;
  if (typeof getBuiltin !== "function") {
    throw new Error(
      "Katalog nicht geladen: Rufe im Browser zuerst `await loadCatalogFromUrls()` auf.",
    );
  }

  const fs = getBuiltin("node:fs");
  const path = getBuiltin("node:path");
  const url = getBuiltin("node:url");
  const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
  const dataDir = path.resolve(__dirname, "../../data");
  const read = (file) => JSON.parse(fs.readFileSync(path.join(dataDir, file), "utf8"));

  defaultCatalog = createCatalogFromData({
    cards: read("cards.json"),
    forest_cards: read("forest_cards.json"),
    special_events: read("special_events.json"),
    basic_events: read("basic_events.json"),
  });
  return defaultCatalog;
}

/**
 * Erzeugt die 128 physischen Karteninstanzen des Hauptdecks aus dem Katalog.
 * @param {Readonly<CardCatalog>} catalog
 * @returns {import("../types.js").CardInstance[]}
 */
export function buildPhysicalDeck(catalog) {
  /** @type {import("../types.js").CardInstance[]} */
  const deck = [];
  for (const card of catalog.allCards) {
    for (let i = 1; i <= card.copies; i += 1) {
      deck.push({
        instanceId: `${card.id}#${i}`,
        cardId: card.id,
      });
    }
  }
  return deck;
}
