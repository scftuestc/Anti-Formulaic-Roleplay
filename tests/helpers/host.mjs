// Shared fake-host helpers for Node-only regression tests. No DOM or network is required.
import { installGlobals, restoreAfter } from './globals.mjs';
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
    if (t) restoreAfter(t, restore);
    return restore;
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

// Common host behavior without Luker's optional plugin priorities. Only moves remove a registration.
function createHostEvents() {
    const byName = new Map();
    function listeners(name) {
        if (!byName.has(name)) byName.set(name, []);
        return byName.get(name);
    }
    function move(name, listener, first) {
        const list = listeners(name);
        const index = list.indexOf(listener);
        if (index !== -1) list.splice(index, 1);
        if (first) list.unshift(listener);
        else list.push(listener);
    }
    return {
        on(name, listener) { listeners(name).push(listener); },
        makeFirst(name, listener) { move(name, listener, true); },
        makeLast(name, listener) { move(name, listener, false); },
        listeners(name) { return listeners(name).slice(); },
        async emit(name, ...args) {
            // Both hosts continue on errors. Surface them to the test after all listeners run.
            const errors = [];
            for (const listener of this.listeners(name)) {
                try { await listener.apply(this, args); }
                catch (error) { errors.push(error); }
            }
            if (errors.length) throw new AggregateError(errors, `Host event ${name} failed`);
        },
    };
}

export function installHostEvents(t, names = []) {
    const { eventSource, event_types } = getAppContext();
    const events = createHostEvents();
    restoreAfter(t, installGlobals({ window: new EventTarget() }));
    initAppContext({
        event_types: Object.fromEntries(names.map(name => [name, name])),
        eventSource: events,
    });
    restoreAfter(t, () => initAppContext({ eventSource, event_types }));
    return events;
}

export function installDisplayFrames(t) {
    const frames = [];
    restoreAfter(t, installGlobals({ requestAnimationFrame: callback => frames.push(callback) }));
    function paint() {
        // Projecting a Diff button can queue another frame to measure the new element.
        let count = 0;
        while (frames.length) {
            const pending = frames.splice(0);
            count += pending.length;
            for (const callback of pending) callback();
        }
        return count;
    }
    restoreAfter(t, paint);
    return paint;
}

// CHAT_CHANGED also refreshes preset controls and Diff buttons after the synchronous reset.
export function installChatChangeEvents(t) {
    restoreAfter(t, installGlobals({ $: () => [] }));
    restoreAfter(t, installDocumentStub());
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
    restoreAfter(t, installGlobals({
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
    restoreAfter(t, installGlobals({ get TavernHelper() { reads++; return api; } }));
    return () => reads;
}
