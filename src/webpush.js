// Web Push (RFC 8291 / RFC 8188, aes128gcm) + VAPID (RFC 8292) fuer Cloudflare Workers.
// Nutzt ausschliesslich die Web Crypto API (laeuft im Worker und in Node 22 identisch).
// Uebernommen aus der Vorlage (Companion).

const enc = new TextEncoder();

export function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes) {
  let bin = "";
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concat(...arrs) {
  let len = 0;
  for (const a of arrs) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}

async function hkdf(ikm, salt, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8
  );
  return new Uint8Array(bits);
}

async function importPublicEcdh(rawBytes) {
  return crypto.subtle.importKey("raw", rawBytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
}

// RFC 8291: kombiniert ECDH-Secret und auth-Secret zum IKM.
async function deriveIkm(ecdhSecret, authSecret, uaPublic, asPublic) {
  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, asPublic);
  return hkdf(ecdhSecret, authSecret, keyInfo, 32);
}

/**
 * Verschluesselt eine Nutzlast fuer einen Abonnenten (aes128gcm).
 * @returns {Uint8Array} vollstaendiger RFC-8188-Body
 */
export async function encryptPayload(plaintext, uaPublicB64, authB64, opts = {}) {
  const uaPublic = b64urlToBytes(uaPublicB64);     // 65 Byte
  const authSecret = b64urlToBytes(authB64);        // 16 Byte
  const data = typeof plaintext === "string" ? enc.encode(plaintext) : plaintext;

  // Server-(ephemeres) ECDH-Schluesselpaar
  const asKeyPair = opts.asKeyPair || await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]
  );
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey));

  const uaKey = await importPublicEcdh(uaPublic);
  const ecdhBits = await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeyPair.privateKey, 256);
  const ecdhSecret = new Uint8Array(ecdhBits);

  const ikm = await deriveIkm(ecdhSecret, authSecret, uaPublic, asPublic);

  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(ikm, salt, enc.encode("Content-Encoding: nonce\0"), 12);

  // Ein einzelner Record: Klartext + Delimiter 0x02 (letztes Record)
  const record = concat(data, new Uint8Array([0x02]));
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, record
  ));

  // Header: salt(16) | rs(4, =4096) | idlen(1, =65) | as_public(65)
  const rs = new Uint8Array([0x00, 0x00, 0x10, 0x00]);
  const header = concat(salt, rs, new Uint8Array([asPublic.length]), asPublic);
  return concat(header, ct);
}

// ---- VAPID (RFC 8292) ----
export async function vapidAuthHeader(audience, subject, privateJwk, publicB64) {
  const header = { typ: "JWT", alg: "ES256" };
  const payload = {
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: subject,
  };
  const signingInput = bytesToB64url(enc.encode(JSON.stringify(header))) + "." +
    bytesToB64url(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("jwk", privateJwk,
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(signingInput));
  const jwt = signingInput + "." + bytesToB64url(new Uint8Array(sig));
  return { Authorization: `vapid t=${jwt}, k=${publicB64}`, jwt };
}

/**
 * Sendet eine Push-Nachricht an ein Abonnement.
 * @returns {Promise<{status:number, gone:boolean}>}
 */
export async function sendPush(env, subscription, payloadObj) {
  const endpoint = subscription.endpoint;
  const audience = new URL(endpoint).origin;
  const subject = env.VAPID_SUBJECT || "https://catnip.invalid";
  const privateJwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const { Authorization } = await vapidAuthHeader(audience, subject, privateJwk, env.VAPID_PUBLIC);

  const body = await encryptPayload(JSON.stringify(payloadObj), subscription.p256dh, subscription.auth);

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
      Urgency: "high",
    },
    body,
  });
  return { status: res.status, gone: res.status === 404 || res.status === 410 };
}
