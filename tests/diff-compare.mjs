import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getTextDiffOperations, renderDiffDocument } from '../src/diff/compare.js';

function rebuildOld(operations) {
    return operations.filter((operation) => operation.type !== 'insert').map((operation) => operation.text).join('');
}

function rebuildNew(operations) {
    return operations.filter((operation) => operation.type !== 'delete').map((operation) => operation.text).join('');
}

function assertWellFormed(oldText, newText) {
    const operations = getTextDiffOperations(oldText, newText);
    assert.equal(rebuildOld(operations), oldText);
    assert.equal(rebuildNew(operations), newText);
    for (let index = 0; index + 1 < operations.length; index += 1) {
        assert.notEqual(`${operations[index].type}:${operations[index + 1].type}`, 'insert:delete');
    }
}

test('diff operations handle empty, repeated, Chinese, emoji and CRLF text', () => {
    assertWellFormed('', '');
    assertWellFormed('', 'abc');
    assertWellFormed('abc', '');
    assertWellFormed('aaaa', 'aa');
    assertWellFormed('你好世界', '您好，世界');
    assertWellFormed('🙂🙂', '🙂');
    assertWellFormed('第一行\r\n第二行\r\n', '第一行\r\n第二行');
});

test('diff operations reconstruct random old and new strings', () => {
    const alphabet = ['a', 'b', '中', '文', '🙂', ' ', '\r\n'];
    let seed = 0x13579bdf;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
    };
    const randomText = () => {
        const length = Math.floor(random() * 18);
        let text = '';
        for (let index = 0; index < length; index += 1) {
            text += alphabet[Math.floor(random() * alphabet.length)];
        }
        return text;
    };
    for (let round = 0; round < 200; round += 1) {
        assertWellFormed(randomText(), randomText());
    }
});

test('disjoint long text uses one delete and one insert', () => {
    const oldText = '甲'.repeat(4000);
    const newText = '乙'.repeat(4000);
    const operations = getTextDiffOperations(oldText, newText);
    assert.deepEqual(operations.map((operation) => operation.type), ['delete', 'insert']);
    assert.equal(operations[0].text, oldText);
    assert.equal(operations[1].text, newText);
});

test('snippet rendering omits unchanged sentences around a change', () => {
    const html = renderDiffDocument([{
        oldText: '第一句。第二句。第三句。',
        newText: '第一句。第二句改。第三句。',
    }], 'snippet').join('');
    assert.match(html, /第二句/u);
    assert.doesNotMatch(html, /第一句|第三句/u);
    assert.doesNotMatch(html, /��/u);
});
