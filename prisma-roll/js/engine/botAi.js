import { getLegalWhiteMoves, getLegalColorMoves } from './rules.js';

function getSkippedCount(sheet, move) {
  const crossed = sheet.rows[move.color].crossed;
  const lastIdx = crossed.length > 0 ? crossed[crossed.length - 1] : -1;
  return move.index - lastIdx - 1;
}

function scoreMove(sheet, move) {
  if (move.willLock) return 1000;
  const skipped = getSkippedCount(sheet, move);
  const existing = sheet.rows[move.color].crossed.length;
  // Prefer small gaps and rows where we already have progress
  return 50 - skipped * 12 + existing * 4;
}

/**
 * Decide Action 1 (white dice sum) for a bot player.
 * @returns {{ action: 'cross', color: string } | { action: 'pass' }}
 */
export function chooseBotWhiteAction(sheet, dice, lockedRows) {
  const moves = getLegalWhiteMoves(sheet, dice, lockedRows);
  if (moves.length === 0) return { action: 'pass' };

  const ranked = [...moves].sort((a, b) => scoreMove(sheet, b) - scoreMove(sheet, a));
  const best = ranked[0];
  const skipped = getSkippedCount(sheet, best);
  const existing = sheet.rows[best.color].crossed.length;

  if (best.willLock || skipped <= 2 || (skipped === 3 && existing >= 3)) {
    return { action: 'cross', color: best.color };
  }

  return { action: 'pass' };
}

/**
 * Decide Action 2 (white + color die) for the active bot player.
 * @returns {{ action: 'cross', color: string, number: number } | { action: 'pass' }}
 */
export function chooseBotColorAction(sheet, dice, lockedRows, alreadyCrossedThisTurn) {
  const moves = getLegalColorMoves(sheet, dice, lockedRows);
  if (moves.length === 0) return { action: 'pass' };

  const ranked = [...moves].sort((a, b) => scoreMove(sheet, b) - scoreMove(sheet, a));
  const best = ranked[0];
  const skipped = getSkippedCount(sheet, best);

  if (best.willLock) {
    return { action: 'cross', color: best.color, number: best.number };
  }

  if (alreadyCrossedThisTurn) {
    // Voluntary second cross: only take good moves
    if (skipped <= 2) {
      return { action: 'cross', color: best.color, number: best.number };
    }
    return { action: 'pass' };
  }

  // Must cross or take a -5 penalty: strongly prefer crossing unless absurdly wasteful
  if (skipped <= 6 || sheet.penalties >= 2) {
    return { action: 'cross', color: best.color, number: best.number };
  }

  return { action: 'pass' };
}
