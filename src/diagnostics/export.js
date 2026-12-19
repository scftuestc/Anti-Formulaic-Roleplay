// Only the explicit AI context download may include prompts and replies. Never read the workspace DOM.
import { getAiCommunicationExportRecords } from '../aiRewrite/communicationMonitor.js';
import { getAppContext } from '../host/appContext.js';
import { getHostRuntimeLabel } from '../integrations/luker.js';
import { readDeepCleanDiagnostics } from '../deepClean/diagnostics.js';
import { getShareableRuntimeEvents } from './runtimeLog.js';

function getLocalVersion() {
    try {
        const version = getAppContext().getExtensionVersion?.();
        if (typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)) return version;
    } catch {
        // The host may not expose the loaded manifest.
    }
}

export async function downloadDiagnosticReport(kind) {
    const report = {
        schemaVersion: 1,
        kind,
        exportedAt: new Date().toISOString(),
        host: getHostRuntimeLabel(),
        pluginVersion: getLocalVersion(),
    };
    if (kind === 'runtime-log') {
        report.events = getShareableRuntimeEvents();
        if (!report.events.length) return false;
    } else if (kind === 'deep-clean-failures') {
        report.recentFailures = readDeepCleanDiagnostics().recentFailures;
        if (!report.recentFailures.length) return false;
        // These are freshly projected copies. A custom model name can identify a private deployment.
        for (const record of report.recentFailures) delete record.mode?.model;
    } else if (kind === 'ai-context' || kind === 'deep-clean-ai-context') {
        report.records = getAiCommunicationExportRecords(kind === 'deep-clean-ai-context' ? 'deep-clean' : 'rewrite');
        if (!report.records.length) return false;
    } else {
        throw new Error('未知诊断类型');
    }
    const fileName = `blai-${kind}-${report.exportedAt.replaceAll(':', '-')}.json`;
    await getAppContext().download(JSON.stringify(report, null, 2), fileName, 'application/json');
    return true;
}
