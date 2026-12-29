// @ts-check
/**
 * Deterministischer Mulberry32-PRNG (keine Nutzung von globalem Math.random).
 */

/** @param {number | string} seed */
export function normalizeSeed(seed) {
  if (typeof seed === "number") {
    if (!Number.isFinite(seed)) {
      throw new RangeError(`Seed muss endlich sein (erhalten: ${seed}).`);
    }
    return seed >>> 0;
  }
  if (typeof seed === "string") {
    let hash = 0x811c9dc5;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }
  throw new TypeError(`Seed muss number oder string sein (erhalten: ${typeof seed}).`);
}

/**
 * @typedef {Object} SeededRng
 * @property {() => number} nextFloat
 * @property {(maxExclusive: number) => number} nextInt
 * @property {<T>(items: T[]) => T[]} shuffleInPlace
 * @property {() => number} getState
 * @property {() => SeededRng} clone
 */

/**
 * @param {number} initialState
 * @returns {SeededRng}
 */
export function createRngFromState(initialState) {
  let state = initialState >>> 0;

  function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** @param {number} maxExclusive */
  function nextInt(maxExclusive) {
    if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
      throw new RangeError(`maxExclusive muss Ganzzahl > 0 sein (erhalten: ${maxExclusive}).`);
    }
    return Math.floor(nextFloat() * maxExclusive);
  }

  /**
   * @template T
   * @param {T[]} items
   * @returns {T[]}
   */
  function shuffleInPlace(items) {
    for (let i = items.length - 1; i > 0; i -= 1) {
      const j = nextInt(i + 1);
      const tmp = items[i];
      items[i] = items[j];
      items[j] = tmp;
    }
    return items;
  }

  return {
    nextFloat,
    nextInt,
    shuffleInPlace,
    getState: () => state,
    clone: () => createRngFromState(state),
  };
}

/**
 * @param {number | string} seed
 * @returns {SeededRng}
 */
export function createRng(seed) {
  return createRngFromState(normalizeSeed(seed));
}
