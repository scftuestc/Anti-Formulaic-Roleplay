import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindDiffEvents } from '../src/diff/events.js';
import { diffRuntimeState, resetDiffRuntimeState } from '../src/diff/state.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { installFakeHost, makeRewriteSettings } from './helpers/host.mjs';
import { getMessageDiffMeta, isMessageDiffReverted, writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { renderDiffDocument } from '../src/diff/compare.js';
import { deferred, waitFor } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { resetModalState } from '../src/ui/modal.js';

function installDiffViewer(t, WorkerOverride) {
    const elements = new Map();
    class FakeElement {
        constructor(id) {
            this.id = id;
            this.hidden = false;
            this.html = '';
            this.text = '';
            this.visible = true;
            this.style = {};
            this.attributes = {};
            this.classList = { contains: () => false, add() {}, remove() {} };
        }
        getClientRects() { return this.visible ? [{}] : []; }
        querySelectorAll() { return []; }
        querySelector() { return null; }
        setAttribute(name, value) { this[name] = value; this.attributes[name] = String(value); }
        getAttribute(name) { return this.attributes[name] ?? null; }
        addEventListener() {}
        removeEventListener() {}
        focus() {}
        contains() { return true; }
    }
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, new FakeElement(id));
        return elements.get(id);
    };
    const delegated = {
        handlers: new Map(),
        off(type, selector) {
            if (typeof selector === 'string') this.handlers.delete(selector);
            return delegated;
        },
        on(type, selector, handler) {
            if (typeof selector === 'string') this.handlers.set(selector, handler);
            return delegated;
        },
    };
    const $ = selector => {
        if (selector === document) return delegated;
        if (selector?.[0] instanceof FakeElement) selector = selector[0];
        const element = selector instanceof FakeElement ? selector : getElement(typeof selector === 'string' ? String(selector).match(/^#([\w-]+)/)?.[1] : selector?.id);
        const api = {
            length: element ? 1 : 0,
            html(value) {
                if (value === undefined) return element.html;
                element.html = value;
                element.querySelectorAll = selector => {
                    if (selector === 'del.blai-diff-change, ins.blai-diff-change, mark.blai-diff-ai-unchanged'
                        || selector === '[data-blai-diff-section]') {
                        return [...String(value).matchAll(/<(del|ins|mark)\b[^>]*class="[^"]*(?:blai-diff-change|blai-diff-ai-unchanged)[^"]*"[^>]*>/gu)]
                            .filter(match => selector !== '[data-blai-diff-section]' || match[0].includes('data-blai-diff-section='))
                            .map(match => ({
                                tagName: match[1].toUpperCase(),
                                getAttribute: name => match[0].match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null,
                            }));
                    }
                    return [];
                };
                return api;
            },
            text(value) { if (value === undefined) return element.text; element.text = value; element.textContent = value; return api; },
            val(value) { if (value === undefined) return element.value ?? ''; element.value = value; return api; },
            attr(key, value) {
                if (value === undefined) return element[key] ?? element.attributes?.[key];
                element[key] = value;
                element.attributes[key] = String(value);
                return api;
            },
            prop(key, value) { if (value === undefined) return element[key]; element[key] = value; return api; },
            is(key) { return key === ':visible' ? element.visible : false; },
            toggle(value) { if (value !== undefined) element.visible = value; return api; },
            hasClass() { return false; },
            trigger() { return api; },
        };
        for (const method of ['empty', 'off', 'on', 'removeClass', 'toggleClass', 'addClass', 'removeData', 'removeAttr', 'css']) {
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
        getElementById: id => getElement(id),
        querySelector: () => null,
        querySelectorAll: selector => selector === '[data-blai-diff-mode]' ? modeButtons : [],
        addEventListener() {},
        body: { classList: { add() {}, remove() {} } },
        documentElement: { setAttribute() {} },
        activeElement: null,
    };
    const restoreGlobals = installGlobals({ document: documentStub, window: { setTimeout, clearTimeout }, $, Worker: WorkerOverride, Element: FakeElement });
    const previous = { ...getAppContext() };
    resetDiffRuntimeState();
    t.after(() => {
        resetDiffRuntimeState();
        resetModalState();
        initAppContext(previous);
    });
    t.after(restoreGlobals);
    function assertMode(mode) {
        for (const button of modeButtons) {
            const value = button.getAttribute('data-blai-diff-mode');
            assert.equal(button.getAttribute('aria-pressed'), String(value === mode), value);
        }
    }
    return { elements, handlers: delegated.handlers, assertMode };
}

function installWorker(t, { deferFirst = false } = {}) {
    const jobs = [];
    let firstDeferred = deferFirst ? deferred() : null;
    let taskIndex = 0;
    class TestWorker {
        constructor() { this.job = { worker: this, payload: null, result: null, ready: null }; jobs.push(this.job); }
        postMessage(payload) {
            this.job.payload = payload;
            taskIndex++;
            const index = taskIndex;
            const finish = () => {
                if (this.job.cancelled) return;
                this.job.result = payload.kind === 'document' ? renderDiffDocument(payload.pairs, payload.mode, payload.visibleSections) : [];
                this.onmessage?.({ data: { result: this.job.result } });
            };
            if (firstDeferred && index === 1) this.job.ready = firstDeferred.promise.then(finish);
            else this.job.ready = Promise.resolve().then(finish);
            this.ready = this.job.ready;
        }
        terminate() { this.job.cancelled = true; this.terminated = true; }
    }
    return { jobs, firstDeferred, Worker: TestWorker };
}

function installMessage(oldText = 'old', newText = 'new') {
    const settings = makeRewriteSettings([]);
    settings.diffViewMode = 'snippet';
    const msg = { is_user: false, mes: newText, swipe_id: 0, swipes: [newText], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), oldText, newText);
    initAppContext({ chat: [msg], extension_settings: { [extensionName]: settings }, saveSettingsDebounced() {} });
    return msg;
}

test('Difference reverts only the selected Swipe and does not overwrite a manual edit on another Swipe', async t => {
    const { handlers } = installDiffViewer(t, installWorker(t).Worker);
    const msg = { is_user: false, mes: 'second', swipe_id: 1, swipes: ['first', { mes: 'second', keep: true }], extra: {} };
    writeMessageDiffProgram(msg, 'swipe:0', 'original first', 'first');
    writeMessageDiffProgram(msg, 'swipe:1', 'original second', 'second');
    const first = getMessageDiffMeta(msg, 'swipe:0');
    const saves = [];
    installFakeHost({ chat: [msg], context: { saveChat: async () => saves.push(structuredClone(msg)) } });
    t.after(resetIncrementalChatSaveState);
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const revert = handlers.get('#blai-diff-revert-toggle');
    revert();
    await flushIncrementalChatSave();
    assert.equal(msg.mes, 'original second');
    assert.deepEqual(msg.swipes, ['first', { mes: 'original second', keep: true }]);
    assert.equal(isMessageDiffReverted(msg), true);
    assert.deepEqual(getMessageDiffMeta(msg, 'swipe:0'), first);
    assert.deepEqual(saves, [msg]);

    msg.swipe_id = 0;
    msg.mes = msg.swipes[0] = 'edited first';
    assert.equal(isMessageDiffReverted(msg), false);
    const edited = structuredClone(msg);
    revert();
    assert.equal(await flushIncrementalChatSave(), false);
    assert.deepEqual(msg, edited);
    assert.equal(saves.length, 1);
});

test('Difference modal reuses a cached render without another Worker', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('blai-diff-change'));
    assert.equal(worker.jobs.length, 1);

    diffRuntimeState.diffModalRefresh(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(worker.jobs.length, 1);
    assert.match(viewer.elements.get('blai-diff-modal-content').html, /blai-diff-change/);
    assert.doesNotMatch(viewer.elements.get('blai-diff-modal-content').html, /正在比较文本/);
});

test('one replacement counts once per source with raw delete and insert offsets intact', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage();
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), '甲', '乙');
    msg.mes = '丙';
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('blai-diff-change'));
    const nodes = viewer.elements.get('blai-diff-modal-content').querySelectorAll('[data-blai-diff-section]');
    assert.deepEqual(nodes.map(node => node.getAttribute('data-blai-old-start')), ['0', '1', '0', '1']);
    assert.equal(viewer.elements.get('blai-diff-stat-program').textContent, '1');
    assert.equal(viewer.elements.get('blai-diff-stat-manual').textContent, '1');
    assert.equal(viewer.elements.get('blai-diff-nav-count').textContent, '0 / 2');
});

test('Difference display mode is selected directly and an active mode does not compare again', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage('首句。“旧句。仍在说。”\n末段。', '首句。“新句。仍在说。”\n末段。');
    const save = t.mock.fn();
    initAppContext({ saveSettingsDebounced: save });
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const selectMode = viewer.handlers.get('[data-blai-diff-mode]');
    assert.equal(typeof selectMode, 'function');
    for (const [index, mode] of ['full', 'sentence', 'snippet', 'snippet'].entries()) {
        selectMode.call(viewer.elements.get(`blai-diff-mode-${mode}`));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(worker.jobs.length, Math.min(index + 1, 3));
        assert.equal(save.mock.callCount(), worker.jobs.length);
        assert.equal(worker.jobs.at(-1).payload.mode, mode);
        viewer.assertMode(mode);
        const html = viewer.elements.get('blai-diff-modal-content').html;
        assert.match(html, /旧[\s\S]*新/u);
        assert.equal(html.includes('仍在说。'), mode !== 'snippet', mode);
        assert.equal(html.includes('末段。'), mode === 'full', mode);
    }
});

test('Difference source filter isolates cached renders and resets navigation stats', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const settings = makeRewriteSettings([]);
    settings.diffViewMode = 'snippet';
    const saves = [];
    const msg = { is_user: false, mes: 'edited', swipe_id: 0, swipes: ['edited'], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'old', 'new');
    initAppContext({ chat: [msg], extension_settings: { [extensionName]: settings }, saveSettingsDebounced() { saves.push(1); } });
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => worker.jobs.length === 1);
    assert.equal(worker.jobs[0].payload.visibleSections, null);
    assert.equal(worker.jobs[0].payload.pairs.length, 2);
    assert.equal(worker.jobs[0].payload.pairs[1].section, 'manual');
    assert.equal(worker.jobs[0].payload.pairs[1].oldText, 'new');
    assert.equal(worker.jobs[0].payload.pairs[1].newText, 'edited');

    assert.equal(viewer.handlers.has('#blai-diff-filter-toggle'), false);
    assert.equal(viewer.handlers.has('[data-blai-diff-filter-source]'), true);
    viewer.handlers.get('[data-blai-diff-filter-source]').call({
        getAttribute: () => 'manual',
    });
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('data-blai-diff-section="manual"'));
    assert.deepEqual(worker.jobs[1].payload.visibleSections, ['manual']);
    assert.equal(worker.jobs[1].payload.pairs[0].section, 'manual');
    assert.equal(worker.jobs[1].payload.pairs.length, 1);
    assert.match(viewer.elements.get('blai-diff-modal-content').html, /data-blai-diff-section="manual"/u);
    // new → edited has two independent replacements separated by the retained "e".
    assert.equal(viewer.elements.get('blai-diff-stat-manual').textContent, '2');
    assert.equal(viewer.elements.get('blai-diff-stat-program').textContent, '0');
    assert.equal(viewer.elements.get('blai-diff-nav-count').textContent, '0 / 2');
    assert.equal(worker.jobs.length, 2);
    viewer.handlers.get('#blai-diff-filter-clear')();
    await waitFor(() => worker.jobs.length === 3 && viewer.elements.get('blai-diff-modal-content').html.includes('data-blai-diff-section="manual"'));
    assert.equal(worker.jobs[2].payload.visibleSections, null);
    assert.equal(worker.jobs[2].payload.pairs.length, 2);
    diffRuntimeState.diffModalRefresh(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(worker.jobs.length, 3);
    assert.deepEqual(saves, []);
});

test('clicking a manual change skips candidate lookup while a program change still opens it', t => {
    const viewer = installDiffViewer(t, installWorker(t).Worker);
    t.after(installGlobals({ Node: { ELEMENT_NODE: 1 } }));
    const msg = installMessage();
    msg.mes = 'edited';
    const settings = getAppContext().extension_settings[extensionName];
    settings.rules = [{ name: 'fixture', subRules: [{ mode: 'text', targets: ['old', 'new'], replacements: ['edited'] }] }];
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffRelatedRuleMode = true;
    const click = viewer.handlers.get('#blai-diff-modal-content del.blai-diff-change, #blai-diff-modal-content ins.blai-diff-change');
    const manual = {
        tagName: 'DEL', textContent: 'new', closest() { return this; },
        getAttribute: key => key === 'data-blai-diff-section' ? 'manual' : null,
    };
    const event = { preventDefault() {}, stopPropagation() {} };
    click.call(manual, event);
    assert.ok(!viewer.elements.get('blai-diff-related-body')?.html);
    click.call({ ...manual, textContent: 'old', getAttribute: key => key === 'data-blai-diff-section' ? 'program' : null }, event);
    assert.match(viewer.elements.get('blai-diff-related-body').html, /data-rule-index="0"/u);
});

test('manual edit notice cannot displace the empty source filter message', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage();
    msg.mes = 'manual edit';
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const toggle = viewer.handlers.get('[data-blai-diff-filter-source]');
    toggle.call({ getAttribute: () => 'manual' });
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('data-blai-diff-section="manual"'));
    toggle.call({ getAttribute: () => 'manual' });
    assert.match(viewer.elements.get('blai-diff-modal-content').html, /当前筛选下没有改写内容/);
    assert.equal(worker.jobs.length, 1);
});

test('Difference source filter supports empty results and clears on a new message', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => worker.jobs.length === 1);
    viewer.handlers.get('[data-blai-diff-filter-source]').call({ getAttribute: () => 'program' });
    await waitFor(() => worker.jobs.length === 2);
    viewer.handlers.get('[data-blai-diff-filter-source]').call({ getAttribute: () => 'program' });
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('当前筛选下没有改写内容'));
    assert.equal(worker.jobs.length, 2);
    assert.match(viewer.elements.get('blai-diff-modal-content').html, /当前筛选下没有改写内容/u);

    const next = { is_user: false, mes: 'next', swipe_id: 0, swipes: ['next'], extra: {} };
    writeMessageDiffProgram(next, getMessageDiffBranchKey(next), 'old', 'next');
    getAppContext().chat.push(next);
    const nextButton = viewer.elements.get('blai-diff-modal-content');
    nextButton.setAttribute('data-index', '1');
    const openNext = viewer.handlers.get('.blai-diff-btn');
    assert.equal(typeof openNext, 'function');
    openNext.call([nextButton]);
    assert.equal(diffRuntimeState.currentMessage, next);
    assert.equal(diffRuntimeState.diffFilterEnabled, false);
    assert.deepEqual(diffRuntimeState.diffSelectedSources, []);
});

test('Difference modal discards a Worker result when the selected display mode changed', async t => {
    const worker = installWorker(t, { deferFirst: true });
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => worker.jobs.length === 1);
    viewer.handlers.get('[data-blai-diff-mode]').call(viewer.elements.get('blai-diff-mode-full'));
    await waitFor(() => worker.jobs.length === 2);
    worker.firstDeferred.resolve();
    await waitFor(() => worker.jobs[1]?.ready);
    await worker.jobs[1].ready;
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('data-blai-diff-section'));
    assert.match(viewer.elements.get('blai-diff-modal-content').html, /blai-diff-full-modified/u);
    assert.doesNotMatch(viewer.elements.get('blai-diff-modal-content').html, /blai-diff-snippet/u);
    assert.equal(worker.jobs[0].worker.terminated, true);
    assert.equal(worker.jobs[1].payload.mode, 'full');
    viewer.assertMode('full');
});


test('Difference modal discards a Worker result when its stage input changed', async t => {
    const worker = installWorker(t, { deferFirst: true });
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => worker.jobs.length === 1);
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'old', 'later');
    worker.firstDeferred.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.doesNotMatch(viewer.elements.get('blai-diff-modal-content').html, /data-blai-diff-section/);

    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => worker.jobs.length === 2 && viewer.elements.get('blai-diff-modal-content').html.includes('data-blai-diff-section'));
    assert.equal(worker.jobs[1].payload.pairs[0].newText, 'later');
    assert.equal(worker.jobs.length, 2);
});
