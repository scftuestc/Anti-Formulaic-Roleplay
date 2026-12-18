import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { flushIncrementalChatSave } from '../src/chat/persistence.js';
import { markRegexDirty } from '../src/rules/state.js';
import {
    buildAiRewriteTaskCheck,
    cancelAiRewriteTask,
    getActiveAiRewriteBranchKeyForMessage,
    hasInvalidAiRewriteTarget,
    isLiveAiRewriteTargetMessage,
    markAiRewriteFinalCleanseReady,
    markAiRewriteTargetEdited,
    maybeNotifyAiRewriteReadyFromStreamingText,
    resetAiRewriteRuntimeState,
    runAiRewriteForMessageNow,
    scheduleAiRewriteForMessage,
    validateAiRewriteMessageTarget,
} from '../src/aiRewrite/runtime.js';
import { getTaskFreshnessIssue } from '../src/aiRewrite/task.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { getMessageDiffMeta, writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog } from '../src/aiRewrite/debug.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import {
    installDocumentStub,
    installFakeHost,
    installHostEvents,
    installTavernHelper,
    makeAssistantMessage,
    makeSettings,
    resetHostGlobals,
} from './helpers/host.mjs';

function setup({ text = '他极其认真地检查桌面。', ai = {}, extra = [], rules } = {}) {
    resetAiRewriteRuntimeState();
    generationLifecycle.cancelActive('test-reset');
    installDocumentStub();
    resetHostGlobals();
    const settings = makeSettings({
        rules: rules || [{
            name: 'Fixture',
            enabled: true,
            subRules: [{
                enabled: true,
                mode: 'text',
                rewriteMode: 'ai',
                targets: ['极其'],
                replacements: ['认真'],
                aiPromptTemplate: 'Rewrite the marked sentence.',
            }],
        }],
        aiRewrite: {
            ...structuredClone(defaultAiRewriteSettings),
            enabled: true,
            xmlScopeTag: '',
            baseUrl: 'https://fixture.invalid/v1',
            apiKey: 'fixture-key',
            model: 'fixture-model',
            maxRetries: 0,
            ...ai,
        },
    });
    const msg = makeAssistantMessage(text);
    const chat = [msg, ...extra];
    const { host } = installFakeHost({ chat, settings });
    const chatId = getCurrentChatIdentity();
    const session = generationLifecycle.startGeneration({ chatId, chat, mode: 'normal' });
    generationLifecycle.bindMessage(0, { generationId: session.generationId, chatId, chat });
    const payload = {
        automatic: true,
        generationId: session.generationId,
        chatId,
        messageId: 0,
        source: 'test',
        streamingSnapshot: true,
    };
    return { chat, host, msg, settings, session, generationId: session.generationId, chatId, payload };
}

function installReply(counter) {
    return installTavernHelper(async (config) => {
        counter.calls += 1;
        const prompt = config.ordered_prompts[0].content;
        const ids = [...prompt.matchAll(/<rewrite_target id="([^"]+)"/g)].map((match) => match[1]);
        return JSON.stringify(Object.fromEntries(ids.map((id) => [id, '认真'])));
    });
}

async function waitFor(predicate, timeoutMs = 500) {
    const startedAt = Date.now();
    while (!predicate()) {
        if (Date.now() - startedAt > timeoutMs) {
            const stages = (globalThis.__veridisAiRewriteLog || [])
                .slice(-10)
                .map((event) => `${event.stage}: ${JSON.stringify(event.details)}`)
                .join('\n');
            throw new Error(`waitFor timeout\n${stages}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

function setupReceipt(t) {
    const h = setup();
    document.querySelectorAll = () => [];
    h.msg.swipe_id = 0;
    h.msg.swipes = [h.msg.mes];
    h.settings.rules[0].subRules.push({
        enabled: true, mode: 'text', rewriteMode: 'program', targets: ['独立'], replacements: ['另行'],
    });
    markRegexDirty();
    const events = installHostEvents(t, [
        'MESSAGE_EDITED', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_SWIPE_DELETED',
    ]);
    const saves = [];
    h.host.saveChat = async () => { saves.push(structuredClone(h.msg)); };
    bindHostLifecycleEvents();
    t.after(async () => {
        resetAiRewriteRuntimeState();
        generationLifecycle.cancelActive('test-reset');
        await flushIncrementalChatSave();
        markRegexDirty();
    });
    return {
        ...h, events, saves,
        edit: id => events.emit('MESSAGE_EDITED', id),
        receive: id => events.emit('MESSAGE_RECEIVED', id),
    };
}

async function startEarlyRequest(t, withProgress = false) {
    const h = setupReceipt(t);
    const toasts = withProgress ? installProgressToasts(t) : [];
    let reply;
    t.after(installTavernHelper(() => new Promise(resolve => { reply = resolve; })));
    t.after(() => reply?.('{}'));
    const { task } = buildAiRewriteTaskCheck(h.payload);
    assert.equal(scheduleAiRewriteForMessage(h.payload, { preparedTask: task }), true);
    await waitFor(() => reply);
    return { ...h, reply, toasts };
}

for (const event of ['MESSAGE_SWIPED', 'MESSAGE_DELETED']) {
    test(`${event} cancels only the targeted rewrite and discards a late response`, async t => {
        const h = await startEarlyRequest(t);
        h.receive(0);
        h.chat.push(makeAssistantMessage('other'));
        function change(index) {
            const msg = h.chat[index];
            if (event === 'MESSAGE_DELETED') {
                h.chat.splice(index, 1);
            } else {
                msg.swipes = [msg.mes, 'selected'];
                msg.swipe_id = 1;
                msg.mes = msg.swipes[1];
            }
            const snapshot = structuredClone(msg);
            h.events.emit(event, event === 'MESSAGE_DELETED' ? h.chat.length : index);
            return snapshot;
        }
        change(1);
        assert.equal(generationLifecycle.getActive(), h.session);
        assert.equal(h.session.requestState, 'running');
        const snapshot = change(0);
        assert.equal(generationLifecycle.getActive(), null);
        h.reply('{"hit-1":"late"}');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(await flushIncrementalChatSave(), false);
        assert.deepEqual(h.msg, snapshot);
        assert.deepEqual(h.saves, []);
    });
}

test('deleting a middle Swipe shifts the surviving Diff history and saves it once', async t => {
    const { msg, events, saves } = setupReceipt(t);
    msg.swipes = ['first', 'middle', 'last'];
    msg.swipes.forEach((text, index) => writeMessageDiffProgram(msg, `swipe:${index}`, 'original ' + text, text));
    msg.swipes.splice(1, 1);
    msg.swipe_id = 1;
    msg.mes = msg.swipes[1];
    events.emit('MESSAGE_SWIPE_DELETED', { messageId: 0, swipeId: 1, newSwipeId: 1 });
    await flushIncrementalChatSave();
    assert.equal(getMessageDiffMeta(msg, 'swipe:0').originalMes, 'original first');
    assert.equal(getMessageDiffMeta(msg).originalMes, 'original last');
    assert.equal(getMessageDiffMeta(msg, 'swipe:2'), null);
    assert.deepEqual(saves, [msg]);
});

for (const layout of ['materialized', 'unallocated', 'pending']) {
    test(`an edit before any early request prevents automatic finalization (${layout})`, (t) => {
        const h = setupReceipt(t);
        if (layout === 'unallocated') {
            delete h.msg.swipe_id;
            delete h.msg.swipes;
        } else if (layout === 'pending') {
            h.msg.swipes.length++;
            h.msg.swipe_id = 1;
        }
        h.msg.mes = '用户独立编辑。';
        h.edit(0);
        h.receive(0);
        assert.equal(h.msg.mes, '用户独立编辑。');
        assert.equal(getMessageDiffMeta(h.msg), null);
        assert.deepEqual(h.saves, []);
    });
}

test('streaming XML readiness cannot reclaim an already edited message as a fresh source', async (t) => {
    const h = setupReceipt(t);
    const counter = { calls: 0 };
    t.after(installReply(counter));
    h.settings.aiRewrite.xmlScopeTag = 'body';
    h.msg.mes = '<body>用户极其独立。</body>';
    h.edit(0);
    streamingRuntimeState.isStreamingGeneration = true;
    t.after(() => { streamingRuntimeState.isStreamingGeneration = false; });
    maybeNotifyAiRewriteReadyFromStreamingText(0, h.msg.mes, { ...h.payload, hostCommitted: true });
    h.receive(0);
    await waitFor(() => !['scheduled', 'running'].includes(h.session.requestState));
    assert.equal(counter.calls, 0);
    assert.equal(h.msg.mes, '<body>用户极其独立。</body>');
    assert.deepEqual(h.saves, []);
});

test('a stale scheduled request cannot release a different Swipe to Program', async (t) => {
    const h = setupReceipt(t);
    const counter = { calls: 0 };
    t.after(installReply(counter));
    const { task } = buildAiRewriteTaskCheck(h.payload);
    assert.equal(scheduleAiRewriteForMessage(h.payload, { preparedTask: task }), true);
    h.msg.swipe_id = 1;
    h.msg.mes = '独立分支。';
    h.msg.swipes.push(h.msg.mes);
    writeMessageDiffProgram(h.msg, 'swipe:1', '分支原文', h.msg.mes);
    await waitFor(() => h.session.requestState === 'stale');
    h.receive(0);
    assert.equal(counter.calls, 0);
    assert.equal(h.msg.mes, '独立分支。');
    assert.equal(getMessageDiffMeta(h.msg)?.originalMes, '分支原文');
    assert.deepEqual(h.saves, []);
});

test('an edit notification without changed text preserves the pending result', async (t) => {
    const h = await startEarlyRequest(t);
    h.reply('{"hit-1":"改写。"}');
    await waitFor(() => h.session.requestState === 'succeeded');
    h.edit(0);
    h.receive(0);
    assert.equal(h.msg.mes, '改写。');
    assert.equal(h.saves.length, 1);
});

test('discarding an edited automatic target leaves a separate manual request alone', async (t) => {
    const h = setupReceipt(t);
    h.chat.push(makeAssistantMessage('极其认真。'));
    let reply;
    t.after(installTavernHelper(() => new Promise(resolve => { reply = resolve; })));
    const manual = runAiRewriteForMessageNow(1, { manual: true });
    await waitFor(() => reply);
    h.msg.mes = '独立编辑。';
    h.edit(0);
    h.receive(0);
    reply('{"hit-1":"手动改写。"}');
    await manual;
    assert.equal(h.chat[1].mes, '手动改写。');
    assert.equal(h.msg.mes, '独立编辑。');
});

for (const order of ['accepted-first', 'failure-first', 'edit-first', 'receipt-before-reply']) {
    test(`a user edit blocks automatic AI and Program before Diff reset (${order})`, async (t) => {
        const h = await startEarlyRequest(t);
        writeMessageDiffProgram(h.msg, 'swipe:0', '原文', h.msg.mes);
        const previous = getMessageDiffMeta(h.msg);
        const response = '{"hit-1":"改写。"}';
        if (order === 'accepted-first' || order === 'failure-first') {
            h.reply(order === 'accepted-first' ? response : 'invalid json');
            await waitFor(() => h.session.requestState !== 'running');
        }
        h.msg.mes = '用户独立编辑。';
        h.edit(0);
        if (order === 'edit-first') {
            h.reply(response);
            await waitFor(() => h.session.requestState !== 'running');
        }
        h.receive(0);
        if (order === 'receipt-before-reply') {
            h.reply(response);
            await waitFor(() => h.session.requestState !== 'running');
        }
        await flushIncrementalChatSave();
        assert.equal(h.msg.mes, '用户独立编辑。');
        assert.deepEqual(h.msg.swipes, [h.msg.mes]);
        assert.deepEqual(getMessageDiffMeta(h.msg), previous);
        assert.deepEqual(h.saves, []);
    });
}

test('a mismatched final Swipe cannot clear the other branch history', async (t) => {
    const h = await startEarlyRequest(t);
    h.reply('{"hit-1":"改写。"}');
    await waitFor(() => h.session.requestState === 'succeeded');
    h.msg.swipe_id = 1;
    h.msg.mes = '独立分支。';
    h.msg.swipes.push(h.msg.mes);
    writeMessageDiffProgram(h.msg, 'swipe:1', '分支原文', h.msg.mes);
    h.receive(0);
    assert.equal(getMessageDiffMeta(h.msg)?.originalMes, '分支原文');
    assert.deepEqual(h.saves, []);
});

for (const order of ['success-first', 'failure-first', 'success-last', 'failure-last', 'cancel-last']) {
    test(`a removed AI target leaves independent Program rules to run once (${order})`, async (t) => {
        const h = await startEarlyRequest(t, true);
        const final = '独立终稿。';
        const response = order.startsWith('failure') ? 'invalid json' : '{"hit-1":"改写。"}';
        if (order.endsWith('first')) {
            h.reply(response);
            await waitFor(() => h.session.requestState !== 'running');
        }
        h.msg.mes = final;
        h.msg.swipes[0] = final;
        h.receive(0);
        if (order.endsWith('last')) {
            assert.deepEqual(h.saves, []);
            if (order === 'cancel-last') cancelAiRewriteTask('user-terminated');
            h.reply(response);
            await waitFor(() => h.session.requestState !== 'running');
        }
        h.receive(0);
        await flushIncrementalChatSave();
        assert.equal(h.msg.mes, '另行终稿。');
        assert.deepEqual(h.msg.swipes, [h.msg.mes]);
        assert.deepEqual(getMessageDiffMeta(h.msg), {
            originalMes: final, programMes: h.msg.mes, aiMes: null, reverted: false,
        });
        assert.deepEqual(h.saves, [h.msg]);
        assert.equal(h.toasts[0].toast.removed, true);
    });
}

test('terminating a scheduled task after its receipt returns the final to Program', async (t) => {
    const h = setupReceipt(t);
    const toasts = installProgressToasts(t);
    const counter = { calls: 0 };
    t.after(installReply(counter));
    h.settings.aiRewrite.xmlScopeTag = 'body';
    h.msg.mes = '<body>极其认真。</body>';
    h.msg.swipes[0] = h.msg.mes;
    streamingRuntimeState.isStreamingGeneration = true;
    t.after(() => { streamingRuntimeState.isStreamingGeneration = false; });
    maybeNotifyAiRewriteReadyFromStreamingText(0, h.msg.mes, { ...h.payload, hostCommitted: true });
    h.receive(0);
    assert.equal(h.session.requestState, 'scheduled');
    toasts[0].stop();
    await flushIncrementalChatSave();
    assert.equal(h.msg.mes, '<body>认真认真。</body>');
    assert.equal(getMessageDiffMeta(h.msg).aiMes, null);
    assert.equal(h.saves.length, 1);
    assert.equal(counter.calls, 0);
});

test('failed deferred apply releases final ownership to the normal cleanse', async () => {
    const h = setup();
    const counter = { calls: 0 };
    const restore = installReply(counter);
    try {
        const task = buildAiRewriteTaskCheck(h.payload).task;
        assert.ok(task, 'fixture task should build');
        assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 0, preparedTask: task }), true);
        await waitFor(() => generationLifecycle.getSession(h.generationId)?.requestState === 'succeeded');
        h.msg.mes = '完全不同的正文。';
        assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
    } finally {
        restore();
    }
});

test('a deferred commit with an unchanged target keeps final ownership and the annotation', async (t) => {
    const h = setup({ text: '甲极其认真。\n乙极其专注。' });
    const original = h.msg.mes;
    t.after(installTavernHelper(async () => '{"hit-1":"甲认真。","hit-2":"乙极其专注。"}'));
    const { task } = buildAiRewriteTaskCheck(h.payload);
    assert.equal(scheduleAiRewriteForMessage(h.payload, { preparedTask: task }), true);
    await waitFor(() => h.session.requestState === 'succeeded');
    assert.equal(h.msg.mes, original);
    const ownsFinal = markAiRewriteFinalCleanseReady(h.payload);
    assert.equal(h.msg.mes, '甲认真。\n乙极其专注。');
    assert.equal(getMessageDiffMeta(h.msg).aiUnchanged[0].reason, 'unchanged');
    assert.equal(ownsFinal, true);
});

test('a failed early request waits for the final source before applying Program fallback', async (t) => {
    const h = setup();
    const original = h.msg.mes;
    t.after(installTavernHelper(async () => 'invalid json'));
    const { task } = buildAiRewriteTaskCheck(h.payload);
    assert.equal(scheduleAiRewriteForMessage(h.payload, { preparedTask: task }), true);
    await waitFor(() => h.session.requestState === 'failed');
    assert.equal(h.msg.mes, original);
    assert.equal(getMessageDiffMeta(h.msg), null);
    h.msg.mes += '追加。';
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), true);
    assert.equal(h.msg.mes, '他认真认真地检查桌面。追加。');
});

test('fallback that cannot apply does not claim the final commit', () => {
    const h = setup({
        ai: { apiKey: '' },
        extra: [makeAssistantMessage('后面的消息。')],
    });
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
});

test('automatic targets become stale after a user edit', async () => {
    const h = setup();
    const restore = installTavernHelper(async () => '{}');
    try {
        const taskCheck = buildAiRewriteTaskCheck(h.payload);
        const task = taskCheck.task;
        assert.ok(task, taskCheck.reason);
        const runtime = await import('../src/aiRewrite/runtime.js');
        assert.equal(typeof runtime.markAiRewriteTargetEdited, 'function');
        runtime.markAiRewriteTargetEdited(0, task.branchKey);
        h.msg.mes = `${h.msg.mes} 用户改动`;
        assert.equal(getTaskFreshnessIssue(task), 'message-text-changed');
    } finally {
        restore();
    }
});

test('cancelling a scheduled automatic run prevents it from starting', async () => {
    const h = setup();
    const counter = { calls: 0 };
    const restore = installReply(counter);
    try {
        const task = buildAiRewriteTaskCheck(h.payload).task;
        assert.ok(task, 'fixture task should build');
        assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 30, preparedTask: task }), true);
        cancelAiRewriteTask('test-cancel');
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(counter.calls, 0);
        assert.equal(generationLifecycle.getSession(h.generationId)?.requestState, 'cancelled');
    } finally {
        restore();
    }
});

test('cancelling a running request that owns the final commit returns it to Program', async () => {
    const h = setup({ ai: { timeoutMs: 1000 } });
    clearAiRewriteDebugLog();
    let resolveGenerate;
    let calls = 0;
    const restore = installTavernHelper(() => {
        calls += 1;
        return new Promise((resolve) => { resolveGenerate = resolve; });
    });
    try {
        h.msg.swipes = [h.msg.mes];
        h.msg.swipe_id = 0;
        const task = buildAiRewriteTaskCheck(h.payload).task;
        assert.ok(task, 'fixture task should build');
        assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 0, preparedTask: task }), true);
        await waitFor(() => generationLifecycle.getSession(h.generationId)?.requestState === 'running');
        assert.equal(generationLifecycle.markFinalSource(h.generationId, 'message-received'), true);
        assert.equal(markAiRewriteFinalCleanseReady(h.payload), true);
        cancelAiRewriteTask('user-terminated');
        resolveGenerate('{}');
        await waitFor(() => getAiRewriteRuntimeLog().some((event) => event.stage === 'fallback-applied'));
        assert.equal(calls, 1);
        assert.equal(h.msg.mes, '他认真认真地检查桌面。');
    } finally {
        cancelAiRewriteTask('test-cleanup');
        resolveGenerate?.('{}');
        restore();
    }
});

function installProgressToasts(t) {
    const toasts = [];
    const element = () => ({
        setAttribute() {},
        addEventListener(type, action) {
            if (type === 'click') this.click = () => action({ preventDefault() {}, stopPropagation() {} });
        },
        appendChild(child) { this.child = child; },
        remove() { this.removed = true; },
    });
    document.createElement = element;
    globalThis.toastr = {
        info() {
            const close = element();
            const toast = element();
            toast.querySelector = selector => selector === '.toast-close-button' ? close : null;
            toasts.push({ toast, dismiss: () => close.click(), stop: () => toast.child.child.click() });
            return { jquery: true, 0: toast };
        },
    };
    t.after(() => {
        resetAiRewriteRuntimeState();
        delete globalThis.toastr;
        delete document.createElement;
    });
    return toasts;
}

test('terminating a deferred response discards it before the host finalizes', async (t) => {
    const h = setup();
    const original = h.msg.mes;
    const toasts = installProgressToasts(t);
    const counter = { calls: 0 };
    t.after(installReply(counter));
    const { task } = buildAiRewriteTaskCheck(h.payload);
    assert.equal(scheduleAiRewriteForMessage(h.payload, { preparedTask: task }), true);
    await waitFor(() => h.session.requestState === 'succeeded');
    toasts[0].stop();
    assert.equal(h.session.requestState, 'cancelled');
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
    assert.equal(counter.calls, 1);
    assert.equal(h.msg.mes, original);
    assert.equal(getMessageDiffMeta(h.msg), null);
});

test('dismissing progress keeps both requests running without reopening the toast', async (t) => {
    const h = setup({ text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1 } });
    const toasts = installProgressToasts(t);
    let calls = 0;
    t.after(installTavernHelper(async () => {
        calls++;
        if (calls === 1) toasts[0].dismiss();
        return calls === 1 ? '{"hit-1":"甲认真。"}' : '{"hit-2":"乙专注。"}';
    }));
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(result.status, 'applied');
    assert.equal(h.msg.mes, '甲认真。\n乙专注。');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].toast.removed, true);
});

test('only the current progress toast can stop the active group', async (t) => {
    const h = setup({ text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1 } });
    const original = h.msg.mes;
    const toasts = installProgressToasts(t);
    const stops = [];
    let stopsAfterOldClick;
    t.after(installTavernHelper(async () => {
        if (toasts.length === 1) return '{"hit-1":"甲认真。"}';
        toasts[0].stop();
        stopsAfterOldClick = stops.length;
        toasts[1].stop();
        return '{"hit-2":"乙专注。"}';
    }));
    globalThis.TavernHelper.stopGenerationById = id => stops.push(id);
    await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(stopsAfterOldClick, 0);
    assert.equal(stops.length, 1);
    assert.ok(stops[0]);
    assert.equal(h.msg.mes, original);
});

test('a retry keeps accepted groups and commits both results together', async () => {
    const h = setup({ text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1, maxRetries: 1 } });
    const original = h.msg.mes;
    const calls = [];
    const restore = installTavernHelper(async (config) => {
        const id = config.ordered_prompts[0].content.match(/<rewrite_target id="([^"]+)"/)[1];
        calls.push([id, h.msg.mes]);
        if (calls.length === 2) throw new Error('temporary error');
        return JSON.stringify({ [id]: id === 'hit-1' ? '甲认真。' : '乙专注。' });
    });
    try {
        const result = await runAiRewriteForMessageNow(0, { manual: true });
        assert.deepEqual(calls, [['hit-1', original], ['hit-2', original], ['hit-2', original]]);
        assert.equal(result.status, 'applied');
        assert.equal(h.msg.mes, '甲认真。\n乙专注。');
    } finally {
        restore();
    }
});

test('an invalid response skips retries and applies the Program fallback once', async () => {
    const h = setup({ ai: { maxRetries: 2 } });
    let calls = 0;
    const restore = installTavernHelper(async () => {
        calls++;
        return 'invalid json';
    });
    try {
        const result = await runAiRewriteForMessageNow(0, { manual: true });
        assert.equal(calls, 1);
        assert.equal(result.status, 'fallback-applied');
        assert.equal(h.msg.mes, '他认真认真地检查桌面。');
    } finally {
        restore();
    }
});

test('a frozen automatic target follows the message reference and original Swipe until reset', () => {
    const h = setup();
    const restore = installReply({ calls: 0 });
    try {
        h.msg.swipes = [h.msg.mes, h.msg.mes];
        h.msg.swipe_id = 0;
        assert.equal(isLiveAiRewriteTargetMessage(h.msg), false);
        const { task } = buildAiRewriteTaskCheck(h.payload);
        assert.equal(getActiveAiRewriteBranchKeyForMessage(h.msg), 'swipe:0');
        assert.equal(validateAiRewriteMessageTarget(h.payload).ok, true);
        markAiRewriteTargetEdited(0, 'swipe:1');
        h.msg.mes += '追加内容。';
        assert.equal(getTaskFreshnessIssue(task), '');
        h.msg.swipe_id = 1;
        assert.equal(validateAiRewriteMessageTarget(h.payload).reason, 'branch-changed');
        assert.equal(getActiveAiRewriteBranchKeyForMessage(h.msg), 'swipe:0');
        h.chat[0] = { ...h.msg };
        assert.equal(hasInvalidAiRewriteTarget(h.chat), true);
        assert.equal(isLiveAiRewriteTargetMessage(h.chat[0]), false);
        assert.equal(validateAiRewriteMessageTarget(h.payload).reason, 'message-reference-changed');
        resetAiRewriteRuntimeState();
        assert.equal(isLiveAiRewriteTargetMessage(h.msg), false);
        assert.equal(hasInvalidAiRewriteTarget(h.chat), false);
    } finally {
        restore();
    }
});

test('cancelling after a user edit does not apply the Program fallback', async () => {
    const h = setup({ ai: { timeoutMs: 1000 } });
    clearAiRewriteDebugLog();
    let resolveGenerate;
    const restore = installTavernHelper(() => new Promise((resolve) => { resolveGenerate = resolve; }));
    try {
        h.msg.swipes = [h.msg.mes];
        h.msg.swipe_id = 0;
        const task = buildAiRewriteTaskCheck(h.payload).task;
        assert.ok(task, 'fixture task should build');
        assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 0, preparedTask: task }), true);
        await waitFor(() => generationLifecycle.getSession(h.generationId)?.requestState === 'running');
        assert.equal(generationLifecycle.markFinalSource(h.generationId, 'message-received'), true);
        assert.equal(markAiRewriteFinalCleanseReady(h.payload), true);
        const runtime = await import('../src/aiRewrite/runtime.js');
        runtime.markAiRewriteTargetEdited(0, task.branchKey);
        h.msg.mes = '用户编辑后的正文。';
        cancelAiRewriteTask('user-terminated');
        resolveGenerate('{}');
        await waitFor(() => getAiRewriteRuntimeLog().some((event) => event.stage === 'run-cancelled'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(h.msg.mes, '用户编辑后的正文。');
    } finally {
        cancelAiRewriteTask('test-cleanup');
        resolveGenerate?.('{}');
        restore();
    }
});
