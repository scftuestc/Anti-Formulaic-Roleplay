import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { bindDiagnosticsEvents } from '../src/diagnostics/events.js';
import { clearAiRewriteDebugLog, getAiRewriteDebugDisplayText, recordAiRewriteDebug } from '../src/diagnostics/runtimeLog.js';
import { extensionName } from '../src/settings/defaults.js';
import { clearAiCommunicationRecords, getAiCommunicationRecords, recordAiCommunicationSuccess } from '../src/aiRewrite/communicationMonitor.js';
import { deepCleanDiagnosticsStorageKey, recordDeepCleanFailure, recordDeepCleanSuccess } from '../src/deepClean/diagnostics.js';
import { installGlobals } from './helpers/globals.mjs';
import { installFakeHost } from './helpers/host.mjs';
import { deferred } from './helpers/async.mjs';
import { requestAiRewrite } from '../src/aiRewrite/generation.js';

function setup(t) {
    installFakeHost();
    const { copyText, download, getExtensionVersion } = getAppContext();
    const files = [], copies = [], messages = [];
    const handlers = new Map();
    const store = new Map();
    const stub = {
        off() { return this; },
        on(type, selector, action) {
            if (type === 'click') handlers.set(selector, action);
            return this;
        },
        remove() {}, attr() {}, append() {}, find() { return this; },
        text(value) { messages.push(value); return this; },
    };
    t.after(installGlobals({
        document: {}, window: { setTimeout() {} }, $: () => stub, Luker: { getContext() {} },
        localStorage: {
            getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
            removeItem: key => store.delete(key),
        },
    }));
    initAppContext({
        copyText: value => copies.push(JSON.parse(value)),
        download: (text, name, type) => files.push({ data: JSON.parse(text), name, type }),
        getExtensionVersion: () => '3.10.3',
    });
    t.after(() => {
        clearAiRewriteDebugLog();
        clearAiCommunicationRecords();
        initAppContext({ copyText, download, getExtensionVersion });
    });
    clearAiRewriteDebugLog();
    bindDiagnosticsEvents();
    const click = id => handlers.get(id.startsWith('#') ? id : '#blai-diagnostics-' + id)();
    return { files, copies, messages, store, click };
}

test('runtime export and clipboard keep the same ordered safe events, excluding AI context and identities', async t => {
    const { files, copies, click } = setup(t);
    recordAiCommunicationSuccess({ startedAt: 1, endedAt: 2, requestJson: 'privatePrompt', response: 'privateResponse' });
    recordAiRewriteDebug('fetch-start', {
        generationId: 'generation-3', chatId: 'privateChat', index: 0, promptLength: 25, model: 'privateModel',
        transport: 'sillytavern-chat-completions-proxy', extra: { body: 'privateBody' }, custom_headers: 'privateKey',
    });
    recordAiRewriteDebug('request-error', { group: 'batch-2', status: 429, reason: '请求失败 (HTTP 429)' }, 'warn');
    recordAiRewriteDebug('incremental-save', {
        outcome: 'discarded-chat-switch', currentIdentity: 'privateChat', queuedIdentity: 'privateEarlier', hasPending: false,
    });
    recordAiRewriteDebug('v1-migration-applied-mutation-failed', { characterKey: 'privateName', chatId: 'privateChat' }, 'warn');
    recordAiRewriteDebug('shujuku-program-check', { result: 'partial', reason: 'row-validation-failed' }, 'warn');
    recordAiRewriteDebug('fallback-applied', { trigger: 'incomplete-config' }, 'warn');
    recordAiRewriteDebug('private-stage', { reason: 'privateReason', privateField: 7 });
    await click('export-log');
    await click('copy-log');
    assert.equal(files.length, 1);
    const { name, type, data } = files[0];
    assert.match(name, /^blai-runtime-log-[\dTZ.-]+\.json$/);
    assert.equal(type, 'application/json');
    assert.equal(data.kind, 'runtime-log');
    assert.equal(data.schemaVersion, 1);
    assert.equal(data.host, 'Luker');
    assert.equal(data.pluginVersion, '3.10.3');
    assert.equal(new Date(data.exportedAt).toISOString(), data.exportedAt);
    assert.deepEqual(data.events, copies[0]);
    assert.deepEqual(data.events[0].details, {
        generationId: 'generation-3', index: 0, promptLength: 25, transport: 'sillytavern-chat-completions-proxy',
    });
    assert.equal(data.events[1].level, 'warn');
    assert.equal(data.events[1].details.status, 429);
    assert.equal(data.events[1].details.group, 'batch-2');
    assert.deepEqual(data.events[2].details, { outcome: 'discarded-chat-switch', hasPending: false });
    assert.equal(data.events[3].stage, 'v1-migration-applied-mutation-failed');
    assert.equal(data.events[4].details.reason, 'row-validation-failed');
    assert.equal(data.events[5].details.trigger, 'incomplete-config');
    assert.equal(data.events[6].stage, 'unknown');
    assert.doesNotMatch(JSON.stringify([files, copies]), /private|recentFailures/);
});

test('one click clears only runtime logs, including the visible output and pending writes', async t => {
    const { files, copies, messages, store, click } = setup(t);
    const output = { closest: () => ({ getAttribute: () => 'false' }) };
    const attributes = new Map();
    document.getElementById = id => id === 'blai-ai-debug-log' ? output : null;
    document.documentElement = {
        setAttribute: (key, value) => attributes.set(key, value),
        removeAttribute: key => attributes.delete(key),
    };
    recordAiCommunicationSuccess({ startedAt: 1, endedAt: 2, requestJson: '{}', response: '{}' });
    recordDeepCleanFailure({ schemaVersion: 1, outcome: 'failure', terminalStage: 'scan', failureCode: 'scan_failed' });
    const diagnostic = store.get(deepCleanDiagnosticsStorageKey);
    assert.ok(diagnostic);
    recordAiRewriteDebug('run-start');
    await Promise.resolve();
    assert.match(output.textContent, /run-start/);
    assert.equal(attributes.size, 1);
    recordAiRewriteDebug('request-group');
    await click('clear-log');
    assert.deepEqual(messages, ['运行日志已清空']);
    assert.equal(output.textContent, '');
    assert.equal(attributes.size, 0);
    assert.deepEqual(globalThis.__veridisAiRewriteLog, []);
    assert.deepEqual([...store], [[deepCleanDiagnosticsStorageKey, diagnostic]]);
    assert.equal(getAiCommunicationRecords().length, 1);
    await click('copy-log');
    await click('export-log');
    assert.deepEqual([copies, files], [[], []]);
});

test('clearing logs warns when local deletion is denied and keeps old events out of exports', async t => {
    const { files, messages, click } = setup(t);
    recordAiRewriteDebug('run-start');
    await Promise.resolve();
    t.mock.method(localStorage, 'removeItem', () => { throw new Error('private'); });
    await click('clear-log');
    assert.match(messages[0], /未能清除本地/);
    assert.doesNotMatch(messages[0], /private/);
    await click('export-log');
    assert.equal(files.length, 0);
});

test('clearing AI context updates only its panel without touching either diagnostic log', async t => {
    const { store, messages, click } = setup(t);
    const output = {};
    const workspace = { getAttribute: () => 'false' };
    document.getElementById = id => id === 'blai-ai-monitor-output' ? output : id === 'blai-diagnostics-workspace' ? workspace : null;
    recordAiRewriteDebug('run-start');
    recordDeepCleanFailure({ schemaVersion: 1, outcome: 'failure', terminalStage: 'scan', failureCode: 'scan_failed' });
    await Promise.resolve();
    const before = [...store];
    recordAiCommunicationSuccess({ startedAt: 1, endedAt: 2, requestJson: '{}', response: 'fixture reply' });
    assert.match(output.textContent, /fixture reply/);
    await click('#blai-ai-monitor-clear');
    assert.deepEqual(getAiCommunicationRecords(), []);
    assert.equal(output.textContent, '暂无通信记录。');
    assert.deepEqual(messages, ['AI 上下文已清空']);
    assert.match(getAiRewriteDebugDisplayText(), /run-start/);
    assert.deepEqual([...store], before);
});

for (const status of [200, 429]) {
    test(`clearing AI context ignores late HTTP ${status} without cancelling the rewrite or hiding new requests`, async t => {
        const { click } = setup(t);
        const pending = deferred();
        const reply = text => Response.json({ choices: [{ message: { content: text } }] });
        const fetch = t.mock.method(globalThis, 'fetch', async () => reply('new'));
        fetch.mock.mockImplementationOnce(() => pending.promise);
        const first = requestAiRewrite('first', {});
        assert.equal(fetch.mock.callCount(), 1);
        await click('#blai-ai-monitor-clear');
        assert.equal(await requestAiRewrite('second', {}), 'new');
        pending.resolve(status === 200 ? reply('old') : new Response(null, { status }));
        if (status === 200) assert.equal(await first, 'old');
        else await assert.rejects(first, { status });
        assert.deepEqual(getAiCommunicationRecords().map(record => record.response), ['new']);
    });
}

test('unexpected legacy labels do not prevent opening diagnostics or expose unknown fields', async t => {
    const { files, store, click } = setup(t);
    store.set(`${extensionName}_ai_rewrite_debug_events`, JSON.stringify([
        { time: 'private', stage: 'constructor', details: { source: 'constructor' } },
        { time: 'private', stage: 'fetch-start', details: { result: 'toString', source: 'private' } },
    ]));
    assert.match(getAiRewriteDebugDisplayText(), /fetch-start/);
    await click('export-log');
    assert.equal(files[0].data.events.length, 2);
    assert.doesNotMatch(JSON.stringify(files), /private|constructor|toString/);
});

test('Deep Clean export rereads only the two latest failures and removes local model names', async t => {
    const { files, click, store } = setup(t);
    const record = {
        schemaVersion: 1, outcome: 'failure', failureCode: 'completed_with_failures', terminalStage: 'complete',
        mode: { processingMode: 'program-ai', aiBatchMode: 'balanced', model: 'privateModel' },
        summary: { aiFailureCounts: { http_429: 2 }, writeFailureCounts: { conflict: 1 } },
    };
    recordDeepCleanSuccess({ ...record, outcome: 'success' });
    for (const durationMs of [1, 2, 3]) recordDeepCleanFailure({ ...record, durationMs });
    const raw = JSON.parse(store.get(deepCleanDiagnosticsStorageKey));
    raw.recentFailures[0].summary.privateBody = 'private';
    raw.recentFailures[1].startedAt = 'private';
    store.set(deepCleanDiagnosticsStorageKey, JSON.stringify(raw));
    recordAiRewriteDebug('run-start');
    initAppContext({ getExtensionVersion() { throw new Error('private'); } });
    await click('export-failures');
    assert.equal(files.length, 1);
    const { data, name } = files[0];
    assert.match(name, /^blai-deep-clean-failures-[\dTZ.-]+\.json$/);
    assert.equal(data.kind, 'deep-clean-failures');
    assert.deepEqual(data.recentFailures.map(r => r.durationMs), [3, 2]);
    assert.equal(data.recentFailures[0].mode.aiBatchMode, 'balanced');
    assert.deepEqual(data.recentFailures[0].summary, record.summary);
    assert.doesNotMatch(JSON.stringify(files), /private|lastSuccess|run-start|pluginVersion/);
    assert.deepEqual(JSON.parse(store.get(deepCleanDiagnosticsStorageKey)), raw);
});

test('empty, unavailable and failed exports notify locally without sending or copying anything', async t => {
    const { files, copies, messages, click } = setup(t);
    await click('export-log');
    await click('export-failures');
    assert.equal(messages.length, 2);
    recordAiRewriteDebug('run-start');
    initAppContext({ download: undefined });
    await click('export-log');
    initAppContext({ download: async () => { throw new Error('private'); } });
    await click('export-log');
    assert.equal(messages.length, 4);
    assert.doesNotMatch(messages.join(), /private/);
    assert.deepEqual([files, copies], [[], []]);
});
