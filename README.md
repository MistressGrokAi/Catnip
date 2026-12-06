# Catnip 🐾

Private App für zwei Personen: **Chat** (Text, Fotos, Antworten, Gelesen-Häkchen, Anstupsen),
**gemeinsamer Kalender** (Monat/Liste, ganztägig, Wiederholungen, Erinnerungen), **Push-Benachrichtigungen**
und **Updates direkt aus der App**.

## Aufbau

```
Handy (Android-APK, Capacitor) ──HTTPS──> Cloudflare Pages  https://catnip-app.pages.dev
  lädt die Oberfläche live vom Server        ├─ public/            Oberfläche (PWA, reines HTML/CSS/JS)
                                             ├─ src/api.js         REST-API (mit public/ zu dist/_worker.js gebündelt)
                                             ├─ D1  catnip-db      Nutzer, Nachrichten, Termine, Geräte
                                             └─ KV  catnip-files   Fotos, aktuelle APK
Cloudflare Worker catnip-cron (ohne öffentliche Adresse) – jede Minute: Termin-Erinnerungen
GitHub Actions: baut die APK, prüft sie, lädt sie auf den Server → in der App erscheint „Update verfügbar“
```

**Neutrale Adresse:** Die App läuft absichtlich auf Cloudflare **Pages** (`<projekt>.pages.dev`) und nicht auf
`workers.dev`, weil die `workers.dev`-Adresse den Kontonamen enthält. Der Cron-Worker hat keine öffentliche Adresse.
`scripts/check.mjs` prüft vor jedem Build Oberfläche, Server, Android-Teil **und die fertige APK** darauf, dass der
Kontoname nirgends vorkommt – sonst schlägt der Build fehl.

| Ordner/Datei | Inhalt |
|---|---|
| `src/api.js` | gesamte API + Erinnerungen (`runReminders`) |
| `src/time.js` | Zeitzone Europe/Berlin, Wiederholungen, Erinnerungszeitpunkte |
| `src/fcm.js`, `src/webpush.js`, `src/push.js` | Push über Firebase (Android) und Web Push (iPhone/Browser) |
| `scripts/build-pages.mjs`, `scripts/deploy-pages.sh` | bündelt API + Oberfläche zu `dist/_worker.js` und deployt nach Pages |
| `cron/` | Cron-Worker (`wrangler.toml`, `index.js`) |
| `public/` | Oberfläche, Service Worker, Icons, `install.html` (Download-Seite) |
| `scripts/patch-android.mjs`, `scripts/native/` | Anpassungen am Android-Projekt, natives Plugin `CatnipNative` (Version, Update) |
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
