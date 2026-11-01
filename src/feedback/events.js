// Owns diagnostics workspace action binding.
import {
    clearDeepCleanDiagnostics,
    getDeepCleanDiagnosticSlots,
} from '../deepClean/diagnostics.js';
import {
    closeFeedbackWorkspace,
    openFeedbackWorkspace,
    renderAiContext,
    renderDeepCleanDiagnostics,
    renderRuntimeLog,
    showDeepCleanDiagnosticJson,
} from './view.js';
import { getAiRewriteDebugLogText } from '../aiRewrite/debug.js';
import { clearAiCommunicationRecords } from '../aiRewrite/communicationMonitor.js';
import { logger } from '../log.js';

function showWorkspaceView(view) {
    openFeedbackWorkspace(view);
    if (view === 'runtime-log') renderRuntimeLog();
    else if (view === 'ai-context') renderAiContext();
    else renderDeepCleanDiagnostics(getDeepCleanDiagnosticSlots());
}

export function bindFeedbackEvents() {
    $(document).off('click', '#blai-tools-feedback-open').on('click', '#blai-tools-feedback-open', () => {
        showWorkspaceView('runtime-log');
    });
    $(document).off('click', '#blai-feedback-close').on('click', '#blai-feedback-close', () => {
        closeFeedbackWorkspace();
    });
    $(document).off('click', '#blai-feedback-workspace [data-feedback-view]').on('click', '#blai-feedback-workspace [data-feedback-view]', function() {
        showWorkspaceView(String($(this).attr('data-feedback-view') || 'runtime-log'));
    });

    $(document).off('click', '#blai-feedback-copy-log').on('click', '#blai-feedback-copy-log', async () => {
        const logText = getAiRewriteDebugLogText();
        if (!logText || logText === '[]') {
            return;
        }
        try {
            const tavernHelper = globalThis.TavernHelper || globalThis.parent?.TavernHelper;
            if (typeof tavernHelper?.builtin?.copyText !== 'function') throw new Error('TavernHelper.builtin.copyText 不可用');
            await tavernHelper.builtin.copyText(logText);
        } catch (error) {
            logger.warn('复制运行日志失败', error);
        }
    });

    $(document).off('click', '#blai-ai-monitor-clear').on('click', '#blai-ai-monitor-clear', () => {
        clearAiCommunicationRecords();
    });

    $(document).off('click', '[data-feedback-expand-diagnostic]').on('click', '[data-feedback-expand-diagnostic]', function() {
        const slot = String($(this).attr('data-feedback-expand-diagnostic') || '');
        const record = getDeepCleanDiagnosticSlots()[slot];
        if (!record) return;
        const expanded = $(this).attr('aria-expanded') !== 'true';
        showDeepCleanDiagnosticJson(slot, record, expanded);
    });

    $(document).off('click', '#blai-feedback-clear-deep-clean').on('click', '#blai-feedback-clear-deep-clean', () => {
        if (!confirm('仅清除本地 Deep Clean 诊断记录？')) return;
        clearDeepCleanDiagnostics();
        renderDeepCleanDiagnostics(getDeepCleanDiagnosticSlots());
    });
}
