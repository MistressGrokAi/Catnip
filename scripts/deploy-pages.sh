#!/usr/bin/env bash
# Deployt Oberfläche + API nach Cloudflare Pages (Projekt catnip-app) über die API.
# Braucht CLOUDFLARE_API_TOKEN (Pages bearbeiten) und CLOUDFLARE_ACCOUNT_ID.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/check.mjs
node scripts/build-pages.mjs
npx esbuild dist/_worker.js --bundle --format=esm --platform=neutral --outfile=dist/bundle.js --log-level=warning
curl -fsS -X POST "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/pages/projects/catnip-app/deployments" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  -F 'manifest={}' -F 'branch=main' -F "_worker.js=@dist/bundle.js;type=application/javascript+module" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(!j.success){console.error(j.errors);process.exit(1)}console.log("Deploy ok:",j.result.url)})'
