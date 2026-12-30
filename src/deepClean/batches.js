// Owns the source budget shared by V1 preflight and apply batches, and prepares
// one frozen batch without advancing the lifecycle cursor or writing resources.
import { freezeDeepCleanValue } from './state.js';
import { processDeepCleanProgramCandidates } from './programProcessing.js';
import { planDeepCleanAiRequests } from './aiPlanning.js';
import { executeDeepCleanAiRequests } from './aiProcessing.js';
import { getDeepCleanReviewItemIndexes } from './review.js';

const reviewBatchCharacterLimit = 90_000;
const programDirectBatchCharacterLimit = 100_000;

export function isDeepCleanDirectApply(input) {
    return input.processingMode === 'program' && input.programApplyPolicy === 'direct';
}

function batchRange(run, start) {
    const indexes = run.scanResult.affectedItemIndexes;
    const limit = isDeepCleanDirectApply(run.input) ? programDirectBatchCharacterLimit : reviewBatchCharacterLimit;
    let end = start;
    let sourceCharacterCount = 0;
    while (end < indexes.length) {
        const length = run.contentItems[indexes[end]].originalText.length;
        if (end > start && sourceCharacterCount + length > limit) break;
        sourceCharacterCount += length;
        end++;
    }
    return { end, sourceCharacterCount };
}

export function planDeepCleanBatch(run, start) {
    const { end, sourceCharacterCount } = batchRange(run, start);
    if (end === start) return null;
    const itemIndexes = Object.freeze(run.scanResult.affectedItemIndexes.slice(start, end));
    return Object.freeze({ itemIndexes, sourceCharacterCount });
}

export function assertLateV1FitsOneApplyBatch(run) {
    const indexes = run.scanResult.affectedItemIndexes;
    const ownerBatch = new Map();
    let start = 0;
    while (start < indexes.length) {
        const { end } = batchRange(run, start);
        for (let i = start; i < end; i++) {
            const item = run.contentItems[indexes[i]];
            if (item.kind !== 'shujuku-cell' || item.storageProtocol !== 'v1') continue;
            const locator = item.locator || {};
            const owner = `${locator.characterKey}\u0000${locator.chatId}\u0000${locator.isolationKey}`;
            const existingBatch = ownerBatch.get(owner);
            if (existingBatch !== undefined && existingBatch !== start) {
                throw new Error(`Deep Clean Shujuku V1 Cells exceed one Apply batch: ${locator.characterKey}/${locator.chatId}/${locator.isolationKey}`);
            }
            ownerBatch.set(owner, start);
        }
        start = end;
    }
}

export function reportBatchProgress(onProgress, batch, stage, progress = {}) {
    onProgress?.({
        stage,
        itemIndexes: batch.itemIndexes,
        itemCount: batch.itemIndexes.length,
        sourceCharacterCount: batch.sourceCharacterCount,
        ...progress,
    });
}

export async function processDeepCleanBatch(run, batch, { onProgress, onAiSummary, shouldStop }) {
    if (shouldStop()) return null;
    reportBatchProgress(onProgress, batch, 'program-processing');
    const programProposedResults = processDeepCleanProgramCandidates(
        run.input,
        run.contentItems,
        run.scanResult,
        batch.itemIndexes,
    );
    if (shouldStop()) return null;

    let processedRun = {
        input: run.input,
        contentItems: run.contentItems,
        scanResult: run.scanResult,
        reviewBatch: batch,
        programProposedResults: freezeDeepCleanValue(programProposedResults),
    };
    if (run.input.processingMode === 'program-ai') {
        reportBatchProgress(onProgress, batch, 'ai-planning');
        const aiRequestPlan = planDeepCleanAiRequests(processedRun, batch.itemIndexes);
        if (shouldStop()) return null;
        processedRun = { ...processedRun, aiRequestPlan };
        const aiResult = await executeDeepCleanAiRequests(processedRun, {
            shouldStop,
            onAiSummary,
            onProgress: (progress) => reportBatchProgress(onProgress, batch, 'ai-processing', progress),
        });
        if (aiResult.stopped || shouldStop()) return null;
        processedRun = { ...processedRun, ...aiResult };
    }
    if (shouldStop()) return null;
    processedRun = freezeDeepCleanValue(processedRun);
    const reviewItemIndexes = getDeepCleanReviewItemIndexes(processedRun, batch.itemIndexes);
    return {
        batch,
        processedRun,
        reviewItemIndexes,
    };
}
