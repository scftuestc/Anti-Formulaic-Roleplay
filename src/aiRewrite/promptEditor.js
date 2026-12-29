import { defaultAiRewriteSettings } from '../settings/defaults.js';
import { buildBuiltinPresetPrompt, isBuiltinPreset } from '../presets/builtin.js';
import { confirmAction, showRiskConfirmModal, showRiskInfoModal, showToast } from '../ui/notifications.js';
import { closeModal, openModal } from '../ui/modal.js';

export function bindPromptEditor(settings, updateAiRewriteSetting) {
    const setPromptExpanded = (expanded) => {
        const label = expanded ? '收起提示词' : '展开提示词';
        $('#blai-ai-prompt').prop('hidden', !expanded);
        $('#blai-ai-prompt-toggle').attr('aria-expanded', String(expanded)).attr('aria-label', label).attr('title', label);
    };
    const defaultPrompt = () => isBuiltinPreset(settings.activePreset) ? buildBuiltinPresetPrompt() : defaultAiRewriteSettings.promptTemplate;

    let promptDraft;
    const openAiPromptEditor = () => {
        const { activePreset, aiRewrite } = settings;
        const initial = aiRewrite.promptTemplate || defaultAiRewriteSettings.promptTemplate;
        promptDraft = { activePreset, initial, before: aiRewrite.promptTemplate };
        $('#blai-ai-prompt-expanded').val(initial);
        openModal('#blai-ai-prompt-modal', {
            focusSelector: '#blai-ai-prompt-expanded',
            guardClose: true,
            onRequestClose: () => closeAiPromptEditor(),
            onDispose: () => { promptDraft = null; },
        });
    };
    const closeAiPromptEditor = async (applied = false) => {
        const draft = promptDraft;
        const value = $('#blai-ai-prompt-expanded').val();
        if (!applied && draft && value !== draft.initial) {
            const discard = await showRiskConfirmModal('放弃未应用的规则集提示词修改？',
                { cancelLabel: '继续编辑', confirmLabel: '放弃修改' });
            if (!discard || draft !== promptDraft || value !== $('#blai-ai-prompt-expanded').val()) return;
        }
        closeModal('#blai-ai-prompt-modal');
    };
    const applyAiPromptEditor = () => {
        if (promptDraft && (settings.activePreset !== promptDraft.activePreset
            || settings.aiRewrite.promptTemplate !== promptDraft.before)) {
            showToast('规则集或提示词已变化，请复制需要保留的内容后重新打开编辑');
            return;
        }
        const value = String($('#blai-ai-prompt-expanded').val() || defaultAiRewriteSettings.promptTemplate);
        setPromptExpanded(true);
        $('#blai-ai-prompt').val(value);
        updateAiRewriteSetting('promptTemplate', value);
        closeAiPromptEditor(true);
    };

    $(document).off('click', '#blai-prompt-default-view').on('click', '#blai-prompt-default-view', () => showRiskInfoModal(defaultPrompt()));
    $(document).off('click', '#blai-prompt-default-reset').on('click', '#blai-prompt-default-reset', async () => {
        const { activePreset, aiRewrite } = settings;
        const before = aiRewrite.promptTemplate;
        if (!await confirmAction('恢复当前规则集的默认改写提示词？现有提示词将被替换')) return;
        if (settings.activePreset !== activePreset || aiRewrite !== settings.aiRewrite || before !== aiRewrite.promptTemplate) return;
        const value = defaultPrompt();
        $('#blai-ai-prompt').val(value);
        updateAiRewriteSetting('promptTemplate', value);
    });

    $(document).off('input change', '#blai-ai-prompt').on('input change', '#blai-ai-prompt', function(event) {
        const value = String($(this).val() || defaultAiRewriteSettings.promptTemplate);
        updateAiRewriteSetting('promptTemplate', value);
        if (event.type === 'change') $(this).val(value);
    });

    $(document).off('click', '#blai-ai-prompt-toggle').on('click', '#blai-ai-prompt-toggle', function() {
        setPromptExpanded($('#blai-ai-prompt').prop('hidden') === true);
    });

    $(document).off('click', '#blai-ai-prompt-expand').on('click', '#blai-ai-prompt-expand', function(e) {
        e.preventDefault();
        openAiPromptEditor();
    });

    $(document).off('click', '#blai-ai-prompt-modal-close, #blai-ai-prompt-modal-cancel').on('click', '#blai-ai-prompt-modal-close, #blai-ai-prompt-modal-cancel', function(e) {
        e.preventDefault();
        closeAiPromptEditor();
    });

    $(document).off('click', '#blai-ai-prompt-modal-apply').on('click', '#blai-ai-prompt-modal-apply', function(e) {
        e.preventDefault();
        applyAiPromptEditor();
    });

    $(document).off('keydown', '#blai-ai-prompt-expanded').on('keydown', '#blai-ai-prompt-expanded', function(e) {
        if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 's') {
            e.preventDefault();
            applyAiPromptEditor();
        }
    });
}
