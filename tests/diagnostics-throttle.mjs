import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearAiRewriteDebugLog, getAiRewriteDebugDisplayText, getAiRewriteRuntimeLog, recordAiRewriteDebug } from '../src/aiRewrite/debug.js';
import { installGlobals } from './helpers/globals.mjs';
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

test('diagnostics keep classified response failures but omit native proxy credentials', async t => {
    const { store } = installStorage(t);
    recordAiRewriteDebug('fetch-start', {
        proxy_password: 'private', base_url: 'https://private.invalid', reverse_proxy: 'private',
        custom_include_body: '{"headers":"private"}', responses_url: 'private',
    });
    recordAiRewriteDebug('request-error', { reason: 'output_truncated' });
    await Promise.resolve();
    assert.doesNotMatch(JSON.stringify([...store]), /private/);
    assert.equal(getAiRewriteRuntimeLog().at(-1).details.reason, 'output_truncated');
});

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
    assert.equal(clearAiRewriteDebugLog(), true);
    await Promise.resolve();
    assert.deepEqual(writes, []);
    assert.equal(store.size, 0);
});

for (const denied of [storageKey, criticalKey]) {
    test(`clearing logs reports a blocked removal of ${denied} without reloading stale events`, async t => {
        const { store } = installStorage(t);
        recordAiRewriteDebug('run-start');
        await Promise.resolve();
        t.mock.method(localStorage, 'removeItem', key => {
            if (key === denied) throw new Error('access denied');
            store.delete(key);
        });

        assert.equal(clearAiRewriteDebugLog(), false);
        assert.deepEqual([...store.keys()], [denied]);
        assert.deepEqual(getAiRewriteRuntimeLog(), []);
        const next = recordAiRewriteDebug('apply-success');
        await Promise.resolve();
        assert.deepEqual(getAiRewriteRuntimeLog(), [next]);
        assert.deepEqual(JSON.parse(store.get(denied)), [next]);
    });
}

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

test('same-millisecond events keep order and multiplicity across both logs and reload', async t => {
    const { store } = installStorage(t);
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const events = [
        recordAiRewriteDebug('request-group', { attempt: 1 }),
        recordAiRewriteDebug('fetch-start'),
        recordAiRewriteDebug('fetch-start'),
        recordAiRewriteDebug('request-error', { reason: '请求超时' }, 'warn'),
    ];
    await Promise.resolve();
    assert.deepEqual(getAiRewriteRuntimeLog(), events);
    const snapshot = [...store];
    clearAiRewriteDebugLog();
    for (const [key, value] of snapshot) store.set(key, value);
    assert.deepEqual(getAiRewriteRuntimeLog(), events);
    assert.equal(getAiRewriteRuntimeLog().at(-1).level, 'warn');
    assert.match(getAiRewriteDebugDisplayText(), /警告.*request-error/);
});

test('live diagnostics retain critical failures and agree with the log after ordinary events roll over', async t => {
    const { store } = installStorage(t);
    const panel = { closest: () => ({ getAttribute: () => 'false' }) };
    t.after(installGlobals({ document: { getElementById: () => panel } }));
    recordAiRewriteDebug('parse-failed', { reason: 'invalid-rewrite-value' }, 'warn');
    for (let index = 0; index < 61; index++) recordAiRewriteDebug('test-throttle', { index });
    await Promise.resolve();
    assert.match(panel.textContent, /invalid-rewrite-value/);
    assert.equal(panel.textContent, getAiRewriteDebugDisplayText());
    assert.equal(JSON.parse(store.get(criticalKey))[0].level, 'warn');
    assert.equal(getAiRewriteRuntimeLog().length, 61);
});
