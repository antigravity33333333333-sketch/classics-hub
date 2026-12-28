export const COLORS = ['red', 'yellow', 'green', 'blue'];

export const ROW_NUMBERS = Object.freeze({
  red: Object.freeze([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
  yellow: Object.freeze([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
  green: Object.freeze([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]),
  blue: Object.freeze([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]),
});

export const COLOR_LABELS = Object.freeze({
  red: 'Rubin',
  yellow: 'Bernstein',
  green: 'Smaragd',
  blue: 'Saphir',
});

export const PHASES = Object.freeze({
  LOBBY: 'LOBBY',
  ROLL: 'ROLL',
  ACTION_WHITE: 'ACTION_WHITE',
  ACTION_COLOR: 'ACTION_COLOR',
  FINISHED: 'FINISHED',
});

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 5;
export const MIN_CROSSES_TO_LOCK = 5;
export const MAX_PENALTIES = 4;
export const PENALTY_POINTS = 5;
export const LOCKED_ROWS_TO_END = 2;
