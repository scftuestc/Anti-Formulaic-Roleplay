import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { formatAiSamplingPreview } from '../src/aiRewrite/samplingPreview.js';
import { installFakeHost, installRewriteHost } from './helpers/host.mjs';
import { getAiConfigIssue, snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { getCurrentPresetAiRewriteSettings } from '../src/presets/model.js';
import { normalizeAiApiPresetEntry, normalizeAiModelOptions } from '../src/aiRewrite/apiPresets.js';
import { defaultSettings } from '../src/settings/defaults.js';
import { ensureSettingsShape } from '../src/settings/migration.js';
import { snapshotAiRequestSettings } from '../src/diagnostics/fields.js';
import { connection, requestFor } from './helpers/request-options.mjs';

test('sampling preview applies DeepSeek restrictions before credentials are entered', () => {
    const ai = { providerId: 'deepseek', model: 'deepseek-flash', temperature: 0.7, topP: 0.1, topK: 9,
        additionalParameters: '{"max_completion_tokens":2048,"frequency_penalty":0.5}' };
    assert.equal(formatAiSamplingPreview(ai), 'Max Tokens 接口默认 · 温度 0.7 · 接口约束 JSON · 思考 关闭');
    assert.equal(formatAiSamplingPreview({ ...ai, thinkingMode: 'high' }), 'Max Tokens 接口默认 · Top P 0.95 · 接口约束 JSON · 思考 高');
    assert.throws(() => buildAiRewriteGenerateRawConfig('', ai), /API Key/);
});

test('DeepSeek never sends zero top_p for non-thinking Pro or restores it from extra fields', () => {
    const ai = { providerId: 'deepseek', apiKey: 'fixture', model: 'deepseek-v4-pro', topP: 0 };
    for (const additionalParameters of ['', '{"top_p":0,"n":3}']) {
        const api = buildAiRewriteGenerateRawConfig('JSON', { ...ai, additionalParameters }).custom_api;
        assert.equal(api.top_p, undefined);
        assert.ok(api.custom_exclude_body.includes('top_p'));
        assert.equal(api.custom_include_body.top_p, undefined);
        assert.equal(api.custom_include_body.n, undefined);
    }
    assert.match(formatAiSamplingPreview({ ...ai, topP: 0.8 }), /Top P 0.8/);
});

test('OpenAI applies one completion limit, keeps valid chat sampling and filters reasoning parameters', () => {
    const ai = { providerId: 'openai', model: 'gpt-4o-mini', apiKey: 'fixture', maxTokens: 123,
        temperature: 0, frequencyPenalty: 0.2, repetitionPenalty: 1.2, topK: 10, topP: 0.8,
        additionalParameters: '{"top_k":2,"model":"wrong","messages":[],"max_tokens":42,"n":3}' };
    const api = buildAiRewriteGenerateRawConfig('JSON', ai).custom_api;
    assert.equal(api.source, 'custom');
    assert.equal(api.apiurl, 'https://api.openai.com/v1');
    assert.equal(api.model, ai.model);
    assert.deepEqual(api.custom_include_body, { response_format: { type: 'json_object' }, max_completion_tokens: 42 });
    for (const field of ['max_tokens', 'top_k', 'repetition_penalty']) assert.ok(api.custom_exclude_body.includes(field));
    assert.equal(api.temperature, 0);
    assert.equal(api.frequency_penalty, 0.2);
    assert.equal(api.top_p, 0.8);
    assert.doesNotMatch(formatAiSamplingPreview(ai), /Top K|重复惩罚|接口默认/);
    for (const model of ['o3-mini', 'o4-mini', 'gpt-5', 'gpt-5.4']) {
        const settings = { ...ai, model, additionalParameters: '{"max_tokens":42,"max_completion_tokens":70,"temperature":0.7,"reasoning_effort":"high","stop":["x"]}' };
        assert.equal(formatAiSamplingPreview(settings), 'Max Completion Tokens 70 · 接口约束 JSON · 思考 高');
        const reasoning = buildAiRewriteGenerateRawConfig('JSON', settings).custom_api;
        assert.equal(reasoning.custom_include_body.reasoning_effort, 'high');
        for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'stop']) {
            assert.ok(reasoning.custom_exclude_body.includes(key));
            assert.equal(reasoning.custom_include_body[key], undefined);
        }
    }
    for (const excludedParameters of ['max_tokens', 'max_completion_tokens']) {
        assert.match(formatAiSamplingPreview({ ...ai, excludedParameters }), /^Max Tokens 接口默认/u);
    }
    assert.equal(buildAiRewriteGenerateRawConfig('JSON', { ...ai, providerId: 'custom' }).custom_api.top_k, 10);
});

test('OpenAI official thinking modes follow Chat Completions model capabilities and survive preset snapshots', () => {
    const ai = { providerId: 'openai', apiKey: 'fixture', temperature: 0.4, topP: 0.6, maxTokens: 4096 };
    for (const [model, thinkingMode] of [['o3-mini', 'low'], ['gpt-5-mini', 'minimal'], ['gpt-5.1', 'none'],
        ['gpt-5.4', 'xhigh'], ['gpt-5.5', 'none'], ['gpt-6.3-astra', 'xhigh']]) {
        const preset = normalizeAiApiPresetEntry({ ...ai, model, thinkingMode,
            additionalParameters: '{"reasoning_effort":"medium","thinking":{},"reasoning":{"effort":"medium"},"enable_thinking":true}' });
        const task = snapshotAiRewriteTaskSettings({}, preset).aiSettings;
        preset.thinkingMode = 'default';
        assert.equal(task.thinkingMode, thinkingMode, model);
        const api = buildAiRewriteGenerateRawConfig('P', task).custom_api;
        assert.deepEqual(api.custom_include_body, { response_format: { type: 'json_object' }, max_completion_tokens: 4096, reasoning_effort: thinkingMode });
        assert.equal(api.temperature, model === 'gpt-5.1' ? 0.4 : undefined);
        assert.equal(snapshotAiRequestSettings(api).thinkingMode, thinkingMode === 'none' ? 'off' : thinkingMode);
        const excluded = buildAiRewriteGenerateRawConfig('P', { ...task, excludedParameters: 'reasoning_effort' }).custom_api;
        assert.equal(excluded.custom_include_body.reasoning_effort, undefined);
    }
    for (const [model, thinkingMode] of [['o3', 'none'], ['gpt-5', 'none'], ['gpt-5.1', 'xhigh'], ['gpt-5.4', 'minimal'],
        ['gpt-6-astra', 'none'], ['gpt-4o', 'high'], ['gpt-5-chat-latest', 'low']]) {
        const api = buildAiRewriteGenerateRawConfig('P', { ...ai, model, thinkingMode }).custom_api;
        assert.equal(api.custom_include_body.reasoning_effort, undefined, model);
    }
    const legacy = normalizeAiApiPresetEntry({ ...ai, model: 'gpt-5.4', thinkingMode: 'off' });
    assert.equal(legacy.thinkingMode, 'default');
    assert.equal(buildAiRewriteGenerateRawConfig('P', legacy).custom_api.custom_include_body.reasoning_effort, undefined);
});

test('Vertex project, location and auth stay with API presets and invalid paths are rejected before requests', t => {
    installRewriteHost(t, { luker: true });
    const ai = { enabled: true, providerId: 'vertexai', vertexProject: 'fixture-project', vertexRegion: 'us-central1',
        apiKey: 'credential', model: 'google/gemini-2.5-flash' };
    const preset = normalizeAiApiPresetEntry(ai);
    const task = snapshotAiRewriteTaskSettings({}, preset).aiSettings;
    preset.vertexProject = 'replacement';
    assert.equal(task.vertexProject, 'fixture-project');
    assert.equal(task.vertexRegion, 'us-central1');
    assert.equal(task.vertexAuth, 'oauth');
    assert.equal(task.model, 'gemini-2.5-flash');
    assert.equal(getAiConfigIssue(ai), null);
    assert.equal(normalizeAiApiPresetEntry({ ...ai, apiKey: '{"private_key":"fixture"}' }).apiKey, '');
    for (const invalid of [{ vertexProject: '' }, { vertexProject: 'x/../other' }, { vertexRegion: 'host.invalid/' },
        { model: '../path' }, { model: 'gemini?key=a' }, { model: 'google/imagen-3' }, { apiKey: '{"private_key":"fixture"}' },
        { baseUrl: 'https://generativelanguage.googleapis.com' }]) {
        assert.ok(getAiConfigIssue({ ...ai, ...invalid }));
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, ...invalid }));
    }
    assert.deepEqual(normalizeAiModelOptions(['publishers/google/models/gemini-2.5-flash', 'google/gemini-2.5-flash',
        'text-bison', 'imagen-3', 'gemini-live-flash', 'gemini-embedding-001'], 'vertexai'), ['gemini-2.5-flash']);
});

test('saved gemini connections stay on Google AI Studio and never reuse a Vertex AI endpoint key', t => {
    const baseUrl = 'https://generativelanguage.googleapis.com';
    const saved = { providerId: 'gemini', baseUrl, model: 'gemini-2.5-flash', apiKey: 'fixture' };
    const vertex = { ...saved, baseUrl: 'https://us-central1-aiplatform.googleapis.com' };
    const settings = structuredClone(defaultSettings);
    settings.aiRewrite = { ...saved, apiPresets: { saved, vertex, custom: { ...vertex, providerId: 'custom' } } };
    installFakeHost({ t, settings });
    ensureSettingsShape();
    const { apiPresets } = settings.aiRewrite;
    for (const ai of [settings.aiRewrite, apiPresets.saved]) {
        assert.equal(ai.providerId, 'gemini');
        assert.equal(ai.baseUrl, baseUrl);
        assert.equal(ai.apiKey, saved.apiKey);
        assert.equal(ai.model, saved.model);
    }
    assert.equal(apiPresets.vertex.apiKey, '');
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', vertex), /API Key/);
    assert.equal(apiPresets.custom.providerId, 'custom');
    assert.equal(apiPresets.custom.baseUrl, vertex.baseUrl);
    assert.equal(apiPresets.custom.apiKey, vertex.apiKey);
    assert.match(formatAiSamplingPreview({ ...saved, model: 'gemini-live-flash' }), /Google AI Studio.*文本模型/u);
});

test('Gemini and Anthropic bind official credentials and normalize model IDs in presets and task snapshots', t => {
    installRewriteHost(t, { luker: true });
    for (const providerId of ['gemini', 'anthropic']) {
        const model = providerId === 'gemini' ? 'models/gemini-2.5-flash' : 'claude-sonnet-4-5';
        const ai = { enabled: true, providerId, apiKey: ' fixture ', model, streamingEnabled: true };
        assert.equal(getAiConfigIssue(ai), null);
        const preset = normalizeAiApiPresetEntry(ai);
        const task = snapshotAiRewriteTaskSettings({}, preset).aiSettings;
        assert.equal(task.model, model.replace(/^models\//, ''));
        assert.equal(task.apiKey, 'fixture');
        assert.equal(task.streamingEnabled, true);
        assert.equal(getAiConfigIssue({ ...ai, baseUrl: connection.baseUrl }).code, 'incomplete-config');
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...connection, providerId }), /API Key/);
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, apiKey: ' ' }), /API Key/);
    }
    for (const model of ['models/', '../other', 'gemini?key=other', 'models/a:streamGenerateContent']) {
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', { providerId: 'gemini', model, apiKey: 'fixture' }), /模型/);
    }
});

test('Claude Messages chooses adaptive effort or bounded thinking without conflicting sampling', t => {
    installRewriteHost(t, { luker: true });
    const ai = { providerId: 'anthropic', apiKey: 'fixture', model: 'claude-sonnet-4-6', thinkingMode: 'medium',
        temperature: 0.5, topP: 0.9, additionalParameters: '{"output_config":{"effort":"low"},"thinking":{"type":"disabled"},"reasoning_effort":"low"}' };
    const config = requestFor(ai, 'JSON');
    const api = config({});
    assert.deepEqual(api.custom_include_body, { thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } });
    assert.equal(api.temperature, undefined);
    assert.equal(api.top_p, undefined);
    assert.equal(snapshotAiRequestSettings(api).thinkingMode, 'medium');
    assert.match(formatAiSamplingPreview(ai), /思考 中/u);
    assert.deepEqual(config({ thinkingMode: 'none' }).custom_include_body, { thinking: { type: 'disabled' } });
    assert.deepEqual(config({ excludedParameters: 'thinking output_config' }).custom_include_body, {});
    assert.deepEqual(config({ model: 'claude-opus-4-7', thinkingMode: 'xhigh' }).custom_include_body.output_config, { effort: 'xhigh' });
    assert.deepEqual(config({ model: 'claude-opus-5-6', thinkingMode: 'high' }).custom_include_body, { output_config: { effort: 'high' } });
    const legacy = { model: 'claude-haiku-4-5-20251001', maxTokens: 4096 };
    assert.deepEqual(config(legacy).custom_include_body, { thinking: { type: 'enabled', budget_tokens: 2048 } });
    assert.equal(config({ ...legacy, additionalParameters: '{"max_completion_tokens":50000}' })
        .custom_include_body.thinking.budget_tokens, 2048);
    assert.throws(() => config({ ...legacy, maxTokens: 1024 }), /1024/);
    assert.match(formatAiSamplingPreview({ ...ai, ...legacy }), /思考预算 2048/u);
    assert.deepEqual(config({ thinkingMode: 'off', additionalParameters: '' }).custom_include_body, {});
    assert.deepEqual(config({ thinkingMode: 'default', additionalParameters: '{"thinking":{"type":"adaptive"}}' }).custom_include_body,
        { thinking: { type: 'adaptive' } });
});

test('Claude compatibility uses budget tokens instead of adaptive or ignored reasoning_effort', () => {
    const native = normalizeAiApiPresetEntry({ providerId: 'anthropic', model: 'claude-opus-4-7',
        thinkingMode: 'xhigh', apiKey: 'fixture' });
    assert.equal(native.thinkingMode, 'xhigh');
    assert.deepEqual(buildAiRewriteGenerateRawConfig('P', native).custom_api.custom_include_body, {});
    const preset = normalizeAiApiPresetEntry({ providerId: 'anthropic', model: 'claude-sonnet-4-6',
        thinkingMode: 'high', apiKey: 'fixture', maxTokens: 8192 });
    const task = snapshotAiRewriteTaskSettings({}, preset).aiSettings;
    preset.thinkingMode = 'default';
    const api = buildAiRewriteGenerateRawConfig('JSON', task).custom_api;
    assert.equal(task.thinkingMode, 'high');
    assert.deepEqual(api.custom_include_body, { thinking: { type: 'enabled', budget_tokens: 6144 } });
    assert.ok(api.custom_exclude_body.includes('temperature'));
    assert.ok(api.custom_exclude_body.includes('top_p'));
    assert.ok(api.custom_exclude_body.includes('reasoning_effort'));
    assert.equal(buildAiRewriteGenerateRawConfig('P', { ...task, model: 'claude-opus-4-7', thinkingMode: 'enabled' })
        .custom_api.custom_include_body.thinking.type, 'enabled');
    assert.equal(buildAiRewriteGenerateRawConfig('P', { ...task, model: 'claude-opus-5' }).custom_api.custom_include_body.thinking, undefined);
});

test('native Gemini and Claude previews match filtered sampling and effective limits', t => {
    installRewriteHost(t, { luker: true });
    const ai = { providerId: 'gemini', model: 'gemini-2.5-flash', temperature: 0.7, topK: 20, topP: 0.8,
        maxTokens: 128, repetitionPenalty: 1.2, frequencyPenalty: 1, presencePenalty: -1,
        additionalParameters: '{"max_tokens":240,"max_completion_tokens":7,"top_p":0.6}' };
    assert.equal(formatAiSamplingPreview(ai), 'Max Tokens 240 · 温度 0.7 · Top P 0.6 · Top K 20 · 接口约束 JSON · 思考 未指定');
    for (const model of ['gemini-4-neon', 'gemini-3.5-flash']) {
        assert.equal(formatAiSamplingPreview({ ...ai, model }), 'Max Tokens 240 · 接口约束 JSON · 思考 未指定');
    }
    const claude = { ...ai, providerId: 'anthropic', model: 'claude-sonnet-4-5', temperature: 1.9 };
    assert.equal(formatAiSamplingPreview({ ...claude, temperature: 0.7 }), 'Max Tokens 240 · 温度 0.7 · 接口约束 JSON Schema · 思考 未指定');
    assert.equal(formatAiSamplingPreview({ ...claude, model: 'claude-opus-4-7' }), 'Max Tokens 240 · 接口约束 JSON Schema · 思考 未指定');
    assert.equal(formatAiSamplingPreview({ ...claude, excludedParameters: 'max_tokens temperature' }), 'Max Tokens 4096 · Top P 0.6 · 接口约束 JSON Schema · 思考 未指定');
    assert.equal(formatAiSamplingPreview({ providerId: 'anthropic', model: 'claude-opus-4-7' }), 'Max Tokens 4096 · 接口约束 JSON Schema · 思考 未指定');
});

test('native Google effort uses one budget or level, honors exclusions and preserves unrelated generation settings', t => {
    installRewriteHost(t, { luker: true });
    const ai = { providerId: 'gemini', apiKey: 'fixture', model: 'models/gemini-2.5-flash', thinkingMode: 'none',
        additionalParameters: JSON.stringify({ generationConfig: { seed: 12, thinkingConfig: { thinkingLevel: 'HIGH', thinkingBudget: 700 } },
            reasoning_effort: 'high', thinking_budget: 200, thinkingConfig: {}, enable_thinking: true }) };
    const config = requestFor(ai, 'JSON');
    for (const [model, thinkingMode, thinkingConfig] of [
        ['models/gemini-2.5-flash', 'none', { thinkingBudget: 0 }],
        ['gemini-2.5-flash-lite', 'low', { thinkingBudget: 1024 }],
        ['gemini-2.5-pro', 'medium', { thinkingBudget: 8192 }],
        ['gemini-3-flash-preview', 'minimal', { thinkingLevel: 'MINIMAL' }],
        ['gemini-3.1-pro-preview', 'medium', { thinkingLevel: 'MEDIUM' }],
        ['gemini-4-neon', 'xhigh', { thinkingLevel: 'XHIGH' }],
    ]) {
        const api = config({ model, thinkingMode });
        assert.equal(api.reasoning_effort, undefined);
        assert.equal(api.seed, 12);
        assert.deepEqual(api.custom_include_body, { generationConfig: { thinkingConfig } });
        assert.equal(snapshotAiRequestSettings(api).thinkingMode, thinkingMode === 'none' ? 'off' : thinkingMode);
        if (thinkingConfig.thinkingBudget > 0) {
            assert.equal(snapshotAiRequestSettings(api).thinkingBudget, thinkingConfig.thinkingBudget);
            assert.ok(formatAiSamplingPreview({ ...ai, model, thinkingMode }).includes('思考预算 ' + thinkingConfig.thinkingBudget));
        }
    }
    for (const excludedParameters of ['generationConfig', 'generationConfig.thinkingConfig', 'thinkingConfig', 'generationConfig.thinkingConfig.thinkingBudget']) {
        assert.equal(config({ excludedParameters }).custom_include_body.generationConfig?.thinkingConfig, undefined);
    }
    assert.match(formatAiSamplingPreview(ai), /思考 关闭/u);
    assert.deepEqual(config({ thinkingMode: 'off', additionalParameters: '' }).custom_include_body, {});
});

test('Google compatible effort handles model prefixes, Vertex overrides and custom body conflicts', () => {
    const ai = { providerId: 'gemini', apiKey: 'fixture', model: 'models/gemini-2.5-flash-lite', thinkingMode: 'none' };
    const config = patch => buildAiRewriteGenerateRawConfig('JSON', { ...ai, ...patch }).custom_api.custom_include_body;
    assert.equal(config().reasoning_effort, 'none');
    const vertex = { providerId: 'vertexai', vertexProject: 'fixture-project', model: 'publishers/google/models/gemini-2.5-flash' };
    const saved = normalizeAiApiPresetEntry({ ...ai, ...vertex });
    assert.equal(saved.thinkingMode, 'none');
    assert.equal(config(saved).extra_body.google.thinking_config.thinking_budget, 0);
    assert.equal(config(saved).reasoning_effort, undefined);
    assert.equal(config({ ...saved, excludedParameters: 'extra_body.google.thinking_config' }).extra_body, undefined);
    assert.equal(config({ ...saved, model: 'google/gemini-3-flash-preview', thinkingMode: 'minimal' }).reasoning_effort, 'minimal');
    const additionalParameters = '{"extra_body":{"google":{"thinking_config":{"thinking_budget":512},"other":true}},"generationConfig":{},"reasoning_effort":"high"}';
    assert.deepEqual(config({ thinkingMode: 'low', additionalParameters }), {
        response_format: { type: 'json_object' }, reasoning_effort: 'low', extra_body: { google: { other: true } },
    });
    assert.equal(config({ thinkingMode: 'low', additionalParameters, excludedParameters: 'reasoning_effort' }).reasoning_effort, undefined);
    for (const [model, thinkingMode] of [['gemini-2.5-pro', 'none'], ['gemini-3-pro-preview', 'medium'],
        ['gemini-3.7-flash', 'minimal'], ['gemini-3.1-pro-preview', 'none'], ['gemini-2.0-flash', 'high']]) {
        assert.equal(config({ model, thinkingMode }).reasoning_effort, undefined, model);
    }
});

test('Gemini native overrides keep the output mode, sampling exclusions and nested request budget consistent', t => {
    installRewriteHost(t, { luker: true });
    const ai = { providerId: 'gemini', model: 'gemini-2.5-flash', apiKey: 'fixture', maxTokens: 2048,
        jsonMode: 'prompt', excludedParameters: 'generationConfig.topP top_k',
        additionalParameters: JSON.stringify({ generationConfig: { topP: 0.3, topK: 17, maxOutputTokens: 500,
            responseMimeType: 'application/json', candidateCount: 4, thinkingConfig: { thinkingBudget: 0 } } }) };
    const api = buildAiRewriteGenerateRawConfig('JSON', ai).custom_api;
    assert.equal(api.max_tokens, 500);
    assert.deepEqual(api.custom_include_body, { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } });
    assert.equal(api.responseMimeType, undefined);
    assert.equal(formatAiSamplingPreview(ai), 'Max Tokens 500 · 温度 0.3 · 提示词约束 JSON · 思考 关闭');
    assert.match(formatAiSamplingPreview(ai, { includeAdjustments: true }), /高级参数覆盖.*Max Tokens/u);
    assert.equal(buildAiRewriteGenerateRawConfig('JSON', { ...ai, excludedParameters: 'max_tokens' }).custom_api.max_tokens, 'unset');
});

test('DeepSeek mode settings belong to the API preset and stay frozen across connection edits', () => {
    const ai = { providerId: 'deepseek', thinkingMode: 'low', jsonMode: 'prompt' };
    const preset = normalizeAiApiPresetEntry(ai);
    const task = snapshotAiRewriteTaskSettings({}, preset);
    preset.thinkingMode = 'max';
    preset.jsonMode = 'json_object';
    assert.equal(task.aiSettings.thinkingMode, 'low');
    assert.equal(task.aiSettings.jsonMode, 'prompt');
    const rules = getCurrentPresetAiRewriteSettings(ai);
    assert.equal(Object.hasOwn(rules, 'thinkingMode'), false);
    assert.equal(Object.hasOwn(rules, 'jsonMode'), false);
    const custom = normalizeAiApiPresetEntry({ ...ai, providerId: 'custom' });
    assert.equal(custom.thinkingMode, 'low');
    assert.equal(custom.jsonMode, 'prompt');
    assert.equal(custom.customProfile, 'raw');
    for (const legacy of [{}, { providerId: 'custom', thinkingMode: 'off' }]) {
        const normalized = normalizeAiApiPresetEntry(legacy);
        assert.equal(normalized.thinkingMode, 'default');
        assert.equal(normalized.jsonMode, 'json_object');
        assert.deepEqual(normalizeAiApiPresetEntry(normalized), normalized);
    }
    assert.equal(normalizeAiApiPresetEntry({ ...ai, thinkingMode: 'invalid', jsonMode: 'invalid' }).thinkingMode, 'off');
});
