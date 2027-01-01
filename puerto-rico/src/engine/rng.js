// Deterministischer, klonbarer Zufallsgenerator (mulberry32).
// Der Zustand ist eine einzelne uint32-Zahl und liegt direkt im Spielzustand (state.rng),
// damit fastCloneState ihn gratis mitkopiert.

export function nextRandom(s) {
  let t = (s.rng = (s.rng + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function randInt(s, n) {
  return Math.floor(nextRandom(s) * n);
}

export function shuffleInPlace(s, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(s, i + 1);
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

export function seedFrom(value) {
  if (typeof value === 'number') return value >>> 0;
  let h = 2166136261;
  const str = String(value ?? Date.now());
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
