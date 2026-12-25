import { renderDiagnosticList, setDiagnosticCount } from '../diagnostics/records.js';
import { formatLocalLogTime } from './logTime.js';
import { safeAiRequestError } from './debug.js';
import { isHostApiErrorResponse } from './response.js';
import { formatAiFailureReason, getReasoningLimitHint, projectAiRequestDiagnostics, safeDiagnosticModel } from '../diagnostics/fields.js';

const maxAiCommunicationRecords = 10;
const redactedCredentialValue = '[REDACTED]';
const rewriteLog = { records: [], revision: 0, pending: 0 };
const deepCleanLog = { records: [], revision: 0, pending: 0 };
const recordSeparator = '━━━━━━━━━━━━━━━━━━━━━━━━';
const visibleRequestFields = new Set([
    'type', 'chat_completion_source', 'source', 'custom_api', 'messages', 'ordered_prompts', 'role', 'content',
    'n', 'stream', 'should_stream', 'should_silence', 'temperature', 'top_p', 'top_k',
    'frequency_penalty', 'presence_penalty', 'max_tokens', 'max_completion_tokens',
]);

function communicationLog(source) {
    return source === 'deep-clean' ? deepCleanLog : rewriteLog;
}

export function getAiCommunicationSource(documentRef = globalThis.document) {
    return documentRef?.getElementById?.('blai-ai-monitor-deep')?.checked ? 'deep-clean' : 'rewrite';
}

export function snapshotAiCommunicationRequest(requestConfig) {
    // Native credentials, URLs, headers and provider-specific parameters are private by default.
    return JSON.stringify(requestConfig, function(property, value) {
        if (value === requestConfig || Array.isArray(this)) return value;
        if (property === 'model') return safeDiagnosticModel(value) || redactedCredentialValue;
        return visibleRequestFields.has(property) ? value : redactedCredentialValue;
    }, 2);
}

function refreshVisibleLog(source) {
    if (!isAiCommunicationMonitorMounted()) return;
    if (source === getAiCommunicationSource()) renderAiCommunicationMonitor();
    else syncSourceCount(document, source);
}

export function beginAiCommunication(requestJson, endpoint, source = 'rewrite') {
    const log = communicationLog(source);
    const revision = log.revision;
    const startedAt = Date.now();
    log.pending++;
    if (log.pending === 1 && !log.records.length) refreshVisibleLog(source);
    return ({ response, error, diagnostics }) => {
        // Clearing the monitor must not cancel the underlying request or restore its old prompt.
        if (revision !== log.revision) return;
        log.pending--;
        const record = { startedAt, endedAt: Date.now(), requestJson, endpoint, source, diagnostics };
        if (error) recordAiCommunicationFailure({ ...record, error });
        else recordAiCommunicationSuccess({ ...record, response });
    };
}

function appendAiCommunicationRecord({ startedAt, endedAt, requestJson, endpoint, context, source = 'rewrite', diagnostics }, outcome) {
    const { records } = communicationLog(source);
    records.unshift({
        ...(context ? { context } : {}),
        timestamp: new Date(startedAt).toISOString(),
        durationMs: endedAt - startedAt,
        tokenUsage: 'unavailable',
        requestJson,
        ...(endpoint ? { endpoint } : {}),
        ...(diagnostics ? { diagnostics: projectAiRequestDiagnostics(diagnostics) } : {}),
        ...outcome,
    });
    if (records.length > maxAiCommunicationRecords) records.length = maxAiCommunicationRecords;
    refreshVisibleLog(source);
}

export function recordAiCommunicationSuccess(record) {
    const { response } = record;
    if (typeof response !== 'string' || !response.trim() || isHostApiErrorResponse(response)) {
        return recordAiCommunicationFailure(record);
    }
    appendAiCommunicationRecord(record, { status: 'succeeded', response });
}

export function recordAiCommunicationFailure(record) {
    const safe = safeAiRequestError(record.error);
    const message = getReasoningLimitHint([record.diagnostics]) || formatAiFailureReason(record.diagnostics?.reason) || safe.message;
    appendAiCommunicationRecord(record, {
        status: record.diagnostics?.partial ? 'partial' : 'failed',
        error: { name: safe.name, message, status: safe.status },
    });
}

export function getAiCommunicationRecords(source) {
    return communicationLog(source).records.slice();
}

function readCommunicationPrompt(requestJson) {
    try {
        // Both transports send a single user prompt. Never fall back to the entire request.
        const { messages, ordered_prompts } = JSON.parse(requestJson);
        const prompt = (messages ?? ordered_prompts)?.[0]?.content;
        if (typeof prompt === 'string') return prompt;
    } catch {
        // Omit the prompt if the snapshot cannot be read.
    }
}

export function getAiCommunicationExportRecords(source) {
    return communicationLog(source).records.map(({ timestamp, durationMs, status, requestJson, response, error, diagnostics }) => ({
        timestamp, durationMs, status, prompt: readCommunicationPrompt(requestJson),
        ...(diagnostics ? { diagnostics } : {}),
        ...(status === 'succeeded' ? { response } : { error }),
    }));
}

function communicationStatus(record) {
    return record.status === 'succeeded' ? '成功' : record.status === 'partial' ? '部分成功' : '失败';
}

function communicationDetail(record) {
    const endpoint = record.endpoint || 'AI 请求';
    const lines = [
        `[请求开始：${formatLocalLogTime(record.timestamp)}]`,
        `状态: ${communicationStatus(record)}`,
        `耗时: ${record.durationMs} ms`,
        ...(record.diagnostics ? [JSON.stringify(record.diagnostics, null, 2)] : ['令牌用量: 不可用']),
        '',
        `请求 — Veridis → ${endpoint}`,
        record.requestJson,
        '',
    ];
    if (record.status === 'succeeded') {
        lines.push(`返回 — ${endpoint} → Veridis`, record.response);
    } else {
        lines.push(
            `错误 — ${endpoint} → Veridis`,
            `名称: ${record.error.name ?? '不可用'}`,
            `消息: ${record.error.message ?? '不可用'}`,
        );
        if (record.error.status !== undefined) lines.push(`状态码: ${record.error.status}`);
    }
    return lines.join('\n');
}

export function formatAiCommunicationRecords(records = rewriteLog.records) {
    if (records.length === 0) return '暂无通信记录。';
    return records.map(record => [
        recordSeparator, '【AI 请求记录 · 开始】', communicationDetail(record),
        '', '【本次请求记录 · 结束】', recordSeparator,
    ].join('\n')).join('\n\n');
}

export function getAiCommunicationDisplayGroups() {
    const groups = new Map();
    for (const record of rewriteLog.records) {
        const context = record.context;
        // Legacy records have no task identity: keep each request independently copyable.
        const key = context?.startedAtMs ? JSON.stringify(context) : record;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(record);
    }
    return [...groups.values()].map(records => ({
        title: `AI 改写记录 · ${records[0].context?.generationId || '请求'} · ${formatLocalLogTime(records.at(-1).timestamp)}`,
        text: formatAiCommunicationRecords(records),
    }));
}

function syncSourceCount(documentRef, source) {
    const countId = source === 'deep-clean' ? 'blai-ai-monitor-deep-count' : 'blai-ai-monitor-rewrite-count';
    const { records, pending } = communicationLog(source);
    const selected = source === getAiCommunicationSource(documentRef);
    setDiagnosticCount(documentRef, countId, records.length, selected ? ['blai-ai-monitor-export'] : []);
    if (selected) {
        const clear = documentRef.getElementById('blai-ai-monitor-clear');
        if (clear) clear.disabled = !records.length && !pending;
    }
}

export function renderAiCommunicationMonitor(documentRef = globalThis.document) {
    const output = documentRef?.getElementById?.('blai-ai-monitor-output');
    if (!output) return;
    const source = getAiCommunicationSource(documentRef);
    syncSourceCount(documentRef, 'rewrite');
    syncSourceCount(documentRef, 'deep-clean');
    const { records, pending } = communicationLog(source);
    renderDiagnosticList(output, records, record => {
        const success = record.status === 'succeeded';
        return {
            time: record.timestamp,
            tone: success ? 'success' : 'warn',
            status: communicationStatus(record),
            brief: success ? '查看请求与回复' : record.error.message,
            detail: () => communicationDetail(record),
        };
    }, pending ? '正在等待 AI 回复…' : '暂无通信记录。');
}

export function clearAiCommunicationRecords(source = 'rewrite') {
    const log = communicationLog(source);
    log.revision++;
    log.pending = 0;
    log.records.length = 0;
    refreshVisibleLog(source);
}

export function isAiCommunicationMonitorMounted(documentRef = globalThis.document) {
    const workspace = documentRef?.getElementById?.('blai-diagnostics-workspace');
    return workspace?.getAttribute?.('aria-hidden') === 'false'
        && Boolean(documentRef.getElementById('blai-ai-monitor-output'));
}
