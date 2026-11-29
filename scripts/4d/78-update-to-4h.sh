#!/usr/bin/env bash
# STEP 78. 4G -> 4H (invoices and prescriptions to the patient's WhatsApp: n8n group W17 and the two templates in W12).
# FIRST (not done here): the FLOW HQ that has document sending is built and running, and `provision-records --apply` has created Document_Consent and Document_Links.
# This script: gives the n8n service token the `documents:send` scope (the token itself does not change), restarts FLOW HQ, imports 4H as a NEW inactive workflow,
# swaps 4G off / 4H on and recreates n8n once. 4G stays in n8n, inactive, as the rollback. If a check fails afterwards it switches back to 4G by itself.
# It SENDS NOTHING: the clinic switch (Settings auto_send_documents) is off until an admin turns it on, after Meta has approved invoice_ready and prescription_ready.
#   CONFIRM=yes ./scripts/4d/78-update-to-4h.sh
. "$(dirname "$0")/common.sh"; need_confirm
grep -q "\"id\": \"$H4_ID\"" "$H4_FILE" && grep -q '"active": false' "$H4_FILE" || { say "$H4_FILE is not the expected inactive 4H file"; exit 2; }
only_active "$G4_ID" || { say "4G is not the one active workflow: stop"; exit 1; }
docker exec "$(cid flowhq)" sh -c 'grep -q "documents/outbox" dist/server/index.js' || { say "the running FLOW HQ does not have document sending yet: deploy it first"; exit 1; }

docker exec -e TOKEN_ID="$TOKEN_ID" "$(cid flowhq)" node -e '
const fs = require("fs"); const file = process.env.FLOWHQ_BOOKING_TOKENS_FILE || "config/booking-tokens.json";
const list = JSON.parse(fs.readFileSync(file, "utf8")); const t = list.find((x) => x.id === process.env.TOKEN_ID && !x.revoked);
if (!t) { console.error("the n8n token record was not found"); process.exit(1); }
if (t.expiresAt) console.log("token expires " + String(t.expiresAt).slice(0, 10));
if (!t.scopes.includes("documents:send")) { t.scopes.push("documents:send"); const tmp = file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + "\n", { mode: 0o600 }); fs.renameSync(tmp, file); console.log("scope documents:send added"); } else console.log("scope documents:send already there");
' || { bad "could not give the token the scope"; exit 1; }
docker compose "${F[@]}" restart flowhq >/dev/null; wait_healthy flowhq && ok "FLOW HQ healthy" || { bad "FLOW HQ did not return healthy"; exit 1; }

docker cp "$H4_FILE" "$(cid n8n):/tmp/4h.json" >/dev/null
# the live workflow's settings were chosen in the n8n editor (which runs are saved, and so on): carry them over, so the swap changes only the steps
docker exec -e G4="$G4_ID" "$(cid n8n)" sh -c 'n8n export:workflow --id="$G4" --output=/tmp/4g-live.json >/dev/null 2>&1 && node -e "
const fs = require(\"fs\"); const one = (f) => { const w = JSON.parse(fs.readFileSync(f, \"utf8\")); return Array.isArray(w) ? w[0] : w; };
const live = one(\"/tmp/4g-live.json\"); const next = one(\"/tmp/4h.json\"); next.settings = live.settings || next.settings;
fs.writeFileSync(\"/tmp/4h-merged.json\", JSON.stringify(next));
console.log(\"settings carried over: \" + Object.keys(next.settings).join(\", \"));
"' || { bad "could not read the live settings"; exit 1; }
docker exec "$(cid n8n)" n8n import:workflow --input=/tmp/4h-merged.json 2>&1 | tail -2
docker exec -u root "$(cid n8n)" rm -f /tmp/4h.json /tmp/4h-merged.json /tmp/4g-live.json
has_state "$H4_ID" 0 && ok "4H imported, inactive" || { bad "4H is not present as inactive"; exit 1; }
only_active "$G4_ID" && ok "4G is still the one active workflow" || { bad "active set changed during the import"; exit 1; }
back() { say "$1: switching back to 4G"; docker exec "$(cid n8n)" n8n unpublish:workflow --id="$H4_ID" 2>&1 | tail -1 || true; docker exec "$(cid n8n)" n8n publish:workflow --id="$G4_ID" 2>&1 | tail -1; docker compose "${F[@]}" up -d --no-deps --force-recreate n8n >/dev/null; wait_healthy n8n && say "back on 4G, n8n healthy" || say "n8n not healthy: see docs/runbooks.md"; }
say "unpublish 4G, publish 4H, recreate n8n once"
docker exec "$(cid n8n)" n8n unpublish:workflow --id="$G4_ID" 2>&1 | tail -1
docker exec "$(cid n8n)" n8n publish:workflow --id="$H4_ID" 2>&1 | tail -1
# a plain `up -d` does nothing when the configuration is unchanged, and the new workflow only loads on a restart
docker compose "${F[@]}" up -d --no-deps --force-recreate n8n >/dev/null
wait_healthy n8n || { back "n8n is not healthy"; exit 2; }
sleep 8
only_active "$H4_ID" && ok "4H is the ONE active workflow; 4G is inactive" || bad "active set is $(active_ids | grep '|1$' | tr '\n' ' ')"
docker logs --since 2m "$(cid n8n)" 2>&1 | grep -iE 'could not be activated|conflict' | head -3 | grep . && bad "n8n reported an activation problem" || ok "no activation errors in the n8n log"
[ "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$PUBLIC_N8N/healthz")" = 200 ] && ok "public /healthz 200" || bad "/healthz not 200"
v="$(curl -s -m 10 "$PUBLIC_N8N/webhook/whatsapp-inbound?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x" || true)"; echo "$v" | grep -qi 'verification failed' && ok "whatsapp-inbound webhook is live and refuses a wrong verify token" || bad "whatsapp-inbound answered: $(echo "$v" | cut -c1-80)"
[ "$(curl -s -o /dev/null -w '%{http_code}' -m 10 -X POST -H 'content-type: application/json' -d '{}' "$PUBLIC_N8N/webhook/website-lead")" = 403 ] && ok "website-lead refuses a request without the secret (403)" || bad "website-lead did not answer 403"
[ "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$PUBLIC_APP/api/booking/documents/outbox")" = 404 ] && ok "the send queue is not published on the internet" || bad "/api/booking/documents/outbox is public"
if [ "$FAILS" != 0 ]; then back "CHECKS FAILED"; exit 2; fi
say "4H IS LIVE. Rollback by hand: n8n unpublish:workflow --id=$H4_ID ; n8n publish:workflow --id=$G4_ID ; docker compose ... up -d --no-deps --force-recreate n8n"
