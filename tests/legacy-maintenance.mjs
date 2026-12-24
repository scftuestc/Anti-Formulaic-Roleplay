import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { requestLegacyComposerButtonCleanup } from '../src/integrations/legacyMaintenance.js';
import { installGlobals } from './helpers/globals.mjs';
import { trackTavernHelperReads } from './helpers/host.mjs';
import { installToastStub, makeHelper, makeLegacyScript } from './helpers/legacy-composer.mjs';

const cleanup = () => requestLegacyComposerButtonCleanup(() => true);

test('legacy maintenance does not discover TavernHelper before confirmation', async t => {
    const reads = trackTavernHelperReads(t, makeHelper([makeLegacyScript()]));
    const result = await requestLegacyComposerButtonCleanup(message => {
        assert.match(message, /停用/u);
        assert.match(message, /内置/u);
        return false;
    });
    assert.deepEqual(result, { status: 'cancelled', removed: 0 });
    assert.equal(reads(), 0);
});

test('maintenance recognizes both historical descriptions and only boolean enable switches at any folder depth', async t => {
    const messages = installToastStub(t);
    const script = makeLegacyScript();
    const disabled = { ...script, enabled: false, info: '由 AI八股智能替换管理，请在插件的「设置」中启用或停用。' };
    const buttonOff = { ...script, button: { ...script.button, enabled: false } };
    const bothOff = { ...buttonOff, enabled: false };
    const other = { ...script, id: 'other' };
    const folder = { type: 'folder', name: 'outer', scripts: [
        disabled, { type: 'folder', name: 'inner', scripts: [buttonOff, other, bothOff] },
    ] };
    const helper = makeHelper([script, folder]);
    t.after(installGlobals({ TavernHelper: helper }));
    assert.deepEqual(await cleanup(), { status: 'cleaned', removed: 4 });
    assert.deepEqual(helper.getScriptTrees(), [{ ...folder, scripts: [{ ...folder.scripts[1], scripts: [other] }] }]);
    assert.equal(folder.scripts[1].scripts.length, 3, 'the input tree is not mutated');
    assert.deepEqual(helper.updates[0].options, { type: 'global' });
    assert.ok(messages.some(message => /内置/u.test(message)));
    assert.deepEqual(await cleanup(), { status: 'unchanged', removed: 0 });
    assert.equal(helper.updates.length, 1);
});

test('same-ID scripts with custom fields, content, labels, visibility or non-boolean flags are preserved', async t => {
    installToastStub(t);
    const canonical = makeLegacyScript();
    const replacedField = { ...canonical, custom: true };
    delete replacedField.data;
    const modified = [null, [], '', false, { custom: true }, new Map([['user', 1]])]
        .map(data => ({ ...canonical, data }));
    const customButton = makeLegacyScript();
    customButton.button.buttons[0].visible = false;
    modified.push(customButton,
        { ...canonical, enabled: false, content: '// changed' },
        { ...canonical, enabled: false, name: 'edited' },
        { ...canonical, info: 'changed' },
        { ...canonical, enabled: 0 },
        { ...canonical, button: { ...canonical.button, enabled: null } },
        { ...canonical, export_with: { ...canonical.export_with, button: false } },
    );
    const folder = { type: 'folder', name: 'user', scripts: [canonical, ...modified] };
    const expected = structuredClone([replacedField, { ...folder, scripts: modified }]);
    const helper = makeHelper([canonical, replacedField, folder]);
    t.after(installGlobals({ TavernHelper: helper }));
    assert.deepEqual(await cleanup(), { status: 'cleaned', removed: 2 });
    assert.deepEqual(helper.getScriptTrees(), expected);
    assert.deepEqual(await cleanup(), { status: 'unchanged', removed: 0 });
    assert.equal(helper.updates.length, 1);
});

test('maintenance uses the latest global tree in the updater and waits for write completion before verification', async t => {
    installToastStub(t);
    const original = makeLegacyScript();
    const edited = { ...original, content: '// changed after scan' };
    const added = { id: 'new' };
    let trees = [original, original];
    let reads = 0;
    t.after(installGlobals({ TavernHelper: {
        async getScriptTrees(options) {
            assert.deepEqual(options, { type: 'global' });
            reads++;
            return structuredClone(trees);
        },
        async updateScriptTreesWith(update) {
            const next = update([edited, added, original]);
            await Promise.resolve();
            trees = next;
        },
    } }));
    assert.deepEqual(await cleanup(), { status: 'cleaned', removed: 1 });
    assert.equal(reads, 2);
    assert.deepEqual(trees, [edited, added]);
});

test('an edit between scan and update is preserved even when it removes the last matching script', async t => {
    installToastStub(t);
    const canonical = makeLegacyScript();
    const edited = [{ ...canonical, content: '// changed' }];
    let trees = [canonical];
    t.after(installGlobals({ TavernHelper: {
        getScriptTrees() { return trees; },
        updateScriptTreesWith(update) { trees = update(edited); },
    } }));
    assert.deepEqual(await cleanup(), { status: 'unchanged', removed: 0 });
    assert.equal(trees, edited);
});

test('maintenance verifies partial changes even if the helper rejects after running the updater', async t => {
    installToastStub(t);
    const script = makeLegacyScript();
    let trees = [script, script];
    t.after(installGlobals({ TavernHelper: {
        getScriptTrees() { return trees; },
        async updateScriptTreesWith(update) {
            update(trees);
            trees = [script];
            throw new Error('interrupted after partial write');
        },
    } }));
    assert.deepEqual(await cleanup(), { status: 'partial', removed: 1, remaining: 1 });
});

test('maintenance reports a partial write with actual remaining matches, never blanket success', async t => {
    const messages = installToastStub(t);
    const script = makeLegacyScript();
    let trees = [script, script];
    t.after(installGlobals({ TavernHelper: {
        getScriptTrees() { return trees; },
        updateScriptTreesWith(update) { update(trees); trees = [script]; },
    } }));
    assert.deepEqual(await cleanup(), { status: 'partial', removed: 1, remaining: 1 });
    assert.ok(messages.some(message => /仍有 1/u.test(message)));
    assert.ok(!messages.some(message => /清理完成/u.test(message)));
});

for (const failure of ['no-op', 'false', 'skipped updater', 'rejected', 'invalid initial tree', 'invalid readback', 'readback error']) {
    test('maintenance rejects unconfirmed removal: ' + failure, async t => {
        const messages = installToastStub(t);
        let trees = [makeLegacyScript()];
        let writes = 0;
        t.after(installGlobals({ TavernHelper: {
            getScriptTrees() {
                if (failure === 'invalid initial tree') return {};
                if (writes && failure === 'readback error') throw new Error('readback failed');
                if (writes && failure === 'invalid readback') return null;
                return trees;
            },
            async updateScriptTreesWith(update) {
                writes++;
                if (failure === 'skipped updater') return;
                const next = update(trees);
                if (failure === 'rejected') throw new Error('update failed');
                if (failure !== 'no-op') trees = next;
                if (failure === 'false') return false;
            },
        } }));
        const result = await cleanup();
        assert.equal(result.removed, 0);
        assert.equal(result.status, failure.includes('readback') ? 'unverified' : 'failed');
        assert.equal(writes, failure === 'invalid initial tree' ? 0 : 1);
        assert.ok(messages.some(message => /失败|无法确认/u.test(message)));
        assert.ok(!messages.some(message => /清理完成/u.test(message)));
    });
}

test('legacy maintenance is an explicit tools action rather than an automatic helper dependency', () => {
    const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
    const events = readFileSync(new URL('../src/events.js', import.meta.url), 'utf8');
    assert.match(markup, /id="blai-legacy-composer-cleanup"/u);
    assert.match(markup, /不会在启动时自动检查/u);
    assert.match(markup, /确认后.*停用.*不影响内置.*按钮/u);
    assert.match(events, /#blai-legacy-composer-cleanup/u);
    assert.match(events, /requestLegacyComposerButtonCleanup\(\)/u);
});
