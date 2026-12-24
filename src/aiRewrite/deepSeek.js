// Only the official template uses this policy. Luker translates reasoning_effort
// into the two upstream fields, while the custom transport must supply both itself.
export function applyDeepSeekOptions(api, excluded, { thinkingMode, jsonMode }) {
    const thinking = thinkingMode !== 'off';
    const extra = api.custom_include_body;
    for (const field of ['thinking', 'reasoning_effort', 'response_format']) {
        delete extra[field];
        excluded.delete(field);
    }
    if (jsonMode === 'json_object') extra.response_format = { type: 'json_object' };
    if (api.source === 'deepseek') {
        api.reasoning_effort = thinkingMode;
    } else {
        extra.thinking = { type: thinking ? 'enabled' : 'disabled' };
        if (thinking) extra.reasoning_effort = thinkingMode;
    }

    return filterDeepSeekSampling(api, thinking);
}

export function filterDeepSeekSampling(api, thinking, model = api.model) {
    const extra = api.custom_include_body;
    const unsupported = ['top_k', 'repetition_penalty', 'frequency_penalty', 'presence_penalty', 'max_completion_tokens'];
    if (thinking) unsupported.push('temperature', 'logprobs', 'top_logprobs', 'tool_choice');
    const topP = extra.top_p ?? api.top_p;
    if (model.includes('flash') && thinking && Number.isFinite(topP)) {
        api.top_p = Math.min(1, Math.max(0.95, topP));
        delete extra.top_p;
    } else if (thinking || model.includes('flash') || !Number.isFinite(topP) || topP <= 0 || topP > 1) {
        unsupported.push('top_p');
    }
    return unsupported;
}
