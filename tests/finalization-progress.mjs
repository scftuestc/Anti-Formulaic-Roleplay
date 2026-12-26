import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    markAiRewriteFinalCleanseReady,
    runAiRewriteForMessageNow,
} from '../src/aiRewrite/runtime.js';
import { getMessageDiffMeta } from '../src/diff/messageMeta.js';
import { notifyAiRewriteStatus, showAiRewriteProgress } from '../src/aiRewrite/status.js';
import { installProgressToasts, installReply, setupFinalization, startScheduledRewrite } from './helpers/finalization.mjs';
import { installTavernHelper } from './helpers/host.mjs';

test('live progress counts targets hit by multiple subrules without including source or rule text', t => {
    const { msg } = setupFinalization(t);
    const toasts = installProgressToasts(t, { luker: true });
    const match = (subRuleIndex, relativeStart) => ({
        ruleIndex: 0, subRuleIndex, relativeStart, matchedText: 'private', aiPromptTemplate: 'instruction',
    });
    const task = { automatic: true, generationId: 'fixture', messageRef: msg, items: [
        { matches: [match(0, 0), match(0, 8)] },
        { matches: [match(0, 0), match(1, 5)] },
        { matches: [match(0, 0), match(1, 7)] },
    ] };
    showAiRewriteProgress(task, () => {}, 1, 2);
    const message = toasts[0].message;
    assert.match(message.textContent, /多规则命中 2 处.*重叠 1 处/u);
    assert.doesNotMatch(message.textContent, /private|instruction/u);
    showAiRewriteProgress(task, () => {}, 2, 2, 2, 3);
    assert.match(message.textContent, /多规则命中 2 处.*重叠 1 处.*重试/u);
});

test('Luker progress stays inside the full card and updates without replacing a minimized toast', t => {
    const { msg } = setupFinalization(t);
    const task = { automatic: true, generationId: 'fixture', messageRef: msg, items: [1, 2] };
    const toasts = installProgressToasts(t, { luker: true });
    const terminate = t.mock.fn();
    showAiRewriteProgress(task, terminate, 1, 2);
    const card = toasts[0];
    assert.equal(card.toast.classList.has('blai-ai-rewrite-toast'), false);
    assert.equal(card.toast.child, undefined, 'no extra control next to the minimized capsule');
    const button = card.body.child.child;
    assert.match(button.className, /\bluker-toast-stop-button\b/);
    assert.equal(button.textContent, '终止');
    assert.equal(card.options.closeButton, true);
    assert.equal(card.options.tapToDismiss, false);
    card.toast.classList.add('luker-toast-minimized');
    const runningTask = { ...task, startedAtMs: 123 };
    showAiRewriteProgress(runningTask, terminate, 2, 2, 2, 3);
    assert.equal(toasts.length, 1);
    assert.ok(card.toast.classList.has('luker-toast-minimized'));
    assert.match(card.title.textContent, /重试/);
    assert.match(card.message.textContent, /处理 2\/2/);
    assert.equal(card.body.child.child, button);
    card.toast.classList.delete('luker-toast-minimized');
    card.stop();
    card.stop();
    assert.equal(terminate.mock.callCount(), 1);
    assert.equal(terminate.mock.calls[0].arguments[0], runningTask);
    assert.equal(card.toast.removed, true);
});

test('Luker replaces detached cards and ignores old controls after the generation changes', t => {
    const { msg } = setupFinalization(t);
    const first = { automatic: true, generationId: 'first', messageRef: msg };
    const next = { ...first, generationId: 'next' };
    const toasts = installProgressToasts(t, { luker: true });
    const terminate = t.mock.fn();
    showAiRewriteProgress(first, terminate, 1, 2);
    toasts[0].toast.remove();
    showAiRewriteProgress(first, terminate, 2, 2);
    assert.equal(toasts.length, 2);
    showAiRewriteProgress(next, terminate, 1, 1);
    assert.equal(toasts.length, 3);
    toasts[1].dismiss();
    toasts[1].stop();
    assert.equal(terminate.mock.callCount(), 0);
    toasts[2].stop();
    assert.equal(terminate.mock.callCount(), 1);
    assert.equal(terminate.mock.calls[0].arguments[0], next);
});

test('Luker close hides only the active task, and ordinary notifications keep native layout', t => {
    const { msg } = setupFinalization(t);
    const task = { messageRef: msg };
    const toasts = installProgressToasts(t, { luker: true });
    const terminate = t.mock.fn();
    showAiRewriteProgress(task, terminate, 1, 2);
    toasts[0].dismiss();
    showAiRewriteProgress(task, terminate, 2, 2);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].toast.removed, true);
    notifyAiRewriteStatus('info', '完成', '已处理');
    assert.equal(toasts[1].toast.classList.has('blai-ai-rewrite-toast'), false);
    assert.equal(toasts[1].body.child, undefined);
    assert.equal(terminate.mock.callCount(), 0);
});

test('terminating a deferred response discards it before the host finalizes', async (t) => {
    const h = setupFinalization(t);
    const original = h.msg.mes;
    const toasts = installProgressToasts(t);
    const counter = installReply(t);
    await startScheduledRewrite(t, h.payload);
    assert.equal(h.session.requestState, 'succeeded');
    assert.ok(toasts[0].toast.classList.has('blai-ai-rewrite-progress-toast'));
    assert.equal(toasts[0].toast.child.child.className, 'blai-ai-toast-stop');
    toasts[0].stop();
    assert.equal(h.session.requestState, 'cancelled');
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
    assert.equal(counter.calls, 1);
    assert.equal(h.msg.mes, original);
    assert.equal(getMessageDiffMeta(h.msg), null);
});

test('dismissing progress keeps both requests running without reopening the toast', async (t) => {
    const h = setupFinalization(t, { text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1 } });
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
    const h = setupFinalization(t, { text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1 } });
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
