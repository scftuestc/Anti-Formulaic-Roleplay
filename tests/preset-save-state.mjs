// Owns ruleset dirty state, save feedback and protection of drafts during switches.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertControl, attribute } from './helpers/markup.mjs';
import { installAppContext } from './helpers/host.mjs';
import { buildPresetEntry } from '../src/presets/model.js';
import { hasActivePresetUnsavedChanges } from '../src/presets/application.js';
import * as presetView from '../src/presets/view.js';
import { markRulesDataDirty } from '../src/rules/state.js';
import { applyRuleEnabledStateToDom } from '../src/rules/view.js';
import { installPresetUi, presetSelect, installBindingActions } from './helpers/preset-ui.mjs';

test('ruleset save state follows both rule and preset-owned AI snapshot changes', t => {
    const { settings, nodes } = installPresetUi(t);
    const saveButton = nodes.get('#blai-preset-save');
    const saveState = nodes.get('#blai-preset-save-state');
    assert.equal(typeof presetView.syncPresetSaveStateUi, 'function');

    presetView.syncPresetSaveStateUi();
    assert.equal(saveState.text, '与规则集一致');
    assert.equal(saveButton.attrs['aria-label'], '更新规则集');

    settings.rules[0].name = 'Dirty rule';
    presetView.syncPresetSaveStateUi();
    assert.equal(saveState.text, '规则集有修改');
    assert.equal(saveState.attrs.role, 'status');
    assert.match(saveButton.attrs['aria-label'], /未保存/u);
    assert.match(saveButton.attrs.title, /规则或提示词/u);

    settings.rules = structuredClone(settings.presets.Active.rules);
    settings.aiRewrite.temperature = 0.9;
    presetView.syncPresetSaveStateUi();
    assert.equal(saveState.text, '与规则集一致');
    settings.aiRewrite.promptTemplate = 'New prompt';
    presetView.syncPresetSaveStateUi();
    assert.equal(saveState.text, '规则集有修改', 'preset-owned AI edits must remain visible');

    settings.presets.Active = buildPresetEntry(settings.rules, settings.aiRewrite);
    presetView.syncPresetSaveStateUi();
    assert.equal(saveState.text, '与规则集一致');
    assert.equal(saveButton.attrs['aria-label'], '更新规则集');
});

test('AI edits reuse the rule comparison without weakening the check before a switch', t => {
    const { settings, nodes } = installPresetUi(t);
    const state = nodes.get('#blai-preset-save-state');
    let reads = 0;
    for (const rule of [settings.rules[0], settings.presets.Active.rules[0]]) {
        const name = rule.name;
        Object.defineProperty(rule, 'name', { get() { reads++; return name; } });
    }
    presetView.syncPresetSaveStateUi();
    assert.ok(reads > 0);
    reads = 0;
    for (const prompt of ['new', 'other', 'First prompt']) {
        settings.aiRewrite.promptTemplate = prompt;
        presetView.syncPresetSaveStateUi({ aiOnly: true });
        assert.equal(state.text, prompt === 'First prompt' ? '与规则集一致' : '规则集有修改');
    }
    assert.equal(reads, 0);
    settings.rules[0].enabled = false;
    assert.equal(hasActivePresetUnsavedChanges(), true);
    markRulesDataDirty();
    presetView.syncPresetSaveStateUi({ aiOnly: true });
    assert.equal(state.text, '规则集有修改');
    settings.presets.Active = buildPresetEntry(settings.rules, settings.aiRewrite);
    presetView.syncPresetSaveStateUi({ aiOnly: true });
    assert.equal(state.text, '与规则集一致');
});

test('single and batch rule toggles synchronize the enabled AI count and save state', t => {
    const { settings, nodes } = installPresetUi(t);
    globalThis.document = { querySelectorAll: () => [] };
    const count = {};
    nodes.set('#blai-ai-rule-count', count);
    nodes.set('#blai-rule-group-count', {});
    for (const id of ['rule-report', 'active-group-count', 'program-rule-count', 'rule-risk-summary', 'show-risk-rules', 'rule-risks', 'no-ai-rules']) {
        nodes.set('#blai-' + id, { props: {} });
    }
    settings.rules = ['A', 'B'].map(name => ({
        name, enabled: true, subRules: [{ rewriteMode: 'ai' }, { rewriteMode: 'ai', enabled: false }],
    }));
    settings.presets.Active = buildPresetEntry(settings.rules, settings.aiRewrite);
    settings.rules[0].enabled = false;
    applyRuleEnabledStateToDom([0], false);
    assert.equal(count.text, '1');
    assert.equal(nodes.get('#blai-active-group-count').text, '1');
    assert.equal(nodes.get('#blai-no-ai-rules').props.hidden, true);
    assert.equal(nodes.get('#blai-preset-save-state').text, '规则集有修改');
    settings.rules[0].enabled = true;
    applyRuleEnabledStateToDom([0, 1], true);
    assert.equal(count.text, '2');
    assert.equal(nodes.get('#blai-active-group-count').text, '2');
    assert.equal(nodes.get('#blai-preset-save-state').text, '与规则集一致');
});

test('switching presets projects rule counts and save state once', t => {
    const { nodes, trigger } = installBindingActions(t, 'Active');
    let counts = 0;
    let saves = 0;
    nodes.set('#blai-ai-rule-count', { set text(value) { counts++; } });
    Object.defineProperty(nodes.get('#blai-preset-save-state'), 'text', { set() { saves++; } });
    nodes.get(presetSelect).value = 'Other';
    trigger(presetSelect, 'change');
    assert.equal(counts, 1);
    assert.equal(saves, 1);
});

test('manual save stores the current snapshot and clears the visible dirty state', (t) => {
    const { settings, nodes, bindActions } = installPresetUi(t);
    const save = t.mock.fn();
    installAppContext(t, { saveSettingsDebounced: save });
    settings.rules[0].name = 'Manual save';
    settings.aiRewrite.promptTemplate = 'Edited prompt';
    presetView.syncPresetSaveStateUi();
    assert.equal(nodes.get('#blai-preset-save-state').text, '规则集有修改');

    const click = bindActions();
    click('#blai-preset-save');

    assert.equal(save.mock.callCount(), 1);
    assert.equal(settings.presets.Active.rules[0].name, 'Manual save');
    assert.equal(settings.presets.Active.aiRewrite.promptTemplate, 'Edited prompt');
    assert.equal(nodes.get('#blai-preset-save-state').text, '与规则集一致');
});

test('temporary rules do not claim that a named ruleset is dirty', t => {
    const { settings, nodes } = installPresetUi(t);
    settings.activePreset = '';
    settings.rules.push({ name: 'Temporary rule', subRules: [] });
    presetView.syncPresetSaveStateUi();
    assert.equal(nodes.get('#blai-preset-save-state').text, '未关联规则集');
    assert.match(nodes.get('#blai-preset-save').attrs['aria-label'], /另存/u);
});

test('ruleset status markup is visible, named and announced without relying on color', () => {
    const tag = assertControl('blai-preset-save-state', 'span', {
        role: 'status', 'aria-live': 'polite', hidden: undefined,
    });
    assert.match(attribute(tag, 'class'), /\bblai-home-preset-save-state\b/u);
    assert.doesNotMatch(tag, /hidden/u);
});

for (const choice of ['cancel', 'discard', 'ok', 'changed']) {
    test('manual switch protects both rules and prompt: ' + choice, async t => {
        const { settings, nodes, trigger } = installBindingActions(t, 'Active');
        settings.rules[0].name = 'draft';
        settings.aiRewrite.promptTemplate = 'draft prompt';
        nodes.get(presetSelect).value = 'Other';
        const pending = trigger(presetSelect, 'change');
        assert.equal(settings.activePreset, 'Active');
        assert.equal(nodes.get(presetSelect).value, 'Active');
        if (choice === 'changed') settings.rules[0].name = 'newer';
        trigger('#blai-risk-confirm-' + (choice === 'changed' ? 'ok' : choice));
        await pending;
        const stayed = ['changed', 'cancel'].includes(choice);
        assert.equal(settings.activePreset, stayed ? 'Active' : 'Other');
        assert.equal(settings.presets.Active.rules[0].name, choice === 'ok' ? 'draft' : 'Saved rule');
        assert.equal(settings.aiRewrite.promptTemplate, stayed ? 'draft prompt' : 'Second prompt');
        assert.equal(settings.presets.Active.aiRewrite.promptTemplate, choice === 'ok' ? 'draft prompt' : 'First prompt');
    });
}

test('a temporary draft cannot be silently discarded by manual switching', async t => {
    const { settings, nodes, trigger } = installBindingActions(t, 'Active');
    settings.activePreset = '';
    nodes.get(presetSelect).value = 'Other';
    const pending = trigger(presetSelect, 'change');
    trigger('#blai-risk-confirm-cancel');
    await pending;
    assert.equal(settings.activePreset, '');
    assert.equal(settings.rules[0].name, 'Saved rule');
});
