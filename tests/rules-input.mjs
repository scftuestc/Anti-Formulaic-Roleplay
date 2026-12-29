import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInputToWords } from '../src/rules/model.js';
import {
    applyCompiledReplacements,
    applyCompiledReplacementsWithTrackedRanges,
    applyScopedCompiledReplacementsWithTrackedRanges,
    buildSimpleTargetPattern,
    compileProcessors,
    countProcessorMatches,
} from '../src/rules/engine.js';
import { compileRegexTarget } from '../src/rules/regex.js';
import { collectAiMatches, compileAiMatchers } from '../src/aiRewrite/matching.js';
import { findRelatedRulesForDiffChange } from '../src/diff/relatedRules.js';

test('replacement lists drop separators and trailing blank lines', () => {
    assert.deepEqual(parseInputToWords('甲, 乙,', 'text', { isTarget: false }), ['甲', '乙']);
    assert.deepEqual(parseInputToWords('a,,b', 'text', { isTarget: false }), ['a', 'b']);
    assert.deepEqual(parseInputToWords('词1\n词2\n', 'simple', { isTarget: false }), ['词1', '词2']);
    assert.deepEqual(parseInputToWords('词1\n\n词2', 'simple', { isTarget: false }), ['词1', '词2']);
    assert.deepEqual(parseInputToWords('', 'text', { isTarget: false }), []);
    assert.deepEqual(parseInputToWords('\n\n', 'simple', { isTarget: false }), []);
});

test('target parsing keeps its existing empty-entry filtering', () => {
    assert.deepEqual(parseInputToWords('甲, 乙,', 'text', { isTarget: true }), ['甲', '乙']);
    assert.deepEqual(parseInputToWords('词1\n词2\n', 'simple', { isTarget: true }), ['词1', '词2']);
});

test('simple-mode pipes are literal', () => {
    const pattern = buildSimpleTargetPattern('a|b');
    const regex = new RegExp(pattern, 'gmu');
    assert.equal(regex.test('a|b'), true);
    regex.lastIndex = 0;
    assert.equal(regex.test('axb'), false);
});

test('simple-mode optional quantifier and unmatched braces keep their syntax', () => {
    const optional = new RegExp(buildSimpleTargetPattern('什么?'), 'gmu');
    assert.equal(optional.test('什么'), true);
    optional.lastIndex = 0;
    assert.equal(optional.test('什'), true);

    const unmatched = new RegExp(buildSimpleTargetPattern('x{y'), 'gmu');
    assert.equal(unmatched.test('x{y'), true);

    const alternatives = new RegExp(buildSimpleTargetPattern('{甲，乙}'), 'gmu');
    assert.equal(alternatives.test('甲'), true);
    alternatives.lastIndex = 0;
    assert.equal(alternatives.test('乙'), true);
});

test('simple targets can be validated before saving', async () => {
    const engine = await import('../src/rules/engine.js');
    assert.equal(typeof engine.validateSimpleTargetInputs, 'function');
    assert.equal(engine.validateSimpleTargetInputs(['?']).ok, false);
    assert.equal(engine.validateSimpleTargetInputs(['{甲,乙}?']).ok, false);
    assert.equal(engine.validateSimpleTargetInputs(['?']).error.line, 1);
    assert.equal(engine.validateSimpleTargetInputs(['x{y']).ok, true);
    assert.equal(engine.validateSimpleTargetInputs(['甲', '{乙,丙}']).ok, true);
});

test('sticky regex flags are normalized away before matching', () => {
    const compiled = compileRegexTarget('/a/gy');
    assert.equal(compiled.ok, true);
    assert.equal(compiled.value.flags.includes('y'), false);
    assert.equal(compiled.value.flags.includes('g'), true);

    const processors = compileProcessors([{
        enabled: true,
        subRules: [{
            enabled: true,
            mode: 'regex',
            rewriteMode: 'program',
            targets: ['/a/gy'],
            replacements: ['X'],
        }],
    }], { warn() {} }).dataProcessors;
    assert.equal(countProcessorMatches('a a', processors), 2);
    assert.equal(applyCompiledReplacements('a a', processors), 'X X');
});

test('Program and AI use the validated matcher for each target without repeating empty-string probes', (t) => {
    const probes = [];
    const testPattern = RegExp.prototype.test;
    t.mock.method(RegExp.prototype, 'test', function (text) {
        if (text === '' && this.source === 'probe') probes.push(this);
        return testPattern.call(this, text);
    });
    for (const mode of ['simple', 'regex']) {
        const rule = { mode, targets: ['probe'], replacements: ['ok'] };
        const { dataProcessors } = compileProcessors([{ subRules: [rule] }]);
        const matchers = compileAiMatchers({ rules: [{ subRules: [{ ...rule, rewriteMode: 'ai' }] }] });
        assert.equal(probes.length, 2);
        assert.equal(dataProcessors[0].regex, probes[0]);
        assert.equal(matchers[0].regex, probes[1]);
        assert.notEqual(matchers[0].regex, dataProcessors[0].regex);
        assert.equal(applyCompiledReplacements('probe probe', dataProcessors), 'ok ok');
        probes.length = 0;
    }
});

test('reused AI matchers keep captures inside each body and leave no scan position behind', () => {
    const subRules = [
        { mode: 'regex', targets: ['/(?<hit>A)/iy', '/(?=a)/'], rewriteMode: 'ai' },
        { mode: 'simple', targets: ['B?', 'a|b'], rewriteMode: 'ai' },
    ];
    const compiledMatchers = compileAiMatchers({ rules: [{ subRules }] });
    assert.equal(compiledMatchers.length, 2);
    const source = 'A<content>A</content>A<content>a</content>';
    for (let i = 0; i < 2; i++) {
        const hits = collectAiMatches(source, {}, { xmlScopeTag: 'content' }, { compiledMatchers });
        assert.deepEqual(hits.map(hit => hit.groups.hit), ['A', 'a']);
        assert.ok(compiledMatchers.every(({ regex }) => regex.lastIndex === 0));
    }
});

test('zero-width lookaround targets are rejected', () => {
    const compiled = compileRegexTarget('/(?=a)/g');
    assert.equal(compiled.ok, false);
    assert.match(compiled.error.message, /零宽/u);
});

test('Unicode zero-width hits cannot stall counting, AI matching or Diff before a later hit', (t) => {
    const target = '/(?=🧪)|X/gu';
    const { regex } = compileRegexTarget(target).value;
    const text = '🧪X';
    // Bound the old synchronous loop so a regression cannot hang the test process.
    const exec = RegExp.prototype.exec;
    let calls = 0;
    t.mock.method(RegExp.prototype, 'exec', function (input) {
        if (input === text && this.source === regex.source && ++calls > 20) throw new Error('stalled regex');
        return exec.call(this, input);
    });
    assert.equal(countProcessorMatches(text, [{ regex }]), 1);
    const matches = collectAiMatches(text, {}, {}, { messageScoped: false, compiledMatchers: [{ regex }] });
    assert.deepEqual(matches.map(({ start, end }) => [start, end]), [[2, 3]]);
    const rules = [{ enabled: true, subRules: [{ enabled: true, mode: 'regex', targets: [target] }] }];
    const change = { oldSourceText: text, oldStart: 2, oldEnd: 3 };
    assert.equal(findRelatedRulesForDiffChange(change, rules).length, 1);
    assert.equal(findRelatedRulesForDiffChange({ ...change, oldStart: 0, oldEnd: 0 }, rules).length, 0);
});

test('runtime replacement refuses zero-width matches even without validation', () => {
    const result = applyCompiledReplacementsWithTrackedRanges('a', [{
        kind: 'regex',
        regex: /(?=a)/g,
        replacements: ['X'],
    }]);
    assert.equal(result.text, 'a');
    assert.equal(result.valid, false);
});

test('projection keeps unsorted, nested and collapsed ranges through adjacent and serial edits', () => {
    const processors = [
        { kind: 'text', regex: /ab|X|cd|Y|ef/g, replacerMap: { ab: ['LONG'], X: [], cd: ['12'], Y: [], ef: ['z'] } },
        { kind: 'regex', regex: /(?<part>G1)2z/g, replacements: ['@'] },
    ];
    const spans = [[8, 9], [2, 3], [0, 9], [1, 2], [1, 1], [3, 5], [5, 6], [6, 8], [8, 8]];
    const ranges = spans.map(([start, end], id) => Object.freeze({ id, start, end }));
    const first = applyCompiledReplacementsWithTrackedRanges('abXcdYefQ', processors.slice(0, 1), ranges);
    assert.equal(first.text, 'LONG12zQ');
    assert.deepEqual(first.ranges.map(({ start, end }) => [start, end]),
        [[7, 8], [4, 4], [0, 8], [0, 4], [0, 0], [4, 6], [6, 6], [6, 7], [7, 7]]);
    const result = applyCompiledReplacementsWithTrackedRanges('abXcdYefQ', processors, ranges);
    assert.equal(result.valid, true);
    assert.equal(result.text, 'LON@Q');
    assert.deepEqual(result.ranges, [[4, 5], [3, 3], [0, 5], [0, 4], [0, 0], [3, 4], [3, 3], [3, 4], [4, 4]]
        .map(([start, end], id) => ({ id, start, end })));
});

test('protection follows length changes between processors and blocks overlapping matches', () => {
    const protectedRanges = [{ start: 5, end: 6 }, { start: 2, end: 4 }, { start: 3, end: 4 }];
    const processors = [
        { kind: 'regex', regex: /a/g, replacements: ['AA'] },
        { kind: 'regex', regex: /aX|X|AA/g, replacements: ['b'] },
    ];
    const result = applyCompiledReplacementsWithTrackedRanges('aaaXaXa', processors,
        [{ start: 5, end: 6 }], { protectedRanges });
    assert.deepEqual(result, { valid: true, text: 'bbaXbXb', ranges: [{ start: 5, end: 6 }] });
    assert.equal(applyCompiledReplacements('aaaXaXa', processors, { protectedRanges }), result.text);
    assert.deepEqual(protectedRanges.map(range => range.start), [5, 2, 3]);
});

test('scoped projection can append more ranges than a single call accepts as arguments', () => {
    const source = 'a<keep>b</keep>c';
    const anchor = Object.freeze({ start: source.length - 1, end: source.length });
    const ranges = Array(140_000).fill(anchor);
    const result = applyScopedCompiledReplacementsWithTrackedRanges(source,
        [{ kind: 'regex', regex: /a/g, replacements: ['aa'] }], { scopeTags: [{ startTag: '<keep>' }] }, ranges);
    assert.equal(result.valid, true);
    assert.equal(result.ranges.length, ranges.length);
    assert.deepEqual(result.ranges.at(-1), { start: source.length, end: source.length + 1 });
});

test('tracked ranges project through replacements with unchanged and changed lengths', () => {
    const sameLength = compileProcessors([{
        enabled: true,
        subRules: [{
            enabled: true,
            mode: 'text',
            rewriteMode: 'program',
            targets: ['极其'],
            replacements: ['严肃'],
        }],
    }], { warn() {} }).dataProcessors;
    const sameResult = applyCompiledReplacementsWithTrackedRanges('ab极其cd', sameLength, [{ start: 4, end: 6 }]);
    assert.equal(sameResult.text, 'ab严肃cd');
    assert.deepEqual(sameResult.ranges, [{ start: 4, end: 6 }]);

    const shorter = compileProcessors([{
        enabled: true,
        subRules: [{
            enabled: true,
            mode: 'text',
            rewriteMode: 'program',
            targets: ['极其'],
            replacements: ['X'],
        }],
    }], { warn() {} }).dataProcessors;
    const shorterResult = applyCompiledReplacementsWithTrackedRanges('ab极其cd', shorter, [{ start: 4, end: 6 }]);
    assert.equal(shorterResult.text, 'abXcd');
    assert.deepEqual(shorterResult.ranges, [{ start: 3, end: 5 }]);
});
