# Runtime behavior and resource use

## What runs in the background

| Work | Default | When active | Cadence / limit |
| --- | --- | --- | --- |
| Connectivity checks | On | Extension enabled | Every 10 seconds by default; configurable 2–3600 seconds. A TCP attempt has a 2.5-second timeout. |
| NetworkManager observation | On when NM is available | Extension enabled | Event-driven for device add/remove, state, and IP configuration changes. |
| Traffic counter reads | Off | Live rates or history is enabled | Live rates: 2 seconds by default, configurable 1–60 seconds. History-only: once per minute. |
| History file writes | Off | History enabled | At most once a minute while sampling, plus shutdown; an initial load/retention cleanup can rewrite it. |
| Speed test | Off | User starts a test | One test at a time: `ping`, then 4 parallel `curl` downloads (≤10 s) and 4 uploads (≤8 s) per link; a ~190 ms timer reads `/proc/net/dev` for the live dial only while it runs. |
| Offline-duration UI tick | Only when needed | Menu is open and an outage timestamp exists | Once per second; stops when the menu closes. |
| Sound playback | Only on an alert | Alert policy allows sound | Stops after configured duration, 1–60 seconds (default 5). |

No traffic counters are sampled when both rates and history are off. The download request is user-triggered and does not recur automatically. No standalone service remains running after the Shell extension is disabled.

## What determines the work per check

For each eligible active interface, NetPulse performs an internet TCP probe and, if a gateway/manual router target exists, a router TCP probe. Checks for different interfaces and the two targets are run concurrently. So work grows with the number of monitored links and the selected check frequency. Changing a device, address, target, or related setting schedules a prompt refresh in addition to the regular timer.

Traffic sampling reads one small procfs counter table and computes counter deltas in memory. History-only mode intentionally uses a 60-second sample interval. Live rates at a shorter interval also cause that interval to be used for history if history is enabled. Data growth is approximately one CSV row per observed hour, bounded by the selected 1–365 day retention; a long inactive gap does not create fake hourly rows.

Speed tests run `curl` and `ping` as subprocesses that discard the downloaded bytes. Object size is controlled by the configured URL (the default requests 50,000,000 bytes per stream, four streams, time-capped at 10 seconds). Finished results add one small line per link to the speed history file.

## Average CPU and memory load

This repository does not include measured CPU or resident-memory benchmarks, so it cannot substantiate a numeric average load. Actual cost varies with Shell/GJS version, device count, probe latency, chosen check/rate intervals, history file size, and whether a download is running.

The default configuration keeps the recurring local counter reads disabled, runs short TCP checks every 10 seconds, and performs no download test unless clicked. For a lower wake-up rate, turn off live rates and history, increase the monitoring interval, and avoid frequent manual speed tests. History-only collection samples once per minute. These settings reduce scheduled activity, but they are not a substitute for measurements on a particular machine.

To estimate local impact on a target system, compare GNOME Shell CPU and memory with NetPulse enabled and disabled over the same idle period, using the same active links and desktop workload. Repeat with the desired traffic/history settings and sample intervals. Treat the result as environment-specific rather than a product-wide average.

## Network traffic generated

Periodic checks exchange TCP setup/close traffic with configured targets; the source code does not send monitoring payloads. Frequency scales with check interval and active links. A speed test consumes the response body from its configured endpoint and can use a significant amount of data; a full latency + download + upload run can transfer well over 100 MB per link, and **All** repeats it for each link. History and rate collection themselves only read local kernel counters and do not create network requests.
