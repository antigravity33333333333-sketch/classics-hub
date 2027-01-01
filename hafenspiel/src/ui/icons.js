// @ts-check
/**
 * Einheitliche Vektor-SVG-Icons & Ressourcen-Badges für Hafenspiel.
 * Alle 5 Ressourcen (Genehmigung, Holz, Weizen, Stein, Gold) sind echte SVGs
 * (keine Emoji-Darstellungsprobleme auf Windows/älteren Systemen).
 */

/** @param {string | null | undefined} key */
export function renderSvgResInner(key) {
  if (key === "permit") {
    return `<rect x="3" y="2" width="12" height="14" rx="2" fill="#e0f2fe" stroke="#38bdf8" stroke-width="1.4"/>
      <line x1="6" y1="6" x2="12" y2="6" stroke="#0369a1" stroke-width="1.3" stroke-linecap="round"/>
      <line x1="6" y1="9" x2="12" y2="9" stroke="#0369a1" stroke-width="1.3" stroke-linecap="round"/>
      <line x1="6" y1="12" x2="10" y2="12" stroke="#0369a1" stroke-width="1.3" stroke-linecap="round"/>`;
  }
  if (key === "wood") {
    return `<rect x="2" y="5" width="14" height="8" rx="3" fill="#b45309" stroke="#fde68a" stroke-width="1.2"/>
      <ellipse cx="14" cy="9" rx="2.2" ry="3.8" fill="#d97706" stroke="#fef3c7" stroke-width="1"/>
      <line x1="4.5" y1="7.5" x2="10.5" y2="7.5" stroke="#78350f" stroke-width="1" stroke-linecap="round"/>
      <line x1="5" y1="10.5" x2="10" y2="10.5" stroke="#78350f" stroke-width="1" stroke-linecap="round"/>`;
  }
  if (key === "wheat") {
    return `<path d="M9 16.2 L9 2.2" stroke="#2b1803" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M9 16 L9 2.5" stroke="#eab308" stroke-width="1.3" stroke-linecap="round"/>
      <ellipse cx="6" cy="5.4" rx="2.2" ry="1.2" transform="rotate(-32 6 5.4)" fill="#fde047" stroke="#2b1803" stroke-width="0.85"/>
      <ellipse cx="12" cy="5.4" rx="2.2" ry="1.2" transform="rotate(32 12 5.4)" fill="#fde047" stroke="#2b1803" stroke-width="0.85"/>
      <ellipse cx="5.8" cy="9" rx="2.3" ry="1.25" transform="rotate(-32 5.8 9)" fill="#facc15" stroke="#2b1803" stroke-width="0.85"/>
      <ellipse cx="12.2" cy="9" rx="2.3" ry="1.25" transform="rotate(32 12.2 9)" fill="#facc15" stroke="#2b1803" stroke-width="0.85"/>
      <ellipse cx="6.1" cy="12.6" rx="2.2" ry="1.2" transform="rotate(-32 6.1 12.6)" fill="#eab308" stroke="#2b1803" stroke-width="0.85"/>
      <ellipse cx="11.9" cy="12.6" rx="2.2" ry="1.2" transform="rotate(32 11.9 12.6)" fill="#eab308" stroke="#2b1803" stroke-width="0.85"/>`;
  }
  if (key === "stone") {
    return `<polygon points="2.5,12 5.5,4.5 13.5,4.5 15.8,10.5 12,14.8 3.5,14.8" fill="#94a3b8" stroke="#e2e8f0" stroke-width="1.2" stroke-linejoin="round"/>
      <polygon points="5.5,4.5 13.5,4.5 11.2,9.2 4.2,9.2" fill="#cbd5e1" opacity="0.7"/>
      <line x1="11.2" y1="9.2" x2="12" y2="14.8" stroke="#64748b" stroke-width="1.1"/>`;
  }
  if (key === "gold") {
    return `<circle cx="9" cy="9" r="7" fill="#eab308" stroke="#fef9c3" stroke-width="1.3"/>
      <circle cx="9" cy="9" r="4.6" fill="#facc15" stroke="#a16207" stroke-width="1"/>
      <path d="M9 6 L10.2 9 L9 12 L7.8 9 Z" fill="#fef9c3"/>`;
  }
  if (key === "amphora") {
    return `<path d="M7 2.5 H11 L10.3 5 C12.6 6.4 13.2 9.5 11.4 12.8 L10 15.5 H8 L6.6 12.8 C4.8 9.5 5.4 6.4 7.7 5 Z" fill="#ea580c" stroke="#fed7aa" stroke-width="1.1"/>
      <path d="M7 4.2 C4.6 4.2 4.6 7.5 6.4 7.8 M11 4.2 C13.4 4.2 13.4 7.5 11.6 7.8" fill="none" stroke="#fdba74" stroke-width="1.1"/>`;
  }
  if (key === "reward") {
    return `<path d="M9 15.5 C4.5 13.5 3.5 8.5 6.5 3.5 C7 7 7.8 9.5 9 11.5 C10.2 9.5 11 7 11.5 3.5 C14.5 8.5 13.5 13.5 9 15.5 Z" fill="#22c55e" stroke="#bbf7d0" stroke-width="1.1"/>
      <circle cx="9" cy="4.5" r="2" fill="#facc15"/>`;
  }
  if (key === "noble_green") {
    return `<circle cx="9" cy="5.5" r="3" fill="#4ade80" stroke="#dcfce7" stroke-width="1"/>
      <path d="M4.2 13.2 C4.6 10.2 6.4 9.2 9 9.2 C11.6 9.2 13.4 10.2 13.8 13.2 Z" fill="#16a34a" stroke="#bbf7d0" stroke-width="1"/>
      <rect x="5.5" y="13.2" width="7" height="2.4" rx="0.8" fill="#14532d" stroke="#86efac" stroke-width="0.9"/>`;
  }
  if (key === "noble_purple") {
    return `<circle cx="9" cy="5.5" r="3" fill="#c084fc" stroke="#f3e8ff" stroke-width="1"/>
      <path d="M4.2 13.2 C4.6 10.2 6.4 9.2 9 9.2 C11.6 9.2 13.4 10.2 13.8 13.2 Z" fill="#9333ea" stroke="#e9d5ff" stroke-width="1"/>
      <rect x="5.5" y="13.2" width="7" height="2.4" rx="0.8" fill="#4c1d95" stroke="#d8b4fe" stroke-width="0.9"/>`;
  }
  if (key === "wild") {
    // Majestätischer römischer Löwenkopf (geschichtete Mähne, stolze Brauen & Krone)
    return `<path d="M9 1.2 L11.2 2.9 L14 2.4 L14.6 5.2 L16.8 6.8 L15.6 9.6 L16.4 12.4 L13.8 14 L12.2 16.4 L9 15.6 L5.8 16.4 L4.2 14 L1.6 12.4 L2.4 9.6 L1.2 6.8 L3.4 5.2 L4 2.4 L6.8 2.9 Z" fill="#92400e" stroke="#230f02" stroke-width="0.95" stroke-linejoin="round"/>
      <path d="M9 3.2 L12.6 4.8 L13.8 8.8 L12.2 13.2 L9 14.4 L5.8 13.2 L4.2 8.8 L5.4 4.8 Z" fill="#d97706" stroke="#451a03" stroke-width="0.7"/>
      <path d="M5.6 6.2 Q9 4.4 12.4 6.2 L11.9 10.6 Q9 13.4 6.1 10.6 Z" fill="#fcd34d" stroke="#78350f" stroke-width="0.75"/>
      <path d="M6.2 7.5 L8.3 8.1 M11.8 7.5 L9.7 8.1" stroke="#451a03" stroke-width="0.95" stroke-linecap="round"/>
      <circle cx="7.2" cy="8.6" r="0.65" fill="#1c0a00"/>
      <circle cx="10.8" cy="8.6" r="0.65" fill="#1c0a00"/>
      <path d="M8 10.2 L10 10.2 L9 11.4 Z" fill="#451a03"/>
      <path d="M9 11.4 L9 12.4 M7.4 12.3 Q9 13.3 10.6 12.3" fill="none" stroke="#451a03" stroke-width="0.85" stroke-linecap="round"/>`;
  }
  if (key === "exotic") {
    // Antikes römisches Pferd (klassischer Münz-/Springer-Kopf in Elfenbein & Bronze)
    return `<path d="M5.2 15.6 C5.2 12.2 6.2 9.8 5.4 7.2 C4.8 5.2 6.4 3.2 8.8 2.4 L10.2 1.8 L10.8 3.4 C12.8 4.2 14.6 6.2 15.2 8.2 C15.4 9 14.6 9.6 13.4 9.5 L11.4 9 C11.8 11 12.8 13.2 13 15.6 Z" fill="#f5ead4" stroke="#1e293b" stroke-width="1.05" stroke-linejoin="round"/>
      <path d="M6.4 4.4 C4.6 6.2 4.2 9.2 5.4 12.2" fill="none" stroke="#b45309" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="10.8" cy="5.6" r="0.8" fill="#1e293b"/>
      <path d="M13.6 7.8 L14.4 8.2" stroke="#475569" stroke-width="0.8" stroke-linecap="round"/>`;
  }
  // Verwaltung / Tempel
  return `<polygon points="2.5,7 9,2.5 15.5,7" fill="#c084fc" stroke="#f3e8ff" stroke-width="1"/>
    <rect x="4" y="7" width="2" height="6.5" fill="#e9d5ff"/>
    <rect x="8" y="7" width="2" height="6.5" fill="#e9d5ff"/>
    <rect x="12" y="7" width="2" height="6.5" fill="#e9d5ff"/>
    <rect x="2.5" y="13.5" width="13" height="2" rx="0.5" fill="#c084fc"/>`;
}

/** @param {string | null | undefined} key */
export function renderIconHtml(key) {
  if (key === "reward") {
    return `<span class="ico-emoji" aria-hidden="true" title="Belohnung">🌿</span>`;
  }
  const meta = key ? RES_META[key] : null;
  const title = meta ? meta.label : "Verwaltung";
  return `<svg class="ico ico-${key || "admin"}" viewBox="0 0 18 18" aria-hidden="true" title="${title}">${renderSvgResInner(key)}</svg>`;
}

export const RES_META = {
  permit: { label: "Genehmigung", short: "Gen.", color: "#60a5fa", emoji: "📜", desc: "Ressource aus Abschnitt A (Bewegung) – bezahlt Schritte deiner Schiffe auf dem Mittelmeer (0/2/4/6/10/15)." },
  wood: { label: "Holz", short: "Holz", color: "#b45309", emoji: "Holz", desc: "Ressource aus Abschnitt B (Schiffbau) – bezahlt neue Corbita- und Ponto-Schiffe." },
  wheat: { label: "Weizen", short: "Weiz.", color: "#eab308", emoji: "🌾", desc: "Ressource aus Abschnitt C (Aufträge) – erfüllt Auftragskarten für Amphoren & Adlige." },
  stone: { label: "Stein", short: "Stein", color: "#94a3b8", emoji: "Stein", desc: "Ressource aus Abschnitt D (Bauen) – platziert Bauscheiben auf Handelshäfen & Gebäude auf Bauplätzen." },
  gold: { label: "Gold", short: "Gold", color: "#facc15", emoji: "Gold", desc: "Ressource aus Abschnitt E (Handel) – für Handelshäfen, Ehrenkarten (4 Gold) und Freien Tausch (3 bzw. 2 → 1)." },
  amphora: { label: "Amphore", short: "Amph.", color: "#f97316", emoji: "🏺", desc: "Wird durch Aufträge & Handel gesammelt. Zählt am Spielende × Belohnungsleiste. Leerer Vorrat löst Spielende aus." },
  reward: { label: "Belohnung", short: "Bel.", color: "#34d399", emoji: "🌿", desc: "Rückt deinen Marker auf der Belohnungsleiste (0–12) vor und erhöht den SP-Wert aller Gebäude, Schiffe & Amphoren." },
};

export const ICON_GLOSSARY = [
  { group: "Ressourcen & Werte", items: [
    { iconHtml: renderIconHtml("permit"), name: "Genehmigung", desc: RES_META.permit.desc },
    { iconHtml: renderIconHtml("wood"), name: "Holz", desc: RES_META.wood.desc },
    { iconHtml: renderIconHtml("wheat"), name: "Weizen", desc: RES_META.wheat.desc },
    { iconHtml: renderIconHtml("stone"), name: "Stein", desc: RES_META.stone.desc },
    { iconHtml: renderIconHtml("gold"), name: "Gold", desc: RES_META.gold.desc },
    { iconHtml: renderIconHtml("amphora"), name: "Amphore", desc: RES_META.amphora.desc },
    { iconHtml: renderIconHtml("reward"), name: "Belohnung", desc: RES_META.reward.desc },
    { icon: "★", name: "Siegpunkte (SP)", desc: "Aktuelle Hochrechnung bzw. Endpunktzahl deiner Handelsfamilie." },
  ]},
  { group: "Schiffe & Leisten", items: [
    { icon: "⛵C", name: "Corbita (1er-Schiff)", desc: "Produziert 1 Ressource im Hafenplan und kann auf dem Mittelmeer-Spielplan segeln." },
    { icon: "⛵5", name: "5er-Schiff (5 Corbitae)", desc: "Gold umrandete Galeere mit „5“-Siegel im Hafenplan – bündelt übersichtlich 5 Corbitae (= 5 Produktion & 5 Mancala-Schritte)." },
    { icon: "⛵P", name: "Ponto (Großes Schiff, blaues „P“)", desc: "Blau umrandetes Doppelsegel-Schiff (Plätze 3, 5 & 7 der Schiffbauleiste). Produziert 2 Ressourcen! Ersetzt 1 Corbita (diese geht nach Ostia), nur baubar ohne eigene Corbita im Küstenbereich." },
    { icon: "🏛️", name: "Gebäude-Symbol", desc: "Jede entfernte Bauscheibe auf deiner Bauleiste (+ Bonus-Häfen) zählt am Spielende × Belohnungsleiste." },
    { icon: "⛵", name: "Schiff-Symbol", desc: "Jedes gebaute Schiff auf deiner Schiffbauleiste (+ Bonus-Häfen) zählt am Spielende × Belohnungsleiste." },
  ]},
  { group: "Spielplan & Karten", items: [
    { icon: "⚓", name: "Handelshafen", desc: "Dort kannst du in Aktion D eine Bauscheibe setzen (sobald deine Corbita die Stadt erreicht/passiert hat)." },
    { icon: "🟠", name: "Transitfeld", desc: "Liefert sofort +2 Holz, Weizen, Stein oder Gold, wenn dein Schiff seine Bewegung dort beendet." },
    { icon: "🏆", name: "Zielfeld", desc: "Sarmatia, Armenia, Parthia & India – 1. Ankunft erhält den höheren, weitere den unteren Bonus." },
    { iconHtml: renderIconHtml("wild"), name: "Wildtier (Löwe)", desc: "Sofort +2 Gold & 1 Wildtier-Symbol für 12-SP-Sets." },
    { iconHtml: renderIconHtml("exotic"), name: "Exotisches Tier (Pferd)", desc: "Sofort +2 Gold & 1 Exot-Symbol für 12-SP-Sets." },
    { iconHtml: renderIconHtml("noble_green"), name: "Grüner Adliger (Büste)", desc: "Auf Auftragskarten – Teil eines 4er-Sets (Löwe + Pferd + Grüne Büste + Lila Büste = 12 SP)." },
    { iconHtml: renderIconHtml("noble_purple"), name: "Lila Adliger (Büste)", desc: "Auf Auftragskarten – Teil eines 4er-Sets (Löwe + Pferd + Grüne Büste + Lila Büste = 12 SP)." },
    { icon: "🏅", name: "Ehrenkarte", desc: "In Aktion E für 4 Gold kaufbar, sobald die Bedingung erfüllt ist (12 SP am Spielende)." },
  ]},
];

/** @param {string} key @param {number} [amount] */
export function renderResPill(key, amount) {
  const m = RES_META[key] || { label: key, short: key, color: "#cbd5e1" };
  const val = amount !== undefined ? `<strong>${amount}</strong>` : "";
  return `<span class="res-pill res-${key}" title="${m.label}">${renderIconHtml(key)}${val}</span>`;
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
