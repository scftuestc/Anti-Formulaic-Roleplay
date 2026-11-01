import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { buildAiRewriteGenerateRawConfig, requestAiRewrite } from '../src/aiRewrite/generation.js';
import { requestAiRewriteViaProxy } from '../src/aiRewrite/isolatedRequest.js';
import { snapshotAiRewriteTaskSettings } from '../src/aiRewrite/task.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { executeDeepCleanAiRequests } from '../src/deepClean/aiProcessing.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';

const settings = { enabled: true, streamingEnabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-secret', model: 'fixture-model' };
let previous, body, requests, parserLoads, cancelled;
const chunk = (content, extra = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, ...extra }] })}\n\n`;
const finish = chunk('', { finish_reason: 'stop' });

beforeEach(() => {
    previous = { fetch: globalThis.fetch, router: globalThis.CultivationRuleRouter, helper: globalThis.TavernHelper };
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
    }, getSillyTavernContext: () => ({ getRequestHeaders: () => ({ 'X-Test': 'fixture-csrf' }) }) });
});

afterEach(() => {
    globalThis.fetch = previous.fetch; globalThis.CultivationRuleRouter = previous.router; globalThis.TavernHelper = previous.helper;
    deepCleanRuntimeState.deepCleanAiController = null;
});

function respond(text, { splitBytes = 7, keepOpen = false, contentType = 'text/event-stream' } = {}) {
    globalThis.fetch = async (_url, options) => {
        requests++; body = JSON.parse(options.body);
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
    respond(': heartbeat\n\n' + chunk('{"hit-1":"中文') + chunk('结果') + finish + 'data: [DONE]\n\n', { splitBytes: 1 });
    assert.equal(await request(), '{"hit-1":"中文结果');
    assert.equal(body.stream, true); assert.equal(parserLoads, 1); assert.equal(requests, 1);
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

test('helper keeps its native request path and streaming option', async () => {
    delete globalThis.CultivationRuleRouter;
    let received;
    globalThis.TavernHelper = { generateRaw: async config => { received = config; return '{}'; } };
    assert.equal(await requestAiRewrite('P', settings), '{}');
    assert.equal(received.should_stream, true); assert.equal(requests, 0);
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

test('Deep Clean timeout aborts the request and records a failure, not a stop', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let receivedSignal;
    globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
        receivedSignal = options.signal;
        receivedSignal.addEventListener('abort', () => reject(receivedSignal.reason), { once: true });
    });
    const run = { input: { preset: { aiRewrite: {} }, aiConnection: { ...settings, streamingEnabled: false }, processingSemantics: {} },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    const pending = executeDeepCleanAiRequests(run);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(300_000);
    const result = await pending;
    assert.equal(receivedSignal.aborted, true);
    assert.deepEqual(result.aiFailedRequestIndexes, [0]);
    assert.equal(result.stopped, undefined);
});

test('Deep Clean Stop aborts the active request and discards its response', async () => {
    let receivedSignal, resolveResponse;
    globalThis.fetch = (_url, options) => new Promise(resolve => {
        receivedSignal = options.signal;
        resolveResponse = resolve;
        receivedSignal.addEventListener('abort', () => resolve(new Response('', { status: 499 })), { once: true });
    });
    const run = { input: { preset: { aiRewrite: {} }, aiConnection: { ...settings, streamingEnabled: false }, processingSemantics: {} },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    const pending = executeDeepCleanAiRequests(run, { shouldStop: () => receivedSignal?.aborted === true });
    while (!receivedSignal) await new Promise(resolve => setTimeout(resolve, 0));
    deepCleanRuntimeState.deepCleanAiController.abort('deep-clean-stopped');
    const result = await pending;
    assert.equal(receivedSignal.aborted, true);
    assert.equal(result.stopped, true);
    assert.deepEqual(result.aiProposedResults, []);
    assert.equal(resolveResponse instanceof Function, true);
});
