#!/bin/sh
# Downloads the Geofabrik Mongolia extract to pipeline/.cache/ (where
# pipeline/build_data.py looks for it) and checks its MD5 against the
# checksum Geofabrik publishes. Does nothing when the file already there
# matches the current checksum. When Geofabrik cannot be reached and an
# earlier extract is already there (CI restores the last one it cached), it
# warns and keeps that one: the data stay real, only older (meta.json
# carries the extract's date), and the deploy is not held up.
#
#   sh scripts/fetch-osm.sh [output-path]
set -eu

OUT="${1:-pipeline/.cache/mongolia-latest.osm.pbf}"
URL="${OSM_EXTRACT_URL:-https://download.geofabrik.de/asia/mongolia/mongolia-latest.osm.pbf}"
UA="zamch-ci/1"

md5_of() {
  if command -v md5sum >/dev/null 2>&1; then md5sum "$1" | cut -d' ' -f1; else md5 -q "$1"; fi
}

expected_md5() {
  curl -fsS --retry 5 --retry-delay 5 --retry-connrefused -A "$UA" "$URL.md5" | cut -d' ' -f1 | tr 'A-F' 'a-f'
}

# Geofabrik unreachable: keep an earlier extract if there is one, else fail.
keep_cached() {
  rm -f "$OUT.part"
  if [ -s "$OUT" ]; then
    echo "::warning::fetch-osm: $1; building from the cached extract ($(wc -c < "$OUT" | tr -d ' ') bytes, md5 $(md5_of "$OUT"))" >&2
    exit 0
  fi
  echo "fetch-osm: $1, and no cached extract at $OUT" >&2
  exit 1
}

mkdir -p "$(dirname "$OUT")"
expected="$(expected_md5 || true)"
case "$expected" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;;
  *) keep_cached "no valid checksum at $URL.md5" ;;
esac

if [ -s "$OUT" ] && [ "$(md5_of "$OUT")" = "$expected" ]; then
  echo "fetch-osm: $OUT is current ($expected)"
  exit 0
fi

# "-latest" redirects to the dated file, sometimes via plain http; resolve it
# and fetch the dated file over https (the checksum came over https too).
resolve_url() {
  loc="$(curl -fsSI --retry 5 --retry-connrefused -A "$UA" "$URL" | tr -d '\r' | awk 'tolower($1) == "location:" { print $2 }' | tail -n 1)"
  case "$loc" in
    http://*) echo "https://${loc#http://}" ;;
    https://*) echo "$loc" ;;
    *) echo "$URL" ;;
  esac
}

tmp="$OUT.part"
attempt=1
while :; do
  resolved="$(resolve_url)"
  echo "fetch-osm: downloading $resolved (attempt $attempt)"
  curl -fsSL --proto '=https' --retry 5 --retry-delay 10 --retry-connrefused -A "$UA" -o "$tmp" "$resolved" || keep_cached "download failed"
  got="$(md5_of "$tmp")"
  if [ "$got" = "$expected" ]; then
    mv "$tmp" "$OUT"
    echo "fetch-osm: $OUT $(wc -c < "$OUT" | tr -d ' ') bytes, md5 $got"
    exit 0
  fi
  # Geofabrik may have published a new extract between the two requests.
  if [ "$attempt" -ge 2 ]; then
    rm -f "$tmp"
    echo "fetch-osm: checksum mismatch (expected $expected, got $got)" >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  expected="$(expected_md5)"
done
