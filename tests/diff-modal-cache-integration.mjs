import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { bindDiffEvents } from '../src/diff/events.js';
import { diffRuntimeState, resetDiffRuntimeState } from '../src/diff/state.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { installFakeHost } from './helpers/host.mjs';
import { clearMessageDiffMeta, getMessageDiffMeta, isMessageDiffReverted, writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { installDiffViewer, installMessage } from './helpers/diff-viewer.mjs';
import { installGlobals } from './helpers/globals.mjs';

test('Difference reverts only the selected Swipe and does not overwrite a manual edit on another Swipe', async t => {
    const { handlers } = installDiffViewer(t);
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

function assertEmptyViewer(viewer) {
    const field = name => viewer.elements.get('blai-diff-' + name);
    assert.equal(field('nav-count').textContent, '0 / 0');
    assert.match(field('nav-summary').textContent, /^0 处改动/u);
    assert.equal(field('nav-prev').disabled, true);
    for (const source of ['program', 'manual', 'ai']) assert.equal(field('stat-' + source).textContent, '0');
    assert.equal(field('search-count').textContent, '0 / 0');
    assert.equal(field('search-next').disabled, true);
    assert.equal(diffRuntimeState.diffNavIndex, -1);
}

test('reverting a visible comparison clears navigation, search and source counts with one save', async t => {
    const viewer = installDiffViewer(t);
    const save = t.mock.fn();
    const msg = installMessage('old', 'new', save);
    t.after(resetIncrementalChatSaveState);
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await viewer.waitForComparison(1);
    assert.equal(viewer.elements.get('blai-diff-stat-program').textContent, '1');
    viewer.handlers.get('#blai-diff-search-toggle')();
    viewer.handlers.get('#blai-diff-revert-toggle')();
    await flushIncrementalChatSave();
    assert.match(viewer.content.html, /已撤回/u);
    assertEmptyViewer(viewer);
    assert.equal(viewer.elements.get('blai-diff-search-row').hidden, true);
    assert.equal(save.mock.callCount(), 1);
});

test('loading, failed comparisons and missing metadata do not retain the previous counts', async t => {
    const { viewer, save } = openEditedMessage(t);
    await viewer.waitForComparison(1);
    const msg = diffRuntimeState.currentMessage;
    assert.ok(Number(viewer.elements.get('blai-diff-stat-manual').textContent) > 0);
    msg.mes = msg.swipes[0] = 'second edit';
    diffRuntimeState.diffModalRefresh(0);
    assert.match(viewer.content.html, /正在比较/u);
    assertEmptyViewer(viewer);
    viewer.jobs[1].onmessage({ data: { error: 'fixture' } });
    await settle();
    assert.match(viewer.content.html, /比较失败/u);
    assertEmptyViewer(viewer);
    diffRuntimeState.diffModalRefresh(0);
    await viewer.waitForComparison(3);
    assert.equal(viewer.elements.get('blai-diff-stat-program').textContent, '1');
    clearMessageDiffMeta(msg);
    diffRuntimeState.diffModalRefresh(0);
    assert.match(viewer.content.html, /未触发差异/u);
    assertEmptyViewer(viewer);
    assert.equal(save.mock.callCount(), 0);
});

test('fresh and cached Difference renders collect visible changes once for both count and sources', async t => {
    const viewer = installDiffViewer(t);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const queries = t.mock.method(viewer.content, 'querySelectorAll');
    const scans = () => queries.mock.calls.filter(call => call.arguments[0].includes('del.blai-diff-change')).length;
    diffRuntimeState.diffModalRefresh(0);
    await viewer.waitForComparison(1);
    assert.equal(scans(), 1);
    diffRuntimeState.diffModalRefresh(0);
    assert.equal(scans(), 2);
    assert.equal(viewer.elements.get('blai-diff-stat-program').textContent, '1');
    assert.equal(viewer.elements.get('blai-diff-nav-count').textContent, '0 / 1');
});

test('Difference modal reuses a cached render without another Worker', async t => {
    const viewer = installDiffViewer(t);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await viewer.waitForComparison(1);
    assert.match(viewer.content.html, /blai-diff-change/u);

    diffRuntimeState.diffModalRefresh(0);
    await settle();
    assert.equal(viewer.jobs.length, 1);
    assert.match(viewer.content.html, /blai-diff-change/);
    assert.doesNotMatch(viewer.content.html, /正在比较文本/);
});

test('one replacement counts once per source with raw delete and insert offsets intact', async t => {
    const viewer = installDiffViewer(t);
    const msg = installMessage();
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), '甲', '乙');
    msg.mes = '丙';
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await viewer.waitForComparison(1);
    assert.match(viewer.content.html, /blai-diff-change/u);
    const nodes = viewer.content.querySelectorAll('[data-blai-diff-section]');
    assert.deepEqual(nodes.map(node => node.getAttribute('data-blai-old-start')), ['0', '1', '0', '1']);
    assert.equal(viewer.elements.get('blai-diff-stat-program').textContent, '1');
    assert.equal(viewer.elements.get('blai-diff-stat-manual').textContent, '1');
    assert.equal(viewer.elements.get('blai-diff-nav-count').textContent, '0 / 2');
});

test('Difference display mode is selected directly and an active mode does not compare again', async t => {
    const viewer = installDiffViewer(t);
    const msg = installMessage('首句。“旧句。仍在说。”\n末段。', '首句。“新句。仍在说。”\n末段。');
    const save = t.mock.fn();
    initAppContext({ saveSettingsDebounced: save });
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const selectMode = viewer.handlers.get('[data-blai-diff-mode]');
    assert.equal(typeof selectMode, 'function');
    for (const [index, mode] of ['full', 'sentence', 'snippet', 'snippet'].entries()) {
        selectMode.call(viewer.elements.get(`blai-diff-mode-${mode}`));
        if (index < 3) await viewer.waitForComparison(index + 1);
        else await settle();
        assert.equal(viewer.jobs.length, Math.min(index + 1, 3));
        assert.equal(save.mock.callCount(), viewer.jobs.length);
        assert.equal(viewer.jobs.at(-1).payload.mode, mode);
        viewer.assertMode(mode);
        const html = viewer.content.html;
        assert.match(html, /旧[\s\S]*新/u);
        assert.equal(html.includes('仍在说。'), mode !== 'snippet', mode);
        assert.equal(html.includes('末段。'), mode === 'full', mode);
    }
});

function openEditedMessage(t, options) {
    const viewer = installDiffViewer(t, options);
    const msg = installMessage();
    msg.mes = msg.swipes[0] = 'edited';
    const save = t.mock.fn();
    initAppContext({ saveSettingsDebounced: save });
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    return { viewer, save };
}

test('Difference source filter isolates cached renders and resets navigation stats', async t => {
    const { viewer, save } = openEditedMessage(t);
    const initial = await viewer.waitForComparison(1);
    const unfiltered = viewer.content.html;
    assert.match(unfiltered, /data-blai-diff-section="program"/u);
    assert.match(unfiltered, /data-blai-diff-section="manual"/u);
    assert.equal(initial.visibleSections, null);
    assert.equal(initial.pairs.length, 2);
    assert.equal(initial.pairs[1].section, 'manual');
    assert.equal(initial.pairs[1].oldText, 'new');
    assert.equal(initial.pairs[1].newText, 'edited');

    assert.equal(viewer.handlers.has('#blai-diff-filter-toggle'), false);
    assert.equal(viewer.handlers.has('[data-blai-diff-filter-source]'), true);
    viewer.handlers.get('[data-blai-diff-filter-source]').call({
        getAttribute: () => 'manual',
    });
    const filtered = await viewer.waitForComparison(2);
    assert.deepEqual(filtered.visibleSections, ['manual']);
    assert.equal(filtered.pairs[0].section, 'manual');
    assert.equal(filtered.pairs.length, 1);
    assert.match(viewer.content.html, /data-blai-diff-section="manual"/u);
    assert.doesNotMatch(viewer.content.html, /data-blai-diff-section="program"/u);
    // new → edited has two independent replacements separated by the retained "e".
    assert.equal(viewer.elements.get('blai-diff-stat-manual').textContent, '2');
    assert.equal(viewer.elements.get('blai-diff-stat-program').textContent, '0');
    assert.equal(viewer.elements.get('blai-diff-nav-count').textContent, '0 / 2');
    viewer.handlers.get('#blai-diff-filter-clear')();
    assert.equal(viewer.content.html, unfiltered);
    assert.equal(viewer.jobs.length, 2);
    assert.equal(save.mock.callCount(), 0);
});

test('clearing a source filter recomputes an interrupted comparison and caches the completed result', async t => {
    const { viewer, save } = openEditedMessage(t, { deferFirst: true });
    assert.equal(viewer.jobs.length, 1);
    viewer.handlers.get('[data-blai-diff-filter-source]').call({ getAttribute: () => 'manual' });
    assert.equal(viewer.jobs[0].terminated, true);
    await viewer.waitForComparison(2);
    viewer.firstDeferred.resolve();
    await viewer.jobs[0].ready;
    assert.match(viewer.content.html, /data-blai-diff-section="manual"/u);
    assert.doesNotMatch(viewer.content.html, /data-blai-diff-section="program"/u);

    viewer.handlers.get('#blai-diff-filter-clear')();
    const cleared = await viewer.waitForComparison(3);
    assert.match(viewer.content.html, /data-blai-diff-section="program"/u);
    assert.match(viewer.content.html, /data-blai-diff-section="manual"/u);
    assert.equal(cleared.visibleSections, null);
    assert.equal(cleared.pairs.length, 2);
    diffRuntimeState.diffModalRefresh(0);
    await settle();
    assert.equal(viewer.jobs.length, 3);
    assert.equal(save.mock.callCount(), 0);
});

test('clicking a manual change skips candidate lookup while a program change still opens it', t => {
    const viewer = installDiffViewer(t);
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
    const viewer = installDiffViewer(t);
    const msg = installMessage();
    msg.mes = 'manual edit';
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    const toggle = viewer.handlers.get('[data-blai-diff-filter-source]');
    toggle.call({ getAttribute: () => 'manual' });
    await viewer.waitForComparison(1);
    assert.match(viewer.content.html, /data-blai-diff-section="manual"/u);
    toggle.call({ getAttribute: () => 'manual' });
    assert.match(viewer.content.html, /当前筛选下没有改写内容/);
    assert.equal(viewer.jobs.length, 1);
});

test('Difference source filter supports empty results and clears on a new message', async t => {
    const viewer = installDiffViewer(t);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    await viewer.waitForComparison(1);
    viewer.handlers.get('[data-blai-diff-filter-source]').call({ getAttribute: () => 'program' });
    await viewer.waitForComparison(2);
    viewer.handlers.get('[data-blai-diff-filter-source]').call({ getAttribute: () => 'program' });
    assert.equal(viewer.jobs.length, 2);
    assert.match(viewer.content.html, /当前筛选下没有改写内容/u);
    assert.deepEqual(diffRuntimeState.diffSelectedSources, []);

    const next = { is_user: false, mes: 'next', swipe_id: 0, swipes: ['next'], extra: {} };
    writeMessageDiffProgram(next, getMessageDiffBranchKey(next), 'old', 'next');
    getAppContext().chat.push(next);
    const nextButton = viewer.content;
    nextButton.setAttribute('data-index', '1');
    const openNext = viewer.handlers.get('.blai-diff-btn');
    assert.equal(typeof openNext, 'function');
    openNext.call([nextButton]);
    await viewer.waitForComparison(3);
    assert.equal(diffRuntimeState.currentMessage, next);
    assert.equal(diffRuntimeState.diffSelectedSources, null);
});

test('closing the viewer clears transient selection but keeps the search preference until chat reset', t => {
    const { handlers } = installDiffViewer(t);
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffSelectedSources = ['manual'];
    diffRuntimeState.diffOnlyMatches = false;
    diffRuntimeState.diffRelatedRuleMode = true;
    handlers.get('#blai-diff-modal-close')();
    assert.equal(diffRuntimeState.currentMessage, null);
    assert.equal(diffRuntimeState.diffSelectedSources, null);
    assert.equal(diffRuntimeState.diffRelatedRuleMode, false);
    assert.equal(diffRuntimeState.diffOnlyMatches, false);
    resetDiffRuntimeState();
    assert.equal(diffRuntimeState.diffOnlyMatches, true);
});

test('Difference modal discards a Worker result when the selected display mode changed', async t => {
    const viewer = installDiffViewer(t, { deferFirst: true });
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    assert.equal(viewer.jobs.length, 1);
    viewer.handlers.get('[data-blai-diff-mode]').call(viewer.elements.get('blai-diff-mode-full'));
    assert.equal(viewer.jobs[0].terminated, true);
    viewer.firstDeferred.resolve();
    await viewer.jobs[0].ready;
    const current = await viewer.waitForComparison(2);
    assert.match(viewer.content.html, /data-blai-diff-section/u);
    assert.match(viewer.content.html, /blai-diff-full-modified/u);
    assert.doesNotMatch(viewer.content.html, /blai-diff-snippet/u);
    assert.equal(current.mode, 'full');
    viewer.assertMode('full');
});

test('Difference modal discards a Worker result when its stage input changed', async t => {
    const viewer = installDiffViewer(t, { deferFirst: true });
    const msg = installMessage();
    bindDiffEvents();
    diffRuntimeState.currentMessage = msg;
    diffRuntimeState.diffModalRefresh(0);
    assert.equal(viewer.jobs.length, 1);
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'old', 'later');
    viewer.firstDeferred.resolve();
    await viewer.waitForComparison(1);
    assert.doesNotMatch(viewer.content.html, /data-blai-diff-section/);

    diffRuntimeState.diffModalRefresh(0);
    const current = await viewer.waitForComparison(2);
    assert.match(viewer.content.html, /data-blai-diff-section/u);
    assert.equal(current.pairs[0].newText, 'later');
});
