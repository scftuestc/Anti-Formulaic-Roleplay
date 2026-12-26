import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDiffDocument } from '../src/diff/compare.js';

test('full preview omits an unchanged second stage without mutating recorded text', () => {
    const pairs = [{section:'ai',oldText:'旧标题。正文。',newText:'新标题。正文。'},
        {section:'program',oldText:'新标题。正文。',newText:'新标题。正文。'}];
    const before = structuredClone(pairs);
    assert.equal(renderDiffDocument(pairs,'full').length,1);
    assert.deepEqual(pairs,before);
});
test('full preview retains both changed stages and a standalone unchanged record', () => {
    assert.equal(renderDiffDocument([{section:'ai',oldText:'甲。',newText:'乙。'},
        {section:'program',oldText:'乙。',newText:'丙。'}],'full').length,2);
    assert.equal(renderDiffDocument([{section:'program',oldText:'甲。',newText:'甲。'}],'full').length,1);
});

test('read-only Difference entries expose their source and stable navigation targets', () => {
    const blocks = renderDiffDocument([{ section: 'ai', oldText: '原文。', newText: '新文。' }], 'sentence');
    assert.match(blocks[0], /^<div class="blai-diff-entry" data-blai-diff-entry="ai" data-blai-diff-entry-index="0">/u);
    assert.match(blocks[0], /class="blai-diff-entry-meta"/u);
    assert.match(blocks[0], /aria-label="定位AI 改写第 1 处改动"/u);
    assert.match(blocks[0], /AI 改写/);
    assert.match(blocks[0], /class="blai-diff-entry-body blai-diff-snippet"/u);
    assert.match(blocks[0], /data-blai-diff-entry-index="0"/u);
});
