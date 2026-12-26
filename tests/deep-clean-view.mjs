import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { installGlobals } from './helpers/globals.mjs';
import { getTextDiffOperations } from '../src/diff/compare.js';
import { resolveDeepCleanReviewedText } from '../src/deepClean/review.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { extensionName, defaultSettings } from '../src/settings/defaults.js';
import { builtinPresetName } from '../src/presets/builtin.js';
import { freezeDeepCleanInput } from '../src/deepClean/selection.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { deriveDeepCleanCompletionSummary } from '../src/deepClean/summary.js';
import {
    renderDeepCleanApplyProgress,
    renderDeepCleanBatchProgress,
    renderDeepCleanComplete,
    renderDeepCleanInitialSelection,
    renderDeepCleanLookaheadProgress,
    renderDeepCleanReview,
    renderDeepCleanScanProgress,
    renderDeepCleanScanResult,
    renderDeepCleanStopped,
    showDeepCleanInitialSelectionError,
    updateDeepCleanSelectionProjection,
} from '../src/deepClean/view.js';
import { bindDeepCleanEvents } from '../src/deepClean/events.js';
import { renderDiagnostics } from '../src/diagnostics/view.js';

function makeSelection() {
    return {
        inventory: {
            current: { chatKey: 'chat-a', characterKey: 'char-a', groupChat: false },
            characters: [
                { characterKey: 'char-a', displayLabel: 'Alpha', hasEmbeddedWorldBook: false },
                { characterKey: 'char&b', displayLabel: 'Beta', hasEmbeddedWorldBook: false },
            ],
            chats: [
                { key: 'char-a/chat-a', characterKey: 'char-a', chatId: 'chat-a', displayLabel: 'Alpha / first' },
                { key: 'char&b/chat&b', characterKey: 'char&b', chatId: 'chat&b', displayLabel: 'Beta / second' },
            ],
            personas: [], worldBooks: [],
        },
        characterKeys: [], chatKeys: [], personaKeys: [], worldBookKeys: [],
        presetName: '', processingMode: 'program', programApplyPolicy: 'direct', messageAiScope: 'body',
    };
}

function installViewFixture(t) {
    const previousContext = { ...getAppContext() };
    const previousState = { ...deepCleanRuntimeState };
    t.after(() => {
        initAppContext(previousContext);
        Object.assign(deepCleanRuntimeState, previousState);
    });
    const elements = new Map();
    const handlers = new Map();
    let id = 0;
    function element(tag = 'div', selector = '') {
        const node = {
            tagName: tag.toUpperCase(), selector, id: selector.match(/^#([\w-]+)/u)?.[1] || selector,
            attributes: {}, properties: {}, children: [], value: '', text: '', checked: false,
            htmlWrites: 0, focused: 0,
            getAttribute(name) { return this.attributes[name] ?? null; },
            setAttribute(name, value) { this.attributes[name] = String(value); },
            focus() { this.focused++; document.activeElement = this; },
            querySelector(child) { return query(child, this)[0] || null; },
        };
        return node;
    }
    function matches(node, selector) {
        const attribute = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/u);
        if (attribute) return Object.hasOwn(node.attributes, attribute[1]) && (attribute[2] === undefined || node.attributes[attribute[1]] === attribute[2]);
        if (selector.startsWith('#')) {
            const idMatch = selector.match(/^#([\w-]+)/u)?.[1];
            if (node.id !== idMatch) return false;
            return !selector.includes(' ') || selector.endsWith(' span') && node.tagName === 'SPAN';
        }
        if (selector.startsWith('.')) return node.selector === selector;
        if (selector === 'p') return node.tagName === 'P';
        return node.selector === selector;
    }
    function query(selector, root = null) {
        return [...elements.values()].filter(node => matches(node, selector) && (!root || node.parent === root || node.ancestors?.includes(root)));
    }
    function wrap(nodes) {
        const list = Array.isArray(nodes) ? nodes : [nodes];
        const api = {
            0: list[0], length: list.length,
            attr(name, value) { if (value === undefined) return list[0]?.getAttribute(name); for (const node of list) node.setAttribute(name, value); return api; },
            removeAttr(name) { for (const node of list) delete node.attributes[name]; return api; },
            prop(name, value) { if (value === undefined) return list[0]?.properties[name]; for (const node of list) node.properties[name] = value; return api; },
            val(value) { if (value === undefined) return list[0]?.value || ''; for (const node of list) node.value = String(value); return api; },
            text(value) { if (value === undefined) return list[0]?.text || ''; for (const node of list) node.text = String(value); return api; },
            html(value) {
                if (value === undefined) return list[0]?.html || '';
                for (const node of list) { node.html = String(value); node.htmlWrites++; }
                return api;
            },
            find(selector) { const results = list.flatMap(node => query(selector, node)); return wrap([...new Set(results)]); },
            closest(selector) { return wrap(list[0]?.closestNode?.[selector] || []); },
            next(selector) { return wrap(list[0]?.next?.[selector] || []); },
            trigger(event) { if (event === 'focus') list[0]?.focus(); return api; },
            map(callback) { const values = list.map((node, index) => callback(index, node)); return { get: () => values }; },
        };
        return api;
    }
    const document = {
        activeElement: null,
        querySelector: selector => query(selector)[0] || null,
        getElementById: id => elements.get(id) || null,
    };
    const delegated = {
        off(type, selector) { handlers.delete(`${type}:${selector}`); return this; },
        on(type, selector, handler) { handlers.set(`${type}:${selector}`, handler); return this; },
    };
    t.after(installGlobals({
        document,
        $: selector => selector === document ? delegated : wrap(typeof selector === 'string' ? query(selector) : selector),
    }));
    const register = (selector, tag = 'div') => { const node = element(tag, selector); elements.set(node.id || `${tag}-${++id}`, node); return node; };
    for (const selector of ['#blai-deep-clean-workspace', '#blai-deep-clean-content', '#blai-deep-clean-header-actions', '#blai-deep-clean-eyebrow', '#blai-deep-clean-title', '#blai-deep-clean-description', '#blai-deep-clean-controls', '#blai-deep-clean-live']) register(selector);
    initAppContext({ extension_settings: { [extensionName]: { ...structuredClone(defaultSettings), guidedTourSeen: { main: true, deepClean: true } } } });
    const content = elements.get('blai-deep-clean-content');
    return {
        content, register, handlers,
        render(selection, kind = 'character') {
            deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
            deepCleanRuntimeState.deepCleanSelection = selection;
            $('#blai-deep-clean-workspace').attr('data-deep-clean-active-resource', kind);
            renderDeepCleanInitialSelection(selection, {});
            const panel = register(`#blai-deep-clean-${kind}-panel`);
            panel.setAttribute('data-deep-clean-resource-panel', kind);
            const search = register(`#blai-deep-clean-${kind}-search`, 'input');
            search.setAttribute('data-deep-clean-search', kind + 's');
            search.closestNode = { '[data-deep-clean-resource-panel]': [panel] };
            const list = element('div', '.blai-deep-clean-resource-list'); list.parent = panel; panel.ancestors = [];
            elements.set('resource-list', list);
            const summary = element('span', '.blai-deep-clean-resource-summary > span'); summary.parent = panel; summary.ancestors = [];
            summary.setAttribute('data-deep-clean-resource-count', '');
            elements.set('resource-summary', summary);
            const title = register('#blai-deep-clean-final-title', 'h3');
            const total = register('selection-total', 'p'); title.next = { p: [total] };
            for (const kind of ['character', 'chat', 'persona', 'world-book']) {
                const tab = register(`#blai-deep-clean-${kind}-tab`, 'button');
                const badge = element('span', `#blai-deep-clean-${kind}-tab span`); badge.parent = tab;
                elements.set(`${kind}-badge`, badge);
            }
            return { content, panel, search, list, summary, total };
        },
    };
}

test('settings and summary start collapsed in the single-column layout at larger font sizes', t => {
    const { content } = installViewFixture(t);
    $('#blai-deep-clean-workspace')[0].clientWidth = content.clientWidth = 860;
    t.after(installGlobals({ getComputedStyle: node => node.style }));
    for (const [fontSize, open] of [['14px', true], ['22.4px', false]]) {
        content.style = { fontSize };
        renderDeepCleanInitialSelection(makeSelection());
        assert.equal(/<details id="blai-deep-clean-controls"[^>]* open/u.test(content.html), open);
        renderDeepCleanScanProgress();
        assert.equal(/<details class="blai-deep-clean-batch-body" open/u.test(content.html), open);
    }
});

test('AI batch choices and previews follow the API and keep manual choices across ruleset switches', t => {
    const fixture = installViewFixture(t);
    const presets = {
        [builtinPresetName]: { aiRewrite: { maxItemsPerRequest: 10 } },
        small: { aiRewrite: { maxItemsPerRequest: 2, maxTokens: 1700 } },
    };
    getAppContext().extension_settings[extensionName].presets = presets;
    Object.assign(getAppContext().extension_settings[extensionName].aiRewrite, { maxTokens: 4500, maxItemsPerRequest: 7 });
    const selection = { ...makeSelection(), presetName: builtinPresetName };
    const { content } = fixture.render(selection);
    assert.doesNotMatch(content.html, /data-deep-clean-option="aiBatchMode"/u);
    assert.doesNotMatch(content.html, /Max Tokens/u);
    bindDeepCleanEvents();
    const change = (key, value) => {
        const select = fixture.register('#' + key, 'select');
        select.setAttribute('data-deep-clean-option', key);
        select.value = value;
        fixture.handlers.get('change:[data-deep-clean-option]').call(select);
        return select;
    };
    change('processingMode', 'program-ai');
    assert.match(content.html, /Max Tokens 4500/u);
    assert.match(content.html, /value="preset" selected>按 AI 设置.*7 个目标/u);
    change('aiBatchMode', 'stable');
    assert.equal(freezeDeepCleanInput(selection).aiBatchMode, 'stable');
    change('processingMode', 'program-ai');
    assert.match(content.html, /value="stable" selected>稳定.*10 条.*20 个目标/u);
    change('aiBatchMode', 'preset');
    const input = freezeDeepCleanInput(selection);
    assert.equal(input.aiBatchMode, 'preset');
    change('aiBatchMode', 'balanced');
    const contentWrites = content.htmlWrites;
    change('presetName', 'small');
    assert.equal(content.htmlWrites, contentWrites);
    change('processingMode', 'program-ai');
    assert.match(content.html, /value="balanced" selected>均衡.*20 条.*40 个目标/u);
    assert.match(content.html, /Max Tokens 4500/u);
    assert.match(content.html, /按 AI 设置.*7 个目标/u);
    change('aiBatchMode', 'unknown');
    assert.equal(freezeDeepCleanInput(selection).aiBatchMode, 'balanced');
    assert.equal(presets.small.aiRewrite.maxItemsPerRequest, 2);
    assert.equal(input.aiBatchMode, 'preset');
    assert.equal(input.aiConnection.maxItemsPerRequest, 7);
});

test('深度清理 uses the same name for the workspace, tour, ruleset and scan action', t => {
    const { content } = installViewFixture(t).render(makeSelection());
    assert.equal($('#blai-deep-clean-title').text(), '深度清理');
    assert.match($('#blai-deep-clean-header-actions').html(), /aria-label="取消并关闭"/u);
    assert.match(content.html, /blai-deep-clean-panel/u);
    assert.match(content.html, /id="blai-deep-clean-scan"[^>]*disabled/u);
    assert.doesNotMatch(content.html, /快速选择|指定角色|酒馆全部|deep-clean-quick|deep-clean-specified|消息 AI 范围/u);
    assert.match(content.html, /aria-label="深度清理规则集"/u);
    assert.match(content.html, /开始深度清理/u);
});

test('resource selection updates only the active list and preserves search', t => {
    const fixture = installViewFixture(t);
    const selection = makeSelection();
    const dom = fixture.render(selection);
    const contentWrites = dom.content.htmlWrites;
    const search = dom.search;
    const list = dom.list;
    selection.characterKeys = ['char&b'];
    updateDeepCleanSelectionProjection(selection, { kind: 'character' });
    assert.equal(dom.content.htmlWrites, contentWrites);
    assert.equal($('#blai-deep-clean-character-search')[0], search);
    assert.equal(list.htmlWrites, 1);
    assert.match(list.html, /data-deep-clean-value="char%26b" checked/u);
    assert.ok(list.html.indexOf('Beta') < list.html.indexOf('Alpha'), 'selected resources stay before unselected resources');
    assert.match(dom.summary.html, /已选择 <strong>1<\/strong>/u);
    assert.match(dom.total.html, /共选择 <strong>1<\/strong>/u);
    assert.equal($('#blai-deep-clean-character-tab span').text(), '1');
    search.value = 'Beta';
    updateDeepCleanSelectionProjection(selection, { kind: 'character', searchName: 'characters' });
    assert.equal($('#blai-deep-clean-character-search')[0], search);
    assert.doesNotMatch(list.html, /Alpha/u);
    assert.match(list.html, /Beta/u);
    assert.equal(dom.content.htmlWrites, contentWrites);
});

test('manual chat selection preserves the filter without expanding the scope', t => {
    const fixture = installViewFixture(t);
    const selection = { ...makeSelection(), presetName: 'p' };
    getAppContext().extension_settings[extensionName].presets = { p: { rules: [] } };
    const { content, list, search, total } = fixture.render(selection, 'chat');
    const scan = fixture.register('#blai-deep-clean-scan', 'button');
    const writes = content.htmlWrites;
    search.value = 'Beta';
    const choice = fixture.register('#choice', 'input');
    choice.setAttribute('data-deep-clean-resource', 'chat');
    choice.setAttribute('data-deep-clean-value', 'char%26b%2Fchat%26b');
    bindDeepCleanEvents();
    assert.equal(fixture.handlers.has('click:[data-deep-clean-quick]'), false);
    assert.equal(fixture.handlers.has('change:[data-deep-clean-specified]'), false);
    const change = fixture.handlers.get('change:[data-deep-clean-resource]');
    choice.checked = true;
    change.call(choice);
    const input = freezeDeepCleanInput(selection);
    assert.deepEqual(input.chatKeys, ['char&b/chat&b']);
    assert.deepEqual(input.characterKeys, []);
    assert.match(list.html, /data-deep-clean-value="char%26b%2Fchat%26b" checked/u);
    assert.doesNotMatch(list.html, /Alpha/u);
    assert.match(total.html, /共选择 <strong>1<\/strong>/u);
    assert.equal($('#blai-deep-clean-chat-tab span').text(), '1');
    assert.equal($('#blai-deep-clean-character-tab span').text(), '0');
    assert.equal(scan.properties.disabled, false);
    choice.checked = false;
    change.call(choice);
    assert.equal(scan.properties.disabled, true);
    assert.doesNotMatch(list.html, / checked/u);
    assert.match(total.html, /共选择 <strong>0<\/strong>/u);
    assert.equal(content.htmlWrites, writes);
});

test('the protected persona tab explains the exclusion and offers no bulk selection', t => {
    const fixture = installViewFixture(t);
    const selection = { ...makeSelection(), protectPersonaDescription: true };
    const { content } = fixture.render(selection, 'persona');
    assert.match(content.html, /已开启「保护人设描述」/u);
    assert.doesNotMatch(content.html, /data-deep-clean-search-selection="persona"|data-deep-clean-resource="persona"/u);
});

test('refreshing the resource count preserves both search selection actions', t => {
    const fixture = installViewFixture(t);
    const selection = makeSelection();
    const { content, panel, summary } = fixture.render(selection, 'chat');
    const actions = fixture.register('.blai-deep-clean-search-selection-actions', 'span');
    actions.parent = panel;
    assert.match(content.html, /data-deep-clean-search-selection-action="select"/u);
    assert.match(content.html, /data-deep-clean-search-selection-action="deselect"/u);
    selection.chatKeys = ['char-a/chat-a'];
    updateDeepCleanSelectionProjection(selection, { kind: 'chat' });
    assert.equal(actions.htmlWrites, 0);
    assert.equal(actions.properties.hidden, true);
    $('#blai-deep-clean-chat-search').val('Beta');
    updateDeepCleanSelectionProjection(selection, { kind: 'chat', searchName: 'chats' });
    assert.equal(actions.properties.hidden, false);
    assert.match(summary.html, /匹配 1 项/u);
    $('#blai-deep-clean-chat-search').val('nothing');
    updateDeepCleanSelectionProjection(selection, { kind: 'chat', searchName: 'chats' });
    assert.equal(actions.properties.hidden, true);
    $('#blai-deep-clean-chat-search').val('');
    updateDeepCleanSelectionProjection(selection, { kind: 'chat', searchName: 'chats' });
    assert.match(content.html, /<span data-deep-clean-resource-count>/u);
    assert.match(summary.html, /已选择 <strong>1<\/strong>/u);
});

function installProgressFixture(t) {
    const { register, content } = installViewFixture(t);
    const nodes = {};
    for (const [name, selector, tag] of [
        ['detail', '[data-deep-clean-progress-detail]', 'p'],
        ['stage', '[data-deep-clean-progress-stage]', 'span'],
        ['progress', '[data-deep-clean-progress-value]', 'progress'],
        ['summary', '[data-deep-clean-batch-summary]', 'aside'],
        ['status', '.blai-deep-clean-batch-status', 'p'],
        ['lookahead', '#blai-deep-clean-lookahead', 'aside'],
    ]) {
        nodes[name] = register(selector, tag);
        nodes[name].parent = content;
        const attribute = selector.match(/^\[([^\]]+)\]$/u)?.[1];
        if (attribute) nodes[name].setAttribute(attribute, '');
    }
    nodes.status.parent = nodes.summary;
    nodes.summary.ancestors = [content];
    nodes.status.ancestors = [content, nodes.summary];
    nodes.lookahead.parent = null;
    const syncSummary = () => {
        const key = content.html.match(/data-deep-clean-batch-key="([^"]*)"/u)?.[1] || '';
        nodes.summary.setAttribute('data-deep-clean-batch-key', key);
    };
    return { content, nodes, syncSummary };
}

function progressRun() {
    return {
        input: { processingMode: 'program-ai', programApplyPolicy: 'review' },
        contentItems: [
            { kind: 'character-description', locator: { characterKey: 'char-a' }, originalText: 'first' },
            { kind: 'character-description', locator: { characterKey: 'char&b' }, originalText: 'second' },
        ],
    };
}

test('stopping a review save shows the pending state, previous receipts and escaped failures once', async t => {
    const fixture = installViewFixture(t);
    const { content } = fixture;
    bindDeepCleanEvents();
    const stop = fixture.register('#blai-deep-clean-stop', 'button');
    const apply = fixture.register('#blai-deep-clean-apply', 'button');
    initAppContext({ getSillyTavernContext: () => ({}), setWorldInfoCache() {} });
    const run = {
        input: { processingMode: 'program', programApplyPolicy: 'review', characterKeys: [], chats: [] },
        scanResult: { affectedItemIndexes: [0, 1, 2], affectedItemCount: 3, scannedItemCount: 3 },
        contentItems: [{
            kind: 'external-world-book-entry', originalText: 'old',
            locator: { worldBookKey: '<book>', entryKey: 'a' },
        }],
    };
    deepCleanRuntimeState.deepCleanPhase = 'review';
    deepCleanRuntimeState.deepCleanSelection = {
        run, aiBatchSummaries: [],
        applyResults: [{ unitResults: [{ status: 'applied', itemIndexes: [1] }] }],
        currentReviewSession: {
            processedRun: run, reviewItemIndexes: [0],
            reviewItems: [{ itemIndex: 0, blocks: [{ type: 'equal', runs: [{ text: 'new' }] }] }],
        },
    };
    let pendingText;
    let pendingWrites;
    t.mock.method(globalThis, 'fetch', async path => {
        if (path === '/api/worldinfo/get') return { ok: true, json: async () => ({ entries: { a: { content: 'old' } } }) };
        fixture.handlers.get('click:#blai-deep-clean-stop').call(stop);
        pendingText = stop.text;
        pendingWrites = content.htmlWrites;
        return { ok: false, status: 409 };
    });
    await fixture.handlers.get('click:#blai-deep-clean-apply').call(apply);
    assert.match(pendingText, /正在停止/);
    assert.equal(content.htmlWrites, pendingWrites + 1);
    assert.match(content.html, /已停止/);
    assert.match(content.html, /成功应用 1 项/);
    assert.match(content.html, /写入失败或需复核 1 项/);
    assert.match(content.html, /&lt;book&gt;.*409/);
    assert.doesNotMatch(content.html, /<book>|所有批次均已处理|保留原文|NaN/);
});

function installReviewFixture(t, WorkerOverride) {
    const { content, handlers, register } = installViewFixture(t);
    getAppContext().extension_settings[extensionName].logLevel = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const workers = [];
    class Worker {
        constructor() { workers.push(this); }
        postMessage({ pairs: [{ oldText, newText }] }) {
            const reply = this.onmessage;
            this.finish = () => reply({ data: { result: [getTextDiffOperations(oldText, newText)] } });
        }
        terminate() { this.terminated = true; }
    }
    t.after(installGlobals({ Worker: WorkerOverride ?? Worker, HTMLElement: class {} }));
    bindDeepCleanEvents();
    const blocks = [
        { type: 'equal', runs: [{ source: 'original', text: 'old' }] },
        { type: 'diff', active: 'new', oldRuns: [{ text: 'A' }], newRuns: [{ text: 'B' }] },
    ];
    const session = {
        processedRun: { contentItems: [{ originalText: 'oldA' }, { originalText: 'next' }] },
        currentItemIndex: 0, reviewItemIndexes: [0, 1], viewMode: 'review',
        reviewItems: [{ itemIndex: 0, blocks }, { itemIndex: 1, blocks: [{ type: 'equal', runs: [{ text: 'next' }] }] }],
    };
    deepCleanRuntimeState.deepCleanPhase = 'review';
    deepCleanRuntimeState.deepCleanSelection = {
        run: {
            input: { processingMode: 'program', characterKeys: [], chats: [] },
            scanResult: { affectedItemIndexes: [0, 1, 2], affectedItemCount: 3, scannedItemCount: 3 },
        },
        aiBatchSummaries: [],
        applyResults: [{ unitResults: [{ status: 'applied', itemIndexes: [2] }] }],
        currentReviewSession: session,
    };
    const equal = register('review-equal');
    const branch = register('review-branch');
    for (const block of [equal, branch]) {
        block.parent = content;
        block.setAttribute('contenteditable', 'plaintext-only');
    }
    equal.setAttribute('data-deep-clean-review-equal-block-index', '0');
    branch.setAttribute('data-deep-clean-review-block-index', '1');
    const edit = (text, block = equal) => {
        block.innerText = text;
        const selector = block === equal ? '[data-deep-clean-review-equal-block-index]' : '[data-deep-clean-review-block-branch].is-active';
        handlers.get('input:' + selector).call(block);
    };
    const click = (selector, button = register(selector, 'button')) => handlers.get('click:' + selector).call(button);
    return { workers, content, click, register, session, blocks, equal, branch, edit };
}

test('rapid edits compare only the latest text after a pause and keep manual runs', async t => {
    const { workers, edit, blocks } = installReviewFixture(t);
    for (let i = 1; i <= 24; i++) {
        t.mock.timers.tick(40);
        edit('old' + i);
        await settle();
    }
    t.mock.timers.tick(119);
    await settle();
    assert.equal(workers.length, 0);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(workers.length, 1);
    workers[0].finish();
    await settle();
    assert.deepEqual(blocks[0].runs, [{ source: 'original', text: 'old' }, { source: 'manual', text: '24' }]);
});

test('branch and view switches flush pending edits and wait for the latest comparison', async t => {
    const { workers, edit, branch, blocks, content, click, register, session } = installReviewFixture(t);
    edit('edited', branch);
    branch.setAttribute('data-deep-clean-review-block-branch', 'old');
    branch.classList = { contains: () => false };
    click('[data-deep-clean-review-block-branch]', branch);
    await settle();
    assert.equal(blocks[1].active, 'new');
    workers[0].finish();
    await settle();
    assert.equal(blocks[1].active, 'old');
    assert.match(content.html, /edited/);

    edit('old!', branch);
    edit('first');
    const view = register('view', 'button');
    view.setAttribute('data-deep-clean-review-view', 'final');
    const switching = click('[data-deep-clean-review-view]', view);
    await settle();
    assert.equal(workers.length, 3);
    edit('latest');
    assert.equal(workers[2].terminated, true);
    workers[1].finish();
    workers[2].finish();
    await settle();
    assert.equal(session.viewMode, 'review');
    workers[3].finish();
    await switching;
    assert.match(content.html, /latestold!/);
});

test('navigation waits for the pending comparison without a timer delay', async t => {
    const { workers, edit, click, session } = installReviewFixture(t);
    edit('before-nav');
    const navigation = click('[data-deep-clean-review-nav]');
    await settle();
    assert.equal(session.currentItemIndex, 0);
    workers[0].finish();
    await navigation;
    assert.equal(session.currentItemIndex, 1);
    assert.equal(resolveDeepCleanReviewedText(session, 0), 'before-navB');
});

test('apply locks both plaintext editors while flushing the edit that restores the original', async t => {
    const { workers, edit, click, equal, branch, session } = installReviewFixture(t);
    edit('A', branch);
    const apply = click('#blai-deep-clean-apply');
    for (const block of [equal, branch]) assert.equal(block.getAttribute('contenteditable'), 'false');
    await settle();
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'apply');
    workers[0].finish();
    await apply;
    assert.equal(resolveDeepCleanReviewedText(session, 0), 'oldA');
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'complete');
});

test('stop cancels both a queued edit and a running comparison without a late update', async t => {
    const { workers, edit, click, branch, session } = installReviewFixture(t);
    edit('late');
    t.mock.timers.tick(120);
    await settle();
    edit('queued', branch);
    click('#blai-deep-clean-stop');
    assert.equal(workers[0].terminated, true);
    workers[0].finish();
    t.mock.timers.tick(500);
    await settle();
    assert.equal(workers.length, 1);
    assert.equal(resolveDeepCleanReviewedText(session, 0), 'oldB');
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'stopped');
});

for (const trigger of ['navigation', 'idle', 'apply']) {
    test(`a failed review edit on ${trigger} shows previous receipts once`, async t => {
        const { content, click, edit } = installReviewFixture(t, class { constructor() { throw new Error('comparison failed'); } });
        edit('edited');
        if (trigger === 'navigation') await click('[data-deep-clean-review-nav]');
        else if (trigger === 'apply') await click('#blai-deep-clean-apply');
        else t.mock.timers.tick(120);
        await settle();
        assert.match(content.html, /comparison failed/);
        assert.match(content.html, /成功应用 1 项/);
        assert.match(content.html, /2 项无写入回执/);
        assert.equal(content.htmlWrites, 1);
        assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
    });
}

test('an interrupted run shows prior writes, failed resources and missing receipts only for that run', t => {
    const { content } = installViewFixture(t);
    const summary = deriveDeepCleanCompletionSummary({
        run: {
            input: { characterKeys: [], chats: [], processingMode: 'program' },
            scanResult: { scannedItemCount: 5, affectedItemCount: 5, affectedItemIndexes: [0, 1, 2, 3, 4] },
        },
        aiBatchSummaries: [],
        applyResults: [
            { unitResults: [{ status: 'applied', itemIndexes: [0] }] },
            { unitResults: [{
                status: 'failed', itemIndexes: [1, 2], partialWrite: true,
                resourceType: 'world-book', resourceKey: '<book>', error: 'A & B',
            }] },
        ],
    }, { stopped: true });
    showDeepCleanInitialSelectionError({
        message: 'Deep Clean direct apply failed for every unit',
        deepCleanFailureCode: 'direct_apply_all_failed', deepCleanSummary: summary,
    });
    assert.match(content.html, /当前批次/u);
    assert.match(content.html, /已保存的修改不会回滚/u);
    assert.match(content.html, /成功应用 1 项/u);
    assert.match(content.html, /写入失败或需复核 2 项/u);
    assert.match(content.html, /2 项无写入回执/u);
    assert.match(content.html, /1 个写入单元/u);
    assert.match(content.html, /&lt;book&gt;：A &amp; B/u);
    assert.doesNotMatch(content.html, /<book>|every unit|所有批次均已处理|保留原文|NaN/u);

    showDeepCleanInitialSelectionError(new Error('Deep Clean 读取 <失败>'));
    assert.match(content.html, /深度清理 · 读取 &lt;失败&gt;/u);
    assert.doesNotMatch(content.html, /成功应用|回滚|&lt;book&gt;/u);
});

test('empty runs lead with the write outcome and keep zero AI counts in a closed disclosure', t => {
    const { content } = installViewFixture(t);
    const run = {
        input: { characterKeys: [], chats: ['first'], processingMode: 'program-ai' },
        scanResult: { scannedItemCount: 0, affectedItemCount: 0, affectedItemIndexes: [] },
    };
    const lifecycle = { run, aiBatchSummaries: [], applyResults: [] };
    $('#blai-deep-clean-live').text('正在写入');
    renderDeepCleanComplete(deriveDeepCleanCompletionSummary(lifecycle));
    assert.equal($('#blai-deep-clean-title').text(), '深度清理');
    assert.match($('#blai-deep-clean-header-actions').html(), /aria-label="关闭"/u);
    assert.match($('#blai-deep-clean-live').text(), /已完成.*没有写入/u);
    assert.match(content.html, /未扫描到可处理的内容[\s\S]*成功应用[\s\S]*处理范围[\s\S]*扫描内容项[\s\S]*受影响内容项/u);
    assert.match(content.html, /<details[^>]*>\s*<summary>[\s\S]*AI 处理明细[\s\S]*未发起 AI 请求[\s\S]*<\/summary>/u);
    assert.doesNotMatch(content.html, /<details[^>]* open|Content Items|Program \+ AI|NaN|undefined/u);
    assert.equal(content.html.split('</summary>')[1].match(/<dd>0<\/dd>/gu).length, 13);
    assert.match(content.html, /id="blai-deep-clean-close"[^>]*>关闭<\/button>/u);

    run.input.processingMode = 'program';
    run.scanResult.scannedItemCount = 1024;
    renderDeepCleanComplete(deriveDeepCleanCompletionSummary(lifecycle));
    assert.match(content.html, /没有命中规则[\s\S]*扫描内容项<\/dt>\s*<dd>1,024/u);
    assert.doesNotMatch(content.html, /未扫描到|AI 处理明细|<details|失败 \/ 需复核资源/u);
});

test('oversized content explains skipped AI work without counting it as a failure', t => {
    const { content } = installViewFixture(t);
    const summary = deriveDeepCleanCompletionSummary({
        run: {
            input: { characterKeys: ['a'], chats: [], processingMode: 'program-ai' },
            scanResult: { scannedItemCount: 1, affectedItemCount: 1, affectedItemIndexes: [0] },
        },
        aiBatchSummaries: [{ requestCount: 0, partialRequestCount: 0, failedRequestCount: 0,
            oversizedItemIndexes: [0], failedItemIndexes: [] }],
        applyResults: [{ unitResults: [{ status: 'applied', itemIndexes: [0] }] }],
    });
    renderDeepCleanComplete(summary);
    assert.match(content.html, /成功应用<\/dt>\s*<dd>1<\/dd>/u);
    assert.match(content.html, /<small>[^<]*未发起 AI 请求[^<]*1 项因超长跳过 AI<\/small>/u);
    assert.doesNotMatch(content.html, /存在失败项|NaN|undefined/u);
});

test('the stopped screen replaces stale progress without inventing missing receipts', t => {
    const { content } = installViewFixture(t);
    renderDeepCleanScanProgress();
    renderDeepCleanStopped();
    assert.match($('#blai-deep-clean-live').text(), /已停止/u);
    assert.doesNotMatch($('#blai-deep-clean-header-actions').html(), /停止处理/u);
    assert.match(content.html, /blai-deep-clean-panel[\s\S]*已停止[\s\S]*未应用的修改已丢弃/u);
    assert.doesNotMatch(content.html, /成功应用|保留原文|AI 处理明细|已完成/u);
});

test('completion reports failed items separately from applied and retained items across batches', t => {
    const { content } = installViewFixture(t);
    const lifecycle = {
        run: {
            input: { characterKeys: ['fixture.png'], chats: [], processingMode: 'program' },
            scanResult: { scannedItemCount: 6, affectedItemCount: 6, affectedItemIndexes: [0, 1, 2, 3, 4, 5] },
        },
        aiBatchSummaries: [],
        applyResults: [
            { unitResults: [{ status: 'applied', itemIndexes: [0, 1, 2] }] },
            { unitResults: [{ status: 'failed', partialWrite: true, itemIndexes: [3, 4], resourceType: 'character', resourceKey: 'fixture.png', error: 'conflict' }] },
        ],
    };
    renderDeepCleanComplete(deriveDeepCleanCompletionSummary(lifecycle));
    assert.match(content.html, /已完成，存在失败项/u);
    assert.match($('#blai-deep-clean-live').text(), /存在失败项/u);
    assert.match(content.html, /1 个写入单元可能已部分生效[\s\S]*角色<\/strong> fixture\.png：conflict[\s\S]*处理范围/u);
    assert.match(content.html, /有 2 项写入失败或需复核/u);
    assert.match(content.html, /成功应用<\/dt>\s*<dd>3<\/dd>/u);
    assert.match(content.html, /保留原文<\/dt>\s*<dd>1<\/dd>/u);
    assert.match(content.html, /写入失败或需复核<\/dt>\s*<dd>2<\/dd>/u);
    assert.match(content.html, /fixture\.png：conflict/u);
    assert.doesNotMatch(content.html, /均已得到最终结果/u);

    lifecycle.applyResults[1].unitResults[0].status = 'applied';
    renderDeepCleanComplete(deriveDeepCleanCompletionSummary(lifecycle));
    assert.match(content.html, /<h3>已完成<\/h3>/u);
    assert.match(content.html, /写入失败或需复核<\/dt>\s*<dd>0<\/dd>/u);
    assert.doesNotMatch(content.html, /存在失败项|部分生效|fixture\.png|conflict/u);
});

test('completion separates failed AI items from successful fallback writes', t => {
    const { content } = installViewFixture(t);
    renderDeepCleanComplete({
        characterResourceCount: 1, chatBranchResourceCount: 0, scannedItemCount: 2, affectedItemCount: 2,
        hasFailures: true,
        appliedItemCount: 2, retainedOriginalItemCount: 0, failedItemCount: 0,
        totalAiRequestCount: 1, successfulAiRequestCount: 0, partialAiRequestCount: 1, failedAiRequestCount: 0,
        aiChangedItemCount: 0, aiUnchangedItemCount: 1,
        aiAttemptCount: 2, aiRecoveryCount: 1, aiRecoveredRequestCount: 0,
        aiFailedItemCount: 1, aiFailedAppliedItemCount: 1, aiFailedOriginalItemCount: 0, oversizedAiItemCount: 0,
    });
    assert.match(content.html, /已完成，存在失败项/);
    assert.match(content.html, /1 项 AI 处理失败[\s\S]*<details[\s\S]*计划 1 组[\s\S]*尝试调用 2 次/u);
    assert.match(content.html, /部分成功<\/dt>\s*<dd>1/);
    assert.match(content.html, /AI 实际修改<\/dt>\s*<dd>0/);
    assert.match(content.html, /AI 返回原文<\/dt>\s*<dd>1/);
    assert.match(content.html, /AI 尝试调用<\/dt>\s*<dd>2/);
    assert.match(content.html, /额外恢复请求<\/dt>\s*<dd>1/);
    assert.match(content.html, /恢复成功组数<\/dt>\s*<dd>0/);
    assert.match(content.html, /AI 处理失败/);
    assert.match(content.html, /已应用其他结果<\/dt>\s*<dd>1/);
    assert.doesNotMatch(content.html, /AI 失败保留原文/);
});

test('completion escapes host resource labels once and preserves a zero key', t => {
    const { content } = installViewFixture(t);
    renderDeepCleanComplete({
        characterResourceCount: 1, chatBranchResourceCount: 0, scannedItemCount: 1, affectedItemCount: 1,
        hasFailures: true, appliedItemCount: 0, retainedOriginalItemCount: 0, failedItemCount: 1,
        failedUnits: [{ resourceType: '<host>', resourceKey: 0, error: `"A" & 'B'` },
            { resourceType: 'chat', resourceKey: 'Deep Clean <book>', error: 'Deep Clean 读取失败' }],
    });
    assert.ok(content.html.includes('<strong>&lt;host&gt;</strong> 0：&quot;A&quot; &amp; &#39;B&#39;'));
    assert.match(content.html, /Deep Clean &lt;book&gt;：深度清理 · 读取失败/u);
});

test('completion explains that authentication failures stop subsequent requests', t => {
    const { content } = installViewFixture(t);
    renderDeepCleanComplete({ hasFailures: true, aiFailureCounts: { http_403: 1, auth_blocked: 3 } });
    assert.match(content.html, /API Key.*权限/);
});

test('only a confirmed reasoning budget exhaustion prompts advice in the result and diagnostics', t => {
    const fixture = installViewFixture(t);
    const panel = fixture.register('#blai-diagnostics-workspace-content');
    fixture.register('#blai-ai-debug-log').parent = panel;
    fixture.register('#blai-ai-monitor-output').parent = panel;
    const failure = { reason: 'output_truncated', finishReason: 'length', contentType: 'reasoning_only',
        contentLength: 0, completionTokens: 80, reasoningTokenCount: 80 };
    const summary = { hasFailures: true, aiFailureCounts: { output_truncated: 3 },
        recentAiFailures: [{ ...failure, contentType: 'text', contentLength: 10 }, failure] };
    renderDeepCleanComplete(summary);
    assert.match(fixture.content.html, /思考耗尽.*关闭思考/);
    renderDiagnostics({ latestFailure: { summary } });
    assert.match(panel.innerHTML, /输出达到长度限制 × 3/);
    assert.match(panel.innerHTML, /思考耗尽.*关闭思考/);
    for (const detail of [{ contentType: 'refusal' }, { contentLength: 1 }, { reasoningTokenCount: 45 },
        { completionTokens: 0, reasoningTokenCount: 0 }, { finishReason: 'stop' }, { reasoningTokenCount: undefined }]) {
        renderDeepCleanComplete({ ...summary, recentAiFailures: [{ ...failure, ...detail }] });
        assert.doesNotMatch(fixture.content.html, /思考耗尽/);
    }
});

test('diagnostics combine missing slots and only enable failure export for failures', t => {
    const fixture = installViewFixture(t);
    const panel = fixture.register('#blai-diagnostics-workspace-content');
    fixture.register('#blai-ai-debug-log').parent = panel;
    fixture.register('#blai-ai-monitor-output').parent = panel;
    renderDiagnostics({});
    assert.equal(panel.innerHTML.match(/暂无深度清理记录/gu)?.length, 1);
    assert.doesNotMatch(panel.innerHTML, /data-diagnostics-slot/u);
    assert.match(panel.innerHTML, /id="blai-diagnostics-clear-deep-clean"[^>]*disabled/u);
    renderDiagnostics({ lastSuccess: { outcome: 'success', endedAt: '2026-12-22T01:00:00Z' } });
    assert.match(panel.innerHTML, /<details[^>]*data-diagnostics-slot="lastSuccess"[^>]*>\s*<summary>[\s\S]*最近一次成功/u);
    assert.match(panel.innerHTML, /id="blai-diagnostics-export-failures"[^>]*disabled/u);
    assert.doesNotMatch(panel.innerHTML, /id="blai-diagnostics-clear-deep-clean"[^>]*disabled/u);
    assert.doesNotMatch(panel.innerHTML, /上一次失败|最近一次失败/u);
});

test('diagnostics distinguish write failures from AI failures without reclassifying older records', t => {
    const fixture = installViewFixture(t);
    const panel = fixture.register('#blai-diagnostics-workspace-content');
    fixture.register('#blai-ai-debug-log').parent = panel;
    fixture.register('#blai-ai-monitor-output').parent = panel;
    renderDiagnostics({
        latestFailure: { summary: {
            failedItemCount: 16, partialAiRequestCount: 1, failedAiRequestCount: 2, aiFailedItemCount: 3,
            totalAiRequestCount: 3, successfulAiRequestCount: 0, aiAttemptCount: 2,
            aiRecoveryCount: 1, aiRecoveredRequestCount: 0,
            aiRequestSettings: { configuredMaxTokens: 0, requestMaxTokens: 'unset', thinkingMode: 'max' },
            writeFailureCounts: { http_409: 1, conflict: 1 }, partialWriteUnitCount: 1,
            aiFailureCounts: { timeout: 1, http_429: 1, id_mismatch: 1 },
        } },
        previousFailure: { summary: { failedItemCount: 3, failedAiRequestCount: 1 } },
    });
    assert.match(panel.innerHTML, /写入失败或需复核<\/dt><dd>16/);
    assert.match(panel.innerHTML, /id="blai-diagnostics-export-log"[^>]*>.*导出日志/);
    assert.match(panel.innerHTML, /id="blai-diagnostics-clear-log"[^>]*>.*清除日志/);
    assert.match(panel.innerHTML, /id="blai-ai-monitor-export"[^>]*>.*导出上下文/);
    assert.match(panel.innerHTML, /id="blai-ai-monitor-source"[^>]*aria-label="AI 上下文来源"/);
    assert.match(panel.innerHTML, /type="radio"[^>]*value="rewrite"[^>]*>\s*<span>普通改写/);
    assert.match(panel.innerHTML, /type="radio"[^>]*value="deep-clean"[^>]*>\s*<span>深度清理/u);
    assert.match(panel.innerHTML, /id="blai-diagnostics-deep-clean-title"[^>]*>.*深度清理诊断/u);
    assert.match(panel.innerHTML, /data-diagnostics-slot="latestFailure"[\s\S]*展开安全 JSON/u);
    assert.doesNotMatch(panel.innerHTML, /id="blai-diagnostics-export-failures"[^>]*disabled/u);
    assert.match(panel.innerHTML, /导出文件.*聊天正文.*分享/);
    assert.match(panel.innerHTML, /id="blai-ai-monitor-clear"[^>]*>.*清除上下文/);
    assert.match(panel.innerHTML, /id="blai-diagnostics-export-failures"[^>]*>.*导出失败记录/);
    assert.match(panel.innerHTML, /AI 计划请求<\/dt><dd>3/);
    assert.match(panel.innerHTML, /设置的 Max Tokens<\/dt><dd>0/);
    assert.match(panel.innerHTML, /请求 max_tokens<\/dt><dd>未指定/);
    assert.match(panel.innerHTML, /请求思考模式<\/dt><dd>最高/);
    assert.equal(panel.innerHTML.match(/请求 max_tokens/g)?.length, 1);
    assert.match(panel.innerHTML, /AI 尝试调用<\/dt><dd>2/);
    assert.equal(panel.innerHTML.match(/额外恢复请求<\/dt><dd>1/g)?.length, 1);
    assert.equal(panel.innerHTML.match(/恢复成功组数<\/dt><dd>0/g)?.length, 1);
    assert.match(panel.innerHTML, /AI 请求成功<\/dt><dd>0/);
    assert.match(panel.innerHTML, /写入失败原因.*HTTP 409.*1.*内容冲突.*1/);
    assert.match(panel.innerHTML, /已写入需复核.*<\/dt><dd>1/);
    assert.match(panel.innerHTML, /AI 请求部分成功<\/dt><dd>1/);
    assert.match(panel.innerHTML, /AI 处理失败项<\/dt><dd>3/);
    assert.match(panel.innerHTML, /AI 失败原因.*超时.*1.*HTTP 429.*1.*ID 不匹配.*1/);
    assert.match(panel.innerHTML, /<dt>失败项<\/dt><dd>3/);
});

test('scan progress patches fixed fields and rebuilds for a new stage', t => {
    const { content, nodes, syncSummary } = installProgressFixture(t);
    const run = progressRun();
    let sourceReads = 0;
    run.contentItems = run.contentItems.map(item => ({
        ...item,
        get originalText() { sourceReads++; return item.originalText; },
    }));
    deepCleanRuntimeState.deepCleanSelection = { run };
    renderDeepCleanScanProgress({ stage: 'analyze', current: 0, total: 2 });
    assert.match(content.html, /aria-label="深度清理扫描进度"/u);
    syncSummary();
    const initialHtml = content.html;
    nodes.detail.text = '';
    renderDeepCleanScanProgress({ stage: 'analyze', current: 1, total: 2 });
    assert.equal(sourceReads, 2);
    assert.equal(content.html, initialHtml);
    assert.equal(nodes.stage.text, '50%');
    assert.equal(nodes.detail.text, '1 / 2');
    assert.equal(nodes.progress.getAttribute('value'), '1');
    assert.equal(nodes.progress.getAttribute('max'), '2');
    renderDeepCleanScanProgress({ stage: 'summarize' });
    assert.notEqual(content.html, initialHtml);
    assert.match(content.html, /汇总结果/u);
});

test('the scan checkpoint clears progress and reflects the frozen apply policy', t => {
    const { content } = installProgressFixture(t);
    for (const direct of [false, true]) {
        const run = progressRun();
        if (direct) run.input = { processingMode: 'program', programApplyPolicy: 'direct' };
        deepCleanRuntimeState.deepCleanSelection = { run };
        renderDeepCleanScanProgress({ stage: 'summarize' });
        assert.ok(content.getAttribute('data-deep-clean-progress-key'));
        renderDeepCleanScanResult({ scannedItemCount: 2, affectedByType: { Character: 1 } });
        assert.equal(content.getAttribute('data-deep-clean-progress-key'), null);
        assert.equal($('#blai-deep-clean-title').text(), '扫描结果');
        assert.match(content.html, /角色卡内容<\/span><strong>1<\/strong>/u);
        assert.match(content.html, direct ? /开始处理并直接应用/u : /开始处理审核批次/u);
    }
});

test('the review and next batch share escaped resource labels and the workspace actions', t => {
    const { content, nodes } = installProgressFixture(t);
    const run = progressRun();
    deepCleanRuntimeState.deepCleanSelection = { run };
    const next = { stage: 'prepared', itemIndexes: [1] };
    renderDeepCleanReview({ reviewItemIndexes: [] }, next);
    assert.match(content.html, /aria-label="深度清理审核"/u);
    renderDeepCleanLookaheadProgress(next);
    assert.ok(content.html.includes(nodes.lookahead.html));
    assert.match(nodes.lookahead.html, /角色 · char&amp;b · 描述/u);
    renderDeepCleanLookaheadProgress({ ...next, stage: 'failed', error: 'Deep Clean 下一批读取失败' });
    assert.match(nodes.lookahead.html, /深度清理 · 下一批读取失败/u);
    renderDeepCleanReview({
        processedRun: run, reviewItemIndexes: [1], currentItemIndex: 1,
        reviewItems: [{ itemIndex: 1, blocks: [] }],
    });
    assert.match(content.html, /<h3>角色 · char&amp;b · 描述<\/h3>/u);
    assert.match(content.html, /内容审核[\s\S]*对照[\s\S]*原版[\s\S]*净化后[\s\S]*最终/u);
    assert.match(content.html, /点选[\s\S]*直接编辑/u);
    assert.match(content.html, /下一个[\s\S]*blai-deep-clean-lookahead[\s\S]*正式应用本批修改/u);
    assert.match(content.html, /id="blai-deep-clean-apply"/u);
    assert.match($('#blai-deep-clean-header-actions').html(), /id="blai-deep-clean-stop"/u);
});

test('long review source remains available without hiding the message position', t => {
    const { content } = installProgressFixture(t);
    const source = '<story>'.repeat(16);
    const run = progressRun();
    run.contentItems[0] = { kind: 'assistant-swipe', locator: { chatId: source, messageIndex: 18, swipeIndex: 1 } };
    renderDeepCleanReview({
        processedRun: run, reviewItemIndexes: [0], currentItemIndex: 0, reviewItems: [{ itemIndex: 0, blocks: [] }],
    });
    assert.match(content.html, /<details class="blai-deep-clean-source"[\s\S]*消息 19 · Swipe 2/u);
    assert.ok(content.html.includes('&lt;story&gt;'.repeat(16)));
    assert.doesNotMatch(content.html, /<story>/u);
});

test('batch details group adjacent messages, preserve order and escape labels', t => {
    const { content } = installProgressFixture(t);
    const run = progressRun();
    run.contentItems = Array.from({ length: 11 }, (_, i) => ({
        kind: 'assistant-swipe',
        locator: { characterKey: 'a', chatId: i === 9 ? 'other' : '<branch>', messageIndex: i, swipeIndex: 0 },
    }));
    deepCleanRuntimeState.deepCleanSelection = { run };
    renderDeepCleanBatchProgress({ stage: 'ai-processing', completed: 1, planned: 4,
        itemIndexes: run.contentItems.map((_, i) => i), itemCount: 11, sourceCharacterCount: 4520 });
    assert.match(content.html, /处理进度[\s\S]*25%[\s\S]*已完成 1 \/ 4 组 AI 请求/u);
    assert.doesNotMatch(content.html, /<branch>|id="blai-deep-clean-stop"/u);
    assert.equal(content.html.match(/&lt;branch&gt;/gu).length, 2);
    assert.match(content.html, /消息 6[\s\S]*展开其余 3 项[\s\S]*消息 7[\s\S]*other[\s\S]*消息 11/u);
    assert.match($('#blai-deep-clean-header-actions').html(), /停止处理/u);
});

test('direct batches distinguish success, partial failure and total failure in the active step and announcement', t => {
    const { content } = installProgressFixture(t);
    const run = progressRun();
    run.input = { processingMode: 'program', programApplyPolicy: 'direct' };
    deepCleanRuntimeState.deepCleanSelection = { run };
    for (const [stage, expected] of [
        ['batch-applied', '批次已应用'],
        ['batch-partial', '批次部分失败'],
        ['batch-failed', '批次应用失败'],
    ]) {
        renderDeepCleanBatchProgress({ stage, itemIndexes: [0], completedBatchCount: 1 });
        const active = content.html.match(/<li\b[^>]*aria-current="step"[^>]*>([\s\S]*?)<\/li>/u)?.[1];
        assert.equal(active?.match(/<strong>([^<]+)<\/strong>/u)?.[1], expected, stage);
        assert.equal($('#blai-deep-clean-live').text().split(' · ')[0], expected, stage);
        if (stage !== 'batch-applied') assert.doesNotMatch(content.html, /批次已应用/u);
        assert.doesNotMatch(content.html, /进入审核/u);
    }
});

test('batch progress reuses AI stage nodes and rejects a different batch', t => {
    const { content, nodes, syncSummary } = installProgressFixture(t);
    deepCleanRuntimeState.deepCleanSelection = { run: progressRun() };
    const progress = { stage: 'ai-processing', completed: 0, planned: 2, itemIndexes: [0, 1], itemCount: 2, sourceCharacterCount: 11 };
    renderDeepCleanBatchProgress(progress);
    syncSummary();
    const initialHtml = content.html;
    const waiting = { ...progress, completed: 1, rateLimitWaitMs: 3800 };
    renderDeepCleanBatchProgress(waiting);
    assert.match(nodes.detail.text, /AI 请求限流，等待约 4 秒/u);
    assert.equal(nodes.stage.text, '50%');
    renderDeepCleanLookaheadProgress(waiting);
    assert.match(nodes.lookahead.html, /AI 请求限流，等待约 4 秒/u);
    renderDeepCleanBatchProgress({ ...progress, completed: 1 });
    assert.equal(content.html, initialHtml);
    assert.equal(nodes.detail.text, '已完成 1 / 2 组 AI 请求');
    assert.equal(nodes.stage.text, '50%');
    assert.equal(nodes.progress.getAttribute('value'), '1');
    renderDeepCleanBatchProgress({ ...progress, completed: 1, itemIndexes: [0] });
    assert.notEqual(content.html, initialHtml);
    assert.match(content.html, /data-deep-clean-batch-key="\[0\]"/u);
});

test('apply updates real unit counts and unchanged lookahead skips DOM writes', t => {
    const { content, nodes, syncSummary } = installProgressFixture(t);
    deepCleanRuntimeState.deepCleanSelection = {
        run: progressRun(),
        currentReviewSession: { processedRun: { ...progressRun(), reviewBatch: { itemIndexes: [0, 1], sourceCharacterCount: 11 } } },
    };
    renderDeepCleanApplyProgress({ completed: 0, total: 2 });
    syncSummary();
    const initialHtml = content.html;
    renderDeepCleanApplyProgress({ completed: 1, total: 2, resourceType: 'world-book', resourceKey: 'book', status: 'applied' });
    assert.equal(content.html, initialHtml);
    assert.equal(nodes.detail.text, '1 / 2 · 世界书 · book · 已应用');
    assert.equal(nodes.stage.text, '50%');
    const lookaheadProgress = { stage: 'program-processing', itemIndexes: [0, 1], sourceCharacterCount: 11 };
    renderDeepCleanLookaheadProgress(lookaheadProgress);
    assert.equal(nodes.lookahead.htmlWrites, 1);
    renderDeepCleanLookaheadProgress(lookaheadProgress);
    assert.equal(nodes.lookahead.htmlWrites, 1);
    renderDeepCleanLookaheadProgress({ ...lookaheadProgress, stage: 'failed', error: 'partial failure' });
    assert.equal(nodes.lookahead.htmlWrites, 2);
    assert.match(nodes.lookahead.html, /partial failure/u);
});

test('a replacement run cannot patch the previous run progress view', t => {
    const { content, syncSummary } = installProgressFixture(t);
    const run = progressRun();
    deepCleanRuntimeState.deepCleanSelection = { run };
    const progress = { stage: 'ai-processing', completed: 0, planned: 2, itemIndexes: [0, 1], itemCount: 2, sourceCharacterCount: 11 };
    renderDeepCleanBatchProgress(progress);
    syncSummary();
    const initialHtml = content.html;
    deepCleanRuntimeState.deepCleanSelection = { run: progressRun() };
    renderDeepCleanBatchProgress({ ...progress, completed: 1 });
    assert.notEqual(content.html, initialHtml);
    assert.match(content.html, /50%[\s\S]*已完成 1 \/ 2 组 AI 请求/u);
});

test('a mode change rebuilds the pipeline instead of reusing its fields', t => {
    const { content, syncSummary } = installProgressFixture(t);
    const run = progressRun();
    deepCleanRuntimeState.deepCleanSelection = { run };
    const progress = { stage: 'program-processing', itemIndexes: [0, 1], itemCount: 2, sourceCharacterCount: 11 };
    renderDeepCleanBatchProgress(progress);
    syncSummary();
    const initialHtml = content.html;
    run.input = { processingMode: 'program', programApplyPolicy: 'direct' };
    renderDeepCleanBatchProgress(progress);
    assert.notEqual(content.html, initialHtml);
    assert.match(content.html, /正在处理并直接应用/u);
});

test('incomplete progress fields fall back to a full projection', t => {
    const { content, nodes, syncSummary } = installProgressFixture(t);
    deepCleanRuntimeState.deepCleanSelection = { run: progressRun() };
    const progress = { stage: 'ai-processing', completed: 0, planned: 2, itemIndexes: [0], itemCount: 1, sourceCharacterCount: 5 };
    renderDeepCleanBatchProgress(progress);
    syncSummary();
    const initialHtml = content.html;
    nodes.progress.parent = null;
    renderDeepCleanBatchProgress({ ...progress, completed: 1 });
    assert.notEqual(content.html, initialHtml);
    assert.match(content.html, /50%[\s\S]*已完成 1 \/ 2 组 AI 请求/u);
});

test('unchanged lookahead skips both identity projection and DOM writes', t => {
    const { nodes } = installProgressFixture(t);
    const run = progressRun();
    let identityReads = 0;
    run.contentItems = run.contentItems.map(item => ({
        ...item,
        get kind() { identityReads++; return item.kind; },
    }));
    deepCleanRuntimeState.deepCleanSelection = { run };
    const progress = { stage: 'program-processing', itemIndexes: [0, 1], sourceCharacterCount: 11 };
    renderDeepCleanLookaheadProgress(progress);
    const readsAfterRender = identityReads;
    renderDeepCleanLookaheadProgress(progress);
    assert.equal(identityReads, readsAfterRender);
    assert.equal(nodes.lookahead.htmlWrites, 1);
});

test('bound checkbox updates the selected set without replacing the page', t => {
    const fixture = installViewFixture(t);
    const selection = makeSelection();
    const dom = fixture.render(selection);
    bindDeepCleanEvents();
    const handler = fixture.handlers.get('change:[data-deep-clean-resource]');
    const input = fixture.register('resource-checkbox', 'input');
    input.setAttribute('data-deep-clean-resource', 'character');
    input.setAttribute('data-deep-clean-value', 'char%26b');
    input.checked = true;
    const contentWrites = dom.content.htmlWrites;
    handler.call(input);
    assert.deepEqual(selection.characterKeys, ['char&b']);
    assert.equal(dom.content.htmlWrites, contentWrites);
    assert.equal($('#blai-deep-clean-character-search')[0], dom.search);
    assert.match(dom.list.html, /data-deep-clean-value="char%26b" checked/u);
    assert.match(dom.summary.html, /已选择 <strong>1<\/strong>/u);
});

test('bound search input uses the scoped list projection', t => {
    const fixture = installViewFixture(t);
    const selection = makeSelection();
    const dom = fixture.render(selection);
    bindDeepCleanEvents();
    const handler = fixture.handlers.get('input:[data-deep-clean-search]');
    assert.equal(typeof handler, 'function');
    const input = dom.search;
    input.value = 'Beta';
    handler.call(input);
    assert.equal($('#blai-deep-clean-character-search')[0], input);
    assert.match(dom.list.html, /Beta/u);
    assert.doesNotMatch(dom.list.html, /Alpha/u);
});
