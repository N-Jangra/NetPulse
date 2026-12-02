# Network monitoring

## Link discovery and selection

The default **All active interfaces** mode considers each NetworkManager device that is:

- in the activated state;
- not the loopback interface;
- named with a non-empty interface name; and
- assigned at least one usable non-loopback IPv4 or IPv6 address.

The interface setting can instead select one specific NetworkManager interface. Devices with no assigned usable address and disconnected devices are excluded from checks and from the menu. NetworkManager device changes refresh the available devices and current results. No connection state is modified.

## What a check does

For each monitored link, NetPulse checks a router target and an internet target separately:

1. **Router check:** by default, read that link's gateway from NetworkManager. If no gateway is available, skip the router probe rather than guessing a private address. If automatic gateway selection is off, use the manually configured router host. The default router TCP port is 80.
2. **Internet check:** connect to the configured internet host and TCP port. Defaults are `1.1.1.1:443`. This check is distinct from the router check, so a router-port refusal does not make internet access offline.

Probes bind to a local address from the link and try compatible address families. Each TCP connection attempt has a 2.5-second timeout. The connection is closed immediately after establishment. Latency is elapsed time for TCP connection establishment in milliseconds; it is not ICMP round-trip time.

The default interval is 10 seconds (schema allows 2–3600 seconds). A setting change to the target cancels/discards stale work and starts a fresh failure streak. A periodic tick does not queue duplicate concurrent check runs.

## Per-target and overall state

Each interface/endpoint keeps an in-memory state: latest result, latency/check time, target, and consecutive failures. The default failure threshold is three (allowed 1–20). A failed attempt below threshold does not yet change the endpoint to reported-down. A successful result clears the failure count. A target change resets it.

The overall internet state is aggregated across monitored links:

| Condition | Aggregate state |
| --- | --- |
| Every monitored link reports internet reachable | Online |
| At least one link works and at least one does not | Partial |
| All monitored links report failure | Offline |
| No eligible link, or checks are not yet decisive | Unknown/checking |

If one link is online, another failing link does not trigger an aggregate internet-loss alert. The best latency shown in the top bar is the lowest successful latency among currently online monitored links. The menu shows per-interface values. The aggregate status dot also uses latency bands for an online state: below 40 ms is online, 40–100 ms partial, above 100 ms offline-colored; this color classification does not change connectivity or generate outage alerts.

If all eligible interfaces disappear after there were active links, the aggregate outage handling treats this as loss of connectivity. Starting up with no eligible interfaces is unknown, not a confirmed outage.

## Offline duration and restart behavior

When aggregate internet access becomes confirmed offline, NetPulse records the initial failure time in the `offline-since` GSettings key. The timer is shown in the menu and updates once per second while the menu is open. It stops ticking when the menu closes; the next open uses the current time so the display catches up. A successful online/partial state clears the timestamp.

The saved timestamp lets an extension restart recognize an outage already in progress and avoid issuing a duplicate loss transition. The detailed per-link failure counters themselves are in memory and begin fresh when the extension starts.

## Alerts

Notifications and sounds are independently controlled by master switches. Internet down and up events also have independent notification and sound switches; recovery alerts can be disabled globally. Alerts follow aggregate connectivity for internet transitions and include the interface for per-link endpoint transitions. Sound is stopped after the configured duration (default 5 seconds, allowed 1–60).

GNOME's notification settings can suppress notifications (for example Do Not Disturb), and desktop audio settings control sound output. NetPulse uses GNOME Shell's notification API and sound player; there is no separate permission prompt. See [Speed tests and sounds](speed-and-alerts.md) for file fallback behavior.

## Choosing endpoints

The internet check is a TCP-connect probe, so the host and port must accept TCP. A hostname resolves through the machine's normal resolver. For an IPv6-only network, configure an IPv6 target. If a host is reachable for normal web browsing but blocks the selected port, the check may report failure. Router and internet checks are intentionally separate to make local gateway problems distinguishable from upstream reachability.
