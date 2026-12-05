// Cloudflare-Pages-Function: alle Anfragen an /api/* gehen an den Catnip-Server.
import { handleApi } from "../../src/api.js";

export function onRequest(context) {
  return handleApi(context.request, context.env, context);
}
