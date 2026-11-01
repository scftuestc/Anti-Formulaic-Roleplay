import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitTextRangeIntoSentences } from '../src/text/sentences.js';

function split(text) {
    return splitTextRangeIntoSentences(text, { start: 0, end: text.length })
        .map((range) => text.slice(range.start, range.end));
}

test('sentence boundaries absorb closing quotes and brackets', () => {
    assert.deepEqual(split('他说：「你好。」然后走了。'), ['他说：「你好。」', '然后走了。']);
    assert.deepEqual(split('“你好。”他说。'), ['“你好。”', '他说。']);
    assert.deepEqual(split('（第一句。）第二句。'), ['（第一句。）', '第二句。']);
    assert.deepEqual(split('她喊道：「站住！」'), ['她喊道：「站住！」']);
    assert.deepEqual(split('He said "Hi." Then'), ['He said "Hi."', ' Then']);
});

test('sentence boundaries keep newline gaps and ellipses intact', () => {
    assert.deepEqual(split('第一句。\n第二句。'), ['第一句。', '第二句。']);
    assert.deepEqual(split('等等。……然后呢？'), ['等等。……', '然后呢？']);
});
