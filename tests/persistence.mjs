import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { deferred } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import {
    flushIncrementalChatSave, queueIncrementalChatSave,
    queueIncrementalChatSaveAfterHostSwipeSlot, resetIncrementalChatSaveState,
} from '../src/chat/persistence.js';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog } from '../src/aiRewrite/debug.js';
import { initAppContext } from '../src/host/appContext.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { installAppContext, installChatChangeEvents, installFakeHost } from './helpers/host.mjs';

beforeEach(t => {
    installAppContext(t);
    resetIncrementalChatSaveState();
    clearAiRewriteDebugLog();
});

function saveEvents() {
    return getAiRewriteRuntimeLog().filter(event => event.stage === 'incremental-save').map(event => event.details);
}

test('queued saves prefer the current host context and fall back only when its save method is absent', async () => {
    const calls = [];
    const { host } = installFakeHost({
        context: {
            chatMetadata: { integrity: 'first' },
            async saveChat() { calls.push('original'); },
        },
        saveChat: async () => { calls.push('fallback'); },
    });
    let current = host;
    initAppContext({ getSillyTavernContext: () => current });

    // The host may return a new context object for the same open chat.
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    current = {
        ...host,
        async saveChat() {
            calls.push('current');
            this.chatMetadata.integrity = 'second';
        },
    };
    await flushIncrementalChatSave();
    assert.deepEqual(calls, ['original', 'current']);
    assert.deepEqual(saveEvents().map(event => event.outcome), ['unconfirmed', 'success']);

    delete current.saveChat;
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    assert.deepEqual(calls, ['original', 'current', 'fallback']);
    assert.equal(saveEvents().at(-1).outcome, 'unconfirmed');
});

test('same-named chats are scoped to the character avatar or group, including reused host arrays', () => {
    const { host } = installFakeHost({ context: { characterId: 0, characters: [{ avatar: 'a.png' }] } });
    const first = getCurrentChatIdentity();
    host.characters[0] = { avatar: 'b.png' };
    const second = getCurrentChatIdentity();
    host.groupId = 'b.png';
    const group = getCurrentChatIdentity();
    host.characterId = 1;
    assert.equal(getCurrentChatIdentity(), group);
    host.groupId = 'other';
    assert.equal(new Set([first, second, group, getCurrentChatIdentity()]).size, 4);
});

test('a rejected save cannot retry against another owner or a chat reopened via CHAT_CHANGED', async t => {
    for (const reopen of [false, true]) {
        resetIncrementalChatSaveState();
        clearAiRewriteDebugLog();
        const calls = [];
        const { host } = installFakeHost({
            context: { characterId: 0, characters: [{ avatar: 'a.png' }, { avatar: 'b.png' }] },
            saveChat: async () => {
                calls.push(host.characterId);
                if (calls.length === 1) throw new Error('fixture failure');
            },
        });
        const events = reopen ? installChatChangeEvents(t) : null;
        if (events) bindHostLifecycleEvents();
        queueIncrementalChatSave();
        host.characterId = 1;
        if (reopen) {
            await events.emit('CHAT_CHANGED', host.chatId);
            host.characterId = 0;
            await events.emit('CHAT_CHANGED', host.chatId);
            await settle();
        }
        await flushIncrementalChatSave();
        assert.deepEqual(calls, [0]);
        assert.ok(saveEvents().some(event => event.outcome === 'discarded-chat-switch'));
    }
});

test('a false host result retries the context save once without invoking the fallback', async () => {
    let calls = 0;
    const chatMetadata = { integrity: 'first' };
    let fallbackCalls = 0;
    installFakeHost({
        context: {
            chatMetadata,
            async saveChat() {
                if (++calls === 1) return false;
                chatMetadata.integrity = 'second';
            },
        },
        saveChat: async () => { fallbackCalls++; },
    });
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    assert.equal(calls, 2);
    assert.equal(fallbackCalls, 0);
    assert.deepEqual(saveEvents().map(event => event.outcome), ['success']);
});

test('a different chat or a missing integrity cannot confirm an in-flight save', async () => {
    for (const switched of [true, false]) {
        resetIncrementalChatSaveState();
        clearAiRewriteDebugLog();
        const { host } = installFakeHost({ context: { chatMetadata: { integrity: 'first' } } });
        queueIncrementalChatSave();
        if (switched) host.chatId = 'other';
        host.chatMetadata = { integrity: switched ? 'second' : '' };
        await flushIncrementalChatSave();
        assert.equal(saveEvents()[0].outcome, 'unconfirmed');
        assert.equal(saveEvents()[0].integrityChanged, false);
    }
});

for (const path of ['timer', 'flush', 'chat-changed', 'replacement']) {
    test(`deferred Swipe save keeps its original chat on ${path}`, async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        const calls = [];
        const { host } = installFakeHost({ saveChat: async () => calls.push(host.chatId) });
        queueIncrementalChatSaveAfterHostSwipeSlot();
        host.chatId = 'other';
        if (path === 'timer') {
            t.mock.timers.tick(1);
            assert.equal(saveEvents()[0]?.outcome, 'discarded-chat-switch');
        }
        if (path === 'chat-changed') resetIncrementalChatSaveState();
        if (path === 'replacement') queueIncrementalChatSaveAfterHostSwipeSlot();
        await flushIncrementalChatSave();
        assert.deepEqual(calls, path === 'replacement' ? ['other'] : []);
        assert.equal(saveEvents().filter(event => event.outcome === 'discarded-chat-switch').length, 1);
    });
}

function blockFirstSave(t) {
    const gate = deferred();
    t.after(() => gate.resolve());
    const captures = [];
    const { host } = installFakeHost({
        saveChat: async () => {
            captures.push(getCurrentChatIdentity());
            if (captures.length === 1) await gate.promise;
        },
    });
    return { host, captures, release: gate.resolve };
}

test('queued saves coalesce while a save is in flight', async t => {
    const { captures, release } = blockFirstSave(t);
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    assert.equal(captures.length, 1);
    release();
    await flushIncrementalChatSave();
    assert.equal(captures.length, 2);
});

test('flush waits for in-flight and pending saves', async t => {
    const { captures, release } = blockFirstSave(t);
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    const completed = t.mock.fn(result => result);
    const flushed = flushIncrementalChatSave().then(completed);
    await settle();
    assert.equal(completed.mock.callCount(), 0);
    assert.equal(captures.length, 1);
    release();
    assert.equal(await flushed, true);
    assert.equal(captures.length, 2);
});

test('flush drains a deferred host swipe save', async () => {
    let calls = 0;
    installFakeHost({ saveChat: async () => { calls += 1; } });
    queueIncrementalChatSaveAfterHostSwipeSlot();
    assert.equal(await flushIncrementalChatSave(), true);
    assert.equal(calls, 1);
});

test('a save queued for a new chat is dispatched before the previous save settles', async t => {
    const { host, captures, release } = blockFirstSave(t);
    queueIncrementalChatSave();
    assert.equal(captures.length, 1);
    host.chatId = 'chat-b';
    queueIncrementalChatSave();
    assert.deepEqual(captures, ['host:fixture-chat', 'host:chat-b']);
    host.chatId = 'chat-c';
    release();
    await flushIncrementalChatSave();
    assert.deepEqual(captures, ['host:fixture-chat', 'host:chat-b']);
});

test('a pending save that cannot follow its chat switch is reported', async t => {
    const { host, captures, release } = blockFirstSave(t);
    queueIncrementalChatSave();
    assert.equal(captures.length, 1);
    queueIncrementalChatSave();
    host.chatId = 'other-chat';
    release();
    await flushIncrementalChatSave();
    assert.equal(captures.length, 1);
    assert.ok(saveEvents().some(event => event.outcome === 'discarded-chat-switch'), 'the discarded save must be recorded');
});

test('a thrown save is retried once before surfacing failure', async () => {
    let calls = 0;
    installFakeHost({
        saveChat: async () => {
            calls += 1;
            if (calls === 1) throw new Error('fixture save failure');
        },
    });
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    assert.equal(calls, 2);
});

test('incremental saves record an outcome without chat content', async () => {
    installFakeHost();
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    const events = saveEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].outcome, 'unconfirmed');
    assert.equal(Object.hasOwn(events[0], 'chat'), false);
});

test('incremental saves report success when integrity changes', async () => {
    const chatMetadata = { integrity: 'before-save' };
    installFakeHost({
        context: { chatMetadata },
        saveChat: async () => { chatMetadata.integrity = 'after-save'; },
    });
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    const [event] = saveEvents();
    assert.equal(event.outcome, 'success');
    assert.equal(event.integrityChanged, true);
});

test('incremental saves report unavailable when no host save function exists', async () => {
    installFakeHost({ saveChat: null });
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    const [event] = saveEvents();
    assert.equal(event.outcome, 'unavailable');
    assert.equal(event.integrityChanged, false);
});

test('incremental saves report unconfirmed when integrity does not change', async () => {
    installFakeHost({
        context: { chatMetadata: { integrity: 'unchanged' } },
        saveChat: async () => {},
    });
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    const [event] = saveEvents();
    assert.equal(event.outcome, 'unconfirmed');
    assert.equal(event.integrityChanged, false);
});

test('neither incremental save attempt logs the host exception or its payload', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.after(installGlobals({ alert: t.mock.fn() }));
    const output = [];
    for (const level of ['warn', 'error']) t.mock.method(console, level, (...args) => output.push(args));
    const marker = 'private-fixture-marker';
    const { settings } = installFakeHost({
        saveChat: async () => { throw Object.assign(new Error(marker), { response: { body: marker } }); },
    });
    settings.logLevel = 2;
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    t.mock.timers.tick(1);
    assert.equal(saveEvents()[0].outcome, 'failed');
    assert.ok(output.some(([message]) => message.includes('增量存盘失败，重试一次')));
    assert.ok(output.some(([message]) => message.endsWith('增量存盘失败')));
    assert.equal(output.flat().some(arg => arg instanceof Error || String(arg).includes(marker)), false);
    assert.equal(JSON.stringify(output).includes(marker), false);
});

for (const [name, fail] of [
    ['incremental saves report failed after a false result is retried once', () => false],
    ['incremental saves report failed when both save attempts reject', async () => { throw new Error('fixture save failure'); }],
]) {
    test(name, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const saveChat = t.mock.fn(fail);
        installFakeHost({ saveChat });
        t.after(installGlobals({ alert: t.mock.fn() }));
        queueIncrementalChatSave();
        await flushIncrementalChatSave();
        t.mock.timers.tick(1);
        assert.equal(saveChat.mock.callCount(), 2);
        assert.equal(globalThis.alert.mock.callCount(), 1);
        const [event] = saveEvents();
        assert.equal(event.outcome, 'failed');
        assert.equal(event.integrityChanged, false);
    });
}
