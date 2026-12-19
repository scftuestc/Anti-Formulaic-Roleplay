/** Owns the rule grid and shared escaped previews for search and editing. */
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { rulesUiState, markRulesUiDirty } from './state.js';
import { countEnabledAiSubRules, isRuleActivationWarningEnabled } from './model.js';
import { syncPresetSaveStateUI } from '../presets/view.js';
import { safeHtml } from '../ui/html.js';

export function formatReplacementCandidatePreview(value) {
    const normalized = String(value ?? '').replace(/\r/g, '');
    return normalized ? safeHtml(normalized).replace(/\n/g, ' ↵ ') : '【直接删除】';
}

export function formatReplacementPreview(replacements, mode = 'text') {
    if (!Array.isArray(replacements) || replacements.length === 0) return '【直接删除】';
    if (mode === 'regex') {
        return replacements.map((value) => `〔${formatReplacementCandidatePreview(value)}〕`).join(' / ');
    }
    return replacements.map(formatReplacementCandidatePreview).join(', ');
}

export function getRewriteMode(sub) {
    return sub?.rewriteMode === 'ai' ? 'ai' : 'program';
}

export function getRulePreviewTagText(mode = 'text') {
    if (mode === 'regex') return '正则';
    if (mode === 'simple') return '简易';
    return '普通';
}

export function getRuleSourcePreviewText(sub = {}) {
    const mode = sub.mode || 'text';
    return safeHtml((sub.targets || []).join(mode === 'text' ? ', ' : ' | ')) || '（空）';
}

export function focusLatestRuleCard() {
    const container = document.getElementById('blai-home-rule-grid');
    if (!container) return;

    const cards = container.querySelectorAll('.blai-home-card');
    const latestCard = cards[cards.length - 1];
    if (!latestCard) return;

    const page = container.closest('.page-panel.active');
    if (!page?.clientHeight) return;

    const pageRect = page.getBoundingClientRect();
    const cardRect = latestCard.getBoundingClientRect();
    if (cardRect.top < pageRect.top || cardRect.height > page.clientHeight) {
        page.scrollBy({ top: cardRect.top - pageRect.top, behavior: 'smooth' });
    } else if (cardRect.bottom > pageRect.bottom) {
        page.scrollBy({ top: cardRect.bottom - pageRect.bottom, behavior: 'smooth' });
    }

    latestCard.classList.remove('blai-highlight-flash');
    void latestCard.offsetWidth;
    latestCard.classList.add('blai-highlight-flash');

    window.setTimeout(() => {
        latestCard.classList.remove('blai-highlight-flash');
    }, 1600);
}

function syncRuleSummaryUI() {
    const rules = getAppContext().extension_settings[extensionName]?.rules || [];
    $('#blai-rule-group-count').text(String(rules.length));
    $('#blai-ai-rule-count').text(String(countEnabledAiSubRules(rules)));
    syncPresetSaveStateUI();
    return rules;
}

export function applyRuleEnabledStateToDom(indexes, enabled) {
    const selected = new Set((Array.isArray(indexes) ? indexes : [indexes]).map(Number));
    document.querySelectorAll('#blai-home-rule-grid .blai-home-card').forEach((card) => {
        const index = Number(card.dataset.index);
        if (!selected.has(index)) return;
        card.classList.toggle('blai-is-disabled', !enabled);
        const input = card.querySelector('.blai-rule-toggle');
        if (input) input.checked = enabled;
    });
    syncRuleSummaryUI();
}

export function renderTags() {
    const rules = syncRuleSummaryUI();
    const container = $('#blai-home-rule-grid');
    if (!container.length) return;
    if (!rulesUiState.rulesUiDirty && container.children().length > 0) return;

    const html = rules.map((r, i) => {
        const name = safeHtml(r.name) || `未命名合集 ${i + 1}`;
        const subRules = r.subRules || [];
        const maxPreview = 3;

        const subRulesHtml = subRules.slice(0, maxPreview).map((sub) => {
            const mode = sub.mode || 'text';
            const tagText = getRulePreviewTagText(mode);
            const tPreview = getRuleSourcePreviewText(sub);
            const rPreview = getRewriteMode(sub) === 'ai'
                ? 'AI 运行时生成'
                : formatReplacementPreview(sub.replacements || [], mode);
            const subEnabled = sub.enabled !== false;
            const rewriteBadge = getRewriteMode(sub) === 'ai'
                ? '<span class="blai-home-rule-badge blai-mode-ai">AI 改写</span>'
                : '';
            return `
                <div class="blai-home-rule-item ${subEnabled ? '' : 'blai-is-disabled'}">
                    <div class="blai-home-rule-source">
                        <div class="blai-home-rule-labels">
                            <span class="blai-home-rule-badge blai-mode-${mode}">${tagText}</span>
                            ${rewriteBadge}
                        </div>
                        <span class="blai-home-source-text">${tPreview}</span>
                    </div>
                    <i class="fas fa-arrow-right blai-home-rule-arrow" aria-hidden="true"></i>
                    <div class="blai-home-rule-target">
                        <span class="blai-home-preview-label">改写预览</span>
                        <span class="blai-home-target-text">${rPreview}</span>
                    </div>
                </div>`;
        }).join('');

        const moreHtml = subRules.length > maxPreview
            ? `<div class="blai-home-more-text">... 以及其他 ${subRules.length - maxPreview} 组映射</div>`
            : '';
        const bodyHtml = subRules.length > 0
            ? `<div class="blai-home-card-body">${subRulesHtml}${moreHtml}</div>`
            : '<div class="blai-home-card-empty">此合集暂无规则</div>';

        const isEnabled = r.enabled !== false;
        const riskIndicatorHtml = isRuleActivationWarningEnabled(r)
            ? `<i class="fas fa-circle-exclamation blai-rule-risk-indicator blai-home-card-risk"
                  data-index="${i}"
                  title="查看启用风险提示"
                  aria-label="查看高风险规则组提示"
                  role="button"
                  tabindex="0"></i>`
            : '';
        const checkedAttr = isEnabled ? 'checked' : '';

        return `
            <article class="blai-home-card ${!isEnabled ? 'blai-is-disabled' : ''}" data-index="${i}">
                <header class="blai-home-card-header">
                    <div class="blai-home-card-heading">
                        <label class="blai-batch-checkbox-label blai-home-selection-control" title="选择此规则合集">
                            <input type="checkbox" class="batch-item-checkbox" data-index="${i}">
                            <span class="blai-home-selection-indicator" aria-hidden="true"></span>
                            <span class="blai-visually-hidden">选择 ${name}</span>
                        </label>
                        <label class="blai-home-enabled-control" title="启用或停用此规则组">
                            <input type="checkbox" class="blai-rule-toggle" data-index="${i}" ${checkedAttr}>
                            <span class="blai-home-enabled-indicator" aria-hidden="true"></span>
                            <span class="blai-home-card-title">${name}</span>
                            <span class="blai-home-card-count">${subRules.length} 条</span>
                        </label>
                    </div>
                    <div class="blai-home-card-actions">
                        ${riskIndicatorHtml}
                        <button class="blai-rule-edit blai-home-card-menu" type="button" data-index="${i}" title="打开合集" aria-label="打开合集"><i class="fas fa-ellipsis-vertical" aria-hidden="true"></i></button>
                    </div>
                </header>
                ${bodyHtml}
            </article>`;
    }).join('');

    container.html(html || '<div class="blai-home-empty-state"><i class="fas fa-folder-open" aria-hidden="true"></i><strong>当前没有规则合集</strong><span>点击“添加”创建第一个合集</span></div>');
    markRulesUiDirty(false);
}
