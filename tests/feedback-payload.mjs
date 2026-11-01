import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAiRewriteResponseObject } from '../src/aiRewrite/response.js';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog, recordAiRewriteDebug } from '../src/aiRewrite/debug.js';
import { buildFeedbackPayload } from '../src/feedback/payload.js';
import { validateFeedbackAttachments } from '../src/feedback/client.js';

const todo = 'enabled by the PR-4 fix';

function readers(overrides = {}) {
    return {
        getPluginVersion: () => '1.0.0',
        getVeridisCommit: () => 'abcdef0',
        getSillyTavernVersion: () => '1.19',
        getRuntime: () => 'SillyTavern Web',
        getPlatform: () => 'Windows',
        getMvuSignal: () => 'not_detected',
        getAiRewriteDiagnosticConfig: () => ({
            baseUrl: 'https://user:pass@example.invalid/v1?key=sk-secret#fragment',
            model: 'fixture-model',
            temperature: 0.1,
            topP: 1,
            topK: 0,
            frequencyPenalty: 0,
            presencePenalty: 0,
            repetitionPenalty: 1,
            maxTokens: 0,
            timeoutMs: 1000,
            maxRetries: 0,
            maxItemsPerRequest: 1,
            maxContextChars: 1000,
        }),
        getInstalledEnabledExtensions: () => [],
        getTavernHelperFeedbackEnvironment: () => [],
        getRuntimeLog: () => [],
        getDeepCleanDiagnosticSlots: () => ({}),
        ...overrides,
    };
}

function payloadWith(configReaders) {
    return buildFeedbackPayload({
        type: 'Bug',
        area: ['AI Rewrite'],
        title: 'Fixture title',
        details: 'Fixture details',
    }, {}, configReaders);
}

test('AI parse failures never retain the raw response preview', { todo }, () => {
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

test('runtime diagnostics redact previews and base URLs', { todo }, () => {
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

test('feedback payload strips URL credentials, query strings and fragments', { todo }, () => {
    const payload = payloadWith(readers());
    const serialized = JSON.stringify(payload);
    assert.doesNotMatch(serialized, /sk-secret/u);
    assert.doesNotMatch(serialized, /user:pass/u);
    assert.doesNotMatch(serialized, /\?key=/u);
    assert.equal(payload.environment.aiRewrite.baseUrl, 'https://example.invalid');
});

test('feedback attachments reject active SVG and HTML payloads', { todo }, () => {
    assert.throws(() => validateFeedbackAttachments([{ name: 'a.svg', type: 'image/svg+xml', size: 1 }]));
    assert.throws(() => validateFeedbackAttachments([{ name: 'a.html', type: 'text/html', size: 1 }]));
    assert.doesNotThrow(() => validateFeedbackAttachments([{ name: 'a.png', type: 'image/png', size: 1 }]));
    assert.doesNotThrow(() => validateFeedbackAttachments([{ name: 'a.txt', type: 'text/plain', size: 1 }]));
});
