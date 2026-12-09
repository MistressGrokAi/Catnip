# Catnip 🐾

Private App für zwei Personen, nur im dunklen Design. Startseite ist der **Kalender** (Tag heute; Umschalter
Tag/Woche/Monat/Liste immer sichtbar) mit **Katzen-Pflege**: Futter, Katzenklo, Augen … mit einem Tipp abhaken
(nimmt die aktuelle Uhrzeit; Katzen mit „automatisch abhaken“ werden mit abgehakt), Einträge nachträglich mit
Uhrzeit/Notiz bearbeiten, „+Feline“ pro Eintrag, Aufgabe antippen = Eigenschaften und **Verlauf** (wann, wer),
Regeln (täglich, wöchentlich, alle 2 Wochen, monatlich, alle n Tage), **Ampel** (Futter: 6 h gelb, 8 h rot,
10 h schwarz; Ruhezeit 22–10 Uhr meldet nichts – auch nicht nachträglich), Katzenklo-Zustand, Katzen-Status
(„im Zimmer“, „im Flur“ …), **Miau**-Benachrichtigung mit eigenem Ton, **Statusleiste** wie bei Wetter-Apps
(Android; ausgeklappt Mini-Übersicht, auch auf dem Sperrbildschirm), **Widget** für Start- und Sperrbildschirm (jede Person
stellt es in der App selbst zusammen: „＋ Ins Widget“ bei Aufgaben und Katzen-Status, Mehr → Widget), Termine wie Impfungen unter „Demnächst“. Reiter **Katzen**: Profil pro Katze mit Foto, eigenen
Status-Optionen, Steckbrief (Geburtstag, Rasse, Chip, Tierarzt, Futter …), **Gesundheit** (Krankheiten,
Medikamente, Allergien, Impfungen, Tierarzt, Gewicht, Notizen), eigenen Pflege-Aufgaben und Terminen – die
Termine einer Katze und ihr Geburtstag (automatisch, jährlich, Erinnerung 9 Uhr) stehen im Kalender; **Fotos & Videos** pro
Katze (Galerie oder Kamera in der App). **Vorrat** (Futter, Streu): Stand, „reicht noch … Tage“, Push wenn knapp. Pflege-Regel
„im Wechsel“ (z. B. 7 Tage an, 7 Tage aus) und Pause. Monat und Tag im bunten Planer-Design. Dazu **Chat** (Text, Fotos, Antworten, Gelesen-Häkchen),
**Push-Benachrichtigungen** und **Updates direkt aus der App**.

## Aufbau

```
Handy (Android-APK, Capacitor) ──HTTPS──> Cloudflare Pages  https://catnip-app.pages.dev
  lädt die Oberfläche live vom Server        ├─ public/            Oberfläche (PWA, reines HTML/CSS/JS)
                                             ├─ src/api.js         REST-API (mit public/ zu dist/_worker.js gebündelt)
                                             ├─ D1  catnip-db      Nutzer, Nachrichten, Termine, Geräte
                                             └─ KV  catnip-files   Fotos, aktuelle APK
Cloudflare Worker catnip-cron (ohne öffentliche Adresse) – jede Minute: Termin-Erinnerungen, Pflege-Ampel, Statusleiste
GitHub Actions: baut die APK, prüft sie, lädt sie auf den Server → in der App erscheint „Update verfügbar“
```

**Neutrale Adresse:** Die App läuft absichtlich auf Cloudflare **Pages** (`<projekt>.pages.dev`) und nicht auf
`workers.dev`, weil die `workers.dev`-Adresse den Kontonamen enthält. Der Cron-Worker hat keine öffentliche Adresse.
`scripts/check.mjs` prüft vor jedem Build Oberfläche, Server, Android-Teil **und die fertige APK** darauf, dass der
Kontoname nirgends vorkommt – sonst schlägt der Build fehl.

| Ordner/Datei | Inhalt |
|---|---|
| `src/api.js` | gesamte API + Erinnerungen (`runReminders`) |
| `src/care.js` | Pflege: Katzen, Aufgaben, Einträge, Ampel-Meldungen (`runCare`), Statusleiste, Miau |
| `cat_records` (D1) | Gesundheits-Einträge pro Katze; Geburtstage sind Termine mit `kind='birthday'` (nur im Katzen-Profil änderbar) |
| `src/stock.js` | Vorrat: Verbrauch pro Pflege-Eintrag oder pro Tag, „reicht noch“, Push wenn knapp (`runStock` im Cron) |
| `src/media.js` | Fotos/Videos pro Katze; Videos in 8-MB-Stücken in KV (`vid:<id>:<n>`), Abspielen mit Range |
| `scripts/make-icon.py` | erzeugt das App-Icon (SVG + Android-Vektor) |
| `public/care.js` | Rechenregeln (fällig, Ampel, Ruhezeit, Katzenklo) – gemeinsam für Server und App |
| `care_counts` (D1) | **nur im Backend:** wie oft wer welche Aufgabe eingetragen hat – ein Zähler pro Person und Aufgabe. Löschen eines Eintrags zählt bei der Person runter, die ihn eingetragen hat. Die App zeigt den Zähler nirgends an, es gibt auch keine API dafür. Ansehen: Cloudflare → D1 → `catnip-db` → `care_counts` |
| `migrations/` | Datenbank-Änderungen für bestehende Installationen (`wrangler d1 execute catnip-db --remote --file …`) |
| `src/time.js` | Zeitzone Europe/Berlin, Wiederholungen, Erinnerungszeitpunkte |
| `src/fcm.js`, `src/webpush.js`, `src/push.js` | Push über Firebase (Android) und Web Push (iPhone/Browser) |
| `scripts/build-pages.mjs`, `scripts/deploy-pages.sh` | bündelt API + Oberfläche zu `dist/_worker.js` und deployt nach Pages |
| `cron/` | Cron-Worker (`wrangler.toml`, `index.js`) |
| `public/` | Oberfläche, Service Worker, Icons, `install.html` (Download-Seite) |
| `scripts/patch-android.mjs`, `scripts/native/` | Anpassungen am Android-Projekt, natives Plugin `CatnipNative` (Version, Update, Statusleiste), `CatnipMessagingService` (stille Status-Nachrichten), `StatusNotifier`, `CatnipWidget` (+ `res/`: Layout, Punkte, Widget-Info), Miau-Ton `raw/miau.ogg` |
| `schema.sql` | Datenbank (kann gefahrlos erneut ausgeführt werden) |

## Secrets

| Wo | Name | Inhalt |
|---|---|---|
| GitHub | `ANDROID_KEYSTORE_B64` | Base64 der Keystore-Datei (Alias `catnip`) – **Datei sicher aufbewahren, nie ins Repo** |
| GitHub | `ANDROID_KEYSTORE_PASSWORD` | Passwort des Keystores |
| GitHub + Pages | `APK_HOOK_SECRET` | gemeinsames Geheimnis für den APK-Upload |
| GitHub | `GOOGLE_SERVICES_JSON` | Inhalt der `google-services.json` aus Firebase (alternativ Datei im Repo-Root) |
| Pages + Cron | `FCM_SERVICE_ACCOUNT` | Firebase-Service-Account-JSON |
| Pages + Cron | `VAPID_PUBLIC`, `VAPID_PRIVATE_JWK`, `VAPID_SUBJECT` | Web Push (iPhone/Browser) |
| GitHub (optional) | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | automatischer Server-Deploy (`deploy.yml`) |

Zugangscodes: `node scripts/make-users.mjs` erzeugt zwei Codes (auf stderr) und das SQL mit den Hashes (stdout):
`node scripts/make-users.mjs > /tmp/u.sql && npx wrangler d1 execute catnip-db --remote --file=/tmp/u.sql`

## Firebase (Push auf Android)

Eingerichtet: Projekt `catnip-app-72016`, Android-App `de.catnip.app`, Dienstkonto `catnip-push` (Rolle „Firebase Cloud Messaging Admin“).
`google-services.json` und der Signaturschlüssel liegen geschützt in KV (`build:config`) und werden vom Workflow mit `APK_HOOK_SECRET` abgeholt.

### Neu einrichten (falls nötig)

1. <https://console.firebase.google.com> → Projekt hinzufügen. **Projektname neutral wählen** (z. B. `catnip-app`),
   die Projekt-ID steht in der APK. Google Analytics kann aus bleiben.
2. Android-App hinzufügen, Paketname **`de.catnip.app`** → `google-services.json` herunterladen.
3. Projekteinstellungen → Dienstkonten → „Neuen privaten Schlüssel generieren“ → JSON-Datei.
4. `google-services.json` → GitHub-Secret `GOOGLE_SERVICES_JSON`; Service-Account-JSON → Cloudflare-Secret
   `FCM_SERVICE_ACCOUNT` (Pages-Projekt **und** `catnip-cron`).

## Entwickeln & deployen

```bash
npm install
npx wrangler d1 execute catnip-db --local --file=schema.sql
npm run dev                       # http://localhost:8788
node --test test/*.test.js        # Tests (Zeitzone, Wiederholungen, Erinnerungen)
node scripts/check.mjs            # Syntax + keine Kontonamen
bash scripts/deploy-pages.sh              # Oberfläche + API
cd cron && npx wrangler deploy            # Erinnerungen
```

Änderungen an `public/` sind nach dem Deploy **sofort** auf beiden Handys aktiv. Eine neue APK braucht es nur für den
nativen Teil (Java, Manifest, Berechtigungen, Plugins) – der Workflow baut sie bei jedem Push automatisch.

## Installation

- **Android:** `https://catnip-app.pages.dev/install` öffnen, Zugangscode eingeben, APK laden und installieren.
  Danach kommen Updates über den Knopf „Jetzt aktualisieren“ in der App (beim ersten Mal „Apps installieren“ erlauben).
- **iPhone:** die Adresse in Safari öffnen → Teilen → „Zum Home-Bildschirm“. Benachrichtigungen unter „Mehr“ aktivieren
  (ab iOS 16.4).
