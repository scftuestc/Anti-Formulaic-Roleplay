// Owns validation of shared local diagnostic fields. Model names stay out of shared reports.
import { projectAiResponseDiagnostics } from '../aiRewrite/responseDiagnostics.js';
import { thinkingLabels } from '../aiRewrite/thinking.js';
import { readGeminiThinkingMode } from '../aiRewrite/geminiThinking.js';
import { getAiRequestLimits } from '../aiRewrite/requestOptions.js';

const aiFailures = {
    missing_connection: '连接配置不完整',
    auth_blocked: '鉴权失败后跳过',
    configuration: '请求参数错误',
    request_error: '请求异常',
    timeout: '超时',
    stream_interrupted: '流式响应中断',
    provider_error: '接口返回错误',
    empty_response: '响应为空或缺少正文',
    whitespace_response: '正文只有空白字符',
    reasoning_only: '仅返回推理内容',
    unsupported_response: '响应结构不受支持',
    output_truncated: '输出达到长度限制',
    content_filtered: '内容被过滤',
    refusal: '模型拒答',
    invalid_envelope: '接口返回的 JSON 无法解析',
    invalid_stream_json: '流式事件 JSON 无法解析',
    invalid_json: '改写结果 JSON 格式错误',
    id_mismatch: '目标数量或 ID 不匹配',
    invalid_value: '改写结果类型错误',
    target_mismatch: '改写范围不匹配',
};

export function formatAiFailureReason(code) {
    if (typeof code !== 'string') return '';
    if (Object.hasOwn(aiFailures, code)) return aiFailures[code];
    return /^http_[1-5]\d{2}$/.test(code) ? 'HTTP ' + code.slice(5) : '';
}

export function getReasoningLimitHint(failures = []) {
    // A length finish alone can also mean a partial answer or a full context window.
    const exhausted = failures.some(entry => entry?.reason === 'output_truncated' && entry.finishReason === 'length'
        && entry.contentType === 'reasoning_only' && entry.contentLength === 0
        && entry.completionTokens > 0 && entry.reasoningTokenCount === entry.completionTokens);
    return exhausted ? '模型思考耗尽了输出额度，未返回改写正文。建议关闭思考模式后重试。' : '';
}

export function projectAiRequestSettings(value) {
    const result = {};
    for (const key of ['configuredMaxTokens', 'requestMaxTokens', 'requestMaxCompletionTokens']) {
        if (Number.isSafeInteger(value?.[key]) && value[key] >= 0) result[key] = value[key];
    }
    if (value?.requestMaxTokens === 'unset') result.requestMaxTokens = 'unset';
    if (typeof value?.thinkingMode === 'string' && Object.hasOwn(thinkingLabels, value.thinkingMode)) {
        result.thinkingMode = value.thinkingMode;
    }
    return result;
}

// Read the prepared request, never the current form or the provider's inferred defaults.
export function snapshotAiRequestSettings(api, configuredMaxTokens) {
    const extra = api.custom_include_body;
    const effort = api.reasoning_effort ?? extra.reasoning_effort ?? extra.output_config?.effort ?? extra.reasoning?.effort
        ?? readGeminiThinkingMode(extra);
    let thinkingMode = effort === 'none' ? 'off' : effort;
    if (typeof extra.enable_thinking === 'boolean') thinkingMode = extra.enable_thinking ? effort ?? 'enabled' : 'off';
    else if (extra.thinking?.type === 'disabled') thinkingMode = 'off';
    else if (extra.thinking?.type === 'adaptive' && effort == null) thinkingMode = 'enabled';
    else if (extra.thinking?.type === 'enabled' && !['low', 'high', 'max'].includes(effort)) thinkingMode = 'enabled';
    else if (extra.thinking == null && effort == null) thinkingMode = 'default';
    return projectAiRequestSettings({
        configuredMaxTokens,
        ...getAiRequestLimits(api),
        thinkingMode,
    });
}

export function projectAiRequestDiagnostics(value) {
    const result = { ...projectAiResponseDiagnostics(value), ...projectAiRequestSettings(value) };
    if (formatAiFailureReason(value?.reason)) result.reason = value.reason;
    if (typeof value?.partial === 'boolean') result.partial = value.partial;
    if (value?.recovery === true) result.recovery = true;
    for (const key of ['itemCount', 'targetCount', 'promptLength']) {
        if (Number.isSafeInteger(value?.[key]) && value[key] >= 0) result[key] = value[key];
    }
    return result;
}

export function safeDiagnosticTime(value) {
    if (typeof value !== 'string' || value.length !== 24) return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString() === value ? value : '';
}

export function safeDiagnosticModel(value) {
    if (typeof value !== 'string' || !/^[\p{L}\p{N}._:/-]{1,160}$/u.test(value)) return '';
    return /:\/\/|(?:^|\/)sk-/i.test(value) ? '' : value;
}
