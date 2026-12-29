import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { deferred } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { cleanseMessageDataAtIndex, performIncrementalCleanse } from '../src/chat/cleanse.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { flushIncrementalChatSave, queueIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { markAiRewriteFinalCleanseReady, resetAiRewriteRuntimeState } from '../src/aiRewrite/runtime.js';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog } from '../src/aiRewrite/debug.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { GenerationLifecycleRegistry, generationLifecycle } from '../src/host/generationLifecycle.js';
import { getLatestNonUserMessageIndices } from '../src/diff/tracking.js';
import { requestLatestMessageRewrite } from '../src/aiRewrite/composerButton.js';
import { markProcessorsDirty } from '../src/rules/state.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { installAppContext, installDocumentStub, installFakeHost, installHostEvents, installTavernHelper, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

const original = '他极其认真地检查桌面。';
const cleaned = '他严肃认真地检查桌面。';

beforeEach(t => {
    installAppContext(t);
    markProcessorsDirty();
    t.after(installDocumentStub());
});

test('Diff tracking, generation binding and composer rewrite preserve their distinct role filters', t => {
    const chat = [
        makeAssistantMessage('reply'),
        { is_system: true, mes: 'notice' },
        { role: 'system', mes: 'metadata' },
        { role: 'user', mes: 'user role' },
        { is_user: true, mes: 'user flag' },
    ];
    const { host } = installFakeHost({ t, chat });
    assert.deepEqual(getLatestNonUserMessageIndices(chat, chat.length), [0, 1, 2, 3]);
    const registry = new GenerationLifecycleRegistry();
    const context = { chat, chatId: host.chatId };
    for (const [index, allowed] of [true, true, true, false, false].entries()) {
        registry.startGeneration(context);
        assert.equal(registry.bindMessage(index, context).ok, allowed);
    }
    const rewrite = t.mock.fn();
    requestLatestMessageRewrite(rewrite);
    assert.deepEqual(rewrite.mock.calls.map(call => call.arguments[0]), [0]);
});

test('missing message text and visual refreshes never create a Program stage or save a Swipe', async t => {
    const chat = [{ is_user: false, mes: null, swipes: ['other'], swipe_id: 0 }, makeAssistantMessage('text')];
    const before = structuredClone(chat);
    const saveChat = t.mock.fn();
    installFakeHost({ t, chat, saveChat });
    resetIncrementalChatSaveState();
    t.after(resetIncrementalChatSaveState);
    const missing = performIncrementalCleanse(0, { diffSourceMes: 'ignored' });
    assert.equal(missing.beforeText, '');
    assert.equal(missing.afterText, '');
    assert.equal(missing.dataChanged, false);
    assert.equal(performIncrementalCleanse(1, { visualOnly: true }).dataChanged, false);
    await flushIncrementalChatSave();
    assert.deepEqual(chat, before);
    assert.equal(saveChat.mock.callCount(), 0);
});

function setup(message, options = {}) {
    const settings = makeSettings({
        rules: [{
            name: 'Fixture',
            enabled: true,
            subRules: [{
                enabled: true,
                mode: 'text',
                rewriteMode: 'program',
                targets: ['极其'],
                replacements: ['严肃'],
            }],
        }],
    });
    const chat = [message];
    const { host } = installFakeHost({ chat, settings, context: { saveChat: options.saveChat } });
    const chatId = getCurrentChatIdentity();
    const session = generationLifecycle.startGeneration({ chatId, chat, mode: 'swipe' });
    generationLifecycle.bindMessage(0, { generationId: session.generationId, chatId, chat });
    generationLifecycle.markFinalSource(session.generationId, 'message-received');
    return { chat, msg: message, session, settings, host };
}

function delayedSwipe(t, saveChat) {
    resetIncrementalChatSaveState();
    resetAiRewriteRuntimeState();
    clearAiRewriteDebugLog();
    const msg = makeAssistantMessage(original);
    msg.swipes = ['prior'];
    msg.swipes.length++;
    msg.swipe_id = 1;
    const snapshots = [];
    const h = setup(msg, { saveChat: saveChat || (() => snapshots.push(structuredClone(msg.swipes))) });
    t.after(async () => {
        resetIncrementalChatSaveState();
        resetAiRewriteRuntimeState();
        generationLifecycle.cancelActive('test-reset');
        await flushIncrementalChatSave();
    });
    return { ...h, snapshots };
}

for (const mode of ['Program', 'fallback', 'AI']) {
    test(`${mode} automatically saves once after the host fills the Swipe slot`, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        const { msg, session, settings, snapshots } = delayedSwipe(t);
        msg.extra = { display_text: 'stale', keep: 1 };
        msg.swipe_info = [{ extra: { display_text: 'prior' } }];
        if (mode === 'Program') {
            performIncrementalCleanse(0);
        } else {
            settings.rules[0].subRules[0].rewriteMode = 'ai';
            Object.assign(settings.aiRewrite, {
                enabled: true, autoTriggerEnabled: true, xmlScopeTag: '',
                baseUrl: 'https://fixture.invalid', apiKey: mode === 'AI' ? 'fixture' : '', model: 'fixture',
            });
            t.after(installTavernHelper(async () => '{"hit-1":"改写完成。"}'));
            assert.equal(markAiRewriteFinalCleanseReady({
                automatic: true, messageId: 0, generationId: session.generationId, chatId: session.chatId,
            }), true);
        }
        // Allow the scheduled AI request and its promise chain to finish while the slot is empty.
        t.mock.timers.tick(1);
        await settle();
        t.mock.timers.tick(100);
        const expected = mode === 'AI' ? '改写完成。' : cleaned;
        assert.equal(msg.mes, expected);
        assert.deepEqual(msg.extra, { keep: 1 });
        assert.deepEqual(msg.swipe_info, [{ extra: { display_text: 'prior' } }]);
        assert.equal(Object.hasOwn(msg.swipes, 1), false);
        assert.deepEqual(snapshots, []);
        msg.swipes[1] = mode === 'AI' ? { mes: msg.mes } : msg.mes;
        t.mock.timers.tick(100);
        await settle();
        assert.deepEqual(snapshots, [['prior', mode === 'AI' ? { mes: expected } : expected]]);
        assert.equal(await flushIncrementalChatSave(), false);
    });
}

test('repeated save requests coalesce while the same Swipe slot is pending', async t => {
    const { msg, snapshots } = delayedSwipe(t);
    queueIncrementalChatSave();
    queueIncrementalChatSave();
    assert.deepEqual(snapshots, []);
    msg.swipes[1] = msg.mes;
    assert.equal(await flushIncrementalChatSave(), true);
    assert.deepEqual(snapshots, [['prior', original]]);
});

function pendingUnload(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { msg, snapshots } = delayedSwipe(t);
    installHostEvents(t);
    bindHostLifecycleEvents();
    performIncrementalCleanse(0);
    assert.deepEqual(snapshots, []);
    return { msg, snapshots };
}

for (const type of ['pagehide', 'beforeunload']) {
    test(`${type} flushes a filled Swipe before the queue timer runs`, async t => {
        const { msg, snapshots } = pendingUnload(t);
        msg.swipes[1] = msg.mes;
        window.dispatchEvent(new Event(type));
        await settle();
        assert.deepEqual(snapshots, [['prior', cleaned]]);
        window.dispatchEvent(new Event(type === 'pagehide' ? 'beforeunload' : 'pagehide'));
        t.mock.timers.tick(100);
        await settle();
        assert.deepEqual(snapshots, [['prior', cleaned]]);
    });
}

test('beforeunload cancels generation without losing a still-empty Swipe slot', async t => {
    const { msg, snapshots } = pendingUnload(t);
    window.dispatchEvent(new Event('beforeunload'));
    assert.equal(generationLifecycle.getActive(), null);
    t.mock.timers.tick(100);
    assert.deepEqual(snapshots, []);
    msg.swipes[1] = msg.mes;
    t.mock.timers.tick(100);
    await settle();
    assert.deepEqual(snapshots, [['prior', cleaned]]);
});

test('a chat switch during Swipe flush discards the delayed save without taking a snapshot', async (t) => {
    const { host, snapshots } = delayedSwipe(t);
    performIncrementalCleanse(0);
    const flushed = flushIncrementalChatSave();
    host.chatId = 'other';
    resetIncrementalChatSaveState();
    await flushed;
    assert.deepEqual(snapshots, []);
    assert.ok(getAiRewriteRuntimeLog().some(e => e.details.outcome === 'discarded-chat-switch'));
});

for (const change of ['message', 'swipe', 'new-save']) {
    test(`a stale Swipe wait cannot save or absorb a replacement target (${change})`, async (t) => {
        const { msg, chat, snapshots } = delayedSwipe(t);
        performIncrementalCleanse(0);
        msg.swipes[1] = msg.mes;
        if (change === 'message') chat[0] = structuredClone(msg);
        else msg.swipe_id = 0;
        if (change === 'new-save') {
            msg.mes = msg.swipes[0] = 'new';
            queueIncrementalChatSave();
        }
        await flushIncrementalChatSave();
        assert.deepEqual(snapshots, change === 'new-save' ? [['new', cleaned]] : []);
        assert.ok(getAiRewriteRuntimeLog().some(e => e.details.outcome === 'swipe-target-changed'));
    });
}

test('a permanently empty slot ends the wait with a diagnostic and no save', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { snapshots } = delayedSwipe(t);
    performIncrementalCleanse(0);
    const flushed = flushIncrementalChatSave();
    t.mock.timers.tick(30000);
    await flushed;
    assert.deepEqual(snapshots, []);
    assert.ok(getAiRewriteRuntimeLog().some(e => e.details.outcome === 'swipe-slot-timeout'));
});

test('switching back to a filled branch cannot flush a still empty sibling', async (t) => {
    const { msg, snapshots } = delayedSwipe(t);
    performIncrementalCleanse(0);
    msg.swipe_id = 0;
    msg.mes = msg.swipes[0];
    queueIncrementalChatSave();
    await flushIncrementalChatSave();
    assert.deepEqual(snapshots, []);
});

test('deferring a failed save preserves its single retry budget', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    t.after(installGlobals({ alert: t.mock.fn() }));
    let calls = 0;
    const firstSave = deferred();
    const { msg } = delayedSwipe(t, () => {
        if (++calls === 1) return firstSave.promise;
        return false;
    });
    msg.swipes[1] = original;
    queueIncrementalChatSave();
    msg.swipes[1] = null;
    firstSave.resolve(false);
    // Flush between the rejected attempt and the queue's finally handler.
    await Promise.resolve();
    assert.equal(calls, 1);
    msg.swipes[1] = original;
    await flushIncrementalChatSave();
    t.mock.timers.tick(1);
    assert.equal(globalThis.alert.mock.callCount(), 1);
    assert.equal(calls, 2);
    assert.ok(getAiRewriteRuntimeLog().some(e => e.details.outcome === 'failed'));
});

for (const mode of ['queued', 'retry']) {
    test(`a ${mode} save rechecks the Swipe slot even before MESSAGE_RECEIVED`, async (t) => {
        const snapshots = [];
        const firstSave = deferred();
        const { msg, chat, session } = delayedSwipe(t, () => {
            snapshots.push(structuredClone(msg.swipes));
            if (snapshots.length === 1) return firstSave.promise;
        });
        msg.swipes[1] = original;
        queueIncrementalChatSave();
        if (mode === 'queued') queueIncrementalChatSave();
        generationLifecycle.startGeneration({ chatId: session.chatId, chat, mode: 'swipe' });
        msg.swipes[1] = null;
        firstSave.resolve(mode !== 'retry');
        await settle();
        assert.deepEqual(snapshots, [['prior', original]]);
        msg.swipes[1] = cleaned;
        await flushIncrementalChatSave();
        assert.deepEqual(snapshots, [['prior', original], ['prior', cleaned]]);
    });
}

test('streaming swipe order cleans the materialized slot and message', () => {
    const message = makeAssistantMessage(original);
    message.swipes = [''];
    message.swipe_id = 0;
    const { msg } = setup(message);
    try {
        assert.equal(cleanseMessageDataAtIndex(0), true);
        assert.equal(msg.mes, cleaned);
        assert.equal(msg.swipes[0], cleaned);
    } finally {
        generationLifecycle.cancelActive('test-reset');
    }
});

test('pending host swipe slots defer the incremental save until the host fills them', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    resetIncrementalChatSaveState();
    const message = makeAssistantMessage(original);
    message.swipes = [];
    message.swipes.length = 1;
    message.swipe_id = 0;
    let saves = 0;
    const { msg } = setup(message, {
        saveChat: async () => {
            saves += 1;
        },
    });
    try {
        performIncrementalCleanse(0);
        assert.equal(msg.mes, cleaned);
        assert.equal(saves, 0);
        msg.swipes[0] = msg.mes;
        t.mock.timers.tick(1);
        await settle();
        assert.equal(saves, 1);
        assert.equal(await flushIncrementalChatSave(), false);
        assert.equal(msg.swipes[0], cleaned);
    } finally {
        resetIncrementalChatSaveState();
        generationLifecycle.cancelActive('test-reset');
    }
});

test('non-streaming swipe order cleans the message before the host fills the slot', () => {
    const message = makeAssistantMessage(original);
    message.swipes = [];
    message.swipes.length = 1;
    message.swipe_id = 0;
    const { msg } = setup(message);
    try {
        assert.equal(cleanseMessageDataAtIndex(0), true);
        assert.equal(msg.mes, cleaned);
        assert.equal(Object.hasOwn(msg.swipes, 0), false);
        msg.swipes[0] = msg.mes;
        assert.equal(msg.swipes[0], cleaned);
    } finally {
        generationLifecycle.cancelActive('test-reset');
    }
});

test('pending swipe slots above zero keep their branch and defer saving', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    resetIncrementalChatSaveState();
    const message = makeAssistantMessage(original);
    message.swipes = ['first branch'];
    message.swipes.length = 2;
    message.swipe_id = 1;
    let saves = 0;
    const { msg } = setup(message, {
        saveChat: async () => {
            saves += 1;
        },
    });
    try {
        assert.equal(getMessageDiffBranchKey(msg), 'swipe:1');
        performIncrementalCleanse(0);
        assert.equal(msg.mes, cleaned);
        assert.equal(msg.swipes[0], 'first branch');
        assert.equal(Object.hasOwn(msg.swipes, 1), false);
        assert.equal(saves, 0);
        msg.swipes[1] = msg.mes;
        t.mock.timers.tick(1);
        await settle();
        assert.equal(saves, 1);
        assert.equal(await flushIncrementalChatSave(), false);
        assert.equal(msg.swipes[1], cleaned);
    } finally {
        resetIncrementalChatSaveState();
        generationLifecycle.cancelActive('test-reset');
    }
});
