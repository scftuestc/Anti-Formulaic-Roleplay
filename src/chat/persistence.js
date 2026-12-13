/** Owns queued host chat persistence, not message transformation. */
import { getAppContext, getCurrentChatMetadata } from '../host/appContext.js';
import { recordAiRewriteDebug } from '../diagnostics/runtimeLog.js';
import { logger } from '../log.js';
import { getCurrentChatIdentity, getSillyTavernContextSnapshot } from '../host/context.js';

let deferredChatSave = null;
let chatEpoch = 0;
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
        return String(getCurrentChatMetadata()?.integrity || '').trim();
    } catch {
        return '';
    }
}

// CHAT_CHANGED can reopen the same filename before a previous save settles.
function currentSaveIdentity() {
    return `${chatEpoch}:${getCurrentChatIdentity()}`;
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
    const currentIdentity = currentSaveIdentity();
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
    if (identity !== currentSaveIdentity()) {
        recordDiscardedChatSave(identity, 'before-save');
        return;
    }

    const integrityBefore = getLiveIntegrity();
    for (let attempt = 0; attempt < 2; attempt++) {
        const saveChat = getPreferredSaveChatFunction();
        try {
            if (saveChat && await saveChat() === false) throw new Error('Chat save was not confirmed');
        } catch (error) {
            if (identity !== currentSaveIdentity()) {
                recordDiscardedChatSave(identity, 'failed-after-switch');
                return;
            }
            if (attempt === 0) {
                logger.warn('增量存盘失败，重试一次', error);
                continue;
            }
            recordAiRewriteDebug('incremental-save', {
                outcome: 'failed',
                integrityChanged: false,
                hasPending: pendingChatSaves.size > 0,
            }, 'warn');
            notifyChatSaveFailure(error);
            return;
        }

        const sameChat = identity === currentSaveIdentity();
        const integrityAfter = sameChat ? getLiveIntegrity() : '';
        const integrityChanged = Boolean(integrityBefore && integrityAfter && integrityAfter !== integrityBefore);
        const outcome = !saveChat ? 'unavailable' : integrityChanged ? 'success' : 'unconfirmed';
        recordAiRewriteDebug('incremental-save', {
            outcome,
            integrityChanged,
            hasPending: pendingChatSaves.size > 0,
        });
        if (sameChat) chatSaveFailureNotified = false;
        if (outcome === 'unconfirmed') logger.warn('增量存盘未确认：聊天已切换或 integrity 未变化或不可用');
        return;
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
                if (currentSaveIdentity() === identity) {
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
    const identity = currentSaveIdentity();
    if (inFlightChatIdentities.has(identity)) {
        pendingChatSaves.add(identity);
        return;
    }
    startChatSave(identity);
}

function drainDeferredSave(source) {
    if (!deferredChatSave) return;
    const { timer, identity } = deferredChatSave;
    clearTimeout(timer);
    deferredChatSave = null;
    if (identity !== currentSaveIdentity()) recordDiscardedChatSave(identity, source);
    else queueIncrementalChatSave();
}

export function queueIncrementalChatSaveAfterHostSwipeSlot() {
    const identity = currentSaveIdentity();
    if (deferredChatSave?.identity === identity) return;
    drainDeferredSave('replaced-after-switch');
    deferredChatSave = {
        identity,
        timer: setTimeout(() => drainDeferredSave('timer-after-switch'), 0),
    };
}

export async function flushIncrementalChatSave() {
    drainDeferredSave('flush-after-switch');

    const hadWork = activeChatSavePromises.size > 0 || pendingChatSaves.size > 0;
    while (activeChatSavePromises.size > 0 || pendingChatSaves.size > 0) {
        for (const identity of [...pendingChatSaves]) {
            if (inFlightChatIdentities.has(identity)) continue;
            if (currentSaveIdentity() === identity) {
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
    chatEpoch++;
    drainDeferredSave('chat-changed');
    for (const identity of pendingChatSaves) {
        recordDiscardedChatSave(identity, 'chat-changed');
    }
    pendingChatSaves.clear();
    chatSaveFailureNotified = false;
}
