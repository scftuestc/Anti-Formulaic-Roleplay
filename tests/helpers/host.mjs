// Shared fake-host helpers for Node-only regression tests. No DOM or network is required.
import { EventEmitter } from 'node:events';
import { getAppContext, initAppContext } from '../../src/host/appContext.js';
import { extensionName, defaultSettings } from '../../src/settings/defaults.js';

export function installDocumentStub() {
    globalThis.document = {
        getElementById: () => null,
        querySelector: () => null,
        documentElement: { setAttribute() {} },
    };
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

export function makeAssistantMessage(mes, extra = {}) {
    return { is_user: false, mes, extra };
}

export function installFakeHost({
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
    initAppContext({
        chat,
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() {},
        saveChat,
        getSillyTavernContext: () => host,
    });
    return { chat, settings, host };
}

export function installHostEvents(t, names = []) {
    const previousWindow = globalThis.window;
    const { eventSource, event_types } = getAppContext();
    const events = new EventEmitter();
    events.makeFirst = events.prependListener;
    globalThis.window = new EventTarget();
    initAppContext({
        event_types: Object.fromEntries(names.map(name => [name, name])),
        eventSource: events,
    });
    t.after(() => {
        initAppContext({ eventSource, event_types });
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    });
    return events;
}

// CHAT_CHANGED also refreshes preset controls and Diff buttons after the synchronous reset.
export function installChatChangeEvents(t) {
    const previousDollar = globalThis.$;
    const previousDocument = globalThis.document;
    globalThis.$ = () => [];
    t.after(() => {
        if (previousDollar === undefined) delete globalThis.$;
        else globalThis.$ = previousDollar;
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    });
    installDocumentStub();
    document.querySelectorAll = () => [];
    return installHostEvents(t, ['CHAT_CHANGED']);
}

export function installTavernHelper(generateRaw) {
    globalThis.TavernHelper = { generateRaw, stopGenerationById() {} };
    return () => {
        delete globalThis.TavernHelper;
    };
}

// Count reads even when discovery catches errors from a host getter.
export function trackTavernHelperReads(t, api) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'TavernHelper');
    let reads = 0;
    Object.defineProperty(globalThis, 'TavernHelper', {
        configurable: true,
        get() { reads++; return api; },
    });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'TavernHelper', previous);
        else delete globalThis.TavernHelper;
    });
    return () => reads;
}

export function resetHostGlobals() {
    delete globalThis.TavernHelper;
    delete globalThis.CultivationRuleRouter;
    delete globalThis.Luker;
}
