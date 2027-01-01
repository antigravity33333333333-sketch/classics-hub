// @ts-check
/**
 * Axial-Hex-Geometrie & Pfadsuche für Die Wölfe (flat-top Hexes).
 */

export const HEX_DIRS = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

export function hexKey(q, r) {
  return `${q},${r}`;
}

export function hexDist(q1, r1, q2, r2) {
  const dq = q1 - q2;
  const dr = r1 - r2;
  const ds = -dq - dr;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(ds));
}

/**
 * Flat-top axial to pixel coordinates (unit radius = size).
 */
export function axialToPixel(q, r, size = 1) {
  const x = size * (1.5 * q);
  const y = size * (Math.sqrt(3) * (r + q / 2));
  return { x, y };
}

/**
 * Returns corner points of a flat-top hexagon centered at (cx, cy).
 */
export function hexCorners(cx, cy, size) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i);
    pts.push({
      x: cx + size * Math.cos(angle),
      y: cy + size * Math.sin(angle),
    });
  }
  return pts;
}

/**
 * BFS reachable hexes within maxSteps (passable hexes only; chasm & water are impassable).
 * Returns Map<hexId, distance> (excluding startHexId).
 */
export function findReachableHexes(boardHexes, startHexId, maxSteps) {
  const distMap = new Map();
  const queue = [{ id: startHexId, d: 0 }];
  distMap.set(startHexId, 0);
  let head = 0;
  while (head < queue.length) {
    const { id, d } = queue[head++];
    if (d >= maxSteps) continue;
    const hex = boardHexes[id];
    if (!hex) continue;
    for (const nId of hex.neighbors) {
      if (distMap.has(nId)) continue;
      const nh = boardHexes[nId];
      if (!nh || nh.terrain === "chasm" || nh.terrain === "water") continue;
      distMap.set(nId, d + 1);
      queue.push({ id: nId, d: d + 1 });
    }
  }
  distMap.delete(startHexId);
  return distMap;
}

/**
 * Finds the nearest empty or friendly (single piece of same owner) passable hex(es)
 * for pushing a wolf out of `fromHexId`.
 * Returns array of valid destination hexIds at the minimum BFS distance.
 */
export function findPushDestinations(boardHexes, fromHexId, pushedOwnerIdx) {
  const visited = new Set([fromHexId]);
  let frontier = [fromHexId];
  while (frontier.length > 0) {
    const nextFrontier = [];
    const validAtDist = [];
    for (const id of frontier) {
      const hex = boardHexes[id];
      if (!hex) continue;
      for (const nId of hex.neighbors) {
        if (visited.has(nId)) continue;
        visited.add(nId);
        const nh = boardHexes[nId];
        if (!nh || nh.terrain === "chasm" || nh.terrain === "water") continue;
        nextFrontier.push(nId);
        // Valid push destination: no lone wolf, no prey, and either empty OR single piece of same owner
        if (nh.loneWolf || (nh.prey && nh.prey.count > 0)) continue;
        if (nh.pieces.length === 0) {
          validAtDist.push(nId);
        } else if (nh.pieces.length === 1 && nh.pieces[0].owner === pushedOwnerIdx) {
          validAtDist.push(nId);
        }
      }
    }
    if (validAtDist.length > 0) return validAtDist;
    frontier = nextFrontier;
  }
  return [];
}
