// Owns inventory loading, editable initial selection and the frozen input snapshot.
// Lifecycle takes over the run before resource reads begin.
import { defaultAiRewriteSettings, extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { snapshotAiConnection } from '../aiRewrite/providers.js';
import { resolveAiSamplingSettings } from '../presets/model.js';
import { logger } from '../log.js';
import { normalizeOptionalXmlTagNameInput } from '../scope/model.js';
import { loadDeepCleanResourceInventory } from './inventory.js';
import { resolveDeepCleanAiBatchMode } from './aiPlanning.js';
import { deepCleanRuntimeState, freezeDeepCleanValue } from './state.js';

function validKeys(keys, items, property) {
    if (!Array.isArray(keys) || !keys.length) return [];
    const available = new Set(items.map(item => item[property]));
    return [...new Set(keys)].filter(key => typeof key === 'string' && available.has(key));
}

// Group in inventory order, then expand in the user's character order.
function linkedKeys(items, property, characterKeys, chatKey) {
    const byCharacter = new Map(characterKeys.map(key => [key, []]));
    const chatLinks = [];
    for (const item of items) {
        const key = item[property];
        if (!key) continue;
        for (const owner of item.characterKeys ?? [item.characterKey]) {
            byCharacter.get(owner)?.push(key);
        }
        if (chatKey && item.chatKeys.includes(chatKey)) chatLinks.push(key);
    }
    const keys = new Set();
    for (const group of byCharacter.values()) {
        for (const key of group) keys.add(key);
    }
    for (const key of chatLinks) keys.add(key);
    return [...keys];
}

function selectedResourceKeys(inventory, quickSelection, specifiedCharacterKeys) {
    const { characters, chats, personas, worldBooks, current } = inventory;
    if (quickSelection === 'all-tavern') {
        const allKeys = (items, property) => [...new Set(items.map(item => item[property]).filter(Boolean))];
        return {
            characterKeys: allKeys(characters, 'characterKey'),
            chatKeys: allKeys(chats, 'key'),
            personaKeys: allKeys(personas, 'personaKey'),
            worldBookKeys: allKeys(worldBooks, 'worldBookKey'),
        };
    }

    const chat = quickSelection === 'current-chat' && chats.find(item => item.key === current.chatKey);
    let characterKeys = [];
    if (chat || quickSelection === 'current-character') {
        characterKeys = validKeys([chat ? chat.characterKey : current.characterKey], characters, 'characterKey');
    } else if (quickSelection === 'specified-characters') {
        characterKeys = specifiedCharacterKeys;
    }
    if (!chat && !characterKeys.length) return { characterKeys: [], chatKeys: [], personaKeys: [], worldBookKeys: [] };
    return {
        characterKeys: [...characterKeys],
        chatKeys: chat ? [chat.key] : linkedKeys(chats, 'key', characterKeys),
        personaKeys: linkedKeys(personas, 'personaKey', characterKeys, chat?.key),
        worldBookKeys: linkedKeys(worldBooks, 'worldBookKey', characterKeys, chat?.key),
    };
}

// Keep only the displayed batch choice in the editable selection, never the connection.
function defaultAiBatchMode(settings, presetName) {
    return resolveDeepCleanAiBatchMode({ presetName, preset: settings.presets?.[presetName], aiConnection: settings.aiRewrite });
}

export async function startDeepCleanRun() {
    deepCleanRuntimeState.deepCleanInitialController?.abort();
    const controller = new AbortController();
    deepCleanRuntimeState.deepCleanInitialController = controller;
    deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
    deepCleanRuntimeState.deepCleanSelection = null;
    const protectPersonaDescription = getAppContext().extension_settings?.[extensionName]?.protectPersonaDescription === true;
    let inventory;
    try {
        inventory = await loadDeepCleanResourceInventory({ signal: controller.signal, skipPersonas: protectPersonaDescription });
    } catch (error) {
        if (controller.signal.aborted) return null;
        cancelDeepCleanInitialSelection();
        throw error;
    }
    if (controller.signal.aborted) return null;
    const settings = getAppContext().extension_settings?.[extensionName] ?? {};
    const presetNames = Object.keys(settings.presets ?? {});
    const activePreset = String(settings.activePreset || '');
    const presetName = presetNames.includes(activePreset) ? activePreset : (presetNames[0] || '');
    deepCleanRuntimeState.deepCleanSelection = {
        inventory,
        protectPersonaDescription,
        quickSelection: '',
        specifiedCharacterKeys: [],
        presetName,
        processingMode: 'program',
        aiBatchMode: defaultAiBatchMode(settings, presetName),
        programApplyPolicy: 'direct',
        messageAiScope: 'body',
        ...selectedResourceKeys(inventory, '', []),
    };
    logger.info('[深度清理] initial-selection');
    return deepCleanRuntimeState.deepCleanSelection;
}

export function getDeepCleanInitialSelection() {
    return deepCleanRuntimeState.deepCleanPhase === 'initial-selection'
        ? deepCleanRuntimeState.deepCleanSelection
        : null;
}

export function cancelDeepCleanInitialSelection() {
    if (deepCleanRuntimeState.deepCleanPhase !== 'initial-selection') return false;
    deepCleanRuntimeState.deepCleanInitialController?.abort();
    deepCleanRuntimeState.deepCleanInitialController = null;
    deepCleanRuntimeState.deepCleanSelection = null;
    deepCleanRuntimeState.deepCleanPhase = null;
    return true;
}

export function chooseDeepCleanQuickSelection(quickSelection) {
    const selection = getDeepCleanInitialSelection();
    if (!selection) return null;
    selection.quickSelection = quickSelection;
    Object.assign(selection, selectedResourceKeys(
        selection.inventory,
        selection.quickSelection,
        selection.specifiedCharacterKeys,
    ));
    return selection;
}

export function setDeepCleanSpecifiedCharacters(characterKeys) {
    const selection = getDeepCleanInitialSelection();
    if (!selection) return null;
    selection.specifiedCharacterKeys = validKeys(characterKeys, selection.inventory.characters, 'characterKey');
    if (selection.quickSelection === 'specified-characters') {
        Object.assign(selection, selectedResourceKeys(
            selection.inventory,
            selection.quickSelection,
            selection.specifiedCharacterKeys,
        ));
    }
    return selection;
}

export function setDeepCleanFinalSelection(kind, keys) {
    const selection = getDeepCleanInitialSelection();
    const propertyByKind = {
        character: 'characterKeys',
        chat: 'chatKeys',
        persona: 'personaKeys',
        'world-book': 'worldBookKeys',
    };
    const sourceByKind = {
        character: ['characters', 'characterKey'],
        chat: ['chats', 'key'],
        persona: ['personas', 'personaKey'],
        'world-book': ['worldBooks', 'worldBookKey'],
    };
    const property = propertyByKind[kind];
    const source = sourceByKind[kind];
    if (!selection || !property || !source) return null;
    selection[property] = validKeys(keys, selection.inventory[source[0]], source[1]);
    return selection;
}

export function setDeepCleanLocalOption(option, value) {
    const selection = getDeepCleanInitialSelection();
    if (!selection) return null;
    if (option === 'presetName') {
        const presetName = String(value || '');
        const settings = getAppContext().extension_settings?.[extensionName] ?? {};
        if (Object.hasOwn(settings.presets ?? {}, presetName) && presetName !== selection.presetName) {
            selection.presetName = presetName;
            selection.aiBatchMode = defaultAiBatchMode(settings, presetName);
        }
    }
    if (option === 'aiBatchMode' && ['stable', 'balanced', 'preset'].includes(value)) {
        selection.aiBatchMode = value;
    }
    if (option === 'processingMode' && (value === 'program' || value === 'program-ai')) {
        selection.processingMode = value;
    }
    if (option === 'programApplyPolicy' && (value === 'direct' || value === 'review')) {
        selection.programApplyPolicy = value;
    }
    if (option === 'messageAiScope' && (value === 'body' || value === 'whole-message')) {
        selection.messageAiScope = value;
    }
    return selection;
}

export function resolveDeepCleanSampling(settings, presetName) {
    const draft = settings.activePreset === presetName ? settings.aiRewrite?.samplingOverrides : null;
    return resolveAiSamplingSettings(settings.aiRewrite, draft ?? settings.presets?.[presetName]?.aiRewrite ?? {});
}

export function freezeDeepCleanInput(selection) {
    const settings = getAppContext().extension_settings?.[extensionName] ?? {};
    const preset = settings?.presets?.[selection.presetName];
    if (!preset) throw new Error('Deep Clean selected preset no longer exists');
    const globalAiSettings = { ...defaultAiRewriteSettings, ...(settings.aiRewrite || {}) };
    const frozenPreset = structuredClone(preset);
    if (frozenPreset.aiRewrite) Object.assign(frozenPreset.aiRewrite, resolveDeepCleanSampling(settings, selection.presetName));
    const chatByKey = new Map();
    if (selection.chatKeys.length) {
        for (const chat of selection.inventory.chats) {
            const key = chat.key;
            if (!chatByKey.has(key)) chatByKey.set(key, chat);
        }
    }
    const chats = selection.chatKeys.map((key) => {
        const chat = chatByKey.get(key);
        if (!chat) throw new Error(`Deep Clean selected Chat no longer exists: ${key}`);
        return { characterKey: chat.characterKey, chatId: chat.chatId };
    });
    return freezeDeepCleanValue({
        presetName: selection.presetName,
        preset: frozenPreset,
        processingMode: selection.processingMode,
        aiBatchMode: selection.aiBatchMode,
        programApplyPolicy: selection.programApplyPolicy,
        messageAiScope: selection.messageAiScope,
        aiConnection: snapshotAiConnection(globalAiSettings),
        characterKeys: [...selection.characterKeys],
        chatKeys: [...selection.chatKeys],
        chats,
        personaKeys: settings.protectPersonaDescription === true ? [] : [...selection.personaKeys],
        worldBookKeys: [...selection.worldBookKeys],
        processingSemantics: {
            skipUserMessages: settings.skipUserMessages === true,
            scopeTags: structuredClone(settings.scopeTags || []),
            scopeTagBuiltinDismissed: structuredClone(settings.scopeTagBuiltinDismissed || []),
            scopeTagMode: settings.scopeTagMode === 'cleanse-inside' ? 'cleanse-inside' : 'protect',
            aiXmlScopeTag: normalizeOptionalXmlTagNameInput(settings.aiRewrite?.xmlScopeTag, 'content'),
            aiProtectXmlComments: settings.aiRewrite?.protectXmlComments === true,
        },
    });
}
