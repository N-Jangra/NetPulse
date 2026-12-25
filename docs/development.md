# Development, installation, and validation

## Repository layout

| Path | Role |
| --- | --- |
| `extension.js`, `prefs.js` | GNOME Shell extension and preferences window. |
| `lib/monitoring.js`, `lib/traffic.js`, `lib/speedhistory.js`, `lib/sounds.js` | Logic modules that can be exercised independently of Shell UI. |
| `schemas/*.xml` | GSettings schema source. |
| `stylesheet.base.css` | Canonical stylesheet source. |
| `stylesheet.css` | Generated runtime stylesheet; regenerate with `python3 scripts/gen_skin.py`. |
| `scripts/package.sh` | Creates `dist/netpulse@n-jangra.github.io.shell-extension.zip`. |
| `scripts/install.sh` | Copies source files and compiles the schema into the user extension directory. |
| `test/` | Node regression suite, GJS smoke helpers, and manual Shell test guide. |
| `docs/` | Detailed product and implementation documentation. |

## Build and install

### Package a ZIP

```sh
./scripts/package.sh
gnome-extensions install --force dist/netpulse@n-jangra.github.io.shell-extension.zip
```

The package script regenerates the stylesheet, stages runtime modules/schema, invokes `gnome-extensions pack`, and verifies required files are in the archive. The full check also verifies ZIP integrity.

### Install directly from the checkout

```sh
./scripts/install.sh
```

The direct installer copies runtime files to `${XDG_DATA_HOME:-~/.local/share}/gnome-shell/extensions/netpulse@n-jangra.github.io` and compiles the schema there. A checkout install and a ZIP install are separate copies; source edits do not update an installed copy automatically.

After install/update, restart or reload GNOME Shell so it loads new code. On X11 use **Alt+F2**, type `r`, press Enter; on Wayland log out and back in. Then enable using Extensions or:

```sh
gnome-extensions enable netpulse@n-jangra.github.io
```

## Validation commands

```sh
npm test          # Node regression suite, no GNOME Shell/network required
npm run check     # full build, syntax, schema, package, and isolated install checks
npm run shell-smoke # optional real GNOME Shell UI/layout check
```

`npm run check` invokes `scripts/check.sh`; it runs the Node tests, syntax checks for extension/preferences, GJS helper smoke checks, strict GSettings schema compilation, packaging, ZIP integrity, and isolated package/direct installs in temporary data directories. It can replace the generated `dist/netpulse@n-jangra.github.io.shell-extension.zip` artifact.

The optional shell smoke test runs a headless Shell in an isolated profile. It checks actual menu sizing, themes, position anchors, loading/speed-test layout, and key interaction state. It does not change the current GNOME profile or make a real speed-test request. Detailed scenarios are in [test/README.md](../test/README.md).

## Debugging

Watch Shell output while enabling or exercising the extension:

```sh
journalctl -f -o cat /usr/bin/gnome-shell
```

The journal is where probe-independent runtime errors, CSV I/O failures, malformed-history warnings, and speed-test failures are reported. History read/write failures are logged without flooding repeated identical errors. Traffic sampling errors also avoid repeated logs until a successful read resets the guard.

For UI behavior, use `npm run shell-smoke` where a compatible headless Shell and its tools are installed. For pure algorithms and data contracts, add or update tests under `test/` and run `npm test`.

## Compatibility and release notes

`metadata.json` currently declares GNOME Shell 45, 46 and 50. It has no `version` key, because extensions.gnome.org sets it. Runtime packaging intentionally includes only the entry points, generated stylesheet, module copies, schema source, metadata, and the licence; repository docs/tests/scripts are not part of the extension ZIP.

When changing persistent settings, update the XML schema, preferences, reset expectations, tests, and the [Preferences reference](preferences.md). When changing data access or retention, update [Data, storage, and privacy](data-and-storage.md) and [Traffic rates and history](traffic-history.md). Keep `stylesheet.css` generated from `stylesheet.base.css` rather than editing the generated output alone.
