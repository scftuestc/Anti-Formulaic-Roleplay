// Owns the single local diagnostics workspace rendering.
import { getAiRewriteDebugDisplayText } from './runtimeLog.js';
import { formatAiCommunicationRecords } from '../aiRewrite/communicationMonitor.js';
import { formatDeepCleanFailures } from '../deepClean/diagnostics.js';
import { safeHtml as escapeHtml } from '../ui/html.js';
import { closeModal, openModal } from '../ui/modal.js';

function runtimeLogPanel() {
    return `
        <section class="blai-diagnostics-panel" aria-labelledby="blai-diagnostics-log-title">
            <header class="blai-diagnostics-heading">
                <div><h2 id="blai-diagnostics-log-title">运行日志</h2><p>查看本插件最近记录的本地运行诊断事件。</p></div>
                <button id="blai-diagnostics-copy-log" type="button">复制日志</button>
            </header>
            <pre id="blai-ai-debug-log" class="blai-diagnostics-log-output" tabindex="0" aria-live="polite"></pre>
        </section>
    `;
}

function aiContextPanel() {
    return `
        <section class="blai-diagnostics-panel" aria-labelledby="blai-diagnostics-ai-title">
            <header class="blai-diagnostics-heading">
                <div><h2 id="blai-diagnostics-ai-title">AI 上下文</h2><p>查看本插件实际发送给 AI 的请求上下文及返回结果。其中可能包含提示词、上下文和 AI 回复，仅在本地显示。</p></div>
                <button id="blai-ai-monitor-clear" type="button">清空</button>
            </header>
            <pre id="blai-ai-monitor-output" class="blai-diagnostics-log-output" tabindex="0" aria-label="AI 上下文"></pre>
        </section>
    `;
}

function diagnosticSummaryRows(record) {
    const summary = record?.summary || {};
    const separateAiFailures = Object.hasOwn(summary, 'aiFailedItemCount');
    const rows = [
        ['时间', record?.endedAt],
        ['时长', Number.isFinite(record?.durationMs) ? `${record.durationMs} ms` : '—'],
        ['处理模式', record?.mode?.processingMode || '—'],
        ['终止阶段', record?.terminalStage || '—'],
        ['结果', record?.outcome || '—'],
    ];
    if (record?.failureCode) rows.push(['失败代码', record.failureCode]);
    rows.push(
        ['扫描项', summary.scannedItemCount ?? '—'],
        ['受影响项', summary.affectedItemCount ?? '—'],
        ['已应用项', summary.appliedItemCount ?? '—'],
        [separateAiFailures ? '写入失败或需复核' : '失败项', summary.failedItemCount ?? '—'],
    );
    if (Object.hasOwn(summary, 'failedAiRequestCount')) {
        rows.push(['AI 请求失败', summary.failedAiRequestCount]);
    }
    if (separateAiFailures) {
        rows.push(['AI 请求部分成功', summary.partialAiRequestCount], ['AI 处理失败项', summary.aiFailedItemCount]);
    }
    const aiFailures = formatDeepCleanFailures(summary.aiFailureCounts, 'ai');
    if (aiFailures) rows.push(['AI 失败原因（按请求）', aiFailures]);
    const writeFailures = formatDeepCleanFailures(summary.writeFailureCounts, 'write');
    if (writeFailures) rows.push(['写入失败原因（按写入单元）', writeFailures]);
    if (summary.partialWriteUnitCount) rows.push(['其中已写入需复核的单元', summary.partialWriteUnitCount]);
    return rows;
}

function diagnosticSlot(slot, title, record) {
    if (!record) {
        return `
            <section class="blai-diagnostics-record" data-diagnostics-slot="${slot}">
                <h3>${escapeHtml(title)}</h3>
                <p class="blai-diagnostics-no-record">暂无记录</p>
            </section>
        `;
    }
    return `
        <section class="blai-diagnostics-record" data-diagnostics-slot="${slot}">
            <div class="blai-diagnostics-record-heading">
                <h3>${escapeHtml(title)}</h3>
                <button type="button" data-diagnostics-expand="${slot}" aria-expanded="false">展开安全 JSON</button>
            </div>
            <dl>
                ${diagnosticSummaryRows(record).map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value ?? '—'))}</dd></div>`).join('')}
            </dl>
            <pre data-diagnostics-json="${slot}" tabindex="0" hidden></pre>
        </section>
    `;
}

function deepCleanPanel(slots = {}) {
    return `
        <section class="blai-diagnostics-panel" aria-labelledby="blai-diagnostics-deep-clean-title">
            <header class="blai-diagnostics-heading">
                <div><h2 id="blai-diagnostics-deep-clean-title">Deep Clean 诊断</h2><p>仅显示本地保存的安全执行信息。</p></div>
                <button id="blai-diagnostics-clear-deep-clean" type="button">清除本地 Deep Clean 诊断</button>
            </header>
            ${diagnosticSlot('latestFailure', '最近一次失败', slots.latestFailure)}
            ${diagnosticSlot('previousFailure', '上一次失败', slots.previousFailure)}
            ${diagnosticSlot('lastSuccess', '最近一次成功', slots.lastSuccess)}
        </section>
    `;
}

export function renderDiagnostics(slots = {}) {
    const content = document.getElementById('blai-diagnostics-workspace-content');
    if (!content) return;
    content.innerHTML = `
        <div class="blai-diagnostics-page">
            ${runtimeLogPanel()}
            ${aiContextPanel()}
            ${deepCleanPanel(slots)}
        </div>
    `;
    content.querySelector('#blai-ai-debug-log').textContent = getAiRewriteDebugDisplayText();
    content.querySelector('#blai-ai-monitor-output').textContent = formatAiCommunicationRecords();
}

export function openDiagnosticsWorkspace() {
    openModal('#blai-diagnostics-workspace', {
        display: 'grid',
        closeOnBackdrop: false,
        focusSelector: '#blai-diagnostics-close',
        onRequestClose: () => closeDiagnosticsWorkspace(),
    });
}

export function closeDiagnosticsWorkspace() {
    closeModal('#blai-diagnostics-workspace');
}

export function showDeepCleanDiagnosticJson(slot, record, expanded) {
    const output = document.querySelector(`[data-diagnostics-json="${slot}"]`);
    const button = document.querySelector(`[data-diagnostics-expand="${slot}"]`);
    if (!output || !button) return;
    output.textContent = expanded ? JSON.stringify(record, null, 2) : '';
    output.hidden = !expanded;
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? '收起安全 JSON' : '展开安全 JSON';
}
