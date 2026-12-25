#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT"

# Without a system Node, use the runtime bundled with VS Code (or set NODE_BIN).
if ! command -v node >/dev/null 2>&1; then
    NODE_BIN="${NODE_BIN:-/snap/code/current/usr/share/code/code}"
    [[ -x "$NODE_BIN" ]] || { echo "Node 18 or later is required (or set NODE_BIN)." >&2; exit 1; }
    node() { ELECTRON_RUN_AS_NODE=1 "$NODE_BIN" "$@"; }
fi
if ! command -v npm >/dev/null 2>&1; then
    npm() { node test/run.js; }
fi

npm test
node --input-type=module --check < extension.js
node --input-type=module --check < prefs.js
GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$ROOT/schemas" gjs -m test/gjs-smoke.js
glib-compile-schemas --strict schemas
./scripts/package.sh
unzip -t dist/netpulse@n-jangra.github.io.shell-extension.zip

INSTALL_ROOT="$(mktemp -d)"
PACKAGE_ROOT="$(mktemp -d)"
PACKAGE_CACHE="$(mktemp -d)"
PACKAGE_CONFIG="$(mktemp -d)"
LEGACY_SCHEMA_ROOT="$(mktemp -d)"
trap 'rm -rf "$INSTALL_ROOT" "$PACKAGE_ROOT" "$PACKAGE_CACHE" "$PACKAGE_CONFIG" "$LEGACY_SCHEMA_ROOT"' EXIT
XDG_DATA_HOME="$INSTALL_ROOT" GSETTINGS_BACKEND=memory ./scripts/install.sh
INSTALLED_EXTENSION="$INSTALL_ROOT/gnome-shell/extensions/netpulse@n-jangra.github.io"
for required in metadata.json extension.js prefs.js stylesheet.css monitoring.js traffic.js sounds.js speedhistory.js schemas/gschemas.compiled; do
    if [[ ! -f "$INSTALLED_EXTENSION/$required" ]]; then
        echo "Direct install is missing $required" >&2
        exit 1
    fi
done
GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$INSTALLED_EXTENSION/schemas" \
    gsettings get org.gnome.shell.extensions.netpulse history-invalid-rows >/dev/null

PACKAGED_EXTENSION="$PACKAGE_ROOT/gnome-shell/extensions/netpulse@n-jangra.github.io"
mkdir -p "$PACKAGED_EXTENSION/schemas" "$LEGACY_SCHEMA_ROOT/schemas"
cp "$ROOT/metadata.json" "$PACKAGED_EXTENSION/metadata.json"
sed '/<key name="history-invalid-rows"/d' \
    "$ROOT/schemas/org.gnome.shell.extensions.netpulse.gschema.xml" \
    > "$LEGACY_SCHEMA_ROOT/schemas/org.gnome.shell.extensions.netpulse.gschema.xml"
glib-compile-schemas --strict "$LEGACY_SCHEMA_ROOT/schemas"
cp "$LEGACY_SCHEMA_ROOT/schemas/gschemas.compiled" "$PACKAGED_EXTENSION/schemas/gschemas.compiled"
XDG_DATA_HOME="$PACKAGE_ROOT" XDG_CACHE_HOME="$PACKAGE_CACHE" XDG_CONFIG_HOME="$PACKAGE_CONFIG" GSETTINGS_BACKEND=memory \
    gnome-extensions install --force "$ROOT/dist/netpulse@n-jangra.github.io.shell-extension.zip"
for required in metadata.json extension.js prefs.js stylesheet.css monitoring.js traffic.js sounds.js speedhistory.js schemas/gschemas.compiled; do
    if [[ ! -f "$PACKAGED_EXTENSION/$required" ]]; then
        echo "GNOME ZIP install is missing $required" >&2
        exit 1
    fi
done
GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$PACKAGED_EXTENSION/schemas" \
    gsettings get org.gnome.shell.extensions.netpulse history-invalid-rows >/dev/null
