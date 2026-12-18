import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queueIncrementalChatSave } from '../src/chat/persistence.js';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog } from '../src/aiRewrite/debug.js';
import { initAppContext } from '../src/host/appContext.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { installChatChangeEvents, installDocumentStub, installFakeHost } from './helpers/host.mjs';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function persistence() {
    return import('../src/chat/persistence.js');
}

async function reset() {
    const module = await persistence();
    module.resetIncrementalChatSaveState?.();
}

function saveEvents() {
    return getAiRewriteRuntimeLog().filter(event => event.stage === 'incremental-save').map(event => event.details);
}

test('queued saves prefer the current host context and fall back only when its save method is absent', async () => {
    const module = await persistence();
    await reset();
    clearAiRewriteDebugLog();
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
    await module.flushIncrementalChatSave();
    assert.deepEqual(calls, ['original', 'current']);
    assert.deepEqual(saveEvents().map(event => event.outcome), ['unconfirmed', 'success']);

    delete current.saveChat;
    queueIncrementalChatSave();
    await module.flushIncrementalChatSave();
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
    const module = await persistence();
    for (const reopen of [false, true]) {
        await reset();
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
            events.emit('CHAT_CHANGED', host.chatId);
            host.characterId = 0;
            events.emit('CHAT_CHANGED', host.chatId);
            await new Promise(resolve => setImmediate(resolve));
        }
        await module.flushIncrementalChatSave();
        assert.deepEqual(calls, [0]);
        assert.ok(saveEvents().some(event => event.outcome === 'discarded-chat-switch'));
    }
});

test('a false host result retries the context save once without invoking the fallback', async () => {
    await reset();
    clearAiRewriteDebugLog();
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
    await (await persistence()).flushIncrementalChatSave();
    assert.equal(calls, 2);
    assert.equal(fallbackCalls, 0);
    assert.deepEqual(saveEvents().map(event => event.outcome), ['success']);
});

test('a different chat or a missing integrity cannot confirm an in-flight save', async () => {
    for (const switched of [true, false]) {
        await reset();
        clearAiRewriteDebugLog();
        const { host } = installFakeHost({ context: { chatMetadata: { integrity: 'first' } } });
        queueIncrementalChatSave();
        if (switched) host.chatId = 'other';
        host.chatMetadata = { integrity: switched ? 'second' : '' };
        await (await persistence()).flushIncrementalChatSave();
        assert.equal(saveEvents()[0].outcome, 'unconfirmed');
        assert.equal(saveEvents()[0].integrityChanged, false);
    }
});

for (const path of ['timer', 'flush', 'chat-changed', 'replacement']) {
    test(`deferred Swipe save keeps its original chat on ${path}`, async () => {
        const module = await persistence();
        await reset();
        clearAiRewriteDebugLog();
        const calls = [];
        const { host } = installFakeHost({ saveChat: async () => calls.push(host.chatId) });
        module.queueIncrementalChatSaveAfterHostSwipeSlot();
        host.chatId = 'other';
        if (path === 'timer') await tick();
        if (path === 'chat-changed') module.resetIncrementalChatSaveState();
        if (path === 'replacement') module.queueIncrementalChatSaveAfterHostSwipeSlot();
        await module.flushIncrementalChatSave();
        assert.deepEqual(calls, path === 'replacement' ? ['other'] : []);
        assert.equal(saveEvents().filter(event => event.outcome === 'discarded-chat-switch').length, 1);
    });
}

test('queued saves coalesce while a save is in flight', async () => {
    await reset();
    installDocumentStub();
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    installFakeHost({
        chat: [],
        saveChat: async () => {
            calls += 1;
            if (calls === 1) await gate;
        },
    });
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    await tick();
    release();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    assert.equal(calls, 2);
});

test('flush waits for in-flight and pending saves', async () => {
    await reset();
    installDocumentStub();
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    installFakeHost({
        chat: [],
        saveChat: async () => {
            calls += 1;
            if (calls === 1) await gate;
        },
    });
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    const module = await persistence();
    const flushed = module.flushIncrementalChatSave();
    await tick();
    release();
    assert.equal(await flushed, true);
    assert.equal(calls, 2);
});

test('flush drains a deferred host swipe save', async () => {
    await reset();
    installDocumentStub();
    let calls = 0;
    installFakeHost({ chat: [], saveChat: async () => { calls += 1; } });
    const module = await persistence();
    module.queueIncrementalChatSaveAfterHostSwipeSlot();
    assert.equal(await module.flushIncrementalChatSave(), true);
    assert.equal(calls, 1);
});

test('a save queued for a new chat is dispatched before the previous save settles', async () => {
    await reset();
    installDocumentStub();
    const captures = [];
    let calls = 0;
    let releaseFirst;
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const { host } = installFakeHost({
        chat: [],
        saveChat: async () => {
            calls += 1;
            captures.push(getCurrentChatIdentity());
            if (calls === 1) await gate;
        },
    });
    const module = await persistence();
    queueIncrementalChatSave();
    await tick();
    host.chatId = 'chat-b';
    queueIncrementalChatSave();
    host.chatId = 'chat-c';
    releaseFirst();
    await module.flushIncrementalChatSave();
    assert.deepEqual(captures, ['host:fixture-chat', 'host:chat-b']);
});

test('a pending save that cannot follow its chat switch is reported', async () => {
    await reset();
    installDocumentStub();
    clearAiRewriteDebugLog();
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { host } = installFakeHost({
        chat: [],
        saveChat: async () => {
            calls += 1;
            if (calls === 1) await gate;
        },
    });
    queueIncrementalChatSave();
    await tick();
    queueIncrementalChatSave();
    host.chatId = 'other-chat';
    release();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    assert.equal(calls, 1);
    const event = getAiRewriteRuntimeLog().find((item) => (
        item.stage === 'incremental-save' && item.details.outcome === 'discarded-chat-switch'
    ));
    assert.ok(event, 'the discarded save must be recorded');
});

test('a thrown save is retried once before surfacing failure', async () => {
    await reset();
    installDocumentStub();
    globalThis.alert = () => {};
    let calls = 0;
    installFakeHost({
        chat: [],
        saveChat: async () => {
            calls += 1;
            if (calls === 1) throw new Error('fixture save failure');
        },
    });
    queueIncrementalChatSave();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    assert.equal(calls, 2);
});

test('incremental saves record an outcome without chat content', async () => {
    await reset();
    installDocumentStub();
    clearAiRewriteDebugLog();
    installFakeHost({ chat: [], saveChat: async () => {} });
    queueIncrementalChatSave();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    const events = getAiRewriteRuntimeLog().filter((event) => event.stage === 'incremental-save');
    assert.equal(events.length, 1);
    assert.equal(events[0].details.outcome, 'unconfirmed');
    assert.equal(Object.hasOwn(events[0].details, 'chat'), false);
});

test('incremental saves report success when integrity changes', async () => {
    await reset();
    installDocumentStub();
    clearAiRewriteDebugLog();
    const chatMetadata = { integrity: 'before-save' };
    installFakeHost({
        chat: [],
        context: { chatMetadata },
        saveChat: async () => { chatMetadata.integrity = 'after-save'; },
    });
    queueIncrementalChatSave();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    const event = getAiRewriteRuntimeLog().find((item) => item.stage === 'incremental-save');
    assert.equal(event.details.outcome, 'success');
    assert.equal(event.details.integrityChanged, true);
});

test('incremental saves report failed after a false result is retried once', async () => {
    await reset();
    installDocumentStub();
    clearAiRewriteDebugLog();
    globalThis.alert = () => {};
    let calls = 0;
    installFakeHost({
        chat: [],
        saveChat: () => {
            calls += 1;
            return false;
        },
    });
    queueIncrementalChatSave();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    assert.equal(calls, 2);
    const event = getAiRewriteRuntimeLog().find((item) => item.stage === 'incremental-save');
    assert.equal(event.details.outcome, 'failed');
    assert.equal(event.details.integrityChanged, false);
});

test('incremental saves report unavailable when no host save function exists', async () => {
    await reset();
    installDocumentStub();
    clearAiRewriteDebugLog();
    installFakeHost({ chat: [], saveChat: null });
    queueIncrementalChatSave();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    const event = getAiRewriteRuntimeLog().find((item) => item.stage === 'incremental-save');
    assert.equal(event.details.outcome, 'unavailable');
    assert.equal(event.details.integrityChanged, false);
});

test('incremental saves report unconfirmed when integrity does not change', async () => {
    await reset();
    installDocumentStub();
    clearAiRewriteDebugLog();
    installFakeHost({
        chat: [],
        context: { chatMetadata: { integrity: 'unchanged' } },
        saveChat: async () => {},
    });
    queueIncrementalChatSave();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    const event = getAiRewriteRuntimeLog().find((item) => item.stage === 'incremental-save');
    assert.equal(event.details.outcome, 'unconfirmed');
    assert.equal(event.details.integrityChanged, false);
});

test('incremental saves report failed when both save attempts reject', async () => {
    await reset();
    installDocumentStub();
    clearAiRewriteDebugLog();
    globalThis.alert = () => {};
    installFakeHost({
        chat: [],
        saveChat: async () => {
            throw new Error('fixture save failure');
        },
    });
    queueIncrementalChatSave();
    const module = await persistence();
    await module.flushIncrementalChatSave();
    const event = getAiRewriteRuntimeLog().find((item) => item.stage === 'incremental-save');
    assert.equal(event.details.outcome, 'failed');
    assert.equal(event.details.integrityChanged, false);
});
