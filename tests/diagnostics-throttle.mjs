import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearAiRewriteDebugLog, recordAiRewriteDebug } from '../src/aiRewrite/debug.js';
import { extensionName } from '../src/settings/defaults.js';
import { installFakeHost, makeSettings } from './helpers/host.mjs';

const storageKey = `${extensionName}_ai_rewrite_debug_events`;

test('diagnostic storage writes are coalesced', async () => {
    installFakeHost({ settings: makeSettings({ logLevel: 0 }) });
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
    try {
        clearAiRewriteDebugLog();
        for (let index = 0; index < 100; index += 1) {
            recordAiRewriteDebug('test-throttle', { index });
        }
        assert.ok(writes.length <= 2, `expected coalesced writes, got ${writes.length}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        const stored = JSON.parse(store.get(storageKey) || '[]');
        assert.equal(stored.length, 60);
        assert.equal(stored.at(-1).details.index, 99);
    } finally {
        clearAiRewriteDebugLog();
        if (previousStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previousStorage;
    }
});
