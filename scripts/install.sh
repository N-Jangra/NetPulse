#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
python3 "$ROOT/scripts/gen_skin.py"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/netpulse@n-jangra.github.io"
mkdir -p "$DEST"
cp "$ROOT/metadata.json" "$ROOT/extension.js" "$ROOT/prefs.js" "$ROOT/stylesheet.css" "$ROOT/LICENSE" "$DEST/"
cp "$ROOT/lib/monitoring.js" "$DEST/monitoring.js"
cp "$ROOT/lib/traffic.js" "$DEST/traffic.js"
cp "$ROOT/lib/sounds.js" "$DEST/sounds.js"
cp "$ROOT/lib/speedhistory.js" "$DEST/speedhistory.js"
rm -rf "$DEST/schemas"
mkdir -p "$DEST/schemas"
cp "$ROOT/schemas/org.gnome.shell.extensions.netpulse.gschema.xml" "$DEST/schemas/"
glib-compile-schemas --strict "$DEST/schemas"
echo "Installed NetPulse to $DEST"
if [[ "${XDG_SESSION_TYPE:-}" == "x11" ]]; then
    echo "Restart GNOME Shell to load the copied files (Alt+F2, type r, press Enter)."
else
    echo "Log out and back in once so GNOME Shell discovers/reloads the copied files."
fi
echo "Then enable it in Extensions, or run: gnome-extensions enable netpulse@n-jangra.github.io"
