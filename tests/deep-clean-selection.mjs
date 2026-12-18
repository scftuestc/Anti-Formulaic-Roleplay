import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { installFakeHost, makeSettings } from './helpers/host.mjs';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import {
    cancelDeepCleanInitialSelection, chooseDeepCleanQuickSelection, getDeepCleanInitialSelection,
    requestDeepCleanStop, runDeepCleanScan, setDeepCleanFinalSelection, setDeepCleanLocalOption,
    setDeepCleanSpecifiedCharacters, startDeepCleanRun,
} from '../src/deepClean/lifecycle.js';

function selectionHost(t) {
    t.after(installGlobals({ Luker: undefined, CultivationRuleRouter: undefined, TavernHelper: undefined, fetch: undefined }));
    installFakeHost({
        context: { characters: [{ avatar: 'fixture.png' }], getWorldInfoNames: () => [], loadWorldInfo() {} },
        settings: makeSettings({ presets: { fixture: { rules: [] } } }),
    });
    const paths = [];
    globalThis.fetch = async path => {
        paths.push(path);
        return { ok: true, json: async () => path === '/api/characters/get' ? { data: {} } : [] };
    };
    t.after(() => {
        cancelDeepCleanInitialSelection();
        deepCleanRuntimeState.deepCleanPhase = null;
        deepCleanRuntimeState.deepCleanSelection = null;
    });
    return paths;
}

test('Deep Clean freezes the validated selection before reading the first resource', async (t) => {
    const paths = selectionHost(t);
    const selection = await startDeepCleanRun();
    chooseDeepCleanQuickSelection('specified-characters');
    setDeepCleanSpecifiedCharacters(['fixture.png', 'missing', 'fixture.png']);
    assert.deepEqual(selection.characterKeys, ['fixture.png']);
    setDeepCleanLocalOption('programApplyPolicy', 'review');
    const pending = runDeepCleanScan();
    assert.equal(getDeepCleanInitialSelection(), null);
    assert.equal(setDeepCleanFinalSelection('character', []), null);
    assert.equal(setDeepCleanLocalOption('programApplyPolicy', 'direct'), null);
    selection.characterKeys.length = 0;
    selection.programApplyPolicy = 'direct';
    const { input } = await pending;
    assert.deepEqual(input.characterKeys, ['fixture.png']);
    assert.equal(input.programApplyPolicy, 'review');
    assert.equal(input.presetName, 'fixture');
    assert.ok(Object.isFrozen(input.preset.rules));
    assert.equal(paths.filter(path => path === '/api/characters/get').length, 1);
});

test('Deep Clean capability failure keeps the same selection without reading content', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const paths = selectionHost(t);
    const selection = await startDeepCleanRun();
    selection.processingMode = 'program-ai';
    selection.characterKeys = ['fixture.png'];
    const pending = runDeepCleanScan();
    t.mock.timers.tick(2000);
    await assert.rejects(pending, /stopGenerationById/);
    assert.equal(getDeepCleanInitialSelection(), selection);
    assert.deepEqual(paths, ['/api/avatars/get', '/api/characters/chats']);
    selection.processingMode = 'program';
    assert.ok((await runDeepCleanScan()).scanResult);
    assert.equal(paths.at(-1), '/api/characters/get');
});

for (const action of ['cancel', 'stop']) {
    test(`Deep Clean ${action} during helper discovery cannot freeze or read for an obsolete selection`, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        const paths = selectionHost(t);
        const selection = await startDeepCleanRun();
        selection.processingMode = 'program-ai';
        selection.characterKeys = ['fixture.png'];
        const pending = runDeepCleanScan();
        if (action === 'cancel') cancelDeepCleanInitialSelection();
        else requestDeepCleanStop();
        const next = await startDeepCleanRun();
        globalThis.TavernHelper = { generateRaw() {}, stopGenerationById() {} };
        t.mock.timers.tick(50);
        assert.equal(await pending, null);
        assert.equal(getDeepCleanInitialSelection(), next);
        assert.equal(paths.includes('/api/characters/get'), false);
    });
}

test('late inventory results cannot replace a reopened Deep Clean workspace', async (t) => {
    const paths = selectionHost(t);
    const fetchNext = globalThis.fetch;
    const inventory = deferred();
    const delayed = t.mock.fn(path => path === '/api/avatars/get' ? inventory.promise : fetchNext(path));
    globalThis.fetch = delayed;
    const pending = startDeepCleanRun();
    assert.equal(delayed.mock.calls[0].arguments[0], '/api/avatars/get');
    cancelDeepCleanInitialSelection();
    globalThis.fetch = fetchNext;
    const next = await startDeepCleanRun();
    inventory.resolve({ ok: true, json: async () => [] });
    assert.equal(await pending, null);
    assert.equal(getDeepCleanInitialSelection(), next);
    assert.deepEqual(paths, ['/api/avatars/get', '/api/characters/chats']);
});

test('a superseded content read cannot publish scan progress or a result for a new selection', async (t) => {
    selectionHost(t);
    const selection = await startDeepCleanRun();
    selection.characterKeys = ['fixture.png'];
    const fetchNext = globalThis.fetch;
    const read = deferred();
    const delayed = t.mock.fn(() => read.promise);
    globalThis.fetch = delayed;
    const stages = [];
    const pending = runDeepCleanScan({ onProgress: progress => stages.push(progress.stage) });
    assert.equal(delayed.mock.calls[0].arguments[0], '/api/characters/get');
    globalThis.fetch = fetchNext;
    const next = await startDeepCleanRun();
    stages.length = 0;
    read.resolve({ ok: true, json: async () => ({ data: {} }) });
    assert.equal(await pending, null);
    assert.deepEqual(stages, []);
    assert.equal(getDeepCleanInitialSelection(), next);
});
