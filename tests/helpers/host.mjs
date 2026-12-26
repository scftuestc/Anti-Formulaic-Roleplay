// Shared fake-host helpers for Node-only regression tests. No DOM or network is required.
import { EventEmitter } from 'node:events';
import { installGlobals } from './globals.mjs';
import { getAppContext, initAppContext } from '../../src/host/appContext.js';
import { extensionName, defaultSettings } from '../../src/settings/defaults.js';

export function installDocumentStub() {
    const document = {
        getElementById: () => null,
        querySelector: () => null,
        documentElement: { setAttribute() {} },
    };
    return installGlobals({ document });
}

export function makeSettings(overrides = {}) {
    const settings = structuredClone(defaultSettings);
    Object.assign(settings, {
        logLevel: 0,
        diffTrackedMessageLimit: 20,
        scopeTagMode: 'protect',
        scopeTags: [],
        ...overrides,
    });
    return settings;
}

export function makeRewriteSettings(subRules, ai = {}) {
    const settings = makeSettings({ rules: [{ name: 'Fixture', enabled: true, subRules }] });
    Object.assign(settings.aiRewrite, {
        enabled: true, xmlScopeTag: '', maxRetries: 0,
        baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model',
        ...ai,
    });
    return settings;
}

export function makeAssistantMessage(mes, extra = {}) {
    return { is_user: false, mes, extra };
}

// initAppContext merges references into a singleton. Restore its shape as well as its values.
export function installAppContext(t, overrides = {}) {
    const context = getAppContext();
    const previous = { ...context };
    initAppContext(overrides);
    const restore = () => {
        for (const key of Object.keys(context)) {
            if (!Object.hasOwn(previous, key)) delete context[key];
        }
        initAppContext(previous);
    };
    if (t) restoreHostAfter(t, restore);
    return restore;
}

// node:test runs t.after hooks in registration order. Unwind overlapping host fixtures in reverse.
const hostRestores = new WeakMap();

function restoreHostAfter(t, restore) {
    let stack = hostRestores.get(t);
    if (!stack) {
        stack = [];
        hostRestores.set(t, stack);
        t.after(() => {
            for (const undo of stack.reverse()) undo();
        });
    }
    stack.push(restore);
}

export function installFakeHost({
    t,
    chat = [],
    settings = makeSettings(),
    chatId = 'fixture-chat',
    saveChat = async () => {},
    context = {},
} = {}) {
    const host = {
        chat,
        chatId,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        updateMessageBlock() {},
        ...context,
    };
    const restore = installAppContext(t, {
        chat,
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() {},
        saveChat,
        getSillyTavernContext: () => host,
    });
    return { chat, settings, host, restore };
}

export function installHostEvents(t, names = []) {
    const { eventSource, event_types } = getAppContext();
    const events = new EventEmitter();
    events.makeFirst = events.prependListener;
    restoreHostAfter(t, installGlobals({ window: new EventTarget() }));
    initAppContext({
        event_types: Object.fromEntries(names.map(name => [name, name])),
        eventSource: events,
    });
    restoreHostAfter(t, () => initAppContext({ eventSource, event_types }));
    return events;
}

// CHAT_CHANGED also refreshes preset controls and Diff buttons after the synchronous reset.
export function installChatChangeEvents(t) {
    restoreHostAfter(t, installGlobals({ $: () => [] }));
    restoreHostAfter(t, installDocumentStub());
    document.querySelectorAll = () => [];
    return installHostEvents(t, ['CHAT_CHANGED']);
}

export const rewriteHosts = [
    ['Luker', { luker: true }, 'proxy'],
    ['Luker with TavernHelper', { luker: true, hasHelper: true }, 'proxy'],
    ['SillyTavern with a rule router', { router: true, hasHelper: true }, 'proxy'],
    ['plain SillyTavern', { hasHelper: true }, 'helper'],
];

export function installRewriteHost(t, { luker, router, hasHelper }, host, helper) {
    restoreHostAfter(t, installGlobals({
        Luker: luker ? { getContext: () => host } : undefined,
        CultivationRuleRouter: router ? {} : undefined,
    }));
    return trackTavernHelperReads(t, hasHelper ? helper : undefined);
}

export function installTavernHelper(generateRaw) {
    return installGlobals({ TavernHelper: { generateRaw, stopGenerationById() {} } });
}

// Count reads even when discovery catches errors from a host getter.
export function trackTavernHelperReads(t, api) {
    let reads = 0;
    restoreHostAfter(t, installGlobals({ get TavernHelper() { reads++; return api; } }));
    return () => reads;
}
