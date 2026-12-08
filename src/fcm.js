// Firebase Cloud Messaging (HTTP v1) für die Android-App.
// Service-Account-JSON als Secret FCM_SERVICE_ACCOUNT; signiert wird mit Web Crypto (RS256), ohne Bibliothek.

import { bytesToB64url } from "./webpush.js";

const enc = new TextEncoder();
let _token = { value: null, exp: 0 }; // Zugriffstoken-Cache (pro Isolate)

function pemToDer(pem) {
  const b64 = String(pem).replace(/-----BEGIN [^-]+-----/g, "").replace(/-----END [^-]+-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function serviceAccount(env) {
  if (!env.FCM_SERVICE_ACCOUNT) return null;
  try { return JSON.parse(env.FCM_SERVICE_ACCOUNT); } catch { return null; }
}

export function fcmConfigured(env) {
  const sa = serviceAccount(env);
  return !!(sa && sa.client_email && sa.private_key && sa.project_id);
}

async function getAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (_token.value && _token.exp - 120 > now) return _token.value;
  // Zweiter Cache in KV, damit nicht jede Anfrage neu signieren muss
  try {
    const kv = env.FILES && await env.FILES.get("fcm:access", "json");
    if (kv && kv.value && kv.exp - 120 > now) { _token = kv; return kv.value; }
  } catch {}
  const sa = serviceAccount(env);
  if (!sa) throw new Error("FCM_SERVICE_ACCOUNT fehlt/ungültig");
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const header = { alg: "RS256", typ: "JWT" };
  const claim = { iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: tokenUri, iat: now, exp: now + 3600 };
  const signingInput = bytesToB64url(enc.encode(JSON.stringify(header))) + "." + bytesToB64url(enc.encode(JSON.stringify(claim)));
  const key = await crypto.subtle.importKey("pkcs8", pemToDer(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(signingInput));
  const assertion = signingInput + "." + bytesToB64url(new Uint8Array(sig));
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=" + encodeURIComponent(assertion),
  });
  if (!res.ok) throw new Error("OAuth-Token fehlgeschlagen: " + res.status);
  const j = await res.json();
  _token = { value: j.access_token, exp: now + (Number(j.expires_in) || 3600) };
  try { if (env.FILES) await env.FILES.put("fcm:access", JSON.stringify(_token), { expirationTtl: 3000 }); } catch {}
  return _token.value;
}

/**
 * Schickt eine sichtbare Benachrichtigung an ein Gerät.
 * payload: { title, body, channel: 'messages'|'events'|'care'|'miau', tag, sound?, data: {..strings..} }
 *          oder { dataOnly: true, priority?, ttl?, data } für stille Datennachrichten
 * @returns {Promise<{status:number, gone:boolean, detail:string}>}
 */
export async function sendFcm(env, token, payload) {
  const sa = serviceAccount(env);
  if (!sa) throw new Error("FCM nicht konfiguriert");
  const access = await getAccessToken(env);
  const data = {};
  // FCM lehnt reservierte Schlüssel ab ("from", "notification", "message_type", "google.*", "gcm.*")
  for (const [k, v] of Object.entries(payload.data || {})) {
    const key = /^(from|notification|message_type|collapse_key)$|^(google|gcm)/i.test(k) ? "x_" + k : k;
    data[key] = String(v);
  }
  let message;
  if (payload.dataOnly) {
    // Stille Datennachricht (z. B. Statusleiste): die App entscheidet selbst, was sie anzeigt
    message = { message: { token, data, android: { priority: payload.priority || "HIGH", ttl: payload.ttl || "3600s" } } };
  } else {
    message = {
      message: {
        token,
        notification: { title: payload.title || "Catnip", body: payload.body || "" },
        data,
        android: {
          priority: "HIGH",
          ttl: payload.ttl || "86400s",
          notification: {
            channel_id: payload.channel || "messages",
            icon: "ic_stat_icon",
            color: "#7c5cbf",
            tag: payload.tag || undefined,
            ...(payload.sound ? { sound: payload.sound } : { default_sound: true }),
          },
        },
      },
    };
  }
  const res = await fetch("https://fcm.googleapis.com/v1/projects/" + sa.project_id + "/messages:send", {
    method: "POST",
    headers: { Authorization: "Bearer " + access, "content-type": "application/json" },
    body: JSON.stringify(message),
  });
  let detail = "";
  if (!res.ok) { try { detail = await res.text(); } catch {} }
  const gone = res.status === 404 || /UNREGISTERED|registration token is not a valid/i.test(detail);
  if (!res.ok) {
    try {
      await env.DB.prepare("INSERT INTO app_state (key,value,updated_at) VALUES ('fcm_last_error',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
        .bind(res.status + " " + detail.slice(0, 400), new Date().toISOString()).run();
    } catch {}
  }
  return { status: res.status, gone, detail: detail.slice(0, 300) };
}
