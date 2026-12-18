import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    buildAiRewriteTaskCheck,
    markAiRewriteFinalCleanseReady,
    runAiRewriteForMessageNow,
    scheduleAiRewriteForMessage,
} from '../src/aiRewrite/runtime.js';
import { getMessageDiffMeta } from '../src/diff/messageMeta.js';
import { waitFor } from './helpers/async.mjs';
import { installProgressToasts, installReply, setupFinalization } from './helpers/finalization.mjs';
import { installTavernHelper } from './helpers/host.mjs';

test('terminating a deferred response discards it before the host finalizes', async (t) => {
    const h = setupFinalization();
    const original = h.msg.mes;
    const toasts = installProgressToasts(t);
    const counter = installReply(t);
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
    const h = setupFinalization({ text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1 } });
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
    const h = setupFinalization({ text: '甲极其认真。\n乙极其专注。', ai: { maxItemsPerRequest: 1 } });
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
