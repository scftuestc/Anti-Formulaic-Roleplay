/**
 * Owns AI provider and generation settings interactions.
 */
import { defaultAiRewriteSettings, extensionName, normalizeAiSamplingSettings } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { logger } from '../log.js';
import { parseScopeTagInput } from '../scope/model.js';
import { confirmAction, showToast } from '../ui/notifications.js';
import { closeModal, openModal } from '../ui/modal.js';
import { injectDiffButtons } from '../diff/view.js';
import { syncPresetAiRewriteGenerationSettingsUI, syncPresetSaveStateUI } from '../presets/view.js';
import { getCurrentPresetAiRewriteSettings } from '../presets/model.js';
import { isActiveAiApiPresetDirty, normalizeAiApiPresetEntry, normalizeAiModelOptions, syncAiApiPresetLabel } from './apiPresets.js';
import { parseAiRequestOptions } from './requestOptions.js';
import { safeAiRequestError } from './debug.js';
import { requestAiModelListViaProxy } from './isolatedRequest.js';
import { isLukerHost } from '../integrations/luker.js';
import { waitForTavernHelperModelApi } from '../integrations/tavernHelper.js';

// Sampling fields belong to both snapshots. Derive membership from the same serializers used on save.
const apiPresetKeys = new Set(Object.keys(normalizeAiApiPresetEntry(defaultAiRewriteSettings)));
const rulesetKeys = new Set(Object.keys(getCurrentPresetAiRewriteSettings()));
const samplingKeys = new Set(Object.keys(normalizeAiSamplingSettings()));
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
let aiApiCheckSequence = 0;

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
    const setAiApiCheckState = (state, title = '') => {
        const normalizedState = state || 'idle';
        const connectionLabels = {
            idle: '未拉取',
            checking: '拉取中',
            ok: '已拉取',
            failed: '拉取失败',
            missing: '配置不完整',
            disabled: '未启用',
        };
        $('#blai-ai-connection-status')
            .attr('data-state', normalizedState)
            .text(connectionLabels[normalizedState]);
        $('#blai-ai-model-fetch')
            .toggleClass('accent', normalizedState === 'ok')
            .prop('disabled', normalizedState === 'checking')
            .attr('title', title || (isLukerHost() ? '通过宿主拉取模型列表，不发送聊天消息' : '通过酒馆助手拉取模型列表，不发送聊天消息'))
            .attr('aria-label', normalizedState === 'checking' ? '正在刷新模型列表' : '刷新模型列表');
        $('#blai-ai-model-fetch i').toggleClass('fa-spin', normalizedState === 'checking');
    };
    const resetAiApiCheckState = () => {
        aiApiCheckSequence += 1;
        const aiSettings = settings.aiRewrite;
        if (aiSettings.enabled !== true) {
            setAiApiCheckState('disabled', 'AI 改写未启用，开启后再拉取模型列表。');
            return;
        }
        if (!String(aiSettings.baseUrl || '').trim() || !String(aiSettings.apiKey || '')) {
            setAiApiCheckState('missing', '需要先填写 API 地址和 API Key。');
            return;
        }
        setAiApiCheckState('idle');
    };
    const syncAiModelControl = (aiSettings, { rebuild = false } = {}) => {
        const $select = $('#blai-ai-model');
        const $manual = $('#blai-ai-model-manual');
        const { modelOptions } = aiSettings;
        const editing = $manual.is(':focus');
        if (rebuild) {
            if (modelOptions.length && !aiSettings.model && !editing) {
                aiSettings.model = modelOptions[0];
                saveSettingsDebounced();
            }
            const fragment = document.createDocumentFragment();
            modelOptions.forEach(model => fragment.appendChild(new Option(model, model)));
            if (modelOptions.length) fragment.appendChild(new Option('手动填写其他模型…', ''));
            $select.empty().append(fragment).prop('hidden', !modelOptions.length);
        }
        const selected = !editing && modelOptions.includes(aiSettings.model);
        $select.val(selected ? aiSettings.model : '');
        $manual.prop('hidden', selected);
        if (!editing) $manual.val(aiSettings.model);
    };
    const syncAiApiPresetSelect = (aiSettings) => {
        const $select = $('#blai-ai-api-preset');
        if (!$select.length) return;
        const activeName = String(aiSettings.activeApiPreset || '');
        const presetNames = Object.keys(aiSettings.apiPresets || {});
        const fragment = document.createDocumentFragment();
        const placeholder = new Option(presetNames.length > 0 ? '请选择 API 预设' : '暂无 API 预设', '');
        placeholder.disabled = true;
        fragment.appendChild(placeholder);
        presetNames.forEach(name => fragment.appendChild(new Option(name, name)));
        $select.empty().append(fragment).val(activeName);
        syncAiApiPresetLabel(aiSettings);
        $('#blai-ai-api-preset-edit, #blai-ai-api-preset-delete').prop('disabled', !activeName);
    };
    const saveCurrentAiApiPreset = ({ forceNew = false } = {}) => {
        const aiSettings = settings.aiRewrite;
        let name = forceNew ? '' : String(aiSettings.activeApiPreset || '');
        if (!name) {
            const enteredName = prompt('输入 API 预设名称：');
            if (enteredName === null) return false;
            name = String(enteredName || '').trim();
            if (!name) {
                showToast('API 预设名称不能为空');
                return false;
            }
            if (Object.prototype.hasOwnProperty.call(aiSettings.apiPresets, name)
                && !confirm(`API 预设“${name}”已存在，是否覆盖？`)) return false;
        }
        aiSettings.apiPresets[name] = normalizeAiApiPresetEntry(aiSettings);
        aiSettings.activeApiPreset = name;
        saveSettingsDebounced();
        syncAiApiPresetSelect(aiSettings);
        showToast(`API 预设已保存：${name}`);
        return true;
    };
    const renameActiveAiApiPreset = () => {
        const aiSettings = settings.aiRewrite;
        const activeName = String(aiSettings.activeApiPreset || '');
        if (!activeName) return false;
        const enteredName = prompt('输入新的 API 预设名称：', activeName);
        if (enteredName === null) return false;
        const nextName = String(enteredName || '').trim();
        if (!nextName) {
            showToast('API 预设名称不能为空');
            return false;
        }
        if (nextName === activeName) return false;
        if (Object.prototype.hasOwnProperty.call(aiSettings.apiPresets, nextName)) {
            showToast(`API 预设“${nextName}”已存在`);
            return false;
        }
        aiSettings.apiPresets[nextName] = aiSettings.apiPresets[activeName];
        delete aiSettings.apiPresets[activeName];
        aiSettings.activeApiPreset = nextName;
        saveSettingsDebounced();
        syncAiApiPresetSelect(aiSettings);
        showToast(`API 预设已重命名：${nextName}`);
        return true;
    };
    const applyAiApiPreset = (name) => {
        const aiSettings = settings.aiRewrite;
        const preset = aiSettings.apiPresets?.[name];
        if (!preset) return false;
        Object.assign(aiSettings, normalizeAiApiPresetEntry(preset), { activeApiPreset: name });
        saveSettingsDebounced();
        syncAiRewriteSettingsUI();
        syncPresetSaveStateUI({ aiOnly: true });
        resetAiApiCheckState();
        return true;
    };
    const runAiModelsHealthCheck = async () => {
        const aiSettings = settings.aiRewrite;
        if (aiSettings.enabled !== true) {
            setAiApiCheckState('disabled', 'AI 改写未启用，开启后再拉取模型列表。');
            return false;
        }
        const apiurl = String(aiSettings.baseUrl || '').trim();
        const key = String(aiSettings.apiKey || '');
        if (!apiurl || !key) {
            setAiApiCheckState('missing', '需要先填写 API 地址和 API Key。');
            return false;
        }
        const usesNativeModelList = isLukerHost();
        const requestId = ++aiApiCheckSequence;
        // Ruleset switches can replace aiRewrite without changing the connection.
        const isCurrentCheck = () => {
            if (requestId !== aiApiCheckSequence) return false;
            const current = settings.aiRewrite;
            if (current?.enabled === true
                && String(current.baseUrl || '').trim() === apiurl
                && String(current.apiKey || '') === key) return true;
            resetAiApiCheckState();
            return false;
        };
        setAiApiCheckState('checking', `正在${usesNativeModelList ? '通过宿主' : '通过酒馆助手'}从 ${apiurl} 拉取模型列表；不会发送聊天消息。`);
        const tavernHelper = usesNativeModelList ? null : await waitForTavernHelperModelApi();
        if (!isCurrentCheck()) return false;
        if (!usesNativeModelList && !tavernHelper) {
            setAiApiCheckState('failed', 'TavernHelper.getModelList 不可用，请更新或启用酒馆助手。');
            return false;
        }
        try {
            const options = usesNativeModelList
                ? await requestAiModelListViaProxy({ apiurl, key })
                : await tavernHelper.getModelList({ apiurl, key });
            if (!isCurrentCheck()) return false;
            const modelIds = normalizeAiModelOptions(options);
            settings.aiRewrite.modelOptions = modelIds;
            saveSettingsDebounced();
            syncAiModelControl(settings.aiRewrite, { rebuild: true });
            syncAiApiPresetLabel(settings.aiRewrite);
            const selectedModel = String(settings.aiRewrite.model || '').trim();
            const hasSelectedModel = !selectedModel || modelIds.includes(selectedModel);
            const title = hasSelectedModel
                ? `已拉取 ${modelIds.length} 个模型。`
                : `模型列表已拉取，但其中没有当前模型 ${selectedModel}。`;
            setAiApiCheckState('ok', title);
            return true;
        } catch (error) {
            if (!isCurrentCheck()) return false;
            const reason = safeAiRequestError(error).message;
            setAiApiCheckState('failed', `模型列表拉取失败：${reason}`);
            logger.warn(`${usesNativeModelList ? '宿主' : '酒馆助手'}模型列表拉取失败`, reason);
            return false;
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
    const syncAiRewriteSettingsUI = () => {
        const aiSettings = settings.aiRewrite;
        $('#blai-ai-enabled').prop('checked', aiSettings.enabled);
        $('#blai-ai-auto-trigger-enabled').prop('checked', aiSettings.autoTriggerEnabled);
        $('#blai-ai-streaming-enabled').prop('checked', aiSettings.streamingEnabled);
        $('#blai-ai-base-url').val(aiSettings.baseUrl);
        $('#blai-ai-api-key').val(aiSettings.apiKey);
        $('#blai-ai-excluded-parameters').val(aiSettings.excludedParameters);
        $('#blai-ai-additional-parameters').val(aiSettings.additionalParameters);
        $('#blai-ai-http-warning').prop('hidden', isLocalHttpUrl(aiSettings.baseUrl));
        syncXmlScope();
        syncEnabledState();
        syncRequestOptionsValidation(aiSettings);
        syncAiModelControl(aiSettings, { rebuild: true });
        syncAiApiPresetSelect(aiSettings);
        syncPresetAiRewriteGenerationSettingsUI(settings);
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
        if (connectionChanged || key === 'enabled') resetAiApiCheckState();
        if (['excludedParameters', 'additionalParameters', 'streamingEnabled'].includes(key)) {
            syncRequestOptionsValidation(aiSettings);
        }
        if (apiPresetKeys.has(key)) syncAiApiPresetLabel(aiSettings);
        if (rulesetKeys.has(key)) syncPresetSaveStateUI({ aiOnly: true });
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
        $temperatureField.prependTo($generationSection.find('.blai-ai-parameter-grid'));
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
    syncAiRewriteSettingsUI();
    syncPresetSaveStateUI();
    resetAiApiCheckState();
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

    $(document).off('input change', '#blai-ai-excluded-parameters, #blai-ai-additional-parameters').on('input change', '#blai-ai-excluded-parameters, #blai-ai-additional-parameters', function() {
        const key = this.id === 'blai-ai-excluded-parameters' ? 'excludedParameters' : 'additionalParameters';
        updateAiRewriteSetting(key, String($(this).val() || ''));
    });

    $(document).off('change', '#blai-ai-api-preset').on('change', '#blai-ai-api-preset', function() {
        const aiSettings = settings.aiRewrite;
        const nextName = String($(this).val() || '');
        if (!nextName || nextName === aiSettings.activeApiPreset) {
            $(this).val(aiSettings.activeApiPreset);
            return;
        }
        if (isActiveAiApiPresetDirty(aiSettings)
            && !confirm(`API 预设“${aiSettings.activeApiPreset}”有未保存修改，是否放弃并切换？`)) {
            $(this).val(aiSettings.activeApiPreset);
            return;
        }
        applyAiApiPreset(nextName);
    });

    $(document).off('click', '#blai-ai-api-preset-edit').on('click', '#blai-ai-api-preset-edit', function(e) {
        e.preventDefault();
        renameActiveAiApiPreset();
    });

    $(document).off('click', '#blai-ai-api-preset-new').on('click', '#blai-ai-api-preset-new', function(e) {
        e.preventDefault();
        saveCurrentAiApiPreset({ forceNew: true });
    });

    $(document).off('click', '#blai-ai-api-preset-save').on('click', '#blai-ai-api-preset-save', function(e) {
        e.preventDefault();
        saveCurrentAiApiPreset();
    });

    $(document).off('click', '#blai-ai-api-preset-delete').on('click', '#blai-ai-api-preset-delete', async function(e) {
        e.preventDefault();
        const aiSettings = settings.aiRewrite;
        const name = String(aiSettings.activeApiPreset || '');
        if (!name || !aiSettings.apiPresets?.[name]) return;
        if (!await confirmAction(`确定删除 API 预设“${name}”吗？当前输入的连接配置会保留。`)) return;
        delete aiSettings.apiPresets[name];
        aiSettings.activeApiPreset = '';
        saveSettingsDebounced();
        syncAiApiPresetSelect(aiSettings);
        showToast(`已删除 API 预设：${name}`);
    });

    $(document).off('input change', '#blai-ai-base-url').on('input change', '#blai-ai-base-url', function(event) {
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

    $(document).off('input change', '#blai-ai-api-key').on('input change', '#blai-ai-api-key', function() {
        updateAiRewriteSetting('apiKey', String($(this).val() || ''));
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
        const $input = $('#blai-ai-api-key');
        const nextType = $input.attr('type') === 'password' ? 'text' : 'password';
        $input.attr('type', nextType);
        $(this).find('i').attr('class', nextType === 'password' ? 'fas fa-eye' : 'fas fa-eye-slash');
    });

    $(document).off('click', '#blai-ai-api-key-clear').on('click', '#blai-ai-api-key-clear', function(e) {
        e.preventDefault();
        $('#blai-ai-api-key').val('');
        updateAiRewriteSetting('apiKey', '');
        showToast('API Key 已清空');
    });

    $(document).off('click', '#blai-ai-model-fetch').on('click', '#blai-ai-model-fetch', function(e) {
        e.preventDefault();
        return runAiModelsHealthCheck();
    });

    if (settings.enableVisualDiff === false) {
        settings.enableVisualDiff = true;
        saveSettingsDebounced();
        injectDiffButtons();
    }

}
