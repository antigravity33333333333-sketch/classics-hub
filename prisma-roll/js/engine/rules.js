import {
  COLORS,
  ROW_NUMBERS,
  MIN_CROSSES_TO_LOCK,
  MAX_PENALTIES,
  PENALTY_POINTS,
  LOCKED_ROWS_TO_END,
} from './constants.js';

export function createEmptySheet() {
  const rows = {};
  for (const color of COLORS) {
    rows[color] = {
      crossed: [],
      locked: false,
    };
  }
  return {
    rows,
    penalties: 0,
  };
}

export function getNumberIndex(color, number) {
  const seq = ROW_NUMBERS[color];
  if (!seq) return -1;
  return seq.indexOf(number);
}

export function canCrossNumber(sheet, color, number, lockedRows) {
  if (!COLORS.includes(color)) {
    return { valid: false, reason: 'Ungültige Farbreihe.' };
  }

  const lockedSet = lockedRows instanceof Set ? lockedRows : new Set(lockedRows || []);
  if (lockedSet.has(color)) {
    return { valid: false, reason: 'Diese Farbreihe ist bereits versiegelt.' };
  }

  const row = sheet.rows[color];
  if (!row) {
    return { valid: false, reason: 'Farbreihe nicht gefunden.' };
  }

  const index = getNumberIndex(color, number);
  if (index === -1) {
    return { valid: false, reason: 'Ungültige Zahl für diese Reihe.' };
  }

  if (row.crossed.length > 0) {
    const lastCrossedIndex = row.crossed[row.crossed.length - 1];
    if (index <= lastCrossedIndex) {
      return { valid: false, reason: 'Zahlen müssen von links nach rechts markiert werden.' };
    }
  }

  const isLastNumber = index === ROW_NUMBERS[color].length - 1;
  if (isLastNumber && row.crossed.length < MIN_CROSSES_TO_LOCK) {
    return {
      valid: false,
      reason: `Für das Schlussfeld werden mindestens ${MIN_CROSSES_TO_LOCK} Kreuze in dieser Reihe benötigt.`,
    };
  }

  return {
    valid: true,
    index,
    willLock: isLastNumber,
  };
}

export function applyCross(sheet, color, number, lockedRows) {
  const check = canCrossNumber(sheet, color, number, lockedRows);
  if (!check.valid) {
    throw new Error(check.reason);
  }

  const row = sheet.rows[color];
  row.crossed.push(check.index);
  if (check.willLock) {
    row.locked = true;
  }

  return { lockedRow: check.willLock, index: check.index };
}

export function pointsForCrosses(count) {
  if (count <= 0) return 0;
  return (count * (count + 1)) / 2;
}

export function calculateScore(sheet) {
  const byColor = {};
  let colorTotal = 0;

  for (const color of COLORS) {
    const row = sheet.rows[color];
    const crosses = row.crossed.length + (row.locked ? 1 : 0);
    const points = pointsForCrosses(crosses);
    byColor[color] = {
      crosses,
      numbersCrossed: row.crossed.length,
      locked: row.locked,
      points,
    };
    colorTotal += points;
  }

  const penaltyPoints = sheet.penalties * PENALTY_POINTS;
  const total = colorTotal - penaltyPoints;

  return {
    byColor,
    colorTotal,
    penalties: sheet.penalties,
    penaltyPoints,
    total,
  };
}

export function getLegalWhiteMoves(sheet, dice, lockedRows) {
  if (!dice || dice.white1 == null || dice.white2 == null) return [];
  const sum = dice.white1 + dice.white2;
  const moves = [];

  for (const color of COLORS) {
    const check = canCrossNumber(sheet, color, sum, lockedRows);
    if (check.valid) {
      moves.push({
        color,
        number: sum,
        index: check.index,
        willLock: check.willLock,
      });
    }
  }
  return moves;
}

export function getLegalColorMoves(sheet, dice, lockedRows) {
  if (!dice || dice.white1 == null || dice.white2 == null) return [];
  const lockedSet = lockedRows instanceof Set ? lockedRows : new Set(lockedRows || []);
  const moves = [];

  for (const color of COLORS) {
    if (lockedSet.has(color) || dice[color] == null) continue;

    const candidateSums = new Map();
    const s1 = dice.white1 + dice[color];
    const s2 = dice.white2 + dice[color];

    candidateSums.set(s1, ['white1']);
    if (candidateSums.has(s2)) {
      candidateSums.get(s2).push('white2');
    } else {
      candidateSums.set(s2, ['white2']);
    }

    for (const [sum, sources] of candidateSums.entries()) {
      const check = canCrossNumber(sheet, color, sum, lockedSet);
      if (check.valid) {
        moves.push({
          color,
          number: sum,
          index: check.index,
          willLock: check.willLock,
          sources,
        });
      }
    }
  }

  return moves;
}

export function checkGameEnd(players, lockedRows) {
  const lockedCount = lockedRows instanceof Set ? lockedRows.size : lockedRows.length;
  if (lockedCount >= LOCKED_ROWS_TO_END) {
    return {
      ended: true,
      reason: 'TWO_ROWS_LOCKED',
      message: 'Zwei Farbreihen wurden versiegelt!',
    };
  }

  const maxPenaltyPlayer = players.find((p) => p.sheet.penalties >= MAX_PENALTIES);
  if (maxPenaltyPlayer) {
    return {
      ended: true,
      reason: 'FOUR_PENALTIES',
      message: `${maxPenaltyPlayer.name} hat den vierten Fehlwurf erhalten!`,
    };
  }

  return { ended: false };
}

export function rankPlayers(players) {
  const scored = players.map((p) => ({
    id: p.id,
    name: p.name,
    score: calculateScore(p.sheet),
  }));

  scored.sort((a, b) => b.score.total - a.score.total);

  let currentRank = 1;
  for (let i = 0; i < scored.length; i++) {
    if (i > 0 && scored[i].score.total < scored[i - 1].score.total) {
      currentRank = i + 1;
    }
    scored[i].rank = currentRank;
    scored[i].isWinner = currentRank === 1;
  }

  return scored;
}

export function rollDice(lockedRows, rng = Math.random) {
  const lockedSet = lockedRows instanceof Set ? lockedRows : new Set(lockedRows || []);
  const rollOne = () => Math.floor(rng() * 6) + 1;

  return {
    white1: rollOne(),
    white2: rollOne(),
    red: lockedSet.has('red') ? null : rollOne(),
    yellow: lockedSet.has('yellow') ? null : rollOne(),
    green: lockedSet.has('green') ? null : rollOne(),
    blue: lockedSet.has('blue') ? null : rollOne(),
  };
}
