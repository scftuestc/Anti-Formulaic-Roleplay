import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindDiffEvents } from '../src/diff/events.js';
import { diffRuntimeState, resetDiffRuntimeState } from '../src/diff/state.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { makeRewriteSettings } from './helpers/host.mjs';
import { writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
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
            this.classList = { contains: () => false, add() {}, remove() {} };
        }
        getClientRects() { return this.visible ? [{}] : []; }
        querySelectorAll() { return []; }
        querySelector() { return null; }
        setAttribute(name, value) { this[name] = value; }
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
        const id = typeof selector === 'string' ? String(selector).match(/^#([\w-]+)/)?.[1] : selector?.id;
        const element = getElement(id);
        const api = {
            length: id ? 1 : 0,
            html(value) { if (value === undefined) return element.html; element.html = value; return api; },
            text(value) { if (value === undefined) return element.text; element.text = value; return api; },
            val(value) { if (value === undefined) return element.value ?? ''; element.value = value; return api; },
            attr(key, value) { element[key] = value; return api; },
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
    const documentStub = {
        getElementById: id => getElement(id),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        body: { classList: { add() {}, remove() {} } },
        documentElement: { setAttribute() {} },
        activeElement: null,
    };
    const restoreGlobals = installGlobals({ document: documentStub, window: { setTimeout, clearTimeout }, $, Worker: WorkerOverride, Element: FakeElement });
    resetDiffRuntimeState();
    t.after(() => {
        resetDiffRuntimeState();
        resetModalState();
    });
    t.after(restoreGlobals);
    return { elements, handlers: delegated.handlers };
}

function installWorker(t, { deferFirst = false } = {}) {
    const jobs = [];
    let firstDeferred = deferFirst ? deferred() : null;
    class TestWorker {
        constructor() { this.job = { worker: this, payload: null, result: null }; jobs.push(this.job); }
        postMessage(payload) {
            this.job.payload = payload;
            const finish = () => {
                if (this.job.cancelled) return;
                this.job.result = payload.kind === 'document' ? [`render-${jobs.length}`] : [];
                this.onmessage?.({ data: { result: this.job.result } });
            };
            if (firstDeferred) this.job.ready = firstDeferred.promise.then(finish);
            else this.job.ready = Promise.resolve().then(finish);
        }
        terminate() { this.job.cancelled = true; }
    }
    return { jobs, firstDeferred, Worker: TestWorker };
}

function installMessage() {
    const settings = makeRewriteSettings([]);
    settings.diffViewMode = 'snippet';
    const msg = { is_user: false, mes: 'new', swipe_id: 0, swipes: ['new'], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'old', 'new');
    initAppContext({ chat: [msg], extension_settings: { [extensionName]: settings }, saveSettingsDebounced() {} });
    return msg;
}

test('Difference modal reuses a cached render without another Worker', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('render-1'));
    assert.equal(worker.jobs.length, 1);

    diffRuntimeState.diffModalRefresh(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(worker.jobs.length, 1);
    assert.match(viewer.elements.get('blai-diff-modal-content').html, /render-1/);
    assert.doesNotMatch(viewer.elements.get('blai-diff-modal-content').html, /正在比较文本/);
});

test('Difference display mode cycles sentence, snippet and full with separate Workers', async t => {
    const worker = installWorker(t);
    const viewer = installDiffViewer(t, worker.Worker);
    const settings = getAppContext().extension_settings[extensionName];
    settings.diffViewMode = 'snippet';
    t.after(() => { settings.diffViewMode = 'snippet'; });
    const msg = { is_user: false, mes: 'new', swipe_id: 0, swipes: ['new'], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'old', 'new');
    initAppContext({ chat: [msg], extension_settings: { [extensionName]: settings }, saveSettingsDebounced() {} });
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const toggle = viewer.handlers.get('#blai-diff-mode-toggle');
    assert.equal(typeof toggle, 'function');
    const modes = [];
    for (let index = 0; index < 3; index++) {
        toggle();
        await waitFor(() => worker.jobs.length === index + 1);
        modes.push(worker.jobs[index].payload.mode);
    }
    assert.deepEqual(modes, ['full', 'sentence', 'snippet']);
    assert.equal(worker.jobs.length, 3);
    assert.equal(worker.jobs[0].payload.mode, 'full');
    assert.equal(worker.jobs[1].payload.mode, 'sentence');
    assert.equal(worker.jobs[2].payload.mode, 'snippet');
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
    assert.doesNotMatch(viewer.elements.get('blai-diff-modal-content').html, /render-1/);

    diffRuntimeState.diffModalRefresh(0);
    await waitFor(() => viewer.elements.get('blai-diff-modal-content').html.includes('render-2'));
    assert.equal(worker.jobs.length, 2);
});
