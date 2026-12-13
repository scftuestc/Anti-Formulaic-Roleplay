import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAiResponse, parseAiRewriteResponseObject } from '../src/aiRewrite/response.js';
import { clearAiCommunicationRecords, getAiCommunicationRecords, snapshotAiCommunicationRequest } from '../src/aiRewrite/communicationMonitor.js';
import { requestAiRewrite } from '../src/aiRewrite/generation.js';
import { installFakeHost, installTavernHelper } from './helpers/host.mjs';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog, recordAiRewriteDebug } from '../src/aiRewrite/debug.js';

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
        baseUrl: 'https://user:pass@example.invalid/v1?key=sk-secret',
    });
    const log = JSON.stringify(getAiRewriteRuntimeLog());
    assert.doesNotMatch(log, /fixture AI reply body/u);
    assert.doesNotMatch(log, /sk-secret/u);
    assert.doesNotMatch(log, /user:pass/u);
    assert.match(log, /\[redacted\]/u);
});

test('invalid JSON and unknown IDs never echo provider text into errors or stored diagnostics', async (t) => {
    installFakeHost();
    const previous = globalThis.localStorage;
    const writes = [];
    globalThis.localStorage = {
        getItem: () => JSON.stringify([{ stage: 'parse-failed', details: { error: 'markerPrivate' } }]),
        removeItem() {},
        setItem(key, value) { writes.push(value); },
    };
    clearAiRewriteDebugLog();
    t.after(() => {
        clearAiRewriteDebugLog();
        if (previous === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = previous;
    });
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

test('helper failures preserve HTTP status without exposing external error text', async (t) => {
    installFakeHost();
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
