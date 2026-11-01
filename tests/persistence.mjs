import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { queueIncrementalChatSave } from '../src/chat/persistence.js';
import { installDocumentStub, installFakeHost } from './helpers/host.mjs';

const todo = 'enabled by the PR-3 fix';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function persistence() {
    return import('../src/chat/persistence.js');
}

async function reset() {
    const module = await persistence();
    module.resetIncrementalChatSaveState?.();
}

test('queued saves coalesce while a save is in flight', { todo }, async () => {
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
    assert.equal(await module.flushIncrementalChatSave(), true);
    assert.equal(calls, 2);
});

test('flush waits for in-flight and pending saves', { todo }, async () => {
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

test('a queued save never writes a different chat after a switch', { todo }, async () => {
    await reset();
    installDocumentStub();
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
});

test('a thrown save is retried once before surfacing failure', { todo }, async () => {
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

test('unload lifecycle flushes pending incremental saves', { todo }, () => {
    const source = readFileSync(new URL('../src/host/lifecycleEvents.js', import.meta.url), 'utf8');
    assert.match(source, /pagehide/u);
    assert.match(source, /flushIncrementalChatSave/u);
});
