// Owns quiet rewrite routing, provider requests, model discovery and transport preflight.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installGlobals } from './helpers/globals.mjs';
import {
    installFakeHost, installRewriteHost, makeRewriteSettings, rewriteHosts, trackTavernHelperReads,
} from './helpers/host.mjs';
import {
    buildAiRewriteGenerateRawConfig, callAiRewriteGenerateRaw, requestAiRewrite,
} from '../src/aiRewrite/generation.js';
import { getDeepCleanAiTransportIssue } from '../src/deepClean/aiProcessing.js';
import { requestAiModelListViaProxy } from '../src/aiRewrite/isolatedRequest.js';
import { getAiCommunicationRecords } from '../src/aiRewrite/communicationMonitor.js';

const settings = makeRewriteSettings([], { streamingEnabled: true }).aiRewrite;

async function requestOnce(t, environment, transport, ai, response = { choices: [{ message: { content: '{}' } }] }) {
    const { host } = installFakeHost({ t });
    const generateRaw = t.mock.fn(async () => '{}');
    const reads = installRewriteHost(t, environment, host, { generateRaw, stopGenerationById() {} });
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(response));
    assert.equal(await requestAiRewrite('JSON', ai), '{}');

    const proxy = transport === 'proxy';
    assert.equal(fetch.mock.callCount(), proxy ? 1 : 0, 'proxy requests');
    assert.equal(generateRaw.mock.callCount(), proxy ? 0 : 1, 'helper requests');
    if (proxy) {
        assert.equal(reads(), 0, 'proxy must not inspect TavernHelper');
        const [url, options] = fetch.mock.calls[0].arguments;
        assert.equal(url, '/api/backends/chat-completions/generate');
        const body = JSON.parse(options.body);
        assert.equal(body.type, 'quiet');
        assert.equal(body.stream, true);
        assert.deepEqual(body.messages, [{ role: 'user', content: 'JSON' }]);
        return body;
    }
    const [config] = generateRaw.mock.calls[0].arguments;
    assert.equal(config.should_silence, true);
    assert.equal(config.should_stream, true);
    assert.match(config.generation_id, /^veridis-ai-rewrite-/);
    return config.custom_api;
}

const vertex = { ...settings, providerId: 'vertexai', model: 'publishers/google/models/gemini-2.5-flash',
    baseUrl: 'https://aiplatform.googleapis.com', vertexProject: 'fixture-project', vertexRegion: 'global' };

test('daily native truncation retains safe reasoning counts and JSON mode without the schema, partial text or thoughts', async t => {
    const { host } = installFakeHost({ t });
    installRewriteHost(t, { luker: true }, host);
    const send = t.mock.method(globalThis, 'fetch', async () => Response.json({
        usageMetadata: { candidatesTokenCount: 5, thoughtsTokenCount: 48 },
        candidates: [{ finishReason: 'MAX_TOKENS', content: {
            parts: [{ thought: true, text: 'private-thought' }, { text: 'private-partial' }],
        } }],
    }));
    const ai = { ...settings, providerId: 'gemini', baseUrl: '', model: 'gemini-2.5-flash', thinkingMode: 'default' };
    await assert.rejects(requestAiRewrite('JSON', ai, undefined, null, ['hit-39']));
    assert.equal(send.mock.callCount(), 1);
    const [record] = getAiCommunicationRecords();
    assert.equal(record.diagnostics.jsonMode, 'json_schema');
    assert.equal(record.diagnostics.reason, 'output_truncated');
    assert.equal(record.diagnostics.reasoningTokenCount, 48);
    assert.match(record.error.message, /正文被截断.*思考强度/);
    assert.doesNotMatch(JSON.stringify(record), /hit-39|responseJsonSchema|private-thought|private-partial/);
});

test('Vertex OAuth uses a project-scoped endpoint, Google model and explicit credentials on both hosts', async t => {
    const body = await requestOnce(t, { luker: true }, 'proxy', { ...vertex, thinkingMode: 'low' });
    assert.equal(body.chat_completion_source, 'openai');
    assert.equal(body.base_url, 'https://aiplatform.googleapis.com/v1/projects/fixture-project/locations/global/endpoints/openapi');
    assert.equal(body.proxy_password, vertex.apiKey);
    assert.equal(body.model, 'google/gemini-2.5-flash');
    assert.deepEqual(JSON.parse(body.custom_include_body), { response_format: { type: 'json_object' }, reasoning_effort: 'low' });
    assert.doesNotMatch(JSON.stringify(getAiCommunicationRecords()[0]), /fixture-project|fixture-key/);
    delete globalThis.Luker;
    const api = buildAiRewriteGenerateRawConfig('JSON', { ...vertex, vertexRegion: 'us-central1' }).custom_api;
    assert.equal(api.source, 'custom');
    assert.equal(api.apiurl, 'https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-project/locations/us-central1/endpoints/openapi');
    assert.equal(api.custom_include_headers.Authorization, 'Bearer ' + vertex.apiKey);
    assert.equal(api.model, body.model);
    assert.throws(() => buildAiRewriteGenerateRawConfig('JSON', { ...vertex, vertexAuth: 'express' }), /Luker/);
});

test('Vertex Express uses the Luker Gemini decoder and a plugin API key without host secret fallback', async t => {
    const ai = { ...vertex, vertexAuth: 'express', vertexProject: '', thinkingMode: 'none' };
    const body = await requestOnce(t, { luker: true }, 'proxy', ai, {
        candidates: [{ content: { parts: [{ thought: true, text: 'private' }, { text: '{}' }] }, finishReason: 'STOP' }],
    });
    assert.equal(body.chat_completion_source, 'vertexai');
    assert.equal(body.reverse_proxy, vertex.baseUrl);
    assert.deepEqual(JSON.parse(body.custom_include_body).generationConfig.thinkingConfig, { thinkingBudget: 0 });
    assert.equal(body.model, 'gemini-2.5-flash');
    assert.equal(body.responseMimeType, 'application/json');
    assert.equal(JSON.parse(body.custom_include_headers)['x-goog-api-key'], vertex.apiKey);
    assert.doesNotMatch(JSON.stringify(getAiCommunicationRecords()[0]), /fixture-key|private/);
});

test('Vertex discovery uses the OAuth publisher endpoint and rejects Express and address mismatches', async t => {
    const { host } = installFakeHost({ t });
    installRewriteHost(t, { luker: true }, host);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'gemini-2.5-flash' }] }));
    const connection = { ...vertex, apiurl: vertex.baseUrl, key: 'fixture', vertexRegion: 'europe-west4' };
    await assert.rejects(requestAiModelListViaProxy({ ...connection, vertexAuth: 'express' }, host));
    await assert.rejects(requestAiModelListViaProxy({ ...connection, apiurl: 'https://generativelanguage.googleapis.com' }, host));
    assert.deepEqual(await requestAiModelListViaProxy(connection, host), ['gemini-2.5-flash']);
    assert.equal(fetch.mock.callCount(), 1);
    const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    assert.equal(body.chat_completion_source, 'vertexai');
    assert.equal(body.reverse_proxy, 'https://europe-west4-aiplatform.googleapis.com');
    assert.equal(body.proxy_password, 'fixture');
});

const deepseek = { ...settings, providerId: 'deepseek', baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash', maxTokens: 2048, temperature: 0.3, topK: 25, topP: 0.7,
    frequencyPenalty: 0.6, presencePenalty: -1, repetitionPenalty: 1.2 };

test('Luker uses a quiet native DeepSeek request with plugin credentials and non-thinking JSON by default', async t => {
    const body = await requestOnce(t, { luker: true }, 'proxy', deepseek, {
        choices: [{ message: { content: '{}', reasoning_content: 'hidden' } }],
    });
    assert.equal(body.chat_completion_source, 'deepseek');
    assert.equal(body.base_url, deepseek.baseUrl);
    assert.equal(body.proxy_password, deepseek.apiKey);
    assert.equal(body.reasoning_effort, 'off');
    const { diagnostics } = getAiCommunicationRecords()[0];
    assert.equal(diagnostics.thinkingMode, 'off');
    assert.equal(diagnostics.jsonMode, 'json_object');
    assert.equal(body.temperature, 0.3);
    assert.equal(body.max_tokens, 2048);
    assert.deepEqual(JSON.parse(body.custom_include_body), { response_format: { type: 'json_object' } });
    for (const name of ['top_p', 'top_k', 'presence_penalty', 'frequency_penalty', 'custom_url', 'custom_include_headers']) {
        assert.equal(Object.hasOwn(body, name), false);
    }
});

for (const { environment, transport } of [
    { environment: { luker: true }, transport: 'proxy' }, { environment: { hasHelper: true }, transport: 'helper' },
]) {
    test(transport + ' request detail applies numeric overrides without exposing advanced fields or changing the transport', async t => {
        const ai = { ...settings, providerId: 'custom', temperature: 0.3, topP: 0.7, topK: 34, maxTokens: 1000,
            additionalParameters: '{"temperature":0.8,"max_tokens":44,"note":"private","top_k":"private"}', excludedParameters: 'top_p' };
        const sent = await requestOnce(t, environment, transport, ai);
        assert.equal(sent.temperature, 0.3);
        assert.equal(sent.max_tokens, 1000);
        const [record] = getAiCommunicationRecords();
        assert.doesNotMatch(record.requestJson, /private|fixture-key/);
        const payload = JSON.parse(record.requestJson);
        const detail = payload.custom_api ?? payload;
        assert.equal(detail.temperature, 0.8);
        assert.equal(detail.max_tokens, 44);
        assert.equal(detail.top_p, undefined);
        assert.equal(detail.top_k, undefined);
    });
}

test('ordinary failures retain effective JSON fallback and effort, without exposing advanced parameters', async t => {
    const { host } = installFakeHost({ t });
    installRewriteHost(t, { hasHelper: true }, host, {
        generateRaw: async () => { throw new Error('private failure'); }, stopGenerationById() {},
    });
    const ai = { ...settings, providerId: 'zai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.2',
        jsonMode: 'json_object', additionalParameters: '{"reasoning_effort":"low","note":"private-value"}' };
    await assert.rejects(requestAiRewrite('JSON', ai));
    const [record] = getAiCommunicationRecords();
    assert.equal(record.status, 'failed');
    assert.equal(record.diagnostics.jsonMode, 'prompt');
    assert.equal(record.diagnostics.thinkingMode, 'high');
    assert.doesNotMatch(JSON.stringify(record), /private|fixture-key/u);
});

test('DeepSeek thinking and prompt JSON controls override conflicting advanced parameters in both host paths', async t => {
    const { host } = installFakeHost({ t });
    const ai = { ...deepseek, jsonMode: 'prompt', thinkingMode: 'low',
        excludedParameters: 'thinking,reasoning_effort,max_tokens',
        additionalParameters: JSON.stringify({ model: 'other', messages: [], thinking: { type: 'disabled' },
            reasoning_effort: 'high', response_format: {}, temperature: 2, top_k: 2, repetition_penalty: 1.1,
            logprobs: true, seed: 7 }) };
    const generateRaw = t.mock.fn(async () => '{}');
    const reads = installRewriteHost(t, { hasHelper: true }, host, { generateRaw, stopGenerationById() {} });
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content: '{}' } }] }));
    await requestAiRewrite('JSON', ai);
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(generateRaw.mock.callCount(), 1);
    const helperReads = reads();
    const api = generateRaw.mock.calls[0].arguments[0].custom_api;
    assert.equal(api.source, 'custom');
    assert.equal(api.key, ai.apiKey);
    assert.equal(api.temperature, undefined);
    assert.deepEqual(api.custom_include_body, { seed: 7, thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    assert.ok(api.custom_exclude_body.includes('max_tokens'));
    assert.ok(!api.custom_exclude_body.includes('thinking'));
    globalThis.CultivationRuleRouter = {};
    await requestAiRewrite('JSON', ai);
    assert.equal(fetch.mock.callCount(), 1);
    const custom = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    assert.equal(custom.chat_completion_source, 'custom');
    assert.equal(custom.proxy_password, undefined);
    assert.deepEqual(JSON.parse(custom.custom_include_body), api.custom_include_body);
    globalThis.Luker = { getContext: () => host };
    for (const [index, thinkingMode] of ['low', 'high', 'max'].entries()) {
        await requestAiRewrite('JSON', { ...ai, thinkingMode });
        assert.equal(fetch.mock.callCount(), index + 2);
        const native = JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
        assert.equal(native.reasoning_effort, thinkingMode);
        assert.equal(native.temperature, undefined);
        assert.equal(native.max_tokens, undefined);
        assert.equal(native.top_p, 0.95);
        assert.deepEqual(JSON.parse(native.custom_include_body), { seed: 7 });
    }
    assert.equal(generateRaw.mock.callCount(), 1);
    assert.equal(reads(), helperReads);
});

test('OpenAI uses the Luker native key and a single completion budget without inheriting helper parameters', async t => {
    const ai = { ...settings, providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'o3-mini',
        thinkingMode: 'low', maxTokens: 512, topK: 12, additionalParameters: '{"top_p":0.9,"repetition_penalty":1.1}' };
    const body = await requestOnce(t, { luker: true }, 'proxy', ai);
    assert.equal(body.chat_completion_source, 'openai');
    assert.equal(body.proxy_password, ai.apiKey);
    assert.equal(body.base_url, ai.baseUrl);
    assert.equal(body.max_completion_tokens, 512);
    assert.deepEqual(JSON.parse(body.custom_include_body), { response_format: { type: 'json_object' }, reasoning_effort: 'low' });
    for (const key of ['max_tokens', 'top_p', 'top_k', 'temperature', 'custom_url', 'custom_include_headers']) {
        assert.equal(Object.hasOwn(body, key), false);
    }
});

test('native Moonshot blocks host-generated thinking fields even when a stale advanced override was dropped', async t => {
    const ai = { ...settings, providerId: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k2.7-code',
        additionalParameters: '{"thinking":{"type":"disabled"},"reasoning_effort":"none"}' };
    const body = await requestOnce(t, { luker: true }, 'proxy', ai);
    assert.deepEqual(JSON.parse(body.custom_include_body), { response_format: { type: 'json_object' } });
    const excluded = JSON.parse(body.custom_exclude_body);
    assert.ok(excluded.includes('thinking'));
    assert.ok(excluded.includes('reasoning_effort'));
});

test('Luker model discovery pins compatible sites, refuses mismatched addresses and never sends plan keys to Bailian', async t => {
    const { host } = installFakeHost({ t });
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'fixture-model' }] }));
    const apiurl = 'https://llm-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
    const connection = { providerId: 'bailian', apiurl, key: 'fixture' };
    await assert.rejects(requestAiModelListViaProxy({ ...connection, key: 'sk-sp-' + 'fixture' }, host));
    await assert.rejects(requestAiModelListViaProxy({ ...connection, providerId: 'qwencloud' }, host));
    assert.equal(fetch.mock.callCount(), 0);
    await requestAiModelListViaProxy(connection, host);
    const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    assert.equal(body.chat_completion_source, 'custom');
    assert.equal(body.custom_url, apiurl);
    assert.equal(JSON.parse(body.custom_include_headers).Authorization, 'Bearer fixture');
});

test('GLM discovery uses the selected compatible status URL and stops before dispatch on unsupported sites', async t => {
    const { host, settings: live } = installFakeHost({ t });
    installRewriteHost(t, { luker: true }, host);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'glm-5.4' }] }));
    const connection = { providerId: 'zai', key: 'fixture' };
    Object.assign(live.aiRewrite, { ...settings, providerId: 'zai', baseUrl: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.2' });
    assert.match(await getDeepCleanAiTransportIssue(), /SillyTavern/);
    await assert.rejects(requestAiRewrite('JSON', live.aiRewrite), /SillyTavern/);
    for (const apiurl of ['https://api.z.ai/api/coding/paas/v4/', 'https://fixture.invalid/v4']) {
        await assert.rejects(requestAiModelListViaProxy({ ...connection, apiurl }, host));
    }
    assert.equal(fetch.mock.callCount(), 0);
    const apiurl = 'https://api.z.ai/api/paas/v4';
    assert.deepEqual(await requestAiModelListViaProxy({ ...connection, apiurl }, host), ['glm-5.4']);
    const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    assert.equal(body.chat_completion_source, 'custom');
    assert.equal(body.custom_url, apiurl);
    assert.equal(JSON.parse(body.custom_include_headers).Authorization, 'Bearer fixture');
});

test('compatible discovery pins provider addresses with explicit authorization instead of host provider keys', async t => {
    const { host } = installFakeHost({ t });
    installRewriteHost(t, { luker: true }, host);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));
    for (const [providerId, apiurl] of [
        ['volcengine', 'https://ark.cn-beijing.volces.com/api/v3'],
        ['openrouter', 'https://openrouter.ai/api/v1'],
        ['siliconflow', 'https://api.siliconflow.cn/v1'],
        ['siliconflow', 'https://api.siliconflow.com/v1'],
    ]) {
        const connection = { providerId, key: ' fixture ', apiurl };
        const before = fetch.mock.callCount();
        await assert.rejects(requestAiModelListViaProxy({ ...connection, apiurl: 'https://other.invalid' }, host));
        assert.equal(fetch.mock.callCount(), before);
        await requestAiModelListViaProxy(connection, host);
        const [path, options] = fetch.mock.calls.at(-1).arguments;
        assert.equal(path, '/api/backends/chat-completions/status');
        assert.deepEqual(JSON.parse(options.body), { chat_completion_source: 'custom', custom_url: apiurl,
            custom_include_headers: JSON.stringify({ Authorization: 'Bearer fixture' }) });
    }
});

test('official model discovery uses only the Luker status endpoint and each native provider source', async t => {
    const { host } = installFakeHost({ t });
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'fixture-model' }] }));
    for (const [providerId, source, apiurl] of [
        ['deepseek', 'deepseek', 'https://api.deepseek.com'],
        ['openai', 'openai', 'https://api.openai.com/v1'],
        ['gemini', 'makersuite', 'https://generativelanguage.googleapis.com'],
        ['anthropic', 'claude', 'https://api.anthropic.com/v1'],
        ['xai', 'xai', 'https://api.grok.com/v1'],
    ]) {
        const ids = await requestAiModelListViaProxy({ providerId, apiurl, key: ' fixture ' }, host);
        assert.deepEqual(ids, ['fixture-model']);
        const [path, options] = fetch.mock.calls.at(-1).arguments;
        assert.equal(path, '/api/backends/chat-completions/status');
        assert.deepEqual(JSON.parse(options.body), {
            chat_completion_source: source, base_url: apiurl, proxy_password: 'fixture',
        });
    }
    assert.equal(fetch.mock.callCount(), 5);
});

test('template discovery never falls back to host credentials, sends to a changed domain or accepts a bypass', async t => {
    const { host } = installFakeHost({ t });
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: true, bypass: true, data: [] }));
    const connection = { providerId: 'deepseek', apiurl: 'https://api.deepseek.com', key: 'fixture' };
    await assert.rejects(requestAiModelListViaProxy({ ...connection, key: ' ' }, host));
    await assert.rejects(requestAiModelListViaProxy({ ...connection, apiurl: 'https://fixture.invalid' }, host));
    assert.equal(fetch.mock.callCount(), 0);
    await assert.rejects(requestAiModelListViaProxy(connection, host));
    assert.equal(fetch.mock.callCount(), 1);
});

test('unknown transports fail without inspecting TavernHelper', async t => {
    const reads = trackTavernHelperReads(t);
    await assert.rejects(
        callAiRewriteGenerateRaw(buildAiRewriteGenerateRawConfig('fixture', {}, ''), null, 'unknown-transport'),
        /未知 AI 改写传输方式/u,
    );
    assert.equal(reads(), 0);
});

for (const [name, environment, transport] of rewriteHosts) {
    for (const [providerId, source, model, baseUrl, thinkingMode, expected] of [
        ['moonshot', 'moonshot', 'kimi-k2.6', 'https://api.moonshot.ai/v1', 'none', { thinking: { type: 'disabled' } }],
        ['zai', 'zai', 'glm-5.4', 'https://open.bigmodel.cn/api/paas/v4', 'low', { reasoning_effort: 'low' }],
        ['xai', 'xai', 'grok-4.6', 'https://api.x.ai/v1', 'xhigh', { reasoning_effort: 'xhigh' }],
        ['openrouter', 'custom', 'openai/gpt-5.4:nitro', 'https://openrouter.ai/api/v1', 'medium', { reasoning: { effort: 'medium' } }],
        ['siliconflow', 'custom', 'deepseek-ai/DeepSeek-V4-Flash', 'https://api.siliconflow.com/v1', 'high',
            { enable_thinking: true, reasoning_effort: 'high' }],
        ['volcengine', 'custom', 'doubao-seed-2-0-pro-260215', 'https://ark.cn-beijing.volces.com/api/v3', 'none',
            { thinking: { type: 'disabled' } }],
        ['minimax', 'custom', 'MiniMax-M4', 'https://api.minimax.io/v1', 'medium', { reasoning_effort: 'medium', max_completion_tokens: 2048 }],
        ['bailian', 'custom', 'qwen-plus', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'none', { enable_thinking: false }],
        ['qwencloud', 'custom', 'qwen4-max', 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1', 'xhigh',
            { enable_thinking: true, reasoning_effort: 'xhigh', max_completion_tokens: 2048 }],
    ]) {
        test(`${name} uses the selected ${providerId} site for isolated Chat Completions`, async t => {
            const ai = { ...settings, providerId, model, baseUrl, thinkingMode, jsonMode: 'prompt', maxTokens: 2048 };
            const api = await requestOnce(t, environment, transport, ai, {
                choices: [{ message: { content: '{}', reasoning_content: 'private' }, finish_reason: 'stop' }],
            });
            const proxy = transport === 'proxy';
            const native = environment.luker && source !== 'custom';
            assert.equal(proxy ? api.chat_completion_source : api.source, native ? source : 'custom');
            assert.equal(proxy ? api.base_url ?? api.custom_url : api.apiurl, baseUrl);
            if (native) assert.equal(api.proxy_password, ai.apiKey);
            else assert.deepEqual(proxy ? JSON.parse(api.custom_include_headers) : api.custom_include_headers, { Authorization: 'Bearer ' + ai.apiKey });
            assert.equal(api.model, model);
            assert.deepEqual(proxy ? JSON.parse(api.custom_include_body) : api.custom_include_body, expected);
            assert.doesNotMatch(JSON.stringify(getAiCommunicationRecords()[0]), /fixture-key|private|aliyuncs|moonshot\.|minimax\./u);
        });
    }

    test(`${name} keeps custom credentials and the wire model when matching parameter profiles`, async t => {
        const ai = { ...settings, providerId: 'custom', customProfile: 'auto', model: 'alias/deepseek-v4-pro',
            baseUrl: 'https://fixture.invalid/v1', thinkingMode: 'low', jsonMode: 'prompt', temperature: 0.5,
            customTokenField: 'max_completion_tokens', maxTokens: 2048,
            additionalParameters: '{"model":"different","n":3,"thinking":{"type":"disabled"}}' };
        const api = await requestOnce(t, environment, transport, ai);
        const proxy = transport === 'proxy';
        assert.equal(proxy ? api.chat_completion_source : api.source, 'custom');
        assert.equal(proxy ? api.custom_url : api.apiurl, ai.baseUrl);
        assert.equal(proxy ? JSON.parse(api.custom_include_headers).Authorization : 'Bearer ' + api.key, 'Bearer ' + ai.apiKey);
        assert.equal(api.model, ai.model);
        assert.equal(api.temperature, undefined);
        assert.ok((proxy ? JSON.parse(api.custom_exclude_body) : api.custom_exclude_body).includes('max_tokens'));
        assert.deepEqual(proxy ? JSON.parse(api.custom_include_body) : api.custom_include_body,
            { thinking: { type: 'enabled' }, reasoning_effort: 'low', max_completion_tokens: 2048 });
    });

    for (const [providerId, source, model, baseUrl, compatibleUrl, response] of [
        ['gemini', 'makersuite', 'gemini-2.5-flash', 'https://generativelanguage.googleapis.com',
            'https://generativelanguage.googleapis.com/v1beta/openai',
            { candidates: [{ index: 1, content: { parts: [{ text: 'other' }] } },
                { index: 0, content: { parts: [{ thought: true, text: 'private' }, { text: '{' }, { text: '}' }] }, finishReason: 'STOP' }] }],
        ['anthropic', 'claude', 'claude-sonnet-4-5', 'https://api.anthropic.com/v1', 'https://api.anthropic.com/v1',
            { type: 'message', content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: '{}' }], stop_reason: 'end_turn' }],
    ]) {
        test(`${name} uses ${providerId} for quiet generation with isolated credentials and text only`, async t => {
            const ai = { ...settings, providerId, baseUrl, model: providerId === 'gemini' ? 'models/' + model : model,
                topK: 7, temperature: 0.4, topP: 0.7, frequencyPenalty: 1.5, repetitionPenalty: 1.2,
                additionalParameters: '{"model":"other","contents":[],"messages":[],"max_completion_tokens":1,"presence_penalty":1,"n":3}' };
            const request = await requestOnce(t, environment, transport, ai, environment.luker ? response : undefined);
            const record = getAiCommunicationRecords()[0];
            assert.doesNotMatch(JSON.stringify(record), /fixture-key|private/);
            let extra;
            if (transport === 'proxy') {
                const body = request;
                assert.equal(body.model, model);
                assert.equal(body.chat_completion_source, environment.luker ? source : 'custom');
                if (environment.luker) {
                    assert.equal(body.base_url, baseUrl);
                    assert.equal(body.proxy_password, ai.apiKey);
                    assert.equal(body.custom_url, undefined);
                    assert.equal(body.custom_include_headers, undefined);
                } else {
                    assert.equal(body.custom_url, compatibleUrl);
                    assert.deepEqual(JSON.parse(body.custom_include_headers), { Authorization: 'Bearer ' + ai.apiKey });
                }
                if (providerId === 'anthropic') {
                    assert.equal(body.max_tokens, 4096);
                    assert.equal(body.top_p, undefined);
                } else if (environment.luker) {
                    assert.equal(body.responseMimeType, 'application/json');
                    assert.equal(body.top_k, 7);
                }
                assert.equal(body.frequency_penalty, undefined);
                extra = JSON.parse(body.custom_include_body);
            } else {
                const api = request;
                assert.equal(api.source, 'custom');
                assert.equal(api.model, model);
                assert.equal(api.apiurl, compatibleUrl);
                assert.equal(api.key, ai.apiKey);
                assert.ok(api.custom_exclude_body.includes('top_k'));
                if (providerId === 'anthropic') {
                    assert.equal(api.max_tokens, 4096);
                    assert.ok(api.custom_exclude_body.includes('response_format'));
                }
                extra = api.custom_include_body;
            }
            assert.deepEqual(extra, providerId === 'gemini' && !environment.luker ? { response_format: { type: 'json_object' } } : {});
        });
    }

    test(`${name} sends quiet rewrites via ${transport}`, async t => {
        const api = await requestOnce(t, environment, transport, settings);
        assert.equal(api.model, settings.model);
    });
}

test('Deep Clean transport preflight requires generation and cancellation on plain SillyTavern', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    t.after(installGlobals({ Luker: undefined, TavernHelper: { generateRaw() {} } }));
    const missing = getDeepCleanAiTransportIssue();
    t.mock.timers.tick(2000);
    assert.match(await missing, /stopGenerationById/u);
    globalThis.TavernHelper.stopGenerationById = () => {};
    assert.equal(await getDeepCleanAiTransportIssue(), null);
    globalThis.Luker = { getContext() {} };
    delete globalThis.TavernHelper;
    assert.equal(await getDeepCleanAiTransportIssue(), null);
});
