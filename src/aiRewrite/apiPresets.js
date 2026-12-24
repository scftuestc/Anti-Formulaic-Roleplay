// API presets include sampling settings shared with rulesets, but never own prompts or rules.
import { defaultAiRewriteSettings, normalizeAiGenerationSettings } from '../settings/defaults.js';
import { normalizeOptionalXmlTagNameInput } from '../scope/model.js';
import { getAiProviderIssue, normalizeAiModelId, snapshotAiConnection } from './providers.js';

export function normalizeAiModelOptions(options, providerId) {
    if (!Array.isArray(options)) return [];
    const ids = options.filter(value => typeof value === 'string' && !getAiProviderIssue(providerId, value))
        .map(value => normalizeAiModelId(providerId, value)).filter(Boolean);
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
    const $state = $('#blai-ai-api-preset-state');
    const state = !aiSettings.activeApiPreset ? 'empty' : isActiveAiApiPresetDirty(aiSettings) ? 'dirty' : 'saved';
    if ($state.attr('data-state') === state) return;
    $state.attr('data-state', state).text({ empty: '未选择', dirty: '未保存', saved: '已保存' }[state]);
}
