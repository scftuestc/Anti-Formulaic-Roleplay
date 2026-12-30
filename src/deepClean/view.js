// Public Deep Clean view entry and initial resource selection. Lifecycle and writes stay outside the views.
import { normalizeAiGenerationSettings } from '../settings/defaults.js';
import { formatAiSamplingPreview } from '../aiRewrite/samplingPreview.js';
import { getAiXmlScopeTag } from '../aiRewrite/matching.js';
import { deepCleanAiBatchLimits, resolveDeepCleanAiBatchMode } from './aiPlanning.js';
import { deepCleanBodyTag } from './scan.js';
import { deepCleanResourceFields } from './selection.js';
import { offerDeepCleanTourFirstUse } from '../ui/tour.js';
import { deepCleanSafeHtml, renderOptionHelpButton, setDeepCleanClosableHeader } from './workspaceView.js';

export { openDeepCleanInitialSelection, closeDeepCleanWorkspace } from './workspaceView.js';
export {
    renderDeepCleanScanProgress, renderDeepCleanBatchProgress, renderDeepCleanLookaheadProgress, renderDeepCleanApplyProgress,
} from './progressView.js';
export { renderDeepCleanReview } from './reviewView.js';
export {
    renderDeepCleanScanResult, showDeepCleanInitialSelectionError, renderDeepCleanStopped, renderDeepCleanComplete,
} from './resultView.js';

function deepCleanSearchValue(name) {
    return String($(`[data-deep-clean-search="${name}"]`).val() || '');
}

function renderDeepCleanChoice({ value, checked, title, detail, kind, index }) {
    const encodedValue = encodeURIComponent(value);
    return `
        <label class="blai-deep-clean-choice">
            <input type="checkbox" data-deep-clean-resource="${kind}" data-deep-clean-index="${index}" data-deep-clean-value="${encodedValue}" ${checked ? 'checked' : ''}>
            <span class="blai-deep-clean-choice-copy">
                <span class="blai-deep-clean-choice-title">${deepCleanSafeHtml(title)}</span>
                ${detail ? `<span class="blai-deep-clean-choice-meta">${deepCleanSafeHtml(detail)}</span>` : ''}
            </span>
        </label>
    `;
}

function renderDeepCleanResourceList({ indexes, items, keyName, detailFor, kind }, selectionKeys) {
    if (!indexes.length) return '<p class="blai-deep-clean-empty">没有匹配的资源</p>';
    const selectedKeys = new Set(selectionKeys);
    const selected = [];
    const remaining = [];
    for (const index of indexes) {
        const item = items[index];
        const value = item[keyName];
        const checked = selectedKeys.has(value);
        (checked ? selected : remaining).push(renderDeepCleanChoice({
            value, checked, title: item.displayLabel, detail: detailFor(item), kind, index,
        }));
    }
    return selected.join('') + remaining.join('');
}

const deepCleanResourceTabs = Object.keys(deepCleanResourceFields);

function deepCleanActiveResourceTab() {
    const requestedTab = String($('#blai-deep-clean-workspace').attr('data-deep-clean-active-resource') || 'character');
    return deepCleanResourceTabs.includes(requestedTab) ? requestedTab : 'character';
}

export function getDeepCleanResourceResults(selection, kind) {
    const { source, keyName, selected } = deepCleanResourceFields[kind];
    const items = selection.inventory[source];
    const searchName = kind === 'world-book' ? 'world-books' : source;
    const query = deepCleanSearchValue(searchName);
    const term = query.trim().toLocaleLowerCase();
    const characterNames = kind === 'chat'
        ? new Map(selection.inventory.characters.map(character => [character.characterKey, character.displayLabel]))
        : null;
    const detailFor = {
        character: item => item.hasEmbeddedWorldBook ? '角色内嵌世界书随角色处理' : item.characterKey,
        chat: item => characterNames.get(item.characterKey) || item.characterKey,
        persona: item => item.personaKey,
        'world-book': item => item.worldBookKey,
    }[kind];
    const matches = value => String(value || '').toLocaleLowerCase().includes(term);
    const indexes = [];
    items.forEach((item, index) => {
        if (!term || matches(item.displayLabel) || matches(item.characterKey || item[keyName])
            || (kind === 'chat' && (matches(item.chatId) || matches(detailFor(item))))) {
            indexes.push(index);
        }
    });
    return {
        kind, items, keyName, selected, searchName, query, indexes, detailFor,
        title: { character: '角色卡', chat: '聊天分支', persona: '用户人设', 'world-book': '外部世界书' }[kind],
        hasCurrentSearchSelectionActions: kind !== 'character',
    };
}

function resourceCount(selected, total, visible) {
    return visible === total ? `已选择 <strong>${selected}</strong> 项 · 共 ${total} 项` : `匹配 ${visible} 项`;
}

function renderDeepCleanResourcePanel(selection, kind) {
    if (kind === 'persona' && selection.protectPersonaDescription) {
        return `<section id="blai-deep-clean-persona-panel" class="blai-deep-clean-resource-panel" data-deep-clean-resource-panel="persona" role="tabpanel" aria-labelledby="blai-deep-clean-persona-tab">
            <p class="blai-deep-clean-empty">已开启「保护用户人设（Persona）」，本次深度清理将跳过所有人设</p>
        </section>`;
    }
    const results = getDeepCleanResourceResults(selection, kind);
    const { title, items, searchName, query, indexes, hasCurrentSearchSelectionActions } = results;
    const selectionKeys = selection[results.selected];
    return `
        <section id="blai-deep-clean-${kind}-panel" class="blai-deep-clean-resource-panel" data-deep-clean-resource-panel="${kind}" role="tabpanel" aria-labelledby="blai-deep-clean-${kind}-tab">
            <div class="blai-deep-clean-resource-toolbar">
                <div class="blai-deep-clean-search-field">
                    <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
                    <input id="blai-deep-clean-${kind}-search" class="blai-deep-clean-input" type="search" data-deep-clean-search="${searchName}" value="${deepCleanSafeHtml(query)}" placeholder="搜索${title}" aria-label="搜索${title}">
                </div>
                <div class="blai-deep-clean-resource-summary">
                    <span data-deep-clean-resource-count>${resourceCount(selectionKeys.length, items.length, indexes.length)}</span>
                    ${hasCurrentSearchSelectionActions ? `
                    <span class="blai-deep-clean-search-selection-actions" ${query.trim() && indexes.length ? '' : 'hidden'} aria-label="${title}当前搜索结果选择">
                        <button type="button" data-deep-clean-search-selection="${kind}" data-deep-clean-search-selection-action="select">选择当前结果</button>
                        <button type="button" data-deep-clean-search-selection="${kind}" data-deep-clean-search-selection-action="deselect">取消当前结果</button>
                    </span>
                    ` : ''}
                </div>
            </div>
            <div class="blai-deep-clean-resource-list" aria-label="${title}最终选择">
                ${renderDeepCleanResourceList(results, selectionKeys)}
            </div>
        </section>
    `;
}

// Each partition is in inventory order. Reinsert just the toggled row in its new partition.
function moveDeepCleanChoice(input) {
    const row = input.parentElement;
    const list = row.parentElement;
    const focused = document.activeElement === input;
    const top = list.scrollTop;
    const index = Number(input.getAttribute('data-deep-clean-index'));
    row.remove();
    let low = 0;
    let high = list.children.length;
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        const other = list.children[mid].firstElementChild;
        const before = other.checked !== input.checked ? other.checked
            : Number(other.getAttribute('data-deep-clean-index')) < index;
        if (before) low = mid + 1;
        else high = mid;
    }
    list.insertBefore(row, list.children[low] ?? null);
    if (focused) input.focus({ preventScroll: true });
    list.scrollTop = top;
}

export function updateDeepCleanSelectionProjection(selection, { kind = deepCleanActiveResourceTab(), input, results, searchOnly = false } = {}) {
    if (!selection) return;
    const panel = $(`#blai-deep-clean-${kind}-panel`);
    if (!panel.length) return;
    const { source, selected } = deepCleanResourceFields[kind];
    const keys = selection[selected];
    const list = panel.find('.blai-deep-clean-resource-list');
    let visible;
    if (input) {
        moveDeepCleanChoice(input);
        visible = list[0].children.length;
    } else {
        results ??= getDeepCleanResourceResults(selection, kind);
        visible = results.indexes.length;
        const top = list[0].scrollTop;
        list.html(renderDeepCleanResourceList(results, keys));
        if (!searchOnly) list[0].scrollTop = top;
        panel.find('.blai-deep-clean-search-selection-actions').prop('hidden', !results.query.trim() || !visible);
    }
    panel.find('[data-deep-clean-resource-count]').html(resourceCount(keys.length, selection.inventory[source].length, visible));
    if (searchOnly) return;
    const totalSelected = deepCleanResourceTabs.reduce((total, tab) => total + selection[deepCleanResourceFields[tab].selected].length, 0);
    $('#blai-deep-clean-scan').prop('disabled', !totalSelected);
    $('#blai-deep-clean-final-title').next('p').html(`共选择 <strong>${totalSelected}</strong> 项`);
    $(`#blai-deep-clean-${kind}-tab span`).text(keys.length);
}

const batchOptions = {
    conservative: { label: '保守', advice: '经常截断或漏改时选用' },
    stable: { label: '稳定（推荐）', advice: '适合日常清理' },
    balanced: { label: '均衡', advice: '适合能稳定生成长回复的模型' },
    preset: { label: '跟随 AI 配置' },
};

export function formatDeepCleanBatchHint(selection, aiSettings) {
    const mode = resolveDeepCleanAiBatchMode(selection);
    const batch = deepCleanAiBatchLimits[mode];
    if (!batch) {
        const { maxItemsPerRequest } = normalizeAiGenerationSettings(aiSettings);
        return `使用「AI 配置 → 请求设置 → 单次改写目标上限」，当前上限为 ${maxItemsPerRequest} 个目标，不另限内容条数`;
    }
    return `${batchOptions[mode].advice}，最多 ${batch.maxItems} 条内容、${batch.maxTargets} 个目标`;
}

function renderAiBatchOption(selection, aiSettings) {
    const mode = resolveDeepCleanAiBatchMode(selection);
    const { maxItemsPerRequest } = normalizeAiGenerationSettings(aiSettings);
    return `
        <div class="blai-deep-clean-option">
            <div class="blai-deep-clean-option-heading">
                <label for="blai-deep-clean-batch-size">单次 AI 请求规模</label>
                ${renderOptionHelpButton('batch', '单次 AI 请求规模')}
            </div>
            <select id="blai-deep-clean-batch-size" class="blai-deep-clean-select" data-deep-clean-option="aiBatchMode" aria-label="单次 AI 请求规模" aria-describedby="blai-deep-clean-batch-hint">
                ${Object.entries(deepCleanAiBatchLimits).map(([id, batch]) => {
                    const size = batch ? `${batch.maxItems} 条 / ${batch.maxTargets} 个目标` : `${maxItemsPerRequest} 个目标`;
                    return `<option value="${id}"${mode === id ? ' selected' : ''}>${batchOptions[id].label} · ${size}</option>`;
                }).join('')}
            </select>
            <small id="blai-deep-clean-batch-hint" aria-live="polite">${deepCleanSafeHtml(formatDeepCleanBatchHint(selection, aiSettings))}</small>
            <small class="blai-inline-help" id="blai-deep-clean-batch-help" hidden>一条内容可含多个待改写片段，每段算一个目标。合并越多，请求通常越少，但更容易截断。插件会按文本长度和输出上限提前分组</small>
            <small id="blai-deep-clean-sampling-preview">${deepCleanSafeHtml(formatAiSamplingPreview(aiSettings, { keepValuesTogether: true, includeAdjustments: true }))}</small>
        </div>`;
}

function messageScopeHint(selection, aiSettings) {
    if (selection.messageAiScope === 'whole-message') {
        return '改写整条消息中命中规则的片段，已启用的内容保护仍然生效';
    }
    const { tagName } = getAiXmlScopeTag(aiSettings);
    const prefix = tagName ? '' : '日常选择整条消息，此处默认';
    return `${prefix}仅改写 <${deepCleanBodyTag(tagName)}> 内的命中片段，未找到正文时跳过 AI 改写。标签外文字也可能作为上下文发送`;
}

export function updateDeepCleanMessageScope(selection, aiSettings) {
    for (const value of ['body', 'whole-message']) {
        $(`[data-deep-clean-option-value="${value}"]`).attr('aria-pressed', String(selection.messageAiScope === value));
    }
    $('#blai-deep-clean-scope-hint').text(messageScopeHint(selection, aiSettings));
}

function renderMessageScope(selection, aiSettings) {
    const whole = selection.messageAiScope === 'whole-message';
    return `<div class="blai-deep-clean-option">
        <span id="blai-deep-clean-scope-label">聊天消息改写范围</span>
        <div class="blai-deep-clean-option-choices" role="group" aria-labelledby="blai-deep-clean-scope-label" aria-describedby="blai-deep-clean-scope-hint">
            <button type="button" data-deep-clean-option-choice="messageAiScope" data-deep-clean-option-value="body" aria-pressed="${!whole}">仅正文标签内</button>
            <button type="button" data-deep-clean-option-choice="messageAiScope" data-deep-clean-option-value="whole-message" aria-pressed="${whole}">整条消息</button>
        </div>
        <small id="blai-deep-clean-scope-hint" aria-live="polite">${deepCleanSafeHtml(messageScopeHint(selection, aiSettings))}</small>
    </div>`;
}

function renderMode(selection, name, label, choices) {
    return `<fieldset class="blai-deep-clean-option">
        <legend>${label}</legend>
        <div class="blai-deep-clean-option-choices">
            ${choices.map(([value, text]) => `<label>
                <input type="radio" name="blai-deep-clean-${name}" data-deep-clean-option="${name}" value="${value}" ${selection[name] === value ? 'checked' : ''}>
                <span>${text}</span>
            </label>`).join('')}
        </div>
    </fieldset>`;
}

function renderRunSettings(selection, settings) {
    const program = selection.processingMode === 'program';
    const direct = selection.programApplyPolicy === 'direct';
    return `<aside id="blai-deep-clean-controls" class="blai-deep-clean-panel blai-deep-clean-side" aria-labelledby="blai-deep-clean-options-title">
        <header class="blai-deep-clean-panel-head">
            <h2 id="blai-deep-clean-options-title"><i class="fas fa-sliders" aria-hidden="true"></i>运行设置</h2>
        </header>
        <div class="blai-deep-clean-options">
            <p class="blai-deep-clean-settings-note">
                <i class="fas fa-circle-info" aria-hidden="true"></i>
                <span><span>以下设置仅用于本次深度清理，</span><span>不会修改日常改写配置</span></span>
            </p>
            <label class="blai-deep-clean-option"><span>深度清理规则集</span>
                <select class="blai-deep-clean-select" data-deep-clean-option="presetName" aria-label="深度清理规则集">
                    ${Object.keys(settings.presets || {}).map(name => `<option value="${deepCleanSafeHtml(name)}" ${name === selection.presetName ? 'selected' : ''}>${deepCleanSafeHtml(name)}</option>`).join('')}
                </select>
            </label>
            ${renderMode(selection, 'processingMode', '处理模式', [['program', '仅程序'], ['program-ai', '程序 + AI']])}
            ${program ? `
                ${renderMode(selection, 'programApplyPolicy', '应用方式', [['direct', '直接应用'], ['review', '审核后应用']])}
                <p class="blai-deep-clean-policy">${direct ? '确认扫描结果后按批保存，跳过审核。请先备份' : '每批处理后进入审核，可调整结果'}</p>
            ` : `
                ${renderAiBatchOption(selection, settings.aiRewrite)}
                ${renderMessageScope(selection, settings.aiRewrite)}`}
        </div>
    </aside>`;
}

export function renderDeepCleanInitialSelection(selection, settings = {}) {
    if (!selection) return;
    const workspace = $('#blai-deep-clean-workspace');
    const activeTab = deepCleanActiveResourceTab();
    const tabs = [
        ['character', '角色卡', selection.characterKeys.length],
        ['chat', '聊天分支', selection.chatKeys.length],
        ['persona', '用户人设', selection.personaKeys.length],
        ['world-book', '世界书', selection.worldBookKeys.length],
    ];
    const totalSelected = tabs.reduce((total, [, , count]) => total + count, 0);
    workspace.attr('data-deep-clean-active-resource', activeTab);
    setDeepCleanClosableHeader(true);
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <div class="blai-deep-clean-page blai-deep-clean-selection">
            <div class="blai-deep-clean-selection-body">
                ${renderRunSettings(selection, settings)}
                <main class="blai-deep-clean-panel blai-deep-clean-main">
                    <header class="blai-deep-clean-panel-head">
                        <h2 id="blai-deep-clean-final-title"><i class="fas fa-folder-open" aria-hidden="true"></i>选择资源</h2>
                        <p aria-live="polite">共选择 <strong>${totalSelected}</strong> 项</p>
                    </header>
                    <div class="blai-deep-clean-resource-tabs" role="tablist" aria-label="资源类型">
                        ${tabs.map(([kind, label, count]) => `<button id="blai-deep-clean-${kind}-tab" type="button" role="tab" data-deep-clean-resource-tab="${kind}" aria-controls="blai-deep-clean-${kind}-panel" aria-selected="${activeTab === kind}">${label}<span>${count}</span></button>`).join('')}
                    </div>
                    ${renderDeepCleanResourcePanel(selection, activeTab)}
                    ${activeTab === 'chat' ? `<p class="blai-deep-clean-note"><i class="fas fa-database" aria-hidden="true"></i>${selection.inventory.current.groupChat ? '不纳入群聊。' : ''}Shujuku 随所选聊天分支一起处理，无需单独选择</p>` : ''}
                </main>
            </div>
            <footer class="blai-deep-clean-selection-actions">
                <p><i class="fas fa-shield-halved" aria-hidden="true"></i>先扫描所选资源，确认前不会写入数据</p>
                <button id="blai-deep-clean-close" class="blai-deep-clean-secondary-action" type="button">取消并关闭</button>
                <button id="blai-deep-clean-scan" class="blai-deep-clean-primary-action" type="button" ${totalSelected ? '' : 'disabled'}>开始扫描<i class="fas fa-arrow-right" aria-hidden="true"></i></button>
            </footer>
        </div>
    `);
    offerDeepCleanTourFirstUse();
}

