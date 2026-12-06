// Catnip-Cron: verschickt jede Minute fällige Termin-Erinnerungen, Pflege-Ampel-Meldungen und die Statusleiste.
// Dieser Worker hat keine öffentliche Adresse; er teilt sich D1/KV mit der App.
import { runReminders } from "../src/api.js";
import { runCare } from "../src/care.js";

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env).catch((e) => console.log("Erinnerungen fehlgeschlagen:", e && e.message)));
    ctx.waitUntil(runCare(env).then((r) => { if (r.alerts || r.status) console.log("Pflege:", JSON.stringify(r)); }).catch((e) => console.log("Pflege fehlgeschlagen:", e && e.message)));
  },
  async fetch() {
    return new Response("not found", { status: 404 });
  },
};
