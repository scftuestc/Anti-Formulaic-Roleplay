// Synthetic DOM/lifecycle coverage for live Diff-button projection.
// It does not use a browser, host source fixtures, or chat writes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { installGlobals } from './helpers/globals.mjs';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { initDomObserver } from '../src/dom/observer.js';
import { isAllowedChatInputElement, isProtectedNode } from '../src/dom/protection.js';
import { installFakeHost, installHostEvents, makeAssistantMessage } from './helpers/host.mjs';
import { ensureMessageDiffButton } from '../src/diff/view.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { markRegexDirty } from '../src/rules/state.js';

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

    const listeners = new Map();
    const documentStub = {
        getElementById: (id) => (id === 'chat' ? chatEl : null),
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: (tagName) => ({ ...makeElement(), tagName: String(tagName).toUpperCase() }),
        addEventListener(type, handler) { listeners.set(type, handler); },
        emit(type, target, fields) { listeners.get(type)?.({ target, ...fields }); },
        body: makeElement('body'),
    };
    return { messageNode, buttonArea, swipeParent, chatEl, document: documentStub };
}

function installLiveChat(t, message = makeAssistantMessage('answer'), eventTypes = []) {
    const fixture = makeChatFixture();
    const { host, settings } = installFakeHost({ chat: [message] });
    const events = installHostEvents(t, eventTypes);
    t.after(installGlobals({ document: fixture.document, requestAnimationFrame: undefined }));
    t.after(() => { streamingRuntimeState.isStreamingGeneration = false; });
    return { fixture, host, events, settings };
}

function observeButtons(t) {
    const { fixture, settings } = installLiveChat(t);
    const injected = [];
    const callbacks = [];
    t.after(installGlobals({
        MutationObserver: class {
            constructor(callback) { callbacks.push(callback); }
            observe() {}
            takeRecords() { return []; }
        },
        setInterval: () => 0,
        clearInterval() {},
    }));
    initDomObserver({ injectDiffButtons: indices => injected.push(indices) });
    return { fixture, settings, injected, notify: callbacks[0] };
}

function observeComposer(t) {
    const { settings } = observeButtons(t);
    settings.skipUserMessages = false;
    settings.scopeTags = [{ startTag: '<keep>' }];
    settings.rules = [{ subRules: [
        { targets: ['甲'], replacements: ['甲乙'] },
        { targets: ['缩短'], replacements: ['短'] },
    ] }];
    markRegexDirty();
    t.after(() => markRegexDirty());
    const field = Object.assign(makeElement(), {
        isConnected: true, value: '', selectionStart: 0, selectionEnd: 0, selectionDirection: 'none',
        matches: selector => selector === '#send_textarea',
        setSelectionRange(start, end, direction) {
            this.selectionStart = start;
            this.selectionEnd = end;
            this.selectionDirection = direction;
        },
    });
    const emit = (type, fields) => document.emit(type, field, fields);
    return { field, emit, settings };
}

test('composer waits for IME commit and handles a trailing input only once', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { field, emit } = observeComposer(t);
    emit('compositionstart');
    Object.assign(field, { value: '甲', selectionStart: 1, selectionEnd: 1 });
    emit('input', { isComposing: true });
    assert.equal(field.value, '甲');
    emit('input');
    assert.equal(field.value, '甲');
    emit('compositionend');
    emit('input', { isComposing: false });
    t.mock.timers.tick(1);
    assert.equal(field.value, '甲乙');
    assert.equal(field.selectionStart, 2);
    assert.equal(field.selectionEnd, 2);
});

test('composer handles IME commit without a final input and ignores stale or protected drafts', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { field, emit, settings } = observeComposer(t);
    function commit() {
        field.value = '';
        emit('compositionstart');
        Object.assign(field, { value: '缩短甲', selectionStart: 2, selectionEnd: 2 });
        emit('compositionend');
    }
    commit();
    t.mock.timers.tick(1);
    assert.equal(field.value, '短甲乙');
    assert.equal(field.selectionStart, 1);
    commit();
    field.value = '甲新稿';
    t.mock.timers.tick(1);
    assert.equal(field.value, '甲新稿');
    commit();
    emit('compositionstart');
    t.mock.timers.tick(1);
    assert.equal(field.value, '缩短甲');
    emit('blur');
    emit('input');
    assert.equal(field.value, '短甲乙');
    commit();
    field.isConnected = false;
    t.mock.timers.tick(1);
    assert.equal(field.value, '缩短甲');
    field.isConnected = true;
    commit();
    settings.skipUserMessages = true;
    t.mock.timers.tick(1);
    assert.equal(field.value, '缩短甲');
});

test('composer tracks both selection edges across protected text and respects isComposing alone', t => {
    const { field, emit } = observeComposer(t);
    const protectedText = '<keep>甲</keep>';
    const end = 1 + protectedText.length + 2;
    Object.assign(field, {
        value: '甲' + protectedText + '缩短甲',
        selectionStart: 1, selectionEnd: end, selectionDirection: 'backward',
    });
    emit('input', { isComposing: true });
    assert.equal(field.value, '甲' + protectedText + '缩短甲');
    emit('input');
    assert.equal(field.value, '甲乙' + protectedText + '短甲乙');
    assert.equal(field.selectionStart, 2);
    assert.equal(field.selectionEnd, end);
    assert.equal(field.selectionDirection, 'backward');
});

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

test('observer projects the button after a toolbar-only replacement', t => {
    const { fixture, injected, notify } = observeButtons(t);
    const toolbarReplacement = { nodeType: 1, parentElement: null };
    notify([{ target: fixture.buttonArea, addedNodes: [toolbarReplacement] }]);
    assert.deepEqual(injected, [[0]]);
});

test('observer ignores mutations outside messages', t => {
    const { injected, notify } = observeButtons(t);
    const outside = { nodeType: 1, parentElement: null };
    notify([{ target: outside, addedNodes: [outside] }]);
    assert.deepEqual(injected, []);
});

test('CHARACTER_MESSAGE_RENDERED projects the button without rewriting text', t => {
    const message = makeAssistantMessage('answer');
    const { fixture, events } = installLiveChat(t, message, ['CHARACTER_MESSAGE_RENDERED']);
    bindHostLifecycleEvents();
    assert.equal(events.emit('CHARACTER_MESSAGE_RENDERED', 0), true);
    const button = fixture.buttonArea.querySelector('.blai-diff-btn-top');
    assert.ok(button);
    assert.equal(button.getAttribute('data-index'), '0');
    assert.equal(message.mes, 'answer');
});

test('Difference buttons are native keyboard-operable controls with accessible names', t => {
    const { fixture } = installLiveChat(t);
    ensureMessageDiffButton(0, fixture.messageNode);
    const top = fixture.buttonArea.querySelector('.blai-diff-btn-top');
    const bottom = fixture.swipeParent.querySelector('.blai-diff-btn-bottom');
    for (const button of [top, bottom]) {
        assert.equal(button.tagName, 'BUTTON');
        assert.equal(button.getAttribute('aria-label'), '净化前文透视');
        assert.match(button.title, /^净化前文透视/u);
    }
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

test('MESSAGE_EDITED drops display_text and re-renders from mes', t => {
    const message = {
        is_user: false,
        mes: 'answer',
        swipes: ['answer'],
        swipe_id: 0,
        extra: { display_text: 'translated answer' },
        swipe_info: [{ extra: { display_text: 'translated answer', keep: 1 } }],
    };
    const { host, events } = installLiveChat(t, message, ['MESSAGE_EDITED']);
    const rendered = [];
    host.updateMessageBlock = (index, msg) => {
        rendered.push({ index, text: msg.extra?.display_text ?? msg.mes });
    };
    bindHostLifecycleEvents();
    assert.equal(events.emit('MESSAGE_EDITED', 0, {}), true);
    assert.equal(Object.hasOwn(message.extra, 'display_text'), false);
    assert.equal(Object.hasOwn(message.swipe_info[0].extra, 'display_text'), false);
    assert.equal(message.swipe_info[0].extra.keep, 1);
    assert.deepEqual(rendered, [{ index: 0, text: 'answer' }]);
});
