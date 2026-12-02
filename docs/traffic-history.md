# Traffic rates and history

## Source counters and interface scope

When either live rates or history is enabled, NetPulse reads `/proc/net/dev` and takes receive/transmit byte counters for non-loopback interfaces. These counters are cumulative kernel values. The first read establishes a baseline and displays zero rates; later reads subtract the previous value and divide by monotonic elapsed time. New interfaces and counters that moved backwards do not create artificial spikes.

With NetworkManager results available, sampling includes exactly the interfaces NetPulse is monitoring. With the all-interface/default fallback result, or when NetworkManager is unavailable, NetPulse reads `/proc/net/route` and `/proc/net/ipv6_route` and selects active default-route interfaces with the best metric per family. It does not sum every physical interface indiscriminately.

## Live rates

Rates are off by default. Once enabled in **Preferences → Top bar**, the user can choose incoming, outgoing, both, total, or both plus total; text labels, arrows, or both; automatic units or fixed B/s through TB/s; and a 1–60 second sample interval (default 2 seconds). Automatic unit scales use decimal SI units (1 KB = 1,000 bytes). Values below 10 units use one decimal place; larger values are rounded to an integer.

Sampling is shared by rates and history. If rates are visible, the configured rates interval applies, even when history is also enabled. Hiding rates while history remains enabled changes sampling to once per minute. If both features are off, periodic traffic sampling stops.

## History behavior

History is disabled by default. Enable **Preferences → History → Record traffic history** to accumulate hourly inbound and outbound byte totals. It derives estimated bytes for each sample interval from the calculated rates and apportions intervals of up to five minutes across the clock-hour boundaries they cover. This is an approximation: procfs gives cumulative counters at sample instants, not exact packet timestamps.

If a gap exceeds five minutes, the code does not invent an hour-by-hour distribution. It assigns the gap's measured total to the hour in which the later sample was observed. The initial sample after enabling has no prior counter baseline, so contributes no estimated bytes for that baseline interval. A fresh baseline is also taken after sampling is reconfigured.

### Timezone and daylight-saving behavior

Buckets use the selected history timezone, defaulting to **System timezone (automatic)**. The code uses timezone-aware local clock-hour boundaries, including their actual offset. The CSV stores each hour start as Unix epoch seconds (timezone-independent), while the History page formats hour dates and ranges in the selected timezone. Legacy rows with ISO UTC timestamps (older header `hour_start_utc`) are still read and are rewritten as epoch on the next save. Legacy UTC-aligned rows are normalized into selected local clock hours when read; rows that normalize into one bucket are combined.

### Retention and persistence

Retention defaults to 30 days and can be 1–365 days. Old buckets are pruned during reads/updates and immediately when a new retention value is applied while recording. The CSV location is:

```text
${XDG_DATA_HOME:-~/.local/share}/netpulse/traffic-history.csv
```

The file is replaced with the currently retained bucket set. Recording flushes at most once per minute and on shutdown. Tracking off pauses sampling for history and hides the menu summary, while the History Preferences page can still inspect the saved file. Turning it back on loads and resumes the retained data. Disabling the extension flushes enabled history. Uninstall/reset does not delete the CSV.

The History page shows separate retained received and sent totals and the latest 48 hour rows. The menu shows today's received and sent totals in the header pill; tapping it opens a Data usage view with Today/Yesterday hourly rows and totals, while **All days ›** opens the History page.

## CSV format and validation

Header:

```csv
hour_start_epoch,inbound_bytes,outbound_bytes
```

Each subsequent line contains Unix epoch seconds (an ISO date-time from older files is also accepted) and non-negative inbound/outbound byte amounts. The parser skips malformed lines (wrong field count, invalid date, negative/non-numeric values), records the invalid count in GSettings, and logs the issue. Valid rows are retained. A malformed header counts as an invalid row. Blank lines are ignored.

## Accuracy and resource profile

Counter reads are lightweight, local reads; they do not capture packet payloads. History-only mode samples once per minute to reduce wakeups. Live-rate mode uses the chosen 1–60 second cadence. Every rate is an average over the interval since the previous counter snapshot, so brief bursts may be smoothed or missed. Rates can change when a link appears/disappears, and counter resets are ignored for that sample. The code does not impose an additional cap on the CSV beyond the configured retention in days; practical row count is approximately one row per observed hour, subject to gaps and timezone transitions.
