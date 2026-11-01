import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseAiRequestOptions } from '../src/aiRewrite/requestOptions.js';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { initAppContext } from '../src/host/appContext.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';

const connection = { enabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model' };

test('empty settings preserve existing request body and non-streaming behavior', () => {
    assert.deepEqual(parseAiRequestOptions(), { additional: {}, excluded: [] });
    const config = buildAiRewriteGenerateRawConfig('Prompt', connection);
    assert.deepEqual(config.custom_api.custom_include_body, { response_format: { type: 'json_object' } });
    assert.equal(Object.hasOwn(config.custom_api, 'custom_exclude_body'), false);
    assert.equal(config.should_stream, false);
});

test('provider values including false and zero are retained; excluded fields win', () => {
    const settings = { ...connection, temperature: 0.4, repetitionPenalty: 1.2,
        additionalParameters: '{"reasoning_effort":"none","thinking":{"enabled":false,"budget_tokens":0},"temperature":0,"repetition_penalty":1.1,"frequency_penalty":0.8}',
        excludedParameters: 'frequency_penalty, presence_penalty\nfrequency_penalty，top_k repetition_penalty' };
    const config = buildAiRewriteGenerateRawConfig('Prompt', settings);
    assert.deepEqual(config.custom_api.custom_exclude_body, ['frequency_penalty', 'presence_penalty', 'top_k', 'repetition_penalty']);
    assert.deepEqual(config.custom_api.custom_include_body, { response_format: { type: 'json_object' },
        reasoning_effort: 'none', thinking: { enabled: false, budget_tokens: 0 }, temperature: 0 });
});

for (const raw of ['{', '{"x":1,}', '[]', 'null', '"text"', '1', '{"nested":{"__proto__":{"polluted":true}}}']) {
    test(`reject malformed or unsafe provider options: ${raw}`, () => {
        const settings = { ...connection, additionalParameters: raw };
        assert.throws(() => buildAiRewriteGenerateRawConfig('Prompt', settings));
        assert.equal({}.polluted, undefined);
    });
}

test('stream field is controlled by the toggle and incompatible values fail early', () => {
    const enabled = buildAiRewriteGenerateRawConfig('P', { ...connection, streamingEnabled: true });
    assert.equal(enabled.should_stream, true);
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...connection, additionalParameters: '{"stream":true}' }), /stream/);
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...connection, streamingEnabled: true, excludedParameters: 'stream' }), /stream/);
    const matching = buildAiRewriteGenerateRawConfig('P', { ...connection, additionalParameters: '{"stream":false}' });
    assert.equal(matching.should_stream, false);
});

test('YAML parsing is used only through the injected host parser', () => {
    initAppContext({ parseYaml: raw => raw === 'reasoning_effort: none' ? { reasoning_effort: 'none' } : ['top_k'] });
    assert.deepEqual(parseAiRequestOptions({ additionalParameters: 'reasoning_effort: none' }), {
        additional: { reasoning_effort: 'none' }, excluded: [],
    });
    assert.deepEqual(parseAiRequestOptions({ excludedParameters: '- top_k' }), { additional: {}, excluded: ['top_k'] });
    initAppContext({ parseYaml: null });
    assert.throws(() => parseAiRequestOptions({ additionalParameters: 'reasoning_effort: none' }), /未提供 YAML/u);
});

test('task snapshots freeze request options at request creation', () => {
    const ai = { ...connection, excludedParameters: 'top_k', additionalParameters: '{"reasoning_effort":"none"}', streamingEnabled: true };
    const frozen = snapshotAiRewriteTaskSettings({ rules: [] }, ai);
    ai.additionalParameters = '{}'; ai.excludedParameters = ''; ai.streamingEnabled = false;
    assert.equal(frozen.aiSettings.excludedParameters, 'top_k');
    assert.equal(frozen.aiSettings.additionalParameters, '{"reasoning_effort":"none"}');
    assert.equal(frozen.aiSettings.streamingEnabled, true);
});

test('old and current API preset snapshots normalize new fields with compatible defaults', () => {
    const source = readFileSync(new URL('../src/settings/migration.js', import.meta.url), 'utf8');
    const block = source.slice(source.indexOf('function normalizeAiApiPresetEntry'), source.indexOf('function normalizeAiApiPresets'));
    const context = vm.createContext({ normalizeAiSamplingSettings: () => ({}), normalizeOptionalXmlTagNameInput: x => x,
        defaultAiRewriteSettings, fixture: { additionalParameters: '{"reasoning_effort":"none"}', excludedParameters: 'top_k', streamingEnabled: true } });
    vm.runInContext(block + '\nresult = normalizeAiApiPresetEntry(fixture); old = normalizeAiApiPresetEntry({});', context);
    assert.equal(context.result.additionalParameters, context.fixture.additionalParameters);
    assert.equal(context.result.excludedParameters, 'top_k');
    assert.equal(context.result.streamingEnabled, true);
    assert.equal(context.old.additionalParameters, '');
    assert.equal(context.old.excludedParameters, '');
    assert.equal(context.old.streamingEnabled, false);
});
