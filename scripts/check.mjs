// Prüfungen vor jedem Deploy/Push:
//  1. Syntax aller JS-Dateien (node --check)
//  2. Datenschutz: Der Name des GitHub-/Cloudflare-Kontos darf NIRGENDS in dem auftauchen,
//     was auf dem Handy landet oder vom Server ausgeliefert wird (Oberfläche, API, Android-Teil).
//     Optional: node scripts/check.mjs path/to/app.apk  -> prüft zusätzlich die fertige APK.
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

// Muster absichtlich zerlegt, damit diese Datei sich nicht selbst findet.
const FORBIDDEN = new RegExp(["mis" + "tress", "gr" + "ok", "mistress-gr" + "ok"].join("|"), "i");
const SHIPPED = ["public", "src", "functions", "cron", "scripts/native", "capacitor.config.json", "wrangler.toml", "google-services.json"];

let failed = false;
const walk = (p, out = []) => {
  if (!fs.existsSync(p)) return out;
  const st = fs.statSync(p);
  if (st.isDirectory()) for (const f of fs.readdirSync(p)) walk(path.join(p, f), out);
  else out.push(p);
  return out;
};

// 1) Syntax
for (const f of [...walk("src"), ...walk("public"), ...walk("functions"), ...walk("cron"), ...walk("scripts")].filter((f) => /\.(m?js)$/.test(f))) {
  try { execFileSync(process.execPath, ["--check", f], { stdio: "pipe" }); }
  catch (e) { failed = true; console.error("✗ Syntaxfehler in " + f + "\n" + String(e.stderr || e.message)); }
}

// 2) Verräterische Namen in ausgelieferten Dateien
for (const f of SHIPPED.flatMap((p) => walk(p))) {
  const buf = fs.readFileSync(f);
  const text = buf.toString("latin1");
  if (FORBIDDEN.test(text)) { failed = true; console.error("✗ Kontoname gefunden in " + f); }
}

// 3) Optional: fertige APK (alle Dateien darin, auch Binärdateien)
const apk = process.argv[2];
if (apk) {
  const tmp = fs.mkdtempSync("/tmp/apkcheck-");
  execFileSync("unzip", ["-qq", "-o", apk, "-d", tmp]);
  for (const f of walk(tmp)) {
    const t = fs.readFileSync(f).toString("latin1");
    // dex/arsc speichern Zeichenketten teils als UTF-16 -> Nullbytes entfernen
    if (FORBIDDEN.test(t) || FORBIDDEN.test(t.replace(/\0/g, ""))) { failed = true; console.error("✗ Kontoname in der APK: " + path.relative(tmp, f)); }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!failed) console.log("✓ APK ist sauber");
}

if (failed) { console.error("\nPrüfung fehlgeschlagen."); process.exit(1); }
console.log("✓ Alle Prüfungen bestanden");
