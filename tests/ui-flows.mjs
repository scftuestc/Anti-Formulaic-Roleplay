import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { rulesUiState } from '../src/rules/state.js';
import { closeAllModals, closeModal, isModalOpen, openModal, resetModalState } from '../src/ui/modal.js';
import {
    clearRuleSearchEditFlow,
    closeEditModal,
    closeSingleRuleModal,
    openEditModal,
    openRuleSearchModal,
    openSingleRuleModal,
} from '../src/rules/view.js';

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
        };
        this.data = new Map();
        this.isConnected = true;
        this.tabIndex = 0;
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getClientRects() { return this.style.display === 'none' && !this.classes.has('blai-is-open') ? [] : [{}]; }
    querySelector(selector) {
        return selector.startsWith('#blai-') ? elements[selector.slice(1)] || null : null;
    }
    querySelectorAll() {
        const focus = elements[focusIds[this.id]];
        return focus ? [focus] : [];
    }
    addEventListener() {}
    removeEventListener() {}
    contains(element) { return element === elements[focusIds[this.id]]; }
    focus() { document.activeElement = this; }
}

const elements = {};
function getElement(id) {
    if (!Object.hasOwn(elements, id)) elements[id] = new FakeElement(id);
    return elements[id];
}
const modalIds = ['blai-rule-edit-modal', 'blai-subrule-edit-modal', 'blai-rule-search-modal', 'blai-diff-modal'];
const focusIds = {
    'blai-rule-edit-modal': 'blai-edit-name',
    'blai-subrule-edit-modal': 'blai-modal-sub-target',
    'blai-rule-search-modal': 'blai-rule-search-input',
    'blai-diff-modal': 'blai-diff-modal-close',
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
        : typeof selector === 'string' ? elements[selector.replace(/^#/, '')] : selector;
    const element = root?.classes?.has('blai-modal-shell') ? root : elements[root?.id];
    const api = {
        0: element,
        length: element ? 1 : 0,
        val(value) { if (value === undefined) return element?.value || ''; element.value = value; return api; },
        data(key, value) { if (value === undefined) return element?.data.get(key); element?.data.set(key, value); return api; },
        removeData(key) { element?.data.delete(key); return api; },
        trigger(event) { if (event === 'focus') element?.focus(); return api; },
        html(value) { if (value === undefined) return element?.html || ''; element.html = value; return api; },
        text(value) { if (value === undefined) return element?.text || ''; element.text = value; return api; },
    };
    for (const method of ['empty', 'prop', 'attr', 'removeAttr', 'removeClass', 'addClass', 'toggleClass', 'css']) api[method] = () => api;
    api.focus = () => { element?.focus(); return api; };
    api.closest = api.find = () => api;
    api.children = () => ({ length: 0 });
    return api;
}

function installFixture() {
    for (const [id, element] of Object.entries(elements)) {
        elements[id] = new FakeElement(id);
        if (Object.values(focusIds).includes(id)) elements[id].getClientRects = () => [{}];
    }
    const keydownListeners = new Set();
    const previous = { document: globalThis.document, window: globalThis.window, Element: globalThis.Element, $: globalThis.$ };
    globalThis.Element = FakeElement;
    globalThis.$ = jquery;
    globalThis.document = {
        activeElement: null,
        body: { classList: { add() {}, remove() {} } },
        querySelector: selector => elements[selector.replace(/^#/, '')] || null,
        getElementById: id => elements[id] || null,
        addEventListener(type, listener) { if (type === 'keydown') keydownListeners.add(listener); },
        removeEventListener(type, listener) { keydownListeners.delete(listener); },
    };
    globalThis.document = {
        activeElement: null,
        body: { classList: { add() {}, remove() {} } },
        querySelector: selector => elements[selector.replace(/^#/, '')] || null,
        getElementById: id => elements[id] || null,
        addEventListener(type, listener) { if (type === 'keydown') keydownListeners.add(listener); },
        removeEventListener(type, listener) { keydownListeners.delete(listener); },
    };
    globalThis.window = { setTimeout: callback => { callback(); return 0; } };
    resetModalState();
    initAppContext({ extension_settings: { [extensionName]: { rules: [{ name: 'Group', subRules: [{ targets: ['old'], replacements: ['new'], mode: 'simple' }] }] } } });
    clearRuleSearchEditFlow();
    return {
        escape() {
            for (const listener of [...keydownListeners]) listener({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
        },
        restore() {
            resetModalState();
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

test('successful saves close editors without invoking their cancellation flow', () => {
    const fixture = installFixture();
    try {
        openEditModal(0, { source: 'search', returnMode: 'subrule', subRuleIndex: 0 });
        openSingleRuleModal(0, { hideEditModal: true });
        closeModal('#blai-subrule-edit-modal', { restoreFocus: false });
        closeModal('#blai-rule-edit-modal', { restoreFocus: false });
        clearRuleSearchEditFlow();
        openRuleSearchModal();
        assert.equal(isModalOpen('#blai-rule-search-modal'), true);
    } finally { fixture.restore(); }
});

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
