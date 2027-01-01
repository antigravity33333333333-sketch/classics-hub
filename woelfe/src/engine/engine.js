// @ts-check
/**
 * Reine, UI-freie Regel-Engine für Die Wölfe (The Wolves).
 * 100 % Node.js- & Browser-kompatibel, deterministisch und mit fastCloneState.
 */

import { createRng, shuffle } from "./rng.js";
import { HEX_DIRS, hexKey, hexDist, findReachableHexes, findPushDestinations } from "./hex.js";
import { scoreMoonPhase, computeFinalStandings } from "./scoring.js";

export const PIECE_TIER = {
  den: 1,
  pack: 2,
  alpha: 3,
  lair: 4,
};

/**
 * Erstellt die initiale Spielsituation (2–5 Spieler).
 * @param {any} catalog
 * @param {{ playerCount?: number, seats?: Array<{name: string, type: string, factionId?: string}>, seed?: string|number }} [options]
 */
export function createInitialState(catalog, options = {}) {
  const playerCount = Math.max(2, Math.min(5, options.playerCount ?? options.seats?.length ?? 3));
  const seed = options.seed ?? Math.floor(Math.random() * 1e9);
  const rng = createRng(seed);

  const boardDef = catalog.board;
  const layout = boardDef.layouts[String(playerCount)];
  const [v1q, v1r] = boardDef.lattice.v1;
  const [v2q, v2r] = boardDef.lattice.v2;
  const offsets = boardDef.lattice.tileOffsets;

  /** @type {Record<string, any>} */
  const hexes = {};
  /** @type {Array<any>} */
  const regions = [];

  // 1. Start Board (3–5 Spieler)
  if (layout.hasStartBoard) {
    const [sa, sb] = layout.startCoord;
    const cq = sa * v1q + sb * v2q;
    const cr = sa * v1r + sb * v2r;
    for (const hDef of boardDef.startBoard.hexes) {
      const [dq, dr] = offsets[hDef.offsetIdx];
      const q = cq + dq;
      const r = cr + dr;
      const id = hexKey(q, r);
      hexes[id] = {
        id,
        q,
        r,
        regionId: "start",
        terrain: hDef.terrain,
        startSide: hDef.startSide ?? null,
        adjacentToWater: false,
        neighbors: [],
        pieces: [],
        loneWolf: false,
        prey: null,
      };
    }
  }

  // 2. Region Boards zufällig auswählen & platzieren (16-Hex-Originalform inkl. 180°-Rotation)
  const regionSlots = layout.regionSlots;
  const shuffledTemplates = shuffle(boardDef.regionTemplates, rng).slice(0, regionSlots.length);
  const preyPool = shuffle(boardDef.preyPools[String(playerCount)], rng);
  const preyStackSize = playerCount === 2 ? 1 : 2;

  let tokenAssignments = [];
  if (playerCount === 2) {
    tokenAssignments = shuffle(boardDef.twoPlayerTokenStacks, rng).map((s) => ({
      tokens: s.tokens.slice(),
      aiPack: { ...s.aiPack },
    }));
  } else {
    const pool = shuffle(boardDef.regionTokenPools[String(playerCount)], rng);
    tokenAssignments = pool.map((t) => ({ tokens: [t], aiPack: null }));
  }

  // Neutral AI pack faction in 2P (must be unused by players)
  const allFactions = catalog.factions.factions;
  const chosenFactions = [];
  const usedFactionIds = new Set();
  for (let i = 0; i < playerCount; i++) {
    const req = options.seats?.[i]?.factionId;
    const found = req && !usedFactionIds.has(req)
      ? allFactions.find((f) => f.id === req)
      : allFactions.find((f) => !usedFactionIds.has(f.id));
    usedFactionIds.add(found.id);
    chosenFactions.push(found);
  }
  const neutralFaction = playerCount === 2
    ? allFactions.find((f) => !usedFactionIds.has(f.id))
    : null;

  for (let i = 0; i < regionSlots.length; i++) {
    const slot = regionSlots[i];
    const [ra, rb] = slot.coord;
    const cq = ra * v1q + rb * v2q;
    const cr = ra * v1r + rb * v2r;
    const tpl = shuffledTemplates[i];
    const assign = tokenAssignments[i];
    const rot = Boolean(slot.rotate180);
    // 180°-Rotation spiegelt Index oi -> 15 - oi (da tileOffsets punktsymmetrisch zu (0, 0.5) ist!)
    const mapIdx = (oi) => (rot ? 15 - oi : oi);
    const waterOffset = offsets[mapIdx(tpl.waterIdx)];
    const waterQ = cq + waterOffset[0];
    const waterR = cr + waterOffset[1];
    const waterId = hexKey(waterQ, waterR);

    regions.push({
      id: tpl.id,
      name: tpl.name,
      waterHexId: waterId,
      centerQ: cq,
      centerR: cr,
      tokenStack: assign.tokens.slice(),
    });

    for (let oi = 0; oi < offsets.length; oi++) {
      const targetOi = mapIdx(oi);
      const [dq, dr] = offsets[targetOi];
      const q = cq + dq;
      const r = cr + dr;
      const id = hexKey(q, r);
      const terrain = tpl.terrains[oi];
      hexes[id] = {
        id,
        q,
        r,
        regionId: tpl.id,
        terrain,
        startSide: null,
        adjacentToWater: false,
        neighbors: [],
        pieces: [],
        loneWolf: tpl.loneWolfIdxs.includes(oi),
        prey: oi === tpl.preyIdx ? { type: preyPool[i], count: preyStackSize } : null,
      };
    }

    // 2P: Neutral 3rd AI Wolf Pack pieces placed on hexes adjacent to Water Source
    if (playerCount === 2 && assign.aiPack) {
      const ai = assign.aiPack;
      const adjToWater = [];
      for (const [dq, dr] of HEX_DIRS) {
        const nid = hexKey(waterQ + dq, waterR + dr);
        const nh = hexes[nid];
        if (nh && nh.regionId === tpl.id && !nh.loneWolf && !nh.prey) {
          adjToWater.push(nh);
        }
      }
      const h1 = adjToWater[0];
      const h2 = adjToWater[1] || adjToWater[0];
      const toPlace = [];
      for (let k = 0; k < ai.lair; k++) toPlace.push({ owner: -1, type: "lair", neutral: true });
      for (let k = 0; k < ai.alpha; k++) toPlace.push({ owner: -1, type: "alpha", neutral: true });
      for (let k = 0; k < ai.pack; k++) toPlace.push({ owner: -1, type: "pack", neutral: true });
      for (let k = 0; k < toPlace.length; k++) {
        if (k < 2 && h1) h1.pieces.push(toPlace[k]);
        else if (h2) h2.pieces.push(toPlace[k]);
      }
    }
  }

  // 3. Nachbarn & Wasser-Adjazenz berechnen
  for (const hex of Object.values(hexes)) {
    const nb = [];
    for (const [dq, dr] of HEX_DIRS) {
      const nid = hexKey(hex.q + dq, hex.r + dr);
      if (hexes[nid]) {
        nb.push(nid);
        if (hexes[nid].terrain === "water") {
          hex.adjacentToWater = true;
        }
      }
    }
    hex.neighbors = nb;
  }

  // 4. Spieler-Boards erstellen
  const players = [];
  for (let i = 0; i < playerCount; i++) {
    const seat = options.seats?.[i];
    const faction = chosenFactions[i];
    // 6 Double-Sided Terrain Tiles:
    // Slot 0: Faction habitat on both sides
    // Slots 1..5: 5 double-sided tiles with all 5 terrains face-up initially
    const tiles = [
      { front: faction.habitat, back: faction.habitat, flipped: false, isFaction: true },
      ...catalog.factions.doubleSidedTiles.map(([a, b]) => ({
        front: a,
        back: b,
        flipped: false,
        isFaction: false,
      })),
    ];
    players.push({
      idx: i,
      name: seat?.name || `Spieler ${i + 1}`,
      type: seat?.type || (i === 0 ? "human" : "bot_master"),
      factionId: faction.id,
      habitat: faction.habitat,
      color: faction.color,
      colorLight: faction.colorLight,
      colorDark: faction.colorDark,
      tiles,
      tracks: {
        packSpread: 0, // 0..4 Dens removed
        wolfSpeed: 0,  // 0..4 Dens removed
        howlRange: 0,  // 0..4 Dens removed
      },
      lairsPlaced: 0,       // 0..4
      packWolvesPlaced: 0,  // 0..8
      huntedPrey: [],       // array of unique prey type ids
      bonusActions: playerCount === 2 && i === 1 ? 1 : 0,
      bonusTerrain: 0,
      regionVp: 0,
      regionTokensWon: 0,
      draftHexes: [],       // hexIds chosen during snake draft
    });
  }

  // Snake Draft Order: 0, 1, ..., n-1, n-1, ..., 1, 0
  const draftOrder = [];
  for (let i = 0; i < playerCount; i++) draftOrder.push(i);
  for (let i = playerCount - 1; i >= 0; i--) draftOrder.push(i);

  const moonlightDef = boardDef.moonlight[String(playerCount)];

  return {
    seed,
    playerCount,
    neutralFactionId: neutralFaction?.id ?? null,
    phase: "draft", // "draft" | "play" | "gameover"
    turn: 1,
    currentPlayer: draftOrder[0],
    draftOrder,
    draftStep: 0,
    actionsLeft: 2,
    actionsTakenThisTurn: 0,
    moonlightDate: 0, // number of removed pieces placed on Moonlight Board
    moonlightItems: [], // history of removed pieces on Moonlight Board
    moonlightConfig: { ...moonlightDef },
    scoredPhases: { crescent: false, quarter: false, full: false },
    pendingScoringPhases: [],
    hexes,
    regions,
    players,
    log: [
      `Neue Partie Wolfsrudel (${playerCount} Spieler) gestartet. Startaufstellung (Snake Draft) beginnt!`,
    ],
    lastScoringEvent: null,
    finalStandings: null,
  };
}

/**
 * Schneller struktureller Klon für tiefe KI-Suche (~10× schneller als JSON.parse/stringify).
 * Teilt unveränderliche Felder (q, r, regionId, terrain, neighbors, moonlightConfig, draftOrder).
 */
export function fastCloneState(state) {
  const hexes = {};
  for (const id in state.hexes) {
    const h = state.hexes[id];
    const pieces = new Array(h.pieces.length);
    for (let i = 0; i < h.pieces.length; i++) {
      const p = h.pieces[i];
      pieces[i] = { owner: p.owner, type: p.type, neutral: p.neutral };
    }
    hexes[id] = {
      id: h.id,
      q: h.q,
      r: h.r,
      regionId: h.regionId,
      terrain: h.terrain,
      startSide: h.startSide,
      adjacentToWater: h.adjacentToWater,
      neighbors: h.neighbors,
      pieces,
      loneWolf: h.loneWolf,
      prey: h.prey ? { type: h.prey.type, count: h.prey.count } : null,
    };
  }

  const regions = new Array(state.regions.length);
  for (let i = 0; i < state.regions.length; i++) {
    const r = state.regions[i];
    regions[i] = {
      id: r.id,
      name: r.name,
      waterHexId: r.waterHexId,
      centerQ: r.centerQ,
      centerR: r.centerR,
      tokenStack: r.tokenStack.slice(),
    };
  }

  const players = new Array(state.players.length);
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    const tiles = new Array(p.tiles.length);
    for (let j = 0; j < p.tiles.length; j++) {
      const t = p.tiles[j];
      tiles[j] = { front: t.front, back: t.back, flipped: t.flipped, isFaction: t.isFaction };
    }
    players[i] = {
      idx: p.idx,
      name: p.name,
      type: p.type,
      factionId: p.factionId,
      habitat: p.habitat,
      color: p.color,
      colorLight: p.colorLight,
      colorDark: p.colorDark,
      tiles,
      tracks: {
        packSpread: p.tracks.packSpread,
        wolfSpeed: p.tracks.wolfSpeed,
        howlRange: p.tracks.howlRange,
      },
      lairsPlaced: p.lairsPlaced,
      packWolvesPlaced: p.packWolvesPlaced,
      huntedPrey: p.huntedPrey.slice(),
      bonusActions: p.bonusActions,
      bonusTerrain: p.bonusTerrain,
      regionVp: p.regionVp,
      regionTokensWon: p.regionTokensWon,
      draftHexes: p.draftHexes.slice(),
    };
  }

  return {
    seed: state.seed,
    playerCount: state.playerCount,
    neutralFactionId: state.neutralFactionId,
    phase: state.phase,
    turn: state.turn,
    currentPlayer: state.currentPlayer,
    draftOrder: state.draftOrder,
    draftStep: state.draftStep,
    actionsLeft: state.actionsLeft,
    actionsTakenThisTurn: state.actionsTakenThisTurn,
    moonlightDate: state.moonlightDate,
    moonlightItems: state.moonlightItems.slice(),
    moonlightConfig: state.moonlightConfig,
    scoredPhases: {
      crescent: state.scoredPhases.crescent,
      quarter: state.scoredPhases.quarter,
      full: state.scoredPhases.full,
    },
    pendingScoringPhases: state.pendingScoringPhases.slice(),
    hexes,
    regions,
    players,
    log: state.log.slice(-40),
    lastScoringEvent: state.lastScoringEvent,
    finalStandings: state.finalStandings,
  };
}

/**
 * Aktuelle sichtbare Geländeseite eines Plättchens.
 */
export function getTileFace(tile) {
  return tile.flipped ? tile.back : tile.front;
}

export function getTileBack(tile) {
  return tile.flipped ? tile.front : tile.back;
}

/**
 * Aktuelle Attribute eines Spielers (Pack Spread, Wolf Speed, Howl Range).
 */
export function getPlayerAttributes(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  const boardKey = state.playerCount === 2 ? "twoPlayer" : "standard";
  const pb = catalog.factions.playerBoards[boardKey];
  const val = (trackDef, count) => (count <= 0 ? trackDef.start : trackDef.slots[count - 1].value);
  return {
    packSpread: val(pb.packSpread, player.tracks.packSpread),
    wolfSpeed: val(pb.wolfSpeed, player.tracks.wolfSpeed),
    howlRange: val(pb.howlRange, player.tracks.howlRange),
  };
}

/**
 * Prüft, ob ein Spieler `cost` Gelände-Plättchen des Typs `terrain` bezahlen kann
 * (inkl. optionaler Bonus-Geländemarker).
 */
export function canPayTerrain(player, terrain, cost) {
  let faceUpCount = 0;
  for (let i = 0; i < player.tiles.length; i++) {
    if (getTileFace(player.tiles[i]) === terrain) faceUpCount++;
  }
  const minBonusNeeded = Math.max(0, cost - faceUpCount);
  const ok = faceUpCount + player.bonusTerrain >= cost;
  return {
    ok,
    faceUpCount,
    minBonusNeeded,
    maxBonusUsable: Math.min(cost, player.bonusTerrain),
  };
}

/**
 * Bezahlt Geländekosten, dreht Plättchen um und verbraucht Bonus-Geländemarker.
 */
function payTerrainCost(player, terrain, cost, bonusTerrainUsed = undefined, tileIndices = undefined) {
  const check = canPayTerrain(player, terrain, cost);
  if (!check.ok) throw new Error(`Nicht genug ${terrain}-Plättchen (benötigt ${cost}).`);

  const useBonus = bonusTerrainUsed !== undefined
    ? Math.max(check.minBonusNeeded, Math.min(check.maxBonusUsable, bonusTerrainUsed))
    : check.minBonusNeeded;
  const tilesNeeded = cost - useBonus;

  if (tilesNeeded > 0) {
    let chosen = [];
    if (Array.isArray(tileIndices) && tileIndices.length === tilesNeeded) {
      for (const idx of tileIndices) {
        if (idx < 0 || idx >= player.tiles.length || getTileFace(player.tiles[idx]) !== terrain) {
          throw new Error("Ungültige Plättchenauswahl.");
        }
      }
      chosen = tileIndices;
    } else {
      // Standardwahl: Fraktionsplättchen zuerst (bleibt auf Heimatgelände!), dann andere passende
      for (let i = 0; i < player.tiles.length && chosen.length < tilesNeeded; i++) {
        if (getTileFace(player.tiles[i]) === terrain) chosen.push(i);
      }
    }
    for (const idx of chosen) {
      player.tiles[idx].flipped = !player.tiles[idx].flipped;
    }
  }
  player.bonusTerrain -= useBonus;
}

/**
 * Gibt gültige Hex-IDs für den aktuellen Snake-Draft-Schritt zurück.
 */
export function getLegalDraftHexes(state, playerIdx) {
  if (state.phase !== "draft") return [];
  const player = state.players[playerIdx];

  if (state.playerCount === 2) {
    // 2P: Jedes leere Feld (ohne Beute, Einzelwolf, Figuren, Wasser) auf einer Region OHNE Sichelmond oben
    const valid = [];
    const forbiddenRegions = new Set(
      state.regions
        .filter((r) => r.tokenStack.length > 0 && r.tokenStack[0] === "crescent")
        .map((r) => r.id)
    );
    for (const hex of Object.values(state.hexes)) {
      if (hex.terrain === "water" || hex.terrain === "chasm") continue;
      if (forbiddenRegions.has(hex.regionId)) continue;
      if (hex.pieces.length > 0 || hex.loneWolf || (hex.prey && hex.prey.count > 0)) continue;
      valid.push(hex.id);
    }
    return valid;
  }

  // 3–5P: Start Board (5 Nord-Felder + 5 Süd-Felder beiderseits der 6-Hex-Schlucht)
  const startHexes = Object.values(state.hexes).filter(
    (h) => h.regionId === "start" && h.terrain !== "chasm" && h.pieces.length === 0
  );

  if (player.draftHexes.length === 0) {
    return startHexes.map((h) => h.id);
  }

  // Zweite Platzierung: exakt auf der gegenüberliegenden Seite der Zentralen Schlucht (Nord <-> Süd)
  const firstHex = state.hexes[player.draftHexes[0]];
  if (firstHex && firstHex.startSide) {
    const oppSide = firstHex.startSide === "north" ? "south" : "north";
    const opposite = startHexes.filter((h) => h.startSide === oppSide);
    if (opposite.length > 0) return opposite.map((h) => h.id);
  }
  return startHexes.map((h) => h.id);
}

/**
 * Prüft, ob ein Wolf (`alpha` | `pack`) von `playerIdx` seine Bewegung auf `targetHex` beenden darf.
 * Liefert `{ ok, pushesEnemyPack }`.
 */
export function canWolfEndOnHex(state, playerIdx, wolfType, targetHex) {
  if (!targetHex || targetHex.terrain === "chasm" || targetHex.terrain === "water") {
    return { ok: false, pushesEnemyPack: false };
  }
  if (targetHex.loneWolf || (targetHex.prey && targetHex.prey.count > 0)) {
    return { ok: false, pushesEnemyPack: false };
  }
  if (targetHex.pieces.length === 0) {
    return { ok: true, pushesEnemyPack: false };
  }
  if (targetHex.pieces.length >= 2) {
    return { ok: false, pushesEnemyPack: false };
  }

  // Genau 1 Figur auf dem Zielfeld
  const existing = targetHex.pieces[0];
  if (existing.owner === playerIdx) {
    // Eigene Figur: immer max. 2 Figuren pro Feld erlaubt
    return { ok: true, pushesEnemyPack: false };
  }

  // Fremde Figur (oder neutrales 3. KI-Rudel im 2P-Spiel)
  if (existing.neutral) {
    // Regel Seite 20: Figuren des 3. Rudels können nicht verdrängt/dominiert werden;
    // nur auf fremdem Bau (Den) dürfte man stehen, das 3. Rudel hat aber nur Pack/Alpha/Lair.
    return { ok: false, pushesEnemyPack: false };
  }

  if (existing.type === "den") {
    // Alpha und Rudelwolf dürfen auf alleinstehendem gegnerischem Bau stehen bleiben (2 Figuren max)
    return { ok: true, pushesEnemyPack: false };
  }

  if (existing.type === "pack" && wolfType === "alpha") {
    // Alpha darf alleinstehenden gegnerischen Rudelwolf verdrängen, falls ein Verdrängungsfeld existiert
    const pushDests = findPushDestinations(state.hexes, targetHex.id, existing.owner);
    if (pushDests.length > 0) {
      return { ok: true, pushesEnemyPack: true, pushDests };
    }
    return { ok: false, pushesEnemyPack: false };
  }

  return { ok: false, pushesEnemyPack: false };
}

/**
 * Liefert alle Felder, auf denen ein eigener Alpha-Wolf steht.
 */
export function getPlayerAlphaHexes(state, playerIdx) {
  const res = [];
  for (const hex of Object.values(state.hexes)) {
    for (const p of hex.pieces) {
      if (p.owner === playerIdx && p.type === "alpha") {
        res.push(hex);
        break;
      }
    }
  }
  return res;
}

/**
 * Liefert alle Felder mit eigenen Wölfen (Alpha oder Pack).
 */
export function getPlayerWolves(state, playerIdx) {
  const res = [];
  for (const hex of Object.values(state.hexes)) {
    for (let i = 0; i < hex.pieces.length; i++) {
      const p = hex.pieces[i];
      if (p.owner === playerIdx && (p.type === "alpha" || p.type === "pack")) {
        res.push({ hexId: hex.id, pieceIdx: i, type: p.type });
      }
    }
  }
  return res;
}

/**
 * Liefert alle gültigen Zielfelder für die Bewegung eines bestimmten Wolfes.
 */
export function getReachableDestinationsForWolf(state, catalog, playerIdx, fromHexId, wolfType, terrainFilter = null) {
  const attrs = getPlayerAttributes(state, catalog, playerIdx);
  const reachable = findReachableHexes(state.hexes, fromHexId, attrs.wolfSpeed);
  const targets = [];
  for (const [hexId, dist] of reachable.entries()) {
    const hex = state.hexes[hexId];
    if (terrainFilter && hex.terrain !== terrainFilter) continue;
    const check = canWolfEndOnHex(state, playerIdx, wolfType, hex);
    if (check.ok) {
      targets.push({ hexId, dist, terrain: hex.terrain, pushesEnemyPack: check.pushesEnemyPack, pushDests: check.pushDests || [] });
    }
  }
  return targets;
}

/**
 * Liefert alle gültigen Zielfelder für "Bau errichten" (Build Den).
 */
export function getLegalBuildDenTargets(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  const openTracks = [];
  if (player.tracks.packSpread < 4) openTracks.push("packSpread");
  if (player.tracks.wolfSpeed < 4) openTracks.push("wolfSpeed");
  if (player.tracks.howlRange < 4) openTracks.push("howlRange");
  if (openTracks.length === 0) return [];

  const alphas = getPlayerAlphaHexes(state, playerIdx);
  const candidates = new Set();
  for (const aHex of alphas) {
    candidates.add(aHex.id);
    for (const nId of aHex.neighbors) candidates.add(nId);
  }

  const targets = [];
  for (const hexId of candidates) {
    const hex = state.hexes[hexId];
    if (!hex || hex.terrain === "chasm" || hex.terrain === "water") continue;
    if (hex.loneWolf || (hex.prey && hex.prey.count > 0)) continue;
    if (hex.pieces.length >= 2) continue;
    // Kein Gebietsmarker (Bau/Lager) erlaubt, keine gegnerische Figur erlaubt
    if (hex.pieces.some((p) => p.type === "den" || p.type === "lair" || p.owner !== playerIdx)) continue;
    const pay = canPayTerrain(player, hex.terrain, 2);
    if (!pay.ok) continue;
    targets.push({ hexId, terrain: hex.terrain, openTracks, minBonusNeeded: pay.minBonusNeeded });
  }
  return targets;
}

/**
 * Liefert alle gültigen Zielfelder für "Bau zu Lager ausbauen" (Upgrade Den into Lair).
 */
export function getLegalUpgradeLairTargets(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  if (player.lairsPlaced >= 4) return [];

  // Regionen, in denen der Spieler bereits ein Lager hat (max. 1 Lager pro Region)
  const regionsWithLair = new Set();
  for (const hex of Object.values(state.hexes)) {
    if (hex.pieces.some((p) => p.owner === playerIdx && p.type === "lair")) {
      regionsWithLair.add(hex.regionId);
    }
  }

  const alphas = getPlayerAlphaHexes(state, playerIdx);
  const nearAlpha = new Set();
  for (const aHex of alphas) {
    nearAlpha.add(aHex.id);
    for (const nId of aHex.neighbors) nearAlpha.add(nId);
  }

  const targets = [];
  for (const hexId of nearAlpha) {
    const hex = state.hexes[hexId];
    if (!hex || !hex.adjacentToWater) continue;
    if (regionsWithLair.has(hex.regionId)) continue;
    if (!hex.pieces.some((p) => p.owner === playerIdx && p.type === "den")) continue;
    const pay = canPayTerrain(player, hex.terrain, 2);
    if (!pay.ok) continue;

    // Falls gegnerischer Wolf auf dem Feld steht, muss er verdrängbar sein
    const enemyWolf = hex.pieces.find((p) => p.owner !== playerIdx && (p.type === "pack" || p.type === "alpha"));
    let pushDests = [];
    if (enemyWolf) {
      pushDests = findPushDestinations(state.hexes, hex.id, enemyWolf.owner);
      if (pushDests.length === 0) continue;
    }

    targets.push({ hexId, terrain: hex.terrain, minBonusNeeded: pay.minBonusNeeded, pushesEnemy: Boolean(enemyWolf), pushDests });
  }
  return targets;
}

/**
 * Liefert alle gültigen Zielfelder für "Heulen" (Howl at Lone Wolf).
 */
export function getLegalHowlTargets(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  if (player.packWolvesPlaced >= 8) return [];

  const attrs = getPlayerAttributes(state, catalog, playerIdx);
  const alphas = getPlayerAlphaHexes(state, playerIdx);
  if (alphas.length === 0) return [];

  const targets = [];
  for (const hex of Object.values(state.hexes)) {
    if (!hex.loneWolf) continue;
    const inRange = alphas.some((a) => hexDist(a.q, a.r, hex.q, hex.r) <= attrs.howlRange);
    if (!inRange) continue;
    const pay = canPayTerrain(player, hex.terrain, 2);
    if (!pay.ok) continue;
    targets.push({ hexId: hex.id, terrain: hex.terrain, minBonusNeeded: pay.minBonusNeeded });
  }
  return targets;
}

/**
 * Liefert alle gültigen Zielfelder für "Dominieren" (Dominate opponent's Pack Wolf or Den).
 */
export function getLegalDominateTargets(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  const attrs = getPlayerAttributes(state, catalog, playerIdx);
  const alphas = getPlayerAlphaHexes(state, playerIdx);
  if (alphas.length === 0) return [];

  const openDenTracks = [];
  if (player.tracks.packSpread < 4) openDenTracks.push("packSpread");
  if (player.tracks.wolfSpeed < 4) openDenTracks.push("wolfSpeed");
  if (player.tracks.howlRange < 4) openDenTracks.push("howlRange");

  const targets = [];
  for (const hex of Object.values(state.hexes)) {
    if (hex.pieces.length === 0) continue;
    const inRange = alphas.some((a) => hexDist(a.q, a.r, hex.q, hex.r) <= attrs.howlRange);
    if (!inRange) continue;

    // Regel: Wenn 2 Figuren derselben Farbe auf einem Feld stehen, darf keine dominiert werden
    if (hex.pieces.length === 2 && hex.pieces[0].owner === hex.pieces[1].owner) continue;

    const pay = canPayTerrain(player, hex.terrain, 3);
    if (!pay.ok) continue;

    for (const p of hex.pieces) {
      if (p.owner === playerIdx || p.neutral) continue;
      if (p.type === "pack" && player.packWolvesPlaced < 8) {
        targets.push({
          hexId: hex.id,
          terrain: hex.terrain,
          targetType: "pack",
          targetOwner: p.owner,
          minBonusNeeded: pay.minBonusNeeded,
          openTracks: [],
        });
      } else if (p.type === "den" && openDenTracks.length > 0) {
        targets.push({
          hexId: hex.id,
          terrain: hex.terrain,
          targetType: "den",
          targetOwner: p.owner,
          minBonusNeeded: pay.minBonusNeeded,
          openTracks: openDenTracks,
        });
      }
    }
  }
  return targets;
}

/**
 * Platziert eine entfernte Figur auf dem nächsten freien Datum des Mondlicht-Plans
 * und merkt ggf. ausgelöste Regionen-Wertungen für das Zugende vor.
 */
function addToMoonlightBoard(state, item) {
  state.moonlightDate += 1;
  state.moonlightItems.push({ date: state.moonlightDate, ...item });

  const cfg = state.moonlightConfig;
  if (!state.scoredPhases.crescent && state.moonlightDate >= cfg.crescent && !state.pendingScoringPhases.includes("crescent")) {
    state.pendingScoringPhases.push("crescent");
  }
  if (!state.scoredPhases.quarter && state.moonlightDate >= cfg.quarter && !state.pendingScoringPhases.includes("quarter")) {
    state.pendingScoringPhases.push("quarter");
  }
  if (!state.scoredPhases.full && state.moonlightDate >= cfg.full && !state.pendingScoringPhases.includes("full")) {
    state.pendingScoringPhases.push("full");
  }
}

/**
 * Prüft automatische Jagd am Ende jeder Aktion für `playerIdx`.
 */
function checkAutomaticHunting(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  const boardKey = state.playerCount === 2 ? "twoPlayer" : "standard";
  const pb = catalog.factions.playerBoards[boardKey];
  const huntedNow = [];

  for (const hex of Object.values(state.hexes)) {
    if (!hex.prey || hex.prey.count <= 0) continue;
    if (player.huntedPrey.includes(hex.prey.type)) continue;

    // Zähle verschiedene angrenzende Felder mit mindestens einem Wolf (Alpha/Pack) von playerIdx
    let adjWolfHexes = 0;
    for (const nId of hex.neighbors) {
      const nh = state.hexes[nId];
      if (nh.pieces.some((p) => p.owner === playerIdx && (p.type === "alpha" || p.type === "pack"))) {
        adjWolfHexes += 1;
      }
    }
    if (adjWolfHexes >= 3) {
      const preyType = hex.prey.type;
      hex.prey.count -= 1;
      if (hex.prey.count <= 0) hex.prey = null;
      const slotIdx = player.huntedPrey.length;
      player.huntedPrey.push(preyType);
      const slotDef = pb.prey[slotIdx];
      if (slotDef && slotDef.bonus === "action") {
        player.bonusActions += 1;
      }
      huntedNow.push(preyType);
      const preyName = catalog.preyById[preyType]?.name || preyType;
      state.log.push(
        `🦌 ${player.name} jagt ${preyName}!${slotDef?.bonus === "action" ? " (+1 Bonus-Aktion)" : ""}`
      );
    }
  }
  return huntedNow;
}

/**
 * Schließt den aktuellen Zug ab, wertet ggf. ausgelöste Mondphasen aus und wechselt zum nächsten Spieler.
 */
function finishTurn(state, catalog) {
  // Mondlicht-Wertungen am Zugende durchführen
  while (state.pendingScoringPhases.length > 0) {
    const phase = state.pendingScoringPhases.shift();
    if (state.scoredPhases[phase]) continue;
    state.scoredPhases[phase] = true;
    const phaseName = catalog.board.scoringTokens[phase].label;
    const results = scoreMoonPhase(state, catalog, phase);
    state.lastScoringEvent = {
      id: `${state.turn}-${phase}-${state.moonlightDate}`,
      phase,
      phaseLabel: phaseName,
      turn: state.turn,
      results,
    };
    const summary = results
      .map((r) => {
        if (r.winners.length === 0) return `${r.regionName}: niemand`;
        const wNames = r.winners.map((w) => (w < 0 ? "3. KI-Rudel" : state.players[w].name)).join(" & ");
        let s = `${r.regionName}: ${wNames} (+${r.vpAwarded} SP)`;
        if (r.second !== null && r.second !== undefined) {
          const sName = r.second < 0 ? "3. KI-Rudel" : state.players[r.second].name;
          s += `, 2. ${sName} (+${r.secondVp} SP)`;
        }
        return s;
      })
      .join(" · ");
    state.log.push(`🌕 ${phaseName}-Wertung: ${summary}`);

    if (phase === "full") {
      state.phase = "gameover";
      state.finalStandings = computeFinalStandings(state, catalog);
      const winner = state.players[state.finalStandings[0].playerIdx];
      state.log.push(`🏆 Spielende! ${winner.name} gewinnt mit ${state.finalStandings[0].total} SP!`);
      return;
    }
  }

  // Nächster Spieler
  state.currentPlayer = (state.currentPlayer + 1) % state.playerCount;
  if (state.currentPlayer === 0) {
    state.turn += 1;
  }
  state.actionsLeft = 2;
  state.actionsTakenThisTurn = 0;
}

/**
 * Entfernt einen Bau von der Attribut-Leiste und gewährt sofortige Boni.
 */
function popDenFromTrack(state, catalog, player, track) {
  const boardKey = state.playerCount === 2 ? "twoPlayer" : "standard";
  const pb = catalog.factions.playerBoards[boardKey];
  const count = player.tracks[track];
  if (count >= 4) throw new Error(`Keine Baue mehr auf Leiste ${track}.`);
  const slot = pb[track].slots[count];
  player.tracks[track] = count + 1;
  if (slot.bonus === "action") player.bonusActions += 1;
  if (slot.bonus === "terrain") player.bonusTerrain += 1;
  return slot;
}

/**
 * Entfernt den nächsten Wolf aus dem Rudelwölfe-Bereich (Pack oder Alpha auf Platz 3 & 6).
 */
function popPackWolfFromBoard(state, catalog, player) {
  const boardKey = state.playerCount === 2 ? "twoPlayer" : "standard";
  const pb = catalog.factions.playerBoards[boardKey];
  if (player.packWolvesPlaced >= pb.packWolves.length) {
    throw new Error("Keine Wölfe mehr auf dem Spielertableau.");
  }
  const slot = pb.packWolves[player.packWolvesPlaced];
  player.packWolvesPlaced += 1;
  return slot.piece; // "pack" | "alpha"
}

/**
 * Führt eine Aktion aus. Standardmäßig unveränderlich (klont via fastCloneState).
 * Mit `inPlace = true` wird `state` direkt mutiert (für schnelle KI-Suche).
 * @param {any} state
 * @param {any} catalog
 * @param {any} action
 * @param {boolean} [inPlace]
 */
export function applyAction(state, catalog, action, inPlace = false) {
  const next = inPlace ? state : fastCloneState(state);
  const pIdx = next.currentPlayer;
  const player = next.players[pIdx];

  if (next.phase === "gameover") {
    throw new Error("Spiel ist bereits beendet.");
  }

  // --- SNAKE DRAFT ---
  if (next.phase === "draft") {
    if (action.type !== "draft_place") throw new Error("In der Startaufstellung nur draft_place erlaubt.");
    const legal = getLegalDraftHexes(next, pIdx);
    if (!legal.includes(action.hexId)) throw new Error(`Ungültiges Startfeld: ${action.hexId}`);
    const hex = next.hexes[action.hexId];
    hex.pieces.push({ owner: pIdx, type: "alpha", neutral: false });
    hex.pieces.push({ owner: pIdx, type: "pack", neutral: false });
    player.draftHexes.push(action.hexId);
    next.log.push(`🐺 ${player.name} platziert Alpha + Rudelwolf auf ${catalog.factions.terrainNamesDe[hex.terrain]}.`);

    next.draftStep += 1;
    if (next.draftStep >= next.draftOrder.length) {
      next.phase = "play";
      next.currentPlayer = 0;
      next.actionsLeft = 2;
      next.actionsTakenThisTurn = 0;
      next.log.push(`🌙 Alle Rudel platziert! ${next.players[0].name} beginnt Runde 1.`);
    } else {
      next.currentPlayer = next.draftOrder[next.draftStep];
    }
    return next;
  }

  // --- BONUS-AKTION AKTIVIEREN ---
  if (action.type === "use_bonus_action") {
    if (player.bonusActions <= 0) throw new Error("Keine Bonus-Aktion verfügbar.");
    player.bonusActions -= 1;
    next.actionsLeft += 1;
    next.log.push(`⚡ ${player.name} setzt einen Bonus-Aktionsmarker ein (+1 Aktion).`);
    return next;
  }

  // --- ZUG BEENDEN ---
  if (action.type === "end_turn") {
    if (next.actionsLeft > 0 && next.actionsTakenThisTurn === 0) {
      // Erlaubt Passen nur wenn wirklich keine Aktion möglich oder bereits fertig
    }
    finishTurn(next, catalog);
    return next;
  }

  if (next.actionsLeft <= 0) {
    throw new Error("Keine Aktionen mehr übrig (Bonus-Aktion nutzen oder Zug beenden).");
  }

  const attrs = getPlayerAttributes(next, catalog, pIdx);
  const tName = (t) => catalog.factions.terrainNamesDe[t] || t;

  // --- 1. BEWEGEN (MOVE) ---
  if (action.type === "move") {
    const { terrain, moves, bonusTerrainUsed, tileIndices } = action;
    if (!Array.isArray(moves) || moves.length === 0 || moves.length > attrs.packSpread) {
      throw new Error(`Ungültige Anzahl bewegter Wölfe (1–${attrs.packSpread}).`);
    }
    payTerrainCost(player, terrain, 1, bonusTerrainUsed, tileIndices);

    // Wölfe sequenziell bewegen (jeder Wolf darf max. 1× pro Move-Aktion bewegt werden)
    const movedRefs = new Set();
    for (const mv of moves) {
      const fromHex = next.hexes[mv.fromHexId];
      const toHex = next.hexes[mv.toHexId];
      if (!fromHex || !toHex) throw new Error("Ungültiges Start- oder Zielfeld.");
      if (toHex.terrain !== terrain) throw new Error(`Zielfeld muss ${terrain} sein.`);

      const pieceIdx = fromHex.pieces.findIndex(
        (p, idx) => p.owner === pIdx && p.type === mv.wolfType && !movedRefs.has(`${mv.fromHexId}:${idx}`)
      );
      if (pieceIdx === -1) throw new Error("Wolf auf Startfeld nicht gefunden.");

      const reachable = findReachableHexes(next.hexes, mv.fromHexId, attrs.wolfSpeed);
      if (!reachable.has(mv.toHexId)) throw new Error("Zielfeld außerhalb der Geschwindigkeit.");

      const check = canWolfEndOnHex(next, pIdx, mv.wolfType, toHex);
      if (!check.ok) throw new Error("Zielfeld kann nicht betreten werden.");

      // Verdrängung gegnerischer Rudelwolf durch Alpha
      if (check.pushesEnemyPack) {
        const enemyIdx = toHex.pieces.findIndex((p) => p.owner !== pIdx && p.type === "pack");
        const enemyPiece = toHex.pieces.splice(enemyIdx, 1)[0];
        const pushDests = findPushDestinations(next.hexes, toHex.id, enemyPiece.owner);
        const destId = mv.pushToHexId && pushDests.includes(mv.pushToHexId) ? mv.pushToHexId : pushDests[0];
        if (!destId) throw new Error("Kein Verdrängungsfeld verfügbar.");
        next.hexes[destId].pieces.push(enemyPiece);
      }

      const [movedPiece] = fromHex.pieces.splice(pieceIdx, 1);
      toHex.pieces.push(movedPiece);
      movedRefs.add(`${mv.toHexId}:${toHex.pieces.length - 1}`);
    }

    next.log.push(`🐾 ${player.name} bewegt ${moves.length} Wolf${moves.length > 1 ? "e" : ""} auf ${tName(terrain)}.`);
  }

  // --- 2. BAU ERRICHTEN (BUILD DEN) ---
  else if (action.type === "build_den") {
    const { hexId, track, bonusTerrainUsed, tileIndices } = action;
    const legal = getLegalBuildDenTargets(next, catalog, pIdx);
    const target = legal.find((t) => t.hexId === hexId && t.openTracks.includes(track));
    if (!target) throw new Error("Ungültiges Feld oder Attribut-Leiste für Bau.");
    const hex = next.hexes[hexId];
    payTerrainCost(player, hex.terrain, 2, bonusTerrainUsed, tileIndices);
    popDenFromTrack(next, catalog, player, track);
    hex.pieces.push({ owner: pIdx, type: "den", neutral: false });
    const trackLabel = track === "packSpread" ? "Rudelbreite" : track === "wolfSpeed" ? "Geschwindigkeit" : "Heulreichweite";
    next.log.push(`🏠 ${player.name} errichtet einen Bau auf ${tName(hex.terrain)} (Upgrade: ${trackLabel}).`);
  }

  // --- 3. BAU ZU LAGER AUSBAUEN (UPGRADE LAIR) ---
  else if (action.type === "upgrade_lair") {
    const { hexId, pushToHexId, bonusTerrainUsed, tileIndices } = action;
    const legal = getLegalUpgradeLairTargets(next, catalog, pIdx);
    const target = legal.find((t) => t.hexId === hexId);
    if (!target) throw new Error("Ungültiges Feld für Lager-Ausbau.");
    const hex = next.hexes[hexId];
    payTerrainCost(player, hex.terrain, 2, bonusTerrainUsed, tileIndices);

    // Eigenen Bau entfernen -> Mondlicht-Plan
    const denIdx = hex.pieces.findIndex((p) => p.owner === pIdx && p.type === "den");
    hex.pieces.splice(denIdx, 1);
    addToMoonlightBoard(next, { type: "den", owner: pIdx });

    // Gegnerischen Wolf ggf. verdrängen
    const enemyIdx = hex.pieces.findIndex((p) => p.owner !== pIdx && (p.type === "pack" || p.type === "alpha"));
    if (enemyIdx !== -1) {
      const enemyPiece = hex.pieces.splice(enemyIdx, 1)[0];
      const pushDests = findPushDestinations(next.hexes, hex.id, enemyPiece.owner);
      const destId = pushToHexId && pushDests.includes(pushToHexId) ? pushToHexId : pushDests[0];
      next.hexes[destId].pieces.push(enemyPiece);
    }

    // Lager platzieren + Bonus-Geländemarker
    player.lairsPlaced += 1;
    player.bonusTerrain += 1;
    hex.pieces.push({ owner: pIdx, type: "lair", neutral: false });
    next.log.push(`🏔️ ${player.name} baut ein Lager auf ${tName(hex.terrain)} (+1 Bonus-Gelände).`);
  }

  // --- 4. HEULEN (HOWL) ---
  else if (action.type === "howl") {
    const { hexId, bonusTerrainUsed, tileIndices } = action;
    const legal = getLegalHowlTargets(next, catalog, pIdx);
    if (!legal.some((t) => t.hexId === hexId)) throw new Error("Ungültiges Ziel für Heulen.");
    const hex = next.hexes[hexId];
    payTerrainCost(player, hex.terrain, 2, bonusTerrainUsed, tileIndices);

    hex.loneWolf = false;
    addToMoonlightBoard(next, { type: "loneWolf", owner: -1 });
    const newPieceType = popPackWolfFromBoard(next, catalog, player);
    hex.pieces.push({ owner: pIdx, type: newPieceType, neutral: false });
    next.log.push(`🌕 ${player.name} heult auf ${tName(hex.terrain)} und rekrutiert einen ${newPieceType === "alpha" ? "Alpha-Wolf" : "Rudelwolf"}!`);
  }

  // --- 5. DOMINIEREN (DOMINATE) ---
  else if (action.type === "dominate") {
    const { hexId, targetType, track, bonusTerrainUsed, tileIndices } = action;
    const legal = getLegalDominateTargets(next, catalog, pIdx);
    const target = legal.find((t) => t.hexId === hexId && (!targetType || t.targetType === targetType));
    if (!target) throw new Error("Ungültiges Ziel für Dominieren.");
    const hex = next.hexes[hexId];
    payTerrainCost(player, hex.terrain, 3, bonusTerrainUsed, tileIndices);

    const pieceIdx = hex.pieces.findIndex((p) => p.owner !== pIdx && !p.neutral && p.type === target.targetType);
    const removed = hex.pieces.splice(pieceIdx, 1)[0];
    addToMoonlightBoard(next, { type: removed.type, owner: removed.owner });

    if (target.targetType === "pack") {
      const newPieceType = popPackWolfFromBoard(next, catalog, player);
      hex.pieces.push({ owner: pIdx, type: newPieceType, neutral: false });
      next.log.push(`⚔️ ${player.name} dominiert einen Rudelwolf auf ${tName(hex.terrain)}!`);
    } else {
      const useTrack = track && target.openTracks.includes(track) ? track : target.openTracks[0];
      popDenFromTrack(next, catalog, player, useTrack);
      hex.pieces.push({ owner: pIdx, type: "den", neutral: false });
      next.log.push(`⚔️ ${player.name} dominiert einen gegnerischen Bau auf ${tName(hex.terrain)}!`);
    }
  } else {
    throw new Error(`Unbekannte Aktion: ${action.type}`);
  }

  // Automatische Jagd nach jeder Aktion prüfen
  checkAutomaticHunting(next, catalog, pIdx);

  next.actionsLeft -= 1;
  next.actionsTakenThisTurn += 1;

  // Wenn keine Aktionen und keine Bonus-Aktionen mehr übrig -> Zug automatisch beenden
  if (next.actionsLeft <= 0 && player.bonusActions <= 0) {
    finishTurn(next, catalog);
  }

  return next;
}
