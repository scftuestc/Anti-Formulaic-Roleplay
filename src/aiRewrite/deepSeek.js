// Only the official template uses this policy. Luker translates reasoning_effort
// into the two upstream fields, while the custom transport must supply both itself.
import { getDeepSeekModes } from './providers.js';

export function applyDeepSeekOptions(api, settings, native) {
    const { thinkingMode, jsonMode } = getDeepSeekModes(settings);
    const thinking = thinkingMode !== 'off';
    const extra = api.custom_include_body;
    const excluded = new Set(api.custom_exclude_body);
    for (const field of ['model', 'messages', 'stream', 'thinking', 'reasoning_effort', 'response_format']) {
        delete extra[field];
        excluded.delete(field);
    }
    if (jsonMode === 'json_object') extra.response_format = { type: 'json_object' };
    if (native) {
        api.source = 'deepseek';
        api.reasoning_effort = thinkingMode;
    } else {
        extra.thinking = { type: thinking ? 'enabled' : 'disabled' };
        if (thinking) extra.reasoning_effort = thinkingMode;
    }

    const unsupported = ['top_k', 'repetition_penalty', 'frequency_penalty', 'presence_penalty', 'max_completion_tokens'];
    if (thinking) unsupported.push('temperature', 'logprobs', 'top_logprobs', 'tool_choice');
    if (api.model.includes('flash') && thinking) {
        api.top_p = Math.min(1, Math.max(0.95, extra.top_p ?? api.top_p));
        delete extra.top_p;
    } else if (thinking || api.model.includes('flash')) {
        unsupported.push('top_p');
    }
    for (const field of unsupported) {
        delete extra[field];
        delete api[field];
        // The helper may fill in sampling defaults for missing fields.
        if (!native) excluded.add(field);
    }
    if (excluded.size) api.custom_exclude_body = [...excluded];
    else delete api.custom_exclude_body;
}
