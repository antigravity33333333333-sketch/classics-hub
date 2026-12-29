import { getLegalWhiteMoves, getLegalColorMoves } from './rules.js';

export const BOT_PROFILES = Object.freeze([
  {
    id: 'cautious',
    name: 'Nova-Bot',
    label: 'Vorsichtig',
    whiteMaxSkip: 1,
    whiteBonusSkipAt3: 1,
    colorSecondMaxSkip: 0,
    colorAvoidPenaltyMaxSkip: 3,
    gapWeight: 18,
    progressWeight: 5,
  },
  {
    id: 'balanced',
    name: 'Orion-Bot',
    label: 'Ausgewogen',
    whiteMaxSkip: 2,
    whiteBonusSkipAt3: 3,
    colorSecondMaxSkip: 2,
    colorAvoidPenaltyMaxSkip: 6,
    gapWeight: 12,
    progressWeight: 4,
  },
  {
    id: 'bold',
    name: 'Vega-Bot',
    label: 'Risikofreudig',
    whiteMaxSkip: 4,
    whiteBonusSkipAt3: 4,
    colorSecondMaxSkip: 3,
    colorAvoidPenaltyMaxSkip: 8,
    gapWeight: 8,
    progressWeight: 6,
  },
  {
    id: 'aggressive',
    name: 'Blaze-Bot',
    label: 'Aggressiv',
    whiteMaxSkip: 5,
    whiteBonusSkipAt3: 6,
    colorSecondMaxSkip: 4,
    colorAvoidPenaltyMaxSkip: 10,
    gapWeight: 5,
    progressWeight: 8,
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
  if (move.willLock) return 1000;
  const skipped = getSkippedCount(sheet, move);
  const existing = sheet.rows[move.color].crossed.length;
  return 60 - skipped * profile.gapWeight + existing * profile.progressWeight;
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

  const allowedSkip = existing >= 3 ? profile.whiteBonusSkipAt3 : profile.whiteMaxSkip;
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
