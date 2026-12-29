/**
 * Owns logical Message/Swipe branch resolution and atomic message-branch mutation.
 * It does not own Diff metadata or persistence.
 */
import { generationLifecycle } from '../host/generationLifecycle.js';
import { getAppContext } from '../host/appContext.js';
import { protectedShujukuPrefix } from '../shujuku/storageEvidence.js';
import { isRecord } from '../util/primitives.js';

function isProtectedHistory(msg) {
    const { chat } = getAppContext();
    const prefix = protectedShujukuPrefix(chat);
    if (!prefix) return false;
    const index = chat.indexOf(msg);
    return index >= 0 && index < prefix;
}

function deleteValue(target, key) {
    if (!Object.prototype.hasOwnProperty.call(target, key)) return false;
    delete target[key];
    return true;
}

export function getMessageSwipeIndex(msg) {
    if (!isRecord(msg) || !Array.isArray(msg.swipes)) return -1;
    const index = msg.swipe_id;
    if (!Number.isInteger(index) || index < 0 || index >= msg.swipes.length) return -1;
    const swipe = msg.swipes[index];
    return typeof swipe === 'string' || (isRecord(swipe) && typeof swipe.mes === 'string') ? index : -1;
}

function isMessageReceivedTarget(msg) {
    const session = generationLifecycle.getActive();
    return session?.finalSource === 'message-received'
        && session.messageRef === msg
        && generationLifecycle.validate(session.generationId).ok;
}

function getPendingHostSwipeIndex(msg, index = msg?.swipe_id) {
    if (!Array.isArray(msg?.swipes)) return -1;
    if (!Number.isInteger(index) || index < 0 || index >= msg.swipes.length) return -1;
    const swipe = msg.swipes[index];
    return swipe === undefined || swipe === null ? index : -1;
}

export function getPendingHostSwipeSlot(chat) {
    const session = generationLifecycle.getActive();
    if (!session || session.chatRef !== chat || !Array.isArray(chat)) return null;
    // saveReply can await attachment processing after growing the tail array
    // but before MESSAGE_RECEIVED. This check only delays saves, never grants writes.
    const messageId = session.messageId ?? (session.mode === 'swipe' ? chat.length - 1 : -1);
    const message = chat[messageId];
    // A user can navigate away while the newly appended slot is still empty.
    const appended = session.mode === 'swipe' && Array.isArray(message?.swipes)
        ? getPendingHostSwipeIndex(message, message.swipes.length - 1)
        : -1;
    const swipeId = appended >= 0 ? appended : getPendingHostSwipeIndex(message);
    return swipeId < 0 ? null : { message, messageId, swipeId };
}

export function getMessageDiffBranchKey(msg) {
    const swipeIndex = getMessageSwipeIndex(msg);
    if (swipeIndex >= 0) return `swipe:${swipeIndex}`;

    // saveReply awaits MESSAGE_RECEIVED before allocating the target Swipe.
    // Only the bound receipt target has that logical branch before allocation.
    if (isMessageReceivedTarget(msg)) {
        if (msg?.swipe_id === undefined
            && msg?.swipeId === undefined
            && msg?.swipes === undefined) {
            return 'swipe:0';
        }
        const pendingSwipeIndex = getPendingHostSwipeIndex(msg);
        if (pendingSwipeIndex >= 0) return `swipe:${pendingSwipeIndex}`;
    }
    return msg?.swipes === undefined ? 'main' : null;
}

export function setCurrentSwipeText(msg, text) {
    if (isProtectedHistory(msg)) return false;
    return writeSwipeText(msg, text);
}

function writeSwipeText(msg, text) {
    const swipeIndex = getMessageSwipeIndex(msg);
    if (swipeIndex < 0) return false;

    const nextText = String(text ?? '');
    const currentSwipe = msg.swipes[swipeIndex];
    if (typeof currentSwipe === 'string') {
        if (currentSwipe === nextText) return false;
        msg.swipes[swipeIndex] = nextText;
        return true;
    }

    if (isRecord(currentSwipe) && typeof currentSwipe.mes === 'string') {
        if (currentSwipe.mes === nextText) return false;
        currentSwipe.mes = nextText;
        return true;
    }

    return false;
}

export function syncCurrentSwipeExtra(msg) {
    const swipeIndex = getMessageSwipeIndex(msg);
    if (swipeIndex < 0 || !Array.isArray(msg?.swipe_info)) return false;

    const swipeInfo = msg.swipe_info[swipeIndex];
    if (!isRecord(swipeInfo) || !isRecord(swipeInfo.extra)) return false;

    // Only the display override belongs to this text operation. Memory extensions
    // own per-swipe anchors and receipts that may intentionally differ from msg.extra.
    if (isRecord(msg.extra) && Object.hasOwn(msg.extra, 'display_text')) {
        swipeInfo.extra.display_text = structuredClone(msg.extra.display_text);
        return true;
    }
    return deleteValue(swipeInfo.extra, 'display_text');
}

/**
 * 同步提交正文、当前 Swipe 和显示缓存。只有已绑定的消息回执可以在
 * 宿主尚未填入 Swipe 槽位时单独改正文。
 */
export function commitCurrentMessageText(msg, text, expectedBranchKey = '') {
    if (!isRecord(msg) || typeof msg.mes !== 'string') {
        return { ok: false, changed: false, reason: 'message-text-missing', branchKey: 'main' };
    }

    const branchKey = getMessageDiffBranchKey(msg);
    if (isProtectedHistory(msg)) {
        return { ok: false, changed: false, reason: 'protected-history', branchKey };
    }
    if (!branchKey) {
        return { ok: false, changed: false, reason: 'swipe-slot-not-materialized', branchKey };
    }
    if (expectedBranchKey && branchKey !== expectedBranchKey) {
        return { ok: false, changed: false, reason: 'message-branch-changed', branchKey };
    }

    const nextText = String(text ?? '');
    const swipeIndex = getMessageSwipeIndex(msg);
    const pending = Array.isArray(msg.swipes) && swipeIndex < 0;
    const messageChanged = msg.mes !== nextText;
    const swipeChanged = swipeIndex >= 0 && writeSwipeText(msg, nextText);
    if (messageChanged) {
        msg.mes = nextText;
        clearMessageDisplayText(msg);
    }
    const changed = messageChanged || swipeChanged;
    if (changed && swipeIndex >= 0) {
        clearMessageDisplayText(msg.swipes[swipeIndex]);
        syncCurrentSwipeExtra(msg);
    }
    return { ok: true, changed, swipeChanged, reason: pending ? 'pending-host-swipe-slot' : '', branchKey, swipeIndex };
}

export function clearMessageDisplayText(msg) {
    if (!isRecord(msg) || !isRecord(msg.extra)) return false;
    return deleteValue(msg.extra, 'display_text');
}
