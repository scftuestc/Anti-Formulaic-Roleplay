// These are SiliconFlow model IDs. Pro/ is part of the requested service tier.
export function siliconFlowPromptOnly(model) {
    return /\/DeepSeek-(?:R1(?:-|$)|V3$)/i.test(model);
}

export function siliconFlowThinking(model) {
    const effort = /^(?:Pro\/deepseek-ai\/DeepSeek-V4(?:-Pro)?|deepseek-ai\/DeepSeek-V4-Flash|Pro\/zai-org\/GLM-5\.2)$/i.test(model);
    const toggle = effort || (/\/(?:Qwen3|GLM-4\.[567]|GLM-5(?:\.1)?|DeepSeek-V3\.[12]|Kimi-K2\.5)(?:-|$)/i.test(model)
        && !/-(?:Instruct|Thinking)(?:-|$)/i.test(model));
    const modes = ['default'];
    if (toggle) modes.push('none', 'enabled');
    if (effort) modes.push('high', 'max');
    const help = effort ? '选择高或最高会替换手填的思考预算。'
        : '支持思考预算的模型可在高级参数中设置 thinking_budget（128 到 32768），与正文上限分开。';
    return { modes, help: help + (siliconFlowPromptOnly(model) ? '使用提示词约束 JSON。' : '') };
}

export function applySiliconFlowOptions(api, excluded, { thinkingMode }, model) {
    const extra = api.custom_include_body;
    const unsupported = ['thinking', 'reasoning', 'max_completion_tokens', 'presence_penalty', 'repetition_penalty'];
    const { modes } = siliconFlowThinking(model);
    if (thinkingMode !== 'default' && !excluded.has('enable_thinking')) {
        extra.enable_thinking = thinkingMode !== 'none';
    }
    if (!modes.includes('high') || thinkingMode === 'enabled' || thinkingMode === 'none' || extra.enable_thinking === false) {
        unsupported.push('reasoning_effort');
    } else if (thinkingMode !== 'default' && !excluded.has('reasoning_effort')) {
        extra.reasoning_effort = thinkingMode;
    }
    if (thinkingMode === 'none' || extra.enable_thinking === false || ['high', 'max'].includes(thinkingMode)
        || (extra.reasoning_effort && !unsupported.includes('reasoning_effort'))) {
        unsupported.push('thinking_budget');
    } else if (Object.hasOwn(extra, 'thinking_budget') && (!Number.isInteger(extra.thinking_budget)
        || extra.thinking_budget < 128 || extra.thinking_budget > 32768)) {
        throw new RangeError('硅基流动的 thinking_budget 须为 128 到 32768 的整数。');
    }
    const sampling = Object.hasOwn(extra, 'top_k') ? extra : api;
    if (Number.isSafeInteger(sampling.top_k) && sampling.top_k > 0) sampling.top_k = Math.min(100, sampling.top_k);
    else unsupported.push('top_k');
    return unsupported;
}
