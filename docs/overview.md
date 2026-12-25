# Overview and requirements

## What NetPulse does

NetPulse is a GNOME Shell extension that observes active network links and presents connection state, TCP connection latency, optional live traffic rates, optional hourly traffic history, and an on-demand speed test (latency, download, upload) with optional saved results. It runs inside the GNOME Shell process and does not require a daemon, account, cloud service, or monitoring server.

The extension has three user-facing parts:

1. **Top bar indicator** — status dot and/or label, optional best internet latency, and optional traffic rates. The indicator can be placed at five panel anchors.
2. **Quick menu** — traffic pill (opens the Data usage view), active interface rows with tap-to-open read-only details, and the speed test pill with its dial results.
3. **Preferences** — theme, top bar, traffic history, speed test (style, unit, servers, history), network checks, alert behavior, and About/reset controls.

The menu offers two visual themes: Ubuntu Yaru and GNOME Adwaita. Either can follow the system color scheme or use an explicit light/dark scheme.

## Supported environment

- GNOME Shell 45, 46 or 50, using the ES-module extension API (declared by `metadata.json`).
- NetworkManager through GObject introspection (`NM`) for active device, address, and gateway information. If NM is unavailable, route-based traffic sampling still has a Linux `/proc` fallback; interface monitoring itself depends on NM.
- Linux `/proc/net/dev` for byte counters; `/proc/net/route` and `/proc/net/ipv6_route` are consulted only for the no-NM traffic fallback.
- GNOME Shell JavaScript bindings used by the implementation: Gio, GLib, GObject, St, Clutter, Pango, Soup 3, Shell UI modules, and GSettings.
- The `curl` and `ping` commands (iputils) for the speed test; both are part of standard Ubuntu/GNOME installs.
- The preferences window uses GTK 4 / libadwaita, GTK, NM, and PangoCairo bindings.

For building and validating from source, use Node.js 18 or newer, `gjs`, `glib-compile-schemas`, GNOME Shell extension tooling (`gnome-extensions`), and `unzip`. The direct installer and full check script require schema compilation; the ZIP packager requires `gnome-extensions pack`.

## Runtime model

When enabled, NetPulse initializes settings and theme, creates the panel indicator, starts an immediate network check, and schedules periodic checks. Monitoring continues while the menu is closed. Traffic counter sampling is started only when live traffic display or history recording needs it. The offline-duration display timer exists only while the menu is open.

When disabled or the Shell session ends, the extension stops its timers, cancels outstanding probes and HTTP requests, stops active sound playback, disconnects settings and NetworkManager handlers, flushes enabled history, and destroys its UI actors. It does not install or start a background service.

Most UI and session state (latest results, per-endpoint failure counts, counter snapshots, current speed-test state, which interface or history view is open) exists only in memory. Finished speed tests are appended to a local history file. The current offline start time is persisted in GSettings so an outage can be recognized across extension restarts.

## Main source modules

| Path | Responsibility |
| --- | --- |
| `extension.js` | GNOME Shell entry point, indicator/menu, monitoring orchestration, alerts, traffic lifecycle, history I/O, and the speed test (commands, live dial, history saving). |
| `prefs.js` | Preferences pages and controls, history reader/view, native sound file selection, and reset action. |
| `lib/monitoring.js` | Pure monitoring decisions: active interfaces, aggregate states, latency choice, alert policy, thresholds, and speed source selection. |
| `lib/traffic.js` | Pure traffic parsing/rates/formatting, route selection, retention, timezone grouping, CSV parsing/serialization, speed unit conversion, and speed error text. |
| `lib/speedhistory.js` | Pure speed-history parsing, pruning and serialization. |
| `lib/sounds.js` | Pure sound-path candidate selection. Actual file access and audio playback are in `extension.js`. |
| `schemas/org.gnome.shell.extensions.netpulse.gschema.xml` | Persistent preference names, types, defaults, ranges, and allowed choices. |
| `stylesheet.base.css`, `scripts/gen_skin.py` | Canonical and generated extension stylesheet. `stylesheet.css` is generated for packaging/runtime. |

## Requirements and limits

NetPulse checks reachability by opening TCP connections; it does not use ICMP ping. A positive result means the configured host and port accepted a TCP connection from that link. A negative result can reflect routing, filtering, server policy, or transient delay as well as a full outage.

The speed test uses four parallel streams per direction against public test servers. It can be affected by the endpoint, server load, other traffic on the link, and metering. See [Network monitoring](monitoring.md) and [Speed tests and sounds](speed-and-alerts.md) for details.
