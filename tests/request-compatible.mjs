import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { formatAiSamplingPreview } from '../src/aiRewrite/samplingPreview.js';
import { installRewriteHost } from './helpers/host.mjs';
import { getAiConfigIssue, snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { normalizeAiApiPresetEntry, normalizeAiModelOptions } from '../src/aiRewrite/apiPresets.js';
import { snapshotAiRequestSettings } from '../src/diagnostics/fields.js';
import { connection, requestFor } from './helpers/request-options.mjs';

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
    assert.match(formatAiSamplingPreview({ ...direct, additionalParameters, excludedParameters: 'reasoning_effort' }), /思考 未指定$/u);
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
    const config = requestFor(ai);
    const api = config({ thinkingMode: 'xhigh' });
    assert.equal(api.apiurl, 'https://openrouter.ai/api/v1');
    assert.equal(api.model, ai.model);
    assert.equal(api.max_tokens, 2048);
    assert.deepEqual(api.custom_include_body, { response_format: { type: 'json_object' }, reasoning: { effort: 'xhigh', exclude: true } });
    assert.equal(snapshotAiRequestSettings(api).thinkingMode, 'xhigh');
    assert.equal(config({ thinkingMode: 'none' }).custom_include_body.reasoning.effort, 'none');
    assert.equal(config({ thinkingMode: 'default' }).custom_include_body.reasoning.max_tokens, 512);
    assert.match(formatAiSamplingPreview(ai), /思考 开启 · 思考预算 512/u);
    assert.match(formatAiSamplingPreview({ ...ai, additionalParameters: '{"reasoning":{"enabled":false}}' }), /思考 关闭/u);
    assert.doesNotMatch(formatAiSamplingPreview({ ...ai, thinkingMode: 'max' }), /思考预算/u);
    assert.equal(config({ thinkingMode: 'low', excludedParameters: 'reasoning' }).custom_include_body.reasoning, undefined);
    const explained = patch => formatAiSamplingPreview({ ...ai, ...patch }, { includeAdjustments: true });
    assert.match(explained({ thinkingMode: 'low', excludedParameters: 'reasoning' }), /已排除.*思考/u);
    assert.match(explained({ thinkingMode: 'max' }), /思考强度.*覆盖.*预算/u);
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
    const config = requestFor(ai, 'JSON');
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
