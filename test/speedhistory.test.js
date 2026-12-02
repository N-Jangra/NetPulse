import test from 'node:test';
import assert from 'node:assert/strict';
import {appendSpeedHistory, parseSpeedHistory, serializeSpeedHistory} from '../lib/speedhistory.js';

const NOW = Date.UTC(2026, 11, 2, 12);

test('speed history round-trips and skips bad rows', () => {
    const entries = appendSpeedHistory([], [{time: NOW - 1000, iface: 'enp8s0', down: 40, up: 38, latency: 14, jitter: 0.3}], NOW, 90);
    const text = serializeSpeedHistory(entries) + 'not json\n{"time":"x"}\n';
    const parsed = parseSpeedHistory(text, NOW, 90);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.invalidRows, 2);
    assert.equal(parsed.entries[0].down, 40);
});

test('speed history drops entries older than the retention period', () => {
    const old = {time: NOW - 100 * 86400_000, iface: 'wlp9s0', down: 1, up: 1, latency: 1, jitter: 0};
    const fresh = {time: NOW - 86400_000, iface: 'wlp9s0', down: 2, up: 2, latency: 2, jitter: 0};
    assert.deepEqual(appendSpeedHistory([old], [fresh], NOW, 30).map(e => e.down), [2]);
});
