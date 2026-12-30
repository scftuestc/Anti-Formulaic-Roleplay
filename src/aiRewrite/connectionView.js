import { setApiKeyVisible } from '../ui/shell.js';
import { formatAiSamplingPreview } from './samplingPreview.js';
import { resetAiApiCheckState, syncAiModelControl } from './modelList.js';
import { aiProviderGroups, aiProviders, getAiEndpointIssue, getAiProtocol, getAiProvider, getAiProviderModes } from './providers.js';
import { parseAiRequestOptions } from './requestOptions.js';
import { getAiSettingsIssue } from './task.js';
import { getAiXmlScopeTag } from './matching.js';
import { formatAiRuleStatus } from '../rules/view.js';
import { doubaoEndpointModel, doubaoEndpointModels, getThinkingOptions, isDoubaoEndpoint, thinkingLabels } from './thinking.js';
import { capabilityChoices, normalizeCustomCapabilities } from './customCapabilities.js';
import { customProfiles, customProfileId, customTokenField, promptOnly, resolveCustomProfile } from './customProfile.js';
import { bailianWorkspaceUrl } from './qwen.js';

export function syncSamplingPreview(aiSettings) {
    $('#blai-ai-sampling-preview').text(formatAiSamplingPreview(aiSettings, { keepValuesTogether: true, includeAdjustments: true }));
}

function setHelpText(selector, text) {
    $(selector).text((text || '').replace(/。$/u, ''));
}

export function populateProviderOptions() {
    const providers = document.createDocumentFragment();
    providers.appendChild(new Option(aiProviders.custom.label, aiProviders.custom.id));
    for (const [region, templates] of Object.entries(aiProviderGroups)) {
        const group = document.createElement('optgroup');
        group.label = region;
        for (const { id, label } of Object.values(templates)) group.appendChild(new Option(label, id));
        providers.appendChild(group);
    }
    $('#blai-ai-provider').empty().append(providers);
    const profiles = document.createDocumentFragment();
    for (const [id, label] of Object.entries(customProfiles)) profiles.appendChild(new Option(label, id));
    $('#blai-ai-custom-profile').empty().append(profiles);
    function populateChoice(selector, initial, choices) {
        const options = document.createDocumentFragment();
        options.appendChild(new Option(initial, ''));
        for (const [value, label] of Object.entries(choices)) options.appendChild(new Option(label, value));
        $(selector).empty().append(options);
    }
    populateChoice('#blai-ai-doubao-endpoint-model', '未指定型号', doubaoEndpointModels);
    for (const [key, choices] of Object.entries(capabilityChoices)) {
        populateChoice('#blai-ai-cap-' + key, '跟随参数匹配', choices);
    }
}

export function isLocalHttpUrl(value) {
    try {
        const parsed = new URL(String(value || '').trim());
        if (parsed.protocol !== 'http:') return true;
        return ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'].includes(parsed.hostname);
    } catch {
        return true;
    }
}

export function syncRequestOptionsValidation(aiSettings) {
    let requestOptionsError = '';
    let invalid;
    try { parseAiRequestOptions(aiSettings); }
    catch (error) {
        invalid = error.optionField || 'additional';
        requestOptionsError = error.message;
    }
    const configured = aiSettings.additionalParameters.trim() || aiSettings.excludedParameters.trim();
    $('#blai-ai-request-options-state').text(requestOptionsError ? '参数格式有误' : configured ? '已自定义' : '使用默认请求参数');
    if (requestOptionsError) $('#blai-ai-request-options').prop('open', true);
    for (const field of ['additional', 'excluded']) {
        $('#blai-ai-' + field + '-parameters').attr('aria-invalid', String(invalid === field));
    }
    $('#blai-ai-request-options-error').text(requestOptionsError).prop('hidden', !requestOptionsError);
}

export function syncEnabledState(ai) {
    const issue = getAiSettingsIssue(ai)?.code;
    const status = formatAiRuleStatus(ai, issue);
    const { startTag } = getAiXmlScopeTag(ai);
    const scope = startTag ? '仅改写 ' + startTag + ' 内的正文' : '整条消息';
    const fallback = issue && ai.autoTriggerEnabled ? ' · 可能执行程序回退' : '';
    $('#blai-ai-enabled-status').text(`${status} · ${scope}${fallback}`);
    const configure = issue && issue !== 'disabled';
    $('#blai-rule-settings-link').text(configure ? '去 AI 配置' : '改写配置')
        .attr('data-page-target', configure ? 'ai' : 'clean');
}

export function syncProviderOptions(aiSettings) {
    const provider = getAiProvider(aiSettings.providerId);
    const custom = provider.id === 'custom';
    const profile = custom ? resolveCustomProfile(aiSettings) : provider;
    const usePrompt = promptOnly(profile.id, custom ? profile.model : aiSettings.model, aiSettings);
    $('.blai-ai-custom-option').prop('hidden', !custom);
    $('#blai-ai-custom-profile').val(customProfileId(aiSettings));
    $('#blai-ai-custom-token-field').val(customTokenField(aiSettings));
    $('#blai-ai-doubao-endpoint').prop('hidden', !isDoubaoEndpoint(aiSettings));
    $('#blai-ai-doubao-endpoint-model').val(doubaoEndpointModel(aiSettings));
    $('#blai-ai-custom-capabilities').prop('hidden', !custom);
    const caps = normalizeCustomCapabilities(aiSettings);
    for (const key of Object.keys(capabilityChoices)) $('#blai-ai-cap-' + key).val(caps?.[key] ?? '');
    $('#blai-ai-cap-state').text(caps ? '已覆盖 ' + Object.keys(caps).length + ' 项' : '跟随参数匹配');
    if (custom) setHelpText('#blai-ai-custom-help', '当前匹配「' + customProfiles[profile.id] + '」。只调整请求参数，保留地址、密钥和模型 ID。'
        + (usePrompt ? '使用提示词约束 JSON。' : ''));
    $('.blai-ai-json-option').prop('hidden', !provider.jsonOutput || usePrompt);
    const { modes, help } = getThinkingOptions(aiSettings);
    $('.blai-ai-thinking-option').prop('hidden', !modes.length);
    const options = document.createDocumentFragment();
    for (const value of modes) options.appendChild(new Option(thinkingLabels[value], value));
    const mode = getAiProviderModes(aiSettings).thinkingMode;
    $('#blai-ai-thinking-mode').empty().append(options).val(mode).prop('disabled', modes.length < 2);
    const fallback = modes.length && aiSettings.thinkingMode && mode !== aiSettings.thinkingMode;
    $('#blai-ai-thinking-warning').prop('hidden', !fallback)
        .text(fallback ? '当前接口不支持已保存的思考强度，实际使用「' + thinkingLabels[mode] + '」' : '');
    setHelpText('#blai-ai-thinking-help', help);
}

export function syncConnectionUi(aiSettings, resetTest) {
    const provider = getAiProvider(aiSettings.providerId);
    $('#blai-ai-provider').val(provider.id);
    $('.blai-ai-endpoint-option').prop('hidden', !provider.endpoints);
    const sites = document.createDocumentFragment();
    if (provider.id === 'bailian') {
        const workspace = bailianWorkspaceUrl(aiSettings.baseUrl);
        if (workspace) sites.appendChild(new Option('业务空间 · ' + new URL(workspace).hostname, workspace));
        sites.appendChild(new Option('填写业务空间域名…', 'workspace'));
    }
    for (const [url, label] of Object.entries(provider.endpoints || {})) {
        const option = new Option(label, url);
        option.disabled = Boolean(getAiEndpointIssue(provider.id, url));
        sites.appendChild(option);
    }
    $('#blai-ai-endpoint').empty().append(sites).val(aiSettings.baseUrl);
    setHelpText('#blai-ai-endpoint-help', provider.endpointHelp);
    const vertex = provider.id === 'vertexai';
    const project = vertex && aiSettings.vertexAuth !== 'express';
    $('.blai-ai-vertex-option').prop('hidden', !vertex);
    $('.blai-ai-vertex-project').prop('hidden', !project);
    $('#blai-ai-vertex-auth').val(aiSettings.vertexAuth);
    $('#blai-ai-vertex-project').val(aiSettings.vertexProject);
    $('#blai-ai-vertex-region').val(aiSettings.vertexRegion);
    $('#blai-ai-key-label').text(project ? 'OAuth 访问令牌' : 'API Key');
    $('#blai-ai-json-mode').val(aiSettings.jsonMode);
    $('#blai-ai-streaming-enabled').prop('checked', aiSettings.streamingEnabled);
    const protocol = provider.nativeProtocol && getAiProtocol(provider.id, aiSettings) === 'chat-completions'
        ? 'OpenAI 兼容对话补全' : provider.protocol;
    const details = [provider.apiName, protocol];
    if (!provider.jsonOutput) details.push('提示词约束 JSON');
    if (provider.id === 'anthropic') details.push('支持的型号可用严格 JSON，其他型号使用提示词约束');
    if (provider.credentialHint) details.push(provider.credentialHint);
    setHelpText('#blai-ai-provider-protocol', details.filter(Boolean).join(' · '));
    $('#blai-ai-url-auto').prop('hidden', provider.id === 'custom');
    $('#blai-ai-base-url').prop('readOnly', provider.id !== 'custom').val(aiSettings.baseUrl);
    setApiKeyVisible(false);
    $('#blai-ai-api-key').val(aiSettings.apiKey);
    $('#blai-ai-excluded-parameters').val(aiSettings.excludedParameters);
    $('#blai-ai-additional-parameters').val(aiSettings.additionalParameters);
    $('#blai-ai-http-warning').prop('hidden', isLocalHttpUrl(aiSettings.baseUrl));
    syncRequestOptionsValidation(aiSettings);
    syncAiModelControl(aiSettings, { rebuild: true });
    syncProviderOptions(aiSettings);
    resetAiApiCheckState(aiSettings);
    resetTest();
    syncEnabledState(aiSettings);
}
