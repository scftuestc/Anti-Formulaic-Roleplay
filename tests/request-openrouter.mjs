import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAiRewriteGenerateRawConfig } from '../src/aiRewrite/generation.js';
import { formatAiSamplingPreview } from '../src/aiRewrite/samplingPreview.js';
import { snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { snapshotAiConnection } from '../src/aiRewrite/providers.js';
import { normalizeAiApiPresetEntry, isActiveAiApiPresetDirty } from '../src/aiRewrite/apiPresets.js';
import { ensureSettingsShape } from '../src/settings/migration.js';
import { bindLukerSettings, bindModelSettings } from './helpers/ai-settings.mjs';
import { installFakeHost, installRewriteHost } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { deferred } from './helpers/async.mjs';

const strict = 'vendor/model:free';
const plain = 'vendor/model';
const minimal = 'vendor/lite';
const data = [
    { id: strict, supported_parameters: ['temperature', 'reasoning', 'response_format', 'structured_outputs', 'max_tokens', 'private-field'],
        description: 'private-description', pricing: { prompt: 'private-price' }, context_length: 8192,
        top_provider: { max_completion_tokens: 1024, name: 'private-provider' } },
    { id: plain, supported_parameters: ['top_p', 'max_tokens', 'response_format'] },
    { id: minimal, supported_parameters: ['max_tokens'] },
    { id: 'vendor/vision-only', architecture: { output_modalities: ['image'] } },
    { id: 'vendor/sound', architecture: { input_modalities: ['audio'], output_modalities: ['text'] } },
    { id: 'vendor/text-embedding-3-small', supported_parameters: ['temperature'] },
];
const request = (ai, patch) => buildAiRewriteGenerateRawConfig('JSON', { ...ai, ...patch }, 'test', ['hit-7']).custom_api;
const preview = ai => formatAiSamplingPreview(ai, { includeAdjustments: true });

async function selectRouter(ui) {
    await ui.input('#blai-ai-provider', 'openrouter', 'change');
    ui.input('#blai-ai-api-key', 'fixture');
    assert.equal(await ui.refresh(), true);
}

test('Luker uses the existing isolated list response to adapt exact OpenRouter variants and drop unsupported fields', async t => {
    const { settings, ui, reads } = bindLukerSettings(t);
    const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ data }));
    await selectRouter(ui);
    assert.equal(reads(), 0);
    assert.equal(send.mock.callCount(), 1);
    const [url, options] = send.mock.calls[0].arguments;
    assert.equal(url, '/api/backends/chat-completions/status');
    assert.equal(JSON.parse(options.body).chat_completion_source, 'custom');
    const ai = settings.aiRewrite;
    assert.deepEqual(ai.modelOptions, [minimal, plain, strict]);
    assert.doesNotMatch(JSON.stringify(ai), /private-|vision-only|vendor\/sound/);
    const pick = id => ui.input('#blai-ai-model', id, 'change');
    pick(strict);
    ui.input('#blai-ai-thinking-mode', 'high', 'change');
    assert.match(ui.field('#blai-ai-sampling-preview').text, /严格/);
    const params = { topP: 0.4, topK: 8, temperature: 0.6, frequencyPenalty: 1, maxTokens: 2048,
        additionalParameters: '{"provider":{"sort":"price"},"top_k":9,"seed":3,"reasoning":{"exclude":true}}' };
    const api = request(ai, params);
    assert.equal(api.model, strict);
    assert.equal(api.temperature, 0.6);
    assert.equal(api.max_tokens, 2048);
    const extra = api.custom_include_body;
    assert.deepEqual(extra.provider, { sort: 'price' });
    assert.deepEqual(extra.reasoning, { effort: 'high', exclude: true });
    assert.deepEqual(extra.response_format.json_schema.schema.required, ['hit-7']);
    assert.equal(extra.response_format.json_schema.strict, true);
    for (const key of ['top_p', 'top_k', 'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'seed']) {
        assert.ok(api.custom_exclude_body.includes(key), key);
        assert.equal(api[key], undefined);
        assert.equal(extra[key], undefined);
    }
    assert.match(preview({ ...ai, ...params }), /8192.*1024.*超过/);
    assert.match(preview({ ...ai, ...params }), /实际.*端点/);
    assert.equal(request(ai, { jsonMode: 'prompt' }).custom_include_body.response_format, undefined);
    assert.equal(request(ai, { excludedParameters: 'response_format' }).custom_include_body.response_format, undefined);
    assert.equal(request(ai, { excludedParameters: 'structured_outputs' }).custom_include_body.response_format.type, 'json_object');
    assert.equal(request(ai, { additionalParameters: '{"response_format":{"type":"json_object"}}' }).custom_include_body.response_format.type, 'json_object');
    pick(plain);
    assert.deepEqual(ui.thinkingModes, ['default']);
    assert.equal(ui.field('.blai-ai-json-option').hidden, false);
    const limited = request(ai, { ...params, thinkingMode: 'high' });
    assert.equal(limited.custom_include_body.reasoning, undefined);
    assert.equal(limited.temperature, undefined);
    assert.equal(limited.top_p, 0.4);
    assert.equal(limited.custom_include_body.response_format.type, 'json_object');
    pick(minimal);
    assert.equal(ui.field('.blai-ai-json-option').hidden, true);
    assert.match(ui.field('#blai-ai-sampling-preview').text, /提示词约束/);
    assert.equal(request(ai).custom_include_body.response_format, undefined);
    assert.equal(send.mock.callCount(), 1);
});

test('stored OpenRouter lists discard foreign rows, arbitrary fields and invalid limits, without changing other profiles', () => {
    const ai = { providerId: 'openrouter', apiKey: 'fixture', model: strict, modelOptions: [strict],
        openRouterModels: { [strict]: { ...data[0], context_length: -1, top_provider: { max_completion_tokens: 'private-limit' } },
            [plain]: { supported_parameters: ['temperature'] } } };
    const saved = normalizeAiApiPresetEntry(ai);
    assert.deepEqual(Object.keys(saved.openRouterModels), [strict]);
    assert.doesNotMatch(JSON.stringify(saved), /private-|context_length|top_provider/);
    assert.equal(request(saved).custom_include_body.response_format.type, 'json_schema');
    const gateway = { ...ai, providerId: 'custom', customProfile: 'openrouter' };
    assert.equal(normalizeAiApiPresetEntry(gateway).openRouterModels, null);
    assert.equal(request(gateway).custom_include_body.response_format.type, 'json_object');
    assert.doesNotMatch(preview(gateway), /按模型列表|严格/);
});

test('helper metadata is isolated by preset, frozen connection and full model ID, and replaced on refresh', async t => {
    const { settings, host } = installFakeHost({ t });
    let entries = data;
    const getModelList = t.mock.fn(async () => entries);
    installRewriteHost(t, { hasHelper: true }, host, { getModelList });
    const send = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
    t.after(installGlobals({ prompt: () => 'router' }));
    const ui = bindModelSettings(t);
    await selectRouter(ui);
    ui.input('#blai-ai-model', strict, 'change');
    ui.input('#blai-ai-thinking-mode', 'high', 'change');
    await ui.click('#blai-ai-api-preset-new');
    const ai = settings.aiRewrite;
    const saved = ai.apiPresets.router;
    const task = snapshotAiRewriteTaskSettings({}, ai).aiSettings;
    const deep = snapshotAiConnection(ai);
    assert.equal(isActiveAiApiPresetDirty(ai), false);
    assert.doesNotMatch(JSON.stringify(task), /vendor\/lite|private-/);
    assert.doesNotMatch(JSON.stringify(saved), /private-/);
    entries = data.map(row => ({ ...row, supported_parameters: ['temperature'] }));
    assert.equal(await ui.refresh(), true);
    assert.equal(isActiveAiApiPresetDirty(ai), true);
    assert.equal(ai.thinkingMode, 'high');
    assert.equal(request(ai).custom_include_body.response_format, undefined);
    assert.deepEqual(ui.thinkingModes, ['default']);
    assert.match(ui.field('#blai-ai-sampling-preview').text, /提示词约束/);
    entries = [strict, plain, minimal];
    assert.equal(await ui.refresh(), true);
    assert.ok(ui.thinkingModes.includes('high'));
    assert.equal(request(ai).custom_include_body.response_format.type, 'json_object');
    for (const value of [task, deep, normalizeAiApiPresetEntry(saved)]) {
        assert.equal(request(value).custom_include_body.response_format.type, 'json_schema');
        assert.equal(request(value, { model: 'vendor/model:nitro' }).custom_include_body.response_format.type, 'json_object');
    }
    assert.equal(getModelList.mock.callCount(), 3);
    assert.equal(send.mock.callCount(), 0);
    ensureSettingsShape();
    assert.equal(request(settings.aiRewrite.apiPresets.router).custom_include_body.response_format.type, 'json_schema');
});

test('failed and late refreshes cannot replace capabilities, credential edits invalidate them, malformed metadata falls back', async t => {
    const { settings, ui } = bindLukerSettings(t);
    const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ data }));
    await selectRouter(ui);
    ui.input('#blai-ai-model', strict, 'change');
    const ai = settings.aiRewrite;
    send.mock.mockImplementationOnce(async () => new Response(null, { status: 401 }));
    assert.equal(await ui.refresh(), false);
    assert.equal(request(ai).custom_include_body.response_format.type, 'json_schema');
    const late = deferred();
    send.mock.mockImplementationOnce(() => late.promise);
    const refresh = ui.refresh();
    ui.input('#blai-ai-api-key', 'other');
    late.resolve(Response.json({ data }));
    assert.equal(await refresh, false);
    assert.deepEqual(ai.modelOptions, []);
    assert.equal(request(ai).custom_include_body.response_format.type, 'json_object');
    assert.doesNotMatch(ui.field('#blai-ai-sampling-preview').text, /严格/);
    for (const supported_parameters of [null, [], 'reasoning', [null, 'structured_outputs'], ['unknown']]) {
        send.mock.mockImplementationOnce(async () => Response.json({ data: [{ id: strict, supported_parameters }] }));
        assert.equal(await ui.refresh(), true);
        assert.equal(request(ai).custom_include_body.response_format.type, 'json_object');
        assert.ok(ui.thinkingModes.includes('high'));
    }
});
