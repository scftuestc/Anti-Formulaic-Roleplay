import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { getMessageDiffMeta } from '../src/diff/messageMeta.js';
import {
    buildAiRewriteTaskCheck,
    cancelAiRewriteTask,
    markAiRewriteFinalCleanseReady,
    markAiRewriteTargetEdited,
    runAiRewriteForMessageNow,
    scheduleAiRewriteForMessage,
} from '../src/aiRewrite/runtime.js';
import { clearAiRewriteDebugLog, getAiRewriteDebugDisplayText, getAiRewriteRuntimeLog, groupDebugDisplayEvents } from '../src/aiRewrite/debug.js';
import { deferred, waitForAbort } from './helpers/async.mjs';
import { installFinalizationHost, installReply, setupFinalization, startScheduledRewrite } from './helpers/finalization.mjs';
import { installDisplayFrames, installHostEvents, installRewriteHost, installTavernHelper } from './helpers/host.mjs';

const swipeText = '他极其关注结果。';
const aiText = '他一直盯着结果。';

async function startLukerSwipe(t, response) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    // A failed assertion before slot allocation must not leave the teardown flush waiting on a fake timer.
    t.after(resetIncrementalChatSaveState);
    const { msg, host } = installFinalizationHost(t, {
        text: 'prior', ai: { autoTriggerEnabled: true, streamingEnabled: false, timeoutMs: 1000 },
    });
    document.querySelectorAll = () => [];
    const events = installHostEvents(t, ['GENERATION_STARTED', 'MESSAGE_RECEIVED', 'CHARACTER_MESSAGE_RENDERED']);
    const paint = installDisplayFrames(t);
    const helperReads = installRewriteHost(t, { luker: true, hasHelper: true }, host, {
        generateRaw: t.mock.fn(), stopGenerationById: t.mock.fn(),
    });
    const saves = [];
    host.saveChat = async () => { saves.push(structuredClone(msg)); };
    const reply = deferred();
    t.after(() => reply.resolve(Response.json({})));
    const fetch = t.mock.method(globalThis, 'fetch', (_url, { signal }) =>
        response === 'abort' ? waitForAbort(signal) : reply.promise);
    msg.swipes = [msg.mes];
    msg.swipe_id = 1;
    msg.swipe_info = [{ extra: { keep: 'prior' } }];
    bindHostLifecycleEvents();
    await events.emit('GENERATION_STARTED', 'swipe', {}, false);
    const session = generationLifecycle.getActive();
    // Luker reserves a hole before the receipt. Only the host can fill it after rendering.
    msg.swipes.length++;
    msg.mes = swipeText;
    msg.extra.display_text = 'stale';
    await events.emit('MESSAGE_RECEIVED', 0, 'swipe');
    assert.equal(session.finalSource, 'message-received');
    assert.equal(session.requestState, 'scheduled');
    await events.emit('CHARACTER_MESSAGE_RENDERED', 0, 'swipe');
    t.mock.timers.tick(1);
    await settle();
    paint();
    assert.equal(session.requestState, 'running');
    assert.equal(fetch.mock.callCount(), 1);
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, '/api/backends/chat-completions/generate');
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body);
    assert.equal(body.type, 'quiet');
    assert.equal(body.stream, false);
    assert.match(body.messages[0].content, /<rewrite_target id="hit-1"[^>]*>[^<]*极其/u);
    assert.equal(options.signal.aborted, false);
    assert.equal(msg.mes, swipeText);
    assert.equal(Object.hasOwn(msg.swipes, 1), false);
    assert.deepEqual(saves, []);
    return { msg, saves, fetch, helperReads, signal: options.signal, paint, reply };
}

for (const [outcome, response] of [
    ['success', 'reply'],
    ['user-terminated', 'abort'], ['timeout', 'abort'],
    ['user-terminated', 'late reply'], ['timeout', 'late reply'],
]) {
    test(`Luker automatic Swipe saves one final after slot allocation (${outcome}, ${response})`, async t => {
        const { msg, saves, fetch, helperReads, signal, paint, reply } = await startLukerSwipe(t, response);
        if (outcome === 'user-terminated') cancelAiRewriteTask('user-terminated');
        if (outcome === 'timeout') t.mock.timers.tick(1000);
        if (outcome !== 'success') {
            assert.equal(signal.aborted, true);
            assert.equal(signal.reason, outcome);
        }
        // A proxy may still return a valid completion after it receives the abort signal.
        if (response === 'late reply') await settle();
        if (response !== 'abort') {
            const content = JSON.stringify({ 'hit-1': aiText });
            reply.resolve(Response.json({ choices: [{ message: { content } }] }));
        }
        await settle();
        paint();
        t.mock.timers.tick(100);
        await settle();
        const expected = outcome === 'success' ? aiText : '他认真关注结果。';
        assert.equal(msg.mes, expected);
        assert.equal(Object.hasOwn(msg.extra, 'display_text'), false);
        assert.deepEqual(msg.swipe_info, [{ extra: { keep: 'prior' } }]);
        assert.equal(Object.hasOwn(msg.swipes, 1), false);
        assert.equal(getMessageDiffMeta(msg, 'swipe:0'), null);
        assert.deepEqual(getMessageDiffMeta(msg, 'swipe:1'), {
            originalMes: swipeText, programMes: expected, aiMes: outcome === 'success' ? aiText : null, reverted: false,
        });
        assert.deepEqual(saves, []);
        msg.swipes[1] = msg.mes;
        t.mock.timers.tick(100);
        await settle();
        assert.deepEqual(msg.swipes, ['prior', expected]);
        assert.deepEqual(saves, [msg]);
        assert.equal(await flushIncrementalChatSave(), false);
        assert.equal(fetch.mock.callCount(), 1);
        assert.equal(helperReads(), 0);
    });
}

test('cancelling a scheduled automatic run prevents it from starting', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const h = setupFinalization(t);
    const counter = installReply(t);
    const task = buildAiRewriteTaskCheck(h.payload).task;
    assert.ok(task, 'fixture task should build');
    assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 30, preparedTask: task }), true);
    t.mock.timers.tick(29);
    assert.equal(h.session.requestState, 'scheduled');
    assert.equal(counter.calls, 0);
    cancelAiRewriteTask('test-cancel');
    t.mock.timers.tick(1);
    await settle();
    assert.equal(counter.calls, 0);
    assert.equal(generationLifecycle.getSession(h.generationId)?.requestState, 'cancelled');
});

async function startOwnedRequest(t) {
    const h = setupFinalization(t, { ai: { timeoutMs: 1000 } });
    clearAiRewriteDebugLog();
    const reply = deferred();
    const generate = t.mock.fn(() => reply.promise);
    const restore = installTavernHelper(generate);
    t.after(() => {
        cancelAiRewriteTask('test-cleanup');
        reply.resolve('{}');
        restore();
    });
    h.msg.swipes = [h.msg.mes];
    h.msg.swipe_id = 0;
    const task = await startScheduledRewrite(t, h.payload);
    assert.equal(h.session.requestState, 'running');
    assert.equal(generate.mock.callCount(), 1);
    assert.equal(generationLifecycle.markFinalSource(h.generationId, 'message-received'), true);
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), true);
    return { msg: h.msg, task, reply, generate };
}

test('cancelling a running request that owns the final commit returns it to Program', async (t) => {
    const { msg, task, generate } = await startOwnedRequest(t);
    cancelAiRewriteTask('user-terminated');
    await settle();
    assert.equal(getAiRewriteRuntimeLog().find(event => event.stage === 'fallback-applied').details.generationId, task.generationId);
    assert.equal(generate.mock.callCount(), 1);
    assert.equal(msg.mes, '他认真认真地检查桌面。');
});

test('an unresponsive helper times out before Program commits and late AI output is ignored', async t => {
    const { msg, reply, generate } = await startOwnedRequest(t);
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(msg.mes, '他认真认真地检查桌面。');
    assert.ok(getAiRewriteRuntimeLog().some(event => event.stage === 'request-error'));
    reply.resolve(JSON.stringify({ 'hit-1': '他检查了桌面。' }));
    await settle();
    assert.equal(generate.mock.callCount(), 1);
    assert.equal(msg.mes, '他认真认真地检查桌面。');
    assert.equal(msg.swipes[0], msg.mes);
    assert.equal(getAiRewriteRuntimeLog().filter(event => event.stage === 'fallback-applied').length, 1);
});

test('cancelling after a user edit does not apply the Program fallback', async (t) => {
    const { msg, task, reply } = await startOwnedRequest(t);
    markAiRewriteTargetEdited(0, task.branchKey);
    msg.mes = '用户编辑后的正文。';
    cancelAiRewriteTask('user-terminated');
    reply.resolve('{}');
    await settle();
    assert.ok(getAiRewriteRuntimeLog().some(event => event.stage === 'run-cancelled'));
    assert.ok(!getAiRewriteRuntimeLog().some(event => event.stage === 'fallback-applied'));
    assert.equal(msg.mes, '用户编辑后的正文。');
});

test('a retry keeps accepted groups and commits both results together', async (t) => {
    const h = setupFinalization(t, { text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1, maxRetries: 1 } });
    const original = h.msg.mes;
    const calls = [];
    t.after(installTavernHelper(async (config) => {
        const id = config.ordered_prompts[0].content.match(/<rewrite_target id="([^"]+)"/)[1];
        calls.push([id, h.msg.mes]);
        if (calls.length === 2) throw new Error('temporary error');
        return JSON.stringify({ [id]: id === 'hit-1' ? '甲认真。' : '乙专注。' });
    }));
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.deepEqual(calls, [['hit-1', original], ['hit-2', original], ['hit-2', original]]);
    assert.equal(result.status, 'applied');
    assert.equal(h.msg.mes, '甲认真。\n乙专注。');
});

test('an invalid response skips retries and applies the Program fallback once', async (t) => {
    const h = setupFinalization(t, { ai: { maxRetries: 2 } });
    clearAiRewriteDebugLog();
    let calls = 0;
    t.after(installTavernHelper(async () => {
        calls++;
        return 'invalid json';
    }));
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(calls, 1);
    assert.equal(result.status, 'fallback-applied');
    assert.equal(h.msg.mes, '他认真认真地检查桌面。');
    const events = getAiRewriteRuntimeLog();
    const failure = events.find(event => event.stage === 'request-error');
    assert.equal(failure.details.reason, 'not-json-object');
    assert.equal(failure.details.maxAttempts, 3);
    assert.ok(failure.details.elapsedMs >= 0);
    assert.equal(events.find(event => event.stage === 'apply-success').details.mode, 'program');
    const manual = groupDebugDisplayEvents(events).find(group => group.title.includes('手动改写'));
    assert.match(manual.text, /run-error[\s\S]*fallback-applied/);
    const display = getAiRewriteDebugDisplayText();
    assert.match(display, /拒绝项目=0/);
    assert.match(display, /程序回退写入完成/);
    assert.doesNotMatch(display, /AI 改写完成/);
});

test('a successful reply that echoes the original is marked unchanged in the write receipt', async t => {
    const { msg } = setupFinalization(t);
    clearAiRewriteDebugLog();
    t.after(installTavernHelper(async () => JSON.stringify({ 'hit-1': msg.mes })));
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(result.status, 'unchanged-targets');
    const receipt = getAiRewriteRuntimeLog().find(event => event.stage === 'apply-success');
    assert.equal(receipt.details.unchangedCount, 1);
    assert.doesNotMatch(getAiRewriteDebugDisplayText(), /AI 改写完成/);
});
