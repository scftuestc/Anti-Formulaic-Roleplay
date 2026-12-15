/**
 * Owns logical Message/Swipe branch resolution and atomic message-branch mutation.
 * It does not own Diff metadata or persistence.
 */
import { generationLifecycle } from '../host/generationLifecycle.js';
import { isRecord } from '../util/primitives.js';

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
 * 原子写入当前消息正文和当前已落槽的 swipe。
 * 只要消息声明了 swipes，当前槽就必须真实存在；否则不修改任何数据。
 */
export function commitCurrentMessageText(msg, text, expectedBranchKey = '') {
    if (!isRecord(msg) || typeof msg.mes !== 'string') {
        return { ok: false, changed: false, reason: 'message-text-missing', branchKey: 'main' };
    }

    const branchKey = getMessageDiffBranchKey(msg);
    if (!branchKey) {
        return { ok: false, changed: false, reason: 'swipe-slot-not-materialized', branchKey };
    }
    if (expectedBranchKey && branchKey !== expectedBranchKey) {
        return { ok: false, changed: false, reason: 'message-branch-changed', branchKey };
    }

    const nextText = String(text ?? '');
    if (Array.isArray(msg.swipes)) {
        const swipeIndex = getMessageSwipeIndex(msg);
        if (swipeIndex < 0) {
            const pendingSwipeIndex = isMessageReceivedTarget(msg) ? getPendingHostSwipeIndex(msg) : -1;
            if (pendingSwipeIndex >= 0) {
                const changed = msg.mes !== nextText;
                msg.mes = nextText;
                return { ok: true, changed, reason: 'pending-host-swipe-slot', branchKey, swipeIndex: -1 };
            }
            return { ok: false, changed: false, reason: 'swipe-slot-not-materialized', branchKey };
        }

        const swipe = msg.swipes[swipeIndex];
        const currentSwipeText = typeof swipe === 'string' ? swipe : swipe.mes;
        const changed = msg.mes !== nextText || currentSwipeText !== nextText;
        msg.mes = nextText;
        if (typeof swipe === 'string') msg.swipes[swipeIndex] = nextText;
        else swipe.mes = nextText;
        return { ok: true, changed, reason: '', branchKey: `swipe:${swipeIndex}`, swipeIndex };
    }

    const changed = msg.mes !== nextText;
    msg.mes = nextText;
    return { ok: true, changed, reason: '', branchKey, swipeIndex: -1 };
}

export function clearMessageDisplayText(msg) {
    if (!isRecord(msg) || !isRecord(msg.extra)) return false;
    return deleteValue(msg.extra, 'display_text');
}
