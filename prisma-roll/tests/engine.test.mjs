import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PHASES } from '../js/engine/constants.js';
import {
  createEmptySheet,
  canCrossNumber,
  applyCross,
  pointsForCrosses,
  calculateScore,
  getLegalWhiteMoves,
  getLegalColorMoves,
  rankPlayers,
} from '../js/engine/rules.js';
import { PrismaGame } from '../js/engine/gameState.js';
import { chooseBotWhiteAction, chooseBotColorAction } from '../js/engine/botAi.js';

function makeFixedRng(values) {
  let i = 0;
  return () => {
    const face = values[i % values.length];
    i += 1;
    return (face - 1) / 6;
  };
}

describe('Prisma Roll Engine & Rules', () => {
  it('computes triangular scoring table accurately', () => {
    const expected = [0, 1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 66, 78];
    expected.forEach((pts, crosses) => assert.equal(pointsForCrosses(crosses), pts));
  });

  it('enforces ascending/descending order and 5-cross minimum to seal a row', () => {
    const sheet = createEmptySheet();
    const locked = new Set();

    applyCross(sheet, 'red', 5, locked);
    assert.equal(canCrossNumber(sheet, 'red', 4, locked).valid, false);
    assert.equal(canCrossNumber(sheet, 'red', 6, locked).valid, true);

    applyCross(sheet, 'green', 8, locked);
    assert.equal(canCrossNumber(sheet, 'green', 9, locked).valid, false);
    assert.equal(canCrossNumber(sheet, 'green', 7, locked).valid, true);

    [2, 3, 4, 5].forEach((n) => applyCross(sheet, 'yellow', n, locked));
    assert.equal(canCrossNumber(sheet, 'yellow', 12, locked).valid, false);
    applyCross(sheet, 'yellow', 6, locked);
    const res = applyCross(sheet, 'yellow', 12, locked);
    assert.equal(res.lockedRow, true);
    assert.equal(calculateScore(sheet).byColor.yellow.points, 28);
  });

  it('runs a full turn, handles penalties, two-row ending, and ties', () => {
    const game = new PrismaGame('PR1234', makeFixedRng([6, 6, 1, 6, 1, 1]));
    const p1 = game.addPlayer('Mira');
    const p2 = game.addPlayer('Leo');
    game.setReady(p2.id, true);
    game.startGame(p1.id);

    [2, 3, 4, 5, 6].forEach((n) => {
      applyCross(p1.sheet, 'red', n, game.lockedRows);
      applyCross(p1.sheet, 'yellow', n, game.lockedRows);
    });

    game.roll(p1.id);
    assert.equal(game.phase, PHASES.ACTION_WHITE);
    game.submitWhiteAction(p1.id, { action: 'cross', color: 'red' });
    game.submitWhiteAction(p2.id, { action: 'pass' });
    assert.equal(game.lockedRows.has('red'), true);
    assert.equal(game.phase, PHASES.ACTION_COLOR);

    game.submitColorAction(p1.id, { action: 'cross', color: 'yellow', number: 12 });
    assert.equal(game.phase, PHASES.FINISHED);
    assert.equal(game.endReason, 'TWO_ROWS_LOCKED');

    // Verify tie ranking
    const a = { id: 'a', name: 'A', sheet: createEmptySheet() };
    const b = { id: 'b', name: 'B', sheet: createEmptySheet() };
    applyCross(a.sheet, 'red', 2, new Set());
    applyCross(b.sheet, 'blue', 12, new Set());
    const ranks = rankPlayers([a, b]);
    assert.equal(ranks[0].rank, 1);
    assert.equal(ranks[1].rank, 1);
    assert.equal(ranks[0].isWinner, true);
    assert.equal(ranks[1].isWinner, true);
  });

  it('plays a complete automated bot vs bot game to valid completion', () => {
    const game = new PrismaGame('BOTS');
    const host = game.addPlayer('Host');
    host.isBot = true;
    game.addBot('Nova-Bot');
    game.addBot('Orion-Bot');
    game.startGame(host.id);

    let safety = 0;
    while (game.phase !== PHASES.FINISHED && safety < 500) {
      safety += 1;
      if (game.phase === PHASES.ROLL) {
        game.roll(game.getActivePlayer().id);
      } else if (game.phase === PHASES.ACTION_WHITE) {
        for (const p of game.players) {
          if (!game.whiteDecisions.has(p.id)) {
            const move = chooseBotWhiteAction(p.sheet, game.dice, game.lockedRows);
            game.submitWhiteAction(p.id, move);
          }
        }
      } else if (game.phase === PHASES.ACTION_COLOR) {
        const active = game.getActivePlayer();
        const move = chooseBotColorAction(
          active.sheet,
          game.dice,
          game.lockedRows,
          game.activePlayerCrossedThisTurn
        );
        game.submitColorAction(active.id, move);
      }
    }

    assert.equal(game.phase, PHASES.FINISHED);
    assert.ok(game.rankings && game.rankings.length === 3);
  });

  it('allows active player to use color combo BEFORE white sum in the same row', () => {
    // white1=4, white2=4 (sum=8), red=1 -> red combo = 5 (before 8!)
    const game = new PrismaGame('ORDER1', makeFixedRng([4, 4, 1, 2, 2, 2]));
    const p1 = game.addPlayer('Mira');
    const p2 = game.addPlayer('Leo');
    game.setReady(p2.id, true);
    game.startGame(p1.id);

    game.roll(p1.id);
    assert.equal(game.phase, PHASES.ACTION_WHITE);

    // Active player crosses red 5 (color combo) FIRST
    game.submitColorAction(p1.id, { action: 'cross', color: 'red', number: 5 });
    assert.equal(game.activeUsedColor, true);
    assert.equal(game.phase, PHASES.ACTION_WHITE);

    // Then active player crosses red 8 (white sum) AFTER red 5
    game.submitWhiteAction(p1.id, { action: 'cross', color: 'red' });
    game.submitWhiteAction(p2.id, { action: 'pass' });

    // Both 5 (idx 3) and 8 (idx 6) crossed, and turn advances directly to p2!
    assert.deepEqual(p1.sheet.rows.red.crossed, [3, 6]);
    assert.equal(game.phase, PHASES.ROLL);
    assert.equal(game.getActivePlayer().id, p2.id);
  });

  it('distinguishes cautious vs aggressive bot gap tolerance', () => {
    const sheet = createEmptySheet();
    // White sum = 6 -> index 4 in red/yellow (skips 4 numbers: 2,3,4,5)
    // and index 6 in green/blue (skips 6 numbers)
    const dice = { white1: 3, white2: 3, red: 1, yellow: 1, green: 1, blue: 1 };
    const locked = new Set();

    const cautiousMove = chooseBotWhiteAction(sheet, dice, locked, 'cautious');
    const aggressiveMove = chooseBotWhiteAction(sheet, dice, locked, 'aggressive');

    assert.equal(cautiousMove.action, 'pass');
    assert.equal(aggressiveMove.action, 'cross');
  });
});
