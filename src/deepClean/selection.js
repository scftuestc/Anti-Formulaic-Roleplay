// Owns inventory loading, editable initial selection and the frozen input snapshot.
// Lifecycle takes over the run before resource reads begin.
import { defaultAiRewriteSettings, extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { logger } from '../log.js';
import { normalizeOptionalXmlTagNameInput } from '../scope/model.js';
import { loadDeepCleanResourceInventory } from './inventory.js';
import { deepCleanRuntimeState, freezeDeepCleanValue } from './state.js';

function selectedResourceKeys(inventory, quickSelection, specifiedCharacterKeys) {
    const characterKeys = [];
    const chatKeys = [];
    const personaKeys = [];
    const worldBookKeys = [];
    const addUnique = (values, value) => {
        if (value && !values.includes(value)) values.push(value);
    };

    const includeCharacter = (characterKey, includeChats) => {
        const character = inventory.characters.find((item) => item.characterKey === characterKey);
        if (!character) return;
        addUnique(characterKeys, character.characterKey);
        if (includeChats) {
            inventory.chats
                .filter((chat) => chat.characterKey === character.characterKey)
                .forEach((chat) => addUnique(chatKeys, chat.key));
        }
        inventory.personas
            .filter((persona) => persona.characterKeys.includes(character.characterKey))
            .forEach((persona) => addUnique(personaKeys, persona.personaKey));
        inventory.worldBooks
            .filter((worldBook) => worldBook.characterKeys.includes(character.characterKey))
            .forEach((worldBook) => addUnique(worldBookKeys, worldBook.worldBookKey));
    };

    const includeChat = (chatKey) => {
        const chat = inventory.chats.find((item) => item.key === chatKey);
        if (!chat) return;
        addUnique(chatKeys, chat.key);
        includeCharacter(chat.characterKey, false);
        inventory.personas
            .filter((persona) => persona.chatKeys.includes(chat.key))
            .forEach((persona) => addUnique(personaKeys, persona.personaKey));
        inventory.worldBooks
            .filter((worldBook) => worldBook.chatKeys.includes(chat.key))
            .forEach((worldBook) => addUnique(worldBookKeys, worldBook.worldBookKey));
    };

    if (quickSelection === 'current-chat') includeChat(inventory.current.chatKey);
    if (quickSelection === 'current-character') includeCharacter(inventory.current.characterKey, true);
    if (quickSelection === 'specified-characters') {
        specifiedCharacterKeys.forEach((characterKey) => includeCharacter(characterKey, true));
    }
    if (quickSelection === 'all-tavern') {
        inventory.characters.forEach((character) => addUnique(characterKeys, character.characterKey));
        inventory.chats.forEach((chat) => addUnique(chatKeys, chat.key));
        inventory.personas.forEach((persona) => addUnique(personaKeys, persona.personaKey));
        inventory.worldBooks.forEach((worldBook) => addUnique(worldBookKeys, worldBook.worldBookKey));
    }
    return { characterKeys, chatKeys, personaKeys, worldBookKeys };
}

export async function startDeepCleanRun() {
    deepCleanRuntimeState.deepCleanInitialController?.abort();
    const controller = new AbortController();
    deepCleanRuntimeState.deepCleanInitialController = controller;
    deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
    deepCleanRuntimeState.deepCleanSelection = null;
    let inventory;
    try {
        inventory = await loadDeepCleanResourceInventory({ signal: controller.signal });
    } catch (error) {
        if (controller.signal.aborted) return null;
        cancelDeepCleanInitialSelection();
        throw error;
    }
    if (controller.signal.aborted) return null;
    const settings = getAppContext().extension_settings?.[extensionName] ?? {};
    const presetNames = Object.keys(settings.presets ?? {});
    const activePreset = String(settings.activePreset || '');
    deepCleanRuntimeState.deepCleanSelection = {
        inventory,
        quickSelection: '',
        specifiedCharacterKeys: [],
        presetName: presetNames.includes(activePreset) ? activePreset : (presetNames[0] || ''),
        processingMode: 'program',
        programApplyPolicy: 'direct',
        messageAiScope: 'body',
        ...selectedResourceKeys(inventory, '', []),
    };
    logger.info('[Deep Clean] initial-selection');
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
    selection.specifiedCharacterKeys = (Array.isArray(characterKeys) ? characterKeys : [])
        .filter((characterKey, index, values) => (
            typeof characterKey === 'string'
            && values.indexOf(characterKey) === index
            && selection.inventory.characters.some((character) => character.characterKey === characterKey)
        ));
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
    selection[property] = (Array.isArray(keys) ? keys : [])
        .filter((key, index, values) => (
            typeof key === 'string'
            && values.indexOf(key) === index
            && selection.inventory[source[0]].some((item) => item[source[1]] === key)
        ));
    return selection;
}

export function setDeepCleanLocalOption(option, value) {
    const selection = getDeepCleanInitialSelection();
    if (!selection) return null;
    if (option === 'presetName') {
        const presetName = String(value || '');
        const presets = getAppContext().extension_settings?.[extensionName]?.presets ?? {};
        if (Object.hasOwn(presets, presetName)) selection.presetName = presetName;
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

export function freezeDeepCleanInput(selection) {
    const settings = getAppContext().extension_settings?.[extensionName] ?? {};
    const preset = settings?.presets?.[selection.presetName];
    if (!preset) throw new Error('Deep Clean selected preset no longer exists');
    const globalAiSettings = { ...defaultAiRewriteSettings, ...(settings.aiRewrite || {}) };
    const chats = selection.chatKeys.map((key) => {
        const chat = selection.inventory.chats.find((item) => item.key === key);
        if (!chat) throw new Error(`Deep Clean selected Chat no longer exists: ${key}`);
        return { characterKey: chat.characterKey, chatId: chat.chatId };
    });
    return freezeDeepCleanValue({
        presetName: selection.presetName,
        preset: structuredClone(preset),
        processingMode: selection.processingMode,
        programApplyPolicy: selection.programApplyPolicy,
        messageAiScope: selection.messageAiScope,
        aiConnection: {
            baseUrl: String(globalAiSettings.baseUrl || '').trim(),
            apiKey: String(globalAiSettings.apiKey || ''),
            model: String(globalAiSettings.model || '').trim(),
            excludedParameters: String(globalAiSettings.excludedParameters || ''),
            additionalParameters: String(globalAiSettings.additionalParameters || ''),
            streamingEnabled: globalAiSettings.streamingEnabled === true,
        },
        characterKeys: [...selection.characterKeys],
        chatKeys: [...selection.chatKeys],
        chats,
        personaKeys: [...selection.personaKeys],
        worldBookKeys: [...selection.worldBookKeys],
        processingSemantics: {
            scopeTags: structuredClone(settings.scopeTags || []),
            scopeTagBuiltinDismissed: structuredClone(settings.scopeTagBuiltinDismissed || []),
            scopeTagMode: settings.scopeTagMode === 'cleanse-inside' ? 'cleanse-inside' : 'protect',
            aiXmlScopeTag: normalizeOptionalXmlTagNameInput(settings.aiRewrite?.xmlScopeTag, 'content'),
            aiProtectXmlComments: settings.aiRewrite?.protectXmlComments === true,
        },
    });
}
