#!/usr/bin/env bash
# Turns on "Continue with Google" for FLOW HQ. Run ON THE SERVER, in your own terminal:
#     ssh -t deploy@<server> bash GKP-Final-Build/scripts/set-google-login.sh
# Press Enter at the first question to reuse the Google key the Grist CRM already uses, or paste a new one.
# The key is written to flowhq/.env (mode 600, never committed) and is never printed.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f flowhq/.env ] || { echo "flowhq/.env not found" >&2; exit 1; }

# a value may be followed by a comment (KEY=value   # note), which is not part of it
val() { grep -E "^$2=" "$1" | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/[[:space:]][[:space:]]*#.*$//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//'; }
domain="$(val .env FLOWHQ_DOMAIN)"
[ -n "$domain" ] || { echo "FLOWHQ_DOMAIN is not set in .env" >&2; exit 1; }

echo "In Google Cloud Console, the OAuth client you use must list this redirect address:"
echo "    https://$domain/api/auth/google/callback"
echo
read -r -p "Client ID (press Enter to reuse the Grist key): " id
if [ -z "$id" ]; then
  id="$(val .env GOOGLE_CLIENT_ID)"; secret="$(val .env GOOGLE_CLIENT_SECRET)"
else
  read -r -s -p "Client secret (hidden while you paste): " secret; echo
fi
[ -n "$id" ] && [ -n "$secret" ] || { echo "No client ID or secret: nothing changed" >&2; exit 1; }

tmp="$(mktemp flowhq/.env.XXXXXX)"
chmod 600 "$tmp"
grep -vE '^FLOWHQ_GOOGLE_CLIENT_(ID|SECRET)=' flowhq/.env > "$tmp" || true
[ -z "$(tail -c1 "$tmp")" ] || echo >> "$tmp"
printf 'FLOWHQ_GOOGLE_CLIENT_ID=%s\nFLOWHQ_GOOGLE_CLIENT_SECRET=%s\n' "$id" "$secret" >> "$tmp"
cp -p flowhq/.env flowhq/.env.before-google
mv "$tmp" flowhq/.env

echo "Saved. Restarting FLOW HQ..."
docker compose -f docker-compose.yml -f flowhq/deploy/docker-compose.flowhq.yml up -d --no-deps flowhq < /dev/null
for _ in $(seq 1 60); do
  state="$(docker inspect -f '{{.State.Health.Status}}' gkp-final-build-flowhq-1 2>/dev/null || true)"
  [ "$state" = healthy ] && break
  sleep 2
done
echo "FLOW HQ: $state"
echo "Open https://$domain/login : you should see 'Continue with Google'."
