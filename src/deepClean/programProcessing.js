import {
    applyAiProgramFallbackMatches,
    buildRewriteItems,
    materializeProjectedRewriteItems,
    resolveRewriteTrackedRanges,
} from '../aiRewrite/matching.js';
import { applyScopedCompiledReplacements, applyScopedCompiledReplacementsWithTrackedRanges } from '../rules/engine.js';
import {
    collectDeepCleanAiMatches,
    createDeepCleanMatcherSettings,
    getDeepCleanItemAiScopeSettings,
} from './scan.js';

export function processDeepCleanProgramCandidates(input, contentItems, scanResult, itemIndexes = null) {
    const items = Array.isArray(contentItems) ? contentItems : [];
    const compiled = scanResult.compiledSemantics;
    const settings = createDeepCleanMatcherSettings(input);
    const programOnly = input.processingMode === 'program';
    const proposedResults = [];

    const processingItemIndexes = Array.isArray(itemIndexes) ? itemIndexes : scanResult.affectedItemIndexes;
    for (const itemIndex of processingItemIndexes) {
        const item = items[itemIndex];
        if (!item || item.protectionReason) continue;
        if (item.programEligible !== true && (programOnly || item.aiEligible !== true)) continue;

        const originalText = String(item.originalText || '');
        const aiSettings = getDeepCleanItemAiScopeSettings(input, item);
        const matches = programOnly || item.aiEligible === true
            ? collectDeepCleanAiMatches(item, compiled.aiMatchers, settings, aiSettings)
            : [];
        if (programOnly) {
            const programSource = applyAiProgramFallbackMatches(originalText, matches);
            const programCandidate = applyScopedCompiledReplacements(programSource, compiled.programProcessors, settings);
            if (programCandidate !== originalText) proposedResults.push({ itemIndex, programCandidate });
            continue;
        }

        const originalRewriteItems = buildRewriteItems(
            originalText,
            matches,
            settings,
            aiSettings,
            { createId: (targetIndex) => `item-${itemIndex}-hit-${targetIndex + 1}` },
        );
        const resolved = resolveRewriteTrackedRanges(originalText, originalRewriteItems, aiSettings);
        if (!resolved.valid) {
            throw new Error(`Deep Clean Original AI target identity is invalid: ${resolved.failedItemId}`);
        }
        const execution = item.programEligible === true
            ? applyScopedCompiledReplacementsWithTrackedRanges(originalText, compiled.programProcessors, settings, resolved.ranges)
            : { text: originalText, ranges: resolved.ranges, valid: true };
        if (!execution.valid) {
            throw new Error(`Deep Clean Program projection failed for item ${itemIndex}`);
        }
        const projected = materializeProjectedRewriteItems(
            execution.text,
            originalRewriteItems,
            execution.ranges,
        );
        if (!projected.valid) {
            throw new Error(`Deep Clean Program AI target projection is invalid: ${projected.failedItemId}`);
        }

        if (execution.text !== originalText || projected.items.length > 0) {
            const proposedResult = {
                itemIndex,
                programCandidate: execution.text,
            };
            if (projected.items.length > 0) {
                proposedResult.rewriteItems = projected.items;
            }
            proposedResults.push(proposedResult);
        }
    }

    return proposedResults;
}
