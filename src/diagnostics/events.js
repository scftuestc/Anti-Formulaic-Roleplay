// Owns diagnostics workspace action binding.
import {
    clearDeepCleanDiagnostics,
    getDeepCleanDiagnosticSlots,
} from '../deepClean/diagnostics.js';
import {
    closeDiagnosticsWorkspace,
    openDiagnosticsWorkspace,
    renderDiagnostics,
    showDeepCleanDiagnosticJson,
} from './view.js';
import { getAiRewriteDebugLogText } from './runtimeLog.js';
import { clearAiCommunicationRecords } from '../aiRewrite/communicationMonitor.js';
import { confirmAction } from '../ui/notifications.js';
import { logger } from '../log.js';

export function bindDiagnosticsEvents() {
    $(document).off('click', '#blai-tools-diagnostics-open').on('click', '#blai-tools-diagnostics-open', () => {
        openDiagnosticsWorkspace();
        renderDiagnostics(getDeepCleanDiagnosticSlots());
    });
    $(document).off('click', '#blai-diagnostics-close').on('click', '#blai-diagnostics-close', () => {
        closeDiagnosticsWorkspace();
    });

    $(document).off('click', '#blai-diagnostics-copy-log').on('click', '#blai-diagnostics-copy-log', async () => {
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

    $(document).off('click', '[data-diagnostics-expand]').on('click', '[data-diagnostics-expand]', function() {
        const slot = String($(this).attr('data-diagnostics-expand') || '');
        const record = getDeepCleanDiagnosticSlots()[slot];
        if (!record) return;
        const expanded = $(this).attr('aria-expanded') !== 'true';
        showDeepCleanDiagnosticJson(slot, record, expanded);
    });

    $(document).off('click', '#blai-diagnostics-clear-deep-clean').on('click', '#blai-diagnostics-clear-deep-clean', async () => {
        if (!await confirmAction('仅清除本地 Deep Clean 诊断记录？')) return;
        clearDeepCleanDiagnostics();
        renderDiagnostics(getDeepCleanDiagnosticSlots());
    });
}
