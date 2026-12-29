import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAiProgramFallbackMatches, buildRewriteItems, materializeProjectedRewriteItems } from '../src/aiRewrite/matching.js';
import { applyTextReplacements } from '../src/text/replacements.js';
import { makeSettings } from './helpers/host.mjs';

function makeMatch(text, needle, occurrence) {
    let start = -1;
    for (let index = 0; index <= occurrence; index += 1) {
        start = text.indexOf(needle, start + 1);
        if (start < 0) throw new Error('fixture match not found');
    }
    return {
        start,
        end: start + needle.length,
        ruleIndex: 0,
        subRuleIndex: 0,
        mode: 'text',
        matchedText: needle,
        replacements: ['严肃'],
        captures: [],
    };
}

test('fallback picks only valid, disjoint matches from right to left without changing source offsets', t => {
    const text = 'aabbccTAIL';
    const matches = [
        { start: 0, end: 2, matchedText: 'aa', replacements: ['long', 'second'] },
        { start: 1, end: 4, matchedText: 'abb', replacements: ['overlap', 'bad'] },
        { start: 2, end: 4, matchedText: 'bb', replacements: [] },
        { start: 4, end: 6, matchedText: 'cc', replacements: ['first', 'short'] },
        { start: 6, end: 8, matchedText: 'stale', replacements: ['wrong', 'bad'] },
    ];
    const before = structuredClone(matches);
    let draws = 0;
    t.mock.method(Math, 'random', () => draws++ ? 0 : 0.9);
    assert.equal(applyAiProgramFallbackMatches(text, matches), 'longshortTAIL');
    assert.equal(draws, 2);
    assert.deepEqual(matches, before);
});

test('shared replacement skips invalid or overlapping spans while preserving adjacent deletions', () => {
    const ranges = Object.freeze([
        null,
        { start: 2, end: 5, rewritten: 'overlap' },
        { start: 1, end: 3, rewritten: '' },
        { start: 3, end: 4, rewritten: 'shorter' },
        { start: 3, end: 5, rewritten: 'expanded' },
        { start: 5, end: 5, rewritten: 'revived' },
        { start: -1, end: 1, rewritten: 'negative' },
        { start: 5, end: 10, rewritten: 'outside' },
        { start: 0, end: 0.5, rewritten: 'fraction' },
    ]);
    assert.equal(applyTextReplacements('A😀BCtail', ranges), 'Aexpandedtail');
});

test('projected sentences and occurrences are indexed once even when supplied out of order', () => {
    const items = Array.from({ length: 128 }, (_, i) => ({ id: String(i), matches: [{}, {}] }));
    let reads = 0;
    const ranges = items.flatMap(({ id }, i) => {
        const start = 2 * i;
        return [
            { rangeType: 'sentence', start, end: start + 2 },
            { rangeType: 'occurrence', occurrenceIndex: 0, start, end: start + 1 },
            { rangeType: 'occurrence', occurrenceIndex: 1, start: start + 1, end: start + 2 },
        ].map(range => ({ ...range, get itemId() { reads++; return id; } }));
    }).reverse();
    const source = 'xy'.repeat(items.length);
    const result = materializeProjectedRewriteItems(source, items, ranges);
    assert.equal(result.valid, true);
    assert.equal(result.items.length, items.length);
    assert.deepEqual(result.items.at(-1).matches.map(m => [m.relativeStart, m.matchedText]), [[0, 'x'], [1, 'y']]);
    assert.ok(reads <= ranges.length * 4, 'lookup must not rescan the ranges for each match');
    ranges.shift();
    assert.deepEqual(materializeProjectedRewriteItems(source, items, ranges),
        { valid: false, items: [], failedItemId: items.at(-1).id });
});

test('the first projected range wins and invalid or missing occurrences still fail closed', () => {
    const items = [{ id: 'one', matches: [{}] }];
    const sentence = { itemId: 'one', rangeType: 'sentence', start: 0, end: 2 };
    const hit = { ...sentence, rangeType: 'occurrence', occurrenceIndex: 0, end: 1 };
    const invalid = { ...hit, end: 3 };
    const projected = ranges => materializeProjectedRewriteItems('xyz', items, ranges);
    assert.equal(projected([sentence, hit, invalid]).valid, true);
    for (const ranges of [[sentence, invalid, hit], [sentence, { ...hit, occurrenceIndex: '0' }], [hit]]) {
        assert.deepEqual(projected(ranges), { valid: false, items: [], failedItemId: 'one' });
    }
});

test('sentence lookup respects exclusive ends, spanning matches and gaps between lines', () => {
    const text = '甲一。乙二！\r\n丙三。丁四。';
    const settings = makeSettings();
    const targets = (...needles) => buildRewriteItems(
        text, needles.map(needle => makeMatch(text, needle, 0)), settings, { xmlScopeTag: '' },
    ).map(item => item.text);
    assert.deepEqual(targets('乙', '一。', '丁', '丙'), ['甲一。', '乙二！', '丙三。', '丁四。']);
    assert.deepEqual(targets('一。乙'), ['甲一。乙二！']);
    assert.deepEqual(targets('二！\r\n丙'), ['乙二！\r\n丙三。']);
    assert.deepEqual(targets('\n丙'), ['\n丙']);
    assert.deepEqual(targets('二！\r'), ['二！\r']);
});

test('rewrite targets stay inside their own XML content segment', () => {
    const first = '他极其认真地检查桌面。';
    const second = '她极其认真地检查桌面。';
    const text = `<content>${first}</content><content>${second}</content>`;
    const settings = makeSettings();
    const aiSettings = { xmlScopeTag: 'content', protectXmlComments: false };
    const items = buildRewriteItems(
        text,
        [makeMatch(text, '极其', 0), makeMatch(text, '极其', 1)],
        settings,
        aiSettings,
        { createId: (index) => `hit-${index + 1}` },
    );

    assert.equal(items.length, 2);
    assert.deepEqual(items.map((item) => item.text), [first, second]);
    for (const item of items) {
        assert.equal(text.slice(item.start, item.end), item.text);
    }
    assert.ok(items[0].end <= text.indexOf('</content>'));
    assert.ok(items[1].start >= text.indexOf(`</content><content>${second}`) + '</content><content>'.length);
});
