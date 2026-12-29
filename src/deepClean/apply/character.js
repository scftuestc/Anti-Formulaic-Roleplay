// Owns Character-card persistence and post-save live Character synchronization, including embedded Character World Book entries.

import { getSillyTavernContextSnapshot } from '../../host/context.js';
import { isLukerHost } from '../../integrations/luker.js';
import { DeepCleanWriteError } from '../writeErrors.js';
import { assertDeepCleanWriteAllowed, cloneJson, conditionalReplace, DeepCleanPartialWriteError, isRecord, postJson, postLukerPatch, postResponse, stableStringify, syncAfterConfirmedWrite } from './io.js';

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

const scalarFields = new Map([
    ['character-description', 'description'],
    ['character-personality', 'personality'],
    ['character-first-message', 'first_mes'],
]);

function characterTarget(data, change) {
    const locator = change.locator;
    const field = scalarFields.get(change.kind);
    if (field && locator.field === `data.${field}`) return { field, value: data[field] };
    if (change.kind === 'character-alternate-greeting') {
        const index = locator.alternateGreetingIndex;
        return Array.isArray(data.alternate_greetings) && Number.isInteger(index)
            ? { index, value: data.alternate_greetings[index] }
            : undefined;
    }
    if (change.kind === 'embedded-world-book-entry') {
        const entries = data.character_book?.entries;
        if (!Array.isArray(entries) || !Number.isInteger(locator.entryId)) return undefined;
        let target;
        for (const [index, entry] of entries.entries()) {
            if (!isRecord(entry) || entry.id !== locator.entryId) continue;
            if (target) return undefined;
            target = { index, value: entry.content };
        }
        return target;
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
        ...Array.from(scalarFields, ([kind, field]) => kinds.has(kind) && [character[field] ?? data[field], data[field]]),
        kinds.has('character-alternate-greeting') && data.alternate_greetings,
        kinds.has('embedded-world-book-entry') && data.character_book?.entries,
    ]);
}

function syncCharacterLiveMirror(live, kinds, verified) {
    for (const [kind, field] of scalarFields) {
        if (!kinds.has(kind)) continue;
        live[field] = verified[field];
        live.data[field] = verified.data[field];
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
    if (!liveCharacter) throw new DeepCleanWriteError('target_missing', `Deep Clean 角色实时镜像缺失或重复：${characterKey}`);
    const kinds = new Set(changes.map((change) => change.kind));
    const liveFingerprint = characterFingerprint(liveCharacter, kinds);
    const liveUnchanged = () => findCharacterLiveMirror(characterKey) === liveCharacter
        && characterFingerprint(liveCharacter, kinds) === liveFingerprint;
    const character = await readCharacter(fetchImpl, context, characterKey);
    const data = character.data;
    const update = { avatar: characterKey, data: {} };
    const operations = isLukerHost() ? [] : null;
    // Guard each array once before replacing individual slots, including against reordering.
    if (operations && kinds.has('character-alternate-greeting')) {
        operations.push({ op: 'test', path: '/data/alternate_greetings', value: data.alternate_greetings });
    }
    if (operations && kinds.has('embedded-world-book-entry')) {
        operations.push({ op: 'test', path: '/data/character_book/entries', value: data.character_book?.entries });
    }

    for (const change of changes) {
        const target = characterTarget(data, change);
        if (!target || target.value !== change.originalText) {
            throw new DeepCleanWriteError(target ? 'conflict' : 'target_missing', `Deep Clean 角色内容在冻结后已变更: ${characterKey}/${change.kind}`);
        }
        const { field, index } = target;
        if (operations) {
            if (field) operations.push(...conditionalReplace(`/data/${field}`, target.value, change.reviewedText));
            else {
                const path = change.kind === 'character-alternate-greeting'
                    ? `/data/alternate_greetings/${index}`
                    : `/data/character_book/entries/${index}/content`;
                operations.push({ op: 'replace', path, value: change.reviewedText });
            }
        } else if (field) {
            update.data[field] = change.reviewedText;
        } else if (change.kind === 'character-alternate-greeting') {
            update.data.alternate_greetings ??= cloneJson(data.alternate_greetings);
            update.data.alternate_greetings[index] = change.reviewedText;
        } else {
            update.data.character_book ??= { entries: cloneJson(data.character_book.entries) };
            update.data.character_book.entries[index].content = change.reviewedText;
        }
    }

    const initialFingerprint = characterFingerprint(character, kinds);
    const latest = await readCharacter(fetchImpl, context, characterKey);
    if (!liveUnchanged() || characterFingerprint(latest, kinds) !== initialFingerprint
        || (liveCharacter.shallow !== true && liveFingerprint !== initialFingerprint)) {
        throw new DeepCleanWriteError('conflict', `Deep Clean 角色在应用期间被修改，已取消写入：${characterKey}`);
    }
    const label = `Deep Clean 角色保存失败： ${characterKey}`;
    if (operations) {
        await postLukerPatch(fetchImpl, context, 'characters', { avatar_url: characterKey, operations }, label, shouldStop);
    } else {
        assertDeepCleanWriteAllowed(shouldStop);
        await postResponse(fetchImpl, context, '/api/characters/merge-attributes', update, label);
    }
    let verified;
    try {
        verified = await readCharacter(fetchImpl, context, characterKey);
    } catch (cause) {
        throw new DeepCleanPartialWriteError('角色保存请求已被接受，但无法重新读取。请核对角色卡，不要重复应用。', { cause });
    }
    syncAfterConfirmedWrite('角色', () => {
        if (changes.some(change => characterTarget(verified.data, change)?.value !== change.reviewedText)) {
            throw new DeepCleanPartialWriteError('角色保存请求已被接受，但写后校验失败，未同步本地角色。请核对角色卡。');
        }
        if (!liveUnchanged()) {
            throw new DeepCleanPartialWriteError('角色已写入，但实时内容已变化，未同步本地角色。请保留当前编辑并核对角色卡。');
        }
        syncCharacterLiveMirror(liveCharacter, kinds, verified);
    });
}
