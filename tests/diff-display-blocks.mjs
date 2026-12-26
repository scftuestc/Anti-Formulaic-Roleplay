import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitDisplayIntoSentenceUnits, splitDisplayIntoParagraphUnits } from '../src/diff/sentenceBlocks.js';
import { renderDiffDocument } from '../src/diff/compare.js';

test('display sentence blocks keep quoted speech and punctuation together', () => {
    const text = '\n“第一句。第二句。”第三句！\n「第四句？五句。」\n';
    const units = splitDisplayIntoSentenceUnits(text).map(unit => text.slice(unit.start, unit.end));
    assert.deepEqual(units, ['“第一句。第二句。”', '第三句！', '「第四句？五句。」']);
});

test('display paragraph blocks preserve newline boundaries', () => {
    const text = '第一段。\r\n\r\n第二段。\n';
    assert.deepEqual(splitDisplayIntoParagraphUnits(text).map(unit => text.slice(unit.start, unit.end)), [
        '第一段。', '\r\n', '\r\n', '第二段。', '\n',
    ]);
});

test('sentence mode shows changed sentences without dropping the rest of quoted dialogue', () => {
    const pairs = [{
        section: 'program',
        oldText: '首句。“旧句。仍在说。”\n末段。',
        newText: '首句。“新句。仍在说。”\n末段。',
    }];
    const before = structuredClone(pairs);
    const html = renderDiffDocument(pairs, 'sentence').join('');
    assert.match(html, /旧/u);
    assert.match(html, /新/u);
    assert.match(html, /仍在说。”/u);
    assert.doesNotMatch(html, /末段。/u);
    assert.deepEqual(pairs, before);
});

test('sentence mode preserves isolated line-break edits with exact offsets', () => {
    for (const [oldText, newText, tag, side, text, start] of [
        ['甲。\n乙。', '甲。乙。', 'del', 'old', '\n', 2],
        ['甲。', '\r\n甲。', 'ins', 'new', '\r\n', 0],
        ['甲。', '甲。\n', 'ins', 'new', '\n', 2],
        ['\n', '', 'del', 'old', '\n', 0],
    ]) {
        const blocks = renderDiffDocument([{ section: 'program', oldText, newText }], 'sentence');
        assert.equal(blocks.length, 1);
        const [html] = blocks;
        assert.ok(html.includes('<' + tag + ' '));
        assert.ok(html.includes('data-blai-' + side + '-start="' + start + '"'));
        assert.ok(html.includes('data-blai-' + side + '-end="' + (start + text.length) + '"'));
        assert.ok(html.includes('>' + text + '</' + tag + '>'));
        assert.match(html, /aria-label="(删除|插入)换行"/u);
    }
});

test('full and existing snippet rendering remain available beside sentence mode', () => {
    const pairs = [{ section: 'program', oldText: '无关一。旧句。\n无关二。', newText: '无关一。新句。\n无关二。' }];
    const sentence = renderDiffDocument(pairs, 'sentence').join('');
    assert.doesNotMatch(sentence, /无关一|无关二/u);
    const full = renderDiffDocument(pairs, 'full').join('');
    assert.match(full, /无关一/u);
    assert.match(full, /无关二/u);
    const snippet = renderDiffDocument(pairs, 'snippet').join('');
    assert.match(snippet, /旧/u);
    assert.match(snippet, /新/u);
});
