# NetPulse documentation

This directory documents the extension as it is implemented in this repository. The guides are split by topic so operational, privacy, and development details can be read independently.

## Guides

- [Overview and requirements](overview.md) — components, GNOME support, runtime dependencies, and lifecycle.
- [Interface and visual states](interface.md) — panel/menu structure, the Data usage view, layout sizing, themes, loading, and animation behavior.
- [Data, storage, and privacy](data-and-storage.md) — exactly what NetPulse reads, writes, contacts, and keeps only in memory.
- [Runtime and resource use](runtime-and-resource-use.md) — background work, interval costs, scaling, and what is known about average load.
- [Network monitoring](monitoring.md) — interface discovery, probes, latency, state transitions, and alerts.
- [Traffic rates and history](traffic-history.md) — `/proc` counters, rate calculations, CSV format, timezones, retention, and accuracy limits.
- [Speed tests and sounds](speed-and-alerts.md) — target picker, latency/download/upload phases, interface binding, live dial, styles, units, speed history, and audio fallback.
- [Preferences reference](preferences.md) — settings pages, default values, supported ranges, and GSettings key mapping.
- [Development and validation](development.md) — source layout, packaging, installation, tests, and logs.

For user-facing setup and a concise feature summary, start with the repository [README](../README.md) and [installation guide](../INSTALL.md).

## Source of truth

The implementation and GSettings schema are authoritative. The documentation describes current source behavior; if code changes, update the relevant guide and its links. Paths below are relative to the repository root unless stated otherwise.
