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
