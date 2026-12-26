import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installFakeHost, makeRewriteSettings } from './helpers/host.mjs';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { getDiffComparisonForMessage, diffRuntimeState, resetDiffRuntimeState } from '../src/diff/state.js';
import { filterDiffPairs, getVisibleDiffSections } from '../src/diff/sourceFilter.js';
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

test('source filter normalizes selected sections and leaves pairs immutable', () => {
    const pairs = [
        { section: 'program', oldText: 'a', newText: 'b' },
        { section: 'ai', oldText: 'a', newText: 'c' },
        { section: 'manual', oldText: 'b', newText: 'current' },
    ];
    const before = structuredClone(pairs);
    diffRuntimeState.diffSelectedSources = ['manual', 'program', 'unknown'];
    diffRuntimeState.diffFilterEnabled = true;
    assert.deepEqual(getVisibleDiffSections(), ['program', 'manual']);
    assert.deepEqual(filterDiffPairs(pairs, getVisibleDiffSections()).map(pair => pair.section), ['program', 'manual']);
    assert.deepEqual(pairs, before);
    resetDiffRuntimeState();
    assert.equal(getVisibleDiffSections(), null);
});

test('manual differences carry source attribution', t => {
    installMessage(t);
    const html = renderDiffDocument([{ section: 'manual', oldText: 'old', newText: 'new' }], 'full').join('');
    assert.match(html, /data-blai-diff-section="manual"/u);
});
