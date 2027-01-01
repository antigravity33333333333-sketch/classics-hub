// UI-Controller für Puerto Rico 1897 (Zero-Build ES-Module, Boardgame-Studio-Standard).
import { loadCatalog } from '../src/engine/catalog.js';
import {
  GOODS,
  GOOD_PRICE,
  createGame,
  fastCloneState,
  getLegalActions,
  applyActionInPlace,
  getCurrentPlayerId,
  getBuildingCost,
} from '../src/engine/engine.js';
import { scorePlayerBreakdown } from '../src/engine/scoring.js';
import { chooseBotAction } from '../src/bots/bot.js';
import { icon, GLOSSARY } from '../src/ui/icons.js';
import { SoundManager } from '../src/ui/SoundManager.js';

const sound = new SoundManager();
let catalog = null;
let state = null;
let turnSnapshot = null;
let botTimer = null;
let selectedWorkerFrom = null; // { kind: 'portrait'|'estate'|'building', index }

const ROLE_ART = {
  planter: './assets/art/role-planter.jpg',
  recruiter: './assets/art/role-recruiter.jpg',
  builder: './assets/art/role-builder.jpg',
  craftsman: './assets/art/role-craftsman.jpg',
  trader: './assets/art/role-planter.jpg',
  captain: './assets/art/role-recruiter.jpg',
  adventurer: './assets/art/role-builder.jpg',
};

const BLD_ART = {
  smallFruit: './assets/art/bld-fruit.jpg',
  largeFruit: './assets/art/bld-fruit.jpg',
  smallSugar: './assets/art/bld-sugar.jpg',
  largeSugar: './assets/art/bld-sugar.jpg',
  tobacco: './assets/art/bld-tobacco.jpg',
  coffee: './assets/art/bld-coffee.jpg',
};

const COLORS = ['#c0392b', '#2980b9', '#27ae60', '#d68910', '#8e44ad'];
const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function tipAttrs(title, sub, body) {
  return `data-tip-title="${escapeHtml(title)}" data-tip-sub="${escapeHtml(sub || '')}" data-tip-body="${escapeHtml(body || '')}"`;
}

// Globale Hover-Tooltips (Eichental-Stil)
function setupHoverTooltips() {
  const tip = $('ev-hover-tooltip');
  document.addEventListener('pointermove', (e) => {
    const target = e.target.closest?.('[data-tip-title]');
    if (!target) {
      tip.hidden = true;
      return;
    }
    const title = target.getAttribute('data-tip-title');
    const sub = target.getAttribute('data-tip-sub');
    const body = target.getAttribute('data-tip-body');
    tip.innerHTML = `<div class="tip-title">${escapeHtml(title)}</div>${sub ? `<div class="tip-sub">${escapeHtml(sub)}</div>` : ''}${body ? `<div>${escapeHtml(body)}</div>` : ''}`;
    tip.hidden = false;
    const pad = 14;
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    const r = tip.getBoundingClientRect();
    if (x + r.width > window.innerWidth - 8) x = e.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = e.clientY - r.height - pad;
    tip.style.left = `${Math.max(6, x)}px`;
    tip.style.top = `${Math.max(6, y)}px`;
  });
  document.addEventListener('pointerleave', () => { tip.hidden = true; });
}

function renderPlayerConfig() {
  const count = Number($('player-count').value);
  const list = $('player-config-list');
  list.innerHTML = '';
  for (let i = 0; i < count; i++) {
    const isBot = i > 0;
    const row = document.createElement('div');
    row.className = 'player-cfg-row';
    row.innerHTML = `
      <span class="player-dot" style="background:${COLORS[i % COLORS.length]}"></span>
      <input type="text" data-pc-name="${i}" value="${isBot ? `Bot ${i}` : 'Du'}" />
      <select class="select" data-pc-type="${i}">
        <option value="human" ${!isBot ? 'selected' : ''}>Mensch</option>
        <option value="bot" ${isBot ? 'selected' : ''}>KI-Bot</option>
      </select>
      <select class="select" data-pc-lvl="${i}">
        <option value="v1">Leicht (V1)</option>
        <option value="v2" selected>Mittel (V2)</option>
        <option value="v3">Schwer (V3)</option>
      </select>
    `;
    list.appendChild(row);
  }
}

function startNewGame() {
  clearTimeout(botTimer);
  const count = Number($('player-count').value);
  const players = [];
  for (let i = 0; i < count; i++) {
    const name = document.querySelector(`[data-pc-name="${i}"]`)?.value.trim() || `Spieler ${i + 1}`;
    const isBot = document.querySelector(`[data-pc-type="${i}"]`)?.value === 'bot';
    const botLevel = document.querySelector(`[data-pc-lvl="${i}"]`)?.value || 'v2';
    players.push({ name, isBot, botLevel, color: COLORS[i % COLORS.length] });
  }
  state = createGame(catalog, { players, seed: Date.now() });
  turnSnapshot = null;
  selectedWorkerFrom = null;

  $('setup-screen').hidden = true;
  $('game-screen').hidden = false;
  $('hud-info').hidden = false;
  $('btn-toggle-log').hidden = false;
  $('btn-new-game').hidden = false;
  $('btn-show-result').hidden = true;
  $('end-banner').hidden = true;
  $('result-modal').hidden = true;

  captureSnapshotIfHuman();
  render();
  maybeRunBot();
}

function isHumanTurn() {
  if (!state || state.phase === 'game_over') return false;
  const pid = getCurrentPlayerId(state);
  return pid !== null && !state.players[pid].isBot;
}

function captureSnapshotIfHuman() {
  if (isHumanTurn()) {
    turnSnapshot = fastCloneState(state);
  } else {
    turnSnapshot = null;
  }
}

function doAction(action) {
  if (!state || state.phase === 'game_over') return;
  const prevPhase = state.phase;
  const prevPid = getCurrentPlayerId(state);

  applyActionInPlace(state, catalog, action);

  if (action.type === 'pick_role') sound.role();
  else if (action.type === 'build') sound.build();
  else if (action.type === 'sell_good') sound.coin();
  else if (action.type === 'load_ship' || action.type === 'load_wharf') sound.ship();
  else sound.click();

  selectedWorkerFrom = null;

  if (state.phase === 'game_over') {
    sound.win();
    showResultModal();
  } else {
    const newPid = getCurrentPlayerId(state);
    if (newPid !== prevPid || state.phase !== prevPhase) {
      captureSnapshotIfHuman();
    }
  }

  render();
  maybeRunBot();
}

function maybeRunBot() {
  clearTimeout(botTimer);
  if (!state || state.phase === 'game_over') return;
  const pid = getCurrentPlayerId(state);
  if (pid === null) return;
  const p = state.players[pid];
  if (!p.isBot) return;

  botTimer = setTimeout(() => {
    const act = chooseBotAction(state, catalog, p.botLevel || 'v2');
    if (act) doAction(act);
  }, 420);
}

function render() {
  if (!state) return;
  const pid = getCurrentPlayerId(state);
  const human = isHumanTurn();
  const legal = human ? getLegalActions(state, catalog) : [];

  // HUD
  $('hud-round').textContent = `Runde ${state.round}`;
  $('hud-role').textContent = state.currentRole ? catalog.roles[state.currentRole].name : 'Rollenwahl';
  $('hud-vp').textContent = `SP-Vorrat: ${state.vpSupply}`;
  $('hud-workers').textContent = `Amt: ${state.workRegister} · Vorrat: ${state.workerSupply}`;

  // End banner
  if (state.phase === 'game_over') {
    const w = state.standings?.[0];
    $('end-banner').hidden = false;
    $('btn-show-result').hidden = false;
    $('end-banner-text').textContent = w ? `Spielende! Sieger: ${w.name} (${w.total} SP)` : 'Partie beendet!';
  } else {
    $('end-banner').hidden = true;
    $('btn-show-result').hidden = true;
  }

  renderActionPanel(pid, human, legal);
  renderRoles(human, legal);
  renderEstatesMarket(human, legal);
  renderTradingHouse();
  renderSupplyBar();
  renderShips(human, legal);
  renderPlayers(pid, human, legal);
  renderBuildingsMarket(pid, human, legal);
  renderLog();
}

function renderActionPanel(pid, human, legal) {
  const prompt = $('action-prompt');
  const controls = $('action-controls');
  const undoBtn = $('btn-undo-turn');
  const endBtn = $('btn-end-action');
  controls.innerHTML = '';
  undoBtn.hidden = !(human && turnSnapshot);
  endBtn.hidden = true;

  if (state.phase === 'game_over') {
    prompt.textContent = 'Partie beendet — du kannst das Brett inspizieren oder die Endwertung öffnen.';
    return;
  }

  const p = state.players[pid];
  if (!human) {
    prompt.textContent = `${p.name} (KI ${p.botLevel.toUpperCase()}) denkt nach …`;
    return;
  }

  if (state.phase === 'pick_role') {
    prompt.textContent = `${p.name}: Wähle eine Rolle!`;
  } else if (state.phase === 'craftsman_bonus') {
    prompt.textContent = `${p.name}: Handwerker-Vorteil — wähle +1 Kiste einer produzierten Ware:`;
    for (const a of legal) {
      if (!a.good) continue;
      const btn = document.createElement('button');
      btn.className = 'btn btn-primary btn-sm';
      btn.innerHTML = `${icon(a.good)} +1 ${catalog.goods[a.good].name}`;
      btn.onclick = () => doAction(a);
      controls.appendChild(btn);
    }
  } else if (state.phase === 'captain_store') {
    prompt.textContent = `${p.name}: Waren lagern — wähle, was du behalten möchtest:`;
    for (const a of legal) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-sm';
      const parts = [];
      if (a.warehouses?.length) parts.push('Lager: ' + a.warehouses.map((g) => catalog.goods[g].name).join('+'));
      if (a.singleGood) parts.push('+1 ' + catalog.goods[a.singleGood].name);
      btn.textContent = parts.join(' · ') || 'Nichts lagern';
      btn.onclick = () => doAction(a);
      controls.appendChild(btn);
    }
  } else if (state.currentRole === 'planter') {
    prompt.textContent = `${p.name}: Wähle eine offene Plantage (oder Steinbruch als Vorteil/Bauhof).`;
    if (legal.some((a) => a.type === 'hacienda_draw')) {
      const b = document.createElement('button');
      b.className = 'btn btn-accent btn-sm';
      b.textContent = 'Hacienda: Zufallsplantage ziehen';
      b.onclick = () => doAction({ type: 'hacienda_draw' });
      controls.appendChild(b);
    }
    endBtn.hidden = false;
    endBtn.textContent = 'Überspringen';
    endBtn.onclick = () => doAction({ type: 'skip_planter' });
  } else if (state.currentRole === 'recruiter') {
    prompt.textContent = `${p.name}: Klicke erst einen Arbeiter (Porträt/Feld), dann ein freies Feld — oder nutze „Auto-Verteilung“.`;
    const autoBtn = document.createElement('button');
    autoBtn.className = 'btn btn-accent btn-sm';
    autoBtn.textContent = 'Auto-Verteilung';
    autoBtn.onclick = () => doAction({ type: 'confirm_workers', auto: true });
    controls.appendChild(autoBtn);
    endBtn.hidden = false;
    endBtn.textContent = '✓ Bestätigen';
    endBtn.onclick = () => doAction({ type: 'confirm_workers', auto: false });
  } else if (state.currentRole === 'builder') {
    prompt.textContent = `${p.name}: Klicke unten auf ein grün markiertes Gebäude zum Bauen.`;
    endBtn.hidden = false;
    endBtn.textContent = 'Nicht bauen';
    endBtn.onclick = () => doAction({ type: 'skip_build' });
  } else if (state.currentRole === 'trader') {
    prompt.textContent = `${p.name}: Wähle eine Ware zum Verkauf an das Handelshaus:`;
    for (const a of legal) {
      if (a.type !== 'sell_good') continue;
      const btn = document.createElement('button');
      btn.className = 'btn btn-primary btn-sm';
      btn.innerHTML = `${icon(a.good)} ${catalog.goods[a.good].name} (${GOOD_PRICE[a.good]})`;
      btn.onclick = () => doAction(a);
      controls.appendChild(btn);
    }
    endBtn.hidden = false;
    endBtn.textContent = 'Nichts verkaufen';
    endBtn.onclick = () => doAction({ type: 'skip_trade' });
  } else if (state.currentRole === 'captain') {
    const canShip = legal.some((a) => a.type === 'load_ship' || a.type === 'load_wharf');
    if (!canShip) {
      prompt.textContent = `${p.name}: Keine Ware ladbar.`;
      endBtn.hidden = false;
      endBtn.textContent = 'Weiter';
      endBtn.onclick = () => doAction({ type: 'skip_ship' });
    } else {
      prompt.textContent = `${p.name}: Pflicht-Verschiffung — wähle eine Schiffsladung:`;
      for (const a of legal) {
        if (a.type === 'load_ship') {
          const sh = state.ships.find((x) => x.id === a.shipId);
          const btn = document.createElement('button');
          btn.className = 'btn btn-primary btn-sm';
          btn.innerHTML = `${icon(a.good)} ${a.count}× ${catalog.goods[a.good].name} → Schiff (${sh.cap})`;
          btn.onclick = () => doAction(a);
          controls.appendChild(btn);
        } else if (a.type === 'load_wharf') {
          const btn = document.createElement('button');
          btn.className = 'btn btn-accent btn-sm';
          btn.innerHTML = `${icon('ship')} Werft: ${a.count}× ${catalog.goods[a.good].name}`;
          btn.onclick = () => doAction(a);
          controls.appendChild(btn);
        }
      }
    }
  }
}

function renderRoles(human, legal) {
  const grid = $('roles-grid');
  grid.innerHTML = '';
  const pickable = new Set(legal.filter((a) => a.type === 'pick_role').map((a) => a.role));

  for (const r of state.roles) {
    const def = catalog.roles[r.id];
    const isPick = human && pickable.has(r.id);
    const isActive = state.currentRole === r.id;
    const card = document.createElement('div');
    card.className = `role-card ${isPick ? 'is-clickable' : ''} ${r.takenBy !== null ? 'is-taken' : ''} ${isActive ? 'is-active' : ''}`;
    card.setAttribute('data-tip-title', def.name);
    card.setAttribute('data-tip-sub', r.takenBy !== null ? `Gewählt von ${state.players[r.takenBy].name}` : (r.coins > 0 ? `+${r.coins} Münze(n)` : 'Verfügbar'));
    card.setAttribute('data-tip-body', `${def.action} Vorteil: ${def.advantage}`);
    card.innerHTML = `
      <div class="role-art" style="background-image:url('${ROLE_ART[r.id]}')">
        ${r.coins > 0 ? `<span class="role-coins">${icon('coin')}${r.coins}</span>` : ''}
      </div>
      <div class="role-info">${icon(r.id)}<span>${def.name}</span></div>
    `;
    if (isPick) card.onclick = () => doAction({ type: 'pick_role', role: r.id });
    grid.appendChild(card);
  }
}

function renderEstatesMarket(human, legal) {
  const el = $('estates-market');
  el.innerHTML = '';
  const takeActions = legal.filter((a) => a.type === 'take_estate');

  state.openEstates.forEach((t, idx) => {
    const clickable = human && takeActions.some((a) => a.estate === t);
    const tile = document.createElement('div');
    tile.className = `estate-tile estate-${t} ${clickable ? 'is-clickable' : ''}`;
    tile.setAttribute('data-tip-title', `${catalog.goods[t].name}-Plantage`);
    tile.setAttribute('data-tip-sub', `Wert im Handelshaus: ${GOOD_PRICE[t]} Münze(n)`);
    tile.innerHTML = `<span class="estate-label">${catalog.goods[t].name}</span>`;
    if (clickable) tile.onclick = () => doAction({ type: 'take_estate', estate: t, index: idx });
    el.appendChild(tile);
  });

  const canQuarry = human && legal.some((a) => a.type === 'take_quarry');
  const qTile = document.createElement('div');
  qTile.className = `estate-tile estate-quarry ${canQuarry ? 'is-clickable' : ''}`;
  qTile.setAttribute('data-tip-title', `Steinbruch (${state.quarrySupply} übrig)`);
  qTile.setAttribute('data-tip-sub', 'Senkt Baukosten um 1 Münze');
  qTile.innerHTML = `<span class="estate-label">Bruch (${state.quarrySupply})</span>`;
  if (canQuarry) qTile.onclick = () => doAction({ type: 'take_quarry' });
  el.appendChild(qTile);
}

function renderTradingHouse() {
  const el = $('trading-house');
  el.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const g = state.tradingHouse[i];
    const slot = document.createElement('div');
    slot.className = 'th-slot';
    if (g) {
      slot.innerHTML = `${icon(g)}<span>${catalog.goods[g].name}</span>`;
      slot.setAttribute('data-tip-title', catalog.goods[g].name);
      slot.setAttribute('data-tip-sub', `Handelshaus-Preis: ${GOOD_PRICE[g]}`);
    } else {
      slot.textContent = 'leer';
    }
    el.appendChild(slot);
  }
}

function renderSupplyBar() {
  const el = $('supply-bar');
  el.innerHTML = `
    <span class="supply-pill">${icon('worker')} Amt: <strong>${state.workRegister}</strong></span>
    <span class="supply-pill">${icon('worker')} Vorrat: <strong>${state.workerSupply}</strong></span>
    <span class="supply-pill">${icon('vp')} SP: <strong>${state.vpSupply}</strong></span>
    ${GOODS.map((g) => `<span class="supply-pill">${icon(g)}${state.goodsSupply[g]}</span>`).join('')}
  `;
}

function renderShips(human, legal) {
  const el = $('ships-list');
  el.innerHTML = '';
  for (const sh of state.ships) {
    const loadActs = legal.filter((a) => a.type === 'load_ship' && a.shipId === sh.id);
    const card = document.createElement('div');
    card.className = `ship-card ${human && loadActs.length === 1 ? 'is-clickable' : ''}`;
    let slotsHtml = '';
    for (let i = 0; i < sh.cap; i++) {
      slotsHtml += `<span class="ship-slot">${i < sh.count && sh.good ? icon(sh.good) : ''}</span>`;
    }
    card.innerHTML = `
      <div class="ship-head">
        <span>${icon('ship')} Schiff (${sh.count}/${sh.cap})</span>
        <span>${sh.good ? catalog.goods[sh.good].name : 'frei'}</span>
      </div>
      <div class="ship-slots">${slotsHtml}</div>
    `;
    if (human && loadActs.length === 1) card.onclick = () => doAction(loadActs[0]);
    el.appendChild(card);
  }
}

function renderWorkerSlots(filled, total) {
  let html = '<span class="bld-worker-slots">';
  for (let i = 0; i < total; i++) {
    html += `<span class="w-slot ${i < filled ? 'filled' : ''}">${i < filled ? '●' : ''}</span>`;
  }
  html += '</span>';
  return html;
}

function renderPlayers(activePid, human, legal) {
  const sec = $('players-section');
  sec.innerHTML = '';
  const isRecruiterHuman = human && state.phase === 'role_action' && state.currentRole === 'recruiter';

  // Menschlichen Spieler (oder Spieler 0) groß oben anzeigen, Gegner darunter
  const heroPlayer = state.players.find((p) => !p.isBot) || state.players[0];
  const opponents = state.players.filter((p) => p.id !== heroPlayer.id);

  const buildBoard = (p, isHero) => {
    const bd = scorePlayerBreakdown(p, catalog);
    const board = document.createElement('div');
    board.className = `player-board ${isHero ? 'is-hero' : ''} ${p.id === activePid ? 'is-turn' : ''}`;
    const canEditWorkers = isRecruiterHuman && p.id === activePid;

    const goodsHtml = GOODS.map((g) => `<span class="good-chip">${icon(g)}${p.goods[g]}</span>`).join('');
    const estatesHtml = p.estates.map((e, idx) => {
      const label = e.type === 'quarry' ? 'Bruch' : catalog.goods[e.type].name;
      const clickCls = canEditWorkers ? 'is-clickable' : '';
      return `<div class="estate-tile estate-${e.type} ${clickCls}" data-w-kind="estate" data-w-idx="${idx}" ${tipAttrs(label, e.workers > 0 ? 'Besetzt' : 'Unbesetzt', canEditWorkers ? 'Klicken zum Umsetzen' : '')}>
        <span class="worker-pip ${e.workers > 0 ? 'filled' : ''}">${e.workers > 0 ? '●' : ''}</span>
        <span class="estate-label">${label}</span>
      </div>`;
    }).join('');

    const bldsHtml = p.buildings.map((b, idx) => {
      const def = catalog.buildings[b.id];
      const clickCls = canEditWorkers ? 'is-clickable' : '';
      return `<div class="mini-bld ${def.size === 2 ? 'is-expanded' : ''} ${clickCls}" data-w-kind="building" data-w-idx="${idx}" ${tipAttrs(def.name, `Kosten ${def.cost} · ${def.vp} SP`, def.text)}>
        <span>${def.name}</span>
        ${renderWorkerSlots(b.workers, def.slots)}
      </div>`;
    }).join('');

    board.innerHTML = `
      <div class="pb-head">
        <div class="pb-name">
          <span class="player-dot" style="background:${p.color}"></span>
          <span>${escapeHtml(p.name)}</span>
          ${p.id === state.governorId ? '<span class="gov-badge">Gouv.</span>' : ''}
        </div>
        <div class="pb-stats">
          <span ${tipAttrs('Münzen', '', '')}>${icon('coin')}<strong>${p.coins}</strong></span>
          <span ${tipAttrs('Siegpunkte (Tokens)', `Mit Gebäuden: ${bd.total} SP`, '')}>${icon('vp')}<strong>${p.vpTokens}</strong></span>
          <span class="${canEditWorkers && p.portraitWorkers > 0 ? 'good-chip is-clickable' : 'good-chip'}" data-w-kind="portrait" data-w-idx="0" ${tipAttrs('Freie Arbeiter (Porträt)', '', canEditWorkers ? 'Klicken zum Auswählen' : '')}>${icon('worker')}<strong>${p.portraitWorkers}</strong></span>
        </div>
      </div>
      <div class="pb-goods">${goodsHtml}</div>
      <div class="pb-estates">${estatesHtml}</div>
      <div class="pb-buildings">${bldsHtml || '<span class="muted">Noch keine Gebäude</span>'}</div>
    `;

    if (canEditWorkers) {
      board.querySelectorAll('[data-w-kind]').forEach((el) => {
        el.addEventListener('click', () => {
          const ref = { kind: el.getAttribute('data-w-kind'), index: Number(el.getAttribute('data-w-idx')) };
          if (!selectedWorkerFrom) {
            selectedWorkerFrom = ref;
            sound.click();
          } else {
            if (selectedWorkerFrom.kind === ref.kind && selectedWorkerFrom.index === ref.index) {
              selectedWorkerFrom = null;
            } else {
              doAction({ type: 'move_worker', from: selectedWorkerFrom, to: ref });
            }
          }
        });
      });
    }
    return board;
  };

  sec.appendChild(buildBoard(heroPlayer, true));

  if (opponents.length > 0) {
    const oppGrid = document.createElement('div');
    oppGrid.className = 'opponents-grid';
    for (const op of opponents) {
      oppGrid.appendChild(buildBoard(op, false));
    }
    sec.appendChild(oppGrid);
  }
}

function renderBuildingsMarket(pid, human, legal) {
  const el = $('buildings-market');
  el.innerHTML = '';
  const buildMap = new Map(legal.filter((a) => a.type === 'build').map((a) => [a.buildingId, a]));
  const actor = state.players[pid];
  const isBuilderOwner = state.phase === 'role_action' && state.currentRole === 'builder' && pid === state.roleOwnerId;

  for (const id of catalog.order) {
    const def = catalog.buildings[id];
    const stock = state.buildingsSupply[id] || 0;
    const act = human ? buildMap.get(id) : null;
    const effCost = actor ? getBuildingCost(catalog, actor, id, isBuilderOwner) : def.cost;
    const discounted = effCost < def.cost;
    const costHtml = discounted
      ? `<span class="cost-old">${def.cost}</span><span class="cost-new">${effCost}</span>`
      : `<span>${def.cost}</span>`;

    const headCls = def.size === 2 ? 'is-expanded' : (def.kind === 'production' ? `prod-${def.good}` : '');
    const art = BLD_ART[id] || '';
    const card = document.createElement('div');
    card.className = `bld-card ${def.size === 2 ? 'is-expanded' : ''} ${def.kind === 'production' ? 'is-prod' : ''} ${stock <= 0 ? 'is-empty' : ''} ${act ? 'is-clickable' : ''}`;
    card.setAttribute('data-tip-title', def.name);
    card.setAttribute('data-tip-sub', `Kosten: ${effCost} · ${def.vp} SP · ${def.slots} Arbeiterplatz${def.slots > 1 ? '̈tze' : ''}`);
    card.setAttribute('data-tip-body', def.text);
    card.innerHTML = `
      <div class="bld-head ${headCls}">
        <span class="bld-name">${escapeHtml(def.name)}</span>
        <span class="bld-cost-wrap">${costHtml}</span>
      </div>
      <div class="bld-art" style="${art ? `background-image:url('${art}')` : ''}">
        <span class="bld-stock">×${stock}</span>
        <span class="bld-vp">${def.vp} SP</span>
      </div>
      <div class="bld-foot">${renderWorkerSlots(0, def.slots)}</div>
    `;
    if (act) card.onclick = () => doAction(act);
    el.appendChild(card);
  }
}

function renderLog() {
  const list = $('log-list');
  list.innerHTML = (state.log || [])
    .slice()
    .reverse()
    .map((l) => `<div class="log-entry"><span class="log-round">R${l.round}</span>${escapeHtml(l.msg)}</div>`)
    .join('');
}

function showResultModal() {
  if (!state?.standings) return;
  const body = $('result-body');
  body.innerHTML = `
    <table class="result-table">
      <thead><tr><th>#</th><th>Spieler</th><th>SP-Tokens</th><th>Gebäude</th><th>Bonus</th><th>Gesamt</th></tr></thead>
      <tbody>
        ${state.standings.map((r) => `
          <tr>
            <td>${r.rank}</td>
            <td><strong>${escapeHtml(r.name)}</strong></td>
            <td>${r.vpTokens}</td>
            <td>${r.buildingVp}</td>
            <td>${r.expandedBonus}</td>
            <td><strong>${r.total}</strong></td>
          </tr>`).join('')}
      </tbody>
    </table>
  `;
  $('result-modal').hidden = false;
}

function renderGlossary() {
  $('glossary-grid').innerHTML = GLOSSARY.map((g) => `
    <div class="glossary-item">
      ${icon(g.key, 'ico-lg')}
      <div><strong>${escapeHtml(g.title)}</strong><p>${escapeHtml(g.desc)}</p></div>
    </div>
  `).join('');
}

async function init() {
  catalog = await loadCatalog();
  setupHoverTooltips();
  renderPlayerConfig();
  renderGlossary();

  $('player-count').onchange = renderPlayerConfig;
  $('btn-start-game').onclick = startNewGame;
  $('btn-new-game').onclick = () => {
    clearTimeout(botTimer);
    $('game-screen').hidden = true;
    $('setup-screen').hidden = false;
    $('hud-info').hidden = true;
    $('btn-toggle-log').hidden = true;
    $('btn-new-game').hidden = true;
    $('btn-show-result').hidden = true;
  };
  $('btn-toggle-sound').onclick = () => {
    const on = sound.toggle();
    $('btn-toggle-sound').textContent = on ? '🔊' : '🔇';
  };
  $('btn-toggle-log').onclick = () => { $('log-drawer').hidden = !$('log-drawer').hidden; };
  $('btn-close-log').onclick = () => { $('log-drawer').hidden = true; };
  $('btn-icon-glossary').onclick = () => { $('glossary-modal').hidden = false; };
  $('btn-close-glossary').onclick = () => { $('glossary-modal').hidden = true; };
  $('btn-show-result').onclick = showResultModal;
  $('btn-banner-result').onclick = showResultModal;
  $('btn-close-result').onclick = () => { $('result-modal').hidden = true; };
  $('btn-inspect-board').onclick = () => { $('result-modal').hidden = true; };
  $('btn-result-new').onclick = () => {
    $('result-modal').hidden = true;
    $('btn-new-game').click();
  };
  $('btn-undo-turn').onclick = () => {
    if (!turnSnapshot) return;
    state = fastCloneState(turnSnapshot);
    selectedWorkerFrom = null;
    sound.click();
    render();
  };
}

init();
