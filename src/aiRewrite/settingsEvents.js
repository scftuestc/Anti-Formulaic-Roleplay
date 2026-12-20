/**
 * Owns AI provider and generation settings interactions.
 */
import { defaultAiRewriteSettings, extensionName, normalizeAiSamplingSettings } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { parseScopeTagInput } from '../scope/model.js';
import { confirmAction, showToast } from '../ui/notifications.js';
import { closeModal, openModal } from '../ui/modal.js';
import { injectDiffButtons } from '../diff/view.js';
import { samplingFields, syncAiSamplingUI, syncPresetAiRewriteGenerationSettingsUI, syncPresetSaveStateUI } from '../presets/view.js';
import { getCurrentPresetAiRewriteSettings } from '../presets/model.js';
import { normalizeAiApiPresetEntry, syncAiApiPresetLabel } from './apiPresets.js';
import { bindAiApiPresetEvents, syncAiApiPresetSelect } from './apiPresetEvents.js';
import { resetAiApiCheckState, runAiModelsHealthCheck, syncAiModelControl } from './modelList.js';
import { aiProviders, getAiProvider, getAiProviderIssue, getDeepSeekModes, resolveAiEndpoint, snapshotAiConnection } from './providers.js';
import { parseAiRequestOptions } from './requestOptions.js';

// API defaults and explicit ruleset overrides have separate save indicators.
const apiPresetKeys = new Set(Object.keys(normalizeAiApiPresetEntry(defaultAiRewriteSettings)));
const rulesetKeys = new Set([...Object.keys(getCurrentPresetAiRewriteSettings({})), 'samplingOverrides']);
const samplingKeys = new Set(Object.values(samplingFields));
const numericFields = {
    ...samplingFields,
    'blai-ai-timeout': 'timeoutMs',
    'blai-ai-max-retries': 'maxRetries',
    'blai-ai-max-items': 'maxItemsPerRequest',
    'blai-ai-max-context': 'maxContextChars',
};

export function bindAiSettingsEvents() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const isLocalHttpUrl = (value) => {
        try {
            const parsed = new URL(String(value || '').trim());
            if (parsed.protocol !== 'http:') return true;
            return ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'].includes(parsed.hostname);
        } catch {
            return true;
        }
    };
    const syncRequestOptionsValidation = (aiSettings) => {
        let requestOptionsError = '';
        try { parseAiRequestOptions(aiSettings); } catch (error) { requestOptionsError = error.message; }
        $('#blai-ai-additional-parameters').attr('aria-invalid', String(Boolean(requestOptionsError)));
        $('#blai-ai-request-options-error').text(requestOptionsError).prop('hidden', !requestOptionsError);
    };
    const syncXmlScope = () => {
        const tag = settings.aiRewrite.xmlScopeTag;
        $('#blai-ai-xml-scope').val(tag ? `<${tag}>` : '');
    };
    const syncEnabledState = () => {
        $('#blai-ai-enabled-status').text(settings.aiRewrite.enabled ? 'AI 启用中' : 'AI 关闭中');
    };
    const setApiKeyVisible = (visible) => {
        $('#blai-ai-api-key').attr('type', visible ? 'text' : 'password');
        $('#blai-ai-api-key-reveal').find('i').attr('class', visible ? 'fas fa-eye-slash' : 'fas fa-eye');
    };
    const syncConnectionUI = (aiSettings) => {
        const provider = getAiProvider(aiSettings.providerId);
        $('#blai-ai-provider').val(provider.id);
        $('.blai-ai-deepseek-option').prop('hidden', provider.id !== 'deepseek');
        $('#blai-ai-thinking-mode').val(aiSettings.thinkingMode);
        $('#blai-ai-json-mode').val(aiSettings.jsonMode);
        $('#blai-ai-streaming-enabled').prop('checked', aiSettings.streamingEnabled);
        const issue = getAiProviderIssue(provider.id);
        $('#blai-ai-provider-protocol').text(issue ? `${provider.protocol}。${issue}` : provider.protocol);
        $('#blai-ai-base-url').prop('readOnly', provider.id !== 'custom').val(aiSettings.baseUrl);
        setApiKeyVisible(false);
        $('#blai-ai-api-key').val(aiSettings.apiKey);
        $('#blai-ai-excluded-parameters').val(aiSettings.excludedParameters);
        $('#blai-ai-additional-parameters').val(aiSettings.additionalParameters);
        $('#blai-ai-http-warning').prop('hidden', isLocalHttpUrl(aiSettings.baseUrl));
        syncRequestOptionsValidation(aiSettings);
        syncAiModelControl(aiSettings, { rebuild: true });
        resetAiApiCheckState(aiSettings);
    };
    const syncAiRewriteSettingsUI = ({ aiOnly = false } = {}) => {
        const aiSettings = settings.aiRewrite;
        $('#blai-ai-enabled').prop('checked', aiSettings.enabled);
        $('#blai-ai-auto-trigger-enabled').prop('checked', aiSettings.autoTriggerEnabled);
        syncConnectionUI(aiSettings);
        syncXmlScope();
        syncEnabledState();
        syncAiApiPresetSelect(aiSettings);
        syncPresetAiRewriteGenerationSettingsUI(settings);
        syncPresetSaveStateUI({ aiOnly });
    };
    const updateAiRewriteSetting = (key, value) => {
        const aiSettings = settings.aiRewrite;
        if (aiSettings[key] === value) return;
        aiSettings[key] = value;
        const connectionChanged = key === 'baseUrl' || key === 'apiKey';
        if (connectionChanged && aiSettings.modelOptions.length) {
            aiSettings.modelOptions = [];
            syncAiModelControl(aiSettings, { rebuild: true });
        }
        if (key === 'baseUrl') $('#blai-ai-http-warning').prop('hidden', isLocalHttpUrl(value));
        if (key === 'enabled') syncEnabledState();
        if (connectionChanged || key === 'enabled') resetAiApiCheckState(aiSettings);
        if (['excludedParameters', 'additionalParameters', 'streamingEnabled'].includes(key)) {
            syncRequestOptionsValidation(aiSettings);
        }
        if (apiPresetKeys.has(key)) syncAiApiPresetLabel(aiSettings);
        if (rulesetKeys.has(key)) syncPresetSaveStateUI({ aiOnly: true });
        if (samplingKeys.has(key) || ['samplingOverrides', 'model', 'thinkingMode', 'excludedParameters', 'additionalParameters', 'streamingEnabled'].includes(key)) {
            syncAiSamplingUI(aiSettings, key);
        }
        saveSettingsDebounced();
    };
    const openAiPromptEditor = () => {
        const aiSettings = settings.aiRewrite;
        $('#blai-ai-prompt-expanded').val(aiSettings.promptTemplate || defaultAiRewriteSettings.promptTemplate);
        openModal('#blai-ai-prompt-modal', {
            focusSelector: '#blai-ai-prompt-expanded',
            onClose: () => closeAiPromptEditor(),
        });
    };
    const closeAiPromptEditor = () => {
        closeModal('#blai-ai-prompt-modal');
    };
    const aiMobileLayoutMedia = window.matchMedia('(max-width: 600px)');
    const closeAiGenerationEditor = () => {
        closeModal('#blai-ai-generation-modal');
        $('#blai-ai-generation-open').attr('aria-expanded', 'false');
    };
    const syncAiResponsiveLayout = () => {
        const $generationSection = $('#blai-ai-generation-section');
        const $temperatureField = $('.blai-temperature-field');
        const $secondaryColumn = $('.blai-ai-secondary-column');
        if (aiMobileLayoutMedia.matches) {
            $temperatureField.insertAfter('.blai-ai-xml-control');
            $generationSection.appendTo('#blai-ai-generation-modal-body');
            return;
        }
        closeAiGenerationEditor();
        $generationSection.appendTo($secondaryColumn);
        $temperatureField.prependTo('#blai-ai-api-defaults');
    };
    const openAiGenerationEditor = () => {
        if (!aiMobileLayoutMedia.matches) return;
        openModal('#blai-ai-generation-modal', {
            focusSelector: '#blai-ai-generation-modal-close',
            onClose: () => closeAiGenerationEditor(),
        });
        $('#blai-ai-generation-open').attr('aria-expanded', 'true');
    };
    const applyAiPromptEditor = () => {
        const value = String($('#blai-ai-prompt-expanded').val() || defaultAiRewriteSettings.promptTemplate);
        $('#blai-ai-prompt').val(value);
        updateAiRewriteSetting('promptTemplate', value);
        closeAiPromptEditor();
    };
    const providers = document.createDocumentFragment();
    for (const { id, label, canGenerate } of Object.values(aiProviders)) {
        providers.appendChild(new Option(canGenerate ? label : `${label}（仅拉取模型）`, id));
    }
    $('#blai-ai-provider').empty().append(providers);
    syncAiRewriteSettingsUI();
    bindAiApiPresetEvents(() => syncAiRewriteSettingsUI({ aiOnly: true }));
    syncAiResponsiveLayout();
    aiMobileLayoutMedia.addEventListener('change', syncAiResponsiveLayout);

    $(document).off('change', '#blai-ai-enabled').on('change', '#blai-ai-enabled', function() {
        const enabled = $(this).prop('checked') === true;
        const aiSettings = settings.aiRewrite;
        aiSettings.enabledDefaultApplied = true;
        updateAiRewriteSetting('enabled', enabled);
    });

    $(document).off('change', '#blai-ai-auto-trigger-enabled').on('change', '#blai-ai-auto-trigger-enabled', function() {
        updateAiRewriteSetting('autoTriggerEnabled', $(this).prop('checked') === true);
    });

    $(document).off('change', '#blai-ai-streaming-enabled').on('change', '#blai-ai-streaming-enabled', function() {
        updateAiRewriteSetting('streamingEnabled', $(this).prop('checked') === true);
    });

    $(document).off('change', '#blai-ai-thinking-mode, #blai-ai-json-mode').on('change', '#blai-ai-thinking-mode, #blai-ai-json-mode', function() {
        const { providerId } = settings.aiRewrite;
        if (providerId !== 'deepseek') return;
        const key = this.id === 'blai-ai-thinking-mode' ? 'thinkingMode' : 'jsonMode';
        updateAiRewriteSetting(key, getDeepSeekModes({ providerId, [key]: $(this).val() })[key]);
    });

    $(document).off('input change', '#blai-ai-excluded-parameters, #blai-ai-additional-parameters').on('input change', '#blai-ai-excluded-parameters, #blai-ai-additional-parameters', function() {
        const key = this.id === 'blai-ai-excluded-parameters' ? 'excludedParameters' : 'additionalParameters';
        updateAiRewriteSetting(key, String($(this).val() || ''));
    });

    $(document).off('change', '#blai-ai-provider').on('change', '#blai-ai-provider', async function() {
        const aiSettings = settings.aiRewrite;
        const { providerId, activeApiPreset } = aiSettings;
        const current = getAiProvider(providerId);
        const next = getAiProvider($(this).val());
        if (next.id === current.id) return;
        if (aiSettings.apiKey || aiSettings.model || aiSettings.modelOptions.length
            || aiSettings.additionalParameters || aiSettings.excludedParameters
            || (current.id === 'custom' && aiSettings.baseUrl)) {
            $(this).val(current.id);
            if (!await confirmAction(`切换到${next.label}将替换当前地址并清空 API Key、模型列表、所选模型和高级请求参数。已保存的 API 预设不受影响，是否继续？`)) return;
            if (settings.aiRewrite !== aiSettings || aiSettings.providerId !== providerId || aiSettings.activeApiPreset !== activeApiPreset) return;
        }
        // A new connection must not overwrite the last preset on save. Allow reselecting it directly.
        Object.assign(aiSettings, snapshotAiConnection({
            providerId: next.id,
            streamingEnabled: next.id !== 'deepseek' && aiSettings.streamingEnabled,
            preferStableBatch: next.id === 'deepseek',
        }), { activeApiPreset: '', modelOptions: [] });
        syncConnectionUI(aiSettings);
        syncAiApiPresetSelect(aiSettings);
        syncAiSamplingUI(aiSettings);
        saveSettingsDebounced();
    });

    $(document).off('input change', '#blai-ai-base-url').on('input change', '#blai-ai-base-url', function(event) {
        const provider = getAiProvider(settings.aiRewrite.providerId);
        if (provider.id !== 'custom') {
            $(this).val(provider.baseUrl);
            return;
        }
        const value = String($(this).val() || '').trim();
        updateAiRewriteSetting('baseUrl', value);
        if (event.type === 'change') $(this).val(value);
    });

    $(document).off('change', '#blai-ai-protect-comments').on('change', '#blai-ai-protect-comments', function() {
        updateAiRewriteSetting('protectXmlComments', $(this).prop('checked') === true);
    });

    $(document).off('change blur', '#blai-ai-xml-scope').on('change blur', '#blai-ai-xml-scope', function() {
        const rawValue = String($(this).val() || '').trim();
        if (rawValue) {
            const parsed = parseScopeTagInput(rawValue);
            if (parsed.ok) updateAiRewriteSetting('xmlScopeTag', parsed.value.tagName);
            else showToast(`AI XML 标签无效：${parsed.error?.message || '请填写标签名'}`);
        } else {
            updateAiRewriteSetting('xmlScopeTag', '');
        }
        syncXmlScope();
    });

    $(document).off('input change', '#blai-ai-api-key').on('input change', '#blai-ai-api-key', function(event) {
        const { apiKey } = resolveAiEndpoint({ providerId: settings.aiRewrite.providerId, apiKey: $(this).val() });
        updateAiRewriteSetting('apiKey', apiKey);
        if (event.type === 'change') $(this).val(apiKey);
    });

    $(document).off('change', '#blai-ai-model').on('change', '#blai-ai-model', function() {
        const value = String($(this).val() || '').trim();
        if (!value) {
            const $manual = $('#blai-ai-model-manual');
            $manual.prop('hidden', false).val(String(settings.aiRewrite.model || '').trim()).trigger('focus');
            return;
        }
        updateAiRewriteSetting('model', value);
        syncAiModelControl(settings.aiRewrite);
    });

    $(document).off('input change', '#blai-ai-model-manual').on('input change', '#blai-ai-model-manual', function(event) {
        updateAiRewriteSetting('model', String($(this).val() || '').trim());
        if (event.type === 'change') syncAiModelControl(settings.aiRewrite);
    });

    const overrideSelector = Object.keys(samplingFields).map(id => `#${id}-override`).join(', ');
    $(document).off('input change', overrideSelector).on('input change', overrideSelector, function(event) {
        const key = samplingFields[this.id.replace(/-override$/, '')];
        const raw = $(this).val();
        const overrides = { ...settings.aiRewrite.samplingOverrides };
        if (raw === '') delete overrides[key];
        else overrides[key] = normalizeAiSamplingSettings({ [key]: raw })[key];
        if (event.type === 'change') $(this).val(overrides[key] ?? '');
        if (overrides[key] !== settings.aiRewrite.samplingOverrides?.[key]) updateAiRewriteSetting('samplingOverrides', overrides);
    });

    $(document).off('click', '#blai-ai-follow-api').on('click', '#blai-ai-follow-api', function() {
        updateAiRewriteSetting('samplingOverrides', {});
    });

    const numericSelector = Object.keys(numericFields).map(id => `#${id}`).join(', ');
    $(document).off('input change', numericSelector).on('input change', numericSelector, function(event) {
        const key = numericFields[this.id];
        const value = Number($(this).val());
        const normalizedValue = samplingKeys.has(key)
            ? normalizeAiSamplingSettings({ [key]: value })[key]
            : key === 'timeoutMs'
            ? Math.min(Math.max(Math.round(value || 0), 1), 120) * 1000
            : value;
        updateAiRewriteSetting(key, normalizedValue);
        if (event.type === 'change') $(this).val(key === 'timeoutMs' ? normalizedValue / 1000 : normalizedValue);
    });

    $(document).off('input change', '#blai-ai-prompt').on('input change', '#blai-ai-prompt', function(event) {
        const value = String($(this).val() || defaultAiRewriteSettings.promptTemplate);
        updateAiRewriteSetting('promptTemplate', value);
        if (event.type === 'change') $(this).val(value);
    });

    $(document).off('click', '#blai-ai-prompt-expand').on('click', '#blai-ai-prompt-expand', function(e) {
        e.preventDefault();
        openAiPromptEditor();
    });

    $(document).off('click', '#blai-ai-generation-open').on('click', '#blai-ai-generation-open', function(e) {
        e.preventDefault();
        openAiGenerationEditor();
    });

    $(document).off('click', '#blai-ai-generation-modal-close, #blai-ai-generation-modal-done').on('click', '#blai-ai-generation-modal-close, #blai-ai-generation-modal-done', function(e) {
        e.preventDefault();
        closeAiGenerationEditor();
    });

    $(document).off('click', '#blai-ai-prompt-modal-close, #blai-ai-prompt-modal-cancel').on('click', '#blai-ai-prompt-modal-close, #blai-ai-prompt-modal-cancel', function(e) {
        e.preventDefault();
        closeAiPromptEditor();
    });

    $(document).off('click', '#blai-ai-prompt-modal-apply').on('click', '#blai-ai-prompt-modal-apply', function(e) {
        e.preventDefault();
        applyAiPromptEditor();
    });

    $(document).off('keydown', '#blai-ai-prompt-expanded').on('keydown', '#blai-ai-prompt-expanded', function(e) {
        if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 's') {
            e.preventDefault();
            applyAiPromptEditor();
        }
    });

    $(document).off('click', '#blai-ai-api-key-reveal').on('click', '#blai-ai-api-key-reveal', function(e) {
        e.preventDefault();
        setApiKeyVisible($('#blai-ai-api-key').attr('type') === 'password');
    });

    $(document).off('click', '#blai-ai-api-key-clear').on('click', '#blai-ai-api-key-clear', function(e) {
        e.preventDefault();
        $('#blai-ai-api-key').val('');
        updateAiRewriteSetting('apiKey', '');
        showToast('API Key 已清空');
    });

    $(document).off('click', '#blai-ai-model-fetch').on('click', '#blai-ai-model-fetch', function(e) {
        e.preventDefault();
        return runAiModelsHealthCheck(settings);
    });

    if (settings.enableVisualDiff === false) {
        settings.enableVisualDiff = true;
        saveSettingsDebounced();
        injectDiffButtons();
    }
}
