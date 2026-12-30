// Owns validation of shared local diagnostic fields. Model names stay out of shared reports.
import { projectAiResponseDiagnostics } from '../aiRewrite/responseDiagnostics.js';
import { thinkingLabels } from '../aiRewrite/thinking.js';
import { readGeminiThinkingMode } from '../aiRewrite/geminiThinking.js';
import { resolveCustomProfile } from '../aiRewrite/customProfile.js';
import { normalizeCustomCapabilities } from '../aiRewrite/customCapabilities.js';
import { glmThinkingPreview } from '../aiRewrite/glm.js';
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
    if (exhausted) return '模型思考耗尽了输出额度，未返回改写正文。请检查输出上限，若模型支持可降低强度或关闭思考。';
    const partial = failures.some(entry => entry?.reason === 'output_truncated' && entry.finishReason === 'length'
        && entry.contentType === 'text' && entry.contentLength > 0 && entry.reasoningTokenCount > 0);
    return partial ? '正文被截断，接口记录了思考用量。请减小单次请求规模，或在模型支持时降低思考强度。' : '';
}

export const jsonModeLabels = { json_object: '接口约束 JSON', json_schema: '接口约束 JSON Schema', prompt: '提示词约束 JSON' };

// Stored configuration and prepared requests share a vocabulary, but can disagree.
export function projectAiModes(value) {
    const result = {};
    if (typeof value?.thinkingMode === 'string' && Object.hasOwn(thinkingLabels, value.thinkingMode)) {
        result.thinkingMode = value.thinkingMode;
    }
    if (typeof value?.jsonMode === 'string' && Object.hasOwn(jsonModeLabels, value.jsonMode)) {
        result.jsonMode = value.jsonMode;
    }
    return result;
}

export function projectAiRequestSettings(value) {
    const result = projectAiModes(value);
    for (const key of ['configuredMaxTokens', 'requestMaxTokens', 'requestMaxCompletionTokens', 'thinkingBudget']) {
        if (Number.isSafeInteger(value?.[key]) && value[key] >= 0) result[key] = value[key];
    }
    if (value?.requestMaxTokens === 'unset') result.requestMaxTokens = 'unset';
    return result;
}

// Only use the originating settings to identify the profile and the configured limit.
// Read the effective modes after filtering, never infer the provider's defaults.
export function snapshotAiRequestSettings(api, settings = {}) {
    const extra = api.custom_include_body;
    const custom = settings.providerId === 'custom' ? resolveCustomProfile(settings) : null;
    const profile = custom?.id ?? settings.providerId;
    const effort = api.reasoning_effort ?? extra.reasoning_effort ?? extra.output_config?.effort ?? extra.reasoning?.effort
        ?? readGeminiThinkingMode(extra);
    let thinkingMode = effort === 'none' ? 'off' : effort;
    if (typeof extra.enable_thinking === 'boolean') thinkingMode = extra.enable_thinking ? thinkingMode ?? 'enabled' : 'off';
    else if (typeof extra.reasoning?.enabled === 'boolean') thinkingMode = extra.reasoning.enabled ? thinkingMode ?? 'enabled' : 'off';
    else if (extra.thinking?.type === 'disabled') thinkingMode = 'off';
    else if (['enabled', 'adaptive'].includes(extra.thinking?.type) && effort == null) thinkingMode = 'enabled';
    else if (extra.thinking == null && effort == null) thinkingMode = 'default';
    if (profile === 'zai' && !normalizeCustomCapabilities(settings)?.thinking) {
        thinkingMode = glmThinkingPreview(custom?.model ?? api.model, extra.reasoning_effort, thinkingMode);
    }
    const format = extra.response_format?.type;
    const schema = format === 'json_schema' || extra.generationConfig?.responseJsonSchema != null
        || (api.source === 'claude' && extra.output_config?.format?.type === 'json_schema');
    const budget = extra.thinking?.budget_tokens ?? extra.thinking_budget ?? extra.reasoning?.max_tokens
        ?? extra.generationConfig?.thinkingConfig?.thinkingBudget ?? extra.extra_body?.google?.thinking_config?.thinking_budget;
    return projectAiRequestSettings({
        configuredMaxTokens: settings.maxTokens,
        ...getAiRequestLimits(api),
        thinkingMode,
        thinkingBudget: thinkingMode === 'off' ? undefined : budget,
        jsonMode: schema ? 'json_schema'
            : api.responseMimeType === 'application/json' || format === 'json_object' ? 'json_object'
            : !extra.response_format || format === 'text' ? 'prompt' : undefined,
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
