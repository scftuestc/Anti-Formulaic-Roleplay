/** Owns template and opt-in custom parameter filtering before preview, batching and generation. */
import { getAiProvider, getAiProviderModes } from './providers.js';
import { applyDeepSeekOptions, filterDeepSeekSampling } from './deepSeek.js';
import { applyCustomLimit, applyCustomThinking, promptOnly, resolveCustomProfile } from './customProfile.js';
import { applyClaudeThinking, doubaoEndpointModel, doubaoThinking, grokThinking, kimiThinking, miniMaxThinking } from './thinking.js';
import { isRecord } from '../util/primitives.js';
import { applyQwenOptions } from './qwen.js';
import { applyGeminiThinking } from './geminiThinking.js';
import { applyGlmOptions } from './glm.js';
import { applySiliconFlowOptions } from './siliconFlow.js';
import { unsupportedOpenRouterFields } from './openRouter.js';
import { applyCustomCapabilities, normalizeCustomCapabilities, prepareCustomThinking } from './customCapabilities.js';

function applyOpenAiLimit(api, excluded) {
    const extra = api.custom_include_body;
    const limit = extra.max_completion_tokens ?? (excluded.has('max_tokens') ? null : extra.max_tokens ?? api.max_tokens);
    delete extra.max_completion_tokens;
    if (!excluded.has('max_completion_tokens') && Number.isSafeInteger(limit) && limit > 0) {
        // TavernHelper exposes only max_tokens. Supply the new field via its additional body.
        if (api.source === 'custom') extra.max_completion_tokens = limit;
        else api.max_completion_tokens = limit;
    }
}

function applyOpenAiOptions(api, excluded, { customTokenField, thinkingMode, gatewayThinking }, model) {
    const extra = api.custom_include_body;
    applyCustomThinking(extra, excluded, 'openai', thinkingMode);
    const unsupported = ['top_k', 'repetition_penalty', 'thinking'];
    if (customTokenField === 'auto') {
        applyOpenAiLimit(api, excluded);
        unsupported.push('max_tokens');
    }
    if (/^(?:o\d+|gpt-(?:[5-9]|\d{2,}))(?:[.-]|$)/i.test(model)) {
        unsupported.push('frequency_penalty', 'presence_penalty', 'stop', 'logit_bias', 'logprobs', 'top_logprobs');
        if (!((gatewayThinking?.enabled === false || extra.reasoning_effort === 'none') && /^gpt-5\.[1-4](?:-|$)/i.test(model))) {
            unsupported.push('temperature', 'top_p');
        }
    }
    if ((extra.top_p ?? api.top_p) <= 0) unsupported.push('top_p');
    return unsupported;
}

function applyGeminiOptions(api, excluded, modes, model) {
    const extra = api.custom_include_body;
    const unsupported = ['repetition_penalty', 'frequency_penalty', 'presence_penalty', 'max_completion_tokens', 'thinking'];
    const noSampling = /^gemini-(?:[4-9]|\d{2,}|3\.(?:[5-9]|\d{2,})-flash)/i.test(model);
    if (noSampling) unsupported.push('temperature', 'top_p', 'top_k');
    if (api.source === 'custom' || api.source === 'openai') {
        unsupported.push('top_k', 'generationConfig', 'responseMimeType');
        return unsupported;
    }

    // Luker maps these fields into generationConfig. Do not send Chat Completions
    // fields as siblings of contents, or let nested overrides bypass exclusions.
    const omitted = name => excluded.has(name) || excluded.has('generationConfig.' + name);
    if (extra.response_format?.type === 'json_object' && !omitted('responseMimeType')) {
        api.responseMimeType = 'application/json';
    }
    delete extra.response_format;
    delete extra.responseMimeType;
    const config = isRecord(extra.generationConfig) ? { ...extra.generationConfig } : {};
    delete extra.generationConfig;
    excluded.delete('generationConfig');
    const fields = { temperature: 'temperature', top_p: 'topP', top_k: 'topK', max_tokens: 'maxOutputTokens', seed: 'seed', stop: 'stopSequences' };
    for (const [key, name] of Object.entries(fields)) {
        const value = config[name] ?? extra[name] ?? extra[key];
        if (omitted(name)) excluded.add(key);
        if (value !== undefined && !excluded.has(key)) api[key] = value;
        delete extra[key];
        delete extra[name];
        delete config[name];
    }
    for (const name of ['candidateCount', 'responseMimeType', 'frequencyPenalty', 'presencePenalty']) delete config[name];
    for (const name of Object.keys(config)) {
        if (omitted(name)) delete config[name];
    }
    if (Object.keys(config).length) extra.generationConfig = config;
    if (!config.thinkingConfig && extra.reasoning_effort) {
        api.reasoning_effort = extra.reasoning_effort === 'none' ? 'off' : extra.reasoning_effort;
    }
    delete extra.reasoning_effort;
    return unsupported;
}

function applyAnthropicOptions(api, excluded, { thinkingMode, customTokenField }, model) {
    const extra = api.custom_include_body;
    // Messages requires a positive max_tokens even when the profile uses 0 (API default).
    if (customTokenField === 'auto') {
        const limit = excluded.has('max_tokens') ? null : extra.max_tokens ?? api.max_tokens;
        api.max_tokens = Number.isSafeInteger(limit) && limit > 0 ? limit : 4096;
        delete extra.max_tokens;
        delete extra.max_completion_tokens;
        excluded.delete('max_tokens');
    }
    applyClaudeThinking(api, excluded, thinkingMode, model);
    if (excluded.has('output_config.format') && isRecord(extra.output_config)) {
        const output = { ...extra.output_config };
        delete output.format;
        if (Object.keys(output).length) extra.output_config = output;
        else delete extra.output_config;
    }
    const unsupported = ['top_k', 'repetition_penalty', 'frequency_penalty', 'presence_penalty',
        'max_completion_tokens', 'reasoning_effort', 'generationConfig'];
    if (api.source !== 'custom' || extra.response_format?.type !== 'json_schema' || extra.response_format.json_schema?.strict !== true) {
        unsupported.push('response_format');
    }
    // Recent Claude families reject sampling. Older models accept temperature OR top_p.
    const supportsSampling = /^claude-(?:3|(?:haiku|sonnet|opus)-4(?![.-][7-9](?:-|$)))/i.test(model);
    if (!supportsSampling || (extra.thinking && extra.thinking.type !== 'disabled')) {
        unsupported.push('temperature', 'top_p');
    } else if (!excluded.has('temperature') && (extra.temperature ?? api.temperature) !== 1) {
        api.temperature = Math.min(1, Math.max(0, extra.temperature ?? api.temperature));
        delete extra.temperature;
        unsupported.push('top_p');
    } else {
        unsupported.push('temperature');
    }
    return unsupported;
}

function applyChatThinking(api, excluded, thinkingMode, modes, enabledType) {
    const extra = api.custom_include_body;
    const unsupported = ['top_k', 'repetition_penalty', 'enable_thinking', 'reasoning', 'thinking_budget'];
    if (modes.includes('enabled')) {
        unsupported.push('reasoning_effort');
        if (thinkingMode !== 'default' && !excluded.has('thinking')) {
            extra.thinking = { type: thinkingMode === 'none' ? 'disabled' : enabledType };
        }
    } else {
        unsupported.push('thinking');
        if (!modes.includes('low')) unsupported.push('reasoning_effort');
        else if (thinkingMode !== 'default' && !excluded.has('reasoning_effort')) extra.reasoning_effort = thinkingMode;
        else if (!modes.slice(1).includes(extra.reasoning_effort)) delete extra.reasoning_effort;
    }
    return unsupported;
}

const fixedSampling = ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty'];

function applyMiniMaxOptions(api, excluded, { thinkingMode, customTokenField }, model) {
    const unsupported = applyChatThinking(api, excluded, thinkingMode, miniMaxThinking(model).modes, 'adaptive');
    if (/^minimax-m2(?:[.-]|$)/i.test(model)) {
        // Legacy M2 can otherwise mix <think> blocks into the visible JSON.
        if (!excluded.has('reasoning_split')) api.custom_include_body.reasoning_split = true;
        unsupported.push('max_completion_tokens');
    } else if (customTokenField === 'auto') {
        applyOpenAiLimit(api, excluded);
        unsupported.push('max_tokens');
    }
    return [...unsupported, ...fixedSampling, 'response_format'];
}

function unusedTokenLimit(extra) {
    return Number.isSafeInteger(extra.max_completion_tokens) && extra.max_completion_tokens > 0
        ? 'max_tokens' : 'max_completion_tokens';
}

function applyOpenRouterOptions(api, excluded, { thinkingMode }, _model, custom) {
    const extra = api.custom_include_body;
    applyCustomThinking(extra, excluded, 'openrouter', thinkingMode);
    if (custom) return [];
    const unsupported = ['thinking', 'enable_thinking', 'thinking_budget', unusedTokenLimit(extra)];
    if (extra.reasoning || thinkingMode !== 'default') unsupported.push('reasoning_effort', 'include_reasoning');
    return unsupported;
}

function applyDoubaoOptions(api, excluded, { thinkingMode }, model) {
    const extra = api.custom_include_body;
    const unsupported = ['top_k', 'repetition_penalty', 'enable_thinking', 'thinking_budget', 'reasoning'];
    if (/^(?:ep-|doubao-seed-(?:2|evolving|character))/i.test(model)) unsupported.push('presence_penalty', 'frequency_penalty');
    if (/^doubao-seed-(?:2[.-]2-turbo|2[.-]0-pro)(?:-|$)/i.test(model)) unsupported.push('temperature', 'top_p');
    // Ark distinguishes an answer limit from a total limit (answer + thinking).
    unsupported.push(unusedTokenLimit(extra));
    const { modes } = doubaoThinking(model);
    if (!modes.includes('enabled')) unsupported.push('thinking', 'reasoning_effort');
    else if (thinkingMode === 'none' || thinkingMode === 'enabled') {
        unsupported.push('reasoning_effort');
        if (!excluded.has('thinking')) extra.thinking = { type: thinkingMode === 'none' ? 'disabled' : 'enabled' };
    } else if (thinkingMode !== 'default') {
        unsupported.push('thinking');
        if (!excluded.has('reasoning_effort')) extra.reasoning_effort = thinkingMode;
    } else if (extra.thinking?.type === 'disabled' || (!/^ep-/i.test(model)
        && !modes.slice(3).includes(extra.reasoning_effort)
        && !(extra.reasoning_effort === 'minimal' && /^doubao-seed-2[.-]0-/i.test(model)))) {
        unsupported.push('reasoning_effort');
    }
    return unsupported;
}

function applyGrokOptions(api, excluded, { thinkingMode }, model) {
    const unsupported = applyChatThinking(api, excluded, thinkingMode, grokThinking(model).modes);
    // The native dispatcher may infer an effort even when no override was requested.
    if (api.source === 'xai' && (!api.custom_include_body.reasoning_effort || unsupported.includes('reasoning_effort'))) {
        excluded.add('reasoning_effort');
    }
    return [...unsupported, 'frequency_penalty', 'presence_penalty', 'stop', 'max_completion_tokens'];
}

function applyKimiOptions(api, excluded, { thinkingMode }, model, custom) {
    const { modes, totalLimit } = kimiThinking(model);
    const unsupported = applyChatThinking(api, excluded, thinkingMode, modes, 'enabled');
    if (!custom && totalLimit) {
        applyOpenAiLimit(api, excluded);
        unsupported.push('max_tokens');
        if ((api.max_completion_tokens ?? api.custom_include_body.max_completion_tokens) > 1048576) {
            throw new RangeError('Kimi K3 的输出上限不得超过 1048576 个令牌。');
        }
    } else unsupported.push('max_completion_tokens');
    if (/^kimi-k(?:3|2\.[567])/i.test(model)) unsupported.push(...fixedSampling);
    // Luker can supply native Moonshot thinking fields even when the input omitted them.
    if (api.source === 'moonshot') {
        for (const field of ['thinking', 'reasoning_effort']) {
            if (unsupported.includes(field) || !Object.hasOwn(api.custom_include_body, field)) excluded.add(field);
        }
    }
    return unsupported;
}

function applyQwenSiteOptions(api, excluded, modes, model) {
    const unsupported = applyQwenOptions(api, excluded, modes, model);
    if (/^qwen(?:4-(?:max|35b-a3b)|3\.[78]-max|3\.[5-8]-(?:flash|plus))(?:-|$)/i.test(model)) {
        applyOpenAiLimit(api, excluded);
        unsupported.push('max_tokens');
    } else unsupported.push('max_completion_tokens');
    return unsupported;
}

const policies = {
    deepseek: applyDeepSeekOptions,
    openai: applyOpenAiOptions,
    openrouter: applyOpenRouterOptions,
    siliconflow: applySiliconFlowOptions,
    xai: applyGrokOptions,
    volcengine: applyDoubaoOptions,
    gemini: applyGeminiOptions,
    vertexai: applyGeminiOptions,
    anthropic: applyAnthropicOptions,
    moonshot: applyKimiOptions,
    minimax: applyMiniMaxOptions,
    zai: applyGlmOptions,
    qwen: applyQwenOptions,
    bailian: applyQwenSiteOptions,
    qwencloud: applyQwenSiteOptions,
};

export function applyProviderOptions(api, settings, native) {
    const provider = getAiProvider(settings.providerId);
    const custom = provider.id === 'custom';
    const modes = { ...getAiProviderModes(settings), providerId: provider.id };
    const caps = normalizeCustomCapabilities(settings);
    const profile = custom ? resolveCustomProfile(settings) : provider;
    const model = custom ? profile.model : doubaoEndpointModel(settings) || api.model;
    if (custom && !caps && profile.id === 'raw' && modes.jsonMode !== 'prompt' && modes.customTokenField === 'auto'
        && ['off', 'default'].includes(modes.thinkingMode)) return;
    const vertexChat = provider.id === 'vertexai' && settings.vertexAuth !== 'express';
    if (native && provider.lukerSource) api.source = vertexChat ? 'openai' : provider.lukerSource;
    const excluded = new Set(api.custom_exclude_body);
    const extra = api.custom_include_body;
    const original = caps && { repetition_penalty: 1, ...api, ...extra };
    if (caps?.thinking) {
        modes.gatewayThinking = prepareCustomThinking(extra, excluded, caps.thinking, modes.thinkingMode);
        modes.thinkingMode = 'default';
    }
    for (const field of ['model', 'messages', 'contents', 'stream', 'n']) {
        delete extra[field];
        excluded.delete(field);
    }
    if (modes.jsonMode === 'prompt' || promptOnly(profile.id, model, settings)) {
        delete extra.response_format;
        if (api.source === 'custom') excluded.add('response_format');
    }
    if (profile.id === 'gemini' || profile.id === 'vertexai') applyGeminiThinking(api, excluded, modes.thinkingMode, vertexChat);
    if (custom && ['raw', 'deepseek', 'anthropic'].includes(profile.id)) {
        applyCustomThinking(extra, excluded, profile.id, modes.thinkingMode);
    }
    if (custom && profile.id === 'anthropic' && modes.customTokenField === 'auto' && excluded.has('max_tokens')) {
        modes.customTokenField = 'omit';
    }
    if (modes.customTokenField !== 'auto') applyCustomLimit(api, excluded, modes.customTokenField);
    const unsupported = custom && profile.id === 'deepseek'
        ? filterDeepSeekSampling(api, modes.gatewayThinking?.enabled ?? (extra.thinking?.type !== 'disabled'), model)
        : policies[profile.id]?.(api, excluded, modes, model, custom) ?? [];
    if (provider.id === 'openrouter') unsupported.push(...unsupportedOpenRouterFields(settings));
    if (vertexChat) api.model = 'google/' + api.model;
    if (excluded.has('max_tokens')) api.max_tokens = 'unset';
    for (const field of unsupported) {
        if (field === modes.customTokenField) continue;
        delete extra[field];
        delete api[field];
        // Missing fields can inherit the main chat's sampling defaults in TavernHelper.
        if (api.source === 'custom') excluded.add(field);
    }
    if (caps) applyCustomCapabilities(api, excluded, caps, original, modes);
    if (excluded.size) api.custom_exclude_body = [...excluded];
    else delete api.custom_exclude_body;
}
