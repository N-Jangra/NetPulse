# Installation

NetPulse supports GNOME Shell 45, 46 and 50. Check your Shell version with:

```sh
gnome-shell --version
```

## Option A: Build and install from the repository

From the repository root:

```sh
./scripts/package.sh
gnome-extensions install --force dist/netpulse@n-jangra.github.io.shell-extension.zip
```

`gnome-extensions install` places the extension in your user extension directory. Log out and back in once so GNOME Shell discovers it. Then enable NetPulse in the **Extensions** app or run:

```sh
gnome-extensions enable netpulse@n-jangra.github.io
```

## Option B: Install the development checkout directly

This copies the source files into the user extension directory and compiles its settings schema:

```sh
./scripts/install.sh
```

Log out and back in once so GNOME Shell discovers the copied extension. Then enable it in the **Extensions** app or run `gnome-extensions enable netpulse@n-jangra.github.io`. After editing source, disable and re-enable the extension or log out and back in. Do not run both install methods into different copies and expect them to stay synchronized; the packaged version and checkout copy are independent.

## Enable and open settings

Use the **Extensions** application to enable NetPulse and open its preferences. The command line also works:

```sh
gnome-extensions enable netpulse@n-jangra.github.io
gnome-extensions prefs netpulse@n-jangra.github.io
```

The NetPulse indicator appears in the top bar. Open its Settings to choose left, center, or right placement; dot, text, or both; and whether to monitor every active interface or one NetworkManager interface. Only activated interfaces with an assigned address appear in the menu or are checked. Disconnected Wi-Fi, Bluetooth, and peer-to-peer devices are ignored, so they cannot trigger outage alerts. NetPulse is read-only and never disconnects or reconfigures a connection. Configure notifications and alert sounds in the extension preferences under **Alerts**. GNOME uses its desktop notification and alert audio settings; it does not show an extension-specific permission prompt.

## Remove

```sh
gnome-extensions disable netpulse@n-jangra.github.io
gnome-extensions uninstall netpulse@n-jangra.github.io
```

If you used the direct checkout installer, uninstalling removes the installed copy under `~/.local/share/gnome-shell/extensions/netpulse@n-jangra.github.io`; it does not remove this source repository.

## Troubleshooting

- **`gnome-extensions` says the extension does not exist:** log out and back in after installing it, then try enabling it again. GNOME Shell discovers extension directories at session startup. Confirm that `metadata.json` is inside `~/.local/share/gnome-shell/extensions/netpulse@n-jangra.github.io` and its UUID matches the folder name.
- **Extension is not listed after signing back in:** confirm GNOME Shell is 45 or 46 and inspect the Shell journal with `journalctl --user -b | grep -i netpulse` for metadata or load errors.
- **Router always appears offline:** configure the correct IP address or hostname and a TCP port that accepts connections from your computer. NetPulse times a TCP connection; it does not send ICMP ping packets.
- **Internet appears offline while browsing works:** the selected target or port may reject TCP connections. Try another reachable host and an open port, such as TCP 443. For IPv6-only links, use an IPv6 internet host.
- **No sound:** verify **Play a sound on state changes**, check the sound file path in preferences, and check the desktop's output and sound settings. Notifications may be suppressed by Do Not Disturb.
- **No speed result / HTTP 429:** public test servers rate-limit repeated runs. NetPulse retries with a fallback server automatically; if it still fails, wait a few minutes or set another download URL under **Settings → Speed test**. The speed test needs the `curl` and `ping` commands (`sudo apt install curl iputils-ping` if missing).
- **Wi-Fi/hotspot speed looks like the wired speed:** pick the interface in the chips that appear when you tap the speed pill; **Auto** tests the lowest-latency link.
- **Inspect logs:** run `journalctl --user -f` while enabling the extension, then look for GNOME Shell or NetPulse errors.
