// @ts-check
/**
 * Kompakte, symbolische Darstellung aller 48 Eichental-Grundspiel-Karteneffekte.
 * Ersetzt lange Standardformulierungen ("Beim Ausspielen", "Wiederhole bei Frühling & Herbst",
 * "Nimm Ressource/Karte", etc.) durch sofort erfassbare Brettspiel-Symbole mit Hover-Tooltips.
 */

const TRIGGER_META = {
  play: { icon: "trigger_play", title: "Beim Ausspielen" },
  prod: { icon: "trigger_prod", title: "Beim Ausspielen sowie beim Vorbereiten auf Frühling & Herbst" },
  worker: { icon: "trigger_worker", title: "Wenn du 1 Arbeiter hier einsetzt" },
  end: { icon: "trigger_end", title: "Endwertung (Bonuspunkte)" },
  gov: { icon: "trigger_gov", title: "Dauerhafter Effekt in deiner Stadt" },
};

/**
 * Token-Typen pro Zeile:
 * - { tr: "play"|"prod"|"worker"|"end"|"gov" }  -> Trigger-Symbol
 * - { i: "<iconKey>", n?: string, t?: string }  -> Icon (optional mit Zahl/Präfix & Tooltip)
 * - { txt: string, cls?: string }               -> Kurzer Klartext
 */
const CARD_SYMBOL_LINES = {
  // === 24 WESEN ===
  critter_architekt: [
    [{ tr: "end" }, { n: "+1", i: "points" }, { txt: "/ übrige" }, { i: "harz", t: "Harz" }, { i: "kiesel", t: "Kiesel" }, { txt: "(max. 6)" }],
  ],
  critter_barde: [
    [{ tr: "play" }, { n: "≤5", i: "card_discard", t: "Handkarten abwerfen" }, { txt: "→" }, { n: "1", i: "points" }, { txt: "je" }],
  ],
  critter_bootskroete: [
    [{ tr: "prod" }, { n: "+2", i: "zweige", t: "Zweige" }, { txt: "je Gehöft" }],
  ],
  critter_brieftaube: [
    [{ tr: "play" }, { n: "2", i: "card", t: "Karten aufdecken" }, { txt: "→ 1 (≤3" }, { i: "points" }, { txt: ") gratis" }],
  ],
  critter_doktor: [
    [{ tr: "prod" }, { n: "≤3", i: "beeren", t: "Beeren zahlen" }, { txt: "→" }, { n: "1", i: "points" }, { txt: "je" }],
  ],
  critter_ehefrau: [
    [{ tr: "end" }, { n: "+3", i: "points" }, { txt: "mit Bauer" }],
    [{ txt: "Teilt Stadtplatz mit Bauer", cls: "sym-note" }],
  ],
  critter_ehemann: [
    [{ tr: "prod" }, { n: "+1", i: "any_resource", t: "Beliebige Ressource" }, { txt: "(Bäuerin + Gehöft)" }],
    [{ txt: "Teilt Stadtplatz mit Bäuerin", cls: "sym-note" }],
  ],
  critter_fegehoernchen: [
    [{ tr: "prod" }, { txt: "1 andere" }, { i: "Produktionskarte", t: "Produktionskarte" }, { txt: "aktivieren" }],
  ],
  critter_gastwirt: [
    [{ tr: "gov" }, { i: "card_discard", t: "Schankwirt abwerfen" }, { txt: "Wesen −3" }, { i: "any_resource", t: "Beliebige Ressourcen" }],
  ],
  critter_hausierer: [
    [{ tr: "prod" }, { n: "≤2", i: "any_resource", t: "Ressourcen zahlen" }, { txt: "→" }, { n: "1", i: "any_resource", t: "Beliebige Ressource" }, { txt: "je" }],
  ],
  critter_hirtin: [
    [{ tr: "play" }, { n: "+3", i: "beeren", t: "Beeren" }, { txt: "+" }, { i: "points" }, { txt: "/Waldkapelle" }],
    [{ txt: "Gezahlte Kosten → Gegner", cls: "sym-note" }],
  ],
  critter_historiker: [
    [{ tr: "gov" }, { txt: "Nach Karte:" }, { n: "+1", i: "card", t: "Karte ziehen" }],
  ],
  critter_holzschnitzer: [
    [{ tr: "prod" }, { n: "≤3", i: "zweige", t: "Zweige zahlen" }, { txt: "→" }, { n: "1", i: "points" }, { txt: "je" }],
  ],
  critter_koenig: [
    [{ tr: "end" }, { n: "+1", i: "points" }, { txt: "/Spektakel ·" }, { n: "+2", i: "points" }, { txt: "/Bonuskarte" }],
  ],
  critter_koenigin: [
    [{ tr: "worker" }, { txt: "1 Karte (≤3" }, { i: "points" }, { txt: ") gratis spielen" }],
  ],
  critter_ladeninhaber: [
    [{ tr: "gov" }, { txt: "Nach Wesen:" }, { n: "+1", i: "beeren", t: "Beere" }],
  ],
  critter_lehrer: [
    [{ tr: "prod" }, { n: "+2", i: "card", t: "Karten ziehen" }, { txt: "(1 behalten, 1 → Gegner)" }],
  ],
  critter_minenmaulwurf: [
    [{ tr: "prod" }, { txt: "1 fremde" }, { i: "Produktionskarte", t: "Produktionskarte" }, { txt: "kopieren" }],
  ],
  critter_moench: [
    [{ tr: "prod" }, { n: "≤2", i: "beeren", t: "Beeren an Gegner" }, { txt: "→ Gegner:" }, { n: "+2", i: "points" }, { txt: "je" }],
    [{ txt: "Öffnet 2. Abtei-Ort", cls: "sym-note" }],
  ],
  critter_narr: [
    [{ tr: "play" }, { txt: "Auf freien Platz in fremder Stadt" }],
  ],
  critter_richterin: [
    [{ tr: "gov" }, { txt: "Beim Spielen: 1" }, { i: "any_resource", t: "Ressource ersetzen" }, { txt: "tauschen" }],
  ],
  critter_totengraeberin: [
    [{ tr: "play" }, { n: "3", i: "card_discard", t: "Wiesenkarten abwerfen" }, { txt: "Wiese →" }, { n: "+1", i: "card", t: "Von Wiese nehmen" }],
    [{ txt: "Öffnet 2. Gedenkgarten-Ort", cls: "sym-note" }],
  ],
  critter_waldlaeufer: [
    [{ tr: "play" }, { n: "1", i: "worker", t: "Arbeiter umsetzen" }, { txt: "umsetzen" }],
    [{ txt: "Öffnet 2. Kerker-Platz", cls: "sym-note" }],
  ],
  critter_wanderin: [
    [{ tr: "play" }, { n: "+3", i: "card", t: "Karten ziehen" }],
    [{ txt: "Belegt 0 Stadtplätze", cls: "sym-note" }],
  ],

  // === 24 BAUWERKE ===
  construction_ausguck: [
    [{ tr: "worker" }, { txt: "Standard- / Zusatzort kopieren" }],
  ],
  construction_boot_aus_zweigen: [
    [{ tr: "prod" }, { n: "+2", i: "zweige", t: "Zweige" }],
  ],
  construction_farm: [
    [{ tr: "prod" }, { n: "+1", i: "beeren", t: "Beere" }],
  ],
  construction_festplatz: [
    [{ tr: "prod" }, { n: "+2", i: "card", t: "Karten ziehen" }],
  ],
  construction_friedhof: [
    [{ tr: "worker" }, { i: "perm_lock", t: "Arbeiter bleibt bis Spielende" }, { n: "4", i: "card", t: "Aufdecken" }, { txt: "→ 1 gratis" }],
  ],
  construction_gasthaus: [
    [{ tr: "worker" }, { i: "open_sign", t: "Offen: +1 Punkt bei Besuch" }, { txt: "Wiese −3" }, { i: "any_resource", t: "Rabatt" }],
  ],
  construction_gemischtwarenladen: [
    [{ tr: "prod" }, { n: "+1", i: "beeren", t: "Beere" }, { txt: "(+" }, { n: "1", i: "beeren" }, { txt: "mit Gehöft)" }],
  ],
  construction_gericht: [
    [{ tr: "gov" }, { txt: "Nach Bauwerk: +1" }, { i: "zweige" }, { i: "harz" }, { i: "kiesel" }],
  ],
  construction_harzraffinerie: [
    [{ tr: "prod" }, { n: "+1", i: "harz", t: "Harz" }],
  ],
  construction_immerbaum: [
    [{ tr: "end" }, { n: "+1", i: "points" }, { txt: "je" }, { i: "Wohlstandskarte", t: "Wohlstandskarte" }],
    [{ txt: "Schaltet 1 beliebiges Wesen frei", cls: "sym-note" }],
  ],
  construction_kapelle: [
    [{ tr: "worker" }, { n: "+1", i: "points" }, { txt: "drauf →" }, { n: "+2", i: "card" }, { txt: "je" }, { i: "points" }],
  ],
  construction_kloster: [
    [{ tr: "worker" }, { i: "perm_lock", t: "Arbeiter bleibt bis Spielende" }, { n: "2", i: "any_resource" }, { txt: "→ Gegner:" }, { n: "+4", i: "points" }],
  ],
  construction_kran: [
    [{ tr: "gov" }, { i: "card_discard", t: "Holzkran abwerfen" }, { txt: "Bauwerk −3" }, { i: "any_resource", t: "Beliebige Ressourcen" }],
  ],
  construction_lager: [
    [{ tr: "prod" }, { n: "3", i: "zweige" }, { txt: "/" }, { n: "2", i: "harz" }, { txt: "/" }, { n: "1", i: "kiesel" }, { txt: "/" }, { n: "2", i: "beeren" }, { txt: "drauf" }],
    [{ tr: "worker" }, { txt: "Alle gelagerten nehmen", cls: "sym-note" }],
  ],
  construction_mine: [
    [{ tr: "prod" }, { n: "+1", i: "kiesel", t: "Kiesel" }],
  ],
  construction_palast: [
    [{ tr: "end" }, { n: "+1", i: "points" }, { txt: "/ Einzig. Bauwerk" }],
  ],
  construction_post: [
    [{ tr: "worker" }, { i: "open_sign", t: "Offen: +1 Punkt bei Besuch" }, { n: "2", i: "card" }, { txt: "→ Gegner, Hand auffüllen" }],
  ],
  construction_ruine: [
    [{ tr: "play" }, { txt: "Bauwerk" }, { i: "card_discard", t: "Abwerfen" }, { txt: "→ Kosten +" }, { n: "2", i: "card" }],
  ],
  construction_schloss: [
    [{ tr: "end" }, { n: "+1", i: "points" }, { txt: "/ Gewöhnl. Bauwerk" }],
  ],
  construction_schule: [
    [{ tr: "end" }, { n: "+1", i: "points" }, { txt: "/ Gewöhnl. Wesen" }],
  ],
  construction_theater: [
    [{ tr: "end" }, { n: "+1", i: "points" }, { txt: "/ Einzig. Wesen" }],
  ],
  construction_uhrenturm: [
    [{ tr: "play" }, { n: "+3", i: "points" }, { txt: "drauf" }],
    [{ tr: "gov" }, { txt: "Vor Saison: 1" }, { i: "points" }, { txt: "→ Ort erneut" }],
  ],
  construction_universitaet: [
    [{ tr: "worker" }, { txt: "Stadt-Karte" }, { i: "card_discard" }, { txt: "→ Kosten +" }, { n: "1", i: "any_resource" }, { n: "+1", i: "points" }],
  ],
  construction_verlies: [
    [{ tr: "gov" }, { txt: "Wesen drunter: Karte −3" }, { i: "any_resource", t: "Beliebige Ressourcen" }],
  ],
};

/**
 * Kompakte Symbol-Darstellung für alle 16 Bonuskarten des Grundspiels.
 */
const SPECIAL_EVENT_SYMBOL_LINES = {
  special_event_abschlusspruefung: [
    [{ txt: "≤3 Hand-Wesen ↓ →" }, { n: "2", i: "points" }, { txt: "je" }],
  ],
  special_event_der_fund_antiker_schriftrollen: [
    [{ n: "+5", i: "card" }, { txt: "→ ↓:" }, { n: "1", i: "points" }, { txt: "je" }],
  ],
  special_event_die_eichental_spiele: [
    [{ txt: "2×" }, { i: "Produktionskarte" }, { i: "Zielkarte" }, { i: "Wohlstandskarte" }, { i: "Bewegungskarte" }, { i: "Verwaltungskarte" }],
  ],
  special_event_die_festnahme_der_eicheldiebe: [
    [{ txt: "≤2 Stadt-Wesen ↓ →" }, { n: "3", i: "points" }, { txt: "je" }],
  ],
  special_event_die_warzen_heilung: [
    [{ n: "−2", i: "beeren" }, { n: "2", i: "card_discard" }, { txt: "Stadt" }],
  ],
  special_event_ein_abend_mit_feuerwerk: [
    [{ n: "≤3", i: "zweige" }, { txt: "drauf →" }, { n: "2", i: "points" }, { txt: "je" }],
  ],
  special_event_eine_erfolgreiche_stadt: [
    [{ n: "1", i: "worker" }, { txt: "zurückholen" }],
  ],
  special_event_eine_exzellente_marketing_strategie: [
    [{ n: "≤3", i: "any_resource" }, { txt: "→ Gegner:" }, { n: "+2", i: "points" }, { txt: "je" }],
  ],
  special_event_fliegender_arzt_service: [
    [{ n: "3", i: "points" }, { txt: "/ Bauernpaar (alle)" }],
  ],
  special_event_gedenktag: [
    [{ n: "3", i: "points" }, { txt: "/" }, { i: "worker" }, { txt: "Gedenkgarten" }],
  ],
  special_event_makellose_kapellendecke: [
    [{ txt: "Je Waldkapelle-" }, { i: "points" }, { txt: ":" }, { n: "+1", i: "card" }, { n: "+1", i: "any_resource" }, { n: "+2", i: "points" }],
  ],
  special_event_neues_management: [
    [{ n: "≤3", i: "any_resource" }, { txt: ":" }, { i: "zweige" }, { i: "beeren" }, { txt: "=1" }, { i: "points" }, { i: "harz" }, { i: "kiesel" }, { txt: "=2" }, { i: "points" }],
  ],
  special_event_ortsansaessiger_kuenstler: [
    [{ n: "≤3", i: "beeren" }, { txt: "drauf →" }, { n: "2", i: "points" }, { txt: "je" }],
  ],
  special_event_pfad_der_pilger: [
    [{ n: "3", i: "points" }, { txt: "/" }, { i: "worker" }, { txt: "Abtei" }],
  ],
  special_event_sich_der_schurken_annehmen: [
    [{ n: "3", i: "points" }, { txt: "/ Wesen im Kerker" }],
  ],
  special_event_steuererleichterungen: [
    [{ txt: "Alle" }, { i: "Produktionskarte" }, { txt: "aktivieren" }],
  ],
};

function renderSymbolLines(lines, createIcon, extraClass = "") {
  const wrap = document.createElement("div");
  wrap.className = `sym-effect${extraClass ? ` ${extraClass}` : ""}`;

  for (const tokens of lines) {
    const line = document.createElement("div");
    line.className = "sym-line";
    for (const tok of tokens) {
      if (tok.tr) {
        const meta = TRIGGER_META[tok.tr];
        if (!meta) continue;
        const badge = document.createElement("span");
        badge.className = `sym-trigger sym-trigger-${tok.tr}`;
        badge.title = meta.title;
        badge.appendChild(createIcon(meta.icon));
        line.appendChild(badge);
      } else if (tok.i) {
        const chip = document.createElement("span");
        chip.className = "sym-token";
        if (tok.t) chip.title = tok.t;
        if (tok.n) {
          const num = document.createElement("span");
          num.className = "sym-num";
          num.textContent = tok.n;
          chip.appendChild(num);
        }
        chip.appendChild(createIcon(tok.i));
        line.appendChild(chip);
      } else if (tok.txt) {
        const span = document.createElement("span");
        span.className = tok.cls ?? "sym-txt";
        span.textContent = tok.txt;
        line.appendChild(span);
      }
    }
    wrap.appendChild(line);
  }

  return wrap;
}

/**
 * Erzeugt die kompakte Symbol-Darstellung für den Kartentext einer Karte.
 * @param {string} cardId
 * @param {(key: string) => HTMLElement} createIcon
 * @returns {HTMLDivElement | null}
 */
export function buildCardSymbolEffect(cardId, createIcon) {
  const lines = CARD_SYMBOL_LINES[cardId];
  return lines ? renderSymbolLines(lines, createIcon) : null;
}

/**
 * Erzeugt die kompakte Symbol-Darstellung für ein Zielkarte.
 * @param {string} eventId
 * @param {(key: string) => HTMLElement} createIcon
 * @returns {HTMLDivElement | null}
 */
export function buildSpecialEventSymbolEffect(eventId, createIcon) {
  const lines = SPECIAL_EVENT_SYMBOL_LINES[eventId];
  return lines ? renderSymbolLines(lines, createIcon, "sym-effect-event") : null;
}
