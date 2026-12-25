# NetPulse

NetPulse is a GNOME Shell extension that shows which network connections your computer has, whether each one really reaches the internet, how much data you use, and which connection is fastest.

<p align="center">
  <img src="examples/menu-dark.png" alt="NetPulse menu, dark theme" height="300">
  &nbsp;&nbsp;
  <img src="examples/menu-light.png" alt="NetPulse menu, light theme" height="300">
</p>

**Contents:** [1. Connected interfaces](#1-connected-interfaces) · [2. Data usage (optional)](#2-data-usage-optional) · [3. Speed and ping comparison](#3-speed-and-ping-comparison) · [Alerts](#alerts) · [Resource use](#resource-use-vs-gnome-system-monitor) · [Install](#install) · [Settings](#settings) · [Development](#development) · [Limitations](#limitations)

## 1. Connected interfaces

Open the NetPulse indicator in the top bar. The menu lists every connected interface (Wired, Wi-Fi, USB tethering, Bluetooth, mobile broadband) with:

- its **IPv4 address** (for example `enp8s0 · 192.168.0.102`),
- its **latency to the internet**, color-coded (green is good, yellow is slow, red is offline),
- a **Best** tag on the interface with the lowest latency.

Tap an interface to expand its details (router and internet checks, state). Rows are collapsed by default.

How it checks:

- Router and internet are checked separately, so a router or Wi-Fi problem can be told apart from an upstream outage.
- Each interface is probed on its own, bound to that interface, with a short TCP connection to the internet host (default `1.1.1.1:443`).
- The router is each interface's gateway from NetworkManager. If none is reported the router check is skipped, and no address is guessed. You can enter a manual router in Settings.
- Disconnected devices are hidden and do not raise outage alerts.
- Read-only: NetPulse never disconnects, reconnects or edits NetworkManager profiles.

The top bar can show a status dot and/or label, optional latency, and optional live download/upload speed (off by default; arrows or text labels, automatic or fixed units, 1–60 s interval). Live speed counts only the interfaces NetPulse monitors; if NetworkManager is unavailable, it limits sampling to the active default-route interfaces from the kernel route tables.

## 2. Data usage (optional)

Track how much data you use per day. It is **off by default**. To turn it on, open **Settings → History** and enable **Record traffic history**.

<p align="center">
  <img src="examples/history-dark.png" alt="NetPulse data usage view, dark theme" height="400">
  &nbsp;&nbsp;
  <img src="examples/history-light.png" alt="NetPulse data usage view, light theme" height="400">
</p>

Once enabled, the traffic pill at the top of the menu shows today's received and sent totals. Tap it to open the **Data usage** view:

- **Today / Yesterday / All days** tabs.
- Total received and sent, with a received-versus-sent bar.
- A per-hour list with a small bar for each hour.
- Buttons to clear history (with confirmation) and to close the view.

Details:

- Totals are stored locally as hourly counts in `~/.local/share/netpulse/traffic-history.csv`. Nothing leaves your computer.
- Only the interfaces NetPulse monitors are counted.
- Retention is 1–365 days (default 30). Hours can follow the system timezone or any chosen timezone.
- Turning tracking off pauses recording and hides the pill. Saved data stays viewable on the History settings page.
- With only history enabled, counters are read once a minute. Showing live speed in the top bar uses your chosen interval instead.

## 3. Speed and ping comparison

Compare every available interface and pick the best one. Tap the **Speed test** pill:

- With several online interfaces it asks what to test: **Auto** (best latency), one interface, or **All**.
- Each interface is measured for **latency (ping)**, **download** and **upload**, bound to that interface so each link is measured on its own, even when another one is the default route.
- A live gauge follows real throughput from the interface's byte counters.
- Results appear as a gauge or an arc, in the unit you choose (Mb/s, MB/s, Gb/s, GB/s, Kb/s, KB/s), with one row per interface showing download, upload and ping. Compare the rows to choose the best interface.

**Dial style**

<p align="center">
  <img src="examples/speed-dial-dark.png" alt="Speed test dial, dark theme" height="340">
  &nbsp;&nbsp;
  <img src="examples/speed-dial-light.png" alt="Speed test dial, light theme" height="340">
</p>

**Arc style**

<p align="center">
  <img src="examples/speed-arc-dark.png" alt="Speed test arc, dark theme" height="340">
  &nbsp;&nbsp;
  <img src="examples/speed-arc-light.png" alt="Speed test arc, light theme" height="340">
</p>

A compact style is also available (**Settings → Speed test**).

Notes:

- Finished results are saved to `~/.local/share/netpulse/speed-history.jsonl`. You can view and clear them under **Settings → Speed test**. Closing the menu clears the on-screen result.
- If a test server is busy (HTTP 429) or refuses the request, NetPulse tries another public file.
- If binding to an interface by name gets no reply (for example when Ethernet and Wi-Fi share one subnet and the router answers on the other card), the test retries bound to the interface's IP address and remembers that for 10 minutes. In that case traffic follows system routing for that address, so a link that is not the default route may be measured through the default one.
- A full test can transfer well over 100 MB per link. Avoid it on metered connections. Downloaded data is discarded.

## Alerts

Monitoring runs while GNOME Shell is running and the extension is enabled, even when the menu is closed.

- Notifications and sounds for **internet lost** and **internet restored**, each switchable on its own, with optional separate sound files and a 1–60 s maximum sound length.
- An optional start-up notification.
- With several links, alerts follow the combined state: one failed link does not alert while another still has internet.
- The outage timer starts at the first failed probe in a confirmed outage, and the alert waits for the configured number of consecutive failures.
- Notifications follow your desktop settings (Do Not Disturb can hide them) and sounds follow your system sound settings.

## Resource use vs GNOME System Monitor

NetPulse runs inside the `gnome-shell` process, so it adds no separate program. GNOME System Monitor is a separate application that you open when you need it. It shows processes and total network throughput, but not per-interface internet reachability, latency or a speed comparison, so this is a comparison of cost, not of features.

Measured on an Intel Core i5-12450HX (12 threads), Ubuntu with GNOME Shell 46, two active interfaces (Ethernet and Wi-Fi), default 10 s check interval:

| | NetPulse | GNOME System Monitor |
|---|---|---|
| Separate process | None (runs inside `gnome-shell`) | Yes |
| RAM | Low single-digit MB, estimated; it cannot be measured on its own inside `gnome-shell` (whole Shell: about 430 MB) | About 208 MB (measured, window open) |
| CPU per check | About 1 ms per connection probe (measured); 4 probes per cycle with two interfaces | n/a |
| CPU over time, idle monitoring | About 0.04% of one core | Not running unless you open it |
| CPU over time, with live speed in the top bar | Adds about 0.003% (reading the counters takes 0.06 ms every 2 s) | n/a |
| CPU over time, menu or window open | Same as idle; the menu is only redrawn when it changes | About 12% of one core (measured, window open) |
| Disk | At most one small CSV write per minute, and only if traffic history is on | None |
| Network, idle | A few bytes per probe: one short TCP connection per interface to the router and to `1.1.1.1:443` every 10 s | None |
| Network, speed test | Only when you start it: up to 4 parallel `curl` transfers for roughly 10 s download and 8 s upload per interface, often more than 100 MB per link | None |

Notes:

- The numbers cover the work NetPulse does to collect data. Redrawing the menu is not included and is expected to be minor.
- Check interval, number of interfaces and live-speed interval change these figures. A shorter interval or more interfaces raises them in proportion.
- With history only, counters are read once a minute. Live speed in the top bar uses the interval you choose (1–60 s).
- The speed test is the only heavy operation. It runs only when you ask for it and starts `curl` and `ping`, which exit when the test ends.

## Install

Requirements: GNOME Shell 45, 46 or 50, and `curl` and `ping` (standard on Ubuntu). `glib-compile-schemas` is needed only when installing from a source checkout.

```sh
./scripts/install.sh
gnome-extensions enable netpulse@n-jangra.github.io
```

Then restart GNOME Shell: on X11 press **Alt+F2**, type `r` and press **Enter**; on Wayland log out and back in.

To build and install a ZIP instead:

```sh
./scripts/package.sh
gnome-extensions install --force dist/netpulse@n-jangra.github.io.shell-extension.zip
```

See [INSTALL.md](INSTALL.md) for removal and troubleshooting.

## Settings

Open Settings from the gear button in the menu. Pages: Look, Top bar, History, Speed test, Monitoring, Alerts, About (which also has **Reset all settings to defaults**). The Look page sets the Ubuntu Yaru or GNOME Adwaita palette and the dark, light or system color scheme.

Settings are stored in GSettings and can be changed from a terminal:

```sh
gsettings set org.gnome.shell.extensions.netpulse router-use-gateway false
gsettings set org.gnome.shell.extensions.netpulse router-host '10.0.0.1'
gsettings set org.gnome.shell.extensions.netpulse interval-seconds 5
gsettings set org.gnome.shell.extensions.netpulse history-enabled true
```

Run `gsettings list-recursively org.gnome.shell.extensions.netpulse` to see everything. More detail is in [docs/](docs/README.md).

## Development

```sh
npm test         # regression tests, no GNOME or network needed
npm run check    # tests, syntax, schema, packaging and archive checks
```

See [test/README.md](test/README.md) for manual GNOME Shell test scenarios. After changing JavaScript, restart the Shell session. Inspect errors with `journalctl -f -o cat /usr/bin/gnome-shell`.

## Limitations

- Latency is the time to open a TCP connection, not ICMP ping, so it can include routing, firewall and service effects. (The speed test's latency does use ICMP ping.)
- Speed results are received bytes over elapsed time and are affected by caching, server load and other traffic.
- Shell extensions share GNOME Shell's process. If the Shell becomes unstable, disable the extension.
- NetPulse measures reachability from this computer only; it cannot prove every website is reachable.

## License

Copyright (C) 2026 Nitin Jangra. NetPulse is free software under the GNU General Public License, version 2 or (at your option) any later version. See [LICENSE](LICENSE).
