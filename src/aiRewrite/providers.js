// Provider templates own endpoints and protocol capabilities. User API presets own credentials.
import { isLukerHost } from '../integrations/luker.js';

export const aiProviders = {
    custom: {
        id: 'custom', label: '自定义', baseUrl: '', protocol: 'OpenAI 兼容 · 对话补全', canGenerate: true,
    },
    deepseek: {
        id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', lukerSource: 'deepseek',
        apiName: 'DeepSeek API', protocol: 'OpenAI 兼容对话补全', jsonOutput: true, canGenerate: true,
    },
    openai: {
        id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', lukerSource: 'openai',
        apiName: 'OpenAI API', protocol: '对话补全', jsonOutput: true, canGenerate: true,
    },
    // Saved presets use "gemini" for Google AI Studio only. Vertex AI has a separate host route.
    gemini: {
        id: 'gemini', label: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com', lukerSource: 'makersuite',
        compatibleUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiName: 'Gemini Developer API', protocol: 'generateContent', nativeProtocol: 'generateContent', jsonOutput: true, canGenerate: true,
    },
    anthropic: {
        id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', lukerSource: 'claude',
        apiName: 'Claude API', protocol: 'Messages', nativeProtocol: 'messages', canGenerate: true,
    },
};

export function getAiProvider(providerId) {
    return typeof providerId === 'string' && Object.hasOwn(aiProviders, providerId)
        ? aiProviders[providerId] : aiProviders.custom;
}

export function getAiProtocol(providerId) {
    return (isLukerHost() && getAiProvider(providerId).nativeProtocol) || 'chat-completions';
}

export function normalizeAiModelId(providerId, model) {
    const id = String(model || '').trim();
    return providerId === 'gemini' ? id.replace(/^models\//, '') : id;
}

export function getAiProviderIssue(providerId, model) {
    const provider = getAiProvider(providerId);
    const id = normalizeAiModelId(providerId, model);
    // Luker interpolates the Gemini ID directly into the generateContent URL.
    if (providerId === 'gemini' && model && !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
        return provider.label + ' 的模型 ID 无效，请重新选择模型。';
    }
    if ((providerId === 'openai' || providerId === 'gemini')
        && /(^|-)(embedding|whisper|tts|transcribe|image|imagen|dall-e|realtime|moderation|sora|veo|audio|live|lyria|instruct|codex|deep-research)(-|$)/i.test(id)) {
        return provider.label + ' 模板需要支持对话的文本模型。';
    }
    return '';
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
        jsonMode: provider.id === 'anthropic' || (provider.jsonOutput && settings.jsonMode === 'prompt') ? 'prompt' : 'json_object',
    };
}

export function snapshotAiConnection(settings = {}) {
    return {
        ...resolveAiEndpoint(settings),
        ...getAiProviderModes(settings),
        preferStableBatch: settings.providerId === 'deepseek' && settings.preferStableBatch === true,
        model: normalizeAiModelId(settings.providerId, settings.model),
        excludedParameters: String(settings.excludedParameters || ''),
        additionalParameters: String(settings.additionalParameters || ''),
        streamingEnabled: settings.streamingEnabled === true,
    };
}
