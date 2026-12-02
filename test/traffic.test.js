import test from 'node:test';
import assert from 'node:assert/strict';
import {
    calculateTrafficRates,
    describeTrafficRates,
    formatTrafficHourRange,
    formatTrafficRate,
    formatTrafficRates,
    parseProcNetDev,
    parseProcDefaultRouteInterfaces,
    parseTrafficHistory,
    serializeTrafficHistory,
    updateTrafficHistory,
    formatHistoryBytes,
    pruneTrafficHistory,
    summarizeTrafficHistory,
    formatSpeedTestError,
    inspectTrafficHistory,
    resolveHistoryWarningCount,
    speedTestHttpError,
    shouldSampleTraffic,
    trafficSampleInterval,
    trafficInterfacesForResults,
} from '../lib/traffic.js';

const localHour = (year, month, day, hour) => new Date(year, month - 1, day, hour).getTime();
const startOfLocalHour = timestamp => {
    const date = new Date(timestamp);
    date.setMinutes(0, 0, 0);
    return date.getTime();
};

test('proc network counters parse receive and transmit bytes and omit loopback', () => {
    const counters = parseProcNetDev(`Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n  enp8s0: 100 1 0 0 0 0 0 0 200 2 0 0 0 0 0 0\n  lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0`);
    assert.deepEqual([...counters.keys()], ['enp8s0']);
    assert.deepEqual(counters.get('enp8s0'), {rxBytes: 100n, txBytes: 200n});
});

test('default-route fallback selects active lowest-metric IPv4 and IPv6 routes', () => {
    const ipv4 = `Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT
eth0 00000000 010200C0 0003 0 0 00000014 00000000 0 0 0
wifi0 00000000 010200C0 0003 0 0 00000005 00000000 0 0 0
down0 00000000 010200C0 0002 0 0 00000001 00000000 0 0 0
route0 00000001 010200C0 0003 0 0 00000000 00000000 0 0 0`;
    const ipv6 = `00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 00000008 00000000 00000000 00000001 cellular0
00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 00000020 00000000 00000000 00000001 wifi6
00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 00000001 00000000 00000000 00000000 down6`;
    assert.deepEqual(parseProcDefaultRouteInterfaces(ipv4, ipv6), ['wifi0', 'cellular0']);
    assert.deepEqual(parseProcDefaultRouteInterfaces('', ''), []);
});

test('background traffic sampling runs only when rates or history need it', () => {
    assert.equal(shouldSampleTraffic(false, false), false);
    assert.equal(shouldSampleTraffic(true, false), true);
    assert.equal(shouldSampleTraffic(false, true), true);
    assert.equal(shouldSampleTraffic(true, true), true);
});

test('history-only sampling uses a low-load one-minute interval', () => {
    assert.equal(trafficSampleInterval(false, 1), 60);
    assert.equal(trafficSampleInterval(false, 10), 60);
    assert.equal(trafficSampleInterval(true, 1), 1);
    assert.equal(trafficSampleInterval(true, 5), 5);
    assert.equal(trafficSampleInterval(true, 120), 60);
    assert.equal(trafficSampleInterval(true, Number.NaN), 5);
});

test('traffic sampling follows the active interface results selected for monitoring', () => {
    assert.deepEqual(trafficInterfacesForResults([
        {id: 'eth0', iface: 'eth0', internet: {online: true}},
        {id: 'wlan0', iface: 'wlan0', internet: {online: false}},
    ]), ['eth0', 'wlan0']);
    assert.deepEqual(trafficInterfacesForResults([{id: 'no-active-interface', iface: ''}]), []);
    assert.equal(trafficInterfacesForResults([{id: 'default', iface: ''}]), null);
});

test('rates aggregate only selected active interfaces', () => {
    const before = new Map([
        ['enp8s0', {rxBytes: 100, txBytes: 300}],
        ['wlan0', {rxBytes: 500, txBytes: 800}],
    ]);
    const after = new Map([
        ['enp8s0', {rxBytes: 300, txBytes: 500}],
        ['wlan0', {rxBytes: 900, txBytes: 1000}],
    ]);
    assert.deepEqual(calculateTrafficRates(before, after, 2, ['enp8s0']), {
        rxBytesPerSecond: 100, txBytesPerSecond: 100,
    });
    assert.deepEqual(calculateTrafficRates(before, after, 2), {
        rxBytesPerSecond: 300, txBytesPerSecond: 200,
    });
});

test('first sample, new interface, and reset counters do not create spikes', () => {
    const after = new Map([
        ['new0', {rxBytes: 1000, txBytes: 1000}],
        ['reset0', {rxBytes: 5, txBytes: 10}],
    ]);
    const before = new Map([['reset0', {rxBytes: 50, txBytes: 20}]]);
    assert.deepEqual(calculateTrafficRates(null, after, 1), {rxBytesPerSecond: 0, txBytesPerSecond: 0});
    assert.deepEqual(calculateTrafficRates(before, after, 1), {rxBytesPerSecond: 0, txBytesPerSecond: 0});
});

test('64-bit Linux counters retain precision above JavaScript safe integers', () => {
    const before = new Map([['enp8s0', {rxBytes: 9_007_199_254_740_990n, txBytes: 10n}]]);
    const after = new Map([['enp8s0', {rxBytes: 9_007_199_254_741_000n, txBytes: 30n}]]);
    assert.deepEqual(calculateTrafficRates(before, after, 2), {
        rxBytesPerSecond: 5, txBytesPerSecond: 10,
    });
});

test('invalid elapsed time produces zero rates', () => {
    const counters = new Map([['enp8s0', {rxBytes: 100, txBytes: 100}]]);
    assert.deepEqual(calculateTrafficRates(counters, counters, 0), {rxBytesPerSecond: 0, txBytesPerSecond: 0});
});

test('automatic and fixed human-readable units format correctly', () => {
    assert.equal(formatTrafficRate(0), '0.0 B/s');
    assert.equal(formatTrafficRate(1500), '1.5 KB/s');
    assert.equal(formatTrafficRate(2_500_000), '2.5 MB/s');
    assert.equal(formatTrafficRate(1_500_000_000), '1.5 GB/s');
    assert.equal(formatTrafficRate(2_500_000_000_000), '2.5 TB/s');
    assert.equal(formatTrafficRate(2_500_000_000_000, 'TB/s'), '2.5 TB/s');
    assert.equal(formatTrafficRate(1_500_000, 'KB/s'), '1500 KB/s');
    assert.equal(formatTrafficRate(999_500), '1.0 MB/s');
    assert.equal(formatTrafficRate(999_500_000), '1.0 GB/s');
    assert.equal(formatTrafficRate(999_500_000_000), '1.0 TB/s');
    assert.equal(formatTrafficRate(999_499), '999 KB/s');
});

test('direction and presentation choices control the panel label', () => {
    const rates = {rxBytesPerSecond: 1500, txBytesPerSecond: 2500};
    assert.equal(formatTrafficRates(rates, 'inbound', 'text'), 'IN 1.5 KB/s');
    assert.equal(formatTrafficRates(rates, 'outbound', 'icons'), '↑ 2.5 KB/s');
    assert.equal(formatTrafficRates(rates, 'both', 'both'), '↓ IN 1.5 KB/s  ↑ OUT 2.5 KB/s');
    assert.equal(formatTrafficRates(rates, 'total', 'text'), 'TOTAL 4.0 KB/s');
    assert.equal(formatTrafficRates(rates, 'both-total', 'text'), 'IN 1.5 KB/s  OUT 2.5 KB/s  TOTAL 4.0 KB/s');
    assert.equal(formatTrafficRates(rates, 'invalid'), formatTrafficRates(rates, 'both'));
});

test('accessible traffic description follows the visible direction and unit choices', () => {
    const rates = {rxBytesPerSecond: 1_500_000, txBytesPerSecond: 2_500_000};
    assert.equal(describeTrafficRates(rates, 'inbound'), 'Incoming 1.5 megabytes per second');
    assert.equal(describeTrafficRates(rates, 'outbound', 'KB/s'), 'Outgoing 2500 kilobytes per second');
    assert.equal(describeTrafficRates(rates, 'both', 'MB/s'),
        'Incoming 1.5 megabytes per second; Outgoing 2.5 megabytes per second');
    assert.equal(describeTrafficRates(rates, 'both-total', 'MB/s'),
        'Incoming 1.5 megabytes per second; Outgoing 2.5 megabytes per second; Total 4.0 megabytes per second');
    assert.equal(describeTrafficRates(rates, 'invalid'), describeTrafficRates(rates, 'both'));
});

test('hourly traffic history accumulates byte totals and expires old buckets', () => {
    const hour = localHour(2023, 11, 14, 22) + 30 * 60_000;
    let history = updateTrafficHistory(new Map(), {
        rxBytesPerSecond: 100, txBytesPerSecond: 50,
    }, 10, hour, 1);
    history = updateTrafficHistory(history, {
        rxBytesPerSecond: 200, txBytesPerSecond: 25,
    }, 5, hour + 5_000, 1);
    const bucket = [...history.values()][0];
    assert.equal(bucket.rxBytes, 2000);
    assert.equal(bucket.txBytes, 625);

    const expired = updateTrafficHistory(history, {
        rxBytesPerSecond: 1, txBytesPerSecond: 1,
    }, 1, hour + 2 * 86400_000, 1);
    assert.equal(expired.size, 1);

    const nextHour = updateTrafficHistory(history, {
        rxBytesPerSecond: 10, txBytesPerSecond: 5,
    }, 1, hour + 3600_000, 1);
    assert.equal(nextHour.size, 2);
});

test('retention pruning preserves current session buckets without re-reading the CSV', () => {
    const now = localHour(2025, 6, 10, 12);
    const old = now - 4 * 86400_000;
    const recent = now - 3600_000;
    const buckets = new Map([
        [String(old), {hourStart: old, rxBytes: 100, txBytes: 200}],
        [String(recent), {hourStart: recent, rxBytes: 300, txBytes: 400}],
    ]);
    const pruned = pruneTrafficHistory(buckets, now, 2);
    assert.deepEqual([...pruned.keys()], [String(recent)]);
    assert.equal(pruned.get(String(recent)).rxBytes, 300);
});

test('a sample spanning an hour boundary is split between the covered hours', () => {
    const boundary = localHour(2025, 1, 1, 10);
    const history = updateTrafficHistory(new Map(), {
        rxBytesPerSecond: 100, txBytesPerSecond: 40,
    }, 20, boundary + 10_000, 30);
    const earlierHour = history.get(String(boundary - 3600_000));
    const currentHour = history.get(String(boundary));
    assert.equal(earlierHour.rxBytes, 1_000);
    assert.equal(earlierHour.txBytes, 400);
    assert.equal(currentHour.rxBytes, 1_000);
    assert.equal(currentHour.txBytes, 400);
});

test('a long sample gap preserves totals without fabricating hourly distribution', () => {
    const timestamp = new Date(2025, 0, 1, 12, 30).getTime();
    const oldHour = startOfLocalHour(timestamp - 3 * 3600_000);
    const existing = new Map([[String(oldHour), {hourStart: oldHour, rxBytes: 100, txBytes: 50}]]);
    const history = updateTrafficHistory(existing, {
        rxBytesPerSecond: 10, txBytesPerSecond: 4,
    }, 6 * 3600, timestamp, 30);
    assert.equal(history.has(String(oldHour)), true);
    assert.equal(history.size, 2);
    const currentHour = history.get(String(startOfLocalHour(timestamp)));
    assert.equal(currentHour.rxBytes, 216_000);
    assert.equal(currentHour.txBytes, 86_400);
});

test('long history gaps are capped to the configured retention window', () => {
    const timestamp = localHour(2025, 1, 2, 12);
    const history = updateTrafficHistory(new Map(), {
        rxBytesPerSecond: 2, txBytesPerSecond: 3,
    }, 3 * 86400, timestamp, 1);
    const currentHour = history.get(String(startOfLocalHour(timestamp)));
    assert.equal(currentHour.rxBytes, 172_800);
    assert.equal(currentHour.txBytes, 259_200);
});

test('CSV history serializes and parses hourly totals within retention', () => {
    const hour = localHour(2025, 2, 2, 3);
    const buckets = new Map([[String(hour), {hourStart: hour, rxBytes: 1234, txBytes: 5678}]]);
    const csv = serializeTrafficHistory(buckets);
    assert.match(csv, /^hour_start_epoch,inbound_bytes,outbound_bytes\n/);
    assert.equal(parseTrafficHistory(csv, hour + 1000, 30).get(String(hour)).txBytes, 5678);
    assert.equal(parseTrafficHistory(csv, hour + 31 * 86400_000, 30).size, 0);
    assert.equal(parseTrafficHistory(`${csv}not-a-date,broken,broken\n`, hour + 1000, 30).size, 1);
    const offHour = hour + 15 * 60_000;
    const offHourCsv = serializeTrafficHistory(new Map([[String(offHour), {hourStart: offHour, rxBytes: 10, txBytes: 20}]]));
    const merged = parseTrafficHistory(`${csv}${offHourCsv.split('\n').slice(1).join('\n')}`, hour + 3600_000, 30);
    assert.equal(merged.size, 1);
    assert.deepEqual(merged.get(String(hour)), {hourStart: hour, rxBytes: 1244, txBytes: 5698});
    const future = localHour(2025, 2, 3, 3);
    const futureCsv = serializeTrafficHistory(new Map([[String(future), {hourStart: future, rxBytes: 10, txBytes: 20}]]));
    assert.equal(parseTrafficHistory(futureCsv, hour, 30).size, 0);
});

test('history inspection reports malformed rows while keeping valid retained data', () => {
    const hour = localHour(2025, 2, 2, 3);
    const valid = serializeTrafficHistory(new Map([
        [String(hour), {hourStart: hour, rxBytes: 1234, txBytes: 5678}],
    ]));
    const inspected = inspectTrafficHistory(`${valid}not-a-date,broken,broken\nmissing-columns\n`, hour + 1000, 30);
    assert.equal(inspected.invalidRows, 2);
    assert.equal(inspected.buckets.get(String(hour)).rxBytes, 1234);

    const invalidOnly = inspectTrafficHistory('wrong-header\nnot-a-date,broken,broken\n', hour + 1000, 30);
    assert.equal(invalidOnly.invalidRows, 2);
    assert.equal(invalidOnly.buckets.size, 0);
});

test('hourly history uses local clock-hour ranges', () => {
    const seven = localHour(2025, 2, 2, 7);
    assert.equal(formatTrafficHourRange(seven), '7:00–8:00');
    assert.equal(formatTrafficHourRange(localHour(2025, 2, 2, 8)), '8:00–9:00');
});

test('history buckets and labels use the selected timezone', () => {
    const sampleAt = Date.parse('2025-01-15T12:34:00Z');
    const history = updateTrafficHistory(new Map(), {
        rxBytesPerSecond: 10, txBytesPerSecond: 5,
    }, 60, sampleAt, 30, 'Asia/Kolkata');
    const bucket = [...history.values()][0];
    assert.equal(bucket.hourStart, Date.parse('2025-01-15T12:30:00Z'));
    assert.equal(formatTrafficHourRange(bucket.hourStart, 'Asia/Kolkata'), '18:00–19:00');
});

test('history corruption warning persists after cleanup and clears only on a clean refresh', () => {
    assert.equal(resolveHistoryWarningCount(2, 0), 2);
    assert.equal(resolveHistoryWarningCount(0, 2), 2);
    assert.equal(resolveHistoryWarningCount(0, 0), 0);
    assert.equal(resolveHistoryWarningCount(1, 0), 1);
});

test('history totals use readable units', () => {
    assert.equal(formatHistoryBytes(500), '500 B');
    assert.equal(formatHistoryBytes(12_500), '12.5 KB');
    assert.equal(formatHistoryBytes(2_500_000), '2.5 MB');
});

test('history summary totals include every retained bucket, not just the visible rows', () => {
    const buckets = new Map(Array.from({length: 50}, (_, index) => [
        `hour-${index}`, {hourStart: index, rxBytes: 100, txBytes: 200},
    ]));
    buckets.set('invalid', {hourStart: 51, rxBytes: -100, txBytes: Number.NaN});
    assert.deepEqual(summarizeTrafficHistory(buckets), {rxBytes: 5_000, txBytes: 10_000});
});

test('speed test accepts successful download responses and explains HTTP failures', () => {
    assert.equal(speedTestHttpError(200), null);
    assert.equal(speedTestHttpError(206), null);
    assert.equal(speedTestHttpError(404), 'Test file not found (HTTP 404)');
    assert.equal(speedTestHttpError(403), 'Test URL access denied (HTTP 403)');
    assert.equal(speedTestHttpError(429), 'Test server is busy (HTTP 429)');
    assert.equal(speedTestHttpError(503), 'Test server error (HTTP 503)');
    assert.equal(speedTestHttpError(204), 'Test request failed (HTTP 204)');
});

test('speed test failure detail is whitespace-normalized and kept compact', () => {
    assert.equal(formatSpeedTestError('  Connection   refused  '), 'Connection refused');
    assert.equal(formatSpeedTestError('x'.repeat(50)), `${'x'.repeat(37)}…`);
    assert.equal(formatSpeedTestError(''), 'Could not download test file');
});
