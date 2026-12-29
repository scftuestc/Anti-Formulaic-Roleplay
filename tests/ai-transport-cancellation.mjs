// Owns abort, timeout, late responses and main stream isolation across rewrite transports.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { deferred, waitForAbort } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import {
    installDisplayFrames, installFakeHost, installHostEvents, installRewriteHost,
    makeRewriteSettings, rewriteHosts, trackTavernHelperReads,
} from './helpers/host.mjs';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import {
    buildAiRewriteGenerateRawConfig, callAiRewriteGenerateRaw, requestAiRewrite,
} from '../src/aiRewrite/generation.js';
import { executeDeepCleanAiRequests, getDeepCleanAiTransportIssue } from '../src/deepClean/aiProcessing.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { requestDeepCleanStop } from '../src/deepClean/lifecycle.js';

const settings = makeRewriteSettings([], { streamingEnabled: true }).aiRewrite;

test('proxy does not inspect or stop TavernHelper generations', async t => {
    installFakeHost({ t });
    t.after(installGlobals({ CultivationRuleRouter: {} }));
    const reads = trackTavernHelperReads(t, { generateRaw() {}, stopGenerationById() {} });
    const controller = new AbortController();
    const fetch = t.mock.method(globalThis, 'fetch', (_url, options) => waitForAbort(options.signal));
    const pending = callAiRewriteGenerateRaw(
        buildAiRewriteGenerateRawConfig('fixture', {}, 'fixture-generation'),
        controller.signal,
    );
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(reads(), 0);
});

for (const [name, environment, transport] of rewriteHosts) {
    test(`${name} stops only the active Deep Clean request and leaves the main stream running`, async t => {
        const { host } = installFakeHost({ t });
        const events = installHostEvents(t, ['GENERATION_STARTED', 'GENERATION_STOPPED', 'GENERATION_ENDED'], {
            luker: Boolean(environment.luker),
        });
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
                return events.emit('GENERATION_STOPPED', id);
            },
        };
        t.mock.method(globalThis, 'fetch', (_url, options) => {
            requests++;
            signal = options.signal;
            body = JSON.parse(options.body);
            return pendingReply.promise;
        });
        const reads = installRewriteHost(t, environment, host, helper);
        const paint = installDisplayFrames(t);
        const previousState = { ...deepCleanRuntimeState };
        const wasStreaming = streamingRuntimeState.isStreamingGeneration;
        t.after(() => {
            generationLifecycle.cancelActive('test-reset');
            streamingRuntimeState.isStreamingGeneration = wasStreaming;
            Object.assign(deepCleanRuntimeState, previousState);
        });
        bindHostLifecycleEvents();
        await events.emit('GENERATION_STARTED', 'normal', {}, false);
        const session = generationLifecycle.getActive();
        assert.ok(session);
        assert.equal(streamingRuntimeState.isStreamingGeneration, true);
        assert.equal(paint(), 1);

        assert.equal(await getDeepCleanAiTransportIssue(), null);
        const run = {
            input: { preset: { aiRewrite: {} }, aiConnection: { ...settings, streamingEnabled: false }, processingSemantics: {} },
            contentItems: [], programProposedResults: [],
            aiRequestPlan: { requests: [{ requestItems: [] }, { requestItems: [] }] },
        };
        deepCleanRuntimeState.deepCleanPhase = 'batch-processing';
        deepCleanRuntimeState.activeRun = { run };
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
        assert.equal(paint(), 0, 'stopping a background request must not refresh the main chat');
        await events.emit('GENERATION_ENDED', host.chat.length);
        assert.equal(streamingRuntimeState.isStreamingGeneration, false);
        assert.equal(paint(), 1);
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
    const rejected = assert.rejects(pending, { name: 'AbortError' });
    controller.abort();
    const cancelled = await Promise.race([rejected.then(() => true), settle().then(() => false)]);
    resolveRaw('{}');
    await rejected;
    assert.equal(cancelled, true, 'cancellation must not wait for generateRaw');
    assert.equal(stopped.length, 1);
    assert.match(stopped[0], /^veridis-ai-rewrite-manual-/u);
});

test('helper timeout isolates a same-millisecond retry from late request and stop failures', async t => {
    installFakeHost({ t });
    t.mock.method(Date, 'now', () => 1234);
    const reply = deferred();
    const stop = deferred();
    const ids = [];
    const stopped = [];
    t.after(installGlobals({ Luker: undefined, TavernHelper: {
        generateRaw(config) {
            ids.push(config.generation_id);
            return ids.length === 1 ? reply.promise : '{}';
        },
        stopGenerationById(id) { stopped.push(id); return stop.promise; },
    } }));
    const controller = new AbortController();
    const task = { automatic: true, generationId: 'fixture' };
    const rejected = assert.rejects(requestAiRewrite('P', settings, controller.signal, task));
    await settle();
    controller.abort('timeout');
    const timedOut = await Promise.race([rejected.then(() => true), settle().then(() => false)]);
    assert.equal(await requestAiRewrite('P', settings, undefined, task), '{}');
    reply.reject(new Error('late failure'));
    stop.reject(new Error('stop failure'));
    await rejected;
    assert.equal(timedOut, true);
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    assert.deepEqual(stopped, [ids[0]]);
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
