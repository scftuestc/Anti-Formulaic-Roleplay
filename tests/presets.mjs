import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { defaultAiRewriteSettings, defaultSettings, extensionName } from '../src/settings/defaults.js';
import { migrateOldData } from '../src/settings/migration.js';
import { buildImportedPresetEntry } from '../src/presets/model.js';
import { applyCharacterPresetBinding, applyPresetByName } from '../src/presets/application.js';
import { presetsRuntimeState } from '../src/presets/state.js';

function installDocumentStub() {
    globalThis.document = {
        getElementById: () => null,
        querySelector: () => null,
        documentElement: { setAttribute() {} },
    };
}

function installJQueryStub() {
    const chain = new Proxy({ length: 0 }, {
        get(target, property) {
            if (property === 'length') return 0;
            return () => chain;
        },
    });
    globalThis.$ = () => chain;
}

function initSettings(settings, hostContext = {}) {
    initAppContext({
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() {},
        chat: [],
        getSillyTavernContext: () => hostContext,
    });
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
            aiRewrite: { ...defaultAiRewriteSettings, temperature: 0.8 },
        },
    };
    settings.activePreset = 'Active';
    settings.rules = [structuredClone(dirtyRule)];
    settings.aiRewrite = { ...defaultAiRewriteSettings, temperature: 0.9, timeoutMs: 45000 };
    if (chatCompletion) {
        settings.chatCompletionPresetBindings = { 'Fixture completion': 'Bound' };
    } else {
        settings.characterBindings = { 'chid:0': 'Bound' };
    }
    return { settings, savedRule, dirtyRule, boundRule };
}

beforeEach(() => {
    installDocumentStub();
    installJQueryStub();
    presetsRuntimeState.lastPresetBindingSignature = '';
});

afterEach(() => {
    delete globalThis.$;
    delete globalThis.HTMLSelectElement;
    presetsRuntimeState.lastPresetBindingSignature = '';
});

test('legacy array preset migration inherits the current global AI generation settings', () => {
    const legacyRule = { name: 'Legacy rule', subRules: [] };
    const settings = structuredClone(defaultSettings);
    settings.logLevel = 0;
    settings.rules = [structuredClone(legacyRule)];
    settings.activePreset = 'Legacy';
    settings.presets = {
        Legacy: [structuredClone(legacyRule)],
        Modern: { rules: [], aiRewrite: { ...defaultAiRewriteSettings, temperature: 0.1 } },
    };
    settings.aiRewrite = {
        ...defaultAiRewriteSettings,
        temperature: 0.9,
        timeoutMs: 45000,
        maxRetries: 4,
        promptTemplate: 'Custom global prompt',
    };
    initSettings(settings);

    migrateOldData();

    assert.equal(Array.isArray(settings.presets.Legacy), false);
    assert.equal(settings.presets.Legacy.rules.length, 1);
    assert.equal(settings.presets.Legacy.aiRewrite.temperature, 0.9);
    assert.equal(settings.presets.Legacy.aiRewrite.timeoutMs, 45000);
    assert.equal(settings.presets.Legacy.aiRewrite.maxRetries, 4);
    assert.equal(settings.presets.Legacy.aiRewrite.promptTemplate, 'Custom global prompt');
    assert.equal(settings.presets.Modern.aiRewrite.temperature, 0.1);
});

test('importing a legacy rule array inherits the current global AI generation settings', () => {
    const current = {
        ...defaultAiRewriteSettings,
        temperature: 0.9,
        timeoutMs: 45000,
        maxRetries: 4,
    };

    const inherited = buildImportedPresetEntry(
        [{ name: 'Imported rule', subRules: [] }],
        null,
        current,
    );
    assert.equal(inherited.rules.length, 1);
    assert.equal(inherited.aiRewrite.temperature, 0.9);
    assert.equal(inherited.aiRewrite.timeoutMs, 45000);
    assert.equal(inherited.aiRewrite.maxRetries, 4);

    const explicit = buildImportedPresetEntry(
        [{ name: 'Imported rule', subRules: [] }],
        { temperature: 0.2 },
        current,
    );
    assert.equal(explicit.aiRewrite.temperature, 0.2);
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
    initSettings(settings);

    applyPresetByName('Custom', { skipRender: true });

    assert.equal(settings.activePreset, 'Custom');
    assert.equal(settings.aiRewrite.promptTemplate, 'Custom preset prompt');
    assert.equal(settings.aiRewrite.globalPromptMigrationDecisionMade, true);
});

test('automatic character binding saves unsaved changes before switching when confirmed', async () => {
    const { settings, boundRule } = makeBindingFixture();
    initSettings(settings, { characters: [{ name: 'Fixture' }], characterId: 0 });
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
    assert.equal(settings.presets.Active.aiRewrite.temperature, 0.9);
    assert.equal(settings.aiRewrite.temperature, 0.8);
});

test('automatic character binding keeps unsaved changes when the switch is declined', async () => {
    const { settings, dirtyRule } = makeBindingFixture();
    initSettings(settings, { characters: [{ name: 'Fixture' }], characterId: 0 });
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
    initSettings(settings, { characters: [{ name: 'Fixture' }], characterId: 0 });

    await applyCharacterPresetBinding(true, {
        confirmUnsaved: async () => {
            throw new Error('must not prompt without unsaved changes');
        },
    });

    assert.equal(settings.activePreset, 'Bound');
    assert.deepEqual(settings.rules, [boundRule]);
});

test('automatic character binding skips when the active preset changes while confirming', async () => {
    const { settings } = makeBindingFixture();
    initSettings(settings, { characters: [{ name: 'Fixture' }], characterId: 0 });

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

test('automatic chat-completion preset binding honors unsaved changes', async () => {
    const { settings, boundRule } = makeBindingFixture({ chatCompletion: true });
    initSettings(settings, { characters: [], characterId: '' });
    globalThis.HTMLSelectElement = class {};
    const select = Object.assign(Object.create(globalThis.HTMLSelectElement.prototype), {
        selectedIndex: 0,
        options: [{ textContent: 'Fixture completion' }],
    });
    document.querySelector = (selector) => (selector === '#settings_preset_openai' ? select : null);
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
