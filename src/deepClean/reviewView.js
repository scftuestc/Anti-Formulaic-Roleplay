// Projects the current item, its editable differences and the next batch.
import { renderFullTextDiffBlocks } from '../diff/compare.js';
import { resolveDeepCleanFinalProposedText } from './aiProcessing.js';
import {
    getDeepCleanReviewEntry, getDeepCleanReviewPosition, resolveDeepCleanReviewedText, resolveDeepCleanReviewRunsText,
} from './review.js';
import { deepCleanReviewIdentity, deepCleanSafeHtml, setDeepCleanWorkspaceHeader } from './workspaceView.js';
import { deepCleanLookaheadHtml } from './progressView.js';

function deepCleanProtectionLabel(item = {}) {
    return item.protectionReason === 'mvu'
        ? '疑似 MVU'
        : (item.protectionReason === 'ejs' ? '疑似 EJS' : '');
}

function renderDeepCleanReviewDocument(entry) {
    const renderRuns = (runs) => (runs || []).map((run) => {
        const text = deepCleanSafeHtml(run.text);
        return run.source === 'manual' ? `<span class="blai-deep-clean-review-manual">${text}</span>` : text;
    }).join('');
    const operations = entry.blocks.flatMap((block, blockIndex) => {
        if (block.type === 'equal') {
            const text = resolveDeepCleanReviewRunsText(block.runs);
            return text === '' ? [] : [{ type: 'equal', text, runs: block.runs, blockIndex, atomic: true }];
        }
        const oldText = resolveDeepCleanReviewRunsText(block.oldRuns);
        const newText = resolveDeepCleanReviewRunsText(block.newRuns);
        return [
            { type: 'delete', text: oldText, runs: block.oldRuns, blockIndex, branch: 'old', active: block.active, isEmpty: oldText === '', isPureDeletion: newText === '', atomic: true, forceRender: oldText === '' },
            { type: 'insert', text: newText, runs: block.newRuns, blockIndex, branch: 'new', active: block.active, isEmpty: newText === '', atomic: true, forceRender: newText === '' },
        ];
    });
    const renderBranch = (operation) => {
        if (operation.type === 'equal') {
            return `<span
                class="blai-deep-clean-review-equal"
                data-deep-clean-review-equal-block-index="${operation.blockIndex}"
                tabindex="0"
                role="textbox"
                contenteditable="plaintext-only"
                aria-multiline="true"
                spellcheck="true"
                aria-label="未变化文本，可直接编辑"
            >${renderRuns(operation.runs)}</span>`;
        }
        const selected = operation.active === operation.branch;
        if (operation.isEmpty) {
            const label = operation.branch === 'old' ? '空原文' : '空净化后文本';
            return `<button
                class="blai-deep-clean-review-empty-branch is-${operation.branch} ${selected ? 'is-active' : 'is-inactive'}"
                type="button"
                data-deep-clean-review-empty-branch
                data-deep-clean-review-block-branch="${operation.branch}"
                data-deep-clean-review-block-index="${operation.blockIndex}"
                aria-pressed="${selected}"
                aria-label="${label}${selected ? '，已选择' : '，点击选择'}"
            >${label}</button>`;
        }
        const isManualOverride = selected && operation.branch === 'old';
        const isRestoredDeletion = isManualOverride && operation.isPureDeletion;
        const tag = operation.branch === 'old'
            ? (selected ? 'span' : 'del')
            : 'ins';
        const label = operation.branch === 'old' ? '原文片段' : '净化后片段';
        return `<${tag}
            class="blai-deep-clean-review-fragment is-${operation.branch} ${selected ? 'is-active' : 'is-inactive'} ${isManualOverride ? 'is-manual-override' : ''} ${isRestoredDeletion ? 'is-restored-deletion' : ''}"
            data-deep-clean-review-block-branch="${operation.branch}"
            data-deep-clean-review-block-index="${operation.blockIndex}"
            tabindex="0"
            role="${selected ? 'textbox' : 'button'}"
            ${selected ? 'contenteditable="plaintext-only" aria-multiline="true" spellcheck="true"' : ''}
            aria-label="${label}${selected ? '，已选择，可直接编辑' : '，点击选择'}"
        >${renderRuns(operation.runs)}</${tag}>`;
    };
    return `<div class="blai-diff-full-text">${renderFullTextDiffBlocks(operations, renderBranch, {
        modified: 'blai-diff-full-modified blai-deep-clean-review-modified',
    })}</div>`;
}

function renderDeepCleanReviewViewSwitcher(viewMode) {
    return `<nav class="blai-deep-clean-review-views" aria-label="审核视图">
        ${[
            ['review', 'Review'],
            ['original', '原版'],
            ['cleaned', '净化后'],
            ['final', '最终'],
        ].map(([value, label]) => `<button
            type="button"
            data-deep-clean-review-view="${value}"
            aria-pressed="${viewMode === value}"
        >${label}</button>`).join('')}
    </nav>`;
}

function renderDeepCleanReviewView(session, itemIndex, item, entry) {
    const viewMode = ['review', 'original', 'cleaned', 'final'].includes(session.viewMode)
        ? session.viewMode
        : 'review';
    if (viewMode === 'review') {
        return `<div aria-label="全文差异审核">${renderDeepCleanReviewDocument(entry)}</div>`;
    }
    const projections = {
        original: { label: '冻结原版', text: item.originalText },
        cleaned: { label: '初始净化后结果', text: resolveDeepCleanFinalProposedText(session.processedRun, itemIndex) },
        final: { label: '当前最终结果', text: resolveDeepCleanReviewedText(session, itemIndex) },
    };
    const projection = projections[viewMode];
    return `<div class="blai-deep-clean-review-projection" role="document" aria-label="${projection.label}">${deepCleanSafeHtml(projection.text)}</div>`;
}

export function renderDeepCleanReview(session, lookaheadProgress = null) {
    if (!session) return;
    const total = session.reviewItemIndexes.length;
    const stopAction = '<button id="blai-deep-clean-stop" class="blai-deep-clean-header-stop" type="button"><i class="fas fa-xmark" aria-hidden="true"></i><span>停止</span></button>';
    if (total === 0) {
        setDeepCleanWorkspaceHeader('深度净化', '审核 0 / 0', '本批没有需要审核的文本变更。', stopAction);
        $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
            <section class="blai-deep-clean-review-shell" aria-label="深度净化审核">
                <div class="blai-deep-clean-review-main">
                    <section class="blai-deep-clean-review-area"><p class="blai-deep-clean-empty">所有最终候选均与冻结原文相同。</p></section>
                    <aside id="blai-deep-clean-lookahead" class="blai-deep-clean-batch-summary" aria-live="polite">${deepCleanLookaheadHtml(lookaheadProgress)}</aside>
                </div>
                <nav class="blai-deep-clean-review-navigation" aria-label="审核内容项导航"><span></span><strong>当前项 0 / 0</strong><span></span></nav>
                <footer class="blai-deep-clean-review-apply">
                    <p>当前批 · <strong>0 个内容项</strong></p>
                    <button id="blai-deep-clean-apply" type="button">正式应用本批修改</button>
                </footer>
            </section>
        `);
        return;
    }
    const itemIndex = session.currentItemIndex;
    const position = getDeepCleanReviewPosition(session, itemIndex);
    const item = session.processedRun?.contentItems?.[itemIndex];
    const entry = getDeepCleanReviewEntry(session, itemIndex);
    if (!item || !entry || position < 0) return;
    const viewMode = ['review', 'original', 'cleaned', 'final'].includes(session.viewMode)
        ? session.viewMode
        : 'review';
    setDeepCleanWorkspaceHeader('深度净化', `审核 ${position + 1} / ${total}`, '', stopAction);
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <section class="blai-deep-clean-review-shell" aria-label="深度净化审核">
            <div class="blai-deep-clean-review-main">
                <section class="blai-deep-clean-review-area">
                    <header class="blai-deep-clean-review-head">
                        <div>
                            <p>当前审核</p>
                            <h3>${deepCleanSafeHtml(deepCleanReviewIdentity(item))}</h3>
                            ${deepCleanProtectionLabel(item) ? `<span class="blai-deep-clean-review-protection">${deepCleanProtectionLabel(item)}</span>` : ''}
                        </div>
                        ${renderDeepCleanReviewViewSwitcher(viewMode)}
                    </header>
                    <div class="blai-deep-clean-review-scroll">
                        ${renderDeepCleanReviewView(session, itemIndex, item, entry)}
                    </div>
                </section>
                <aside id="blai-deep-clean-lookahead" class="blai-deep-clean-batch-summary" aria-live="polite">${deepCleanLookaheadHtml(lookaheadProgress)}</aside>
            </div>
            <nav class="blai-deep-clean-review-navigation" aria-label="审核内容项导航">
                <button type="button" data-deep-clean-review-nav="previous" ${position === 0 ? 'disabled' : ''}><i class="fas fa-arrow-left" aria-hidden="true"></i>上一个</button>
                <strong>当前项 ${position + 1} / ${total}</strong>
                <button type="button" data-deep-clean-review-nav="next" ${position === total - 1 ? 'disabled' : ''}>下一个<i class="fas fa-arrow-right" aria-hidden="true"></i></button>
            </nav>
            <footer class="blai-deep-clean-review-apply">
                <p>当前批 · <strong>${total} 个内容项</strong></p>
                <button id="blai-deep-clean-apply" type="button">正式应用本批修改</button>
            </footer>
        </section>
    `);
}
