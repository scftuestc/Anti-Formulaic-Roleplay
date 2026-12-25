/** Reads the selectable Deep Clean resource inventory; selection and session ownership remain elsewhere. */
import { getSillyTavernContextSnapshot } from '../host/context.js';
import { isLukerHost } from '../integrations/luker.js';
import { requestHeaders } from './apply/io.js';

// A directory may include metadata for every chat of one character.
const chatDirectoryBatchSize = 3;

function characterKeyOf(character) {
    return typeof character?.avatar === 'string' ? character.avatar : '';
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
        });
    }
    return [...resources.values()];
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

    const sources = new Set();
    const characters = [];
    for (const character of Array.isArray(context.characters) ? context.characters : []) {
        const characterKey = characterKeyOf(character);
        if (!characterKey || sources.has(characterKey)) continue;
        sources.add(characterKey);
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
    options.signal?.throwIfAborted();
    const personaKeys = options.skipPersonas ? [] : await loadPersonaKeys(context, fetchImpl, options.signal);
    options.signal?.throwIfAborted();
    const personas = indexResources(personaKeys, 'personaKey', context.powerUserSettings?.personas);

    const chats = new Map();
    function addChat(characterKey, chatId) {
        const key = chatKey(characterKey, chatId);
        if (!chats.has(key)) chats.set(key, { key, characterKey, chatId, displayLabel: chatId });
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
            batch.forEach(({ characterKey }, index) => {
                for (const metadata of directories[index]) {
                    const chatId = chatIdOf(metadata);
                    if (chatId) addChat(characterKey, chatId);
                }
            });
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
    if (currentChatKey) addChat(currentCharacterKey, currentChatId);

    return {
        current: { groupChat, characterKey: currentCharacterKey, chatKey: currentChatKey },
        characters,
        chats: [...chats.values()],
        personas,
        worldBooks,
    };
}
