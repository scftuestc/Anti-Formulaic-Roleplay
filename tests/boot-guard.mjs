import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred } from './helpers/async.mjs';
import { readFileSync } from 'node:fs';

test('boot guard retries after failure and ignores concurrent or repeated runs', async () => {
    const { createBootGuard } = await import('../src/host/bootGuard.js');
    const guard = createBootGuard();
    assert.equal(guard.getState(), 'idle');
    let attempts = 0;
    await assert.rejects(guard.run(async () => {
        attempts += 1;
        throw new Error('fixture boot failure');
    }), /fixture boot failure/u);
    assert.equal(guard.getState(), 'idle');

    const gate = deferred();
    const first = guard.run(async () => {
        attempts += 1;
        await gate.promise;
    });
    assert.equal(await guard.run(async () => { attempts += 100; }), false);
    gate.resolve();
    assert.equal(await first, true);
    assert.equal(guard.getState(), 'ready');
    assert.equal(await guard.run(async () => { attempts += 100; }), false);
    assert.equal(attempts, 2);
});

test('settings migration imports without host modules', async () => {
    const module = await import('../src/settings/migration.js');
    assert.equal(typeof module.ensureSettingsShape, 'function');
});

test('index boot path uses the retryable guard', () => {
    const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    assert.match(source, /createBootGuard/u);
    assert.match(source, /await presetMigration/u);
    assert.doesNotMatch(source, /ensureSettingsShape\(/u);
    assert.doesNotMatch(source, /let isBooted/u);
    assert.match(source, /syncComposerButton\(extension_settings\[extensionName\]\.showComposerAiRewriteButton\)/u);
    assert.doesNotMatch(source, /LegacyComposerButton|legacyMaintenance|syncComposerButtonScript/u);
});
