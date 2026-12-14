// Owns Character-card persistence and post-save live Character synchronization, including embedded Character World Book entries.

import { getSillyTavernContextSnapshot } from '../../host/context.js';
import { assertDeepCleanWriteAllowed, cloneJson, DeepCleanPartialWriteError, isRecord, postJson, postResponse, stableStringify } from './io.js';

async function readCharacter(fetchImpl, context, characterKey) {
    const character = await postJson(
        fetchImpl,
        context,
        '/api/characters/get',
        { avatar_url: characterKey },
        `Deep Clean 角色读取失败： ${characterKey}`,
    );
    if (!isRecord(character) || !isRecord(character.data)) {
        throw new Error(`Deep Clean 角色响应无效： ${characterKey}`);
    }
    return character;
}

function characterValue(data, change) {
    const locator = change.locator;
    if (change.kind === 'character-description' && locator.field === 'data.description') return data.description;
    if (change.kind === 'character-personality' && locator.field === 'data.personality') return data.personality;
    if (change.kind === 'character-first-message' && locator.field === 'data.first_mes') return data.first_mes;
    if (change.kind === 'character-alternate-greeting') {
        const index = locator.alternateGreetingIndex;
        return Array.isArray(data.alternate_greetings) && Number.isInteger(index)
            ? data.alternate_greetings[index]
            : undefined;
    }
    if (change.kind === 'embedded-world-book-entry') {
        const entries = data.character_book?.entries;
        if (!Array.isArray(entries) || !Number.isInteger(locator.entryId)) return undefined;
        const matches = entries.filter((entry) => isRecord(entry) && entry.id === locator.entryId);
        return matches.length === 1 ? matches[0].content : undefined;
    }
    return undefined;
}

function findCharacterLiveMirror(characterKey) {
    const context = getSillyTavernContextSnapshot();
    const matches = Array.isArray(context.characters)
        ? context.characters.filter((character) => isRecord(character) && character.avatar === characterKey)
        : [];
    return matches.length === 1 && isRecord(matches[0].data) ? matches[0] : null;
}

// The merge endpoint replaces whole arrays. Ignore unrelated card metadata
// and compare the host's potentially shallow mirror to its own baseline.
function characterFingerprint(character, kinds) {
    const { data } = character;
    return stableStringify([
        kinds.has('character-description') && [character.description ?? data.description, data.description],
        kinds.has('character-personality') && [character.personality ?? data.personality, data.personality],
        kinds.has('character-first-message') && [character.first_mes ?? data.first_mes, data.first_mes],
        kinds.has('character-alternate-greeting') && data.alternate_greetings,
        kinds.has('embedded-world-book-entry') && data.character_book?.entries,
    ]);
}

function syncCharacterLiveMirror(live, kinds, verified) {
    if (kinds.has('character-description')) {
        live.description = verified.description;
        live.data.description = verified.data.description;
    }
    if (kinds.has('character-personality')) {
        live.personality = verified.personality;
        live.data.personality = verified.data.personality;
    }
    if (kinds.has('character-first-message')) {
        live.first_mes = verified.first_mes;
        live.data.first_mes = verified.data.first_mes;
    }
    if (kinds.has('character-alternate-greeting')) {
        live.data.alternate_greetings = cloneJson(verified.data.alternate_greetings);
    }
    if (kinds.has('embedded-world-book-entry')) {
        if (!isRecord(live.data.character_book)) live.data.character_book = {};
        live.data.character_book.entries = cloneJson(verified.data.character_book.entries);
    }
}

export async function applyCharacterUnit(fetchImpl, context, characterKey, changes, shouldStop) {
    const liveCharacter = findCharacterLiveMirror(characterKey);
    if (!liveCharacter) throw new Error(`Deep Clean 角色实时镜像缺失或重复：${characterKey}`);
    const kinds = new Set(changes.map((change) => change.kind));
    const liveFingerprint = characterFingerprint(liveCharacter, kinds);
    const liveUnchanged = () => findCharacterLiveMirror(characterKey) === liveCharacter
        && characterFingerprint(liveCharacter, kinds) === liveFingerprint;
    const character = await readCharacter(fetchImpl, context, characterKey);
    const data = character.data;
    const update = { avatar: characterKey, data: {} };
    let alternateGreetings = null;
    let embeddedEntries = null;

    for (const change of changes) {
        if (characterValue(data, change) !== change.originalText) {
            throw new Error(`Deep Clean 角色内容在冻结后已变更: ${characterKey}/${change.kind}`);
        }
        if (change.kind === 'character-description') update.data.description = change.reviewedText;
        else if (change.kind === 'character-personality') update.data.personality = change.reviewedText;
        else if (change.kind === 'character-first-message') update.data.first_mes = change.reviewedText;
        else if (change.kind === 'character-alternate-greeting') {
            alternateGreetings ??= cloneJson(data.alternate_greetings);
            alternateGreetings[change.locator.alternateGreetingIndex] = change.reviewedText;
        } else if (change.kind === 'embedded-world-book-entry') {
            embeddedEntries ??= cloneJson(data.character_book.entries);
            const matches = embeddedEntries.filter((entry) => isRecord(entry) && entry.id === change.locator.entryId);
            if (matches.length !== 1) {
                throw new Error(`Deep Clean 角色内嵌世界书条目缺失或重复: ${characterKey}/${change.locator.entryId}`);
            }
            matches[0].content = change.reviewedText;
        } else {
            throw new Error(`Deep Clean 角色内容类型不受支持: ${change.kind}`);
        }
    }
    if (alternateGreetings) update.data.alternate_greetings = alternateGreetings;
    if (embeddedEntries) update.data.character_book = { entries: embeddedEntries };

    const initialFingerprint = characterFingerprint(character, kinds);
    const latest = await readCharacter(fetchImpl, context, characterKey);
    if (!liveUnchanged() || characterFingerprint(latest, kinds) !== initialFingerprint
        || (liveCharacter.shallow !== true && liveFingerprint !== initialFingerprint)) {
        throw new Error(`Deep Clean 角色在应用期间被修改，已取消写入：${characterKey}`);
    }
    assertDeepCleanWriteAllowed(shouldStop);
    await postResponse(
        fetchImpl,
        context,
        '/api/characters/merge-attributes',
        update,
        `Deep Clean 角色保存失败： ${characterKey}`,
    );
    let verified;
    try {
        verified = await readCharacter(fetchImpl, context, characterKey);
    } catch (cause) {
        throw new DeepCleanPartialWriteError('角色保存请求已被接受，但无法重新读取。请核对角色卡，不要重复应用。', { cause });
    }
    if (changes.some(change => characterValue(verified.data, change) !== change.reviewedText)) {
        throw new DeepCleanPartialWriteError('角色保存请求已被接受，但写后校验失败，未同步本地角色。请核对角色卡。');
    }
    if (!liveUnchanged()) {
        throw new DeepCleanPartialWriteError('角色已写入，但实时内容已变化，未同步本地角色。请保留当前编辑并核对角色卡。');
    }
    syncCharacterLiveMirror(liveCharacter, kinds, verified);
}
