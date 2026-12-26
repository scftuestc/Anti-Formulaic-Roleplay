import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCachedDiffRender, setCachedDiffRender, clearDiffRenderCache } from '../src/diff/renderCache.js';
import {
    writeMessageDiffProgram, clearMessageDiffMeta, deleteMessageDiffSwipe, pruneChatDiffMetadata,
    getMessageDiffMeta, isMessageDiffReverted, migrateChatDiffMetadata,
} from '../src/diff/messageMeta.js';

const pairs = [{ section: 'program', oldText: 'old', newText: 'new' }];

test('migration invalidates every changed message and leaves canonical renders cached on repeat', () => {
    const legacy = { __blai_diff_branch_meta: {
        main: { hasAiTrace: false, originalMes: 'old', programMes: 'new' },
    } };
    const canonical = {};
    writeMessageDiffProgram(canonical, 'main', 'old', 'new');
    const reverted = { __blai_is_reverted: true };
    const corrupt = { __blai_diff_branch_meta: { main: {} } };
    const obsolete = { __blai_original_mes: 'old' };
    const chat = [legacy, canonical, reverted, corrupt, obsolete];
    const context = { branchKey: 'main', mode: 'snippet', pairs };
    for (const msg of chat) setCachedDiffRender(msg, context, ['before']);

    assert.equal(migrateChatDiffMetadata(chat, {}), true);
    assert.deepEqual(getMessageDiffMeta(legacy, 'main'), getMessageDiffMeta(canonical, 'main'));
    assert.equal(isMessageDiffReverted(reverted), true);
    assert.equal(Object.hasOwn(corrupt, '__blai_diff_branch_meta'), false);
    assert.equal(Object.hasOwn(obsolete, '__blai_original_mes'), false);
    for (const msg of [legacy, reverted, corrupt, obsolete]) {
        assert.equal(getCachedDiffRender(msg, context), null);
        setCachedDiffRender(msg, context, ['after']);
    }
    assert.equal(migrateChatDiffMetadata(chat, {}), false);
    assert.deepEqual(getCachedDiffRender(canonical, context), ['before']);
    for (const msg of [legacy, reverted, corrupt, obsolete]) {
        assert.deepEqual(getCachedDiffRender(msg, context), ['after']);
    }
});

test('Difference render cache is signature-checked and isolated by message, branch and mode', () => {
    const msg = {};
    const other = {};
    const context = { branchKey: 'swipe:0', mode: 'snippet', pairs };
    setCachedDiffRender(msg, context, ['cached']);
    setCachedDiffRender(other, context, ['other']);
    setCachedDiffRender(msg, { ...context, branchKey: 'swipe:1' }, ['branch']);
    setCachedDiffRender(msg, { ...context, mode: 'full' }, ['full']);
    setCachedDiffRender(msg, { ...context, visibleSections: ['program'] }, ['filtered']);

    assert.deepEqual(getCachedDiffRender(msg, context), ['cached']);
    assert.deepEqual(getCachedDiffRender(other, context), ['other']);
    assert.deepEqual(getCachedDiffRender(msg, { ...context, branchKey: 'swipe:1' }), ['branch']);
    assert.deepEqual(getCachedDiffRender(msg, { ...context, mode: 'full' }), ['full']);
    assert.deepEqual(getCachedDiffRender(msg, { ...context, visibleSections: ['program'] }), ['filtered']);
    assert.equal(getCachedDiffRender(msg, { ...context, pairs: [{ ...pairs[0], newText: 'later' }] }), null);

    clearDiffRenderCache(msg);
    assert.equal(getCachedDiffRender(msg, context), null);
    assert.deepEqual(getCachedDiffRender(other, context), ['other']);
});

test('Difference render cache evicts only the oldest variant beyond its bound', () => {
    const msg = {};
    for (let count = 0; count < 25; count++) {
        const context = { branchKey: `swipe:${count}`, mode: 'snippet', pairs };
        setCachedDiffRender(msg, context, [`render-${count}`]);
    }
    assert.equal(getCachedDiffRender(msg, { branchKey: 'swipe:0', mode: 'snippet', pairs }), null);
    assert.deepEqual(getCachedDiffRender(msg, { branchKey: 'swipe:1', mode: 'snippet', pairs }), ['render-1']);
    assert.deepEqual(getCachedDiffRender(msg, { branchKey: 'swipe:24', mode: 'snippet', pairs }), ['render-24']);
});

test('stage writes, pruning, branch clearing and Swipe deletion invalidate derived renders', () => {
    const msg = { swipe_id: 0, swipes: ['a', 'b'] };
    const cache = branchKey => setCachedDiffRender(msg, { branchKey, mode: 'snippet', pairs }, [branchKey]);
    const read = branchKey => getCachedDiffRender(msg, { branchKey, mode: 'snippet', pairs });
    cache('main');
    writeMessageDiffProgram(msg, 'main', 'old', 'new');
    assert.equal(read('main'), null);

    cache('swipe:0');
    cache('swipe:1');
    assert.equal(deleteMessageDiffSwipe(msg, 1), false);
    assert.deepEqual(read('swipe:0'), ['swipe:0']);
    assert.deepEqual(read('swipe:1'), ['swipe:1']);
    writeMessageDiffProgram(msg, 'swipe:0', 'old', 'new');
    writeMessageDiffProgram(msg, 'swipe:1', 'old', 'new');
    deleteMessageDiffSwipe(msg, 0);
    assert.equal(read('swipe:0'), null);
    assert.equal(read('swipe:1'), null);

    cache('main');
    clearMessageDiffMeta(msg, 'main');
    assert.equal(read('main'), null);

    writeMessageDiffProgram(msg, 'main', 'old', 'new');
    cache('main');
    pruneChatDiffMetadata([msg], []);
    assert.equal(read('main'), null);
});
