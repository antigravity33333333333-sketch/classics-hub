// Lädt die JSON-Kataloge – im Browser per fetch, in Node per fs (für Tests & KI-Benchmarks).

let cache = null;

async function loadJson(rel) {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const url = new URL(`../../data/${rel}`, import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Katalog ${rel} konnte nicht geladen werden (${res.status})`);
    return res.json();
  }
  const fs = await import('node:fs');
  const url = new URL(`../../data/${rel}`, import.meta.url);
  return JSON.parse(fs.readFileSync(url, 'utf8'));
}

export function buildCatalog(buildingsJson, setupJson) {
  const buildings = {};
  const order = [];
  for (const b of buildingsJson.buildings) { buildings[b.id] = b; order.push(b.id); }
  const roles = {};
  for (const r of setupJson.roles) roles[r.id] = r;
  const goods = {};
  for (const g of setupJson.goods) goods[g.id] = g;
  return { buildings, order, roles, goods, setup: setupJson };
}

export async function loadCatalog() {
  if (cache) return cache;
  const [b, s] = await Promise.all([loadJson('buildings.json'), loadJson('setup.json')]);
  cache = buildCatalog(b, s);
  return cache;
}
