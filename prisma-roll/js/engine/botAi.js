import { getLegalWhiteMoves, getLegalColorMoves } from './rules.js';

export const BOT_PROFILES = Object.freeze([
  {
    id: 'cautious',
    name: 'Nova-Bot',
    label: 'Vorsichtig',
    // Prefers tight rows with minimal gaps across all colors
    whiteMaxSkipEarly: 1,
    whiteMaxSkipMid: 2,
    colorSecondMaxSkip: 1,
    colorAvoidPenaltyMaxSkip: 4,
    gapWeight: 16,
    progressWeight: 5.5,
    lockBonus: 90,
    deadEndPenalty: 28,
  },
  {
    id: 'balanced',
    name: 'Orion-Bot',
    label: 'Ausgewogen',
    // Classic well-rounded play
    whiteMaxSkipEarly: 2,
    whiteMaxSkipMid: 2,
    colorSecondMaxSkip: 2,
    colorAvoidPenaltyMaxSkip: 6,
    gapWeight: 13,
    progressWeight: 6.5,
    lockBonus: 110,
    deadEndPenalty: 24,
  },
]);

export function getBotProfile(profileId) {
  return BOT_PROFILES.find((p) => p.id === profileId) || BOT_PROFILES[1];
}

function getSkippedCount(sheet, move) {
  const crossed = sheet.rows[move.color].crossed;
  const lastIdx = crossed.length > 0 ? crossed[crossed.length - 1] : -1;
  return move.index - lastIdx - 1;
}

function scoreMove(sheet, move, profile) {
  const existing = sheet.rows[move.color].crossed.length;
  const skipped = getSkippedCount(sheet, move);
  const remainingAfter = 10 - move.index; // slots left to the right (incl. last field)

  // Marginal points gained from this cross (triangular numbers: next cross adds existing + 1)
  let score = (existing + 1) * profile.progressWeight - skipped * profile.gapWeight;

  if (move.willLock) {
    // Locking grants +1 extra cross (worth existing + 2) + strategic lock bonus
    score += (existing + 2) * profile.progressWeight + profile.lockBonus;
  } else {
    // Penalize jumping so far right that reaching 5 crosses becomes impossible
    const maxPossibleCrosses = existing + 1 + remainingAfter;
    if (maxPossibleCrosses < 5) {
      score -= profile.deadEndPenalty;
    }
  }

  return score;
}

/**
 * Decide Action 1 (white dice sum) for a bot player.
 */
export function chooseBotWhiteAction(sheet, dice, lockedRows, profileId = 'balanced') {
  const profile = getBotProfile(profileId);
  const moves = getLegalWhiteMoves(sheet, dice, lockedRows);
  if (moves.length === 0) return { action: 'pass' };

  const ranked = [...moves].sort(
    (a, b) => scoreMove(sheet, b, profile) - scoreMove(sheet, a, profile)
  );
  const best = ranked[0];
  const skipped = getSkippedCount(sheet, best);
  const existing = sheet.rows[best.color].crossed.length;

  const allowedSkip = existing >= 2 ? profile.whiteMaxSkipMid : profile.whiteMaxSkipEarly;
  if (best.willLock || skipped <= allowedSkip) {
    return { action: 'cross', color: best.color };
  }

  return { action: 'pass' };
}

/**
 * Decide Action 2 (white + color die) for the active bot player.
 */
export function chooseBotColorAction(
  sheet,
  dice,
  lockedRows,
  alreadyCrossedThisTurn,
  profileId = 'balanced'
) {
  const profile = getBotProfile(profileId);
  const moves = getLegalColorMoves(sheet, dice, lockedRows);
  if (moves.length === 0) return { action: 'pass' };

  const ranked = [...moves].sort(
    (a, b) => scoreMove(sheet, b, profile) - scoreMove(sheet, a, profile)
  );
  const best = ranked[0];
  const skipped = getSkippedCount(sheet, best);

  if (best.willLock) {
    return { action: 'cross', color: best.color, number: best.number };
  }

  if (alreadyCrossedThisTurn) {
    if (skipped <= profile.colorSecondMaxSkip) {
      return { action: 'cross', color: best.color, number: best.number };
    }
    return { action: 'pass' };
  }

  // Must cross or take a -5 penalty
  const maxSkip = sheet.penalties >= 2 ? 10 : profile.colorAvoidPenaltyMaxSkip;
  if (skipped <= maxSkip) {
    return { action: 'cross', color: best.color, number: best.number };
  }

  return { action: 'pass' };
}
