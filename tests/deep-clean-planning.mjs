import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planDeepCleanAiRequests, renderDeepCleanAiRequest } from '../src/deepClean/aiPlanning.js';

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

test('source budget keeps exact fits, isolates long items and skips oversized prompts without splitting items', () => {
    const run = planningRun([20_000, 50_000, 20_000, 1, 40_001, 5].map(size => 'x'.repeat(size)));
    const plan = planDeepCleanAiRequests(run);
    assert.deepEqual(plan.requests.map(request => request.itemIndexes), [[0, 2], [3], [4], [5]]);
    assert.deepEqual(plan.oversizedItemIndexes, [1]);
    assert.deepEqual(plan.oversizedRequestItems.map(item => item.itemIndex), [1]);
    for (const request of plan.requests) assert.ok(renderDeepCleanAiRequest(run, request).prompt.length <= 50_000);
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

test('many short items form maximal ordered prompts without rescanning every rejected suffix', () => {
    const count = 400;
    const run = planningRun(Array(count).fill('A'));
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
