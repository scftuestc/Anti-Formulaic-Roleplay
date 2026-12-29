/**
 * Owns application of a selected/effective Preset to authoritative Veridis settings,
 * including rule and prompt snapshots. It does not own
 * Preset event registration.
 */
import { defaultAiRewriteSettings, extensionName, isKnownBuiltInAiRewritePrompt } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { markRulesDataDirty } from '../rules/state.js';
import { markPresetsUiDirty, presetsRuntimeState } from './state.js';
import { logger } from '../log.js';
import { getCurrentCharacterContext, getCurrentChatCompletionPresetName } from '../host/context.js';
import { renderRuleGrid } from '../rules/view.js';
import {
    applyPresetAiSettings, buildPresetEntry, deepClone, getCurrentPresetAiRewriteSettings,
    getPresetAiRewriteSettings, getPresetRules, hasPresetContentChanges, snapshotPresetDraft,
} from './model.js';
import { ensureBuiltinPreset } from './builtin.js';
import { getPresetForCharacter } from './bindings.js';
import { refreshCharacterBindingUi, syncPresetPromptUi, updateToolbarUi } from './view.js';
import { showRiskConfirmModal } from '../ui/notifications.js';

export function hasActivePresetUnsavedChanges() {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const active = settings.activePreset;
    if (!active) return false;
    return hasPresetContentChanges(settings.rules || [], settings.presets[active] || [], settings.aiRewrite);
}

function applyPresetAiRewriteSettings(settings, presetEntry) {
    const presetAiRewrite = getPresetAiRewriteSettings(presetEntry);
    if (!presetAiRewrite) return;
    applyPresetAiSettings(settings, presetAiRewrite);
    syncPresetPromptUi(settings);
}

export function refreshPresetUi() {
    updateToolbarUi();
    renderRuleGrid();
}

export function applyPresetByName(name, options = {}) {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const presetName = String(name || '');
    ensureBuiltinPreset(settings);
    const presetExists = !!(presetName && settings.presets?.[presetName]);
    const presetEntry = presetExists ? settings.presets[presetName] : null;
    presetsRuntimeState.skippedBinding = null;
    settings.activePreset = presetExists ? presetName : '';
    settings.rules = presetExists ? deepClone(getPresetRules(presetEntry)) : [];
    if (presetExists) applyPresetAiRewriteSettings(settings, presetEntry);
    markRulesDataDirty();
    saveSettingsDebounced();
    logger.info(`切换规则集: ${presetName || '(临时规则)'}, 存在=${presetExists}`);
    if (!options.skipRender) refreshPresetUi();
}

export function hasTemporaryDraft(settings) {
    if (settings.rules?.length) return true;
    const prompt = settings.aiRewrite?.promptTemplate;
    return Boolean(prompt) && prompt !== defaultAiRewriteSettings.promptTemplate && !isKnownBuiltInAiRewritePrompt(prompt);
}

async function applyCharacterPresetBindingNow(force, options) {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const context = getCurrentCharacterContext();
    const chatCompletionPresetName = getCurrentChatCompletionPresetName();
    const bindingSignature = `${context.key || ''}\n${chatCompletionPresetName || ''}`;
    const bindingContextChanged = bindingSignature !== presetsRuntimeState.lastPresetBindingSignature;
    if (!force && !bindingContextChanged) return;
    presetsRuntimeState.lastPresetBindingSignature = bindingSignature;
    presetsRuntimeState.skippedBinding = null;

    const presetName = getPresetForCharacter(context.key, { chatCompletionPresetName });
    const activePreset = String(settings.activePreset || '');
    if (presetName && presetName !== activePreset) {
        if (activePreset ? hasActivePresetUnsavedChanges() : hasTemporaryDraft(settings)) {
            const before = snapshotPresetDraft(settings, presetName);
            const confirmUnsaved = typeof options?.confirmUnsaved === 'function'
                ? options.confirmUnsaved
                : showRiskConfirmModal;
            const question = activePreset
                ? `当前规则集 "${activePreset}" 有未保存的规则或提示词改动。\n\n是否先保存当前规则集，再自动切换到绑定规则集 "${presetName}"？`
                : `是否放弃当前临时规则和提示词，切换到绑定规则集 "${presetName}"？\n\n临时内容不会另存。`;
            let confirmed = false;
            try {
                confirmed = await confirmUnsaved(question + '\n点击“取消”保留当前内容并跳过这次自动切换。');
            } catch (error) {
                logger.warn('自动规则集绑定确认失败，已保留当前规则', error);
            }
            if (!confirmed) {
                presetsRuntimeState.skippedBinding = { activePreset, presetName, characterKey: context.key, chatCompletionPresetName };
                logger.info('自动绑定跳过：已保留当前规则和提示词');
                refreshCharacterBindingUi();
                return;
            }
            const currentContext = getCurrentCharacterContext();
            const currentChatCompletionPresetName = getCurrentChatCompletionPresetName();
            const currentTargetPreset = getPresetForCharacter(currentContext.key, {
                chatCompletionPresetName: currentChatCompletionPresetName,
            });
            if (currentContext.key !== context.key || currentChatCompletionPresetName !== chatCompletionPresetName
                || getAppContext().extension_settings[extensionName] !== settings || currentTargetPreset !== presetName
                || before !== snapshotPresetDraft(settings, presetName)) {
                logger.info('自动绑定跳过：确认期间绑定上下文、规则集或草稿已变化');
                refreshCharacterBindingUi();
                return;
            }
            if (activePreset) {
                settings.presets[activePreset] = buildPresetEntry(settings.rules, getCurrentPresetAiRewriteSettings(settings.aiRewrite));
                markPresetsUiDirty(true);
                saveSettingsDebounced();
            }
        }
        applyPresetByName(presetName);
        return;
    }
    refreshCharacterBindingUi();
}

let pendingCharacterPresetBinding = Promise.resolve();

export function applyCharacterPresetBinding(force = false, options = {}) {
    const run = () => applyCharacterPresetBindingNow(force, options);
    const next = pendingCharacterPresetBinding.then(run, run);
    pendingCharacterPresetBinding = next.catch(() => {});
    return next;
}
