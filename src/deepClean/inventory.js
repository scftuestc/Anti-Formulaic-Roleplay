/** Reads the selectable Deep Clean resource inventory; selection and session ownership remain elsewhere. */
import { getDeepCleanHostOwnershipSnapshot, getSillyTavernContextSnapshot } from '../host/context.js';
import { isLukerHost } from '../integrations/luker.js';
import { requestHeaders } from './apply/io.js';

// A directory may include metadata for every chat of one character.
const chatDirectoryBatchSize = 3;

function characterKeyOf(character) {
    return typeof character?.avatar === 'string' ? character.avatar : '';
}

function characterFileKey(characterKey) {
    return characterKey.replace(/\.[^/.]+$/, '');
}

function currentCharacterOf(context) {
    const index = Number(context?.characterId);
    return Number.isInteger(index) ? context.characters?.[index] ?? null : null;
}

function isGroupChatOpen(context) {
    return context?.groupId !== null && context?.groupId !== undefined && String(context.groupId) !== '';
}

function currentChatIdOf(context) {
    if (context?.chatId === null || context?.chatId === undefined) return '';
    return String(context.chatId);
}

async function loadPersonaKeys(context, fetchImpl, signal) {
    const response = await fetchImpl('/api/avatars/get', {
        method: 'POST',
        headers: requestHeaders(context, { omitContentType: true }),
        signal,
    });
    if (!response?.ok) throw new Error('Deep Clean Persona index request failed');
    const identities = await response.json();
    if (!Array.isArray(identities)) throw new Error('Deep Clean Persona index response is invalid');
    return identities;
}

async function loadCharacterChats(context, fetchImpl, characterKey, signal) {
    const response = await fetchImpl('/api/characters/chats', {
        method: 'POST',
        headers: requestHeaders(context),
        body: JSON.stringify({ avatar_url: characterKey, metadata: true }),
        signal,
    });
    if (!response?.ok) throw new Error(`Deep Clean Character Chat index request failed for ${characterKey}`);
    const chats = await response.json();
    if (Array.isArray(chats)) return chats;
    // Only SillyTavern uses this response for a missing chat directory.
    if (!isLukerHost() && chats?.error === true && Object.keys(chats).length === 1) return [];
    throw new Error(`无法读取角色 ${characterKey} 的聊天列表，请检查宿主日志后重试。`);
}

function chatIdOf(metadata) {
    if (typeof metadata?.file_id === 'string' && metadata.file_id) return metadata.file_id;
    if (typeof metadata?.file_name !== 'string') return '';
    return metadata.file_name.replace(/\.jsonl$/i, '');
}

function chatKey(characterKey, chatId) {
    return `${characterKey}\u0000${chatId}`;
}

function indexResources(keys, keyName, labels) {
    const resources = new Map();
    for (const key of keys) {
        if (typeof key !== 'string' || !key || resources.has(key)) continue;
        resources.set(key, {
            [keyName]: key,
            displayLabel: String(labels?.[key] || key),
            characterKeys: new Set(),
            chatKeys: new Set(),
        });
    }
    return resources;
}

function resourceList(resources) {
    return Array.from(resources.values(), (resource) => ({
        ...resource,
        characterKeys: [...resource.characterKeys],
        chatKeys: [...resource.chatKeys],
    }));
}

function addRelation(resource, characterKey, key) {
    if (!resource) return;
    resource.characterKeys.add(characterKey);
    if (key) resource.chatKeys.add(key);
}

function indexPersonaConnections(personas, descriptions) {
    const byCharacter = new Map();
    for (const [key, persona] of personas) {
        const connections = descriptions[key]?.connections;
        if (!Array.isArray(connections)) continue;
        for (const connection of connections) {
            if (connection?.type !== 'character') continue;
            const id = connection.id;
            if (!byCharacter.has(id)) byCharacter.set(id, new Set());
            byCharacter.get(id).add(persona);
        }
    }
    return byCharacter;
}

function hasEmbeddedCharacterWorldBook(character) {
    return Boolean(character?.data?.character_book && typeof character.data.character_book === 'object');
}

/**
 * Loads the complete selectable Deep Clean index from SillyTavern-owned sources.
 * Selection is deliberately not part of this result; the Initial Selection page owns it.
 */
export async function loadDeepCleanResourceInventory(options = {}) {
    const context = options.context ?? getSillyTavernContextSnapshot();
    const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    if (typeof fetchImpl !== 'function') throw new Error('Deep Clean index fetch is unavailable');

    const hostOwnership = getDeepCleanHostOwnershipSnapshot();
    const worldInfoState = Object.hasOwn(options, 'worldInfoState')
        ? options.worldInfoState
        : hostOwnership.worldInfoState;
    const sources = new Map();
    const characters = [];
    for (const character of Array.isArray(context.characters) ? context.characters : []) {
        const characterKey = characterKeyOf(character);
        if (!characterKey || sources.has(characterKey)) continue;
        sources.set(characterKey, character);
        characters.push({
            characterKey,
            displayLabel: String(character.name || characterKey),
            hasEmbeddedWorldBook: hasEmbeddedCharacterWorldBook(character),
        });
    }

    if (typeof context.getWorldInfoNames !== 'function') {
        throw new Error('Deep Clean World Book index is unavailable');
    }
    const worldBooks = indexResources(context.getWorldInfoNames(), 'worldBookKey');
    const extraBooks = new Map();
    for (const lore of worldInfoState?.charLore ?? []) {
        if (lore && !extraBooks.has(lore.name)) extraBooks.set(lore.name, lore.extraBooks);
    }
    const powerUser = context.powerUserSettings ?? {};
    options.signal?.throwIfAborted();
    const personaKeys = options.skipPersonas ? [] : await loadPersonaKeys(context, fetchImpl, options.signal);
    options.signal?.throwIfAborted();
    const personas = indexResources(personaKeys, 'personaKey', powerUser.personas);
    const connections = indexPersonaConnections(personas, powerUser.persona_descriptions ?? {});

    const chats = new Map();
    function addChat(characterKey, chatId, metadata, live = false) {
        const key = chatKey(characterKey, chatId);
        if (!live && chats.has(key)) return;
        chats.set(key, { key, characterKey, chatId, displayLabel: chatId });
        addRelation(personas.get(metadata?.persona), characterKey, key);
        addRelation(worldBooks.get(metadata?.world_info), characterKey, key);
    }

    function indexCharacter(characterKey, chatMetadataList) {
        const source = sources.get(characterKey);
        addRelation(worldBooks.get(source.data?.extensions?.world), characterKey);
        const additionalBooks = extraBooks.get(characterFileKey(characterKey));
        if (Array.isArray(additionalBooks)) {
            for (const book of additionalBooks) addRelation(worldBooks.get(book), characterKey);
        }
        for (const persona of connections.get(characterKey) ?? []) addRelation(persona, characterKey);

        for (const metadata of chatMetadataList) {
            const chatId = chatIdOf(metadata);
            if (chatId) addChat(characterKey, chatId, metadata.chat_metadata);
        }
    }

    const controller = new AbortController();
    const cancel = () => controller.abort();
    options.signal?.addEventListener('abort', cancel, { once: true });
    try {
        for (let start = 0; start < characters.length; start += chatDirectoryBatchSize) {
            const batch = characters.slice(start, start + chatDirectoryBatchSize);
            const directories = await Promise.all(batch.map(({ characterKey }) =>
                loadCharacterChats(context, fetchImpl, characterKey, controller.signal)));
            controller.signal.throwIfAborted();
            batch.forEach(({ characterKey }, index) => indexCharacter(characterKey, directories[index]));
        }
    } catch (error) {
        controller.abort();
        throw error;
    } finally {
        options.signal?.removeEventListener('abort', cancel);
    }

    const groupChat = isGroupChatOpen(context);
    const currentCharacterKey = groupChat ? '' : characterKeyOf(currentCharacterOf(context));
    const currentChatId = groupChat ? '' : currentChatIdOf(context);
    const currentChatKey = currentCharacterKey && currentChatId
        ? chatKey(currentCharacterKey, currentChatId)
        : '';
    if (currentChatKey) {
        // Live metadata can add relations even when the saved chat already exists.
        addChat(currentCharacterKey, currentChatId, context.chatMetadata, true);
        const currentPersonaIdentity = Object.hasOwn(options, 'currentPersonaIdentity')
            ? String(options.currentPersonaIdentity || '')
            : String(hostOwnership.currentPersonaIdentity || '');
        addRelation(personas.get(currentPersonaIdentity), currentCharacterKey, currentChatKey);
    }

    return {
        current: { groupChat, characterKey: currentCharacterKey, chatKey: currentChatKey },
        characters,
        chats: [...chats.values()],
        personas: resourceList(personas),
        worldBooks: resourceList(worldBooks),
    };
}
