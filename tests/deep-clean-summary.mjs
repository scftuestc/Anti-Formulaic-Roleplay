import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';

const todo = 'enabled by the PR-5 fix';

function lifecycleFixture(overrides = {}) {
    return {
        stopRequested: false,
        reviewController: null,
        currentReviewSession: null,
        lookahead: null,
        diagnosticStartedAt: null,
        applyResults: [],
        processedRuns: [],
        ...overrides,
    };
}

test('phase writes belong to the current Deep Clean run', { todo }, async () => {
    const module = await import('../src/deepClean/lifecycle.js');
    const current = lifecycleFixture();
    const stale = lifecycleFixture();
    deepCleanRuntimeState.deepCleanSelection = current;
    deepCleanRuntimeState.deepCleanPhase = 'review';
    try {
        assert.equal(module.setDeepCleanPhase(current, 'apply'), true);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'apply');
        module.markDeepCleanStopped(stale);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'apply');
        module.markDeepCleanStopped(current);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'stopped');
    } finally {
        deepCleanRuntimeState.deepCleanSelection = null;
    }
});

test('completion counts are mutually exclusive and list failed units', { todo }, async () => {
    const module = await import('../src/deepClean/lifecycle.js');
    const lifecycle = lifecycleFixture({
        run: {
            input: { characterKeys: ['fixture.png'], chats: [], processingMode: 'program-ai' },
            scanResult: { affectedItemIndexes: [0, 1, 2], affectedItemCount: 3, scannedItemCount: 3 },
        },
        processedRuns: [{
            aiRequestPlan: { requests: [], oversizedItemIndexes: [] },
            aiFailedRequestIndexes: [],
            aiFailedItemIndexes: [0],
        }],
        applyResults: [{
            unitResults: [
                { status: 'applied', itemIndexes: [0], resourceType: 'character', resourceKey: 'fixture.png' },
                { status: 'failed', itemIndexes: [1], resourceType: 'chat', resourceKey: 'fixture.png/chat', error: 'fixture failure' },
            ],
        }],
    });
    const summary = module.deriveDeepCleanCompletionSummary(lifecycle);
    assert.equal(summary.appliedItemCount, 1);
    assert.equal(summary.failedItemCount, 1);
    assert.equal(summary.retainedOriginalItemCount, 1);
    assert.equal(summary.unprocessedItemCount, 0);
    assert.equal(summary.appliedItemCount + summary.failedItemCount + summary.retainedOriginalItemCount, 3);
    assert.equal(summary.aiFailedOriginalItemCount, 1);
    assert.equal(summary.failedUnits.length, 1);
    assert.equal(summary.failedUnits[0].resourceKey, 'fixture.png/chat');
});

test('unit batch reporting distinguishes partial and total failure', { todo }, async () => {
    const module = await import('../src/deepClean/lifecycle.js');
    assert.equal(module.getDeepCleanUnitBatchStage([{ status: 'applied' }]), 'batch-applied');
    assert.equal(module.getDeepCleanUnitBatchStage([{ status: 'applied' }, { status: 'failed' }]), 'batch-partial');
    assert.equal(module.getDeepCleanUnitBatchStage([{ status: 'failed' }]), 'batch-failed');
    assert.equal(module.shouldAbortDeepCleanDirectApply([{ status: 'failed' }, { status: 'failed' }]), true);
    assert.equal(module.shouldAbortDeepCleanDirectApply([{ status: 'applied' }, { status: 'failed' }]), false);
});

test('any complete EJS tag is treated as template content', { todo }, async () => {
    const module = await import('../src/deepClean/contentItems.js');
    assert.equal(module.isSuspectedEjsTemplate('plain text'), false);
    assert.equal(module.isSuspectedEjsTemplate('single <%= value %> tag'), true);
    assert.equal(module.isSuspectedEjsTemplate('before <% if (x) { } %> after'), true);
    assert.equal(module.isSuspectedEjsTemplate('unclosed <% tag'), false);
});

test('completion view no longer claims every item succeeded', { todo }, () => {
    const source = readFileSync(new URL('../src/deepClean/view.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /所有批次均已处理，冻结范围内的受影响 Content Items 均已得到最终结果/u);
    assert.match(source, /failedItemCount/u);
});
