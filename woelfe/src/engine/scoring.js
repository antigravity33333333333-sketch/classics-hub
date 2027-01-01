// @ts-check
/**
 * Regionen-Wertung (Kontrolle & Gleichstände) und Endwertung für Die Wölfe.
 */

export const PIECE_CONTROL = {
  den: 1,
  pack: 1,
  alpha: 1,
  lair: 3,
};

/**
 * Berechnet Kontrolle & Alpha-Anzahl je Spieler (inkl. neutralem 3. KI-Rudel `-1` im 2P-Spiel) in einer Region.
 * @param {any} state
 * @param {string} regionId
 */
export function tallyRegionControl(state, regionId) {
  /** @type {Map<number, { owner: number, control: number, alphas: number }>} */
  const map = new Map();
  for (const hex of Object.values(state.hexes)) {
    if (hex.regionId !== regionId) continue;
    for (const p of hex.pieces) {
      let entry = map.get(p.owner);
      if (!entry) {
        entry = { owner: p.owner, control: 0, alphas: 0 };
        map.set(p.owner, entry);
      }
      entry.control += PIECE_CONTROL[p.type] || 0;
      if (p.type === "alpha") entry.alphas += 1;
    }
  }
  const list = Array.from(map.values()).filter((e) => e.control > 0);
  list.sort((a, b) => b.control - a.control || b.alphas - a.alphas);
  return list;
}

/**
 * Wertet alle Regionen mit passendem Mondphasen-Marker (`crescent` | `quarter` | `full`) aus.
 * Mutiert `state` direkt (vergibt SP-Marker, entfernt Regionen-Marker) und liefert Log-Einträge.
 * @param {any} state
 * @param {any} catalog
 * @param {"crescent"|"quarter"|"full"} phase
 */
export function scoreMoonPhase(state, catalog, phase) {
  const tokenDef = catalog.board.scoringTokens[phase];
  const results = [];

  for (const region of state.regions) {
    if (!region.tokenStack || region.tokenStack.length === 0) continue;
    const topToken = region.tokenStack[0];
    if (topToken !== phase) continue;

    // Remove top token from region
    region.tokenStack.shift();

    const standings = tallyRegionControl(state, region.id);
    if (standings.length === 0) {
      results.push({
        regionId: region.id,
        regionName: region.name,
        phase,
        winners: [],
        second: null,
        tiedFirst: false,
        standings: [],
      });
      continue;
    }

    const best = standings[0];
    const tiedFirst = standings.filter(
      (s) => s.control === best.control && s.alphas === best.alphas
    );

    if (tiedFirst.length > 1) {
      // Unbroken tie for 1st: each tied player gets lower value, nobody else scores, Region Scoring Token discarded
      for (const t of tiedFirst) {
        if (t.owner >= 0) {
          state.players[t.owner].regionVp += tokenDef.second;
        }
      }
      results.push({
        regionId: region.id,
        regionName: region.name,
        phase,
        winners: tiedFirst.map((t) => t.owner),
        vpAwarded: tokenDef.second,
        second: null,
        tiedFirst: true,
        standings,
      });
    } else {
      // Clear 1st place
      if (best.owner >= 0) {
        state.players[best.owner].regionVp += tokenDef.first;
        state.players[best.owner].regionTokensWon += 1;
      }
      let secondOwner = null;
      const rest = standings.slice(1);
      if (rest.length > 0) {
        const sec = rest[0];
        const tiedSecond = rest.filter(
          (s) => s.control === sec.control && s.alphas === sec.alphas
        );
        if (tiedSecond.length === 1) {
          secondOwner = sec.owner;
          if (sec.owner >= 0) {
            state.players[sec.owner].regionVp += tokenDef.second;
          }
        }
      }
      results.push({
        regionId: region.id,
        regionName: region.name,
        phase,
        winners: [best.owner],
        vpAwarded: tokenDef.first,
        second: secondOwner,
        secondVp: secondOwner !== null ? tokenDef.second : 0,
        tiedFirst: false,
        standings,
      });
    }
  }

  return results;
}

/**
 * Berechnet den aktuellen Punktestand (Aufschlüsselung + Gesamt) für einen Spieler.
 * @param {any} state
 * @param {any} catalog
 * @param {number} playerIdx
 */
export function computePlayerScore(state, catalog, playerIdx) {
  const player = state.players[playerIdx];
  const boardKey = state.playerCount === 2 ? "twoPlayer" : "standard";
  const pb = catalog.factions.playerBoards[boardKey];

  const trackHighestVp = (slots, removedCount) => {
    let best = 0;
    for (let i = 0; i < removedCount && i < slots.length; i++) {
      if (slots[i].vp > best) best = slots[i].vp;
    }
    return best;
  };

  const packSpreadVp = trackHighestVp(pb.packSpread.slots, player.tracks.packSpread);
  const wolfSpeedVp = trackHighestVp(pb.wolfSpeed.slots, player.tracks.wolfSpeed);
  const howlRangeVp = trackHighestVp(pb.howlRange.slots, player.tracks.howlRange);
  const lairsVp = trackHighestVp(pb.lairs, player.lairsPlaced);
  const preyVp = trackHighestVp(pb.prey, player.huntedPrey.length);
  const packWolvesVp = trackHighestVp(pb.packWolves, player.packWolvesPlaced);
  const regionVp = player.regionVp;

  const total =
    packSpreadVp +
    wolfSpeedVp +
    howlRangeVp +
    lairsVp +
    preyVp +
    packWolvesVp +
    regionVp;

  let wolvesOnBoard = 0;
  for (const hex of Object.values(state.hexes)) {
    for (const p of hex.pieces) {
      if (p.owner === playerIdx && (p.type === "alpha" || p.type === "pack")) {
        wolvesOnBoard += 1;
      }
    }
  }

  return {
    playerIdx,
    total,
    regionVp,
    packSpreadVp,
    wolfSpeedVp,
    howlRangeVp,
    lairsVp,
    preyVp,
    packWolvesVp,
    regionTokensWon: player.regionTokensWon,
    wolvesOnBoard,
  };
}

/**
 * Berechnet die vollständige Endwertung inkl. Tie-Breaker:
 * 1. Gesamtpunkte
 * 2. Meiste gewonnene Regionen-Wertungsmarker (1. Plätze)
 * 3. Meiste Wölfe auf dem Spielplan
 */
export function computeFinalStandings(state, catalog) {
  const scores = state.players.map((_, idx) => computePlayerScore(state, catalog, idx));
  scores.sort(
    (a, b) =>
      b.total - a.total ||
      b.regionTokensWon - a.regionTokensWon ||
      b.wolvesOnBoard - a.wolvesOnBoard
  );
  return scores;
}
