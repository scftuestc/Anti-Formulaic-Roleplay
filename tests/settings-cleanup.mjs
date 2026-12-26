import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installGlobals } from './helpers/globals.mjs';
import { installFakeHost } from './helpers/host.mjs';
import { defaultSettings, extensionName } from '../src/settings/defaults.js';
import { ensureSettingsShape } from '../src/settings/migration.js';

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
