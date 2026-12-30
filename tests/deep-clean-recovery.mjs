// Owns Deep Clean recovery budgets, partial retries and truncation splits.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDeepCleanAiRequest } from '../src/deepClean/aiPlanning.js';
import { executeDeepCleanAiRequests } from '../src/deepClean/aiProcessing.js';
import { installFakeHost, installTavernHelper } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { clearAiCommunicationRecords, getAiCommunicationExportRecords } from '../src/aiRewrite/communicationMonitor.js';
import { aiConnection, recoveryRun, installProxyReplies, proxyReply } from './helpers/deep-clean-execution.mjs';

test('one recovery per failed group, two extra calls across all batches of the same frozen input', async t => {
    installFakeHost({ t });
    const run = recoveryRun(['A'], 5);
    const replies = ['   ', '{', '', '{"item-0-hit-1":"X"}', ' ', ' ', '{"item-0-hit-1":"A"}'];
    const ids = [];
    t.after(installTavernHelper(async config => {
        ids.push(config.generation_id);
        return replies.shift();
    }));
    const first = await executeDeepCleanAiRequests(run);
    assert.equal(first.aiAttemptCount, 2);
    assert.equal(first.aiRecoveryCount, 1);
    assert.deepEqual(first.aiFailedRequestIndexes, [0]);
    assert.deepEqual(first.aiFailureCounts, { whitespace_response: 1, invalid_json: 1 });
    const second = await executeDeepCleanAiRequests({ ...run });
    assert.equal(second.aiAttemptCount, 2);
    assert.equal(second.aiRecoveredRequestCount, 1);
    assert.deepEqual(second.aiFailedItemIndexes, []);
    assert.equal(second.aiProposedResults[0].aiCandidate, 'X');
    const third = await executeDeepCleanAiRequests({ ...run });
    assert.equal(third.aiAttemptCount, 1);
    assert.equal(third.aiRecoveryCount, 0);
    const fresh = await executeDeepCleanAiRequests({ ...run, input: { ...run.input } });
    assert.equal(fresh.aiUnchangedItemCount, 1);
    assert.equal(fresh.aiRecoveredRequestCount, 1);
    assert.equal(new Set(ids).size, 7);
});

test('partial recovery resends only rejected items and leaves both changed and unchanged successes alone', async t => {
    installFakeHost({ t });
    const run = recoveryRun(['A', 'B', 'C']);
    Object.assign(run.input.aiConnection, { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' });
    run.programProposedResults[1].rewriteItems[0].matches.push({ projectedStart: 0, projectedEnd: 1, programFallbackText: 'F' });
    const prompts = [], progress = [], required = [];
    t.after(installTavernHelper(async config => {
        required.push(config.custom_api.custom_include_body.response_format?.json_schema?.schema.required);
        prompts.push(config.ordered_prompts[0].content);
        return prompts.length === 1 ? '{"item-0-hit-1":"X","item-2-hit-1":"C"}' : '{"item-1-hit-1":"Y"}';
    }));
    const result = await executeDeepCleanAiRequests(run, { onProgress: event => progress.push(event.completed) });
    assert.deepEqual(progress, [0, 1]);
    assert.equal(prompts.length, 2);
    assert.deepEqual(required, [['item-0-hit-1', 'item-1-hit-1', 'item-2-hit-1'], ['item-1-hit-1']]);
    assert.equal(result.aiRequestSettings.jsonMode, 'json_schema');
    assert.equal(prompts[1], renderDeepCleanAiRequest(run, { requestItems: [run.aiRequestPlan.requests[0].requestItems[1]] }).prompt);
    assert.deepEqual(result.aiFailedRequestIndexes, []);
    assert.deepEqual(result.aiPartialRequestIndexes, []);
    assert.deepEqual(result.aiFailedItemIndexes, []);
    assert.equal(result.aiUnchangedItemCount, 1);
    assert.deepEqual(result.aiProposedResults.map(item => item.aiCandidate), ['X', 'Y']);
    assert.equal(result.programProposedResults, run.programProposedResults);
    assert.equal(result.aiRecoveredRequestCount, 1);
    assert.deepEqual(result.aiFailureCounts, { id_mismatch: 1 });
});

test('failed recovery preserves the first valid item and only falls back the rejected item', async t => {
    installFakeHost({ t });
    const run = recoveryRun(['A', 'B']);
    const replies = ['{"item-1-hit-1":"Y"}', '{'];
    t.after(installTavernHelper(async () => replies.shift()));
    const result = await executeDeepCleanAiRequests(run);
    assert.deepEqual(result.aiPartialRequestIndexes, [0]);
    assert.deepEqual(result.aiFailedRequestIndexes, []);
    assert.deepEqual(result.aiFailedItemIndexes, [0]);
    assert.deepEqual(result.aiProposedResults, [{ itemIndex: 1, aiCandidate: 'Y' }]);
    assert.equal(result.aiRecoveredRequestCount, 0);
    assert.equal(result.recentAiFailures[0].recovery, true);
    assert.equal(getAiCommunicationExportRecords('deep-clean')[0].diagnostics.recovery, true);
});

test('truncation recovers with two serial requests, consumes the run budget and never splits an item', async t => {
    const bodies = installProxyReplies(t, [
        proxyReply('{"item-0-hit-1":"ignore"}', 'length'),
        proxyReply('{"item-0-hit-1":"X","item-1-hit-1":"B"}'),
        proxyReply('{"item-2-hit-1":"Z"}'),
        proxyReply('', 'length'),
        proxyReply('', 'length'),
    ]);
    const run = recoveryRun(['A', 'B', 'C']);
    Object.assign(run.input.aiConnection, { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com', thinkingMode: 'high' });
    const result = await executeDeepCleanAiRequests(run);
    assert.equal(bodies.length, 3);
    assert.ok(bodies.every(body => body.chat_completion_source === 'deepseek' && body.reasoning_effort === 'high'));
    const items = run.aiRequestPlan.requests[0].requestItems;
    assert.deepEqual(bodies.slice(1).map(body => body.messages[0].content),
        [items.slice(0, 2), items.slice(2)].map(requestItems => renderDeepCleanAiRequest(run, { requestItems }).prompt));
    assert.equal(result.aiRecoveryCount, 2);
    assert.equal(result.aiRecoveredRequestCount, 1);
    assert.equal(result.aiAttemptCount, 3);
    assert.equal(result.aiUnchangedItemCount, 1);
    assert.deepEqual(result.aiFailedRequestIndexes, []);
    assert.deepEqual(result.aiProposedResults.map(entry => entry.aiCandidate), ['X', 'Z']);
    assert.equal((await executeDeepCleanAiRequests({ ...run })).aiAttemptCount, 1);
    assert.equal((await executeDeepCleanAiRequests(recoveryRun(['X']))).aiAttemptCount, 1);
});

test('split failures cannot recurse or discard a valid sibling', async t => {
    const bodies = installProxyReplies(t, [
        proxyReply('', 'length'), proxyReply('', 'length'), proxyReply('{"item-2-hit-1":"C","item-3-hit-1":"D"}'),
    ]);
    const result = await executeDeepCleanAiRequests(recoveryRun(['A', 'B', 'C', 'D']));
    assert.equal(bodies.length, 3);
    assert.deepEqual(result.aiFailedItemIndexes, [0, 1]);
    assert.deepEqual(result.aiPartialRequestIndexes, [0]);
    assert.deepEqual(result.aiFailedRequestIndexes, []);
    assert.equal(result.aiUnchangedItemCount, 2);
    assert.equal(result.aiRecoveredRequestCount, 0);
    assert.deepEqual(result.aiFailureCounts, { output_truncated: 2 });
});

test('a split requires both budget slots, and refusal, filtering or reasoning alone never trigger recovery', async t => {
    const bodies = installProxyReplies(t, [
        proxyReply(' '), proxyReply(' '), proxyReply('', 'length'),
        { message: { refusal: 'private' } }, proxyReply('', 'content_filter'), { message: { reasoning_content: 'private' } },
    ]);
    const run = recoveryRun(['A', 'B']);
    assert.equal((await executeDeepCleanAiRequests(run)).aiRecoveryCount, 1);
    const truncated = await executeDeepCleanAiRequests({ ...run });
    assert.equal(truncated.aiRecoveryCount, 0);
    assert.deepEqual(truncated.aiFailedItemIndexes, [0, 1]);
    for (const reason of ['refusal', 'content_filtered', 'reasoning_only']) {
        const result = await executeDeepCleanAiRequests(recoveryRun(['A', 'B']));
        assert.deepEqual(result.aiFailureCounts, { [reason]: 1 });
        assert.equal(result.aiAttemptCount, 1);
    }
    assert.equal(bodies.length, 6);
});

test('stop or authentication failure during a split prevents sending its second half', async t => {
    const bodies = installProxyReplies(t, [
        proxyReply('', 'length'), proxyReply('{"item-0-hit-1":"X"}'), proxyReply('', 'length'), 401,
    ]);
    const stopped = await executeDeepCleanAiRequests(recoveryRun(['A', 'B']), { shouldStop: () => bodies.length === 2 });
    assert.equal(stopped.stopped, true);
    assert.equal(bodies.length, 2);
    const blocked = await executeDeepCleanAiRequests(recoveryRun(['C', 'D']));
    assert.equal(blocked.aiAttemptCount, 2);
    assert.equal(blocked.aiRecoveryCount, 1);
    assert.deepEqual(blocked.aiFailedItemIndexes, [0, 1]);
    assert.equal(bodies.length, 4);
});

test('a length finish cannot override an explicit refusal or a reasoning-only reply for recovery', async t => {
    const bodies = installProxyReplies(t, [
        { finish_reason: 'length', message: { content: null, refusal: 'private' } },
        { finish_reason: 'length', message: { content: '', reasoning_content: 'private' } },
    ]);
    for (const type of ['refusal', 'reasoning_only']) {
        const result = await executeDeepCleanAiRequests(recoveryRun(['A', 'B']));
        assert.equal(result.aiRecoveryCount, 0);
        assert.equal(result.recentAiFailures[0].contentType, type);
        assert.equal(result.recentAiFailures[0].finishReason, 'length');
    }
    assert.equal(bodies.length, 2);
});

test('a rejected target schema falls back without an extra billed downgrade request', async t => {
    const bodies = installProxyReplies(t, [400]);
    const run = recoveryRun(['A', 'B']);
    run.input.aiConnection = aiConnection({ baseUrl: 'https://api.openai.com/v1', providerId: 'openai', model: 'gpt-4o', maxRetries: 2 });
    const result = await executeDeepCleanAiRequests(run);
    assert.equal(bodies.length, 1);
    assert.equal(JSON.parse(bodies[0].custom_include_body).response_format.type, 'json_schema');
    assert.deepEqual(result.aiFailureCounts, { http_400: 1 });
    assert.equal(result.aiRecoveryCount, 0);
    assert.deepEqual(result.aiFailedItemIndexes, [0, 1]);
});

test('a verified reasoning-only truncation explains the exhausted output budget without changing recovery', async t => {
    installFakeHost({ t });
    t.after(installGlobals({ Luker: { getContext() {} } }));
    clearAiCommunicationRecords('deep-clean');
    t.after(() => clearAiCommunicationRecords('deep-clean'));
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'private' } }],
        usage: { completion_tokens: 80, completion_tokens_details: { reasoning_tokens: 80 } },
    }));
    const result = await executeDeepCleanAiRequests(recoveryRun(['A', 'B']));
    assert.deepEqual(result.aiFailureCounts, { output_truncated: 1 });
    assert.equal(result.aiRecoveryCount, 0);
    const [record] = getAiCommunicationExportRecords('deep-clean');
    assert.match(record.error.message, /思考耗尽.*模型支持.*降低.*关闭思考/);
    assert.doesNotMatch(JSON.stringify(record), /private/);
});

test('local target errors stay out of recovery even when a sibling is missing an ID, in either order', async t => {
    const bodies = installProxyReplies(t, [
        proxyReply('{"item-0-hit-1":"X"}'), proxyReply('{"item-1-hit-1":"Y"}'),
        proxyReply('{"item-1-hit-1":"Y"}'), proxyReply('{"item-0-hit-1":"X"}'),
    ]);
    for (const broken of [0, 1]) {
        const run = recoveryRun(['A', 'B']);
        const { requestItems } = run.aiRequestPlan.requests[0];
        requestItems[broken].sourceSegments = [];
        const result = await executeDeepCleanAiRequests(run);
        assert.equal(result.aiRecoveryCount, 1);
        assert.deepEqual(result.aiFailedItemIndexes, [broken]);
        assert.deepEqual(result.aiPartialRequestIndexes, [0]);
        assert.equal(bodies.at(-1).messages[0].content, renderDeepCleanAiRequest(run, { requestItems: [requestItems[1 - broken]] }).prompt);
    }
});

test('zero retries and explicit cancellation prevent recovery', async t => {
    installFakeHost({ t });
    let calls = 0;
    t.after(installTavernHelper(async () => { calls++; return '   '; }));
    const disabled = await executeDeepCleanAiRequests(recoveryRun(['A'], 0));
    assert.equal(disabled.aiAttemptCount, 1);
    assert.equal(disabled.aiRecoveryCount, 0);
    const stopped = await executeDeepCleanAiRequests(recoveryRun(['A']), { shouldStop: () => calls === 2 });
    assert.equal(stopped.stopped, true);
    assert.equal(calls, 2);
});
