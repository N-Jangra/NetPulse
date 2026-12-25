// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
const UNIT_SCALE = {
    'B/s': 1,
    'KB/s': 1_000,
    'MB/s': 1_000_000,
    'GB/s': 1_000_000_000,
    'TB/s': 1_000_000_000_000,
};
const MAX_HISTORY_INTERPOLATION_SECONDS = 5 * 60;
const HISTORY_ONLY_SAMPLE_INTERVAL_SECONDS = 60;

function timezoneId(timezone = 'system') {
    return timezone && timezone !== 'system' ? timezone : undefined;
}

// Building an Intl.DateTimeFormat is expensive, so keep one per zone. The UTC
// offset is part of the key so a system timezone change is picked up.
const formatters = new Map();
const dayKeyCache = new Map();
const MAX_CACHED_DAY_KEYS = 20000;

function zoneKey(timezone) {
    return timezoneId(timezone) ?? `system:${new Date().getTimezoneOffset()}`;
}

function formatterFor(timezone) {
    const key = zoneKey(timezone);
    let formatter = formatters.get(key);
    if (formatter)
        return formatter;
    const zone = timezoneId(timezone);
    const options = {year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23'};
    try {
        formatter = new Intl.DateTimeFormat('en-US', {...(zone ? {timeZone: zone} : {}), ...options});
    } catch (_) {
        formatter = new Intl.DateTimeFormat('en-US', options);
    }
    formatters.set(key, formatter);
    return formatter;
}

function hourParts(timestamp, timezone = 'system') {
    const formatter = formatterFor(timezone);
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp))
        .filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return {year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
        hour: Number(parts.hour), minute: Number(parts.minute)};
}

function localHourStart(timestamp, timezone = 'system') {
    const parts = hourParts(timestamp, timezone);
    const wallMinute = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const epochMinute = Math.floor(timestamp / 60_000) * 60_000;
    const offset = wallMinute - epochMinute;
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour) - offset;
}

function nextLocalHour(hourStart, timezone = 'system') {
    return localHourStart(hourStart + 60 * 60_000, timezone);
}

export function formatTrafficHourRange(hourStart, timezone = 'system') {
    const startParts = hourParts(hourStart, timezone);
    const endParts = hourParts(nextLocalHour(hourStart, timezone), timezone);
    const format = parts => `${parts.hour}:${String(parts.minute).padStart(2, '0')}`;
    return `${format(startParts)}–${format(endParts)}`;
}

export function formatTrafficHourDate(hourStart, timezone = 'system') {
    const zone = timezoneId(timezone);
    try {
        return new Intl.DateTimeFormat(undefined, {
            ...(zone ? {timeZone: zone} : {}), weekday: 'short', month: 'short', day: 'numeric',
        }).format(new Date(hourStart));
    } catch (_) {
        return new Date(hourStart).toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'});
    }
}

export function pruneTrafficHistory(buckets, now, retentionDays) {
    const cutoff = now - retentionDays * 86400_000;
    const retained = new Map();
    for (const [hour, bucket] of buckets) {
        if (bucket.hourStart >= cutoff && bucket.hourStart <= now)
            retained.set(hour, bucket);
    }
    return retained;
}

export function parseProcNetDev(contents) {
    const counters = new Map();
    for (const line of contents.split('\n')) {
        const separator = line.indexOf(':');
        if (separator < 0)
            continue;

        const iface = line.slice(0, separator).trim();
        if (!iface || iface === 'lo')
            continue;

        const values = line.slice(separator + 1).trim().split(/\s+/);
        if (values.length < 16 || !/^\d+$/.test(values[0]) || !/^\d+$/.test(values[8]))
            continue;

        try {
            counters.set(iface, {rxBytes: BigInt(values[0]), txBytes: BigInt(values[8])});
        } catch (_error) {
            // Ignore malformed kernel counter rows.
        }
    }
    return counters;
}

export function shouldSampleTraffic(trafficVisible, historyEnabled) {
    return Boolean(trafficVisible || historyEnabled);
}

export function trafficSampleInterval(trafficVisible, configuredInterval) {
    if (!trafficVisible)
        return HISTORY_ONLY_SAMPLE_INTERVAL_SECONDS;
    return Number.isFinite(configuredInterval)
        ? Math.min(60, Math.max(1, Math.round(configuredInterval)))
        : 5;
}

export function trafficInterfacesForResults(results) {
    if (results.some(result => result.id === 'default'))
        return null;
    return results.filter(result => result.iface && result.id !== 'no-active-interface')
        .map(result => result.iface);
}

export function parseProcDefaultRouteInterfaces(ipv4Routes, ipv6Routes = '') {
    const selected = new Set();
    const collectBest = candidates => {
        if (!candidates.length)
            return;
        const bestMetric = Math.min(...candidates.map(route => route.metric));
        for (const route of candidates) {
            if (route.metric === bestMetric)
                selected.add(route.iface);
        }
    };

    const ipv4 = [];
    for (const line of ipv4Routes.split('\n').slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 8 || fields[1] !== '00000000' || !fields[0])
            continue;
        const flags = Number.parseInt(fields[3], 16);
        const metric = Number.parseInt(fields[6], 16);
        if (Number.isFinite(flags) && (flags & 1) !== 0 && Number.isFinite(metric))
            ipv4.push({iface: fields[0], metric});
    }
    collectBest(ipv4);

    const ipv6 = [];
    for (const line of ipv6Routes.split('\n')) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 10 || !/^0+$/.test(fields[0]) || fields[1] !== '00' || !fields[9])
            continue;
        const metric = Number.parseInt(fields[5], 16);
        const flags = Number.parseInt(fields[8], 16);
        if (Number.isFinite(flags) && (flags & 1) !== 0 && Number.isFinite(metric))
            ipv6.push({iface: fields[9], metric});
    }
    collectBest(ipv6);
    return [...selected];
}

export function calculateTrafficRates(previous, current, elapsedSeconds, interfaces = null) {
    if (!previous || !Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0)
        return {rxBytesPerSecond: 0, txBytesPerSecond: 0};

    const included = interfaces === null ? null : new Set(interfaces);
    let received = 0;
    let sent = 0;
    for (const [iface, counters] of current) {
        if (included && !included.has(iface))
            continue;
        const before = previous.get(iface);
        if (!before)
            continue;
        const rxDelta = counterDelta(counters.rxBytes, before.rxBytes);
        const txDelta = counterDelta(counters.txBytes, before.txBytes);
        if (rxDelta !== null)
            received += rxDelta / elapsedSeconds;
        if (txDelta !== null)
            sent += txDelta / elapsedSeconds;
    }

    return {
        rxBytesPerSecond: received,
        txBytesPerSecond: sent,
    };
}

function counterDelta(current, previous) {
    if (typeof current === 'bigint' && typeof previous === 'bigint')
        return current >= previous ? Number(current - previous) : null;
    if (Number.isFinite(current) && Number.isFinite(previous))
        return current >= previous ? current - previous : null;
    return null;
}

export function formatTrafficRate(bytesPerSecond, unit = 'auto') {
    const absoluteRate = Math.max(0, Number.isFinite(bytesPerSecond) ? bytesPerSecond : 0);
    let chosenUnit = unit;
    if (chosenUnit === 'auto') {
        const candidates = Object.keys(UNIT_SCALE);
        chosenUnit = candidates[candidates.length - 1];
        for (const candidate of candidates) {
            const candidateValue = absoluteRate / UNIT_SCALE[candidate];
            const precision = candidateValue < 10 ? 1 : 0;
            if (Number(candidateValue.toFixed(precision)) < 1000 || candidate === candidates[candidates.length - 1]) {
                chosenUnit = candidate;
                break;
            }
        }
    }
    const scale = UNIT_SCALE[chosenUnit] ?? 1;
    const value = absoluteRate / scale;
    const precision = value < 10 ? 1 : 0;
    return `${value.toFixed(precision)} ${UNIT_SCALE[chosenUnit] ? chosenUnit : 'B/s'}`;
}

export function formatTrafficRates(rates, direction = 'both', presentation = 'text', unit = 'auto') {
    if (!['inbound', 'outbound', 'both', 'total', 'both-total'].includes(direction))
        direction = 'both';
    if (!['text', 'icons', 'both'].includes(presentation))
        presentation = 'text';
    const entries = [];
    if (direction === 'inbound' || direction === 'both' || direction === 'both-total')
        entries.push({label: 'IN', icon: '↓', rate: rates.rxBytesPerSecond});
    if (direction === 'outbound' || direction === 'both' || direction === 'both-total')
        entries.push({label: 'OUT', icon: '↑', rate: rates.txBytesPerSecond});
    if (direction === 'total' || direction === 'both-total')
        entries.push({label: 'TOTAL', icon: '↕', rate: Math.max(0, rates.rxBytesPerSecond) + Math.max(0, rates.txBytesPerSecond)});

    return entries.map(entry => {
        const prefix = presentation === 'icons' ? entry.icon :
            presentation === 'both' ? `${entry.icon} ${entry.label}` : entry.label;
        return `${prefix} ${formatTrafficRate(entry.rate, unit)}`;
    }).join('  ');
}

export function describeTrafficRates(rates, direction = 'both', unit = 'auto') {
    if (!['inbound', 'outbound', 'both', 'total', 'both-total'].includes(direction))
        direction = 'both';
    const unitNames = {
        'B/s': 'bytes per second',
        'KB/s': 'kilobytes per second',
        'MB/s': 'megabytes per second',
        'GB/s': 'gigabytes per second',
        'TB/s': 'terabytes per second',
    };
    const spokenRate = bytesPerSecond => {
        const formatted = formatTrafficRate(bytesPerSecond, unit);
        const [value, rateUnit] = formatted.split(' ');
        return `${value} ${unitNames[rateUnit] ?? 'bytes per second'}`;
    };
    const descriptions = [];
    if (direction === 'inbound' || direction === 'both' || direction === 'both-total')
        descriptions.push(`Incoming ${spokenRate(rates.rxBytesPerSecond)}`);
    if (direction === 'outbound' || direction === 'both' || direction === 'both-total')
        descriptions.push(`Outgoing ${spokenRate(rates.txBytesPerSecond)}`);
    if (direction === 'total' || direction === 'both-total')
        descriptions.push(`Total ${spokenRate(Math.max(0, rates.rxBytesPerSecond) + Math.max(0, rates.txBytesPerSecond))}`);
    return descriptions.join('; ');
}

export function updateTrafficHistory(buckets, rates, elapsedSeconds, timestamp, retentionDays, timezone = 'system') {
    const cutoff = timestamp - retentionDays * 86400_000;
    const next = pruneTrafficHistory(buckets, timestamp, retentionDays);
    let cursor = timestamp - Math.max(0, elapsedSeconds) * 1000;
    const inboundRate = Math.max(0, Number.isFinite(rates.rxBytesPerSecond) ? rates.rxBytesPerSecond : 0);
    const outboundRate = Math.max(0, Number.isFinite(rates.txBytesPerSecond) ? rates.txBytesPerSecond : 0);
    if (elapsedSeconds > MAX_HISTORY_INTERPOLATION_SECONDS) {
        const hourStart = localHourStart(timestamp, timezone);
        if (hourStart >= cutoff) {
            const key = String(hourStart);
            const existing = next.get(key);
            const retainedSeconds = Math.min(elapsedSeconds, retentionDays * 86400);
            next.set(key, {
                hourStart,
                rxBytes: (existing?.rxBytes ?? 0) + inboundRate * retainedSeconds,
                txBytes: (existing?.txBytes ?? 0) + outboundRate * retainedSeconds,
            });
        }
        return next;
    }
    while (cursor < timestamp) {
        const hourStart = localHourStart(cursor, timezone);
        const segmentEnd = Math.min(timestamp, nextLocalHour(hourStart, timezone));
        const segmentSeconds = (segmentEnd - cursor) / 1000;
        if (hourStart >= cutoff) {
            const key = String(hourStart);
            const existing = next.get(key);
            const bucket = {
                hourStart,
                rxBytes: existing?.rxBytes ?? 0,
                txBytes: existing?.txBytes ?? 0,
            };
            bucket.rxBytes += inboundRate * segmentSeconds;
            bucket.txBytes += outboundRate * segmentSeconds;
            next.set(key, bucket);
        }
        cursor = segmentEnd;
    }
    return next;
}

export function serializeTrafficHistory(buckets) {
    const rows = ['hour_start_epoch,inbound_bytes,outbound_bytes'];
    for (const bucket of [...buckets.values()].sort((a, b) => a.hourStart - b.hourStart))
        rows.push(`${Math.round(bucket.hourStart / 1000)},${Math.round(bucket.rxBytes)},${Math.round(bucket.txBytes)}`);
    return `${rows.join('\n')}\n`;
}

export function parseTrafficHistory(contents, now = Date.now(), retentionDays = 90, timezone = 'system') {
    return inspectTrafficHistory(contents, now, retentionDays, timezone).buckets;
}

export function inspectTrafficHistory(contents, now = Date.now(), retentionDays = 90, timezone = 'system') {
    const buckets = new Map();
    const cutoff = now - retentionDays * 86400_000;
    let invalidRows = 0;
    let futureRows = 0;
    const lines = contents.split(/\r?\n/);
    if (['hour_start_epoch,inbound_bytes,outbound_bytes', 'hour_start_utc,inbound_bytes,outbound_bytes'].includes(lines[0]?.trim()))
        lines.shift();
    else {
        invalidRows++;
        lines.shift();
    }

    for (const line of lines) {
        if (!line.trim())
            continue;
        const fields = line.split(',');
        if (fields.length !== 3) {
            invalidRows++;
            continue;
        }
        const [hour, inbound, outbound] = fields;
        const parsedHourStart = /^\d+$/.test(hour.trim()) ? Number(hour) * 1000 : Date.parse(hour);
        const rxBytes = Number(inbound);
        const txBytes = Number(outbound);
        if (!Number.isFinite(parsedHourStart) ||
            !Number.isFinite(rxBytes) || rxBytes < 0 || !Number.isFinite(txBytes) || txBytes < 0) {
            invalidRows++;
            continue;
        }
        // Older versions stored UTC-aligned buckets. Normalize them to the
        // containing local hour so the display and new samples use the same
        // clock-hour boundaries.
        const hourStart = localHourStart(parsedHourStart, timezone);
        if (hourStart > now)
            futureRows++;
        else if (hourStart >= cutoff)
            addHistoryBucket(buckets, hourStart, rxBytes, txBytes);
    }
    return {buckets, invalidRows, futureRows};
}

function addHistoryBucket(buckets, hourStart, rxBytes, txBytes) {
    const key = String(hourStart);
    const existing = buckets.get(key);
    buckets.set(key, {
        hourStart,
        rxBytes: (existing?.rxBytes ?? 0) + rxBytes,
        txBytes: (existing?.txBytes ?? 0) + txBytes,
    });
}

export function trafficDayKey(timestamp, timezone = 'system') {
    const cacheKey = `${zoneKey(timezone)}|${timestamp}`;
    let dayKey = dayKeyCache.get(cacheKey);
    if (dayKey === undefined) {
        const p = hourParts(timestamp, timezone);
        dayKey = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
        if (dayKeyCache.size >= MAX_CACHED_DAY_KEYS)
            dayKeyCache.clear();
        dayKeyCache.set(cacheKey, dayKey);
    }
    return dayKey;
}

export function trafficDayKeys(buckets, timezone = 'system') {
    return new Set([...buckets.values()].map(bucket => trafficDayKey(bucket.hourStart, timezone)));
}

export function filterTrafficByDay(buckets, dayKey, timezone = 'system') {
    if (!dayKey)
        return buckets;
    return new Map([...buckets].filter(([, bucket]) => trafficDayKey(bucket.hourStart, timezone) === dayKey));
}

export function summarizeTrafficHistory(buckets) {
    let rxBytes = 0;
    let txBytes = 0;
    for (const bucket of buckets.values()) {
        rxBytes += Number.isFinite(bucket.rxBytes) ? Math.max(0, bucket.rxBytes) : 0;
        txBytes += Number.isFinite(bucket.txBytes) ? Math.max(0, bucket.txBytes) : 0;
    }
    return {rxBytes, txBytes};
}

export function resolveHistoryWarningCount(invalidRows, savedWarningCount) {
    return invalidRows > 0 ? invalidRows : savedWarningCount;
}

export function formatHistoryBytes(bytes) {
    const amount = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
    if (amount >= 1_000_000_000)
        return `${(amount / 1_000_000_000).toFixed(1)} GB`;
    if (amount >= 1_000_000)
        return `${(amount / 1_000_000).toFixed(1)} MB`;
    if (amount >= 1_000)
        return `${(amount / 1_000).toFixed(1)} KB`;
    return `${Math.round(amount)} B`;
}

export function speedTestHttpError(statusCode) {
    if (statusCode === 200 || statusCode === 206)
        return null;
    if (statusCode === 404)
        return 'Test file not found (HTTP 404)';
    if (statusCode === 401 || statusCode === 403)
        return `Test URL access denied (HTTP ${statusCode})`;
    if (statusCode === 429)
        return 'Test server is busy (HTTP 429)';
    if (statusCode >= 500)
        return `Test server error (HTTP ${statusCode})`;
    return `Test request failed (HTTP ${statusCode})`;
}

export function formatSpeedTestError(error, maxLength = 38) {
    const message = String(error ?? '').replace(/\s+/g, ' ').trim() || 'Could not download test file';
    return message.length > maxLength
        ? `${message.slice(0, maxLength - 1).trimEnd()}…`
        : message;
}

// Speed units. Test results are measured in megabits per second internally.
export const SPEED_UNITS = {
    kbit: {label: 'Kb/s', name: 'Kilobits per second', factor: 1000},
    kbyte: {label: 'KB/s', name: 'Kilobytes per second', factor: 125},
    mbit: {label: 'Mb/s', name: 'Megabits per second', factor: 1},
    mbyte: {label: 'MB/s', name: 'Megabytes per second', factor: 1 / 8},
    gbit: {label: 'Gb/s', name: 'Gigabits per second', factor: 1 / 1000},
    gbyte: {label: 'GB/s', name: 'Gigabytes per second', factor: 1 / 8000},
};

export function resolveSpeedUnit(setting, mbps = null) {
    if (setting !== 'auto' && SPEED_UNITS[setting])
        return SPEED_UNITS[setting];
    if (Number.isFinite(mbps) && mbps >= 1000)
        return SPEED_UNITS.gbit;
    if (Number.isFinite(mbps) && mbps > 0 && mbps < 1)
        return SPEED_UNITS.kbit;
    return SPEED_UNITS.mbit;
}

export function formatSpeed(mbps, setting = 'auto') {
    const unit = resolveSpeedUnit(setting, mbps);
    if (!Number.isFinite(mbps))
        return {value: '—', unit: unit.label, name: unit.name};
    const v = mbps * unit.factor;
    return {value: v.toFixed(v >= 100 ? 0 : v >= 1 ? 1 : 2), unit: unit.label, name: unit.name};
}
