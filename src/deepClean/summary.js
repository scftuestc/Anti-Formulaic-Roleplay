// Owns batch outcomes and completion counts. Does not change run state or write diagnostics.
import { recentAiFailureLimit } from './diagnostics.js';

export function getDeepCleanUnitBatchStage(unitResults) {
    const results = Array.isArray(unitResults) ? unitResults : [];
    if (results.length === 0) return 'batch-applied';
    const failedCount = results.filter((unit) => unit?.status === 'failed').length;
    if (failedCount === 0) return 'batch-applied';
    return failedCount === results.length ? 'batch-failed' : 'batch-partial';
}

export function shouldAbortDeepCleanDirectApply(unitResults) {
    return getDeepCleanUnitBatchStage(unitResults) === 'batch-failed';
}

export function summarizeDeepCleanAiBatch(processedRun) {
    return {
        requestCount: processedRun.aiRequestPlan.requests.length,
        partialRequestCount: processedRun.aiPartialRequestIndexes?.length ?? 0,
        failedRequestCount: processedRun.aiFailedRequestIndexes.length,
        failedItemIndexes: processedRun.aiFailedItemIndexes,
        oversizedItemIndexes: processedRun.aiRequestPlan.oversizedItemIndexes,
        ...(processedRun.aiRequestPlan.requests.length && {
            aiAttemptCount: processedRun.aiAttemptCount,
            aiRecoveryCount: processedRun.aiRecoveryCount,
            aiRecoveredRequestCount: processedRun.aiRecoveredRequestCount,
            aiChangedItemCount: processedRun.aiProposedResults?.length,
            aiUnchangedItemCount: processedRun.aiUnchangedItemCount,
            recentAiFailures: processedRun.recentAiFailures,
            aiRequestSettings: processedRun.aiRequestSettings,
            aiFailureCounts: processedRun.aiFailureCounts,
            aiRequestMax: processedRun.aiRequestMax,
        }),
    };
}

export function deriveDeepCleanCompletionSummary(lifecycle, { stopped = false } = {}) {
    const run = lifecycle?.run;
    if (!run?.input || !run.scanResult || !Array.isArray(lifecycle.aiBatchSummaries)) {
        throw new Error('Deep Clean completion summary state is unavailable');
    }

    const appliedItemIndexes = new Set();
    const failedItemIndexes = new Set();
    const failedUnits = [];
    const writeFailureCounts = {};
    let partialWriteUnitCount = 0;
    for (const applyResult of lifecycle.applyResults) {
        for (const unitResult of applyResult.unitResults) {
            if (unitResult.status === 'applied') {
                unitResult.itemIndexes.forEach((itemIndex) => appliedItemIndexes.add(itemIndex));
            }
            if (unitResult.status === 'failed') {
                const reason = unitResult.failureReason || 'write_error';
                writeFailureCounts[reason] = (writeFailureCounts[reason] || 0) + 1;
                if (unitResult.partialWrite) partialWriteUnitCount++;
                unitResult.itemIndexes.forEach((itemIndex) => failedItemIndexes.add(itemIndex));
                failedUnits.push({
                    resourceType: String(unitResult.resourceType || ''),
                    resourceKey: String(unitResult.resourceKey || ''),
                    itemIndexes: Array.isArray(unitResult.itemIndexes) ? [...unitResult.itemIndexes] : [],
                    error: String(unitResult.error || ''),
                });
            }
        }
    }

    // An AI failure can still lead to a reviewed program edit or no write at all.
    const exclusiveFailedItemIndexes = new Set(
        [...failedItemIndexes].filter((itemIndex) => !appliedItemIndexes.has(itemIndex)),
    );
    // Unvisited items have no write outcome when a run stops.
    const retainedItemIndexes = stopped ? null : [...new Set(run.scanResult.affectedItemIndexes)].filter((itemIndex) => (
        !appliedItemIndexes.has(itemIndex) && !exclusiveFailedItemIndexes.has(itemIndex)
    ));
    const summary = {
        characterResourceCount: run.input.characterKeys.length,
        chatBranchResourceCount: run.input.chats.length,
        scannedItemCount: run.scanResult.scannedItemCount,
        affectedItemCount: run.scanResult.affectedItemCount,
        appliedItemCount: appliedItemIndexes.size,
        failedItemCount: exclusiveFailedItemIndexes.size,
        failedUnitCount: failedUnits.length,
        partialWriteUnitCount,
        writeFailureCounts,
        failedUnits,
    };
    if (retainedItemIndexes) summary.retainedOriginalItemCount = retainedItemIndexes.length;
    else summary.unconfirmedItemCount = summary.affectedItemCount - summary.appliedItemCount - summary.failedItemCount;

    if (run.input.processingMode === 'program-ai') {
        const aiFailedItemIndexes = new Set();
        const oversizedItemIndexes = new Set();
        const aiFailureCounts = {};
        const recentAiFailures = [];
        const counts = {
            aiAttemptCount: 0, aiRecoveryCount: 0, aiRecoveredRequestCount: 0,
            aiChangedItemCount: 0, aiUnchangedItemCount: 0,
        };
        const aiRequestMax = {};
        let totalAiRequestCount = 0;
        let partialAiRequestCount = 0;
        let failedAiRequestCount = 0;
        for (const batch of lifecycle.aiBatchSummaries) {
            if (batch.aiRequestSettings) summary.aiRequestSettings = batch.aiRequestSettings;
            totalAiRequestCount += batch.requestCount;
            for (const key of Object.keys(counts)) counts[key] += batch[key] ?? 0;
            if (batch.recentAiFailures?.length) {
                recentAiFailures.unshift(...batch.recentAiFailures);
                if (recentAiFailures.length > recentAiFailureLimit) recentAiFailures.length = recentAiFailureLimit;
            }
            partialAiRequestCount += batch.partialRequestCount;
            failedAiRequestCount += batch.failedRequestCount;
            for (const [reason, count] of Object.entries(batch.aiFailureCounts || {})) {
                aiFailureCounts[reason] = (aiFailureCounts[reason] || 0) + count;
            }
            for (const [key, value] of Object.entries(batch.aiRequestMax || {})) {
                aiRequestMax[key] = Math.max(aiRequestMax[key] || 0, value);
            }
            batch.failedItemIndexes.forEach(index => aiFailedItemIndexes.add(index));
            batch.oversizedItemIndexes.forEach(index => oversizedItemIndexes.add(index));
        }
        Object.assign(summary, {
            aiFailureCounts,
            ...counts,
            recentAiFailures,
            aiRequestMax,
            totalAiRequestCount,
            successfulAiRequestCount: totalAiRequestCount - partialAiRequestCount - failedAiRequestCount,
            partialAiRequestCount,
            failedAiRequestCount,
            aiFailedItemCount: aiFailedItemIndexes.size,
            aiFailedAppliedItemCount: [...aiFailedItemIndexes].filter(index => appliedItemIndexes.has(index)).length,
            oversizedAiItemCount: oversizedItemIndexes.size,
        });
        if (retainedItemIndexes) summary.aiFailedOriginalItemCount = retainedItemIndexes.filter(index => aiFailedItemIndexes.has(index)).length;
    }

    summary.hasFailures = failedUnits.length > 0 || summary.failedAiRequestCount > 0 || summary.partialAiRequestCount > 0;
    return summary;
}
