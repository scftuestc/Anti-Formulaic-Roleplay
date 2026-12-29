import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installFakeHost, makeRewriteSettings } from './helpers/host.mjs';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { getDiffComparisonForMessage, diffRuntimeState, resetDiffRuntimeState } from '../src/diff/state.js';
import { getVisibleDiffSections } from '../src/diff/sourceFilter.js';
import { renderDiffDocument } from '../src/diff/compare.js';

function installMessage(t) {
    const msg = { is_user: false, mes: 'current edit', swipe_id: 0, swipes: ['current edit'], extra: {} };
    writeMessageDiffProgram(msg, getMessageDiffBranchKey(msg), 'original', 'program');
    installFakeHost({ t, chat: [msg], settings: makeRewriteSettings([]) });
    return msg;
}

test('manual comparison derives from program text to current message without persistence', t => {
    const msg = installMessage(t);
    const before = structuredClone(msg);
    const manual = getDiffComparisonForMessage(0, 'manual');
    assert.deepEqual(manual, { oldText: 'program', newText: 'current edit' });
    assert.deepEqual(msg, before);
    assert.equal(getDiffComparisonForMessage(0, 'unknown'), null);
});

test('source filtering uses the supplied selection and distinguishes no filter from no results', () => {
    const pairs = [
        { section: 'program', oldText: 'a', newText: 'b' },
        { section: 'ai', oldText: 'a', newText: 'c' },
        { section: 'manual', oldText: 'b', newText: 'current' },
    ];
    const before = structuredClone(pairs);
    const sources = ['manual', 'program', 'unknown', 'manual'];
    const visible = getVisibleDiffSections(sources);
    assert.deepEqual(visible, ['program', 'manual']);
    const html = renderDiffDocument(pairs, 'full', visible).join('');
    assert.match(html, /data-blai-diff-section="program"/u);
    assert.match(html, /data-blai-diff-section="manual"/u);
    assert.doesNotMatch(html, /data-blai-diff-section="ai"/u);
    const none = getVisibleDiffSections([]);
    assert.deepEqual(none, []);
    assert.deepEqual(renderDiffDocument(pairs, 'full', none), []);
    assert.deepEqual(sources, ['manual', 'program', 'unknown', 'manual']);
    assert.deepEqual(pairs, before);
});

test('runtime reset releases filters and restores the unfiltered view', () => {
    diffRuntimeState.diffSelectedSources = ['manual'];
    resetDiffRuntimeState();
    assert.equal(getVisibleDiffSections(diffRuntimeState.diffSelectedSources), null);
});

test('manual differences carry source attribution', t => {
    installMessage(t);
    const html = renderDiffDocument([{ section: 'manual', oldText: 'old', newText: 'new' }], 'full').join('');
    assert.match(html, /data-blai-diff-section="manual"/u);
});
