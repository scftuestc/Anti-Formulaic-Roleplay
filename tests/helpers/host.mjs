// Shared fake-host helpers for Node-only regression tests. No DOM or network is required.
import { initAppContext } from '../../src/host/appContext.js';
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

export function installTavernHelper(generateRaw) {
    globalThis.TavernHelper = { generateRaw, stopGenerationById() {} };
    return () => {
        delete globalThis.TavernHelper;
    };
}

export function resetHostGlobals() {
    delete globalThis.TavernHelper;
    delete globalThis.CultivationRuleRouter;
    delete globalThis.Luker;
}
