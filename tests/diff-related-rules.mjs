import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findRelatedRulesForDiffChange } from '../src/diff/relatedRules.js';

function rule(mode, targets, replacements = []) {
    return {
        name: 'Fixture',
        enabled: true,
        subRules: [{ enabled: true, mode, targets, replacements }],
    };
}

function find(change, mode, targets, options = {}) {
    return findRelatedRulesForDiffChange(change, [rule(mode, targets)], options);
}

test('simple targets treat pipe as a literal and keep alternatives', () => {
    assert.equal(find({ deletedText: 'a' }, 'simple', ['a|b']).length, 0);

    const candidates = find({ deletedText: '恶魔' }, 'simple', ['{神明,恶魔}']);
    assert.equal(candidates.length, 1);
    assert.match(candidates[0].reasons.join(' '), /精确命中删除文本/u);
});

test('text and regex modes keep their scoring reasons', () => {
    const text = find({ deletedText: '嘴角勾起' }, 'text', ['嘴角勾起']);
    assert.equal(text.length, 1);
    assert.match(text[0].reasons.join(' '), /查找词与删除文本相同/u);

    const regex = find({ deletedText: '勾起' }, 'regex', ['/勾[起]/']);
    assert.equal(regex.length, 1);
    assert.match(regex[0].reasons.join(' '), /正则命中删除文本/u);
});

test('variant characters are no longer expanded during related-rule scoring', () => {
    assert.equal(find({ deletedText: '後' }, 'simple', ['后']).length, 0);
});
