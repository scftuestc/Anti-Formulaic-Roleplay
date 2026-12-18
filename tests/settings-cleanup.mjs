import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { installFakeHost } from './helpers/host.mjs';
import { defaultSettings, extensionName } from '../src/settings/defaults.js';
import { ensureSettingsShape } from '../src/settings/migration.js';

afterEach(() => {
    delete globalThis.window;
});

test('default settings no longer contain the removed Chinese variant fields', () => {
    assert.equal(Object.hasOwn(defaultSettings, 'zhVariantCompatEnabled'), false);
    assert.equal(Object.hasOwn(defaultSettings, 'zhVariantCompatOptions'), false);
    assert.equal(Object.hasOwn(defaultSettings, 'zhVariantDictionary'), false);
});

test('settings migration clears removed Chinese variant fields and cached dictionaries', () => {
    const settings = structuredClone(defaultSettings);
    settings.zhVariantCompatEnabled = true;
    settings.zhVariantCompatOptions = { tw: false, hk: true };
    settings.zhVariantDictionary = { status: 'verified', packageVersion: 'fixture' };
    const removedKeys = [];
    globalThis.window = {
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
    installFakeHost({ settings });

    ensureSettingsShape();

    assert.equal(Object.hasOwn(settings, 'zhVariantCompatEnabled'), false);
    assert.equal(Object.hasOwn(settings, 'zhVariantCompatOptions'), false);
    assert.equal(Object.hasOwn(settings, 'zhVariantDictionary'), false);
    assert.deepEqual(removedKeys, [`${extensionName}:zh-variant-dictionary:fixture`]);
});
