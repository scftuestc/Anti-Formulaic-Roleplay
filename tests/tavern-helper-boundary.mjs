import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { getTavernHelperGenerationApi, getTavernHelperGlobalApi } from '../src/integrations/tavernHelper.js';
import { copyDiagnosticText } from '../src/diagnostics/clipboard.js';
import { getAiConfigIssue } from '../src/aiRewrite/task.js';
import { initAppContext } from '../src/host/appContext.js';

async function withGlobals(values, run) {
    const previous = new Map();
    for (const [key, value] of Object.entries(values)) {
        previous.set(key, globalThis[key]);
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
    }
    try { return await run(); }
    finally {
        for (const [key, value] of previous) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
        }
    }
}

const throwingHelper = {
    get generateRaw() { throw new Error('Luker must not discover TavernHelper'); },
    get builtin() { throw new Error('Luker must not discover TavernHelper'); },
};

test('shared helper discovery refuses Luker before reading the helper global', async () => {
    await withGlobals({ Luker: { getContext() {} }, TavernHelper: throwingHelper }, () => {
        assert.equal(getTavernHelperGlobalApi(), null);
        assert.equal(getTavernHelperGenerationApi(), null);
        assert.equal(getAiConfigIssue({ enabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model' }), null);
    });
});

test('shared helper discovery retains SillyTavern APIs and cross-window access', async () => {
    const helper = { generateRaw() {}, getModelList() {} };
    await withGlobals({ Luker: undefined, TavernHelper: helper }, () => {
        assert.equal(getTavernHelperGlobalApi(), helper);
        assert.equal(getTavernHelperGenerationApi(), helper);
    });
    await withGlobals({ Luker: undefined, TavernHelper: undefined, parent: { TavernHelper: helper } }, () => {
        assert.equal(getTavernHelperGlobalApi(), helper);
        assert.equal(getTavernHelperGenerationApi(), helper);
    });
});

test('Luker clipboard never discovers the legacy helper fallback', async () => {
    initAppContext({ copyText: null });
    await withGlobals({ Luker: { getContext() {} }, TavernHelper: throwingHelper }, async () => {
        await assert.rejects(copyDiagnosticText('fixture'), /剪贴板不可用/u);
    });
});

test('helper access has one owner instead of scattered global discovery', () => {
    for (const file of ['generation.js', 'settingsEvents.js', 'composerButton.js']) {
        const source = readFileSync(new URL(`../src/aiRewrite/${file}`, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /globalThis\??\.TavernHelper/u);
    }
    const clipboard = readFileSync(new URL('../src/diagnostics/clipboard.js', import.meta.url), 'utf8');
    assert.doesNotMatch(clipboard, /globalThis\??\.TavernHelper/u);
});
