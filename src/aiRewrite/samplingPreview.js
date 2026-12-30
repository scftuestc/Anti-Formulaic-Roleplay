import { jsonModeLabels, snapshotAiRequestSettings } from '../diagnostics/fields.js';
import { describeAiOutputBudget } from './outputBudget.js';
import { canConstrainTargets } from './structuredOutput.js';
import { describeOpenRouterModel } from './openRouter.js';
import { normalizeAiSamplingSettings } from '../settings/defaults.js';
import { buildAiRequestParameters, getAiRewriteTransport } from './generation.js';
import { buildAiRewriteProxyBody } from './isolatedRequest.js';
import { getAiRequestSampling, parseAiRequestOptions } from './requestOptions.js';
import { getAiConnectionIssue } from './providers.js';
import { doubaoEndpointModel, doubaoEndpointModels, thinkingLabels } from './thinking.js';
import { normalizeCustomCapabilities } from './customCapabilities.js';
import { resolveCustomProfile } from './customProfile.js';
import { isQwenSite } from './qwen.js';

const samplingFields = {
    temperature: ['温度', 'temperature', 1], top_p: ['Top P', 'topP', 1], top_k: ['Top K', 'topK', 0],
    frequency_penalty: ['频率惩罚', 'frequencyPenalty', 0], presence_penalty: ['存在惩罚', 'presencePenalty', 0],
    repetition_penalty: ['重复惩罚', 'repetitionPenalty', 1],
};

const thinkingFields = new Set([
    'thinking', 'reasoning', 'reasoning.effort', 'reasoning_effort', 'enable_thinking', 'thinkingConfig',
    'generationConfig.thinkingConfig', 'output_config.effort',
]);

// Compare only known settings. Never echo arbitrary advanced names, values or parser errors.
function describeAdjustments(settings, { additional, excluded }, api, request, strict) {
    const notes = [], omitted = [], filtered = [], overrides = [];
    const sampling = normalizeAiSamplingSettings(settings);
    const caps = normalizeCustomCapabilities(settings);
    const endpoint = doubaoEndpointModel(settings);
    if (endpoint) notes.push('接入点按 ' + doubaoEndpointModels[endpoint] + ' 处理');
    const disabled = [];
    const profile = settings.providerId === 'custom' ? resolveCustomProfile(settings).id : settings.providerId;
    const nativeGoogle = ['makersuite', 'vertexai'].includes(api.source);
    const googleValue = key => nativeGoogle ? additional.generationConfig?.[key] ?? additional[key] : undefined;
    const googleExcluded = key => nativeGoogle && (excluded.includes(key) || excluded.includes('generationConfig.' + key));
    const extra = api.custom_include_body;
    for (const [field, [label, key, neutral]] of Object.entries(samplingFields)) {
        const advanced = googleValue(key) ?? additional[field];
        const before = advanced ?? sampling[key];
        const after = extra[field] ?? api[field];
        if (excluded.includes(field) || googleExcluded(key)) {
            omitted.push(label);
        } else if (caps?.[field] === 'omit') {
            disabled.push(label);
        } else if (after == null && (before !== neutral || advanced != null)) {
            if (profile === 'deepseek' && field === 'temperature') notes.push('思考模式下不发送温度');
            else filtered.push(label);
        } else if (Number.isFinite(before) && Number.isFinite(after) && before !== after) {
            notes.push(label + ' ' + before + ' → ' + after + '（模型范围）');
        } else if (Number.isFinite(advanced) && advanced !== sampling[key]) overrides.push(label);
    }
    if (caps?.thinking === 'omit') disabled.push('思考参数');
    if (disabled.length) notes.push('能力覆盖，未发送 ' + disabled.join('、'));
    if (isQwenSite(profile) && !excluded.includes('top_k') && (extra.top_k ?? api.top_k) > 100) {
        notes.push('Top K 超过 100，接口将停用该采样方式');
    }
    if (request.jsonMode === 'prompt' && settings.jsonMode !== 'prompt') {
        if (excluded.includes('response_format') || googleExcluded('responseMimeType')) {
            omitted.push(jsonModeLabels.json_object);
        } else if (additional.response_format?.type === 'text') overrides.push('返回格式');
        else if (isQwenSite(profile) || profile === 'qwen') notes.push('思考时改用提示词约束 JSON');
        else notes.push('当前模板或型号使用提示词约束 JSON');
    }
    const advancedBudget = additional.thinking_budget ?? additional.thinking?.budget_tokens ?? additional.reasoning?.max_tokens;
    if (request.thinkingMode === 'default' && excluded.some(name => thinkingFields.has(name))) {
        omitted.push('思考参数');
    } else if (Number.isSafeInteger(advancedBudget) && request.thinkingBudget === undefined) {
        if (request.thinkingMode === 'off') notes.push('关闭思考后不发送预算');
        else if (extra.reasoning?.effort || extra.reasoning_effort) notes.push('思考强度覆盖手填预算');
    }
    const advancedLimit = googleValue('maxOutputTokens') ?? additional.max_tokens;
    const limit = advancedLimit ?? sampling.maxTokens;
    const completion = additional.max_completion_tokens;
    const positive = Number.isSafeInteger(limit) && limit > 0;
    if (settings.providerId === 'custom' && settings.customTokenField === 'omit') {
        notes.push('按设置省略输出上限');
    } else if (request.requestMaxCompletionTokens > 0 && completion == null && positive) {
        notes.push('Max Tokens → Max Completion Tokens');
    } else if (profile === 'anthropic' && request.requestMaxTokens === 4096 && (!positive || excluded.includes('max_tokens'))) {
        notes.push('接口要求正数上限，已补入 Max Tokens 4096');
    } else {
        if (excluded.includes('max_tokens') || googleExcluded('maxOutputTokens')) omitted.push('Max Tokens');
        if (excluded.includes('max_completion_tokens')) omitted.push('Max Completion Tokens');
        if (Number.isSafeInteger(completion) && request.requestMaxCompletionTokens === completion) overrides.push('Max Completion Tokens');
    }
    if (Number.isSafeInteger(advancedLimit) && limit !== sampling.maxTokens
        && [request.requestMaxTokens, request.requestMaxCompletionTokens].includes(limit)) overrides.push('Max Tokens');
    if (omitted.length) notes.push('已排除 ' + omitted.join('、'));
    if (filtered.length) notes.push('模型限制，未发送 ' + filtered.join('、'));
    if (overrides.length) notes.push('高级参数覆盖 ' + overrides.join('、'));
    if (settings.providerId === 'openrouter') notes.push(describeOpenRouterModel(settings, request));
    if (strict) notes.push('严格约束 JSON，逐一匹配本次目标 ID'
        + (settings.providerId === 'openrouter' ? '，实际支持取决于路由端点' : ''));
    const budget = describeAiOutputBudget(settings, request);
    if (budget) notes.push(budget);
    return notes.join(' · ');
}

export function formatAiSamplingPreview(aiSettings = {}, { keepValuesTogether = false, includeAdjustments = false } = {}) {
    const issue = getAiConnectionIssue(aiSettings);
    if (issue) return issue;
    try {
        const options = parseAiRequestOptions(aiSettings);
        const api = buildAiRequestParameters(aiSettings, options);
        const request = snapshotAiRequestSettings(api, aiSettings);
        const strict = canConstrainTargets(api, aiSettings, options);
        // Claude has no JSON Object mode. A real target list activates its schema.
        if (strict && ['anthropic', 'custom'].includes(aiSettings.providerId)) request.jsonMode = 'json_schema';
        const { requestMaxTokens, requestMaxCompletionTokens, thinkingMode, thinkingBudget } = request;
        const parts = [];
        if (requestMaxCompletionTokens === undefined || typeof requestMaxTokens === 'number') {
            parts.push(`Max Tokens ${requestMaxTokens === 'unset' ? '接口默认' : requestMaxTokens ?? '请检查'}`);
        }
        if (requestMaxCompletionTokens !== undefined) parts.push(`Max Completion Tokens ${requestMaxCompletionTokens}`);
        // The quiet proxy drops neutral defaults before applying the additional body.
        const base = getAiRewriteTransport() === 'sillytavern-chat-completions-proxy'
            ? buildAiRewriteProxyBody({ custom_api: api, ordered_prompts: [] }) : api;
        for (const [field, value] of Object.entries(getAiRequestSampling(api, base))) {
            if (value !== undefined) parts.push(samplingFields[field][0] + ' ' + value);
        }
        parts.push(jsonModeLabels[request.jsonMode] ?? '高级参数指定格式');
        if (thinkingMode && thinkingMode !== 'default') parts.push('思考 ' + thinkingLabels[thinkingMode]);
        else if (thinkingBudget === undefined) parts.push('思考 未指定');
        if (thinkingBudget !== undefined) parts.push('思考预算 ' + thinkingBudget);
        // Keep each label, value and following separator together in narrow panels.
        const summary = keepValuesTogether ? parts.map(part => part.replaceAll(' ', '\u00a0')).join('\u00a0· ') : parts.join(' · ');
        const notes = includeAdjustments && describeAdjustments(aiSettings, options, api, request, strict);
        return notes ? summary + '\n' + notes : summary;
    } catch (error) {
        if (error instanceof RangeError) return error.message;
        return '无法预览，请检查高级请求参数。';
    }
}
