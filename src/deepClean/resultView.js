// Scan checkpoint and terminal screens present counts and receipts supplied by the lifecycle.
import { deepCleanRuntimeState } from './state.js';
import { getReasoningLimitHint } from '../diagnostics/fields.js';
import { deepCleanSafeHtml, formatDeepCleanError, setDeepCleanWorkspaceHeader } from './workspaceView.js';

export function renderDeepCleanScanResult(scanResult = {}) {
    const affectedByType = scanResult.affectedByType || {};
    const metrics = [
        ['扫描项目', scanResult.scannedItemCount],
        ['受影响项目', scanResult.affectedItemCount],
        ['程序命中', scanResult.programHitCount],
        ['AI 原始匹配', scanResult.aiHitCount],
        ['待处理字符', scanResult.pendingCharacterCount],
    ];
    const categories = [
        ['Character', '角色卡内容'],
        ['Message', '消息'],
        ['Persona', 'User 设定'],
        ['World Book', '世界书'],
        ['Shujuku', 'Shujuku'],
    ];
    const directProgramApply = deepCleanRuntimeState.deepCleanSelection?.run?.input?.processingMode === 'program'
        && deepCleanRuntimeState.deepCleanSelection?.run?.input?.programApplyPolicy === 'direct';
    setDeepCleanWorkspaceHeader(
        '深度清理 · 扫描结果',
        '扫描结果',
        directProgramApply ? '扫描检查点：确认后开始按批处理并直接应用。' : '扫描检查点：确认后才开始处理审核批次。',
    );
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <section class="blai-deep-clean-result" aria-label="深度清理扫描结果">
            <header><h3>扫描完成</h3><p>结果仅描述冻结内容中的当前规则命中；尚未处理或写入。</p></header>
            <div class="blai-deep-clean-scan-metrics">
                ${metrics.map(([label, value]) => `<div><span>${deepCleanSafeHtml(label)}</span><strong>${Number(value) || 0}</strong></div>`).join('')}
            </div>
            <section class="blai-deep-clean-scan-categories" aria-labelledby="blai-deep-clean-scan-categories-title">
                <h3 id="blai-deep-clean-scan-categories-title">受影响内容项</h3>
                ${categories.map(([key, label]) => `<div><span>${deepCleanSafeHtml(label)}</span><strong>${Number(affectedByType[key]) || 0}</strong></div>`).join('')}
            </section>
            <div class="blai-deep-clean-actions">
                <button id="blai-deep-clean-stop" class="blai-deep-clean-secondary-action" type="button">停止</button>
                <button id="blai-deep-clean-process-program" class="blai-deep-clean-primary-action" type="button">${directProgramApply ? '开始处理并直接应用' : '开始处理审核批次'}</button>
            </div>
        </section>
    `);
}

export function showDeepCleanInitialSelectionError(error, summary = error?.deepCleanSummary) {
    const message = error?.deepCleanFailureCode === 'direct_apply_all_failed'
        ? '当前批次的写入全部失败或需要复核，后续批次已停止。'
        : formatDeepCleanError(error?.message || error);
    setDeepCleanWorkspaceHeader('深度清理 · 错误', '深度清理无法完成', '请查看错误信息后结束当前工作区。');
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <section class="blai-deep-clean-state blai-deep-clean-error-state" aria-label="深度清理错误">
            <i class="fas fa-triangle-exclamation" aria-hidden="true"></i>
            <p class="blai-deep-clean-error">${deepCleanSafeHtml(message)}</p>
            ${summary ? '<p>已保存的修改不会回滚。请先核对写入结果，再决定是否重新扫描。</p>' : ''}
            ${deepCleanInterruptedSummaryHtml(summary)}
            <button id="blai-deep-clean-close" type="button">关闭工作区</button>
        </section>
    `);
}

function deepCleanFailedUnitsHtml(units) {
    if (!units?.length) return '';
    return `
        <section aria-labelledby="blai-deep-clean-completion-failures">
            <h4 id="blai-deep-clean-completion-failures">失败 / 需复核资源</h4>
            <ul>${units.map((unit) => `<li><strong>${deepCleanSafeHtml(unit.resourceType)}</strong> ${deepCleanSafeHtml(unit.resourceKey)}${unit.error ? `：${deepCleanSafeHtml(formatDeepCleanError(unit.error))}` : ''}</li>`).join('')}</ul>
        </section>
    `;
}

function deepCleanInterruptedSummaryHtml(summary) {
    if (!summary) return '';
    return `
        <p>成功应用 ${summary.appliedItemCount} 项，写入失败或需复核 ${summary.failedItemCount} 项。</p>
        ${summary.partialWriteUnitCount ? `<p>其中 ${summary.partialWriteUnitCount} 个写入单元可能已部分生效，请核对相关资源。</p>` : ''}
        ${summary.unconfirmedItemCount ? `<p>另有 ${summary.unconfirmedItemCount} 项无写入回执，包括未处理或未提交的项目。</p>` : ''}
        ${summary.aiFailedItemCount ? `<p>AI 处理失败 ${summary.aiFailedItemCount} 项，写入结果单独统计。</p>` : ''}
        ${summary.failedUnits.length ? `
            <div class="blai-deep-clean-completion-summary">${deepCleanFailedUnitsHtml(summary.failedUnits)}</div>
        ` : ''}
    `;
}

export function renderDeepCleanStopped(summary) {
    setDeepCleanWorkspaceHeader('', '', '');
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <section class="blai-deep-clean-state blai-deep-clean-stopped-state" aria-label="深度清理已停止">
            <i class="fas fa-stop-circle" aria-hidden="true"></i>
            <h3>深度清理 · 已停止</h3>
            <p>已保存的修改不会回滚。未应用的修改已丢弃。</p>
            ${deepCleanInterruptedSummaryHtml(summary)}
            <button id="blai-deep-clean-close" type="button">关闭</button>
        </section>
    `);
}

export function renderDeepCleanComplete(summary) {
    const renderMetrics = (metrics, className = '') => `
        <dl class="blai-deep-clean-completion-metrics ${className}">
            ${metrics.map(([label, value]) => `
                <div>
                    <dt>${deepCleanSafeHtml(label)}</dt>
                    <dd>${Number(value).toLocaleString('zh-CN')}</dd>
                </div>
            `).join('')}
        </dl>
    `;
    const hasAiSummary = Object.hasOwn(summary, 'totalAiRequestCount');
    const authFailed = summary.aiFailureCounts?.http_401 || summary.aiFailureCounts?.http_403 || summary.aiFailureCounts?.auth_blocked;
    const hint = getReasoningLimitHint(summary.recentAiFailures);
    const outcome = summary.hasFailures ? '已完成，存在失败项' : '已完成';
    setDeepCleanWorkspaceHeader('', '', '');
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <section class="blai-deep-clean-state blai-deep-clean-complete-state" aria-label="深度清理${outcome}">
            <i class="fas ${summary.hasFailures ? 'fa-exclamation-triangle' : 'fa-check'}" aria-hidden="true"></i>
            <h3>深度清理 · ${outcome}</h3>
            ${authFailed ? '<p>鉴权失败，本轮已停止后续 AI 请求。请检查 API Key 和模型访问权限。</p>' : ''}
            ${hint ? `<p>部分 AI 请求中，${deepCleanSafeHtml(hint)}</p>` : ''}
            <p>所有批次均已处理。${summary.failedItemCount > 0
        ? `有 ${summary.failedItemCount} 项写入失败或需复核，详见下方资源列表。` : ''}
                ${summary.aiFailedItemCount > 0 ? `有 ${summary.aiFailedItemCount} 项 AI 处理失败，最终写入结果单独统计。` : ''}</p>
            <div class="blai-deep-clean-completion-summary">
                <section aria-labelledby="blai-deep-clean-completion-scope">
                    <h4 id="blai-deep-clean-completion-scope">处理范围</h4>
                    ${renderMetrics([
        ['角色资源', summary.characterResourceCount],
        ['聊天分支', summary.chatBranchResourceCount],
        ['扫描 Content Items', summary.scannedItemCount],
        ['受影响 Content Items', summary.affectedItemCount],
    ])}
                </section>
                <section aria-labelledby="blai-deep-clean-completion-outcome">
                    <h4 id="blai-deep-clean-completion-outcome">最终写入结果</h4>
                    ${renderMetrics([
        ['成功应用', summary.appliedItemCount],
        ['保留原文', summary.retainedOriginalItemCount],
        ['写入失败或需复核', summary.failedItemCount],
    ])}
                </section>
                ${deepCleanFailedUnitsHtml(summary.failedUnits)}
                ${hasAiSummary ? `
                    <section aria-labelledby="blai-deep-clean-completion-ai">
                        <h4 id="blai-deep-clean-completion-ai">Program + AI</h4>
                        ${renderMetrics([
        ['AI 计划请求', summary.totalAiRequestCount],
        ['全部成功', summary.successfulAiRequestCount],
        ['部分成功', summary.partialAiRequestCount],
        ['失败请求', summary.failedAiRequestCount],
        ['AI 尝试调用', summary.aiAttemptCount],
        ['额外恢复请求', summary.aiRecoveryCount],
        ['恢复成功组数', summary.aiRecoveredRequestCount],
        ['AI 实际修改', summary.aiChangedItemCount],
        ['AI 返回原文', summary.aiUnchangedItemCount],
        ['AI 处理失败项', summary.aiFailedItemCount],
        ['其中已应用其他结果', summary.aiFailedAppliedItemCount],
        ['其中保留原文', summary.aiFailedOriginalItemCount],
        ['超长未执行 AI', summary.oversizedAiItemCount],
    ], 'is-ai')}
                    </section>
                ` : ''}
            </div>
            <button id="blai-deep-clean-close" type="button">关闭</button>
        </section>
    `);
}
