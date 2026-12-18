import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { copyDiagnosticText } from '../src/diagnostics/clipboard.js';

const previousHelper = globalThis.TavernHelper;
afterEach(() => {
    initAppContext({ copyText: null });
    if (previousHelper === undefined) delete globalThis.TavernHelper;
    else globalThis.TavernHelper = previousHelper;
});

test('extension entry injects the optional clipboard export from the host utilities', () => {
    const entry = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    const utils = entry.match(/import \* as (\w+) from ['"]\.\.\/\.\.\/\.\.\/utils\.js['"]/u);
    assert.ok(utils, 'host utilities must be imported at the extension entry');
    assert.ok(entry.includes('copyText: ' + utils[1] + '.copyText'));
    assert.ok(entry.includes('download: ' + utils[1] + '.download'));
    assert.match(entry, /getExtensionManifest\?\.\(externalId\)\?\.version/);
});

test('diagnostic copying uses host clipboard without inspecting TavernHelper', async () => {
    const copied = [];
    initAppContext({ copyText: async text => { copied.push(text); } });
    globalThis.TavernHelper = {
        get builtin() { throw new Error('host clipboard must not inspect TavernHelper'); },
    };
    await copyDiagnosticText('sanitized diagnostic fixture');
    assert.deepEqual(copied, ['sanitized diagnostic fixture']);
});

test('diagnostic copying retains the legacy clipboard fallback', async () => {
    const copied = [];
    initAppContext({ copyText: null });
    globalThis.TavernHelper = { builtin: { copyText: text => { copied.push(text); } } };
    await copyDiagnosticText('legacy fixture');
    assert.deepEqual(copied, ['legacy fixture']);
});

test('diagnostic copying rejects when neither clipboard is available', async () => {
    initAppContext({ copyText: null });
    delete globalThis.TavernHelper;
    await assert.rejects(copyDiagnosticText('fixture'), /剪贴板不可用/u);
});
