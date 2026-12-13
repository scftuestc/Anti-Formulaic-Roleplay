import { buildAiRewriteGenerateRawConfig, callAiRewriteGenerateRaw, getAiRewriteTransport } from '../aiRewrite/generation.js';
import { waitForTavernHelperGenerationApi } from '../integrations/tavernHelper.js';
import { parseAiRewriteResponseObject, validateAiRewriteEntries } from '../aiRewrite/response.js';
import { getPresetAiRewriteSettings } from '../presets/model.js';
import { deepCleanRuntimeState } from './state.js';
import { renderDeepCleanAiRequest } from './aiPlanning.js';

let deepCleanGenerationSequence = 0;

function getFrozenAiSettings(run) {
    const presetSettings = getPresetAiRewriteSettings(run.input.preset);
    if (!presetSettings) throw new Error('Deep Clean frozen preset has no AI Prompt settings');
    // frozenRunInput owns connection fields, the preset owns sampling and timeout.
    return { ...run.input.aiConnection, ...presetSettings };
}

export async function getDeepCleanAiTransportIssue(signal) {
    if (getAiRewriteTransport() !== 'tavern-helper-custom-api' || await waitForTavernHelperGenerationApi({ signal })) return null;
    return '普通 SillyTavern 的程序 + AI 深度净化需要酒馆助手提供 generateRaw 和 stopGenerationById。请启用或更新酒馆助手，或改用“仅程序”模式。';
}

function hasCompleteConnection(aiSettings) {
    return Boolean(aiSettings.baseUrl && aiSettings.apiKey && aiSettings.model);
}

function partitionResponseEntries(parsed, requestItems) {
    const entriesByItemIndex = new Map(requestItems.map((item) => [item.itemIndex, []]));
    for (const entry of Object.entries(parsed)) {
        const id = String(entry[0] || '');
        const ownerMatch = id.match(/^item-(\d+)(?:-|$)/);
        const itemIndex = ownerMatch ? Number(ownerMatch[1]) : -1;
        const ownedEntries = entriesByItemIndex.get(itemIndex);
        if (!ownedEntries) throw new Error(`Deep Clean AI returned unowned id: ${id || '(empty)'}`);
        ownedEntries.push(entry);
    }
    return entriesByItemIndex;
}

function getRewriteRange(requestItem, rewriteItem) {
    const sourceSegment = requestItem.sourceSegments?.[rewriteItem.segmentIndex];
    if (!sourceSegment) throw new Error(`Deep Clean AI target has no source segment: ${rewriteItem.id}`);
    const start = sourceSegment.start + rewriteItem.relativeStart;
    return { start, end: start + String(rewriteItem.text || '').length };
}

function applyAcceptedItemRewrites(effectiveSource, requestItem, accepted) {
    const replacements = requestItem.rewriteItems.map((rewriteItem) => {
        const range = getRewriteRange(requestItem, rewriteItem);
        if (effectiveSource.slice(range.start, range.end) !== String(rewriteItem.text || '')) {
            throw new Error(`Deep Clean AI target no longer matches source: ${rewriteItem.id}`);
        }
        return { ...range, rewritten: accepted.get(rewriteItem.id) };
    }).sort((left, right) => right.start - left.start);

    let candidate = effectiveSource;
    for (const replacement of replacements) {
        candidate = candidate.slice(0, replacement.start)
            + replacement.rewritten
            + candidate.slice(replacement.end);
    }
    return candidate;
}

export function resolveDeepCleanFinalProposedText(run, itemIndex) {
    const aiResult = run.aiProposedResults?.find((entry) => entry?.itemIndex === itemIndex);
    if (aiResult) return String(aiResult.aiCandidate || '');
    const programResult = run.programProposedResults?.find((entry) => entry?.itemIndex === itemIndex);
    if (programResult) return String(programResult.programCandidate || '');
    return String(run.contentItems?.[itemIndex]?.originalText || '');
}

function replaceProgramCandidate(programProposedResults, itemIndex, programCandidate, originalText) {
    const nextResults = programProposedResults.filter((entry) => entry?.itemIndex !== itemIndex);
    if (programCandidate !== originalText) nextResults.push({ itemIndex, programCandidate });
    return nextResults;
}

function applyPlannedProgramFallback(run, programProposedResults, requestItem) {
    const itemIndex = requestItem.itemIndex;
    const originalText = String(run.contentItems?.[itemIndex]?.originalText || '');
    const programCandidate = String(run.programProposedResults
        ?.find((entry) => entry?.itemIndex === itemIndex)
        ?.programCandidate ?? originalText);
    const projectedMatches = requestItem.rewriteItems
        .flatMap((rewriteItem) => Array.isArray(rewriteItem.matches) ? rewriteItem.matches : [])
        .filter((match) => Number.isInteger(match?.projectedStart)
            && Number.isInteger(match?.projectedEnd))
        .sort((left, right) => right.projectedStart - left.projectedStart
            || right.projectedEnd - left.projectedEnd);
    const appliedRanges = [];
    let fallbackCandidate = programCandidate;
    for (const match of projectedMatches) {
        const start = match.projectedStart;
        const end = match.projectedEnd;
        if (start < 0 || end < start || end > fallbackCandidate.length
            || appliedRanges.some((range) => start < range.end && range.start < end)) continue;
        fallbackCandidate = fallbackCandidate.slice(0, start)
            + String(match.programFallbackText ?? '')
            + fallbackCandidate.slice(end);
        appliedRanges.push({ start, end });
    }
    return replaceProgramCandidate(programProposedResults, itemIndex, fallbackCandidate, originalText);
}

export async function executeDeepCleanAiRequests(run, { onProgress, shouldStop } = {}) {
    const requests = Array.isArray(run.aiRequestPlan?.requests) ? run.aiRequestPlan.requests : [];
    const aiSettings = getFrozenAiSettings(run);
    const connected = hasCompleteConnection(aiSettings);
    const aiProposedResults = [];
    let programProposedResults = Array.isArray(run.programProposedResults) ? [...run.programProposedResults] : [];
    const failedItemIndexes = new Set();
    const failedRequestIndexes = [];
    const partialRequestIndexes = [];
    const result = () => ({
        aiProposedResults,
        programProposedResults,
        aiFailedItemIndexes: [...failedItemIndexes].sort((left, right) => left - right),
        aiFailedRequestIndexes: failedRequestIndexes,
        aiPartialRequestIndexes: partialRequestIndexes,
    });
    const failItem = (requestItem) => {
        failedItemIndexes.add(requestItem.itemIndex);
        programProposedResults = applyPlannedProgramFallback(run, programProposedResults, requestItem);
    };
    for (const requestItem of run.aiRequestPlan?.oversizedRequestItems || []) {
        programProposedResults = applyPlannedProgramFallback(run, programProposedResults, requestItem);
    }
    onProgress?.({ completed: 0, planned: requests.length });

    for (const [requestIndex, request] of requests.entries()) {
        if (shouldStop?.()) return { ...result(), stopped: true };
        const { prompt, requestItems } = renderDeepCleanAiRequest(run, request);
        let entriesByItemIndex = null;
        if (connected) {
            const controller = new AbortController();
            const { signal } = controller;
            const timeoutId = setTimeout(() => controller.abort('timeout'), aiSettings.timeoutMs);
            deepCleanRuntimeState.deepCleanAiController = controller;
            try {
                const generationId = `veridis-deep-clean-${Date.now()}-${++deepCleanGenerationSequence}`;
                const requestConfig = buildAiRewriteGenerateRawConfig(prompt, aiSettings, generationId);
                const response = await callAiRewriteGenerateRaw(requestConfig, signal);
                signal.throwIfAborted();
                entriesByItemIndex = partitionResponseEntries(parseAiRewriteResponseObject(response), requestItems);
            } catch {
                // Timeouts and invalid responses use the same fallback as a missing connection.
                if (signal.aborted && signal.reason !== 'timeout') return { ...result(), stopped: true };
            } finally {
                clearTimeout(timeoutId);
                if (deepCleanRuntimeState.deepCleanAiController === controller) deepCleanRuntimeState.deepCleanAiController = null;
            }
        }
        if (shouldStop?.()) return { ...result(), stopped: true };
        if (!entriesByItemIndex) {
            failedRequestIndexes.push(requestIndex);
            requestItems.forEach(failItem);
        } else {
            let invalidItems = 0;
            for (const requestItem of requestItems) {
                try {
                    const itemById = new Map(requestItem.rewriteItems.map((item) => [item.id, item]));
                    const accepted = validateAiRewriteEntries(entriesByItemIndex.get(requestItem.itemIndex) || [], itemById);
                    const originalSource = String(run.contentItems?.[requestItem.itemIndex]?.originalText || '');
                    const programSource = String(run.programProposedResults
                        ?.find((entry) => entry?.itemIndex === requestItem.itemIndex)
                        ?.programCandidate ?? originalSource);
                    const aiCandidate = applyAcceptedItemRewrites(programSource, requestItem, accepted);
                    if (aiCandidate !== programSource) aiProposedResults.push({ itemIndex: requestItem.itemIndex, aiCandidate });
                } catch {
                    invalidItems++;
                    failItem(requestItem);
                }
            }
            if (invalidItems > 0) {
                if (invalidItems === requestItems.length) failedRequestIndexes.push(requestIndex);
                else partialRequestIndexes.push(requestIndex);
            }
        }
        onProgress?.({ completed: requestIndex + 1, planned: requests.length });
    }

    return result();
}
