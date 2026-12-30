// A custom gateway may support a different subset of the matched model's parameters.
// Persist only explicit choices. No arbitrary field names, URL or credentials belong here.
import { isRecord } from '../util/primitives.js';

const sampling = { send: '发送', omit: '不发送' };
export const capabilityChoices = {
    temperature: sampling, top_p: sampling, top_k: sampling,
    frequency_penalty: sampling, presence_penalty: sampling, repetition_penalty: sampling,
    thinking: { omit: '不发送', reasoning_effort: 'reasoning_effort', reasoning: 'reasoning.effort',
        thinking: 'thinking.type', enable_thinking: 'enable_thinking' },
    json: { json_object: 'JSON Object', json_schema: 'JSON Schema（严格）' },
    budget: { shared: '思考与正文共用', separate: '思考与正文独立' },
};

export function normalizeCustomCapabilities(settings) {
    const input = settings.customCapabilities;
    if (settings.providerId !== 'custom' || !isRecord(input)) return null;
    const result = {};
    for (const [key, choices] of Object.entries(capabilityChoices)) {
        if (Object.hasOwn(input, key) && typeof input[key] === 'string' && Object.hasOwn(choices, input[key])) result[key] = input[key];
    }
    return Object.keys(result).length ? result : null;
}

export function customThinkingOptions(field) {
    if (field === 'omit') return { modes: ['default'], help: '按能力覆盖设置，不发送思考参数。' };
    const toggle = field === 'thinking' || field === 'enable_thinking';
    const modes = toggle ? ['default', 'none', 'enabled'] : ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    return { modes, help: '通过 ' + capabilityChoices.thinking[field] + ' 调整思考。可用档位取决于网关。' };
}

export function withReasoningEffort(input, effort) {
    const reasoning = isRecord(input) ? { ...input } : {};
    delete reasoning.max_tokens;
    delete reasoning.enabled;
    return { ...reasoning, effort };
}

function removeNestedFields(object, key, fields) {
    if (!isRecord(object[key])) return;
    const copy = { ...object[key] };
    for (const name of fields) delete copy[name];
    if (Object.keys(copy).length) object[key] = copy;
    else delete object[key];
}

// Resolve the switch before sampling/format checks, then write the requested spelling
// after the matched profile has finished excluding its own unsupported fields.
export function prepareCustomThinking(extra, excluded, field, mode) {
    const omitted = excluded.has(field) || (field === 'reasoning' && excluded.has('reasoning.effort'))
        || (field === 'thinking' && excluded.has('thinking.type'));
    let value = extra[field];
    for (const key of ['thinking', 'reasoning', 'reasoning_effort', 'enable_thinking', 'thinking_budget',
        'include_reasoning', 'thinking_config', 'thinkingConfig', 'thinking_level']) {
        delete extra[key];
        excluded.add(key);
    }
    removeNestedFields(extra, 'output_config', ['effort']);
    removeNestedFields(extra, 'generationConfig', ['thinkingConfig', 'thinking_config']);
    if (isRecord(extra.extra_body?.google)) {
        const body = { ...extra.extra_body };
        removeNestedFields(body, 'google', ['thinking_config', 'thinkingConfig']);
        if (Object.keys(body).length) extra.extra_body = body;
        else delete extra.extra_body;
    }
    if (field === 'omit' || omitted) return;
    if (mode !== 'default') {
        if (field === 'thinking') value = { type: mode === 'none' ? 'disabled' : 'enabled' };
        else if (field === 'enable_thinking') value = mode !== 'none';
        else if (field === 'reasoning') value = withReasoningEffort(value, mode);
        else value = mode;
    }
    if (value === undefined) return;
    const enabled = value !== false && value !== 'none' && value?.type !== 'disabled'
        && value?.effort !== 'none' && value?.enabled !== false;
    return { field, value, enabled };
}

// Apply after template filtering. Only undo automatic exclusions, never user exclusions.
export function applyCustomCapabilities(api, excluded, caps, original, { gatewayThinking, jsonMode }) {
    const extra = api.custom_include_body;
    const omitted = api.custom_exclude_body ?? [];
    for (const [field, choice] of Object.entries(caps)) {
        if (capabilityChoices[field] !== sampling) continue;
        delete extra[field];
        delete api[field];
        const value = original[field];
        if (choice === 'send' && !omitted.includes(field) && Number.isFinite(value)) {
            // Even neutral values must survive quiet proxy and helper defaults.
            excluded.delete(field);
            extra[field] = value;
        } else excluded.add(field);
    }
    if (gatewayThinking) {
        excluded.delete(gatewayThinking.field);
        extra[gatewayThinking.field] = gatewayThinking.value;
    }
    if (caps.json && jsonMode !== 'prompt' && !omitted.includes('response_format')) {
        excluded.delete('response_format');
        extra.response_format = original.response_format;
    }
}
