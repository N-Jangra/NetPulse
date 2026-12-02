# Speed tests and sounds

## On-demand speed test

The speed test does not run in the background. It measures **latency, download and upload** for each tested link. It needs the `curl` and `ping` commands (both ship with standard Ubuntu/GNOME installs).

### Choosing what to test

Tapping the speed pill asks what to test, and picking a target starts the test immediately (no separate confirm step):

- **Auto** — the online link with the best measured internet latency.
- **One interface** (for example `enp8s0` or `wlp9s0`) — that link only.
- **All** — every online link, one after another (never in parallel, so links do not compete).

With fewer than two online links the pill runs the test directly. The last choice is remembered (`speed-test-interface`). A chosen link that has no internet reports "`<iface>` has no internet" instead of silently falling back.

### What is measured

Each link runs three phases in order:

1. **Latency** — five `ping -I <iface>` replies to the internet host; shows the average and the jitter (mdev).
2. **Download** — four parallel `curl --interface <iface>` streams, each capped at 10 seconds. The speed is `total bytes × 8 ÷ elapsed ÷ 1,000,000`.
3. **Upload** — four parallel `curl --interface <iface> --data-binary @file` POSTs of an 8 MB file, each capped at 8 seconds.

`--interface` / `ping -I` bind to the network **device** (`SO_BINDTODEVICE`), so traffic really leaves the chosen link. Binding only a source IP is not enough when several default routes exist (for example Ethernet plus a phone hotspot): the packet would still leave through the best-metric route with the wrong source address and be dropped. A phase that fails does not stop the others; its error is shown, and the other numbers are still reported. Only one test runs at a time.

### Download servers and fallback

The default download URL is `https://speed.cloudflare.com/__down?bytes=50000000` (Cloudflare refuses requests of about 100 MB and larger with HTTP 403). If the configured server answers with an error such as HTTP 429 (busy), 403 or 5xx, NetPulse automatically retries with `https://proof.ovh.net/files/100Mb.dat`. The upload endpoint defaults to `https://speed.cloudflare.com/__up` and is configurable; it has no fallback.

### Live progress and the dial

While a test runs, the pill reads **Running speed test…** with `<iface> · <phase> (<percent>%)` underneath, the refresh cap spins, and the progress fill follows the elapsed time across all phases and links. The dial moves **live**: every ~190 ms NetPulse reads the byte counters of the tested interface from `/proc/net/dev` and eases the needle toward the measured rate (receive bytes during download, transmit bytes during upload). Because those are whole-interface counters, other traffic on the same link during the test also shows up on the dial. The final reported numbers come from `curl`, not from the live counters.

### Result styles

Choose the style in **Preferences → Speed test → Appearance**:

- **Arc** — a 260° arc with outer ticks (0, 1, 5, 10, 20, 50, 100+), thumb, split integer/decimal readout, direction arrow and status text, with Download and Upload columns below.
- **Dial** — a gauge with a needle, tick labels (0–1000), readout and Download/Upload columns.
- **Compact** — Download, Upload and Ping numbers per link.

Every style shows the link name with its ping (green under 40 ms, yellow up to 100 ms, red above). With **All**, each link also gets a row (`↓ ↑ ms`); clicking a row shows that link on the dial. The dial colors, panel and chips follow the Yaru/Adwaita theme and the dark/light scheme.

### Units

Results are measured in megabits per second and displayed in the unit chosen by **Speed unit**: Automatic, Mb/s, MB/s, Gb/s, GB/s, Kb/s or KB/s. Automatic switches to Gb/s at 1000 Mb/s and above and to Kb/s below 1 Mb/s; the dial and the Download/Upload columns use Mb/s in Automatic. Dial tick labels are converted to the selected unit.

### Results are not kept in the popup

A speed test is a point-in-time measurement, so the popup clears its result when it closes (a test still running keeps going). Finished results are saved separately to the speed history file described below.

## Speed test history

Finished tests are appended to `~/.local/share/netpulse/speed-history.jsonl` (or `$XDG_DATA_HOME/netpulse/…`), one JSON object per line:

```json
{"time":1764680000000,"iface":"enp8s0","down":34.9,"up":35.3,"latency":14.6,"jitter":0.4}
```

`down`/`up` are Mb/s, `latency`/`jitter` are milliseconds, `time` is epoch milliseconds. Saving is on by default (`speed-history-enabled`), kept for `speed-history-retention-days` (default 90, 1–365) and capped at 1000 entries; unreadable lines are skipped. **Preferences → Speed test → Recent tests** lists the latest 50 results (in your chosen unit) and has Refresh and Clear… actions. Parsing and pruning live in `lib/speedhistory.js`.

## Speed-test failures

Invalid or non-HTTP(S) URLs, unreachable hosts, timeouts, empty responses and unsuccessful HTTP statuses produce a compact error. Status-specific messages exist for 401/403, 404, 429 and 5xx. The download URL and upload URL are controlled by the user's preferences, not by NetPulse.

## Alert sounds

Sound configuration is in **Preferences → Alerts**. There is a default sound path and optional separate files for internet loss and recovery. At playback, NetPulse checks each candidate in order for existence, regular-file type, and read access. It tries the event-specific file, then the default file; if no file plays, it asks GNOME's sound player for the `complete` theme sound. A sound stop timer cancels playback at the configured 1–60 second maximum.

Sound paths are settings only. The audio files remain where the user placed them and are not copied by NetPulse. Clearing a per-event override returns playback to the default path. The sound master switch can stop currently playing audio when switched off.

Notifications use GNOME Shell's notification API. Notification and audio delivery are subject to desktop notification, Do Not Disturb, and output-volume settings. Alert policy and outage aggregation are described in [Network monitoring](monitoring.md).
