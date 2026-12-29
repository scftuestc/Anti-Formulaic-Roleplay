import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { installAppContext, installDocumentStub, installFakeHost } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { defaultAiRewriteSettings, defaultSettings } from '../src/settings/defaults.js';
import { migrateOldData } from '../src/settings/migration.js';
import { buildImportedPresetEntry, buildPresetEntry, hasPresetAiRewriteChanges } from '../src/presets/model.js';
import { isActiveAiApiPresetDirty, normalizeAiApiPresetEntry } from '../src/aiRewrite/apiPresets.js';
import { applyCharacterPresetBinding, applyPresetByName } from '../src/presets/application.js';
import { presetsRuntimeState } from '../src/presets/state.js';

function installJQueryStub() {
    const chain = new Proxy({ length: 0 }, {
        get(target, property) {
            if (property === 'length') return 0;
            if (property === '0') return undefined;
            return () => chain;
        },
    });
    return installGlobals({ $: () => chain, HTMLSelectElement: undefined });
}

function makeBindingFixture({ chatCompletion = false } = {}) {
    const savedRule = { name: 'Saved rule', subRules: [] };
    const dirtyRule = { name: 'Dirty rule', subRules: [] };
    const boundRule = { name: 'Bound rule', subRules: [] };
    const settings = structuredClone(defaultSettings);
    settings.logLevel = 0;
    settings.presets = {
        Active: {
            rules: [structuredClone(savedRule)],
            aiRewrite: { ...defaultAiRewriteSettings, temperature: 0.2 },
        },
        Bound: {
            rules: [structuredClone(boundRule)],
            aiRewrite: { ...defaultAiRewriteSettings, temperature: 0.8, promptTemplate: 'Bound instructions' },
        },
    };
    settings.activePreset = 'Active';
    settings.rules = [structuredClone(dirtyRule)];
    settings.aiRewrite = { ...defaultAiRewriteSettings, temperature: 0.9, timeoutMs: 45000, promptTemplate: 'Draft instructions' };
    if (chatCompletion) {
        settings.chatCompletionPresetBindings = { 'Fixture completion': 'Bound' };
    } else {
        settings.characterBindings = { 'chid:0': 'Bound' };
    }
    return { settings, savedRule, dirtyRule, boundRule };
}

beforeEach(t => {
    installAppContext(t);
    t.after(installDocumentStub());
    t.after(installJQueryStub());
    presetsRuntimeState.lastPresetBindingSignature = '';
});

afterEach(() => {
    presetsRuntimeState.lastPresetBindingSignature = '';
});

test('switching and saving rulesets keeps all sampling and request limits in the API profile', () => {
    const { settings } = installFakeHost();
    const api = normalizeAiApiPresetEntry({ temperature: 0.6, maxTokens: 4200, timeoutMs: 45000,
        maxRetries: 0, maxItemsPerRequest: 12, maxContextChars: 5000 });
    Object.assign(settings.aiRewrite, api, { activeApiPreset: 'base', apiPresets: { base: api } });
    settings.presets = {
        A: { rules: [], aiRewrite: { ...defaultAiRewriteSettings, promptTemplate: 'First', temperature: 0, maxTokens: 0 } },
        B: buildPresetEntry([], { promptTemplate: 'Second', topK: 20 }),
    };
    applyPresetByName('A', { skipRender: true });
    assert.equal(isActiveAiApiPresetDirty(settings.aiRewrite), false);
    assert.equal(settings.aiRewrite.promptTemplate, 'First');
    settings.aiRewrite.maxTokens = 3000;
    assert.equal(hasPresetAiRewriteChanges(settings.aiRewrite, settings.presets.A), false);
    applyPresetByName('B', { skipRender: true });
    assert.equal(settings.aiRewrite.promptTemplate, 'Second');
    assert.deepEqual(normalizeAiApiPresetEntry(settings.aiRewrite), { ...api, maxTokens: 3000 });
    const saved = buildPresetEntry([], settings.aiRewrite);
    assert.deepEqual(Object.keys(saved.aiRewrite).sort(), ['promptProtocolVersion', 'promptTemplate']);
    assert.deepEqual(buildImportedPresetEntry([], saved.aiRewrite, settings.aiRewrite), saved);
    settings.aiRewrite.promptTemplate = 'Edited';
    assert.equal(hasPresetAiRewriteChanges(settings.aiRewrite, saved), true);
});

test('normalization discards obsolete rule parameters without applying them or changing API edits', () => {
    const { settings } = installFakeHost();
    settings.presets = { A: { rules: [], aiRewrite: { maxTokens: 10000, promptTemplate: 'A' } } };
    settings.activePreset = 'A';
    settings.aiRewrite = { activeApiPreset: 'base', apiPresets: { base: { maxTokens: 5000 } },
        maxTokens: 0, samplingOverrides: { maxTokens: 10000 }, model: 'gemini-3.1-pro-preview', temperature: 0.3 };
    migrateOldData();
    assert.equal(settings.aiRewrite.maxTokens, 0);
    assert.equal(settings.aiRewrite.temperature, 1);
    assert.equal(settings.aiRewrite.apiPresets.base.maxTokens, 5000);
    assert.equal('samplingOverrides' in settings.aiRewrite, false);
    assert.equal('maxTokens' in settings.presets.A.aiRewrite, false);
    assert.equal(settings.presets.A.aiRewrite.promptTemplate, 'A');
    settings.aiRewrite.temperature = 0.5;
    migrateOldData();
    assert.equal(settings.aiRewrite.temperature, 0.5);
});

test('rule arrays keep the current prompt while explicit imports cannot supply API settings', () => {
    const { settings } = installFakeHost();
    const rule = { name: 'Legacy rule', subRules: [] };
    settings.presets = { Legacy: [rule] };
    settings.aiRewrite.promptTemplate = 'Current prompt';
    migrateOldData();
    assert.equal(settings.presets.Legacy.rules.length, 1);
    assert.equal(settings.presets.Legacy.aiRewrite.promptTemplate, 'Current prompt');
    const inherited = buildImportedPresetEntry([rule], null, settings.aiRewrite);
    assert.deepEqual(inherited.aiRewrite, settings.presets.Legacy.aiRewrite);
    const explicit = buildImportedPresetEntry([rule], { promptTemplate: 'Imported', temperature: 0.2, apiKey: 'private' }, settings.aiRewrite);
    assert.deepEqual(explicit.aiRewrite, { ...inherited.aiRewrite, promptTemplate: 'Imported' });
});

test('applying a preset with AI settings marks the global prompt migration decision made', () => {
    const settings = structuredClone(defaultSettings);
    settings.presets = {
        Custom: {
            rules: [],
            aiRewrite: { ...defaultAiRewriteSettings, promptTemplate: 'Custom preset prompt' },
        },
    };
    settings.activePreset = '';
    settings.rules = [];
    settings.aiRewrite = {
        ...defaultAiRewriteSettings,
        promptTemplate: 'Old custom global prompt',
        globalPromptMigrationDecisionMade: false,
    };
    installFakeHost({ settings });

    applyPresetByName('Custom', { skipRender: true });

    assert.equal(settings.activePreset, 'Custom');
    assert.equal(settings.aiRewrite.promptTemplate, 'Custom preset prompt');
    assert.equal(settings.aiRewrite.globalPromptMigrationDecisionMade, true);
});

test('automatic character binding saves unsaved changes before switching when confirmed', async () => {
    const { settings, boundRule } = makeBindingFixture();
    installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });
    let confirmCalls = 0;

    await applyCharacterPresetBinding(true, {
        confirmUnsaved: async () => {
            confirmCalls += 1;
            settings.presets.Other = buildPresetEntry([], { promptTemplate: 'Unrelated edit' });
            return true;
        },
    });

    assert.equal(confirmCalls, 1);
    assert.equal(settings.activePreset, 'Bound');
    assert.equal(settings.presets.Other.aiRewrite.promptTemplate, 'Unrelated edit');
    assert.deepEqual(settings.rules, [boundRule]);
    assert.equal(settings.presets.Active.rules[0].name, 'Dirty rule');
    assert.equal(settings.presets.Active.aiRewrite.promptTemplate, 'Draft instructions');
    assert.equal(settings.aiRewrite.promptTemplate, 'Bound instructions');
    assert.equal(settings.aiRewrite.temperature, 0.9);
});

test('automatic character binding keeps unsaved changes when the switch is declined', async () => {
    const { settings, dirtyRule } = makeBindingFixture();
    installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });
    let confirmCalls = 0;

    await applyCharacterPresetBinding(true, {
        confirmUnsaved: async () => {
            confirmCalls += 1;
            return false;
        },
    });

    assert.equal(confirmCalls, 1);
    assert.equal(settings.activePreset, 'Active');
    assert.deepEqual(settings.rules, [dirtyRule]);
    assert.equal(settings.presets.Active.rules[0].name, 'Saved rule');
    assert.equal(settings.aiRewrite.temperature, 0.9);
});

test('automatic character binding switches without prompting when nothing is unsaved', async () => {
    const { settings, savedRule, boundRule } = makeBindingFixture();
    settings.rules = [structuredClone(savedRule)];
    settings.aiRewrite = { ...settings.presets.Active.aiRewrite };
    installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });

    await applyCharacterPresetBinding(true, {
        confirmUnsaved: async () => {
            throw new Error('must not prompt without unsaved changes');
        },
    });

    assert.equal(settings.activePreset, 'Bound');
    assert.deepEqual(settings.rules, [boundRule]);
});

for (const target of ['active', 'bound', 'bound with temporary draft']) {
    test('automatic binding skips a same-name change to ' + target + ' while confirming', async () => {
        const { settings, dirtyRule } = makeBindingFixture();
        const active = target === 'bound with temporary draft' ? '' : 'Active';
        settings.activePreset = active;
        installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });
        let saved;
        await applyCharacterPresetBinding(true, {
            confirmUnsaved: async () => {
                if (target === 'active') settings.presets.Active.rules[0].name = 'Concurrent edit';
                else settings.presets.Bound = buildPresetEntry([], { promptTemplate: 'Concurrent edit' });
                saved = structuredClone(settings.presets);
                return true;
            },
        });
        assert.equal(settings.activePreset, active);
        assert.deepEqual(settings.presets.Active, saved.Active);
        assert.deepEqual(settings.presets.Bound, saved.Bound);
        assert.deepEqual(settings.rules, [dirtyRule]);
        assert.equal(settings.aiRewrite.promptTemplate, 'Draft instructions');
    });
}

test('automatic character binding skips when the active preset changes while confirming', async () => {
    const { settings } = makeBindingFixture();
    installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });

    await applyCharacterPresetBinding(true, {
        confirmUnsaved: async () => {
            settings.presets.Other = {
                rules: [],
                aiRewrite: { ...defaultAiRewriteSettings, temperature: 0.3 },
            };
            settings.activePreset = 'Other';
            settings.rules = [];
            return true;
        },
    });

    assert.equal(settings.activePreset, 'Other');
    assert.equal(settings.presets.Active.rules[0].name, 'Saved rule');
    assert.equal(settings.presets.Other.rules.length, 0);
});

test('automatic binding requires explicit discard of temporary rules without saving them', async () => {
    const { settings, dirtyRule, boundRule } = makeBindingFixture();
    settings.activePreset = '';
    settings.aiRewrite.promptTemplate = defaultAiRewriteSettings.promptTemplate;
    installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });
    const messages = [];
    const confirmUnsaved = message => {
        messages.push(message);
        return messages.length === 2;
    };

    await applyCharacterPresetBinding(true, { confirmUnsaved });
    assert.equal(settings.activePreset, '');
    assert.deepEqual(settings.rules, [dirtyRule]);
    assert.match(messages[0], /放弃.*临时规则/);
    await applyCharacterPresetBinding(true, { confirmUnsaved });
    assert.equal(messages.length, 2);
    assert.equal(settings.activePreset, 'Bound');
    assert.deepEqual(settings.rules, [boundRule]);
    assert.equal(settings.aiRewrite.promptTemplate, 'Bound instructions');
    assert.equal(settings.aiRewrite.temperature, 0.9);
    assert.equal(Object.hasOwn(settings.presets, ''), false);
    assert.equal(settings.presets.Active.rules[0].name, 'Saved rule');
});

test('automatic binding protects a custom prompt alone but skips confirmation for an empty initial draft', async () => {
    const { settings } = makeBindingFixture();
    settings.activePreset = '';
    settings.rules = [];
    installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });
    let prompts = 0;
    const confirmUnsaved = () => { prompts++; return false; };
    await applyCharacterPresetBinding(true, { confirmUnsaved });
    assert.equal(settings.aiRewrite.promptTemplate, 'Draft instructions');
    settings.aiRewrite.promptTemplate = defaultAiRewriteSettings.promptTemplate;
    await applyCharacterPresetBinding(true, { confirmUnsaved });
    assert.equal(prompts, 1);
    assert.equal(settings.activePreset, 'Bound');
});

test('discard confirmation does not replace temporary edits made while waiting', async () => {
    const { settings } = makeBindingFixture();
    settings.activePreset = '';
    installFakeHost({ settings, context: { characters: [{ name: 'Fixture' }], characterId: 0 } });
    await applyCharacterPresetBinding(true, {
        confirmUnsaved: () => {
            settings.rules[0].name = 'Later draft';
            return true;
        },
    });
    assert.equal(settings.activePreset, '');
    assert.equal(settings.rules[0].name, 'Later draft');
});

function installCompletionSelect() {
    globalThis.HTMLSelectElement = class {};
    const select = Object.assign(Object.create(globalThis.HTMLSelectElement.prototype), {
        selectedIndex: 0,
        options: [{ textContent: 'Fixture completion' }],
    });
    document.querySelector = (selector) => (selector === '#settings_preset_openai' ? select : null);
    return select;
}

for (const change of ['character', 'completion']) {
    test(`automatic binding skips a stale ${change} confirmation even with the same target`, async () => {
        const { settings, dirtyRule } = makeBindingFixture();
        settings.characterBindings['chid:1'] = 'Bound';
        const { host } = installFakeHost({ settings, context: { characters: [{ name: 'A' }, { name: 'B' }], characterId: 0 } });
        const select = installCompletionSelect();
        await applyCharacterPresetBinding(true, {
            confirmUnsaved: () => {
                if (change === 'character') host.characterId = 1;
                else select.options[0].textContent = 'Other completion';
                return true;
            },
        });
        assert.equal(settings.activePreset, 'Active');
        assert.deepEqual(settings.rules, [dirtyRule]);
        assert.equal(settings.presets.Active.rules[0].name, 'Saved rule');
    });
}

test('automatic chat-completion preset binding honors unsaved changes', async () => {
    const { settings, boundRule } = makeBindingFixture({ chatCompletion: true });
    installFakeHost({ settings, context: { characters: [], characterId: '' } });
    installCompletionSelect();
    let confirmCalls = 0;

    await applyCharacterPresetBinding(true, {
        confirmUnsaved: async () => {
            confirmCalls += 1;
            return true;
        },
    });

    assert.equal(confirmCalls, 1);
    assert.equal(settings.activePreset, 'Bound');
    assert.deepEqual(settings.rules, [boundRule]);
    assert.equal(settings.presets.Active.rules[0].name, 'Dirty rule');
});
