// Owns frozen Deep Clean candidates, sparse review navigation and final text selection.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planDeepCleanAiRequests } from '../src/deepClean/aiPlanning.js';
import { executeDeepCleanAiRequests, resolveDeepCleanFinalProposedText } from '../src/deepClean/aiProcessing.js';
import {
    getDeepCleanReviewItemIndexes, resolveDeepCleanReviewedText, selectDeepCleanReviewBlock, setDeepCleanReviewCurrentItem,
} from '../src/deepClean/review.js';
import { persistDeepCleanReview } from '../src/deepClean/apply/index.js';
import { planningRun } from './helpers/deep-clean-planning.mjs';
import { installFakeHost, installTavernHelper } from './helpers/host.mjs';
import { aiConnection } from './helpers/deep-clean-execution.mjs';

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
    installFakeHost({ t });
    t.after(installTavernHelper(async () => '{"item-0-hit-1":"ok"}'));
    const run = planningRun(['A']);
    run.input.aiConnection = aiConnection();
    Object.freeze(run.programProposedResults);
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    const result = await executeDeepCleanAiRequests(run);
    assert.equal(result.programProposedResults, run.programProposedResults);
    assert.equal(resolveDeepCleanFinalProposedText({ ...run, ...result }, 0), 'ok');
});
