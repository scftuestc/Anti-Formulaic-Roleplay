// Progress and batch summaries reuse the current run's frozen presentation data.
import { deepCleanRuntimeState } from './state.js';
import { deepCleanReviewIdentity, deepCleanSafeHtml, formatDeepCleanError, setDeepCleanWorkspaceHeader } from './workspaceView.js';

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

function patchDeepCleanProgressView(key, { detail, stageDetail = detail, progress, batchIndexes = [] }) {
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

export function renderDeepCleanScanProgress(progress = {}) {
    const stage = deepCleanScanStageLabels[progress.stage] || '准备资源';
    const measuredProgress = deepCleanMeasuredProgress(progress);
    const detail = measuredProgress
        ? `${measuredProgress.current.toLocaleString('zh-CN')} / ${measuredProgress.total.toLocaleString('zh-CN')} · ${measuredProgress.percent}%`
        : '进行中';
    const stageOrder = ['prepare', 'read', 'analyze', 'summarize'];
    const activeIndex = Math.max(stageOrder.indexOf(progress.stage), 0);
    const stages = stageOrder.map((stageName, index) => ({
        label: deepCleanScanStageLabels[stageName],
        state: index < activeIndex ? 'complete' : (index === activeIndex ? 'active' : 'pending'),
    }));
    const frozenRun = deepCleanRuntimeState.deepCleanSelection?.run;
    const frozenItems = frozenRun?.contentItems || [];
    const viewKey = `scan:${deepCleanPresentationId(deepCleanRuntimeState.deepCleanSelection)}:${progress.stage || 'prepare'}`;
    if (patchDeepCleanProgressView(viewKey, {
        detail, progress: measuredProgress,
    })) return;
    const summary = deepCleanScanSummary(frozenItems);
    setDeepCleanWorkspaceHeader('深度清理 · 扫描', '深度清理进行中', '扫描冻结资源；不会写入正式数据。');
    $('#blai-deep-clean-content').attr('data-deep-clean-progress-key', viewKey).html(`
        <div class="blai-deep-clean-processing" aria-label="深度清理扫描进度">
            <main class="blai-deep-clean-processing-main">
                <div class="blai-deep-clean-processing-intro">
                    <h3>深度清理进行中</h3>
                    <p>正在读取并分析本次选择的真实内容项。</p>
                </div>
                <ol class="blai-deep-clean-pipeline">
                    ${stages.map((entry, index) => `
                        <li class="is-${entry.state}">
                            <span class="blai-deep-clean-pipeline-marker">${entry.state === 'complete' ? '<i class="fas fa-check" aria-hidden="true"></i>' : ''}</span>
                            <div>
                                <strong>${deepCleanSafeHtml(entry.label)}</strong>
                                ${index === activeIndex ? `
                                    <span data-deep-clean-progress-stage="">${deepCleanSafeHtml(detail)}</span>
                                    ${measuredProgress ? `<progress class="is-determinate" data-deep-clean-progress-value="" value="${measuredProgress.current}" max="${measuredProgress.total}" aria-label="${deepCleanSafeHtml(stage)}"></progress>` : ''}
                                ` : ''}
                            </div>
                        </li>
                    `).join('')}
                </ol>
                <button id="blai-deep-clean-stop" class="blai-deep-clean-secondary-action" type="button">停止处理</button>
            </main>
            ${deepCleanBatchSummaryHtml({
        title: '扫描摘要',
        itemCount: summary.itemCount,
        sourceCharacterCount: summary.sourceCharacterCount,
        emptyText: progress.stage === 'read' ? '正在读取内容项。' : '建立审核批次后显示具体内容。',
        showContents: false,
    })}
        </div>
    `);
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

function deepCleanBatchProgressText(progress = {}) {
    return `${Number(progress.sourceCharacterCount || 0).toLocaleString('zh-CN')} 字符 · ${Number(progress.itemCount) || 0} 个内容项`;
}

function deepCleanFrozenContentItems() {
    return deepCleanRuntimeState.deepCleanSelection?.run?.contentItems || [];
}

function deepCleanBatchSummaryBodyHtml({ title, itemIndexes, itemCount, sourceCharacterCount, status, emptyText, showContents = true }) {
    const contentItems = deepCleanFrozenContentItems();
    const indexes = Array.isArray(itemIndexes) ? itemIndexes : [];
    const count = Number(itemCount) || indexes.length;
    let identities = [];
    if (showContents && contentItems.length > 0) {
        let identitiesByBatch = deepCleanBatchIdentities.get(contentItems);
        if (!identitiesByBatch) {
            identitiesByBatch = new Map();
            deepCleanBatchIdentities.set(contentItems, identitiesByBatch);
        }
        const batchKey = JSON.stringify(indexes);
        if (!identitiesByBatch.has(batchKey)) {
            identitiesByBatch.set(batchKey, indexes.map((itemIndex) => contentItems[itemIndex])
                .filter(Boolean)
                .map((item) => deepCleanSafeHtml(deepCleanReviewIdentity(item))));
        }
        identities = identitiesByBatch.get(batchKey);
    }
    return `
        <header class="blai-deep-clean-batch-head"><h3>${deepCleanSafeHtml(title)}</h3></header>
        <div class="blai-deep-clean-batch-body">
            ${count ? `
                <div class="blai-deep-clean-batch-metrics">
                    <span><strong>${Number(sourceCharacterCount || 0).toLocaleString('zh-CN')}</strong> 字符</span>
                    <i aria-hidden="true">·</i>
                    <span><strong>${count}</strong> 个内容项</span>
                </div>
            ` : ''}
            ${status ? `<p class="blai-deep-clean-batch-status"><span aria-hidden="true"></span>${deepCleanSafeHtml(status)}</p>` : ''}
            ${identities.length ? `
                <div class="blai-deep-clean-batch-contents">
                    <h4>内容</h4>
                    <ul>${identities.map((identity) => `<li>${identity}</li>`).join('')}</ul>
                </div>
            ` : `<p class="blai-deep-clean-batch-empty">${deepCleanSafeHtml(emptyText || '没有后续审核批次。')}</p>`}
        </div>
    `;
}

function deepCleanBatchSummaryHtml(options = {}) {
    return `<aside class="blai-deep-clean-batch-summary" data-deep-clean-batch-summary data-deep-clean-batch-key="${deepCleanSafeHtml(JSON.stringify(options.itemIndexes || []))}">${deepCleanBatchSummaryBodyHtml(options)}</aside>`;
}

export function deepCleanLookaheadHtml(progress = null) {
    if (!progress) return deepCleanBatchSummaryBodyHtml({ title: '下一批', emptyText: '没有后续审核批次。' });
    return deepCleanBatchSummaryBodyHtml({
        title: '下一批',
        itemIndexes: progress.itemIndexes,
        sourceCharacterCount: progress.sourceCharacterCount,
        status: progress.error ? formatDeepCleanError(progress.error) : deepCleanBatchStageText(progress),
        emptyText: progress.stage === 'waiting' ? '正在确定下一批内容。' : '当前没有可显示的批次内容。',
    });
}

export function renderDeepCleanBatchProgress(progress = {}) {
    const input = deepCleanRuntimeState.deepCleanSelection?.run?.input;
    const includeAi = input?.processingMode === 'program-ai';
    const directProgramApply = input?.processingMode === 'program' && input?.programApplyPolicy === 'direct';
    const stage = directProgramApply && progress.stage === 'proposed-ready'
        ? '准备直接应用'
        : deepCleanBatchStageText(progress);
    const measuredProgress = deepCleanMeasuredProgress(progress);
    const completedBatchText = directProgramApply
        ? ` · 已完成 ${Number(progress.completedBatchCount) || 0} 批`
        : '';
    const pipeline = directProgramApply
        ? [
            { id: 'program-processing', label: '程序处理' },
            { id: 'proposed-ready', label: '准备直接应用' },
            { id: 'direct-applying', label: '直接应用' },
            { id: 'batch-applied', label: '批次已应用' },
        ]
        : [
            { id: 'program-processing', label: '程序处理' },
            ...(includeAi ? [
            { id: 'ai-planning', label: 'AI 规划' },
            { id: 'ai-processing', label: '等待 AI 返回' },
            ] : []),
            { id: 'proposed-ready', label: '准备审核' },
        ];
    const activeIndex = Math.max(pipeline.findIndex((entry) => (
        entry.id === (progress.stage === 'batch-partial' || progress.stage === 'batch-failed'
            ? 'batch-applied'
            : progress.stage)
    )), 0);
    setDeepCleanWorkspaceHeader(
        '深度清理 · 处理中',
        '深度清理进行中',
        directProgramApply
            ? '按冻结后受影响内容项的原始顺序处理并直接应用当前批次。'
            : '按冻结后受影响内容项的原始顺序处理当前审核批次。',
    );
    $('#blai-deep-clean-live').text(`${stage}：${deepCleanBatchProgressText(progress)}${completedBatchText}`);
    const measuredDetail = measuredProgress
        ? `${stage} · ${measuredProgress.current.toLocaleString('zh-CN')} / ${measuredProgress.total.toLocaleString('zh-CN')} · ${measuredProgress.percent}%`
        : stage;
    const batchIndexes = Array.isArray(progress.itemIndexes) ? progress.itemIndexes : [];
    const viewKey = `batch:${deepCleanPresentationId(deepCleanRuntimeState.deepCleanSelection)}:${directProgramApply}:${includeAi}:${progress.stage || 'processing'}`;
    if (patchDeepCleanProgressView(viewKey, {
        detail: deepCleanBatchProgressText(progress) + completedBatchText,
        stageDetail: measuredDetail,
        progress: measuredProgress, batchIndexes,
    })) return;
    $('#blai-deep-clean-content').attr('data-deep-clean-progress-key', viewKey).html(`
        <div class="blai-deep-clean-processing" aria-label="${directProgramApply ? '深度清理直接应用批次处理进度' : '深度清理审核批次处理进度'}">
            <main class="blai-deep-clean-processing-main">
                <div class="blai-deep-clean-processing-intro">
                    <h3>${directProgramApply ? '正在处理并直接应用' : '深度清理进行中'}</h3>
                    <p data-deep-clean-progress-detail="">${deepCleanSafeHtml(deepCleanBatchProgressText(progress) + completedBatchText)}</p>
                </div>
                <ol class="blai-deep-clean-pipeline">
                    ${pipeline.map((entry, index) => {
        const state = index < activeIndex ? 'complete' : (index === activeIndex ? 'active' : 'pending');
        return `
                            <li class="is-${state}">
                                <span class="blai-deep-clean-pipeline-marker">${state === 'complete' ? '<i class="fas fa-check" aria-hidden="true"></i>' : ''}</span>
                                <div>
                                    <strong>${deepCleanSafeHtml(entry.label)}</strong>
                                    ${state === 'active' ? `
                                        <span>${entry.id === 'ai-processing' ? '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i>' : ''}<span data-deep-clean-progress-stage="">${deepCleanSafeHtml(measuredProgress ? measuredDetail : stage)}</span></span>
                                        ${measuredProgress ? `<progress class="is-determinate" data-deep-clean-progress-value="" value="${measuredProgress.current}" max="${measuredProgress.total}" aria-label="${deepCleanSafeHtml(stage)}"></progress>` : ''}
                                    ` : ''}
                                </div>
                            </li>
                        `;
    }).join('')}
                </ol>
                <button id="blai-deep-clean-stop" class="blai-deep-clean-secondary-action" type="button">停止处理</button>
            </main>
            ${deepCleanBatchSummaryHtml({
        title: '批次摘要',
        itemIndexes: progress.itemIndexes,
        sourceCharacterCount: progress.sourceCharacterCount,
        status: stage,
        emptyText: '批次内容尚未报告。',
    })}
        </div>
    `);
}

export function renderDeepCleanLookaheadProgress(progress = null) {
    const target = $('#blai-deep-clean-lookahead');
    if (!target.length) return;
    const html = deepCleanLookaheadHtml(progress);
    if (target.html() !== html) target.html(html);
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
        : '正在准备正式持久化单元';
    const session = deepCleanRuntimeState.deepCleanSelection?.currentReviewSession;
    const batch = session?.processedRun?.reviewBatch || {};
    const batchIndexes = Array.isArray(batch.itemIndexes) ? batch.itemIndexes : [];
    const viewKey = `apply:${deepCleanPresentationId(session)}`;
    if (patchDeepCleanProgressView(viewKey, {
        detail, stageDetail: `${completed} / ${total}`,
        progress: deepCleanMeasuredProgress({ current: completed, total }), batchIndexes,
    })) return;
    setDeepCleanWorkspaceHeader('深度清理 · 正式应用', '正在正式应用', '进度按已完成的真实持久化单元计算。');
    $('#blai-deep-clean-content').attr('data-deep-clean-progress-key', viewKey).html(`
        <div class="blai-deep-clean-processing" aria-label="深度清理正式应用进度">
            <main class="blai-deep-clean-processing-main">
                <div class="blai-deep-clean-processing-intro"><h3>正式应用</h3><p data-deep-clean-progress-detail="">${deepCleanSafeHtml(detail)}</p></div>
                <ol class="blai-deep-clean-pipeline"><li class="is-active"><span class="blai-deep-clean-pipeline-marker"></span><div><strong>正在持久化审核决定</strong><span data-deep-clean-progress-stage="">${completed} / ${total}</span>${total > 0 ? `<progress class="is-determinate" data-deep-clean-progress-value="" value="${completed}" max="${total}" aria-label="正式应用进度"></progress>` : ''}</div></li></ol>
                <button id="blai-deep-clean-stop" class="blai-deep-clean-secondary-action" type="button">停止处理</button>
            </main>
            ${deepCleanBatchSummaryHtml({ title: '当前批', itemIndexes: batch.itemIndexes, sourceCharacterCount: batch.sourceCharacterCount, status: '正在应用审核决定', emptyText: '没有可显示的内容项。' })}
        </div>
    `);
}
