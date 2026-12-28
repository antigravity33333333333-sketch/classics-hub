# Klassiker-Hub

Eigenständiger Hub für digitale Gesellschaftsspiel-Klassiker (komplett getrennt vom **Board Game Hub** für eigene Spiele).

## Enthaltene Spiele

- **`no/`** — no (`v1.21`), reines HTML/CSS/Vanilla JS (ES Modules), inklusive:
  - 2–8 Spieler (Solo gegen Bots, Lokal, Online über PeerJS/WebRTC)
  - Originalgetreuer Mosaik-Kartenlook (`assets/mosaic.svg`)
  - 3D-Aufdeck- & zweistufige Tausch-Animationen
  - Minimierbare Ergebnistabelle zum Inspizieren des Endstands
- **`prisma-roll/`** — Prisma Roll (`v1.0`), reines HTML/CSS/Vanilla JS (ES Modules), inklusive:
  - 2–5 Spieler online geräteübergreifend per Raumcode (PeerJS/WebRTC, kein Server nötig)
  - Eigenständiges Art-Deco-Smaragd-Design mit vier Edelstein-Reihen (Rubin, Bernstein, Smaragd, Saphir)
  - 3D-Würfel mit Würfelanimation, gleichzeitige Aktion 1, optionale Aktion 2, Fehlwürfe & automatische Wiederverbindung

## Auf eigenem GitHub-Account veröffentlichen

1. Auf dem **separaten GitHub-Account** ein neues öffentliches Repository anlegen (z. B. `classics-hub`).
2. Remote hinzufügen und hochladen:
   ```powershell
   git remote add origin https://github.com/<DEIN-ANDERER-ACCOUNT>/<REPO-NAME>.git
   git push -u origin main
   ```
3. In GitHub unter **Settings → Pages → Source** auf **Deploy from a branch** (`main` / `/ (root)`) stellen.

Danach ist der Hub direkt unter `https://<DEIN-ANDERER-ACCOUNT>.github.io/<REPO-NAME>/` erreichbar.
