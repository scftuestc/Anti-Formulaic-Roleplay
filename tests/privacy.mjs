import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAiResponse, parseAiRewriteResponseObject } from '../src/aiRewrite/response.js';
import { clearAiCommunicationRecords, getAiCommunicationRecords, snapshotAiCommunicationRequest } from '../src/aiRewrite/communicationMonitor.js';
import { requestAiRewrite } from '../src/aiRewrite/generation.js';
import { installFakeHost, installTavernHelper, makeSettings } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { clearAiRewriteDebugLog, getAiRewriteDebugDisplayText, getAiRewriteDebugLogText, getAiRewriteRuntimeLog, recordAiRewriteDebug } from '../src/aiRewrite/debug.js';
import { performIncrementalCleanse } from '../src/chat/cleanse.js';
import { extensionName } from '../src/settings/defaults.js';

test('AI parse failures never retain the raw response preview', () => {
    let error;
    try {
        parseAiRewriteResponseObject('fixture AI reply body with sk-secret');
    } catch (caught) {
        error = caught;
    }
    assert.ok(error, 'fixture response should fail to parse');
    assert.equal(Object.hasOwn(error.diagnostic || {}, 'preview'), false);
    assert.equal(error.diagnostic.rawLength, 'fixture AI reply body with sk-secret'.length);
});

test('host API error text is classified without retaining the raw body', () => {
    const raw = '[API 错误] https://user:pass@example.invalid/v1?key=sk-secret';
    let error;
    try {
        parseAiRewriteResponseObject(raw);
    } catch (caught) {
        error = caught;
    }
    assert.ok(error, 'host API error text should fail to parse');
    assert.equal(error.name, 'AiRewriteResponseFormatError');
    assert.equal(error.diagnostic.reason, 'host-api-error');
    assert.equal(error.diagnostic.rawLength, raw.length);
    assert.equal(Object.hasOwn(error.diagnostic, 'preview'), false);
    assert.doesNotMatch(error.message, /sk-secret|user:pass/u);
});

test('runtime diagnostics redact previews and base URLs', () => {
    clearAiRewriteDebugLog();
    recordAiRewriteDebug('fixture', {
        preview: 'fixture AI reply body',
        model: 'https://example.invalid/?key=sk-secret',
        baseUrl: 'https://user:pass@example.invalid/v1?key=sk-secret',
    });
    const log = JSON.stringify(getAiRewriteRuntimeLog());
    assert.doesNotMatch(log, /fixture AI reply body/u);
    assert.doesNotMatch(log, /sk-secret/u);
    assert.doesNotMatch(log, /user:pass/u);
    assert.match(log, /\[redacted\]/u);
});

test('invalid JSON and unknown IDs never echo provider text into errors or stored diagnostics', async (t) => {
    installFakeHost({ t });
    const writes = [];
    const restore = installGlobals({ localStorage: {
        getItem: () => JSON.stringify([{ stage: 'parse-failed', details: { error: 'markerPrivate' } }]),
        removeItem() {},
        setItem(key, value) { writes.push(value); },
    } });
    clearAiRewriteDebugLog();
    t.after(clearAiRewriteDebugLog);
    t.after(restore);
    for (const raw of ['{"id":markerPrivate}', '{"markerPrivate":"x"}']) {
        assert.throws(() => parseAiResponse(raw, new Map([['id', {}]])), error => {
            assert.equal(error.name, 'AiRewriteResponseFormatError');
            assert.doesNotMatch([error.message, error.cause, JSON.stringify(error.diagnostic)].join(), /markerPrivate/);
            return true;
        });
    }
    await Promise.resolve();
    assert.match(writes.join(), /json-parse-error/);
    assert.doesNotMatch(JSON.stringify([writes, getAiRewriteRuntimeLog(), globalThis.__veridisAiRewriteLog]), /markerPrivate/);
});

test('proxy and helper snapshots hide endpoint credentials without changing requests', () => {
    const url = 'https://user:markerPrivate@fixture.invalid/v1?key=markerPrivate#markerPrivate';
    for (const config of [{ custom_url: url }, { custom_api: { apiurl: url } }]) {
        const before = structuredClone(config);
        assert.doesNotMatch(snapshotAiCommunicationRequest(config), /markerPrivate/);
        assert.deepEqual(config, before);
    }
});

test('communication snapshots keep prompt text but omit native and nested credentials', () => {
    const config = {
        proxy_password: 'markerPrivate', base_url: 'https://markerPrivate.invalid',
        reverse_proxy: 'markerPrivate', responses_url: 'markerPrivate', apiKey: 'markerPrivate',
        headers: { authorization: 'markerPrivate' }, credentials: { token: 'markerPrivate' },
        custom_include_body: '{"extra":"markerPrivate"}', custom_api: { key: 'markerPrivate', extras: { token: 'markerPrivate' } },
        messages: [{ role: 'user', content: 'fixture prompt', extra: 'markerPrivate' }],
        model: 'https://markerPrivate.invalid', temperature: 0.5,
        repetition_penalty: 'markerPrivate', top_p: [{ content: 'markerPrivate' }], max_tokens: 'markerPrivate',
    };
    const snapshot = snapshotAiCommunicationRequest(config);
    assert.doesNotMatch(snapshot, /markerPrivate/);
    assert.equal(JSON.parse(snapshot).messages[0].content, 'fixture prompt');
    assert.equal(JSON.parse(snapshot).temperature, 0.5);
    assert.equal(config.proxy_password, 'markerPrivate');
});

test('runtime export keeps known codes and excludes unlisted stages and sources', t => {
    installFakeHost({ t });
    clearAiRewriteDebugLog();
    t.after(clearAiRewriteDebugLog);
    recordAiRewriteDebug('shujuku-program-commit', { source: 'shujuku-auto', changedCount: 2 });
    recordAiRewriteDebug('unlisted-fixture', { source: 'unlisted-source' });
    const [known, unknown] = JSON.parse(getAiRewriteDebugLogText());
    assert.equal(known.stage, 'shujuku-program-commit');
    assert.deepEqual(known.details, { source: 'shujuku-auto', changedCount: 2 });
    assert.equal(unknown.stage, 'unknown');
    assert.deepEqual(unknown.details, {});
    assert.match(getAiRewriteDebugDisplayText(), /Shujuku 改写完成/);
});

test('legacy request failures are sanitized before display, copy, storage, DOM and runtime exposure', async t => {
    installFakeHost({ t });
    const store = new Map();
    const writes = [];
    const exposed = [];
    const localStorage = {
        getItem: key => store.get(key),
        setItem(key, value) { writes.push(value); store.set(key, value); },
        removeItem: key => store.delete(key),
    };
    const document = { documentElement: { setAttribute: (_, value) => exposed.push(value) } };
    const restore = installGlobals({ localStorage, document });
    clearAiRewriteDebugLog();
    t.after(clearAiRewriteDebugLog);
    t.after(restore);
    const stages = ['request-error', 'retry', 'run-error', 'boundary-repair-failed', 'fetch-failure',
        'fetch-failure-ignored', 'schedule-callback-failed', 'manual-run-failed', 'run-cancelled'];
    const events = stages.map(stage => ({
        stage, details: { generationId: 'generation-1', attempt: 2, reason: 'https://fixture.invalid/?key=privateMarker', error: 'privateMarker' },
    }));
    events.push({ stage: 'parse-failed', details: { reason: 'json-parse-error', rawLength: 17, preview: 'privateMarker' } });
    events.push({ stage: 'retry', details: { reason: '请求失败 (HTTP 429)' } });
    events.push({ stage: 'fetch-start', details: {
        custom_include_headers: 'privateMarker', custom_url: 'privateMarker',
        custom_api: { apiurl: 'privateMarker', key: 'privateMarker' },
    } });
    events.push({ stage: 'run-cancelled', details: { reason: 'user-terminated' } });
    store.set(`${extensionName}_ai_rewrite_debug_events`, JSON.stringify(events));
    store.set(`${extensionName}_ai_rewrite_critical_debug_events`, JSON.stringify([
        { stage: 'popup-cleared', details: { reason: 'privateMarker' } },
    ]));
    const display = getAiRewriteDebugDisplayText();
    const copy = getAiRewriteDebugLogText();
    assert.match(display, /generation-1/);
    assert.match(copy, /json-parse-error/);
    assert.match(copy, /HTTP 429/);
    assert.match(copy, /user-terminated/);
    assert.equal(JSON.parse(copy).find(event => event.stage === 'request-error').details.attempt, 2);
    recordAiRewriteDebug('request-error', { reason: 'API 返回未知改写 id: privateMarker' });
    await Promise.resolve();
    assert.ok(writes.length && exposed.length);
    for (const output of [display, copy, ...writes, ...exposed, JSON.stringify(globalThis.__veridisAiRewriteLog)]) {
        assert.doesNotMatch(output, /privateMarker/);
    }
    clearAiRewriteDebugLog();
    assert.deepEqual(globalThis.__veridisAiRewriteLog, []);
    assert.equal(store.size, 0);
});

test('incremental cleanse debug output never serializes message payload or source text', t => {
    installFakeHost({ t, settings: makeSettings({ logLevel: 4 }) });
    const output = [];
    t.mock.method(console, 'log', (...args) => output.push(args));
    const payload = { messageId: 0, mes: 'privateMarker' };
    performIncrementalCleanse(payload, { diffSourceMes: 'privateMarker' });
    assert.doesNotMatch(JSON.stringify(output), /privateMarker/);
    payload.self = payload;
    assert.doesNotThrow(() => performIncrementalCleanse(payload));
});

test('helper failures preserve HTTP status without exposing external error text', async (t) => {
    installFakeHost({ t });
    clearAiCommunicationRecords();
    t.after(clearAiCommunicationRecords);
    t.after(installTavernHelper(async () => {
        throw Object.assign(new Error('markerPrivate'), { status: 400, code: 'markerPrivate' });
    }));
    await assert.rejects(requestAiRewrite('fixture', { model: 'fixture' }), error => {
        assert.equal(error.status, 400);
        assert.doesNotMatch(error.message, /markerPrivate/);
        return true;
    });
    assert.equal(getAiCommunicationRecords()[0].error.status, 400);
    assert.doesNotMatch(JSON.stringify(getAiCommunicationRecords()), /markerPrivate/);
});
