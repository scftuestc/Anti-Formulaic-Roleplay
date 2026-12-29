// Owns synthetic message elements, live chat and DOM observer callbacks.
import { installGlobals, restoreAfter } from './globals.mjs';
import { initDomObserver } from '../../src/dom/observer.js';
import { installFakeHost, installHostEvents, makeAssistantMessage } from './host.mjs';
import { streamingRuntimeState } from '../../src/host/streamingState.js';

export function makeElement(className = '', attributes = {}) {
    const node = {
        nodeType: 1,
        className,
        attributes: { ...attributes },
        dataset: {},
        children: [],
        parentElement: null,
        isConnected: true,
        style: { setProperty() {}, removeProperty() {} },
        setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.className = String(value); },
        getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; },
        removeAttribute(name) { delete this.attributes[name]; },
        appendChild(child) {
            child.remove();
            child.parentElement = this;
            child.isConnected = this.isConnected;
            this.children.push(child);
            return child;
        },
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
            this.isConnected = false;
        },
        matches(selector) {
            if (selector.includes(', ')) return selector.split(', ').some(part => this.matches(part));
            if (selector === '.blai-diff-btn[data-index]') return this.matches('.blai-diff-btn') && this.getAttribute('data-index') !== null;
            return selector.startsWith('.') ? this.className.split(/\s+/).includes(selector.slice(1))
                : selector === '#' + this.id || selector === this.tagName;
        },
        closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest?.(selector) || null; },
        querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
        querySelectorAll(selector) {
            const directChild = ':scope > ';
            if (selector.startsWith(directChild)) return this.children.filter(child => child.matches(selector.slice(directChild.length)));
            return this.children.flatMap(child => [child, ...child.querySelectorAll(selector)]).filter(child => child.matches(selector));
        },
        get classList() { return { contains: name => this.matches('.' + name) }; },
        getBoundingClientRect() {
            return this.rect || { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 };
        },
        addEventListener() {},
    };
    Object.defineProperty(node, 'parentNode', { get() { return this.parentElement; } });
    return node;
}

export function makeMessageNode(index) {
    const messageNode = makeElement('mes', { mesid: String(index) });
    const contentBlock = messageNode.appendChild(makeElement('mes_block'));
    const buttonArea = contentBlock.appendChild(makeElement('mes_buttons'));
    const text = contentBlock.appendChild(makeElement('mes_text'));
    const editButton = makeElement('mes_edit');
    const swipeBlock = messageNode.appendChild(makeElement('swipeRightBlock'));
    const arrow = swipeBlock.appendChild(makeElement('swipe_right'));
    const counter = swipeBlock.appendChild(makeElement('swipes-counter'));
    Object.assign(swipeBlock, { rect: { left: 200, top: 300, right: 250, bottom: 320, width: 50, height: 20 } });
    Object.assign(arrow, { rect: { left: 230, top: 300, right: 250, bottom: 320, width: 20, height: 20 } });
    Object.assign(counter, { rect: { left: 200, top: 300, right: 225, bottom: 320, width: 25, height: 20 } });
    buttonArea.appendChild(editButton);
    return { messageNode, contentBlock, text, buttonArea, swipeBlock, arrow, counter };
}

function makeChatFixture() {
    const message = makeMessageNode(0);
    const chatEl = makeElement('chat');
    chatEl.appendChild(message.messageNode);

    const listeners = new Map();
    const documentStub = {
        getElementById(id) { return this.body.querySelector('#' + id); },
        querySelector: () => null,
        querySelectorAll(selector) { return this.body.querySelectorAll(selector); },
        createElement: (tagName) => Object.assign(makeElement(), { tagName: String(tagName).toUpperCase() }),
        addEventListener(type, handler) { listeners.set(type, handler); },
        emit(type, target, fields) { listeners.get(type)?.({ target, ...fields }); },
        body: makeElement('body'),
    };
    const sheld = documentStub.body.appendChild(Object.assign(makeElement(), { id: 'sheld' }));
    sheld.appendChild(Object.assign(chatEl, { id: 'chat' }));
    return { ...message, chatEl, sheld, document: documentStub };
}

export function installChatDom(t, message = makeAssistantMessage('answer'), eventTypes = []) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const fixture = makeChatFixture();
    const { host, settings } = installFakeHost({ t, chat: [message] });
    const events = installHostEvents(t, eventTypes);
    restoreAfter(t, installGlobals({
        document: fixture.document,
        requestAnimationFrame: undefined,
        getComputedStyle: node => ({
            display: node.rect ? 'block' : 'none',
            visibility: node.hidden ? 'hidden' : 'visible',
            opacity: node.hidden ? '0' : '1',
        }),
    }));
    t.after(() => { streamingRuntimeState.isStreamingGeneration = false; });
    return { fixture, host, events, settings };
}

export function observeChatDom(t, project) {
    const { fixture, settings } = installChatDom(t);
    const injected = [];
    const observed = new Map();
    restoreAfter(t, installGlobals({
        MutationObserver: class {
            constructor(callback) { this.callback = callback; }
            observe(node, options) { observed.set(node, { owner: this, callback: this.callback, options }); }
            disconnect() {
                for (const [node, entry] of observed) if (entry.owner === this) observed.delete(node);
            }
        },
        setInterval: t.mock.fn(() => 0),
    }));
    initDomObserver({ injectDiffButtons: project ?? (indices => injected.push(indices)) });
    return { fixture, settings, injected, observed, notify: observed.get(fixture.chatEl).callback };
}
