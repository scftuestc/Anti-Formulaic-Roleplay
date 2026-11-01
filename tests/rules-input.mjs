import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInputToWords } from '../src/rules/model.js';
import {
    applyCompiledReplacements,
    buildSimpleTargetPattern,
    compileProcessors,
    countProcessorMatches,
} from '../src/rules/engine.js';
import { compileRegexTarget } from '../src/rules/regex.js';

const todo = 'enabled by the PR-1 fix';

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

test('simple-mode pipes are literal in both compiler paths', () => {
    for (const useZhVariantCompat of [false, true]) {
        const pattern = buildSimpleTargetPattern('a|b', useZhVariantCompat);
        const regex = new RegExp(pattern, 'gmu');
        assert.equal(regex.test('a|b'), true);
        regex.lastIndex = 0;
        assert.equal(regex.test('axb'), false);
    }
});

test('simple-mode optional quantifier and unmatched braces compile consistently', () => {
    for (const target of ['什么?', 'x{y', '{甲，乙}']) {
        assert.equal(
            buildSimpleTargetPattern(target, false),
            buildSimpleTargetPattern(target, true),
            target,
        );
    }
    const pattern = buildSimpleTargetPattern('x{y', false);
    assert.equal(new RegExp(pattern, 'gmu').test('x{y'), true);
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

test('sticky regex flags are normalized away before matching', { todo }, () => {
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
