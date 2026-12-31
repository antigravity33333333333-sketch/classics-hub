// @ts-check
/**
 * Einheitliche SVG-Icons & Ressourcen-Badges für Hafenspiel.
 */

export const RES_META = {
  permit: { label: "Genehmigung", short: "Gen.", color: "#60a5fa", emoji: "📜", desc: "Ressource aus Abschnitt A (Bewegung) – bezahlt Schritte deiner Schiffe auf dem Mittelmeer (0/2/4/6/10/15)." },
  wood: { label: "Holz", short: "Holz", color: "#b45309", emoji: "🪵", desc: "Ressource aus Abschnitt B (Schiffbau) – bezahlt neue Corbita- und Ponto-Schiffe." },
  wheat: { label: "Weizen", short: "Weiz.", color: "#eab308", emoji: "🌾", desc: "Ressource aus Abschnitt C (Aufträge) – erfüllt Auftragskarten für Amphoren & Adlige." },
  stone: { label: "Stein", short: "Stein", color: "#94a3b8", emoji: "🪨", desc: "Ressource aus Abschnitt D (Bauen) – platziert Bauscheiben auf Handelshäfen & Gebäude auf Bauplätzen." },
  gold: { label: "Gold", short: "Gold", color: "#facc15", emoji: "🪙", desc: "Ressource aus Abschnitt E (Handel) – für Handelshäfen, Ehrenkarten (4 Gold) und Freien Tausch (3 bzw. 2 → 1)." },
  amphora: { label: "Amphore", short: "Amph.", color: "#f97316", emoji: "🏺", desc: "Wird durch Aufträge & Handel gesammelt. Zählt am Spielende × Belohnungsleiste. Leerer Vorrat löst Spielende aus." },
  reward: { label: "Belohnung", short: "Bel.", color: "#34d399", emoji: "🌿", desc: "Rückt deinen Marker auf der Belohnungsleiste (0–12) vor und erhöht den SP-Wert aller Gebäude, Schiffe & Amphoren." },
};

export const ICON_GLOSSARY = [
  { group: "Ressourcen & Werte", items: [
    { icon: "📜", name: "Genehmigung", desc: RES_META.permit.desc },
    { icon: "🪵", name: "Holz", desc: RES_META.wood.desc },
    { icon: "🌾", name: "Weizen", desc: RES_META.wheat.desc },
    { icon: "🪨", name: "Stein", desc: RES_META.stone.desc },
    { icon: "🪙", name: "Gold", desc: RES_META.gold.desc },
    { icon: "🏺", name: "Amphore", desc: RES_META.amphora.desc },
    { icon: "🌿", name: "Belohnung", desc: RES_META.reward.desc },
    { icon: "★", name: "Siegpunkte (SP)", desc: "Aktuelle Hochrechnung bzw. Endpunktzahl deiner Handelsfamilie." },
  ]},
  { group: "Schiffe & Leisten", items: [
    { icon: "⛵C", name: "Corbita (Kleines Schiff)", desc: "Produziert 1 Ressource im Hafenplan und kann auf dem Mittelmeer-Spielplan segeln." },
    { icon: "⛵P", name: "Ponto (Großes Schiff)", desc: "Produziert 2 Ressourcen im Hafenplan! Ersetzt 1 Corbita (diese geht nach Ostia), nur baubar ohne eigene Corbita im Küstenbereich." },
    { icon: "🏛️", name: "Gebäude-Symbol", desc: "Jede entfernte Bauscheibe auf deiner Bauleiste (+ Bonus-Häfen) zählt am Spielende × Belohnungsleiste." },
    { icon: "⛵", name: "Schiff-Symbol", desc: "Jedes gebaute Schiff auf deiner Schiffbauleiste (+ Bonus-Häfen) zählt am Spielende × Belohnungsleiste." },
  ]},
  { group: "Spielplan & Karten", items: [
    { icon: "⚓", name: "Handelshafen", desc: "Dort kannst du in Aktion D eine Bauscheibe setzen (sobald deine Corbita die Stadt erreicht/passiert hat)." },
    { icon: "🟠", name: "Transitfeld", desc: "Liefert sofort +2 Holz, Weizen, Stein oder Gold, wenn dein Schiff seine Bewegung dort beendet." },
    { icon: "🏆", name: "Zielfeld", desc: "Sarmatia, Armenia, Parthia & India – 1. Ankunft erhält den höheren, weitere den unteren Bonus." },
    { icon: "🦁", name: "Wildtier (Entdeckung)", desc: "Sofort +2 Gold & 1 Wildtier-Symbol für 12-SP-Sets." },
    { icon: "🦜", name: "Exotisches Tier (Entdeckung)", desc: "Sofort +2 Gold & 1 Exot-Symbol für 12-SP-Sets." },
    { icon: "🟢", name: "Grüner Adliger (Patrizier)", desc: "Auf Auftragskarten – Teil eines 4er-Sets (🦁 + 🦜 + 🟢 + 🟣 = 12 SP)." },
    { icon: "🟣", name: "Lila Adliger (Senator)", desc: "Auf Auftragskarten – Teil eines 4er-Sets (🦁 + 🦜 + 🟢 + 🟣 = 12 SP)." },
    { icon: "🏅", name: "Ehrenkarte", desc: "In Aktion E für 4 Gold kaufbar, sobald die Bedingung erfüllt ist (12 SP am Spielende)." },
  ]},
];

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
