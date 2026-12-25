# NetPulse test and smoke-test guide

## Automated checks

Run the complete automated check from the repository root with Node.js 18 or newer and GNOME build tools installed:

```sh
npm run check
```

This runs the Node tests, JavaScript syntax checks, GJS helper smoke checks, strict GSettings schema compilation, extension packaging, ZIP integrity validation, and isolated direct and ZIP installs under temporary data/cache directories. It creates or replaces `dist/netpulse@n-jangra.github.io.shell-extension.zip`; the isolated install checks do not change the current GNOME profile. The ZIP install check first seeds a compiled schema that lacks the latest history-warning key, then confirms the update refreshes it. The Node tests themselves are isolated from GNOME Shell and the network. They cover read-only behavior, the two theme choices, Preferences controls, layout contracts, active-interface filtering, connectivity classification, failure thresholds, outage duration, alert preferences, sound duration, custom sound fallback selection, speed-test HTTP and empty-response errors, Linux byte-counter parsing, rate formatting, and timezone-aware hourly CSV history.

To run only the fast Node regression suite, use `npm test`. To build an updated installable archive without running the full suite, use `./scripts/package.sh`. Install or update that archive with:

```sh
gnome-extensions install --force dist/netpulse@n-jangra.github.io.shell-extension.zip
```

Then reload GNOME Shell as described below. The individual commands are listed in `scripts/check.sh` if a failure needs to be narrowed down.

## Headless GNOME Shell layout check

To verify the speed-test pill's actual Shell allocation (including the longer loading labels and progress overlay), run:

```sh
npm run shell-smoke
```

This optional check requires GNOME Shell 45 or 46, `dbus-run-session`, and the GNOME build tools used by the installer. It launches an isolated headless Shell with temporary data, settings, and runtime directories, verifies the popup surface is 368px wide and the no-NetworkManager default-route fallback works, and confirms Yaru and Adwaita each apply in dark and light mode. It reads the rendered measuring-card colors in all four modes and verifies the popup displays only the received/sent total when history is enabled. It verifies the indicator can be placed beside Activities, the calendar, and Quick Settings. It renders a synthetic expanded interface and verifies the drawer contains its read-only status fields and no connection-changing controls. It confirms long top-bar rate and status labels stay within their configured widths while the full traffic accessible name is preserved. It drives the speed card through the real render path and checks the loading labels, spinning refresh icon, progressing fill, and fixed 52px idle/measuring heights. A confirmed offline speed test must return immediately without creating an HTTP session. The offline clock must advance while the menu is open, stop when closed, and resume when reopened. It deletes its temporary profile when finished. It does not connect to a network or change the current GNOME profile.

## GNOME Shell smoke test

Use a test account or save your existing settings first. Install the generated archive with:

```sh
gnome-extensions install --force dist/netpulse@n-jangra.github.io.shell-extension.zip
```

Restart GNOME Shell (on X11, press **Alt+F2**, enter `r`, and press **Enter**; on Wayland, log out and back in), enable NetPulse, then check the following:

1. Open **Settings → Look**. Switch between Ubuntu Yaru and GNOME Adwaita and between system, dark, and light color schemes. Confirm there are only two theme choices and the menu layout remains intact. Open **Settings → About**, confirm the extension information is present, use **Reset…**, cancel once, then confirm reset and verify preferences return to their defaults.
2. Open the menu while connected. Confirm only active, addressed interfaces appear. Confirm every row starts collapsed, tap one to expand it and verify the drawer shows Interface, Status, Router, Internet, and IP without connection-changing controls. On an IPv6 link, confirm the long address does not widen the menu and remains available to screen readers. Use Tab and Enter/Space to reach and activate the check, interface, and speed controls. Confirm the menu header has no notification bell or sound button. In **Settings → Alerts**, change the notification and sound switches and confirm they update immediately; turn each master off and confirm its dependent options become insensitive, then turn it back on. Keep **Settings → Monitoring** open while adding and removing a test adapter in GNOME Settings; confirm the interface selector refreshes and preserves a saved selection if its device disappears. Confirm NetPulse only observes network changes.
3. Tap the **Speed test** pill. With two or more online links, confirm a row of chips (Auto, each interface, All) appears and that choosing one starts the test at once. While it runs, confirm the pill stays 52px tall, turns Yaru orange or Adwaita blue, reads “Running speed test…” with `<iface> · <phase> (<percent>%)`, and the dial needle moves live through latency, download and upload. Confirm a finished test shows Download, Upload and Ping in the style chosen under **Settings → Speed test** (Arc, Dial or Compact) and in the chosen unit, then close and reopen the popup and confirm the result is cleared. With a hotspot and Ethernet both online, test each link separately and confirm the numbers differ and match that link. Confirm a new entry appears under **Settings → Speed test → Recent tests**. Block the default download host (or wait for HTTP 429) and confirm the test falls back to another server. Temporarily enter an invalid download URL, retry, and confirm the card shows a concise failure instead of remaining in the measuring state; restore the original URL afterward. Temporarily disconnect all monitored links and run the estimate; confirm the card reports **Offline** immediately without waiting for a request timeout. Start another test and disable NetPulse before it finishes; re-enable it and confirm there is no stuck measuring state or leftover request error.
4. In **Settings → Top bar**, enable rates. Try incoming, outgoing, both, total, and both plus total; text, arrows, and combined labels; automatic and fixed units; multiple installed font families, bold, and size; and a short refresh interval. Confirm the label and screen-reader description update to the selected direction and unit, and that overflow ends in an ellipsis. Change the main indicator font and size and confirm they apply independently. Select each position and confirm the indicator appears left or right of Activities or the calendar, or left of Quick Settings. With history tracking also off, disabling rates should stop periodic sampling after the current callback.
5. On **Settings → History**, enable **Record traffic history** and set its retention period and timezone. Choose **System timezone (automatic)**, then a named timezone such as `Asia/Kolkata`; confirm the displayed hour ranges and bucket grouping follow that choice. Leave live rates hidden on **Top bar**. Confirm history-only counter reads run once per minute, then wait at least one minute for the first periodic CSV flush. Confirm separate received/sent totals and the selected timezone's hour ranges appear in the History page, while the menu shows today's combined received and sent totals in a pill (tap it for an in-menu history view with Today/Yesterday hours, a scrollable list and a Clear button; **All days ›** opens this History page). Use Refresh to reload the saved CSV view. Disable tracking and confirm totals stop changing, the menu total hides, and saved totals remain visible on the History page. Re-enable tracking and confirm recording resumes. Set a shorter retention period and confirm expired hours disappear after reload and the retained total updates.
6. In **Settings → Alerts**, turn internet loss notifications and sounds on or off independently and choose a sound duration. Use `192.0.2.1` as the internet host and set the failure threshold to `1` to trigger an unreachable test target; restore the original host afterward. During a deliberately slow check, change the internet host and confirm the old target result is discarded before the new target is checked. Confirm the configured loss/recovery behavior and that alert audio stops at the configured maximum duration. With two monitored links, leave one online while the other fails and confirm no global internet-loss alert appears; fail the remaining link and confirm one loss alert, then restore a link and confirm one recovery alert. Choose an audio file with each sound picker and confirm its path appears in the editable field; clear an optional override to use the default sound. Test missing and directory custom sound-file paths; they should fall back to the default alert sound instead of being passed to the player.
7. With history enabled, temporarily remove write permission from `~/.local/share/netpulse/` and inspect the Shell journal for a clear history write error without a repeated log flood. Restore directory permissions and confirm recording recovers. With existing history loaded, temporarily make the CSV unreadable and click **Refresh** in **Settings → History** before the next periodic CSV flush. Confirm the page reports the read error, then reopen the menu and confirm its last loaded totals remain. Restore read permission. To check malformed-file handling, back up the CSV and replace one row with invalid text; confirm the History page reports the skipped row while preserving valid totals. Use Refresh to reload and dismiss the notice after checking the file, then restore the backup.
8. Re-enable/restart GNOME Shell with a confirmed outage in progress. Confirm it does not announce a second loss alert for the already active outage. Keep the menu open and confirm the offline duration advances once per second; close the menu and confirm it stops updating, then reopen it and confirm it catches up. Restore internet and confirm the duration clears and the recovery alert follows its setting. With NetPulse already running, disconnect the final monitored adapter and confirm the timer starts while the menu reports that there are no links; reconnect and confirm the timer clears after connectivity returns.

For extension errors, inspect the Shell journal:

```sh
journalctl -f -o cat /usr/bin/gnome-shell
```

Restore any changed network target, test adapter state, and file permissions after the smoke test.
