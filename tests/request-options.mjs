import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAiRequestOptions } from '../src/aiRewrite/requestOptions.js';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { formatAiSamplingPreview } from '../src/aiRewrite/samplingPreview.js';
import { installRewriteHost } from './helpers/host.mjs';
import { getAiConfigIssue, snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { getCurrentPresetAiRewriteSettings } from '../src/presets/model.js';
import { normalizeAiApiPresetEntry, normalizeAiModelOptions } from '../src/aiRewrite/apiPresets.js';
import { initAppContext } from '../src/host/appContext.js';
import { defaultSettings, extensionName } from '../src/settings/defaults.js';
import { ensureSettingsShape } from '../src/settings/migration.js';
import { snapshotAiRequestSettings } from '../src/diagnostics/fields.js';
import { aiProviders } from '../src/aiRewrite/providers.js';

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

test('sampling preview shows only request numbers after overrides and exclusions', () => {
    const ai = {
        ...connection, maxTokens: 10000, temperature: 0.9, repetitionPenalty: 1.2,
        additionalParameters: '{"max_tokens":4096,"temperature":0,"top_p":0.8,"top_k":"private","note":"private"}',
        excludedParameters: 'frequency_penalty presence_penalty',
    };
    assert.equal(formatAiSamplingPreview(ai), 'Max Tokens 4096 · 温度 0 · Top P 0.8 · 重复惩罚 1.2');
    assert.equal(formatAiSamplingPreview({ ...ai, excludedParameters: 'max_tokens temperature top_p frequency_penalty presence_penalty repetition_penalty' }), 'Max Tokens 接口默认');
    assert.match(formatAiSamplingPreview({ maxTokens: 0 }), /^Max Tokens 接口默认/u);
    assert.match(formatAiSamplingPreview({ additionalParameters: '{"max_completion_tokens":512}' }), /Max Completion Tokens 512/u);
    assert.match(formatAiSamplingPreview({ additionalParameters: '{' }), /请检查/u);
    assert.match(formatAiSamplingPreview({ providerId: 'gemini' }), /Max Tokens 接口默认/u);
});

test('sampling preview applies DeepSeek restrictions before credentials are entered', () => {
    const ai = { providerId: 'deepseek', model: 'deepseek-flash', temperature: 0.7, topP: 0.1, topK: 9,
        additionalParameters: '{"max_completion_tokens":2048,"frequency_penalty":0.5}' };
    assert.equal(formatAiSamplingPreview(ai), 'Max Tokens 接口默认 · 温度 0.7');
    assert.equal(formatAiSamplingPreview({ ...ai, thinkingMode: 'high' }), 'Max Tokens 接口默认 · Top P 0.95');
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
        assert.equal(formatAiSamplingPreview(settings), 'Max Completion Tokens 70 · 思考 高');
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

test('Luker sampling preview omits neutral proxy fields but keeps explicit additional parameters', t => {
    const reads = installRewriteHost(t, { luker: true });
    assert.equal(formatAiSamplingPreview({ temperature: 1, maxTokens: 4096, additionalParameters: '{"top_p":1}' }),
        'Max Tokens 4096 · Top P 1');
    assert.equal(reads(), 0);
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

test('API presets and ordinary requests use the same generation parameters without importing rule prompts or overrides', () => {
    const input = { temperature: 0.6, maxTokens: 0, timeoutMs: 45000, maxRetries: 0,
        maxItemsPerRequest: 12, maxContextChars: 3000, promptTemplate: 'rule prompt',
        samplingOverrides: { temperature: 1, maxTokens: 10000 } };
    const api = normalizeAiApiPresetEntry(input);
    const task = snapshotAiRewriteTaskSettings({}, input).aiSettings;
    for (const key of ['temperature', 'maxTokens', 'timeoutMs', 'maxRetries', 'maxItemsPerRequest', 'maxContextChars']) {
        assert.equal(api[key], input[key], key);
        assert.equal(task[key], input[key], key);
    }
    assert.equal('promptTemplate' in api, false);
    assert.equal('samplingOverrides' in api, false);
    const limited = normalizeAiApiPresetEntry({ timeoutMs: 1, maxRetries: 7, maxItemsPerRequest: 0, maxContextChars: 90000 });
    assert.equal(limited.timeoutMs, 1000);
    assert.equal(limited.maxRetries, 5);
    assert.equal(limited.maxItemsPerRequest, 1);
    assert.equal(limited.maxContextChars, 60000);
});

test('old and current API preset snapshots normalize new fields with compatible defaults', () => {
    const settings = structuredClone(defaultSettings);
    settings.aiRewrite.apiPresets = {
        fixture: { additionalParameters: '{"reasoning_effort":"none"}', excludedParameters: 'top_k', streamingEnabled: true },
        old: {},
    };
    settings.aiRewrite.activeApiPreset = 'fixture';
    initAppContext({ extension_settings: { [extensionName]: settings } });
    ensureSettingsShape();
    const fixture = settings.aiRewrite.apiPresets.fixture;
    const old = settings.aiRewrite.apiPresets.old;
    assert.equal(fixture.additionalParameters, '{"reasoning_effort":"none"}');
    assert.equal(fixture.excludedParameters, 'top_k');
    assert.equal(fixture.streamingEnabled, true);
    assert.equal(old.additionalParameters, '');
    assert.equal(old.excludedParameters, '');
    assert.equal(old.streamingEnabled, false);
});

test('legacy connections stay custom even on official domains and API presets keep their own provider', () => {
    const settings = structuredClone(defaultSettings);
    const legacy = { ...connection, baseUrl: 'https://api.deepseek.com/v1' };
    settings.aiRewrite = { ...legacy, apiPresets: {
        legacy, unknown: { ...legacy, providerId: 'constructor' },
        official: { providerId: 'openai', apiKey: 'fixture', model: 'model' },
        mismatch: { ...connection, providerId: 'deepseek' },
    } };
    initAppContext({ extension_settings: { [extensionName]: settings } });
    ensureSettingsShape();
    const { apiPresets } = settings.aiRewrite;
    for (const ai of [settings.aiRewrite, apiPresets.legacy, apiPresets.unknown]) {
        assert.equal(ai.providerId, 'custom');
        assert.equal(ai.baseUrl, legacy.baseUrl);
        assert.equal(ai.apiKey, legacy.apiKey);
    }
    assert.equal(apiPresets.official.providerId, 'openai');
    assert.equal(apiPresets.official.baseUrl, 'https://api.openai.com/v1');
    assert.equal(apiPresets.official.apiKey, 'fixture');
    assert.equal(apiPresets.mismatch.apiKey, '');
    assert.equal(Object.hasOwn(getCurrentPresetAiRewriteSettings(apiPresets.official), 'providerId'), false);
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

test('saved gemini connections stay on Google AI Studio and never reuse a Vertex AI endpoint key', () => {
    const baseUrl = 'https://generativelanguage.googleapis.com';
    const saved = { providerId: 'gemini', baseUrl, model: 'gemini-2.5-flash', apiKey: 'fixture' };
    const vertex = { ...saved, baseUrl: 'https://us-central1-aiplatform.googleapis.com' };
    const settings = structuredClone(defaultSettings);
    settings.aiRewrite = { ...saved, apiPresets: { saved, vertex, custom: { ...vertex, providerId: 'custom' } } };
    initAppContext({ extension_settings: { [extensionName]: settings } });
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

test('connection snapshots bind the provider, endpoint and key without passing extra fields to the helper', () => {
    const ai = { ...connection, providerId: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: ' fixture ' };
    const { aiSettings } = snapshotAiRewriteTaskSettings({}, ai);
    Object.assign(ai, { providerId: 'openai', baseUrl: 'https://api.openai.com/v1' });
    assert.equal(aiSettings.providerId, 'deepseek');
    const { custom_api: api } = buildAiRewriteGenerateRawConfig('P', aiSettings);
    assert.equal(api.apiurl, 'https://api.deepseek.com');
    assert.equal(api.key, 'fixture');
    assert.equal(Object.hasOwn(api, 'providerId'), false);
    assert.equal(getAiConfigIssue({ ...ai, apiKey: '  ' }).code, 'incomplete-config');
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, baseUrl: connection.baseUrl }), /API Key/);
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
    const config = patch => buildAiRewriteGenerateRawConfig('JSON', { ...ai, ...patch }).custom_api;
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
    assert.equal(formatAiSamplingPreview(ai), 'Max Tokens 240 · 温度 0.7 · Top P 0.6 · Top K 20');
    assert.equal(formatAiSamplingPreview({ ...ai, model: 'gemini-4-neon' }), 'Max Tokens 240');
    assert.equal(formatAiSamplingPreview({ ...ai, model: 'gemini-3.5-flash' }), 'Max Tokens 240');
    const claude = { ...ai, providerId: 'anthropic', model: 'claude-sonnet-4-5', temperature: 1.9 };
    assert.equal(formatAiSamplingPreview({ ...claude, temperature: 0.7 }), 'Max Tokens 240 · 温度 0.7');
    assert.equal(formatAiSamplingPreview({ ...claude, model: 'claude-opus-4-7' }), 'Max Tokens 240');
    assert.equal(formatAiSamplingPreview({ ...claude, excludedParameters: 'max_tokens temperature' }), 'Max Tokens 4096 · Top P 0.6');
    assert.equal(formatAiSamplingPreview({ providerId: 'anthropic', model: 'claude-opus-4-7' }), 'Max Tokens 4096');
});

test('native Google effort uses one budget or level, honors exclusions and preserves unrelated generation settings', t => {
    installRewriteHost(t, { luker: true });
    const ai = { providerId: 'gemini', apiKey: 'fixture', model: 'models/gemini-2.5-flash', thinkingMode: 'none',
        additionalParameters: JSON.stringify({ generationConfig: { seed: 12, thinkingConfig: { thinkingLevel: 'HIGH', thinkingBudget: 700 } },
            reasoning_effort: 'high', thinking_budget: 200, thinkingConfig: {}, enable_thinking: true }) };
    const config = patch => buildAiRewriteGenerateRawConfig('JSON', { ...ai, ...patch }).custom_api;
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
    assert.equal(formatAiSamplingPreview(ai), 'Max Tokens 500 · 温度 0.3 · 思考 关闭');
    assert.equal(buildAiRewriteGenerateRawConfig('JSON', { ...ai, excludedParameters: 'max_tokens' }).custom_api.max_tokens, 'unset');
});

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
    const config = patch => buildAiRewriteGenerateRawConfig('P', { ...task, ...patch }).custom_api;
    const legacy = config({});
    assert.equal(legacy.max_tokens, 900);
    assert.equal(legacy.custom_include_body.max_completion_tokens, undefined);
    assert.ok(legacy.custom_exclude_body.includes('max_completion_tokens'));
    assert.equal(formatAiSamplingPreview(task), 'Max Tokens 900');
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

test('GLM-5.2 previews the effective effort without rewriting advanced request fields or unrelated profiles', () => {
    const direct = { providerId: 'zai', model: 'glm-5.2', apiKey: 'fixture', thinkingMode: 'default' };
    const custom = { ...connection, providerId: 'custom', model: 'gateway/GLM-5.2:free', customProfile: 'auto' };
    for (const ai of [direct, custom]) {
        for (const [effort, label] of [['none', '关闭'], ['minimal', '关闭'], ['low', '高'], ['medium', '高'], ['xhigh', '最高']]) {
            const fields = { thinking: { type: 'enabled' }, reasoning_effort: effort };
            const input = { ...ai, additionalParameters: JSON.stringify(fields) };
            assert.ok(formatAiSamplingPreview(input).endsWith('思考 ' + label), effort);
            assert.deepEqual(buildAiRewriteGenerateRawConfig('P', input).custom_api.custom_include_body, fields);
        }
    }
    const additionalParameters = '{"reasoning_effort":"low"}';
    assert.match(formatAiSamplingPreview({ ...direct, additionalParameters }), /思考 高$/u);
    assert.match(formatAiSamplingPreview({ ...direct, additionalParameters, thinkingMode: 'none' }), /思考 关闭$/u);
    assert.doesNotMatch(formatAiSamplingPreview({ ...direct, additionalParameters, excludedParameters: 'reasoning_effort' }), /思考/u);
    assert.match(formatAiSamplingPreview({ ...direct, additionalParameters, model: 'glm-5.3-flash' }), /思考 低$/u);
    assert.match(formatAiSamplingPreview({ ...custom, additionalParameters, customProfile: 'raw' }), /思考 低$/u);
});

test('GLM sampling uses two decimals, accepts zero temperature and respects do_sample and exclusions', () => {
    const ai = { ...connection, providerId: 'custom', customProfile: 'auto', model: 'glm-5.1', temperature: 2, topP: 0 };
    const api = patch => buildAiRewriteGenerateRawConfig('P', { ...ai, ...patch }).custom_api;
    assert.equal(api().temperature, 1);
    assert.equal(api().top_p, 0.01);
    assert.equal(api({ temperature: 0 }).temperature, 0);
    const manual = api({ additionalParameters: '{"top_p":0.876,"temperature":1.8,"thinking":{"type":"enabled"}}' });
    assert.deepEqual(manual.custom_include_body, { temperature: 1, top_p: 0.88, thinking: { type: 'enabled' } });
    const fixed = api({ additionalParameters: '{"do_sample":false,"temperature":0.5}' });
    assert.deepEqual(fixed.custom_include_body, { do_sample: false });
    assert.equal(fixed.temperature, undefined);
    assert.ok(fixed.custom_exclude_body.includes('top_p'));
    assert.deepEqual(api({ customTokenField: 'max_completion_tokens', maxTokens: 64 }).custom_include_body, { max_completion_tokens: 64 });
});

test('GLM sites bind credentials and preserve an unsupported Coding Plan preset on Luker without paid fallback', t => {
    const ai = { enabled: true, providerId: 'zai', apiKey: 'fixture', model: 'glm-5.2', thinkingMode: 'high' };
    const coding = 'https://api.z.ai/api/coding/paas/v4';
    const plan = normalizeAiApiPresetEntry({ ...ai, baseUrl: coding + '/' });
    assert.equal(plan.providerId, 'zai');
    assert.equal(plan.baseUrl, coding);
    assert.equal(plan.thinkingMode, 'high');
    assert.equal(buildAiRewriteGenerateRawConfig('P', plan).custom_api.apiurl, coding);
    installRewriteHost(t, { luker: true });
    const { aiSettings: restored } = snapshotAiRewriteTaskSettings({}, { ...ai, ...plan });
    assert.equal(restored.apiKey, 'fixture');
    assert.equal(restored.baseUrl, coding);
    assert.match(getAiConfigIssue(restored).reason, /SillyTavern/);
    assert.match(formatAiSamplingPreview(restored), /SillyTavern/);
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', restored), /SillyTavern/);
    for (const baseUrl of ['https://open.bigmodel.cn/api/paas/v4', 'https://api.z.ai/api/paas/v4']) {
        const api = buildAiRewriteGenerateRawConfig('P', { ...ai, baseUrl }).custom_api;
        assert.equal(api.source, 'zai');
        assert.equal(api.apiurl, baseUrl);
        assert.deepEqual(api.custom_include_body, { thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    }
    for (const baseUrl of ['https://open.bigmodel.cn/api/coding/paas/v4', 'https://api.z.ai/api/anthropic', coding + '.invalid']) {
        assert.equal(normalizeAiApiPresetEntry({ ...ai, baseUrl }).apiKey, '');
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, baseUrl }), /API Key/);
    }
    assert.deepEqual(normalizeAiModelOptions(['glm-4.7-flash', 'glm-5.4', 'glm-4-voice', 'glm-image', 'embedding-3', 'glm-5/other'], 'zai'),
        ['glm-4.7-flash', 'glm-5.4']);
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, model: 'qwen-plus' }), /GLM/);
});

test('Grok filters non-chat IDs, unsupported effort, penalties and stop while keeping JSON and max_tokens', t => {
    const ai = { providerId: 'xai', apiKey: 'fixture', model: 'grok-4.3', maxTokens: 2048, frequencyPenalty: 1, topK: 12,
        additionalParameters: '{"stop":["x"],"thinking":{},"presence_penalty":1,"reasoning_effort":"max","repetition_penalty":1.5}' };
    const config = (model, thinkingMode, patch) => buildAiRewriteGenerateRawConfig('P', { ...ai, model, thinkingMode, ...patch }).custom_api;
    const json = { response_format: { type: 'json_object' } };
    const api = config('grok-4.3', 'none');
    assert.equal(api.max_tokens, 2048);
    assert.deepEqual(api.custom_include_body, { ...json, reasoning_effort: 'none' });
    for (const field of ['top_k', 'stop', 'frequency_penalty', 'presence_penalty', 'repetition_penalty']) {
        assert.equal(api[field], undefined);
        assert.ok(api.custom_exclude_body.includes(field));
    }
    assert.deepEqual(config('grok-4.5', 'xhigh').custom_include_body, json);
    assert.deepEqual(config('grok-4.6', 'xhigh', { excludedParameters: 'reasoning_effort' }).custom_include_body, json);
    assert.deepEqual(config('grok-3-mini', 'low').custom_include_body, { ...json, reasoning_effort: 'low' });
    assert.deepEqual(normalizeAiModelOptions(['grok-4-1-fast-reasoning', 'grok-4.7', 'grok-2-image', 'grok-imagine-video',
        'grok-voice', 'grok-4.20-multi-agent', 'gpt-5'], 'xai'), ['grok-4-1-fast-reasoning', 'grok-4.7']);
    assert.equal(normalizeAiApiPresetEntry({ ...ai, baseUrl: 'https://api.x.ai.invalid/v1' }).apiKey, '');
    installRewriteHost(t, { luker: true });
    assert.ok(config('grok-4-1-fast-reasoning', 'high').custom_exclude_body.includes('reasoning_effort'));
    assert.equal(config('grok-4.7', 'high').source, 'xai');
});

test('Ark isolates standard API credentials and permits only Doubao chat models and endpoint IDs', () => {
    const ai = { providerId: 'volcengine', apiKey: 'fixture', model: 'ep-20260401-abcde', thinkingMode: 'default',
        additionalParameters: '{"reasoning_effort":"high"}' };
    const api = buildAiRewriteGenerateRawConfig('P', ai).custom_api;
    assert.equal(api.model, ai.model);
    assert.equal(api.custom_include_body.reasoning_effort, 'high');
    assert.equal(api.apiurl, 'https://ark.cn-beijing.volces.com/api/v3');
    for (const baseUrl of ['https://ark.cn-beijing.volces.com/api/coding/v3', 'https://ark.cn-beijing.volces.com.invalid/api/v3']) {
        assert.equal(normalizeAiApiPresetEntry({ ...ai, baseUrl }).apiKey, '');
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, baseUrl }), /API Key/);
    }
    const text = ['doubao-seed-2-0-pro-260215', 'doubao-1-5-pro-32k-250115', 'doubao-seed-evolving', ai.model];
    assert.deepEqual(normalizeAiModelOptions([...text, 'ep-', 'doubao-embedding-large', 'doubao-seedream-4-5-251128',
        'doubao-seedance-2-0', 'doubao-seed-tts', 'doubao-vision-pro/image', 'deepseek-v4-pro'], 'volcengine'), text);
});

test('Doubao resolves thinking conflicts, ignores fixed sampling and sends only one token limit', () => {
    const config = (model, thinkingMode, patch) => buildAiRewriteGenerateRawConfig('P', {
        providerId: 'volcengine', model, thinkingMode, apiKey: 'fixture', maxTokens: 2048, temperature: 0.6,
        additionalParameters: '{"thinking":{"type":"disabled"},"reasoning_effort":"low","enable_thinking":true,"top_p":0.1}',
        ...patch,
    }).custom_api;
    const json = { response_format: { type: 'json_object' } };
    const pro = 'doubao-seed-2-0-pro-260215';
    const api = config(pro, 'medium');
    assert.deepEqual(api.custom_include_body, { ...json, reasoning_effort: 'medium' });
    assert.equal(api.max_tokens, 2048);
    for (const field of ['temperature', 'top_p', 'top_k', 'presence_penalty', 'frequency_penalty']) {
        assert.ok(api.custom_exclude_body.includes(field));
        assert.equal(api[field], undefined);
    }
    assert.deepEqual(config(pro, 'none').custom_include_body, { ...json, thinking: { type: 'disabled' } });
    assert.deepEqual(config(pro, 'enabled').custom_include_body, { ...json, thinking: { type: 'enabled' } });
    assert.deepEqual(config(pro, 'none', { excludedParameters: 'thinking' }).custom_include_body, json);
    assert.deepEqual(config(pro, 'low', { excludedParameters: 'reasoning_effort' }).custom_include_body, json);
    assert.deepEqual(config('doubao-seed-2-2-turbo-261215', 'max').custom_include_body, { ...json, reasoning_effort: 'max' });
    const total = config('doubao-seed-2-0-mini-260428', 'low', { additionalParameters: '{"max_completion_tokens":4096,"max_tokens":8}' });
    assert.equal(total.temperature, 0.6);
    assert.equal(total.custom_include_body.max_completion_tokens, 4096);
    assert.equal(total.custom_include_body.max_tokens, undefined);
    assert.ok(total.custom_exclude_body.includes('max_tokens'));
    assert.equal(config('doubao-1-5-pro-32k-250115', 'low').custom_include_body.thinking, undefined);
});

test('OpenRouter keeps provider/model variants and applies only its own reasoning protocol', () => {
    const ai = { providerId: 'openrouter', model: 'anthropic/claude-sonnet-4.5:free', apiKey: 'fixture', maxTokens: 2048,
        additionalParameters: '{"reasoning":{"max_tokens":512,"enabled":true,"exclude":true},"reasoning_effort":"low","enable_thinking":true,"thinking_budget":128,"include_reasoning":true}' };
    const config = patch => buildAiRewriteGenerateRawConfig('P', { ...ai, ...patch }).custom_api;
    const api = config({ thinkingMode: 'xhigh' });
    assert.equal(api.apiurl, 'https://openrouter.ai/api/v1');
    assert.equal(api.model, ai.model);
    assert.equal(api.max_tokens, 2048);
    assert.deepEqual(api.custom_include_body, { response_format: { type: 'json_object' }, reasoning: { effort: 'xhigh', exclude: true } });
    assert.equal(snapshotAiRequestSettings(api).thinkingMode, 'xhigh');
    assert.equal(config({ thinkingMode: 'none' }).custom_include_body.reasoning.effort, 'none');
    assert.equal(config({ thinkingMode: 'default' }).custom_include_body.reasoning.max_tokens, 512);
    assert.equal(config({ thinkingMode: 'low', excludedParameters: 'reasoning' }).custom_include_body.reasoning, undefined);
    assert.equal(config({ additionalParameters: '{"max_completion_tokens":2048}' }).max_tokens, undefined);
    assert.equal(normalizeAiApiPresetEntry({ ...ai, baseUrl: 'https://openrouter.ai.invalid/api/v1' }).apiKey, '');
    const models = ['openrouter/auto', 'openrouter/free', 'qwen/qwen3-32b:free', 'google/gemini-3-flash-preview', ai.model];
    assert.deepEqual(normalizeAiModelOptions([...models, 'openai/text-embedding-3-small', 'openai/gpt-image-1',
        'google/gemini-2.5-flash-image', 'bad id', 'https://other.invalid'], 'openrouter'), models);
});

test('SiliconFlow preserves platform IDs, isolates both sites and filters known non-chat models', () => {
    const models = ['Pro/deepseek-ai/DeepSeek-V4', 'deepseek-ai/DeepSeek-V4-Flash', 'Qwen/Qwen3-32B', 'Pro/zai-org/GLM-5.2'];
    assert.deepEqual(normalizeAiModelOptions([...models, 'Qwen/Qwen3-Embedding-4B', 'BAAI/bge-m3', 'BAAI/bge-reranker-v2-m3',
        'black-forest-labs/FLUX.1-dev', 'FunAudioLLM/SenseVoiceSmall', 'Qwen/Qwen-Image', 'deepseek-ai/DeepSeek-OCR',
        'bad id', 'deepseek-chat'], 'siliconflow'), models);
    const ai = { providerId: 'siliconflow', model: models[0], apiKey: 'fixture', thinkingMode: 'max' };
    for (const baseUrl of ['https://api.siliconflow.cn/v1', 'https://api.siliconflow.com/v1']) {
        const saved = normalizeAiApiPresetEntry({ ...ai, baseUrl: baseUrl + '/' });
        const api = buildAiRewriteGenerateRawConfig('JSON', saved).custom_api;
        assert.equal(api.apiurl, baseUrl);
        assert.equal(api.model, ai.model);
        assert.equal(api.custom_include_body.reasoning_effort, 'max');
    }
    assert.equal(normalizeAiApiPresetEntry({ ...ai, baseUrl: 'https://api.siliconflow.cn.invalid/v1' }).apiKey, '');
});

test('SiliconFlow separates thinking budgets, effort and answer limits while enforcing sampling limits', () => {
    const ai = { providerId: 'siliconflow', model: 'Qwen/Qwen3-32B', apiKey: 'fixture', maxTokens: 2048, topK: 500,
        presencePenalty: 1, repetitionPenalty: 1.3, thinkingMode: 'enabled',
        additionalParameters: '{"thinking_budget":1024,"reasoning_effort":"max","thinking":{},"reasoning":{},"max_completion_tokens":55}' };
    const config = patch => buildAiRewriteGenerateRawConfig('JSON', { ...ai, ...patch }).custom_api;
    const json = { response_format: { type: 'json_object' } };
    const qwen = config();
    assert.equal(qwen.max_tokens, 2048);
    assert.equal(qwen.top_k, 100);
    assert.ok(qwen.custom_exclude_body.includes('presence_penalty'));
    assert.deepEqual(qwen.custom_include_body, { ...json, enable_thinking: true, thinking_budget: 1024 });
    assert.match(formatAiSamplingPreview(ai), /思考预算 1024/u);
    assert.deepEqual(config({ thinkingMode: 'none' }).custom_include_body, { ...json, enable_thinking: false });
    const glm = { model: 'Pro/zai-org/GLM-5.2', thinkingMode: 'max' };
    assert.deepEqual(config(glm).custom_include_body, { ...json, enable_thinking: true, reasoning_effort: 'max' });
    assert.deepEqual(config({ ...glm, excludedParameters: 'enable_thinking reasoning_effort' }).custom_include_body, json);
    assert.deepEqual(config({ model: 'deepseek-ai/DeepSeek-R1' }).custom_include_body, { thinking_budget: 1024 });
    assert.deepEqual(config({ model: 'Qwen/Qwen2.5-7B-Instruct', additionalParameters: '' }).custom_include_body, json);
    for (const budget of [1, 32769, 128.2]) {
        assert.throws(() => config({ additionalParameters: JSON.stringify({ thinking_budget: budget }) }), /128.*32768/);
    }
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

test('official API connections reject recognizable subscription credentials without retargeting existing custom connections', t => {
    installRewriteHost(t, { luker: true });
    for (const providerId of Object.keys(aiProviders).filter(id => id !== 'custom')) {
        const model = { gemini: 'gemini-flash', vertexai: 'gemini-flash', minimax: 'MiniMax-M4', moonshot: 'kimi-k3',
            bailian: 'qwen-plus', qwencloud: 'qwen-plus', zai: 'glm-5.4', xai: 'grok-4.6', volcengine: 'doubao-seed-2-0-pro-260215',
            openrouter: 'openrouter/auto', siliconflow: 'Qwen/Qwen3-32B' }[providerId] || 'model';
        for (const prefix of ['sk-sp-', 'sk-kimi-', 'sk-ant-oat01-', 'sk-cp-']) {
            if (prefix === 'sk-cp-' && providerId === 'minimax') continue;
            const apiKey = prefix + 'fixture';
            const ai = { providerId, model, apiKey, vertexProject: 'fixture-project' };
            assert.throws(() => buildAiRewriteGenerateRawConfig('P', ai), /API Key/, providerId);
            assert.equal(normalizeAiApiPresetEntry(ai).apiKey, '', providerId);
            const legacy = normalizeAiApiPresetEntry({ ...connection, apiKey });
            assert.equal(legacy.apiKey, apiKey);
            assert.equal(legacy.baseUrl, connection.baseUrl);
        }
    }
});

test('Bailian and QwenCloud retain their own regional keys, never mixing subscription or workspace hosts', t => {
    installRewriteHost(t, { luker: true });
    const ai = { providerId: 'bailian', model: 'qwen4-max', apiKey: 'fixture', enabled: true, maxTokens: 3000 };
    const cloud = { ...ai, providerId: 'qwencloud' };
    const workspace = 'https://llm-fixture.eu-central-1.maas.aliyuncs.com/compatible-mode/v1';
    const singapore = 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1';
    for (const [config, baseUrl] of [[ai, workspace], [ai, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'],
        [ai, 'https://dashscope-us.aliyuncs.com/compatible-mode/v1'], [cloud, singapore]]) {
        const preset = normalizeAiApiPresetEntry({ ...config, baseUrl: baseUrl + '/' });
        assert.equal(preset.baseUrl, baseUrl);
        const task = snapshotAiRewriteTaskSettings({}, preset).aiSettings;
        preset.baseUrl = 'https://fixture.invalid';
        const api = buildAiRewriteGenerateRawConfig('P', task).custom_api;
        assert.equal(api.apiurl, baseUrl);
        assert.equal(api.key, ai.apiKey);
        assert.equal(api.custom_include_body.max_completion_tokens, 3000);
        assert.ok(api.custom_exclude_body.includes('max_tokens'));
    }
    for (const config of [{ ...ai, baseUrl: singapore }, { ...cloud, baseUrl: workspace },
        { ...ai, baseUrl: 'https://coding.dashscope.aliyuncs.com/v1' },
        { ...ai, baseUrl: workspace.replace('llm-fixture', 'token-plan') },
        { ...ai, baseUrl: workspace.replace('aliyuncs.com', 'aliyuncs.com.example.org') },
        { ...ai, baseUrl: workspace.replace('llm-fixture', 'llm-fixture@other') },
        { ...ai, baseUrl: workspace.replace('eu-central-1', 'unknown') },
        { ...ai, apiKey: 'sk-sp-' + 'fixture' }, { ...cloud, apiKey: 'sk-sp-' + 'fixture' }]) {
        assert.equal(normalizeAiApiPresetEntry(config).apiKey, '');
        assert.ok(getAiConfigIssue(config));
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', config), /API Key/);
    }
    const plus = buildAiRewriteGenerateRawConfig('P', { ...ai, model: 'qwen-plus' }).custom_api;
    assert.equal(plus.max_tokens, 3000);
    assert.equal(plus.custom_include_body.max_completion_tokens, undefined);
    assert.deepEqual(normalizeAiModelOptions(['qwen-plus', 'qwen3-coder-plus', 'qwen3-embedding-8b', 'qwen-image', 'qwen3-tts-flash',
        'qwen3-reranker-4b', 'qwen-vl-max', 'qwen3-asr-flash', 'other'], 'bailian'), ['qwen-plus', 'qwen3-coder-plus', 'qwen-vl-max']);
});

test('Qwen auto matching preserves wire IDs, honors real effort levels, exclusions and conflicting thinking budgets', () => {
    const ai = { ...connection, providerId: 'custom', customProfile: 'auto', model: 'vendor/Qwen4-Max:fast',
        thinkingMode: 'high', additionalParameters: '{"thinking_budget":4000,"thinking":{},"enable_thinking":false}' };
    const build = patch => buildAiRewriteGenerateRawConfig('P', { ...ai, ...patch }).custom_api;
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
    const build = patch => buildAiRewriteGenerateRawConfig('P', { ...ai, ...patch }).custom_api;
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

test('MiniMax uses site-specific keys, shared plan addresses and US hosting constraints', () => {
    const plan = 'sk-cp-' + 'fixture';
    const ai = { providerId: 'minimax', model: 'MiniMax-M4', apiKey: plan };
    for (const baseUrl of ['https://api.minimax.cn/v1', 'https://api.minimax.io/v1']) {
        const preset = normalizeAiApiPresetEntry({ ...ai, baseUrl });
        assert.equal(preset.apiKey, plan);
        assert.equal(preset.jsonMode, 'prompt');
        assert.equal(buildAiRewriteGenerateRawConfig('P', preset).custom_api.apiurl, baseUrl);
    }
    const us = { ...ai, apiKey: 'fixture', baseUrl: 'https://api-us.minimax.io/v1' };
    assert.equal(buildAiRewriteGenerateRawConfig('P', us).custom_api.apiurl, us.baseUrl);
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...us, apiKey: plan }), /按量|API Key/);
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...us, model: 'MiniMax-M3' }), /M4/);
    assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, model: 'MiniMax-M4-Highspeed' }), /按量/);
    assert.equal(normalizeAiApiPresetEntry({ ...ai, baseUrl: 'https://api.minimax.io/v1/anthropic' }).apiKey, '');
    assert.deepEqual(normalizeAiModelOptions(['MiniMax-M4', 'MiniMax-Internal-Model', 'speech-02', 'MiniMax-M3'], 'minimax'),
        ['MiniMax-M4', 'MiniMax-M3']);
});

test('MiniMax preserves visible JSON via prompts, suppresses fixed sampling and separates M3 switches from effort', () => {
    const api = (model, thinkingMode, patch) => buildAiRewriteGenerateRawConfig('P', {
        providerId: 'minimax', apiKey: 'fixture', temperature: 0.2, repetitionPenalty: 1.1, maxTokens: 4200,
        additionalParameters: '{"thinking":{"type":"disabled"},"temperature":0.4,"reasoning_effort":"none","response_format":{}}',
        ...patch, model, thinkingMode,
    }).custom_api;
    const limit = { max_completion_tokens: 4200 };
    const m4 = api('MiniMax-M4', 'xhigh');
    const legacy = api('MiniMax-M2.7', 'default');
    assert.equal(legacy.max_tokens, 4200);
    assert.deepEqual(legacy.custom_include_body, { reasoning_split: true });
    assert.deepEqual(api('MiniMax-M2.5', 'default', { excludedParameters: 'reasoning_split' }).custom_include_body, {});
    assert.deepEqual(m4.custom_include_body, { ...limit, reasoning_effort: 'xhigh' });
    for (const field of ['max_tokens', 'temperature', 'top_k', 'top_p', 'presence_penalty', 'frequency_penalty', 'repetition_penalty', 'response_format']) {
        assert.ok(m4.custom_exclude_body.includes(field));
    }
    assert.deepEqual(api('MiniMax-M3.1-Flash', 'none').custom_include_body, limit);
    assert.deepEqual(api('MiniMax-M3', 'enabled').custom_include_body, { ...limit, thinking: { type: 'adaptive' } });
    assert.equal(snapshotAiRequestSettings(api('MiniMax-M3', 'enabled')).thinkingMode, 'enabled');
    assert.match(formatAiSamplingPreview({ providerId: 'minimax', model: 'MiniMax-M3', thinkingMode: 'enabled' }), /思考 开启/u);
    assert.deepEqual(api('MiniMax-M3', 'none').custom_include_body, { ...limit, thinking: { type: 'disabled' } });
    assert.deepEqual(api('MiniMax-M4', 'low', { excludedParameters: 'reasoning_effort max_completion_tokens' }).custom_include_body, {});
    const proxy = api('vendor/MiniMax-M4', 'high', { ...connection, providerId: 'custom', customProfile: 'auto', customTokenField: 'max_tokens' });
    assert.equal(proxy.apiurl, connection.baseUrl);
    assert.equal(proxy.max_tokens, 4200);
    assert.deepEqual(proxy.custom_include_body, { reasoning_effort: 'high' });
});

test('Moonshot pins platform sites and refuses Kimi Code credentials and incompatible models', () => {
    const ai = { providerId: 'moonshot', model: 'kimi-k3', apiKey: 'fixture' };
    for (const patch of [{ baseUrl: 'https://api.kimi.com/coding/v1' }, { apiKey: 'sk-kimi-' + 'fixture' },
        { baseUrl: 'https://api.moonshot.ai.example.org/v1' }]) {
        assert.equal(normalizeAiApiPresetEntry({ ...ai, ...patch }).apiKey, '');
        assert.throws(() => buildAiRewriteGenerateRawConfig('P', { ...ai, ...patch }), /API Key/);
    }
    assert.deepEqual(normalizeAiModelOptions(['kimi-k3', 'moonshot-v1-8k', 'kimi-for-coding', 'embedding', 'kimi-k2.7-code'], 'moonshot'),
        ['kimi-k3', 'moonshot-v1-8k', 'kimi-k2.7-code']);
});

test('Kimi K2 toggles and K3 effort respect fixed sampling, exclusions and custom proxy IDs', () => {
    const api = (model, thinkingMode, patch) => buildAiRewriteGenerateRawConfig('P', {
        providerId: 'moonshot', model, apiKey: 'fixture', temperature: 0.3, topP: 0.2, thinkingMode,
        additionalParameters: '{"temperature":0.7,"thinking":{"type":"disabled"},"reasoning_effort":"max","enable_thinking":false}',
        ...patch,
    }).custom_api;
    const json = { response_format: { type: 'json_object' } };
    for (const model of ['kimi-k2.5', 'kimi-k2.6']) {
        const cfg = api(model, 'enabled');
        assert.deepEqual(cfg.custom_include_body, { ...json, thinking: { type: 'enabled' } });
        for (const field of ['temperature', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty']) {
            assert.ok(cfg.custom_exclude_body.includes(field));
            assert.equal(cfg[field], undefined);
        }
    }
    assert.deepEqual(api('kimi-k2.7-code', 'none').custom_include_body, json);
    assert.deepEqual(api('kimi-k3.1-pro', 'low').custom_include_body, { ...json, reasoning_effort: 'low' });
    assert.deepEqual(api('kimi-k3', 'high', { excludedParameters: 'reasoning_effort' }).custom_include_body, json);
    assert.equal(normalizeAiApiPresetEntry({ providerId: 'moonshot', model: 'kimi-k3', thinkingMode: 'medium' }).thinkingMode, 'default');
    const proxy = api('alias/kimi-k3.2-flash', 'xhigh', { ...connection, providerId: 'custom', model: 'alias/kimi-k3.2-flash', customProfile: 'auto' });
    assert.equal(proxy.model, 'alias/kimi-k3.2-flash');
    assert.equal(proxy.apiurl, connection.baseUrl);
    assert.deepEqual(proxy.custom_include_body, { ...json, reasoning_effort: 'xhigh' });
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
