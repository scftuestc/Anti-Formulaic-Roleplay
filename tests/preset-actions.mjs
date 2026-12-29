// Owns ruleset creation, export, mutation guards, restoration and save-as actions.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertControl, markup } from './helpers/markup.mjs';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { installGlobals, restoreAfter } from './helpers/globals.mjs';
import { buildPresetEntry } from '../src/presets/model.js';
import { buildBuiltinPresetEntry, builtinPresetName } from '../src/presets/builtin.js';
import * as presetView from '../src/presets/view.js';
import {
    installPresetUi, presetSelect, mutationButtons, installBindingActions,
} from './helpers/preset-ui.mjs';

test('home and tools expose a single native button per ruleset action', () => {
    assert.doesNotMatch(markup, /data-blai-click-proxy|blai-hidden-real-controls|blai-bind-menu|blai-tools-preset-select/u);
    for (const id of ['preset-new', 'preset-rename', 'preset-import', 'preset-export', 'preset-delete',
        'default-toggle', 'bind-current-character', 'bind-current-chat-preset']) {
        const button = assertControl('blai-' + id, 'button', { hidden: undefined });
        assert.doesNotMatch(button, /\bhidden\b|tabindex="-1"/u);
    }
});

test('extension preset UI uses ruleset terminology instead of archive wording', () => {
    const sourcePaths = [
        '../src/events.js',
        '../src/deepClean/view.js',
        '../src/presets/application.js',
        '../src/presets/builtin.js',
        '../src/presets/view.js',
        '../src/rules/events.js',
        '../src/rules/view.js',
        '../src/rules/editorView.js',
        '../src/rules/replacementEditor.js',
        '../src/rules/subruleEvents.js',
        '../src/rules/search.js',
        '../src/rules/batch.js',
        '../src/ui/shell.js',
        '../src/ui/tour.js',
    ];
    assert.doesNotMatch(markup, /存档|净化预设|AI 生成限制/u);
    for (const path of sourcePaths) {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /存档|净化预设|AI 生成限制/u, path);
    }
    for (const file of ['events', 'draft', 'importExport']) {
        const source = readFileSync(new URL('../src/presets/' + file + '.js', import.meta.url), 'utf8');
        assert.doesNotMatch(source, /存档|净化预设|AI 生成限制|导入预设|当前预设|新预设|预设名称/u);
    }

    const apiPresetNew = assertControl('blai-ai-api-preset-new', 'button', {});
    assert.match(apiPresetNew, /将当前 API 配置另存为新 API 预设/u);
});

test('ruleset download keeps prompts and rules but excludes live, saved and nested API settings', async t => {
    const { settings, bindActions } = installPresetUi(t);
    const click = bindActions();
    const connection = {
        providerId: 'vertexai', vertexAuth: 'oauth', vertexProject: 'fixture-project', vertexRegion: 'fixture-region',
        baseUrl: 'https://fixture.invalid', apiKey: 'fixture-only', model: 'fixture-model', modelOptions: ['fixture-model'],
        additionalParameters: '{"private":"fixture"}', xmlScopeTag: 'private-tag', temperature: 0.8,
    };
    Object.assign(settings.aiRewrite, connection, { apiPresets: { Private: connection }, activeApiPreset: 'Private' });
    const rule = { targets: ['old'], replacements: ['new'], rewriteMode: 'ai', aiPromptTemplate: 'Rule prompt' };
    const legacy = {
        provider: 'custom', providerThinking: 'enabled', manualModels: ['fixture-model'], independentApiPreset: true,
        customIncludeHeaders: 'fixture-header', customIncludeBody: 'fixture-body', customExcludeBody: 'fixture-field',
        custom_include_headers: { Authorization: 'fixture-only' }, custom_include_body: {}, custom_exclude_body: [],
        beforeIndependent: { promptTemplate: 'fixture-prompt' }, custom_api: { key: 'fixture-only' },
        proxy_password: 'fixture-only', custom_url: 'https://fixture.invalid',
    };
    settings.rules[0].subRules.push({ ...rule, ...connection, ...legacy, apiPresets: { Private: connection }, activeApiPreset: 'Private' });
    const before = structuredClone(settings);
    const link = { click: t.mock.fn() };
    document.createElement = () => link;
    const create = t.mock.method(URL, 'createObjectURL', () => 'blob:fixture');
    const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
    click('#blai-preset-export');
    assert.equal(link.click.mock.callCount(), 1);
    assert.equal(link.href, 'blob:fixture');
    assert.equal(link.download, 'Active.json');
    assert.deepEqual(revoke.mock.calls.map(call => call.arguments), [['blob:fixture']]);
    const payload = JSON.parse(await create.mock.calls[0].arguments[0].text());
    assert.deepEqual(payload, {
        type: 'veridis-rewrite-preset', version: 2,
        rules: [{ name: 'Saved rule', subRules: [rule] }],
        aiRewrite: { promptTemplate: 'First prompt', promptProtocolVersion: defaultAiRewriteSettings.promptProtocolVersion },
    });
    assert.deepEqual(settings, before);
});

test('switching from the built-in ruleset unlocks rename and delete on both controls', t => {
    const { nodes, trigger } = installBindingActions(t, builtinPresetName);
    assert.equal(nodes.get(mutationButtons).props.disabled, true);
    assert.equal(nodes.get(mutationButtons).attrs['aria-disabled'], 'true');
    nodes.get(presetSelect).value = 'Active';
    trigger(presetSelect, 'change');
    assert.equal(nodes.get(mutationButtons).props.disabled, false);
    assert.equal(nodes.get(mutationButtons).attrs['aria-disabled'], 'false');
});

for (const action of ['rename', 'delete']) {
    test(`the ${action} handler protects the built-in ruleset even if invoked directly`, async t => {
        const save = t.mock.fn();
        const { settings, nodes, trigger } = installBindingActions(t, builtinPresetName, save);
        settings.defaultPreset = builtinPresetName;
        settings.characterBindings['chid:0'] = builtinPresetName;
        settings.chatCompletionPresetBindings.Completion = builtinPresetName;
        const before = structuredClone(settings);
        const prompt = t.mock.fn(() => 'Renamed');
        restoreAfter(t, installGlobals({ prompt }));
        const pending = trigger('#blai-preset-' + action);
        // Approve an unexpected confirmation so a broken guard cannot pass by leaving the dialog open.
        const confirmation = nodes.get('#blai-risk-confirm-text').text;
        if (confirmation) trigger('#blai-risk-confirm-ok');
        await pending;
        assert.deepEqual(settings, before);
        assert.equal(prompt.mock.callCount(), 0);
        assert.equal(confirmation, undefined);
        assert.equal(save.mock.callCount(), 0);
    });
}

test('a custom ruleset can be renamed and deleted with its bindings through the same controls', async t => {
    const save = t.mock.fn();
    const { settings, nodes, trigger } = installBindingActions(t, 'Active', save);
    settings.defaultPreset = 'Active';
    const original = structuredClone(settings.presets.Active);
    restoreAfter(t, installGlobals({ prompt: () => 'Renamed' }));
    await trigger('#blai-preset-rename');
    assert.equal(settings.activePreset, 'Renamed');
    assert.deepEqual(settings.presets.Renamed, original);
    assert.equal(Object.hasOwn(settings.presets, 'Active'), false);
    assert.equal(settings.defaultPreset, 'Renamed');
    assert.equal(settings.characterBindings['chid:0'], 'Renamed');
    assert.equal(save.mock.callCount(), 1);
    const pending = trigger('#blai-preset-delete');
    assert.match(nodes.get('#blai-risk-confirm-text').text, /Renamed/u);
    assert.deepEqual(settings.presets.Renamed, original);
    trigger('#blai-risk-confirm-ok');
    await pending;
    assert.equal(Object.hasOwn(settings.presets, 'Renamed'), false);
    assert.equal(settings.activePreset, '');
    assert.equal(settings.defaultPreset, '');
    assert.deepEqual(settings.characterBindings, {});
    assert.equal(settings.chatCompletionPresetBindings.Completion, 'Other');
    assert.equal(save.mock.callCount(), 2);
});

test('local recommendations back up saved and draft content without replacing a namesake or changing bindings', async t => {
    const { settings, nodes, trigger } = installBindingActions(t, builtinPresetName);
    settings.presets['默认规则集（备份）'] = buildPresetEntry([], { promptTemplate: 'existing' });
    const saved = structuredClone(settings.presets[builtinPresetName]);
    settings.rules[0].name = 'draft';
    settings.aiRewrite.promptTemplate = 'draft prompt';
    settings.aiRewrite.temperature = 0.85;
    settings.defaultPreset = 'Other';
    presetView.syncPresetSaveStateUi();
    assert.equal(nodes.get('#blai-builtin-update').props.hidden, false);
    assert.match(nodes.get('#blai-builtin-summary').text, /推荐.*v2/u);
    const pending = trigger('#blai-builtin-backup-update');
    trigger('#blai-risk-confirm-ok');
    await pending;
    assert.equal(settings.presets['默认规则集（备份）'].aiRewrite.promptTemplate, 'existing');
    assert.deepEqual(settings.presets['默认规则集（备份） (2)'], saved);
    assert.equal(settings.presets['默认规则集（草稿）'].aiRewrite.promptTemplate, 'draft prompt');
    assert.equal(settings.presets['默认规则集（草稿）'].rules[0].name, 'draft');
    assert.deepEqual(settings.presets[builtinPresetName], buildBuiltinPresetEntry());
    assert.deepEqual(settings.rules, settings.presets[builtinPresetName].rules);
    assert.equal(settings.builtinRulesVersion, 2);
    assert.equal(settings.aiRewrite.temperature, 0.85);
    assert.equal(settings.defaultPreset, 'Other');
    assert.equal(settings.characterBindings['chid:0'], 'Active');
    assert.equal(nodes.get('#blai-builtin-actions').props.hidden, true);
    assert.equal(nodes.get('#blai-preset-save-state').text, '与规则集一致');
});

for (const reason of ['cancel', 'switch', 'edited', 'saved', 'confirmed']) {
    test(`restore recommendations requires a fresh confirmation (${reason})`, async t => {
        const { settings, nodes, trigger } = installBindingActions(t, builtinPresetName);
        const pending = trigger('#blai-builtin-restore');
        if (reason === 'switch') settings.activePreset = 'Other';
        if (reason === 'edited') settings.aiRewrite.promptTemplate = 'new draft';
        if (reason === 'saved') settings.presets[builtinPresetName].rules[0].name = 'external change';
        const before = structuredClone(settings);
        trigger(reason === 'cancel' ? '#blai-risk-confirm-cancel' : '#blai-risk-confirm-ok');
        await pending;
        if (reason === 'confirmed') {
            assert.deepEqual(settings.presets[builtinPresetName], buildBuiltinPresetEntry());
            assert.deepEqual(Object.keys(settings.presets), Object.keys(before.presets));
        } else assert.deepEqual(settings, before);
        settings.activePreset = 'Active';
        presetView.syncPresetSaveStateUi();
        assert.equal(nodes.get('#blai-builtin-update').props.hidden, true);
    });
}

for (const selector of ['#blai-preset-save', '#blai-preset-new']) {
    test(`${selector} names temporary rules without clearing their content or AI settings`, async (t) => {
        const { settings, bindActions } = installPresetUi(t);
        settings.activePreset = '';
        settings.rules[0].name = 'Temporary edit';
        settings.aiRewrite.promptTemplate = 'Edited prompt';
        const expected = buildPresetEntry(settings.rules, settings.aiRewrite);
        const click = bindActions(' Draft ');
        await click(selector);

        assert.equal(settings.activePreset, 'Draft');
        assert.deepEqual(settings.rules, expected.rules);
        assert.deepEqual(settings.presets.Draft, expected);
        settings.rules[0].name = 'Later edit';
        assert.equal(settings.presets.Draft.rules[0].name, 'Temporary edit');
    });
}

for (const name of [null, '  ', ' Active ']) {
    test(`cancelled or unavailable name ${JSON.stringify(name)} leaves the temporary draft intact`, async (t) => {
        const { settings, bindActions } = installPresetUi(t);
        settings.activePreset = '';
        const before = structuredClone(settings);
        const click = bindActions(name);
        await click('#blai-preset-new');
        assert.deepEqual(settings, before);
    });
}

test('creating an empty ruleset saves pending AI changes only after confirmation', async (t) => {
    const { settings, nodes, bindActions } = installPresetUi(t);
    settings.aiRewrite.promptTemplate = 'Edited prompt';
    const before = structuredClone(settings);
    const click = bindActions('New');
    const pending = click('#blai-preset-new');
    assert.deepEqual(settings, before);
    click('#blai-risk-confirm-ok');
    await pending;

    assert.deepEqual(settings.presets.Active, buildPresetEntry(before.rules, before.aiRewrite));
    assert.deepEqual(settings.presets.New, buildPresetEntry([], before.aiRewrite));
    assert.equal(settings.activePreset, 'New');
    assert.deepEqual(settings.rules, []);
    assert.equal(nodes.get('#blai-preset-save-state').text, '与规则集一致');
});

test('cancelling creation keeps pending rule edits and the saved snapshot unchanged', async (t) => {
    const { settings, nodes, bindActions } = installPresetUi(t);
    settings.rules[0].name = 'Dirty';
    presetView.syncPresetSaveStateUi();
    const before = structuredClone(settings);
    const click = bindActions('New');
    const pending = click('#blai-preset-new');
    click('#blai-risk-confirm-cancel');
    await pending;
    assert.deepEqual(settings, before);
    assert.equal(nodes.get('#blai-preset-save-state').text, '规则集有修改');
});

for (const changed of ['active preset', 'target name']) {
    test(`creation is abandoned if the ${changed} changes during confirmation`, async (t) => {
        const { settings, bindActions } = installPresetUi(t);
        settings.rules[0].name = 'Dirty';
        const click = bindActions('New');
        const pending = click('#blai-preset-new');
        if (changed === 'active preset') settings.activePreset = '';
        else settings.presets.New = buildPresetEntry(settings.rules, settings.aiRewrite);
        const before = structuredClone(settings);
        click('#blai-risk-confirm-ok');
        await pending;
        assert.deepEqual(settings, before);
    });
}

test('revert and save-as keep originals, bindings and API settings independent', async t => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'prompt');
    const { settings, trigger } = installBindingActions(t, 'Active');
    settings.aiRewrite.model = 'fixture';
    settings.rules[0].name = 'changed';
    const revert = trigger('#blai-preset-revert');
    trigger('#blai-risk-confirm-ok');
    await revert;
    assert.equal(settings.rules[0].name, 'Saved rule');
    settings.rules[0].name = 'draft';
    restoreAfter(t, installGlobals({ prompt: () => 'Copy' }));
    t.after(() => assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'prompt'), previous));
    await trigger('#blai-preset-copy');
    settings.rules[0].name = 'changed again';
    assert.equal(settings.presets.Copy.rules[0].name, 'draft');
    assert.equal(settings.activePreset, 'Copy');
    assert.equal(settings.presets.Active.rules[0].name, 'Saved rule');
    assert.equal(settings.characterBindings['chid:0'], 'Active');
    assert.equal(settings.aiRewrite.model, 'fixture');
});
