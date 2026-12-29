import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { persistDeepCleanProposedBatch, persistDeepCleanReview } from '../src/deepClean/apply/index.js';
import { requestDeepCleanStop, runDeepCleanApply, runDeepCleanProgramProcessing } from '../src/deepClean/lifecycle.js';
import { clearDeepCleanDiagnostics, getDeepCleanDiagnosticSlots } from '../src/deepClean/diagnostics.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { scanDeepCleanContentItems } from '../src/deepClean/scan.js';
import { installAppContext } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import {
    bookItem, chatChange, fakeFetch, installLiveChat, makeLiveChat, useLuker, worldBook, writeContext as context,
} from './helpers/deep-clean.mjs';

async function setupDirectApply(t, items = [chatChange]) {
    const host = installLiveChat(t);
    t.after(() => {
        deepCleanRuntimeState.deepCleanSelection = null;
        deepCleanRuntimeState.deepCleanPhase = null;
    });
    await prepareDirectApply(items);
    return host;
}

async function restartDirectApply(host) {
    Object.assign(host, makeLiveChat());
    await prepareDirectApply([chatChange]);
}

async function prepareDirectApply(items) {
    const sub = { enabled: true, mode: 'text', rewriteMode: 'program', targets: ['old'], replacements: ['new'] };
    const input = {
        processingMode: 'program', programApplyPolicy: 'direct', characterKeys: [], chats: [],
        preset: { rules: [{ enabled: true, subRules: [sub] }] },
    };
    const contentItems = items.map(item => ({ ...item, programEligible: true }));
    const scanResult = await scanDeepCleanContentItems(input, contentItems);
    deepCleanRuntimeState.deepCleanSelection = {
        run: { input, contentItems, scanResult }, nextAffectedItemCursor: 0, aiBatchSummaries: [], applyResults: [],
        diagnosticStartedAt: Date.now(),
    };
    deepCleanRuntimeState.deepCleanPhase = 'scan-result';
}

test('replacing the run after preparation blocks direct apply and further progress', async (t) => {
    const host = await setupDirectApply(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }));
    const next = {};
    const stages = [];
    const result = await runDeepCleanProgramProcessing({
        onProgress({ stage }) {
            stages.push(stage);
            if (stage === 'proposed-ready') {
                deepCleanRuntimeState.deepCleanSelection = next;
                deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
            }
        },
    });
    assert.equal(result, null);
    assert.deepEqual(stages, ['program-processing', 'proposed-ready']);
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(host.chat[0].mes, 'old text');
    assert.equal(deepCleanRuntimeState.deepCleanSelection, next);
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'initial-selection');
});

function captureDiagnostics(t) {
    let stored;
    const getItem = () => stored;
    t.after(installGlobals({ localStorage: { getItem, setItem: (_, value) => { stored = value; } } }));
    return getItem;
}

function prepareReview(lifecycle) {
    lifecycle.run.input.programApplyPolicy = 'review';
    deepCleanRuntimeState.deepCleanPhase = 'review';
    const { contentItems } = lifecycle.run;
    lifecycle.currentReviewSession = {
        processedRun: lifecycle.run,
        reviewItemIndexes: contentItems.map((_, index) => index),
        reviewItems: contentItems.map((item, itemIndex) => ({
            itemIndex, blocks: [{ type: 'equal', runs: [{ text: item.reviewedText }] }],
        })),
    };
}

for (const mode of ['direct', 'review']) {
    for (const receipt of ['saved', 'rejected', 'conflict']) {
        test(`${mode} stop waits for the ${receipt} receipt and skips the next resource`, async t => {
            const host = await setupDirectApply(t, [chatChange, bookItem]);
            const lifecycle = deepCleanRuntimeState.deepCleanSelection;
            if (mode === 'review') prepareReview(lifecycle);
            const readStored = captureDiagnostics(t);
            let stopPhase;
            let lateProgress = 0;
            const fetch = fakeFetch([() => {
                stopPhase = requestDeepCleanStop();
                if (receipt === 'conflict') host.chat[0].mes = 'later edit';
                return { ok: receipt !== 'rejected', integrity: 'saved' };
            }]);
            t.mock.method(globalThis, 'fetch', fetch);
            const apply = mode === 'review' ? runDeepCleanApply : runDeepCleanProgramProcessing;
            const result = await apply({ onProgress() { if (stopPhase) lateProgress++; } });
            assert.equal(stopPhase, 'stopping');
            assert.equal(deepCleanRuntimeState.deepCleanPhase, 'stopped');
            assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
            assert.deepEqual(fetch.calls.map(call => call.path), ['/api/chats/save']);
            assert.equal(lateProgress, 0);
            assert.equal(result.stopped, true);
            assert.equal(result.summary.appliedItemCount, receipt === 'saved' ? 1 : 0);
            assert.equal(result.summary.failedItemCount, receipt === 'saved' ? 0 : 1);
            assert.equal(result.summary.retainedOriginalItemCount, undefined);
            assert.equal(lifecycle.applyResults.length, 1);
            assert.equal(lifecycle.applyResults[0].reviewSession, undefined);
            assert.deepEqual(lifecycle.aiBatchSummaries, []);
            const [unit] = result.unitResults;
            assert.equal(unit.status, receipt === 'saved' ? 'applied' : 'failed');
            assert.equal(!!unit.partialWrite, receipt === 'conflict');
            assert.equal(host.chat[0].mes, receipt === 'saved' ? 'new text' : receipt === 'conflict' ? 'later edit' : 'old text');
            assert.equal(host.chatMetadata.integrity, receipt === 'saved' ? 'saved' : 'fixture-integrity');
            if (receipt === 'saved') assert.equal(readStored(), undefined);
            else {
                const { latestFailure, previousFailure } = getDeepCleanDiagnosticSlots();
                assert.equal(previousFailure, null);
                assert.equal(latestFailure.failureCode, 'stopped_with_failures');
                assert.equal(latestFailure.summary.failedItemCount, 1);
                assert.equal(latestFailure.summary.partialWriteUnitCount, receipt === 'conflict' ? 1 : 0);
                assert.deepEqual(latestFailure.summary.writeFailureCounts, receipt === 'conflict'
                    ? { verification_failed: 1 } : { unconfirmed: 1 });
                assert.doesNotMatch(readStored(), /fixture-chat|later edit|未同步/);
            }
        });
    }

    test(`${mode} replaced during a pending stop cannot publish after the next run also stops`, async t => {
        const host = await setupDirectApply(t);
        const lifecycle = deepCleanRuntimeState.deepCleanSelection;
        if (mode === 'review') prepareReview(lifecycle);
        const next = { applyResults: [] };
        let writes = 0;
        const screens = [];
        t.after(installGlobals({ localStorage: { getItem: () => null, setItem: () => { writes++; } } }));
        t.mock.method(globalThis, 'fetch', fakeFetch([() => {
            requestDeepCleanStop(() => screens.push('old'));
            deepCleanRuntimeState.deepCleanSelection = next;
            deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
            requestDeepCleanStop(() => screens.push('new'));
            host.chat[0].mes = 'later edit';
            return { ok: true, integrity: 'saved' };
        }]));
        const result = mode === 'review' ? await runDeepCleanApply() : await runDeepCleanProgramProcessing();
        assert.equal(result, null);
        assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'stopped');
        assert.deepEqual(screens, ['new']);
        assert.deepEqual(next.applyResults, []);
        assert.equal(writes, 0);
        assert.equal(host.chat[0].mes, 'later edit');
        assert.equal(lifecycle.applyResults[0].unitResults[0].partialWrite, true);
    });
}

test('review stop settles the issued save without waiting for the next AI batch', async t => {
    await setupDirectApply(t);
    const lifecycle = deepCleanRuntimeState.deepCleanSelection;
    prepareReview(lifecycle);
    lifecycle.run.input.processingMode = 'program-ai';
    lifecycle.aiBatchSummaries.push({
        requestCount: 1, partialRequestCount: 0, failedRequestCount: 1, failedItemIndexes: [0], oversizedItemIndexes: [],
    });
    lifecycle.lookahead = { promise: new Promise(() => {}) };
    const controller = new AbortController();
    deepCleanRuntimeState.deepCleanAiController = controller;
    t.after(() => { deepCleanRuntimeState.deepCleanAiController = null; });
    captureDiagnostics(t);
    t.mock.method(globalThis, 'fetch', fakeFetch([() => {
        requestDeepCleanStop();
        return { ok: true, integrity: 'saved' };
    }]));
    const { summary } = await runDeepCleanApply();
    assert.equal(controller.signal.aborted, true);
    assert.equal(summary.appliedItemCount, 1);
    assert.equal(summary.aiFailedItemCount, 1);
    assert.equal(summary.aiFailedOriginalItemCount, undefined);
    const { latestFailure } = getDeepCleanDiagnosticSlots();
    assert.equal(latestFailure.terminalStage, 'stopped');
    assert.equal(latestFailure.summary.failedAiRequestCount, 1);
});

test('stopping during the second world book read retains the earlier chat receipt only', async t => {
    await setupDirectApply(t, [chatChange, bookItem]);
    const cache = [];
    initAppContext({ setWorldInfoCache: (...args) => cache.push(args) });
    const fetch = fakeFetch([{ ok: true, integrity: 'saved' }, worldBook, () => {
        requestDeepCleanStop();
        return worldBook;
    }]);
    t.mock.method(globalThis, 'fetch', fetch);
    const result = await runDeepCleanProgramProcessing();
    assert.deepEqual(fetch.calls.map(call => call.path), ['/api/chats/save', '/api/worldinfo/get', '/api/worldinfo/get']);
    assert.deepEqual(cache, []);
    assert.equal(result.stopped, true);
    assert.equal(result.summary.appliedItemCount, 1);
    assert.equal(result.summary.failedItemCount, 0);
    assert.equal(result.unitResults.length, 1);
});

test('a denied diagnostic clear reports failure', () => {
    const storage = { removeItem() { throw new Error('access denied'); } };
    assert.equal(clearDeepCleanDiagnostics(storage), false);
});

for (const failure of ['access denied', 'quota exceeded']) {
    test(`diagnostic storage ${failure} preserves the direct apply receipt and original error`, async t => {
        const host = await setupDirectApply(t);
        const unavailable = () => { throw new Error(failure); };
        t.after(installGlobals(failure === 'access denied'
            ? { get localStorage() { return unavailable(); } }
            : { localStorage: { getItem: () => null, setItem: unavailable } }));
        const fetch = fakeFetch([{ ok: true, integrity: 'saved' }, { ok: false }]);
        t.mock.method(globalThis, 'fetch', fetch);

        const result = await runDeepCleanProgramProcessing();
        assert.equal(result.summary.appliedItemCount, 1);
        assert.equal(host.chatMetadata.integrity, 'saved');
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'complete');
        assert.equal(getDeepCleanDiagnosticSlots().lastSuccess, null);
        if (failure === 'access denied') assert.equal(clearDeepCleanDiagnostics(), false);

        await restartDirectApply(host);
        await assert.rejects(runDeepCleanProgramProcessing(), /direct apply failed for every unit/);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'error');
        assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
        assert.equal(fetch.calls.length, 2);
    });
}

test('an aborted first batch does not count unvisited items as retained originals', async t => {
    await setupDirectApply(t, [chatChange, { ...bookItem, originalText: 'old' + 'x'.repeat(100000) }]);
    captureDiagnostics(t);
    const fetch = fakeFetch([{ ok: false }]);
    t.mock.method(globalThis, 'fetch', fetch);
    await assert.rejects(runDeepCleanProgramProcessing(), /direct apply failed/);
    const { latestFailure } = getDeepCleanDiagnosticSlots();
    assert.equal(latestFailure.summary.affectedItemCount, 2);
    assert.equal(latestFailure.summary.failedItemCount, 1);
    assert.equal(Object.hasOwn(latestFailure.summary, 'retainedOriginalItemCount'), false);
    assert.equal(fetch.calls.length, 1);
});

test('a later direct apply failure exposes earlier receipts without treating unvisited items as retained', async t => {
    const host = await setupDirectApply(t, [
        chatChange,
        { ...bookItem, originalText: 'old' + 'x'.repeat(100000) },
        { ...bookItem, locator: { ...bookItem.locator, entryKey: 'b' }, originalText: 'old b' },
    ]);
    initAppContext({ setWorldInfoCache() {} });
    const readStored = captureDiagnostics(t);
    const fetch = fakeFetch([{ ok: true, integrity: 'saved' }, worldBook]);
    t.mock.method(globalThis, 'fetch', fetch);

    await assert.rejects(runDeepCleanProgramProcessing(), error => {
        assert.match(error.message, /direct apply failed/);
        assert.equal(error.deepCleanFailureCode, 'direct_apply_all_failed');
        const summary = error.deepCleanSummary;
        assert.equal(summary.appliedItemCount, 1);
        assert.equal(summary.failedItemCount, 1);
        assert.equal(summary.unconfirmedItemCount, 1);
        assert.equal(Object.hasOwn(summary, 'retainedOriginalItemCount'), false);
        assert.deepEqual(summary.failedUnits.map(unit => unit.resourceKey), ['fixture-book']);
        assert.doesNotMatch(JSON.stringify(summary), /old text|new text|xxxxx/);
        return true;
    });
    assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
    assert.equal(host.chatMetadata.integrity, 'saved');
    assert.deepEqual(fetch.calls.map(call => call.path), ['/api/chats/save', '/api/worldinfo/get']);
    assert.deepEqual(getDeepCleanDiagnosticSlots().latestFailure.summary.writeFailureCounts, { conflict: 1 });
    assert.doesNotMatch(readStored(), /fixture-book|fixture-chat|failedUnits/);
});

test('review receipts survive a frozen lookahead error without changing the underlying error', async t => {
    await setupDirectApply(t);
    const lifecycle = deepCleanRuntimeState.deepCleanSelection;
    prepareReview(lifecycle);
    const cause = Object.freeze(new Error('lookahead failed'));
    lifecycle.lookahead = { error: cause };
    captureDiagnostics(t);
    t.mock.method(globalThis, 'fetch', fakeFetch([{ ok: true, integrity: 'saved' }]));

    await assert.rejects(runDeepCleanApply(), error => {
        assert.equal(error.message, cause.message);
        assert.equal(error.cause, cause);
        assert.equal(error.deepCleanSummary.appliedItemCount, 1);
        assert.equal(error.deepCleanSummary.failedItemCount, 0);
        assert.equal(error.deepCleanSummary.unconfirmedItemCount, 0);
        return true;
    });
    assert.equal(getDeepCleanDiagnosticSlots().latestFailure.failureCode, 'lookahead_processing_failed');
});

test('direct apply reports a confirmed write with a live conflict even if every unit needs review', async (t) => {
    const host = await setupDirectApply(t);
    const readStored = captureDiagnostics(t);
    t.mock.method(globalThis, 'fetch', fakeFetch([() => {
        host.chat[0].mes = 'later edit';
        return { ok: true, integrity: 'saved' };
    }]));
    await assert.rejects(runDeepCleanProgramProcessing(), error => {
        assert.match(error.message, /已写入.*未同步/);
        assert.equal(error.deepCleanSummary.partialWriteUnitCount, 1);
        assert.equal(error.deepCleanSummary.failedItemCount, 1);
        assert.equal(error.deepCleanSummary.unconfirmedItemCount, 0);
        return true;
    });
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'error');
    assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
    assert.equal(host.chat[0].mes, 'later edit');
    const { latestFailure } = getDeepCleanDiagnosticSlots();
    assert.equal(latestFailure.failureCode, 'direct_apply_all_failed');
    assert.equal(latestFailure.summary.failedItemCount, 1);
    assert.equal(latestFailure.summary.partialWriteUnitCount, 1);
    assert.deepEqual(latestFailure.summary.writeFailureCounts, { verification_failed: 1 });
    assert.doesNotMatch(readStored(), /fixture-chat|later edit|未同步/);
});

test('safe diagnostics count one failure per chat unit and distinguish conflicts, missing targets and HTTP failures', async t => {
    const second = { ...chatChange, locator: { ...chatChange.locator, messageIndex: 2 } };
    const host = await setupDirectApply(t, [chatChange, second]);
    const readStored = captureDiagnostics(t);
    const fetch = t.mock.method(globalThis, 'fetch', fakeFetch([]));
    await assert.rejects(runDeepCleanProgramProcessing(), /direct apply failed/);
    const { summary } = getDeepCleanDiagnosticSlots().latestFailure;
    assert.equal(summary.failedItemCount, 2);
    assert.equal(summary.failedUnitCount, 1);
    assert.deepEqual(summary.writeFailureCounts, { target_missing: 1 });
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(host.chat[0].mes, 'old text');

    for (const [reason, setup] of [
        ['missing_integrity', live => { delete live.chatMetadata.integrity; }],
        ['conflict', live => { live.chat[0].mes = 'private edit'; }],
        ['http_409', () => fetch.mock.mockImplementationOnce(fakeFetch([new Response('private', { status: 409 })]))],
        ['write_error', () => fetch.mock.mockImplementationOnce(async () => { throw new Error('private'); })],
    ]) {
        await restartDirectApply(host);
        setup(host);
        await assert.rejects(runDeepCleanProgramProcessing(), /direct apply failed/);
        assert.deepEqual(getDeepCleanDiagnosticSlots().latestFailure.summary.writeFailureCounts, { [reason]: 1 });
        assert.doesNotMatch(readStored(), /fixture-chat|private|fixture.png|old text/);
    }
});

test('review and direct apply skip unchanged items and reject missing inputs before writes', async t => {
    installAppContext(t);
    const fetchImpl = t.mock.fn();
    const options = { context, fetchImpl };
    const processedRun = { contentItems: [bookItem], programProposedResults: [] };
    const review = {
        processedRun, reviewItemIndexes: [0],
        reviewItems: [{ itemIndex: 0, blocks: [{ type: 'equal', runs: [{ text: bookItem.originalText }] }] }],
    };
    assert.deepEqual((await persistDeepCleanProposedBatch(processedRun, [0], options)).unitResults, []);
    processedRun.programProposedResults.push({ itemIndex: 0, programCandidate: 'different proposal' });
    assert.deepEqual((await persistDeepCleanReview(review, options)).unitResults, []);
    await assert.rejects(persistDeepCleanProposedBatch(processedRun, [0, 1], options), /proposed Item cannot be resolved: 1/);
    await assert.rejects(persistDeepCleanReview({ ...review, reviewItems: [] }, options), /Review Item cannot be resolved: 0/);
    assert.equal(fetchImpl.mock.callCount(), 0);
});

test('a rejected Luker patch retains HTTP status in the failed unit', async t => {
    useLuker(t);
    installAppContext(t, { setWorldInfoCache() {} });
    const fetchImpl = fakeFetch([worldBook, worldBook, new Response('private', { status: 409 })]);
    const { unitResults: [unit] } = await persistDeepCleanProposedBatch({
        contentItems: [bookItem],
        programProposedResults: [{ itemIndex: 0, programCandidate: bookItem.reviewedText }],
    }, [0], { context, fetchImpl });
    assert.equal(unit.failureReason, 'http_409');
    assert.match(unit.error, /条件冲突/);
});
