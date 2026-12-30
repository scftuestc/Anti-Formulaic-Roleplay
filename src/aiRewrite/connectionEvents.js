import { getAppContext } from '../host/appContext.js';
import { confirmAction, showToast } from '../ui/notifications.js';
import { setApiKeyVisible } from '../ui/shell.js';
import { syncAiApiPresetSelect } from './apiPresetEvents.js';
import { resetAiApiCheckState, runAiModelsHealthCheck, syncAiModelControl } from './modelList.js';
import {
    getAiCredentialIssue,
    getAiEndpointIssue,
    getAiProvider,
    getAiProviderModes,
    normalizeAiModelId,
    resolveAiEndpoint,
    snapshotAiConnection,
} from './providers.js';
import { doubaoEndpointModel, getThinkingOptions, isDoubaoEndpoint } from './thinking.js';
import { capabilityChoices, normalizeCustomCapabilities } from './customCapabilities.js';
import { customProfileId, customTokenField } from './customProfile.js';
import { bailianWorkspaceUrl } from './qwen.js';
import {
    syncSamplingPreview,
    syncEnabledState,
    syncProviderOptions,
    syncConnectionUi,
    syncRequestOptionsValidation,
    isLocalHttpUrl,
} from './connectionView.js';

export function applyConnectionChange(aiSettings, key) {
    if (key === 'model') aiSettings.doubaoEndpointModel = '';
    if (['model', 'customProfile', 'customCapabilities', 'doubaoEndpointModel'].includes(key)) {
        aiSettings.thinkingMode = getAiProviderModes(aiSettings).thinkingMode;
        syncProviderOptions(aiSettings);
    }
    const connectionChanged = ['baseUrl', 'apiKey', 'vertexProject', 'vertexRegion'].includes(key);
    if (connectionChanged && aiSettings.openRouterModels) {
        aiSettings.openRouterModels = null;
        syncProviderOptions(aiSettings);
    }
    if (connectionChanged && aiSettings.modelOptions.length) {
        aiSettings.modelOptions = [];
        syncAiModelControl(aiSettings, { rebuild: true });
    }
    if (key === 'baseUrl') $('#blai-ai-http-warning').prop('hidden', isLocalHttpUrl(aiSettings.baseUrl));
    if (connectionChanged) resetAiApiCheckState(aiSettings);
    if (['excludedParameters', 'additionalParameters', 'streamingEnabled'].includes(key)) {
        syncRequestOptionsValidation(aiSettings);
    }
}

export function bindConnectionEvents(settings, updateAiRewriteSetting, resetTest) {
    const { saveSettingsDebounced } = getAppContext();

    $(document).off('change', '#blai-ai-streaming-enabled').on('change', '#blai-ai-streaming-enabled', function() {
        updateAiRewriteSetting('streamingEnabled', $(this).prop('checked') === true);
    });

    $(document).off('change', '#blai-ai-doubao-endpoint-model').on('change', '#blai-ai-doubao-endpoint-model', function() {
        const ai = settings.aiRewrite;
        if (!isDoubaoEndpoint(ai)) return;
        updateAiRewriteSetting('doubaoEndpointModel', doubaoEndpointModel({ ...ai, doubaoEndpointModel: $(this).val() }));
    });

    for (const key of Object.keys(capabilityChoices)) {
        const selector = '#blai-ai-cap-' + key;
        $(document).off('change', selector).on('change', selector, function() {
            const ai = settings.aiRewrite;
            if (ai.providerId !== 'custom') return;
            const customCapabilities = { ...ai.customCapabilities, [key]: $(this).val() };
            updateAiRewriteSetting('customCapabilities', normalizeCustomCapabilities({ providerId: 'custom', customCapabilities }));
        });
    }

    $(document).off('change', '#blai-ai-custom-token-field').on('change', '#blai-ai-custom-token-field', function() {
        if (settings.aiRewrite.providerId !== 'custom') return;
        updateAiRewriteSetting('customTokenField', customTokenField({ providerId: 'custom', customTokenField: $(this).val() }));
    });

    $(document).off('change', '#blai-ai-custom-profile').on('change', '#blai-ai-custom-profile', function() {
        if (settings.aiRewrite.providerId !== 'custom') return;
        updateAiRewriteSetting('customProfile', customProfileId({ providerId: 'custom', customProfile: $(this).val() }));
    });

    $(document).off('change', '#blai-ai-thinking-mode, #blai-ai-json-mode').on('change', '#blai-ai-thinking-mode, #blai-ai-json-mode', function() {
        const ai = settings.aiRewrite;
        const key = this.id === 'blai-ai-thinking-mode' ? 'thinkingMode' : 'jsonMode';
        if (key === 'thinkingMode' ? !getThinkingOptions(ai).modes.includes($(this).val()) : !getAiProvider(ai.providerId).jsonOutput) return;
        updateAiRewriteSetting(key, getAiProviderModes({ ...ai, [key]: $(this).val() })[key]);
        if (key === 'thinkingMode') $('#blai-ai-thinking-warning').prop('hidden', true).text('');
    });

    $(document).off('input change', '#blai-ai-excluded-parameters, #blai-ai-additional-parameters').on('input change', '#blai-ai-excluded-parameters, #blai-ai-additional-parameters', function() {
        const key = this.id === 'blai-ai-excluded-parameters' ? 'excludedParameters' : 'additionalParameters';
        updateAiRewriteSetting(key, String($(this).val() || ''));
    });

    $(document).off('input change', '#blai-ai-vertex-project, #blai-ai-vertex-region').on('input change', '#blai-ai-vertex-project, #blai-ai-vertex-region', function(event) {
        if (settings.aiRewrite.providerId !== 'vertexai') return;
        const key = this.id === 'blai-ai-vertex-project' ? 'vertexProject' : 'vertexRegion';
        const value = String($(this).val() || '').trim() || (key === 'vertexRegion' ? 'global' : '');
        updateAiRewriteSetting(key, value);
        if (event.type === 'change') $(this).val(value);
    });

    const connectionSelectors = '#blai-ai-provider, #blai-ai-vertex-auth, #blai-ai-endpoint';
    $(document).off('change', connectionSelectors).on('change', connectionSelectors, async function() {
        const aiSettings = settings.aiRewrite;
        const { providerId, activeApiPreset, baseUrl, vertexAuth } = aiSettings;
        const current = getAiProvider(providerId);
        const selected = $(this).val();
        const next = this.id === 'blai-ai-provider' ? getAiProvider(selected) : current;
        const connection = { providerId: next.id };
        let previous = current.id, label = next.label;
        if (this.id === 'blai-ai-endpoint') {
            if (!current.endpoints || baseUrl === selected) return;
            previous = baseUrl;
            $(this).val(previous);
            if (current.id === 'bailian' && selected === 'workspace') {
                const host = prompt('请粘贴百炼业务空间的 API Host，例如 llm-xxx.cn-beijing.maas.aliyuncs.com');
                if (!host) return;
                connection.baseUrl = bailianWorkspaceUrl(host);
                if (!connection.baseUrl) {
                    showToast('无法识别百炼业务空间域名，已保留原连接。请从控制台复制 API Host。');
                    return;
                }
                if (connection.baseUrl === baseUrl) return;
                label += ' · ' + new URL(connection.baseUrl).hostname;
            } else {
                if (!Object.hasOwn(current.endpoints, selected) || getAiEndpointIssue(current.id, selected)) return;
                label += ' · ' + current.endpoints[selected];
                connection.baseUrl = selected;
            }
        } else if (this.id === 'blai-ai-vertex-auth') {
            if (current.id !== 'vertexai' || vertexAuth === selected) return;
            previous = vertexAuth;
            label += ' · ' + selected;
            connection.vertexAuth = selected;
        } else if (next.id === current.id) return;
        if (aiSettings.apiKey || aiSettings.model || aiSettings.modelOptions.length || aiSettings.customCapabilities
            || aiSettings.additionalParameters || aiSettings.excludedParameters
            || aiSettings.vertexProject || (current.id === 'custom' && aiSettings.baseUrl)) {
            $(this).val(previous);
            if (!await confirmAction(`切换到「${label}」将替换当前地址并清空 API Key 或令牌、项目设置、模型列表、所选模型、能力覆盖和高级请求参数。已保存的 API 预设不受影响，是否继续？`)) return;
            if (settings.aiRewrite !== aiSettings || aiSettings.providerId !== providerId || aiSettings.activeApiPreset !== activeApiPreset
                || aiSettings.baseUrl !== baseUrl || aiSettings.vertexAuth !== vertexAuth) return;
        }
        // A new connection must not overwrite the last preset on save. Allow reselecting it directly.
        Object.assign(aiSettings, snapshotAiConnection({
            ...connection,
            streamingEnabled: next.id !== 'deepseek' && aiSettings.streamingEnabled,
        }), { activeApiPreset: '', modelOptions: [] });
        syncConnectionUi(aiSettings, resetTest);
        syncAiApiPresetSelect(aiSettings);
        syncSamplingPreview(aiSettings);
        saveSettingsDebounced();
    });

    $(document).off('input change', '#blai-ai-base-url').on('input change', '#blai-ai-base-url', function(event) {
        const provider = getAiProvider(settings.aiRewrite.providerId);
        if (provider.id !== 'custom') {
            $(this).val(settings.aiRewrite.baseUrl);
            return;
        }
        const value = String($(this).val() || '').trim();
        updateAiRewriteSetting('baseUrl', value);
        if (event.type === 'change') $(this).val(value);
    });

    $(document).off('input change', '#blai-ai-api-key').on('input change', '#blai-ai-api-key', function(event) {
        const input = $(this).val();
        const { providerId, baseUrl, apiKey } = resolveAiEndpoint({ ...settings.aiRewrite, apiKey: input });
        if (!apiKey && String(input).trim() && event.type === 'change') {
            showToast(getAiCredentialIssue(providerId, baseUrl, input) || '当前地址与供应商不符，请重新选择连接。');
        }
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
        updateAiRewriteSetting('model', normalizeAiModelId(settings.aiRewrite.providerId, $(this).val()));
        if (event.type === 'change') syncAiModelControl(settings.aiRewrite);
    });

    for (const field of ['additional', 'excluded']) {
        const clear = '#blai-ai-clear-' + field;
        $(document).off('click', clear).on('click', clear, () => {
            $('#blai-ai-' + field + '-parameters').val('');
            updateAiRewriteSetting(field + 'Parameters', '');
        });
    }

    $(document).off('click', '#blai-ai-api-key-reveal').on('click', '#blai-ai-api-key-reveal', function(e) {
        e.preventDefault();
        setApiKeyVisible($('#blai-ai-api-key').attr('type') === 'password');
    });

    $(document).off('click', '#blai-ai-api-key-clear').on('click', '#blai-ai-api-key-clear', function(e) {
        e.preventDefault();
        $('#blai-ai-api-key').val('');
        setApiKeyVisible(false);
        updateAiRewriteSetting('apiKey', '');
        showToast('已清空当前凭据，已保存的预设未修改');
    });

    $(document).off('click', '#blai-ai-model-fetch').on('click', '#blai-ai-model-fetch', async function(e) {
        e.preventDefault();
        const before = settings.aiRewrite.model;
        const ok = await runAiModelsHealthCheck(settings);
        if (ok && (before !== settings.aiRewrite.model || settings.aiRewrite.providerId === 'openrouter')) resetTest();
        if (ok) {
            syncEnabledState(settings.aiRewrite);
            syncProviderOptions(settings.aiRewrite);
            syncSamplingPreview(settings.aiRewrite);
        }
        return ok;
    });
}
