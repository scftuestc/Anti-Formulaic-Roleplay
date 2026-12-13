// Synthetic DOM/lifecycle coverage for live Diff-button projection.
// It does not use a browser, host source fixtures, or chat writes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { initAppContext } from '../src/host/appContext.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { initDomObserver } from '../src/dom/observer.js';
import { isAllowedChatInputElement, isProtectedNode } from '../src/dom/protection.js';
import { installFakeHost } from './helpers/host.mjs';
import { ensureMessageDiffButton } from '../src/diff/view.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { extensionName, defaultSettings } from '../src/settings/defaults.js';

function makeElement(className = '', attributes = {}) {
    const node = {
        nodeType: 1,
        className,
        attributes: { ...attributes },
        dataset: {},
        children: [],
        parentElement: null,
        style: {},
        setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.className = String(value); },
        getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; },
        removeAttribute(name) { delete this.attributes[name]; },
        appendChild(child) { child.parentElement = this; this.children.push(child); return child; },
        insertBefore(child, reference) {
            child.parentElement = this;
            const position = this.children.indexOf(reference);
            if (position < 0) this.children.push(child);
            else this.children.splice(position, 0, child);
            return child;
        },
        remove() {
            if (!this.parentElement) return;
            const position = this.parentElement.children.indexOf(this);
            if (position >= 0) this.parentElement.children.splice(position, 1);
            this.parentElement = null;
        },
        matches(selector) { return selector === '.mes' && this.className.split(/\s+/).includes('mes'); },
        closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest?.(selector) || null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener() {},
    };
    Object.defineProperty(node, 'parentNode', { get() { return this.parentElement; } });
    return node;
}

function makeChatFixture() {
    const messageNode = makeElement('mes', { mesid: '0' });
    const buttonArea = makeElement('mes_buttons');
    const editButton = makeElement('mes_edit');
    const swipeBlock = makeElement('swipeRightBlock');
    const swipeParent = makeElement('swipe_controls');
    buttonArea.appendChild(editButton);
    messageNode.appendChild(buttonArea);
    messageNode.appendChild(swipeBlock);
    swipeParent.appendChild(swipeBlock);

    buttonArea.querySelector = (selector) => {
        if (selector === '.mes_edit') return editButton;
        if (selector === '.extraMesButtons') return null;
        if (selector === '.blai-diff-btn-top') {
            return buttonArea.children.find((child) => child.className.includes('blai-diff-btn-top')) || null;
        }
        return null;
    };
    swipeParent.querySelector = (selector) => {
        if (selector === '.blai-diff-btn-bottom') {
            return swipeParent.children.find((child) => child.className.includes('blai-diff-btn-bottom')) || null;
        }
        return null;
    };
    messageNode.querySelector = (selector) => {
        if (selector === '.mes_buttons') return buttonArea;
        if (selector === '.swipeRightBlock') return swipeBlock;
        return null;
    };

    const chatEl = makeElement('chat');
    chatEl.querySelector = (selector) => {
        if (/^\.mes\[(?:data-)?(?:mesid|messageid|data-message-id)="0"\]$/.test(selector)) return messageNode;
        return null;
    };
    chatEl.querySelectorAll = (selector) => (selector === '.mes' ? [messageNode] : []);

    const documentStub = {
        getElementById: (id) => (id === 'chat' ? chatEl : null),
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: (tagName) => ({ ...makeElement(), tagName: String(tagName).toUpperCase() }),
        addEventListener() {},
        body: makeElement('body'),
    };
    return { messageNode, buttonArea, swipeParent, chatEl, document: documentStub };
}

function withDom(fixture, run) {
    const previousDocument = globalThis.document;
    const previousWindow = globalThis.window;
    const previousRaf = globalThis.requestAnimationFrame;
    globalThis.document = fixture.document;
    globalThis.window = { addEventListener() {} };
    delete globalThis.requestAnimationFrame;
    return Promise.resolve()
        .then(run)
        .finally(() => {
            if (previousDocument === undefined) delete globalThis.document;
            else globalThis.document = previousDocument;
            if (previousWindow === undefined) delete globalThis.window;
            else globalThis.window = previousWindow;
            if (previousRaf === undefined) delete globalThis.requestAnimationFrame;
            else globalThis.requestAnimationFrame = previousRaf;
            streamingRuntimeState.isStreamingGeneration = false;
        });
}

function installChat(message, eventTypes = {}) {
    const settings = structuredClone(defaultSettings);
    settings.logLevel = 0;
    settings.diffTrackedMessageLimit = 20;
    const listeners = new Map();
    const host = { chat: [message], chatId: 'fixture-chat', updateMessageBlock() {} };
    initAppContext({
        chat: host.chat,
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() {},
        saveChat: async () => {},
        getSillyTavernContext: () => host,
        eventSource: {
            on(name, handler) { listeners.set(name, handler); },
            makeFirst(name, handler) { listeners.set(name, handler); },
            makeLast(name, handler) { listeners.set(name, handler); },
            emit(name, payload) { listeners.get(name)?.(payload); },
        },
        event_types: eventTypes,
    });
    return { host, listeners };
}

test('input rewriting only accepts the composer and respects user and plugin protections', () => {
    const { settings } = installFakeHost();
    const composer = makeElement();
    composer.matches = selector => selector === '#send_textarea';
    const user = makeElement('mes', { is_user: 'true' }).appendChild(makeElement('mes_text'));
    const assistant = makeElement('mes', { is_user: 'false' });
    assert.equal(isAllowedChatInputElement(composer), true);
    assert.equal(isAllowedChatInputElement(user), false);
    settings.skipUserMessages = true;
    assert.equal(isProtectedNode(composer), true);
    assert.equal(isProtectedNode(user), true);
    assert.equal(isProtectedNode(assistant), false);
    settings.skipUserMessages = false;
    assert.equal(isProtectedNode(composer), false);
    assert.equal(isProtectedNode(user), false);
    composer.closest = selector => selector.split(', ').includes('#regex_editor_template') ? composer : null;
    assert.equal(isProtectedNode(composer), true);
});

test('observer projects the button after a toolbar-only replacement', async () => {
    const fixture = makeChatFixture();
    const message = { is_user: false, mes: 'answer', extra: {} };
    await withDom(fixture, async () => {
        const callbacks = [];
        const previousMutationObserver = globalThis.MutationObserver;
        const previousSetInterval = globalThis.setInterval;
        const previousClearInterval = globalThis.clearInterval;
        globalThis.MutationObserver = class {
            constructor(callback) { callbacks.push(callback); }
            observe() {}
            takeRecords() { return []; }
        };
        globalThis.setInterval = () => 0;
        globalThis.clearInterval = () => {};
        installChat(message);
        const injected = [];
        try {
            initDomObserver({ injectDiffButtons: (indices) => injected.push(indices) });
            const toolbarReplacement = { nodeType: 1, parentElement: null };
            callbacks[0]([{
                target: fixture.buttonArea,
                addedNodes: [toolbarReplacement],
            }]);
            assert.deepEqual(injected, [[0]]);
        } finally {
            if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
            else globalThis.MutationObserver = previousMutationObserver;
            globalThis.setInterval = previousSetInterval;
            globalThis.clearInterval = previousClearInterval;
        }
    });
});

test('observer ignores mutations outside messages', async () => {
    const fixture = makeChatFixture();
    const message = { is_user: false, mes: 'answer', extra: {} };
    await withDom(fixture, async () => {
        const callbacks = [];
        const previousMutationObserver = globalThis.MutationObserver;
        const previousSetInterval = globalThis.setInterval;
        const previousClearInterval = globalThis.clearInterval;
        globalThis.MutationObserver = class {
            constructor(callback) { callbacks.push(callback); }
            observe() {}
            takeRecords() { return []; }
        };
        globalThis.setInterval = () => 0;
        globalThis.clearInterval = () => {};
        installChat(message);
        const injected = [];
        try {
            initDomObserver({ injectDiffButtons: (indices) => injected.push(indices) });
            const outside = { nodeType: 1, parentElement: null };
            callbacks[0]([{ target: outside, addedNodes: [outside] }]);
            assert.deepEqual(injected, []);
        } finally {
            if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
            else globalThis.MutationObserver = previousMutationObserver;
            globalThis.setInterval = previousSetInterval;
            globalThis.clearInterval = previousClearInterval;
        }
    });
});

test('CHARACTER_MESSAGE_RENDERED projects the button without rewriting text', async () => {
    const fixture = makeChatFixture();
    const message = { is_user: false, mes: 'answer', extra: {} };
    await withDom(fixture, async () => {
        const { listeners } = installChat(message, { CHARACTER_MESSAGE_RENDERED: 'rendered' });
        bindHostLifecycleEvents();
        assert.equal(typeof listeners.get('rendered'), 'function');
        listeners.get('rendered')(0);
        const button = fixture.buttonArea.querySelector('.blai-diff-btn-top');
        assert.ok(button);
        assert.equal(button.getAttribute('data-index'), '0');
        assert.equal(message.mes, 'answer');
    });
});

test('Difference buttons are native keyboard-operable controls with accessible names', async () => {
    const fixture = makeChatFixture();
    const message = { is_user: false, mes: 'answer', extra: {} };
    await withDom(fixture, async () => {
        installChat(message);
        ensureMessageDiffButton(0, fixture.messageNode);
        const top = fixture.buttonArea.querySelector('.blai-diff-btn-top');
        const bottom = fixture.swipeParent.querySelector('.blai-diff-btn-bottom');
        for (const button of [top, bottom]) {
            assert.equal(button.tagName, 'BUTTON');
            assert.equal(button.getAttribute('aria-label'), '净化前文透视');
            assert.match(button.title, /^净化前文透视/u);
        }
    });
});

test('Difference message buttons reset native button chrome to match host icon buttons', () => {
    const css = readFileSync(new URL('../styles/diff.css', import.meta.url), 'utf8');
    const rule = css.match(/\.blai-diff-btn\s*\{(?<body>[^}]*)\}/u)?.groups.body || '';
    assert.match(rule, /-webkit-appearance:\s*none/u);
    assert.match(rule, /appearance:\s*none/u);
    assert.match(rule, /background:\s*transparent/u);
    assert.match(rule, /border:\s*0/u);
    assert.match(rule, /color:\s*inherit/u);
});

test('MESSAGE_EDITED drops display_text and re-renders from mes', async () => {
    const fixture = makeChatFixture();
    const message = {
        is_user: false,
        mes: 'answer',
        swipes: ['answer'],
        swipe_id: 0,
        extra: { display_text: 'translated answer' },
        swipe_info: [{ extra: { display_text: 'translated answer', keep: 1 } }],
    };
    await withDom(fixture, async () => {
        const { host, listeners } = installChat(message, { MESSAGE_EDITED: 'edited' });
        const rendered = [];
        host.updateMessageBlock = (index, msg) => {
            rendered.push({ index, text: msg.extra?.display_text ?? msg.mes });
        };
        bindHostLifecycleEvents();
        listeners.get('edited')(0, {});
        assert.equal(Object.hasOwn(message.extra, 'display_text'), false);
        assert.equal(Object.hasOwn(message.swipe_info[0].extra, 'display_text'), false);
        assert.equal(message.swipe_info[0].extra.keep, 1);
        assert.deepEqual(rendered, [{ index: 0, text: 'answer' }]);
    });
});
