import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { installFakeHost, installHostEvents, makeSettings, resetHostGlobals } from './helpers/host.mjs';
import { initAppContext } from '../src/host/appContext.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { buildAiRewriteGenerateRawConfig, callAiRewriteGenerateRaw, requestAiRewrite } from '../src/aiRewrite/generation.js';
import { requestAiRewriteViaProxy } from '../src/aiRewrite/isolatedRequest.js';
import { snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { executeDeepCleanAiRequests, getDeepCleanAiTransportIssue } from '../src/deepClean/aiProcessing.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import {
    cancelDeepCleanInitialSelection, chooseDeepCleanQuickSelection, getDeepCleanInitialSelection,
    requestDeepCleanStop, runDeepCleanScan, setDeepCleanFinalSelection, setDeepCleanLocalOption,
    setDeepCleanSpecifiedCharacters, startDeepCleanRun,
} from '../src/deepClean/lifecycle.js';

const settings = { enabled: true, streamingEnabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-secret', model: 'fixture-model' };
let previous, body, headers, requests, parserLoads, cancelled;
const chunk = (content, extra = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, ...extra }] })}\n\n`;
const finish = chunk('', { finish_reason: 'stop' });

beforeEach(() => {
    previous = { fetch: globalThis.fetch, router: globalThis.CultivationRuleRouter, helper: globalThis.TavernHelper, luker: globalThis.Luker };
    globalThis.CultivationRuleRouter = {};
    requests = 0; parserLoads = 0; cancelled = false; deepCleanRuntimeState.deepCleanAiController = null;
    initAppContext({ createEventSourceStream: async () => {
        parserLoads++;
        const decoder = new TextDecoder();
        let buffer = '', eventType = 'message', data = [];
        const dispatch = controller => {
            if (data.length) controller.enqueue({ type: eventType, data: data.join('\n') });
            eventType = 'message'; data = [];
        };
        return new TransformStream({ transform(chunk, controller) {
            buffer += decoder.decode(chunk, { stream: true });
            const lines = buffer.split(/\r?\n/u);
            buffer = lines.pop() || '';
            for (const line of lines) {
                if (!line) { dispatch(controller); continue; }
                if (line.startsWith('event:')) eventType = line.slice(6).trim();
                else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /u, ''));
            }
        }, flush(controller) {
            buffer += decoder.decode();
            if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /u, ''));
            dispatch(controller);
        } });
    }, getSillyTavernContext: () => ({
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf' }),
    }) });
});

afterEach(() => {
    globalThis.fetch = previous.fetch; globalThis.CultivationRuleRouter = previous.router; globalThis.TavernHelper = previous.helper;
    if (previous.luker === undefined) delete globalThis.Luker;
    else globalThis.Luker = previous.luker;
    deepCleanRuntimeState.deepCleanAiController = null;
});

function respond(text, { splitBytes = 7, keepOpen = false, contentType = 'text/event-stream' } = {}) {
    globalThis.fetch = async (_url, options) => {
        requests++;
        body = JSON.parse(options.body);
        headers = new Headers(options.headers);
        const bytes = new TextEncoder().encode(text); let offset = 0;
        return new Response(new ReadableStream({
            pull(controller) {
                if (offset < bytes.length) { controller.enqueue(bytes.slice(offset, offset + splitBytes)); offset += splitBytes; }
                else if (!keepOpen) controller.close();
            }, cancel() { cancelled = true; },
        }), { headers: { 'Content-Type': contentType } });
    };
}
const request = signal => requestAiRewriteViaProxy(buildAiRewriteGenerateRawConfig('Neutral fixture', settings), signal);

test('default remains non-streaming and enabled flag reaches proxy config', () => {
    assert.equal(buildAiRewriteGenerateRawConfig('P', {}).should_stream, false);
    const config = buildAiRewriteGenerateRawConfig('P', settings);
    assert.equal(config.should_stream, true);
});

test('SSE aggregates split UTF-8/CRLF chunks and forwards host request headers', async () => {
    const stream = ': heartbeat\n\n' + chunk('{"hit-1":"中文') + chunk('结果"}') + finish + 'data: [DONE]\n\n';
    respond(stream.replaceAll('\n', '\r\n'), { splitBytes: 1 });
    assert.equal(await request(), '{"hit-1":"中文结果"}');
    assert.equal(requests, 1);
    assert.equal(parserLoads, 1);
    assert.equal(body.stream, true);
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.equal(headers.get('X-CSRF-Token'), 'fixture-csrf');
});

test('DONE without finish_reason and JSON fallback are supported', async () => {
    respond('data: {"choices":[{"delta":{"content":"{}"}}]}\n\ndata: [DONE]\n\n');
    assert.equal(await request(), '{}');
    respond(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { contentType: 'application/json;charset=utf-8' });
    assert.equal(await request(), '{}');
});

for (const [name, text, pattern] of [
    ['interrupted stream', chunk('partial'), /中断/u],
    ['empty stream', 'data: [DONE]\n\n', /空响应/u],
    ['invalid JSON', 'data: broken-secret\n\n', /格式错误/u],
    ['provider error', 'data: {"error":{"message":"fixture-secret"}}\n\n', /接口返回错误/u],
]) test(`${name} rejects without accepting partial output`, async () => {
    respond(text);
    await assert.rejects(request(), error => { assert.match(error.message, pattern); assert.doesNotMatch(error.message, /fixture-secret|broken-secret/); return true; });
});

test('abort cancels the upstream stream', async () => {
    respond(chunk('{'), { keepOpen: true });
    const controller = new AbortController();
    const pending = request(controller.signal);
    setTimeout(() => controller.abort(), 15);
    await assert.rejects(pending, { name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(cancelled, true);
});

test('proxy does not inspect or stop TavernHelper generations', async () => {
    globalThis.TavernHelper = {
        get generateRaw() { throw new Error('proxy must not inspect TavernHelper'); },
        stopGenerationById() { throw new Error('proxy must not stop TavernHelper'); },
    };
    const controller = new AbortController();
    globalThis.fetch = (_url, options) => {
        requests++;
        return new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        });
    };
    const pending = callAiRewriteGenerateRaw(
        buildAiRewriteGenerateRawConfig('fixture', {}, 'fixture-generation'),
        controller.signal,
    );
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(requests, 1);
});

test('full proxy requests never inspect TavernHelper', async () => {
    globalThis.TavernHelper = {
        get generateRaw() { throw new Error('proxy must not inspect TavernHelper'); },
        stopGenerationById() { throw new Error('proxy must not stop TavernHelper'); },
    };
    respond(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { contentType: 'application/json' });
    assert.equal(await requestAiRewrite('P', settings), '{}');
    assert.equal(requests, 1);
    assert.equal(body.type, 'quiet');
});

test('unknown transports fail without inspecting TavernHelper', async () => {
    globalThis.TavernHelper = { get generateRaw() { throw new Error('unknown transport must not inspect helper'); } };
    await assert.rejects(
        callAiRewriteGenerateRaw(buildAiRewriteGenerateRawConfig('fixture', {}, ''), null, 'unknown-transport'),
        /未知 AI 改写传输方式/u,
    );
});

test('helper keeps its native request path and streaming option', async () => {
    delete globalThis.CultivationRuleRouter;
    let received;
    globalThis.TavernHelper = { generateRaw: async config => { received = config; return '{}'; }, stopGenerationById() {} };
    assert.equal(await requestAiRewrite('P', settings), '{}');
    assert.equal(received.should_stream, true);
    assert.equal(received.should_silence, true);
    assert.equal(requests, 0);
});

test('task snapshots freeze request options', () => {
    const current = { ...settings }, frozen = snapshotAiRewriteTaskSettings({ rules: [] }, current);
    current.streamingEnabled = false;
    assert.equal(frozen.aiSettings.streamingEnabled, true);
});

test('Deep Clean passes frozen stream options to the proxy', async () => {
    respond(chunk('{}') + finish);
    const run = { input: { preset: { aiRewrite: {} }, aiConnection: settings, processingSemantics: {} },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    await executeDeepCleanAiRequests(run);
    assert.equal(body.stream, true); assert.equal(parserLoads, 1);
});

test('Deep Clean distinguishes proxy stream and JSON response failures', async () => {
    const run = { input: { preset: { aiRewrite: {} }, aiConnection: settings },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    for (const [text, reason] of [
        [chunk('private'), 'stream_interrupted'],
        ['data: [DONE]\n\n', 'empty_response'],
        ['data: broken-secret\n\n', 'invalid_json'],
        ['data: {"error":{"message":"fixture-secret"}}\n\n', 'provider_error'],
    ]) {
        respond(text);
        assert.deepEqual((await executeDeepCleanAiRequests(run)).aiFailureCounts, { [reason]: 1 });
    }
    respond('broken-secret', { contentType: 'application/json' });
    assert.deepEqual((await executeDeepCleanAiRequests(run)).aiFailureCounts, { invalid_json: 1 });
});

test('Deep Clean waits after proxy 429 across batches without retrying or using up the next timeout', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const input = { preset: { aiRewrite: { timeoutMs: 1000 } }, aiConnection: settings };
    const run = { input, contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    const times = [];
    globalThis.fetch = async () => {
        times.push(Date.now());
        if (times.length === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '5' } });
        return Response.json({ choices: [{ message: { content: '{}' } }] });
    };
    const first = await executeDeepCleanAiRequests(run);
    assert.deepEqual(first.aiFailureCounts, { http_429: 1 });
    assert.deepEqual(first.aiFailedRequestIndexes, [0]);
    t.mock.timers.tick(1200);
    const progress = [];
    const next = executeDeepCleanAiRequests({ ...run }, { onProgress: event => progress.push(event) });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(times, [0]);
    assert.deepEqual(progress.at(-1), { completed: 0, planned: 1, rateLimitWaitMs: 3800 });
    t.mock.timers.tick(3799);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(times, [0]);
    t.mock.timers.tick(1);
    assert.deepEqual((await next).aiFailureCounts, {});
    assert.deepEqual(times, [0, 5000]);
    assert.deepEqual(progress.at(-1), { completed: 1, planned: 1 });
});

test('Deep Clean cancels a bounded HTTP-date wait and a new run starts immediately', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const input = { preset: { aiRewrite: {} }, aiConnection: settings };
    const request = { requestItems: [] };
    const run = { input, contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [request, request] } };
    globalThis.fetch = async () => {
        requests++;
        return new Response(null, { status: 429, headers: { 'Retry-After': new Date(120_000).toUTCString() } });
    };
    const progress = [];
    const pending = executeDeepCleanAiRequests(run, { onProgress: event => progress.push(event) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1);
    assert.equal(progress.at(-1).rateLimitWaitMs, 60_000);
    deepCleanRuntimeState.deepCleanAiController.abort('deep-clean-stopped');
    const stopped = await pending;
    assert.equal(stopped.stopped, true);
    assert.deepEqual(stopped.aiFailedRequestIndexes, [0]);
    assert.equal(deepCleanRuntimeState.deepCleanAiController, null);
    await executeDeepCleanAiRequests({ ...run, input: { ...input }, aiRequestPlan: { requests: [request] } });
    assert.equal(requests, 2);
    t.mock.timers.tick(60_000);
    assert.equal(requests, 2);
});

test('Deep Clean uses the frozen preset timeout instead of a fixed duration', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let receivedSignal;
    globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
        receivedSignal = options.signal;
        receivedSignal.addEventListener('abort', () => reject(receivedSignal.reason), { once: true });
    });
    const run = { input: { preset: { aiRewrite: { timeoutMs: 45000 } }, aiConnection: { ...settings, streamingEnabled: false }, processingSemantics: {} },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    const pending = executeDeepCleanAiRequests(run);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(44_999);
    assert.equal(receivedSignal.aborted, false);
    t.mock.timers.tick(1);
    const result = await pending;
    assert.equal(receivedSignal.aborted, true);
    assert.deepEqual(result.aiFailedRequestIndexes, [0]);
    assert.equal(result.stopped, undefined);
});

test('full helper cancellation stops a silent request exactly once', async () => {
    delete globalThis.CultivationRuleRouter;
    const stopped = [];
    let resolveRaw;
    globalThis.TavernHelper = {
        generateRaw() { return new Promise(resolve => { resolveRaw = resolve; }); },
        stopGenerationById(id) { stopped.push(id); },
    };
    const controller = new AbortController();
    const pending = requestAiRewrite('P', settings, controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    resolveRaw('{}');
    await assert.rejects(pending, { name: 'AbortError' });
    assert.deepEqual(stopped, [stopped[0]]);
    assert.match(stopped[0], /^veridis-ai-rewrite-manual-/u);
});


test('helper transport only stops a non-empty generation id on abort', async () => {
    delete globalThis.CultivationRuleRouter;
    const stopped = [];
    let resolveRaw;
    globalThis.TavernHelper = {
        generateRaw() {
            return new Promise((resolve) => { resolveRaw = resolve; });
        },
        stopGenerationById(id) { stopped.push(id); },
    };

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
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(stopped, ['fixture-generation']);
});

test('Deep Clean transport preflight requires generation and cancellation on plain SillyTavern', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    delete globalThis.CultivationRuleRouter;
    delete globalThis.Luker;
    globalThis.TavernHelper = { generateRaw() {} };
    const missing = getDeepCleanAiTransportIssue();
    t.mock.timers.tick(2000);
    assert.match(await missing, /stopGenerationById/u);
    globalThis.TavernHelper.stopGenerationById = () => {};
    assert.equal(await getDeepCleanAiTransportIssue(), null);
    globalThis.Luker = { getContext() {} };
    delete globalThis.TavernHelper;
    assert.equal(await getDeepCleanAiTransportIssue(), null);
});


function selectionHost(t) {
    resetHostGlobals();
    installFakeHost({
        context: { characters: [{ avatar: 'fixture.png' }], getWorldInfoNames: () => [], loadWorldInfo() {} },
        settings: makeSettings({ presets: { fixture: { rules: [] } } }),
    });
    const paths = [];
    globalThis.fetch = async path => {
        paths.push(path);
        return { ok: true, json: async () => path === '/api/characters/get' ? { data: {} } : [] };
    };
    t.after(() => {
        cancelDeepCleanInitialSelection();
        deepCleanRuntimeState.deepCleanPhase = null;
        deepCleanRuntimeState.deepCleanSelection = null;
    });
    return paths;
}

test('Deep Clean freezes the validated selection before reading the first resource', async (t) => {
    const paths = selectionHost(t);
    const selection = await startDeepCleanRun();
    chooseDeepCleanQuickSelection('specified-characters');
    setDeepCleanSpecifiedCharacters(['fixture.png', 'missing', 'fixture.png']);
    assert.deepEqual(selection.characterKeys, ['fixture.png']);
    setDeepCleanLocalOption('programApplyPolicy', 'review');
    const pending = runDeepCleanScan();
    assert.equal(getDeepCleanInitialSelection(), null);
    assert.equal(setDeepCleanFinalSelection('character', []), null);
    assert.equal(setDeepCleanLocalOption('programApplyPolicy', 'direct'), null);
    selection.characterKeys.length = 0;
    selection.programApplyPolicy = 'direct';
    const { input } = await pending;
    assert.deepEqual(input.characterKeys, ['fixture.png']);
    assert.equal(input.programApplyPolicy, 'review');
    assert.equal(input.presetName, 'fixture');
    assert.ok(Object.isFrozen(input.preset.rules));
    assert.equal(paths.filter(path => path === '/api/characters/get').length, 1);
});

test('Deep Clean capability failure keeps the same selection without reading content', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const paths = selectionHost(t);
    const selection = await startDeepCleanRun();
    selection.processingMode = 'program-ai';
    selection.characterKeys = ['fixture.png'];
    const pending = runDeepCleanScan();
    t.mock.timers.tick(2000);
    await assert.rejects(pending, /stopGenerationById/);
    assert.equal(getDeepCleanInitialSelection(), selection);
    assert.deepEqual(paths, ['/api/avatars/get', '/api/characters/chats']);
    selection.processingMode = 'program';
    assert.ok((await runDeepCleanScan()).scanResult);
    assert.equal(paths.at(-1), '/api/characters/get');
});

for (const action of ['cancel', 'stop']) {
    test(`Deep Clean ${action} during helper discovery cannot freeze or read for an obsolete selection`, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        const paths = selectionHost(t);
        const selection = await startDeepCleanRun();
        selection.processingMode = 'program-ai';
        selection.characterKeys = ['fixture.png'];
        const pending = runDeepCleanScan();
        if (action === 'cancel') cancelDeepCleanInitialSelection();
        else requestDeepCleanStop();
        const next = await startDeepCleanRun();
        globalThis.TavernHelper = { generateRaw() {}, stopGenerationById() {} };
        t.mock.timers.tick(50);
        assert.equal(await pending, null);
        assert.equal(getDeepCleanInitialSelection(), next);
        assert.equal(paths.includes('/api/characters/get'), false);
    });
}

test('late inventory results cannot replace a reopened Deep Clean workspace', async (t) => {
    const paths = selectionHost(t);
    const fetchNext = globalThis.fetch;
    let release;
    globalThis.fetch = path => path === '/api/avatars/get'
        ? new Promise(resolve => { release = resolve; })
        : fetchNext(path);
    const pending = startDeepCleanRun();
    cancelDeepCleanInitialSelection();
    globalThis.fetch = fetchNext;
    const next = await startDeepCleanRun();
    release({ ok: true, json: async () => [] });
    assert.equal(await pending, null);
    assert.equal(getDeepCleanInitialSelection(), next);
    assert.deepEqual(paths, ['/api/avatars/get', '/api/characters/chats']);
});

test('a superseded content read cannot publish scan progress or a result for a new selection', async (t) => {
    selectionHost(t);
    const selection = await startDeepCleanRun();
    selection.characterKeys = ['fixture.png'];
    const fetchNext = globalThis.fetch;
    let release;
    globalThis.fetch = () => new Promise(resolve => { release = resolve; });
    const stages = [];
    const pending = runDeepCleanScan({ onProgress: progress => stages.push(progress.stage) });
    globalThis.fetch = fetchNext;
    const next = await startDeepCleanRun();
    stages.length = 0;
    release({ ok: true, json: async () => ({ data: {} }) });
    assert.equal(await pending, null);
    assert.deepEqual(stages, []);
    assert.equal(getDeepCleanInitialSelection(), next);
});

for (const [name, { luker, router, hasHelper }, transport] of [
    ['Luker', { luker: true }, 'proxy'],
    ['Luker with TavernHelper', { luker: true, hasHelper: true }, 'proxy'],
    ['SillyTavern with a rule router', { router: true, hasHelper: true }, 'proxy'],
    ['plain SillyTavern', { hasHelper: true }, 'helper'],
]) {
    test(`${name} stops only the active Deep Clean request and leaves the main stream running`, async t => {
        if (!router) delete globalThis.CultivationRuleRouter;
        const { host } = installFakeHost();
        if (luker) globalThis.Luker = { getContext: () => host };
        const events = installHostEvents(t, ['GENERATION_STARTED', 'GENERATION_STOPPED', 'GENERATION_ENDED']);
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

        const stopped = [];
        let helperReads = 0;
        let config, signal, deliver;
        const pendingReply = new Promise(resolve => { deliver = resolve; });
        const helper = {
            generateRaw(request) {
                requests++;
                config = request;
                return pendingReply;
            },
            stopGenerationById(id) {
                stopped.push(id);
                events.emit('GENERATION_STOPPED', id);
            },
        };
        globalThis.fetch = (_url, options) => {
            requests++;
            signal = options.signal;
            body = JSON.parse(options.body);
            return pendingReply;
        };
        Object.defineProperty(globalThis, 'TavernHelper', {
            configurable: true,
            get() { helperReads++; return hasHelper ? helper : undefined; },
        });
        try {
            assert.equal(await getDeepCleanAiTransportIssue(), null);
            const run = {
                input: { preset: { aiRewrite: {} }, aiConnection: { ...settings, streamingEnabled: false }, processingSemantics: {} },
                contentItems: [], programProposedResults: [],
                aiRequestPlan: { requests: [{ requestItems: [] }, { requestItems: [] }] },
            };
            deepCleanRuntimeState.deepCleanPhase = 'batch-processing';
            deepCleanRuntimeState.deepCleanSelection = { run };
            const pending = executeDeepCleanAiRequests(run);
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(requestDeepCleanStop(), 'stopped');
            // A late response must not start the next request.
            deliver(transport === 'proxy' ? Response.json({ choices: [{ message: { content: '{}' } }] }) : '{}');
            const result = await pending;
            assert.equal(requests, 1);
            if (transport === 'proxy') {
                assert.equal(helperReads, 0);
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
        } finally {
            delete globalThis.TavernHelper;
        }
    });
}
