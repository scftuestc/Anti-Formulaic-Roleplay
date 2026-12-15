/** Owns queued host chat persistence, not message transformation. */
import { getAppContext, getCurrentChatMetadata } from '../host/appContext.js';
import { recordAiRewriteDebug } from '../diagnostics/runtimeLog.js';
import { logger } from '../log.js';
import { getCurrentChatIdentity, getSillyTavernContextSnapshot } from '../host/context.js';
import { getMessageSwipeIndex, getPendingHostSwipeSlot } from './messageBranch.js';

const swipeWaitLimitMs = 30000;
let deferredChatSave = null;
let chatEpoch = 0;
let chatSaveFailureNotified = false;
const activeChatSavePromises = new Set();
const inFlightChatIdentities = new Set();
const pendingChatSaves = new Map(); // chat identity → next attempt (0 or 1)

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

async function performChatSave(identity, firstAttempt) {
    if (identity !== currentSaveIdentity()) {
        recordDiscardedChatSave(identity, 'before-save');
        return;
    }

    const integrityBefore = getLiveIntegrity();
    for (let attempt = firstAttempt; attempt < 2; attempt++) {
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
                if (deferForPendingSwipe(identity, 1)) return;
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

function startChatSave(identity, firstAttempt = 0) {
    firstAttempt = Math.max(firstAttempt, pendingChatSaves.get(identity) || 0);
    pendingChatSaves.delete(identity);
    if (deferForPendingSwipe(identity, firstAttempt)) return;
    if (inFlightChatIdentities.has(identity)) {
        pendingChatSaves.set(identity, firstAttempt);
        return;
    }
    inFlightChatIdentities.add(identity);
    const savePromise = (async () => {
        try {
            await performChatSave(identity, firstAttempt);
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
    startChatSave(currentSaveIdentity());
}

function isCurrentSwipeTarget(slot) {
    return getAppContext().chat?.[slot.messageId] === slot.message && slot.message.swipe_id === slot.swipeId;
}

function deferForPendingSwipe(identity, attempt) {
    if (deferredChatSave?.identity === identity) {
        const { slot } = deferredChatSave;
        if (!slot || isCurrentSwipeTarget(slot)) {
            deferredChatSave.firstAttempt = Math.max(deferredChatSave.firstAttempt, attempt);
            return true;
        }
        drainDeferredSave('replaced-target');
    }
    const slot = getPendingHostSwipeSlot(getAppContext().chat);
    if (!slot) return false;
    queueIncrementalChatSaveAfterHostSwipeSlot(slot, attempt);
    return true;
}

function drainDeferredSave(source) {
    if (!deferredChatSave) return;
    const { timer, identity, slot, deadline, firstAttempt, resolve } = deferredChatSave;
    clearTimeout(timer);
    const sameChat = identity === currentSaveIdentity();
    let skipped = '';
    if (sameChat && slot) {
        if (!isCurrentSwipeTarget(slot)) {
            skipped = 'swipe-target-changed';
        } else if (getMessageSwipeIndex(slot.message) !== slot.swipeId) {
            if (Date.now() < deadline) {
                deferredChatSave.timer = setTimeout(() => drainDeferredSave('timer-after-switch'), 50);
                return;
            }
            skipped = 'swipe-slot-timeout';
        }
    }
    deferredChatSave = null;
    resolve();
    if (!sameChat) recordDiscardedChatSave(identity, source);
    else if (skipped) recordAiRewriteDebug('incremental-save', { outcome: skipped }, 'warn');
    else startChatSave(identity, firstAttempt);
}

export function queueIncrementalChatSaveAfterHostSwipeSlot(slot = getPendingHostSwipeSlot(getAppContext().chat), firstAttempt = 0) {
    const identity = currentSaveIdentity();
    if (deferredChatSave?.identity === identity) return;
    drainDeferredSave('replaced-after-switch');
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    deferredChatSave = {
        identity, slot, firstAttempt, done, resolve,
        deadline: Date.now() + swipeWaitLimitMs,
        timer: setTimeout(() => drainDeferredSave('timer-after-switch'), 0),
    };
}

export async function flushIncrementalChatSave() {
    const hadWork = !!deferredChatSave || activeChatSavePromises.size > 0 || pendingChatSaves.size > 0;
    while (deferredChatSave || activeChatSavePromises.size > 0 || pendingChatSaves.size > 0) {
        drainDeferredSave('flush-after-switch');
        for (const identity of [...pendingChatSaves.keys()]) {
            if (inFlightChatIdentities.has(identity)) continue;
            if (currentSaveIdentity() === identity) {
                startChatSave(identity);
            } else {
                pendingChatSaves.delete(identity);
                recordDiscardedChatSave(identity, 'flush-after-switch');
            }
        }
        const pending = [...activeChatSavePromises];
        if (deferredChatSave) pending.push(deferredChatSave.done);
        await Promise.allSettled(pending);
    }
    return hadWork;
}

export function resetIncrementalChatSaveState() {
    chatEpoch++;
    drainDeferredSave('chat-changed');
    for (const identity of pendingChatSaves.keys()) {
        recordDiscardedChatSave(identity, 'chat-changed');
    }
    pendingChatSaves.clear();
    chatSaveFailureNotified = false;
}
