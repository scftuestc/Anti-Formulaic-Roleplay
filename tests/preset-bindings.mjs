// Owns ruleset binding controls, reassignment, removal and default selection.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtinPresetName } from '../src/presets/builtin.js';
import { applyCharacterPresetBinding } from '../src/presets/application.js';
import * as presetView from '../src/presets/view.js';
import { presetSelect, mutationButtons, installBindingActions } from './helpers/preset-ui.mjs';

test('native binding controls reflect default changes and disable unavailable actions', t => {
    const { nodes, settings, trigger } = installBindingActions(t, 'Active');
    const button = nodes.get('#blai-default-toggle');
    trigger('#blai-default-toggle');
    assert.equal(settings.defaultPreset, 'Active');
    assert.equal(button.attrs['aria-pressed'], 'true');
    assert.equal(nodes.get('#blai-tools-default-action').text, '取消默认');
    trigger('#blai-default-toggle');
    assert.equal(settings.defaultPreset, '');
    assert.equal(button.attrs['aria-pressed'], 'false');
    assert.equal(nodes.get('#blai-tools-default-action').text, '设为默认');
    settings.activePreset = '';
    presetView.refreshCharacterBindingUi();
    assert.equal(nodes.get('#blai-tools-active-preset').text, '临时规则');
    for (const id of ['#blai-default-toggle', '#blai-bind-current-character', '#blai-bind-current-chat-preset']) {
        assert.equal(nodes.get(id).props.disabled, true);
        assert.equal(nodes.get(id).attrs['aria-pressed'], 'false');
        assert.match(nodes.get(id).attrs.title, /选择.*规则集/u);
    }
});

test('binding rows distinguish an existing assignment from the active ruleset and refresh on fallback', async t => {
    const { settings, nodes, toggle } = installBindingActions(t, 'Active');
    const text = id => nodes.get('#blai-tools-' + id).text;
    settings.defaultPreset = 'Other';
    presetView.refreshCharacterBindingUi();
    assert.equal(text('active-preset'), 'Active');
    assert.match(text('global-preset'), /Other/u);
    assert.equal(text('default-action'), '设为默认');
    assert.equal(text('binding-source'), '角色绑定');
    assert.equal(text('character-action'), '解除绑定');
    assert.equal(text('character-count'), '1');
    assert.equal(text('character-context'), 'Fixture');
    assert.equal(text('character-status'), '已绑定「Active」');
    assert.equal(text('chat-action'), '更换绑定');
    assert.equal(text('chat-context'), 'Completion');
    assert.equal(text('chat-status'), '已绑定「Other」');
    await toggle('character');
    assert.equal(text('active-preset'), 'Other');
    assert.equal(text('default-action'), '取消默认');
    assert.equal(text('binding-source'), '预设绑定');
    assert.equal(text('character-count'), '0');
    assert.equal(text('character-action'), '绑定');
    assert.equal(text('character-context'), 'Fixture');
    assert.equal(text('character-status'), '未绑定');
    assert.equal(text('chat-action'), '解除绑定');
    document.querySelector('#settings_preset_openai').selectedIndex = -1;
    presetView.refreshCharacterBindingUi();
    assert.equal(nodes.get('#blai-bind-current-chat-preset').props.disabled, true);
    assert.match(text('chat-context'), /未选择|未检测到/u);
    assert.equal(text('chat-status'), '');
    assert.equal(text('binding-source'), '全局默认');
});

test('the binding source tracks skipped automatic changes separately from manual selection', async t => {
    const { nodes, settings } = installBindingActions(t, 'Other');
    const source = () => nodes.get('#blai-tools-binding-source').text;
    assert.equal(source(), '手动选择');
    settings.rules[0].name = 'Draft';
    await applyCharacterPresetBinding(true, { confirmUnsaved: async () => false });
    assert.match(source(), /保留当前.*未自动切换/u);
    assert.equal(settings.activePreset, 'Other');
    await applyCharacterPresetBinding(true, { confirmUnsaved: async () => true });
    assert.equal(source(), '角色绑定');
    assert.equal(settings.activePreset, 'Active');
});

test('a same-type change names both rulesets and leaves the original assignment on cancel', async t => {
    const { settings, nodes, toggle, trigger } = installBindingActions(t, 'Active');
    settings.characterBindings = {};
    const pending = toggle('chat-preset');
    const message = nodes.get('#blai-risk-confirm-text').text;
    trigger('#blai-risk-confirm-cancel');
    await pending;
    assert.match(message, /Completion.*Other.*Active/su);
    assert.equal(settings.chatCompletionPresetBindings.Completion, 'Other');
    const retry = toggle('chat-preset');
    trigger('#blai-risk-confirm-ok');
    await retry;
    assert.equal(settings.chatCompletionPresetBindings.Completion, 'Active');
});

test('cross-type confirmation names the target and rechecks the exact assignments before removal', async t => {
    const { settings, nodes, toggle, trigger } = installBindingActions(t, 'Active');
    settings.characterBindings['chid:1'] = 'Active';
    const pending = toggle('chat-preset');
    const message = nodes.get('#blai-risk-confirm-text').text;
    delete settings.characterBindings['chid:1'];
    settings.characterBindings['chid:2'] = 'Active';
    trigger('#blai-risk-confirm-ok');
    await pending;
    assert.match(message, /2 个角色/u);
    assert.match(message, /Completion.*Other.*Active/su);
    assert.equal(settings.chatCompletionPresetBindings.Completion, 'Other');
    assert.equal(settings.characterBindings['chid:2'], 'Active');
});

test('replacing the global default keeps the old default until confirmed', async t => {
    const { settings, nodes, trigger } = installBindingActions(t, 'Active');
    settings.defaultPreset = 'Other';
    const pending = trigger('#blai-default-toggle');
    assert.equal(settings.defaultPreset, 'Other');
    assert.match(nodes.get('#blai-risk-confirm-text').text, /Other.*Active/su);
    trigger('#blai-risk-confirm-ok');
    await pending;
    assert.equal(settings.defaultPreset, 'Active');
});

test('removing the completion binding leaves a simultaneous character binding intact', async t => {
    const { settings, nodes, toggle } = installBindingActions(t, 'Other');
    const button = nodes.get('#blai-bind-current-chat-preset');
    assert.equal(button.attrs['aria-pressed'], 'true');
    assert.equal(button.props.disabled, false);
    assert.match(button.attrs.title, /取消对话补全预设绑定/);
    await toggle('chat-preset');
    assert.equal(button.attrs['aria-pressed'], 'false');
    assert.deepEqual(settings.chatCompletionPresetBindings, {});
    assert.deepEqual(settings.characterBindings, { 'chid:0': 'Active' });
    assert.equal(settings.activePreset, 'Active');
    assert.equal(nodes.get(presetSelect).value, 'Active');
    assert.match(nodes.get('#blai-home-rule-grid').html, /Saved rule/);
    assert.equal(nodes.get('#blai-ai-prompt').value, 'First prompt');
});

test('changing binding type requires confirmation for the same completion and active ruleset', async t => {
    const { settings, trigger, toggle } = installBindingActions(t, 'Active');
    const pending = toggle('chat-preset');
    const completion = document.querySelector('#settings_preset_openai');
    completion.options[0].textContent = 'Changed';
    trigger('#blai-risk-confirm-ok');
    await pending;
    assert.deepEqual(settings.characterBindings, { 'chid:0': 'Active' });
    assert.deepEqual(settings.chatCompletionPresetBindings, { Completion: 'Other' });

    const retry = toggle('chat-preset');
    trigger('#blai-risk-confirm-ok');
    await retry;
    assert.deepEqual(settings.characterBindings, {});
    assert.deepEqual(settings.chatCompletionPresetBindings, { Completion: 'Other', Changed: 'Active' });
});

test('removing the character binding shows the completion rules and controls immediately', async t => {
    const { settings, nodes, toggle } = installBindingActions(t, 'Active');
    settings.defaultPreset = builtinPresetName;
    await toggle('character');
    assert.deepEqual(settings.characterBindings, {});
    assert.deepEqual(settings.chatCompletionPresetBindings, { Completion: 'Other' });
    assert.equal(settings.activePreset, 'Other');
    assert.equal(nodes.get(presetSelect).value, 'Other');
    assert.match(nodes.get('#blai-home-rule-grid').html, /Other group/);
    assert.equal(nodes.get('#blai-ai-prompt').value, 'Second prompt');
    assert.equal(nodes.get('#blai-bind-current-chat-preset').attrs['aria-pressed'], 'true');
    await toggle('chat-preset');
    assert.equal(settings.activePreset, builtinPresetName);
    assert.equal(nodes.get(presetSelect).value, builtinPresetName);
    assert.equal(nodes.get(mutationButtons).props.disabled, true);
});
