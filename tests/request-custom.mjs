import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { formatAiSamplingPreview } from '../src/aiRewrite/samplingPreview.js';
import { installRewriteHost } from './helpers/host.mjs';
import { snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { getCurrentPresetAiRewriteSettings } from '../src/presets/model.js';
import { normalizeAiApiPresetEntry, normalizeAiModelOptions } from '../src/aiRewrite/apiPresets.js';
import { snapshotAiRequestSettings } from '../src/diagnostics/fields.js';
import { connection, requestFor } from './helpers/request-options.mjs';

test('compatible templates isolate helper headers and respect the saved prompt-only mode', () => {
    for (const providerId of ['gemini', 'anthropic', 'openai', 'deepseek']) {
        const preset = normalizeAiApiPresetEntry({ providerId, apiKey: 'fixture', model: 'fixture', jsonMode: 'prompt' });
        const { custom_api: api } = buildAiRewriteGenerateRawConfig('JSON', preset);
        assert.equal(preset.jsonMode, 'prompt');
        assert.deepEqual(api.custom_include_headers, { Authorization: 'Bearer fixture' });
        assert.equal(api.custom_include_body.response_format, undefined);
    }
});

test('official model lists skip non-text endpoints and leave custom model IDs alone', () => {
    const models = ['chat-model', 'text-embedding-3-small', 'whisper-1', 'gpt-image-1', 'tts-1', 'gpt-realtime'];
    assert.deepEqual(normalizeAiModelOptions(models, 'openai'), ['chat-model']);
    assert.deepEqual(normalizeAiModelOptions(['models/gemini-text', 'gemini-text', 'gemini-2.5-flash-image'], 'gemini'), ['gemini-text']);
    assert.deepEqual(normalizeAiModelOptions(['models/gemini-text', 'gemini-live-flash', 'models/bad?key=unsafe', 'lyria-3', 'gemini-audio'], 'gemini'), ['gemini-text']);
    assert.deepEqual(normalizeAiModelOptions(['gpt-audio', 'gpt-4o', 'gpt-3.5-turbo-instruct', 'gpt-5-codex'], 'openai'), ['gpt-4o']);
    assert.deepEqual(normalizeAiModelOptions(models), models);
});

test('custom output field selection is exclusive, honors exclusions and survives preset snapshots', () => {
    const ai = { ...connection, providerId: 'custom', customProfile: 'auto', model: 'alias/gpt-5.2', maxTokens: 1200,
        additionalParameters: '{"max_completion_tokens":700,"max_tokens":900}', customTokenField: 'max_tokens' };
    const preset = normalizeAiApiPresetEntry(ai);
    const task = snapshotAiRewriteTaskSettings({}, preset).aiSettings;
    assert.equal(task.customTokenField, 'max_tokens');
    const config = requestFor(task);
    const legacy = config({});
    assert.equal(legacy.max_tokens, 900);
    assert.equal(legacy.custom_include_body.max_completion_tokens, undefined);
    assert.ok(legacy.custom_exclude_body.includes('max_completion_tokens'));
    assert.equal(formatAiSamplingPreview(task), 'Max Tokens 900 · 接口约束 JSON · 思考 未指定');
    const modern = config({ customProfile: 'raw', customTokenField: 'max_completion_tokens' });
    assert.equal(modern.custom_include_body.max_completion_tokens, 700);
    assert.ok(modern.custom_exclude_body.includes('max_tokens'));
    assert.equal(snapshotAiRequestSettings(modern).requestMaxTokens, 'unset');
    for (const patch of [{ customTokenField: 'omit' }, { excludedParameters: 'max_tokens' },
        { customTokenField: 'max_completion_tokens', excludedParameters: 'max_completion_tokens' },
        { customTokenField: 'max_completion_tokens', additionalParameters: '', maxTokens: 0 }]) {
        const api = config(patch);
        assert.equal(snapshotAiRequestSettings(api).requestMaxTokens, 'unset');
        assert.equal(snapshotAiRequestSettings(api).requestMaxCompletionTokens, undefined);
    }
    const claude = config({ model: 'claude-sonnet-4-5', customTokenField: 'max_completion_tokens',
        additionalParameters: '{"max_completion_tokens":5000}', thinkingMode: 'medium' });
    assert.equal(claude.custom_include_body.thinking.budget_tokens, 2500);
    assert.equal(claude.custom_include_body.max_completion_tokens, 5000);
    assert.equal(config({ model: 'claude-sonnet-4-5', customTokenField: 'auto', excludedParameters: 'max_tokens' })
        .custom_exclude_body.includes('max_tokens'), true);
    assert.equal(normalizeAiApiPresetEntry({ ...ai, providerId: 'openai' }).customTokenField, 'auto');
});

test('custom matching is opt-in and preserves routing, exact model names and legacy overrides', t => {
    installRewriteHost(t, { luker: true });
    const ai = { ...connection, providerId: 'custom', model: 'gateway/openai/gpt-5.2:free',
        topK: 6, temperature: 0.6, maxTokens: 2100, additionalParameters: '{"reasoning_effort":"low","seed":0}' };
    const raw = buildAiRewriteGenerateRawConfig('P', ai).custom_api;
    assert.equal(raw.top_k, 6);
    assert.equal(raw.max_tokens, 2100);
    assert.equal(raw.custom_include_body.reasoning_effort, 'low');
    const preset = normalizeAiApiPresetEntry({ ...ai, customProfile: 'auto', thinkingMode: 'xhigh', jsonMode: 'prompt' });
    const task = snapshotAiRewriteTaskSettings({}, preset).aiSettings;
    preset.customProfile = 'raw';
    const api = buildAiRewriteGenerateRawConfig('P', task).custom_api;
    assert.equal(task.customProfile, 'auto');
    assert.equal(api.source, 'custom');
    assert.equal(api.apiurl, ai.baseUrl);
    assert.equal(api.key, ai.apiKey);
    assert.equal(api.model, ai.model);
    assert.equal(api.temperature, undefined);
    assert.ok(api.custom_exclude_body.includes('max_tokens'));
    assert.ok(api.custom_exclude_body.includes('response_format'));
    assert.deepEqual(api.custom_include_body, { max_completion_tokens: 2100, reasoning_effort: 'xhigh', seed: 0 });
    assert.match(formatAiSamplingPreview(task), /Max Completion Tokens 2100.*思考 极高/u);
    for (const customProfile of ['constructor', '__proto__', 'invalid', 'raw']) {
        assert.deepEqual(buildAiRewriteGenerateRawConfig('P', { ...ai, customProfile }).custom_api, raw);
    }
    assert.equal(Object.hasOwn(getCurrentPresetAiRewriteSettings(task), 'customProfile'), false);
});

test('custom profiles map compatible thinking controls, honor exclusions and leave unknown models alone', () => {
    const ai = { ...connection, providerId: 'custom', customProfile: 'auto', maxTokens: 4096, temperature: 0.4,
        topP: 0.5, thinkingMode: 'high', jsonMode: 'prompt', additionalParameters: '{"seed":0,"reasoning_effort":"low"}' };
    const config = (model, patch) => buildAiRewriteGenerateRawConfig('P', { ...ai, model, ...patch }).custom_api;
    const ds = config('deepseek/deepseek-v4-flash');
    assert.equal(ds.top_p, 0.95);
    assert.equal(ds.temperature, undefined);
    assert.deepEqual(ds.custom_include_body, { seed: 0, thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    assert.deepEqual(config('alias', { customProfile: 'deepseek', thinkingMode: 'none' }).custom_include_body,
        { seed: 0, thinking: { type: 'disabled' } });
    assert.deepEqual(config('deepseek-chat', { excludedParameters: 'thinking reasoning_effort' }).custom_include_body, { seed: 0 });
    const gemini = config('google/gemini-3.5-flash');
    assert.equal(gemini.temperature, undefined);
    assert.deepEqual(gemini.custom_include_body, { seed: 0, reasoning_effort: 'high' });
    const claude = config('anthropic/claude-sonnet-4-6', { jsonMode: 'json_object' });
    assert.deepEqual(claude.custom_include_body, { seed: 0, thinking: { type: 'enabled', budget_tokens: 3072 } });
    const router = config('vendor/model', { customProfile: 'openrouter', thinkingMode: 'max',
        additionalParameters: '{"reasoning":{"max_tokens":2,"exclude":true},"thinking":{},"reasoning_effort":"high"}' });
    assert.deepEqual(router.custom_include_body, { reasoning: { effort: 'max', exclude: true } });
    assert.equal(snapshotAiRequestSettings(router).thinkingMode, 'max');
    assert.deepEqual(config('alias', { customProfile: 'openrouter', excludedParameters: 'reasoning' }).custom_include_body, { seed: 0 });
    const qwen = config('qwen/qwen3-32b', { thinkingMode: 'none' });
    assert.deepEqual(qwen.custom_include_body, { enable_thinking: false, seed: 0 });
    assert.equal(snapshotAiRequestSettings(qwen).thinkingMode, 'off');
    assert.deepEqual(config('unrecognized', { thinkingMode: 'default' }).custom_include_body, { seed: 0, reasoning_effort: 'low' });
    assert.deepEqual(config('alias', { customProfile: 'raw', thinkingMode: 'medium' }).custom_include_body,
        { seed: 0, reasoning_effort: 'medium' });
    assert.deepEqual(config('alias', { customProfile: 'raw', excludedParameters: 'reasoning_effort' }).custom_include_body, { seed: 0 });
});

test('custom GLM profiles use supported thinking fields without changing the gateway or model name', () => {
    const ai = { ...connection, providerId: 'custom', customProfile: 'auto', maxTokens: 1234,
        additionalParameters: '{"thinking":{"type":"disabled"},"reasoning_effort":"medium","enable_thinking":false,"top_k":8}' };
    const api = (model, thinkingMode, patch) => buildAiRewriteGenerateRawConfig('P', { ...ai, model, thinkingMode, ...patch }).custom_api;
    const older = api('gateway/GLM-4.7-Flash:free', 'enabled');
    assert.equal(older.model, 'gateway/GLM-4.7-Flash:free');
    assert.equal(older.apiurl, connection.baseUrl);
    assert.equal(older.key, connection.apiKey);
    assert.equal(older.max_tokens, 1234);
    assert.deepEqual(older.custom_include_body, { thinking: { type: 'enabled' } });
    for (const key of ['top_k', 'presence_penalty', 'frequency_penalty', 'response_format', 'reasoning_effort']) {
        assert.ok(older.custom_exclude_body.includes(key));
    }
    assert.deepEqual(api('glm-4-plus', 'enabled').custom_include_body, {});
    assert.deepEqual(api('glm-5.1', 'none').custom_include_body, { thinking: { type: 'disabled' } });
    assert.deepEqual(api('glm-5.2', 'max').custom_include_body, { thinking: { type: 'enabled' }, reasoning_effort: 'max' });
    assert.deepEqual(api('glm-5.2', 'none').custom_include_body, { thinking: { type: 'disabled' } });
    const json = { response_format: { type: 'json_object' } };
    assert.deepEqual(api('glm-5.3-flash', 'none').custom_include_body, json);
    const current = api('glm-5.4', 'low', { customProfile: 'zai' });
    assert.deepEqual(current.custom_include_body, { ...json, reasoning_effort: 'low' });
    assert.equal(snapshotAiRequestSettings(current).thinkingMode, 'low');
    assert.deepEqual(api('glm-5.4', 'high', { excludedParameters: 'reasoning_effort', jsonMode: 'prompt' }).custom_include_body, {});
    assert.deepEqual(api('glm-5.2', 'high', { excludedParameters: 'thinking,reasoning_effort' }).custom_include_body, {});
    assert.match(formatAiSamplingPreview({ ...ai, model: 'glm-5.2', thinkingMode: 'high' }), /提示词约束 JSON.*思考 高/u);
});

test('opt-in Grok, Doubao and third-party profiles keep gateway credentials, model slugs and explicit token overrides', t => {
    installRewriteHost(t, { luker: true });
    const ai = { ...connection, providerId: 'custom', customProfile: 'auto', jsonMode: 'prompt', maxTokens: 1200 };
    for (const [model, customProfile, thinkingMode, expected] of [
        ['gateway/grok-4.7:fast', 'auto', 'xhigh', { reasoning_effort: 'xhigh' }],
        ['gateway/grok-4.3', 'xai', 'none', { reasoning_effort: 'none' }],
        ['gateway/doubao-seed-2-0-lite-260428', 'auto', 'none', { thinking: { type: 'disabled' } }],
        ['ep-20260401-abcde', 'volcengine', 'enabled', { thinking: { type: 'enabled' } }],
        ['Pro/zai-org/GLM-5.2', 'siliconflow', 'max', { enable_thinking: true, reasoning_effort: 'max' }],
        ['Qwen/Qwen3-32B', 'siliconflow', 'none', { enable_thinking: false }],
        ['x-ai/grok-4.6:free', 'openrouter', 'high', { reasoning: { effort: 'high' } }],
    ]) {
        const request = { ...ai, model, customProfile, thinkingMode, customTokenField: 'max_completion_tokens' };
        const saved = normalizeAiApiPresetEntry(request);
        assert.equal(saved.customProfile, customProfile);
        assert.equal(saved.thinkingMode, thinkingMode);
        const api = buildAiRewriteGenerateRawConfig('JSON', saved).custom_api;
        assert.equal(api.source, 'custom');
        assert.equal(api.apiurl, connection.baseUrl);
        assert.equal(api.key, connection.apiKey);
        assert.equal(api.model, model);
        assert.deepEqual(api.custom_include_body, { ...expected, max_completion_tokens: 1200 }, model);
    }
    const raw = { ...ai, customProfile: 'raw', model: 'gateway/grok-4.7', additionalParameters: '{"stop":["x"]}' };
    assert.deepEqual(buildAiRewriteGenerateRawConfig('JSON', raw).custom_api.custom_include_body.stop, ['x']);
});

test('Qwen auto matching preserves wire IDs, honors real effort levels, exclusions and conflicting thinking budgets', () => {
    const ai = { ...connection, providerId: 'custom', customProfile: 'auto', model: 'vendor/Qwen4-Max:fast',
        thinkingMode: 'high', additionalParameters: '{"thinking_budget":4000,"thinking":{},"enable_thinking":false}' };
    const build = requestFor(ai);
    const json = { response_format: { type: 'json_object' } };
    const current = build();
    assert.equal(current.model, ai.model);
    assert.equal(current.apiurl, ai.baseUrl);
    assert.deepEqual(current.custom_include_body, { ...json, enable_thinking: true, reasoning_effort: 'high' });
    assert.equal(snapshotAiRequestSettings(current).thinkingMode, 'high');
    assert.match(formatAiSamplingPreview(ai), /思考 高/u);
    assert.equal(normalizeAiApiPresetEntry({ ...ai, thinkingMode: 'medium' }).thinkingMode, 'default');
    assert.deepEqual(build({ model: 'qwen3.8-flash', thinkingMode: 'medium' }).custom_include_body,
        { ...json, enable_thinking: true, reasoning_effort: 'medium' });
    assert.deepEqual(build({ model: 'qwen3.8-2.4t-a95b', thinkingMode: 'xhigh' }).custom_include_body, { ...json, reasoning_effort: 'xhigh' });
    assert.deepEqual(build({ excludedParameters: 'enable_thinking reasoning_effort' }).custom_include_body, json);
    assert.deepEqual(build({ thinkingMode: 'none' }).custom_include_body, { ...json, enable_thinking: false });
    assert.deepEqual(build({ thinkingMode: 'default', additionalParameters: '{"reasoning_effort":"low","thinking_budget":10}' }).custom_include_body,
        { ...json, reasoning_effort: 'low' });
});

test('Qwen uses prompt JSON when older models think and preserves explicit switches for proxy aliases', () => {
    const ai = { ...connection, providerId: 'custom', customProfile: 'qwen', model: 'qwen3.5-plus', thinkingMode: 'enabled' };
    const build = requestFor(ai);
    assert.deepEqual(build().custom_include_body, { enable_thinking: true });
    assert.ok(build().custom_exclude_body.includes('response_format'));
    assert.match(formatAiSamplingPreview(ai), /提示词约束 JSON/u);
    assert.equal(build({ thinkingMode: 'none' }).custom_include_body.response_format.type, 'json_object');
    assert.equal(build({ thinkingMode: 'default' }).custom_include_body.response_format, undefined);
    assert.equal(build({ model: 'qwen3.7-plus' }).custom_include_body.response_format.type, 'json_object');
    assert.deepEqual(build({ model: 'qwen3-coder-plus' }).custom_include_body, { response_format: { type: 'json_object' } });
    assert.deepEqual(build({ model: 'alias', thinkingMode: 'none' }).custom_include_body,
        { enable_thinking: false, response_format: { type: 'json_object' } });
    assert.equal(build({ model: 'qwen-plus', topP: 0 }).top_p, undefined);
});
