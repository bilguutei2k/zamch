#!/bin/sh
# Build public/data/* from OpenStreetMap (`npm run data`).
#
# Creates pipeline/.venv on first use, installs requirements.txt (binary wheels only),
# runs build_data.py (downloads the Geofabrik extract when pipeline/.cache has none),
# then validate.py, which writes pipeline/REPORT.md and fails on a broken graph or a
# file over budget. Arguments go to build_data.py, e.g. `sh pipeline/run.sh --refresh`.
# PYTHON selects the interpreter used to create the venv (default python3, >= 3.12).
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
VENV="$HERE/.venv"
PYTHON="${PYTHON:-python3}"

if [ ! -x "$VENV/bin/python" ]; then
  echo "[data] creating $VENV with $("$PYTHON" --version 2>&1)"
  "$PYTHON" -m venv "$VENV"
fi

STAMP="$VENV/.requirements.sha256"
WANT=$("$VENV/bin/python" -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$HERE/requirements.txt")
if [ ! -f "$STAMP" ] || [ "$(cat "$STAMP")" != "$WANT" ]; then
  echo "[data] installing $HERE/requirements.txt"
  "$VENV/bin/python" -m pip install --disable-pip-version-check --quiet --only-binary=:all: -r "$HERE/requirements.txt"
  echo "$WANT" > "$STAMP"
fi

"$VENV/bin/python" "$HERE/build_data.py" "$@"
"$VENV/bin/python" "$HERE/validate.py"
