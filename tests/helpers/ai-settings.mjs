import { bindAiSettingsEvents } from '../../src/aiRewrite/settingsEvents.js';
import { buildPresetEntry } from '../../src/presets/model.js';
import { ensureSettingsShape } from '../../src/settings/migration.js';
import { installGlobals } from './globals.mjs';
import { installDocumentStub, installFakeHost, installRewriteHost } from './host.mjs';

export function bindModelSettings(t) {
    t.after(installDocumentStub());
    document.createDocumentFragment = () => ({ children: [], appendChild(option) { this.children.push(option); } });
    document.createElement = tag => ({ ...document.createDocumentFragment(), tagName: tag.toUpperCase() });
    class Option {
        constructor(text, value) { Object.assign(this, { text, value }); }
    }
    const handlers = new Map();
    const fields = new Map();
    const field = selector => {
        if (!fields.has(selector)) fields.set(selector, {
            id: selector.slice(1), options: [], writes: 0,
            get selectedOptions() { return this.options.filter(option => option.value === this.value); },
        });
        return fields.get(selector);
    };
    const $ = (target, node = typeof target === 'string' ? field(target) : target) => ({
        length: 1, 0: node,
        off() { return this; },
        on(type, selector, handler) {
            if (typeof selector === 'function') {
                handlers.set(`${type.split('.')[0]}:${target}`, selector);
                return this;
            }
            for (const event of type.split(' ')) {
                for (const id of selector.split(', ')) handlers.set(`${event}:${id}`, handler);
            }
            return this;
        },
        attr(key, value) { if (arguments.length === 1) return node[key]; node[key] = value; return this; },
        prop(key, value) { return arguments.length === 1 ? node[key] : this.attr(key, value); },
        is() { return node === document.activeElement; },
        text(value) { node.text = value; node.writes++; return this; },
        val(value) { return arguments.length ? this.attr('value', value) : node.value; },
        empty() { node.options = []; node.children = []; return this; },
        append(fragment) {
            for (const child of fragment.children || []) {
                node.children.push(child);
                if (child.tagName === 'OPTGROUP') node.options.push(...child.children);
                else node.options.push(child);
            }
            return this;
        },
        find() { return this; }, each() { return this; }, remove() { return this; },
        trigger() { document.activeElement = node; return this; },
        toggleClass() { return this; },
    });
    t.after(installGlobals({ $, Option, window: { setTimeout() {} } }));
    bindAiSettingsEvents();
    return {
        field,
        get thinkingModes() { return field('#blai-ai-thinking-mode').options.map(option => option.value); },
        click(selector) { return handlers.get(`click:${selector}`).call(field(selector), { preventDefault() {} }); },
        refresh() { return this.click('#blai-ai-model-fetch'); },
        input(selector, value, type = 'input') {
            const node = field(selector);
            node.value = value;
            document.activeElement = type === 'input' ? node : null;
            return handlers.get(`${type}:${selector}`).call(node, { type });
        },
        get state() { return field('#blai-ai-connection-status')['data-state']; },
        get title() { return field('#blai-ai-model-fetch').title; },
    };
}

export function bindLukerSettings(t) {
    const { settings, host } = installFakeHost({ t });
    const reads = installRewriteHost(t, { luker: true }, host);
    return { settings, ui: bindModelSettings(t), reads };
}

export function bindSavedSettings(t) {
    const { settings, host } = installFakeHost({ t });
    const api = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture-key', model: 'alpha', modelOptions: [' alpha ', 'alpha', 'beta'] };
    const other = { ...api, model: 'beta', temperature: 0.9 };
    Object.assign(settings.aiRewrite, api, { activeApiPreset: 'test', apiPresets: { test: api, other } });
    settings.activePreset = 'rules';
    settings.presets = { rules: buildPresetEntry(settings.rules, settings.aiRewrite) };
    ensureSettingsShape();
    const ui = bindModelSettings(t);
    return { settings, host, ui, model: ui.field('#blai-ai-model'), apiSelect: ui.field('#blai-ai-api-preset'), badge: ui.field('#blai-preset-save-state') };
}
