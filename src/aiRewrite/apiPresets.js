// API presets include sampling settings shared with rulesets, but never own prompts or rules.
import { defaultAiRewriteSettings, normalizeAiSamplingSettings } from '../settings/defaults.js';
import { normalizeOptionalXmlTagNameInput } from '../scope/model.js';

export function normalizeAiModelOptions(options) {
    if (!Array.isArray(options)) return [];
    return [...new Set(options.map(value => String(value || '').trim()).filter(Boolean))];
}

export function normalizeAiApiPresetEntry(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return {
        baseUrl: String(value.baseUrl || '').trim(),
        apiKey: String(value.apiKey || ''),
        model: String(value.model || '').trim(),
        modelOptions: normalizeAiModelOptions(value.modelOptions),
        excludedParameters: String(value.excludedParameters || ''),
        additionalParameters: String(value.additionalParameters || ''),
        streamingEnabled: value.streamingEnabled === true,
        ...normalizeAiSamplingSettings(value),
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
