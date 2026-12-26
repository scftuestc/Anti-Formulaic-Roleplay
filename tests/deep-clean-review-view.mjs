import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { installGlobals } from './helpers/globals.mjs';
import { getTextDiffOperations } from '../src/diff/compare.js';
import { resolveDeepCleanReviewedText } from '../src/deepClean/review.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { bindDeepCleanEvents } from '../src/deepClean/events.js';
import { installViewFixture } from './helpers/deep-clean-view.mjs';

test('stopping a review save shows the pending state, previous receipts and escaped failures once', async t => {
    const fixture = installViewFixture(t);
    const { content } = fixture;
    bindDeepCleanEvents();
    const stop = fixture.register('#blai-deep-clean-stop', 'button');
    const apply = fixture.register('#blai-deep-clean-apply', 'button');
    initAppContext({ getSillyTavernContext: () => ({}), setWorldInfoCache() {} });
    const run = {
        input: { processingMode: 'program', programApplyPolicy: 'review', characterKeys: [], chats: [] },
        scanResult: { affectedItemIndexes: [0, 1, 2], affectedItemCount: 3, scannedItemCount: 3 },
        contentItems: [{
            kind: 'external-world-book-entry', originalText: 'old',
            locator: { worldBookKey: '<book>', entryKey: 'a' },
        }],
    };
    deepCleanRuntimeState.deepCleanPhase = 'review';
    deepCleanRuntimeState.deepCleanSelection = {
        run, aiBatchSummaries: [],
        applyResults: [{ unitResults: [{ status: 'applied', itemIndexes: [1] }] }],
        currentReviewSession: {
            processedRun: run, reviewItemIndexes: [0],
            reviewItems: [{ itemIndex: 0, blocks: [{ type: 'equal', runs: [{ text: 'new' }] }] }],
        },
    };
    let pendingText;
    let pendingWrites;
    t.mock.method(globalThis, 'fetch', async path => {
        if (path === '/api/worldinfo/get') return { ok: true, json: async () => ({ entries: { a: { content: 'old' } } }) };
        fixture.handlers.get('click:#blai-deep-clean-stop').call(stop);
        pendingText = stop.text;
        pendingWrites = content.htmlWrites;
        return { ok: false, status: 409 };
    });
    await fixture.handlers.get('click:#blai-deep-clean-apply').call(apply);
    assert.match(pendingText, /正在停止/);
    assert.equal(content.htmlWrites, pendingWrites + 1);
    assert.match(content.html, /已停止/);
    assert.match(content.html, /成功应用 1 项/);
    assert.match(content.html, /写入失败或需复核 1 项/);
    assert.match(content.html, /&lt;book&gt;.*409/);
    assert.doesNotMatch(content.html, /<book>|所有批次均已处理|保留原文|NaN/);
});

function installReviewFixture(t, WorkerOverride) {
    const { content, handlers, register } = installViewFixture(t);
    getAppContext().extension_settings[extensionName].logLevel = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const workers = [];
    class Worker {
        constructor() { workers.push(this); }
        postMessage({ pairs: [{ oldText, newText }] }) {
            const reply = this.onmessage;
            this.finish = () => reply({ data: { result: [getTextDiffOperations(oldText, newText)] } });
        }
        terminate() { this.terminated = true; }
    }
    t.after(installGlobals({ Worker: WorkerOverride ?? Worker, HTMLElement: class {} }));
    bindDeepCleanEvents();
    const blocks = [
        { type: 'equal', runs: [{ source: 'original', text: 'old' }] },
        { type: 'diff', active: 'new', oldRuns: [{ text: 'A' }], newRuns: [{ text: 'B' }] },
    ];
    const session = {
        processedRun: { contentItems: [{ originalText: 'oldA' }, { originalText: 'next' }] },
        currentItemIndex: 0, reviewItemIndexes: [0, 1], viewMode: 'review',
        reviewItems: [{ itemIndex: 0, blocks }, { itemIndex: 1, blocks: [{ type: 'equal', runs: [{ text: 'next' }] }] }],
    };
    deepCleanRuntimeState.deepCleanPhase = 'review';
    deepCleanRuntimeState.deepCleanSelection = {
        run: {
            input: { processingMode: 'program', characterKeys: [], chats: [] },
            scanResult: { affectedItemIndexes: [0, 1, 2], affectedItemCount: 3, scannedItemCount: 3 },
        },
        aiBatchSummaries: [],
        applyResults: [{ unitResults: [{ status: 'applied', itemIndexes: [2] }] }],
        currentReviewSession: session,
    };
    const equal = register('review-equal');
    const branch = register('review-branch');
    for (const block of [equal, branch]) {
        block.parent = content;
        block.setAttribute('contenteditable', 'plaintext-only');
    }
    equal.setAttribute('data-deep-clean-review-equal-block-index', '0');
    branch.setAttribute('data-deep-clean-review-block-index', '1');
    const edit = (text, block = equal) => {
        block.innerText = text;
        const selector = block === equal ? '[data-deep-clean-review-equal-block-index]' : '[data-deep-clean-review-block-branch].is-active';
        handlers.get('input:' + selector).call(block);
    };
    const click = (selector, button = register(selector, 'button')) => handlers.get('click:' + selector).call(button);
    return { workers, content, click, register, session, blocks, equal, branch, edit };
}

test('rapid edits compare only the latest text after a pause and keep manual runs', async t => {
    const { workers, edit, blocks } = installReviewFixture(t);
    for (let i = 1; i <= 24; i++) {
        t.mock.timers.tick(40);
        edit('old' + i);
        await settle();
    }
    t.mock.timers.tick(119);
    await settle();
    assert.equal(workers.length, 0);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(workers.length, 1);
    workers[0].finish();
    await settle();
    assert.deepEqual(blocks[0].runs, [{ source: 'original', text: 'old' }, { source: 'manual', text: '24' }]);
});

test('branch and view switches flush pending edits and wait for the latest comparison', async t => {
    const { workers, edit, branch, blocks, content, click, register, session } = installReviewFixture(t);
    edit('edited', branch);
    branch.setAttribute('data-deep-clean-review-block-branch', 'old');
    branch.classList = { contains: () => false };
    click('[data-deep-clean-review-block-branch]', branch);
    await settle();
    assert.equal(blocks[1].active, 'new');
    workers[0].finish();
    await settle();
    assert.equal(blocks[1].active, 'old');
    assert.match(content.html, /edited/);

    edit('old!', branch);
    edit('first');
    const view = register('view', 'button');
    view.setAttribute('data-deep-clean-review-view', 'final');
    const switching = click('[data-deep-clean-review-view]', view);
    await settle();
    assert.equal(workers.length, 3);
    edit('latest');
    assert.equal(workers[2].terminated, true);
    workers[1].finish();
    workers[2].finish();
    await settle();
    assert.equal(session.viewMode, 'review');
    workers[3].finish();
    await switching;
    assert.match(content.html, /latestold!/);
});

test('navigation waits for the pending comparison without a timer delay', async t => {
    const { workers, edit, click, session } = installReviewFixture(t);
    edit('before-nav');
    const navigation = click('[data-deep-clean-review-nav]');
    await settle();
    assert.equal(session.currentItemIndex, 0);
    workers[0].finish();
    await navigation;
    assert.equal(session.currentItemIndex, 1);
    assert.equal(resolveDeepCleanReviewedText(session, 0), 'before-navB');
});

test('apply locks both plaintext editors while flushing the edit that restores the original', async t => {
    const { workers, edit, click, equal, branch, session } = installReviewFixture(t);
    edit('A', branch);
    const apply = click('#blai-deep-clean-apply');
    for (const block of [equal, branch]) assert.equal(block.getAttribute('contenteditable'), 'false');
    await settle();
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'apply');
    workers[0].finish();
    await apply;
    assert.equal(resolveDeepCleanReviewedText(session, 0), 'oldA');
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'complete');
});

test('stop cancels both a queued edit and a running comparison without a late update', async t => {
    const { workers, edit, click, branch, session } = installReviewFixture(t);
    edit('late');
    t.mock.timers.tick(120);
    await settle();
    edit('queued', branch);
    click('#blai-deep-clean-stop');
    assert.equal(workers[0].terminated, true);
    workers[0].finish();
    t.mock.timers.tick(500);
    await settle();
    assert.equal(workers.length, 1);
    assert.equal(resolveDeepCleanReviewedText(session, 0), 'oldB');
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'stopped');
});

for (const trigger of ['navigation', 'idle', 'apply']) {
    test(`a failed review edit on ${trigger} shows previous receipts once`, async t => {
        const { content, click, edit } = installReviewFixture(t, class { constructor() { throw new Error('comparison failed'); } });
        edit('edited');
        if (trigger === 'navigation') await click('[data-deep-clean-review-nav]');
        else if (trigger === 'apply') await click('#blai-deep-clean-apply');
        else t.mock.timers.tick(120);
        await settle();
        assert.match(content.html, /comparison failed/);
        assert.match(content.html, /成功应用 1 项/);
        assert.match(content.html, /2 项无写入回执/);
        assert.equal(content.htmlWrites, 1);
        assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
    });
}
