/** Owns official template parameter filtering before preview, batching and generation. */
import { getAiProvider, getAiProviderModes } from './providers.js';
import { applyDeepSeekOptions } from './deepSeek.js';

function applyOpenAiOptions(api, excluded) {
    const extra = api.custom_include_body;
    const limit = extra.max_completion_tokens ?? (excluded.has('max_tokens') ? null : extra.max_tokens ?? api.max_tokens);
    delete extra.max_completion_tokens;
    if (!excluded.has('max_completion_tokens') && Number.isSafeInteger(limit) && limit > 0) {
        // TavernHelper exposes only max_tokens. Supply the new field via its additional body.
        if (api.source === 'custom') extra.max_completion_tokens = limit;
        else api.max_completion_tokens = limit;
    }
    const unsupported = ['max_tokens', 'top_k', 'repetition_penalty', 'thinking'];
    if (/^(?:o\d+|gpt-(?:[5-9]|\d{2,}))(?:[.-]|$)/i.test(api.model)) {
        unsupported.push('frequency_penalty', 'presence_penalty', 'stop', 'logit_bias', 'logprobs', 'top_logprobs');
        if (!(extra.reasoning_effort === 'none' && /^gpt-5\.[1-4](?:-|$)/i.test(api.model))) {
            unsupported.push('temperature', 'top_p');
        }
    }
    if ((extra.top_p ?? api.top_p) <= 0) unsupported.push('top_p');
    return unsupported;
}

const policies = {
    deepseek: applyDeepSeekOptions,
    openai: applyOpenAiOptions,
};

export function applyProviderOptions(api, settings, native) {
    const provider = getAiProvider(settings.providerId);
    if (provider.id === 'custom' || !provider.canGenerate) return;
    if (native) api.source = provider.lukerSource;
    const excluded = new Set(api.custom_exclude_body);
    const extra = api.custom_include_body;
    for (const field of ['model', 'messages', 'contents', 'stream', 'n']) {
        delete extra[field];
        excluded.delete(field);
    }
    const modes = getAiProviderModes(settings);
    if (modes.jsonMode === 'prompt') {
        delete extra.response_format;
        if (!native) excluded.add('response_format');
    }
    const unsupported = policies[provider.id](api, excluded, modes);
    if (excluded.has('max_tokens')) api.max_tokens = 'unset';
    for (const field of unsupported) {
        delete extra[field];
        delete api[field];
        // Missing fields can inherit the main chat's sampling defaults in TavernHelper.
        if (!native) excluded.add(field);
    }
    if (excluded.size) api.custom_exclude_body = [...excluded];
    else delete api.custom_exclude_body;
}
