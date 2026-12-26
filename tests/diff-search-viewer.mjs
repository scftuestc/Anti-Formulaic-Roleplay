import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindDiffEvents } from '../src/diff/events.js';
import { diffRuntimeState, resetDiffRuntimeState } from '../src/diff/state.js';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { makeRewriteSettings } from './helpers/host.mjs';
import { writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { installGlobals } from './helpers/globals.mjs';
import { resetModalState } from '../src/ui/modal.js';
import { waitFor } from './helpers/async.mjs';

class TextNode {
    constructor(value) { this.nodeValue = value; this.parentNode = null; }
}

class Element {
    constructor(tag = 'div') {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.parentElement = null;
        this.className = '';
        this.attributes = {};
        this.isConnected = true;
        this.classList = {
            add: name => { if (!this.className.split(/\s+/).includes(name)) this.className = `${this.className} ${name}`.trim(); },
            remove: name => { this.className = this.className.split(/\s+/).filter(item => item !== name).join(' '); },
        };
    }
    appendChild(child) { child.parentNode?.removeChild?.(child); child.parentNode = this; child.parentElement = this; this.children.push(child); return child; }
    insertBefore(child, reference) {
        child.parentNode?.removeChild?.(child);
        child.parentNode = this;
        child.parentElement = this;
        const index = this.children.indexOf(reference);
        if (index < 0) this.children.push(child);
        else this.children.splice(index, 0, child);
        return child;
    }
    remove() { this.parentNode?.removeChild(this); }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentNode = null;
        child.parentElement = null;
        return child;
    }
    replaceChild(fragment, mark) {
        const index = this.children.indexOf(mark);
        this.children.splice(index, 1, ...fragment.children);
        for (const child of fragment.children) { child.parentNode = this; child.parentElement = this; }
        mark.parentNode = null;
        mark.parentElement = null;
        mark.isConnected = false;
        fragment.children = [];
    }
    get firstChild() { return this.children[0]; }
    normalize() {
        for (let index = 0; index < this.children.length - 1;) {
            if (this.children[index] instanceof TextNode && this.children[index + 1] instanceof TextNode) {
                this.children[index].nodeValue += this.children[index + 1].nodeValue;
                this.children.splice(index + 1, 1);
            } else index++;
        }
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    matches(selector) {
        return selector.split(', ').some(part => {
            part = part.trim();
            if (part.startsWith('mark.')) return this.tagName === 'MARK' && this.className.split(/\s+/).includes(part.slice(5));
            if (part.startsWith('del.') || part.startsWith('ins.')) return this.tagName === part.slice(0, 3).toUpperCase() && this.className.split(/\s+/).includes(part.slice(4));
            if (part.startsWith('del.') || part.startsWith('ins.')) return this.tagName === part.slice(0, 3).toUpperCase() && this.className.split(/\s+/).includes(part.slice(4));
            if (part.startsWith('[data-blai-diff-locate-entry="')) return this.getAttribute('data-blai-diff-locate-entry') === part.slice(30, -2);
            return part.startsWith('.') && this.className.split(/\s+/).includes(part.slice(1));
        });
    }
    querySelectorAll(selector) {
        const result = [];
        for (const child of this.children) {
            if (!(child instanceof Element)) continue;
            if (child.matches(selector)) result.push(child);
            result.push(...child.querySelectorAll(selector));
        }
        return result;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) {
        for (let node = this; node; node = node.parentElement) if (node.matches?.(selector)) return node;
        return null;
    }
    compareDocumentPosition(other) {
        const all = [];
        const visit = node => { all.push(node); node.children?.forEach(visit); };
        let root = this;
        while (root.parentNode) root = root.parentNode;
        visit(root);
        return all.indexOf(this) < all.indexOf(other) ? Node.DOCUMENT_POSITION_FOLLOWING : 0;
    }
}

function installViewer(t) {
    const elements = new Map();
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, new Element());
        return elements.get(id);
    };
    const content = getElement('blai-diff-modal-content');
    const modeButtons = ['sentence', 'snippet', 'full'].map(mode => {
        const button = new Element('button');
        button.setAttribute('data-blai-diff-mode', mode);
        return button;
    });
    const handlers = new Map();
    const $ = selector => {
        if (selector === document) return {
        off(type, target) { if (target) handlers.delete(target); return this; },
        on(type, target, handler) { handlers.set(target, handler); return this; },
        };
        const id = String(selector).match(/^#([\w-]+)/)?.[1];
        const element = getElement(id);
        const api = {
            length: 1,
            html(value) { if (value === undefined) return element.html; element.html = value; return api; },
            text(value) { if (value === undefined) return element.text; element.text = value; element.textContent = value; return api; },
            val(value) { if (value === undefined) return element.value ?? ''; element.value = value; return api; },
            attr(key, value) { element[key] = value; return api; },
            prop(key, value) { if (value === undefined) return element[key]; element[key] = value; return api; },
            is: key => key === ':visible',
            toggleClass() { return api; },
            trigger() { return api; },
        };
        for (const name of ['empty', 'off', 'on', 'removeClass', 'addClass', 'toggle', 'removeAttr']) api[name] = () => api;
        return api;
    };
    const documentStub = {
        getElementById: getElement,
        querySelector: () => null,
        querySelectorAll: selector => selector === '[data-blai-diff-mode]' ? modeButtons : [],
        createElement: tag => new Element(tag),
        createDocumentFragment: () => new Element('#fragment'),
        createTreeWalker(root, _type, { acceptNode }) {
            const nodes = [];
            const visit = node => {
                if (node instanceof TextNode && acceptNode(node) === NodeFilter.FILTER_ACCEPT) nodes.push(node);
                node.children?.forEach(visit);
            };
            visit(root);
            let index = 0;
            return { nextNode() { return index < nodes.length ? (this.currentNode = nodes[index++], true) : false; } };
        },
        createRange() {
            return {
                setStart(node, offset) { this.node = node; this.start = offset; },
                setEnd(node, offset) { this.end = offset; },
                surroundContents(mark) {
                    const parent = this.node.parentNode;
                    const index = parent.children.indexOf(this.node);
                    const before = new TextNode(this.node.nodeValue.slice(0, this.start));
                    const hit = new TextNode(this.node.nodeValue.slice(this.start, this.end));
                    const after = new TextNode(this.node.nodeValue.slice(this.end));
                    mark.appendChild(hit);
                    parent.children.splice(index, 1, before, mark, after);
                    before.parentNode = parent;
                    mark.parentNode = parent;
                    after.parentNode = parent;
                },
            };
        },
        addEventListener() {},
        body: { classList: { add() {}, remove() {} } },
        documentElement: { setAttribute() {} },
        activeElement: null,
    };
    const restore = installGlobals({
        document: documentStub,
        window: { setTimeout, clearTimeout },
        $,
        Element,
        NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
        Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
        Worker: class {
            postMessage() { throw new Error('search must not start a Worker'); }
            terminate() {}
        },
    });
    resetDiffRuntimeState();
    t.after(() => { resetDiffRuntimeState(); resetModalState(); });
    t.after(restore);
    return { elements, handlers, content };
}

function block(text, className = 'blai-diff-snippet') {
    const element = new Element();
    element.className = className;
    element.appendChild(new TextNode(text));
    return element;
}

test('Difference navigation cycles change items and keeps source coordinates', async t => {
    const viewer = installViewer(t);
    const settings = makeRewriteSettings([]);
    const msg = { is_user: false, mes: 'new', swipe_id: 0, swipes: ['new'], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'old', 'new');
    initAppContext({ chat: [msg], extension_settings: { [extensionName]: settings } });
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const deletion = block('old');
    deletion.tagName = 'DEL';
    deletion.className = 'blai-diff-change';
    deletion.oldStart = '0';
    deletion.oldEnd = '3';
    const insertion = block('new');
    insertion.tagName = 'INS';
    insertion.className = 'blai-diff-change';
    const entry = block('', 'blai-diff-entry');
    const metadata = block('程序改写', 'blai-diff-entry-meta');
    entry.appendChild(metadata);
    entry.appendChild(deletion);
    entry.appendChild(insertion);
    const locate = new Element('button');
    locate.setAttribute('data-blai-diff-locate-entry', '0');
    metadata.appendChild(locate);
    viewer.content.appendChild(entry);
    viewer.elements.set('blai-diff-nav-count', new Element());
    const readText = node => node instanceof TextNode ? node.nodeValue : node.children.map(readText).join('');

    viewer.handlers.get('#blai-diff-nav-next')();
    assert.equal(diffRuntimeState.diffNavIndex, 0);
    assert.equal(viewer.elements.get('blai-diff-nav-count').textContent, '1 / 2');
    viewer.handlers.get('#blai-diff-nav-next')();
    assert.equal(diffRuntimeState.diffNavIndex, 1);
    assert.equal(viewer.elements.get('blai-diff-nav-count').textContent, '2 / 2');
    viewer.handlers.get('#blai-diff-nav-prev')();
    assert.equal(diffRuntimeState.diffNavIndex, 0);
    viewer.handlers.get('[data-blai-diff-locate-entry]').call(locate);
    assert.equal(diffRuntimeState.diffNavIndex, 0);
    assert.ok(entry.className.split(/\s+/).includes('blai-diff-nav-current'));
    assert.equal(deletion.oldStart, '0');
    assert.equal(deletion.oldEnd, '3');
    assert.equal(readText(deletion), 'old');
});

test('Difference search marks, filters and navigates without changing source text', async t => {
    const viewer = installViewer(t);
    const settings = makeRewriteSettings([]);
    const msg = { is_user: false, mes: 'new', swipe_id: 0, swipes: ['new'], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'old', 'new');
    initAppContext({ chat: [msg], extension_settings: { [extensionName]: settings } });
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const changed = block('old');
    const other = block('other');
    viewer.content.appendChild(changed);
    viewer.content.appendChild(other);

    const metadata = block('old AI 改写', 'blai-diff-entry-meta');
    changed.insertBefore(metadata, changed.firstChild);
    const readText = node => node instanceof TextNode ? node.nodeValue : node.children.map(readText).join('');
    assert.equal(readText(changed), 'old AI 改写old');

    viewer.handlers.get('#blai-diff-search-toggle')();
    viewer.elements.get('blai-diff-search-input').value = 'old';
    viewer.handlers.get('#blai-diff-search-input').call({ value: 'old' });
    assert.equal(viewer.content.querySelectorAll('mark.blai-diff-search-hit').length, 1);
    assert.equal(metadata.querySelectorAll('mark.blai-diff-search-hit').length, 0);
    assert.equal(other.hidden, true);
    assert.equal(diffRuntimeState.diffSearchIndex, 0);
    assert.equal(viewer.elements.get('blai-diff-search-count').textContent, '1 / 1');
    assert.equal(readText(changed), 'old AI 改写old');

    for (const blank of ['', '   ']) {
        viewer.handlers.get('#blai-diff-search-input').call({ value: blank });
        assert.equal(changed.hidden, false);
        assert.equal(other.hidden, false);
        assert.equal(viewer.content.querySelectorAll('.blai-diff-search-empty').length, 0);
        assert.equal(viewer.elements.get('blai-diff-search-count').textContent, '0 / 0');
    }
    viewer.handlers.get('#blai-diff-search-input').call({ value: 'missing' });
    const previousHint = viewer.content.querySelector('.blai-diff-search-empty');
    // The fake DOM does not create a Text node when textContent is assigned.
    previousHint.appendChild(new TextNode(previousHint.textContent));
    viewer.handlers.get('#blai-diff-search-input').call({ value: 'miss' });
    assert.equal(viewer.elements.get('blai-diff-search-count').textContent, '0 / 0');
    assert.equal(viewer.content.querySelectorAll('.blai-diff-search-empty').length, 1);
    viewer.handlers.get('#blai-diff-search-input').call({ value: '' });
    assert.equal(viewer.content.querySelectorAll('.blai-diff-search-empty').length, 0);
    assert.equal(changed.hidden, false);
    assert.equal(other.hidden, false);
    const notice = block('unmatched text', 'blai-diff-empty');
    viewer.content.appendChild(notice);
    viewer.handlers.get('#blai-diff-search-input').call({ value: 'unmatched' });
    assert.equal(viewer.elements.get('blai-diff-search-count').textContent, '0 / 0');
    viewer.handlers.get('#blai-diff-search-input').call({ value: 'old' });
    viewer.elements.get('blai-diff-only-matches').checked = false;
    viewer.handlers.get('#blai-diff-only-matches').call({ checked: false });
    assert.equal(other.hidden, false);
    viewer.handlers.get('#blai-diff-search-next')();
    assert.equal(diffRuntimeState.diffSearchIndex, 0);
    viewer.handlers.get('#blai-diff-search-input').call({ value: '' });
    assert.equal(viewer.content.querySelectorAll('mark.blai-diff-search-hit').length, 0);
    assert.equal(other.hidden, false);
    viewer.handlers.get('#blai-diff-search-back')();
    assert.equal(other.hidden, false);
    assert.equal(viewer.content.querySelectorAll('mark.blai-diff-search-hit').length, 0);
    assert.equal(readText(changed), 'old AI 改写old');
    assert.deepEqual(msg, { is_user: false, mes: 'new', swipe_id: 0, swipes: ['new'], extra: {}, __blai_diff_branch_meta: msg.__blai_diff_branch_meta });
});
