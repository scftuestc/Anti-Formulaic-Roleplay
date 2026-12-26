// Difference viewer controls and comparison jobs. Search supplies its own text tree and Range.
import assert from 'node:assert/strict';
import { renderDiffDocument } from '../../src/diff/compare.js';
import { writeMessageDiffProgram } from '../../src/diff/messageMeta.js';
import { resetDiffRuntimeState } from '../../src/diff/state.js';
import { getMessageDiffBranchKey } from '../../src/chat/messageBranch.js';
import { resetModalState } from '../../src/ui/modal.js';
import { deferred } from './async.mjs';
import { installGlobals } from './globals.mjs';
import { installAppContext, installFakeHost, makeRewriteSettings } from './host.mjs';

export class DiffElement {
    hidden = false;
    visible = true;
    html = '';
    text = '';
    style = {};
    attributes = {};
    classList = { contains: () => false, add() {}, remove() {} };
    getClientRects() { return this.visible ? [{}] : []; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    addEventListener() {}
    removeEventListener() {}
    focus() {}
    contains() { return true; }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
        if (selector !== 'del.blai-diff-change, ins.blai-diff-change, mark.blai-diff-ai-unchanged'
            && selector !== '[data-blai-diff-section]') return [];
        return [...this.html.matchAll(/<(del|ins|mark)\b[^>]*class="[^"]*(?:blai-diff-change|blai-diff-ai-unchanged)[^"]*"[^>]*>/gu)]
            .filter(match => selector !== '[data-blai-diff-section]' || match[0].includes('data-blai-diff-section='))
            .map(match => ({
                tagName: match[1].toUpperCase(),
                getAttribute: name => match[0].match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null,
            }));
    }
}

export function installDiffViewer(t, { Element = DiffElement, deferFirst = false } = {}) {
    const elements = new Map();
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, Object.assign(new Element(), { id }));
        return elements.get(id);
    };
    const content = getElement('blai-diff-modal-content');
    const handlers = new Map();
    const delegated = {
        off(type, selector) { if (typeof selector === 'string') handlers.delete(selector); return this; },
        on(type, selector, handler) { if (typeof selector === 'string') handlers.set(selector, handler); return this; },
    };
    const $ = selector => {
        if (selector === document) return delegated;
        if (selector?.[0] instanceof Element) selector = selector[0];
        const id = typeof selector === 'string' ? selector.match(/^#([\w-]+)/)?.[1] : selector?.id;
        const element = selector instanceof Element ? selector : getElement(id);
        const api = {
            length: 1,
            html(value) {
                if (value === undefined) return element.html;
                element.html = value;
                while (element.firstChild) element.removeChild(element.firstChild);
                return api;
            },
            text(value) { if (value === undefined) return element.text; element.text = element.textContent = value; return api; },
            val(value) { if (value === undefined) return element.value ?? ''; element.value = value; return api; },
            attr(key, value) {
                if (value === undefined) return element.getAttribute(key);
                element.setAttribute(key, value);
                return api;
            },
            prop(key, value) { if (value === undefined) return element[key]; element[key] = value; return api; },
            is(key) { return key === ':visible' && element.visible; },
            toggle(value) { if (value !== undefined) element.visible = value; return api; },
            hasClass(name) { return element.classList.contains(name); },
            removeClass(name) {
                const child = typeof selector === 'string' && selector.split(' ')[1];
                if (child) element.querySelectorAll(child).forEach(node => node.classList.remove(name));
                else element.classList.remove(name);
                return api;
            },
        };
        for (const method of ['empty', 'off', 'on', 'toggleClass', 'addClass', 'removeData', 'removeAttr', 'css', 'trigger']) {
            api[method] = () => api;
        }
        return api;
    };
    const modeButtons = ['sentence', 'snippet', 'full'].map(mode => {
        const button = getElement(`blai-diff-mode-${mode}`);
        button.setAttribute('data-blai-diff-mode', mode);
        return button;
    });
    const documentStub = {
        getElementById: getElement,
        querySelector: selector => content.querySelector(selector),
        querySelectorAll: selector => selector === '[data-blai-diff-mode]' ? modeButtons : [],
        addEventListener() {},
        body: { classList: { add() {}, remove() {} } },
        documentElement: { setAttribute() {} },
        activeElement: null,
    };
    const jobs = [];
    const firstDeferred = deferFirst ? deferred() : null;
    class Worker {
        postMessage(payload) {
            this.payload = payload;
            jobs.push(this);
            const start = jobs.length === 1 && firstDeferred ? firstDeferred.promise : Promise.resolve();
            this.ready = start.then(() => {
                if (this.terminated) return;
                const result = renderDiffDocument(payload.pairs, payload.mode, payload.visibleSections);
                this.onmessage({ data: { result } });
            });
        }
        terminate() { this.terminated = true; }
    }
    const restoreGlobals = installGlobals({ document: documentStub, window: { setTimeout, clearTimeout }, $, Worker, Element });
    t.after(() => {
        resetDiffRuntimeState();
        resetModalState();
    });
    installAppContext(t);
    t.after(restoreGlobals);
    resetDiffRuntimeState();
    function assertMode(mode) {
        for (const button of modeButtons) {
            const value = button.getAttribute('data-blai-diff-mode');
            assert.equal(button.getAttribute('aria-pressed'), String(value === mode), value);
        }
    }
    async function waitForComparison(expectedCount) {
        assert.equal(jobs.length, expectedCount, 'unexpected number of comparison requests');
        const job = jobs.at(-1);
        await job.ready;
        assert.equal(job.terminated, true, 'comparison Worker was not released');
        return job.payload;
    }
    return { elements, handlers, content, jobs, firstDeferred, assertMode, waitForComparison };
}

export function installMessage(oldText = 'old', newText = 'new', saveChat = async () => {}) {
    const msg = { is_user: false, mes: newText, swipe_id: 0, swipes: [newText], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), oldText, newText);
    const settings = makeRewriteSettings([]);
    settings.diffViewMode = 'snippet';
    installFakeHost({ chat: [msg], settings, saveChat, context: { saveChat } });
    return msg;
}
