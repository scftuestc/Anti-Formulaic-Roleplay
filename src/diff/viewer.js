// Owns modal lifetime, comparison cancellation, cache validation and content rendering.
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { closeDiffViewer, diffRuntimeState, getDiffComparisonForMessage, resetDiffSourceFilter, getDiffMessageByIndex } from './state.js';
import { escapeHtml } from './compare.js';
import { omitVariableUpdates } from '../text/variableUpdates.js';
import { renderDiffDocumentInBackground } from './background.js';
import { collectAiXmlScopeSegments } from '../aiRewrite/matching.js';
import { getMessageDiffBranchKey } from '../chat/messageBranch.js';
import { getMessageDiffMeta, isMessageDiffReverted } from './messageMeta.js';
import { closeModal, openModal } from '../ui/modal.js';
import { getCachedDiffRender, setCachedDiffRender } from './renderCache.js';
import { getVisibleDiffSections, sameVisibleSections, isDiffSectionVisible } from './sourceFilter.js';
import { bindDiffNavigation } from './navigation.js';
import { bindDiffRelatedEvents, syncDiffRelatedModeState } from './relatedView.js';

const syncDiffModeToggleState = (mode) => {
    const hints = {
        sentence: '仅看有改动的句子',
        snippet: '保留改动附近的上下文',
        full: '保留完整段落上下文',
    };
    document.querySelectorAll('[data-blai-diff-mode]').forEach(button => {
        const selected = button.getAttribute('data-blai-diff-mode') === mode;
        $(button).attr('aria-pressed', String(selected)).toggleClass('is-active', selected);
    });
    diffRuntimeState.diffViewModeHint = hints[mode] || hints.snippet;
};


const syncDiffRevertToggleState = (msg) => {
    const isReverted = isMessageDiffReverted(msg);
    const meta = getMessageDiffMeta(msg);
    const revertTitle = isReverted ? '重新改写文本' : '撤回改写并保护原文';
    $('#blai-diff-revert-icon').attr('class', isReverted ? 'fas fa-wand-magic-sparkles' : 'fas fa-rotate-left');
    $('#blai-diff-revert-text').text(isReverted ? '重新改写' : '撤回改写');
    $('#blai-diff-revert-toggle').attr('title', revertTitle).attr('aria-label', revertTitle).prop('disabled', !isReverted && (!meta || msg.mes !== meta.programMes));
    $('.blai-diff-mode-control').toggle(!isReverted);
};

const syncDiffAiRewriteButtonState = (msg) => {
    const isReverted = isMessageDiffReverted(msg);
    const rewriteTitle = isReverted ? '请先重新改写文本' : '对当前消息手动执行 AI 改写';
    $('#blai-diff-ai-rewrite').attr('title', rewriteTitle).attr('aria-label', rewriteTitle);
};

export function bindDiffViewer({ closeDiffActionsMenu, syncDiffPreferenceMenuState }) {
    const { extension_settings } = getAppContext();
    bindDiffRelatedEvents(closeDiffActionsMenu);
    const { onContentRendered, clearDiffSearch, cancelSearch } = bindDiffNavigation();
    let comparisonController = null;
    const cancelComparison = () => {
        comparisonController?.abort();
        comparisonController = null;
    };

    diffRuntimeState.diffModalClose = () => {
        cancelComparison();
        closeDiffActionsMenu();
        clearDiffSearch();
        syncDiffRelatedModeState();
        closeModal('#blai-diff-modal');
    };

    async function renderDiffModalContent(index) {
        cancelComparison();
        if (diffRuntimeState.diffSearchMode) clearDiffSearch();
        const contentEl = $('#blai-diff-modal-content');
        const showContent = (html, searchable = false) => {
            contentEl.html(html);
            diffRuntimeState.diffNavIndex = -1;
            onContentRendered(searchable);
        };
        const msg = getDiffMessageByIndex(index);
        if (!msg) { closeDiffViewer(); return; }
        const meta = getMessageDiffMeta(msg);
        const mode = ['sentence', 'snippet', 'full'].includes(extension_settings[extensionName].diffViewMode)
            ? extension_settings[extensionName].diffViewMode : 'snippet';
        syncDiffModeToggleState(mode);
        syncDiffRelatedModeState();
        syncDiffPreferenceMenuState();
        syncDiffRevertToggleState(msg);
        syncDiffAiRewriteButtonState(msg);
        if (isMessageDiffReverted(msg)) {
            const current = !meta ? '历史对比文本已超出保留范围。' : msg.mes === meta.originalMes ? '当前显示为原始文本。' : '当前文本与保留原文不同。';
            showContent(`<div class="blai-diff-empty"><i class="fas fa-shield-halved blai-diff-reverted-icon"></i>此消息已撤回并处于原文保护状态，${current}点击 <i class="fas fa-wand-magic-sparkles blai-diff-inline-icon"></i> 重新改写文本。</div>`);
            return;
        }
        if (!meta) {
            showContent('<div class="blai-diff-empty">当前消息未触发差异。</div>');
            return;
        }
        const visibleSections = getVisibleDiffSections(diffRuntimeState.diffSelectedSources);
        const buildPairs = () => ['ai', 'program', 'manual'].flatMap(section => {
            if (!isDiffSectionVisible(section, visibleSections)) return [];
            const pair = getDiffComparisonForMessage(index, section);
            if (!pair) return [];
            const aiSettings = extension_settings[extensionName].aiRewrite;
            return [{ ...pair, section, ...(mode === 'full' ? {} : {
                oldRanges: collectAiXmlScopeSegments(pair.oldText, aiSettings, { includeEmpty: true }),
                newRanges: collectAiXmlScopeSegments(pair.newText, aiSettings, { includeEmpty: true }),
            }) }];
        });
        const pairs = buildPairs();
        const branchKey = getMessageDiffBranchKey(msg);
        const isCurrent = (controller) => !controller.signal.aborted && diffRuntimeState.currentMessage === msg
            && getDiffMessageByIndex(index) === msg && getMessageDiffBranchKey(msg) === branchKey
            && extension_settings[extensionName].diffViewMode === mode;
        const paint = (rendered) => {
            const notice = omitVariableUpdates(msg.mes) !== omitVariableUpdates(meta.programMes)
                ? '<div class="blai-diff-empty">当前消息与记录的处理结果不同；下方展示记录的改写阶段。</div>' : '';
            const empty = visibleSections ? '<div class="blai-diff-empty">当前筛选下没有改写内容，请更换来源或清空筛选。</div>'
                : '<div class="blai-diff-empty">当前消息未触发差异。</div>';
            showContent(rendered.length ? notice + rendered.join('') : empty, rendered.length > 0);
        };
        const cached = getCachedDiffRender(msg, { branchKey, mode, visibleSections, pairs });
        if (cached) {
            paint(cached);
            return;
        }
        if (Array.isArray(visibleSections) && visibleSections.length === 0) {
            paint([]);
            return;
        }
        const controller = new AbortController();
        comparisonController = controller;
        showContent('<div class="blai-diff-empty"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i>正在比较文本…</div>');
        let rendered;
        try {
            rendered = await renderDiffDocumentInBackground(pairs, mode, { signal: controller.signal, visibleSections });
        } catch (error) {
            if (!isCurrent(controller)) return;
            showContent(`<div class="blai-diff-empty">文本比较失败：${escapeHtml(error.message)}</div>`);
            return;
        } finally {
            if (comparisonController === controller) comparisonController = null;
        }
        if (!isCurrent(controller)) return;
        if (!sameVisibleSections(getVisibleDiffSections(diffRuntimeState.diffSelectedSources), visibleSections)
            || JSON.stringify(buildPairs()) !== JSON.stringify(pairs)) return;
        setCachedDiffRender(msg, { branchKey, mode, visibleSections, pairs }, rendered);
        paint(rendered);
    }

    diffRuntimeState.diffModalRefresh = (index) => {
        if ($('#blai-diff-modal').is(':visible')) renderDiffModalContent(index);
    };

    $(document).off('click', '.blai-diff-btn').on('click', '.blai-diff-btn', function() {
        const index = Number($(this).attr('data-index'));
        if (!Number.isInteger(index) || index < 0) return;
        const msg = getDiffMessageByIndex(index);
        if (!msg) return;
        diffRuntimeState.currentMessage = msg;
        clearDiffSearch();
        resetDiffSourceFilter();
        renderDiffModalContent(index);
        closeDiffActionsMenu();
        openModal('#blai-diff-modal', {
            focusSelector: '#blai-diff-modal-close',
            onClose: closeDiffViewer,
            onDispose: cancelSearch,
        });
    });
    $(document).off('click', '#blai-diff-modal-close').on('click', '#blai-diff-modal-close', closeDiffViewer);

    return renderDiffModalContent;
}
