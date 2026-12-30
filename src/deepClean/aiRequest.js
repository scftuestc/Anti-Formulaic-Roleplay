/** Owns one Deep Clean AI attempt, including throttling, per-item validation and diagnostics. */
import { buildAiRewriteGenerateRawConfig, callAiRewriteGenerateRaw, getAiRewriteTransport } from '../aiRewrite/generation.js';
import { AiProxyResponseError } from '../aiRewrite/isolatedRequest.js';
import { getAiConnectionIssue } from '../aiRewrite/providers.js';
import { getAiSettings } from '../aiRewrite/task.js';
import { safeAiRequestError } from '../aiRewrite/debug.js';
import { beginAiCommunication, snapshotAiCommunicationRequest } from '../aiRewrite/communicationMonitor.js';
import { waitForTavernHelperGenerationApi } from '../integrations/tavernHelper.js';
import { AiRewriteResponseFormatError, parseAiRewriteResponseObject, validateAiRewriteEntries } from '../aiRewrite/response.js';
import { applyTextReplacements, isValidTextRange } from '../text/replacements.js';
import { deepCleanRuntimeState } from './state.js';
import { renderDeepCleanAiRequest } from './aiPlanning.js';
import { recentAiFailureLimit } from './diagnostics.js';
import { snapshotAiRequestSettings } from '../diagnostics/fields.js';

let deepCleanGenerationSequence = 0;

function waitForRateLimit(ms, signal) {
    return new Promise(resolve => {
        const timer = setTimeout(finish, ms);
        function finish() {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
        }
        signal.addEventListener('abort', finish, { once: true });
        if (signal.aborted) finish();
    });
}

export async function getDeepCleanAiTransportIssue(signal) {
    const hasTransport = getAiRewriteTransport() !== 'tavern-helper-custom-api' || await waitForTavernHelperGenerationApi({ signal });
    const providerIssue = getAiConnectionIssue(getAiSettings());
    if (providerIssue) return providerIssue;
    if (hasTransport) return null;
    return '普通 SillyTavern 的程序 + AI 深度清理需要酒馆助手提供 generateRaw 和 stopGenerationById。请启用或更新酒馆助手，或改用“仅程序”模式。';
}

function hasCompleteConnection(aiSettings) {
    return Boolean(aiSettings.baseUrl && aiSettings.apiKey?.trim() && aiSettings.model);
}

function classifyRequestFailure(error, fallback) {
    if (error instanceof AiProxyResponseError) return error.reason;
    if (error instanceof AiRewriteResponseFormatError && error.diagnostic?.reason === 'host-api-error') return 'provider_error';
    if (fallback !== 'request_error') return fallback;
    const { status } = safeAiRequestError(error);
    return status ? `http_${status}` : fallback;
}

function partitionResponseEntries(parsed, requestItems) {
    const entriesByItemIndex = new Map(requestItems.map((item) => [item.itemIndex, []]));
    for (const entry of Object.entries(parsed)) {
        const id = String(entry[0] || '');
        const ownerMatch = id.match(/^item-(\d+)(?:-|$)/);
        const itemIndex = ownerMatch ? Number(ownerMatch[1]) : -1;
        const ownedEntries = entriesByItemIndex.get(itemIndex);
        if (!ownedEntries) return null;
        ownedEntries.push(entry);
    }
    return entriesByItemIndex;
}

// The planner emits disjoint targets in source order. Validate the entire
// projection against the unchanged Program candidate before AI or fallback.
function resolveItemTargets(source, requestItem) {
    const ranges = [];
    let previousEnd = 0;
    for (const item of requestItem.rewriteItems) {
        const segment = requestItem.sourceSegments?.[item.segmentIndex];
        if (!segment || !item.text) return null;
        const start = segment.start + item.relativeStart;
        const end = start + item.text.length;
        const range = { start, end, id: item.id };
        if (!isValidTextRange(range, source.length) || start < previousEnd || start < segment.start
            || end > segment.end || source.slice(start, end) !== item.text) return null;
        ranges.push(range);
        previousEnd = end;
    }
    return ranges;
}

function applyAcceptedItemRewrites(effectiveSource, requestItem, accepted) {
    const ranges = resolveItemTargets(effectiveSource, requestItem);
    if (!ranges) throw new Error('Deep Clean AI target projection is invalid');
    return applyTextReplacements(effectiveSource, ranges, range => accepted.get(range.id));
}

export function buildProgramFallback(programCandidate, requestItem) {
    if (!resolveItemTargets(programCandidate, requestItem)) return programCandidate;
    const ranges = requestItem.rewriteItems
        .flatMap(item => Array.isArray(item.matches) ? item.matches : [])
        .map(match => ({
            start: match?.projectedStart,
            end: match?.projectedEnd,
            rewritten: match?.programFallbackText ?? '',
        }));
    return applyTextReplacements(programCandidate, ranges);
}

function countFailure(summary, reason) {
    const counts = summary.aiFailureCounts;
    counts[reason] = (counts[reason] || 0) + 1;
}

function applyResponseEntries({ programSource, summary }, requestItems, entriesByItemIndex, diagnostics) {
    const failedItems = [];
    const invalidTargets = new Set();
    const reasons = new Set();
    for (const requestItem of requestItems) {
        try {
            const itemById = new Map(requestItem.rewriteItems.map((item) => [item.id, item]));
            const accepted = validateAiRewriteEntries(entriesByItemIndex.get(requestItem.itemIndex) || [], itemById);
            const source = programSource(requestItem.itemIndex);
            const aiCandidate = applyAcceptedItemRewrites(source, requestItem, accepted);
            if (aiCandidate !== source) summary.aiProposedResults.push({ itemIndex: requestItem.itemIndex, aiCandidate });
            else summary.aiUnchangedItemCount++;
        } catch (error) {
            if (!(error instanceof AiRewriteResponseFormatError)) {
                reasons.add('target_mismatch');
                invalidTargets.add(requestItem);
            } else reasons.add(error.diagnostic?.reason === 'invalid-rewrite-value' ? 'invalid_value' : 'id_mismatch');
            failedItems.push(requestItem);
        }
    }
    if (failedItems.length > 0) {
        // One request may fail for several reasons. Count each reason only once.
        diagnostics.reason = reasons.values().next().value;
        diagnostics.partial = failedItems.length < requestItems.length;
        for (const reason of reasons) countFailure(summary, reason);
    }
    return { failedItems, invalidTargets };
}

function updateRequestLimits(state, limit, failure, error) {
    if (failure === 'http_401' || failure === 'http_403') state.authBlocked = true;
    if (failure === 'http_429') {
        const backoff = limit ? Math.min(limit.backoff * 2, 8000) : 1000;
        const delay = Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0
            ? Math.min(error.retryAfterMs, 60_000) : backoff;
        state.limit = { until: Date.now() + delay, backoff };
    }
}

function finishAttempt(summary, finishCommunication, diagnostics, response, requestError) {
    if (!finishCommunication) return;
    if (!diagnostics.reason) {
        finishCommunication({ response, diagnostics });
        return;
    }
    const { recentAiFailures } = summary;
    recentAiFailures.unshift(diagnostics);
    if (recentAiFailures.length > recentAiFailureLimit) recentAiFailures.pop();
    finishCommunication({ error: requestError ?? safeAiRequestError(), diagnostics });
}

export async function attemptDeepCleanRequest(batch, request, requestIndex, recovery = false) {
    const { run, aiSettings, state, summary, onProgress, shouldStop, planned } = batch;
    const { aiRequestMax } = summary;
    if (shouldStop?.()) return null;
    if (state.authBlocked) {
        countFailure(summary, 'auth_blocked');
        return { reason: 'auth_blocked', failedItems: request.requestItems };
    }
    const { prompt, requestItems } = renderDeepCleanAiRequest(run, request);
    aiRequestMax.itemCount = Math.max(aiRequestMax.itemCount, requestItems.length);
    const targetCount = requestItems.reduce((sum, item) => sum + item.rewriteItems.length, 0);
    aiRequestMax.targetCount = Math.max(aiRequestMax.targetCount, targetCount);
    aiRequestMax.promptLength = Math.max(aiRequestMax.promptLength, prompt.length);
    const diagnostics = { itemCount: requestItems.length, targetCount, promptLength: prompt.length };
    let finishCommunication, response, requestError;
    let entriesByItemIndex = null;
    let failure = 'missing_connection';
    if (hasCompleteConnection(aiSettings)) {
        const controller = new AbortController();
        const { signal } = controller;
        const limit = state.limit;
        let timeoutId;
        deepCleanRuntimeState.deepCleanAiController = controller;
        try {
            const waitMs = limit ? limit.until - Date.now() : 0;
            if (waitMs > 0) {
                onProgress?.({ completed: requestIndex, planned, rateLimitWaitMs: waitMs });
                await waitForRateLimit(waitMs, signal);
                if (signal.aborted || shouldStop?.()) return null;
                onProgress?.({ completed: requestIndex, planned });
            }
            state.limit = null;
            timeoutId = setTimeout(() => controller.abort('timeout'), aiSettings.timeoutMs);
            const generationId = `veridis-deep-clean-${Date.now()}-${++deepCleanGenerationSequence}`;
            failure = 'configuration';
            const targetIds = requestItems.flatMap(item => item.rewriteItems.map(target => target.id));
            const requestConfig = buildAiRewriteGenerateRawConfig(prompt, aiSettings, generationId, targetIds);
            summary.aiRequestSettings = snapshotAiRequestSettings(requestConfig.custom_api, aiSettings);
            Object.assign(diagnostics, summary.aiRequestSettings);
            failure = 'request_error';
            // Keep the prompt in the private monitor only. Never attach the connection to the run summary.
            const snapshot = snapshotAiCommunicationRequest({ ordered_prompts: requestConfig.ordered_prompts });
            finishCommunication = beginAiCommunication(snapshot, '深度清理', 'deep-clean', signal);
            summary.aiAttemptCount++;
            if (recovery) {
                state.remainingRecoveries--;
                summary.aiRecoveryCount++;
                diagnostics.recovery = true;
            }
            batch.reportSummary();
            response = await callAiRewriteGenerateRaw(requestConfig, signal, getAiRewriteTransport(), null, diagnostics);
            signal.throwIfAborted();
            const text = typeof response === 'string' ? response : '';
            aiRequestMax.responseLength = Math.max(aiRequestMax.responseLength, text.length);
            failure = text ? 'invalid_json' : 'empty_response';
            if (diagnostics.contentType === 'non_string') failure = 'unsupported_response';
            if (diagnostics.contentType === 'whitespace') failure = 'whitespace_response';
            const parsed = parseAiRewriteResponseObject(text);
            failure = 'id_mismatch';
            entriesByItemIndex = partitionResponseEntries(parsed, requestItems);
        } catch (error) {
            if (signal.aborted && signal.reason !== 'timeout') return null;
            // Progress and stop callbacks during a wait are outside the AI request.
            if (timeoutId === undefined) throw error;
            // The proxy may already have received a 400 before its optional error details timed out.
            failure = signal.aborted && error?.status !== 400 ? 'timeout' : classifyRequestFailure(error, failure);
            requestError = safeAiRequestError(error);
            updateRequestLimits(state, limit, failure, error);
        } finally {
            clearTimeout(timeoutId);
            if (deepCleanRuntimeState.deepCleanAiController === controller) deepCleanRuntimeState.deepCleanAiController = null;
        }
    }
    if (shouldStop?.()) {
        finishCommunication?.();
        return null;
    }

    let outcome;
    if (entriesByItemIndex) {
        outcome = applyResponseEntries(batch, requestItems, entriesByItemIndex, diagnostics);
    } else {
        diagnostics.reason = failure;
        countFailure(summary, failure);
        outcome = { failedItems: requestItems, invalidTargets: new Set() };
    }
    finishAttempt(summary, finishCommunication, diagnostics, response, requestError);
    return { ...outcome, reason: diagnostics.reason, contentType: diagnostics.contentType };
}
