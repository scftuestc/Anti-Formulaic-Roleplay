import { refreshDiffViewer } from '../diff/state.js';
import { rulesUiState } from './state.js';
import { parseInputToWords } from './model.js';
import { validateSimpleTargetInputs } from './engine.js';
import { validateRegexTargetInput } from './regex.js';
import { showToast } from '../ui/notifications.js';
import { closeModal } from '../ui/modal.js';
import { clearRuleSearchEditFlow, openRuleSearchModal } from './search.js';
import { safeHtml } from '../ui/html.js';
import { testRuleSample } from './inspection.js';
import { clearSample, refreshReplacementRisk, closeSingleRuleModal, renderSubRulesToModal, ruleSnapshot } from './editorView.js';
import {
    getSingleRuleReplacementValues,
    hasPendingRegexReplacementInput,
    recognizeRegexReplacementInput,
    removeRegexReplacementInput,
    setSingleRuleReplacementEditor,
    startEditingRegexReplacementInput,
} from './replacementEditor.js';

function formatRegexTargetError(error) {
    return `第 ${error.line} 行：${error.message}`;
}

function clearRegexTargetValidationState() {
    $('#blai-modal-sub-target').removeClass('blai-invalid').removeAttr('aria-invalid');
    $('#blai-modal-sub-target-error').removeClass('is-visible').text('');
}

function applyRegexTargetValidationError(error) {
    const message = formatRegexTargetError(error);
    $('#blai-modal-sub-target').addClass('blai-invalid').attr('aria-invalid', 'true');
    $('#blai-modal-sub-target-error').addClass('is-visible').text(message);
    return message;
}

const subruleModeUIMap = {
    simple: {
        hint: '适合批量覆盖相近表达，支持 {} 组合和 * 通配',
        targetPlaceholder: "简易语法 (每行一条)\n? 让前一个字符可选\n例如：{宛若,如同}{神明,恶魔}?",
        replacementPlaceholder: '替换项（每行一条）',
    },
    text: {
        hint: '按普通词组逐项替换，适合稳定短语，长词会优先处理',
        targetPlaceholder: "被替换词汇 (逗号/空格分隔)\n例如：嘴角勾起, 并不存在",
        replacementPlaceholder: '替换项（逗号、顿号或换行分隔，保留词内空格）',
    },
    regex: {
        hint: '适合复杂匹配，可在本地替换模板中引用捕获组',
        targetPlaceholder: "正则匹配规则 (每行一条)\n支持裸模式 foo|bar 或 /foo|bar/gmu",
        replacementPlaceholder: '替换模板（每行一条，可用 $1、\\n）\n点“按行识别”后加入下方替换项',
        regexEditPlaceholder: "正在编辑替换项；可用 $1、\\n\n点“更新替换项”保存修改",
    },
};

function validateRegexTargetField(options = {}) {
    const mode = String($('#blai-modal-sub-mode').val() || '');
    if (mode !== 'regex') {
        clearRegexTargetValidationState();
        return { ok: true, parsed: [] };
    }

    const result = validateRegexTargetInput($('#blai-modal-sub-target').val());
    if (result.ok) {
        clearRegexTargetValidationState();
        return result;
    }

    const uiMessage = applyRegexTargetValidationError(result.error);
    if (options.focus === true) $('#blai-modal-sub-target').trigger('focus');
    if (options.toast === true) showToast(`正则规则有误：${uiMessage}`);
    return { ...result, uiMessage };
}

function validateSimpleTargetField(options = {}) {
    const targets = parseInputToWords($('#blai-modal-sub-target').val(), 'simple', { isTarget: true });
    const result = validateSimpleTargetInputs(targets);
    if (result.ok) {
        clearRegexTargetValidationState();
        return result;
    }

    const uiMessage = applyRegexTargetValidationError(result.error);
    if (options.focus === true) $('#blai-modal-sub-target').trigger('focus');
    if (options.toast === true) showToast(`简易规则有误：${uiMessage}`);
    return { ...result, uiMessage };
}

function focusPendingRegexReplacement() {
    if (!hasPendingRegexReplacementInput()) return false;
    showToast('请先按行识别、更新替换项或清空输入框。');
    $('#blai-modal-sub-rep').trigger('focus');
    return true;
}

function applySubRuleModeUi(rawMode) {
    const mode = subruleModeUIMap[rawMode] ? rawMode : 'simple';
    const config = subruleModeUIMap[mode];
    const previousMode = String($('#blai-modal-sub-mode').data('current-mode') || '');
    if (previousMode && previousMode !== mode) {
        if (previousMode === 'regex' && focusPendingRegexReplacement()) {
            $('#blai-modal-sub-mode').val(previousMode);
            return;
        }
        const previousReplacements = getSingleRuleReplacementValues(previousMode);
        setSingleRuleReplacementEditor(mode, previousReplacements);
    }
    $('#blai-modal-sub-mode').data('current-mode', mode);
    $('#blai-modal-sub-target').attr('placeholder', config.targetPlaceholder);
    $('#blai-modal-sub-rep').attr('placeholder', config.replacementPlaceholder);
    if (mode === 'regex') {
        $('#blai-modal-sub-rep')
            .data('regex-default-placeholder', config.replacementPlaceholder)
            .data('regex-edit-placeholder', config.regexEditPlaceholder || config.replacementPlaceholder);
        const activeEditIndex = Number($('#blai-modal-sub-rep').data('regex-edit-index'));
        $('#blai-modal-sub-regex-recognize').text(activeEditIndex >= 0 ? '更新替换项' : '按行识别');
        $('#blai-modal-sub-rep').attr('placeholder', activeEditIndex >= 0
            ? (config.regexEditPlaceholder || config.replacementPlaceholder)
            : config.replacementPlaceholder);
    } else {
        $('#blai-modal-sub-rep')
            .removeData('regex-default-placeholder')
            .removeData('regex-edit-placeholder');
    }
    $('#blai-modal-sub-mode-hint').text(config.hint);
    validateRegexTargetField();
}

function applySubRuleRewriteModeUi() {
    const rewriteMode = $('#blai-modal-sub-rewrite-mode').val() === 'ai' ? 'ai' : 'program';
    const isAiMode = rewriteMode === 'ai';
    $('#blai-modal-sub-rep-label').text(isAiMode ? '本地替换候选' : '替换为');
    $('#blai-modal-sub-rep-hint').text(isAiMode
        ? '不会把候选列表发送给 AI。多项时本地随机选一项。留空时，流式预览和程序回退会删除命中的文字'
        : '有多项时，每次命中随机选一项。留空会删除命中的文字');
    $('#blai-modal-sub-rewrite-hint').text(isAiMode
        ? '命中片段、上下文和改写要求会发给选定的 AI 接口。流式预览只用于临时显示'
        : '在本地替换命中文字，不调用 AI');
    $('#blai-modal-sub-ai-prompt-field').prop('hidden', !isAiMode);
    $('#blai-modal-sub-ai-prompt').prop('disabled', !isAiMode);
    $('#blai-modal-sub-ai-prompt-hint').text('通用风格由规则集提示词控制。若同一目标命中的所有规则都留空，内置提示词会要求 AI 保留原文');
}

function previewSample() {
    const source = String($('#blai-match-sample').val() || '');
    const mode = $('#blai-modal-sub-mode').val();
    const targets = parseInputToWords($('#blai-modal-sub-target').val(), mode, { isTarget: true });
    const ai = $('#blai-modal-sub-rewrite-mode').val() === 'ai';
    const replacements = getSingleRuleReplacementValues(mode);
    const status = $('#blai-match-count');
    clearSample();
    if (!source || !targets.length) return status.text('请填写查找内容和测试文本');
    if (mode === 'regex' && hasPendingRegexReplacementInput()) return status.text('请先按行识别或更新替换项');
    if (mode === 'regex' && !validateRegexTargetField().ok || mode === 'simple' && !validateSimpleTargetField().ok) {
        return status.text('请先修正查找内容');
    }
    try {
        const { ranges, preview } = testRuleSample(source, { targets, mode, replacements });
        let cursor = 0;
        const html = ranges.map(({ start, end }) => {
            const item = safeHtml(source.slice(cursor, start)) + '<mark>' + safeHtml(source.slice(start, end)) + '</mark>';
            cursor = end;
            return item;
        }).join('');
        $('#blai-match-highlight').html(html + safeHtml(source.slice(cursor)));
        const action = ai ? '程序回退示例' : '程序替换示例';
        const hint = !replacements.length || !replacements[0] ? ' · 删除命中文字' : replacements.length > 1 ? ' · 示例使用第一项' : '';
        status.text(`命中 ${ranges.length} 次 · ${action}${hint}`);
        $('#blai-match-preview').text(preview || '（替换后为空）');
    } catch (error) {
        status.text(error.message);
    }
}

export function bindSubRuleEvents(saveCurrentEditingRule) {
    $(document).off('click', '#blai-test-rule').on('click', '#blai-test-rule', previewSample);
    $(document).off('input', '#blai-match-sample').on('input', '#blai-match-sample', () => clearSample());
    $(document).off('input', '#blai-modal-sub-rep').on('input', '#blai-modal-sub-rep', refreshReplacementRisk);
    $(document).off('change', '#blai-modal-sub-mode').on('change', '#blai-modal-sub-mode', function() {
        applySubRuleModeUi(String($(this).val() || 'simple'));
        refreshReplacementRisk();
    });

    $(document).off('change', '#blai-modal-sub-rewrite-mode').on('change', '#blai-modal-sub-rewrite-mode', function() {
        applySubRuleRewriteModeUi();
        refreshReplacementRisk();
    });

    $(document).off('input', '#blai-modal-sub-target').on('input', '#blai-modal-sub-target', () => {
        clearSample();
        if ($('#blai-modal-sub-mode').val() === 'regex') validateRegexTargetField();
    });

    $(document).off('click', '#blai-modal-sub-regex-recognize').on('click', '#blai-modal-sub-regex-recognize', () => {
        const result = recognizeRegexReplacementInput();
        refreshReplacementRisk();
        if (!result.ok) {
            $('#blai-modal-sub-rep').trigger('focus');
            return;
        }
    });

    $(document).off('click', '.blai-regex-replacement-chip-main').on('click', '.blai-regex-replacement-chip-main', function() {
        if (focusPendingRegexReplacement()) return;
        if (startEditingRegexReplacementInput($(this).attr('data-index'))) {
            $('#blai-modal-sub-rep').trigger('focus');
        }
    });

    $(document).off('click', '.blai-regex-replacement-chip-remove').on('click', '.blai-regex-replacement-chip-remove', function(e) {
        e.preventDefault();
        e.stopPropagation();
        removeRegexReplacementInput($(this).attr('data-index'));
        refreshReplacementRisk();
    });

    $(document).off('click', '#blai-modal-sub-save').on('click', '#blai-modal-sub-save', function() {
        const mode = String($('#blai-modal-sub-mode').val() || 'simple');
        const rewriteMode = $('#blai-modal-sub-rewrite-mode').val() === 'ai' ? 'ai' : 'program';
        const targetText = String($('#blai-modal-sub-target').val() || '');
        const remarkText = String($('#blai-modal-sub-remark').val() || '').trim();
        const aiPromptTemplate = String($('#blai-modal-sub-ai-prompt').val() || '').trim();
        const isDirectSearchFlow = rulesUiState.editorReturnMode === 'subrule';
        const isRelatedFlow = rulesUiState.editorReturnMode === 'related';

        if (mode === 'regex') {
            const validation = validateRegexTargetField();
            if (!validation.ok) {
                showToast(`正则规则有误：${validation.uiMessage || formatRegexTargetError(validation.error)}`);
                $('#blai-modal-sub-target').trigger('focus');
                return;
            }
        } else if (mode === 'simple') {
            const validation = validateSimpleTargetField();
            if (!validation.ok) {
                showToast(`简易规则有误：${validation.uiMessage || formatRegexTargetError(validation.error)}`);
                $('#blai-modal-sub-target').trigger('focus');
                return;
            }
        } else {
            clearRegexTargetValidationState();
        }

        if (mode === 'regex' && focusPendingRegexReplacement()) return;

        const targets = parseInputToWords(targetText, mode, { isTarget: true });
        const replacements = getSingleRuleReplacementValues(mode);

        if (targets.length === 0) {
            showToast("查找内容不能为空！");
            $('#blai-modal-sub-target').trigger('focus');
            return;
        }

        const previousSubRule = rulesUiState.currentSubRuleEditIndex >= 0
            ? rulesUiState.currentEditingSubRules[rulesUiState.currentSubRuleEditIndex]
            : null;
        const subRule = {
            targets,
            replacements,
            mode,
            rewriteMode,
            remark: remarkText,
            aiPromptTemplate: rewriteMode === 'ai' ? aiPromptTemplate : '',
            enabled: previousSubRule?.enabled !== false,
        };

        if (rulesUiState.currentSubRuleEditIndex === -1) {
            rulesUiState.currentEditingSubRules.push(subRule);
        } else if (ruleSnapshot() !== rulesUiState.initialRule) {
            rulesUiState.currentEditingSubRules[rulesUiState.currentSubRuleEditIndex] = subRule;
        }

        clearRegexTargetValidationState();
        if (isDirectSearchFlow || isRelatedFlow) {
            const saveResult = saveCurrentEditingRule({ toastMessage: '修改已生效，记得更新或另存规则集', focusLatest: false });
            if (!saveResult.ok) return;

            closeModal('#blai-subrule-edit-modal', { restoreFocus: false });
            closeModal('#blai-rule-edit-modal', { restoreFocus: false });
            clearRuleSearchEditFlow();
            if (isDirectSearchFlow) openRuleSearchModal();
            else if (isRelatedFlow) refreshDiffViewer();
            return;
        }

        closeModal('#blai-subrule-edit-modal');
        renderSubRulesToModal();

        if (rulesUiState.currentSubRuleEditIndex === -1) {
            const container = $('#blai-edit-subrules-container');
            container.scrollTop(container[0].scrollHeight);
        }
    });

    $(document).off('click', '#blai-modal-sub-cancel').on('click', '#blai-modal-sub-cancel', () => {
        clearRegexTargetValidationState();
        closeSingleRuleModal();
    });
}
