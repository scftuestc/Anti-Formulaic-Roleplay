/** Owns the rule group and mapping editors and their transient drafts. */
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { rulesUiState } from './state.js';
import { showRiskConfirmModal } from '../ui/notifications.js';
import { ruleRisk } from './model.js';
import { clearRuleSearchEditFlow, openRuleSearchModal } from './search.js';
import { getRewriteMode, getRulePreviewTagText, getRuleReplacementPreviewText, getRuleSourcePreviewText } from './view.js';
import { safeHtml } from '../ui/html.js';
import { closeModal, openModal } from '../ui/modal.js';
import { cloneJson } from '../util/primitives.js';
import { hasPendingRegexReplacementInput, setSingleRuleReplacementEditor, getSingleRuleReplacementValues } from './replacementEditor.js';

function subruleToggleTitle(enabled) {
    return enabled ? '停用此条规则' : '启用此条规则';
}

export function applySubruleEnabledStateToDom(toggle) {
    toggle.closest('.blai-subrule-card').classList.toggle('blai-is-disabled', !toggle.checked);
    toggle.closest('label').title = subruleToggleTitle(toggle.checked);
}

export function renderSubrulesToModal() {
    const container = $('#blai-edit-subrules-container');
    if (!container.length) return;
    if (rulesUiState.currentEditingSubrules.length === 0) {
        container.html('<div class="blai-subrule-empty">组内暂无规则，请点击下方“添加规则”</div>');
        return;
    }

    const html = rulesUiState.currentEditingSubrules.map((sub, i) => {
        const mode = sub.mode || 'text';
        const remark = String(sub.remark || '').trim();
        const subEnabled = sub.enabled !== false;
        const checkedAttr = subEnabled ? 'checked' : '';
        const moveUpDisabled = i === 0 ? 'disabled' : '';
        const moveDownDisabled = i === rulesUiState.currentEditingSubrules.length - 1 ? 'disabled' : '';

        const badgeText = getRulePreviewTagText(mode);
        const badgeHTML = `<span class="blai-mapping-badge blai-mode-${mode}">${badgeText}</span>`;

        const tPreview = getRuleSourcePreviewText(sub);
        const rPreview = getRuleReplacementPreviewText(sub);
        const rewriteBadge = getRewriteMode(sub) === 'ai'
            ? '<span class="blai-mapping-badge blai-mode-ai">AI 改写</span>'
            : '';

        let remarkHTML = '';
        if (remark) {
            remarkHTML = `
                <div class="blai-subrule-remark" style="margin-top: 8px; padding-top: 10px; border-top: 1px dotted color-mix(in srgb, var(--text-main) 35%, color-mix(in srgb, var(--bg-base) 12%, transparent)); font-size: calc(12px * var(--blai-ui-font-scale, 1)); color: var(--text-secondary); font-style: italic;">
                    <i class="fas fa-info-circle" style="margin-right: 4px;"></i>${safeHtml(remark)}
                </div>
            `;
        }

        return `
            <div class="blai-subrule-card ${subEnabled ? '' : 'blai-is-disabled'}">
                <div class="blai-subrule-header">
                    <div class="blai-subrule-badges">
                        <label class="blai-checkbox-label blai-subrule-enable-label" title="${subruleToggleTitle(subEnabled)}">
                            <input type="checkbox" class="blai-subrule-toggle" data-index="${i}" aria-label="启用第 ${i + 1} 条规则" ${checkedAttr}>
                            <span class="blai-custom-checkbox" aria-hidden="true"></span>
                        </label>
                        <span>第 ${i + 1} 条</span> ${badgeHTML}
                        ${rewriteBadge}
                    </div>
                    <div class="blai-subrule-btn-group">
                        <button class="blai-move-subrule-up-btn blai-icon-btn" data-index="${i}" title="上移" ${moveUpDisabled}><i class="fas fa-arrow-up"></i></button>
                        <button class="blai-move-subrule-down-btn blai-icon-btn" data-index="${i}" title="下移" ${moveDownDisabled}><i class="fas fa-arrow-down"></i></button>
                        <button class="blai-edit-subrule-btn blai-icon-btn" data-index="${i}" title="独立编辑"><i class="fas fa-pen"></i></button>
                        <button class="blai-del-subrule-btn blai-icon-btn blai-danger-btn" data-index="${i}" title="删除"><i class="fas fa-trash"></i></button>
                        <button class="blai-remark-subrule-btn blai-icon-btn" data-index="${i}" title="快捷修改备注"><i class="fas fa-comment-dots"></i></button>
                    </div>
                </div>
                <div class="blai-subrule-preview">
                    <span class="blai-subrule-preview-source">${tPreview}</span>
                    <i class="fas fa-arrow-right" style="color: var(--text-secondary); font-size: calc(12px * var(--blai-ui-font-scale, 1)); margin: 0 6px;"></i>
                    <span class="blai-subrule-preview-replacement">${rPreview}</span>
                </div>
                ${remarkHTML}
            </div>
        `;
    }).join('');

    container.html(html);
}

export function groupSnapshot() {
    return JSON.stringify([$('#blai-edit-name').val(), rulesUiState.currentEditingSubrules]);
}

export function ruleSnapshot() {
    const mode = $('#blai-modal-sub-mode').val();
    const values = ['rewrite-mode', 'target', 'remark', 'ai-prompt']
        .map(id => $('#blai-modal-sub-' + id).val());
    // Selecting a saved regex candidate alone does not change the draft.
    const draft = mode === 'regex' && !hasPendingRegexReplacementInput() ? '' : $('#blai-modal-sub-rep').val();
    return JSON.stringify([mode, ...values, draft, getSingleRuleReplacementValues(mode)]);
}

export function clearSample(reset = false) {
    if (reset) {
        $('#blai-match-sample').val('');
        $('#blai-rule-sample').prop('open', false);
    }
    $('#blai-match-highlight').html('');
    $('#blai-match-preview').text('');
    $('#blai-match-count').text('');
}

export function refreshReplacementRisk() {
    clearSample();
    const mode = $('#blai-modal-sub-mode').val();
    const rewriteMode = $('#blai-modal-sub-rewrite-mode').val();
    const replacements = getSingleRuleReplacementValues(mode);
    const risk = ruleRisk(null, { replacements, rewriteMode });
    const message = mode === 'regex' && hasPendingRegexReplacementInput()
        ? '有候选尚未识别或更新，请先处理输入框里的内容'
        : risk ? (rewriteMode === 'ai' ? '当前候选可能在程序回退时删除命中的文字' : '当前替换可能删除命中的文字')
            : replacements.length > 1 ? '已设置 ' + replacements.length + ' 项候选，每次随机选一项' : '';
    $('#blai-modal-sub-risk').text(message).prop('hidden', !message);
}

function discardDraft(item) {
    return showRiskConfirmModal('“' + item + '”有尚未应用的修改，确定放弃吗？',
        { cancelLabel: '继续编辑', confirmLabel: '放弃修改' });
}

export async function closeSingleRuleModal() {
    const before = ruleSnapshot();
    if (before !== rulesUiState.initialRule && (!await discardDraft('当前规则') || before !== ruleSnapshot())) return;
    const returnMode = rulesUiState.editorReturnMode;
    if (!returnMode) {
        closeModal('#blai-subrule-edit-modal');
        return;
    }
    closeModal('#blai-subrule-edit-modal', { restoreFocus: false });
    if (returnMode === 'subrule' || returnMode === 'related') {
        closeModal('#blai-rule-edit-modal', { restoreFocus: false });
        clearRuleSearchEditFlow();
        if (returnMode === 'subrule') openRuleSearchModal();
        else $('#blai-diff-modal-close').trigger('focus');
        return;
    }
    // A nested editor opened from a group search also returns to that group.
}

export function openSingleRuleModal(index, options = {}) {
    rulesUiState.currentSubruleEditIndex = index;
    let mode = 'simple';
    let tStr = '';
    let replacements = [];
    let remark = '';
    let rewriteMode = 'program';
    let aiPromptTemplate = '';

    if (index >= 0 && rulesUiState.currentEditingSubrules[index]) {
        const sub = rulesUiState.currentEditingSubrules[index];
        mode = sub.mode || 'simple';
        tStr = (sub.targets || []).join(mode === 'text' ? ', ' : '\n');
        replacements = Array.isArray(sub.replacements) ? sub.replacements : [];
        remark = sub.remark || '';
        rewriteMode = getRewriteMode(sub);
        aiPromptTemplate = String(sub.aiPromptTemplate || '');
    }

    $('#blai-modal-sub-mode').val(mode).data('current-mode', mode);
    $('#blai-modal-sub-rewrite-mode').val(rewriteMode);
    $('#blai-modal-sub-target').val(tStr);
    setSingleRuleReplacementEditor(mode, replacements);
    $('#blai-modal-sub-remark').val(remark);
    $('#blai-modal-sub-ai-prompt').val(aiPromptTemplate);

    $('#blai-modal-sub-mode').trigger('change');
    $('#blai-modal-sub-rewrite-mode').trigger('change');
    clearSample(true);
    refreshReplacementRisk();
    $('#blai-modal-sub-save').text(options.hideEditModal ? '应用到当前规则集' : '应用到规则组');
    rulesUiState.initialRule = ruleSnapshot();
    if (options.hideEditModal === true) closeModal('#blai-rule-edit-modal', { restoreFocus: false });
    openModal('#blai-subrule-edit-modal', {
        focusSelector: '#blai-modal-sub-target',
        guardClose: true,
        onRequestClose: closeSingleRuleModal,
        onDispose: () => {
            clearSample(true);
            rulesUiState.initialRule = '';
        },
    });
}

export async function closeEditModal() {
    const before = groupSnapshot();
    if (before !== rulesUiState.initialGroup && (!await discardDraft('当前规则组') || before !== groupSnapshot())) return;
    const shouldReturnToSearch = rulesUiState.editorReturnMode === 'group';
    closeModal('#blai-rule-edit-modal', { restoreFocus: !shouldReturnToSearch });
    if (shouldReturnToSearch) {
        clearRuleSearchEditFlow();
        openRuleSearchModal();
    }
}

export function openRuleEditTarget(ruleIndex, subRuleIndex, returnMode) {
    openEditModal(ruleIndex, returnMode);
    if (subRuleIndex >= 0 && returnMode !== 'group') {
        openSingleRuleModal(subRuleIndex, { hideEditModal: true });
    }
}

export function openEditModal(index = -1, returnMode = '') {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    rulesUiState.currentEditingIndex = index;
    rulesUiState.editingSource = {
        preset: settings.activePreset, rules: settings.rules, original: JSON.stringify(settings.rules[index]),
    };
    rulesUiState.editorReturnMode = returnMode;
    const modal = $('#blai-rule-edit-modal');

    if (index === -1) {
        $('#blai-edit-modal-title').html('<i class="fas fa-folder-plus"></i> 新建规则组');
        $('#blai-edit-name').val('');
        rulesUiState.currentEditingSubrules = [{ targets: [], replacements: [], mode: 'simple', enabled: true }];
    } else {
        const rule = settings.rules[index];
        $('#blai-edit-modal-title').html('<i class="fas fa-pen"></i> 编辑规则组');
        $('#blai-edit-name').val(rule.name || '');
        rulesUiState.currentEditingSubrules = cloneJson(rule.subRules || []);
        rulesUiState.currentEditingSubrules.forEach((sub) => {
            if (sub.enabled === undefined) sub.enabled = true;
            delete sub.isEditing;
        });
    }

    renderSubrulesToModal();
    rulesUiState.initialGroup = groupSnapshot();
    openModal(modal, { focusSelector: '#blai-edit-name', guardClose: true, onRequestClose: closeEditModal });
}
