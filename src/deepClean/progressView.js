// Progress and batch summaries reuse the current run's frozen presentation data.
import { deepCleanRuntimeState } from './state.js';
import { deepCleanBatchIdentity, deepCleanSafeHtml, deepCleanWideLayout, formatDeepCleanError, setDeepCleanRunningHeader } from './workspaceView.js';

const deepCleanScanStageLabels = {
    prepare: '准备资源',
    read: '读取内容',
    analyze: '分析规则',
    summarize: '汇总结果',
};

function deepCleanMeasuredProgress(progress = {}) {
    const current = Number(progress.current ?? progress.completed);
    const total = Number(progress.total ?? progress.planned);
    if (!Number.isFinite(current) || !Number.isFinite(total) || current < 0 || total <= 0 || current > total) return null;
    return { current, total, percent: Math.round((current / total) * 100) };
}

function patchDeepCleanProgressView(key, { detail, stageDetail, progress, batchIndexes = [] }) {
    const content = $('#blai-deep-clean-content');
    if (content.attr('data-deep-clean-progress-key') !== key) return false;
    const detailElement = content.find('[data-deep-clean-progress-detail]');
    const stageElement = content.find('[data-deep-clean-progress-stage]');
    const progressElement = content.find('[data-deep-clean-progress-value]');
    const summaryElement = content.find('[data-deep-clean-batch-summary]');
    if (detailElement.length !== 1 || stageElement.length !== 1 || summaryElement.length !== 1
        || progressElement.length !== (progress ? 1 : 0)
        || summaryElement.attr('data-deep-clean-batch-key') !== JSON.stringify(batchIndexes)) return false;
    detailElement.text(detail);
    stageElement.text(stageDetail);
    progressElement.attr('value', progress?.current ?? 0).attr('max', progress?.total ?? 0);
    return true;
}

const deepCleanPresentationIds = new WeakMap();
const deepCleanScanSummaries = new WeakMap();
const deepCleanBatchIdentities = new WeakMap();
let nextDeepCleanPresentationId = 1;

function deepCleanPresentationId(value) {
    if (!value || typeof value !== 'object') return 'none';
    if (!deepCleanPresentationIds.has(value)) deepCleanPresentationIds.set(value, nextDeepCleanPresentationId++);
    return deepCleanPresentationIds.get(value);
}

function deepCleanScanSummary(contentItems) {
    if (!deepCleanScanSummaries.has(contentItems)) {
        deepCleanScanSummaries.set(contentItems, {
            itemCount: contentItems.length,
            sourceCharacterCount: contentItems.reduce((total, item) => total + String(item.originalText || '').length, 0),
        });
    }
    return deepCleanScanSummaries.get(contentItems);
}

function progressCount(progress) {
    return progress ? `${progress.current.toLocaleString('zh-CN')} / ${progress.total.toLocaleString('zh-CN')}` : '';
}

function renderProgress({ key, label, title, mode, stages, active, progress, detail, note, summary }) {
    const stageDetail = progress ? `${progress.percent}%` : '进行中';
    $('#blai-deep-clean-live').text(`${stages[active]} · ${detail || stageDetail}`);
    if (patchDeepCleanProgressView(key, {
        detail, stageDetail, progress, batchIndexes: summary.itemIndexes,
    })) return;
    setDeepCleanRunningHeader();
    const steps = stages.map((name, index) => {
        const done = index < active;
        const current = index === active;
        const state = done ? 'complete' : (current ? 'active' : 'pending');
        return `<li class="is-${state}" ${current ? 'aria-current="step"' : ''}>
            <span class="blai-deep-clean-pipeline-marker" aria-hidden="true">${done ? '<i class="fas fa-check"></i>' : (current ? '' : index + 1)}</span>
            <div>
                <strong>${deepCleanSafeHtml(name)}</strong>
                ${current ? `
                    <span data-deep-clean-progress-stage="">${stageDetail}</span>
                    ${progress ? `<progress data-deep-clean-progress-value="" value="${progress.current}" max="${progress.total}" aria-label="${deepCleanSafeHtml(name)}"></progress>` : ''}
                    <span data-deep-clean-progress-detail="">${deepCleanSafeHtml(detail)}</span>
                ` : `<span>${done ? '已完成' : '待开始'}</span>`}
            </div>
        </li>`;
    }).join('');
    $('#blai-deep-clean-content').attr('data-deep-clean-progress-key', key).html(`
        <div class="blai-deep-clean-page blai-deep-clean-processing" aria-label="${label}">
            <main class="blai-deep-clean-panel blai-deep-clean-processing-main">
                <header class="blai-deep-clean-panel-head">
                    <h2><i class="fas fa-list-check" aria-hidden="true"></i>${title}</h2>
                    <p>${mode}</p>
                </header>
                <ol class="blai-deep-clean-pipeline">${steps}</ol>
                <p class="blai-deep-clean-note"><i class="fas fa-shield-halved" aria-hidden="true"></i>${note}</p>
            </main>
            <aside class="blai-deep-clean-panel blai-deep-clean-batch-summary" data-deep-clean-batch-summary data-deep-clean-batch-key="${deepCleanSafeHtml(JSON.stringify(summary.itemIndexes || []))}">
                ${deepCleanBatchSummaryBodyHtml(summary)}
            </aside>
        </div>
    `);
}

export function renderDeepCleanScanProgress(progress = {}) {
    const selection = deepCleanRuntimeState.deepCleanSelection;
    const measured = deepCleanMeasuredProgress(progress);
    renderProgress({
        key: `scan:${deepCleanPresentationId(selection)}:${progress.stage || 'prepare'}`,
        label: '深度清理扫描进度', title: '扫描进度', mode: '只读扫描',
        stages: Object.values(deepCleanScanStageLabels),
        active: Math.max(Object.keys(deepCleanScanStageLabels).indexOf(progress.stage), 0),
        progress: measured, detail: progressCount(measured),
        note: '扫描不会写入数据。完成后请核对扫描结果。',
        summary: {
            title: '扫描摘要',
            ...deepCleanScanSummary(selection?.run?.contentItems || []),
            emptyText: progress.stage === 'read' ? '正在读取内容项。' : '建立批次后显示具体内容。',
        },
    });
}

const deepCleanBatchStageLabels = {
    waiting: '等待开始',
    'program-processing': '程序处理',
    'ai-planning': 'AI 规划',
    'ai-processing': '等待 AI 返回',
    'proposed-ready': '准备审核',
    'direct-applying': '直接应用',
    'batch-applied': '批次已应用',
    'batch-partial': '批次部分失败',
    'batch-failed': '批次应用失败',
    prepared: '已就绪',
    failed: '下一批处理失败',
};

function deepCleanBatchStageText(progress) {
    if (progress.rateLimitWaitMs > 0) return `AI 请求限流，等待约 ${Math.ceil(progress.rateLimitWaitMs / 1000)} 秒`;
    return deepCleanBatchStageLabels[progress.stage] || progress.stage || '处理中';
}

// Collapse only adjacent messages from the same branch. Never reorder frozen items.
function batchContents(items, indexes, limit) {
    if (!items.length || !indexes.length) return '';
    let cache = deepCleanBatchIdentities.get(items);
    if (!cache) {
        cache = new Map();
        deepCleanBatchIdentities.set(items, cache);
    }
    const key = limit + ':' + JSON.stringify(indexes);
    if (cache.has(key)) return cache.get(key);
    const groups = [];
    for (const index of indexes) {
        const item = items[index];
        if (!item) continue;
        const { heading, icon, text } = deepCleanBatchIdentity(item);
        const owner = item.locator?.characterKey;
        const branch = item.locator?.chatId;
        let group = groups.at(-1);
        if (!group || group.heading !== heading || group.icon !== icon || group.owner !== owner || group.branch !== branch) {
            group = { heading, icon, owner, branch, rows: [] };
            groups.push(group);
        }
        group.rows.push(`<li>${deepCleanSafeHtml(text)}</li>`);
    }
    const html = groups.map(({ heading, icon, rows }) => `
        <div class="blai-deep-clean-batch-group">
            ${heading ? `<h3><i class="fas fa-${icon}" aria-hidden="true"></i>${deepCleanSafeHtml(heading)}<small>${rows.length} 项</small></h3>` : ''}
            <ul>${rows.slice(0, limit).join('')}</ul>
            ${rows.length > limit ? `<details class="blai-deep-clean-more">
                <summary><span>展开其余 ${rows.length - limit} 项</span><span>收起列表</span><i class="fas fa-chevron-down" aria-hidden="true"></i></summary>
                <ul>${rows.slice(limit).join('')}</ul>
            </details>` : ''}
        </div>`).join('');
    cache.set(key, html);
    return html;
}

function deepCleanBatchSummaryBodyHtml({ title, itemIndexes = [], itemCount, sourceCharacterCount, status, emptyText, ready, limit = 6 }) {
    const rows = batchContents(deepCleanRuntimeState.deepCleanSelection?.run?.contentItems || [], itemIndexes, limit);
    const count = Number(itemCount) || itemIndexes.length;
    const size = Number(sourceCharacterCount || 0).toLocaleString('zh-CN');
    const open = deepCleanWideLayout();
    return `<details class="blai-deep-clean-batch-body" ${open ? 'open' : ''}>
        <summary>
            <span class="blai-deep-clean-panel-head">
                <span><i class="fas fa-layer-group" aria-hidden="true"></i>${title}</span>
                ${status ? `<span class="blai-deep-clean-batch-status${ready ? ' is-ready' : ''}">${ready ? '<i class="fas fa-circle-check" aria-hidden="true"></i>' : ''}${deepCleanSafeHtml(status)}</span>` : ''}
                <i class="fas fa-chevron-down" aria-hidden="true"></i>
            </span>
            <small>${count ? `${count} 个内容项 · ${size} 字符` : emptyText}</small>
        </summary>
        ${count ? `<div class="blai-deep-clean-batch-metrics">
            <span><strong>${count}</strong>内容项</span><span><strong>${size}</strong>字符</span>
        </div>` : ''}
        ${rows || `<p class="blai-deep-clean-empty">${emptyText}</p>`}
    </details>`;
}

export function deepCleanLookaheadHtml(progress = null) {
    if (!progress) return deepCleanBatchSummaryBodyHtml({ title: '下一批', emptyText: '没有后续审核批次。' });
    return deepCleanBatchSummaryBodyHtml({
        title: '下一批', limit: 3, ready: progress.stage === 'prepared' && !progress.error,
        itemIndexes: progress.itemIndexes,
        sourceCharacterCount: progress.sourceCharacterCount,
        status: progress.error ? formatDeepCleanError(progress.error) : deepCleanBatchStageText(progress),
        emptyText: progress.stage === 'waiting' ? '正在确定下一批内容。' : '当前没有可显示的批次内容。',
    });
}

export function renderDeepCleanBatchProgress(progress = {}) {
    const selection = deepCleanRuntimeState.deepCleanSelection;
    const input = selection?.run?.input;
    const ai = input?.processingMode === 'program-ai';
    const direct = input?.processingMode === 'program' && input.programApplyPolicy === 'direct';
    const result = ['batch-partial', 'batch-failed'].includes(progress.stage) ? progress.stage : 'batch-applied';
    const order = direct
        ? ['program-processing', 'proposed-ready', 'direct-applying', result]
        : ['program-processing', ...(ai ? ['ai-planning', 'ai-processing'] : []), 'proposed-ready'];
    const stages = order.map(id => direct && id === 'proposed-ready' ? '准备直接应用' : deepCleanBatchStageLabels[id]);
    const measured = deepCleanMeasuredProgress(progress);
    let detail = progressCount(measured);
    if (detail && progress.stage === 'ai-processing') detail = `已完成 ${detail} 组 AI 请求`;
    if (progress.rateLimitWaitMs > 0) detail = [deepCleanBatchStageText(progress), detail].filter(Boolean).join(' · ');
    if (direct) detail = [detail, `已完成 ${Number(progress.completedBatchCount) || 0} 批`].filter(Boolean).join(' · ');
    renderProgress({
        key: `batch:${deepCleanPresentationId(selection)}:${direct}:${ai}:${progress.stage}`,
        label: direct ? '深度清理直接应用批次处理进度' : '深度清理审核批次处理进度',
        title: '处理进度', mode: direct ? '正在处理并直接应用' : (ai ? '程序 + AI' : '仅程序'),
        stages, active: Math.max(0, order.indexOf(progress.stage)), progress: measured, detail,
        note: direct ? '按批直接保存。停止不会撤销已保存的修改。' : '本批尚未写入。处理完成后进入审核。',
        summary: {
            title: '批次摘要', itemIndexes: progress.itemIndexes, itemCount: progress.itemCount,
            sourceCharacterCount: progress.sourceCharacterCount, emptyText: '正在确定批次内容。',
        },
    });
}

const lookaheadMarkup = new WeakMap();

export function renderDeepCleanLookaheadProgress(progress = null) {
    const target = $('#blai-deep-clean-lookahead');
    if (!target.length) return;
    const html = deepCleanLookaheadHtml(progress);
    if (lookaheadMarkup.get(target[0]) === html) return;
    const open = target.find('.blai-deep-clean-batch-body').prop('open');
    target.html(html);
    if (open !== undefined) target.find('.blai-deep-clean-batch-body').prop('open', open);
    lookaheadMarkup.set(target[0], html);
}

function deepCleanApplyResourceTypeLabel(resourceType) {
    return {
        character: '角色',
        'chat-branch': '聊天分支',
        'persona-settings': 'User 设定',
        'world-book': '世界书',
    }[resourceType] || resourceType;
}

function deepCleanApplyStatusLabel(status) {
    return { applied: '已应用', failed: '失败' }[status] || status;
}

export function renderDeepCleanApplyProgress(progress = {}) {
    const completed = Number(progress.completed) || 0;
    const total = Number(progress.total) || 0;
    const detail = progress.resourceKey
        ? `${deepCleanApplyResourceTypeLabel(progress.resourceType)} · ${progress.resourceKey} · ${deepCleanApplyStatusLabel(progress.status)}`
        : '正在准备保存';
    const session = deepCleanRuntimeState.deepCleanSelection?.currentReviewSession;
    const batch = session?.processedRun?.reviewBatch || {};
    const measured = deepCleanMeasuredProgress({ current: completed, total });
    renderProgress({
        key: `apply:${deepCleanPresentationId(session)}`,
        label: '深度清理正式应用进度', title: '正式应用', mode: '按保存单元计数',
        stages: ['正在保存审核结果'], active: 0, progress: measured,
        detail: [progressCount(measured), detail].filter(Boolean).join(' · '),
        note: '停止后会等待当前保存返回，不会撤销已保存的修改。',
        summary: {
            title: '当前批', itemIndexes: batch.itemIndexes, sourceCharacterCount: batch.sourceCharacterCount,
            emptyText: '没有可显示的内容项。',
        },
    });
}
