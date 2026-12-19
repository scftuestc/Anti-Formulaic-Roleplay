import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { installFakeHost, makeSettings } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { buildPresetEntry } from '../src/presets/model.js';
import { bindPresetEvents } from '../src/presets/events.js';
import * as presetView from '../src/presets/view.js';

function installProjectionDom() {
    const nodes = new Map([
        ['#blai-preset-save', { attrs: {}, classes: new Set(), props: {}, text: '' }],
        ['#blai-preset-save-state', { attrs: { role: 'status' }, classes: new Set(), props: { hidden: true }, text: '' }],
    ]);
    globalThis.$ = (selector) => {
        const node = nodes.get(selector);
        if (!node) return { length: 0 };
        return {
            length: 1,
            attr(name, value) {
                if (arguments.length === 1) return node.attrs[name];
                node.attrs[name] = String(value);
                return this;
            },
            prop(name, value) {
                if (arguments.length === 1) return node.props[name];
                node.props[name] = value;
                return this;
            },
            text(value) {
                if (arguments.length === 0) return node.text;
                node.text = String(value);
                return this;
            },
            toggleClass(name, force) {
                if (force) node.classes.add(name);
                else node.classes.delete(name);
                return this;
            },
        };
    };
    return nodes;
}

function makeProjectionFixture() {
    const rules = [{ name: 'Saved rule', subRules: [] }];
    const aiRewrite = { ...defaultAiRewriteSettings, temperature: 0.2 };
    const settings = makeSettings({
        activePreset: 'Active',
        rules: structuredClone(rules),
        presets: {
            Active: buildPresetEntry(rules, aiRewrite),
        },
        aiRewrite: structuredClone(aiRewrite),
    });
    installFakeHost({ settings });
    const nodes = installProjectionDom();
    return { settings, nodes };
}

afterEach(() => {
    delete globalThis.$;
    delete globalThis.document;
    delete globalThis.window;
});

test('ruleset save state follows both rule and preset-owned AI snapshot changes', () => {
    const { settings, nodes } = makeProjectionFixture();
    const saveButton = nodes.get('#blai-preset-save');
    const saveState = nodes.get('#blai-preset-save-state');
    assert.equal(typeof presetView.syncPresetSaveStateUI, 'function');

    presetView.syncPresetSaveStateUI();
    assert.equal(saveState.props.hidden, true);
    assert.equal(saveState.text, '');
    assert.equal(saveButton.classes.has('blai-has-unsaved-changes'), false);
    assert.equal(saveButton.attrs['aria-label'], '保存当前规则集');

    settings.rules[0].name = 'Dirty rule';
    presetView.syncPresetSaveStateUI();
    assert.equal(saveState.props.hidden, false);
    assert.equal(saveState.text, '未保存');
    assert.equal(saveState.attrs.role, 'status');
    assert.equal(saveButton.classes.has('blai-has-unsaved-changes'), true);
    assert.match(saveButton.attrs['aria-label'], /未保存/u);
    assert.match(saveButton.attrs.title, /规则或 AI 生成设置/u);

    settings.rules = structuredClone(settings.presets.Active.rules);
    settings.aiRewrite.temperature = 0.9;
    presetView.syncPresetSaveStateUI();
    assert.equal(saveState.props.hidden, false, 'preset-owned AI edits must remain visible');

    settings.presets.Active = buildPresetEntry(settings.rules, settings.aiRewrite);
    presetView.syncPresetSaveStateUI();
    assert.equal(saveState.props.hidden, true);
    assert.equal(saveState.text, '');
    assert.equal(saveButton.classes.has('blai-has-unsaved-changes'), false);
    assert.equal(saveButton.attrs['aria-label'], '保存当前规则集');
});

function installPresetActions(t, name) {
    t.after(installGlobals({ prompt: () => name }));
    const projection$ = globalThis.$;
    const handlers = new Map();
    const documentNode = { querySelector: () => null };
    globalThis.document = documentNode;
    globalThis.window = { setTimeout: () => 1, clearTimeout() {} };
    const documentWrapper = {
        length: 1,
        off() { return this; },
        on(events, selector, handler) {
            if (events === 'click') handlers.set(selector, handler);
            return this;
        },
    };
    const generic = {
        length: 0,
        addClass() { return this; },
        append() { return this; },
        attr(name, value) {
            if (arguments.length === 1) return '';
            return this;
        },
        detach() { return this; },
        find() { return this; },
        off() { return this; },
        on() { return this; },
        remove() { return this; },
        removeClass() { return this; },
        text(value) {
            if (arguments.length === 0) return '';
            return this;
        },
    };
    globalThis.$ = (selector) => {
        if (selector === documentNode) return documentWrapper;
        if (selector === '#blai-risk-confirm-ok' || selector === '#blai-risk-confirm-cancel') {
            return { on(event, handler) { handlers.set(selector, handler); } };
        }
        const projected = projection$(selector);
        return projected.length ? projected : generic;
    };

    bindPresetEvents();
    return (selector) => {
        assert.equal(typeof handlers.get(selector), 'function', selector);
        return handlers.get(selector)();
    };
}

test('manual save stores the current snapshot and clears the visible dirty state', (t) => {
    const { settings, nodes } = makeProjectionFixture();
    settings.rules[0].name = 'Manual save';
    settings.aiRewrite.temperature = 0.7;
    presetView.syncPresetSaveStateUI();
    assert.equal(nodes.get('#blai-preset-save-state').props.hidden, false);

    const click = installPresetActions(t);
    click('#blai-preset-save');

    assert.equal(settings.presets.Active.rules[0].name, 'Manual save');
    assert.equal(settings.presets.Active.aiRewrite.temperature, 0.7);
    assert.equal(nodes.get('#blai-preset-save-state').props.hidden, true);
    assert.equal(nodes.get('#blai-preset-save').classes.has('blai-has-unsaved-changes'), false);
});

for (const selector of ['#blai-preset-save', '#blai-preset-new']) {
    test(`${selector} names temporary rules without clearing their content or AI settings`, async (t) => {
        const { settings } = makeProjectionFixture();
        settings.activePreset = '';
        settings.rules[0].name = 'Temporary edit';
        settings.aiRewrite.temperature = 0.7;
        const expected = buildPresetEntry(settings.rules, settings.aiRewrite);
        const click = installPresetActions(t, ' Draft ');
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
        const { settings } = makeProjectionFixture();
        settings.activePreset = '';
        const before = structuredClone(settings);
        const click = installPresetActions(t, name);
        await click('#blai-preset-new');
        assert.deepEqual(settings, before);
    });
}

test('creating an empty ruleset saves pending AI changes only after confirmation', async (t) => {
    const { settings, nodes } = makeProjectionFixture();
    settings.aiRewrite.temperature = 0.7;
    const before = structuredClone(settings);
    const click = installPresetActions(t, 'New');
    const pending = click('#blai-preset-new');
    assert.deepEqual(settings, before);
    click('#blai-risk-confirm-ok');
    await pending;

    assert.deepEqual(settings.presets.Active, buildPresetEntry(before.rules, before.aiRewrite));
    assert.deepEqual(settings.presets.New, buildPresetEntry([], before.aiRewrite));
    assert.equal(settings.activePreset, 'New');
    assert.deepEqual(settings.rules, []);
    assert.equal(nodes.get('#blai-preset-save-state').props.hidden, true);
});

test('cancelling creation keeps pending rule edits and the saved snapshot unchanged', async (t) => {
    const { settings, nodes } = makeProjectionFixture();
    settings.rules[0].name = 'Dirty';
    presetView.syncPresetSaveStateUI();
    const before = structuredClone(settings);
    const click = installPresetActions(t, 'New');
    const pending = click('#blai-preset-new');
    click('#blai-risk-confirm-cancel');
    await pending;
    assert.deepEqual(settings, before);
    assert.equal(nodes.get('#blai-preset-save-state').props.hidden, false);
});

for (const changed of ['active preset', 'target name']) {
    test(`creation is abandoned if the ${changed} changes during confirmation`, async (t) => {
        const { settings } = makeProjectionFixture();
        settings.rules[0].name = 'Dirty';
        const click = installPresetActions(t, 'New');
        const pending = click('#blai-preset-new');
        if (changed === 'active preset') settings.activePreset = '';
        else settings.presets.New = buildPresetEntry(settings.rules, settings.aiRewrite);
        const before = structuredClone(settings);
        click('#blai-risk-confirm-ok');
        await pending;
        assert.deepEqual(settings, before);
    });
}

test('temporary rules do not claim that a named ruleset is dirty', () => {
    const { settings, nodes } = makeProjectionFixture();
    settings.activePreset = '';
    settings.rules.push({ name: 'Temporary rule', subRules: [] });
    presetView.syncPresetSaveStateUI();
    assert.equal(nodes.get('#blai-preset-save-state').props.hidden, true);
    assert.equal(nodes.get('#blai-preset-save').classes.has('blai-has-unsaved-changes'), false);
});

test('ruleset status markup is visible, named and announced without relying on color', () => {
    const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
    const tag = markup.match(/<span id="blai-preset-save-state"[^>]*>[^<]*<\/span>/u);
    assert.ok(tag, 'missing ruleset save-state element');
    assert.match(tag[0], /class="[^"]*blai-home-preset-save-state/u);
    assert.match(tag[0], /role="status"/u);
    assert.match(tag[0], /aria-live="polite"/u);
    assert.match(tag[0], /hidden/u);
    assert.match(tag[0], />未保存</u);
});

test('extension preset UI uses ruleset terminology instead of archive wording', () => {
    const sourcePaths = [
        '../templates/purifier.html',
        '../src/events.js',
        '../src/deepClean/view.js',
        '../src/presets/application.js',
        '../src/presets/builtin.js',
        '../src/presets/events.js',
        '../src/presets/view.js',
        '../src/rules/events.js',
        '../src/rules/view.js',
        '../src/ui/shell.js',
        '../src/ui/tour.js',
    ];
    for (const path of sourcePaths) {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /存档|净化预设|AI 生成限制/u, path);
    }
    const importEvents = readFileSync(new URL('../src/presets/events.js', import.meta.url), 'utf8');
    assert.doesNotMatch(importEvents, /导入预设|当前预设|新预设|预设名称/u);

    const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
    const apiPresetNew = markup.match(/<button[^>]*id="blai-ai-api-preset-new"[^>]*>/u);
    assert.ok(apiPresetNew, 'missing API preset save-as button');
    assert.match(apiPresetNew[0], /将当前 API 配置另存为新 API 预设/u);
});
