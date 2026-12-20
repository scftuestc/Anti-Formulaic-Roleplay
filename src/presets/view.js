/**
 * Owns Preset toolbar, binding, and preset-owned AI-generation DOM projection.
 * This module does not own Preset selection, binding cleanup, or settings persistence.
 */
import { defaultAiRewriteSettings, extensionName } from '../settings/defaults.js';
import { syncAiApiPresetLabel } from '../aiRewrite/apiPresets.js';
import { formatAiSamplingPreview } from '../aiRewrite/samplingPreview.js';
import { getAppContext } from '../host/appContext.js';
import { presetsRuntimeState, markPresetsUiDirty } from './state.js';
import { getCurrentCharacterContext, getCurrentChatCompletionPresetName } from '../host/context.js';
import { getPresetBindingInspection, getPresetBindingResolution, getPresetBindingUsage } from './bindings.js';
import { isBuiltinPreset } from './builtin.js';
import { hasPresetAiRewriteChanges, hasPresetRuleChanges, resolveAiSamplingSettings } from './model.js';
import { safeHtml } from '../ui/html.js';

function getAiTimeoutSeconds(timeoutMs) {
    const parsed = Number(timeoutMs);
    const fallback = Number(defaultAiRewriteSettings.timeoutMs) || 120000;
    const normalizedMs = Number.isFinite(parsed) ? parsed : fallback;
    return Math.min(Math.max(Math.round(normalizedMs / 1000), 1), 120);
}

export const samplingFields = {
    'blai-ai-temperature': 'temperature',
    'blai-ai-top-p': 'topP',
    'blai-ai-top-k': 'topK',
    'blai-ai-frequency-penalty': 'frequencyPenalty',
    'blai-ai-presence-penalty': 'presencePenalty',
    'blai-ai-repetition-penalty': 'repetitionPenalty',
    'blai-ai-max-tokens': 'maxTokens',
};

function setValueIfNotFocused(selector, value) {
    const $field = $(selector);
    if (!$field.is(':focus')) $field.val(value);
}

export function syncAiSamplingUI(aiSettings, changedKey) {
    const overrides = aiSettings.samplingOverrides ?? {};
    for (const [id, key] of Object.entries(samplingFields)) {
        if (!changedKey || changedKey === key) {
            setValueIfNotFocused(`#${id}`, aiSettings[key]);
            $(`#${id}-override`).attr('placeholder', aiSettings[key]);
        }
        if (!changedKey || changedKey === 'samplingOverrides') setValueIfNotFocused(`#${id}-override`, overrides[key] ?? '');
    }
    if (!changedKey || changedKey === 'samplingOverrides') {
        const count = Object.keys(overrides).length;
        $('#blai-ai-override-count').text(count ? `已覆盖 ${count} 项` : '全部跟随 API');
        $('#blai-ai-follow-api').prop('disabled', !count);
    }
    $('#blai-ai-sampling-preview').text(formatAiSamplingPreview({ ...aiSettings, ...resolveAiSamplingSettings(aiSettings) }));
}

export function syncPresetAiRewriteGenerationSettingsUI(settings) {
    const aiSettings = {
        ...defaultAiRewriteSettings,
        ...(settings?.aiRewrite && typeof settings.aiRewrite === 'object' ? settings.aiRewrite : {}),
    };
    $('#blai-ai-protect-comments').prop('checked', aiSettings.protectXmlComments === true);
    syncAiSamplingUI(aiSettings);
    setValueIfNotFocused('#blai-ai-timeout', getAiTimeoutSeconds(aiSettings.timeoutMs));
    setValueIfNotFocused('#blai-ai-max-retries', aiSettings.maxRetries);
    setValueIfNotFocused('#blai-ai-max-items', aiSettings.maxItemsPerRequest);
    setValueIfNotFocused('#blai-ai-max-context', aiSettings.maxContextChars);
    setValueIfNotFocused('#blai-ai-prompt', aiSettings.promptTemplate || defaultAiRewriteSettings.promptTemplate);
    setValueIfNotFocused('#blai-ai-prompt-expanded', aiSettings.promptTemplate || defaultAiRewriteSettings.promptTemplate);
    syncAiApiPresetLabel(aiSettings);
}

function formatBindingList(names = []) {
    if (!names.length) return '';
    const shown = names.slice(0, 2).join('、');
    return names.length > 2 ? `${shown} 等 ${names.length} 个` : shown;
}

function syncBindingButton($button, active, disabled, title) {
    $button.prop('disabled', disabled)
        .attr('aria-pressed', String(active))
        .attr('title', title);
}

export function refreshCharacterBindingUI() {
    const $defaultBtn = $('#blai-default-toggle');
    if (!$defaultBtn.length) return;
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const context = getCurrentCharacterContext();
    const activePreset = String(settings.activePreset || '');
    const chatCompletionPresetName = getCurrentChatCompletionPresetName();
    const bindingResolution = getPresetBindingResolution(context.key, { chatCompletionPresetName });
    const currentBound = bindingResolution.characterPreset;
    const currentChatBound = bindingResolution.chatCompletionPreset;
    const bindingInspection = getPresetBindingInspection();
    const activeUsage = getPresetBindingUsage(activePreset);

    const isDefaultActive = !!(activePreset && settings.defaultPreset === activePreset);
    syncBindingButton($defaultBtn, isDefaultActive, !activePreset,
        activePreset ? (isDefaultActive ? `已设为全局默认：${activePreset}（点击取消）` : `将当前规则集设为全局默认：${activePreset}`) : '请先选择一个规则集');

    const isCharacterBound = !!(context.key && activePreset && currentBound === activePreset);
    const isChatPresetBound = !!(chatCompletionPresetName && activePreset && currentChatBound === activePreset);
    const roleBindingWillSwitchFromChatPreset = !!(activePreset && activeUsage.hasChatCompletionPresetBindings && !isCharacterBound);
    const chatPresetBindingWillSwitchFromRole = !!(activePreset && activeUsage.hasCharacterBindings && !isChatPresetBound);
    $('#blai-tools-global-preset').text(settings.defaultPreset || '无');
    $('#blai-tools-character-context').text(context.key ? context.name : '无');
    $('#blai-tools-character-binding').text(currentBound || '未绑定');
    $('#blai-tools-chat-context').text(chatCompletionPresetName || '无');
    $('#blai-tools-chat-binding').text(currentChatBound || '未绑定');
    $('#blai-tools-global-preset').closest('.blai-tools-binding-item').toggleClass('is-bound', !!settings.defaultPreset);
    $('#blai-tools-character-binding').closest('.blai-tools-binding-item').toggleClass('is-bound', !!currentBound);
    $('#blai-tools-chat-binding').closest('.blai-tools-binding-item').toggleClass('is-bound', !!currentChatBound);
    const renderInspectionRows = (selector, entries, emptyText) => {
        const $list = $(selector).empty();
        if (!entries.length) {
            $('<span>', { class: 'blai-tools-binding-detail-empty', text: emptyText }).appendTo($list);
            return;
        }
        entries.forEach(({ name, presetName }) => {
            const $row = $('<div>', { class: 'blai-tools-binding-detail-row' });
            $('<span>', { text: name }).appendTo($row);
            $('<strong>', { text: presetName }).appendTo($row);
            $row.appendTo($list);
        });
    };
    renderInspectionRows('#blai-tools-character-detail-list', bindingInspection.characterBindings, '暂无角色绑定');
    renderInspectionRows('#blai-tools-chat-detail-list', bindingInspection.chatCompletionPresetBindings, '暂无补全预设绑定');

    syncBindingButton($('#blai-bind-current-character'), isCharacterBound, !activePreset || !context.key, !activePreset
        ? '请先选择规则集'
        : !context.key
            ? '未检测到角色'
            : roleBindingWillSwitchFromChatPreset
                ? `切换为角色绑定，会移除：${formatBindingList(activeUsage.chatCompletionPresetNames)}`
                : currentBound && currentBound !== activePreset
                    ? `当前角色已绑定 ${currentBound}，点击改绑`
                    : isCharacterBound ? `取消当前角色绑定：${activePreset}` : `使用规则集：${activePreset}`);

    syncBindingButton($('#blai-bind-current-chat-preset'), isChatPresetBound, !activePreset || !chatCompletionPresetName, !activePreset
        ? '请先选择规则集'
        : !chatCompletionPresetName
            ? '未检测到 ST 对话补全预设'
            : chatPresetBindingWillSwitchFromRole
                ? `切换为对话补全预设绑定，会移除角色绑定：${activeUsage.characterKeys.length} 个`
                : currentChatBound && currentChatBound !== activePreset
                    ? `当前对话预设已绑定 ${currentChatBound}，点击改绑`
                    : isChatPresetBound ? `取消对话补全预设绑定：${activePreset}` : `跟随对话预设：${chatCompletionPresetName}`);
}

export function syncPresetSaveStateUI({ aiOnly = false } = {}) {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const { activePreset, rules, aiRewrite } = settings;
    const saved = settings.presets?.[activePreset];
    // Only AI input may reuse this result. Switch and discard decisions always compare live data.
    const previous = presetsRuntimeState.ruleComparison;
    if (!aiOnly || !previous || previous.rules !== rules || previous.saved !== saved) {
        presetsRuntimeState.ruleComparison = { rules, saved, changed: !!activePreset && hasPresetRuleChanges(rules, saved) };
    }
    const hasUnsavedChanges = !!activePreset
        && (presetsRuntimeState.ruleComparison.changed || hasPresetAiRewriteChanges(aiRewrite, saved));
    const actionLabel = hasUnsavedChanges ? '保存当前规则集（有未保存改动）' : '保存当前规则集';
    $('#blai-preset-save-state')
        .text(hasUnsavedChanges ? '未保存' : '')
        .prop('hidden', !hasUnsavedChanges);
    $('#blai-preset-save')
        .toggleClass('blai-has-unsaved-changes', hasUnsavedChanges)
        .attr('title', hasUnsavedChanges
            ? '当前规则集有未保存的规则或 AI 生成设置改动；点击保存'
            : actionLabel)
        .attr('aria-label', actionLabel);
}

export function updateToolbarUI() {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const $select = $('#blai-preset-select');
    if (!$select.length) return;

    if (presetsRuntimeState.presetsUiDirty || !$select.children().length) {
        const presetNames = settings.presets ? Object.keys(settings.presets) : [];
        const optionsHtml = ['<option value="">-- 临时规则（未保存为规则集） --</option>']
            .concat(presetNames.map((name) => `<option value="${safeHtml(name)}">${safeHtml(name)}</option>`))
            .join('');
        $select.html(optionsHtml);
        markPresetsUiDirty(false);
    }
    $select.val(settings.activePreset || '');

    const builtinActive = isBuiltinPreset(settings.activePreset);
    const builtinActionTitle = builtinActive ? '内置规则集不能删除或重命名' : '';
    $('#blai-preset-delete, #blai-preset-rename')
        .prop('disabled', builtinActive)
        .attr('aria-disabled', String(builtinActive))
        .attr('title', builtinActionTitle);

    refreshCharacterBindingUI();
}
