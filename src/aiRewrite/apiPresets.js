// API presets include sampling settings shared with rulesets, but never own prompts or rules.
import { defaultAiRewriteSettings, normalizeAiGenerationSettings } from '../settings/defaults.js';
import { normalizeOptionalXmlTagNameInput } from '../scope/model.js';
import { snapshotAiConnection } from './providers.js';

export function normalizeAiModelOptions(options, providerId) {
    if (!Array.isArray(options)) return [];
    let ids = options.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean);
    if (providerId === 'gemini') ids = ids.map(id => id.replace(/^models\//, ''));
    if (providerId === 'openai' || providerId === 'gemini') {
        ids = ids.filter(id => id && !/(^|-)(embedding|whisper|tts|transcribe|image|imagen|dall-e|realtime|moderation|sora|veo)(-|$)/i.test(id));
    }
    return [...new Set(ids)];
}

export function normalizeAiApiPresetEntry(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return {
        ...snapshotAiConnection(value),
        modelOptions: normalizeAiModelOptions(value.modelOptions, value.providerId),
        ...normalizeAiGenerationSettings(value),
        xmlScopeTag: normalizeOptionalXmlTagNameInput(value.xmlScopeTag, defaultAiRewriteSettings.xmlScopeTag),
    };
}

export function isActiveAiApiPresetDirty(aiSettings) {
    const preset = aiSettings.apiPresets[aiSettings.activeApiPreset];
    if (!preset) return false;
    // Migration, preset selection and list refresh already normalize the stored fields and arrays.
    if (Object.keys(preset).some(key => key !== 'modelOptions' && preset[key] !== aiSettings[key])) return true;
    const models = preset.modelOptions;
    return models.length !== aiSettings.modelOptions.length
        || models.some((model, index) => model !== aiSettings.modelOptions[index]);
}

export function syncAiApiPresetLabel(aiSettings) {
    const name = aiSettings.activeApiPreset;
    if (!name) return;
    const option = $('#blai-ai-api-preset')[0]?.selectedOptions[0];
    if (option?.value !== name) return;
    const label = isActiveAiApiPresetDirty(aiSettings) ? `${name}（未保存）` : name;
    if (option.text !== label) option.text = label;
}
