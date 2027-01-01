// Reine Wertungslogik für Puerto Rico 1897 (Grundspiel).
// 100 % Node-kompatibel.

export function countPlayerWorkers(p) {
  let n = p.portraitWorkers || 0;
  for (const e of p.estates) n += e.workers || 0;
  for (const b of p.buildings) n += b.workers || 0;
  return n;
}

export function countPlayerGoods(p) {
  let n = 0;
  for (const k in p.goods) n += p.goods[k] || 0;
  return n;
}

export function hasActiveBuilding(p, id) {
  const b = p.buildings.find((x) => x.id === id);
  return !!(b && b.workers > 0);
}

export function countOccupiedQuarries(p) {
  let n = 0;
  for (const e of p.estates) {
    if (e.type === 'quarry' && e.workers > 0) n++;
  }
  return n;
}

export function scoreExpandedBonus(player, catalog, bId) {
  const def = catalog.buildings[bId];
  if (!def || def.size !== 2) return 0;
  switch (bId) {
    case 'fireStation': {
      let bonus = 0;
      for (const b of player.buildings) {
        const bd = catalog.buildings[b.id];
        if (!bd || bd.kind !== 'production') continue;
        // Kleine Produktionsgebäude (1 Platz) = 1 SP, große (2-3 Plätze) = 2 SP
        bonus += bd.slots === 1 ? 1 : 2;
      }
      return bonus;
    }
    case 'residence': {
      const c = player.estates.length;
      if (c >= 12) return 7;
      if (c === 11) return 6;
      if (c === 10) return 5;
      return 4;
    }
    case 'fortress': {
      return Math.floor(countPlayerWorkers(player) / 3);
    }
    case 'customsHouse': {
      return Math.floor((player.vpTokens || 0) / 4);
    }
    case 'cityHall': {
      let n = 0;
      for (const b of player.buildings) {
        const bd = catalog.buildings[b.id];
        if (bd && bd.kind === 'commercial') n++;
      }
      return n;
    }
    default:
      return 0;
  }
}

export function scorePlayerBreakdown(player, catalog) {
  const vpTokens = player.vpTokens || 0;
  let buildingVp = 0;
  let expandedBonus = 0;
  const expandedDetails = [];

  for (const b of player.buildings) {
    const def = catalog.buildings[b.id];
    if (!def) continue;
    buildingVp += def.vp;
    if (def.size === 2 && b.workers > 0) {
      const bonus = scoreExpandedBonus(player, catalog, b.id);
      expandedBonus += bonus;
      expandedDetails.push({ id: b.id, name: def.name, bonus });
    }
  }

  const total = vpTokens + buildingVp + expandedBonus;
  const tieBreaker = (player.coins || 0) + countPlayerGoods(player);
  return {
    playerId: player.id,
    name: player.name,
    vpTokens,
    buildingVp,
    expandedBonus,
    expandedDetails,
    total,
    coins: player.coins || 0,
    goodsCount: countPlayerGoods(player),
    tieBreaker,
  };
}

export function computeStandings(state, catalog) {
  const rows = state.players.map((p) => scorePlayerBreakdown(p, catalog));
  rows.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    if (b.tieBreaker !== a.tieBreaker) return b.tieBreaker - a.tieBreaker;
    return a.playerId - b.playerId;
  });
  let rank = 1;
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && (rows[i].total !== rows[i - 1].total || rows[i].tieBreaker !== rows[i - 1].tieBreaker)) {
      rank = i + 1;
    }
    rows[i].rank = rank;
  }
  return rows;
}
