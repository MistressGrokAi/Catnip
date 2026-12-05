// Catnip-Cron: verschickt jede Minute fällige Termin-Erinnerungen.
// Dieser Worker hat keine öffentliche Adresse; er teilt sich D1/KV mit der App.
import { runReminders } from "../src/api.js";

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env).catch((e) => console.log("Erinnerungen fehlgeschlagen:", e && e.message)));
  },
  async fetch() {
    return new Response("not found", { status: 404 });
  },
};
