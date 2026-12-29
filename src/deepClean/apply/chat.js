// Owns Character Chat Branch persistence and synchronization of the currently open branch. Shujuku protocol transformation remains delegated to the existing Shujuku modules.

import { getSillyTavernContextSnapshot } from '../../host/context.js';
import { clearMessageDisplayText } from '../../chat/messageBranch.js';
import { recordAiRewriteDebug } from '../../diagnostics/runtimeLog.js';
import { isLukerHost } from '../../integrations/luker.js';
import { applyCurrentShujukuV2CellChanges } from '../../shujuku/deepClean/replay.js';
import { protectedShujukuPrefix } from '../../shujuku/storageEvidence.js';
import { guardChatLocks } from '../../shujuku/deepClean/locks.js';
import { planSwipeBodyChanges } from '../../shujuku/deepClean/nativeSwipe.js';
import { prepareLateShujukuV1Migration } from '../../shujuku/deepClean/v1.js';
import { DeepCleanWriteError } from '../writeErrors.js';
import { assertDeepCleanWriteAllowed, cloneJson, DeepCleanPartialWriteError, isRecord, postJson, stableStringify, syncAfterConfirmedWrite } from './io.js';

export function currentOpenCharacterBranch(context) {
    const groupId = context?.groupId;
    if (groupId !== null && groupId !== undefined && String(groupId) !== '') return null;
    if (!Array.isArray(context?.characters)) {
        throw new Error('Deep Clean 当前角色聊天上下文不可用');
    }
    const hasCharacter = context?.characterId !== null
        && context?.characterId !== undefined
        && String(context.characterId) !== '';
    const hasChat = context?.chatId !== null
        && context?.chatId !== undefined
        && String(context.chatId) !== '';
    if (!hasCharacter && !hasChat) return null;
    if (!hasCharacter || !hasChat) {
        throw new Error('Deep Clean 当前角色聊天标识不完整');
    }
    const characterIndex = Number(context.characterId);
    const character = Number.isInteger(characterIndex) ? context.characters[characterIndex] : null;
    if (!isRecord(character) || typeof character.avatar !== 'string' || !character.avatar) {
        throw new Error('Deep Clean 当前角色头像不可用');
    }
    return { characterKey: character.avatar, chatId: String(context.chatId) };
}

function captureLiveBranch(characterKey, chatId) {
    const context = getSillyTavernContextSnapshot();
    const current = currentOpenCharacterBranch(context);
    if (!current || current.characterKey !== characterKey || current.chatId !== chatId) return null;
    const chat = context.chat;
    if (!Array.isArray(chat) || !isRecord(context.chatMetadata)) {
        throw new Error(`Deep Clean 当前聊天实时状态无效: ${characterKey}/${chatId}`);
    }
    // Keep the original message references as well as a value snapshot. A
    // reload can replace a message at the same index with identical text.
    const branch = [{ chat_metadata: context.chatMetadata, user_name: 'unused', character_name: 'unused' }, ...chat];
    return { context, branch, fingerprint: stableStringify(branch) };
}

function savedIntegrity(receipt) {
    return typeof receipt?.integrity === 'string' ? receipt.integrity.trim() : '';
}

function checkLiveBranch(expected, characterKey, chatId, receipt = null) {
    if (receipt && isLukerHost() && !savedIntegrity(receipt)) {
        throw new DeepCleanPartialWriteError('聊天已写入，但 Luker 未返回版本标识。请重新加载并核对聊天，不要重复应用。');
    }
    const current = captureLiveBranch(characterKey, chatId);
    if (!current && (receipt || !expected)) return null;
    if (!expected || !current || expected.fingerprint !== current.fingerprint
        || expected.branch.some((message, index) => index > 0 && message !== current.branch[index])) {
        if (receipt) {
            throw new DeepCleanPartialWriteError('聊天已写入，但保存期间实时内容已变化，未同步本地聊天。请保留当前编辑并核对已保存内容，不要重复应用。');
        }
        throw new DeepCleanWriteError('conflict', '聊天在应用期间被修改，已取消写入。');
    }
    return current;
}

function syncCurrentBranchLiveShujukuChanges(liveBranch, branch, shujukuMessageIndexes, options = {}) {
    for (const persistedIndex of shujukuMessageIndexes) {
        const liveMessage = liveBranch[persistedIndex];
        const savedMessage = branch[persistedIndex];
        if (!Number.isInteger(persistedIndex) || !isRecord(liveMessage) || !isRecord(savedMessage)) {
            throw new DeepCleanPartialWriteError(`聊天已写入，但 Shujuku 消息 ${persistedIndex} 不可用，未同步本地数据。请重新核对，不要重复迁移。`);
        }
        if (Object.prototype.hasOwnProperty.call(savedMessage, 'TavernDB_ACU_IsolatedData')) {
            liveMessage.TavernDB_ACU_IsolatedData = cloneJson(savedMessage.TavernDB_ACU_IsolatedData);
        } else if (options.includeV1Cleanup === true) {
            delete liveMessage.TavernDB_ACU_IsolatedData;
        }
        if (Object.hasOwn(savedMessage, 'TavernDB_ACU_NativeSwipeState')) {
            liveMessage.TavernDB_ACU_NativeSwipeState = cloneJson(savedMessage.TavernDB_ACU_NativeSwipeState);
        }
        if (Object.prototype.hasOwnProperty.call(savedMessage, 'TavernDB_ACU_Identity')
            && savedMessage.TavernDB_ACU_Identity !== undefined) {
            liveMessage.TavernDB_ACU_Identity = cloneJson(savedMessage.TavernDB_ACU_Identity);
        } else {
            delete liveMessage.TavernDB_ACU_Identity;
        }
        if (options.includeV1Cleanup !== true) continue;
        for (const field of [
            'TavernDB_ACU_IndependentData',
            'TavernDB_ACU_Data',
            'TavernDB_ACU_SummaryData',
            'TavernDB_ACU_ModifiedKeys',
            'TavernDB_ACU_UpdateGroupKeys',
        ]) {
            if (Object.prototype.hasOwnProperty.call(savedMessage, field) && savedMessage[field] !== undefined) {
                liveMessage[field] = cloneJson(savedMessage[field]);
            }
            else delete liveMessage[field];
        }
    }
}

export function applySavedChatIntegrity(context, characterKey, chatId, result) {
    const integrity = savedIntegrity(result);
    if (result?.ok !== true || !integrity) return false;
    try {
        const current = currentOpenCharacterBranch(context);
        if (!current || current.characterKey !== characterKey || current.chatId !== chatId) return false;
        if (!isRecord(context.chatMetadata)) return false;
        context.chatMetadata.integrity = integrity;
        return context.chatMetadata.integrity === integrity;
    } catch {
        return false;
    }
}

function validateChatHeader(branch, characterKey, chatId) {
    if (!Array.isArray(branch) || !isRecord(branch[0]) || !isRecord(branch[0].chat_metadata)) {
        throw new Error(`Deep Clean 聊天分支头部无效: ${characterKey}/${chatId}`);
    }
}

async function readStoredBranch(fetchImpl, context, characterKey, chatId) {
    const branch = await postJson(
        fetchImpl,
        context,
        '/api/chats/get',
        { avatar_url: characterKey, file_name: chatId },
        `Deep Clean 聊天分支读取失败： ${characterKey}/${chatId}`,
    );
    validateChatHeader(branch, characterKey, chatId);
    assertLukerChatIntegrity(branch, characterKey, chatId);
    return branch;
}

async function checkStoredBranch(fetchImpl, context, characterKey, chatId, fingerprint) {
    const latest = await readStoredBranch(fetchImpl, context, characterKey, chatId);
    if (stableStringify(latest) !== fingerprint) {
        throw new DeepCleanWriteError('conflict', `聊天在应用期间被修改，已取消写入：${characterKey}/${chatId}`);
    }
    return latest;
}

async function saveChatBranch(fetchImpl, context, characterKey, chatId, branch, label) {
    const result = await postJson(
        fetchImpl,
        context,
        '/api/chats/save',
        { avatar_url: characterKey, file_name: chatId, chat: branch, force: false },
        label,
    );
    if (result?.ok !== true) throw new DeepCleanWriteError('unconfirmed', `${label}，未确认写入：${characterKey}/${chatId}`);
    return result;
}

function assertLukerChatIntegrity(branch, characterKey, chatId) {
    if (!isLukerHost()) return;
    const integrity = String(branch?.[0]?.chat_metadata?.integrity || '').trim();
    if (!integrity) {
        throw new DeepCleanWriteError('missing_integrity', '该聊天缺少 Luker 的版本标识，无法安全写入。请在 Luker 中打开该聊天并保存一次，然后重新扫描。');
    }
}

function prepareOrdinaryChatChanges(branch, changes) {
    const actions = [];
    for (const change of changes) {
        const locator = change.locator;
        const index = locator.messageIndex;
        const message = Number.isInteger(index) ? branch[index] : null;
        if (!isRecord(message) || message.is_system === true) {
            throw new DeepCleanWriteError('target_missing', `Deep Clean 聊天消息定位无效: ${locator.characterKey}/${locator.chatId}/${index}`);
        }
        const updateText = () => {
            message.mes = change.reviewedText;
            clearMessageDisplayText(message);
        };
        if (change.kind === 'user-message') {
            if (message.is_user !== true || message.mes !== change.originalText) {
                throw new DeepCleanWriteError('conflict', `Deep Clean 用户消息在冻结后已变更: ${locator.characterKey}/${locator.chatId}/${index}`);
            }
            actions.push(updateText);
            continue;
        }
        if (change.kind !== 'assistant-swipe' || message.is_user !== false) {
            throw new DeepCleanWriteError('target_missing', `Deep Clean 助手消息 Swipe 定位无效: ${locator.characterKey}/${locator.chatId}/${index}`);
        }
        const { swipeIndex } = locator;
        if (Number.isInteger(swipeIndex)) {
            const swipe = Array.isArray(message.swipes) ? message.swipes[swipeIndex] : null;
            const text = isRecord(swipe) ? swipe.mes : swipe;
            if (typeof text !== 'string') {
                throw new DeepCleanWriteError('target_missing', `Deep Clean 助手消息 Swipe 定位无效: ${locator.characterKey}/${locator.chatId}/${index}/${swipeIndex}`);
            }
            const active = message.swipe_id === swipeIndex;
            if (text !== change.originalText || (active && message.mes !== change.originalText)) {
                throw new DeepCleanWriteError('conflict', `Deep Clean 助手消息 Swipe 在冻结后已变更: ${locator.characterKey}/${locator.chatId}/${index}/${swipeIndex}`);
            }
            actions.push(() => {
                if (typeof swipe === 'string') message.swipes[swipeIndex] = change.reviewedText;
                else {
                    swipe.mes = change.reviewedText;
                    clearMessageDisplayText(swipe);
                }
                clearMessageDisplayText(message.swipe_info?.[swipeIndex]);
                if (active) updateText();
            });
            continue;
        }
        if (locator.branch !== 'main' || (message.swipes !== undefined && message.swipes !== null) || message.mes !== change.originalText) {
            throw new DeepCleanWriteError('conflict', `Deep Clean 助手消息主分支在冻结后已变更: ${locator.characterKey}/${locator.chatId}/${index}`);
        }
        actions.push(updateText);
    }
    actions.push(...planSwipeBodyChanges(branch, changes));
    actions.forEach((apply) => apply());
}

export async function applyBranchUnit(fetchImpl, context, characterKey, chatId, changes, shouldStop) {
    let live = captureLiveBranch(characterKey, chatId);
    let branch = live ? cloneJson(live.branch) : await readStoredBranch(fetchImpl, context, characterKey, chatId);
    if (live) assertLukerChatIntegrity(branch, characterKey, chatId);
    const ordinary = changes.filter((change) => change.kind !== 'shujuku-cell');
    const prefix = protectedShujukuPrefix(branch, 1);
    if (prefix === Infinity || ordinary.some(change => change.locator.messageIndex <= prefix)) {
        throw new DeepCleanWriteError('conflict', 'Shujuku 零层历史已受保护，请重新扫描。');
    }
    const shujuku = changes.filter((change) => change.kind === 'shujuku-cell');
    const checkLocks = guardChatLocks({ context, chatId }, shujuku);
    const v1Shujuku = shujuku.filter((change) => change.storageProtocol === 'v1');
    const migrating = v1Shujuku.length > 0;
    let fingerprint = live ? null : stableStringify(branch);

    function syncReceipt(result, messageIndexes, migrationOnly = false) {
        const resource = migrationOnly ? 'Shujuku V1 迁移' : '聊天';
        syncAfterConfirmedWrite(resource, () => {
            const current = checkLiveBranch(live, characterKey, chatId, result);
            const integrity = savedIntegrity(result);
            if (current) {
                if (!migrationOnly) prepareOrdinaryChatChanges(current.branch, ordinary);
                syncCurrentBranchLiveShujukuChanges(current.branch, branch, messageIndexes, { includeV1Cleanup: migrationOnly });
                if (integrity && !applySavedChatIntegrity(current.context, characterKey, chatId, result)) {
                    throw new DeepCleanPartialWriteError(`${resource}已写入，但未同步本地版本标识。请重新加载聊天并核对，不要重复应用。`);
                }
            }
            if (migrationOnly) {
                // Only the receipt may advance the migrated snapshot. A later read can include unrelated edits.
                if (integrity) branch[0].chat_metadata.integrity = integrity;
                fingerprint = stableStringify(branch);
                live = current ? captureLiveBranch(characterKey, chatId) : null;
            }
        });
    }

    if (migrating) {
        const migration = await prepareLateShujukuV1Migration(branch, v1Shujuku, { chatId, context });
        if (shujuku.some(change => change.storageProtocol !== 'v1' && change.locator.isolationKey === migration.isolationKey)) {
            throw new DeepCleanWriteError('shujuku_validation', 'Deep Clean Shujuku 同一隔离区不能混用 V1 和 V2 修改。');
        }
        // Preflight the whole mutation on a copy. The first save must contain only the migration.
        const validationBranch = cloneJson(branch);
        prepareOrdinaryChatChanges(validationBranch, ordinary);
        await applyCurrentShujukuV2CellChanges(validationBranch, shujuku, { context, chatId });
        if (!live) await checkStoredBranch(fetchImpl, context, characterKey, chatId, fingerprint);
        checkLiveBranch(live, characterKey, chatId);
        assertDeepCleanWriteAllowed(shouldStop);
        checkLocks();
        const result = await saveChatBranch(fetchImpl, context, characterKey, chatId, branch, 'Deep Clean Shujuku V1 迁移保存失败');
        syncReceipt(result, migration.changedMessageIndexes, true);
    }

    // A V1 mutation starts from the persisted migration. Retry only a failed
    // mutation POST, never a conflict, the migration or a post-save sync.
    let result;
    let shujukuMessageIndexes;
    try {
        const maxAttempts = migrating ? 2 : 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (migrating) {
                assertDeepCleanWriteAllowed(shouldStop);
                branch = await checkStoredBranch(fetchImpl, context, characterKey, chatId, fingerprint);
            }
            prepareOrdinaryChatChanges(branch, ordinary);
            shujukuMessageIndexes = await applyCurrentShujukuV2CellChanges(branch, shujuku, { context, chatId });
            if (fingerprint !== null) await checkStoredBranch(fetchImpl, context, characterKey, chatId, fingerprint);
            checkLiveBranch(live, characterKey, chatId);
            assertDeepCleanWriteAllowed(shouldStop);
            checkLocks();
            try {
                result = await saveChatBranch(fetchImpl, context, characterKey, chatId, branch, 'Deep Clean 聊天分支保存失败');
                break;
            } catch (error) {
                // Luker rejects stale chat versions with 409, SillyTavern with 400.
                if (attempt === maxAttempts || error?.status === 409 || error?.status === 400 || shouldStop?.()) throw error;
                recordAiRewriteDebug('v1-migration-applied-mutation-failed', { characterKey, chatId }, 'warn');
            }
        }
    } catch (error) {
        if (!migrating) throw error;
        throw new DeepCleanPartialWriteError(`Deep Clean Shujuku V1 迁移已写入，但未确认本次修改。请保留本地编辑，重新加载聊天并核对，不要重复迁移。${error.message}`, { cause: error });
    }
    syncReceipt(result, shujukuMessageIndexes);
}
