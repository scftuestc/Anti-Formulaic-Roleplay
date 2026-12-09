/**
 * Owns application of a selected/effective Preset to authoritative Veridis settings,
 * including Rule/AI-generation snapshot application and persistence. It does not own
 * Preset event registration.
 */
import { defaultAiRewriteSettings, extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { markRulesDataDirty } from '../rules/state.js';
import { markPresetsUiDirty, presetsRuntimeState } from './state.js';
import { logger } from '../log.js';
import { getCurrentCharacterContext, getCurrentChatCompletionPresetName } from '../host/context.js';
import { deepClone } from './model.js';
import { renderTags } from '../rules/view.js';
import { buildPresetEntry, getCurrentPresetAiRewriteSettings, getPresetAiRewriteSettings, getPresetRules } from './model.js';
import { ensureBuiltinPreset } from './builtin.js';
import { getPresetForCharacter } from './bindings.js';
import { refreshCharacterBindingUI, syncPresetAiRewriteGenerationSettingsUI, updateToolbarUI } from './view.js';
import { showRiskConfirmModal } from '../ui/notifications.js';

function normalizeRulesForPresetComparison(rules) {
    return (Array.isArray(rules) ? rules : []).map((rule) => {
        const normalized = deepClone(rule || {});
        return normalized;
    });
}

function hasPresetContentChanges(currentRules, savedPresetEntry, currentAiRewrite) {
    const rulesChanged = JSON.stringify(normalizeRulesForPresetComparison(currentRules))
        !== JSON.stringify(normalizeRulesForPresetComparison(getPresetRules(savedPresetEntry)));
    if (rulesChanged) return true;

    const savedAiRewrite = getPresetAiRewriteSettings(savedPresetEntry);
    if (!savedAiRewrite) return false;
    return JSON.stringify(getCurrentPresetAiRewriteSettings(currentAiRewrite)) !== JSON.stringify(savedAiRewrite);
}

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
    settings.aiRewrite = {
        ...defaultAiRewriteSettings,
        ...(settings.aiRewrite && typeof settings.aiRewrite === 'object' ? settings.aiRewrite : {}),
        ...presetAiRewrite,
    };
    // A preset with AI settings owns the prompt from this point on; do not ask
    // again whether to replace the previous global prompt with the built-in one.
    settings.aiRewrite.globalPromptMigrationDecisionMade = true;
    syncPresetAiRewriteGenerationSettingsUI(settings);
}

export function applyPresetByName(name, options = {}) {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const presetName = String(name || '');
    ensureBuiltinPreset(settings);
    const presetExists = !!(presetName && settings.presets?.[presetName]);
    const presetEntry = presetExists ? settings.presets[presetName] : null;
    settings.activePreset = presetExists ? presetName : '';
    settings.rules = presetExists ? deepClone(getPresetRules(presetEntry)) : [];
    if (presetExists) applyPresetAiRewriteSettings(settings, presetEntry);
    markRulesDataDirty();
    saveSettingsDebounced();
    logger.info(`切换预设: ${presetName || '(临时规则)'}, 存在=${presetExists}`);
    if (!options.skipRender) {
        updateToolbarUI();
        renderTags();
    }
}

function saveActivePresetSnapshot(settings) {
    const active = String(settings.activePreset || '');
    if (!active) return;
    settings.presets[active] = buildPresetEntry(
        settings.rules || [],
        getCurrentPresetAiRewriteSettings(settings.aiRewrite)
    );
    markPresetsUiDirty(true);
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

    const presetName = getPresetForCharacter(context.key, { chatCompletionPresetName });
    const activePreset = String(settings.activePreset || '');
    if (presetName && presetName !== activePreset) {
        if (hasActivePresetUnsavedChanges()) {
            const confirmUnsaved = typeof options?.confirmUnsaved === 'function'
                ? options.confirmUnsaved
                : showRiskConfirmModal;
            let shouldSave = false;
            try {
                shouldSave = await confirmUnsaved(
                    `当前预设 "${activePreset}" 有未保存的规则或 AI 生成限制改动。\n\n`
                    + `是否先保存当前预设，再自动切换到绑定预设 "${presetName}"？\n`
                    + '点击“确定”保存并切换；点击“取消”保留当前规则并跳过这次自动切换。'
                );
            } catch (error) {
                logger.warn('自动预设绑定确认失败，已保留当前规则', error);
            }
            if (!shouldSave) {
                logger.info(`自动绑定跳过：当前预设 ${activePreset} 有未保存改动，目标=${presetName}`);
                refreshCharacterBindingUI();
                return;
            }
            const currentContext = getCurrentCharacterContext();
            const currentChatCompletionPresetName = getCurrentChatCompletionPresetName();
            const currentTargetPreset = getPresetForCharacter(currentContext.key, {
                chatCompletionPresetName: currentChatCompletionPresetName,
            });
            if (String(settings.activePreset || '') !== activePreset || currentTargetPreset !== presetName) {
                logger.info('自动绑定跳过：确认期间当前预设或绑定目标已变化');
                refreshCharacterBindingUI();
                return;
            }
            saveActivePresetSnapshot(settings);
            saveSettingsDebounced();
        }
        applyPresetByName(presetName, { skipRender: true });
    }
    refreshCharacterBindingUI();
}

let pendingCharacterPresetBinding = Promise.resolve();

export function applyCharacterPresetBinding(force = false, options = {}) {
    const run = () => applyCharacterPresetBindingNow(force, options);
    const next = pendingCharacterPresetBinding.then(run, run);
    pendingCharacterPresetBinding = next.catch(() => {});
    return next;
}
