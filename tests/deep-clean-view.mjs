import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName, defaultSettings } from '../src/settings/defaults.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { renderDeepCleanInitialSelection, updateDeepCleanSelectionProjection } from '../src/deepClean/view.js';
import { bindDeepCleanEvents } from '../src/deepClean/events.js';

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
        quickSelection: '',
        specifiedCharacterKeys: [],
        characterKeys: [], chatKeys: [], personaKeys: [], worldBookKeys: [],
        presetName: '', processingMode: 'program', programApplyPolicy: 'direct', messageAiScope: 'body',
    };
}

function installSelectionFixture() {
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
        if (selector.startsWith('#')) {
            const idMatch = selector.match(/^#([\w-]+)/u)?.[1];
            if (node.id !== idMatch) return false;
            return !selector.includes(' ') || selector.endsWith(' span') && node.tagName === 'SPAN';
        }
        if (selector.startsWith('.')) return node.selector === selector;
        if (selector === 'p') return node.tagName === 'P';
        const attribute = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/u);
        if (attribute) return Object.hasOwn(node.attributes, attribute[1]) && (attribute[2] === undefined || node.attributes[attribute[1]] === attribute[2]);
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
    globalThis.document = {
        activeElement: null,
        querySelector: selector => query(selector)[0] || null,
        getElementById: id => elements.get(id) || null,
    };
    globalThis.$ = selector => typeof selector === 'string' ? wrap(query(selector)) : wrap(selector);
    $.fn = {};
    const original = {
        off(type, selector) { return original; },
        on(type, selector, handler) { handlers.set(`${type}:${selector}`, handler); return original; },
    };
    globalThis.$ = selector => selector === globalThis.document ? original : typeof selector === 'string' ? wrap(query(selector)) : wrap(selector);
    const register = (selector, tag = 'div') => { const node = element(tag, selector); elements.set(node.id || `${tag}-${++id}`, node); return node; };
    for (const selector of ['#blai-deep-clean-workspace', '#blai-deep-clean-content', '#blai-deep-clean-header-actions', '#blai-deep-clean-eyebrow', '#blai-deep-clean-title', '#blai-deep-clean-description', '#blai-deep-clean-controls', '#blai-deep-clean-live']) register(selector);
    initAppContext({ extension_settings: { [extensionName]: { ...structuredClone(defaultSettings), guidedTourSeen: { main: true, deepClean: true } } } });
    return {
        register,
        render(selection) {
            deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
            deepCleanRuntimeState.deepCleanSelection = selection;
            renderDeepCleanInitialSelection(selection, {});
            const content = elements.get('blai-deep-clean-content');
            const panel = register(`#blai-deep-clean-character-panel`);
            panel.setAttribute('data-deep-clean-resource-panel', 'character');
            const search = register('#blai-deep-clean-character-search', 'input');
            search.setAttribute('data-deep-clean-search', 'characters');
            search.closestNode = { '[data-deep-clean-resource-panel]': [panel] };
            const list = element('div', '.blai-deep-clean-resource-list'); list.parent = panel; panel.ancestors = [];
            elements.set('character-list', list);
            const summary = element('span', '.blai-deep-clean-resource-summary > span'); summary.parent = panel; summary.ancestors = [];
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
        handlers,
        restore() {
            deepCleanRuntimeState.deepCleanPhase = null;
            deepCleanRuntimeState.deepCleanSelection = null;
            delete globalThis.document;
            delete globalThis.$;
        },
    };
}

test('resource selection updates only the active list and preserves search', () => {
    const fixture = installSelectionFixture();
    try {
        const selection = makeSelection();
        const dom = fixture.render(selection);
        const contentWrites = dom.content.htmlWrites;
        const search = dom.search;
        const list = dom.list;
        selection.characterKeys = ['char&b'];
        updateDeepCleanSelectionProjection(selection, { kind: 'character' });
        assert.equal(dom.content.htmlWrites, contentWrites);
        assert.equal(queryNode(fixture, '#blai-deep-clean-character-search'), search);
        assert.equal(list.htmlWrites, 1);
        assert.match(list.html, /data-deep-clean-value="char%26b" checked/u);
        assert.match(dom.summary.html, /已选择 <strong>1<\/strong>/u);
        assert.match(dom.total.html, /共选择 <strong>1<\/strong>/u);
        assert.equal(elementsText(fixture, '#blai-deep-clean-character-tab span'), '1');
        search.value = 'Beta';
        updateDeepCleanSelectionProjection(selection, { kind: 'character', searchName: 'characters' });
        assert.equal(queryNode(fixture, '#blai-deep-clean-character-search'), search);
        assert.doesNotMatch(list.html, /Alpha/u);
        assert.match(list.html, /Beta/u);
        assert.equal(dom.content.htmlWrites, contentWrites);
    } finally { fixture.restore(); }
});

function queryNode(fixture, selector) { return globalThis.$(selector)[0]; }
function elementsText(fixture, selector) { return globalThis.$(selector).text(); }

test('bound checkbox updates the selected set without replacing the page', () => {
    const fixture = installSelectionFixture();
    try {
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
        assert.equal(queryNode(fixture, '#blai-deep-clean-character-search'), dom.search);
        assert.match(dom.list.html, /data-deep-clean-value="char%26b" checked/u);
        assert.match(dom.summary.html, /已选择 <strong>1<\/strong>/u);
    } finally { fixture.restore(); }
});

test('bound search input uses the scoped list projection', () => {
    const fixture = installSelectionFixture();
    try {
        const selection = makeSelection();
        const dom = fixture.render(selection);
        deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
        deepCleanRuntimeState.deepCleanSelection = selection;
        bindDeepCleanEvents();
        const handler = fixture.handlers.get('input:[data-deep-clean-search]');
        assert.equal(typeof handler, 'function');
        const input = dom.search;
        input.value = 'Beta';
        handler.call(input);
        assert.equal(queryNode(fixture, '#blai-deep-clean-character-search'), input);
        assert.match(dom.list.html, /Beta/u);
        assert.doesNotMatch(dom.list.html, /Alpha/u);
    } finally { fixture.restore(); }
});
