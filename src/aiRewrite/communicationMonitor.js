import { formatLocalLogTime } from './logTime.js';
import { safeAiRequestError } from './debug.js';
import { isHostApiErrorResponse } from './response.js';

const maxAiCommunicationRecords = 10;
const redactedCredentialValue = '[REDACTED]';
const aiCommunicationRecords = [];
let communicationRevision = 0;
const recordSeparator = '━━━━━━━━━━━━━━━━━━━━━━━━';

export function snapshotAiCommunicationRequest(requestConfig) {
    const credentialOwner = requestConfig.custom_api;
    return JSON.stringify(requestConfig, function(property, value) {
        if (this === credentialOwner && property === 'key') return redactedCredentialValue;
        // Additional provider parameters may embed credentials, including inside stringified JSON.
        if (property === 'custom_include_body' || property === 'custom_include_headers'
            || property === 'custom_url' || property === 'apiurl') return redactedCredentialValue;
        return value;
    }, 2);
}

function appendAiCommunicationRecord(record) {
    aiCommunicationRecords.unshift(record);
    if (aiCommunicationRecords.length > maxAiCommunicationRecords) {
        aiCommunicationRecords.length = maxAiCommunicationRecords;
    }
    if (isAiCommunicationMonitorMounted()) renderAiCommunicationMonitor();
}

export function beginAiCommunication(requestJson, endpoint) {
    const revision = communicationRevision;
    const startedAt = Date.now();
    return ({ response, error }) => {
        // Clearing the monitor must not cancel the underlying request or restore its old prompt.
        if (revision !== communicationRevision) return;
        const record = { startedAt, endedAt: Date.now(), requestJson, endpoint };
        if (error) recordAiCommunicationFailure({ ...record, error });
        else recordAiCommunicationSuccess({ ...record, response });
    };
}

export function recordAiCommunicationSuccess({ startedAt, endedAt, requestJson, response, endpoint, context }) {
    if (typeof response !== 'string' || !response.trim() || isHostApiErrorResponse(response)) {
        return recordAiCommunicationFailure({
            startedAt, endedAt, requestJson, endpoint, context, error: new Error('接口报错或未返回有效文本'),
        });
    }
    appendAiCommunicationRecord({
        ...(context ? { context } : {}),
        timestamp: new Date(startedAt).toISOString(),
        status: 'succeeded',
        durationMs: endedAt - startedAt,
        tokenUsage: 'unavailable',
        requestJson,
        ...(endpoint ? { endpoint } : {}),
        response,
    });
}

export function recordAiCommunicationFailure({ startedAt, endedAt, requestJson, error, endpoint, context }) {
    const errorInfo = {
        name: error?.name,
        message: error?.message,
    };
    if (error?.status !== undefined) errorInfo.status = error.status;
    if (error?.code !== undefined) errorInfo.code = error.code;
    appendAiCommunicationRecord({
        ...(context ? { context } : {}),
        timestamp: new Date(startedAt).toISOString(),
        status: 'failed',
        durationMs: endedAt - startedAt,
        tokenUsage: 'unavailable',
        requestJson,
        ...(endpoint ? { endpoint } : {}),
        error: errorInfo,
    });
}

export function getAiCommunicationRecords() {
    return aiCommunicationRecords.slice();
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

export function getAiCommunicationExportRecords() {
    return aiCommunicationRecords.map(({ timestamp, durationMs, status, requestJson, response, error }) => {
        const record = { timestamp, durationMs, status, prompt: readCommunicationPrompt(requestJson) };
        if (status === 'succeeded') return { ...record, response };
        const safe = safeAiRequestError(error);
        return { ...record, error: { name: safe.name, message: safe.message, status: safe.status } };
    });
}

export function formatAiCommunicationRecords(records = aiCommunicationRecords) {
    if (records.length === 0) return '暂无通信记录。';
    return records.map((record) => {
        const endpoint = record.endpoint || 'AI 请求';
        const lines = [
            recordSeparator,
            '【AI 请求记录 · 开始】',
            `[请求开始：${formatLocalLogTime(record.timestamp)}]`,
            `状态: ${record.status === 'succeeded' ? '成功' : '失败'}`,
            `耗时: ${record.durationMs} ms`,
            '令牌用量: 不可用',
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
            if (record.error.code !== undefined) lines.push(`代码: ${record.error.code}`);
        }
        lines.push('', '【本次请求记录 · 结束】', recordSeparator);
        return lines.join('\n');
    }).join('\n\n');
}

export function getAiCommunicationDisplayGroups() {
    const groups = new Map();
    for (const record of aiCommunicationRecords) {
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

export function renderAiCommunicationMonitor(documentRef = globalThis.document) {
    const output = documentRef?.getElementById?.('blai-ai-monitor-output');
    if (output) output.textContent = formatAiCommunicationRecords();
}

export function clearAiCommunicationRecords() {
    communicationRevision++;
    aiCommunicationRecords.length = 0;
    if (isAiCommunicationMonitorMounted()) renderAiCommunicationMonitor();
}

export function isAiCommunicationMonitorMounted(documentRef = globalThis.document) {
    const workspace = documentRef?.getElementById?.('blai-diagnostics-workspace');
    return workspace?.getAttribute?.('aria-hidden') === 'false'
        && Boolean(documentRef.getElementById('blai-ai-monitor-output'));
}
