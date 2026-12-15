/**
 * Owns AI rewrite diagnostic storage, export, and logging.
 */
import { extensionName } from '../settings/defaults.js';
import { aiRewriteState } from './state.js';
import { logger } from '../log.js';
import { formatLocalLogTime } from './logTime.js';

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
const debugDisplayLabels = {
    generationId: '生成 ID',
    messageId: '消息 ID',
    requestState: '请求状态',
    source: '来源',
    chatId: '会话 ID',
    validationMode: '校验模式',
    validationReason: '校验原因',
    mode: '模式',
    phase: '阶段',
    reason: '原因',
    status: '状态',
    attempt: '尝试次数',
    task: '任务',
    itemCount: '项目数',
    matchedAiRuleCount: '匹配 AI 规则',
    rawAiMatchCount: 'AI 原始匹配',
    sentenceTargetCount: '句子目标',
    index: '消息 ID',
    changedTargets: '写回目标',
    changedSwipeCount: 'Swipe 修改',
    targetCount: '候选单元格',
    changedCount: '实际修改',
    persistenceTargetCount: '持久化目标',
    newEntryCount: '新增日志项',
    operationKindCounts: '操作类型计数',
    rowUpsertCount: '行写入操作',
    candidateCellCount: '结构候选单元格',
    beforeLength: '修改前长度',
    afterLength: '修改后长度',
    appliedCount: '应用项目',
    skippedCount: '跳过项目',
    result: '结果',
    hasPending: '有等待目标',
    active: '正在处理',
    outcome: '存盘结果',
    integrityChanged: 'Integrity 已变化',
};
const debugStageDisplayLabels = {
    'program-commit': '程序净化完成',
    'apply-success': 'AI 改写完成',
    'shujuku-program-commit': 'Shujuku 净化完成',
    'shujuku-program-check': 'Shujuku 净化检查',
    'shujuku-pending-armed': 'Shujuku 等待目标已建立',
    'shujuku-callback-received': 'Shujuku 更新回调',
    'incremental-save': '增量存盘',
    'v1-migration-applied-mutation-failed': 'V1 迁移后修改保存失败',
};
const debugSourceDisplayLabels = {
    'message-cleanse': '普通消息',
    'manual-recleanse': '手动重净化',
    'ai-finalization': 'AI 终稿内程序净化',
    'ai-fallback': 'AI 回退程序净化',
    'shujuku-auto': '自动回调',
    'shujuku-direct': '直接改写',
};
const compactDebugStageFields = {
    'program-commit': ['source', 'messageId', 'changedTargets', 'changedSwipeCount', 'beforeLength', 'afterLength'],
    'apply-success': ['index', 'appliedCount', 'skippedCount'],
    'shujuku-program-commit': ['source', 'messageId', 'targetCount', 'changedCount'],
    'shujuku-program-check': [
        'source',
        'messageId',
        'persistenceTargetCount',
        'newEntryCount',
        'operationKindCounts',
        'rowUpsertCount',
        'candidateCellCount',
        'targetCount',
        'changedCount',
        'result',
    ],
    'shujuku-pending-armed': ['source', 'messageId'],
    'shujuku-callback-received': ['hasPending', 'active', 'messageId'],
};
const debugResultDisplayLabels = {
    'no-targets': '未取得候选单元格',
    'no-changes': '候选无需修改',
};
const firstDebugDisplayFields = ['generationId', 'messageId', 'requestState', 'source'];
const validationDebugDisplayFields = ['validationMode', 'validationReason'];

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
            if (/^(prompt|promptTemplate|aiPromptTemplate|rewritten|originalMessage|messageText|text|preview|rawResponse)$/i.test(key)
                || /^(baseUrl|apiurl|headers|customHeaders|custom_headers|custom_include_headers|custom_url|custom_api)$/i.test(key)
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
    'host-api-error', 'not-json-object', 'json-parse-error', 'invalid-rewrite-map', 'rewrite-count-mismatch',
    '请求已取消', '请求超时', '请求未完成', '请求失败，请检查连接和接口配置', 'API 返回未知改写 id',
    'request-cancelled', 'request-failed', 'user-dismissed', 'program-fallback', 'superseded-by-new-generation',
    'user-terminated', 'cancelled', 'status-info', 'status-success', 'status-error', 'status-warning',
    'chat-changed', 'branch-changed', 'message-reference-changed', 'message-text-changed', 'message-edited',
]);

function sanitizeDebugDetails(stage, details) {
    if (!failureStages.has(stage)) return sanitizeDebugValue(details);
    const safe = {};
    for (const key of ['index', 'messageId', 'attempt', 'nextAttempt', 'maxAttempts', 'groupItemCount',
        'rawLength', 'expectedCount', 'returnedCount', 'status']) {
        if (Number.isSafeInteger(details?.[key])) safe[key] = details[key];
    }
    if (typeof details?.generationId === 'string' && /^generation-\d+$/.test(details.generationId)) safe.generationId = details.generationId;
    if (typeof details?.group === 'string' && /^batch-\d+$/.test(details.group)) safe.group = details.group;
    const reason = details?.reason;
    if (safeFailureReasons.has(reason) || (typeof reason === 'string' && /^请求失败 \(HTTP [1-5]\d\d\)$/.test(reason))) {
        safe.reason = reason;
    }
    return safe;
}

let storedDebugEventsCache = null;
let storedCriticalDebugEventsCache = null;
let debugStorageFlushScheduled = false;
let debugStorageFlushing = false;
let debugStorageRevision = 0;

function parseStoredEvents(raw) {
    const events = JSON.parse(raw || '[]');
    if (!Array.isArray(events)) return [];
    return events.filter(event => typeof event?.stage === 'string').map(({ time, stage, details }) => ({
        time, stage, details: sanitizeDebugDetails(stage, details),
    }));
}

function readStoredDebugEvents() {
    if (storedDebugEventsCache) return storedDebugEventsCache;
    try {
        const raw = localStorage.getItem(debugLogStorageKey);
        storedDebugEventsCache = parseStoredEvents(raw);
    } catch {
        storedDebugEventsCache = [];
    }
    return storedDebugEventsCache;
}

function readStoredCriticalDebugEvents() {
    if (storedCriticalDebugEventsCache) return storedCriticalDebugEventsCache;
    try {
        const raw = localStorage.getItem(criticalDebugLogStorageKey);
        storedCriticalDebugEventsCache = parseStoredEvents(raw);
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
        if (!debugStorageFlushScheduled) return;
        debugStorageFlushScheduled = false;
        if (revision !== debugStorageRevision) return;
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
        try {
            document?.documentElement?.setAttribute?.(
                debugLogDomAttribute,
                JSON.stringify(getMergedAiRewriteDebugEvents()),
            );
        } catch {
            // Ignore DOM exposure failures; storage/console logs still work.
        }
        refreshMountedDebugDisplay(aiRewriteState.debugEvents);
    } finally {
        debugStorageFlushing = false;
    }
}

function writeStoredDebugEvents(events) {
    storedDebugEventsCache = events.slice(-debugLogLimit);
    scheduleDebugStorageFlush();
}

function writeStoredCriticalDebugEvents(events) {
    storedCriticalDebugEventsCache = events.slice(-criticalDebugLogLimit);
    scheduleDebugStorageFlush();
}

function mergeDebugEvents(...groups) {
    const seen = new Set();
    return groups.flat().filter((event) => {
        const key = `${event?.time}|${event?.stage}|${JSON.stringify(event?.details || {})}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }).sort((a, b) => String(a?.time || '').localeCompare(String(b?.time || '')));
}

export function recordAiRewriteDebug(stage, details = {}, level = 'info') {
    const sanitizedDetails = sanitizeDebugDetails(stage, details);
    const event = {
        time: new Date().toISOString(),
        stage: String(stage || 'unknown'),
        details: sanitizedDetails,
    };
    const stateEvents = Array.isArray(aiRewriteState.debugEvents)
        ? aiRewriteState.debugEvents
        : [];
    stateEvents.push(event);
    aiRewriteState.debugEvents = stateEvents.slice(-debugLogLimit);
    if (criticalDebugStages.has(event.stage)) {
        const criticalEvents = Array.isArray(aiRewriteState.criticalDebugEvents)
            ? aiRewriteState.criticalDebugEvents
            : [];
        criticalEvents.push(event);
        aiRewriteState.criticalDebugEvents = criticalEvents.slice(-criticalDebugLogLimit);
        const storedCritical = readStoredCriticalDebugEvents();
        storedCritical.push(event);
        writeStoredCriticalDebugEvents(storedCritical);
    }
    const exposedEvents = mergeDebugEvents(
        aiRewriteState.criticalDebugEvents || [],
        aiRewriteState.debugEvents || [],
    );
    try {
        globalThis.__veridisAiRewriteLog = exposedEvents;
    } catch {
        // Ignore global exposure failures.
    }
    const stored = readStoredDebugEvents();
    stored.push(event);
    writeStoredDebugEvents(stored);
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

function getMergedAiRewriteDebugEvents() {
    const combined = mergeDebugEvents(
        readStoredCriticalDebugEvents(),
        aiRewriteState.criticalDebugEvents || [],
        readStoredDebugEvents(),
        aiRewriteState.debugEvents || [],
    );
    const seen = new Set();
    const deduped = combined.filter((event) => {
        const key = `${event.time}|${event.stage}|${JSON.stringify(event.details || {})}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }).slice(-(criticalDebugLogLimit + debugLogLimit));
    aiRewriteState.debugEvents = deduped.slice(-debugLogLimit);
    aiRewriteState.criticalDebugEvents = deduped
        .filter(event => criticalDebugStages.has(event.stage))
        .slice(-criticalDebugLogLimit);
    writeStoredDebugEvents(aiRewriteState.debugEvents);
    writeStoredCriticalDebugEvents(aiRewriteState.criticalDebugEvents);
    return deduped;
}

function formatDebugDisplayValue(value, field = '') {
    if (value === '') return '—';
    if (typeof value === 'string') {
        const displayValue = field === 'source'
            ? debugSourceDisplayLabels[value] || value
            : field === 'result'
                ? debugResultDisplayLabels[value] || value
                : value;
        return displayValue.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    }
    if (typeof value === 'object' && value !== null) return JSON.stringify(value);
    return String(value);
}

function formatDebugDisplayFields(details, fields) {
    return fields
        .filter(field => Object.hasOwn(details, field))
        .map(field => `${debugDisplayLabels[field]}=${formatDebugDisplayValue(details[field], field)}`)
        .join(' | ');
}

function formatDebugDisplayEvent(event) {
    const details = event?.details && typeof event.details === 'object' ? event.details : {};
    const stage = String(event?.stage || '');
    const lines = [`[${formatLocalLogTime(event?.time)}] ${debugStageDisplayLabels[stage] || stage}`];
    const compactFields = compactDebugStageFields[stage];
    if (compactFields) {
        const compactLine = formatDebugDisplayFields(details, compactFields);
        if (compactLine) lines.push(`  ${compactLine}`);
        return lines.join('\n');
    }
    const renderedFields = [...firstDebugDisplayFields, 'chatId', ...validationDebugDisplayFields];
    const firstLine = formatDebugDisplayFields(details, firstDebugDisplayFields);
    const chatLine = formatDebugDisplayFields(details, ['chatId']);
    const validationLine = formatDebugDisplayFields(details, validationDebugDisplayFields);
    const remainingLine = Object.keys(details)
        .filter(field => !renderedFields.includes(field))
        .map(field => `${debugDisplayLabels[field] || field}=${formatDebugDisplayValue(details[field], field)}`)
        .join(' | ');
    [firstLine, chatLine, validationLine, remainingLine].filter(Boolean).forEach(line => lines.push(`  ${line}`));
    return lines.join('\n');
}

// Derive groups from existing lifecycle IDs; never change the stored events.
export function groupDebugDisplayEvents(events) {
    const groups = [];
    const latest = new Map();
    let previous = null;
    let pending = [];
    let manual = null;
    const make = (id, chatId = '') => {
        const group = { id, chatId, events: [], order: 0 };
        groups.push(group);
        return group;
    };
    let other = null;
    let ignored = null;
    const addOther = (items) => {
        if (!items.length) return;
        other ||= make('');
        other.events.push(...items);
    };
    for (const event of Array.isArray(events) ? events : []) {
        const d = event.details || {};
        const id = d.generationId;
        if (event.stage === 'generation-start-ignored') {
            if (event.details?.dryRun === true || event.details?.reason === 'dry-run') {
                ignored ||= make('');
                ignored.label = '试运行已忽略';
                ignored.events.push(event);
            } else addOther([event]);
            continue;
        }
        if (!id) {
            if (event.stage === 'task-built' || event.stage === 'run-start' && !manual) {
                addOther(pending); pending = [];
                manual = make('手动改写', d.chatId || '');
                previous = manual;
            }
            if (manual) {
                manual.events.push(event);
                if (['run-success', 'run-cancelled', 'run-error', 'task-cancelled'].includes(event.stage)) manual = null;
            } else pending.push(event);
            continue;
        }
        manual = null;
        let group = latest.get(id);
        // IDs restart after page reload; a creation boundary must start a new group.
        if (!group || event.stage === 'generation-created' || d.chatId && group.chatId && d.chatId !== group.chatId) {
            group = make(id, d.chatId || '');
            latest.set(id, group);
        }
        if (d.chatId) group.chatId = d.chatId;
        for (const item of pending) {
            const start = item.stage === 'generation-start-observed' && event.stage === 'generation-created';
            const sameChat = !item.details?.chatId || item.details.chatId === group.chatId;
            if (sameChat && (previous === group || start)) group.events.push(item);
            else addOther([item]);
        }
        pending = [];
        group.events.push(event);
        previous = group;
    }
    addOther(pending);
    const positions = new Map((events || []).map((event, index) => [event, index]));
    return groups.filter(group => group.events.length).map(group => {
        group.events.sort((a, b) => positions.get(a) - positions.get(b));
        const first = group.events[0];
        const last = group.events.at(-1);
        return {
            title: `${group.id ? `改写记录 · ${group.id}` : (group.label || '历史记录缺少归属信息')} · ${formatLocalLogTime(first.time)}`,
            text: group.events.map(formatDebugDisplayEvent).join('\n\n'),
            order: positions.get(last),
        };
    }).sort((a, b) => b.order - a.order);
}

function formatDebugDisplayEvents(events) {
    return groupDebugDisplayEvents(events)
        .map(group => `━━━━━━━━━━━━━━━━━━━━━━━━\n【${group.title}】\n\n${group.text}`)
        .join('\n\n');
}

function refreshMountedDebugDisplay(events) {
    try {
        const element = document?.getElementById?.('blai-ai-debug-log');
        const workspace = element?.closest?.('#blai-diagnostics-workspace');
        if (workspace?.getAttribute?.('aria-hidden') === 'false') {
            element.textContent = formatDebugDisplayEvents(events);
        }
    } catch {
        // Ignore absent or unavailable DOM; runtime/storage logging still works.
    }
}

export function getAiRewriteDebugDisplayText() {
    return formatDebugDisplayEvents(getMergedAiRewriteDebugEvents());
}

export function getAiRewriteDebugLogText() {
    return JSON.stringify(getMergedAiRewriteDebugEvents(), null, 2);
}

export function getAiRewriteRuntimeLog() {
    return getMergedAiRewriteDebugEvents();
}

export function clearAiRewriteDebugLog() {
    debugStorageRevision += 1;
    debugStorageFlushScheduled = false;
    debugStorageFlushing = false;
    storedDebugEventsCache = null;
    storedCriticalDebugEventsCache = null;
    aiRewriteState.debugEvents = [];
    aiRewriteState.criticalDebugEvents = [];
    try {
        globalThis.__veridisAiRewriteLog = [];
    } catch {
        // Ignore unavailable global exposure.
    }
    refreshMountedDebugDisplay([]);
    try {
        localStorage.removeItem(debugLogStorageKey);
        localStorage.removeItem(criticalDebugLogStorageKey);
    } catch {
        // Ignore storage failures.
    }
    try {
        document?.documentElement?.removeAttribute?.(debugLogDomAttribute);
    } catch {
        // Ignore DOM exposure failures.
    }
}
