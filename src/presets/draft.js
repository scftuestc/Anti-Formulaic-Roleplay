import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { buildPresetEntry, getCurrentPresetAiRewriteSettings } from './model.js';
import { hasActivePresetUnsavedChanges, hasTemporaryDraft } from './application.js';
import { syncPresetSaveStateUI } from './view.js';
import { showRiskConfirmModal, showToast } from '../ui/notifications.js';

export function buildCurrentPresetEntry(rules) {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    return buildPresetEntry(rules, getCurrentPresetAiRewriteSettings(settings.aiRewrite));
}

export function makeUniquePresetName(baseName) {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const base = String(baseName || '').trim() || '导入规则集';
    if (!settings.presets?.[base]) return base;
    let counter = 2;
    while (settings.presets?.[`${base} (${counter})`]) counter++;
    return `${base} (${counter})`;
}

// Recheck drafts, saved contents and the destination after any asynchronous prompt.
export function guardDraft(settings, target = '') {
    const snapshot = () => JSON.stringify([settings.activePreset, settings.rules, settings.aiRewrite?.promptTemplate,
        settings.presets[settings.activePreset], settings.presets[target]]);
    const before = snapshot();
    return () => getAppContext().extension_settings[extensionName] === settings && before === snapshot();
}

export function needsProtection(settings) {
    return settings.activePreset ? hasActivePresetUnsavedChanges() : hasTemporaryDraft(settings);
}

export async function protectDraft(settings, destination, target = '') {
    const active = settings.activePreset;
    const valid = guardDraft(settings, target);
    const choice = await showRiskConfirmModal(active
        ? `「${active}」有未保存的规则或提示词修改，切换到「${destination}」前如何处理？`
        : `切换到「${destination}」会放弃当前临时规则和提示词。如需保留，请取消后保存为规则集`,
    { cancelLabel: '取消切换', confirmLabel: active ? '保存并切换' : '放弃并切换', discardLabel: active ? '放弃并切换' : '' });
    if (!choice) return false;
    if (!valid()) {
        showToast('规则集或草稿已变化，已取消切换');
        return false;
    }
    if (active && choice === true) {
        settings.presets[active] = buildCurrentPresetEntry(settings.rules);
        getAppContext().saveSettingsDebounced();
        syncPresetSaveStateUI();
    }
    return true;
}
