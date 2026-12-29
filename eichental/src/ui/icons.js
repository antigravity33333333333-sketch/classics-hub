// @ts-check
/**
 * Eigene, lizenzfreie Vektor-Icons (SVG) für Eichental:
 * Ressourcen, Siegpunkt-Münze, Arbeiter-Pfote, Besetzt-Siegel, Jahreszeiten & die 5 Kartentyp-Embleme.
 */

/** @type {Record<string, string>} */
export const SVG_ICONS = Object.freeze({
  zweige: `<svg viewBox="0 0 24 24" class="ico ico-res" aria-hidden="true"><path d="M4 19L19 5M12 11l3-6M10 13l-4-2M15 9l4 1" stroke="#b57b42" stroke-width="2.6" stroke-linecap="round" fill="none"/><path d="M16 5c2-1 4 0 4 2-2 1-4 0-4-2z" fill="#4ade80"/></svg>`,
  harz: `<svg viewBox="0 0 24 24" class="ico ico-res" aria-hidden="true"><path d="M12 3C9 8 6 11.5 6 15a6 6 0 0 0 12 0c0-3.5-3-7-6-12z" fill="url(#gHarz)" stroke="#fcd34d" stroke-width="1.2"/><defs><linearGradient id="gHarz" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#fbbf24"/><stop offset="100%" stop-color="#b45309"/></linearGradient></defs><ellipse cx="10" cy="13.5" rx="1.6" ry="2.4" fill="rgba(255,255,255,0.45)"/></svg>`,
  kiesel: `<svg viewBox="0 0 24 24" class="ico ico-res" aria-hidden="true"><ellipse cx="12" cy="13" rx="8.5" ry="6.2" fill="#94a3b8" stroke="#cbd5e1" stroke-width="1.3"/><ellipse cx="10" cy="11" rx="3.4" ry="1.8" fill="rgba(255,255,255,0.4)"/></svg>`,
  beeren: `<svg viewBox="0 0 24 24" class="ico ico-res" aria-hidden="true"><circle cx="9.5" cy="14" r="4.8" fill="#a855f7" stroke="#e9d5ff" stroke-width="1"/><circle cx="15" cy="13.5" r="4.5" fill="#9333ea" stroke="#e9d5ff" stroke-width="1"/><circle cx="12.2" cy="9.5" r="4.2" fill="#c084fc" stroke="#f3e8ff" stroke-width="1"/><path d="M12 5.2c1-2 3-2.5 4.2-1.8" stroke="#4ade80" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>`,
  points: `<svg viewBox="0 0 24 24" class="ico ico-pts" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#eab308" stroke="#fef08a" stroke-width="1.6"/><path d="M12 6.5l1.6 3.5 3.8.5-2.8 2.6.7 3.8-3.3-1.8-3.3 1.8.7-3.8-2.8-2.6 3.8-.5z" fill="#422006"/></svg>`,
  worker: `<svg viewBox="0 0 24 24" class="ico ico-worker" aria-hidden="true"><circle cx="7.5" cy="8.5" r="2.2" fill="#fde047"/><circle cx="12" cy="6.8" r="2.3" fill="#fde047"/><circle cx="16.5" cy="8.5" r="2.2" fill="#fde047"/><path d="M12 11.2c-3.5 0-6 2.7-5.3 5.7.4 1.8 2.2 2.4 3.8 1.9 1-.3 2-.3 3 0 1.6.5 3.4-.1 3.8-1.9.7-3-1.8-5.7-5.3-5.7z" fill="#eab308"/></svg>`,
  card: `<svg viewBox="0 0 24 24" class="ico ico-card" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2.5" fill="#e7dac0" stroke="#92400e" stroke-width="1.6"/><rect x="7.5" y="6" width="9" height="6" rx="1" fill="#15803d"/><path d="M8 15h8M8 17.8h5" stroke="#5c4b37" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  any_resource: `<svg viewBox="0 0 24 24" class="ico ico-res" aria-hidden="true"><path d="M4 12h16l-2 7.5a2 2 0 0 1-1.9 1.5H7.9A2 2 0 0 1 6 19.5L4 12z" fill="#a16207" stroke="#fde68a" stroke-width="1.3"/><circle cx="9" cy="10" r="2.6" fill="#a855f7"/><circle cx="14.8" cy="10" r="2.5" fill="#fbbf24"/><circle cx="12" cy="7.8" r="2.3" fill="#94a3b8"/></svg>`,
  occupied: `<svg viewBox="0 0 24 24" class="ico ico-seal" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="#92400e" stroke="#fcd34d" stroke-width="1.8"/><path d="M8.5 12.2l2.3 2.4 4.8-5" stroke="#fef3c7" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  Produktionskarte: `<svg viewBox="0 0 24 24" class="ico ico-type" aria-hidden="true"><path d="M5 19C6 10 12 5 20 4c-1 8-6 14-15 15z" fill="#bbf7d0"/><path d="M5 19l9-9" stroke="#14532d" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  Zielkarte: `<svg viewBox="0 0 24 24" class="ico ico-type" aria-hidden="true"><circle cx="8" cy="8.5" r="2" fill="#fecaca"/><circle cx="12" cy="6.8" r="2.1" fill="#fecaca"/><circle cx="16" cy="8.5" r="2" fill="#fecaca"/><path d="M12 11.3c-3.2 0-5.4 2.4-4.8 5 .4 1.6 2 2.1 3.4 1.7.9-.3 1.9-.3 2.8 0 1.4.4 3-.1 3.4-1.7.6-2.6-1.6-5-4.8-5z" fill="#fee2e2"/></svg>`,
  Wohlstandskarte: `<svg viewBox="0 0 24 24" class="ico ico-type" aria-hidden="true"><path d="M4 17l2-9 4.5 4L12 6l1.5 6L18 8l2 9H4z" fill="#f3e8ff" stroke="#581c87" stroke-width="1"/></svg>`,
  Bewegungskarte: `<svg viewBox="0 0 24 24" class="ico ico-type" aria-hidden="true"><rect x="5" y="9" width="14" height="10" rx="2.5" fill="#fef3c7" stroke="#78350f" stroke-width="1.2"/><path d="M9 9V7a3 3 0 0 1 6 0v2" stroke="#fef3c7" stroke-width="2" fill="none"/></svg>`,
  Verwaltungskarte: `<svg viewBox="0 0 24 24" class="ico ico-type" aria-hidden="true"><path d="M7 5h10a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" fill="#dbeafe"/><path d="M8.5 9.5h7M8.5 13h7M8.5 16.5h4.5" stroke="#1e3a8a" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  winter: `<svg viewBox="0 0 24 24" class="ico ico-season" aria-hidden="true"><path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" stroke="#bae6fd" stroke-width="2" stroke-linecap="round"/></svg>`,
  spring: `<svg viewBox="0 0 24 24" class="ico ico-season" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="#fde047"/><circle cx="12" cy="6.5" r="2.8" fill="#f9a8d4"/><circle cx="17.2" cy="10.2" r="2.8" fill="#f9a8d4"/><circle cx="15.2" cy="16.4" r="2.8" fill="#f9a8d4"/><circle cx="8.8" cy="16.4" r="2.8" fill="#f9a8d4"/><circle cx="6.8" cy="10.2" r="2.8" fill="#f9a8d4"/></svg>`,
  summer: `<svg viewBox="0 0 24 24" class="ico ico-season" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="#facc15"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1" stroke="#fde047" stroke-width="2" stroke-linecap="round"/></svg>`,
  autumn: `<svg viewBox="0 0 24 24" class="ico ico-season" aria-hidden="true"><path d="M12 3l2.2 5.2L19 7l-2.2 4.8L20 15l-5.5.4L12 20l-2.5-4.6L4 15l3.2-3.2L5 7l4.8 1.2z" fill="#fb923c" stroke="#fed7aa" stroke-width="1"/></svg>`,
  // Karteneffekt-Trigger & Aktions-Symbole
  trigger_play: `<svg viewBox="0 0 24 24" class="ico ico-trig" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#92400e" stroke="#fde68a" stroke-width="1.5"/><path d="M9.5 7.5l7 4.5-7 4.5z" fill="#fef3c7"/></svg>`,
  trigger_prod: `<svg viewBox="0 0 24 24" class="ico ico-trig" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#166534" stroke="#86efac" stroke-width="1.5"/><path d="M7.5 16.5C8.5 10.5 12.5 7 17.5 6.5c-.6 5.2-4 9.2-10 10z" fill="#bbf7d0"/><path d="M16.5 15.5a5.5 5.5 0 0 1-7.2 1.2" stroke="#fde047" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>`,
  trigger_worker: `<svg viewBox="0 0 24 24" class="ico ico-trig" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#991b1b" stroke="#fecaca" stroke-width="1.5"/><circle cx="9" cy="9.5" r="1.5" fill="#fee2e2"/><circle cx="12" cy="8.2" r="1.6" fill="#fee2e2"/><circle cx="15" cy="9.5" r="1.5" fill="#fee2e2"/><path d="M12 11.5c-2.4 0-4 1.8-3.6 3.7.3 1.2 1.5 1.6 2.6 1.3.7-.2 1.3-.2 2 0 1.1.3 2.3-.1 2.6-1.3.4-1.9-1.2-3.7-3.6-3.7z" fill="#fee2e2"/></svg>`,
  trigger_end: `<svg viewBox="0 0 24 24" class="ico ico-trig" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#6b21a8" stroke="#e9d5ff" stroke-width="1.5"/><path d="M6.5 15.5l1.5-6.5 4 3 4-3 1.5 6.5z" fill="#f3e8ff"/></svg>`,
  trigger_gov: `<svg viewBox="0 0 24 24" class="ico ico-trig" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#1e40af" stroke="#bfdbfe" stroke-width="1.5"/><rect x="8" y="6.5" width="8" height="11" rx="1.5" fill="#dbeafe"/><path d="M9.8 10h4.4M9.8 13h4.4M9.8 15.5h2.8" stroke="#1e3a8a" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  card_discard: `<svg viewBox="0 0 24 24" class="ico ico-card" aria-hidden="true"><rect x="4" y="3" width="13" height="17" rx="2" fill="#e7dac0" stroke="#991b1b" stroke-width="1.6"/><path d="M15 11v8m0 0l-3-3m3 3l3-3" stroke="#dc2626" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  open_sign: `<svg viewBox="0 0 24 24" class="ico ico-trig" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="#15803d" stroke="#bbf7d0" stroke-width="1.6" stroke-dasharray="3 2"/><circle cx="12" cy="12" r="3" fill="#fef08a"/></svg>`,
  perm_lock: `<svg viewBox="0 0 24 24" class="ico ico-trig" aria-hidden="true"><rect x="6" y="11" width="12" height="9" rx="2" fill="#78350f" stroke="#fde68a" stroke-width="1.4"/><path d="M9 11V8.5a3 3 0 0 1 6 0V11" stroke="#fde68a" stroke-width="1.8" fill="none"/></svg>`,
});

/**
 * Alle 48 Grundspiel-Karten (24 Wesen + 24 Bauwerke) mit eigenem gemalten Artwork
 * unter `assets/art/cards/<id>.jpg`.
 */
export const CARD_ART_IDS = new Set([
  // 24 Wesen
  "critter_architekt",
  "critter_barde",
  "critter_bootskroete",
  "critter_brieftaube",
  "critter_doktor",
  "critter_ehefrau",
  "critter_ehemann",
  "critter_fegehoernchen",
  "critter_gastwirt",
  "critter_hausierer",
  "critter_hirtin",
  "critter_historiker",
  "critter_holzschnitzer",
  "critter_koenig",
  "critter_koenigin",
  "critter_ladeninhaber",
  "critter_lehrer",
  "critter_minenmaulwurf",
  "critter_moench",
  "critter_narr",
  "critter_richterin",
  "critter_totengraeberin",
  "critter_waldlaeufer",
  "critter_wanderin",
  // 24 Bauwerke
  "construction_ausguck",
  "construction_boot_aus_zweigen",
  "construction_farm",
  "construction_festplatz",
  "construction_friedhof",
  "construction_gasthaus",
  "construction_gemischtwarenladen",
  "construction_gericht",
  "construction_harzraffinerie",
  "construction_immerbaum",
  "construction_kapelle",
  "construction_kloster",
  "construction_kran",
  "construction_lager",
  "construction_mine",
  "construction_palast",
  "construction_post",
  "construction_ruine",
  "construction_schloss",
  "construction_schule",
  "construction_theater",
  "construction_uhrenturm",
  "construction_universitaet",
  "construction_verlies",
]);

/**
 * Liefert das zugehörige Karten-Artwork für eine Karte (individuelles Gemälde oder Typ-Fallback).
 * @param {string} cardType
 * @param {string} [cardId]
 * @returns {string}
 */
export function getCardArtPath(cardType, cardId) {
  if (cardId && CARD_ART_IDS.has(cardId)) {
    return `./assets/art/cards/${cardId}.jpg`;
  }
  const map = {
    Produktionskarte: "./assets/art/type-production.svg",
    Zielkarte: "./assets/art/type-destination.svg",
    Wohlstandskarte: "./assets/art/type-prosperity.svg",
    Bewegungskarte: "./assets/art/type-traveler.svg",
    Verwaltungskarte: "./assets/art/type-governance.svg",
  };
  return map[cardType] ?? "./assets/art/forest-glade.svg";
}

/**
 * Erzeugt ein sicheres Inline-SVG-Span-Element aus der festen SVG_ICONS-Tabelle.
 * @param {string} key
 * @returns {HTMLSpanElement}
 */
export function createIcon(key) {
  const span = document.createElement("span");
  span.className = "ico-wrap";
  span.innerHTML = SVG_ICONS[key] ?? "";
  return span;
}
