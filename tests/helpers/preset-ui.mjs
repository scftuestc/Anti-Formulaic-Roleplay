// Owns ruleset controls, event dispatch and bindings for characters and completion presets.
import assert from 'node:assert/strict';
import { defaultAiRewriteSettings } from '../../src/settings/defaults.js';
import { installAppContext, installFakeHost, makeSettings } from './host.mjs';
import { installGlobals, restoreAfter } from './globals.mjs';
import { buildPresetEntry } from '../../src/presets/model.js';
import { builtinPresetName } from '../../src/presets/builtin.js';
import { bindPresetEvents } from '../../src/presets/events.js';
import * as presetView from '../../src/presets/view.js';

function makeProjectionDom() {
    const nodes = new Map([
        ['#blai-preset-save', { attrs: {}, classes: new Set(), props: {}, text: '' }],
        ['#blai-preset-save-state', { attrs: { role: 'status' }, classes: new Set(), props: {}, text: '' }],
    ]);
    const project = selector => {
        const node = nodes.get(selector);
        if (!node) return { length: 0 };
        return {
            length: 1,
            children() { return []; },
            filter() { return []; },
            find(child) { return $(selector + ' ' + child); },
            hasClass(name) { return node.classes.has(name); },
            html(value) { node.html = value; return this; },
            is() { return false; },
            val(value) {
                if (!arguments.length) return node.value;
                node.value = value;
                return this;
            },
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
    return { nodes, project };
}

export function installPresetUi(t, context) {
    const rules = [{ name: 'Saved rule', subRules: [] }];
    const aiRewrite = { ...defaultAiRewriteSettings, promptTemplate: 'First prompt' };
    const settings = makeSettings({
        activePreset: 'Active',
        rules: structuredClone(rules),
        presets: {
            Active: buildPresetEntry(rules, aiRewrite),
        },
        aiRewrite: structuredClone(aiRewrite),
    });
    installFakeHost({ t, settings, context });
    const { nodes, project } = makeProjectionDom();
    restoreAfter(t, installGlobals({ $: project, document: undefined, window: undefined }));
    return { settings, nodes, bindActions: name => bindActions(t, project, name) };
}

function bindActions(t, project, name) {
    const handlers = new Map();
    function bind(event, selector, handler) {
        handlers.set(event.split('.')[0] + ':' + selector, handler);
    }
    const documentNode = { querySelector: () => null, getElementById: () => null };
    const documentWrapper = {
        length: 1,
        off() { return this; },
        on(event, selector, handler) { bind(event, selector, handler); return this; },
    };
    const generic = {
        length: 0,
        addClass() { return this; },
        append() { return this; },
        appendTo() { return this; },
        closest() { return this; },
        empty() { return this; },
        is() { return false; },
        prop() { return this; },
        toggleClass() { return this; },
        val() { return this; },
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
    function select(selector) {
        if (selector === documentNode) return documentWrapper;
        if (selector === '#blai-risk-confirm-discard' || selector === '#blai-risk-confirm-ok' || selector === '#blai-risk-confirm-cancel') {
            return {
                prop() { return this; },
                off() { return this; },
                on(event, handler) { bind(event, selector, handler); return this; },
                text() { return this; },
            };
        }
        const projected = project(selector);
        return projected.length ? projected : generic;
    }

    restoreAfter(t, installGlobals({
        $: select, document: documentNode, prompt: () => name,
        window: { setTimeout: () => 1, clearTimeout() {} },
    }));
    bindPresetEvents();
    return (selector, type = 'click') => {
        const handler = handlers.get(type + ':' + selector);
        assert.equal(typeof handler, 'function', type + ' ' + selector);
        return handler.call(selector, { type, preventDefault() {}, stopPropagation() {} });
    };
}

export const presetSelect = '#blai-preset-select';
export const mutationButtons = '#blai-preset-delete, #blai-preset-rename';

export function installBindingActions(t, active, saveSettingsDebounced) {
    const { settings, nodes, bindActions } = installPresetUi(t, { characters: [{ name: 'Fixture' }], characterId: 0 });
    settings.presets.Other = buildPresetEntry([{ name: 'Other group', subRules: [] }], { ...settings.aiRewrite, promptTemplate: 'Second prompt' });
    settings.presets[builtinPresetName] = structuredClone(settings.presets.Active);
    settings.characterBindings = { 'chid:0': 'Active' };
    settings.chatCompletionPresetBindings = { Completion: 'Other' };
    settings.activePreset = active;
    settings.rules = structuredClone(settings.presets[active].rules);
    Object.assign(settings.aiRewrite, settings.presets[active].aiRewrite);
    if (saveSettingsDebounced) installAppContext(t, { saveSettingsDebounced });
    const trigger = bindActions();
    restoreAfter(t, installGlobals({ HTMLSelectElement: class {} }));
    const completion = Object.assign(new HTMLSelectElement(), { selectedIndex: 0, options: [{ textContent: 'Completion' }] });
    document.querySelector = selector => selector === '#settings_preset_openai' ? completion : null;
    const register = (selector, attrs = {}) => nodes.set(selector, { attrs, classes: new Set(), props: {} });
    for (const selector of [presetSelect, mutationButtons, '#blai-home-rule-grid', '#blai-ai-prompt',
        '#blai-builtin-update', '#blai-builtin-summary', '#blai-builtin-actions',
        '#blai-risk-confirm-text', '#blai-default-toggle', '#blai-bind-current-character', '#blai-bind-current-chat-preset']) register(selector);
    for (const id of ['active-preset', 'binding-source', 'global-preset', 'default-action', 'character-context', 'character-action',
        'chat-context', 'chat-action', 'chat-count', 'character-count', 'character-status', 'chat-status']) {
        register('#blai-tools-' + id);
    }
    presetView.updateToolbarUi();
    const toggle = action => trigger('#blai-bind-current-' + action);
    return { settings, nodes, toggle, trigger };
}
