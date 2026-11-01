import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findRelatedRulesForDiffChange } from '../src/diff/relatedRules.js';
import { zhRuntimeState } from '../src/zh/state.js';

function rule(mode, targets, replacements = []) {
    return {
        name: 'Fixture',
        enabled: true,
        subRules: [{ enabled: true, mode, targets, replacements }],
    };
}

function find(change, mode, targets, options = {}) {
    return findRelatedRulesForDiffChange(change, [rule(mode, targets)], {
        useZhVariantCompat: false,
        ...options,
    });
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

test('Chinese variant compatibility can be enabled per lookup', () => {
    zhRuntimeState.zhVariantDictionary = {
        ready: true,
        index: {
            buckets: {
                base: {
                    charVariants: new Map([['后', ['後']]]),
                    phraseVariants: new Map(),
                },
                tw: {},
                hk: {},
            },
            groups: { s2t: [], t2s: [], tw: [], hk: [] },
        },
    };
    try {
        const enabled = find({ deletedText: '後' }, 'simple', ['后'], { useZhVariantCompat: true });
        assert.equal(enabled.length, 1);
        assert.match(enabled[0].reasons.join(' '), /精确命中删除文本/u);

        const disabled = find({ deletedText: '後' }, 'simple', ['后'], { useZhVariantCompat: false });
        assert.equal(disabled.length, 0);
    } finally {
        zhRuntimeState.zhVariantDictionary = null;
    }
});
