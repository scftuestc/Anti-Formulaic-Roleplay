import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { installFakeHost, makeSettings } from './helpers/host.mjs';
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

test('manual save stores the current snapshot and clears the visible dirty state', () => {
    const { settings, nodes } = makeProjectionFixture();
    settings.rules[0].name = 'Manual save';
    settings.aiRewrite.temperature = 0.7;
    presetView.syncPresetSaveStateUI();
    assert.equal(nodes.get('#blai-preset-save-state').props.hidden, false);

    const projection$ = globalThis.$;
    const handlers = new Map();
    const documentNode = {};
    globalThis.document = documentNode;
    globalThis.window = { setTimeout: () => 1, clearTimeout() {} };
    const documentWrapper = {
        length: 1,
        off() { return this; },
        on(events, selector, handler) {
            if (selector === '#blai-preset-save') handlers.set(`${events}:${selector}`, handler);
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
        const projected = projection$(selector);
        return projected.length ? projected : generic;
    };

    bindPresetEvents();
    const save = handlers.get('click:#blai-preset-save');
    assert.equal(typeof save, 'function');
    save();

    assert.equal(settings.presets.Active.rules[0].name, 'Manual save');
    assert.equal(settings.presets.Active.aiRewrite.temperature, 0.7);
    assert.equal(nodes.get('#blai-preset-save-state').props.hidden, true);
    assert.equal(nodes.get('#blai-preset-save').classes.has('blai-has-unsaved-changes'), false);
});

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
