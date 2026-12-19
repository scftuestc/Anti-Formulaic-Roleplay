import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { isLukerHost, getHostRuntimeLabel } from '../src/integrations/luker.js';
import { getAiRewriteTransport } from '../src/aiRewrite/generation.js';
import { requestAiModelListViaProxy } from '../src/aiRewrite/isolatedRequest.js';
import { bindAiSettingsEvents } from '../src/aiRewrite/settingsEvents.js';
import { snapshotAiCommunicationRequest } from '../src/aiRewrite/communicationMonitor.js';
import { applySavedChatIntegrity } from '../src/deepClean/apply/chat.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { deferred } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { installDocumentStub, installFakeHost, installRewriteHost, rewriteHosts } from './helpers/host.mjs';

test('Luker detection uses the host global without changing other hosts', () => {
    delete globalThis.Luker;
    assert.equal(isLukerHost(), false);
    assert.equal(getHostRuntimeLabel(), 'SillyTavern Web');
    globalThis.Luker = { getContext() {} };
    assert.equal(isLukerHost(), true);
    assert.equal(getHostRuntimeLabel(), 'Luker');
    delete globalThis.Luker;
});

test('Luker and rule-routed hosts use the native proxy; plain SillyTavern keeps TavernHelper', () => {
    delete globalThis.Luker;
    delete globalThis.CultivationRuleRouter;
    assert.equal(getAiRewriteTransport(), 'tavern-helper-custom-api');
    globalThis.Luker = { getContext() {} };
    assert.equal(getAiRewriteTransport(), 'sillytavern-chat-completions-proxy');
    delete globalThis.Luker;
    globalThis.CultivationRuleRouter = {};
    assert.equal(getAiRewriteTransport(), 'sillytavern-chat-completions-proxy');
    delete globalThis.CultivationRuleRouter;
});

function bindModelSettings(t) {
    t.after(installDocumentStub());
    const handlers = new Map();
    let state, title;
    const $ = target => ({
        length: 0,
        off() { return this; },
        on(type, selector, handler) {
            if (target === document) handlers.set(`${type}:${selector}`, handler);
            return this;
        },
        attr(key, value) {
            if (target === '#blai-ai-connection-status' && key === 'data-state') state = value;
            if (target === '#blai-ai-model-fetch' && key === 'title') title = value;
            return this;
        },
        is() { return false; },
        text() { return this; }, prop() { return this; },
        val() { return arguments.length ? this : target.value; },
        toggleClass() { return this; }, insertAfter() { return this; }, appendTo() { return this; },
    });
    t.after(installGlobals({ $, window: { matchMedia: () => ({ matches: true, addEventListener() {} }) } }));
    bindAiSettingsEvents();
    return {
        refresh() { return handlers.get('click:#blai-ai-model-fetch')({ preventDefault() {} }); },
        input(selector, value) { handlers.get(`input change:${selector}`).call({ value }); },
        get state() { return state; },
        get title() { return title; },
    };
}

for (const [name, environment] of rewriteHosts) {
    const { luker } = environment;
    test(`${name} refreshes models via ${luker ? 'the host' : 'TavernHelper'} while the prompt and model are edited`, async t => {
        const previous = { ...getAppContext() };
        t.after(() => initAppContext(previous));
        const { host, settings } = installFakeHost();
        const baseUrl = 'https://fixture.invalid/v1/';
        const apiKey = 'fixture-key';
        Object.assign(settings.aiRewrite, { enabled: true, baseUrl, apiKey, modelOptions: ['stale'] });
        const getModelList = t.mock.fn(async () => ['helper-model']);
        const reads = installRewriteHost(t, environment, host, { getModelList });
        const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'host-model' }] }));
        const ui = bindModelSettings(t);
        const refresh = ui.refresh();
        assert.equal(ui.state, 'checking');
        ui.input('#blai-ai-prompt', 'edited prompt');
        ui.input('#blai-ai-model-manual', 'manual-model');
        await refresh;
        assert.equal(ui.state, 'ok');
        assert.equal(settings.aiRewrite.promptTemplate, 'edited prompt');
        assert.equal(settings.aiRewrite.model, 'manual-model');
        assert.deepEqual(settings.aiRewrite.modelOptions, [luker ? 'host-model' : 'helper-model']);
        assert.match(ui.title, /manual-model/u);
        if (luker) {
            assert.equal(reads(), 0);
            assert.equal(fetch.mock.callCount(), 1);
            assert.equal(fetch.mock.calls[0].arguments[0], '/api/backends/chat-completions/status');
        } else {
            assert.equal(fetch.mock.callCount(), 0);
            assert.equal(getModelList.mock.callCount(), 1);
            assert.deepEqual(getModelList.mock.calls[0].arguments, [{ apiurl: baseUrl, key: apiKey }]);
        }
    });
}

test('a late Luker model list cannot overwrite a newer connection or its status', async t => {
    const previous = { ...getAppContext() };
    t.after(() => initAppContext(previous));
    const { host, settings } = installFakeHost();
    Object.assign(settings.aiRewrite, { enabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key' });
    installRewriteHost(t, { luker: true }, host);
    const first = deferred();
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'current' }] }));
    fetch.mock.mockImplementationOnce(() => first.promise);
    const ui = bindModelSettings(t);
    const olderRequest = ui.refresh();
    ui.input('#blai-ai-api-key', 'other-key');
    assert.equal(ui.state, 'idle');
    await ui.refresh();
    assert.deepEqual(settings.aiRewrite.modelOptions, ['current']);
    first.resolve(Response.json({ data: [{ id: 'stale' }, { id: 'other' }] }));
    await olderRequest;
    assert.deepEqual(settings.aiRewrite.modelOptions, ['current']);
    assert.equal(ui.state, 'ok');
    assert.match(ui.title, /1 个模型/u);

    const pending = ui.refresh();
    settings.aiRewrite = { ...settings.aiRewrite, baseUrl: 'https://other.invalid', modelOptions: [] };
    await pending;
    assert.equal(ui.state, 'idle');
    assert.deepEqual(settings.aiRewrite.modelOptions, []);
});

test('model proxy normalizes model IDs and sends custom authorization with host headers', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
        return Response.json({ data: [{ id: ' model-b ' }, { name: 'model-a' }, { id: 'model-b' }, {}, null] });
    });
    const models = await requestAiModelListViaProxy(
        { apiurl: 'https://fixture.invalid/v1/', key: 'fixture-key' },
        { getRequestHeaders: () => ({ 'X-Test': 'fixture-csrf' }) },
    );
    assert.deepEqual(models, ['model-a', 'model-b']);
    assert.equal(fetch.mock.callCount(), 1);
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, '/api/backends/chat-completions/status');
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-cache');
    assert.deepEqual(options.headers, { 'X-Test': 'fixture-csrf' });
    const body = JSON.parse(options.body);
    assert.equal(body.chat_completion_source, 'custom');
    assert.equal(body.custom_url, 'https://fixture.invalid/v1');
    assert.equal(JSON.parse(body.custom_include_headers).Authorization, 'Bearer fixture-key');
    assert.equal(Object.hasOwn(body, 'proxy_password'), false);
});

test('Luker model discovery rejects unsuccessful or malformed responses', async () => {
    const previousFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => new Response('', { status: 403 });
        await assert.rejects(requestAiModelListViaProxy({ apiurl: 'https://fixture.invalid/v1', key: 'fixture-key' }, { getRequestHeaders() { return {}; } }), /HTTP 403/u);
        globalThis.fetch = async () => Response.json({ data: 'invalid' });
        await assert.rejects(requestAiModelListViaProxy({ apiurl: 'https://fixture.invalid/v1', key: 'fixture-key' }, { getRequestHeaders() { return {}; } }), /模型列表格式/u);
        globalThis.fetch = async () => { throw new Error('Network failure fixture-key'); };
        await assert.rejects(requestAiModelListViaProxy({ apiurl: 'https://fixture.invalid/v1', key: 'fixture-key' }, { getRequestHeaders() { return {}; } }), /模型列表拉取失败/u);
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test('communication snapshots redact API keys and custom request headers', () => {
    const snapshot = snapshotAiCommunicationRequest({
        custom_api: { key: 'fixture-key', model: 'fixture-model' },
        custom_include_headers: JSON.stringify({ Authorization: 'Bearer fixture-key', 'X-Secret': 'fixture-key' }),
        ordered_prompts: [{ role: 'user', content: 'Neutral fixture' }],
    });
    assert.doesNotMatch(snapshot, /fixture-key/u);
    assert.match(snapshot, /\[REDACTED\]/u);
    assert.match(snapshot, /fixture-model/u);
});

test('saved chat integrity updates only the matching live character chat', () => {
    const context = {
        characters: [{ avatar: 'fixture.png' }],
        characterId: 0,
        chatId: 'fixture-chat',
        chat: [],
        chatMetadata: { integrity: 'old' },
    };
    assert.equal(applySavedChatIntegrity(context, 'fixture.png', 'fixture-chat', { ok: true, integrity: 'new' }), true);
    assert.equal(context.chatMetadata.integrity, 'new');
    assert.equal(applySavedChatIntegrity(context, 'other.png', 'fixture-chat', { ok: true, integrity: 'changed' }), false);
    assert.equal(context.chatMetadata.integrity, 'new');
    assert.equal(applySavedChatIntegrity(context, 'fixture.png', 'fixture-chat', { ok: false, integrity: 'rejected' }), false);
    assert.equal(context.chatMetadata.integrity, 'new');
});

test('TauriTavern adaptation is fully removed', () => {
    assert.equal(existsSync(new URL('../src/integrations/tauriTavern.js', import.meta.url)), false);
    for (const path of ['../index.js', '../src/aiRewrite/generation.js', '../src/chat/display.js', '../src/chat/persistence.js', '../src/diagnostics/view.js', '../README.md']) {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /TauriTavern|__TAURITAVERN__|data-tt-mobile-surface/u, path);
    }
});
