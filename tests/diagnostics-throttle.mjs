import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearAiRewriteDebugLog, recordAiRewriteDebug } from '../src/aiRewrite/debug.js';
import { extensionName } from '../src/settings/defaults.js';
import { installFakeHost } from './helpers/host.mjs';

const storageKey = `${extensionName}_ai_rewrite_debug_events`;
const criticalKey = `${extensionName}_ai_rewrite_critical_debug_events`;

function installStorage(t) {
    installFakeHost();
    const store = new Map();
    const writes = [];
    const previousStorage = globalThis.localStorage;
    globalThis.localStorage = {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => {
            writes.push(key);
            store.set(key, String(value));
        },
        removeItem: (key) => store.delete(key),
    };
    t.after(() => {
        clearAiRewriteDebugLog();
        if (previousStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previousStorage;
    });
    clearAiRewriteDebugLog();
    return { store, writes };
}

test('diagnostic storage writes are coalesced and keep only the latest events', async t => {
    const { store, writes } = installStorage(t);
    for (let index = 0; index < 100; index += 1) {
        recordAiRewriteDebug('test-throttle', { index });
    }
    await Promise.resolve();
    assert.ok(writes.length <= 2, `expected coalesced writes, got ${writes.length}`);
    const stored = JSON.parse(store.get(storageKey) || '[]');
    assert.equal(stored.length, 60);
    assert.equal(stored[0].details.index, 40);
    assert.equal(stored.at(-1).details.index, 99);
});

test('clearing diagnostics cancels pending writes without recreating either log', async t => {
    const { store, writes } = installStorage(t);
    recordAiRewriteDebug('run-start');
    clearAiRewriteDebugLog();
    await Promise.resolve();
    assert.deepEqual(writes, []);
    assert.equal(store.size, 0);
});

test('diagnostics recorded immediately after clearing persist once without earlier events', async t => {
    const { store, writes } = installStorage(t);
    recordAiRewriteDebug('run-start');
    clearAiRewriteDebugLog();
    const current = recordAiRewriteDebug('apply-success');
    const next = recordAiRewriteDebug('test-throttle');
    await Promise.resolve();
    assert.deepEqual(writes.sort(), [storageKey, criticalKey].sort());
    assert.deepEqual(JSON.parse(store.get(storageKey)), [current, next]);
    assert.deepEqual(JSON.parse(store.get(criticalKey)), [current]);
});
