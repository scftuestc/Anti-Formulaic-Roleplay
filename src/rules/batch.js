/** Owns group selection, ordering, activation and transfer between rulesets. */
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { markRulesDataDirty, rulesUiState } from './state.js';
import { buildRuleActivationConfirmMessage, isRuleActivationWarningEnabled } from './model.js';
import { buildPresetEntry, getCurrentPresetAiRewriteSettings, getPresetAiRewriteSettings, getPresetRules } from '../presets/model.js';
import { confirmAction, showRiskConfirmModal, showToast } from '../ui/notifications.js';
import { safeHtml } from '../ui/html.js';
import { closeModal, openModal } from '../ui/modal.js';
import { applyRuleEnabledStateToDom, renderTags, syncBatchSelectionUI } from './view.js';

function batchCheckboxes() {
    return document.querySelectorAll('#blai-home-rule-grid .batch-item-checkbox');
}

function selectedRuleIndexes(rules) {
    return [...batchCheckboxes()]
        .filter(box => box.checked)
        .map(box => Number(box.dataset.index))
        .filter(index => Number.isInteger(index) && index >= 0 && index < rules.length);
}

function renderGroupChanges() {
    const panel = document.querySelector('#blai-purifier-popup .page-panel.active');
    const previousScrollTop = panel?.scrollTop;
    renderTags();
    if (panel?.isConnected) panel.scrollTop = previousScrollTop;
}

function removeGroups(rules, indexes) {
    const selected = new Set(indexes);
    const remaining = rules.filter((_, index) => !selected.has(index));
    rules.splice(0, rules.length, ...remaining);
}

function openTransferModal(indexes) {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const presets = settings?.presets || {};
    const currentPreset = settings?.activePreset || "";
    const targetNames = Object.keys(presets).filter(name => name !== currentPreset);
    if (targetNames.length === 0) {
        showToast('没有可用的目标规则集。请先创建至少一个其他规则集。');
        return;
    }

    rulesUiState.currentTransferRuleIndexes = indexes;
    const $select = $('#blai-transfer-target');
    $select.html(targetNames.map((name) => `<option value="${safeHtml(name)}">${safeHtml(name)}</option>`).join(''));
    openModal('#blai-rule-transfer-modal', {
        focusSelector: '#blai-transfer-target',
        onClose: () => closeTransferModal(),
    });
}

function closeTransferModal() {
    rulesUiState.currentTransferRuleIndexes = [];
    closeModal('#blai-rule-transfer-modal');
}

function runRuleTransfer(isMove) {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const targetPreset = String($('#blai-transfer-target').val() || '');
    const sourcePreset = String(settings.activePreset || '');
    const transferIndexes = rulesUiState.currentTransferRuleIndexes;
    if (!transferIndexes.length) return;
    if (!targetPreset) {
        showToast('请选择目标规则集。');
        return;
    }
    if (targetPreset === sourcePreset) {
        closeTransferModal();
        return;
    }

    const sourceRules = settings.rules || [];
    const movingRules = transferIndexes.map(index => sourceRules[index]).filter(Boolean);
    if (!movingRules.length) {
        closeTransferModal();
        return;
    }

    const targetEntry = settings.presets[targetPreset];
    settings.presets[targetPreset] = buildPresetEntry(
        [...getPresetRules(targetEntry), ...movingRules],
        getPresetAiRewriteSettings(targetEntry) || getCurrentPresetAiRewriteSettings(settings.aiRewrite)
    );
    if (isMove) {
        removeGroups(sourceRules, transferIndexes);
        markRulesDataDirty();
    }

    closeTransferModal();
    saveSettingsDebounced();
    if (isMove) renderTags();
}

export function bindRuleBatchEvents() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();

    const syncSelection = () => syncBatchSelectionUI(selectedRuleIndexes(extension_settings[extensionName].rules || []).length);
    $(document).off('change', '.batch-item-checkbox').on('change', '.batch-item-checkbox', syncSelection);

    $(document).off('click', '#blai-rule-sort-toggle').on('click', '#blai-rule-sort-toggle', function(e) {
        e.preventDefault();
        const rules = extension_settings[extensionName].rules || [];
        const checked = new Set(selectedRuleIndexes(rules).map(index => rules[index]));
        rules.reverse();
        markRulesDataDirty();
        saveSettingsDebounced();
        renderGroupChanges();
        for (const box of batchCheckboxes()) box.checked = checked.has(rules[box.dataset.index]);
        syncSelection();
    });

    $(document).off('click', '#blai-batch-toggle').on('click', '#blai-batch-toggle', function() {
        const $popup = $('#blai-purifier-popup');
        const isBatchMode = !$popup.hasClass('blai-is-batch-mode');
        $popup.toggleClass('blai-is-batch-mode', isBatchMode);
        $(this)
            .toggleClass('blai-active', isBatchMode)
            .attr('aria-expanded', String(isBatchMode));
        $('#blai-batch-toggle span').text(isBatchMode ? '完成编辑' : '编辑分组');
        if (!isBatchMode) {
            for (const box of batchCheckboxes()) box.checked = false;
            syncBatchSelectionUI(0);
        }
    });

    $(document).off('click', '#blai-btn-select-all').on('click', '#blai-btn-select-all', () => {
        const boxes = batchCheckboxes();
        for (const box of boxes) box.checked = true;
        syncBatchSelectionUI(boxes.length);
    });

    $(document).off('click', '#blai-btn-select-invert').on('click', '#blai-btn-select-invert', () => {
        for (const box of batchCheckboxes()) box.checked = !box.checked;
        syncSelection();
    });

    $(document).off('click', '#blai-btn-batch-transfer').on('click', '#blai-btn-batch-transfer', () => {
        const selectedIndexes = selectedRuleIndexes(extension_settings[extensionName].rules || []);
        if (selectedIndexes.length > 0) openTransferModal(selectedIndexes);
    });

    $(document).off('click', '#blai-btn-batch-delete').on('click', '#blai-btn-batch-delete', async () => {
        const rules = extension_settings[extensionName].rules || [];
        const selectedIndexes = selectedRuleIndexes(rules);
        if (selectedIndexes.length <= 0 || !await confirmAction(`确定要删除选中的 ${selectedIndexes.length} 个规则分组吗？`)) return;
        removeGroups(rules, selectedIndexes);
        markRulesDataDirty();
        saveSettingsDebounced();
        renderGroupChanges();
    });

    $(document).off('change', '.blai-rule-toggle').on('change', '.blai-rule-toggle', async function() {
        const rules = extension_settings[extensionName].rules || [];
        const index = Number($(this).data('index'));
        if (!Number.isInteger(index) || index < 0 || index >= rules.length) return;
        const targetEnabled = $(this).prop('checked');
        const inBatch = $('#blai-purifier-popup').hasClass('blai-is-batch-mode');
        const selected = inBatch ? selectedRuleIndexes(rules) : [];
        const targetIndexes = selected.includes(index) ? selected : [index];
        if (targetEnabled) {
            const riskyRules = targetIndexes
                .map((ruleIndex) => rules[ruleIndex])
                .filter(isRuleActivationWarningEnabled);
            if (riskyRules.length > 0 && !await showRiskConfirmModal(buildRuleActivationConfirmMessage(riskyRules))) {
                $(this).prop('checked', false);
                return;
            }
        }
        targetIndexes.forEach((ruleIndex) => { rules[ruleIndex].enabled = targetEnabled; });
        markRulesDataDirty();
        saveSettingsDebounced();
        applyRuleEnabledStateToDom(targetIndexes, targetEnabled);
    });

    $(document).off('click', '#blai-transfer-cancel').on('click', '#blai-transfer-cancel', () => closeTransferModal());
    $(document).off('click', '#blai-transfer-copy').on('click', '#blai-transfer-copy', () => runRuleTransfer(false));
    $(document).off('click', '#blai-transfer-move').on('click', '#blai-transfer-move', () => runRuleTransfer(true));
}
