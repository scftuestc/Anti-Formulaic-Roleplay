/** Owns Deep Clean AI batch progress, bounded recovery and final candidate selection. */
import { normalizeAiGenerationSettings } from '../settings/defaults.js';
import { indexDeepCleanCandidates } from './aiPlanning.js';
import { attemptDeepCleanRequest, buildProgramFallback } from './aiRequest.js';
import { summarizeDeepCleanAiBatch } from './summary.js';
export { getDeepCleanAiTransportIssue } from './aiRequest.js';

// Review and lookahead batches share one frozen input and one request state.
const requestStates = new WeakMap();
const recoverableFailures = new Set(['empty_response', 'whitespace_response', 'invalid_json', 'id_mismatch', 'invalid_value']);

function recoveryGroups({ reason, contentType, failedItems, invalidTargets }, remaining) {
    if (!remaining || !failedItems.length || ['refusal', 'reasoning_only', 'non_string'].includes(contentType)) return [];
    if (invalidTargets?.size) {
        // Other item-level failures are JSON value or ID errors. A local range error cannot be fixed by the model.
        const retryable = failedItems.filter(item => !invalidTargets.has(item));
        return retryable.length ? [retryable] : [];
    }
    if (reason === 'output_truncated') {
        if (remaining < 2 || failedItems.length < 2) return [];
        const middle = Math.ceil(failedItems.length / 2);
        return [failedItems.slice(0, middle), failedItems.slice(middle)];
    }
    return recoverableFailures.has(reason) ? [failedItems] : [];
}

function candidateAt(results, itemIndex) {
    if (!results?.length) return;
    return Object.isFrozen(results)
        ? indexDeepCleanCandidates(results).get(itemIndex)
        : results.find(entry => entry.itemIndex === itemIndex);
}

export function resolveDeepCleanFinalProposedText(run, itemIndex) {
    const aiResult = candidateAt(run.aiProposedResults, itemIndex);
    if (aiResult) return String(aiResult.aiCandidate || '');
    const programResult = candidateAt(run.programProposedResults, itemIndex);
    if (programResult) return String(programResult.programCandidate || '');
    return String(run.contentItems?.[itemIndex]?.originalText || '');
}

function createBatchSummary() {
    return {
        aiProposedResults: [],
        aiUnchangedItemCount: 0,
        aiFailureCounts: {},
        aiRequestSettings: undefined,
        aiAttemptCount: 0,
        aiCompletedRequestCount: 0,
        aiRecoveryCount: 0,
        aiRecoveredRequestCount: 0,
        recentAiFailures: [],
        aiRequestMax: { itemCount: 0, targetCount: 0, promptLength: 0, responseLength: 0 },
        aiFailedRequestIndexes: [],
        aiPartialRequestIndexes: [],
    };
}

export async function executeDeepCleanAiRequests(run, { onProgress, onAiSummary, shouldStop } = {}) {
    const requests = Array.isArray(run.aiRequestPlan?.requests) ? run.aiRequestPlan.requests : [];
    const aiSettings = { ...run.input.aiConnection, ...normalizeAiGenerationSettings(run.input.aiConnection) };
    if (!requestStates.has(run.input)) requestStates.set(run.input, { remainingRecoveries: aiSettings.maxRetries > 0 ? 2 : 0 });
    const state = requestStates.get(run.input);
    const summary = createBatchSummary();
    const programResults = run.programProposedResults ?? [];
    const candidates = indexDeepCleanCandidates(programResults);
    let fallbackResults;
    const programSource = index => String(candidates.get(index)?.programCandidate ?? run.contentItems[index].originalText);
    const failedItemIndexes = [];
    // Stop can finalize synchronously during a call, before the batch promise settles.
    // Project counts only, sharing the append-only indexes until this batch finishes.
    const reportSummary = () => onAiSummary?.(summarizeDeepCleanAiBatch({
        ...summary, aiRequestPlan: run.aiRequestPlan, aiFailedItemIndexes: failedItemIndexes,
    }));
    const batch = { run, aiSettings, state, summary, programSource, onProgress, reportSummary, shouldStop, planned: requests.length };
    const result = () => ({
        ...summary,
        programProposedResults: fallbackResults ? [...fallbackResults.values()] : programResults,
        aiFailedItemIndexes: [...new Set(failedItemIndexes)].sort((left, right) => left - right),
    });
    const applyFallback = (requestItem) => {
        const { itemIndex } = requestItem;
        const programCandidate = buildProgramFallback(programSource(itemIndex), requestItem);
        // Preserve the previous remove-then-append order without filtering the whole batch.
        fallbackResults ??= new Map(candidates);
        fallbackResults.delete(itemIndex);
        if (programCandidate !== run.contentItems[itemIndex].originalText) {
            fallbackResults.set(itemIndex, { itemIndex, programCandidate });
        }
    };
    const failItem = (requestItem) => {
        failedItemIndexes.push(requestItem.itemIndex);
        applyFallback(requestItem);
    };
    for (const requestItem of run.aiRequestPlan?.oversizedRequestItems || []) {
        applyFallback(requestItem);
    }
    reportSummary();
    onProgress?.({ completed: 0, planned: requests.length });

    // Only the final outcome of the original group can trigger fallback or advance progress.
    for (const [requestIndex, request] of requests.entries()) {
        const outcome = await attemptDeepCleanRequest(batch, request, requestIndex);
        if (!outcome) return { ...result(), stopped: true };
        if (outcome.reason) {
            const groups = recoveryGroups(outcome, state.remainingRecoveries);
            const failed = groups.length ? [...outcome.invalidTargets] : outcome.failedItems;
            for (const requestItems of groups) {
                const retry = await attemptDeepCleanRequest(batch, { requestItems }, requestIndex, true);
                if (!retry) return { ...result(), stopped: true };
                failed.push(...retry.failedItems);
            }
            failed.forEach(failItem);
            if (groups.length && !failed.length) summary.aiRecoveredRequestCount++;
            else if (failed.length === request.requestItems.length) summary.aiFailedRequestIndexes.push(requestIndex);
            else summary.aiPartialRequestIndexes.push(requestIndex);
        }
        summary.aiCompletedRequestCount++;
        reportSummary();
        onProgress?.({ completed: summary.aiCompletedRequestCount, planned: requests.length });
    }

    return result();
}
