# Data, storage, and privacy

This page distinguishes read-only system inputs from the small set of persistent values NetPulse writes. It reflects `extension.js`, `prefs.js`, the `lib/` modules, and the GSettings schema.

## Data flow at a glance

| Data | Source | Access | Persisted by NetPulse? |
| --- | --- | --- | --- |
| Active interfaces, device state, addresses, gateways, interface names | NetworkManager over its local GObject API | Read-only observation | No; current results are in memory. |
| Receive/transmit byte counters | `/proc/net/dev` | Read-only kernel counters | Only derived hourly totals when history is enabled. |
| Default routes for fallback sampling | `/proc/net/route`, `/proc/net/ipv6_route` | Read-only route tables | No. |
| Preferences and current outage start | GSettings schema `org.gnome.shell.extensions.netpulse` | Read/write through GSettings | Yes, in the user's desktop settings backend. |
| Hourly traffic totals | `~/.local/share/netpulse/traffic-history.csv` (or `$XDG_DATA_HOME/netpulse/traffic-history.csv`) | Read/write only when history is enabled; preferences can read saved history while disabled | Yes, local CSV. |
| Selected alert sound paths | User-selected paths and configured default | Read-only file checks and playback | Paths are saved in GSettings; audio file contents are not copied. |
| Speed-test traffic | User-configured HTTP(S) URLs (download and upload) and the internet host (ping) | `curl`/`ping` subprocesses, only after the user starts a test | The downloaded bytes are discarded (`/dev/null`). |
| Speed-test results | Measured by the test | Appended after each finished test (if enabled) | Yes: `~/.local/share/netpulse/speed-history.jsonl`. |
| Speed-test upload payload | 8 MB of zero bytes | Created once, read by `curl` | `~/.cache/netpulse-upload.bin`. |
| Network probe results | Runtime operations | In-memory only, apart from outage start in GSettings | No durable result log. |

## Read-only system inputs

### NetworkManager

The extension reads devices, their activated state, interface names, assigned addresses, and gateway information. It listens for device changes to refresh the display and selector. Disconnected devices, loopback, and devices without a usable assigned address do not become monitored links.

NetPulse does **not** call NetworkManager to connect, disconnect, activate, deactivate, or rewrite a connection profile. The interface drawer is informational and contains no connection-changing action.

### Linux procfs

- `/proc/net/dev`: byte counters for network interfaces. The loopback interface is ignored. The extension computes deltas between samples; it does not write to procfs.
- `/proc/net/route` and `/proc/net/ipv6_route`: read only when NetworkManager is unavailable and traffic sampling needs an interface set. They are used to identify active default routes with the best metric for each address family.

These files are kernel-provided, process-local views; NetPulse does not copy their raw contents into its history file.

### Sound files

For a custom sound, NetPulse checks that the chosen path exists, is a readable regular file, then asks GNOME's sound player to play it. It does not edit, move, upload, or bundle that file. If a configured custom file cannot be used, it tries the default sound, then GNOME's `complete` theme sound.

## Persistent writes

### GSettings

Settings are stored under schema ID `org.gnome.shell.extensions.netpulse` at `/org/gnome/shell/extensions/netpulse/` via GNOME's selected settings backend. This includes visual preferences and operational settings, plus `offline-since` and the last malformed-history-row count. NetPulse does not implement encryption or a separate settings database; the storage behavior is that of the user's desktop GSettings backend.

Enabling the extension can migrate legacy position values (`left`, `center`, `right`) to current anchor values. This is a GSettings write. The Preferences reset action resets every schema key to its schema default after explicit confirmation.

### Speed test history

When **Save speed test results** is on (the default), each finished test appends one JSON line per tested link (time, interface, download/upload in Mb/s, latency, jitter) to `~/.local/share/netpulse/speed-history.jsonl`. Entries older than the retention period are dropped and the file is capped at 1000 entries; unreadable lines are skipped. Nothing is uploaded. Delete the file (or use **Clear…** on the Speed test page) to remove it. Resetting GSettings does not erase it. The 8 MB upload payload cache `~/.cache/netpulse-upload.bin` can be deleted at any time; it is recreated on the next test.

### Traffic history CSV

History is disabled by default. When enabled, NetPulse creates the parent directory if needed and replaces the CSV contents with retained hourly buckets. It writes at most once per minute during recording and flushes on extension shutdown. If history is disabled, periodic writes stop; existing data remains on disk and can still be displayed in Preferences. Changing retention or timezone while recording can cause the retained/normalized file to be rewritten.

The CSV has a header and one row per local-clock-hour bucket:

```csv
hour_start_epoch,inbound_bytes,outbound_bytes
2026-11-30T12:00:00.000Z,123456,7890
```

The row timestamp is serialized as Unix epoch seconds (older ISO UTC files are still readable) corresponding to the selected timezone's hour start. The byte columns are rounded totals, not raw packets or hostnames. Malformed rows are skipped, counted in the History page, logged, and valid rows remain usable. Unsupported or unreadable file errors are logged; the extension does not silently substitute traffic from an untrusted source.

The history file is not automatically removed when tracking is turned off, when the extension is disabled, or when it is uninstalled. Delete `~/.local/share/netpulse/traffic-history.csv` yourself if you want to remove recorded totals. Resetting GSettings does not erase that file.

## Outbound network activity

Periodic monitoring makes TCP connection attempts to configured internet targets and (by default) discovered interface gateways. These requests carry no NetPulse account or application payload; they are reachability checks against the chosen host and port. The remote endpoint and the local network may still observe a connection attempt and its source network address as part of ordinary TCP operation.

The optional speed test pings the internet host and runs `curl` to download from the configured URL (falling back to `proof.ovh.net` if refused) and to POST an 8 MB file to the upload URL, bound to the chosen interface. No test runs until the user activates the speed control. The endpoints can observe the requests and normal connection metadata. Choose endpoints you trust, especially on metered connections (a full test can transfer well over 100 MB). Downloaded bytes are discarded; only the measured results are saved to the speed history.

## Data NetPulse does not collect

There is no analytics, telemetry upload, remote account, or central history service in this codebase. NetPulse does not store packet contents, browsing destinations, DNS query history, or raw network traffic. Its CSV stores hourly inbound/outbound byte totals only; GSettings stores the chosen configuration and outage timestamp; the speed history stores per-test speed numbers only.
