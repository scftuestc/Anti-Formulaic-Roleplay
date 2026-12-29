import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withGlobals } from './helpers/globals.mjs';
import { readFileSync } from 'node:fs';
import { getTavernHelperGenerationApi, getTavernHelperGlobalApi, waitForTavernHelperGenerationApi, waitForTavernHelperScriptApi } from '../src/integrations/tavernHelper.js';
import { copyDiagnosticText } from '../src/diagnostics/clipboard.js';
import { getAiConfigIssue } from '../src/aiRewrite/task.js';
import { initAppContext } from '../src/host/appContext.js';
import { trackTavernHelperReads } from './helpers/host.mjs';

test('shared helper discovery refuses Luker before reading the helper global', async t => {
    const reads = trackTavernHelperReads(t, { generateRaw() {}, stopGenerationById() {} });
    await withGlobals({ Luker: { getContext() {} } }, () => {
        assert.equal(getTavernHelperGlobalApi(), null);
        assert.equal(getTavernHelperGenerationApi(), null);
        assert.equal(getAiConfigIssue({ enabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model' }), null);
        assert.equal(reads(), 0);
    });
});

test('shared helper discovery retains SillyTavern APIs and cross-window access', async () => {
    const helper = { generateRaw() {}, stopGenerationById() {}, getModelList() {} };
    await withGlobals({ Luker: undefined, TavernHelper: helper }, () => {
        assert.equal(getTavernHelperGlobalApi(), helper);
        assert.equal(getTavernHelperGenerationApi(), helper);
    });
    await withGlobals({ Luker: undefined, TavernHelper: undefined, parent: { TavernHelper: helper } }, () => {
        assert.equal(getTavernHelperGlobalApi(), helper);
        assert.equal(getTavernHelperGenerationApi(), helper);
    });
});

test('capability wait observes delayed helper readiness, times out and never polls Luker', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const helper = { generateRaw() {}, stopGenerationById() {} };
    await withGlobals({ Luker: undefined, TavernHelper: undefined }, async () => {
        const pending = waitForTavernHelperGenerationApi({ timeoutMs: 200, intervalMs: 50 });
        t.mock.timers.tick(50);
        globalThis.TavernHelper = helper;
        t.mock.timers.tick(50);
        assert.equal(await pending, helper);
        delete globalThis.TavernHelper;
        const missing = waitForTavernHelperGenerationApi({ timeoutMs: 100, intervalMs: 25 });
        await t.mock.timers.tick(100);
        assert.equal(await missing, null);
    });
    const reads = trackTavernHelperReads(t);
    await withGlobals({ Luker: { getContext() {} } }, async () => {
        assert.equal(await waitForTavernHelperGenerationApi({ timeoutMs: 1000 }), null);
        assert.equal(reads(), 0);
    });
});


test('maintenance waits for both script APIs, times out for incomplete helpers and never polls Luker', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const api = { updateScriptTreesWith() {} };
    const reads = trackTavernHelperReads(t, api);
    await withGlobals({ Luker: { getContext() {} } }, async () => {
        assert.equal(await waitForTavernHelperScriptApi(), null);
        assert.equal(reads(), 0);
    });
    await withGlobals({ Luker: undefined }, async () => {
        const pending = waitForTavernHelperScriptApi({ timeoutMs: 100 });
        t.mock.timers.tick(100);
        assert.equal(await pending, null);
        const ready = waitForTavernHelperScriptApi({ timeoutMs: 100 });
        api.getScriptTrees = () => [];
        t.mock.timers.tick(50);
        assert.equal(await ready, api);
    });
});

test('Luker clipboard never discovers the legacy helper fallback', async t => {
    initAppContext({ copyText: null });
    const reads = trackTavernHelperReads(t);
    await withGlobals({ Luker: { getContext() {} } }, async () => {
        await assert.rejects(copyDiagnosticText('fixture'), /剪贴板不可用/u);
        assert.equal(reads(), 0);
    });
});

test('capability wait aborts without discovering or generating through a missing helper', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    await withGlobals({ Luker: undefined, TavernHelper: undefined }, async () => {
        const controller = new AbortController();
        const pending = waitForTavernHelperGenerationApi({ timeoutMs: 200, intervalMs: 50, signal: controller.signal });
        controller.abort();
        await t.mock.timers.tick(50);
        await assert.rejects(pending, { name: 'AbortError' });
    });
});


test('helper access has one owner instead of scattered global discovery', () => {
    for (const file of ['generation.js', 'settingsEvents.js', 'connectionEvents.js', 'connectionView.js', 'promptEditor.js', 'composerButton.js']) {
        const source = readFileSync(new URL(`../src/aiRewrite/${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /globalThis\??\.TavernHelper/u);
    }
    const clipboard = readFileSync(new URL('../src/diagnostics/clipboard.js', import.meta.url), 'utf8');
    assert.doesNotMatch(clipboard, /globalThis\??\.TavernHelper/u);
});

test('only explicit legacy maintenance can use script trees and no runtime button listens for legacy events', () => {
    const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    for (const file of ['index.js', 'src/events.js', 'src/aiRewrite/composerButton.js']) {
        assert.doesNotMatch(source(file), /ScriptTrees|TavernHelperScriptApi|manual-ai-rewrite-latest|bindComposerButtonAiRewriteEvent/u);
    }
    assert.doesNotMatch(source('src/aiRewrite/composerButton.js'), /tavernHelper|TavernHelper/u);
    assert.doesNotMatch(source('src/integrations/legacyMaintenance.js'), /globalThis\??\.TavernHelper/u);
});
