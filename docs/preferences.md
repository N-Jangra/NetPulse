# Preferences reference

NetPulse preferences are stored with GSettings schema `org.gnome.shell.extensions.netpulse`. Use the GNOME Extensions application or `gnome-extensions prefs netpulse@n-jangra.github.io`. Numeric ranges are validated by the schema and preference widgets.

## Look

| Setting | Schema key | Default | Choices |
| --- | --- | --- | --- |
| Theme | `skin` | `yaru` | Ubuntu Yaru (`yaru`), GNOME Adwaita (`adwaita`) |
| Color scheme | `color-scheme` | `system` | Follow system, dark, light |

## Speed test

| Setting | Key | Default | Values/range |
| --- | --- | --- | --- |
| Speed test style | `speed-style` | `google` | Arc (`google`), Dial (`gauge`), Compact (`compact`) |
| Speed unit | `speed-unit` | `auto` | auto, Mb/s (`mbit`), MB/s (`mbyte`), Gb/s (`gbit`), GB/s (`gbyte`), Kb/s (`kbit`), KB/s (`kbyte`) |
| Download test URL | `speed-test-url` | `https://speed.cloudflare.com/__down?bytes=50000000` | direct HTTP(S) URL |
| Upload test URL | `speed-test-upload-url` | `https://speed.cloudflare.com/__up` | endpoint accepting an HTTP POST body |
| Save speed test results | `speed-history-enabled` | `true` | on/off |
| Keep results for | `speed-history-retention-days` | 90 | 1–365 days |
| Last test target | `speed-test-interface` | empty (Auto) | empty, an interface name, or `all`; set from the speed pill |

The page also lists the latest 50 saved results (in the selected unit) with **Refresh** and **Clear…**. See [Speed tests and sounds](speed-and-alerts.md). The speed style follows the menu theme chosen on **Look**.

## Top bar

| Setting | Key | Default | Values/range |
| --- | --- | --- | --- |
| Position | `indicator-position` | `after-activities` | Left/right of Activities; left/right of calendar; left of Quick Settings |
| Display | `indicator-display` | `both` | dot, text, both |
| Indicator text | `indicator-text` | `Net` | Free text, empty value renders as `Net` |
| Show internet latency | `indicator-show-latency` | `false` | on/off |
| Indicator font | `indicator-font-family` | `system` | system or installed font |
| Bold indicator | `indicator-font-bold` | `false` | on/off |
| Indicator font size | `indicator-font-size` | 13 | 8–24 px |
| Show traffic in top bar | `traffic-visible` | `false` | on/off |
| Directions | `traffic-direction` | `both` | inbound, outbound, both, total, both-total |
| Labels | `traffic-presentation` | `text` | text, icons, both |
| Units | `traffic-units` | `auto` | auto, B/s, KB/s, MB/s, GB/s, TB/s |
| Update interval | `traffic-interval-seconds` | 2 | 1–60 seconds |
| Traffic font | `traffic-font-family` | `system` | system or installed font |
| Bold traffic | `traffic-font-bold` | `false` | on/off |
| Traffic font size | `traffic-font-size` | 11 | 8–20 px |

Traffic direction, labels, units, interval, and typography controls become insensitive while traffic display is off. History can still sample independently.

## History

| Setting | Key | Default | Values/range |
| --- | --- | --- | --- |
| Record traffic history | `history-enabled` | `false` | on/off |
| Retention | `history-retention-days` | 30 | 1–365 days |
| History timezone | `history-timezone` | `system` | System timezone or timezone database choice |
| Invalid rows | `history-invalid-rows` | 0 | Managed warning count from latest CSV read |

The page presents retained totals with a received-vs-sent bar and up to 48 recent hourly rows (each with a small bar), and has a refresh action. The popup's Data usage view covers Today and Yesterday; its **All days ›** button opens this page. Read [Traffic rates and history](traffic-history.md) for sampling, file, and interpretation details. Retention/timezone controls are disabled while recording is off, but saved history remains viewable.

## Monitoring

| Setting | Key | Default | Values/range |
| --- | --- | --- | --- |
| Interface | `network-interface` | `all` | all active or one available NM interface |
| Use detected gateway | `router-use-gateway` | `true` | on/off |
| Manual router host | `router-host` | empty | hostname or IP, used if gateway detection off |
| Router TCP port | `router-port` | 80 | 1–65535 |
| Internet host | `internet-host` | `1.1.1.1` | hostname or IP |
| Internet TCP port | `internet-port` | 443 | 1–65535 |
| Check interval | `interval-seconds` | 10 | 2–3600 seconds |
| Failures before outage | `failure-threshold` | 3 | 1–20 consecutive failures |

## Alerts

| Setting | Key | Default | Values/range |
| --- | --- | --- | --- |
| Desktop notifications | `notifications` | `true` | on/off |
| Sounds | `sound-alerts` | `true` | on/off |
| Alert duration | `sound-duration-seconds` | 5 | 1–60 seconds |
| Recovery alerts | `alert-recovery` | `true` | on/off |
| Notify internet down/up | `notify-internet-down`, `notify-internet-up` | both `true` | on/off each |
| Sound internet down/up | `sound-internet-down`, `sound-internet-up` | both `true` | on/off each |
| Notify when monitoring starts | `notify-on-start` | `false` | on/off |
| Default sound | `sound-file` | `/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga` | local path |
| Internet down sound | `sound-file-down` | empty | optional local path |
| Internet up sound | `sound-file-up` | empty | optional local path |

Dependent alert controls become insensitive when their master or recovery control is off. An optional empty per-event sound uses the default sound. See [Speed tests and sounds](speed-and-alerts.md) for sounds.

## About and reset

The About page shows extension information and offers **Reset all settings to defaults** with a confirmation dialog. Reset changes schema values only. It does not delete the traffic-history CSV or the speed-history file, or change any network profiles.

## Internal keys

`prefs-open-page` is set by the popup (for example to `history`) so the settings window opens on that page, then cleared. It is not a user preference.

## Useful command-line inspection

```sh
gsettings list-recursively org.gnome.shell.extensions.netpulse
gsettings get org.gnome.shell.extensions.netpulse history-enabled
gsettings set org.gnome.shell.extensions.netpulse interval-seconds 5
```

GSettings may require the extension schema to be installed or `GSETTINGS_SCHEMA_DIR` to point to a compiled schema directory when running commands against a source checkout.
