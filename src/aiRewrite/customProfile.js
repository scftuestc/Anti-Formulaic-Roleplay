// Profiles affect only the body of an OpenAI-compatible custom request.
// Match a copy of the model name. The address, credentials and wire ID never change.
import { isRecord } from '../util/primitives.js';

export const customProfiles = {
    raw: '通用（保留原参数）', auto: '按模型名匹配', openai: 'OpenAI', deepseek: 'DeepSeek',
    gemini: 'Gemini', anthropic: 'Claude', openrouter: 'OpenRouter', qwen: 'Qwen',
};

export function customProfileId(settings) {
    const value = settings.customProfile;
    return settings.providerId === 'custom' && typeof value === 'string' && Object.hasOwn(customProfiles, value)
        ? value : 'raw';
}

export function resolveCustomProfile(settings) {
    const model = String(settings.model || '').trim().split('/').at(-1).split(':')[0].toLowerCase();
    let id = customProfileId(settings);
    if (id === 'auto') {
        if (/^(?:gpt-|o\d+(?:-|$))/.test(model)) id = 'openai';
        else if (/^deepseek-/.test(model)) id = 'deepseek';
        else if (/^gemini-/.test(model)) id = 'gemini';
        else if (/^claude-/.test(model)) id = 'anthropic';
        else if (/^qwen(?:3|-(?:flash|plus|max))/.test(model)) id = 'qwen';
        else id = 'raw';
    }
    return { id, model };
}

export function applyCustomThinking(extra, excluded, id, mode) {
    if (!mode || mode === 'default' || mode === 'off') return;
    const reasoning = isRecord(extra.reasoning) ? { ...extra.reasoning } : {};
    for (const field of ['reasoning', 'reasoning_effort', 'thinking', 'enable_thinking']) delete extra[field];
    if (id === 'anthropic') return; // Budget depends on the final max_tokens.
    if (id === 'openrouter') {
        delete reasoning.max_tokens;
        delete reasoning.enabled;
        if (!excluded.has('reasoning') && !excluded.has('reasoning.effort')) extra.reasoning = { ...reasoning, effort: mode };
        return;
    }
    if (id === 'qwen') {
        if (!excluded.has('enable_thinking')) extra.enable_thinking = mode === 'enabled';
        return;
    }
    if (id === 'deepseek') {
        if (excluded.has('thinking')) return;
        extra.thinking = { type: mode === 'none' ? 'disabled' : 'enabled' };
        if (mode === 'none') return;
    }
    if (!excluded.has('reasoning_effort')) extra.reasoning_effort = mode;
}
