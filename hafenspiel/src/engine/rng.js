// @ts-check
/**
 * Deterministischer Mulberry32-PRNG für Hafenspiel (Portus).
 */

/** @param {string | number} seedInput */
export function hashSeed(seedInput) {
  const str = String(seedInput ?? Date.now());
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** @param {string | number} seedInput */
export function createRng(seedInput) {
  let a = hashSeed(seedInput);
  function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** @template T @param {T[]} arr @returns {T[]} */
  function shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  /** @param {number} max */
  function int(max) {
    return Math.floor(next() * max);
  }
  return { next, shuffle, int };
}
