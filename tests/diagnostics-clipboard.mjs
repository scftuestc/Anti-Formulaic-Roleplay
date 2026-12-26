import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { installAppContext } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { copyDiagnosticText } from '../src/diagnostics/clipboard.js';

test('extension entry injects the optional clipboard export from the host utilities', () => {
    const entry = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    const utils = entry.match(/import \* as (\w+) from ['"]\.\.\/\.\.\/\.\.\/utils\.js['"]/u);
    assert.ok(utils, 'host utilities must be imported at the extension entry');
    assert.ok(entry.includes('copyText: ' + utils[1] + '.copyText'));
    assert.ok(entry.includes('download: ' + utils[1] + '.download'));
    assert.match(entry, /getExtensionManifest\?\.\(externalId\)\?\.version/);
});

test('diagnostic copying uses host clipboard without inspecting TavernHelper', async t => {
    const copied = [];
    installAppContext(t, { copyText: async text => { copied.push(text); } });
    const read = t.mock.fn();
    t.after(installGlobals({ get TavernHelper() { return read(); } }));
    await copyDiagnosticText('sanitized diagnostic fixture');
    assert.deepEqual(copied, ['sanitized diagnostic fixture']);
    assert.equal(read.mock.callCount(), 0);
});

test('diagnostic copying retains the legacy clipboard fallback', async t => {
    const copied = [];
    installAppContext(t, { copyText: null });
    t.after(installGlobals({ TavernHelper: { builtin: { copyText: text => { copied.push(text); } } } }));
    await copyDiagnosticText('legacy fixture');
    assert.deepEqual(copied, ['legacy fixture']);
});

test('diagnostic copying rejects when neither clipboard is available', async t => {
    installAppContext(t, { copyText: null });
    t.after(installGlobals({ TavernHelper: undefined }));
    await assert.rejects(copyDiagnosticText('fixture'), /剪贴板不可用/u);
});
