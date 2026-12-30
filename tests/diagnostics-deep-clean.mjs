// Owns Deep Clean diagnostic history, failure advice and local JSON export.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDeepCleanComplete } from '../src/deepClean/view.js';
import { bindDiagnosticsEvents } from '../src/diagnostics/events.js';
import { beginAiCommunication, clearAiCommunicationRecords } from '../src/aiRewrite/communicationMonitor.js';
import { deepCleanDiagnosticsStorageKey, getDeepCleanDiagnosticSlots } from '../src/deepClean/diagnostics.js';
import { renderDiagnostics } from '../src/diagnostics/view.js';
import { installViewFixture } from './helpers/deep-clean-view.mjs';
import { installGlobals } from './helpers/globals.mjs';

function installResultDiagnostics(t) {
    const { register, content, handlers } = installViewFixture(t);
    const panel = register('#blai-diagnostics-workspace-content');
    register('#blai-ai-debug-log').parent = panel;
    register('#blai-ai-monitor-output').parent = panel;
    return { content, panel, register, handlers };
}

test('only a confirmed reasoning budget exhaustion prompts advice in the result and diagnostics', t => {
    const { content, panel } = installResultDiagnostics(t);
    const failure = { reason: 'output_truncated', finishReason: 'length', contentType: 'reasoning_only',
        contentLength: 0, completionTokens: 80, reasoningTokenCount: 80 };
    const summary = { hasFailures: true, aiFailureCounts: { output_truncated: 3 },
        recentAiFailures: [{ ...failure, contentType: 'text', contentLength: 10 }, failure] };
    renderDeepCleanComplete(summary);
    assert.match(content.html, /思考耗尽.*关闭思考/);
    renderDiagnostics({ latestFailure: { summary } });
    assert.match(panel.innerHTML, /输出达到长度限制 × 3/);
    assert.match(panel.innerHTML, /思考耗尽.*关闭思考/);
    for (const detail of [{ contentType: 'refusal' }, { contentLength: 1 }, { reasoningTokenCount: 45 },
        { completionTokens: 0, reasoningTokenCount: 0 }, { finishReason: 'stop' }, { reasoningTokenCount: undefined }]) {
        renderDeepCleanComplete({ ...summary, recentAiFailures: [{ ...failure, ...detail }] });
        assert.doesNotMatch(content.html, /思考耗尽/);
    }
});

test('observed reasoning with a truncated partial answer suggests adjusting the batch without claiming exhaustion', t => {
    const { content } = installResultDiagnostics(t);
    const failure = { reason: 'output_truncated', finishReason: 'length', contentType: 'text',
        contentLength: 7, completionTokens: 80, reasoningTokenCount: 49 };
    const summary = { hasFailures: true, aiFailureCounts: { output_truncated: 1 }, recentAiFailures: [failure] };
    renderDeepCleanComplete(summary);
    assert.match(content.html, /思考.*减小.*思考强度/);
    assert.doesNotMatch(content.html, /思考耗尽/);
    for (const detail of [{ reasoningTokenCount: 0 }, { reasoningTokenCount: undefined }, { finishReason: 'stop' }]) {
        renderDeepCleanComplete({ ...summary, recentAiFailures: [{ ...failure, ...detail }] });
        assert.doesNotMatch(content.html, /思考强度/);
    }
});

test('mixed filter and HTTP 400 reports explain independent causes and do not infer a token limit', t => {
    const { content, panel } = installResultDiagnostics(t);
    const summary = { aiFailedItemCount: 2, failedUnitCount: 0, failedItemCount: 0, appliedItemCount: 1,
        aiFailureCounts: { http_400: 1, content_filtered: 1 },
        recentAiFailures: [
            { reason: 'content_filtered', finishReason: 'content_filter', contentType: 'text', contentLength: 13 },
            { reason: 'http_400', promptLength: 40000 },
        ] };
    renderDeepCleanComplete(summary);
    renderDiagnostics({ latestFailure: { terminalStage: 'complete', summary } });
    for (const html of [content.html, panel.innerHTML]) {
        assert.match(html, /接口.*过滤.*未采用/u);
        assert.match(html, /HTTP 400.*原因.*参数.*上下文/u);
        assert.doesNotMatch(html, /思考耗尽|超过上下文|>保存失败<|请检查 AI 配置和服务状态/u);
    }
    for (const [badRequestKind, hint] of [
        ['context_limit', /超过上下文.*保守/u], ['parameter', /参数.*高级/u],
        ['content_policy', /内容政策/u], ['private', /具体原因/u],
    ]) {
        summary.recentAiFailures = [{ reason: 'http_400', badRequestKind }];
        renderDeepCleanComplete(summary);
        assert.match(content.html, hint);
        assert.doesNotMatch(content.html, /private/u);
    }
});

test('diagnostics combine missing slots and only enable failure export for failures', t => {
    const { panel } = installResultDiagnostics(t);
    renderDiagnostics({});
    assert.equal(panel.innerHTML.match(/暂无深度清理记录/gu)?.length, 1);
    assert.doesNotMatch(panel.innerHTML, /data-diagnostics-slot/u);
    assert.match(panel.innerHTML, /id="blai-diagnostics-clear-deep-clean"[^>]*disabled/u);
    renderDiagnostics({ lastSuccess: { outcome: 'success', endedAt: '2026-12-22T01:00:00Z' } });
    assert.match(panel.innerHTML, /<details[^>]*data-diagnostics-slot="lastSuccess"[^>]*>\s*<summary>[\s\S]*已完成/u);
    assert.match(panel.innerHTML, /id="blai-diagnostics-export-failures"[^>]*disabled/u);
    assert.doesNotMatch(panel.innerHTML, /id="blai-diagnostics-clear-deep-clean"[^>]*disabled/u);
    assert.doesNotMatch(panel.innerHTML, /上一次失败|最近一次失败/u);
});

test('diagnostics distinguish write failures from AI failures without reclassifying older records', t => {
    const { panel } = installResultDiagnostics(t);
    renderDiagnostics({
        latestFailure: { mode: { processingMode: 'program-ai', thinkingMode: 'high', jsonMode: 'json_object' }, summary: {
            failedItemCount: 16, partialAiRequestCount: 1, failedAiRequestCount: 2, aiFailedItemCount: 3,
            totalAiRequestCount: 3, successfulAiRequestCount: 0, aiAttemptCount: 2,
            aiRecoveryCount: 1, aiRecoveredRequestCount: 0,
            aiRequestSettings: { configuredMaxTokens: 0, requestMaxTokens: 'unset', thinkingMode: 'max', jsonMode: 'prompt' },
            writeFailureCounts: { http_409: 1, conflict: 1 }, partialWriteUnitCount: 1,
            aiFailureCounts: { timeout: 1, http_429: 1, id_mismatch: 1 },
        } },
        previousFailure: { summary: { failedItemCount: 3, failedAiRequestCount: 1 } },
    });
    assert.match(panel.innerHTML, /需复核 16 项/);
    assert.match(panel.innerHTML, /id="blai-diagnostics-log-filter"[\s\S]*全部记录[\s\S]*需关注[\s\S]*保存相关/u);
    assert.match(panel.innerHTML, /AI 请求记录[\s\S]*每类保留最近 10 次请求.*刷新后清空/u);
    assert.match(panel.innerHTML, /id="blai-diagnostics-export-log"[^>]*>.*导出脱敏日志/);
    assert.match(panel.innerHTML, /id="blai-diagnostics-clear-log"[^>]*>.*清除日志/);
    assert.match(panel.innerHTML, /id="blai-ai-monitor-export"[^>]*>.*导出请求记录/);
    assert.match(panel.innerHTML, /id="blai-ai-monitor-source"[^>]*aria-label="AI 请求记录来源"/);
    assert.match(panel.innerHTML, /type="radio"[^>]*value="rewrite"[^>]*>\s*<span>日常改写/);
    assert.match(panel.innerHTML, /type="radio"[^>]*value="deep-clean"[^>]*>\s*<span>深度清理/u);
    assert.match(panel.innerHTML, /id="blai-diagnostics-deep-clean-title"[^>]*>.*深度清理记录/u);
    assert.match(panel.innerHTML, /data-diagnostics-slot="latestFailure"[\s\S]*查看安全 JSON/u);
    assert.doesNotMatch(panel.innerHTML, /id="blai-diagnostics-export-failures"[^>]*disabled/u);
    assert.match(panel.innerHTML, /导出文件.*聊天正文.*分享/);
    assert.match(panel.innerHTML, /id="blai-ai-monitor-clear"[^>]*>.*清除请求记录/);
    assert.match(panel.innerHTML, /id="blai-diagnostics-export-failures"[^>]*>.*导出异常记录/);
    assert.match(panel.innerHTML, /计划请求组数<\/dt><dd>3/);
    assert.match(panel.innerHTML, /设置的 Max Tokens<\/dt><dd>0/);
    assert.match(panel.innerHTML, /请求返回格式<\/dt><dd>提示词约束 JSON/u);
    assert.match(panel.innerHTML, /设置的返回格式<\/dt><dd>接口约束 JSON/u);
    assert.match(panel.innerHTML, /设置的思考模式<\/dt><dd>高/u);
    assert.match(panel.innerHTML, /请求 max_tokens<\/dt><dd>未指定/);
    assert.match(panel.innerHTML, /请求思考模式<\/dt><dd>最高/);
    assert.equal(panel.innerHTML.match(/请求 max_tokens/g)?.length, 1);
    assert.match(panel.innerHTML, /尝试调用次数<\/dt><dd>2/);
    assert.equal(panel.innerHTML.match(/额外重试次数<\/dt><dd>1/g)?.length, 1);
    assert.equal(panel.innerHTML.match(/重试成功组数<\/dt><dd>0/g)?.length, 1);
    assert.match(panel.innerHTML, /成功组数<\/dt><dd>0/);
    assert.match(panel.innerHTML, /保存异常原因.*HTTP 409.*1.*内容冲突.*1/);
    assert.match(panel.innerHTML, /部分写入需复核.*<\/dt><dd>1/);
    assert.match(panel.innerHTML, /部分成功组数<\/dt><dd>1/);
    assert.match(panel.innerHTML, /改写失败<\/dt><dd>3/);
    assert.match(panel.innerHTML, /AI 异常原因.*超时.*1.*HTTP 429.*1.*ID 不匹配.*1/);
    assert.match(panel.innerHTML, /<dt>失败项<\/dt><dd>3/);
});

test('records sort across slots by end time, preserve JSON targets and separate saved edits from AI errors', t => {
    const { panel } = installResultDiagnostics(t);
    const latestFailure = {
        outcome: 'failure', failureCode: 'completed_with_failures', terminalStage: 'complete',
        endedAt: '2026-04-01T21:00:00.000Z', durationMs: 15320,
        mode: { processingMode: 'program-ai', aiBatchMode: 'stable', messageAiScope: 'body' },
        resources: { chatBranches: 1 },
        summary: { appliedItemCount: 2, retainedOriginalItemCount: 1, failedItemCount: 0, failedUnitCount: 0,
            aiFailedItemCount: 2, aiFailedAppliedItemCount: 1, aiFailedOriginalItemCount: 1, aiFailedReviewItemCount: 0,
            partialAiRequestCount: 1, totalAiRequestCount: 1, aiFailureCounts: { http_429: 1 } },
    };
    renderDiagnostics({ latestFailure,
        previousFailure: { endedAt: 'bad-date', summary: { failedItemCount: 8, failedAiRequestCount: 1 } },
        lastSuccess: { outcome: 'success', endedAt: '2026-04-03T01:00:00.000Z',
            summary: { appliedItemCount: 1, failedItemCount: 0, aiFailedItemCount: 0, aiRecoveredRequestCount: 1,
                aiFailureCounts: { timeout: 2 }, failedAiRequestCount: 0, partialAiRequestCount: 0 } },
    });
    const [, normal, saved, old] = panel.innerHTML.split('data-diagnostics-slot="');
    assert.match(normal, /^lastSuccess"[\s\S]*正常完成[\s\S]*重试后已恢复[\s\S]*data-diagnostics-expand="lastSuccess"/u);
    assert.doesNotMatch(normal, /AI 改写异常|处理建议/u);
    assert.match(saved, /^latestFailure"[\s\S]*已完成，AI 改写异常[\s\S]*\d\d-\d\d \d\d:\d\d[\s\S]*已保存 2 项[\s\S]*保持原文 1 项[\s\S]*需复核 0 项[\s\S]*<\/summary>/u);
    assert.match(saved, /15\.3 秒[\s\S]*程序 \+ AI[\s\S]*仅正文标签内[\s\S]*稳定/u);
    assert.match(saved, /HTTP 429[\s\S]*限流/u);
    assert.match(saved, /2 项 AI 改写失败，其中 1 项已保存其他修改/u);
    assert.equal(saved.match(/已保存 2 项/gu)?.length, 1);
    assert.doesNotMatch(saved, /已保存<\/dt><dd>2 项/u);
    assert.match(saved, /处理建议[\s\S]*处理模式/u);
    assert.match(saved, /扫描与处理范围[\s\S]*AI 处理明细[\s\S]*已保存其他修改<\/dt><dd>1 项[\s\S]*请求与重试详情[\s\S]*技术详情[\s\S]*data-diagnostics-expand="latestFailure"/u);
    assert.doesNotMatch(saved, /保存失败|最近一次失败|<details[^>]* open/u);
    assert.match(old, /^previousFailure"[\s\S]*时间未记录[\s\S]*旧版记录未区分/u);
    assert.doesNotMatch(old, /bad-date|undefined|NaN|保存失败|已保存 0 项|需复核 8 项/u);
    assert.match(old, /不含聊天正文、资源名称和模型名称[\s\S]*清除本地记录/u);
});

test('only explicit rejections can say save failed, unknown or partial writes require inspection', t => {
    const { panel } = installResultDiagnostics(t);
    function render(extra) {
        renderDiagnostics({ latestFailure: { outcome: 'failure', terminalStage: 'complete',
            mode: { processingMode: 'program', programApplyPolicy: 'direct', messageAiScope: 'body' },
            summary: { appliedItemCount: 0, failedItemCount: 2, failedUnitCount: 1, partialWriteUnitCount: 0,
                writeFailureCounts: { conflict: 1 }, ...extra } } });
        return panel.innerHTML.split('data-diagnostics-slot="')[1];
    }
    const failed = render({});
    assert.match(failed, /保存失败[\s\S]*内容冲突[\s\S]*重新扫描/u);
    assert.match(failed, /仅程序 · 直接应用/u);
    assert.doesNotMatch(failed, /AI 处理明细|请求与重试详情|仅正文标签内/u);
    for (const details of [{ partialWriteUnitCount: 1 }, { partialWriteUnitCount: undefined },
        { writeFailureCounts: { unconfirmed: 1 } }, { appliedItemCount: 1 }, { failedUnitCount: 2 }]) {
        const review = render(details);
        assert.match(review, /已完成，需复核[\s\S]*核对/u);
        assert.doesNotMatch(review, /保存失败/u);
    }
    const partial = render({ partialWriteUnitCount: 1, writeFailureCounts: { verification_failed: 1 } });
    assert.match(partial, /可能已写入.*不要重复应用/u);
    assert.match(render({ failedItemCount: 0, failedUnitCount: 0, retainedOriginalItemCount: 2, writeFailureCounts: {} }), /保持原文 2 项/u);
});

test('stops, interruptions, unchanged results and AI advice reflect the available receipts', t => {
    const { panel } = installResultDiagnostics(t);
    function display(record) {
        renderDiagnostics({ [record.outcome === 'success' ? 'lastSuccess' : 'latestFailure']: record });
        return panel.innerHTML.split('data-diagnostics-slot="')[1];
    }
    const counts = { appliedItemCount: 1, failedItemCount: 0, unconfirmedItemCount: 2, failedUnitCount: 0 };
    const stopped = display({ terminalStage: 'stopped', summary: counts });
    assert.match(stopped, /已停止[\s\S]*已保存 1 项[\s\S]*未确认 2 项/u);
    assert.doesNotMatch(stopped, /保持原文|保存失败|未完成组数/u);
    const stoppedAi = display({ terminalStage: 'stopped', summary: {
        ...counts, totalAiRequestCount: 4, successfulAiRequestCount: 1, failedAiRequestCount: 1,
        unfinishedAiRequestCount: 2, aiAttemptCount: 3,
    } });
    assert.match(stoppedAi, /未完成组数<\/dt><dd>2 组[\s\S]*尝试调用次数<\/dt><dd>3 次/u);
    assert.match(stoppedAi, /未完成.*未发出.*中止/u);
    assert.match(display({ terminalStage: 'review-apply', summary: counts }), /执行中断[\s\S]*未确认 2 项[\s\S]*核对/u);
    assert.match(display({ terminalStage: 'scan' }), /执行中断[\s\S]*扫描/u);
    const review = display({ outcome: 'failure', terminalStage: 'complete', summary: {
        aiFailedItemCount: 3, aiFailedReviewItemCount: 1, aiFailedAppliedItemCount: 2,
        appliedItemCount: 2, failedItemCount: 1, partialWriteUnitCount: 1, writeFailureCounts: { conflict: 1 },
        aiFailureCounts: { http_403: 1 },
    } });
    assert.match(review, /已完成，需复核[\s\S]*不要重复应用[\s\S]*API Key[\s\S]*AI 改写失败后的保存结果[\s\S]*需复核<\/dt><dd>1 项/u);
    assert.doesNotMatch(review, /保存失败|重新扫描/u);
    const oldStop = display({ terminalStage: 'stopped', summary: { appliedItemCount: 1, failedItemCount: 0 } });
    assert.doesNotMatch(oldStop, /未确认 0 项|保持原文|保存失败/u);
    const unsent = display({ outcome: 'success', summary: { appliedItemCount: 2, failedItemCount: 0,
        aiFailedItemCount: 0, oversizedAiItemCount: 2, aiAttemptCount: 0, totalAiRequestCount: 0 } });
    assert.match(unsent, /正常完成[\s\S]*超长跳过<\/dt><dd>2 项/u);
    assert.doesNotMatch(unsent, /AI 改写异常|保存失败/u);
    assert.match(display({ outcome: 'success', summary: { appliedItemCount: 0, retainedOriginalItemCount: 3,
        failedItemCount: 0, failedUnitCount: 0 } }), /无需修改/u);
    for (const [reason, hint] of [['http_401', /API Key.*权限/u], ['auth_blocked', /API Key/u],
        ['timeout', /请求规模.*超时/u], ['output_truncated', /请求规模.*输出上限/u], ['invalid_json', /格式/u]]) {
        const html = display({ terminalStage: 'complete', summary: { aiFailedItemCount: 1, aiFailureCounts: { [reason]: 1 } } });
        assert.match(html, /保存结果未记录/u);
        assert.match(html.split('处理建议')[1], hint);
        assert.doesNotMatch(html, /思考耗尽|保存失败/u);
    }
});

test('a first pending Deep Clean request selects the correct source without mounting panel help', t => {
    const { handlers, panel } = installResultDiagnostics(t);
    t.after(() => clearAiCommunicationRecords('deep-clean'));
    const finish = beginAiCommunication('{}', 'fixture', 'deep-clean');
    renderDiagnostics();
    assert.match(panel.innerHTML, /id="blai-ai-monitor-deep"[^>]* checked/u);
    finish();
    bindDiagnosticsEvents();
    bindDiagnosticsEvents();
    assert.doesNotMatch([...handlers.keys()].join(' '), /blai-diagnostics-\S+-help/u);
    assert.doesNotMatch(panel.innerHTML, /blai-inline-help|fa-(?:circle-)?question|blai-diagnostics-[\w-]+-help/u);
    assert.match(panel.innerHTML, /复制和导出全部脱敏日志，不含提示词和聊天正文/u);
    assert.match(panel.innerHTML, /仅操作当前来源。导出文件可能包含提示词、聊天正文和 AI 回复/u);
});

test('diagnostics show retention limits up front and keep the model warning with local JSON', t => {
    const { panel } = installResultDiagnostics(t);
    for (const slots of [{}, { lastSuccess: { summary: {} } }]) {
        renderDiagnostics(slots);
        const html = panel.innerHTML;
        assert.doesNotMatch(html, /blai-inline-help|fa-(?:circle-)?question/u);
        assert.match(html, /本机最多保留 1 次正常、2 次异常\s*<\/span>/u);
        assert.match(html, /仅导出最近两次异常记录，不含聊天正文、资源名称和模型名称/u);
        if (slots.lastSuccess) {
            assert.match(html, /技术详情[\s\S]*可能包含模型名称[\s\S]*查看安全 JSON/u);
        } else {
            assert.doesNotMatch(html, /可能包含模型名称/u);
        }
    }
});

test('local JSON follows the displayed record across storage rotation and clears it on collapse', t => {
    const { register, handlers } = installResultDiagnostics(t);
    const record = { schemaVersion: 1, outcome: 'failure', mode: { model: 'local-model' }, body: '<private>' };
    const store = { schemaVersion: 1, recentFailures: [record, { ...record, durationMs: 550 }] };
    t.after(installGlobals({ localStorage: { getItem: key => key === deepCleanDiagnosticsStorageKey ? JSON.stringify(store) : null } }));
    const button = register('#json-toggle', 'button');
    button.setAttribute('data-diagnostics-expand', 'previousFailure');
    const output = register('#json-output', 'pre');
    output.setAttribute('data-diagnostics-json', 'previousFailure');
    bindDiagnosticsEvents();
    renderDiagnostics(getDeepCleanDiagnosticSlots());
    store.recentFailures = [{ ...record, durationMs: 990 }, { ...record, durationMs: 880 }];
    const toggle = () => handlers.get('click:[data-diagnostics-expand]').call(button);
    toggle();
    assert.equal(JSON.parse(output.textContent).durationMs, 550);
    assert.match(output.textContent, /local-model/u);
    assert.doesNotMatch(output.textContent, /private/u);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    toggle();
    assert.equal(output.textContent, '');
    assert.equal(output.hidden, true);
    assert.equal(button.textContent, '查看安全 JSON');
    renderDiagnostics(getDeepCleanDiagnosticSlots());
    toggle();
    assert.equal(JSON.parse(output.textContent).durationMs, 880);
});
