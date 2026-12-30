// Owns Deep Clean fallback, stop, authentication, backoff and safe failure reporting.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { planDeepCleanAiRequests, renderDeepCleanAiRequest } from '../src/deepClean/aiPlanning.js';
import { executeDeepCleanAiRequests, resolveDeepCleanFinalProposedText } from '../src/deepClean/aiProcessing.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { deferred } from './helpers/async.mjs';
import { planningRun } from './helpers/deep-clean-planning.mjs';
import { installFakeHost, installTavernHelper } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { clearAiCommunicationRecords, getAiCommunicationExportRecords } from '../src/aiRewrite/communicationMonitor.js';
import { createDeepCleanSafeDiagnostic } from '../src/deepClean/diagnostics.js';
import { aiConnection, recoveryRun } from './helpers/deep-clean-execution.mjs';

test('HTTP 400 keeps only recognized error codes as categories without retries or error bodies', async t => {
    installFakeHost({ t });
    t.after(installGlobals({ Luker: { getContext() {} } }));
    clearAiCommunicationRecords('deep-clean');
    t.after(() => clearAiCommunicationRecords('deep-clean'));
    let response;
    const fetch = t.mock.method(globalThis, 'fetch', async () => response);
    for (const [code, expected] of [
        ['context_length_exceeded', 'context_limit'], ['unsupported_parameter', 'parameter'],
        ['content_policy_violation', 'content_policy'], ['content_filter', 'content_policy'],
        ['invalid_request_error'], ['private-code'], [['unsupported_parameter']], ['constructor'], [undefined],
    ]) {
        response = Response.json({ error: { code, message: 'private: context_length_exceeded', param: 'private' } }, { status: 400 });
        const result = await executeDeepCleanAiRequests(recoveryRun(['X']));
        assert.deepEqual(result.aiFailureCounts, { http_400: 1 });
        assert.equal(result.aiAttemptCount, 1);
        assert.equal(result.aiRecoveryCount, 0);
        assert.deepEqual(result.aiFailedItemIndexes, [0]);
        const [record] = getAiCommunicationExportRecords('deep-clean');
        assert.equal(record.error.status, 400);
        assert.equal(record.diagnostics.badRequestKind, expected);
        const safe = createDeepCleanSafeDiagnostic({ outcome: 'failure', summary: result });
        assert.equal(safe.summary.recentAiFailures[0].badRequestKind, expected);
        assert.doesNotMatch(JSON.stringify([result.recentAiFailures, record, safe]), /private|context_length_exceeded|unsupported_parameter/);
    }
    assert.equal(fetch.mock.callCount(), 9);
});

for (const failure of ['missing connection', 'rejection', 'timeout', 'stop']) {
    test('AI batch fallback and progress on ' + failure, async t => {
        installFakeHost({ t });
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const run = planningRun(['A', 'B', 'C'.repeat(50_000)]);
        if (failure !== 'missing connection') {
            run.input.aiConnection = aiConnection({ timeoutMs: 1000 });
        }
        for (const entry of run.programProposedResults) {
            entry.rewriteItems[0].matches.push({ projectedStart: 0, projectedEnd: 1, programFallbackText: 'F' });
        }
        run.aiRequestPlan = planDeepCleanAiRequests(run);
        let calls = 0;
        const reply = deferred();
        t.after(installTavernHelper(async () => {
            calls++;
            if (failure === 'rejection') throw new Error('fixture failure');
            return reply.promise;
        }));
        const progress = [];
        const pending = executeDeepCleanAiRequests(run, { onProgress: event => progress.push(event.completed) });
        if (failure === 'timeout' || failure === 'stop') {
            await settle();
            if (failure === 'stop') deepCleanRuntimeState.deepCleanAiController.abort('deep-clean-stopped');
            else t.mock.timers.tick(1000);
            const finished = await Promise.race([pending.then(() => true), settle().then(() => false)]);
            reply.resolve('{"item-0-hit-1":"late","item-1-hit-1":"late"}');
            assert.equal(finished, true, 'must finish before a late helper response');
        }
        const result = await pending;
        const stopped = failure === 'stop';
        assert.equal(calls, failure === 'missing connection' ? 0 : 1);
        assert.equal(deepCleanRuntimeState.deepCleanAiController, null);
        assert.deepEqual(progress, stopped ? [0] : [0, 1]);
        assert.equal(Boolean(result.stopped), stopped);
        assert.deepEqual(result.aiFailedRequestIndexes, stopped ? [] : [0]);
        const reason = { 'missing connection': 'missing_connection', rejection: 'request_error', timeout: 'timeout' }[failure];
        assert.deepEqual(result.aiFailureCounts, stopped ? {} : { [reason]: 1 });
        assert.deepEqual(result.aiPartialRequestIndexes, []);
        assert.deepEqual(result.aiFailedItemIndexes, stopped ? [] : [0, 1]);
        assert.deepEqual(result.aiProposedResults, []);
        assert.deepEqual(result.programProposedResults.map(entry => entry.itemIndex), stopped ? [0, 1, 2] : [2, 0, 1]);
        assert.deepEqual(result.programProposedResults.map(entry => entry.programCandidate[0]),
            stopped ? ['A', 'B', 'F'] : ['F', 'F', 'F']);
        assert.equal(run.programProposedResults[0].programCandidate, 'A');
    });
}

for (const status of [401, 403]) {
    test('HTTP ' + status + ' stops later AI calls across batches of the same run only', async t => {
        installFakeHost({ t });
        const run = planningRun(['A', 'B']);
        run.input.aiBatchMode = 'preset';
        run.input.aiConnection = aiConnection({ maxItemsPerRequest: 1 });
        run.programProposedResults[1].rewriteItems[0].matches.push({ projectedStart: 0, projectedEnd: 1, programFallbackText: 'F' });
        run.aiRequestPlan = planDeepCleanAiRequests(run);
        let calls = 0;
        t.after(installTavernHelper(async () => {
            calls++;
            throw Object.assign(new Error('private'), { status });
        }));
        const first = await executeDeepCleanAiRequests(run);
        assert.equal(first.aiAttemptCount, 1);
        assert.deepEqual(first.aiFailureCounts, { ['http_' + status]: 1, auth_blocked: 1 });
        assert.deepEqual(first.aiFailedRequestIndexes, [0, 1]);
        assert.deepEqual(first.aiFailedItemIndexes, [0, 1]);
        assert.equal(resolveDeepCleanFinalProposedText({ ...run, ...first }, 1), 'F');
        const next = await executeDeepCleanAiRequests({ ...run });
        assert.equal(next.aiAttemptCount, 0);
        assert.deepEqual(next.aiFailureCounts, { auth_blocked: 2 });
        assert.equal(calls, 1);
        assert.equal((await executeDeepCleanAiRequests({ ...run, input: { ...run.input } })).aiAttemptCount, 1);
        assert.equal(calls, 2);
    });
}

test('helper 429 backoff doubles up to 8 seconds and resets after a different response', async t => {
    installFakeHost({ t });
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const run = planningRun(Array(9).fill('A'));
    run.input.aiBatchMode = 'preset';
    run.input.aiConnection = aiConnection({ maxRetries: 0, maxItemsPerRequest: 1 });
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const times = [];
    t.after(installTavernHelper(async () => {
        times.push(Date.now());
        if (times.length === 6) return '{';
        if (times.length === 8) return '{"item-7-hit-1":"B"}';
        if (times.length === 9) return '{"item-8-hit-1":"C"}';
        throw Object.assign(new Error('fixture'), { response: { status: 429 } });
    }));
    const pending = executeDeepCleanAiRequests(run);
    await settle();
    assert.deepEqual(times, [0]);
    // A single full tick would also release an early timer at the expected timestamp.
    for (const delay of [1000, 2000, 4000, 8000, 8000, 1000]) {
        const sent = times.length;
        t.mock.timers.tick(delay - 1);
        await settle();
        assert.equal(times.length, sent, `request after #${sent} started before ${delay} ms`);
        t.mock.timers.tick(1);
        await settle();
        assert.ok(times.length > sent, `request after #${sent} did not start at ${delay} ms`);
    }
    assert.deepEqual(times, [0, 1000, 3000, 7000, 15000, 23000, 23000, 24000, 24000]);
    const result = await pending;
    assert.deepEqual(result.aiFailureCounts, { http_429: 6, invalid_json: 1 });
    assert.deepEqual(result.aiFailedItemIndexes, [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(result.aiProposedResults.map(item => item.itemIndex), [7, 8]);
});

test('AI failure diagnostics distinguish transport, provider, response and target errors without retaining text', async t => {
    installFakeHost({ t });
    const run = planningRun(['A', 'B']);
    run.input.aiConnection = aiConnection({ apiKey: 'fixture-secret', maxRetries: 0 });
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const prompt = renderDeepCleanAiRequest(run, run.aiRequestPlan.requests[0]).prompt;
    let reply;
    t.after(installTavernHelper(async () => {
        if (reply instanceof Error) throw reply;
        return reply;
    }));
    for (const [response, reason, partial = false] of [
        [Object.assign(new Error('fixture-secret'), { response: { status: 429 } }), 'http_429'],
        [Object.assign(new Error('fixture-secret'), { status: 999, reason: 'fixture-secret' }), 'request_error'],
        ['[API 错误] fixture-secret', 'provider_error'],
        ['', 'empty_response'],
        ['   ', 'whitespace_response'],
        [{ content: 'fixture-secret' }, 'unsupported_response'],
        ['{"fixture-secret":', 'invalid_json'],
        ['{"fixture-secret":}', 'invalid_json'],
        ['{"item-0-hit-1":"X","item-1-hit-1":"Y","hit-1":"fixture-secret"}', 'id_mismatch'],
        ['{}', 'id_mismatch'],
        ['{"item-0-hit-1":"X","item-1-wrong":"fixture-secret"}', 'id_mismatch', true],
        ['{"item-0-hit-1":"X","item-1-hit-1":{}}', 'invalid_value', true],
    ]) {
        reply = response;
        const result = await executeDeepCleanAiRequests({ ...run, input: { ...run.input } });
        assert.deepEqual(result.aiFailureCounts, { [reason]: 1 });
        const [record] = getAiCommunicationExportRecords('deep-clean');
        assert.equal(record.diagnostics.reason, reason);
        assert.equal(Boolean(record.diagnostics.partial), partial);
        if (reason === 'whitespace_response') assert.equal(record.diagnostics.contentType, 'whitespace');
        if (reason === 'unsupported_response') assert.equal(record.diagnostics.contentType, 'non_string');
        assert.doesNotMatch(JSON.stringify(record), /fixture-secret/);
        assert.deepEqual(result.aiFailedRequestIndexes, partial ? [] : [0]);
        assert.deepEqual(result.aiPartialRequestIndexes, partial ? [0] : []);
        assert.deepEqual(result.aiRequestMax, {
            itemCount: 2, targetCount: 2, promptLength: prompt.length,
            responseLength: typeof response === 'string' ? response.length : 0,
        });
        assert.doesNotMatch(JSON.stringify(result), /fixture-secret/);
    }
    run.input.aiConnection.additionalParameters = '{';
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    assert.deepEqual((await executeDeepCleanAiRequests(run)).aiFailureCounts, { configuration: 1 });
});
