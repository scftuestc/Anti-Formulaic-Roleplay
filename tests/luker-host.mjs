import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { isLukerHost, getHostRuntimeLabel } from '../src/integrations/luker.js';
import { getAiRewriteTransport } from '../src/aiRewrite/generation.js';
import { requestAiModelListViaProxy } from '../src/aiRewrite/isolatedRequest.js';
import { snapshotAiCommunicationRequest } from '../src/aiRewrite/communicationMonitor.js';
import { applySavedChatIntegrity } from '../src/deepClean/apply/chat.js';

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

test('Luker model discovery uses custom host routing without TavernHelper', async () => {
    const previous = { fetch: globalThis.fetch, helper: globalThis.TavernHelper };
    delete globalThis.TavernHelper;
    const requests = [];
    globalThis.fetch = async (url, options) => {
        requests.push({ url, options });
        return Response.json({ data: [{ id: ' model-b ' }, { name: 'model-a' }, { id: 'model-b' }, {}, null] });
    };
    try {
        const models = await requestAiModelListViaProxy(
            { apiurl: 'https://fixture.invalid/v1/', key: 'fixture-key' },
            { getRequestHeaders: () => ({ 'X-Test': 'fixture-csrf' }) },
        );
        assert.deepEqual(models, ['model-a', 'model-b']);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].url, '/api/backends/chat-completions/status');
        assert.equal(requests[0].options.method, 'POST');
        assert.equal(requests[0].options.cache, 'no-cache');
        assert.deepEqual(requests[0].options.headers, { 'X-Test': 'fixture-csrf' });
        const body = JSON.parse(requests[0].options.body);
        assert.equal(body.chat_completion_source, 'custom');
        assert.equal(body.custom_url, 'https://fixture.invalid/v1');
        assert.equal(JSON.parse(body.custom_include_headers).Authorization, 'Bearer fixture-key');
        assert.equal(Object.hasOwn(body, 'proxy_password'), false);
    } finally {
        globalThis.fetch = previous.fetch;
        if (previous.helper === undefined) delete globalThis.TavernHelper;
        else globalThis.TavernHelper = previous.helper;
    }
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
