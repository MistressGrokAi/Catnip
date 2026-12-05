// Erzeugt zwei Zugangscodes und gibt das SQL zum Eintragen aus.
// Aufruf: node scripts/make-users.mjs [codeIch] [codeSchwester]
// Die Codes NICHT ins Repo schreiben – nur das SQL (mit den Hashes) ausführen.
import { webcrypto as c } from "node:crypto";

const WORDS = ["katze", "minze", "pfote", "mond", "wolke", "beere", "stern", "blume", "fuchs", "honig", "kekse", "nebel", "regen", "sonne", "tiger", "zimt"];
function code() {
  const r = c.getRandomValues(new Uint32Array(6));
  const w = (i) => WORDS[r[i] % WORDS.length];
  const tail = Array.from(c.getRandomValues(new Uint8Array(6)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
  return w(0) + "-" + w(1) + "-" + w(2) + "-" + tail;
}
async function hash(s) {
  const d = await c.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Buffer.from(d).toString("hex");
}
const a = process.argv[2] || code();
const b = process.argv[3] || code();
const sql = [
  `INSERT INTO users (id,name,color,avatar,token_hash) VALUES ('ich','Ich','#7c5cbf',NULL,'${await hash(a)}') ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash;`,
  `INSERT INTO users (id,name,color,avatar,token_hash) VALUES ('schwester','Schwester','#e0679a',NULL,'${await hash(b)}') ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash;`,
].join("\n");
console.error("Code ich:        " + a);
console.error("Code Schwester:  " + b);
console.log(sql);
