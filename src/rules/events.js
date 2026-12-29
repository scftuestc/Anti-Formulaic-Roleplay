/** Owns rule editor actions and saving draft groups and mappings. */
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { inspectLatestAiRuleHits } from '../aiRewrite/targets.js';
import { markRulesDataDirty, rulesUiState } from './state.js';
import { getRuleActivationWarning, isRuleActivationWarningEnabled, normalizeRuleActivationSafety } from './model.js';
import { confirmAction, showRiskInfoModal, showToast } from '../ui/notifications.js';
import { closeModal } from '../ui/modal.js';
import { bindRuleBatchEvents } from './batch.js';
import { bindRuleSearchEvents, clearRuleSearchEditFlow, openRuleSearchModal, renderRuleSearchModal } from './search.js';
import { focusLatestRuleCard, showRuleReport, applyRuleDisplaySort, renderRuleGrid, toggleRulePreview } from './view.js';
import {
    applySubRuleEnabledStateToDom,
    closeEditModal,
    groupSnapshot,
    openEditModal,
    openRuleEditTarget,
    openSingleRuleModal,
    renderSubRulesToModal,
} from './editorView.js';
import { bindSubRuleEvents } from './subruleEvents.js';

function saveCurrentEditingRule(options = {}) {
    const {
        toastMessage = '修改已生效，记得更新或另存规则集',
        focusLatest = true,
    } = options;
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const rules = settings.rules || [];
    const source = rulesUiState.editingSource;
    if (source?.rules !== rules || source.preset !== settings.activePreset
        || source.original !== JSON.stringify(rules[rulesUiState.currentEditingIndex])) {
        showToast('当前规则集或规则组已变化，请复制需要保留的内容后重新打开编辑');
        return { ok: false };
    }
    const isCreatingNewRule = rulesUiState.currentEditingIndex === -1;
    const nameVal = String($('#blai-edit-name').val() || '').trim();
    const validSubRules = rulesUiState.currentEditingSubRules.filter(sub => sub.targets && sub.targets.length > 0);

    if (validSubRules.length === 0) {
        showToast('请至少添加一条含查找内容的规则');
        return { ok: false };
    }
    if (!isCreatingNewRule && groupSnapshot() === rulesUiState.initialGroup) return { ok: true };

    const previousRule = rulesUiState.currentEditingIndex !== -1 ? rules[rulesUiState.currentEditingIndex] : null;
    const isEnabled = previousRule?.enabled !== false;
    const activationWarning = getRuleActivationWarning(previousRule);
    const activationWarningEnabled = isRuleActivationWarningEnabled(previousRule);

    const fallbackName = rulesUiState.currentEditingIndex !== -1
        ? (rules[rulesUiState.currentEditingIndex]?.name || `规则组 ${rulesUiState.currentEditingIndex + 1}`)
        : `规则组 ${rules.length + 1}`;
    const newRule = normalizeRuleActivationSafety({
        name: nameVal || fallbackName,
        subRules: validSubRules,
        activationWarning,
        activationWarningEnabled,
        enabled: activationWarningEnabled ? false : isEnabled,
    });

    if (rulesUiState.currentEditingIndex === -1) rules.push(newRule);
    else rules[rulesUiState.currentEditingIndex] = newRule;

    markRulesDataDirty();
    saveSettingsDebounced();
    renderRuleGrid();
    if (isCreatingNewRule && focusLatest) {
        window.setTimeout(() => {
            focusLatestRuleCard();
        }, 50);
    }
    renderRuleSearchModal();
    if (activationWarningEnabled) showToast('已应用修改，高风险组已停用。请确认风险后重新启用并保存规则集');
    else if (toastMessage) showToast(toastMessage);
    return { ok: true, isCreatingNewRule, rule: newRule };
}

export function bindRuleEvents() {
    const { extension_settings } = getAppContext();
    bindRuleBatchEvents();
    bindRuleSearchEvents(openRuleEditTarget);
    bindSubRuleEvents(saveCurrentEditingRule);

    $(document).off('change', '#blai-rule-display-sort').on('change', '#blai-rule-display-sort', applyRuleDisplaySort);
    $(document).off('click', '#blai-rule-report-close').on('click', '#blai-rule-report-close', () => {
        $('#blai-rule-report').prop('hidden', true);
    });
    $(document).off('click', '.blai-report-locate').on('click', '.blai-report-locate', function() {
        const index = Number($(this).data('index'));
        const sub = Number($(this).data('sub-index'));
        if (!extension_settings[extensionName].rules[index]?.subRules?.[sub]) return;
        openEditModal(index);
        openSingleRuleModal(sub);
    });
    $(document).off('click', '#blai-check-ai-rules').on('click', '#blai-check-ai-rules', () => {
        showRuleReport(inspectLatestAiRuleHits(), extension_settings[extensionName]);
    });
    $(document).off('click', '#blai-open-new-rule-btn').on('click', '#blai-open-new-rule-btn', () => openEditModal(-1));
    $(document).off('click keydown', '.blai-rule-risk-indicator').on('click keydown', '.blai-rule-risk-indicator', function(event) {
        if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();

        const rules = extension_settings[extensionName].rules || [];
        const index = Number($(this).data('index'));
        if (!Number.isInteger(index) || index < 0 || index >= rules.length) return;
        const rule = rules[index];
        const warning = getRuleActivationWarning(rule);
        if (!isRuleActivationWarningEnabled(rule) || !warning) return;
        showRiskInfoModal(warning);
    });
    $(document).off('click', 'button.blai-home-card-count').on('click', 'button.blai-home-card-count', function() {
        toggleRulePreview(this);
    });
    $(document).off('click', '.blai-home-rule-item').on('click', '.blai-home-rule-item', function() {
        if ($('#blai-purifier-popup').hasClass('blai-is-batch-mode')) {
            this.closest('.blai-home-card').querySelector('.batch-item-checkbox').click();
            return;
        }
        openEditModal($(this).data('index'));
        openSingleRuleModal($(this).data('sub-index'));
    });
    $(document).off('click', '.blai-rule-edit').on('click', '.blai-rule-edit', function() { openEditModal($(this).data('index')); });

    $(document).off('click', '#blai-add-subrule-btn').on('click', '#blai-add-subrule-btn', () => openSingleRuleModal(-1));

    $(document).off('change', '.blai-subrule-toggle').on('change', '.blai-subrule-toggle', function() {
        const index = Number($(this).data('index'));
        if (!Number.isInteger(index) || index < 0 || index >= rulesUiState.currentEditingSubRules.length) return;
        rulesUiState.currentEditingSubRules[index].enabled = this.checked;
        applySubRuleEnabledStateToDom(this);
    });

    $(document).off('click', '.blai-move-subrule-up-btn').on('click', '.blai-move-subrule-up-btn', function() {
        const index = Number($(this).data('index'));
        if (index <= 0 || index >= rulesUiState.currentEditingSubRules.length) return;
        [rulesUiState.currentEditingSubRules[index - 1], rulesUiState.currentEditingSubRules[index]] = [rulesUiState.currentEditingSubRules[index], rulesUiState.currentEditingSubRules[index - 1]];
        renderSubRulesToModal();
    });

    $(document).off('click', '.blai-move-subrule-down-btn').on('click', '.blai-move-subrule-down-btn', function() {
        const index = Number($(this).data('index'));
        if (index < 0 || index >= rulesUiState.currentEditingSubRules.length - 1) return;
        [rulesUiState.currentEditingSubRules[index], rulesUiState.currentEditingSubRules[index + 1]] = [rulesUiState.currentEditingSubRules[index + 1], rulesUiState.currentEditingSubRules[index]];
        renderSubRulesToModal();
    });

    $(document).off('click', '.blai-del-subrule-btn').on('click', '.blai-del-subrule-btn', async function() {
        const index = Number($(this).data('index'));
        if (!Number.isInteger(index) || index < 0 || index >= rulesUiState.currentEditingSubRules.length) return;
        if (!await confirmAction('确定要从本组删除这条规则吗？')) return;
        rulesUiState.currentEditingSubRules.splice(index, 1);
        renderSubRulesToModal();
        showToast('词条删除成功');
    });

    $(document).off('click', '.blai-edit-subrule-btn').on('click', '.blai-edit-subrule-btn', function() {
        openSingleRuleModal($(this).data('index'));
    });

    $(document).off('click', '.blai-remark-subrule-btn').on('click', '.blai-remark-subrule-btn', function(e) {
        e.preventDefault();
        const index = $(this).data('index');
        const sub = rulesUiState.currentEditingSubRules[index];
        const newRemark = prompt("📝 快捷修改规则备注：\n(若不需要备注，请直接清空并点击确定)", sub.remark || '');

        if (newRemark !== null) {
            sub.remark = newRemark.trim();
            renderSubRulesToModal();
        }
    });

    $(document).off('click', '#blai-edit-cancel-x').on('click', '#blai-edit-cancel-x', () => {
        closeEditModal();
    });

    $(document).off('click', '#blai-edit-save').on('click', '#blai-edit-save', () => {
        const saveResult = saveCurrentEditingRule({ toastMessage: '修改已生效，记得更新或另存规则集', focusLatest: true });
        if (!saveResult.ok) return;
        closeModal('#blai-rule-edit-modal');
        if (rulesUiState.editorReturnMode === 'group') {
            clearRuleSearchEditFlow();
            openRuleSearchModal();
        }
    });
}
