import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { queueIncrementalChatSave } from '../src/chat/persistence.js';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog } from '../src/aiRewrite/debug.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { installDocumentStub, installFakeHost } from './helpers/host.mjs';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function persistence() {
    return import('../src/chat/persistence.js');
}

async function reset() {
    const module = await persistence();
    module.resetIncrementalChatSaveState?.();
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

test('unload lifecycle flushes pending incremental saves', () => {
    const source = readFileSync(new URL('../src/host/lifecycleEvents.js', import.meta.url), 'utf8');
    assert.match(source, /pagehide/u);
    assert.match(source, /flushIncrementalChatSave/u);
});
