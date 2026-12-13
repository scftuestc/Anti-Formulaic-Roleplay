import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { requestLegacyComposerButtonCleanup } from '../src/integrations/legacyMaintenance.js';

function installToastStub() {
    const previous = { $: globalThis.$, window: globalThis.window };
    const timers = new Set();
    globalThis.window = {
        setTimeout(callback) { const timer = setTimeout(() => { timers.delete(timer); callback(); }, 3600000); timer.unref(); timers.add(timer); return timer; },
        clearTimeout(timer) { clearTimeout(timer); timers.delete(timer); },
    };
    const messages = [];
    const chain = {
        remove() {}, addClass() { return this; }, append() {}, text(value) { messages.push(String(value)); return this; },
        find() { return this; }, detach() { return this; }, on() {}, removeClass() {},
    };
    globalThis.$ = () => ({ ...chain, attr: () => 'auto' });
    return { messages, restore() {
        for (const timer of timers) clearTimeout(timer);
        if (previous.$ === undefined) delete globalThis.$; else globalThis.$ = previous.$;
        if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    } };
}

test('legacy maintenance does not discover TavernHelper before confirmation', async () => {
    let calls = 0;
    const result = await requestLegacyComposerButtonCleanup(() => { calls++; }, async () => false);
    assert.deepEqual(result, { status: 'cancelled', removed: 0 });
    assert.equal(calls, 0);
});

test('legacy maintenance distinguishes unchanged, cleaned and unavailable results', async () => {
    const toast = installToastStub();
    try {
        for (const [removed, status] of [[0, 'unchanged'], [2, 'cleaned'], [null, 'unavailable']]) {
            let calls = 0;
            const result = await requestLegacyComposerButtonCleanup(async () => { calls++; return removed; }, async () => true);
            assert.deepEqual(result, { status, removed: removed || 0 });
            assert.equal(calls, 1);
        }
    } finally { toast.restore(); }
});

test('legacy maintenance contains read or update failures and reports them honestly', async () => {
    const toast = installToastStub();
    try {
        const result = await requestLegacyComposerButtonCleanup(async () => { throw new Error('fixture legacy write failed'); }, async () => true);
        assert.deepEqual(result, { status: 'failed', removed: 0 });
        assert.ok(toast.messages.some(message => /清理失败/u.test(message)));
    } finally { toast.restore(); }
});

test('legacy maintenance is an explicit tools action rather than an automatic helper dependency', () => {
    const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
    const events = readFileSync(new URL('../src/events.js', import.meta.url), 'utf8');
    assert.match(markup, /id="blai-legacy-composer-cleanup"/u);
    assert.match(markup, /不会在启动时自动检查/u);
    assert.match(events, /#blai-legacy-composer-cleanup/u);
    assert.match(events, /requestLegacyComposerButtonCleanup\(\)/u);
});
