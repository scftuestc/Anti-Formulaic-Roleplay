// Profiles affect only the body of an OpenAI-compatible custom request.
// Match a copy of the model name. The address, credentials and wire ID never change.
import { glmJsonOutput } from './glm.js';
import { siliconFlowPromptOnly } from './siliconFlow.js';
import { supportsClaudeSchema } from './structuredOutput.js';
import { openRouterSupports } from './openRouter.js';
import { normalizeCustomCapabilities, withReasoningEffort } from './customCapabilities.js';

export const customProfiles = {
    raw: '通用（保留原参数）', auto: '按模型名匹配', openai: 'OpenAI', deepseek: 'DeepSeek',
    gemini: 'Gemini', anthropic: 'Claude', openrouter: 'OpenRouter', qwen: 'Qwen',
    moonshot: 'Kimi', minimax: 'MiniMax', zai: 'GLM',
    xai: 'Grok', volcengine: '豆包 Doubao', siliconflow: 'SiliconFlow',
};

export function customProfileId(settings) {
    const value = settings.customProfile;
    return settings.providerId === 'custom' && typeof value === 'string' && Object.hasOwn(customProfiles, value)
        ? value : 'raw';
}

export function customTokenField(settings) {
    return settings.providerId === 'custom' && ['max_tokens', 'max_completion_tokens', 'omit'].includes(settings.customTokenField)
        ? settings.customTokenField : 'auto';
}

// Exclude the unused spelling so the helper cannot reintroduce a main-chat limit.
export function applyCustomLimit(api, excluded, field) {
    const extra = api.custom_include_body;
    const value = extra[field] ?? api.max_tokens;
    delete extra.max_tokens;
    delete extra.max_completion_tokens;
    api.max_tokens = 'unset';
    for (const key of ['max_tokens', 'max_completion_tokens']) {
        if (key !== field || !Number.isSafeInteger(value) || value <= 0) excluded.add(key);
    }
    if (field === 'omit' || excluded.has(field)) return;
    if (field === 'max_tokens') api.max_tokens = value;
    else extra.max_completion_tokens = value;
}

export function resolveCustomProfile(settings) {
    let id = customProfileId(settings);
    const slug = String(settings.model || '').trim().toLowerCase();
    // SiliconFlow distinguishes service tiers by path, even for otherwise identical model names.
    const model = (id === 'siliconflow' ? slug : slug.split('/').at(-1)).split(':')[0];
    if (id === 'auto') {
        if (/^(?:gpt-|o\d+(?:-|$))/.test(model)) id = 'openai';
        else if (/^deepseek-/.test(model)) id = 'deepseek';
        else if (/^gemini-/.test(model)) id = 'gemini';
        else if (/^grok-/.test(model)) id = 'xai';
        else if (/^doubao-/.test(model)) id = 'volcengine';
        else if (/^claude-/.test(model)) id = 'anthropic';
        else if (/^kimi-k[23]/.test(model)) id = 'moonshot';
        else if (/^minimax-m\d/.test(model)) id = 'minimax';
        else if (/^glm-(?:[45]|z1)/.test(model)) id = 'zai';
        else if (/^qwen(?:[34]|-(?:flash|plus|max|turbo))/.test(model)) id = 'qwen';
        else id = 'raw';
    }
    return { id, model };
}

export function applyCustomThinking(extra, excluded, id, mode) {
    if (!mode || mode === 'default' || mode === 'off') return;
    const reasoning = extra.reasoning;
    for (const field of ['reasoning', 'reasoning_effort', 'thinking', 'enable_thinking']) delete extra[field];
    if (id === 'anthropic') return; // Budget depends on the final max_tokens.
    if (id === 'openrouter') {
        if (!excluded.has('reasoning') && !excluded.has('reasoning.effort')) extra.reasoning = withReasoningEffort(reasoning, mode);
        return;
    }
    if (id === 'deepseek') {
        if (excluded.has('thinking')) return;
        extra.thinking = { type: mode === 'none' ? 'disabled' : 'enabled' };
        if (mode === 'none') return;
    }
    if (!excluded.has('reasoning_effort')) extra.reasoning_effort = mode;
}

export function promptOnly(profile, model, settings) {
    if (normalizeCustomCapabilities(settings)?.json) return false;
    return (profile === 'anthropic' && (settings.providerId !== 'anthropic' || !supportsClaudeSchema(model)))
        || (profile === 'openrouter' && openRouterSupports(settings, 'response_format') === false
            && !openRouterSupports(settings, 'structured_outputs'))
        || profile === 'minimax' || (profile === 'zai' && !glmJsonOutput(model, settings))
        || (profile === 'siliconflow' && siliconFlowPromptOnly(model));
}
