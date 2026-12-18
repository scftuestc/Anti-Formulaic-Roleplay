import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRewriteItems, collectAiMatches } from '../src/aiRewrite/matching.js';
import { renderPromptPure } from '../src/aiRewrite/planning.js';
import { planDeepCleanAiRequests, renderDeepCleanAiRequest } from '../src/deepClean/aiPlanning.js';
import { processDeepCleanProgramCandidates } from '../src/deepClean/programProcessing.js';
import { scanDeepCleanContentItems } from '../src/deepClean/scan.js';
import { applyScopedCompiledReplacementsWithTrackedRanges, compileProcessors } from '../src/rules/engine.js';

const scopeTags = [{ startTag: '<keep>' }, { startTag: '<note>' }];
const rules = (rewriteMode, targets = ['X']) => [{ subRules: [{ mode: 'text', rewriteMode, targets, replacements: ['Z'] }] }];
const aiSettings = { xmlScopeTag: '', protectXmlComments: true };

// Each X marks a potential hit. Expected Z positions independently specify the allowed offsets.
for (const [name, originalText, protect, inside] of [
    ['same tag nested',
        'X<keep><keep>X</keep>X</keep>X',
        'Z<keep><keep>X</keep>X</keep>Z',
        'X<keep><keep>Z</keep>Z</keep>X'],
    ['different tags nested',
        '<note>X<keep>X</keep>X</note>',
        '<note>X<keep>X</keep>X</note>',
        '<note>Z<keep>Z</keep>Z</note>'],
    ['unclosed then paired', 'X<note>X<keep>X</keep>X', 'Z<note>Z<keep>X</keep>Z', 'X<note>X<keep>Z</keep>X'],
    ['adjacent and empty', '<keep></keep>X<note>X</note>', '<keep></keep>Z<note>X</note>', '<keep></keep>X<note>Z</note>'],
]) {
    for (const [scopeTagMode, expected] of [['protect', protect], ['cleanse-inside', inside]]) {
        test(`${scopeTagMode}: Deep Clean scan, Program edits and AI targets agree for ${name}`, async () => {
            const settings = { scopeTags, scopeTagMode };
            const input = { processingMode: 'program', preset: { rules: rules('program') }, processingSemantics: settings };
            const items = [{ kind: 'assistant-swipe', programEligible: true, originalText }];
            const offsets = [...expected.matchAll(/Z/g)].map(match => match.index);
            const scan = await scanDeepCleanContentItems(input, items);
            assert.equal(scan.programHitCount, offsets.length);
            assert.deepEqual(scan.affectedItemIndexes, offsets.length ? [0] : []);
            const results = processDeepCleanProgramCandidates(input, items, scan);
            assert.deepEqual(results, offsets.length ? [{ itemIndex: 0, programCandidate: expected }] : []);

            const matches = collectAiMatches(originalText, { ...settings, rules: rules('ai') }, aiSettings);
            assert.deepEqual(matches.map(hit => hit.start), offsets);
            const targets = buildRewriteItems(originalText, matches, settings, aiSettings);
            assert.deepEqual(targets.map(({ start, end }) => originalText.slice(start, end)), offsets.map(() => 'X'));
        });
    }
}

test('nested protected text is redacted through the outer close in the AI prompt', () => {
    const source = 'X<keep><keep>inner</keep>privateTail</keep>visible';
    const settings = { scopeTags, scopeTagMode: 'protect', rules: rules('ai') };
    const matches = collectAiMatches(source, settings, aiSettings);
    const items = buildRewriteItems(source, matches, settings, aiSettings);
    const prompt = renderPromptPure(source, items, settings, aiSettings);
    assert.doesNotMatch(prompt, /inner|privateTail/u);
    assert.match(prompt, /<keep>\[已保护内容\]<\/keep>visible/u);
});

test('Deep Clean body projection keeps outer protection across XML segments and preserves target offsets', async () => {
    const originalText = '<keep><content>privateFirst</content></keep>'
        + '<keep><content>privatePrefix</keep>X<keep>privateSuffix</content></keep>'
        + '<content>visible</content>';
    const input = {
        processingMode: 'program-ai', messageAiScope: 'body',
        preset: { rules: rules('ai'), aiRewrite: { promptTemplate: '{{annotatedSource}}' } },
        processingSemantics: { scopeTags, scopeTagMode: 'protect' },
    };
    const contentItems = [{ kind: 'assistant-swipe', aiEligible: true, programEligible: true, originalText }];
    const scan = await scanDeepCleanContentItems(input, contentItems);
    const programProposedResults = processDeepCleanProgramCandidates(input, contentItems, scan);
    const run = { input, contentItems, programProposedResults };
    const [request] = planDeepCleanAiRequests(run).requests;
    const { prompt, requestItems } = renderDeepCleanAiRequest(run, request);
    assert.doesNotMatch(prompt, /private/u);
    assert.match(prompt, /visible/u);
    assert.match(prompt, /<rewrite_target id="item-0-hit-1">X<\/rewrite_target>/u);
    const [target] = requestItems[0].rewriteItems;
    assert.equal(requestItems[0].sourceSegments[target.segmentIndex].start + target.relativeStart, originalText.indexOf('X'));
});

test('cleanse-inside preserves nested delimiters and projects changed lengths onto the original ranges', () => {
    const source = 'a<keep>aa<note>aa</note>aa</keep>a';
    const { dataProcessors } = compileProcessors([{ subRules: [{ targets: ['aa', 'note'], replacements: ['b'] }] }]);
    const start = source.lastIndexOf('aa');
    const result = applyScopedCompiledReplacementsWithTrackedRanges(source, dataProcessors,
        { scopeTags, scopeTagMode: 'cleanse-inside' }, [{ start, end: start + 2 }]);
    assert.equal(result.text, 'a<keep>b<note>b</note>b</keep>a');
    assert.equal(result.valid, true);
    assert.deepEqual(result.ranges, [{ start: start - 2, end: start - 1 }]);
});

test('AI scope ignores delimiters in protected comments and variable updates and excludes code and MVU placeholders', () => {
    const source = '<keep><!-- </keep> --><UpdateVariable></keep></UpdateVariable>X</keep>`X`<StatusPlaceHolderImpl/>X';
    const settings = { scopeTags, scopeTagMode: 'protect', rules: rules('ai', ['X', 'StatusPlaceHolderImpl']) };
    const matches = collectAiMatches(source, settings, aiSettings);
    assert.deepEqual(matches.map(match => match.start), [source.lastIndexOf('X')]);
    const items = buildRewriteItems(source, matches, settings, aiSettings);
    assert.deepEqual(items.map(item => item.text), ['X']);
});
