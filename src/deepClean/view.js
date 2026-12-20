// Public Deep Clean view entry and initial resource selection. Lifecycle and writes stay outside the views.
import { getPresetAiRewriteSettings } from '../presets/model.js';
import { formatAiSamplingPreview } from '../aiRewrite/samplingPreview.js';
import { resolveDeepCleanSampling } from './selection.js';
import { balancedBatch, resolveDeepCleanAiBatchMode, stableBatch } from './aiPlanning.js';
import { offerDeepCleanTourFirstUse } from '../ui/tour.js';
import { deepCleanSafeHtml, setDeepCleanWorkspaceHeader } from './workspaceView.js';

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

function deepCleanMatchesSearch(item, query) {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return true;
    return String(item.displayLabel || '').toLocaleLowerCase().includes(normalizedQuery)
        || String(item.characterKey || item.personaKey || item.worldBookKey || item.chatId || '')
            .toLocaleLowerCase()
            .includes(normalizedQuery);
}

function renderDeepCleanChoice({ value, checked, title, detail, kind, source }) {
    const encodedValue = encodeURIComponent(value);
    return `
        <label class="blai-deep-clean-choice">
            <input type="checkbox" data-deep-clean-${source}="${kind}" data-deep-clean-value="${encodedValue}" ${checked ? 'checked' : ''}>
            <span class="blai-deep-clean-choice-copy">
                <span class="blai-deep-clean-choice-title">${deepCleanSafeHtml(title)}</span>
                ${detail ? `<span class="blai-deep-clean-choice-meta">${deepCleanSafeHtml(detail)}</span>` : ''}
            </span>
        </label>
    `;
}

function renderDeepCleanResourceList({ items, selectionKeys, keyName, detailFor, kind, source }) {
    const selectedKeys = new Set(selectionKeys);
    const orderedItems = source === 'specified' ? items : [
        ...items.filter((item) => selectedKeys.has(item[keyName])),
        ...items.filter((item) => !selectedKeys.has(item[keyName])),
    ];
    return orderedItems.length
        ? orderedItems.map((item) => renderDeepCleanChoice({
            value: item[keyName],
            checked: selectedKeys.has(item[keyName]),
            title: item.displayLabel,
            detail: detailFor(item),
            kind,
            source,
        })).join('')
        : '<p class="blai-deep-clean-empty">没有匹配的资源。</p>';
}

function renderDeepCleanSpecifiedCharacters(selection, query = deepCleanSearchValue('specified-characters')) {
    return renderDeepCleanResourceList({
        items: selection.inventory.characters.filter((character) => deepCleanMatchesSearch(character, query)),
        selectionKeys: selection.specifiedCharacterKeys,
        keyName: 'characterKey',
        detailFor: (character) => (character.hasEmbeddedWorldBook ? '包含角色内嵌世界书' : character.characterKey),
        kind: 'character',
        source: 'specified',
    });
}

const deepCleanResourceTabs = ['character', 'chat', 'persona', 'world-book'];

function deepCleanActiveResourceTab() {
    const requestedTab = String($('#blai-deep-clean-workspace').attr('data-deep-clean-active-resource') || 'character');
    return deepCleanResourceTabs.includes(requestedTab) ? requestedTab : 'character';
}

function deepCleanResourcePanelOptions(selection, kind) {
    const characterNames = new Map(selection.inventory.characters.map((character) => [character.characterKey, character.displayLabel]));
    return {
        character: {
            title: '角色', items: selection.inventory.characters, selectionKeys: selection.characterKeys,
            keyName: 'characterKey', searchName: 'characters',
            detailFor: (character) => (character.hasEmbeddedWorldBook ? '角色内嵌世界书随角色处理' : character.characterKey),
        },
        chat: {
            title: '聊天分支', items: selection.inventory.chats, selectionKeys: selection.chatKeys,
            keyName: 'key', searchName: 'chats', hasCurrentSearchSelectionActions: true,
            detailFor: (chat) => `${characterNames.get(chat.characterKey) || chat.characterKey} · ${chat.chatId}`,
        },
        persona: {
            title: 'User 设定', items: selection.inventory.personas, selectionKeys: selection.personaKeys,
            keyName: 'personaKey', searchName: 'personas', hasCurrentSearchSelectionActions: true,
            protectedPersona: selection.protectPersonaDescription,
            detailFor: (persona) => persona.personaKey,
        },
        'world-book': {
            title: '外部世界书', items: selection.inventory.worldBooks, selectionKeys: selection.worldBookKeys,
            keyName: 'worldBookKey', searchName: 'world-books', hasCurrentSearchSelectionActions: true,
            detailFor: (worldBook) => worldBook.worldBookKey,
        },
    }[kind];
}

function renderDeepCleanResourcePanel(options) {
    const { kind, title, items, selectionKeys, keyName, searchName, detailFor, hasCurrentSearchSelectionActions } = options;
    if (options.protectedPersona) {
        return `<section id="blai-deep-clean-persona-panel" class="blai-deep-clean-resource-panel" data-deep-clean-resource-panel="persona" role="tabpanel" aria-labelledby="blai-deep-clean-persona-tab">
            <p class="blai-deep-clean-empty">已开启「保护人设描述」，本次深度清理将跳过所有人设。</p>
        </section>`;
    }
    const query = deepCleanSearchValue(searchName);
    const visibleItems = items.filter((item) => deepCleanMatchesSearch(item, query));
    return `
        <section id="blai-deep-clean-${kind}-panel" class="blai-deep-clean-resource-panel" data-deep-clean-resource-panel="${kind}" role="tabpanel" aria-labelledby="blai-deep-clean-${kind}-tab">
            <div class="blai-deep-clean-resource-toolbar">
                <div class="blai-deep-clean-search-field">
                    <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
                    <input id="blai-deep-clean-${kind}-search" class="blai-deep-clean-input" type="search" data-deep-clean-search="${searchName}" value="${deepCleanSafeHtml(query)}" placeholder="搜索${title}" aria-label="搜索${title}">
                </div>
                <div class="blai-deep-clean-resource-summary">
                    <span data-deep-clean-resource-count>已选择 <strong>${selectionKeys.length}</strong> 项 · 共 ${items.length} 项</span>
                    ${hasCurrentSearchSelectionActions ? `
                    <span class="blai-deep-clean-search-selection-actions" aria-label="${title}当前搜索结果选择">
                        <button type="button" data-deep-clean-search-selection="${kind}" data-deep-clean-search-selection-action="select">选择当前结果</button>
                        <button type="button" data-deep-clean-search-selection="${kind}" data-deep-clean-search-selection-action="deselect">取消当前结果</button>
                    </span>
                    ` : ''}
                </div>
            </div>
            <div class="blai-deep-clean-resource-list" aria-label="${title}最终选择">
                ${renderDeepCleanResourceList({ items: visibleItems, selectionKeys, keyName, detailFor, kind, source: 'resource' })}
            </div>
        </section>
    `;
}

export function updateDeepCleanSelectionProjection(selection, { kind = deepCleanActiveResourceTab(), searchName = null } = {}) {
    if (!selection) return;
    if (searchName === 'specified-characters') {
        $('.blai-deep-clean-specified-list').html(renderDeepCleanSpecifiedCharacters(selection));
        return;
    }
    const panel = $(`#blai-deep-clean-${kind}-panel`);
    if (!panel.length) return;
    const options = deepCleanResourcePanelOptions(selection, kind);
    const focusedValue = document.activeElement?.getAttribute('data-deep-clean-value');
    const focusedSource = document.activeElement?.getAttribute('data-deep-clean-resource');
    const query = deepCleanSearchValue(options.searchName);
    panel.find('.blai-deep-clean-resource-list').html(renderDeepCleanResourceList({
        ...options,
        items: options.items.filter((item) => deepCleanMatchesSearch(item, query)),
        kind,
        source: 'resource',
    }));
    if (focusedSource === kind && focusedValue !== null) {
        panel.find(`[data-deep-clean-value="${focusedValue}"]`).trigger('focus');
    }
    if (searchName) return;
    panel.find('[data-deep-clean-resource-count]').html(`已选择 <strong>${options.selectionKeys.length}</strong> 项 · 共 ${options.items.length} 项`);
    const totalSelected = deepCleanResourceTabs.reduce((total, tab) => total + selection[`${tab === 'world-book' ? 'worldBook' : tab}Keys`].length, 0);
    $('#blai-deep-clean-final-title').next('p').html(`共选择 <strong>${totalSelected}</strong> 项`);
    for (const tab of deepCleanResourceTabs) {
        const count = selection[`${tab === 'world-book' ? 'worldBook' : tab}Keys`].length;
        $(`#blai-deep-clean-${tab}-tab span`).text(count);
    }
}

function renderAiBatchChoices(selection, preset) {
    const mode = resolveDeepCleanAiBatchMode(selection, preset);
    const limit = getPresetAiRewriteSettings(preset)?.maxItemsPerRequest;
    return `
        <option value="stable" ${mode === 'stable' ? 'selected' : ''}>稳定（${stableBatch.maxItems} 条 / ${stableBatch.maxTargets} 个目标）</option>
        <option value="balanced" ${mode === 'balanced' ? 'selected' : ''}>均衡（${balancedBatch.maxItems} 条 / ${balancedBatch.maxTargets} 个目标）</option>
        <option value="preset" ${mode === 'preset' ? 'selected' : ''}>按预设${limit ? `（${limit} 个目标）` : ''}</option>`;
}

function samplingPreview(selection, settings) {
    const sampling = resolveDeepCleanSampling(settings, selection.presetName);
    return formatAiSamplingPreview({ ...settings.aiRewrite, ...sampling });
}

export function updateDeepCleanAiBatchChoices(selection, settings) {
    $('#blai-deep-clean-content').find('[data-deep-clean-option="aiBatchMode"]').html(renderAiBatchChoices(selection, settings.presets?.[selection.presetName]));
    $('#blai-deep-clean-sampling-preview').text(samplingPreview(selection, settings));
}

function renderAiBatchOption(selection, settings) {
    return `
        <label class="blai-deep-clean-option">
            <span>AI 请求批量</span>
            <select class="blai-deep-clean-select" data-deep-clean-option="aiBatchMode" aria-label="AI 请求批量">
                ${renderAiBatchChoices(selection, settings.presets?.[selection.presetName])}
            </select>
            <small id="blai-deep-clean-sampling-preview">${deepCleanSafeHtml(samplingPreview(selection, settings))}</small>
        </label>`;
}

export function renderDeepCleanInitialSelection(selection, settings = {}) {
    if (!selection) return;
    const presets = settings.presets || {};
    const { inventory } = selection;
    const specifiedSearch = deepCleanSearchValue('specified-characters');
    const presetNames = Object.keys(presets);
    const currentChatUnavailable = inventory.current.groupChat || !inventory.current.chatKey;
    const currentCharacterUnavailable = inventory.current.groupChat || !inventory.current.characterKey;
    const isSpecified = selection.quickSelection === 'specified-characters';
    const workspace = $('#blai-deep-clean-workspace');
    const activeTab = deepCleanActiveResourceTab();
    const controlsOpen = $('#blai-deep-clean-controls').prop('open') !== false;
    const totalSelected = selection.characterKeys.length + selection.chatKeys.length + selection.personaKeys.length + selection.worldBookKeys.length;
    const programModeSelected = selection.processingMode === 'program';
    const programApplyPolicy = selection.programApplyPolicy === 'direct' ? 'direct' : 'review';
    const tabs = [
        ['character', '角色', selection.characterKeys.length],
        ['chat', '聊天分支', selection.chatKeys.length],
        ['persona', 'User 设定', selection.personaKeys.length],
        ['world-book', '世界书', selection.worldBookKeys.length],
    ];

    workspace.attr('data-deep-clean-active-resource', activeTab);
    setDeepCleanWorkspaceHeader('', '深度清理', '初始选择', '', true);
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <div class="blai-deep-clean-selection">
            <aside class="blai-deep-clean-side">
                <details id="blai-deep-clean-controls" class="blai-deep-clean-controls" ${controlsOpen ? 'open' : ''}>
                    <summary><span><i class="fas fa-sliders" aria-hidden="true"></i>快速选择与运行设置</span><i class="fas fa-chevron-right" aria-hidden="true"></i></summary>
                    <div class="blai-deep-clean-side-inner">
                <section class="blai-deep-clean-section" aria-labelledby="blai-deep-clean-quick-title">
                    <h3 id="blai-deep-clean-quick-title">快速选择</h3>
                    <p>${inventory.current.groupChat ? '当前是群聊，深度清理不纳入群聊。' : '快速选择只更新最终资源勾选。右侧列表始终是权威范围。'}</p>
                    <div class="blai-deep-clean-quick-list">
                        <button class="blai-deep-clean-quick ${selection.quickSelection === 'current-chat' ? 'is-active' : ''}" type="button" data-deep-clean-quick="current-chat" ${currentChatUnavailable ? 'disabled' : ''}><span>当前聊天</span><i class="fas fa-arrow-right" aria-hidden="true"></i></button>
                        <button class="blai-deep-clean-quick ${selection.quickSelection === 'current-character' ? 'is-active' : ''}" type="button" data-deep-clean-quick="current-character" ${currentCharacterUnavailable ? 'disabled' : ''}><span>当前角色</span><i class="fas fa-arrow-right" aria-hidden="true"></i></button>
                        <details class="blai-deep-clean-specified-picker" ${isSpecified ? 'open' : ''}>
                            <summary class="blai-deep-clean-quick ${isSpecified ? 'is-active' : ''}" data-deep-clean-quick="specified-characters"><span>指定角色</span><i class="fas fa-arrow-right" aria-hidden="true"></i></summary>
                            <div class="blai-deep-clean-specified">
                                <div class="blai-deep-clean-search-field">
                                    <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
                                    <input class="blai-deep-clean-input" type="search" data-deep-clean-search="specified-characters" value="${deepCleanSafeHtml(specifiedSearch)}" placeholder="搜索角色" aria-label="搜索指定角色">
                                </div>
                                <div class="blai-deep-clean-specified-list" aria-label="指定角色">
                                    ${renderDeepCleanSpecifiedCharacters(selection, specifiedSearch)}
                                </div>
                            </div>
                        </details>
                        <button class="blai-deep-clean-quick ${selection.quickSelection === 'all-tavern' ? 'is-active' : ''}" type="button" data-deep-clean-quick="all-tavern"><span>酒馆全部</span><i class="fas fa-arrow-right" aria-hidden="true"></i></button>
                    </div>
                    <button class="blai-deep-clean-clear" type="button" data-deep-clean-quick="">清空最终选择</button>
                </section>
                <section class="blai-deep-clean-section" aria-labelledby="blai-deep-clean-options-title">
                    <h3 id="blai-deep-clean-options-title">运行设置</h3>
                    <p>这些选项只属于当前运行，不会改变全局插件设置。</p>
                    <div class="blai-deep-clean-options">
                        <label class="blai-deep-clean-option"><span>深度清理规则集</span><select class="blai-deep-clean-select" data-deep-clean-option="presetName" aria-label="深度清理规则集">${presetNames.map((name) => `<option value="${deepCleanSafeHtml(name)}" ${name === selection.presetName ? 'selected' : ''}>${deepCleanSafeHtml(name)}</option>`).join('')}</select></label>
                        <fieldset class="blai-deep-clean-option">
                            <legend>处理模式</legend>
                            <div class="blai-deep-clean-mode-options" aria-label="深度清理处理模式">
                                <label class="blai-deep-clean-mode-option">
                                    <input type="radio" name="blai-deep-clean-processing-mode" data-deep-clean-option="processingMode" value="program" ${programModeSelected ? 'checked' : ''}>
                                    <span class="blai-deep-clean-mode-copy"><strong>仅程序</strong></span>
                                </label>
                                ${programModeSelected ? `
                                    <div class="blai-deep-clean-program-policy" aria-label="仅程序应用方式">
                                        <label class="blai-deep-clean-mode-option">
                                            <input type="radio" name="blai-deep-clean-program-apply-policy" data-deep-clean-option="programApplyPolicy" value="direct" ${programApplyPolicy === 'direct' ? 'checked' : ''}>
                                            <span class="blai-deep-clean-mode-copy"><strong>直接应用</strong><small>按批处理并直接保存，不进入批改</small></span>
                                        </label>
                                        <label class="blai-deep-clean-mode-option">
                                            <input type="radio" name="blai-deep-clean-program-apply-policy" data-deep-clean-option="programApplyPolicy" value="review" ${programApplyPolicy === 'review' ? 'checked' : ''}>
                                            <span class="blai-deep-clean-mode-copy"><strong>批改后应用</strong><small>每批处理后进入批改，可调整结果</small></span>
                                        </label>
                                    </div>
                                ` : ''}
                                <label class="blai-deep-clean-mode-option">
                                    <input type="radio" name="blai-deep-clean-processing-mode" data-deep-clean-option="processingMode" value="program-ai" ${selection.processingMode === 'program-ai' ? 'checked' : ''}>
                                    <span class="blai-deep-clean-mode-copy"><strong>程序 + AI</strong></span>
                                </label>
                            </div>
                        </fieldset>
                        ${programModeSelected ? '' : renderAiBatchOption(selection, settings)}
                        <fieldset class="blai-deep-clean-option"><legend>消息 AI 范围</legend><div class="blai-deep-clean-option-choices" role="group" aria-label="消息 AI 范围"><button type="button" data-deep-clean-option-choice="messageAiScope" data-deep-clean-option-value="body" aria-pressed="${selection.messageAiScope === 'body'}">仅正文</button><button type="button" data-deep-clean-option-choice="messageAiScope" data-deep-clean-option-value="whole-message" aria-pressed="${selection.messageAiScope === 'whole-message'}">整条消息</button></div></fieldset>
                    </div>
                </section>
                    </div>
                </details>
            </aside>
            <main class="blai-deep-clean-main">
                <header class="blai-deep-clean-resource-header">
                    <div><h3 id="blai-deep-clean-final-title">选择资源</h3><p>共选择 <strong>${totalSelected}</strong> 项</p></div>
                    <div class="blai-deep-clean-resource-tabs" role="tablist" aria-label="资源类型">
                        ${tabs.map(([kind, label, count]) => `<button id="blai-deep-clean-${kind}-tab" type="button" role="tab" data-deep-clean-resource-tab="${kind}" aria-controls="blai-deep-clean-${kind}-panel" aria-selected="${activeTab === kind}">${label}<span>${count}</span></button>`).join('')}
                    </div>
                </header>
                <div class="blai-deep-clean-resource-workspace">
                        ${renderDeepCleanResourcePanel({ ...deepCleanResourcePanelOptions(selection, activeTab), kind: activeTab })}
                    <p class="blai-deep-clean-shujuku-note">Shujuku 跟随所选聊天分支，不单独建立处理范围或单元格选择；冻结时只读回放 Shujuku V1 / V2 数据并读取有效业务单元格。</p>
                </div>
                <footer class="blai-deep-clean-selection-actions">
                    <button id="blai-deep-clean-close" class="blai-deep-clean-secondary-action" type="button">取消并关闭</button>
                    <button id="blai-deep-clean-scan" class="blai-deep-clean-primary-action" type="button">开始深度清理<i class="fas fa-arrow-right" aria-hidden="true"></i></button>
                </footer>
            </main>
        </div>
    `);
    offerDeepCleanTourFirstUse();
}

