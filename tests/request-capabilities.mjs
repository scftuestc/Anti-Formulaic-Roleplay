import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { formatAiSamplingPreview } from '../src/aiRewrite/samplingPreview.js';
import { getAiBatchOutputLimit } from '../src/aiRewrite/outputBudget.js';
import { snapshotAiRequestSettings } from '../src/diagnostics/fields.js';
import { snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { normalizeAiApiPresetEntry, isActiveAiApiPresetDirty } from '../src/aiRewrite/apiPresets.js';
import { connection } from './helpers/request-options.mjs';
import { installRewriteHost } from './helpers/host.mjs';

const api = settings => buildAiRewriteGenerateRawConfig('P', { apiKey: 'fixture', ...settings }, '', ['id1', 'id2']).custom_api;
const preview = settings => formatAiSamplingPreview(settings, { includeAdjustments: true });
const custom = { ...connection, providerId: 'custom', customProfile: 'auto', model: 'gateway/MiniMax-M4:variant' };

test('Qwen sampling follows effective thinking, including advanced fields and explicit exclusions', () => {
    for (const providerId of ['bailian', 'qwencloud']) {
        const settings = { providerId, model: 'qwen3.8-flash', temperature: 0.1, topK: 101 };
        const floor = providerId === 'bailian' ? 0.6 : 0.1;
        assert.equal(api(settings).temperature, floor);
        assert.equal(api(settings).top_k, 101);
        assert.match(preview(settings), /Top K.*停用/);
        assert.equal(api({ ...settings, frequencyPenalty: 0.5 }).frequency_penalty, 0.5);
        const invalid = api({ ...settings, additionalParameters: '{"top_k":1.5,"top_p":0,"repetition_penalty":0}' });
        for (const key of ['top_k', 'top_p', 'repetition_penalty']) assert.ok(invalid.custom_exclude_body.includes(key));
        assert.equal(api({ ...settings, thinkingMode: 'none' }).temperature, 0.1);
        assert.equal(api({ ...settings, model: 'qwen4-max' }).temperature, 0.1);
        const extra = api({ ...settings, model: 'qwen3.8-max-0902',
            additionalParameters: '{"temperature":0,"top_p":2,"top_k":100,"reasoning_effort":"high","presence_penalty":4}' }).custom_include_body;
        assert.deepEqual([extra.temperature, extra.top_p, extra.top_k, extra.reasoning_effort, extra.presence_penalty],
            [providerId === 'bailian' ? 0.6 : 0, 1, 100, undefined, 2]);
        const capped = api({ ...settings, temperature: 2, excludedParameters: 'top_p', model: 'qwen4-35b-a3b', maxTokens: 100 });
        assert.ok(capped.temperature < 2 && capped.temperature > 1.9);
        assert.ok(capped.custom_exclude_body.includes('top_p'));
        assert.equal(capped.custom_include_body.max_completion_tokens, 100);
    }
});

test('Ark endpoint capability only affects policy and never replaces the endpoint ID', () => {
    const ep = { providerId: 'volcengine', model: 'ep-abc', temperature: 0.4, thinkingMode: 'max' };
    const entry = normalizeAiApiPresetEntry({ ...ep, apiKey: 'fixture', doubaoEndpointModel: 'doubao-seed-2-2-turbo' });
    const request = api(entry);
    assert.equal(request.model, ep.model);
    assert.match(preview(entry), /Seed 2\.2 Turbo/);
    assert.equal(request.custom_include_body.reasoning_effort, 'max');
    assert.equal(request.temperature, undefined);
    assert.equal(api({ ...entry, model: 'doubao-seed-1-8' }).temperature, 0.4);
    assert.equal(api({ ...ep, doubaoEndpointModel: 'untrusted' }).temperature, 0.4);
    assert.equal(api({ ...ep, doubaoEndpointModel: 'doubao-seed-character-251128', thinkingMode: 'enabled' })
        .custom_include_body.thinking, undefined);
    assert.equal(api({ ...ep, doubaoEndpointModel: 'doubao-seed-2-0-mini', thinkingMode: 'medium' })
        .custom_include_body.reasoning_effort, 'medium');
    assert.equal(api({ ...entry, thinkingMode: 'default', additionalParameters: '{"reasoning_effort":"medium"}' })
        .custom_include_body.reasoning_effort, undefined);
});

test('GLM JSON Object support is specific to site and exact model, without losing thinking', () => {
    const direct = { providerId: 'zai', thinkingMode: 'high', model: 'glm-5.3-flashx' };
    const overseas = { ...direct, baseUrl: 'https://api.z.ai/api/paas/v4' };
    assert.equal(api(direct).custom_include_body.response_format.type, 'json_object');
    assert.deepEqual(api(overseas).custom_include_body, { reasoning_effort: 'high' });
    assert.equal(api({ ...overseas, model: 'GLM-5.3-Flash' }).custom_include_body.response_format.type, 'json_object');
    assert.equal(api({ ...direct, model: 'glm-5.4-unlisted' }).custom_include_body.response_format, undefined);
    assert.equal(api({ ...direct, additionalParameters: '{"response_format":{"type":"json_schema"}}' })
        .custom_include_body.response_format, undefined);
});

test('Kimi K3 uses only a total output cap, respects omissions, and leaves K2 and gateways compatible', t => {
    const settings = { providerId: 'moonshot', model: 'kimi-k3.1-pro-highspeed', maxTokens: 2000 };
    const request = api(settings);
    assert.equal(request.custom_include_body.max_completion_tokens, 2000);
    assert.ok(request.custom_exclude_body.includes('max_tokens'));
    assert.equal(api({ ...settings, maxTokens: 0 }).custom_include_body.max_completion_tokens, undefined);
    assert.equal(api({ ...settings, excludedParameters: 'max_completion_tokens' }).custom_include_body.max_completion_tokens, undefined);
    assert.equal(api({ ...settings, model: 'kimi-k2.6' }).max_tokens, 2000);
    assert.equal(api({ ...custom, model: settings.model, maxTokens: 2000 }).max_tokens, 2000);
    assert.throws(() => api({ ...settings, additionalParameters: '{"max_completion_tokens":1048577}' }), /1048576/);
    installRewriteHost(t, { luker: true });
    const native = api({ ...settings, additionalParameters: '{"max_completion_tokens":3000,"max_tokens":500}' });
    assert.equal(native.source, 'moonshot');
    assert.equal(native.max_completion_tokens, 3000);
    assert.equal(native.max_tokens, undefined);
    assert.equal(native.custom_include_body.max_completion_tokens, undefined);
    assert.equal(snapshotAiRequestSettings(native, settings).requestMaxCompletionTokens, 3000);
});

test('MiniMax and Kimi reserve space for known default thinking without forcing a mode or budget', () => {
    for (const [providerId, model, body] of [['minimax', 'MiniMax-M4', 500], ['minimax', 'MiniMax-M3.1-Flash', 500],
        ['minimax', 'MiniMax-M3', 1000], ['moonshot', 'kimi-k3.2-flash', 500], ['moonshot', 'kimi-k2.7-code', 1000],
        ['moonshot', 'kimi-k2.6', 1000]]) {
        const settings = { providerId, model, maxTokens: 2000 };
        assert.equal(getAiBatchOutputLimit(settings), body);
        assert.equal(getAiBatchOutputLimit(settings, { daily: true }), body);
        assert.match(preview(settings), /正文.*截断/);
        assert.equal(api(settings).custom_include_body.reasoning_effort, undefined);
        assert.equal(getAiBatchOutputLimit({ ...settings, maxTokens: 0 }), Infinity);
    }
    assert.equal(getAiBatchOutputLimit({ providerId: 'minimax', model: 'MiniMax-M3', maxTokens: 2000, thinkingMode: 'none' }), 2000);
    assert.equal(getAiBatchOutputLimit({ providerId: 'moonshot', model: 'kimi-k2.6', maxTokens: 2000, thinkingMode: 'none' }), 2000);
});

test('custom overrides are isolated and sparse, and compare by value in API presets', () => {
    const caps = { thinking: 'reasoning', json: 'json_schema', budget: 'shared', top_k: 'send' };
    const saved = normalizeAiApiPresetEntry({ ...custom, thinkingMode: 'max',
        customCapabilities: { ...caps, top_p: 'bad', extra: 'private' } });
    assert.deepEqual(saved.customCapabilities, caps);
    const copy = normalizeAiApiPresetEntry(saved);
    const frozen = snapshotAiRewriteTaskSettings({}, saved).aiSettings;
    assert.notEqual(frozen.customCapabilities, saved.customCapabilities);
    assert.deepEqual(frozen.customCapabilities, caps);
    assert.notEqual(copy.customCapabilities, saved.customCapabilities);
    assert.equal(isActiveAiApiPresetDirty(copy, saved), false);
    copy.customCapabilities.top_k = 'omit';
    assert.equal(isActiveAiApiPresetDirty(copy, saved), true);
    assert.equal(normalizeAiApiPresetEntry({ ...saved, providerId: 'minimax' }).customCapabilities, null);
    assert.equal(normalizeAiApiPresetEntry({ ...custom, customCapabilities: [] }).customCapabilities, null);
});

test('custom gateway can opt back into sampling, effort, shared budgets and strict target JSON independently', () => {
    const settings = { ...custom, thinkingMode: 'high', maxTokens: 4000, temperature: 0.3,
        additionalParameters: '{"top_k":12,"thinking":{"type":"disabled"},"reasoning_effort":"low"}',
        customCapabilities: { temperature: 'send', top_k: 'send', repetition_penalty: 'send',
            thinking: 'reasoning', json: 'json_schema', budget: 'shared' } };
    const request = api(settings);
    assert.equal(request.apiurl, connection.baseUrl);
    assert.equal(request.key, connection.apiKey);
    assert.equal(request.model, custom.model);
    const extra = request.custom_include_body;
    assert.deepEqual(extra.reasoning, { effort: 'high' });
    const additionalParameters = '{"reasoning":{"exclude":true,"enabled":false,"max_tokens":80}}';
    assert.deepEqual(api({ ...settings, additionalParameters }).custom_include_body.reasoning, { effort: 'high', exclude: true });
    assert.deepEqual([extra.temperature, extra.top_k, extra.repetition_penalty], [0.3, 12, 1]);
    assert.deepEqual(extra.response_format.json_schema.schema.required, ['id1', 'id2']);
    assert.equal(extra.response_format.json_schema.strict, true);
    assert.match(preview(settings), /接口约束 JSON Schema/);
    assert.equal(snapshotAiRequestSettings(request, settings).thinkingMode, 'high');
    for (const key of ['thinking', 'reasoning_effort']) assert.ok(request.custom_exclude_body.includes(key));
    for (const key of Object.keys(extra)) assert.ok(!request.custom_exclude_body.includes(key));
    assert.equal(getAiBatchOutputLimit(settings), 1000);
    assert.equal(getAiBatchOutputLimit({ ...settings, customCapabilities: { ...settings.customCapabilities, budget: 'separate' } }), 4000);
    const blocked = api({ ...settings, excludedParameters: 'top_k, reasoning.effort, response_format' });
    assert.deepEqual([blocked.custom_include_body.top_k, blocked.custom_include_body.reasoning, blocked.custom_include_body.response_format],
        [undefined, undefined, undefined]);
    assert.equal(api({ ...settings, jsonMode: 'prompt' }).custom_include_body.response_format, undefined);
    assert.deepEqual(api({ ...settings, additionalParameters: '{"response_format":{"type":"text"}}' }).custom_include_body.response_format, { type: 'text' });
});

test('custom switches and omissions work on raw and matched profiles without exposing advanced content', () => {
    for (const [thinking, thinkingMode, value] of [['enable_thinking', 'none', false], ['thinking', 'enabled', { type: 'enabled' }],
        ['reasoning_effort', 'xhigh', 'xhigh'], ['omit', 'high', undefined]]) {
        const settings = { ...custom, customProfile: 'raw', thinkingMode,
            customCapabilities: { thinking, top_p: 'omit' }, additionalParameters: '{"top_p":0.7,"reasoning":{"effort":"low"},"opaque":"private"}' };
        const request = api(settings);
        assert.equal(request.custom_include_body.reasoning, undefined);
        assert.deepEqual(request.custom_include_body[thinking], value);
        assert.ok(request.custom_exclude_body.includes('top_p'));
        assert.doesNotMatch(preview(settings), /private|opaque/);
    }
    assert.equal(api({ ...custom, customCapabilities: { json: 'json_object' } }).custom_include_body.response_format.type, 'json_object');
});

test('manual gateway controls bypass matched effort aliases and remove nested conflicts safely', () => {
    const settings = { ...custom, model: 'gateway/glm-5.2', thinkingMode: 'medium',
        customCapabilities: { thinking: 'reasoning_effort', budget: 'shared', temperature: 'omit' }, maxTokens: 2000,
        additionalParameters: '{"output_config":{"effort":"max","other":1},"extra_body":{"google":{"thinking_config":{"thinking_budget":500},"other":2}}}' };
    const request = api(settings);
    assert.deepEqual(request.custom_include_body.extra_body, { google: { other: 2 } });
    assert.deepEqual(request.custom_include_body.output_config, { other: 1 });
    assert.equal(snapshotAiRequestSettings(request, settings).thinkingMode, 'medium');
    assert.match(preview(settings), /能力覆盖.*温度/);
    assert.equal(getAiBatchOutputLimit(settings), 1000);
    assert.equal(getAiBatchOutputLimit({ ...settings, excludedParameters: 'reasoning_effort' }), 2000);
    const toggle = { ...custom, model: 'qwen3.5-plus', thinkingMode: 'none', customCapabilities: { thinking: 'enable_thinking' } };
    assert.deepEqual(api(toggle).custom_include_body, { enable_thinking: false, response_format: { type: 'json_object' } });
    assert.equal(api({ ...toggle, thinkingMode: 'enabled' }).custom_include_body.response_format, undefined);
});
