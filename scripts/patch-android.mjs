// Passt das (im CI jedes Mal frisch erzeugte) Android-Projekt an. Idempotent.
// Push (Firebase) wird aktiv, sobald google-services.json vorliegt (Repo, Secret oder vom Server).
// Aufruf nach `npx cap add android`, vor `npx cap sync android`.
import fs from "fs";

const APP = "android/app";
const MANIFEST = APP + "/src/main/AndroidManifest.xml";
const APP_GRADLE = APP + "/build.gradle";
const RES = APP + "/src/main/res";
const PKG_DIR = APP + "/src/main/java/de/catnip/app";

const read = (f) => fs.readFileSync(f, "utf8");
const write = (f, s) => { fs.mkdirSync(f.replace(/\/[^/]+$/, ""), { recursive: true }); fs.writeFileSync(f, s); };
const log = (s) => console.log("• " + s);

// 1) Berechtigungen
const PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.VIBRATE",
  "android.permission.REQUEST_INSTALL_PACKAGES",
  "android.permission.CAMERA",
];
let xml = read(MANIFEST);
const add = PERMISSIONS.filter((p) => !xml.includes(`android:name="${p}"`)).map((p) => `    <uses-permission android:name="${p}" />`);
if (!xml.includes("android.hardware.camera")) add.push('    <uses-feature android:name="android.hardware.camera" android:required="false" />');
if (add.length) { xml = xml.replace(/(<manifest[^>]*>)/, `$1\n${add.join("\n")}`); log("Berechtigungen: " + add.length); }

// 2) Standard-Icon und -Kanal für Benachrichtigungen (FCM)
if (!xml.includes("default_notification_icon")) {
  xml = xml.replace(/(<application[^>]*>)/, `$1
        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_stat_icon" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_color" android:resource="@color/catnip_accent" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="messages" />`);
  log("FCM-Standardwerte im Manifest");
}
// Eingaben beim Drehen nicht verlieren (Capacitor setzt das meist schon – sicherheitshalber)
// Kamera direkt aus der App (Foto/Video für die Katzen-Galerie): Android 11+ braucht diese Sichtbarkeit
if (!xml.includes("android.media.action.IMAGE_CAPTURE")) {
  xml = xml.replace(/(<application[\s>])/, `<queries>
        <intent><action android:name="android.media.action.IMAGE_CAPTURE" /></intent>
        <intent><action android:name="android.media.action.VIDEO_CAPTURE" /></intent>
    </queries>

    $1`);
  log("Kamera-Sichtbarkeit (queries)");
}
xml = xml.replace(/android:configChanges="[^"]*"/, 'android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation|density"');
if (!xml.includes("windowSoftInputMode")) xml = xml.replace(/(<activity[^>]*?android:name="\.MainActivity")/, '$1\n            android:windowSoftInputMode="adjustResize"');
write(MANIFEST, xml);

// 3) FileProvider-Pfade (Update-Download liegt im Cache)
write(RES + "/xml/file_paths.xml", `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <cache-path name="my_cache_images" path="." />
</paths>
`);
if (!read(MANIFEST).includes(".fileprovider")) {
  const m = read(MANIFEST).replace(/<\/application>/, `    <provider android:name="androidx.core.content.FileProvider" android:authorities="\${applicationId}.fileprovider" android:exported="false" android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/file_paths" />
        </provider>
    </application>`);
  write(MANIFEST, m);
  log("FileProvider eingetragen");
}

// 4) Eigene Java-Klassen + Registrierung in MainActivity
for (const f of ["CatnipNative", "StatusNotifier", "CatnipMessagingService", "CatnipWidget"]) fs.copyFileSync("scripts/native/" + f + ".java", PKG_DIR + "/" + f + ".java");
const MAIN = PKG_DIR + "/MainActivity.java";
let main = read(MAIN);
if (!main.includes("StatusNotifier.ensureChannels")) {
  main = `package de.catnip.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CatnipNative.class);
        super.onCreate(savedInstanceState);
        try { StatusNotifier.ensureChannels(this); StatusNotifier.show(this); } catch (Exception ignored) {}
    }
}
`;
  write(MAIN, main);
  log("MainActivity: CatnipNative registriert, Kanäle + Statusleiste");
}

// 4b) Eigener FCM-Dienst statt des Plugin-Dienstes (stille Status-Nachrichten -> Statusleiste)
{
  let mx = read(MANIFEST);
  if (!mx.includes(".CatnipMessagingService")) {
    if (!mx.includes("xmlns:tools=")) mx = mx.replace("<manifest ", '<manifest xmlns:tools="http://schemas.android.com/tools" ');
    mx = mx.replace(/<\/application>/, `    <service android:name="com.capacitorjs.plugins.pushnotifications.MessagingService" tools:node="remove" />
        <service android:name=".CatnipMessagingService" android:exported="false">
            <intent-filter>
                <action android:name="com.google.firebase.MESSAGING_EVENT" />
            </intent-filter>
        </service>
    </application>`);
    write(MANIFEST, mx);
    log("Manifest: CatnipMessagingService");
  }
  let ag = read(APP_GRADLE);
  if (!ag.includes("com.google.firebase:firebase-messaging")) {
    ag = ag.replace(/dependencies\s*\{/, 'dependencies {\n    implementation "com.google.firebase:firebase-messaging:23.3.1"');
    write(APP_GRADLE, ag);
    log("build.gradle: firebase-messaging");
  }
}

// 4b2) Widget (Start- und Sperrbildschirm): Ressourcen aus scripts/native/res + Empfänger im Manifest
{
  const copyDir = (src, dst) => {
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (e.isDirectory()) copyDir(src + "/" + e.name, dst + "/" + e.name);
      else write(dst + "/" + e.name, fs.readFileSync(src + "/" + e.name, "utf8"));
    }
  };
  copyDir("scripts/native/res", RES);
  let mx = read(MANIFEST);
  if (!mx.includes(".CatnipWidget")) {
    mx = mx.replace(/<\/application>/, `    <receiver android:name=".CatnipWidget" android:exported="false" android:label="Catnip">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/catnip_widget_info" />
        </receiver>
    </application>`);
    write(MANIFEST, mx);
    log("Widget: Empfänger + Ressourcen");
  }
}

// 4c) Miau-Ton
fs.mkdirSync(RES + "/raw", { recursive: true });
fs.copyFileSync("scripts/native/raw/miau.ogg", RES + "/raw/miau.ogg");
log("res/raw/miau.ogg");

// 5) Icons (adaptiv, Vektor) + Benachrichtigungs-Icon + Farbe
for (const f of ["ic_launcher_foreground", "ic_launcher_background", "ic_launcher_monochrome", "ic_stat_icon"]) {
  write(RES + "/drawable/" + f + ".xml", read("scripts/native/" + f + ".xml"));
}
for (const f of ["ic_launcher", "ic_launcher_round"]) write(RES + "/mipmap-anydpi-v26/" + f + ".xml", read("scripts/native/ic_launcher.xml"));
// Icons aus der Capacitor-Vorlage entfernen, damit nur unseres gilt. Wichtig: drawable-v24/ic_launcher_foreground.xml
// (Android-Roboter) hätte sonst auf allen Geräten ab Android 7 Vorrang vor drawable/ic_launcher_foreground.xml.
const OURS = ["ic_launcher_foreground", "ic_launcher_background", "ic_launcher_monochrome", "ic_stat_icon"];
for (const d of fs.readdirSync(RES)) {
  if (d.startsWith("drawable") && d !== "drawable") {
    for (const f of fs.readdirSync(RES + "/" + d)) {
      if (OURS.includes(f.replace(/\.(xml|png|webp)$/, ""))) { fs.unlinkSync(RES + "/" + d + "/" + f); log("entfernt: " + d + "/" + f); }
    }
  }
  if (d.startsWith("mipmap-") && !d.includes("anydpi")) {
    try { fs.unlinkSync(RES + "/" + d + "/ic_launcher_foreground.png"); } catch {}
    // Fertige Bilder für ältere Geräte/Starter, die keine adaptiven Icons nutzen
    for (const f of ["ic_launcher.png", "ic_launcher_round.png"]) {
      const src = "scripts/native/" + d + "/" + f;
      if (fs.existsSync(src)) fs.copyFileSync(src, RES + "/" + d + "/" + f);
    }
  }
}
write(RES + "/values/catnip_colors.xml", `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="catnip_accent">#7C5CBF</color>
</resources>
`);
log("Icons eingespielt");

// 6) Version = GitHub-Build-Nummer; fester Signaturschlüssel; (die APK wird im Workflow zusätzlich auf verräterische Namen geprüft)
let g = read(APP_GRADLE);
const run = parseInt(process.env.GITHUB_RUN_NUMBER || "0", 10);
if (run > 0) {
  g = g.replace(/versionCode\s+\d+/, "versionCode " + run).replace(/versionName\s+"[^"]*"/, 'versionName "1.' + run + '"');
  log("versionCode " + run);
}
const ks = process.env.CATNIP_KEYSTORE;
if (ks && fs.existsSync(ks) && !g.includes("CATNIP_KEYSTORE")) {
  g = g.replace(/android\s*\{/, `android {
    signingConfigs {
        debug {
            storeFile file(System.getenv("CATNIP_KEYSTORE"))
            storePassword System.getenv("CATNIP_KEYSTORE_PASSWORD") ?: "android"
            keyAlias "catnip"
            keyPassword System.getenv("CATNIP_KEYSTORE_PASSWORD") ?: "android"
        }
    }`);
  log("Fester Signaturschlüssel");
} else if (!ks) console.log("::warning::Kein CATNIP_KEYSTORE – zufälliger Debug-Schlüssel, Updates aus der App klappen dann nicht.");
write(APP_GRADLE, g);

// 7) Firebase nur, wenn google-services.json da ist (sonst bleibt der Build grün, Push ist dann aus)
if (fs.existsSync("google-services.json")) {
  fs.copyFileSync("google-services.json", APP + "/google-services.json");
  let pg = read("android/build.gradle");
  if (!pg.includes("com.google.gms:google-services")) {
    pg = pg.replace(/dependencies\s*\{/, "dependencies {\n        classpath 'com.google.gms:google-services:4.4.2'");
    write("android/build.gradle", pg);
  }
  g = read(APP_GRADLE);
  if (!g.includes("com.google.gms.google-services")) write(APP_GRADLE, g + "\napply plugin: 'com.google.gms.google-services'\n");
  log("Firebase/FCM aktiv");
} else {
  console.log("::warning::google-services.json fehlt – Push auf Android ist in diesem Build aus.");
}
console.log("Android-Projekt angepasst.");
