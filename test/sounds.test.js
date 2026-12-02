import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync, chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {playFirstAvailableSound} from '../lib/sounds.js';

test('custom sound selection skips missing, unreadable, and non-file candidates before default fallback', () => {
    const root = mkdtempSync(join(tmpdir(), 'netpulse-sounds-'));
    const directory = join(root, 'directory.oga');
    const unreadable = join(root, 'unreadable.oga');
    const custom = join(root, 'custom.oga');
    const fallback = join(root, 'default.oga');
    const missing = join(root, 'missing.oga');
    try {
        mkdirSync(directory);
        writeFileSync(unreadable, 'unreadable sound');
        chmodSync(unreadable, 0o000);
        writeFileSync(custom, 'custom sound');
        writeFileSync(fallback, 'default sound');

        const attempts = [];
        const tryPlay = path => {
            attempts.push(path);
            try {
                const info = statSync(path);
                return info.isFile() && (info.mode & 0o444) !== 0;
            } catch (_error) {
                return false;
            }
        };

        const selected = playFirstAvailableSound([missing, directory, unreadable, custom, custom, fallback], tryPlay);
        assert.equal(selected, custom);
        assert.deepEqual(attempts, [missing, directory, unreadable, custom]);

        const fallbackAttempts = [];
        const fallbackSelected = playFirstAvailableSound([missing, fallback], path => {
            fallbackAttempts.push(path);
            return tryPlay(path);
        });
        assert.equal(fallbackSelected, fallback);
        assert.deepEqual(fallbackAttempts, [missing, fallback]);

        assert.equal(playFirstAvailableSound([missing], tryPlay), null);
    } finally {
        rmSync(root, {recursive: true, force: true});
    }
});
