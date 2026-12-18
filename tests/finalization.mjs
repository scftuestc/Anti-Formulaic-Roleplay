import assert from 'node:assert/strict';
import { test } from 'node:test';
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
import { waitFor } from './helpers/async.mjs';
import { installProgressToasts, installReply, setupFinalization } from './helpers/finalization.mjs';
import { installHostEvents, installTavernHelper, makeAssistantMessage } from './helpers/host.mjs';

function setupReceipt(t) {
    const h = setupFinalization();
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
    const counter = installReply(t);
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
    const counter = installReply(t);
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
    const counter = installReply(t);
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

test('failed deferred apply releases final ownership to the normal cleanse', async (t) => {
    const h = setupFinalization();
    installReply(t);
    const task = buildAiRewriteTaskCheck(h.payload).task;
    assert.ok(task, 'fixture task should build');
    assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 0, preparedTask: task }), true);
    await waitFor(() => generationLifecycle.getSession(h.generationId)?.requestState === 'succeeded');
    h.msg.mes = '完全不同的正文。';
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
});

test('a deferred commit with an unchanged target keeps final ownership and the annotation', async (t) => {
    const h = setupFinalization({ text: '甲极其认真。\n乙极其专注。' });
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
    const h = setupFinalization();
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
    const h = setupFinalization({
        ai: { apiKey: '' },
        extra: [makeAssistantMessage('后面的消息。')],
    });
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
});

test('automatic targets become stale after a user edit', (t) => {
    const h = setupFinalization();
    t.after(installTavernHelper(async () => '{}'));
    const taskCheck = buildAiRewriteTaskCheck(h.payload);
    const task = taskCheck.task;
    assert.ok(task, taskCheck.reason);
    assert.equal(typeof markAiRewriteTargetEdited, 'function');
    markAiRewriteTargetEdited(0, task.branchKey);
    h.msg.mes = `${h.msg.mes} 用户改动`;
    assert.equal(getTaskFreshnessIssue(task), 'message-text-changed');
});

test('a frozen automatic target follows the message reference and original Swipe until reset', (t) => {
    const h = setupFinalization();
    installReply(t);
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
});
