import { ROW_NUMBERS, COLOR_LABELS } from '../engine/constants.js';

const PIP_MAP = {
  1: [4],
  2: [2, 6],
  3: [2, 4, 6],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

let lastRollId = 0;
let gameOverDismissed = false;

function $(id) {
  return document.getElementById(id);
}

export function showToast(message, isError = false) {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast${isError ? ' toast-error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

export function setConnectionStatus(connected, visible = true) {
  const badge = $('connection-badge');
  if (!badge) return;
  badge.classList.toggle('hidden', !visible);
  badge.textContent = connected ? 'Verbunden' : 'Getrennt';
  badge.className = `pill ${connected ? 'pill-online' : 'pill-offline'}${visible ? '' : ' hidden'}`;
}

export function showView(viewName) {
  $('view-landing').classList.toggle('hidden', viewName !== 'landing');
  $('view-lobby').classList.toggle('hidden', viewName !== 'lobby');
  $('view-game').classList.toggle('hidden', viewName !== 'game');

  const inRoom = viewName === 'lobby' || viewName === 'game';
  $('btn-leave-room').classList.toggle('hidden', !inRoom);
  $('game-room-pill').classList.toggle('hidden', !inRoom);
  $('game-round-pill').classList.toggle('hidden', viewName !== 'game');

  if (viewName !== 'game') {
    $('modal-gameover').classList.add('hidden');
    $('modal-action-choice')?.classList.add('hidden');
  }
}

export function renderLobby(state) {
  showView('lobby');
  $('lobby-room-code').textContent = state.roomCode;
  $('game-room-code').textContent = state.roomCode;

  const list = $('lobby-players');
  list.innerHTML = '';
  const inspectBtn = $('btn-gameover-inspect');
  if (inspectBtn) {
    inspectBtn.onclick = () => {
      gameOverDismissed = true;
      modal.classList.add('hidden');
    };
  }

  const me = state.players.find((p) => p.id === state.myPlayerId);

  for (const p of state.players) {
    const row = document.createElement('div');
    row.className = 'lobby-player-row';

    const nameWrap = document.createElement('div');
    nameWrap.className = 'lobby-player-name';
    nameWrap.textContent = p.name + (p.id === state.myPlayerId ? ' (Du)' : '');

    if (p.isHost) {
      const hostBadge = document.createElement('span');
      hostBadge.className = 'badge badge-host';
      hostBadge.textContent = 'Host';
      nameWrap.appendChild(hostBadge);
    } else if (p.isBot) {
      const botBadge = document.createElement('span');
      botBadge.className = 'badge badge-waiting';
      botBadge.textContent = p.botStyleLabel || 'Bot';
      nameWrap.appendChild(botBadge);
    }

    const statusBadge = document.createElement('span');
    statusBadge.className = `badge ${p.ready ? 'badge-ready' : 'badge-waiting'}`;
    statusBadge.textContent = p.ready ? 'Bereit' : 'Wartet';

    row.appendChild(nameWrap);
    row.appendChild(statusBadge);
    list.appendChild(row);
  }

  const readyBtn = $('btn-toggle-ready');
  if (me) {
    readyBtn.textContent = me.ready ? 'Nicht bereit' : 'Bereit';
    readyBtn.className = `btn ${me.ready ? 'btn-ghost' : 'btn-secondary'}`;
  }

  const startBtn = $('btn-start-game');
  const botControls = $('lobby-bot-controls');
  if (me && me.isHost) {
    startBtn.classList.remove('hidden');
    startBtn.disabled = !state.canStart;
    if (botControls) {
      botControls.classList.remove('hidden');
      const full = state.players.length >= 5;
      const addC = $('btn-add-bot-cautious');
      const addB = $('btn-add-bot-balanced');
      const remBotBtn = $('btn-remove-bot');
      if (addC) addC.disabled = full;
      if (addB) addB.disabled = full;
      if (remBotBtn) remBotBtn.disabled = !state.players.some((p) => p.isBot);
    }
  } else {
    startBtn.classList.add('hidden');
    if (botControls) botControls.classList.add('hidden');
  }
}

function buildDieElement(type, value, isHighlight, isLocked, isRolling) {
  const die = document.createElement('div');
  die.className = `die die-${type}`;
  if (isHighlight) die.classList.add('die-highlight');
  if (isRolling) die.classList.add('die-rolling');

  if (isLocked || value == null) {
    die.classList.add('die-locked');
    die.textContent = isLocked ? '◆' : '–';
    return die;
  }

  const activePips = new Set(PIP_MAP[value] || []);
  for (let i = 0; i < 9; i++) {
    const pip = document.createElement('span');
    pip.className = `pip${activePips.has(i) ? ' on' : ''}`;
    die.appendChild(pip);
  }
  return die;
}

export function renderGame(state, handlers) {
  showView('game');
  $('game-room-code').textContent = state.roomCode;
  $('game-round').textContent = state.round;
  $('locked-count').textContent = state.lockedRows.length;

  const activePlayer = state.players.find((p) => p.id === state.activePlayerId);
  const isMyTurn = state.activePlayerId === state.myPlayerId;
  const isNewRoll = state.rollId !== lastRollId && state.rollId > 0;
  if (isNewRoll) lastRollId = state.rollId;

  // Players strip
  const strip = $('players-strip');
  strip.innerHTML = '';
  for (const p of state.players) {
    const card = document.createElement('div');
    card.className = 'player-card';
    if (p.id === state.activePlayerId) card.classList.add('is-active');
    if (!p.connected) card.classList.add('is-offline');

    const top = document.createElement('div');
    top.className = 'player-card-top';

    const nameEl = document.createElement('div');
    nameEl.className = 'player-card-name';
    const dot = document.createElement('span');
    dot.className = `status-dot${p.connected ? '' : ' offline'}`;
    nameEl.appendChild(dot);
    nameEl.appendChild(document.createTextNode(p.name + (p.id === state.myPlayerId ? ' (Du)' : '')));
    top.appendChild(nameEl);

    if (state.phase === 'ACTION_WHITE') {
      const badge = document.createElement('span');
      badge.className = `badge ${p.hasDecidedWhite ? 'badge-ready' : 'badge-waiting'}`;
      badge.textContent = p.hasDecidedWhite ? '✓' : '…';
      top.appendChild(badge);
    } else if (p.id === state.activePlayerId) {
      const badge = document.createElement('span');
      badge.className = 'badge badge-host';
      badge.textContent = 'Am Zug';
      top.appendChild(badge);
    }

    const meta = document.createElement('div');
    meta.className = 'player-card-meta';

    const dots = document.createElement('div');
    dots.className = 'player-row-dots';
    for (const c of ['red', 'yellow', 'green', 'blue']) {
      const d = document.createElement('span');
      d.className = `row-dot ${c}`;
      d.textContent = p.rowCounts[c];
      dots.appendChild(d);
    }

    const pen = document.createElement('span');
    pen.textContent = `Fehlw.: ${p.penalties}/4`;

    meta.appendChild(dots);
    meta.appendChild(pen);

    card.appendChild(top);
    card.appendChild(meta);
    strip.appendChild(card);
  }

  // Phase banner
  const phaseTitle = $('phase-title');
  const phaseSubtitle = $('phase-subtitle');

  if (state.phase === 'ROLL') {
    phaseTitle.textContent = isMyTurn
      ? 'Du bist am Zug – Würfle die Würfel!'
      : `${activePlayer ? activePlayer.name : ''} ist am Zug`;
    phaseSubtitle.textContent = isMyTurn
      ? 'Klicke auf „Würfeln“, um deinen Zug zu starten.'
      : 'Warte auf den Würfelwurf...';
  } else if (state.phase === 'ACTION_WHITE') {
    const whiteSum = state.dice ? state.dice.white1 + state.dice.white2 : 0;
    if (isMyTurn) {
      phaseTitle.textContent = 'Dein Zug – Wähle deine Felder';
      phaseSubtitle.textContent = state.myWhiteDecision && state.activeUsedColor
        ? 'Warte auf die anderen Spieler...'
        : 'Weißer Rand = Elfenbein · Farbiger Rand = Farbkombination';
    } else {
      phaseTitle.textContent = `Elfenbein-Summe: ${whiteSum}`;
      if (state.myWhiteDecision) {
        phaseSubtitle.textContent = 'Entscheidung gespeichert. Warte auf die anderen Spieler...';
      } else if (state.legalWhiteMoves.length > 0) {
        phaseSubtitle.textContent = `Markiere eine weiß umrandete ${whiteSum} oder überspringe.`;
      } else {
        phaseSubtitle.textContent = `Keine gültige ${whiteSum} verfügbar. Bitte überspringen.`;
      }
    }
  } else if (state.phase === 'ACTION_COLOR') {
    phaseTitle.textContent = isMyTurn
      ? 'Aktion 2: Elfenbein + Farbwürfel (optional)'
      : `${activePlayer ? activePlayer.name : ''} führt Aktion 2 aus...`;
    if (isMyTurn) {
      if (state.legalColorMoves.length > 0) {
        phaseSubtitle.textContent = state.activePlayerCrossedThisTurn
          ? 'Markiere eine Farbkombination oder beende deinen Zug.'
          : 'Markiere eine Farbkombination – sonst erhältst du einen Fehlwurf (−5)!';
      } else {
        phaseSubtitle.textContent = state.activePlayerCrossedThisTurn
          ? 'Keine Farbkombination möglich. Du kannst deinen Zug beenden.'
          : 'Keine Farbkombination möglich – du musst einen Fehlwurf akzeptieren.';
      }
    } else {
      phaseSubtitle.textContent = 'Nur der aktive Spieler darf jetzt eine Farbkombination wählen.';
    }
  } else if (state.phase === 'FINISHED') {
    phaseTitle.textContent = 'Spiel beendet!';
    phaseSubtitle.textContent = state.endMessage || '';
  }

  // Dice tray
  const diceTray = $('dice-tray');
  diceTray.innerHTML = '';
  const lockedSet = new Set(state.lockedRows);
  const dice = state.dice;

  const diceOrder = [
    { key: 'white1', type: 'white' },
    { key: 'white2', type: 'white' },
    { key: 'red', type: 'red' },
    { key: 'yellow', type: 'yellow' },
    { key: 'green', type: 'green' },
    { key: 'blue', type: 'blue' },
  ];

  for (const d of diceOrder) {
    const isColor = d.type !== 'white';
    const isLocked = isColor && lockedSet.has(d.type);
    const val = dice ? dice[d.key] : null;

    diceTray.appendChild(
      buildDieElement(d.type, val, false, isLocked, isNewRoll && !isLocked)
    );
  }

  // Action bar
  const actionBar = $('action-bar');
  actionBar.innerHTML = '';

  if (state.phase === 'ROLL' && isMyTurn) {
    const rollBtn = document.createElement('button');
    rollBtn.className = 'btn btn-primary btn-lg';
    rollBtn.style.maxWidth = '260px';
    rollBtn.textContent = '🎲 Würfeln';
    rollBtn.addEventListener('click', handlers.onRoll);
    actionBar.appendChild(rollBtn);
  } else if (state.phase === 'ACTION_WHITE' && dice) {
    if (isMyTurn) {
      if (!state.activeUsedColor || !state.myWhiteDecision) {
        const endBtn = document.createElement('button');
        if (state.activePlayerCrossedThisTurn) {
          endBtn.className = 'btn btn-secondary';
          endBtn.textContent = 'Zug beenden';
        } else {
          endBtn.className = 'btn btn-danger';
          endBtn.textContent = 'Fehlwurf (−5) & Zug beenden';
        }
        endBtn.addEventListener('click', () => {
          if (!state.activeUsedColor) {
            handlers.onColorAction({ action: 'pass' });
          } else {
            handlers.onWhiteAction({ action: 'pass' });
          }
        });
        actionBar.appendChild(endBtn);
      }
    } else if (!state.myWhiteDecision) {
      const passBtn = document.createElement('button');
      passBtn.className = 'btn btn-secondary';
      passBtn.textContent = 'Elfenbein überspringen';
      passBtn.addEventListener('click', () => handlers.onWhiteAction({ action: 'pass' }));
      actionBar.appendChild(passBtn);
    }
  } else if (state.phase === 'ACTION_COLOR' && isMyTurn) {
    const endBtn = document.createElement('button');
    if (state.activePlayerCrossedThisTurn) {
      endBtn.className = 'btn btn-secondary';
      endBtn.textContent = 'Zug beenden';
    } else {
      endBtn.className = 'btn btn-danger';
      endBtn.textContent = 'Fehlwurf (−5) & Zug beenden';
    }
    endBtn.addEventListener('click', () => handlers.onColorAction({ action: 'pass' }));
    actionBar.appendChild(endBtn);
  } else if (state.phase === 'FINISHED') {
    const showResultsBtn = document.createElement('button');
    showResultsBtn.className = 'btn btn-primary';
    showResultsBtn.textContent = '🏆 Endwertung anzeigen';
    showResultsBtn.addEventListener('click', () => {
      gameOverDismissed = false;
      renderGameOverModal(state);
    });
    actionBar.appendChild(showResultsBtn);
  }

  renderScoresheet(state, handlers);
  renderOpponentsSidebar(state);

  const logEl = $('game-log');
  logEl.innerHTML = '';
  for (const item of [...(state.log || [])].reverse()) {
    const li = document.createElement('li');
    li.textContent = item.message;
    logEl.appendChild(li);
  }

  if (state.phase === 'FINISHED') {
    if (!gameOverDismissed) {
      renderGameOverModal(state);
    }
  } else {
    gameOverDismissed = false;
    $('modal-gameover').classList.add('hidden');
  }
}

function renderScoresheet(state, handlers) {
  const container = $('scoresheet-rows');
  container.innerHTML = '';
  if (!state.mySheet) return;

  const lockedSet = new Set(state.lockedRows);
  const legalWhiteSet = new Set();
  const legalColorSet = new Set();

  if (state.phase === 'ACTION_WHITE') {
    if (state.activePlayerId === state.myPlayerId && !state.activeUsedColor) {
      for (const m of state.legalColorMoves) {
        legalColorSet.add(`${m.color}:${m.number}`);
      }
    }
    if (!state.myWhiteDecision) {
      for (const m of state.legalWhiteMoves) {
        legalWhiteSet.add(`${m.color}:${m.number}`);
      }
    }
  } else if (state.phase === 'ACTION_COLOR' && state.activePlayerId === state.myPlayerId) {
    for (const m of state.legalColorMoves) {
      legalColorSet.add(`${m.color}:${m.number}`);
    }
  }

  for (const color of ['red', 'yellow', 'green', 'blue']) {
    const rowEl = document.createElement('div');
    rowEl.className = `score-row row-${color}`;
    const isRowLocked = lockedSet.has(color);
    if (isRowLocked) rowEl.classList.add('is-locked-row');

    const rowData = state.mySheet.rows[color];
    const crossedSet = new Set(rowData.crossed);
    const lastCrossedIdx =
      rowData.crossed.length > 0 ? rowData.crossed[rowData.crossed.length - 1] : -1;

    const numbers = ROW_NUMBERS[color];
    numbers.forEach((num, idx) => {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'score-cell';
      cell.textContent = String(num);

      const isCrossed = crossedSet.has(idx);
      const isLast = idx === numbers.length - 1;
      const isSkipped = !isCrossed && idx < lastCrossedIdx;
      const cannotLockYet = isLast && !isCrossed && rowData.crossed.length < 5;
      const key = `${color}:${num}`;
      const isLegalWhite = legalWhiteSet.has(key);
      const isLegalColor = legalColorSet.has(key);

      if (isCrossed) {
        cell.classList.add('cell-crossed');
        cell.disabled = true;
      } else if (isLegalWhite || isLegalColor) {
        cell.classList.add('cell-legal');
        if (isLegalWhite && isLegalColor) {
          cell.classList.add('cell-legal-both');
        } else if (isLegalWhite) {
          cell.classList.add('cell-legal-white');
        } else {
          cell.classList.add('cell-legal-color');
        }
        cell.title = `${COLOR_LABELS[color]} ${num} markieren`;
        cell.addEventListener('click', () => {
          if (isLegalWhite && isLegalColor) {
            openActionChoiceModal(color, num, handlers);
          } else if (isLegalWhite) {
            handlers.onWhiteAction({ action: 'cross', color });
          } else {
            handlers.onColorAction({ action: 'cross', color, number: num });
          }
        });
      } else {
        cell.disabled = true;
        if (isRowLocked || isSkipped || cannotLockYet) {
          cell.classList.add('cell-disabled');
        }
      }

      rowEl.appendChild(cell);
    });

    const lockCell = document.createElement('div');
    lockCell.className = `lock-cell${rowData.locked ? ' locked-earned' : ''}`;
    lockCell.textContent = rowData.locked ? '◆' : isRowLocked ? '✕' : '◇';
    lockCell.title = rowData.locked
      ? 'Reihe versiegelt (+1 Bonus-Kreuz)'
      : isRowLocked
      ? 'Reihe durch anderen Spieler versiegelt'
      : 'Siegel (ab 5 Kreuzen + Schlussfeld)';
    rowEl.appendChild(lockCell);

    container.appendChild(rowEl);
  }

  const penSlots = $('penalties-slots');
  penSlots.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const slot = document.createElement('div');
    const filled = i < state.mySheet.penalties;
    slot.className = `penalty-slot${filled ? ' filled' : ''}`;
    slot.textContent = filled ? '✕' : '';
    penSlots.appendChild(slot);
  }

  const summary = $('score-summary');
  summary.innerHTML = '';
  if (state.myScore) {
    for (const c of ['red', 'yellow', 'green', 'blue']) {
      const chip = document.createElement('span');
      chip.className = `score-chip ${c}`;
      chip.textContent = `${COLOR_LABELS[c]}: ${state.myScore.byColor[c].points}`;
      summary.appendChild(chip);
    }
    const penChip = document.createElement('span');
    penChip.className = 'score-chip penalty';
    penChip.textContent = `−${state.myScore.penaltyPoints}`;
    summary.appendChild(penChip);

    const totChip = document.createElement('span');
    totChip.className = 'score-chip total';
    totChip.textContent = `Gesamt: ${state.myScore.total}`;
    summary.appendChild(totChip);
  }
}

function renderOpponentsSidebar(state) {
  const sidebar = $('opponents-sidebar');
  if (!sidebar) return;
  sidebar.innerHTML = '';

  const opponents = state.players.filter((p) => p.id !== state.myPlayerId);
  if (opponents.length === 0) return;

  for (const p of opponents) {
    const card = document.createElement('div');
    card.className = 'opponent-board-card';
    if (p.id === state.activePlayerId) card.classList.add('is-active');

    const header = document.createElement('div');
    header.className = 'opponent-board-header';

    const title = document.createElement('span');
    title.textContent = p.isBot
      ? `${p.name}${p.botStyleLabel ? ` · ${p.botStyleLabel}` : ''}`
      : p.name;

    const pen = document.createElement('span');
    pen.className = 'muted';
    pen.textContent = `Fehlw.: ${p.penalties}/4`;

    header.appendChild(title);
    header.appendChild(pen);
    card.appendChild(header);

    const rowsWrap = document.createElement('div');
    rowsWrap.className = 'opponent-mini-rows';

    for (const color of ['red', 'yellow', 'green', 'blue']) {
      const rowEl = document.createElement('div');
      rowEl.className = `mini-score-row row-${color}`;

      const rowData = (p.rows && p.rows[color]) || { crossed: [], locked: false };
      const crossedSet = new Set(rowData.crossed);
      const lastIdx =
        rowData.crossed.length > 0 ? rowData.crossed[rowData.crossed.length - 1] : -1;

      ROW_NUMBERS[color].forEach((num, idx) => {
        const cell = document.createElement('span');
        cell.className = 'mini-cell';
        cell.textContent = String(num);
        if (crossedSet.has(idx)) {
          cell.classList.add('crossed');
        } else if (idx < lastIdx) {
          cell.classList.add('skipped');
        }
        rowEl.appendChild(cell);
      });

      const lockEl = document.createElement('span');
      lockEl.className = `mini-lock${rowData.locked ? ' earned' : ''}`;
      lockEl.textContent = rowData.locked ? '◆' : '◇';
      rowEl.appendChild(lockEl);

      rowsWrap.appendChild(rowEl);
    }

    card.appendChild(rowsWrap);
    sidebar.appendChild(card);
  }
}

function openActionChoiceModal(color, number, handlers) {
  const modal = $('modal-action-choice');
  if (!modal) return;

  $('choice-modal-title').textContent = `${COLOR_LABELS[color]} ${number}`;
  modal.classList.remove('hidden');

  const close = () => {
    modal.classList.add('hidden');
  };

  const btnWhite = $('btn-choice-white');
  const btnColor = $('btn-choice-color');
  const btnCancel = $('btn-choice-cancel');

  btnWhite.onclick = () => {
    close();
    handlers.onWhiteAction({ action: 'cross', color });
  };
  btnColor.onclick = () => {
    close();
    handlers.onColorAction({ action: 'cross', color, number });
  };
  btnCancel.onclick = close;
  modal.onclick = (e) => {
    if (e.target === modal) close();
  };
}

function renderGameOverModal(state) {
  const modal = $('modal-gameover');
  modal.classList.remove('hidden');

  const winners = (state.rankings || []).filter((r) => r.isWinner);
  const title = $('gameover-title');
  if (winners.length > 1) {
    title.textContent = `Gleichstand! Gewinner: ${winners.map((w) => w.name).join(' & ')}`;
  } else if (winners.length === 1) {
    title.textContent = `${winners[0].name} gewinnt!`;
  } else {
    title.textContent = 'Spiel beendet!';
  }

  $('gameover-reason').textContent = state.endMessage || '';

  const rankingsEl = $('gameover-rankings');
  rankingsEl.innerHTML = '';
  for (const r of state.rankings || []) {
    const row = document.createElement('div');
    row.className = `ranking-row${r.isWinner ? ' is-winner' : ''}`;

    const left = document.createElement('div');
    left.className = 'ranking-left';
    const pos = document.createElement('span');
    pos.className = 'ranking-pos';
    pos.textContent = `#${r.rank}`;
    const name = document.createElement('span');
    name.textContent = `${r.name} (Ru:${r.score.byColor.red.points} Be:${r.score.byColor.yellow.points} Sm:${r.score.byColor.green.points} Sa:${r.score.byColor.blue.points} | −${r.score.penaltyPoints})`;
    left.appendChild(pos);
    left.appendChild(name);

    const score = document.createElement('span');
    score.className = 'ranking-score';
    score.textContent = `${r.score.total} Pkt.`;

    row.appendChild(left);
    row.appendChild(score);
    rankingsEl.appendChild(row);
  }

  const inspectBtn = $('btn-gameover-inspect');
  if (inspectBtn) {
    inspectBtn.onclick = () => {
      gameOverDismissed = true;
      modal.classList.add('hidden');
    };
  }

  const me = state.players.find((p) => p.id === state.myPlayerId);
  const rematchBtn = $('btn-rematch');
  if (me && me.isHost) {
    rematchBtn.classList.remove('hidden');
  } else {
    rematchBtn.classList.add('hidden');
  }
}
