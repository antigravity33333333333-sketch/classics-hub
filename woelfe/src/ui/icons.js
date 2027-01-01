// @ts-check
/**
 * Vektor-SVG-Icons & Icon-Glossar für Die Wölfe (keine Windows-kaputten Emojis).
 */

export function svgTerrain(type, size = 20) {
  const s = size;
  switch (type) {
    case "forest":
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><path d="M12 2L6 11h3l-4 7h6v4h2v-4h6l-4-7h3z" fill="#3a8a32" stroke="#0f290c" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
    case "grass":
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><path d="M4 20c1-6 3-11 4-14 0 5 1 9 2 14M10 20c1-8 3-13 5-16-1 6 0 11 1 16M15 20c1-5 3-9 5-12-1 4-1 8 0 12" fill="none" stroke="#c8b832" stroke-width="2.2" stroke-linecap="round"/><path d="M3 20h18" stroke="#4d4409" stroke-width="1.6" stroke-linecap="round"/></svg>`;
    case "desert":
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><path d="M2 19l5-8 4 5 5-9 6 12z" fill="#d97b38" stroke="#4a2107" stroke-width="1.4" stroke-linejoin="round"/><circle cx="7" cy="6" r="2.3" fill="#f7c844" stroke="#5c3d05" stroke-width="1"/></svg>`;
    case "rocky":
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><path d="M2 20L9 6l4 7 3-4 6 11z" fill="#7d728a" stroke="#1f1a26" stroke-width="1.4" stroke-linejoin="round"/><path d="M9 6l2 5-3 2" fill="none" stroke="#d9d2e3" stroke-width="1.2"/></svg>`;
    case "tundra":
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><g stroke="#8be0ff" stroke-width="1.9" stroke-linecap="round"><line x1="12" y1="3" x2="12" y2="21"/><line x1="4.2" y1="7.5" x2="19.8" y2="16.5"/><line x1="19.8" y1="7.5" x2="4.2" y2="16.5"/></g><circle cx="12" cy="12" r="2.5" fill="#e6f9ff" stroke="#164e63" stroke-width="1.2"/></svg>`;
    case "water":
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><path d="M12 3C8 9 5 12.5 5 15.5a7 7 0 0014 0C19 12.5 16 9 12 3z" fill="#38bdf8" stroke="#0c4a6e" stroke-width="1.4"/></svg>`;
    case "chasm":
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><polygon points="12,2 21,7 21,17 12,22 3,17 3,7" fill="#181c24" stroke="#64748b" stroke-width="1.5"/><path d="M8 7l3 5-2 5M16 8l-2 4 2 5" stroke="#475569" stroke-width="1.4" fill="none"/></svg>`;
    default:
      return "";
  }
}

export function svgPiece(type, color = "#cbd5e1", size = 22) {
  const s = size;
  switch (type) {
    case "alpha":
      return `<svg width="${s}" height="${s}" viewBox="0 0 28 28" class="ico"><path d="M6 23l2-7 3-2 1-5-1-3 3 2 3-1 3-3 1 4 3 2-2 3-3 1-1 3 2 6h-3l-2-5-4 1-2 4z" fill="${color}" stroke="#0b0f14" stroke-width="1.6" stroke-linejoin="round"/><circle cx="19" cy="9" r="1.1" fill="#fff"/></svg>`;
    case "pack":
      return `<svg width="${s}" height="${s}" viewBox="0 0 28 28" class="ico"><path d="M5 22l2-6 4-2 5-1 3-4 2 2 2 1-1 3-3 1-1 6h-3l-1-4-4 1-2 3z" fill="${color}" stroke="#0b0f14" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    case "den":
      return `<svg width="${s}" height="${s}" viewBox="0 0 28 28" class="ico"><path d="M4 22v-7l10-9 10 9v7z" fill="${color}" stroke="#0b0f14" stroke-width="1.6" stroke-linejoin="round"/><path d="M11 22v-5a3 3 0 016 0v5z" fill="#0f172a"/></svg>`;
    case "lair":
      return `<svg width="${s}" height="${s}" viewBox="0 0 28 28" class="ico"><path d="M3 23L8 9l6-4 6 4 5 14z" fill="${color}" stroke="#0b0f14" stroke-width="1.6" stroke-linejoin="round"/><path d="M10 23v-6a4 4 0 018 0v6z" fill="#0b111c"/><polygon points="14,3 16,7 12,7" fill="#facc15" stroke="#0b0f14" stroke-width="0.9"/></svg>`;
    case "loneWolf":
      return `<svg width="${s}" height="${s}" viewBox="0 0 28 28" class="ico"><circle cx="14" cy="14" r="11" fill="#1e293b" stroke="#e2e8f0" stroke-width="1.7"/><path d="M9 19l1-7 2-3 2 2 2-2 2 3 1 7-5 2z" fill="#cbd5e1" stroke="#0f172a" stroke-width="1"/><circle cx="12" cy="13.5" r="1" fill="#0f172a"/><circle cx="16" cy="13.5" r="1" fill="#0f172a"/></svg>`;
    default:
      return "";
  }
}

export function svgPrey(type, size = 20) {
  const s = size;
  const bg = `<polygon points="12,1 22,6.5 22,17.5 12,23 2,17.5 2,6.5" fill="#9f2a3b" stroke="#fde2e6" stroke-width="1.4"/>`;
  let shape = "";
  switch (type) {
    case "moose":
      shape = `<path d="M7 17v-5l-2-3 2-1 2 2h6l2-2 2 1-2 3v5h-2v-3h-6v3z" fill="#fff"/>`;
      break;
    case "deer":
      shape = `<path d="M8 18l1-5 2-2 1-4 2 2 2-2v4l1 7h-2l-1-4h-3l-1 4z" fill="#fff"/>`;
      break;
    case "boar":
      shape = `<ellipse cx="12" cy="13" rx="6" ry="4" fill="#fff"/><path d="M17 14l2-1-1 3zM7 16v2M15 16v2" stroke="#fff" stroke-width="1.6"/>`;
      break;
    case "raccoon":
      shape = `<circle cx="12" cy="12" r="4.5" fill="#fff"/><rect x="8.5" y="10.5" width="7" height="2.2" rx="1" fill="#1e1b24"/><path d="M8 8l2 2M16 8l-2 2" stroke="#fff" stroke-width="1.5"/>`;
      break;
    case "rabbit":
      shape = `<ellipse cx="12" cy="15" rx="4.5" ry="3.5" fill="#fff"/><ellipse cx="10.2" cy="9" rx="1.4" ry="3.5" fill="#fff"/><ellipse cx="13.8" cy="9" rx="1.4" ry="3.5" fill="#fff"/>`;
      break;
    default:
      shape = `<circle cx="12" cy="12" r="4" fill="#fff"/>`;
  }
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico">${bg}${shape}</svg>`;
}

export function svgMoon(phase, size = 20) {
  const s = size;
  if (phase === "crescent") {
    return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="9.5" fill="#1e293b" stroke="#93c5fd" stroke-width="1.4"/><path d="M14.5 4.2a8 8 0 100 15.6 6.4 6.4 0 010-15.6z" fill="#7dd3fc"/></svg>`;
  }
  if (phase === "quarter") {
    return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="9.5" fill="#1e293b" stroke="#fde047" stroke-width="1.4"/><path d="M12 2.8a9.2 9.2 0 000 18.4z" fill="#facc15"/></svg>`;
  }
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="9.5" fill="#facc15" stroke="#fef08a" stroke-width="1.5"/><circle cx="9" cy="9" r="2" fill="#eab308" opacity="0.6"/><circle cx="15" cy="14" r="2.5" fill="#eab308" opacity="0.5"/></svg>`;
}

export function svgBonus(type, size = 20) {
  const s = size;
  if (type === "action") {
    return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="10" fill="#dc2626" stroke="#fecaca" stroke-width="1.5"/><path d="M13 4L6 13h5l-1 7 8-9h-5z" fill="#fef08a"/></svg>`;
  }
  if (type === "terrain") {
    return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="10" fill="#0f172a" stroke="#f8fafc" stroke-width="1.4"/><path d="M12 12L12 2A10 10 0 0121.5 9z" fill="#4f9a38"/><path d="M12 12L21.5 9A10 10 0 0118 20z" fill="#d4b232"/><path d="M12 12L18 20A10 10 0 016 20z" fill="#cc6e2e"/><path d="M12 12L6 20A10 10 0 012.5 9z" fill="#895cb0"/><path d="M12 12L2.5 9A10 10 0 0112 2z" fill="#3d9bc4"/><circle cx="12" cy="12" r="2.8" fill="#fff"/></svg>`;
  }
  if (type === "vp") {
    return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" class="ico"><polygon points="12,2 15,9 22,9.5 16.5,14.5 18.2,21.5 12,17.8 5.8,21.5 7.5,14.5 2,9.5 9,9" fill="#facc15" stroke="#713f12" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
  }
  return "";
}

export const ICON_GLOSSARY = [
  { group: "Geländearten", items: [
    { icon: () => svgTerrain("forest", 26), name: "Wald", desc: "Heimatgelände der Waldwölfe. Passierbar & bebaubar." },
    { icon: () => svgTerrain("grass", 26), name: "Grasland", desc: "Heimatgelände der Graswölfe. Passierbar & bebaubar." },
    { icon: () => svgTerrain("desert", 26), name: "Wüste", desc: "Heimatgelände der Wüstenwölfe. Passierbar & bebaubar." },
    { icon: () => svgTerrain("rocky", 26), name: "Felsland", desc: "Heimatgelände der Felsenwölfe. Passierbar & bebaubar." },
    { icon: () => svgTerrain("tundra", 26), name: "Tundra", desc: "Heimatgelände der Tundrawölfe. Passierbar & bebaubar." },
    { icon: () => svgTerrain("water", 26), name: "Wasserquelle", desc: "Unpassierbar. Trägt Regionen-Wertungsmarker. Angrenzende Baue können zu Lagern ausgebaut werden." },
    { icon: () => svgTerrain("chasm", 26), name: "Zentrale Schlucht", desc: "Unpassierbares Zentrum des Startplans (3–5 Spieler)." },
  ]},
  { group: "Figuren & Rangfolge (Bau < Rudelwolf < Alpha < Lager)", items: [
    { icon: () => svgPiece("alpha", "#e2e8f0", 26), name: "Alpha-Wolf (1 Kontrolle)", desc: "Bricht Gleichstände bei Regionen-Wertungen! Kann gegnerische Rudelwölfe verdrängen und löst Bau, Lager, Heulen & Dominieren aus." },
    { icon: () => svgPiece("pack", "#e2e8f0", 26), name: "Rudelwolf (1 Kontrolle)", desc: "Hilft bei Gebietskontrolle und Jagd. Kann auf fremde Baue ziehen, aber nicht gegen fremde Wölfe." },
    { icon: () => svgPiece("den", "#e2e8f0", 26), name: "Bau (1 Kontrolle)", desc: "Bleibt dauerhaft auf dem Feld. Schaltet Attribut-Upgrades, Boni und Siegpunkte frei." },
    { icon: () => svgPiece("lair", "#e2e8f0", 26), name: "Lager (3 Kontrolle)", desc: "Wird aus einem Bau neben Wasser ausgebaut (max. 1 pro Region). Bringt sofort 1 Bonus-Gelände & hohe Endpunkte." },
    { icon: () => svgPiece("loneWolf", "#e2e8f0", 26), name: "Einzelwolf", desc: "Durch Heulen (Kosten 2) rekrutierbar. Wandert auf den Mondlicht-Plan und wird durch deinen nächsten Rudel-/Alpha-Wolf ersetzt." },
  ]},
  { group: "Beute, Boni & Mondphasen", items: [
    { icon: () => svgPrey("moose", 26), name: "Beute (5 Tierarten)", desc: "Umstelle Beute mit Wölfen auf 3 verschiedenen Nachbarfeldern für automatische Jagd (max. 1 je Tierart; im 3–5P-Spiel +1 Bonus-Aktion)." },
    { icon: () => svgBonus("action", 26), name: "Bonus-Aktionsmarker", desc: "Ermöglicht eine zusätzliche Aktion in deinem Zug (Geländekosten müssen normal bezahlt werden)." },
    { icon: () => svgBonus("terrain", 26), name: "Bonus-Geländemarker", desc: "Joker für beliebiges Gelände! Ersetzt 1 Geländeplättchen bei den Kosten einer Aktion." },
    { icon: () => svgMoon("crescent", 26), name: "Sichelmond (4 / 2 SP)", desc: "1. Regionen-Wertung. 1. Platz: 4 SP, 2. Platz: 2 SP." },
    { icon: () => svgMoon("quarter", 26), name: "Halbmond (6 / 3 SP)", desc: "2. Regionen-Wertung. 1. Platz: 6 SP, 2. Platz: 3 SP." },
    { icon: () => svgMoon("full", 26), name: "Vollmond (8 / 4 SP)", desc: "3. Regionen-Wertung & sofortiges Spielende am Zugende! 1. Platz: 8 SP, 2. Platz: 4 SP." },
  ]},
];
