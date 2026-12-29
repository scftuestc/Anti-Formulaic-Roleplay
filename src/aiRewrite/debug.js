/**
 * Owns AI rewrite diagnostic storage, export, and logging.
 */
import { extensionName } from '../settings/defaults.js';
import { logger } from '../log.js';
import { formatAiFailureReason, safeDiagnosticModel, safeDiagnosticTime } from '../diagnostics/fields.js';
import { formatDebugDisplayEvents, refreshMountedDebugDisplay, renderRuntimeEvents } from '../diagnostics/runtimeLogView.js';
export { groupDebugDisplayEvents } from '../diagnostics/runtimeLogView.js';

const debugLogStorageKey = `${extensionName}_ai_rewrite_debug_events`;
const criticalDebugLogStorageKey = `${extensionName}_ai_rewrite_critical_debug_events`;
const debugLogDomAttribute = 'data-veridis-ai-rewrite-debug-events';
const debugLogLimit = 60;
const criticalDebugLogLimit = 160;
const criticalDebugStages = new Set([
    'streaming-xml-end-detected',
    'content-snapshot-frozen',
    'task-built',
    'popup-preparing',
    'request-claimed',
    'pre-run-validation',
    'run-start',
    'fetch-start',
    'fetch-response',
    'parse-failed',
    'request-error',
    'retry',
    'run-error',
    'fallback-applied',
    'generation-created',
    'apply-deferred',
    'response-deferred',
    'final-cleanse-ready',
    'apply-start',
    'apply-success',
    'atomic-commit',
    'apply-skip',
    'task-cancelled',
    'popup-cleared',
]);

// Transport errors can echo the full URL, headers or provider body.
export function safeAiRequestError(error) {
    if (error?.name === 'AbortError') return new DOMException('请求已取消', 'AbortError');
    const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
    if (Number.isInteger(status) && status >= 100 && status <= 599) {
        return Object.assign(new Error(`请求失败 (HTTP ${status})`), { status });
    }
    return new Error('请求失败，请检查连接和接口配置');
}

function sanitizeDebugValue(value, depth = 0) {
    if (depth > 3) return '[depth-limit]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return value.length > 600 ? `${value.slice(0, 600)}...` : value;
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.slice(0, 20).map(item => sanitizeDebugValue(item, depth + 1));
    if (typeof value === 'object') {
        const output = {};
        Object.entries(value).forEach(([key, item]) => {
            if (key === 'model') {
                output.model = safeDiagnosticModel(item);
                return;
            }
            if (/^(prompt|promptTemplate|aiPromptTemplate|rewritten|originalMessage|messageText|text|preview|rawResponse)$/i.test(key)
                || /^(base_?url|apiurl|headers|customHeaders|custom_headers|custom_include_headers|custom_include_body|custom_url|custom_api)$/i.test(key)
                || /^(key|proxy_password|reverse_proxy|responses_url|reasoning_content|messages|ordered_prompts)$/i.test(key)
                || /api.?key|authorization/i.test(key)) {
                output[key] = '[redacted]';
                return;
            }
            output[key] = sanitizeDebugValue(item, depth + 1);
        });
        return output;
    }
    return String(value);
}

// Older versions copied provider exceptions into request errors and lifecycle receipts.
const failureStages = new Set([
    'parse-failed', 'request-error', 'retry', 'run-error', 'boundary-repair-failed',
    'fetch-failure', 'fetch-failure-ignored', 'manual-run-failed', 'schedule-callback-failed',
    'streaming-processor-install-failed', 'task-ended', 'task-cancelled', 'popup-cleared', 'request-aborted', 'run-cancelled',
]);
const safeFailureReasons = new Set([
    'host-api-error', 'not-json-object', 'json-parse-error', 'invalid-rewrite-map', 'invalid-rewrite-value', 'rewrite-count-mismatch',
    '请求已取消', '请求超时', '请求未完成', '请求失败，请检查连接和接口配置', 'API 返回未知改写 id',
    'request-cancelled', 'request-failed', 'user-dismissed', 'program-fallback', 'superseded-by-new-generation',
    'user-terminated', 'cancelled', 'status-info', 'status-success', 'status-error', 'status-warning',
    'chat-changed', 'branch-changed', 'message-reference-changed', 'message-text-changed', 'message-edited',
]);

function sanitizeDebugDetails(stage, details) {
    return failureStages.has(stage) ? safeRequestDetails(details) : sanitizeDebugValue(details);
}

function safeRequestDetails(details) {
    const safe = {};
    for (const key of ['index', 'messageId', 'attempt', 'nextAttempt', 'maxAttempts', 'groupItemCount',
        'rawLength', 'expectedCount', 'returnedCount', 'status', 'elapsedMs', 'timeoutMs']) {
        if (Number.isSafeInteger(details?.[key])) safe[key] = details[key];
    }
    if (typeof details?.generationId === 'string' && /^generation-\d+$/.test(details.generationId)) safe.generationId = details.generationId;
    if (typeof details?.group === 'string' && /^batch-\d+$/.test(details.group)) safe.group = details.group;
    const reason = details?.reason;
    if (safeFailureReasons.has(reason) || formatAiFailureReason(reason)
        || (typeof reason === 'string' && /^请求失败 \(HTTP [1-5]\d\d\)$/.test(reason))) {
        safe.reason = reason;
    }
    return safe;
}

// Sharing is stricter than local viewing. Do not serialize arbitrary historical keys or strings.
// Display labels are not permission to include a stage or field in exports.
const shareableStages = new Set([
    ...criticalDebugStages, ...failureStages,
    'program-commit', 'request-group', 'shujuku-program-commit', 'shujuku-program-check',
    'shujuku-pending-armed', 'shujuku-callback-received', 'incremental-save',
    'added-narration-copy-trimmed', 'apply-flush', 'apply-flush-skip', 'boundary-dialogue-rejected',
    'boundary-dialogue-trimmed', 'boundary-repair-result', 'boundary-repair-start', 'event-received',
    'fallback-skip', 'fetch-success', 'final-cleanse-deferred-to-ai', 'final-cleanse-no-ai-task',
    'final-cleanse-skip-request', 'finalization-deduped', 'generation-ended-observed', 'generation-start-ignored',
    'generation-start-observed', 'generation-started-cancelled-active', 'generation-stopped-observed',
    'internal-message-mutation-acknowledged', 'internal-message-mutation-rejected', 'manual-request',
    'message-bound', 'message-deleted-observed', 'message-deletion-ignored', 'message-deletion-target-invalidated',
    'message-id-rejected', 'message-received-observed', 'message-swipe-ignored', 'message-target-confirmed',
    'message-target-rejected', 'not-sent', 'parse-result', 'payload-rejected',
    'plugin-background-generation-stopped', 'popup-dismissed', 'prompt-built', 'request-group-skip',
    'request-stale-after-fetch', 'request-stale-before-fetch', 'response-content', 'run-apply-failed',
    'run-no-change', 'run-skip', 'run-stale', 'run-stale-before-apply', 'run-success', 'run-unchanged-targets',
    'stale-streaming-ui-end-skipped', 'target-edited', 'task-deduped', 'task-ready', 'task-scheduled',
    'task-source-empty', 'terminate-requested', 'v1-migration-applied-mutation-failed', 'xml-ready-request',
]);
const shareableMetrics = new Set([
    'count', 'messageLength', 'sourceLength', 'scopedLength', 'beforeLength', 'afterLength', 'changedTargets',
    'changedSwipeCount', 'itemCount', 'ruleCount', 'segmentCount', 'matchedAiRuleCount', 'rawAiMatchCount',
    'sentenceTargetCount', 'selectedCount', 'acceptedCount', 'appliedCount', 'rejectedCount', 'unchangedCount',
    'skippedCount', 'targetCount', 'changedCount', 'attemptedCount', 'batchCount', 'persistenceTargetCount',
    'newEntryCount', 'rowUpsertCount', 'candidateCellCount', 'promptLength', 'responseLength', 'templateLength',
    'annotatedSourceLength', 'rewriteRulesLength', 'contentLength', 'maxRetries', 'repairedCount', 'requestedCount',
    'removedCount', 'chatLength', 'tailSwipeId', 'tailSwipeCount', 'currentTextLength', 'retainedOriginalLength',
    'retainedProgramLength', 'manual', 'dryRun', 'hasPending', 'active', 'isStreaming', 'stopped', 'integrityChanged',
    'waitForFinalCleanse', 'automaticTrigger', 'currentHasText', 'rebaseFromCurrentText', 'ok',
]);
const shareableCodes = {
    source: ['message-cleanse', 'manual-recleanse', 'ai-finalization', 'ai-fallback', 'shujuku-auto', 'shujuku-direct',
        'streaming', 'final', 'message-received', 'generation-ended',
        'edited-current', 'retained-original', 'host-original'],
    mode: ['ai', 'program', 'normal', 'swipe', 'regenerate', 'continue', 'accepted', 'fallback'],
    phase: ['active', 'finalizing', 'cancelled'],
    requestState: ['idle', 'scheduled', 'running', 'succeeded', 'failed', 'cancelled', 'superseded', 'stale'],
    scopeMode: ['xml', 'whole-message'],
    transport: ['sillytavern-chat-completions-proxy', 'tavern-helper-custom-api'],
    result: ['no-targets', 'no-changes', 'partial'],
    outcome: ['success', 'unconfirmed', 'unavailable', 'failed', 'swipe-target-changed', 'swipe-slot-timeout', 'discarded-chat-switch'],
    trigger: ['ai-failed', 'request-cancelled', 'user-terminated', 'apply-failed', 'disabled',
        'incomplete-config', 'invalid-request-options', 'tavern-helper-unavailable'],
    reason: ['no-text-change', 'dry-run', 'background-generation', 'already-completed', 'item-locate-failed',
        'invalid-message-id', 'message-not-bound', 'generation-inactive', 'generation-message-mismatch',
        'message-reverted', 'message-ref-changed', 'message-text-missing', 'message-stage-changed',
        'generation-message-changed', 'stale', 'row-validation-failed', 'row-write-failed', 'table-shape-changed'],
};

export function getShareableRuntimeEvents() {
    return getMergedAiRewriteDebugEvents().map(({ time, sequence, level, stage, details }) => {
        const safe = safeRequestDetails(details);
        for (const [key, value] of Object.entries(details || {})) {
            if (shareableMetrics.has(key) && (typeof value === 'boolean' || Number.isSafeInteger(value))) safe[key] = value;
            if (Object.hasOwn(shareableCodes, key) && shareableCodes[key].includes(value)) safe[key] = value;
        }
        return {
            time: safeDiagnosticTime(time),
            sequence: Number.isSafeInteger(sequence) ? sequence : undefined,
            level: typeof level === 'string' && debugLevels.has(level) ? level : undefined,
            stage: shareableStages.has(stage) ? stage : 'unknown',
            details: safe,
        };
    });
}

let storedDebugEventsCache = null;
let storedCriticalDebugEventsCache = null;
let debugStorageFlushScheduled = false;
let debugStorageFlushing = false;
let debugStorageRevision = 0;

const debugLevels = new Set(['info', 'warn', 'error']);

function parseStoredEvents(raw, limit) {
    const events = JSON.parse(raw || '[]');
    if (!Array.isArray(events)) return [];
    return events.slice(-limit).filter(event => typeof event?.stage === 'string').map(({ time, sequence, level, stage, details }) => ({
        time: safeDiagnosticTime(time),
        ...(Number.isSafeInteger(sequence) && sequence >= 0 ? { sequence } : {}),
        ...(typeof level === 'string' && debugLevels.has(level) ? { level } : {}),
        stage,
        details: sanitizeDebugDetails(stage, details),
    }));
}

function readStoredDebugEvents() {
    if (storedDebugEventsCache) return storedDebugEventsCache;
    try {
        const raw = localStorage.getItem(debugLogStorageKey);
        storedDebugEventsCache = parseStoredEvents(raw, debugLogLimit);
    } catch {
        storedDebugEventsCache = [];
    }
    return storedDebugEventsCache;
}

function readStoredCriticalDebugEvents() {
    if (storedCriticalDebugEventsCache) return storedCriticalDebugEventsCache;
    try {
        const raw = localStorage.getItem(criticalDebugLogStorageKey);
        storedCriticalDebugEventsCache = parseStoredEvents(raw, criticalDebugLogLimit);
    } catch {
        storedCriticalDebugEventsCache = [];
    }
    return storedCriticalDebugEventsCache;
}

function scheduleDebugStorageFlush() {
    if (debugStorageFlushScheduled || debugStorageFlushing) return;
    debugStorageFlushScheduled = true;
    const revision = debugStorageRevision;
    const run = () => {
        if (revision !== debugStorageRevision) return;
        debugStorageFlushScheduled = false;
        flushDebugStorage();
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(run);
    else Promise.resolve().then(run);
}

function flushDebugStorage() {
    if (debugStorageFlushing) return;
    debugStorageFlushing = true;
    try {
        try {
            localStorage.setItem(debugLogStorageKey, JSON.stringify(readStoredDebugEvents().slice(-debugLogLimit)));
        } catch {
            // Ignore storage failures; console/runtime logs still work.
        }
        try {
            localStorage.setItem(
                criticalDebugLogStorageKey,
                JSON.stringify(readStoredCriticalDebugEvents().slice(-criticalDebugLogLimit)),
            );
        } catch {
            // Ignore storage failures; runtime logs still work.
        }
        const events = getMergedAiRewriteDebugEvents();
        try {
            document?.documentElement?.setAttribute?.(
                debugLogDomAttribute,
                JSON.stringify(events),
            );
        } catch {
            // Ignore DOM exposure failures; storage/console logs still work.
        }
        refreshMountedDebugDisplay(events);
    } finally {
        debugStorageFlushing = false;
    }
}

function getMergedAiRewriteDebugEvents() {
    // Critical events also occur in the ordinary log. Keep distinct calls within the same millisecond.
    const seen = new Set();
    return [...readStoredDebugEvents(), ...readStoredCriticalDebugEvents()].filter(event => {
        const key = event.sequence === undefined
            ? JSON.stringify([event.time, event.stage, event.details])
            : `${event.time}|${event.sequence}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || (a.sequence ?? -1) - (b.sequence ?? -1));
}

export function recordAiRewriteDebug(stage, details = {}, level = 'info') {
    const stored = readStoredDebugEvents();
    const previous = stored.at(-1);
    const time = new Date().toISOString();
    const sanitizedDetails = sanitizeDebugDetails(stage, details);
    const event = {
        time,
        sequence: previous?.time === time ? (previous.sequence ?? -1) + 1 : 0,
        level: debugLevels.has(level) ? level : 'info',
        stage: String(stage || 'unknown'),
        details: sanitizedDetails,
    };
    storedDebugEventsCache = [...stored, event].slice(-debugLogLimit);
    if (criticalDebugStages.has(event.stage)) {
        storedCriticalDebugEventsCache = [...readStoredCriticalDebugEvents(), event].slice(-criticalDebugLogLimit);
    }
    scheduleDebugStorageFlush();
    try {
        globalThis.__veridisAiRewriteLog = getMergedAiRewriteDebugEvents();
    } catch {
        // Ignore global exposure failures.
    }
    let summary = '';
    try {
        summary = JSON.stringify(sanitizedDetails);
        if (summary.length > 700) summary = `${summary.slice(0, 700)}...`;
    } catch {
        summary = '';
    }
    const message = `[改写诊断] ${event.stage}${summary ? ` | ${summary}` : ''}`;
    if (level === 'warn') logger.warn(message, event.details);
    else if (level === 'error') logger.error(message, event.details);
    else logger.info(message, event.details);
    return event;
}

export function recordAiRewriteRuntimeDebug(stage, details = {}, level = 'info') {
    return recordAiRewriteDebug(stage, details, level);
}

export function renderRuntimeLog(output, events = getMergedAiRewriteDebugEvents()) {
    renderRuntimeEvents(output, events);
}

export function getAiRewriteDebugDisplayText() {
    return formatDebugDisplayEvents(getMergedAiRewriteDebugEvents());
}

export function getAiRewriteDebugLogText() {
    return JSON.stringify(getShareableRuntimeEvents(), null, 2);
}

export function getAiRewriteRuntimeLog() {
    return getMergedAiRewriteDebugEvents();
}

export function clearAiRewriteDebugLog() {
    debugStorageRevision += 1;
    debugStorageFlushScheduled = false;
    debugStorageFlushing = false;
    let cleared = true;
    for (const key of [debugLogStorageKey, criticalDebugLogStorageKey]) {
        try {
            localStorage.removeItem(key);
        } catch {
            cleared = false;
        }
    }
    // Keep stale storage out of the current page if either removal was denied.
    storedDebugEventsCache = cleared ? null : [];
    storedCriticalDebugEventsCache = cleared ? null : [];
    try {
        globalThis.__veridisAiRewriteLog = [];
    } catch {
        // Ignore unavailable global exposure.
    }
    refreshMountedDebugDisplay([]);
    try {
        document?.documentElement?.removeAttribute?.(debugLogDomAttribute);
    } catch {
        // Ignore DOM exposure failures.
    }
    return cleared;
}
