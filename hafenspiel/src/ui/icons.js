// @ts-check
/**
 * Einheitliche SVG-Icons & Ressourcen-Badges für Hafenspiel.
 */

export const RES_META = {
  permit: { label: "Genehmigung", short: "Gen.", color: "#60a5fa", emoji: "📜" },
  wood: { label: "Holz", short: "Holz", color: "#b45309", emoji: "🪵" },
  wheat: { label: "Weizen", short: "Weiz.", color: "#eab308", emoji: "🌾" },
  stone: { label: "Stein", short: "Stein", color: "#94a3b8", emoji: "🪨" },
  gold: { label: "Gold", short: "Gold", color: "#facc15", emoji: "🪙" },
  amphora: { label: "Amphore", short: "Amph.", color: "#f97316", emoji: "🏺" },
  reward: { label: "Belohnung", short: "Bel.", color: "#34d399", emoji: "🌿" },
};

/** @param {string} key @param {number} [amount] */
export function renderResPill(key, amount) {
  const m = RES_META[key] || { label: key, short: key, color: "#cbd5e1", emoji: "•" };
  const val = amount !== undefined ? `<strong>${amount}</strong>` : "";
  return `<span class="res-pill res-${key}" title="${m.label}"><span class="res-ico">${m.emoji}</span>${val}</span>`;
}

/** @param {Record<string, number> | null | undefined} obj */
export function renderResMap(obj) {
  if (!obj) return "";
  return Object.entries(obj)
    .filter(([, v]) => Number(v) > 0)
    .map(([k, v]) => renderResPill(k, Number(v)))
    .join(" ");
}

/** @param {string} colorHex @param {"corbita" | "ponto"} [type] */
export function renderShipSvg(colorHex, type = "corbita") {
  if (type === "ponto") {
    return `<svg class="ship-svg ship-ponto" viewBox="0 0 28 22" aria-label="Ponto">
      <path d="M2 14 L26 14 L22 20 L6 20 Z" fill="${colorHex}" stroke="#fff" stroke-width="1.3"/>
      <path d="M13 3 L13 14" stroke="#fef3c7" stroke-width="1.8"/>
      <path d="M13 3 Q22 7 20 13 L13 13 Z" fill="#fef3c7"/>
      <path d="M12 5 Q6 8 7 13 L12 13 Z" fill="#fde68a"/>
    </svg>`;
  }
  return `<svg class="ship-svg ship-corbita" viewBox="0 0 24 20" aria-label="Corbita">
    <path d="M3 13 L21 13 L18 18 L6 18 Z" fill="${colorHex}" stroke="#fff" stroke-width="1.2"/>
    <path d="M12 4 L12 13" stroke="#fef3c7" stroke-width="1.6"/>
    <path d="M12 4 Q19 7 17 12 L12 12 Z" fill="#fef3c7"/>
  </svg>`;
}
