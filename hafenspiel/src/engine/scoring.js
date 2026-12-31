// @ts-check
/**
 * Exakte Portus-Endwertung & Live-Punkteberechnung.
 */

/**
 * Zählt Schiffe eines Spielers außerhalb des Küstenbereichs.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function countOpenSeaShips(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  let count = 0;
  for (const ship of player.mapShips) {
    const node = catalog.nodesById[ship.nodeId];
    if (node && !node.coastal) count++;
  }
  return count;
}

/**
 * Zählt Schiffe eines Spielers auf Zielfeldern.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function countDestinationShips(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  let count = 0;
  for (const ship of player.mapShips) {
    const node = catalog.nodesById[ship.nodeId];
    if (node && node.kind === "destination") count++;
  }
  return count;
}

/**
 * Berechnet detaillierte Punkte-Aufschlüsselung für einen Spieler.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function scorePlayer(state, catalog, playerIdx) {
  const p = state.players[playerIdx];
  const rewardRow = catalog.board.rewardTrack[Math.min(12, Math.max(0, p.rewardLevel))];

  // Basis-Symbole auf den Leisten (jedes entfernte Feld = 1 Symbol)
  const trackBuildings = p.constructionBuilt;
  const trackShips = p.shipbuildingBuilt;
  const baseAmphorae = p.amphorae;

  // Bonus-Symbole durch eigene Handelshäfen
  let bonusBuildings = 0;
  let bonusShips = 0;
  let bonusAmphorae = 0;
  let bonusWild = 0;
  let bonusExotic = 0;

  const ownedPorts = getOwnedPortTiles(state, playerIdx);
  for (const port of ownedPorts) {
    if (port.kind === "endgame_symbol") {
      if (port.symbol === "building") bonusBuildings += port.amount;
      if (port.symbol === "ship") bonusShips += port.amount;
      if (port.symbol === "amphora") bonusAmphorae += port.amount;
    } else if (port.kind === "endgame_animals") {
      bonusWild += port.wild || 0;
      bonusExotic += port.exotic || 0;
    }
  }

  const totalBuildings = trackBuildings + bonusBuildings;
  const totalShips = trackShips + bonusShips;
  const totalAmphorae = baseAmphorae + bonusAmphorae;

  // 2. Belohnungsleiste × Symbole
  const buildingPoints = totalBuildings * rewardRow.building;
  const shipPoints = totalShips * rewardRow.ship;
  const amphoraPoints = totalAmphorae * rewardRow.amphora;

  // 3. Symbol-Sets (Wildtier + Exotisches Tier + Grüner Adliger + Lila Adliger = 12 SP)
  let wild = bonusWild;
  let exotic = bonusExotic;
  for (const d of p.discoveries) {
    wild += d.wild || 0;
    exotic += d.exotic || 0;
  }
  let nobleGreen = 0;
  let noblePurple = 0;
  for (const o of p.fulfilledOrders) {
    nobleGreen += o.nobles?.green || 0;
    noblePurple += o.nobles?.purple || 0;
  }
  const sets = Math.min(wild, exotic, nobleGreen, noblePurple);
  const setPoints = sets * 12;

  // 1. Handelshäfen mit direkten SP-Multiplikatoren
  const openSeaShips = countOpenSeaShips(state, catalog, playerIdx);
  let tradePortPoints = 0;
  for (const port of ownedPorts) {
    if (port.kind === "endgame_sp_per") {
      if (port.per === "building") tradePortPoints += totalBuildings * port.sp;
      else if (port.per === "ship") tradePortPoints += totalShips * port.sp;
      else if (port.per === "amphora") tradePortPoints += totalAmphorae * port.sp;
      else if (port.per === "set") tradePortPoints += sets * port.sp;
      else if (port.per === "open_sea_ship") tradePortPoints += openSeaShips * port.sp;
    }
  }

  // 4. Zielfelder
  let destinationPoints = 0;
  for (const destState of state.board.destinations) {
    const arrivalIdx = destState.arrivals.indexOf(playerIdx);
    if (arrivalIdx === -1) continue;
    const tile = destState.tile;
    if (tile.kind === "endgame_sp_per") {
      const mult = arrivalIdx === 0 ? tile.first : tile.other;
      if (tile.per === "building") destinationPoints += totalBuildings * mult;
      else if (tile.per === "ship") destinationPoints += totalShips * mult;
      else if (tile.per === "amphora") destinationPoints += totalAmphorae * mult;
    }
  }

  // 5. Ehrenkarten (je 12 SP)
  const honorPoints = p.honors.length * 12;

  const total =
    buildingPoints +
    shipPoints +
    amphoraPoints +
    setPoints +
    tradePortPoints +
    destinationPoints +
    honorPoints;

  return {
    playerIdx,
    name: p.name,
    color: p.color,
    rewardLevel: p.rewardLevel,
    trackBuildings,
    trackShips,
    totalBuildings,
    totalShips,
    totalAmphorae,
    wild,
    exotic,
    nobleGreen,
    noblePurple,
    sets,
    openSeaShips,
    buildingPoints,
    shipPoints,
    amphoraPoints,
    setPoints,
    tradePortPoints,
    destinationPoints,
    honorPoints,
    honorsCount: p.honors.length,
    gold: p.resources.gold,
    total,
  };
}

/**
 * Alle Start- und Handelshäfen, auf denen der Spieler eine Bauscheibe hat.
 * @param {any} state
 * @param {number} playerIdx
 */
export function getOwnedPortTiles(state, playerIdx) {
  const out = [];
  for (const sp of Object.values(state.board.startPorts)) {
    if (sp.discs.includes(playerIdx)) out.push(sp.tile);
  }
  for (const tp of Object.values(state.board.tradePorts)) {
    if (tp.discs.includes(playerIdx)) out.push(tp.tile);
  }
  return out;
}

/**
 * Erstellt die sortierte Endwertung für alle Spieler.
 * @param {any} state
 * @param {any} catalog
 */
export function scoreAllPlayers(state, catalog) {
  const rows = state.players.map((_, idx) => scorePlayer(state, catalog, idx));
  rows.sort((a, b) => b.total - a.total || b.gold - a.gold);
  return rows;
}
