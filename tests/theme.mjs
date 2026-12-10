import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { makeSettings } from './helpers/host.mjs';
import * as theme from '../src/ui/theme.js';

function makeNode(id, classes = []) {
    return { id, classes: new Set(classes), attrs: {} };
}

function makeWrapper(nodes) {
    const api = {
        length: nodes.length,
        attr(name, value) {
            if (arguments.length === 1) return nodes[0]?.attrs[name];
            for (const node of nodes) node.attrs[name] = String(value);
            return api;
        },
        text(value) {
            if (arguments.length === 0) return nodes[0]?.text || '';
            for (const node of nodes) node.text = String(value);
            return api;
        },
        find() { return makeWrapper([]); },
    };
    for (const method of [
        'addClass', 'append', 'detach', 'off', 'on', 'remove', 'removeClass',
    ]) {
        api[method] = () => api;
    }
    return api;
}

function installThemeFixture(themeMode = 'auto') {
    const settings = makeSettings({ themeMode });
    let saves = 0;
    initAppContext({
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() { saves++; },
    });

    const main = makeNode('blai-purifier-popup');
    const surfaces = [
        main,
        makeNode('blai-rule-search-modal', ['blai-modal-shell']),
        makeNode('blai-tour-layer', ['blai-modal-shell']),
        makeNode('blai-rule-transfer-modal'),
        makeNode('blai-diff-modal'),
        makeNode('toast', ['blai-toast']),
    ];
    const toggle = makeNode('blai-theme-toggle');
    const icon = makeNode('theme-icon');
    const documentNode = {};
    const handlers = new Map();
    const empty = () => makeWrapper([]);

    globalThis.document = documentNode;
    globalThis.window = { setTimeout: () => 1, clearTimeout() {} };
    globalThis.$ = (selector) => {
        if (selector === documentNode) {
            const api = makeWrapper([]);
            api.off = () => api;
            api.on = (events, target, handler) => {
                handlers.set(`${events}:${target}`, handler);
                return api;
            };
            return api;
        }
        if (typeof selector !== 'string') return empty();
        if (selector.includes('.blai-modal-shell') && selector.includes('#blai-rule-transfer-modal')) {
            return makeWrapper(surfaces);
        }
        if (selector === '#blai-purifier-popup') return makeWrapper([main]);
        if (selector === '.blai-toast') return makeWrapper([surfaces.at(-1)]);
        if (selector.includes('#blai-theme-toggle') && selector.includes(' i')) return makeWrapper([icon]);
        if (selector.includes('#blai-theme-toggle')) return makeWrapper([toggle]);
        return empty();
    };

    return {
        settings,
        surfaces,
        toggle,
        icon,
        saves: () => saves,
        click() {
            const handler = handlers.get('click:#blai-theme-toggle');
            assert.equal(typeof handler, 'function');
            handler({ preventDefault() {}, stopPropagation() {} });
        },
    };
}

afterEach(() => {
    delete globalThis.$;
    delete globalThis.document;
    delete globalThis.window;
});

test('theme application normalizes invalid values and updates every current surface without saving', () => {
    const fixture = installThemeFixture('dark');
    assert.equal(typeof theme.applyThemeMode, 'function');

    theme.applyThemeMode(fixture.settings.themeMode);
    assert.equal(fixture.settings.themeMode, 'dark');
    assert.ok(fixture.surfaces.every((node) => node.attrs['data-theme'] === 'dark'));
    assert.match(fixture.toggle.attrs['aria-label'], /暗色主题/u);
    assert.equal(fixture.icon.attrs.class, 'fas fa-moon');

    theme.applyThemeMode('unsupported');
    assert.equal(fixture.settings.themeMode, 'auto');
    assert.ok(fixture.surfaces.every((node) => node.attrs['data-theme'] === 'auto'));
    assert.equal(fixture.icon.attrs.class, 'fas fa-circle-half-stroke');
    assert.equal(fixture.saves(), 0);
});

test('theme toggle preserves the auto light dark cycle and saves each user choice once', () => {
    const fixture = installThemeFixture('auto');
    theme.bindThemeEvents();

    for (const expected of ['light', 'dark', 'auto']) {
        fixture.click();
        assert.equal(fixture.settings.themeMode, expected);
        assert.ok(fixture.surfaces.every((node) => node.attrs['data-theme'] === expected));
    }
    assert.equal(fixture.saves(), 3);
});

test('startup applies the persisted theme before migration confirmation and event binding', () => {
    const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    const setup = source.indexOf('await setupUI(');
    const apply = source.indexOf("applyThemeMode(extension_settings[extensionName].themeMode || 'auto');");
    const migration = source.indexOf('needsCustomGlobalPromptMigrationConfirmation(aiRewrite)');
    const bind = source.indexOf('bindEvents();');
    assert.ok(setup !== -1, 'missing UI setup');
    assert.ok(apply > setup, 'theme must be applied immediately after UI setup');
    assert.ok(migration > apply, 'migration confirmation must inherit the persisted theme');
    assert.ok(bind > migration, 'event binding should remain after migration confirmation');
});
