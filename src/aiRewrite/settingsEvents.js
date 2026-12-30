/**
 * Owns AI provider and generation settings interactions.
 */
import { defaultAiRewriteSettings, extensionName, normalizeAiGenerationSettings, normalizeAiSamplingSettings } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { renderDailySettings, hideScopeInspection } from '../scope/view.js';
import { bindInlineHelpSlots } from '../ui/inlineHelp.js';
import { parseScopeTagInput } from '../scope/model.js';
import { confirmAction, showToast } from '../ui/notifications.js';
import { closeModal, openModal } from '../ui/modal.js';
import { injectDiffButtons } from '../diff/view.js';
import { syncPresetPromptUi, syncPresetSaveStateUi } from '../presets/view.js';
import { normalizeAiApiPresetEntry, syncAiApiPresetLabel } from './apiPresets.js';
import { bindAiApiPresetEvents, syncAiApiPresetSelect } from './apiPresetEvents.js';
import { bindConnectionTest } from './connectionTest.js';
import { bindPromptEditor } from './promptEditor.js';
import { bindConnectionEvents, applyConnectionChange } from './connectionEvents.js';
import { syncSamplingPreview, syncEnabledState, syncConnectionUi, populateProviderOptions } from './connectionView.js';

const apiPresetKeys = new Set(Object.keys(normalizeAiApiPresetEntry(defaultAiRewriteSettings)));
const numericFields = {
    'blai-ai-temperature': 'temperature',
    'blai-ai-top-p': 'topP',
    'blai-ai-top-k': 'topK',
    'blai-ai-frequency-penalty': 'frequencyPenalty',
    'blai-ai-presence-penalty': 'presencePenalty',
    'blai-ai-repetition-penalty': 'repetitionPenalty',
    'blai-ai-max-tokens': 'maxTokens',
    'blai-ai-timeout': 'timeoutMs',
    'blai-ai-max-retries': 'maxRetries',
    'blai-ai-max-items': 'maxItemsPerRequest',
    'blai-ai-max-context': 'maxContextChars',
};

export function bindAiSettingsEvents() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const resetTest = bindConnectionTest(settings);
    bindInlineHelpSlots('blai-ai-', [
        ['preset', 'API 预设'], ['thinking', '思考模式'], ['json-mode', '模型返回格式'],
    ]);
    const syncCommentProtection = () => {
        const enabled = settings.aiRewrite.protectXmlComments === true;
        $('#blai-ai-protect-comments').prop('checked', enabled);
        $('#blai-clean-comments-hint').text(enabled ? 'AI 跳过注释内容，普通程序替换仍可能修改注释' : 'AI 和程序规则都可能处理注释');
    };
    let lastTag = defaultAiRewriteSettings.xmlScopeTag;
    const syncXmlScope = () => {
        const tag = settings.aiRewrite.xmlScopeTag;
        if (tag) lastTag = tag;
        $('#blai-ai-xml-scope').val(tag ? '<' + tag + '>' : '');
        renderDailySettings(settings);
    };

    const syncAiRewriteSettingsUi = ({ aiOnly = false } = {}) => {
        const aiSettings = settings.aiRewrite;
        $('#blai-ai-enabled').prop('checked', aiSettings.enabled);
        $('#blai-ai-auto-trigger-enabled').prop('checked', aiSettings.autoTriggerEnabled);
        syncConnectionUi(aiSettings, resetTest);
        syncXmlScope();
        syncAiApiPresetSelect(aiSettings);
        syncCommentProtection();
        for (const [id, key] of Object.entries(numericFields)) {
            const field = $(`#${id}`);
            if (!field.is(':focus')) field.val(key === 'timeoutMs' ? Math.round(aiSettings[key] / 1000) : aiSettings[key]);
        }
        syncSamplingPreview(aiSettings);
        syncPresetPromptUi(settings);
        syncPresetSaveStateUi({ aiOnly });
    };

    const updateAiRewriteSetting = (key, value) => {
        const aiSettings = settings.aiRewrite;
        if (aiSettings[key] === value) return;
        aiSettings[key] = value;
        if (apiPresetKeys.has(key)) {
            applyConnectionChange(aiSettings, key);
            resetTest();
            syncAiApiPresetLabel(aiSettings);
            const affectsPreview = key === 'apiKey' ? ['minimax', 'openrouter'].includes(aiSettings.providerId) : key !== 'baseUrl';
            if (affectsPreview) syncSamplingPreview(aiSettings);
        }
        if (key !== 'promptTemplate') syncEnabledState(settings.aiRewrite);
        if (key === 'enabled' || key === 'autoTriggerEnabled' || key === 'xmlScopeTag') {
            hideScopeInspection();
            if (key !== 'xmlScopeTag') renderDailySettings(settings);
        }
        if (key === 'promptTemplate') syncPresetSaveStateUi({ aiOnly: true });
        saveSettingsDebounced();
    };

    const openParameterHelp = (button) => {
        openModal('#blai-ai-generation-modal', {
            focusSelector: '#blai-ai-generation-modal-close',
            onDispose: () => $(button).attr('aria-expanded', 'false'),
        });
        $(button).attr('aria-expanded', 'true');
        const pane = document.getElementById('blai-ai-generation-modal-body');
        if (pane) {
            const hint = document.getElementById('blai-ai-max-retries-help');
            pane.scrollTop = button.id === 'blai-ai-generation-open' && hint ? hint.previousElementSibling.offsetTop - pane.firstElementChild.offsetTop : 0;
        }
    };

    populateProviderOptions();
    syncAiRewriteSettingsUi();
    bindAiApiPresetEvents(() => syncAiRewriteSettingsUi({ aiOnly: true }));
    bindConnectionEvents(settings, updateAiRewriteSetting, resetTest);
    bindPromptEditor(settings, updateAiRewriteSetting);

    $(document).off('change', '#blai-ai-enabled').on('change', '#blai-ai-enabled', function() {
        const enabled = $(this).prop('checked') === true;
        const aiSettings = settings.aiRewrite;
        aiSettings.enabledDefaultApplied = true;
        updateAiRewriteSetting('enabled', enabled);
    });

    $(document).off('change', '#blai-ai-auto-trigger-enabled').on('change', '#blai-ai-auto-trigger-enabled', function() {
        updateAiRewriteSetting('autoTriggerEnabled', $(this).prop('checked') === true);
    });

    $(document).off('change', '#blai-ai-protect-comments').on('change', '#blai-ai-protect-comments', function() {
        updateAiRewriteSetting('protectXmlComments', $(this).prop('checked') === true);
        syncCommentProtection();
    });

    const scopeModes = '#blai-clean-body-only, #blai-clean-body-whole';
    $(document).off('click', scopeModes).on('click', scopeModes, function() {
        updateAiRewriteSetting('xmlScopeTag', this.id === 'blai-clean-body-only' ? lastTag : '');
        syncXmlScope();
    });

    $(document).off('click', '#blai-clean-migration-ok').on('click', '#blai-clean-migration-ok', () => {
        settings.aiRewrite.scopeMigrationSeen = true;
        $('#blai-clean-migration').prop('hidden', true);
        saveSettingsDebounced();
    });

    $(document).off('change blur', '#blai-ai-xml-scope').on('change blur', '#blai-ai-xml-scope', function() {
        const rawValue = String($(this).val() || '').trim();
        if (rawValue) {
            const parsed = parseScopeTagInput(rawValue);
            if (parsed.ok) updateAiRewriteSetting('xmlScopeTag', parsed.value.tagName);
            else showToast(`正文标签无效：${parsed.error?.message || '请填写标签名'}`);
        } else {
            updateAiRewriteSetting('xmlScopeTag', '');
        }
        syncXmlScope();
    });

    const resetButtons = '#blai-ai-reset-generation, #blai-ai-reset-request';
    $(document).off('click', resetButtons).on('click', resetButtons, async function() {
        const sampling = this.id === 'blai-ai-reset-generation';
        const label = sampling ? '生成参数' : '请求设置中的四个数值';
        const before = settings.aiRewrite;
        const profile = before.activeApiPreset;
        if (!await confirmAction('恢复' + label + '的默认值？不会改动连接、高级请求参数或已保存的预设。')) return;
        if (before !== settings.aiRewrite || before.activeApiPreset !== profile) return;
        const generation = new Set(Object.keys(normalizeAiSamplingSettings()));
        for (const [id, key] of Object.entries(numericFields)) {
            if (generation.has(key) !== sampling) continue;
            const value = defaultAiRewriteSettings[key];
            before[key] = value;
            $('#' + id).val(key === 'timeoutMs' ? value / 1000 : value);
        }
        resetTest();
        syncSamplingPreview(before);
        syncAiApiPresetLabel(before);
        syncEnabledState(settings.aiRewrite);
        saveSettingsDebounced();
    });

    const numericSelector = Object.keys(numericFields).map(id => `#${id}`).join(', ');
    $(document).off('input change', numericSelector).on('input change', numericSelector, function(event) {
        const key = numericFields[this.id];
        const value = Number($(this).val());
        const raw = key === 'timeoutMs' ? Math.round(value) * 1000 : value;
        const normalizedValue = normalizeAiGenerationSettings({ [key]: raw })[key];
        updateAiRewriteSetting(key, normalizedValue);
        if (event.type === 'change') $(this).val(key === 'timeoutMs' ? normalizedValue / 1000 : normalizedValue);
    });

    const helpButtons = '#blai-ai-generation-open, #blai-ai-sampling-open';
    $(document).off('click', helpButtons).on('click', helpButtons, function(e) {
        e.preventDefault();
        openParameterHelp(this);
    });

    $(document).off('click', '#blai-ai-generation-modal-close, #blai-ai-generation-modal-done').on('click', '#blai-ai-generation-modal-close, #blai-ai-generation-modal-done', function(e) {
        e.preventDefault();
        closeModal('#blai-ai-generation-modal');
    });

    if (settings.enableVisualDiff === false) {
        settings.enableVisualDiff = true;
        saveSettingsDebounced();
        injectDiffButtons();
    }
}
