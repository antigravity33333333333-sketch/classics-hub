// Reine, UI-freie Regel-Engine für Puerto Rico 1897 Special Edition (Grundspiel, 2–5 Spieler).
// 100 % Node.js-fähig für Tests & KI-Benchmarks.
import { randInt, shuffleInPlace, seedFrom } from './rng.js';
import {
  countOccupiedQuarries,
  countPlayerGoods,
  hasActiveBuilding,
  computeStandings,
} from './scoring.js';

export const GOODS = ['corn', 'fruit', 'sugar', 'tobacco', 'coffee'];
export const GOOD_PRICE = { corn: 0, fruit: 1, sugar: 2, tobacco: 3, coffee: 4 };
export const FACTORY_BONUS = { 0: 0, 1: 0, 2: 1, 3: 2, 4: 3, 5: 5 };

function emptyGoods() {
  return { corn: 0, fruit: 0, sugar: 0, tobacco: 0, coffee: 0 };
}

export function fastCloneState(s) {
  return {
    seed: s.seed,
    rng: s.rng,
    playerCount: s.playerCount,
    round: s.round,
    governorId: s.governorId,
    rolePickCount: s.rolePickCount,
    rolesPerRound: s.rolesPerRound,
    status: s.status,
    phase: s.phase, // 'pick_role' | 'role_action' | 'craftsman_bonus' | 'captain_store' | 'game_over'
    pendingEnd: s.pendingEnd,
    endReason: s.endReason,
    currentRole: s.currentRole,
    roleOwnerId: s.roleOwnerId,
    activePlayerId: s.activePlayerId,
    turnOrder: s.turnOrder.slice(),
    turnIdx: s.turnIdx,
    roles: s.roles.map((r) => ({ id: r.id, coins: r.coins, takenBy: r.takenBy })),
    estateBag: s.estateBag.slice(),
    estateDiscard: s.estateDiscard.slice(),
    openEstates: s.openEstates.slice(),
    quarrySupply: s.quarrySupply,
    workRegister: s.workRegister,
    workerSupply: s.workerSupply,
    vpSupply: s.vpSupply,
    goodsSupply: { ...s.goodsSupply },
    buildingsSupply: { ...s.buildingsSupply },
    tradingHouse: s.tradingHouse.slice(),
    ships: s.ships.map((sh) => ({ id: sh.id, cap: sh.cap, good: sh.good, count: sh.count })),
    captainState: s.captainState
      ? {
          loadedAny: s.captainState.loadedAny,
          wharfUsed: { ...s.captainState.wharfUsed },
          consecutiveSkips: s.captainState.consecutiveSkips,
        }
      : null,
    craftsmanState: s.craftsmanState
      ? {
          producedByOwner: { ...s.craftsmanState.producedByOwner },
        }
      : null,
    planterState: s.planterState
      ? {
          haciendaUsed: { ...s.planterState.haciendaUsed },
        }
      : null,
    storeQueue: s.storeQueue ? s.storeQueue.slice() : null,
    players: s.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      botLevel: p.botLevel,
      color: p.color,
      coins: p.coins,
      vpTokens: p.vpTokens,
      portraitWorkers: p.portraitWorkers,
      hasWharfToken: p.hasWharfToken,
      goods: { ...p.goods },
      estates: p.estates.map((e) => ({ type: e.type, workers: e.workers })),
      buildings: p.buildings.map((b) => ({ id: b.id, workers: b.workers })),
    })),
    standings: s.standings ? s.standings.slice() : null,
    log: s.log ? s.log.slice(-40) : [],
    seq: s.seq,
  };
}

function addLog(state, msg) {
  if (!state.log) state.log = [];
  state.log.push({ seq: ++state.seq, round: state.round, msg });
  if (state.log.length > 80) state.log.shift();
}

export function getBuildingSlotsUsed(player, catalog) {
  let n = 0;
  for (const b of player.buildings) n += catalog.buildings[b.id]?.size || 1;
  return n;
}

export function getFreeBuildingSlots(player, catalog) {
  return (catalog.setup.buildingSlots || 12) - getBuildingSlotsUsed(player, catalog);
}

export function getEmptyBuildingWorkerSlots(state, catalog) {
  let total = 0;
  for (const p of state.players) {
    for (const b of p.buildings) {
      const def = catalog.buildings[b.id];
      if (!def) continue;
      total += Math.max(0, def.slots - b.workers);
    }
  }
  return total;
}

export function getBuildingCost(catalog, player, bId, isBuilderAdvantage = false) {
  const def = catalog.buildings[bId];
  if (!def) return 999;
  const maxQ = catalog.setup.quarryCap?.[String(def.vp)] ?? def.vp;
  const qDiscount = Math.min(countOccupiedQuarries(player), maxQ);
  const adv = isBuilderAdvantage ? 1 : 0;
  return Math.max(0, def.cost - qDiscount - adv);
}

export function computeProduction(player, catalog) {
  const prod = emptyGoods();
  const occEst = emptyGoods();
  for (const e of player.estates) {
    if (e.workers > 0 && e.type !== 'quarry') occEst[e.type]++;
  }
  // Mais braucht kein Produktionsgebäude
  prod.corn = occEst.corn;
  const occBld = { fruit: 0, sugar: 0, tobacco: 0, coffee: 0 };
  for (const b of player.buildings) {
    const def = catalog.buildings[b.id];
    if (def && def.kind === 'production' && b.workers > 0 && def.good) {
      occBld[def.good] += b.workers;
    }
  }
  for (const g of ['fruit', 'sugar', 'tobacco', 'coffee']) {
    prod[g] = Math.min(occEst[g], occBld[g]);
  }
  return prod;
}

function awardVp(state, player, amount) {
  if (amount <= 0) return;
  player.vpTokens += amount;
  state.vpSupply -= amount;
  if (state.vpSupply <= 0) {
    state.vpSupply = 0;
    if (!state.pendingEnd) state.pendingEnd = 'vp_depleted';
  }
}

function takeWorkerFromSupplyOrRegister(state) {
  if (state.workerSupply > 0) {
    state.workerSupply--;
    return true;
  }
  if (state.workRegister > 0) {
    state.workRegister--;
    return true;
  }
  return false;
}

function drawEstateFromBag(state) {
  if (state.estateBag.length === 0 && state.estateDiscard.length > 0) {
    state.estateBag = state.estateDiscard.slice();
    state.estateDiscard = [];
    shuffleInPlace(state, state.estateBag);
  }
  if (state.estateBag.length === 0) return null;
  return state.estateBag.pop();
}

function refillOpenEstates(state) {
  for (const t of state.openEstates) state.estateDiscard.push(t);
  state.openEstates = [];
  const target = state.playerCount + 1;
  for (let i = 0; i < target; i++) {
    const t = drawEstateFromBag(state);
    if (!t) break;
    state.openEstates.push(t);
  }
}

const DEFAULT_COLORS = ['#c0392b', '#2980b9', '#27ae60', '#d68910', '#8e44ad'];

export function createGame(catalog, options = {}) {
  const playerDefs = options.players || [
    { name: 'Du', isBot: false },
    { name: 'Bot 1', isBot: true, botLevel: 'v2' },
    { name: 'Bot 2', isBot: true, botLevel: 'v2' },
  ];
  const n = playerDefs.length;
  const cfg = catalog.setup.players[String(n)];
  if (!cfg) throw new Error(`Ungültige Spieleranzahl: ${n}`);

  const seed = seedFrom(options.seed ?? Date.now());
  const state = {
    seed,
    rng: seed,
    playerCount: n,
    round: 1,
    governorId: 0,
    rolePickCount: 0,
    rolesPerRound: cfg.rolesPerPlayer || 1,
    status: 'playing',
    phase: 'pick_role',
    pendingEnd: null,
    endReason: null,
    currentRole: null,
    roleOwnerId: null,
    activePlayerId: 0,
    turnOrder: [],
    turnIdx: 0,
    roles: cfg.roles.map((id) => ({ id, coins: 0, takenBy: null })),
    estateBag: [],
    estateDiscard: [],
    openEstates: [],
    quarrySupply: catalog.setup.quarries - (cfg.removeQuarries || 0),
    workRegister: n,
    workerSupply: cfg.workers - n,
    vpSupply: cfg.vp,
    goodsSupply: emptyGoods(),
    buildingsSupply: {},
    tradingHouse: [],
    ships: cfg.ships.map((cap, i) => ({ id: i, cap, good: null, count: 0 })),
    captainState: null,
    craftsmanState: null,
    planterState: null,
    storeQueue: null,
    players: playerDefs.map((pd, i) => ({
      id: i,
      name: pd.name || `Spieler ${i + 1}`,
      isBot: !!pd.isBot,
      botLevel: pd.botLevel || 'v2',
      color: pd.color || DEFAULT_COLORS[i % DEFAULT_COLORS.length],
      coins: cfg.coins,
      vpTokens: 0,
      portraitWorkers: 0,
      hasWharfToken: false,
      goods: emptyGoods(),
      estates: [{ type: cfg.startEstates[i], workers: 0 }],
      buildings: [],
    })),
    standings: null,
    log: [],
    seq: 0,
  };

  // Gütervorrat
  for (const g of catalog.setup.goods) {
    state.goodsSupply[g.id] = g.crates - (cfg.removeCratesEach || 0);
  }
  // Gebäudeverfügbarkeit
  for (const id of catalog.order) {
    const def = catalog.buildings[id];
    if (n === 2) {
      if (def.size === 2) state.buildingsSupply[id] = 1;
      else if (def.kind === 'production') state.buildingsSupply[id] = Math.min(def.count, cfg.productionCopies);
      else state.buildingsSupply[id] = Math.min(def.count, cfg.commercialCopies);
    } else {
      state.buildingsSupply[id] = def.count;
    }
  }
  // Plantagenbeutel
  const remEach = cfg.removeEstatesEach || 0;
  for (const g of GOODS) {
    let count = catalog.setup.estates[g] - remEach;
    // Startplantagen der Spieler abziehen
    for (const se of cfg.startEstates) if (se === g) count--;
    for (let i = 0; i < count; i++) state.estateBag.push(g);
  }
  shuffleInPlace(state, state.estateBag);
  refillOpenEstates(state);

  addLog(state, `Partie gestartet (${n} Spieler, Grundspiel).`);
  return state;
}

export function getCurrentPlayerId(state) {
  if (state.phase === 'game_over') return null;
  if (state.phase === 'captain_store' && state.storeQueue?.length) {
    return state.storeQueue[0];
  }
  return state.activePlayerId;
}

function buildOrderFrom(state, startId) {
  const arr = [];
  for (let i = 0; i < state.playerCount; i++) {
    arr.push((startId + i) % state.playerCount);
  }
  return arr;
}

function finishGame(state, catalog, reason) {
  state.status = 'game_over';
  state.phase = 'game_over';
  state.endReason = reason || state.pendingEnd || 'end';
  state.standings = computeStandings(state, catalog);
  const w = state.standings[0];
  addLog(state, `Spielende! Sieger: ${w.name} (${w.total} SP).`);
}

function advanceAfterRolePhase(state, catalog) {
  const endedRole = state.currentRole;
  // Spielende-Prüfung am Phasenende
  if (state.pendingEnd) {
    if (
      state.pendingEnd === 'workers_depleted' ||
      state.pendingEnd === 'buildings_full' ||
      (state.pendingEnd === 'vp_depleted' && endedRole === 'captain')
    ) {
      finishGame(state, catalog, state.pendingEnd);
      return;
    }
  }

  state.rolePickCount++;
  const totalPicks = state.playerCount === 2 ? state.playerCount * state.rolesPerRound : state.playerCount;

  if (state.rolePickCount >= totalPicks) {
    // Rundenende: 1 Münze auf jede ungenutzte Rolle
    for (const r of state.roles) {
      if (r.takenBy === null) r.coins += 1;
      r.takenBy = null;
    }
    state.round++;
    state.rolePickCount = 0;
    state.governorId = (state.governorId + 1) % state.playerCount;
    state.activePlayerId = state.governorId;
    addLog(state, `Runde ${state.round} beginnt. Gouverneur: ${state.players[state.governorId].name}.`);
  } else {
    state.activePlayerId = (state.roleOwnerId + 1) % state.playerCount;
  }
  state.currentRole = null;
  state.roleOwnerId = null;
  state.captainState = null;
  state.craftsmanState = null;
  state.planterState = null;
  state.storeQueue = null;
  state.phase = 'pick_role';
}

function getEligibleShipActions(state, player) {
  const actions = [];
  const goodsOnShips = new Set();
  for (const sh of state.ships) if (sh.good && sh.count > 0) goodsOnShips.add(sh.good);

  for (const g of GOODS) {
    const have = player.goods[g];
    if (have <= 0) continue;

    // Vorhandenes Schiff mit gleicher Ware
    const sameShip = state.ships.find((sh) => sh.good === g && sh.count < sh.cap);
    if (sameShip) {
      const qty = Math.min(have, sameShip.cap - sameShip.count);
      actions.push({ type: 'load_ship', good: g, shipId: sameShip.id, count: qty });
      continue;
    }
    // Falls diese Ware schon auf einem vollen Schiff liegt, darf kein anderes Frachtschiff genutzt werden
    if (goodsOnShips.has(g)) continue;

    // Leere Schiffe — Pflicht: Schiff mit maximal möglicher Ladung für diese Ware wählen
    const empties = state.ships.filter((sh) => !sh.good || sh.count === 0);
    if (empties.length > 0) {
      let maxLoad = 0;
      for (const sh of empties) maxLoad = Math.max(maxLoad, Math.min(have, sh.cap));
      for (const sh of empties) {
        if (Math.min(have, sh.cap) === maxLoad) {
          actions.push({ type: 'load_ship', good: g, shipId: sh.id, count: maxLoad });
        }
      }
    }
  }

  // Werft (Eigenes Schiff)
  if (hasActiveBuilding(player, 'wharf') && !state.captainState.wharfUsed[player.id]) {
    for (const g of GOODS) {
      if (player.goods[g] > 0) {
        actions.push({ type: 'load_wharf', good: g, count: player.goods[g] });
      }
    }
  }

  return actions;
}

function getStoreCapacity(player) {
  let cap = 1; // 1 beliebige Kiste Standard
  if (hasActiveBuilding(player, 'smallWarehouse')) cap += 1;
  if (hasActiveBuilding(player, 'largeWarehouse')) cap += 2;
  return cap;
}

function finishCaptainPhase(state, catalog) {
  // Volle Schiffe leeren
  for (const sh of state.ships) {
    if (sh.count >= sh.cap && sh.good) {
      state.goodsSupply[sh.good] += sh.count;
      addLog(state, `Schiff (${sh.cap}) mit ${catalog.goods[sh.good].name} sticht in See.`);
      sh.good = null;
      sh.count = 0;
    }
  }
  advanceAfterRolePhase(state, catalog);
}

function autoStoreGoodsForPlayer(player, keepPlan) {
  // keepPlan: { singleGood?: g, warehouses?: [g1, ...] }
  // Falls kein Plan, Standard: beste 1 Kiste + größte Lagerhaus-Sorten behalten
  const remaining = { ...player.goods };
  const kept = emptyGoods();

  const whCount =
    (hasActiveBuilding(player, 'smallWarehouse') ? 1 : 0) +
    (hasActiveBuilding(player, 'largeWarehouse') ? 2 : 0);

  if (whCount > 0) {
    const whGoods = keepPlan?.warehouses
      ? keepPlan.warehouses.slice(0, whCount)
      : GOODS.slice().sort((a, b) => remaining[b] - remaining[a] || GOOD_PRICE[b] - GOOD_PRICE[a]).slice(0, whCount);
    for (const g of whGoods) {
      kept[g] += remaining[g];
      remaining[g] = 0;
    }
  }

  if (keepPlan?.singleGood && remaining[keepPlan.singleGood] > 0) {
    kept[keepPlan.singleGood] += 1;
    remaining[keepPlan.singleGood] -= 1;
  } else {
    // 1 wertvollste übrige Kiste behalten
    const best = GOODS.slice().reverse().find((g) => remaining[g] > 0);
    if (best) {
      kept[best] += 1;
      remaining[best] -= 1;
    }
  }

  return { kept, spoiled: remaining };
}

function needsStoreChoice(player) {
  const total = countPlayerGoods(player);
  if (total <= 1) return false;
  const distinct = GOODS.filter((g) => player.goods[g] > 0);
  if (distinct.length <= 1) {
    // Wenn er ein Lagerhaus hat, kann er alle behalten
    if (hasActiveBuilding(player, 'smallWarehouse') || hasActiveBuilding(player, 'largeWarehouse')) return false;
    // Sonst behält er automatisch 1 Kiste dieser einzigen Sorte
    return false;
  }
  return true;
}

function beginCaptainStore(state, catalog) {
  state.storeQueue = [];
  for (const p of state.players) {
    if (needsStoreChoice(p)) {
      state.storeQueue.push(p.id);
    } else {
      const { kept, spoiled } = autoStoreGoodsForPlayer(p, null);
      let sCount = 0;
      for (const g of GOODS) {
        if (spoiled[g] > 0) {
          state.goodsSupply[g] += spoiled[g];
          sCount += spoiled[g];
        }
        p.goods[g] = kept[g];
      }
      if (sCount > 0) addLog(state, `${p.name}: ${sCount} Kiste(n) verdorben.`);
    }
  }
  if (state.storeQueue.length > 0) {
    state.phase = 'captain_store';
    state.activePlayerId = state.storeQueue[0];
  } else {
    finishCaptainPhase(state, catalog);
  }
}

function autoPlaceWorkersBest(player, catalog) {
  // Einfache, sinnvolle Standardplatzierung (für Bots / Schnellaktion):
  // Erst alle Arbeiter sammeln, dann optimal auf Steinbrüche, aktive Produktionsketten, Handelsgebäude setzen.
  let pool = player.portraitWorkers;
  player.portraitWorkers = 0;
  for (const e of player.estates) { pool += e.workers; e.workers = 0; }
  for (const b of player.buildings) { pool += b.workers; b.workers = 0; }

  const putEstate = (pred) => {
    for (const e of player.estates) {
      if (pool <= 0) return;
      if (e.workers === 0 && pred(e)) { e.workers = 1; pool--; }
    }
  };
  const putBld = (pred, maxPer = 1) => {
    for (const b of player.buildings) {
      if (pool <= 0) return;
      const def = catalog.buildings[b.id];
      if (!def || b.workers >= def.slots || b.workers >= maxPer) continue;
      if (pred(def, b)) { b.workers++; pool--; }
    }
  };

  // 1. Wichtige Handelsgebäude (1 Platz)
  const prio = ['cityHall', 'fortress', 'customsHouse', 'residence', 'fireStation', 'factory', 'school', 'harbor', 'wharf', 'largeMarket', 'office', 'smallMarket', 'largeWarehouse', 'smallWarehouse', 'hospital', 'hacienda', 'buildersYard'];
  for (const id of prio) {
    if (pool <= 0) break;
    const b = player.buildings.find((x) => x.id === id && x.workers === 0);
    if (b) { b.workers = 1; pool--; }
  }
  // 2. Steinbrüche
  putEstate((e) => e.type === 'quarry');
  // 3. Mais
  putEstate((e) => e.type === 'corn');
  // 4. Produktionspaare (teuerste zuerst)
  for (const g of ['coffee', 'tobacco', 'sugar', 'fruit']) {
    if (pool < 2) continue;
    const est = player.estates.find((e) => e.type === g && e.workers === 0);
    const bld = player.buildings.find((b) => catalog.buildings[b.id].good === g && b.workers < catalog.buildings[b.id].slots);
    if (est && bld) { est.workers = 1; bld.workers++; pool -= 2; }
  }
  // 5. Restliche Produktionsgebäude / Plantagen auffüllen
  putBld((def) => def.kind === 'production', 3);
  putEstate(() => true);
  putBld(() => true, 3);
  player.portraitWorkers = pool;
}

export function getLegalActions(state, catalog) {
  if (state.phase === 'game_over') return [];

  if (state.phase === 'pick_role') {
    return state.roles
      .filter((r) => r.takenBy === null)
      .map((r) => ({ type: 'pick_role', role: r.id }));
  }

  const p = state.players[getCurrentPlayerId(state)];

  if (state.phase === 'craftsman_bonus') {
    const acts = [];
    for (const g of GOODS) {
      if ((state.craftsmanState?.producedByOwner[g] || 0) > 0 && state.goodsSupply[g] > 0) {
        acts.push({ type: 'craftsman_bonus', good: g });
      }
    }
    if (acts.length === 0) return [{ type: 'craftsman_bonus', good: null }];
    return acts;
  }

  if (state.phase === 'captain_store') {
    const whCount =
      (hasActiveBuilding(p, 'smallWarehouse') ? 1 : 0) +
      (hasActiveBuilding(p, 'largeWarehouse') ? 2 : 0);
    const distinct = GOODS.filter((g) => p.goods[g] > 0);
    const acts = [];
    if (whCount === 0) {
      for (const g of distinct) acts.push({ type: 'store_goods', singleGood: g, warehouses: [] });
    } else if (whCount === 1) {
      for (const wh of distinct) {
        const rest = GOODS.filter((g) => g !== wh && p.goods[g] > 0);
        if (rest.length === 0) acts.push({ type: 'store_goods', singleGood: null, warehouses: [wh] });
        else for (const sg of rest) acts.push({ type: 'store_goods', singleGood: sg, warehouses: [wh] });
      }
    } else {
      // 2+ Lagerhaus-Slots: alle Kombinationen (bei 2–5 Sorten max ~15)
      const cap = Math.min(whCount, distinct.length);
      const combos = [];
      const rec = (idx, cur) => {
        if (cur.length === cap) { combos.push(cur.slice()); return; }
        for (let i = idx; i < distinct.length; i++) {
          cur.push(distinct[i]); rec(i + 1, cur); cur.pop();
        }
      };
      rec(0, []);
      for (const whs of combos) {
        const rest = GOODS.filter((g) => !whs.includes(g) && p.goods[g] > 0);
        if (rest.length === 0) acts.push({ type: 'store_goods', singleGood: null, warehouses: whs });
        else for (const sg of rest) acts.push({ type: 'store_goods', singleGood: sg, warehouses: whs });
      }
    }
    return acts.length ? acts : [{ type: 'store_goods', singleGood: null, warehouses: [] }];
  }

  // state.phase === 'role_action'
  const role = state.currentRole;
  const isOwner = p.id === state.roleOwnerId;

  if (role === 'planter') {
    const acts = [];
    if (p.estates.length < (catalog.setup.countrysideSlots || 12)) {
      // Hacienda vor normaler Aktion optional
      if (hasActiveBuilding(p, 'hacienda') && !state.planterState?.haciendaUsed[p.id] && (state.estateBag.length > 0 || state.estateDiscard.length > 0)) {
        acts.push({ type: 'hacienda_draw' });
      }
      const seen = new Set();
      for (let i = 0; i < state.openEstates.length; i++) {
        const t = state.openEstates[i];
        if (!seen.has(t)) {
          seen.add(t);
          acts.push({ type: 'take_estate', estate: t, index: i });
        }
      }
      const canQuarry = (isOwner || hasActiveBuilding(p, 'buildersYard')) && state.quarrySupply > 0;
      if (canQuarry) acts.push({ type: 'take_quarry' });
    }
    acts.push({ type: 'skip_planter' });
    return acts;
  }

  if (role === 'recruiter') {
    // UI erlaubt manuelles Umsetzen + Bestätigen; Engine bietet 'place_workers_auto' und 'confirm_workers'
    return [{ type: 'confirm_workers' }];
  }

  if (role === 'builder') {
    const acts = [];
    const freeSlots = getFreeBuildingSlots(p, catalog);
    for (const id of catalog.order) {
      if ((state.buildingsSupply[id] || 0) <= 0) continue;
      if (p.buildings.some((b) => b.id === id)) continue;
      const def = catalog.buildings[id];
      if (def.size > freeSlots) continue;
      const cost = getBuildingCost(catalog, p, id, isOwner);
      if (p.coins >= cost) acts.push({ type: 'build', buildingId: id, cost });
    }
    acts.push({ type: 'skip_build' });
    return acts;
  }

  if (role === 'craftsman') {
    return [{ type: 'produce_goods' }];
  }

  if (role === 'trader') {
    const acts = [];
    if (state.tradingHouse.length < (catalog.setup.tradingHouseSlots || 4)) {
      const hasOffice = hasActiveBuilding(p, 'office');
      for (const g of GOODS) {
        if (p.goods[g] <= 0) continue;
        if (!hasOffice && state.tradingHouse.includes(g)) continue;
        acts.push({ type: 'sell_good', good: g });
      }
    }
    acts.push({ type: 'skip_trade' });
    return acts;
  }

  if (role === 'captain') {
    const acts = getEligibleShipActions(state, p);
    if (acts.length === 0) return [{ type: 'skip_ship' }];
    return acts;
  }

  return [];
}

function advanceTurnInRole(state, catalog) {
  state.turnIdx++;
  if (state.turnIdx >= state.turnOrder.length) {
    // Rollen-spezifischer Abschluss
    if (state.currentRole === 'planter') {
      refillOpenEstates(state);
    } else if (state.currentRole === 'recruiter') {
      const emptyBld = getEmptyBuildingWorkerSlots(state, catalog);
      const needed = Math.max(state.playerCount, emptyBld);
      if (state.workerSupply < needed) {
        state.workRegister += state.workerSupply;
        state.workerSupply = 0;
        state.pendingEnd = 'workers_depleted';
        addLog(state, 'Nicht genug Arbeiter für das Arbeitsamt — Spielende nach dieser Phase!');
      } else {
        state.workRegister += needed;
        state.workerSupply -= needed;
      }
    } else if (state.currentRole === 'trader') {
      if (state.tradingHouse.length >= (catalog.setup.tradingHouseSlots || 4)) {
        for (const g of state.tradingHouse) state.goodsSupply[g]++;
        state.tradingHouse = [];
        addLog(state, 'Handelshaus ist voll und wird geleert.');
      }
    }
    advanceAfterRolePhase(state, catalog);
    return;
  }
  state.activePlayerId = state.turnOrder[state.turnIdx];
}

export function applyActionInPlace(state, catalog, action) {
  if (action.type === 'pick_role') {
    const r = state.roles.find((x) => x.id === action.role && x.takenBy === null);
    if (!r) throw new Error(`Rolle ${action.role} nicht verfügbar`);
    const p = state.players[state.activePlayerId];
    r.takenBy = p.id;
    if (r.coins > 0) {
      p.coins += r.coins;
      addLog(state, `${p.name} wählt ${catalog.roles[r.id].name} (+${r.coins} Münze(n)).`);
      r.coins = 0;
    } else {
      addLog(state, `${p.name} wählt ${catalog.roles[r.id].name}.`);
    }

    if (r.id === 'adventurer') {
      p.coins += 1;
      state.currentRole = 'adventurer';
      state.roleOwnerId = p.id;
      advanceAfterRolePhase(state, catalog);
      return state;
    }

    state.currentRole = r.id;
    state.roleOwnerId = p.id;
    state.turnOrder = buildOrderFrom(state, p.id);
    state.turnIdx = 0;
    state.activePlayerId = state.turnOrder[0];
    state.phase = 'role_action';

    if (r.id === 'planter') {
      state.planterState = { haciendaUsed: {} };
    } else if (r.id === 'recruiter') {
      // Vorteil: +1 Arbeiter aus dem Vorrat
      if (state.workerSupply > 0) {
        p.portraitWorkers++;
        state.workerSupply--;
      }
      // Arbeitsamt reihum verteilen
      let idx = 0;
      while (state.workRegister > 0) {
        const pid = state.turnOrder[idx % state.playerCount];
        state.players[pid].portraitWorkers++;
        state.workRegister--;
        idx++;
      }
    } else if (r.id === 'craftsman') {
      state.craftsmanState = { producedByOwner: emptyGoods() };
      // Alle Spieler produzieren automatisch in Zugreihenfolge
      for (const pid of state.turnOrder) {
        const pl = state.players[pid];
        const prod = computeProduction(pl, catalog);
        let typesProduced = 0;
        for (const g of GOODS) {
          const want = prod[g];
          if (want <= 0) continue;
          const got = Math.min(want, state.goodsSupply[g]);
          if (got > 0) {
            pl.goods[g] += got;
            state.goodsSupply[g] -= got;
            typesProduced++;
            if (pid === state.roleOwnerId) state.craftsmanState.producedByOwner[g] = got;
          }
        }
        if (hasActiveBuilding(pl, 'factory') && typesProduced >= 2) {
          const bonus = FACTORY_BONUS[typesProduced] || 0;
          pl.coins += bonus;
          addLog(state, `${pl.name}: Fabrik gibt +${bonus} Münze(n).`);
        }
      }
      // Handwerker-Vorteil: +1 Kiste einer produzierten Sorte
      const ownerCanBonus = GOODS.some(
        (g) => state.craftsmanState.producedByOwner[g] > 0 && state.goodsSupply[g] > 0
      );
      if (ownerCanBonus) {
        state.phase = 'craftsman_bonus';
        state.activePlayerId = p.id;
      } else {
        advanceAfterRolePhase(state, catalog);
      }
    } else if (r.id === 'captain') {
      state.captainState = { loadedAny: false, wharfUsed: {}, consecutiveSkips: 0 };
    }
    return state;
  }

  if (action.type === 'craftsman_bonus') {
    const owner = state.players[state.roleOwnerId];
    if (action.good && state.goodsSupply[action.good] > 0 && state.craftsmanState?.producedByOwner[action.good] > 0) {
      owner.goods[action.good]++;
      state.goodsSupply[action.good]--;
      addLog(state, `${owner.name} (Handwerker-Bonus): +1 ${catalog.goods[action.good].name}.`);
    }
    advanceAfterRolePhase(state, catalog);
    return state;
  }

  const p = state.players[getCurrentPlayerId(state)];

  if (action.type === 'hacienda_draw') {
    const t = drawEstateFromBag(state);
    if (t && p.estates.length < (catalog.setup.countrysideSlots || 12)) {
      const tile = { type: t, workers: 0 };
      if (hasActiveBuilding(p, 'hospital') && takeWorkerFromSupplyOrRegister(state)) {
        tile.workers = 1;
      }
      p.estates.push(tile);
      state.planterState.haciendaUsed[p.id] = true;
      addLog(state, `${p.name} (Hacienda): ${catalog.goods[t].name}-Plantage gezogen.`);
    }
    return state;
  }

  if (action.type === 'take_estate') {
    const idx = action.index ?? state.openEstates.indexOf(action.estate);
    if (idx >= 0) {
      const [t] = state.openEstates.splice(idx, 1);
      const tile = { type: t, workers: 0 };
      if (hasActiveBuilding(p, 'hospital') && takeWorkerFromSupplyOrRegister(state)) {
        tile.workers = 1;
      }
      p.estates.push(tile);
      addLog(state, `${p.name} nimmt ${catalog.goods[t].name}-Plantage.`);
    }
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'take_quarry') {
    if (state.quarrySupply > 0) {
      state.quarrySupply--;
      const tile = { type: 'quarry', workers: 0 };
      if (hasActiveBuilding(p, 'hospital') && takeWorkerFromSupplyOrRegister(state)) {
        tile.workers = 1;
      }
      p.estates.push(tile);
      addLog(state, `${p.name} nimmt einen Steinbruch.`);
    }
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'skip_planter') {
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'confirm_workers') {
    if (action.auto !== false && p.isBot) {
      autoPlaceWorkersBest(p, catalog);
    } else if (action.auto === true) {
      autoPlaceWorkersBest(p, catalog);
    }
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'move_worker') {
    // Direkte Klick-Steuerung in der UI: von/nach { kind: 'portrait'|'estate'|'building', index }
    const getSlot = (ref) => {
      if (ref.kind === 'portrait') return { get: () => p.portraitWorkers, set: (v) => (p.portraitWorkers = v), max: 99 };
      if (ref.kind === 'estate') {
        const e = p.estates[ref.index];
        return e ? { get: () => e.workers, set: (v) => (e.workers = v), max: 1 } : null;
      }
      if (ref.kind === 'building') {
        const b = p.buildings[ref.index];
        const def = b ? catalog.buildings[b.id] : null;
        return b && def ? { get: () => b.workers, set: (v) => (b.workers = v), max: def.slots } : null;
      }
      return null;
    };
    const from = getSlot(action.from);
    const to = getSlot(action.to);
    if (from && to && from.get() > 0 && to.get() < to.max && action.to.kind !== 'portrait') {
      from.set(from.get() - 1);
      to.set(to.get() + 1);
    }
    return state;
  }

  if (action.type === 'build') {
    const def = catalog.buildings[action.buildingId];
    const cost = getBuildingCost(catalog, p, action.buildingId, p.id === state.roleOwnerId);
    p.coins -= cost;
    state.buildingsSupply[action.buildingId]--;
    const bObj = { id: action.buildingId, workers: 0 };
    if (action.buildingId === 'wharf') p.hasWharfToken = true;
    if (hasActiveBuilding(p, 'school') && takeWorkerFromSupplyOrRegister(state)) {
      bObj.workers = 1;
    }
    p.buildings.push(bObj);
    addLog(state, `${p.name} baut ${def.name} (${cost} Münze(n)).`);
    if (getBuildingSlotsUsed(p, catalog) >= (catalog.setup.buildingSlots || 12)) {
      state.pendingEnd = 'buildings_full';
    }
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'skip_build') {
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'sell_good') {
    const g = action.good;
    p.goods[g]--;
    state.tradingHouse.push(g);
    let gain = GOOD_PRICE[g];
    if (p.id === state.roleOwnerId) gain += 1;
    if (hasActiveBuilding(p, 'smallMarket')) gain += 1;
    if (hasActiveBuilding(p, 'largeMarket')) gain += 2;
    p.coins += gain;
    addLog(state, `${p.name} verkauft ${catalog.goods[g].name} (+${gain} Münze(n)).`);
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'skip_trade') {
    advanceTurnInRole(state, catalog);
    return state;
  }

  if (action.type === 'load_ship') {
    const sh = state.ships.find((x) => x.id === action.shipId);
    const g = action.good;
    const qty = Math.min(p.goods[g], sh.cap - sh.count);
    p.goods[g] -= qty;
    sh.good = g;
    sh.count += qty;
    let vp = qty;
    if (p.id === state.roleOwnerId && !state.captainState.loadedAny) {
      vp += 1;
      state.captainState.loadedAny = true;
    }
    if (hasActiveBuilding(p, 'harbor')) vp += 1;
    awardVp(state, p, vp);
    state.captainState.consecutiveSkips = 0;
    addLog(state, `${p.name} lädt ${qty}× ${catalog.goods[g].name} auf Schiff (${sh.cap}) → +${vp} SP.`);
    state.turnIdx = (state.turnIdx + 1) % state.playerCount;
    state.activePlayerId = state.turnOrder[state.turnIdx];
    return state;
  }

  if (action.type === 'load_wharf') {
    const g = action.good;
    const qty = p.goods[g];
    p.goods[g] = 0;
    state.goodsSupply[g] += qty;
    state.captainState.wharfUsed[p.id] = true;
    let vp = qty;
    if (p.id === state.roleOwnerId && !state.captainState.loadedAny) {
      vp += 1;
      state.captainState.loadedAny = true;
    }
    if (hasActiveBuilding(p, 'harbor')) vp += 1;
    awardVp(state, p, vp);
    state.captainState.consecutiveSkips = 0;
    addLog(state, `${p.name} nutzt Werft: ${qty}× ${catalog.goods[g].name} → +${vp} SP.`);
    state.turnIdx = (state.turnIdx + 1) % state.playerCount;
    state.activePlayerId = state.turnOrder[state.turnIdx];
    return state;
  }

  if (action.type === 'skip_ship') {
    state.captainState.consecutiveSkips++;
    if (state.captainState.consecutiveSkips >= state.playerCount) {
      beginCaptainStore(state, catalog);
      return state;
    }
    state.turnIdx = (state.turnIdx + 1) % state.playerCount;
    state.activePlayerId = state.turnOrder[state.turnIdx];
    return state;
  }

  if (action.type === 'store_goods') {
    const { kept, spoiled } = autoStoreGoodsForPlayer(p, {
      singleGood: action.singleGood,
      warehouses: action.warehouses,
    });
    let sCount = 0;
    for (const g of GOODS) {
      if (spoiled[g] > 0) {
        state.goodsSupply[g] += spoiled[g];
        sCount += spoiled[g];
      }
      p.goods[g] = kept[g];
    }
    if (sCount > 0) addLog(state, `${p.name}: ${sCount} Kiste(n) verdorben.`);
    state.storeQueue.shift();
    if (state.storeQueue.length > 0) {
      state.activePlayerId = state.storeQueue[0];
    } else {
      finishCaptainPhase(state, catalog);
    }
    return state;
  }

  return state;
}

export function applyAction(state, catalog, action) {
  const next = fastCloneState(state);
  return applyActionInPlace(next, catalog, action);
}
