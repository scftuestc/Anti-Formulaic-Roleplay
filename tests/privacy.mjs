import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAiRewriteResponseObject } from '../src/aiRewrite/response.js';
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
