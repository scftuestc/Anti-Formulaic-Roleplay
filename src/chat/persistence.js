/** Owns queued host chat persistence, not message transformation. */
import { getAppContext, getCurrentChatMetadata } from '../host/appContext.js';
import { recordAiRewriteDebug } from '../diagnostics/runtimeLog.js';
import { logger } from '../log.js';
import { getCurrentChatIdentity, getSillyTavernContextSnapshot } from '../host/context.js';

let deferredChatSaveTimer = null;
let chatSaveFailureNotified = false;
const activeChatSavePromises = new Set();
const inFlightChatIdentities = new Set();
const pendingChatSaves = new Set();

function getPreferredSaveChatFunction() {
    const context = getSillyTavernContextSnapshot();
    if (typeof context.saveChat === 'function') return () => context.saveChat();

    const { saveChat } = getAppContext();
    if (typeof saveChat === 'function') return saveChat;
    return null;
}

function getLiveIntegrity() {
    try {
        return String(getCurrentChatMetadata()?.integrity || '');
    } catch {
        return '';
    }
}

async function runPreferredSaveChatOnce(saveChat) {
    const result = saveChat();
    if (result && typeof result.then === 'function') await result;
    if (result === false) throw new Error('Chat save was not confirmed');
    return true;
}

async function runPreferredSaveChat() {
    const saveChat = getPreferredSaveChatFunction();
    if (typeof saveChat !== 'function') return false;
    try {
        return await runPreferredSaveChatOnce(saveChat);
    } catch (firstError) {
        logger.warn('增量存盘失败，重试一次', firstError);
        return runPreferredSaveChatOnce(saveChat);
    }
}

function notifyChatSaveFailure(error) {
    if (chatSaveFailureNotified) return;
    chatSaveFailureNotified = true;
    logger.error(`增量存盘失败`, error);
    try {
        setTimeout(() => {
            alert('AI八股智能替换：聊天保存失败。请先不要继续大量编辑，建议检查 SillyTavern 控制台与聊天文件权限后再重试。');
        }, 0);
    } catch (notifyError) {
        logger.warn('聊天保存失败提示弹出失败', notifyError);
    }
}

function recordDiscardedChatSave(identity, source) {
    const currentIdentity = getCurrentChatIdentity();
    logger.warn('增量存盘跳过：聊天已切换', {
        queuedIdentity: identity,
        currentIdentity,
    });
    recordAiRewriteDebug('incremental-save', {
        outcome: 'discarded-chat-switch',
        queuedIdentity: identity,
        currentIdentity,
        source,
        hasPending: pendingChatSaves.size > 0,
    }, 'warn');
}

async function performChatSave(identity) {
    const currentIdentity = getCurrentChatIdentity();
    if (identity && currentIdentity && identity !== currentIdentity) {
        recordDiscardedChatSave(identity, 'before-save');
        return;
    }

    const integrityBefore = getLiveIntegrity();
    try {
        const saved = await runPreferredSaveChat();
        const integrityAfter = getLiveIntegrity();
        const integrityChanged = Boolean(integrityBefore) && integrityAfter !== integrityBefore;
        const outcome = saved === false
            ? 'unavailable'
            : (integrityBefore && integrityChanged ? 'success' : 'unconfirmed');
        recordAiRewriteDebug('incremental-save', {
            outcome,
            integrityChanged,
            hasPending: pendingChatSaves.size > 0,
        });
        chatSaveFailureNotified = false;
        if (outcome === 'unconfirmed') {
            logger.warn('增量存盘未确认：聊天 integrity 未变化或不可用', { integrity: integrityBefore });
        }
    } catch (error) {
        recordAiRewriteDebug('incremental-save', {
            outcome: 'failed',
            integrityChanged: false,
            hasPending: pendingChatSaves.size > 0,
        }, 'warn');
        notifyChatSaveFailure(error);
    }
}

function startChatSave(identity) {
    pendingChatSaves.delete(identity);
    inFlightChatIdentities.add(identity);
    const savePromise = (async () => {
        try {
            await performChatSave(identity);
        } finally {
            inFlightChatIdentities.delete(identity);
            activeChatSavePromises.delete(savePromise);
            if (pendingChatSaves.has(identity)) {
                if (getCurrentChatIdentity() === identity) {
                    startChatSave(identity);
                } else {
                    pendingChatSaves.delete(identity);
                    recordDiscardedChatSave(identity, 'pending-after-switch');
                }
            }
        }
    })();
    activeChatSavePromises.add(savePromise);
    savePromise.catch((error) => logger.warn('增量存盘任务异常结束', error));
    return savePromise;
}

export function queueIncrementalChatSave() {
    const identity = getCurrentChatIdentity();
    if (inFlightChatIdentities.has(identity)) {
        pendingChatSaves.add(identity);
        return;
    }
    startChatSave(identity);
}

export function queueIncrementalChatSaveAfterHostSwipeSlot() {
    if (deferredChatSaveTimer !== null) return;
    deferredChatSaveTimer = setTimeout(() => {
        deferredChatSaveTimer = null;
        queueIncrementalChatSave();
    }, 0);
}

export async function flushIncrementalChatSave() {
    if (deferredChatSaveTimer !== null) {
        clearTimeout(deferredChatSaveTimer);
        deferredChatSaveTimer = null;
        const identity = getCurrentChatIdentity();
        if (inFlightChatIdentities.has(identity)) pendingChatSaves.add(identity);
        else startChatSave(identity);
    }

    const hadWork = activeChatSavePromises.size > 0 || pendingChatSaves.size > 0;
    while (activeChatSavePromises.size > 0 || pendingChatSaves.size > 0) {
        for (const identity of [...pendingChatSaves]) {
            if (inFlightChatIdentities.has(identity)) continue;
            if (getCurrentChatIdentity() === identity) {
                startChatSave(identity);
            } else {
                pendingChatSaves.delete(identity);
                recordDiscardedChatSave(identity, 'flush-after-switch');
            }
        }
        if (activeChatSavePromises.size === 0) break;
        await Promise.allSettled([...activeChatSavePromises]);
    }
    return hadWork;
}

export function resetIncrementalChatSaveState() {
    if (deferredChatSaveTimer !== null) clearTimeout(deferredChatSaveTimer);
    deferredChatSaveTimer = null;
    for (const identity of pendingChatSaves) {
        recordDiscardedChatSave(identity, 'chat-changed');
    }
    pendingChatSaves.clear();
    chatSaveFailureNotified = false;
}
