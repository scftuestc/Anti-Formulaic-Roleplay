// Owns Deep Clean request grouping, frozen provider settings and communication records.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planDeepCleanAiRequests, renderDeepCleanAiRequest } from '../src/deepClean/aiPlanning.js';
import { executeDeepCleanAiRequests, resolveDeepCleanFinalProposedText } from '../src/deepClean/aiProcessing.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { freezeDeepCleanInput } from '../src/deepClean/selection.js';
import { getSettings, snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { deferred } from './helpers/async.mjs';
import { builtinPlanningRun, planningRun } from './helpers/deep-clean-planning.mjs';
import { installFakeHost, installTavernHelper } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import {
    clearAiCommunicationRecords, getAiCommunicationExportRecords, renderAiCommunicationMonitor,
} from '../src/aiRewrite/communicationMonitor.js';
import { diagnosticList } from './helpers/diagnostics.mjs';
import { aiConnection, recoveryRun, installProxyReplies, proxyReply } from './helpers/deep-clean-execution.mjs';

test('Vertex project mode keeps frozen routing and validates Deep Clean candidate IDs', async t => {
    const bodies = installProxyReplies(t, [proxyReply('{"item-0-hit-1":"X"}')]);
    const run = recoveryRun(['A']);
    Object.assign(run.input.aiConnection, { providerId: 'vertexai', vertexProject: 'fixture-project',
        model: 'gemini-2.5-flash', baseUrl: 'https://aiplatform.googleapis.com' });
    const success = await executeDeepCleanAiRequests(run);
    assert.deepEqual(success.aiProposedResults.map(entry => entry.aiCandidate), ['X']);
    assert.match(bodies[0].base_url, /fixture-project\/locations\/global\/endpoints\/openapi$/u);
    assert.equal(bodies[0].model, 'google/gemini-2.5-flash');
});

test('native Gemini and Anthropic validate Deep Clean IDs and reject filtered or refused candidates', async t => {
    installFakeHost({ t });
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const text = '{"item-0-hit-1":"X"}';
    const replies = [
        { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] },
        { candidates: [{ content: { parts: [{ text }] }, finishReason: 'SAFETY' }] },
        { content: [{ type: 'text', text }], stop_reason: 'end_turn' },
        { content: [{ type: 'text', text }], stop_reason: 'refusal' },
    ];
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()));
    for (const providerId of ['gemini', 'anthropic']) {
        const run = recoveryRun(['A']);
        Object.assign(run.input.aiConnection, { providerId, baseUrl: providerId === 'gemini'
            ? 'https://generativelanguage.googleapis.com' : 'https://api.anthropic.com/v1' });
        const success = await executeDeepCleanAiRequests(run);
        assert.deepEqual(success.aiProposedResults.map(entry => entry.aiCandidate), ['X']);
        const rejected = await executeDeepCleanAiRequests(run);
        assert.deepEqual(rejected.aiFailedItemIndexes, [0]);
        assert.equal(rejected.aiRecoveryCount, 0);
        assert.equal(rejected.recentAiFailures[0].reason, providerId === 'gemini' ? 'content_filtered' : 'refusal');
    }
    assert.equal(fetch.mock.callCount(), 4);
});

test('Deep Clean records actual proxy calls independently and keeps only safe failed request metrics', async t => {
    installFakeHost({ t });
    t.after(installGlobals({ Luker: { getContext() {} } }));
    clearAiCommunicationRecords('deep-clean');
    t.after(() => clearAiCommunicationRecords('deep-clean'));
    const run = planningRun(['A', 'B']);
    run.input.aiBatchMode = 'preset';
    run.input.aiConnection = aiConnection({ apiKey: 'privateKey', maxRetries: 0, maxItemsPerRequest: 1 });
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const prompts = run.aiRequestPlan.requests.map(request => renderDeepCleanAiRequest(run, request).prompt);
    const reply = '{"item-0-hit-1":"X"}';
    const answers = [reply, '    '];
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        choices: [{ finish_reason: 'stop', message: { content: answers.shift(), reasoning_content: 'privateReasoning' } }],
        usage: { completion_tokens: 51, completion_tokens_details: { reasoning_tokens: 20 } },
    }));
    const result = await executeDeepCleanAiRequests(run);
    assert.deepEqual(result.aiFailureCounts, { whitespace_response: 1 });
    assert.equal(result.aiAttemptCount, 2);
    const records = getAiCommunicationExportRecords('deep-clean');
    assert.deepEqual(records.map(record => record.prompt), prompts.reverse());
    assert.deepEqual(records.map(record => record.status), ['failed', 'succeeded']);
    assert.equal(records[1].response, reply);
    assert.equal(records[0].diagnostics.reason, 'whitespace_response');
    assert.equal(records[0].diagnostics.finishReason, 'stop');
    assert.equal(records[0].diagnostics.contentLength, 4);
    assert.equal(records[0].diagnostics.completionTokens, 51);
    assert.equal(records[0].diagnostics.reasoningTokenCount, 20);
    assert.deepEqual(result.recentAiFailures, [records[0].diagnostics]);
    assert.doesNotMatch(JSON.stringify([records, result.recentAiFailures]), /private/);
    assert.deepEqual(getAiCommunicationExportRecords(), []);
});

test('ordinary and Deep Clean requests freeze the same API settings while the selected ruleset supplies its own prompt', async t => {
    const calls = installProxyReplies(t, [proxyReply('{"item-0-hit-1":"B"}')]);
    const settings = getSettings();
    settings.activePreset = 'active';
    settings.presets = {
        active: { aiRewrite: { maxTokens: 10000 } },
        other: { aiRewrite: { promptTemplate: 'selected prompt', topK: 17, maxRetries: 4 } },
    };
    const ai = settings.aiRewrite;
    const generation = { maxTokens: 0, temperature: 0, topP: 0.7, topK: 8, frequencyPenalty: 0.2, presencePenalty: 0.1,
        repetitionPenalty: 1.2, timeoutMs: 32000, maxRetries: 0, maxItemsPerRequest: 9, maxContextChars: 6400 };
    Object.assign(ai, aiConnection(generation));
    const ordinary = snapshotAiRewriteTaskSettings(settings, ai).aiSettings;
    const run = planningRun(['A']);
    const freeze = presetName => freezeDeepCleanInput({ ...run.input, presetName, characterKeys: [], chatKeys: [], personaKeys: [], worldBookKeys: [] });
    const active = freeze('active');
    run.input = freeze('other');
    ai.topP = 0.4;
    ai.maxTokens = 200;
    settings.presets.other.aiRewrite.promptTemplate = 'edited';
    for (const snapshot of [ordinary, active.aiConnection, run.input.aiConnection]) {
        for (const [key, value] of Object.entries(generation)) assert.equal(snapshot[key], value, key);
    }
    assert.equal('temperature' in run.input.preset.aiRewrite, false);
    assert.equal(settings.presets.active.aiRewrite.maxTokens, 10000);
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const result = await executeDeepCleanAiRequests(run);
    assert.equal(result.aiRequestSettings.configuredMaxTokens, 0);
    assert.equal(result.aiRequestSettings.requestMaxTokens, 'unset');
    const [body] = calls;
    assert.match(body.messages[0].content, /selected prompt/);
    assert.equal(body.top_p, 0.7);
    assert.equal(body.temperature, 0);
});

test('Deep Clean diagnostics report the API output limit separately from request overrides and exclusions', async t => {
    const preset = { aiRewrite: { maxTokens: 10000 } };
    const aiRewrite = aiConnection({ providerId: 'deepseek', baseUrl: 'https://api.deepseek.com',
        thinkingMode: 'max', maxTokens: 0, apiKey: 'private' });
    installFakeHost({ t, settings: { presets: { fixture: preset }, aiRewrite } });
    t.after(installGlobals({ Luker: { getContext() {} } }));
    clearAiCommunicationRecords('deep-clean');
    t.after(() => clearAiCommunicationRecords('deep-clean'));
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (_, options) => {
        calls.push(JSON.parse(options.body));
        return Response.json({ choices: [proxyReply('{"item-0-hit-1":"B"}')] });
    });
    for (const [maxTokens, additional, excluded, expected] of [
        [10000, '', '', 10000], [0, '', '', 'unset'],
        [0, '{"max_tokens":400,"max_completion_tokens":77}', '', 400],
        [10000, '{"max_tokens":400}', 'max_tokens', 'unset'],
    ]) {
        Object.assign(aiRewrite, { maxTokens, additionalParameters: additional, excludedParameters: excluded });
        const run = planningRun(['A']);
        run.input = freezeDeepCleanInput({ ...run.input, presetName: 'fixture', characterKeys: [], chatKeys: [], personaKeys: [], worldBookKeys: [] });
        run.aiRequestPlan = planDeepCleanAiRequests(run);
        const result = await executeDeepCleanAiRequests(run);
        const body = calls.at(-1);
        assert.equal(JSON.parse(body.custom_include_body).max_tokens ?? body.max_tokens ?? 'unset', expected);
        const [record] = getAiCommunicationExportRecords('deep-clean');
        assert.equal(record.status, 'succeeded');
        assert.equal(record.diagnostics.configuredMaxTokens, maxTokens);
        assert.equal(record.diagnostics.requestMaxTokens, expected);
        assert.equal(record.diagnostics.thinkingMode, 'max');
        assert.equal(record.diagnostics.jsonMode, 'json_object');
        assert.equal(record.diagnostics.requestMaxCompletionTokens, undefined);
        assert.doesNotMatch(JSON.stringify(result.aiRequestSettings), /private|fixture/);
    }
});

test('Claude effort and strict format reach Deep Clean without exposing the schema or advanced parameters in diagnostics', async t => {
    const bodies = installProxyReplies(t, [proxyReply('x', 'length')]);
    const run = recoveryRun(['A']);
    Object.assign(run.input.aiConnection, { providerId: 'anthropic', model: 'claude-opus-4-7', thinkingMode: 'xhigh',
        baseUrl: 'https://api.anthropic.com/v1', additionalParameters: '{"metadata":{"user_id":"private"}}' });
    const result = await executeDeepCleanAiRequests(run);
    const output = JSON.parse(bodies[0].custom_include_body).output_config;
    assert.equal(output.effort, 'xhigh');
    assert.deepEqual(output.format.schema.required, ['item-0-hit-1']);
    assert.equal(result.recentAiFailures[0].thinkingMode, 'xhigh');
    assert.equal(result.recentAiFailures[0].jsonMode, 'json_schema');
    assert.equal(result.aiRequestSettings.jsonMode, 'json_schema');
    assert.doesNotMatch(JSON.stringify(result.recentAiFailures), /private|item-0-hit-1|properties/);
});

test('custom thinking and completion limits reflect explicit request fields without leaking extras', async t => {
    const bodies = installProxyReplies(t, [proxyReply('x', 'length'), proxyReply('x', 'length')]);
    for (const [extra, mode] of [['{}', 'default'], ['{"thinking":{"type":"disabled"},"max_completion_tokens":350,"secret":"private"}', 'off']]) {
        const run = recoveryRun(['A']);
        Object.assign(run.input.aiConnection, { providerId: 'custom', thinkingMode: 'off', additionalParameters: extra });
        const result = await executeDeepCleanAiRequests(run);
        const [failure] = result.recentAiFailures;
        assert.equal(failure.thinkingMode, mode);
        assert.equal(failure.requestMaxCompletionTokens, JSON.parse(extra).max_completion_tokens);
        assert.doesNotMatch(JSON.stringify(failure), /private|secret/);
    }
    assert.equal(bodies.length, 2);
});

for (const stop of ['abort', 'after-response']) {
    test('Deep Clean releases pending requests without recording a failure on ' + stop, async t => {
        installFakeHost({ t });
        clearAiCommunicationRecords('deep-clean');
        t.after(() => clearAiCommunicationRecords('deep-clean'));
        const pending = deferred(), sent = deferred();
        t.after(installTavernHelper(async () => { sent.resolve(); return pending.promise; }));
        const output = diagnosticList(), clear = {}, download = {};
        const nodes = {
            'blai-ai-monitor-output': output, 'blai-ai-monitor-deep': { checked: true },
            'blai-ai-monitor-export': download, 'blai-ai-monitor-clear': clear,
        };
        const render = () => renderAiCommunicationMonitor({ getElementById: id => nodes[id] });
        let stopping = false;
        const job = executeDeepCleanAiRequests(recoveryRun(['A']), { shouldStop: () => stopping });
        await sent.promise;
        render();
        assert.match(output.textContent, /等待 AI 回复/u);
        let immediately;
        if (stop === 'abort') {
            deepCleanRuntimeState.deepCleanAiController.abort('deep-clean-stopped');
            render();
            immediately = { message: output.textContent, disabled: clear.disabled };
        } else stopping = true;
        pending.resolve('{"item-0-hit-1":"late"}');
        assert.equal((await job).stopped, true);
        if (immediately) {
            assert.match(immediately.message, /已取消/u);
            assert.equal(immediately.disabled, true);
        }
        render();
        assert.match(output.textContent, /已取消/u);
        assert.doesNotMatch(output.textContent, /等待|请求中|失败|late/u);
        assert.equal(clear.disabled, true);
        assert.equal(download.disabled, true);
        assert.deepEqual(getAiCommunicationExportRecords('deep-clean'), []);
    });
}

test('clearing Deep Clean during a helper request hides the late response and skips unsent requests', async t => {
    installFakeHost({ t });
    const pending = deferred();
    const sent = deferred();
    t.after(installTavernHelper(async () => { sent.resolve(); return pending.promise; }));
    const run = planningRun(['A']);
    run.input.aiConnection = aiConnection();
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const job = executeDeepCleanAiRequests(run);
    await sent.promise;
    clearAiCommunicationRecords('deep-clean');
    pending.resolve('{"item-0-hit-1":"X"}');
    assert.equal((await job).aiProposedResults[0].aiCandidate, 'X');
    run.input.aiConnection.apiKey = '';
    assert.equal((await executeDeepCleanAiRequests(run)).aiAttemptCount, 0);
    assert.deepEqual(getAiCommunicationExportRecords('deep-clean'), []);
});

test('balanced Deep Clean packs 1232 targets in order and bounds the impact of one failed request', async t => {
    installFakeHost({ t });
    const run = builtinPlanningRun([...Array(202).fill(3), ...Array(313).fill(2)]);
    run.input.aiBatchMode = 'balanced';
    run.input.aiConnection = aiConnection({ maxRetries: 0, maxItemsPerRequest: 10 });
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const { requests } = run.aiRequestPlan;
    assert.equal(requests.length, 32);
    assert.deepEqual(requests.flatMap(request => request.itemIndexes), run.contentItems.map((_, index) => index));
    let calls = 0;
    t.after(installTavernHelper(async () => {
        const request = requests[calls++];
        if (calls === 1) return '{';
        return JSON.stringify(Object.fromEntries(request.requestItems.flatMap(item => item.rewriteItems.map(({ id }) => [id, 'B']))));
    }));
    const result = await executeDeepCleanAiRequests(run);
    assert.equal(calls, requests.length);
    assert.equal(result.aiRequestMax.itemCount, 20);
    assert.equal(result.aiRequestMax.targetCount, 40);
    assert.deepEqual(result.aiFailedItemIndexes, requests[0].itemIndexes);
    assert.equal(result.aiProposedResults.length, 515 - requests[0].itemIndexes.length);
    assert.deepEqual(result.aiFailureCounts, { invalid_json: 1 });
    assert.equal(run.input.aiConnection.maxItemsPerRequest, 10);
});

test('output grouping honors frozen provider overrides and exclusions without changing the sent limits', async t => {
    installFakeHost({ t });
    const run = planningRun(['A', 'B']);
    run.input.aiConnection = aiConnection({ maxTokens: 100 });
    const groups = (additionalParameters, excludedParameters = '') => {
        Object.assign(run.input.aiConnection, { additionalParameters, excludedParameters });
        run.aiRequestPlan = planDeepCleanAiRequests(run);
        return run.aiRequestPlan.requests.map(request => request.itemIndexes);
    };
    assert.deepEqual(groups('{"max_tokens":25}'), [[0], [1]]);
    assert.deepEqual(groups('{"max_completion_tokens":25}'), [[0], [1]]);
    assert.deepEqual(groups('{"max_completion_tokens":25}', 'max_tokens'), [[0], [1]]);
    assert.deepEqual(groups('{"max_completion_tokens":25}', 'max_completion_tokens'), [[0, 1]]);
    run.input.aiConnection.maxTokens = 25;
    assert.deepEqual(groups('{"max_completion_tokens":100}'), [[0], [1]]);
    assert.deepEqual(groups('{"max_tokens":25}', 'max_tokens'), [[0, 1]]);
    assert.deepEqual(groups('{"max_tokens":100}'), [[0, 1]]);
    const calls = [];
    t.after(installTavernHelper(async config => {
        calls.push(config.custom_api);
        return '{"item-0-hit-1":"X","item-1-hit-1":"Y"}';
    }));
    const result = await executeDeepCleanAiRequests(run);
    assert.deepEqual(result.aiFailedItemIndexes, []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].max_tokens, 25);
    assert.equal(calls[0].custom_include_body.max_tokens, 100);
});

test('an indivisible item above the target limit runs alone and its failure stays in that request', async t => {
    installFakeHost({ t });
    const run = planningRun(['A', 'BC', 'D']);
    run.input.aiBatchMode = 'preset';
    run.input.aiConnection = aiConnection({ maxRetries: 0, maxItemsPerRequest: 1 });
    const { rewriteItems } = run.programProposedResults[1];
    rewriteItems[0].matches.push({ projectedStart: 0, projectedEnd: 1, programFallbackText: 'F' });
    rewriteItems.push({ id: 'item-1-hit-2', text: 'C', start: 1, end: 2, matches: [] });
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    assert.deepEqual(run.aiRequestPlan.requests.map(request => request.itemIndexes), [[0], [1], [2]]);
    assert.deepEqual(run.aiRequestPlan.oversizedItemIndexes, []);
    const responses = ['{"item-0-hit-1":"X"}', '{"item-1-hit-1":"Y"}', '{"item-2-hit-1":"Z"}'];
    t.after(installTavernHelper(async () => responses.shift()));
    const progress = [];
    const result = await executeDeepCleanAiRequests(run, {
        onProgress: ({ completed, planned }) => progress.push([completed, planned]),
    });
    assert.deepEqual(progress, [[0, 3], [1, 3], [2, 3], [3, 3]]);
    assert.deepEqual(result.aiFailedRequestIndexes, [1]);
    assert.deepEqual(result.aiFailedItemIndexes, [1]);
    assert.deepEqual(result.aiFailureCounts, { id_mismatch: 1 });
    assert.equal(result.aiRequestMax.targetCount, 2);
    assert.equal(result.aiRequestMax.itemCount, 1);
    assert.deepEqual([0, 1, 2].map(index => resolveDeepCleanFinalProposedText({ ...run, ...result }, index)), ['X', 'FC', 'Z']);
});
