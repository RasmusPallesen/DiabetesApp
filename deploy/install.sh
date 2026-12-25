#!/usr/bin/env bash
# Installerer eller opdaterer appen på serveren. Kør som root fra repoets mappe:
#   bash deploy/install.sh          opdatér, og behold tilstanden
#   bash deploy/install.sh test     testtilstand: egen nøgle og database, ingen Dexcom
#   bash deploy/install.sh drift    rigtig drift
#
# - spørger efter adgangskoder første gang og gemmer dem kun i .env på serveren
# - starter appen i Docker på 127.0.0.1:3070
# - tilføjer /etc/caddy/conf.d/diabetes.caddy og genindlæser Caddy
# Andre sites i Caddy ændres ikke. Afviser Caddy opsætningen, rulles den tilbage.
set -euo pipefail

DOMAIN="${DOMAIN:-diabetes.hookup.dk}"
HOST_PORT="${HOST_PORT:-3070}"
CADDY_DIR="${CADDY_DIR:-/etc/caddy}"
CADDYFILE="$CADDY_DIR/Caddyfile"
SITE="$CADDY_DIR/conf.d/diabetes.caddy"
MODE="${1:-}"
IMPORT="import $CADDY_DIR/conf.d/*.caddy"

die() { echo "FEJL: $*" >&2; exit 1; }
case "$MODE" in ""|test|drift) ;; *) die "ukendt tilstand: $MODE (brug test eller drift)" ;; esac
cd "$(dirname "$0")/.."
[ "$(id -u)" -eq 0 ] || die "kør som root"
docker compose version >/dev/null 2>&1 || die "docker compose mangler"
command -v caddy >/dev/null || die "Caddy mangler"
[ -f "$CADDYFILE" ] || die "$CADDYFILE findes ikke"

ask() { # navn, tekst, standardværdi, skjult
  local value
  if [ "${4:-}" = hidden ]; then read -r -s -p "$2: " value; echo; else read -r -p "$2${3:+ [$3]}: " value; fi
  value="${value:-${3:-}}"
  case "$value" in *\'*) die "$1 må ikke indeholde tegnet '" ;; esac
  printf -v "$1" '%s' "$value"
}

new_secret() { od -An -N10 -tx1 /dev/urandom | tr -d ' \n'; }

if [ -f .env ]; then
  # Den første udgave læste fra Nightscout og havde ingen nøgle til Loop.
  grep -q '^LOOP_SECRET=.' .env || printf "\nLOOP_SECRET='%s'\n" "$(new_secret)" >> .env
else
  ask APP_PASSWORD "Vælg en adgangskode til appen (mindst 12 tegn)" "" hidden
  [ "${#APP_PASSWORD}" -ge 12 ] || die "adgangskoden skal være på mindst 12 tegn"
  ask APP_TITLE "Navn øverst i appen" "Glukose"
  LOOP_SECRET="$(new_secret)"
  ask DEXCOM_USERNAME "Dexcom-brugernavn (tom for kun at bruge Loop)" ""
  DEXCOM_PASSWORD=""
  [ -z "$DEXCOM_USERNAME" ] || ask DEXCOM_PASSWORD "Dexcom-adgangskode" "" hidden
  (
    umask 077
    for name in APP_PASSWORD APP_TITLE LOOP_SECRET DEXCOM_USERNAME DEXCOM_PASSWORD; do
      printf "%s='%s'\n" "$name" "${!name}"
    done > .env
  )
  echo "Gemt i $(pwd)/.env"
fi

setting() { sed -n "s/^$1='\(.*\)'$/\1/p" .env | tail -1; }
change() { # navn, værdi
  local rest
  rest="$(grep -v "^$1=" .env || true)"
  (umask 077; printf "%s\n%s='%s'\n" "$rest" "$1" "$2" > .env.ny)
  mv .env.ny .env
}
if [ "$MODE" = test ]; then
  if [ -z "$(setting LOOP_TEST_SECRET)" ]; then
    # Test-telefonen beholder den nøgle, den måske allerede bruger. Driften får en ny, ubrugt nøgle.
    change LOOP_TEST_SECRET "$(setting LOOP_SECRET)"
    change LOOP_SECRET "$(new_secret)"
  fi
  change TEST_MODE 1
elif [ "$MODE" = drift ]; then
  change TEST_MODE 0
fi
if [ "$(setting TEST_MODE)" = 1 ]; then key=LOOP_TEST_SECRET; name="test-Loop"; else key=LOOP_SECRET; name="den rigtige Loop"; fi

HOST_PORT="$HOST_PORT" docker compose up -d --build
for _ in $(seq 20); do
  curl -fsS "http://127.0.0.1:$HOST_PORT/healthz" >/dev/null 2>&1 && ready=1 && break
  sleep 1
done
[ -n "${ready:-}" ] || { docker compose logs --tail 20; die "appen svarer ikke"; }

mkdir -p "$CADDY_DIR/conf.d"
backup="$(mktemp -d)"
cp "$CADDYFILE" "$backup/Caddyfile"
[ ! -f "$SITE" ] || cp "$SITE" "$backup/site"
cat > "$SITE" <<EOF
$DOMAIN {
	encode gzip
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:$HOST_PORT
}
EOF
grep -qF "$IMPORT" "$CADDYFILE" || printf '\n%s\n' "$IMPORT" >> "$CADDYFILE"
if ! caddy validate --config "$CADDYFILE" >"$backup/log" 2>&1; then
  cat "$backup/log" >&2
  cp "$backup/Caddyfile" "$CADDYFILE"
  if [ -f "$backup/site" ]; then cp "$backup/site" "$SITE"; else rm -f "$SITE"; fi
  die "Caddy afviste opsætningen. De tidligere filer er lagt tilbage"
fi
systemctl reload caddy
rm -rf "$backup"
echo
echo "Færdig: https://$DOMAIN"
echo
echo "Skriv dette i $name under Services > Nightscout:"
echo "  Site URL:   https://$DOMAIN"
echo "  API Secret: $(setting "$key")"
