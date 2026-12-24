// Provider templates own endpoints and protocol capabilities. User API presets own credentials.
export const aiProviders = {
    custom: {
        id: 'custom', label: '自定义', baseUrl: '', protocol: 'OpenAI 兼容 · 对话补全', canGenerate: true,
    },
    deepseek: {
        id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', lukerSource: 'deepseek',
        protocol: 'OpenAI 兼容 · 对话补全', jsonOutput: true, canGenerate: true,
    },
    openai: {
        id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', lukerSource: 'openai',
        protocol: 'OpenAI · 对话补全', jsonOutput: true, canGenerate: true,
    },
    gemini: {
        id: 'gemini', label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com', lukerSource: 'makersuite',
        compatibleUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        protocol: 'Gemini · generateContent', canGenerate: false,
    },
    anthropic: {
        id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', lukerSource: 'claude',
        protocol: 'Anthropic · Messages', canGenerate: false,
    },
};

export function getAiProvider(providerId) {
    return typeof providerId === 'string' && Object.hasOwn(aiProviders, providerId)
        ? aiProviders[providerId] : aiProviders.custom;
}

export function getAiProviderIssue(providerId) {
    const provider = getAiProvider(providerId);
    return provider.canGenerate ? '' : provider.label + ' 模板当前仅支持拉取模型，尚未支持 AI 改写。';
}

// Legacy URLs never imply a provider. Never redirect an existing key to a different endpoint.
export function resolveAiEndpoint({ providerId, baseUrl, apiKey } = {}) {
    const provider = getAiProvider(providerId);
    const url = String(baseUrl || '').trim();
    const key = String(apiKey || '');
    const mismatch = provider.baseUrl && url && url.replace(/\/+$/, '') !== provider.baseUrl;
    return {
        providerId: provider.id,
        baseUrl: provider.baseUrl || url,
        apiKey: mismatch ? '' : provider.baseUrl ? key.trim() : key,
    };
}

export const deepSeekThinkingModes = ['off', 'low', 'high', 'max'];

export function getAiProviderModes(settings) {
    const provider = getAiProvider(settings.providerId);
    return {
        thinkingMode: provider.id === 'deepseek' && deepSeekThinkingModes.includes(settings.thinkingMode) ? settings.thinkingMode : 'off',
        jsonMode: (provider.jsonOutput && settings.jsonMode === 'prompt') ? 'prompt' : 'json_object',
    };
}

export function snapshotAiConnection(settings = {}) {
    return {
        ...resolveAiEndpoint(settings),
        ...getAiProviderModes(settings),
        preferStableBatch: settings.providerId === 'deepseek' && settings.preferStableBatch === true,
        model: String(settings.model || '').trim(),
        excludedParameters: String(settings.excludedParameters || ''),
        additionalParameters: String(settings.additionalParameters || ''),
        streamingEnabled: settings.streamingEnabled === true,
    };
}
