import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { loadDeepCleanResourceInventory } from '../src/deepClean/inventory.js';
import { resetHostGlobals } from './helpers/host.mjs';

test('Luker chat listing distinguishes a failed index from an empty catalog', async (t) => {
    resetHostGlobals();
    t.after(resetHostGlobals);
    const load = response => loadDeepCleanResourceInventory({
        context: { characters: [{ avatar: 'fixture.png' }], getWorldInfoNames: () => [] },
        fetchImpl: async path => ({ ok: true, json: async () => path === '/api/avatars/get' ? [] : response }),
    });
    globalThis.Luker = { getContext() {} };
    await assert.rejects(load({ error: true }), /fixture\.png/);
    assert.deepEqual((await load([])).chats, []);
    assert.equal((await load([{ file_id: 'chat' }])).chats[0].chatId, 'chat');
    delete globalThis.Luker;
    assert.deepEqual((await load({ error: true })).chats, []);
    await assert.rejects(load({ unexpected: true }), /fixture\.png/);
});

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

test('phase writes belong to the current Deep Clean run', async () => {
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

test('initial-selection cancellation discards only unfrozen UI state', async () => {
    const module = await import('../src/deepClean/lifecycle.js');
    try {
        for (const phase of ['frozen', 'scan-result', 'batch-processing', 'review', 'apply', 'stopping']) {
            const selection = lifecycleFixture();
            deepCleanRuntimeState.deepCleanSelection = selection;
            deepCleanRuntimeState.deepCleanPhase = phase;
            assert.equal(module.cancelDeepCleanInitialSelection(), false);
            assert.equal(deepCleanRuntimeState.deepCleanSelection, selection);
            assert.equal(deepCleanRuntimeState.deepCleanPhase, phase);
        }
        deepCleanRuntimeState.deepCleanSelection = lifecycleFixture();
        deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
        assert.equal(module.cancelDeepCleanInitialSelection(), true);
        assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, null);
    } finally {
        deepCleanRuntimeState.deepCleanSelection = null;
        deepCleanRuntimeState.deepCleanPhase = null;
    }
});

test('completion counts are mutually exclusive and list failed units', async () => {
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
    assert.equal(summary.appliedItemCount + summary.failedItemCount + summary.retainedOriginalItemCount, 3);
    assert.equal(summary.aiFailedOriginalItemCount, 1);
    assert.equal(summary.failedUnits.length, 1);
    assert.equal(summary.failedUnits[0].resourceKey, 'fixture.png/chat');
});

test('unit batch reporting distinguishes partial and total failure', async () => {
    const module = await import('../src/deepClean/lifecycle.js');
    assert.equal(module.getDeepCleanUnitBatchStage([{ status: 'applied' }]), 'batch-applied');
    assert.equal(module.getDeepCleanUnitBatchStage([{ status: 'applied' }, { status: 'failed' }]), 'batch-partial');
    assert.equal(module.getDeepCleanUnitBatchStage([{ status: 'failed' }]), 'batch-failed');
    assert.equal(module.shouldAbortDeepCleanDirectApply([{ status: 'failed' }, { status: 'failed' }]), true);
    assert.equal(module.shouldAbortDeepCleanDirectApply([{ status: 'applied' }, { status: 'failed' }]), false);
});

test('any complete EJS tag is treated as template content', async () => {
    const module = await import('../src/deepClean/contentItems.js');
    assert.equal(module.isSuspectedEjsTemplate('plain text'), false);
    assert.equal(module.isSuspectedEjsTemplate('single <%= value %> tag'), true);
    assert.equal(module.isSuspectedEjsTemplate('before <% if (x) { } %> after'), true);
    assert.equal(module.isSuspectedEjsTemplate('unclosed <% tag'), false);
});

test('completion view no longer claims every item succeeded', () => {
    const source = readFileSync(new URL('../src/deepClean/view.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /所有批次均已处理，冻结范围内的受影响 Content Items 均已得到最终结果/u);
    assert.match(source, /failedItemCount/u);
});
