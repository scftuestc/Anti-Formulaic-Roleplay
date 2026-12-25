import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installGlobals } from './helpers/globals.mjs';
import { makeRewriteSettings } from './helpers/host.mjs';
import { writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { bindRuleEvents } from '../src/rules/events.js';
import { rulesUiState } from '../src/rules/state.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { closeDeepCleanWorkspace, openDeepCleanInitialSelection } from '../src/deepClean/view.js';
import { cancelDeepCleanInitialSelection } from '../src/deepClean/lifecycle.js';
import { closeDiagnosticsWorkspace, openDiagnosticsWorkspace } from '../src/diagnostics/view.js';
import { closeAllModals, closeModal, isModalOpen, openModal, resetModalState } from '../src/ui/modal.js';
import { confirmAction, showRiskConfirmModal } from '../src/ui/notifications.js';
import { openPurifierWindow } from '../src/ui/shell.js';
import { clearRuleSearchEditFlow } from '../src/rules/search.js';
import { closeEditModal, closeSingleRuleModal, openEditModal, openSingleRuleModal } from '../src/rules/editorView.js';
import { renderTags } from '../src/rules/view.js';

class FakeElement {
    constructor(id) {
        this.id = id;
        this.style = { display: 'none' };
        this.attributes = {};
        this.classes = new Set(['blai-modal-shell']);
        this.classList = {
            contains: name => this.classes.has(name),
            add: name => this.classes.add(name),
            remove: name => this.classes.delete(name),
            toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
        };
        this.data = new Map();
        this.isConnected = true;
        this.tabIndex = 0;
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getClientRects() { return this.style.display === 'none' && !this.classes.has('blai-is-open') ? [] : [{}]; }
    querySelector(selector) {
        for (const part of selector.split(',')) {
            const candidate = part.trim().match(/#([A-Za-z0-9_-]+)/u)?.[1];
            if (candidate && elements[candidate]?.getClientRects().length) return elements[candidate];
            if (part.trim() === `[data-deep-clean-resource-tab]`) return null;
            if (candidate === this.id) return this;
        }
        return null;
    }
    querySelectorAll() {
        if (this.id === 'blai-diagnostics-workspace') {
            return [elements['blai-diagnostics-close'], elements['blai-diagnostics-clear-deep-clean']];
        }
        if (this.id === 'blai-deep-clean-workspace') {
            return elements['blai-deep-clean-close'].getClientRects().length ? [elements['blai-deep-clean-close']] : [];
        }
        const focus = elements[focusIds[this.id]];
        return focus ? [focus] : [];
    }
    clicks = new Set();
    addEventListener(type, handler) { if (type === 'click') this.clicks.add(handler); }
    removeEventListener(type, handler) { if (type === 'click') this.clicks.delete(handler); }
    click() { for (const handler of [...this.clicks]) handler({ target: this }); }
    contains(element) {
        return element === this || element === elements[focusIds[this.id]]
            || (this.id === 'blai-diagnostics-workspace' && element === elements['blai-diagnostics-clear-deep-clean']);
    }
    focus() { document.activeElement = this; }
}

const elements = {};
function getElement(id) {
    if (!Object.hasOwn(elements, id)) elements[id] = new FakeElement(id);
    return elements[id];
}
const modalIds = [
    'blai-purifier-popup',
    'blai-rule-edit-modal', 'blai-subrule-edit-modal', 'blai-rule-search-modal', 'blai-rule-transfer-modal', 'blai-diff-modal',
    'blai-deep-clean-workspace', 'blai-diagnostics-workspace', 'blai-risk-confirm-modal',
    'blai-deep-clean-content', 'blai-deep-clean-header-actions', 'blai-deep-clean-eyebrow',
    'blai-deep-clean-title', 'blai-deep-clean-description', 'blai-deep-clean-live',
    'blai-diagnostics-clear-deep-clean',
];
const focusIds = {
    'blai-purifier-popup': 'blai-close-btn',
    'blai-rule-edit-modal': 'blai-edit-name',
    'blai-subrule-edit-modal': 'blai-modal-sub-target',
    'blai-rule-search-modal': 'blai-rule-search-input',
    'blai-rule-transfer-modal': 'blai-transfer-target',
    'blai-diff-modal': 'blai-diff-modal-close',
    'blai-diagnostics-workspace': 'blai-diagnostics-close',
    'blai-deep-clean-workspace': 'blai-deep-clean-close',
    'blai-risk-confirm-modal': 'blai-risk-confirm-cancel',
};
for (const id of [
    ...modalIds,
    ...Object.values(focusIds),
    'blai-edit-subrules-container', 'blai-edit-modal-title',
    'blai-modal-sub-mode', 'blai-modal-sub-rewrite-mode', 'blai-modal-sub-rep',
    'blai-modal-sub-remark', 'blai-modal-sub-ai-prompt', 'blai-modal-sub-regex-actions', 'blai-modal-sub-regex-list',
    'blai-rule-search-body', 'blai-rule-search-clear',
]) {
    getElement(id);
}
for (const id of Object.values(focusIds)) elements[id].getClientRects = () => [{}];

function jquery(selector) {
    const root = selector?.[0] instanceof FakeElement
        ? selector[0]
        : typeof selector === 'string' ? getElement(selector.match(/[.#]([A-Za-z0-9_-]+)\s*$/u)?.[1] || selector.replace(/^#/, '')) : selector;
    const element = root?.classes?.has('blai-modal-shell') ? root : elements[root?.id];
    const api = {
        0: element,
        length: element ? 1 : 0,
        val(value) { if (value === undefined) return element?.value || ''; element.value = value; return api; },
        data(key, value) { if (value === undefined) return element?.data.get(key); element?.data.set(key, value); return api; },
        attr(key, value) { if (value === undefined) return element?.attributes[key]; element?.setAttribute(key, value); return api; },
        prop(key, value) { if (value === undefined) return element?.[key]; if (element) element[key] = value; return api; },
        hasClass(name) { return element?.classes.has(name); },
        removeData(key) { element?.data.delete(key); return api; },
        trigger(event) { if (event === 'focus') element?.focus(); return api; },
        html(value) { if (value === undefined) return element?.html || ''; element.html = value; return api; },
        text(value) { if (value === undefined) return element?.text || ''; element.text = value; return api; },
        on(type, handler) {
            if (type === 'click.blaiRiskConfirm') element.clicks.add(handler);
            return api;
        },
        off(namespace) {
            if (namespace === '.blaiRiskConfirm') {
                for (const id of selector.split(', ')) getElement(id.slice(1)).clicks.clear();
            }
            return api;
        },
    };
    for (const method of ['empty', 'removeAttr', 'removeClass', 'addClass', 'toggleClass', 'css', 'remove', 'append', 'stop', 'hide', 'fadeIn', 'fadeOut']) {
        api[method] = () => api;
    }
    api.focus = () => { element?.focus(); return api; };
    api.closest = api.find = () => api;
    api.children = () => ({ length: 0 });
    return api;
}

function installFixture() {
    for (const [id, element] of Object.entries(elements)) {
        elements[id] = new FakeElement(id);
        if (Object.values(focusIds).includes(id) || id === 'blai-diagnostics-clear-deep-clean') elements[id].getClientRects = () => [{}];
        if (id === 'blai-deep-clean-close') {
            elements[id].getClientRects = () => elements['blai-deep-clean-content'].html?.includes('blai-deep-clean-close') ? [{}] : [];
        }
        if (id.includes('-workspace')) {
            elements[id].tabIndex = -1;
            elements[id].getClientRects = () => elements[id].attributes['aria-hidden'] === 'false' ? [{}] : [];
        }
    }
    const keydownListeners = new Set();
    elements['blai-purifier-popup'].classes.delete('blai-modal-shell');
    function keydown(key, fields = {}) {
        const event = {
            key, target: document.activeElement, stopped: false, prevented: false, ...fields,
            preventDefault() { this.prevented = true; },
            stopPropagation() { this.stopped = true; },
            stopImmediatePropagation() { this.stopped = this.immediate = true; },
        };
        for (const listener of [...keydownListeners]) {
            listener(event);
            if (event.immediate) break;
        }
        return event;
    }
    const clicks = new Map();
    const changes = new Map();
    const delegated = {
        off(type, selector) {
            if (type === 'click') clicks.delete(selector);
            if (type === 'change') changes.delete(selector);
            return this;
        },
        on(type, selector, handler) {
            if (type === 'click') clicks.set(selector, handler);
            if (type === 'change') changes.set(selector, handler);
            return this;
        },
    };
    const previous = { document: globalThis.document, window: globalThis.window, Element: globalThis.Element, $: globalThis.$ };
    globalThis.Element = FakeElement;
    globalThis.$ = selector => selector === document ? delegated : jquery(selector);
    globalThis.document = {
        activeElement: null,
        body: { classList: { add() {}, remove() {} } },
        querySelector: selector => elements[selector.replace(/^#/, '')] || null,
        getElementById: id => elements[id] || null,
        addEventListener(type, listener) { if (type === 'keydown') keydownListeners.add(listener); },
        removeEventListener(type, listener) { keydownListeners.delete(listener); },
    };
    globalThis.window = { setTimeout: callback => { callback(); return 0; }, clearTimeout() {} };
    resetModalState();
    const previousContext = { ...getAppContext() };
    const settings = { rules: [{ name: 'Group', subRules: [{ targets: ['old'], replacements: ['new'], mode: 'simple' }] }] };
    const saves = [];
    initAppContext({
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() { saves.push(structuredClone(settings)); },
    });
    clearRuleSearchEditFlow();
    return {
        saves,
        hasClick: selector => clicks.has(selector),
        change: selector => changes.get(selector).call($(selector)[0]),
        click(selector) {
            const handler = clicks.get(selector);
            assert.equal(typeof handler, 'function', `missing click handler for ${selector}`);
            return handler.call($(selector)[0], { preventDefault() {}, stopPropagation() {} });
        },
        keydown,
        escape: () => keydown('Escape'),
        tab: (shiftKey = false) => keydown('Tab', { shiftKey }),
        restore() {
            resetModalState();
            initAppContext(previousContext);
            for (const [key, value] of Object.entries(previous)) {
                if (value === undefined) delete globalThis[key];
                else globalThis[key] = value;
            }
        },
    };
}

test('cancel and Escape both return a nested subrule editor to its group', () => {
    for (const dismiss of [closeSingleRuleModal, fixture => fixture.escape()]) {
        const fixture = installFixture();
        try {
            openEditModal(0);
            openSingleRuleModal(0);
            dismiss(fixture);
            assert.equal(isModalOpen('#blai-subrule-edit-modal'), false);
            assert.equal(isModalOpen('#blai-rule-edit-modal'), true);
            assert.equal(document.activeElement.id, 'blai-edit-name');
        } finally { fixture.restore(); }
    }
});

test('cancel and Escape both return a direct search edit to search', () => {
    for (const dismiss of [closeSingleRuleModal, fixture => fixture.escape()]) {
        const fixture = installFixture();
        try {
            openEditModal(0, { source: 'search', returnMode: 'subrule', subRuleIndex: 0 });
            openSingleRuleModal(0, { hideEditModal: true });
            dismiss(fixture);
            assert.equal(isModalOpen('#blai-subrule-edit-modal'), false);
            assert.equal(isModalOpen('#blai-rule-search-modal'), true);
            assert.equal(rulesUiState.searchEditFlow.active, false);
        } finally { fixture.restore(); }
    }
});

test('cancel and Escape both return a group search edit to search', () => {
    for (const dismiss of [closeEditModal, fixture => fixture.escape()]) {
        const fixture = installFixture();
        try {
            openEditModal(0, { source: 'search', returnMode: 'group', subRuleIndex: 0 });
            dismiss(fixture);
            assert.equal(isModalOpen('#blai-rule-edit-modal'), false);
            assert.equal(isModalOpen('#blai-rule-search-modal'), true);
            assert.equal(rulesUiState.searchEditFlow.active, false);
        } finally { fixture.restore(); }
    }
});

test('cancel and Escape both preserve the Difference source', () => {
    for (const dismiss of [closeSingleRuleModal, fixture => fixture.escape()]) {
        const fixture = installFixture();
        try {
            openModal('#blai-diff-modal');
            openEditModal(0, { source: 'search', returnMode: 'related', subRuleIndex: 0 });
            openSingleRuleModal(0, { hideEditModal: true });
            dismiss(fixture);
            assert.equal(isModalOpen('#blai-subrule-edit-modal'), false);
            assert.equal(isModalOpen('#blai-diff-modal'), true);
            assert.equal(document.activeElement.id, 'blai-diff-modal-close');
        } finally { fixture.restore(); }
    }
});

test('rule cards bind the live toolbar without retired single-group actions', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    bindRuleEvents();
    for (const selector of ['.blai-rule-move-up', '.blai-rule-move-down', '.blai-rule-del', '.blai-rule-transfer']) {
        assert.equal(fixture.hasClick(selector), false, selector);
    }
    for (const selector of ['.blai-rule-edit', '#blai-rule-sort-toggle', '#blai-btn-batch-transfer', '#blai-btn-batch-delete']) {
        assert.equal(fixture.hasClick(selector), true, selector);
    }
});

test('rule cards identify random program choices and distinguish AI fallback candidates', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const { rules } = getAppContext().extension_settings[extensionName];
    rules[0].subRules[0].replacements = ['<first>', 'second'];
    rules.push({ name: 'AI', subRules: [{ rewriteMode: 'ai', targets: ['old'], replacements: ['fallback', ''] }] });
    renderTags();
    const cards = $('#blai-home-rule-grid').html();
    assert.match(cards, /随机替换 · 2 项.*&lt;first&gt;/u);
    assert.match(cards, /AI 运行时生成 · 程序回退随机 2 项/u);
    assert.match(cards, /class="blai-home-target-text blai-home-ai-random"/u);
    assert.doesNotMatch(cards, /fallback|<first>/u);
    assert.deepEqual(fixture.saves, []);
});

test('the rule check shows scope failures locally without changing the reply', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const settings = getAppContext().extension_settings[extensionName];
    settings.aiRewrite = { enabled: true, xmlScopeTag: 'body' };
    const chat = [{ is_user: false, mes: 'private' }, { is_user: true, mes: '<body>ignored</body>' }];
    initAppContext({ chat });
    const before = structuredClone({ chat, settings });
    bindRuleEvents();
    fixture.click('#blai-check-ai-rules');
    const message = $('#blai-risk-info-text').text();
    assert.match(message, /未找到完整 <body>/u);
    assert.match(message, /XML 处理触发范围/u);
    assert.doesNotMatch(message, /private|ignored/u);
    assert.deepEqual({ chat, settings }, before);
    assert.deepEqual(fixture.saves, []);
});

test('inspection follows the manual Swipe source and separates overlapping rules from distinct positions', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const aiRule = (target, instruction) => ({
        rewriteMode: 'ai', targets: [target], replacements: ['first', 'second'], aiPromptTemplate: instruction,
    });
    const settings = makeRewriteSettings([
        aiRule('甲', 'one'), aiRule('甲乙', 'two'), aiRule('丙', 'three'),
        { ...aiRule('甲', 'disabled'), enabled: false },
    ], { apiKey: '', xmlScopeTag: 'content', protectXmlComments: true });
    const msg = { is_user: false, swipe_id: 1, swipes: ['other', 'clean'], mes: 'clean' };
    writeMessageDiffProgram(msg, 'swipe:1', '<content>甲乙。甲和丙。甲甲。<!--甲乙-->private</content>甲乙。', 'clean');
    const chat = [msg, { is_user: true, mes: 'ignored' }];
    initAppContext({ chat, extension_settings: { [extensionName]: settings } });
    const before = structuredClone({ chat, settings });
    bindRuleEvents();
    const random = t.mock.method(Math, 'random', () => 0.5);
    fixture.click('#blai-check-ai-rules');
    const message = $('#blai-risk-info-text').text();
    assert.match(message, /保留的原文/u);
    assert.match(message, /API 未配齐/u);
    assert.match(message, /3 条 AI 子规则.*3 个目标/u);
    assert.match(message, /目标 1.*范围重叠.*Fixture.*1、2/u);
    assert.match(message, /目标 2.*不同位置.*Fixture.*1、3/u);
    assert.doesNotMatch(message, /目标 3|甲|private|first|second|ignored|one|two|fixture-model/u);
    assert.equal(random.mock.callCount(), 0);
    assert.deepEqual({ chat, settings }, before);
    assert.deepEqual(fixture.saves, []);
});

for (const [chat, expected] of [
    [[{ is_user: true, mes: 'ignored' }], /暂无助手回复/u],
    [[{ is_user: false, mes: ' ' }], /目标消息为空/u],
    [[{ is_user: false, mes: 'other' }], /未命中 AI 改写规则/u],
]) {
    test(`local rule inspection distinguishes empty or unmatched replies (${expected.source})`, t => {
        const fixture = installFixture();
        t.after(fixture.restore);
        initAppContext({ chat, extension_settings: { [extensionName]: makeRewriteSettings([]) } });
        bindRuleEvents();
        fixture.click('#blai-check-ai-rules');
        assert.match($('#blai-risk-info-text').text(), expected);
        assert.deepEqual(fixture.saves, []);
    });
}

test('inspection separates missing AI instructions and distinct groups with the same subrule number', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const ai = { rewriteMode: 'ai', targets: ['甲'], aiPromptTemplate: 'one' };
    const settings = makeRewriteSettings([ai], { autoTriggerEnabled: false });
    settings.rules.push({ name: '<Group>', subRules: [{ ...ai, aiPromptTemplate: ' ' }] });
    const chat = [{ is_user: false, mes: '甲。'.repeat(6) }];
    initAppContext({ chat, extension_settings: { [extensionName]: settings } });
    bindRuleEvents();
    fixture.click('#blai-check-ai-rules');
    const text = $('#blai-risk-info-text').text();
    assert.match(text, /AI 手动/u);
    assert.match(text, /1 条没有 AI 指令/u);
    assert.match(text, /多规则命中 6 个目标/u);
    assert.match(text, /目标 5.*Fixture 1，<Group> 1/u);
    assert.doesNotMatch(text, /目标 6/u);
    assert.match(text, /仅列出前 5 个/u);
    assert.equal($('#blai-risk-info-text').html(), '');
    assert.deepEqual(fixture.saves, []);
});

test('group counts load escaped previews on demand and never toggle the group or save', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const { rules } = getAppContext().extension_settings[extensionName];
    const [rule] = rules;
    rule.subRules.push({ mode: 'regex', targets: ['<later>'], replacements: ['<value>'], enabled: false },
        { targets: ['last'], rewriteMode: 'ai' });
    rules.push({ name: 'Empty', subRules: [] });
    bindRuleEvents();
    renderTags();
    const initial = $('#blai-home-rule-grid').html();
    assert.equal(initial.match(/class="blai-home-rule-item/gu)?.length, 1);
    assert.match(initial, /class="blai-rule-toggle"[^>]*>\s*<span class="blai-switch-track"/u);
    assert.match(initial, /<button[^>]*class="blai-home-card-count"[^>]*aria-controls="blai-rule-preview-0"[^>]*aria-expanded="false"/u);
    assert.doesNotMatch(initial, /later|<value>|aria-controls="blai-rule-preview-1"/u);
    const count = 'button.blai-home-card-count';
    $(count).data('index', 0).attr('aria-expanded', 'false');
    fixture.click(count);
    const body = $('#blai-rule-preview-0');
    assert.equal($(count).attr('aria-expanded'), 'true');
    assert.match(body.html(), /已停用[\s\S]*&lt;later&gt;[\s\S]*&lt;value&gt;[\s\S]*AI 运行时生成/u);
    assert.doesNotMatch(body.html(), /<later>|<value>/u);
    fixture.click(count);
    assert.equal($(count).attr('aria-expanded'), 'false');
    assert.doesNotMatch(body.html(), /later|last/u);
    assert.equal($('#blai-home-rule-grid').html(), initial);
    assert.equal(rule.enabled, undefined);
    assert.equal(fixture.saves.length, 0);
});

test('switching processing modes explains local candidates without changing the draft', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    bindRuleEvents();
    openEditModal(0);
    openSingleRuleModal(0);
    const field = $('#blai-modal-sub-rep').val('甲\n乙');
    const mode = '#blai-modal-sub-rewrite-mode';
    for (const syntax of ['simple', 'text', 'regex']) {
        $('#blai-modal-sub-mode').val(syntax).data('current-mode', syntax);
        fixture.change('#blai-modal-sub-mode');
        assert.doesNotMatch(field.attr('placeholder'), /命中后会直接删除/u);
        assert.doesNotMatch($('#blai-modal-sub-mode-hint').text(), /随机/u);
        $(mode).val('ai');
        fixture.change(mode);
        assert.equal($('#blai-modal-sub-rep-label').text(), '流式预览 / 程序回退候选');
        const hint = $('#blai-modal-sub-rep-hint').text();
        assert.match(hint, /不会.*发送给 AI/u);
        assert.match(hint, /随机/u);
        assert.match(hint, /留空.*回退.*删除/u);
        assert.match($('#blai-modal-sub-ai-prompt-hint').text(), /留空.*保留原文/u);
        $(mode).val('program');
        fixture.change(mode);
        assert.equal($('#blai-modal-sub-rep-label').text(), '替换为');
        assert.match($('#blai-modal-sub-rep-hint').text(), /随机.*留空.*删除/u);
        assert.doesNotMatch($('#blai-modal-sub-rep-hint').text(), /AI|回退/u);
        assert.equal(field.val(), '甲\n乙');
    }
    assert.deepEqual(fixture.saves, []);
});

test('group and search previews distinguish local AI fallback from direct replacement', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const [rule] = getAppContext().extension_settings[extensionName].rules;
    rule.subRules.push(
        { mode: 'simple', rewriteMode: 'ai', targets: ['old'], replacements: ['<value>'] },
        { mode: 'text', rewriteMode: 'ai', targets: ['old'], replacements: [] },
        { mode: 'text', rewriteMode: 'ai', targets: ['old'], replacements: ['a', 'b'] },
        { mode: 'text', targets: ['old'], replacements: ['c', 'd'] },
    );
    bindRuleEvents();
    openEditModal(0);
    const group = $('#blai-edit-subrules-container').html();
    closeEditModal();
    fixture.click('#blai-preset-search');
    $('#blai-rule-search-input').val('old');
    fixture.click('#blai-rule-search-submit');
    for (const html of [group, $('#blai-rule-search-body').html()]) {
        assert.match(html, /程序回退 · &lt;value&gt;/u);
        assert.match(html, /程序回退 · 【直接删除】/u);
        assert.match(html, /程序回退随机 2 项 · a, b/u);
        assert.match(html, /随机替换 · 2 项 · c, d/u);
        assert.doesNotMatch(html, /<value>|程序回退 · new/u);
    }
});

test('a mapping preview edits the selected subrule through the existing group draft', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const [rule] = getAppContext().extension_settings[extensionName].rules;
    rule.subRules.push({ targets: ['second'], replacements: ['example'], mode: 'simple' });
    bindRuleEvents();
    $('.blai-home-rule-item').data('index', 0).data('sub-index', 1);
    fixture.click('.blai-home-rule-item');
    assert.equal($('#blai-modal-sub-target').val(), 'second');
    $('#blai-modal-sub-target').val('draft');
    fixture.click('#blai-modal-sub-save');
    assert.equal(isModalOpen('#blai-rule-edit-modal'), true);
    assert.equal(fixture.saves.length, 0);
    fixture.click('#blai-edit-cancel-x');
    assert.deepEqual(rule.subRules[1].targets, ['second']);
    assert.equal(fixture.saves.length, 0);
});

function installBatchFixture(t) {
    const fixture = installFixture();
    t.after(fixture.restore);
    const settings = getAppContext().extension_settings[extensionName];
    settings.rules = ['A', 'B', 'C'].map(name => ({ name, subRules: [] }));
    settings.presets = { Other: { rules: [], aiRewrite: { promptTemplate: 'Other instructions', temperature: 0.6 } } };
    const boxes = settings.rules.map((_, index) => ({ dataset: { index: String(index) }, checked: false }));
    document.querySelectorAll = selector => selector === '#blai-home-rule-grid .batch-item-checkbox' ? boxes : [];
    bindRuleEvents();
    const select = (...indexes) => {
        boxes.forEach((box, index) => { box.checked = !indexes.includes(index); });
        fixture.click('#blai-btn-select-invert');
    };
    return { ...fixture, settings, boxes, select };
}

test('clicking a mapping in batch mode selects its group without opening an editor', t => {
    const { click, change, boxes, saves } = installBatchFixture(t);
    $('#blai-purifier-popup')[0].classes.add('blai-is-batch-mode');
    const row = $('.blai-home-rule-item')[0];
    row.closest = selector => selector === '.blai-home-card' && {
        querySelector: child => child === '.batch-item-checkbox' && boxes[1],
    };
    boxes[1].click = () => {
        boxes[1].checked = !boxes[1].checked;
        change('.batch-item-checkbox');
    };
    click('.blai-home-rule-item');
    assert.equal($('#blai-batch-count').text(), '已选 1 组');
    assert.equal(isModalOpen('#blai-rule-edit-modal'), false);
    assert.equal(isModalOpen('#blai-subrule-edit-modal'), false);
    click('#blai-batch-toggle');
    assert.equal($('#blai-batch-count').text(), '已选 0 组');
    assert.equal(boxes[1].checked, false);
    assert.equal(saves.length, 0);
});

test('batch count and actions follow manual selection, inversion and reversal', t => {
    const { click, boxes, change } = installBatchFixture(t);
    click('#blai-btn-select-all');
    assert.equal($('#blai-batch-count').text(), '已选 3 组');
    boxes[0].checked = false;
    change('.batch-item-checkbox');
    assert.equal($('#blai-batch-count').text(), '已选 2 组');
    click('#blai-rule-sort-toggle');
    assert.equal($('#blai-batch-count').text(), '已选 2 组');
    assert.equal($('#blai-btn-batch-delete').prop('disabled'), false);
    click('#blai-btn-select-all');
    click('#blai-btn-select-invert');
    assert.equal($('#blai-batch-count').text(), '已选 0 组');
    assert.equal($('#blai-btn-batch-delete').prop('disabled'), true);
    assert.equal($('#blai-btn-batch-transfer').prop('disabled'), true);
});

test('reversing groups keeps the selection for batch copy and move without replacing target settings', t => {
    const { select, click, settings, boxes, saves } = installBatchFixture(t);
    select(0, 1);
    click('#blai-rule-sort-toggle');
    assert.deepEqual(boxes.map(box => box.checked), [false, true, true]);
    for (const action of ['copy', 'move']) {
        click('#blai-btn-batch-transfer');
        assert.equal(isModalOpen('#blai-rule-transfer-modal'), true);
        $('#blai-transfer-target').val('Other');
        click('#blai-transfer-' + action);
        assert.equal(isModalOpen('#blai-rule-transfer-modal'), false);
        assert.equal(settings.presets.Other.aiRewrite.promptTemplate, 'Other instructions');
        assert.equal('temperature' in settings.presets.Other.aiRewrite, false);
    }
    assert.deepEqual(settings.rules.map(rule => rule.name), ['C']);
    assert.deepEqual(settings.presets.Other.rules.map(rule => rule.name), ['B', 'A', 'B', 'A']);
    assert.equal(saves.length, 3);
});

test('batch deletion confirms both single and multiple groups and ignores cancellation', async t => {
    const { select, click, settings, saves } = installBatchFixture(t);
    select(0, 2);
    const cancel = click('#blai-btn-batch-delete');
    getElement('blai-risk-confirm-cancel').click();
    await cancel;
    assert.equal(saves.length, 0);
    const multiple = click('#blai-btn-batch-delete');
    getElement('blai-risk-confirm-ok').click();
    await multiple;
    assert.deepEqual(settings.rules.map(rule => rule.name), ['B']);
    select(0);
    const single = click('#blai-btn-batch-delete');
    getElement('blai-risk-confirm-ok').click();
    await single;
    assert.deepEqual(settings.rules, []);
    assert.equal(saves.length, 2);
});

test('toggling selected groups waits for risk confirmation and ignores unselected groups', async t => {
    const { select, change, settings, saves } = installBatchFixture(t);
    $('#blai-purifier-popup')[0].classes.add('blai-is-batch-mode');
    settings.rules.forEach(rule => { rule.enabled = false; });
    Object.assign(settings.rules[2], { activationWarningEnabled: true, activationWarning: 'risk' });
    select(0, 2);
    const toggle = $('.blai-rule-toggle').data('index', 0);
    toggle.prop('checked', true);
    const cancelled = change('.blai-rule-toggle');
    getElement('blai-risk-confirm-cancel').click();
    await cancelled;
    assert.equal(toggle.prop('checked'), false);
    assert.equal(saves.length, 0);
    toggle.prop('checked', true);
    const accepted = change('.blai-rule-toggle');
    getElement('blai-risk-confirm-ok').click();
    await accepted;
    assert.deepEqual(saves[0].rules.map(rule => rule.enabled), [true, false, true]);
});

test('toggling a named subrule keeps its focused checkbox in place and only edits the draft', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    bindRuleEvents();
    openEditModal(0);
    const list = $('#blai-edit-subrules-container');
    const markup = list.html();
    assert.match(markup, /<input[^>]*class="blai-subrule-toggle"[^>]*aria-label="启用第 1 条规则"/u);
    const toggle = $('.blai-subrule-toggle').data('index', 0)[0];
    const card = new FakeElement('card');
    const label = {};
    toggle.closest = selector => ({ '.blai-subrule-card': card, label })[selector];
    toggle.focus();
    for (const enabled of [false, true, false]) {
        toggle.checked = enabled;
        fixture.change('.blai-subrule-toggle');
        assert.equal(list.html(), markup);
        assert.equal(document.activeElement, toggle);
        assert.equal(rulesUiState.currentEditingSubrules[0].enabled, enabled);
        assert.equal(card.classList.contains('blai-is-disabled'), !enabled);
        assert.equal(label.title, enabled ? '停用此条规则' : '启用此条规则');
    }
    fixture.click('#blai-edit-cancel-x');
    openEditModal(0);
    assert.notEqual(rulesUiState.currentEditingSubrules[0].enabled, false);
    assert.equal(fixture.saves.length, 0);
});

test('the subrule list uses the card stylesheet and only saves reordered mappings with the group', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    bindRuleEvents();
    const [rule] = getAppContext().extension_settings[extensionName].rules;
    rule.subRules.push({ targets: ['second'], replacements: ['next'], mode: 'simple' });
    openEditModal(0);
    const markup = $('#blai-edit-subrules-container').html();
    assert.match(markup, /class="blai-subrule-card/u);
    assert.doesNotMatch(markup, /class="blai-subrule-card[^>]*\bstyle=/u);
    $('.blai-move-subrule-up-btn').data('index', 1);
    fixture.click('.blai-move-subrule-up-btn');
    assert.equal(rule.subRules[0].targets[0], 'old');
    assert.equal(fixture.saves.length, 0);
    fixture.click('#blai-edit-save');
    assert.equal(fixture.saves.length, 1);
    assert.deepEqual(fixture.saves[0].rules[0].subRules.map(sub => sub.targets[0]), ['second', 'old']);
});

test('rule search submits replacement text, clears the query and closes without saving', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    bindRuleEvents();
    fixture.click('#blai-preset-search');
    $('#blai-rule-search-input').val(' NEW ');
    fixture.click('#blai-rule-search-submit');
    assert.match($('#blai-rule-search-body').html(), /blai-rule-search-result-card/u);
    assert.match($('#blai-rule-search-body').html(), /Group/u);
    fixture.click('#blai-rule-search-clear');
    assert.equal($('#blai-rule-search-input').val(), '');
    assert.doesNotMatch($('#blai-rule-search-body').html(), /blai-rule-search-result-card/u);
    fixture.click('#blai-rule-search-back');
    assert.equal(isModalOpen('#blai-rule-search-modal'), false);
    assert.equal(fixture.saves.length, 0);
});

test('an enabled rule warning renders a named keyboard focus target', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const [rule] = getAppContext().extension_settings[extensionName].rules;
    rule.activationWarning = 'warning';
    rule.activationWarningEnabled = true;
    renderTags();
    const grid = $('#blai-home-rule-grid');
    const icon = grid.html().match(/<[^>]*\bblai-home-card-risk\b[^>]*>/u)?.[0];
    assert.ok(icon);
    assert.match(icon, /role="button"/u);
    assert.match(icon, /tabindex="0"/u);
    assert.match(icon, /aria-label="[^"]+"/u);
    rule.activationWarningEnabled = false;
    renderTags();
    assert.doesNotMatch(grid.html(), /blai-home-card-risk/u);
});

for (const returnMode of ['subrule', 'group']) {
    test(`saving a search edit queues the changed mapping once and returns to search (${returnMode})`, t => {
        const fixture = installFixture();
        t.after(fixture.restore);
        bindRuleEvents();
        fixture.click('#blai-preset-search');
        $('#blai-rule-search-input').val('old');
        fixture.click('#blai-rule-search-submit');
        const menuItem = '#blai-rule-search-modal .blai-rule-search-menu-item';
        $(menuItem).data('action', returnMode).attr('data-rule-index', 0).attr('data-subrule-index', 0);
        fixture.click(menuItem);
        if (returnMode === 'group') openSingleRuleModal(0);
        assert.equal(isModalOpen('#blai-subrule-edit-modal'), true);
        $('#blai-modal-sub-target').val('edited');
        $('#blai-modal-sub-rep').val('replacement');
        fixture.click('#blai-modal-sub-save');
        assert.equal(isModalOpen('#blai-subrule-edit-modal'), false);
        if (returnMode === 'group') {
            assert.deepEqual(fixture.saves, []);
            assert.equal(isModalOpen('#blai-rule-edit-modal'), true);
            assert.equal(isModalOpen('#blai-rule-search-modal'), false);
            fixture.click('#blai-edit-save');
        }
        assert.equal(fixture.saves.length, 1);
        const [mapping] = fixture.saves[0].rules[0].subRules;
        assert.deepEqual(mapping.targets, ['edited']);
        assert.deepEqual(mapping.replacements, ['replacement']);
        assert.equal(isModalOpen('#blai-rule-edit-modal'), false);
        assert.equal(isModalOpen('#blai-rule-search-modal'), true);
        assert.equal(document.activeElement.id, 'blai-rule-search-input');
        assert.equal(rulesUiState.searchEditFlow.active, false);
    });
}

test('user cancellation is single-shot while programmatic close preserves onClose semantics', () => {
    const fixture = installFixture();
    try {
        let cancellations = 0;
        openModal('#blai-diff-modal', {
            onClose: () => closeModal('#blai-diff-modal'),
            onRequestClose: () => {
                cancellations++;
                closeModal('#blai-diff-modal');
                openModal('#blai-rule-search-modal');
            },
        });
        fixture.escape();
        assert.equal(cancellations, 1);
        assert.equal(isModalOpen('#blai-rule-search-modal'), true);
        closeModal('#blai-rule-search-modal');
        let legacyCloseCallbacks = 0;
        openModal('#blai-diff-modal', { onClose: () => legacyCloseCallbacks++ });
        closeModal('#blai-diff-modal');
        assert.equal(legacyCloseCallbacks, 0);
    } finally { fixture.restore(); }
});

test('each shared confirmation needs a separate answer in request order', async t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const answers = [];
    const pending = ['first', 'second', 'third', 'fourth'].map(message =>
        confirmAction(message).then(answer => answers.push([message, answer])));
    assert.equal($('#blai-risk-confirm-text').text(), 'first');
    getElement('blai-risk-confirm-ok').click();
    await Promise.resolve();
    assert.deepEqual(answers, [['first', true]]);
    assert.equal($('#blai-risk-confirm-text').text(), 'second');
    assert.equal(document.activeElement, getElement('blai-risk-confirm-cancel'));
    fixture.escape();
    assert.equal($('#blai-risk-confirm-text').text(), 'third');
    getElement('blai-risk-confirm-modal').click();
    assert.equal($('#blai-risk-confirm-text').text(), 'fourth');
    getElement('blai-risk-confirm-cancel').click();
    await Promise.all(pending);
    assert.deepEqual(answers, [['first', true], ['second', false], ['third', false], ['fourth', false]]);
    assert.equal(isModalOpen('#blai-risk-confirm-modal'), false);
});

test('closing or resetting the shared dialog cancels the active and queued confirmations', async t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    for (const close of [() => closeModal('#blai-risk-confirm-modal'), closeAllModals, resetModalState]) {
        const answers = [];
        showRiskConfirmModal('current').then(answer => answers.push(answer));
        confirmAction('waiting').then(answer => answers.push(answer));
        close();
        await Promise.resolve();
        assert.deepEqual(answers, [false, false]);
        assert.equal(isModalOpen('#blai-risk-confirm-modal'), false);
        assert.equal(getElement('blai-risk-confirm-ok').clicks.size, 0);
    }
    const next = confirmAction('new');
    getElement('blai-risk-confirm-ok').click();
    assert.equal(await next, true);
});

test('the main window keeps grid layout, traps focus and uses the close action only after child dialogs', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const opener = getElement('blai-wand-btn-panel');
    opener.focus();
    let closes = 0;
    openPurifierWindow(() => { closes++; closeAllModals(); });
    assert.equal(getElement('blai-purifier-popup').style.display, 'grid');
    assert.equal(document.activeElement.id, 'blai-close-btn');
    assert.equal(fixture.tab().prevented, true);
    assert.equal(fixture.keydown('Escape', { repeat: true }).stopped, true);
    const slider = { hasAttribute: name => name === 'data-blai-local-escape' };
    assert.equal(fixture.keydown('Escape', { target: slider }).stopped, false);
    assert.equal(closes, 0);
    openDiagnosticsWorkspace();
    assert.equal(fixture.escape().stopped, true);
    assert.equal(closes, 0);
    assert.equal(document.activeElement.id, 'blai-close-btn');
    assert.equal(fixture.escape().stopped, true);
    assert.equal(closes, 1);
    assert.equal(document.activeElement, opener);
    assert.equal(fixture.escape().stopped, false);
});

test('modal blocks chat shortcuts without cancelling native editing or swallowing local actions', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    openModal('#blai-rule-edit-modal');
    for (const [key, fields] of [
        ['Enter', { ctrlKey: true }], ['Enter', { altKey: true }], ['ArrowLeft'], ['ArrowRight'],
        ['ArrowUp', { ctrlKey: true, shiftKey: true }], ['ArrowDown', { ctrlKey: true, shiftKey: true }],
        ['Escape', { isComposing: true }], ['Enter', { isComposing: true }], ['Escape', { keyCode: 229 }],
    ]) {
        const event = fixture.keydown(key, fields);
        assert.equal(event.stopped, true, key);
        assert.equal(event.prevented, false, key);
    }
    assert.equal(isModalOpen('#blai-rule-edit-modal'), true);
    for (const [key, fields] of [['Enter'], ['s', { ctrlKey: true }], ['s', { metaKey: true }], ['v', { ctrlKey: true }]]) {
        assert.equal(fixture.keydown(key, fields).stopped, false, key);
    }
    getElement('send_textarea').focus();
    assert.equal(fixture.keydown('Enter').stopped, true);
    elements['dialog[open]'] = new FakeElement('host-dialog');
    try {
        assert.equal(fixture.escape().stopped, false);
        assert.equal(isModalOpen('#blai-rule-edit-modal'), true);
    } finally { delete elements['dialog[open]']; }
    closeAllModals();
    assert.equal(fixture.keydown('Enter', { ctrlKey: true }).stopped, false);
});

test('a delayed focus task cannot pull focus away from the tour or a newer modal', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const deferred = [];
    window.setTimeout = callback => deferred.push(callback);
    openModal('#blai-rule-edit-modal');
    openModal('#blai-subrule-edit-modal');
    getElement('blai-modal-sub-target').focus();
    deferred.shift()();
    assert.equal(document.activeElement.id, 'blai-modal-sub-target');
    const tour = getElement('blai-tour-layer');
    try {
        tour.focus();
        deferred.shift()();
        assert.equal(document.activeElement, tour);
        assert.equal(fixture.tab().prevented, false);
    } finally { delete elements['blai-tour-layer']; }
});

test('Luker back consumes one layer at a time and restores the host when the main window closes', async t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const original = window.__lukerHandleBack = t.mock.fn(() => 'unhandled');
    const close = t.mock.fn(() => closeAllModals());
    openPurifierWindow(close);
    const back = window.__lukerHandleBack;
    openDiagnosticsWorkspace();
    const answer = confirmAction('confirm');
    assert.equal(window.__lukerHandleBack, back);
    assert.equal(back(), 'consumed');
    assert.equal(await answer, false);
    assert.equal(isModalOpen('#blai-diagnostics-workspace'), true);
    assert.equal(back(), 'consumed');
    assert.equal(isModalOpen('#blai-diagnostics-workspace'), false);
    assert.equal(close.mock.callCount(), 0);
    assert.equal(back(), 'consumed');
    assert.equal(close.mock.callCount(), 1);
    assert.equal(original.mock.callCount(), 0);
    assert.equal(window.__lukerHandleBack, original);
});

test('Luker back yields to native dialogs, survives reset and respects a later extension hook', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const original = window.__lukerHandleBack = function (key) { return this[key]; };
    const receiver = { result: 'noop' };
    openDiagnosticsWorkspace();
    const previous = window.__lukerHandleBack;
    assert.notEqual(previous, original);
    elements['dialog[open]'] = new FakeElement('native-dialog');
    try {
        assert.equal(previous.call(receiver, 'result'), 'noop');
        assert.equal(isModalOpen('#blai-diagnostics-workspace'), true);
    } finally { delete elements['dialog[open]']; }
    const later = window.__lukerHandleBack = () => previous.call(receiver, 'result');
    resetModalState();
    assert.equal(window.__lukerHandleBack, later);
    openDiagnosticsWorkspace();
    assert.equal(later(), 'noop');
    assert.equal(isModalOpen('#blai-diagnostics-workspace'), true);
    resetModalState();
    assert.equal(window.__lukerHandleBack, later);
});

test('non-Luker hosts and missing native back handlers are left untouched', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    t.after(installGlobals({ Luker: undefined }));
    const original = window.__lukerHandleBack = () => 'unhandled';
    openDiagnosticsWorkspace();
    assert.equal(window.__lukerHandleBack, original);
    closeDiagnosticsWorkspace();
    globalThis.Luker = { getContext() {} };
    delete window.__lukerHandleBack;
    openDiagnosticsWorkspace();
    assert.equal('__lukerHandleBack' in window, false);
});

test('Tab reaches the advanced request summary when its fields are collapsed', t => {
    const fixture = installFixture();
    t.after(fixture.restore);
    const panel = new FakeElement('blai-purifier-popup');
    const first = new FakeElement('theme');
    const lastField = new FakeElement('blai-ai-max-context');
    const summary = new FakeElement('advanced-summary');
    const controls = [first, lastField, summary];
    for (const control of controls) control.style.display = '';
    panel.contains = node => controls.includes(node);
    panel.querySelectorAll = selector => selector.includes('summary') ? controls : [first, lastField];
    openModal(panel);
    lastField.focus();
    fixture.tab();
    assert.equal(document.activeElement, lastField, 'native Tab should advance to the summary without wrapping');
    summary.focus();
    fixture.tab();
    assert.equal(document.activeElement, first);
    fixture.tab(true);
    assert.equal(document.activeElement, summary);
});

test('diagnostics traps Tab and restores the opener after Escape', () => {
    const fixture = installFixture();
    try {
        const opener = getElement('blai-tools-diagnostics-open');
        opener.focus();
        openDiagnosticsWorkspace();
        assert.equal(isModalOpen('#blai-diagnostics-workspace'), true);
        assert.equal(document.activeElement.id, 'blai-diagnostics-close');
        const last = getElement('blai-diagnostics-clear-deep-clean');
        last.focus();
        fixture.tab();
        assert.equal(document.activeElement.id, 'blai-diagnostics-close');
        fixture.tab(true);
        assert.equal(last, document.activeElement);
        getElement('blai-diagnostics-workspace').focus();
        fixture.tab();
        assert.equal(document.activeElement.id, 'blai-diagnostics-close');
        fixture.tab(true);
        assert.equal(last, document.activeElement);
        fixture.escape();
        assert.equal(isModalOpen('#blai-diagnostics-workspace'), false);
        assert.equal(opener, document.activeElement);
    } finally { fixture.restore(); }
});

test('workspace Escape dismisses only the top dialog and keeps the source focused', () => {
    const fixture = installFixture();
    try {
        openDiagnosticsWorkspace();
        openModal('#blai-risk-confirm-modal', { focusSelector: '#blai-risk-confirm-cancel' });
        fixture.escape();
        assert.equal(isModalOpen('#blai-risk-confirm-modal'), false);
        assert.equal(isModalOpen('#blai-diagnostics-workspace'), true);
        assert.equal(document.activeElement.id, 'blai-diagnostics-close');
        closeDiagnosticsWorkspace();
    } finally { fixture.restore(); }
});

test('Deep Clean Escape clears initial selection but never stops a frozen run', () => {
    const fixture = installFixture();
    try {
        deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
        deepCleanRuntimeState.deepCleanSelection = { chatKeys: ['chat'] };
        openDeepCleanInitialSelection({ onRequestClose: () => { cancelDeepCleanInitialSelection(); closeDeepCleanWorkspace(); } });
        assert.equal(document.activeElement.id, 'blai-deep-clean-workspace');
        for (const shiftKey of [false, true]) {
            fixture.tab(shiftKey);
            assert.equal(document.activeElement.id, 'blai-deep-clean-workspace');
        }
        fixture.escape();
        assert.equal(isModalOpen('#blai-deep-clean-workspace'), false);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, null);
        for (const phase of ['frozen', 'scan-result', 'batch-processing', 'review', 'apply', 'stopping']) {
            const selection = { run: { contentItems: [] } };
            deepCleanRuntimeState.deepCleanPhase = phase;
            deepCleanRuntimeState.deepCleanSelection = selection;
            openDeepCleanInitialSelection({ onRequestClose: () => { cancelDeepCleanInitialSelection(); closeDeepCleanWorkspace(); } });
            fixture.escape();
            assert.equal(isModalOpen('#blai-deep-clean-workspace'), false);
            assert.equal(deepCleanRuntimeState.deepCleanPhase, phase);
            assert.equal(deepCleanRuntimeState.deepCleanSelection, selection);
        }
    } finally {
        deepCleanRuntimeState.deepCleanPhase = null;
        deepCleanRuntimeState.deepCleanSelection = null;
        fixture.restore();
    }
});

test('closing the main window dismisses all registered child dialogs', () => {
    const fixture = installFixture();
    try {
        openModal('#blai-diff-modal');
        openEditModal(0);
        openSingleRuleModal(0);
        closeAllModals();
        for (const id of ['blai-subrule-edit-modal', 'blai-rule-edit-modal', 'blai-diff-modal']) {
            assert.equal(isModalOpen(`#${id}`), false);
        }
    } finally { fixture.restore(); }
});
