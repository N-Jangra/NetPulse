// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
// Speed test history: one JSON object per line, stored like the traffic history.
const MAX_ENTRIES = 1000;

function finiteOrNull(v) {
    return Number.isFinite(v) ? v : null;
}

function sanitize(entry) {
    if (!entry || !Number.isFinite(entry.time) || typeof entry.iface !== 'string' || !entry.iface)
        return null;
    return {
        time: entry.time,
        iface: entry.iface.slice(0, 32),
        down: finiteOrNull(entry.down),
        up: finiteOrNull(entry.up),
        latency: finiteOrNull(entry.latency),
        jitter: finiteOrNull(entry.jitter),
    };
}

export function pruneSpeedHistory(entries, now, retentionDays) {
    const cutoff = now - retentionDays * 86400_000;
    return entries.filter(e => e.time >= cutoff && e.time <= now + 86400_000)
        .sort((a, b) => a.time - b.time)
        .slice(-MAX_ENTRIES);
}

export function parseSpeedHistory(contents, now = Date.now(), retentionDays = 90) {
    const entries = [];
    let invalidRows = 0;
    for (const line of String(contents ?? '').split('\n')) {
        if (!line.trim())
            continue;
        try {
            const entry = sanitize(JSON.parse(line));
            if (entry)
                entries.push(entry);
            else
                invalidRows++;
        } catch (_) {
            invalidRows++;
        }
    }
    return {entries: pruneSpeedHistory(entries, now, retentionDays), invalidRows};
}

export function serializeSpeedHistory(entries) {
    return entries.map(e => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
}

export function appendSpeedHistory(entries, additions, now, retentionDays) {
    const clean = additions.map(sanitize).filter(Boolean);
    return pruneSpeedHistory([...entries, ...clean], now, retentionDays);
}
