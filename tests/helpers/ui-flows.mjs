import assert from 'node:assert/strict';
import { installGlobals } from './globals.mjs';
import { installAppContext } from './host.mjs';
import { extensionName } from '../../src/settings/defaults.js';
import { resetModalState } from '../../src/ui/modal.js';
import { clearRuleSearchEditFlow } from '../../src/rules/search.js';

export class FakeElement {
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
            const match = candidate && findElement(candidate);
            if (match?.getClientRects().length) return match;
            if (part.trim() === `[data-deep-clean-resource-tab]`) return null;
            if (candidate === this.id) return this;
        }
        return null;
    }
    querySelectorAll() {
        if (this.id === 'blai-diagnostics-workspace') {
            return [getElement('blai-diagnostics-close'), getElement('blai-diagnostics-clear-deep-clean')];
        }
        if (this.id === 'blai-deep-clean-workspace') {
            const close = getElement('blai-deep-clean-close');
            return close.getClientRects().length ? [close] : [];
        }
        const focus = findElement(focusIds[this.id]);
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
const focusTargets = new Set(Object.values(focusIds));
const fixtureIds = new Set([
    ...Object.keys(focusIds), ...focusTargets,
    'blai-deep-clean-content', 'blai-deep-clean-header-actions', 'blai-deep-clean-eyebrow',
    'blai-deep-clean-title', 'blai-deep-clean-description', 'blai-deep-clean-live',
    'blai-diagnostics-clear-deep-clean',
    'blai-edit-subrules-container', 'blai-edit-modal-title',
    'blai-modal-sub-mode', 'blai-modal-sub-rewrite-mode', 'blai-modal-sub-rep',
    'blai-modal-sub-remark', 'blai-modal-sub-ai-prompt', 'blai-modal-sub-regex-actions', 'blai-modal-sub-regex-list',
    'blai-rule-search-body', 'blai-rule-search-clear',
]);

let elements;
function findElement(id) {
    return fixtureIds.has(id) ? getElement(id) : elements[id] ?? null;
}

export function getElement(id) {
    if (Object.hasOwn(elements, id)) return elements[id];
    const element = new FakeElement(id);
    if (id === 'blai-purifier-popup') element.classes.delete('blai-modal-shell');
    if (id === 'blai-deep-clean-close') {
        element.getClientRects = () => elements['blai-deep-clean-content']?.html?.includes('blai-deep-clean-close') ? [{}] : [];
    } else if (focusTargets.has(id) || id === 'blai-diagnostics-clear-deep-clean') {
        element.getClientRects = () => [{}];
    } else if (id.endsWith('-workspace')) {
        element.tabIndex = -1;
        element.getClientRects = () => element.attributes['aria-hidden'] === 'false' ? [{}] : [];
    }
    elements[id] = element;
    return element;
}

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

export function installUiFlowFixture(t) {
    elements = Object.create(null);
    const keydownListeners = new Set();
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
    const documentStub = {
        activeElement: null,
        body: { classList: { add() {}, remove() {} } },
        querySelector: selector => findElement(selector.replace(/^#/, '')),
        getElementById: findElement,
        addEventListener(type, listener) { if (type === 'keydown') keydownListeners.add(listener); },
        removeEventListener(type, listener) { keydownListeners.delete(listener); },
    };
    const restoreGlobals = installGlobals({
        document: documentStub, Element: FakeElement,
        $: selector => selector === documentStub ? delegated : jquery(selector),
        window: { setTimeout: callback => { callback(); return 0; }, clearTimeout() {} },
    });
    resetModalState();
    const settings = { rules: [{ name: 'Group', subRules: [{ targets: ['old'], replacements: ['new'], mode: 'simple' }] }] };
    const saves = [];
    const restoreContext = installAppContext(null, {
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() { saves.push(structuredClone(settings)); },
    });
    clearRuleSearchEditFlow();
    function restore() {
        resetModalState();
        restoreContext();
        restoreGlobals();
    }
    if (t) t.after(restore);
    return {
        elements, settings, saves, restore,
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
    };
}
