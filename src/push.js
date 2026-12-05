// Benachrichtigungen an eine Person schicken: Android (FCM) und Browser/iPhone (Web Push).

import { fcmConfigured, sendFcm } from "./fcm.js";
import { sendPush } from "./webpush.js";

export function webPushConfigured(env) {
  return !!(env.VAPID_PUBLIC && env.VAPID_PRIVATE_JWK);
}

/**
 * @param {string[]} userIds Empfänger
 * @param {{title:string, body:string, channel?:string, tag?:string, data?:object}} msg
 * @returns {Promise<{sent:number, failed:number, errors:string[]}>}
 */
export async function notifyUsers(env, userIds, msg) {
  const result = { sent: 0, failed: 0, errors: [] };
  if (!userIds || !userIds.length) return result;
  const ph = userIds.map(() => "?").join(",");
  const jobs = [];

  if (fcmConfigured(env)) {
    const rows = (await env.DB.prepare(`SELECT token FROM fcm_tokens WHERE user_id IN (${ph})`).bind(...userIds).all()).results || [];
    for (const r of rows) {
      jobs.push((async () => {
        try {
          const res = await sendFcm(env, r.token, msg);
          if (res.status >= 200 && res.status < 300) result.sent++;
          else {
            result.failed++; result.errors.push("FCM " + res.status + " " + res.detail);
            if (res.gone) await env.DB.prepare("DELETE FROM fcm_tokens WHERE token=?").bind(r.token).run();
          }
        } catch (e) { result.failed++; result.errors.push("FCM " + (e && e.message)); }
      })());
    }
  }

  if (webPushConfigured(env)) {
    const rows = (await env.DB.prepare(`SELECT endpoint, data FROM webpush_subs WHERE user_id IN (${ph})`).bind(...userIds).all()).results || [];
    for (const r of rows) {
      jobs.push((async () => {
        try {
          const sub = JSON.parse(r.data);
          const res = await sendPush(env, sub, { title: msg.title, body: msg.body, tag: msg.tag, data: msg.data || {} });
          if (res.status >= 200 && res.status < 300) result.sent++;
          else {
            result.failed++; result.errors.push("WebPush " + res.status);
            if (res.gone) await env.DB.prepare("DELETE FROM webpush_subs WHERE endpoint=?").bind(r.endpoint).run();
          }
        } catch (e) { result.failed++; result.errors.push("WebPush " + (e && e.message)); }
      })());
    }
  }

  await Promise.all(jobs);
  return result;
}
