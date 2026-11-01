/** Owns queued host chat persistence, not message transformation. */
import { getAppContext, getCurrentChatMetadata } from '../host/appContext.js';
import { recordAiRewriteDebug } from '../diagnostics/runtimeLog.js';
import { logger } from '../log.js';
import { getCurrentChatIdentity, getSillyTavernContextSnapshot } from '../host/context.js';

let chatSaveInFlight = false;
let chatSavePromise = null;
let pendingChatSave = false;
let pendingChatIdentity = '';
let chatSaveFailureNotified = false;
let deferredChatSaveTimer = null;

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

async function runQueuedChatSave() {
    if (!pendingChatSave || chatSaveInFlight) return;
    const queuedIdentity = pendingChatIdentity;
    pendingChatSave = false;
    pendingChatIdentity = '';

    const currentIdentity = getCurrentChatIdentity();
    if (queuedIdentity && currentIdentity && queuedIdentity !== currentIdentity) {
        logger.warn('增量存盘跳过：聊天已切换', {
            queuedIdentity,
            currentIdentity,
        });
        return;
    }

    chatSaveInFlight = true;
    const integrityBefore = getLiveIntegrity();
    chatSavePromise = (async () => {
        try {
            const saved = await runPreferredSaveChat();
            const integrityAfter = getLiveIntegrity();
            const integrityChanged = Boolean(integrityBefore) && integrityAfter !== integrityBefore;
            const outcome = saved === false
                ? 'unavailable'
                : (integrityBefore && !integrityChanged ? 'unconfirmed' : 'success');
            recordAiRewriteDebug('incremental-save', {
                outcome,
                integrityChanged,
                hasPending: pendingChatSave,
            });
            chatSaveFailureNotified = false;
            if (outcome === 'unconfirmed') {
                logger.warn('增量存盘未确认：聊天 integrity 未变化', { integrity: integrityBefore });
            }
        } catch (error) {
            recordAiRewriteDebug('incremental-save', {
                outcome: 'failed',
                integrityChanged: false,
                hasPending: pendingChatSave,
            }, 'warn');
            notifyChatSaveFailure(error);
        } finally {
            chatSaveInFlight = false;
            chatSavePromise = null;
            if (pendingChatSave) void runQueuedChatSave();
        }
    })();
    await chatSavePromise;
}

export function queueIncrementalChatSave() {
    pendingChatSave = true;
    pendingChatIdentity = getCurrentChatIdentity();
    if (chatSaveInFlight) return;
    void runQueuedChatSave();
}

export function queueIncrementalChatSaveAfterHostSwipeSlot() {
    if (deferredChatSaveTimer !== null) return;
    deferredChatSaveTimer = setTimeout(() => {
        deferredChatSaveTimer = null;
        queueIncrementalChatSave();
    }, 0);
}

export async function flushIncrementalChatSave() {
    const hadWork = pendingChatSave || chatSaveInFlight;
    while (pendingChatSave || chatSaveInFlight) {
        if (chatSaveInFlight && chatSavePromise) {
            await chatSavePromise;
            continue;
        }
        if (pendingChatSave) await runQueuedChatSave();
    }
    return hadWork;
}

export function resetIncrementalChatSaveState() {
    if (deferredChatSaveTimer !== null) clearTimeout(deferredChatSaveTimer);
    deferredChatSaveTimer = null;
    pendingChatSave = false;
    pendingChatIdentity = '';
    chatSaveFailureNotified = false;
}
