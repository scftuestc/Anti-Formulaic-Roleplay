import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { deferred, waitForAbort } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { installAppContext } from './helpers/host.mjs';
import { buildAiRewriteGenerateRawConfig, requestAiRewrite } from '../src/aiRewrite/generation.js';
import { requestAiRewriteViaProxy } from '../src/aiRewrite/isolatedRequest.js';
import { executeDeepCleanAiRequests } from '../src/deepClean/aiProcessing.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';

const settings = { enabled: true, streamingEnabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-secret', model: 'fixture-model' };
let body, headers, requests, parserLoads, cancelled;
const chunk = (content, extra = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, ...extra }] })}\n\n`;
const finish = chunk('', { finish_reason: 'stop' });

beforeEach(t => {
    t.after(installGlobals({ fetch: undefined, CultivationRuleRouter: {} }));
    t.after(() => { deepCleanRuntimeState.deepCleanAiController = null; });
    requests = 0;
    parserLoads = 0;
    cancelled = false;
    installAppContext(t, { createEventSourceStream: async () => {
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
const request = (signal, diagnostics) => requestAiRewriteViaProxy(buildAiRewriteGenerateRawConfig('Neutral fixture', settings), signal, diagnostics);

const nativeRequest = (providerId, diagnostics) => requestAiRewriteViaProxy(buildAiRewriteGenerateRawConfig('JSON', {
    ...settings, providerId, baseUrl: '', model: providerId === 'gemini' ? 'gemini-2.5-flash' : 'claude-sonnet-4-5',
}), undefined, diagnostics);
const event = data => (data.type ? 'event: ' + data.type + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n';

test('Vertex Express requires a Gemini finish signal and skips thoughts in SSE', async t => {
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const config = buildAiRewriteGenerateRawConfig('JSON', { ...settings, baseUrl: '', providerId: 'vertexai',
        vertexAuth: 'express', model: 'gemini-2.5-flash' });
    const partial = event({ candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text: '{}' }] } }] });
    respond(partial + 'data: [DONE]\n\n');
    await assert.rejects(requestAiRewriteViaProxy(config), { reason: 'stream_interrupted' });
    respond(partial + event({ candidates: [{ finishReason: 'STOP' }] }));
    assert.equal(await requestAiRewriteViaProxy(config), '{}');
});

test('Gemini SSE reads only visible text, requires a finish signal and keeps safe usage', async t => {
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const partial = event({ candidates: [{ content: { parts: [{ text: 'private', thought: true }, { text: '{"a":' }] } }] })
        + event({ candidates: [{ content: { parts: [{ text: '"字"}', thoughtSignature: 'private' }] } }] });
    const diagnostics = {};
    respond(partial + event({ candidates: [{ finishReason: 'STOP' }],
        usageMetadata: { candidatesTokenCount: 7, thoughtsTokenCount: 2, extra: 'private' } }), { splitBytes: 1 });
    assert.equal(await nativeRequest('gemini', diagnostics), '{"a":"字"}');
    assert.deepEqual(diagnostics, { streaming: true, contentType: 'text', contentLength: 9,
        finishReason: 'stop', completionTokens: 7, reasoningTokenCount: 2 });
    for (const [suffix, reason] of [
        ['', 'stream_interrupted'], ['data: [DONE]\n\n', 'stream_interrupted'],
        [event({ candidates: [{ finishReason: 'MAX_TOKENS' }] }), 'output_truncated'],
        [event({ candidates: [{ finishReason: 'RECITATION' }] }), 'content_filtered'],
        [event({ promptFeedback: { blockReason: 'SAFETY' } }), 'content_filtered'],
        [event({ candidates: [{ finishReason: 'OTHER' }] }), 'provider_error'],
    ]) {
        respond(partial + suffix);
        await assert.rejects(nativeRequest('gemini'), { reason });
    }
});

test('Anthropic SSE requires message_stop, skips thinking and signatures and rejects error or truncation', async t => {
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const partial = [
        { type: 'message_start', message: { content: [], usage: { output_tokens: 1 } } },
        { type: 'ping' },
        { type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } },
        { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private' } },
        { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'private' } },
        { type: 'content_block_stop' },
        { type: 'content_block_start', content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '{' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '}' } },
        { type: 'content_block_stop' },
    ].map(event).join('');
    const stop = stop_reason => event({ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 15 } });
    const end = event({ type: 'message_stop' });
    const diagnostics = {};
    respond(partial + stop('end_turn') + end, { keepOpen: true });
    assert.equal(await nativeRequest('anthropic', diagnostics), '{}');
    assert.deepEqual(diagnostics, { streaming: true, contentType: 'text', contentLength: 2,
        finishReason: 'stop', completionTokens: 15 });
    for (const [suffix, reason] of [
        ['', 'stream_interrupted'], [stop('end_turn'), 'stream_interrupted'],
        [stop('max_tokens') + end, 'output_truncated'], [stop('model_context_window_exceeded') + end, 'output_truncated'],
        [stop('tool_use') + end, 'unsupported_response'], [stop('refusal') + end, 'refusal'],
        [event({ type: 'error', error: { message: 'private' } }), 'provider_error'],
    ]) {
        respond(partial + suffix);
        await assert.rejects(nativeRequest('anthropic'), { reason });
    }
});

test('native JSON fallback never accepts thought-only output, tool calls or blocked prompts', async t => {
    t.after(installGlobals({ Luker: { getContext() {} } }));
    for (const [providerId, payload, reason] of [
        ['gemini', { promptFeedback: { blockReason: 'SAFETY' } }, 'content_filtered'],
        ['gemini', { candidates: [{ content: { parts: [{ text: 'private', thought: true }] }, finishReason: 'STOP' }] }, 'reasoning_only'],
        ['gemini', { candidates: [{ content: { parts: [{ text: '{}' }, { functionCall: {} }] }, finishReason: 'STOP' }] }, 'unsupported_response'],
        ['anthropic', { content: [{ type: 'redacted_thinking', data: 'private' }], stop_reason: 'end_turn' }, 'reasoning_only'],
        ['anthropic', { content: [{ type: 'text', text: '{}' }], stop_reason: 'pause_turn' }, 'provider_error'],
        ['anthropic', { error: { message: 'private' } }, 'provider_error'],
    ]) {
        const diagnostics = {};
        respond(JSON.stringify(payload), { contentType: 'application/json' });
        await assert.rejects(nativeRequest(providerId, diagnostics), { reason });
        assert.doesNotMatch(JSON.stringify(diagnostics), /private/);
    }
});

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

test('untyped proxy responses preserve split JSON and SSE without accepting a partial stream', async () => {
    const untyped = { splitBytes: 1, contentType: '' };
    const diagnostics = {};
    respond('\uFEFF  \n' + JSON.stringify({ choices: [{ message: { content: '完整' } }] }), untyped);
    assert.equal(await request(undefined, diagnostics), '完整');
    assert.equal(diagnostics.streaming, false);
    assert.equal(parserLoads, 0);
    respond(': ping\n\n' + chunk('完整') + 'data: [DONE]\n\n', { ...untyped, keepOpen: true });
    assert.equal(await request(), '完整');
    assert.equal(parserLoads, 1);
    respond(chunk('partial'), untyped);
    await assert.rejects(request(), { reason: 'stream_interrupted' });
    respond('{"choices":', untyped);
    await assert.rejects(request(), { reason: 'invalid_envelope' });
    assert.equal(requests, 4);
});

test('abort during untyped response detection releases the source without loading the SSE parser', { timeout: 1000 }, async () => {
    respond('  ', { contentType: '', keepOpen: true });
    const controller = new AbortController();
    const pending = request(controller.signal);
    await settle();
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await settle();
    assert.equal(cancelled, true);
    assert.equal(parserLoads, 0);
});

test('compatibility endpoints cannot pass truncated, refused or tool output as a completed rewrite', async () => {
    for (const [finish_reason, reason] of [
        ['max_tokens', 'output_truncated'], ['refusal', 'refusal'], ['tool_use', 'unsupported_response'],
    ]) {
        respond(JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason }] }), { contentType: 'application/json' });
        await assert.rejects(request(), { reason });
        respond(chunk('{}', { finish_reason }) + finish + 'data: [DONE]\n\n');
        await assert.rejects(request(), { reason });
    }
});

for (const streaming of [false, true]) {
    test((streaming ? 'SSE' : 'JSON') + ' reports only safe metadata, including usage after the last token', async () => {
        const usage = { completion_tokens: 7, completion_tokens_details: { reasoning_tokens: 0 }, private: 'secret' };
        const message = { content: '{"private":"正文"}', reasoning_content: 'secret' };
        const diagnostics = {};
        if (streaming) {
            respond(chunk('', { delta: { reasoning_content: message.reasoning_content } })
                + chunk(message.content.slice(0, 3)) + chunk(message.content.slice(3)) + finish
                + 'data: ' + JSON.stringify({ choices: [], usage }) + '\n\ndata: [DONE]\n\n');
        } else {
            respond(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }], usage }), { contentType: 'application/json' });
        }
        assert.equal(await request(undefined, diagnostics), message.content);
        assert.deepEqual(diagnostics, {
            streaming, finishReason: 'stop', contentType: 'text', contentLength: message.content.length,
            completionTokens: 7, reasoningTokenCount: 0,
        });
    });

    test((streaming ? 'SSE' : 'JSON') + ' distinguishes empty, rejected and malformed output without retaining raw fields', async () => {
        for (const [message, finishReason, reason, contentType] of [
            [{ content: '' }, 'stop', 'empty_response', 'empty'],
            [{ content: '   ', reasoning_content: 'private' }, 'stop', 'whitespace_response', 'whitespace'],
            [{ reasoning_content: 'private', content: null }, 'stop', 'reasoning_only', 'reasoning_only'],
            [{ reasoning_details: [{ text: 'private' }], content: '' }, 'stop', 'reasoning_only', 'reasoning_only'],
            [{ reasoning_details: [], content: '' }, 'stop', 'empty_response', 'empty'],
            [{ content: '{}' }, 'length', 'output_truncated', 'text'],
            [{ reasoning_content: 'private' }, 'length', 'output_truncated', 'reasoning_only'],
            [{ content: '{}' }, 'content_filter', 'content_filtered', 'text'],
            [{ content: '{}', refusal: 'private' }, 'stop', 'refusal', 'refusal'],
            [{ content: [{ text: 'private' }] }, 'private', 'unsupported_response', 'non_string'],
            [{}, 'tool_calls', 'unsupported_response', 'missing'],
        ]) {
            const diagnostics = {};
            const payload = { choices: [{ [streaming ? 'delta' : 'message']: message, finish_reason: finishReason }],
                usage: { completion_tokens: -1, completion_tokens_details: { reasoning_tokens: 'private' } } };
            if (streaming) respond('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n');
            else respond(JSON.stringify(payload), { contentType: 'application/json' });
            await assert.rejects(request(undefined, diagnostics), { reason });
            assert.deepEqual(diagnostics, {
                streaming, contentType, finishReason: finishReason === 'private' ? 'unknown' : finishReason,
                ...(typeof message.content === 'string' && { contentLength: message.content.length }),
            });
        }
    });
}

test('proxy distinguishes alternate error envelopes from unsupported or missing choices', async () => {
    for (const [payload, reason] of [
        [{ quota_error: 'private' }, 'provider_error'],
        [{ detail: 'private' }, 'provider_error'],
        [{ choices: [{ text: 'private' }] }, 'unsupported_response'],
        [{ choices: [] }, 'unsupported_response'],
    ]) {
        respond(JSON.stringify(payload), { contentType: 'application/json' });
        const diagnostics = {};
        await assert.rejects(request(undefined, diagnostics), { reason });
        assert.doesNotMatch(JSON.stringify(diagnostics), /private/);
    }
});

function pendingBadRequest() {
    const reading = deferred();
    let cancelled = false;
    const body = new ReadableStream({ pull() { reading.resolve(); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const response = new Response(body, { status: 400, headers: { 'Content-Type': 'application/json' } });
    return { response, started: reading.promise, cancelled: () => cancelled };
}

test('HTTP 400 diagnostics ignore text, oversized, malformed and stalled bodies and preserve cancellation', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const known = JSON.stringify({ error: { code: 'context_length_exceeded' } });
    for (const response of [
        new Response(known, { status: 400 }),
        new Response('private', { status: 400, headers: { 'Content-Type': 'application/json' } }),
        Response.json({ error: { code: 'context_length_exceeded', extra: 'x'.repeat(20_000) } }, { status: 400 }),
    ]) {
        globalThis.fetch = async () => response;
        const diagnostics = {};
        await assert.rejects(request(undefined, diagnostics), { status: 400 });
        assert.deepEqual(diagnostics, {});
    }
    for (const abort of [false, true]) {
        const controller = new AbortController();
        const body = pendingBadRequest();
        globalThis.fetch = async () => body.response;
        const diagnostics = {};
        const pending = assert.rejects(request(controller.signal, diagnostics), abort ? { name: 'AbortError' } : { status: 400 });
        await body.started;
        if (abort) controller.abort();
        else t.mock.timers.tick(500);
        await pending;
        assert.equal(body.cancelled(), true);
        assert.deepEqual(diagnostics, {});
    }
});

test('optional error details do not turn an HTTP 400 already received into a request timeout', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const input = { preset: { aiRewrite: {} }, aiConnection: { ...settings, timeoutMs: 1000 } };
    const run = { input, contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    const body = pendingBadRequest();
    globalThis.fetch = async () => {
        t.mock.timers.tick(950);
        return body.response;
    };
    const pending = executeDeepCleanAiRequests(run);
    await body.started;
    t.mock.timers.tick(50);
    const result = await pending;
    assert.deepEqual(result.aiFailureCounts, { http_400: 1 });
    assert.equal(result.recentAiFailures[0].reason, 'http_400');
});

test('SSE trailing stop frames cannot turn an incomplete or refused reply into a result', async () => {
    for (const [event, reason] of [
        [chunk('{}', { finish_reason: 'length' }), 'output_truncated'],
        [chunk('', { delta: { refusal: 'private' } }), 'refusal'],
        [chunk([{ text: 'private' }]), 'unsupported_response'],
    ]) {
        respond(event + chunk('{}') + finish + 'data: [DONE]\n\n');
        await assert.rejects(request(), { reason });
    }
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

test('abort cancels the upstream stream', { timeout: 1000 }, async () => {
    respond(chunk('{'), { keepOpen: true });
    const controller = new AbortController();
    const pending = request(controller.signal);
    await settle();
    assert.equal(parserLoads, 1);
    assert.equal(cancelled, false);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await settle();
    assert.equal(cancelled, true);
});

test('Deep Clean passes frozen stream options to the proxy', async () => {
    respond(chunk('{}') + finish);
    const run = { input: { preset: { aiRewrite: {} }, aiConnection: settings, processingSemantics: {} },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    await executeDeepCleanAiRequests(run);
    assert.equal(body.stream, true); assert.equal(parserLoads, 1);
});

test('ordinary rewrite and Deep Clean distinguish proxy stream and JSON response failures', async () => {
    const run = { input: { preset: { aiRewrite: {} }, aiConnection: settings },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    for (const [text, reason] of [
        [chunk('private'), 'stream_interrupted'],
        ['data: [DONE]\n\n', 'empty_response'],
        ['data: broken-secret\n\n', 'invalid_stream_json'],
        ['data: {"error":{"message":"fixture-secret"}}\n\n', 'provider_error'],
    ]) {
        respond(text);
        assert.deepEqual((await executeDeepCleanAiRequests(run)).aiFailureCounts, { [reason]: 1 });
        await assert.rejects(requestAiRewrite('fixture', settings), error => {
            assert.equal(error.diagnostic?.reason, reason);
            assert.doesNotMatch(JSON.stringify(error), /private|secret/);
            return true;
        });
    }
    respond('broken-secret', { contentType: 'application/json' });
    assert.deepEqual((await executeDeepCleanAiRequests(run)).aiFailureCounts, { invalid_envelope: 1 });
});

test('Deep Clean waits after proxy 429 across batches without retrying or using up the next timeout', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const input = { preset: { aiRewrite: {} }, aiConnection: { ...settings, timeoutMs: 1000 } };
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
    await settle();
    assert.deepEqual(times, [0]);
    assert.deepEqual(progress.at(-1), { completed: 0, planned: 1, rateLimitWaitMs: 3800 });
    t.mock.timers.tick(3799);
    await settle();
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
    await settle();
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

test('Deep Clean uses the frozen API timeout even when an old rule set specifies a different timeout', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let receivedSignal;
    globalThis.fetch = (_url, options) => {
        receivedSignal = options.signal;
        return waitForAbort(receivedSignal);
    };
    const run = { input: { preset: { aiRewrite: { timeoutMs: 1000 } }, aiConnection: { ...settings, timeoutMs: 45000, streamingEnabled: false }, processingSemantics: {} },
        contentItems: [], programProposedResults: [], aiRequestPlan: { requests: [{ requestItems: [] }] } };
    const pending = executeDeepCleanAiRequests(run);
    await settle();
    t.mock.timers.tick(44_999);
    assert.equal(receivedSignal.aborted, false);
    t.mock.timers.tick(1);
    const result = await pending;
    assert.equal(receivedSignal.aborted, true);
    assert.deepEqual(result.aiFailedRequestIndexes, [0]);
    assert.equal(result.stopped, undefined);
});
