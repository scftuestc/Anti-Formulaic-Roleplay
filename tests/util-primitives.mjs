import assert from 'node:assert/strict';
import { test } from 'node:test';

test('range upper bound skips equal ends and searches long ordered lists logarithmically', async () => {
    const { upperBoundByEnd } = await import('../src/util/primitives.js');
    let reads = 0;
    const ranges = Array.from({ length: 4096 }, (_, i) => ({ get end() { reads++; return Math.floor(i / 2); } }));
    assert.equal(upperBoundByEnd([], 0), 0);
    assert.equal(upperBoundByEnd(ranges, -1), 0);
    assert.equal(upperBoundByEnd(ranges, 1000), 2002);
    assert.equal(upperBoundByEnd(ranges, 2047), ranges.length);
    assert.ok(reads < 50);
});

test('shared JSON primitives clone values and generate unique ids', async () => {
    const { cloneJson, createId, isRecord } = await import('../src/util/primitives.js');
    const source = { nested: { value: 1 }, list: [1, 2] };
    const cloned = cloneJson(source);
    assert.deepEqual(cloned, source);
    assert.notEqual(cloned, source);
    assert.notEqual(cloned.nested, source.nested);
    assert.equal(isRecord(source), true);
    assert.equal(isRecord([]), false);
    assert.equal(isRecord(null), false);
    assert.match(createId('scope-tag'), /^scope-tag-/u);
    assert.notEqual(createId('scope-tag'), createId('scope-tag'));
});

test('shared regex escaping preserves literal metacharacters', async () => {
    const { escapeRegExp } = await import('../src/util/regex.js');
    const escaped = escapeRegExp('a.b[c]');
    assert.equal(new RegExp(`^${escaped}$`, 'u').test('a.b[c]'), true);
    assert.equal(new RegExp(`^${escaped}$`, 'u').test('axb[c]'), false);
    const matching = await import('../src/aiRewrite/matching.js');
    assert.equal(matching.escapeRegExp('a.b'), 'a\\.b');
    const compare = await import('../src/diff/compare.js');
    assert.equal(compare.escapeHtml('<&>'), '&lt;&amp;&gt;');
});

test('shared HTML escaping is used by UI helpers', async () => {
    const { safeHtml } = await import('../src/ui/html.js');
    assert.equal(safeHtml('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;');
});
