// Provider templates own endpoints and protocol capabilities. User API presets own credentials.
import { isLukerHost } from '../integrations/luker.js';
import { getVertexIssue, invalidVertexCredential, vertexBaseUrl, vertexSettings } from './vertex.js';
import { getThinkingOptions, thinkingLabels } from './thinking.js';
import { customProfileId, customTokenField } from './customProfile.js';

// Sites are explicit, saved choices. Never infer one from a key or model name.
function compatibleSites(endpoints) {
    return { endpoints, baseUrl: Object.keys(endpoints)[0], protocol: 'OpenAI 兼容对话补全', canGenerate: true };
}

export const aiProviders = {
    custom: {
        id: 'custom', label: '自定义', baseUrl: '', protocol: 'OpenAI 兼容 · 对话补全', jsonOutput: true, canGenerate: true,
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
    vertexai: {
        id: 'vertexai', label: 'Google Vertex AI', baseUrl: vertexBaseUrl, lukerSource: 'vertexai',
        apiName: 'Vertex AI', protocol: 'generateContent', nativeProtocol: 'generateContent', jsonOutput: true, canGenerate: true,
    },
    anthropic: {
        id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', lukerSource: 'claude',
        apiName: 'Claude API', protocol: 'Messages', nativeProtocol: 'messages', canGenerate: true,
    },
    moonshot: {
        id: 'moonshot', label: '月之暗面（Kimi）', apiName: 'Kimi 开放平台', lukerSource: 'moonshot', jsonOutput: true,
        ...compatibleSites({ 'https://api.moonshot.cn/v1': '中国站', 'https://api.moonshot.ai/v1': '国际站' }),
        endpointHelp: '请使用对应站点的开放平台 API Key。Kimi Code 会员密钥用于编程工具。',
        invalidKey: /^sk-kimi-/u,
    },
};

export function getAiProvider(providerId) {
    return typeof providerId === 'string' && Object.hasOwn(aiProviders, providerId)
        ? aiProviders[providerId] : aiProviders.custom;
}

export function getAiProtocol(providerId, settings) {
    if (providerId === 'vertexai' && settings?.vertexAuth !== 'express') return 'chat-completions';
    return (isLukerHost() && getAiProvider(providerId).nativeProtocol) || 'chat-completions';
}

export function normalizeAiModelId(providerId, model) {
    const id = String(model || '').trim();
    if (providerId === 'vertexai') return id.replace(/^(?:publishers\/google\/models|google|models)\//u, '');
    return providerId === 'gemini' ? id.replace(/^models\//, '') : id;
}

export function getAiProviderIssue(providerId, model) {
    const provider = getAiProvider(providerId);
    const id = normalizeAiModelId(providerId, model);
    if (providerId === 'moonshot' && id && !/^(?:kimi-(?:k\d|latest|thinking)|moonshot-v\d)/iu.test(id)) {
        return '请填写 Kimi 开放平台的文本模型 ID，例如 kimi-k2.6。';
    }
    // Luker interpolates the Gemini ID directly into the generateContent URL.
    if (providerId === 'gemini' && model && !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
        return provider.label + ' 的模型 ID 无效，请重新选择模型。';
    }
    if (providerId === 'vertexai' && model && !/^gemini-[a-z0-9][a-z0-9._-]*$/iu.test(id)) {
        return 'Google Vertex AI 需要 Gemini 文本模型 ID，例如 gemini-2.5-flash。';
    }
    if ((providerId === 'openai' || providerId === 'gemini' || providerId === 'vertexai')
        && /(^|-)(embedding|whisper|tts|transcribe|image|imagen|dall-e|realtime|moderation|sora|veo|audio|live|lyria|instruct|codex|deep-research)(-|$)/i.test(id)) {
        return provider.label + ' 模板需要支持对话的文本模型。';
    }
    return '';
}

export function getAiConnectionIssue(settings) {
    return getAiProviderIssue(settings.providerId, settings.model)
        || (settings.providerId === 'vertexai' ? getVertexIssue(settings) : '');
}

// Legacy URLs never imply a provider. Never redirect an existing key to a different endpoint.
export function resolveAiEndpoint({ providerId, baseUrl, apiKey } = {}) {
    const provider = getAiProvider(providerId);
    const url = String(baseUrl || '').trim();
    const key = String(apiKey || '');
    const normalized = url.replace(/\/+$/, '');
    const official = provider.endpoints && Object.hasOwn(provider.endpoints, normalized) ? normalized : provider.baseUrl;
    const mismatch = official && url && normalized !== official;
    const invalid = provider.invalidKey?.test(key.trim()) || (provider.id === 'vertexai' && invalidVertexCredential(key));
    return {
        providerId: provider.id,
        baseUrl: official || url,
        apiKey: mismatch || invalid ? '' : official ? key.trim() : key,
    };
}

export function getAiProviderModes(settings, { forStorage = false } = {}) {
    const provider = getAiProvider(settings.providerId);
    // Loading an API preset on another host must not erase its native-only effort.
    const modes = forStorage && provider.id === 'anthropic'
        ? Object.keys(thinkingLabels).filter(mode => !['off', 'minimal'].includes(mode))
        : getThinkingOptions({ ...settings, providerId: provider.id }).modes;
    return {
        customTokenField: customTokenField(settings),
        thinkingMode: modes.includes(settings.thinkingMode) ? settings.thinkingMode : modes[0] || 'off',
        jsonMode: provider.id === 'anthropic' || (provider.jsonOutput && settings.jsonMode === 'prompt') ? 'prompt' : 'json_object',
    };
}

export function snapshotAiConnection(settings = {}) {
    return {
        ...resolveAiEndpoint(settings),
        ...vertexSettings(settings),
        customProfile: customProfileId(settings),
        ...getAiProviderModes(settings, { forStorage: true }),
        preferStableBatch: settings.providerId === 'deepseek' && settings.preferStableBatch === true,
        model: normalizeAiModelId(settings.providerId, settings.model),
        excludedParameters: String(settings.excludedParameters || ''),
        additionalParameters: String(settings.additionalParameters || ''),
        streamingEnabled: settings.streamingEnabled === true,
    };
}
