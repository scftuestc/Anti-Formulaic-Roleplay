import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installGlobals } from './helpers/globals.mjs';
import { installFakeHost } from './helpers/host.mjs';
import { defaultSettings, extensionName, legacyExtensionName, modifiedExtensionName } from '../src/settings/defaults.js';
import { getAppContext } from '../src/host/appContext.js';
import { ensureSettingsShape, maybeCopyLegacySettings, maybeImportModifiedSettingsIntoSharedNamespace, migrateOldData } from '../src/settings/migration.js';

for (const source of [legacyExtensionName, modifiedExtensionName]) {
    test('boot migration normalizes imported rules once and leaves the old namespace intact: ' + source, async t => {
        installFakeHost({ t, settings: structuredClone(defaultSettings) });
        const { extension_settings } = getAppContext();
        const old = { rules: [{ targets: ['old'], replacements: ['new'] }], diffTrackedMessageLimit: 0 };
        extension_settings[source] = structuredClone(old);
        assert.equal(maybeImportModifiedSettingsIntoSharedNamespace(), source === modifiedExtensionName);
        maybeCopyLegacySettings();
        await migrateOldData();
        const settings = extension_settings[extensionName];
        assert.equal(settings.legacySettingsCopied, source === legacyExtensionName);
        assert.equal(settings.diffTrackedMessageLimit, 1);
        assert.deepEqual(settings.rules[0].subRules[0].targets, ['old']);
        assert.equal(settings.rules[0].subRules[0].rewriteMode, 'program');
        assert.deepEqual(settings.presets[settings.activePreset].rules, settings.rules);
        assert.equal(maybeImportModifiedSettingsIntoSharedNamespace(), false);
        maybeCopyLegacySettings();
        assert.equal(extension_settings[extensionName], settings);
        assert.deepEqual(extension_settings[source], old);
    });
}

test('default settings no longer contain the removed Chinese variant fields', () => {
    assert.equal(Object.hasOwn(defaultSettings, 'zhVariantCompatEnabled'), false);
    assert.equal(Object.hasOwn(defaultSettings, 'zhVariantCompatOptions'), false);
    assert.equal(Object.hasOwn(defaultSettings, 'zhVariantDictionary'), false);
});

test('settings migration clears removed Chinese variant fields and cached dictionaries', t => {
    const settings = structuredClone(defaultSettings);
    settings.zhVariantCompatEnabled = true;
    settings.zhVariantCompatOptions = { tw: false, hk: true };
    settings.zhVariantDictionary = { status: 'verified', packageVersion: 'fixture' };
    const removedKeys = [];
    const window = {
        localStorage: {
            get length() {
                return 2;
            },
            key(index) {
                return index === 0
                    ? `${extensionName}:zh-variant-dictionary:fixture`
                    : `${extensionName}:unrelated`;
            },
            removeItem(key) {
                removedKeys.push(key);
            },
        },
    };
    t.after(installGlobals({ window }));
    installFakeHost({ t, settings });

    ensureSettingsShape();

    assert.equal(Object.hasOwn(settings, 'zhVariantCompatEnabled'), false);
    assert.equal(Object.hasOwn(settings, 'zhVariantCompatOptions'), false);
    assert.equal(Object.hasOwn(settings, 'zhVariantDictionary'), false);
    assert.deepEqual(removedKeys, [`${extensionName}:zh-variant-dictionary:fixture`]);
});
