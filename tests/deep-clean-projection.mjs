// Owns Program fallback and projection of scanned hits onto Deep Clean AI targets.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDeepCleanAiRequest } from '../src/deepClean/aiPlanning.js';
import { scanDeepCleanContentItems } from '../src/deepClean/scan.js';
import { planDeepCleanBatch, processDeepCleanBatch } from '../src/deepClean/batches.js';
import { executeDeepCleanAiRequests, resolveDeepCleanFinalProposedText } from '../src/deepClean/aiProcessing.js';
import { buildProgramFallback } from '../src/deepClean/aiRequest.js';
import { planningRun } from './helpers/deep-clean-planning.mjs';
import { installFakeHost, installTavernHelper } from './helpers/host.mjs';
import { aiConnection, recoveryRun } from './helpers/deep-clean-execution.mjs';

async function processProjectedTargets(t, sources, programRules, reply) {
    installFakeHost({ t });
    const prompts = [];
    t.after(installTavernHelper(async config => {
        prompts.push(config.ordered_prompts[0].content);
        return reply;
    }));
    const { input, contentItems } = planningRun(sources, '{{annotatedSource}}');
    for (const item of contentItems) item.programEligible = true;
    input.aiConnection = aiConnection({ maxRetries: 0 });
    input.preset.rules = [{ subRules: [
        ...programRules,
        { targets: ['X'], rewriteMode: 'ai', replacements: ['F'], aiPromptTemplate: 'rule X' },
        { targets: ['Y'], rewriteMode: 'ai', replacements: ['G'], aiPromptTemplate: 'rule Y' },
    ] }];
    const run = { input, contentItems, scanResult: await scanDeepCleanContentItems(input, contentItems) };
    const { processedRun } = await processDeepCleanBatch(run, planDeepCleanBatch(run, 0), { shouldStop: () => false });
    return { prompts, processedRun, texts: sources.map((_, i) => resolveDeepCleanFinalProposedText(processedRun, i)) };
}

test('Program fallback skips malformed matches without losing adjacent replacements or the tail', () => {
    const matches = [
        null,
        { projectedStart: 0, projectedEnd: 2, programFallbackText: 'longer' },
        { projectedStart: 1, projectedEnd: 4, programFallbackText: 'overlap' },
        { projectedStart: 2, projectedEnd: 4, programFallbackText: '' },
    ];
    const requestItem = {
        sourceSegments: [{ start: 0, end: 8 }],
        rewriteItems: [
            { segmentIndex: 0, relativeStart: 0, text: 'abcd', matches },
            { segmentIndex: 0, relativeStart: 4, text: 'tail', matches: {} },
        ],
    };
    assert.equal(buildProgramFallback('abcdtail', requestItem), 'longertail');
});

test('Program merging two target sentences sends one AI target with both rules and preserves the tail', async t => {
    const { prompts, processedRun, texts } = await processProjectedTargets(t, ['X。Y。tail'],
        [{ targets: ['X。Y。'], replacements: ['Z。'] }], '{"item-0-hit-1":"A"}');
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].match(/<rewrite_target /gu)?.length, 1);
    assert.match(prompts[0], /rule X/u);
    assert.match(prompts[0], /rule Y/u);
    assert.deepEqual(JSON.parse(prompts[0].match(/<rewrite_matches>(.*?)<\/rewrite_matches>/u)[1]), {
        'item-0-hit-1': { r1: [[0, 2, 'Z。']], r2: [[0, 2, 'Z。']] },
    });
    assert.deepEqual(processedRun.aiFailedItemIndexes, []);
    assert.deepEqual(texts, ['Atail']);
});

test('partially overlapping projected sentences merge with rebased matches, leaving adjacent targets separate', async t => {
    const { prompts, texts } = await processProjectedTargets(t, ['X左。右Y。X。tail'],
        [{ targets: ['左。右'], replacements: ['桥'] }], '{"item-0-hit-1":"A","item-0-hit-3":"B"}');
    assert.deepEqual(JSON.parse(prompts[0].match(/<rewrite_matches>(.*?)<\/rewrite_matches>/u)[1]), {
        'item-0-hit-1': { r1: [[0, 1, 'X']], r2: [[2, 3, 'Y']] },
        'item-0-hit-3': { r1: [[0, 1, 'X']] },
    });
    assert.deepEqual(texts, ['ABtail']);
});

test('deleted occurrences cannot trigger AI or reappear in fallback, including after later Program edits', async t => {
    const { prompts, texts } = await processProjectedTargets(t, ['X。tail', '左X右。tail', 'aXb。tail'], [
        { targets: ['X。', 'X'], replacements: [] },
        { mode: 'simple', targets: ['ab'], replacements: ['abc'] },
    ], '{}');
    assert.deepEqual(prompts, []);
    assert.deepEqual(texts, ['tail', '左右。tail', 'abc。tail']);
});

test('fallback applies only surviving matches in a partially deleted AI target', async t => {
    const { prompts, processedRun, texts } = await processProjectedTargets(t, ['aXY。tail'],
        [{ targets: ['X'], replacements: [] }], '{}');
    assert.doesNotMatch(prompts[0], /rule X/u);
    assert.match(prompts[0], /rule Y/u);
    assert.deepEqual(processedRun.aiFailedItemIndexes, [0]);
    assert.deepEqual(texts, ['aG。tail']);
});

test('overlap in an inconsistent request is rejected before applying either AI replacement', async t => {
    installFakeHost({ t });
    const run = recoveryRun(['Z。tail'], 0);
    const { rewriteItems } = run.aiRequestPlan.requests[0].requestItems[0];
    rewriteItems[0].matches.push({ projectedStart: 0, projectedEnd: 1, programFallbackText: 'F' });
    rewriteItems.push({ ...rewriteItems[0], id: 'item-0-hit-2' });
    t.after(installTavernHelper(async () => '{"item-0-hit-1":"","item-0-hit-2":"B"}'));
    const result = await executeDeepCleanAiRequests(run);
    assert.deepEqual(result.aiFailedItemIndexes, [0]);
    assert.equal(result.aiFailureCounts.target_mismatch, 1);
    assert.deepEqual(result.aiProposedResults, []);
    assert.equal(resolveDeepCleanFinalProposedText({ ...run, ...result }, 0), 'Z。tail');
});

test('a mixed failure retries only missing IDs and never edits a target with invalid projection', async t => {
    installFakeHost({ t });
    const run = recoveryRun(['A', 'B', 'C']);
    const [invalid, missing] = run.aiRequestPlan.requests[0].requestItems;
    invalid.rewriteItems[0].relativeStart = 1;
    const prompts = [];
    t.after(installTavernHelper(async config => {
        prompts.push(config.ordered_prompts[0].content);
        return prompts.length === 1 ? '{"item-0-hit-1":"unsafe","item-2-hit-1":"Z"}' : '{"item-1-hit-1":"Y"}';
    }));
    const result = await executeDeepCleanAiRequests(run);
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1], renderDeepCleanAiRequest(run, { requestItems: [missing] }).prompt);
    assert.deepEqual(result.aiFailureCounts, { target_mismatch: 1, id_mismatch: 1 });
    assert.deepEqual(result.aiFailedItemIndexes, [0]);
    assert.deepEqual(result.aiPartialRequestIndexes, [0]);
    assert.equal(result.aiRecoveredRequestCount, 0);
    assert.deepEqual([0, 1, 2].map(i => resolveDeepCleanFinalProposedText({ ...run, ...result }, i)), ['A', 'Y', 'Z']);
});

test('an empty fallback scan warning leaves AI successes intact and deletion applies only on failure or oversize', async t => {
    installFakeHost({ t });
    let calls = 0;
    t.after(installTavernHelper(async () => {
        calls++;
        return '{"item-0-hit-1":"成功。"}';
    }));
    const large = '丙X。'.padEnd(50_000, 'a');
    const { input, contentItems } = planningRun(['甲X。', '乙X。', large]);
    input.aiConnection = aiConnection({ maxRetries: 0 });
    input.preset.rules = [{ subRules: [{ targets: ['X'], rewriteMode: 'ai', replacements: [] }] }];
    const scanResult = await scanDeepCleanContentItems(input, contentItems);
    assert.equal(scanResult.emptyFallbackHitCount, 3);
    assert.equal(calls, 0);
    const run = { input, contentItems, scanResult };
    const { processedRun } = await processDeepCleanBatch(run, planDeepCleanBatch(run, 0), { shouldStop: () => false });
    assert.equal(calls, 1);
    assert.deepEqual(processedRun.aiFailedItemIndexes, [1]);
    assert.deepEqual(processedRun.aiRequestPlan.oversizedItemIndexes, [2]);
    assert.equal(resolveDeepCleanFinalProposedText(processedRun, 0), '成功。');
    assert.equal(resolveDeepCleanFinalProposedText(processedRun, 1), '乙。');
    assert.equal(resolveDeepCleanFinalProposedText(processedRun, 2), large.replace('X', ''));
});
