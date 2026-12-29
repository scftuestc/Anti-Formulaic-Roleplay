// Owns ruleset changes, bindings and save actions.
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { markRulesDataDirty } from '../rules/state.js';
import { presetsRuntimeState, markPresetsUiDirty } from './state.js';
import { getCurrentChatCompletionPresetName, getCurrentCharacterContext } from '../host/context.js';
import { buildPresetEntry } from './model.js';
import { builtinPresetName, builtinRulesVersion, getPresetMutationBlockReason, installBuiltinPreset } from './builtin.js';
import { getPresetBindingUsage } from './bindings.js';
import {
    applyCharacterPresetBinding,
    applyPresetByName,
    hasActivePresetUnsavedChanges,
    hasTemporaryDraft,
    refreshPresetUi,
} from './application.js';
import { refreshCharacterBindingUi, syncPresetSaveStateUi, updateToolbarUi } from './view.js';
import { confirmAction, showRiskConfirmModal, showToast } from '../ui/notifications.js';
import { bindInlineHelpSlots } from '../ui/inlineHelp.js';
import { logger } from '../log.js';
import { bindPresetFileEvents } from './importExport.js';
import { buildCurrentPresetEntry, makeUniquePresetName, guardDraft, needsProtection, protectDraft } from './draft.js';

function removeBindingEntriesForPreset(bindingMap, presetName) {
    if (!bindingMap || typeof bindingMap !== 'object' || !presetName) return 0;
    let count = 0;
    Object.keys(bindingMap).forEach((key) => {
        if (bindingMap[key] === presetName) {
            delete bindingMap[key];
            count += 1;
        }
    });
    return count;
}

export function saveCurrentPreset() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    if (!settings.activePreset) return;
    settings.presets[settings.activePreset] = buildCurrentPresetEntry(settings.rules);
    saveSettingsDebounced();
    syncPresetSaveStateUi();
    showToast('规则集已更新');
}

export async function confirmPresetClose() {
    const settings = getAppContext().extension_settings[extensionName];
    const active = settings.activePreset;
    const valid = guardDraft(settings);
    const choice = await showRiskConfirmModal(`「${active}」有未保存的规则或提示词修改，关闭前如何处理？`, {
        cancelLabel: '继续编辑', discardLabel: '放弃并关闭', confirmLabel: '保存并关闭',
    });
    if (!choice) return false;
    if (!valid()) {
        showToast('规则集或草稿已变化，已取消关闭');
        return false;
    }
    if (choice === true) saveCurrentPreset();
    else if (choice === 'discard') applyPresetByName(active, { skipRender: true });
    return true;
}

async function restoreBuiltinPreset(backup) {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const saved = settings.presets?.[builtinPresetName];
    if (settings.activePreset !== builtinPresetName || !saved) return;
    const snapshot = () => JSON.stringify([settings.builtinRulesVersion, saved, settings.rules, settings.aiRewrite?.promptTemplate]);
    const before = snapshot();
    const dirty = hasActivePresetUnsavedChanges();
    const action = backup
        ? '将已保存的配置另存为备份' + (dirty ? '，另存未保存的草稿' : '')
        : '将覆盖已保存的规则和提示词' + (dirty ? '，并放弃未保存的改动' : '') + '，无法撤销';
    if (!await confirmAction(`${action}。确定应用默认规则 v${builtinRulesVersion}？原有绑定和 API 设置保持不变。`)) return;
    if (getAppContext().extension_settings[extensionName] !== settings || settings.activePreset !== builtinPresetName
        || settings.presets?.[builtinPresetName] !== saved || before !== snapshot()) {
        showToast('规则集或草稿已变化，未应用推荐配置。');
        return;
    }
    if (backup) {
        settings.presets[makeUniquePresetName('默认规则集（备份）')] = buildPresetEntry(saved.rules, saved.aiRewrite);
        if (dirty) settings.presets[makeUniquePresetName('默认规则集（草稿）')] = buildCurrentPresetEntry(settings.rules);
    }
    installBuiltinPreset(settings);
    markPresetsUiDirty(true);
    applyPresetByName(builtinPresetName);
    showToast(backup ? '原配置已另存，已应用推荐配置。' : '已恢复推荐配置。');
}

export function bindPresetEvents() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();

    $(document).off('click', '#blai-builtin-restore').on('click', '#blai-builtin-restore', () => restoreBuiltinPreset(false));
    $(document).off('click', '#blai-builtin-backup-update').on('click', '#blai-builtin-backup-update', () => restoreBuiltinPreset(true));

    bindInlineHelpSlots('blai-home-', [['preset', '规则集保存与绑定']]);
    $(document).off('change', '#blai-preset-select').on('change', '#blai-preset-select', async function() {
        const settings = extension_settings[extensionName];
        const name = $(this).val();
        if (name === settings.activePreset) return;
        $(this).val(settings.activePreset || '');
        if (name && !Object.hasOwn(settings.presets, name)) return;
        if (needsProtection(settings) && !await protectDraft(settings, name || '空白临时规则', name)) return;
        applyPresetByName(name);
    });

    $(document).off('click', '#blai-preset-revert').on('click', '#blai-preset-revert', async () => {
        const settings = extension_settings[extensionName];
        if (!settings.activePreset || !hasActivePresetUnsavedChanges()) return;
        const valid = guardDraft(settings);
        if (await showRiskConfirmModal('放弃当前规则和提示词修改，恢复「' + settings.activePreset + '」上次保存的版本？',
            { confirmLabel: '放弃修改' }) && valid()) applyPresetByName(settings.activePreset);
    });

    $(document).off('click', '#blai-default-toggle').on('click', '#blai-default-toggle', async function() {
        const settings = extension_settings[extensionName];
        const activePreset = String(settings.activePreset || '');
        if (!activePreset) return refreshCharacterBindingUi();
        const previous = settings.defaultPreset;
        if (previous && previous !== activePreset) {
            const confirmed = await showRiskConfirmModal(
                `将全局默认从「${previous}」更换为「${activePreset}」？\n仅在角色和预设都没有绑定时使用。`,
                { confirmLabel: '更换默认' });
            if (!confirmed || getAppContext().extension_settings[extensionName] !== settings
                || settings.activePreset !== activePreset || settings.defaultPreset !== previous) {
                return refreshCharacterBindingUi();
            }
        }
        settings.defaultPreset = previous === activePreset ? '' : activePreset;
        presetsRuntimeState.skippedBinding = null;
        saveSettingsDebounced();
        refreshCharacterBindingUi();
    });

    async function toggleBinding(isCharacter) {
        const settings = extension_settings[extensionName];
        const bindingField = isCharacter ? 'characterBindings' : 'chatCompletionPresetBindings';
        const oppositeField = isCharacter ? 'chatCompletionPresetBindings' : 'characterBindings';
        const getTarget = () => {
            if (isCharacter) return getCurrentCharacterContext();
            const name = getCurrentChatCompletionPresetName();
            return { key: name, name };
        };
        const { key, name } = getTarget();
        const activePreset = settings.activePreset;
        if (!activePreset || !key) return refreshCharacterBindingUi();
        const previous = settings[bindingField]?.[key];
        if (previous === activePreset) {
            delete settings[bindingField][key];
            try {
                await applyCharacterPresetBinding(true);
            } catch (error) {
                logger.warn('取消绑定后应用规则集失败', error);
                refreshCharacterBindingUi();
            }
        } else {
            const oppositeKeys = () => {
                const usage = getPresetBindingUsage(activePreset);
                return isCharacter ? usage.chatCompletionPresetNames : usage.characterKeys;
            };
            const removed = oppositeKeys();
            if (previous || removed.length) {
                const target = (isCharacter ? '角色' : '对话补全预设') + `「${name}」`;
                const action = previous ? `将${target}从「${previous}」改绑到「${activePreset}」`
                    : `将${target}绑定到「${activePreset}」`;
                const warning = removed.length ? `\n将同时解除「${activePreset}」与 ${removed.length} 个${isCharacter ? '对话补全预设' : '角色'}的绑定。` : '';
                const confirmed = await showRiskConfirmModal(`${action}？${warning}\n规则集内容和 API 配置会保留。`,
                    { confirmLabel: removed.length ? '解除并重新绑定' : '更换绑定' });
                const current = getTarget();
                // Confirming a count does not authorize removal of a different set of bindings.
                if (!confirmed || getAppContext().extension_settings[extensionName] !== settings
                    || settings.activePreset !== activePreset || current.key !== key || current.name !== name
                    || settings[bindingField]?.[key] !== previous || JSON.stringify(oppositeKeys()) !== JSON.stringify(removed)) {
                    return refreshCharacterBindingUi();
                }
                if (removed.length) removeBindingEntriesForPreset(settings[oppositeField], activePreset);
            }
            if (!settings[bindingField] || typeof settings[bindingField] !== 'object') settings[bindingField] = {};
            settings[bindingField][key] = activePreset;
            presetsRuntimeState.lastPresetBindingSignature = '';
            presetsRuntimeState.skippedBinding = null;
            refreshCharacterBindingUi();
        }
        saveSettingsDebounced();
    }

    $(document).off('click', '#blai-bind-current-character').on('click', '#blai-bind-current-character', () => toggleBinding(true));
    $(document).off('click', '#blai-bind-current-chat-preset').on('click', '#blai-bind-current-chat-preset', () => toggleBinding(false));

    $(document).off('click', '#blai-preset-rename').on('click', '#blai-preset-rename', function() {
        const settings = extension_settings[extensionName];
        const oldName = settings.activePreset;
        if (!oldName) { showToast('当前为临时规则，请先新建规则集。'); return; }
        const mutationBlocked = getPresetMutationBlockReason(oldName);
        if (mutationBlocked) { showToast(mutationBlocked); return; }
        const newName = prompt('输入新规则集名称：', oldName);
        if (!newName || newName === oldName) return;
        if (settings.presets[newName]) { showToast('规则集名称已存在。'); return; }
        settings.presets[newName] = settings.presets[oldName];
        delete settings.presets[oldName];
        if (settings.defaultPreset === oldName) settings.defaultPreset = newName;
        Object.keys(settings.characterBindings || {}).forEach((key) => {
            if (settings.characterBindings[key] === oldName) settings.characterBindings[key] = newName;
        });
        Object.keys(settings.chatCompletionPresetBindings || {}).forEach((name) => {
            if (settings.chatCompletionPresetBindings[name] === oldName) settings.chatCompletionPresetBindings[name] = newName;
        });
        settings.activePreset = newName;
        markPresetsUiDirty(true);
        saveSettingsDebounced();
        updateToolbarUi();
        showToast(`已重命名为：${newName}`);
    });

    $(document).off('click', '#blai-preset-delete').on('click', '#blai-preset-delete', async function() {
        const settings = extension_settings[extensionName];
        const name = settings.activePreset;
        if (!name) { showToast('当前为临时规则，没有可删除的规则集'); return; }
        const mutationBlocked = getPresetMutationBlockReason(name);
        if (mutationBlocked) { showToast(mutationBlocked); return; }
        const usage = () => JSON.stringify([settings.defaultPreset, settings.characterBindings, settings.chatCompletionPresetBindings]);
        const bindings = usage();
        const valid = guardDraft(settings);
        const { characterKeys, chatCompletionPresetNames } = getPresetBindingUsage(name);
        const count = settings.rules.reduce((sum, group) => sum + (group.subRules?.length || 0), 0);
        const impact = [settings.defaultPreset === name && '全局默认', characterKeys.length && characterKeys.length + ' 个角色绑定',
            chatCompletionPresetNames.length && chatCompletionPresetNames.length + ' 个对话补全预设绑定'].filter(Boolean);
        const message = [`删除规则集「${name}」？当前共 ${settings.rules.length} 组、${count} 条规则`,
            impact.length && '同时解除' + impact.join('、'), '将清空当前规则，未保存的修改也将丢失，无法撤销'].filter(Boolean).join('\n');
        if (await showRiskConfirmModal(message, { confirmLabel: '删除规则集' }) && valid() && bindings === usage()) {
            delete settings.presets[name];
            if (settings.defaultPreset === name) settings.defaultPreset = '';
            Object.keys(settings.characterBindings || {}).forEach((key) => {
                if (settings.characterBindings[key] === name) delete settings.characterBindings[key];
            });
            Object.keys(settings.chatCompletionPresetBindings || {}).forEach((presetName) => {
                if (settings.chatCompletionPresetBindings[presetName] === name) delete settings.chatCompletionPresetBindings[presetName];
            });
            settings.activePreset = '';
            settings.rules = [];
            markRulesDataDirty({ presetsUi: true });
            saveSettingsDebounced();
            refreshPresetUi();
            showToast('删除成功');
        }
    });

    async function createPreset(copy = false) {
        const settings = extension_settings[extensionName];
        const active = settings.activePreset;
        const saveTemporary = copy || (!active && hasTemporaryDraft(settings));
        const name = prompt(saveTemporary ? '将当前规则和提示词另存为新规则集，请输入名称：' : '输入新规则集名称：')?.trim();
        if (!name) return;
        if (settings.presets[name]) { showToast('规则集名称已存在。'); return; }
        if (!copy && active && hasActivePresetUnsavedChanges()) {
            const valid = guardDraft(settings, name);
            const shouldSave = await showRiskConfirmModal(
                `规则集「${active}」有未保存的规则或提示词改动。是否先保存，再新建空规则集「${name}」？`
            );
            if (!shouldSave || !valid() || settings.presets[name]) return;
            settings.presets[active] = buildCurrentPresetEntry(settings.rules);
        }
        settings.presets[name] = buildCurrentPresetEntry(saveTemporary ? settings.rules : []);
        settings.activePreset = name;
        if (saveTemporary) {
            markPresetsUiDirty(true);
        } else {
            settings.rules = [];
            markRulesDataDirty({ presetsUi: true });
        }
        saveSettingsDebounced();
        refreshPresetUi();
        showToast(saveTemporary ? `已另存为规则集：${name}` : `已新建规则集：${name}`);
    }

    $(document).off('click', '#blai-preset-new').on('click', '#blai-preset-new', () => createPreset());
    $(document).off('click', '#blai-preset-copy').on('click', '#blai-preset-copy', () => createPreset(true));

    $(document).off('click', '#blai-preset-save').on('click', '#blai-preset-save', function() {
        const settings = extension_settings[extensionName];
        return settings.activePreset ? saveCurrentPreset() : createPreset();
    });

    bindPresetFileEvents();
}
