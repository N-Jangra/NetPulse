#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
python3 "$ROOT/scripts/gen_skin.py"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/schemas" "$ROOT/dist"
cp "$ROOT/metadata.json" "$ROOT/extension.js" "$ROOT/prefs.js" "$ROOT/stylesheet.css" "$ROOT/LICENSE" "$STAGE/"
cp "$ROOT/lib/monitoring.js" "$STAGE/monitoring.js"
cp "$ROOT/lib/traffic.js" "$STAGE/traffic.js"
cp "$ROOT/lib/sounds.js" "$STAGE/sounds.js"
cp "$ROOT/lib/speedhistory.js" "$STAGE/speedhistory.js"
cp "$ROOT/schemas/org.gnome.shell.extensions.netpulse.gschema.xml" "$STAGE/schemas/"
gnome-extensions pack --force --extra-source="$STAGE/LICENSE" --extra-source="$STAGE/monitoring.js" --extra-source="$STAGE/traffic.js" --extra-source="$STAGE/sounds.js" --extra-source="$STAGE/speedhistory.js" --out-dir="$ROOT/dist" "$STAGE"
python3 - "$ROOT/dist/netpulse@n-jangra.github.io.shell-extension.zip" <<'PY'
from sys import argv
from zipfile import ZipFile

required = {
    'metadata.json',
    'LICENSE',
    'extension.js',
    'monitoring.js',
    'traffic.js',
    'sounds.js',
    'speedhistory.js',
    'prefs.js',
    'stylesheet.css',
    'schemas/org.gnome.shell.extensions.netpulse.gschema.xml',
}
with ZipFile(argv[1]) as archive:
    missing = required.difference(archive.namelist())
if missing:
    raise SystemExit(f"Extension package is missing required files: {', '.join(sorted(missing))}")
PY
echo "Created dist/netpulse@n-jangra.github.io.shell-extension.zip"
if [[ "${XDG_SESSION_TYPE:-}" == "x11" ]]; then
    echo "After installing or updating, restart GNOME Shell to load the package (Alt+F2, type r, press Enter)."
else
    echo "After installing or updating, log out and back in to load the package."
fi
