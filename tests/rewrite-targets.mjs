import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRewriteItems } from '../src/aiRewrite/matching.js';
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
