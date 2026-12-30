// GLM uses Chat Completions on both sites. Model capabilities also apply to custom gateways.
const glm52 = /^glm-5\.2(?:-|$)/i;

export function glmJsonOutput(model, settings = {}) {
    if (/^glm-5\.(?:4|3(?:-flash)?)$/i.test(model)) return true;
    const domestic = settings.providerId === 'zai' && (!settings.baseUrl || String(settings.baseUrl).trim().startsWith('https://open.bigmodel.cn/'));
    return domestic && /^glm-5\.3-flashx(?:-legal)?$/i.test(model);
}

export function glmThinking(model) {
    if (/^glm-5\.[34](?:-|$)/i.test(model)) {
        return { modes: ['default', 'low', 'high', 'max'], help: '此型号始终思考，可调整推理强度。' };
    }
    if (glm52.test(model)) {
        return { modes: ['default', 'none', 'enabled', 'high', 'max'], help: '可关闭思考或选择强度。「开启」由接口决定强度。使用提示词约束 JSON。' };
    }
    if (/^glm-(?:4\.[567]|5(?:\.1)?)v?(?:-|$)/i.test(model)) {
        return { modes: ['default', 'none', 'enabled'], help: '此型号可开关思考，使用提示词约束 JSON。' };
    }
    return { modes: ['default'], help: '沿用接口默认思考设置，使用提示词约束 JSON。' };
}

// Show what 5.2 does with effort aliases without rewriting the advanced request body.
export function glmThinkingPreview(model, effort, mode) {
    if (!glm52.test(model)) return mode;
    if (effort === 'none' || effort === 'minimal') return 'off';
    if (effort === 'low' || effort === 'medium') return 'high';
    if (effort === 'xhigh') return 'max';
    return mode;
}

export function applyGlmOptions(api, excluded, { thinkingMode }, model, custom) {
    const extra = api.custom_include_body;
    const unsupported = ['top_k', 'repetition_penalty', 'frequency_penalty', 'presence_penalty', 'max_completion_tokens',
        'enable_thinking', 'reasoning', 'thinking_budget'];
    if (!custom && !['json_object', 'text'].includes(extra.response_format?.type)) unsupported.push('response_format');
    const { modes } = glmThinking(model);
    const toggle = modes.includes('enabled');
    if (toggle) {
        if (thinkingMode !== 'default' && !excluded.has('thinking')) {
            extra.thinking = { type: thinkingMode === 'none' ? 'disabled' : 'enabled' };
        }
    } else unsupported.push('thinking');
    if (!modes.includes('high') || thinkingMode === 'none' || thinkingMode === 'enabled'
        || (toggle && extra.thinking?.type === 'disabled')) {
        unsupported.push('reasoning_effort');
    } else if (thinkingMode !== 'default' && !excluded.has('reasoning_effort')) {
        extra.reasoning_effort = thinkingMode;
    } else if (!toggle && !modes.slice(1).includes(extra.reasoning_effort)) {
        // 5.2 accepts aliases such as medium and xhigh. Newer models reject them.
        unsupported.push('reasoning_effort');
    }
    if (extra.do_sample === false) return [...unsupported, 'temperature', 'top_p'];
    for (const [field, min] of [['temperature', 0], ['top_p', 0.01]]) {
        const target = Object.hasOwn(extra, field) ? extra : api;
        const value = target[field];
        if (Number.isFinite(value)) target[field] = Math.min(1, Math.max(min, Math.round(value * 100) / 100));
        else unsupported.push(field);
    }
    return unsupported;
}
