// Compose the Difference viewer and bind preferences, retention and message actions.
import { extensionName, minTrackedDiffMessages, maxTrackedDiffMessages, normalizeDiffTrackedMessageLimit } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { cleanseMessageDataAtIndex } from '../chat/cleanse.js';
import { refreshMessageDisplay } from '../chat/display.js';
import { queueIncrementalChatSave } from '../chat/persistence.js';
import { getCurrentDiffIndex, refreshDiffViewer, getDiffMessageByIndex } from './state.js';
import { injectDiffButtons } from './view.js';
import { maintainDiffRetention, previewDiffRetention } from './retention.js';
import { showRiskConfirmModal } from '../ui/notifications.js';
import { clearMessageDisplayText, commitCurrentMessageText, getMessageDiffBranchKey, syncCurrentSwipeExtra } from '../chat/messageBranch.js';
import { getMessageDiffMeta, isMessageDiffReverted, setMessageDiffReverted } from './messageMeta.js';
import { requestManualAiRewriteForMessage } from '../aiRewrite/index.js';
import { bindDiffViewer } from './viewer.js';

export function recleanseDiffMessageAtIndex(index) {
    const msg = getDiffMessageByIndex(index);
    if (!isMessageDiffReverted(msg)) return false;

    const sourceMes = typeof msg.mes === 'string' ? msg.mes : '';
    return cleanseMessageDataAtIndex(index, {
        diffSourceMes: sourceMes,
        explicitRecleanse: true,
    });
}

export function bindDiffEvents() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const closeDiffActionsMenu = () => {
        $('#blai-diff-actions-menu').prop('hidden', true);
        $('#blai-diff-menu-toggle').attr('aria-expanded', 'false');
    };

    const openDiffActionsMenu = () => {
        $('#blai-diff-actions-menu').prop('hidden', false);
        $('#blai-diff-menu-toggle').attr('aria-expanded', 'true');
    };

    const showDiffLimit = limit => {
        $('#blai-diff-limit-value').text(`最近 ${limit} 条`);
        $('#blai-diff-limit-description').text(`每个聊天保留最近 ${limit} 条可追踪回复的明细，不影响改写范围`);
    };

    const syncDiffLimitControlState = () => {
        const currentSettings = extension_settings[extensionName];
        const normalized = normalizeDiffTrackedMessageLimit(currentSettings.diffTrackedMessageLimit);
        currentSettings.diffTrackedMessageLimit = normalized;
        $('#blai-diff-limit-input')
            .attr('min', minTrackedDiffMessages)
            .attr('max', maxTrackedDiffMessages)
            .val(normalized);
        showDiffLimit(normalized);
    };

    let confirmingLimit = false;
    const applyDiffLimitDraft = async () => {
        if (confirmingLimit) return;
        const currentSettings = extension_settings[extensionName];
        const previous = normalizeDiffTrackedMessageLimit(currentSettings.diffTrackedMessageLimit);
        const next = normalizeDiffTrackedMessageLimit($('#blai-diff-limit-input').val());
        if (next === previous) return syncDiffLimitControlState();
        const preview = next < previous && previewDiffRetention(next);
        if (preview) {
            confirmingLimit = true;
            try {
                const confirmed = await showRiskConfirmModal(
                    `保留数量将从 ${previous} 条调为 ${next} 条。当前聊天将清理 ${preview.count} 份改写明细（含不同分支）。`
                    + '\n其他聊天会在打开时按新数量清理。\n\n清理后无法恢复这些明细或通过它们撤回改写。聊天正文不会被删除。',
                    { confirmLabel: '确认调整' });
                if (!confirmed || currentSettings !== getAppContext().extension_settings[extensionName]
                    || currentSettings.diffTrackedMessageLimit !== previous
                    || Number($('#blai-diff-limit-input').val()) !== next || !preview.isCurrent()) {
                    return syncDiffLimitControlState();
                }
            } finally {
                confirmingLimit = false;
            }
        }
        currentSettings.diffTrackedMessageLimit = next;
        syncDiffLimitControlState();

        saveSettingsDebounced();
        maintainDiffRetention();
        injectDiffButtons();
        refreshDiffViewer();
    };

    const syncDiffPositionMenuState = (settings) => {
        const shouldExposeTopButton = settings.diffButtonInExtraMenu === true;
        $('#blai-diff-menu-pos-icon').attr('class', shouldExposeTopButton ? 'fa-solid fa-thumbtack' : 'fa-solid fa-ellipsis');
        $('#blai-diff-menu-pos-text').text(shouldExposeTopButton ? '顶部按钮：外显' : '顶部按钮：收纳');
        $('#blai-diff-menu-pos-toggle').attr('title', shouldExposeTopButton ? '将顶部按钮恢复为外显' : '将顶部按钮收纳进菜单');
    };

    const syncDiffBottomMenuState = (settings) => {
        const isBottomVisible = settings.showBottomDiffButton !== false;
        $('#blai-diff-menu-bottom-icon').attr('class', isBottomVisible ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye');
        $('#blai-diff-menu-bottom-text').text(isBottomVisible ? '尾部按钮：隐藏' : '尾部按钮：显示');
        $('#blai-diff-menu-bottom-toggle').attr('title', isBottomVisible ? '隐藏消息尾部按钮' : '显示消息尾部按钮');
    };

    const syncDiffPreferenceMenuState = () => {
        const settings = extension_settings[extensionName];
        syncDiffLimitControlState();
        syncDiffPositionMenuState(settings);
        syncDiffBottomMenuState(settings);
    };
    syncDiffLimitControlState();
    const renderDiffModalContent = bindDiffViewer({ closeDiffActionsMenu, syncDiffPreferenceMenuState });

    const refreshMessageAfterRevertToggle = (index, msg) => {
        const { chat } = getAppContext();
        if (!Number.isInteger(index) || index < 0 || !Array.isArray(chat) || !msg) return;
        refreshMessageDisplay(index, { allowReloadFallback: true, emitRenderedEvent: 'auto' });
        injectDiffButtons([index]);
        renderDiffModalContent(index);
        queueIncrementalChatSave();
    };

    const toggleCurrentDiffRevert = () => {
        const index = getCurrentDiffIndex();
        const msg = getDiffMessageByIndex(index);
        if (!Number.isInteger(index) || index < 0 || !msg || typeof msg !== 'object') return;

        if (isMessageDiffReverted(msg)) {
            recleanseDiffMessageAtIndex(index);
        } else {
            const branchKey = getMessageDiffBranchKey(msg);
            const diffMeta = getMessageDiffMeta(msg, branchKey);
            if (!diffMeta || msg.mes !== diffMeta.programMes) {
                return;
            }
            const commitResult = commitCurrentMessageText(msg, diffMeta.originalMes, branchKey);
            if (!commitResult.ok) {
                return;
            }
            clearMessageDisplayText(msg);
            syncCurrentSwipeExtra(msg);
            setMessageDiffReverted(msg, true, branchKey);
        }

        closeDiffActionsMenu();
        refreshMessageAfterRevertToggle(index, msg);
    };

    const triggerCurrentDiffAiRewrite = () => {
        const index = getCurrentDiffIndex();
        const msg = getDiffMessageByIndex(index);
        if (!Number.isInteger(index) || index < 0 || !msg || typeof msg !== 'object') {
            return;
        }
        if (isMessageDiffReverted(msg)) {
            return;
        }

        closeDiffActionsMenu();
        requestManualAiRewriteForMessage(index);
    };

    $(document).off('click', '#blai-diff-menu-toggle').on('click', '#blai-diff-menu-toggle', function(e) {
        e.preventDefault();
        e.stopPropagation();
        if ($('#blai-diff-actions-menu').prop('hidden')) openDiffActionsMenu();
        else closeDiffActionsMenu();
    });

    $(document).off('click', '#blai-diff-actions-menu').on('click', '#blai-diff-actions-menu', function(e) {
        e.stopPropagation();
    });

    $(document).off('click.blai-diff-menu').on('click.blai-diff-menu', function(e) {
        if ($(e.target).closest('#blai-diff-menu-toggle, #blai-diff-actions-menu').length === 0) closeDiffActionsMenu();
    });

    $(document).off('click', '#blai-diff-menu-pos-toggle').on('click', '#blai-diff-menu-pos-toggle', function() {
        const settings = extension_settings[extensionName];
        settings.diffButtonInExtraMenu = !settings.diffButtonInExtraMenu;
        saveSettingsDebounced();
        syncDiffPreferenceMenuState();
        closeDiffActionsMenu();
        injectDiffButtons();
    });

    $(document).off('click', '#blai-diff-menu-bottom-toggle').on('click', '#blai-diff-menu-bottom-toggle', function() {
        const settings = extension_settings[extensionName];
        settings.showBottomDiffButton = settings.showBottomDiffButton === false;
        saveSettingsDebounced();
        syncDiffPreferenceMenuState();
        closeDiffActionsMenu();
        injectDiffButtons();
    });

    $(document).off('click', '[data-blai-diff-mode]').on('click', '[data-blai-diff-mode]', function() {
        const mode = this.getAttribute('data-blai-diff-mode');
        const settings = extension_settings[extensionName];
        if (!['sentence', 'snippet', 'full'].includes(mode) || settings.diffViewMode === mode) return;
        settings.diffViewMode = mode;
        saveSettingsDebounced();
        refreshDiffViewer();
    });

    $(document).off('input', '#blai-diff-limit-input').on('input', '#blai-diff-limit-input', function() {
        showDiffLimit($(this).val());
    });

    $(document).off('change', '#blai-diff-limit-input').on('change', '#blai-diff-limit-input', applyDiffLimitDraft);

    $('#blai-diff-limit-input').off('keydown.blaiDiffLimit').on('keydown.blaiDiffLimit', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            applyDiffLimitDraft();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            syncDiffLimitControlState();
        }
    });

    $(document).off('click', '#blai-diff-revert-toggle').on('click', '#blai-diff-revert-toggle', () => toggleCurrentDiffRevert());
    $(document).off('click', '#blai-diff-ai-rewrite').on('click', '#blai-diff-ai-rewrite', () => triggerCurrentDiffAiRewrite());
}
