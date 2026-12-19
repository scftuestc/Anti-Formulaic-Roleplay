import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { deferred } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import {
    installFakeHost, installHostEvents, installRewriteHost, makeRewriteSettings, rewriteHosts, trackTavernHelperReads,
} from './helpers/host.mjs';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { buildAiRewriteGenerateRawConfig, callAiRewriteGenerateRaw, requestAiRewrite } from '../src/aiRewrite/generation.js';
import { executeDeepCleanAiRequests, getDeepCleanAiTransportIssue } from '../src/deepClean/aiProcessing.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { requestDeepCleanStop } from '../src/deepClean/lifecycle.js';
import { requestAiModelListViaProxy } from '../src/aiRewrite/isolatedRequest.js';

const settings = makeRewriteSettings([], { streamingEnabled: true }).aiRewrite;

test('official model discovery uses only the Luker status endpoint and each native provider source', async t => {
    const { host } = installFakeHost();
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'fixture-model' }] }));
    for (const [providerId, source, apiurl] of [
        ['deepseek', 'deepseek', 'https://api.deepseek.com'],
        ['openai', 'openai', 'https://api.openai.com/v1'],
        ['gemini', 'makersuite', 'https://generativelanguage.googleapis.com'],
        ['anthropic', 'claude', 'https://api.anthropic.com/v1'],
    ]) {
        const ids = await requestAiModelListViaProxy({ providerId, apiurl, key: ' fixture ' }, host);
        assert.deepEqual(ids, ['fixture-model']);
        const [path, options] = fetch.mock.calls.at(-1).arguments;
        assert.equal(path, '/api/backends/chat-completions/status');
        assert.deepEqual(JSON.parse(options.body), {
            chat_completion_source: source, base_url: apiurl, proxy_password: 'fixture',
        });
    }
    assert.equal(fetch.mock.callCount(), 4);
});

test('template discovery never falls back to host credentials, sends to a changed domain or accepts a bypass', async t => {
    const { host } = installFakeHost();
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: true, bypass: true, data: [] }));
    const connection = { providerId: 'deepseek', apiurl: 'https://api.deepseek.com', key: 'fixture' };
    await assert.rejects(requestAiModelListViaProxy({ ...connection, key: ' ' }, host));
    await assert.rejects(requestAiModelListViaProxy({ ...connection, apiurl: 'https://fixture.invalid' }, host));
    assert.equal(fetch.mock.callCount(), 0);
    await assert.rejects(requestAiModelListViaProxy(connection, host));
    assert.equal(fetch.mock.callCount(), 1);
});

test('proxy does not inspect or stop TavernHelper generations', async t => {
    installFakeHost();
    t.after(installGlobals({ CultivationRuleRouter: {} }));
    const reads = trackTavernHelperReads(t, { generateRaw() {}, stopGenerationById() {} });
    const controller = new AbortController();
    const fetch = t.mock.method(globalThis, 'fetch', (_url, options) =>
        new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        }));
    const pending = callAiRewriteGenerateRaw(
        buildAiRewriteGenerateRawConfig('fixture', {}, 'fixture-generation'),
        controller.signal,
    );
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(reads(), 0);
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
    test(`${name} sends quiet rewrites via ${transport}`, async t => {
        const { host } = installFakeHost();
        const helper = { generateRaw: t.mock.fn(async () => '{}'), stopGenerationById() {} };
        const reads = installRewriteHost(t, environment, host, helper);
        const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content: '{}' } }] }));
        assert.equal(await requestAiRewrite('P', settings), '{}');
        if (transport === 'proxy') {
            assert.equal(fetch.mock.callCount(), 1);
            assert.equal(JSON.parse(fetch.mock.calls[0].arguments[1].body).type, 'quiet');
            assert.equal(reads(), 0);
        } else {
            assert.equal(fetch.mock.callCount(), 0);
            assert.equal(helper.generateRaw.mock.callCount(), 1);
            const [config] = helper.generateRaw.mock.calls[0].arguments;
            assert.equal(config.should_stream, true);
            assert.equal(config.should_silence, true);
        }
    });

    test(`${name} stops only the active Deep Clean request and leaves the main stream running`, async t => {
        const { host } = installFakeHost();
        const events = installHostEvents(t, ['GENERATION_STARTED', 'GENERATION_STOPPED', 'GENERATION_ENDED']);
        const stopped = [];
        let requests = 0, config, signal, body;
        const pendingReply = deferred();
        const helper = {
            generateRaw(request) {
                requests++;
                config = request;
                return pendingReply.promise;
            },
            stopGenerationById(id) {
                stopped.push(id);
                events.emit('GENERATION_STOPPED', id);
            },
        };
        t.mock.method(globalThis, 'fetch', (_url, options) => {
            requests++;
            signal = options.signal;
            body = JSON.parse(options.body);
            return pendingReply.promise;
        });
        const reads = installRewriteHost(t, environment, host, helper);
        bindHostLifecycleEvents();
        events.emit('GENERATION_STARTED', 'normal', {}, false);
        const session = generationLifecycle.getActive();
        assert.ok(session);
        assert.equal(streamingRuntimeState.isStreamingGeneration, true);
        const previousState = { ...deepCleanRuntimeState };
        t.after(() => {
            generationLifecycle.cancelActive('test-reset');
            streamingRuntimeState.isStreamingGeneration = false;
            Object.assign(deepCleanRuntimeState, previousState);
        });

        assert.equal(await getDeepCleanAiTransportIssue(), null);
        const run = {
            input: { preset: { aiRewrite: {} }, aiConnection: { ...settings, streamingEnabled: false }, processingSemantics: {} },
            contentItems: [], programProposedResults: [],
            aiRequestPlan: { requests: [{ requestItems: [] }, { requestItems: [] }] },
        };
        deepCleanRuntimeState.deepCleanPhase = 'batch-processing';
        deepCleanRuntimeState.deepCleanSelection = { run };
        const pending = executeDeepCleanAiRequests(run);
        await settle();
        assert.equal(requestDeepCleanStop(), 'stopped');
        // A late response must not start the next request.
        pendingReply.resolve(transport === 'proxy' ? Response.json({ choices: [{ message: { content: '{}' } }] }) : '{}');
        const result = await pending;
        assert.equal(requests, 1);
        if (transport === 'proxy') {
            assert.equal(reads(), 0);
            assert.equal(body.type, 'quiet');
            assert.equal(signal.aborted, true);
            assert.deepEqual(stopped, []);
        } else {
            assert.equal(signal, undefined);
            assert.equal(config.should_silence, true);
            assert.match(config.generation_id, /^veridis-deep-clean-./u);
            assert.deepEqual(stopped, [config.generation_id]);
        }
        assert.equal(result.stopped, true);
        assert.deepEqual(result.aiFailedRequestIndexes, []);
        assert.deepEqual(result.aiProposedResults, []);
        assert.equal(generationLifecycle.getActive(), session);
        assert.equal(streamingRuntimeState.isStreamingGeneration, true);
        events.emit('GENERATION_ENDED', host.chat.length);
        assert.equal(streamingRuntimeState.isStreamingGeneration, false);
    });
}

function installPendingHelper(t) {
    const stopped = [];
    let reply;
    const helper = {
        generateRaw() {
            reply = deferred();
            return reply.promise;
        },
        stopGenerationById(id) { stopped.push(id); },
    };
    t.after(installGlobals({ TavernHelper: helper, fetch: undefined }));
    return { stopped, resolveRaw: value => reply.resolve(value) };
}

test('full helper cancellation stops a silent request exactly once', async t => {
    const { stopped, resolveRaw } = installPendingHelper(t);
    const controller = new AbortController();
    const pending = requestAiRewrite('P', settings, controller.signal);
    await settle();
    controller.abort();
    resolveRaw('{}');
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(stopped.length, 1);
    assert.match(stopped[0], /^veridis-ai-rewrite-manual-/u);
});

test('helper transport only stops a non-empty generation id on abort', async t => {
    const { stopped, resolveRaw } = installPendingHelper(t);

    const emptyController = new AbortController();
    const emptyPending = callAiRewriteGenerateRaw(
        buildAiRewriteGenerateRawConfig('fixture', {}, ''),
        emptyController.signal,
    );
    emptyController.abort();
    await Promise.resolve();
    assert.deepEqual(stopped, []);
    resolveRaw('{}');
    await assert.rejects(emptyPending, { name: 'AbortError' });

    const idController = new AbortController();
    const idPending = callAiRewriteGenerateRaw(
        buildAiRewriteGenerateRawConfig('fixture', {}, 'fixture-generation'),
        idController.signal,
    );
    idController.abort();
    await Promise.resolve();
    assert.deepEqual(stopped, ['fixture-generation']);
    resolveRaw('{}');
    await assert.rejects(idPending, { name: 'AbortError' });
    await settle();
    assert.deepEqual(stopped, ['fixture-generation']);
});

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
