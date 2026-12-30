import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { groupRewriteItemsByPrompt } from '../src/aiRewrite/planning.js';
import { formatAiSamplingPreview } from '../src/aiRewrite/samplingPreview.js';
import { snapshotAiRequestSettings } from '../src/diagnostics/fields.js';
import { installRewriteHost } from './helpers/host.mjs';
import { connection } from './helpers/request-options.mjs';

const openai = { apiKey: connection.apiKey, providerId: 'openai', model: 'gpt-5.2', maxTokens: 100 };
const google = { apiKey: connection.apiKey, providerId: 'gemini', model: 'gemini-2.5-flash', maxTokens: 2048 };
const ids = ['hit-3', 'hit-9'];
const schema = {
    type: 'object', required: ids, additionalProperties: false,
    properties: { 'hit-3': { type: 'string' }, 'hit-9': { type: 'string' } },
};
const prepare = (settings, targets = ids) =>
    buildAiRewriteGenerateRawConfig('ignore <rewrite_target id="unrelated">', settings, '', targets).custom_api;
const preview = settings => formatAiSamplingPreview(settings, { includeAdjustments: true });

test('daily groups reserve estimated shared reasoning space only for effective thinking and keep oversized targets', () => {
    const items = ['a', 'b', 'c'].map((text, i) => ({ id: 'hit-' + i, text: text.repeat(11) }));
    const groups = patch => groupRewriteItemsByPrompt(items, { ...openai, maxItemsPerRequest: 3, thinkingMode: 'high', ...patch });
    const high = groups({});
    assert.deepEqual(high.map(g => g.key), ['batch-1', 'batch-2', 'batch-3']);
    assert.deepEqual(high.flatMap(g => g.items), items);
    assert.deepEqual(groups({ thinkingMode: 'medium' }).map(g => g.items.length), [2, 1]);
    for (const patch of [{ thinkingMode: 'none' }, { thinkingMode: 'default' }, { maxTokens: 0 },
        { excludedParameters: 'reasoning_effort' }, { additionalParameters: '{"max_completion_tokens":500}' },
        { additionalParameters: '[' }]) assert.equal(groups(patch).length, 1);
    assert.equal(prepare({ ...openai, thinkingMode: 'high' }).custom_include_body.max_completion_tokens, 100);
    assert.match(preview({ ...openai, thinkingMode: 'high' }), /共用.*正文.*估.*25/);
    assert.match(preview({ ...openai, thinkingMode: 'default' }), /自动.*截断/);
    assert.doesNotMatch(preview({ ...openai, thinkingMode: 'none' }), /共用|自动.*截断/);
});

test('Gemini budgets reflect effective settings across native and compatible routes, with no automatic limit increase', t => {
    const ai = { ...google, thinkingMode: 'low' };
    for (const native of [false, true]) {
        if (native) installRewriteHost(t, { luker: true });
        assert.match(preview(ai), /共用.*正文.*1024/);
        assert.match(preview({ ...ai, thinkingMode: 'high' }), /思考预算.*达到或超过.*单.*目标/);
        assert.equal(prepare({ ...ai, thinkingMode: 'high' }).max_tokens, 2048);
        assert.doesNotMatch(preview({ ...ai, thinkingMode: 'none' }), /共用|达到或超过/);
    }
});

test('separate budgets keep their own validation and advanced shared budgets use the final output limit', t => {
    const ai = { providerId: 'siliconflow', model: 'Qwen/Qwen3-32B', maxTokens: 300, thinkingMode: 'enabled' };
    assert.match(preview({ ...ai, additionalParameters: '{"thinking_budget":512}' }), /思考预算 512.*\n.*独立.*300/);
    assert.match(preview({ ...ai, additionalParameters: '{"thinking_budget":80}' }), /128 到 32768/);
    installRewriteHost(t, { luker: true });
    const patch = { ...google, additionalParameters: JSON.stringify({
        generationConfig: { maxOutputTokens: 1500, thinkingConfig: { thinkingBudget: 1200 } },
    }) };
    assert.match(preview(patch), /共用.*正文.*300/);
    assert.doesNotMatch(preview({ ...patch, excludedParameters: 'generationConfig.maxOutputTokens' }), /共用|达到或超过/);
});

test('OpenAI and compatible Google requests restrict every target ID, preserving streaming and explicit choices', t => {
    for (const native of [false, true]) {
        if (native) installRewriteHost(t, { luker: true });
        for (const settings of [openai, { ...openai, model: 'gpt-4o-2024-08-06' }, { ...openai, model: 'o3-mini' },
            { ...google, providerId: 'vertexai', vertexProject: 'fixture-project' }, ...(native ? [] : [google])]) {
            const api = prepare({ ...settings, streamingEnabled: true });
            const format = api.custom_include_body.response_format;
            assert.equal(format.type, 'json_schema');
            assert.equal(format.json_schema.strict, true);
            assert.ok(format.json_schema.name);
            assert.deepEqual(format.json_schema.schema, schema);
            assert.equal(snapshotAiRequestSettings(api, settings).jsonMode, 'json_schema');
            assert.match(preview(settings), /严格.*目标 ID/);
            assert.equal(prepare({ ...settings, jsonMode: 'prompt' }).custom_include_body.response_format, undefined);
            assert.equal(prepare({ ...settings, excludedParameters: 'response_format' }).custom_include_body.response_format, undefined);
        }
    }
});

test('native Google keeps thinkingConfig and MIME together with responseJsonSchema, respecting overrides and exclusions', t => {
    installRewriteHost(t, { luker: true });
    for (const providerId of ['gemini', 'vertexai']) {
        const ai = { ...google, providerId, vertexAuth: 'express', thinkingMode: 'low' };
        const api = prepare(ai);
        assert.equal(api.responseMimeType, 'application/json');
        assert.deepEqual(api.custom_include_body, { generationConfig: { thinkingConfig: { thinkingBudget: 1024 }, responseJsonSchema: schema } });
        assert.equal(snapshotAiRequestSettings(api, ai).jsonMode, 'json_schema');
        for (const excludedParameters of ['generationConfig', 'response_format', 'generationConfig.responseMimeType',
            'responseJsonSchema', 'generationConfig.responseJsonSchema', 'responseSchema']) {
            const filtered = { ...ai, excludedParameters };
            assert.equal(prepare(filtered).custom_include_body.generationConfig?.responseJsonSchema, undefined);
            assert.doesNotMatch(preview(filtered), /严格/);
        }
        const manual = { responseSchema: { type: 'OBJECT' } };
        const additionalParameters = JSON.stringify({ generationConfig: manual });
        assert.deepEqual(prepare({ ...ai, additionalParameters }).custom_include_body.generationConfig,
            { ...manual, thinkingConfig: { thinkingBudget: 1024 } });
        assert.equal(prepare({ ...ai, jsonMode: 'prompt' }).custom_include_body.generationConfig.responseJsonSchema, undefined);
    }
});

const claude = { providerId: 'anthropic', apiKey: connection.apiKey, model: 'claude-sonnet-4-6', thinkingMode: 'high' };

test('Claude Messages merges strict target output with native effort or budget, preserving exclusions and custom schemas', t => {
    installRewriteHost(t, { luker: true });
    const api = prepare({ ...claude, streamingEnabled: true });
    assert.equal(api.source, 'claude');
    assert.deepEqual(api.custom_include_body, {
        thinking: { type: 'adaptive' }, output_config: { effort: 'high', format: { type: 'json_schema', schema } },
    });
    assert.equal(snapshotAiRequestSettings(api, claude).jsonMode, 'json_schema');
    assert.match(preview(claude), /JSON Schema.*思考 高.*\n.*严格/);
    for (const model of ['claude-haiku-4-5-20251001', 'claude-sonnet-4-5', 'claude-opus-4-7', 'claude-opus-5-6']) {
        const extra = prepare({ ...claude, model }).custom_include_body;
        assert.deepEqual(extra.output_config.format.schema, schema, model);
        if (model.includes('4-5')) assert.equal(extra.thinking.budget_tokens, 3072);
    }
    for (const patch of [{ jsonMode: 'prompt' }, { model: 'claude-3-7-sonnet-latest' }, { model: 'claude-opus-4' },
        { model: 'claude-unknown-5' }, ...['output_config', 'output_config.format', 'response_format', 'json_schema']
            .map(excludedParameters => ({ excludedParameters }))]) {
        const filtered = prepare({ ...claude, ...patch });
        assert.equal(filtered.custom_include_body.output_config?.format, undefined);
        assert.equal(filtered.custom_include_body.response_format, undefined);
        assert.equal(snapshotAiRequestSettings(filtered).jsonMode, 'prompt');
    }
    const format = { type: 'json_schema', schema: { type: 'object', properties: {} } };
    const additionalParameters = JSON.stringify({ output_config: { effort: 'low', format } });
    assert.deepEqual(prepare({ ...claude, additionalParameters }).custom_include_body.output_config, { effort: 'high', format });
    assert.deepEqual(prepare({ ...claude, additionalParameters, excludedParameters: 'output_config.format' })
        .custom_include_body.output_config, { effort: 'high' });
    assert.deepEqual(prepare({ ...claude, excludedParameters: 'output_config.effort' }).custom_include_body.output_config.format.schema, schema);
});

test('Claude compatible requests use strict schema only with concrete IDs and never send JSON Object', () => {
    const api = prepare(claude);
    assert.equal(api.source, 'custom');
    const extra = api.custom_include_body;
    assert.equal(extra.response_format.type, 'json_schema');
    assert.equal(extra.response_format.json_schema.strict, true);
    assert.deepEqual(extra.response_format.json_schema.schema, schema);
    assert.equal(extra.thinking.budget_tokens, 3072);
    assert.equal(extra.output_config, undefined);
    assert.ok(!api.custom_exclude_body.includes('response_format'));
    for (const patch of [{ jsonMode: 'prompt' }, { excludedParameters: 'response_format' }, { model: 'claude-sonnet-4-0' },
        { providerId: 'custom', customProfile: 'anthropic' }, { additionalParameters: '{"response_format":{"type":"json_object"}}' }]) {
        const filtered = prepare({ ...claude, ...patch });
        assert.equal(filtered.custom_include_body.response_format, undefined);
        assert.ok(filtered.custom_exclude_body.includes('response_format'));
    }
    assert.equal(prepare(claude, []).custom_include_body.response_format, undefined);
    const manual = { type: 'json_schema', json_schema: { name: 'manual', strict: true, schema } };
    assert.deepEqual(prepare({ ...claude, additionalParameters: JSON.stringify({ response_format: manual }) })
        .custom_include_body.response_format, manual);
});

test('unknown, incompatible, custom, advanced formats and invalid target lists keep existing JSON handling', () => {
    for (const settings of [
        ...['gpt-4o-2024-05-13', 'gpt-4o-search-preview', 'gpt-4-turbo', 'o1-preview', 'o1-mini', 'unknown'].map(model => ({ ...openai, model })),
        { ...google, model: 'gemini-2.5-flash-unknown' }, { ...google, model: 'gemini-unknown' },
        { ...openai, providerId: 'custom', customProfile: 'openai' }, { ...openai, providerId: 'openrouter', model: 'openai/gpt-5.2' },
        { ...openai, excludedParameters: 'response_format.json_schema' },
        { ...openai, additionalParameters: '{"response_format":{"type":"json_object"}}' },
    ]) {
        assert.deepEqual(prepare(settings).custom_include_body.response_format, { type: 'json_object' }, settings.model);
        assert.doesNotMatch(preview(settings), /严格/);
    }
    for (const invalid of [[], [''], ['hit-2', 'hit-2'], [null], Array.from({ length: 5001 }, (_, i) => 'hit-' + i)]) {
        assert.equal(prepare(openai, invalid).custom_include_body.response_format.type, 'json_object');
    }
    const manual = { type: 'json_schema', json_schema: { name: 'mine', schema: {} } };
    const ai = { ...openai, additionalParameters: JSON.stringify({ response_format: manual }) };
    assert.deepEqual(prepare(ai).custom_include_body.response_format, manual);
    assert.doesNotMatch(preview(ai), /严格/);
});
