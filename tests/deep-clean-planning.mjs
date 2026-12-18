import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planDeepCleanAiRequests, renderDeepCleanAiRequest } from '../src/deepClean/aiPlanning.js';
import { executeDeepCleanAiRequests, resolveDeepCleanFinalProposedText } from '../src/deepClean/aiProcessing.js';
import {
    getDeepCleanReviewItemIndexes, resolveDeepCleanReviewedText, selectDeepCleanReviewBlock, setDeepCleanReviewCurrentItem,
} from '../src/deepClean/review.js';
import { persistDeepCleanReview } from '../src/deepClean/apply/index.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { buildBuiltinPresetEntry, builtinPresetName } from '../src/presets/builtin.js';
import { installFakeHost, installTavernHelper } from './helpers/host.mjs';

function planningRun(sources, promptTemplate) {
    return {
        input: {
            processingMode: 'program-ai', messageAiScope: 'whole-message',
            preset: { aiRewrite: { promptTemplate } },
        },
        contentItems: sources.map(originalText => ({ kind: 'user-message', aiEligible: true, originalText })),
        programProposedResults: sources.map((programCandidate, itemIndex) => ({
            itemIndex, programCandidate,
            rewriteItems: [{
                id: 'item-' + itemIndex + '-hit-1', text: programCandidate[0], start: 0, end: 1, matches: [],
            }],
        })),
    };
}

test('review and direct batches keep scan order, exact limits and unsplit oversized items', async () => {
    const { planDeepCleanBatch } = await import('../src/deepClean/batches.js');
    const run = {
        input: { processingMode: 'program', programApplyPolicy: 'review' },
        contentItems: [10_000, 90_000, 100_001, 1].map(length => ({ originalText: 'x'.repeat(length) })),
        scanResult: { affectedItemIndexes: [1, 0, 2, 3] },
    };
    assert.deepEqual(planDeepCleanBatch(run, 0).itemIndexes, [1]);
    run.input.programApplyPolicy = 'direct';
    const first = planDeepCleanBatch(run, 0);
    assert.deepEqual(first, { itemIndexes: [1, 0], sourceCharacterCount: 100_000 });
    assert.ok(Object.isFrozen(first) && Object.isFrozen(first.itemIndexes));
    assert.deepEqual(planDeepCleanBatch(run, 2).itemIndexes, [2]);
    assert.deepEqual(planDeepCleanBatch(run, 3).itemIndexes, [3]);
    assert.equal(planDeepCleanBatch(run, 4), null);
    run.input.processingMode = 'program-ai';
    assert.deepEqual(planDeepCleanBatch(run, 0).itemIndexes, [1]);
    assert.deepEqual(run.scanResult.affectedItemIndexes, [1, 0, 2, 3]);
});

test('V1 preflight uses the apply boundary for each chat and isolation key', async () => {
    const { assertLateV1FitsOneApplyBatch } = await import('../src/deepClean/batches.js');
    const run = {
        input: { processingMode: 'program', programApplyPolicy: 'direct' },
        contentItems: [90_000, 10_000].map(length => ({
            originalText: 'x'.repeat(length), kind: 'shujuku-cell', storageProtocol: 'v1',
            locator: { characterKey: 'fixture', chatId: 'chat', isolationKey: 'a' },
        })),
        scanResult: { affectedItemIndexes: [0, 1] },
    };
    assert.doesNotThrow(() => assertLateV1FitsOneApplyBatch(run));
    run.input.programApplyPolicy = 'review';
    assert.throws(() => assertLateV1FitsOneApplyBatch(run), /exceed one Apply batch/);
    run.contentItems[1].locator.isolationKey = 'b';
    assert.doesNotThrow(() => assertLateV1FitsOneApplyBatch(run));
});

test('source budget keeps exact fits, isolates long items and skips oversized prompts without splitting items', () => {
    const run = planningRun([20_000, 50_000, 20_000, 1, 40_001, 5].map(size => 'x'.repeat(size)));
    const plan = planDeepCleanAiRequests(run);
    assert.deepEqual(plan.requests.map(request => request.itemIndexes), [[0, 2], [3], [4], [5]]);
    assert.deepEqual(plan.oversizedItemIndexes, [1]);
    assert.deepEqual(plan.oversizedRequestItems.map(item => item.itemIndex), [1]);
    for (const request of plan.requests) assert.ok(renderDeepCleanAiRequest(run, request).prompt.length <= 50_000);
});

test('the output example uses the first target of this request and lists all required ids in order', () => {
    const run = planningRun(['A', 'B', 'C']);
    const [request] = planDeepCleanAiRequests(run, [2, 0]).requests;
    const { prompt } = renderDeepCleanAiRequest(run, request);
    assert.ok(prompt.includes('{"item-2-hit-1":"改写结果"}'));
    assert.ok(prompt.includes('本次 id：["item-2-hit-1","item-0-hit-1"]'));
    assert.ok(!prompt.includes('"hit-1"'));
});

test('the complete prompt limit includes repeated template fields, shared rules, escaping and response ids', () => {
    const template = '{{annotatedSource}} {{rewriteRulesJson}} {{annotatedSource}}';
    const run = planningRun(['A', 'B', 'C'], template);
    for (const result of run.programProposedResults) {
        result.rewriteItems[0].matches.push({ aiPromptTemplate: 'line\n"quoted" 🌱' });
    }
    const pair = planDeepCleanAiRequests(run, [2, 0]).requests[0];
    const prompt = renderDeepCleanAiRequest(run, pair).prompt;
    run.input.preset.aiRewrite.promptTemplate += 'x'.repeat(50_000 - prompt.length);
    const exact = planDeepCleanAiRequests(run, [2, 0, 1]);
    assert.deepEqual(exact.requests.map(request => request.itemIndexes), [[2, 0], [1]]);
    assert.equal(renderDeepCleanAiRequest(run, exact.requests[0]).prompt.length, 50_000);
    run.input.preset.aiRewrite.promptTemplate += 'x';
    const over = planDeepCleanAiRequests(run, [2, 0, 1]);
    assert.deepEqual(over.requests.map(request => request.itemIndexes), [[2], [0], [1]]);
});

test('body scope projects the program candidate and skips protected or ineligible items', () => {
    const run = planningRun(['original', 'B', 'C', 'D']);
    run.input.messageAiScope = 'body';
    const candidate = run.programProposedResults[0];
    candidate.programCandidate = 'before<content>A</content>gap<content>Z</content>after';
    const start = candidate.programCandidate.indexOf('Z');
    Object.assign(candidate.rewriteItems[0], { start, end: start + 1, text: 'Z' });
    run.contentItems[1].protectionReason = 'ejs';
    run.contentItems[2].aiEligible = false;
    run.programProposedResults.reverse();
    const plan = planDeepCleanAiRequests(run);
    assert.deepEqual(plan.requests.map(request => request.itemIndexes), [[0]]);
    const [item] = plan.requests[0].requestItems;
    assert.equal(item.requestSource, '<content>A</content>\n<content>Z</content>');
    assert.equal(item.rewriteItems[0].segmentIndex, 1);
    assert.equal(item.rewriteItems[0].relativeStart, 0);
    assert.equal(item.sourceSegments[1].start, start);
});

test('requests count projected rewrite targets, not matches or source items, in the selected order', () => {
    const run = planningRun(['A', 'BC', 'D', 'EF', 'G']);
    run.input.preset.aiRewrite.maxItemsPerRequest = 3;
    for (const index of [1, 3]) {
        const { rewriteItems, programCandidate } = run.programProposedResults[index];
        rewriteItems.push({ id: 'item-' + index + '-hit-2', text: programCandidate[1], start: 1, end: 2, matches: [] });
    }
    run.programProposedResults[2].rewriteItems[0].matches.push({}, {}, {});
    const plan = planDeepCleanAiRequests(run, [3, 2, 1, 4, 0]);
    assert.deepEqual(plan.requests.map(request => request.itemIndexes), [[3, 2], [1, 4], [0]]);
    assert.deepEqual(plan.oversizedItemIndexes, []);
});

test('short items use the default target limit when the preset omits it', () => {
    const run = planningRun(Array(41).fill('A'));
    const plan = planDeepCleanAiRequests(run);
    assert.deepEqual(plan.requests.map(request => request.itemIndexes.length), [20, 20, 1]);
});

function builtinPlanningRun(targetCounts) {
    const run = planningRun(targetCounts.map(count => 'A'.repeat(count)));
    run.input.presetName = builtinPresetName;
    run.input.preset = buildBuiltinPresetEntry();
    for (const { itemIndex, programCandidate, rewriteItems } of run.programProposedResults) {
        for (let start = 1; start < programCandidate.length; start++) {
            rewriteItems.push({ id: 'item-' + itemIndex + '-hit-' + (start + 1), text: 'A', start, end: start + 1, matches: [] });
        }
    }
    return run;
}

test('built-in Deep Clean packs 1232 targets in order and bounds the impact of one failed request', async t => {
    installFakeHost();
    const run = builtinPlanningRun([...Array(202).fill(3), ...Array(313).fill(2)]);
    run.input.aiConnection = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture' };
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
    assert.equal(run.input.preset.aiRewrite.maxItemsPerRequest, 10);
});

test('built-in grouping limits sparse items, keeps dense items intact and respects smaller output budgets', () => {
    const run = builtinPlanningRun([...Array(21).fill(1), 41, 39, 1, 1]);
    const groups = () => planDeepCleanAiRequests(run).requests.map(request => request.itemIndexes.length);
    assert.deepEqual(groups(), [20, 1, 1, 2, 1]);
    run.input.preset.aiRewrite.maxTokens = 25;
    assert.deepEqual(groups(), Array(25).fill(1));
});

test('custom presets and changed built-in request sizes keep their saved target limits', () => {
    const run = builtinPlanningRun(Array(21).fill(1));
    const groups = () => planDeepCleanAiRequests(run).requests.map(request => request.itemIndexes.length);
    run.input.presetName = 'copy';
    assert.deepEqual(groups(), [10, 10, 1]);
    run.input.presetName = builtinPresetName;
    run.input.preset.aiRewrite.maxItemsPerRequest = 4;
    assert.deepEqual(groups(), [4, 4, 4, 4, 4, 1]);
    run.input.preset.aiRewrite.maxItemsPerRequest = 30;
    assert.deepEqual(groups(), [21]);
});

test('a run can opt out of balanced batching or opt in without overwriting the preset or its output budget', () => {
    const run = builtinPlanningRun(Array(21).fill(2));
    const groups = () => planDeepCleanAiRequests(run).requests.map(request => request.itemIndexes.length);
    run.input.aiBatchMode = 'preset';
    assert.deepEqual(groups(), [5, 5, 5, 5, 1]);
    run.input.presetName = 'copy';
    run.input.preset.aiRewrite.maxItemsPerRequest = 2;
    run.input.aiBatchMode = 'balanced';
    assert.deepEqual(groups(), [20, 1]);
    run.input.aiConnection = { additionalParameters: '{"max_completion_tokens":50}' };
    assert.deepEqual(groups(), Array(21).fill(1));
    assert.equal(run.input.preset.aiRewrite.maxItemsPerRequest, 2);
});

test('output estimates include escaped target values, keys and separators but no locked context', () => {
    const run = planningRun(['"\n' + 'x'.repeat(10_000), '\\', 'Z']);
    run.programProposedResults[0].rewriteItems.push({
        id: 'item-0-hit-2', text: '\n', start: 1, end: 2, matches: [],
    });
    const exact = JSON.stringify({ 'item-0-hit-1': '"', 'item-0-hit-2': '\n', 'item-1-hit-1': '\\' }).length;
    const groups = maxTokens => {
        run.input.preset.aiRewrite.maxTokens = maxTokens;
        return planDeepCleanAiRequests(run).requests.map(request => request.itemIndexes);
    };
    assert.deepEqual(groups(exact), [[0, 1], [2]]);
    assert.deepEqual(groups(exact - 1), [[0], [1, 2]]);
    assert.deepEqual(groups(1), [[0], [1], [2]]);
    assert.deepEqual(groups(0), [[0, 1, 2]]);
});

test('output grouping honors frozen provider overrides and exclusions without changing the sent limits', async t => {
    installFakeHost();
    const run = planningRun(['A', 'B']);
    run.input.preset.aiRewrite.maxTokens = 100;
    const groups = (additionalParameters, excludedParameters = '') => {
        run.input.aiConnection = {
            baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture',
            additionalParameters, excludedParameters,
        };
        run.aiRequestPlan = planDeepCleanAiRequests(run);
        return run.aiRequestPlan.requests.map(request => request.itemIndexes);
    };
    assert.deepEqual(groups('{"max_tokens":25}'), [[0], [1]]);
    assert.deepEqual(groups('{"max_completion_tokens":25}'), [[0], [1]]);
    assert.deepEqual(groups('{"max_completion_tokens":25}', 'max_tokens'), [[0], [1]]);
    assert.deepEqual(groups('{"max_completion_tokens":25}', 'max_completion_tokens'), [[0, 1]]);
    run.input.preset.aiRewrite.maxTokens = 25;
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
    installFakeHost();
    const run = planningRun(['A', 'BC', 'D']);
    run.input.preset.aiRewrite.maxItemsPerRequest = 1;
    run.input.aiConnection = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture' };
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

test('many short items form maximal ordered prompts without rescanning every rejected suffix', () => {
    const count = 400;
    const run = planningRun(Array(count).fill('A'));
    run.input.preset.aiRewrite.maxItemsPerRequest = count;
    let ruleReads = 0;
    let candidateReads = 0;
    run.programProposedResults.forEach((candidate, index) => {
        Object.defineProperty(candidate, 'itemIndex', { get() { candidateReads++; return index; } });
        candidate.rewriteItems[0].matches.push({ get aiPromptTemplate() { ruleReads++; return 'shared'; } });
    });
    const { requests } = planDeepCleanAiRequests(run);
    assert.ok(ruleReads < count * 20, 'rule reads: ' + ruleReads);
    assert.ok(candidateReads <= count * 2, 'candidate index reads: ' + candidateReads);
    assert.deepEqual(requests.flatMap(request => request.itemIndexes), Array.from({ length: count }, (_, i) => i));
    assert.ok(requests.length > 1);
    for (const [index, request] of requests.entries()) {
        assert.ok(renderDeepCleanAiRequest(run, request).prompt.length <= 50_000);
        const next = requests[index + 1];
        if (!next) continue;
        const extended = { requestItems: [...request.requestItems, next.requestItems[0]] };
        assert.ok(renderDeepCleanAiRequest(run, extended).prompt.length > 50_000);
    }
});

for (const failure of ['missing connection', 'rejection', 'timeout', 'stop']) {
    test('AI batch fallback and progress on ' + failure, async t => {
        installFakeHost();
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const run = planningRun(['A', 'B', 'C'.repeat(50_000)]);
        run.input.preset.aiRewrite.timeoutMs = 1;
        if (failure !== 'missing connection') {
            run.input.aiConnection = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture' };
        }
        for (const entry of run.programProposedResults) {
            entry.rewriteItems[0].matches.push({ projectedStart: 0, projectedEnd: 1, programFallbackText: 'F' });
        }
        run.aiRequestPlan = planDeepCleanAiRequests(run);
        let calls = 0;
        let respond;
        t.after(installTavernHelper(async () => {
            calls++;
            if (failure === 'rejection') throw new Error('fixture failure');
            return new Promise(resolve => { respond = resolve; });
        }));
        const progress = [];
        const pending = executeDeepCleanAiRequests(run, { onProgress: event => progress.push(event.completed) });
        if (failure === 'timeout' || failure === 'stop') {
            await new Promise(resolve => setImmediate(resolve));
            if (failure === 'stop') deepCleanRuntimeState.deepCleanAiController.abort('deep-clean-stopped');
            else t.mock.timers.tick(1000);
            respond('{"item-0-hit-1":"late","item-1-hit-1":"late"}');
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

test('helper 429 backoff doubles up to 8 seconds and resets after a different response', async t => {
    installFakeHost();
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const run = planningRun(Array(9).fill('A'));
    run.input.preset.aiRewrite.maxItemsPerRequest = 1;
    run.input.aiConnection = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture' };
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const times = [];
    t.after(installTavernHelper(async () => {
        times.push(Date.now());
        if (times.length === 6) return '{';
        if (times.length === 8) return '{"item-7-hit-1":"B"}';
        if (times.length === 9) return '{"item-8-hit-1":"C"}';
        throw Object.assign(new Error('fixture'), { response: { status: 429 } });
    }));
    const settle = () => new Promise(resolve => setImmediate(resolve));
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
    installFakeHost();
    const run = planningRun(['A', 'B']);
    run.input.aiConnection = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture-secret', model: 'fixture' };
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

test('fallback reads candidates once per batch, keeps unchanged originals out and preserves result order', async () => {
    const count = 100;
    const run = planningRun(Array(count).fill('A'));
    let reads = 0;
    run.programProposedResults.forEach((entry, index) => {
        Object.defineProperty(entry, 'itemIndex', { get() { reads++; return index; } });
        if (index % 2) entry.rewriteItems[0].matches.push({ projectedStart: 0, projectedEnd: 1, programFallbackText: 'X' });
        Object.freeze(entry);
    });
    Object.freeze(run.programProposedResults);
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const result = await executeDeepCleanAiRequests(run);
    assert.deepEqual(result.programProposedResults.map(entry => entry.itemIndex), Array.from({ length: 50 }, (_, i) => i * 2 + 1));
    assert.ok(result.programProposedResults.every(entry => entry.programCandidate === 'X'));
    assert.ok(reads <= count * 2, 'candidate reads: ' + reads);
});

test('review and final text reuse frozen candidates with AI priority, empty edits and no cross-batch state', () => {
    let reads = 0;
    const candidate = (index, fields) => Object.freeze({ get itemIndex() { reads++; return index; }, ...fields });
    const run = {
        contentItems: ['a', 'b', 'c', 'd'].map(originalText => ({ originalText })),
        programProposedResults: Object.freeze([candidate(1, { programCandidate: 'B' }), candidate(0, { programCandidate: 'A' })]),
        aiProposedResults: Object.freeze([candidate(0, { aiCandidate: '' }), candidate(2, { aiCandidate: 'C' })]),
    };
    assert.deepEqual(getDeepCleanReviewItemIndexes(run), [0, 1, 2]);
    assert.deepEqual([0, 1, 2, 3].map(i => resolveDeepCleanFinalProposedText(run, i)), ['', 'B', 'C', 'd']);
    assert.ok(reads <= 8, 'candidate reads: ' + reads);
    const another = { ...run, aiProposedResults: [{ itemIndex: 0, aiCandidate: 'other' }] };
    assert.equal(resolveDeepCleanFinalProposedText(another, 0), 'other');
    another.aiProposedResults.length = 0;
    assert.equal(resolveDeepCleanFinalProposedText(another, 0), 'A');
});

test('review navigation and apply resolve sparse items linearly and keep live block choices', async () => {
    let reads = 0;
    const order = Object.freeze(Array.from({ length: 200 }, (_, i) => 400 - i * 2));
    const session = {
        processedRun: { contentItems: Array.from({ length: 401 }, (_, i) => ({ originalText: String(i) })) },
        reviewItemIndexes: order,
        reviewItems: order.map(index => ({
            get itemIndex() { reads++; return index; },
            blocks: [{ type: 'diff', active: 'new', oldRuns: [{ text: String(index) }], newRuns: [] }],
        })),
    };
    for (const index of order) {
        setDeepCleanReviewCurrentItem(session, index);
        assert.equal(session.currentItemIndex, index);
        assert.equal(resolveDeepCleanReviewedText(session, index), '');
        selectDeepCleanReviewBlock(session, index, 0, 'old');
    }
    setDeepCleanReviewCurrentItem(session, 3);
    assert.equal(session.currentItemIndex, 2);
    const options = { context: {}, fetchImpl: () => assert.fail('unexpected write') };
    assert.deepEqual((await persistDeepCleanReview(session, options)).unitResults, []);
    assert.ok(reads <= order.length * 5, 'review entry reads: ' + reads);
    const other = { ...session, reviewItems: session.reviewItems.slice(1) };
    await assert.rejects(persistDeepCleanReview(other, options), /cannot be resolved: 400/);
});

test('successful AI requests keep the frozen program batch intact for review', async t => {
    installFakeHost();
    t.after(installTavernHelper(async () => '{"item-0-hit-1":"ok"}'));
    const run = planningRun(['A']);
    run.input.aiConnection = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture' };
    Object.freeze(run.programProposedResults);
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const result = await executeDeepCleanAiRequests(run);
    assert.equal(result.programProposedResults, run.programProposedResults);
    assert.equal(resolveDeepCleanFinalProposedText({ ...run, ...result }, 0), 'ok');
});
