import { getAppContext } from '../host/appContext.js';
import { extensionName, normalizeDiffTrackedMessageLimit } from '../settings/defaults.js';

function getDiffTrackedMessageLimit() {
    const settings = getAppContext().extension_settings?.[extensionName];
    return normalizeDiffTrackedMessageLimit(settings?.diffTrackedMessageLimit);
}

// Diff uses the host's is_user flag. Generation and composer targets have additional role checks.
export function isTrackableDiffMessage(msg) {
    return !!(msg && typeof msg === 'object' && msg.is_user !== true);
}

export function isLatestTrackableDiffMessage(chat, index) {
    return Array.isArray(chat) && Number.isInteger(index) && index >= 0
        && chat.findLastIndex(isTrackableDiffMessage) === index;
}

export function getLatestNonUserMessageIndices(chat, limit = getDiffTrackedMessageLimit()) {
    if (!Array.isArray(chat) || limit <= 0) return [];
    const picked = [];
    for (let i = chat.length - 1; i >= 0 && picked.length < limit; i--) {
        if (isTrackableDiffMessage(chat[i])) picked.push(i);
    }
    return picked.reverse();
}

function getDiffWindow(limit, retainPending) {
    if (limit <= 0) return [];
    const { chat } = getAppContext();
    const indices = getLatestNonUserMessageIndices(chat, limit + 1);
    if (!indices.length) return indices;
    // A pending Swipe can still own other branches. Keep them without evicting a completed reply.
    if (isPendingOrFailed(chat[indices.at(-1)])) {
        if (!retainPending) indices.pop();
    } else if (indices.length > limit) {
        indices.shift();
    }
    return indices;
}

export function getLatestTrackableDiffIndices(limit = getDiffTrackedMessageLimit()) {
    return getDiffWindow(limit, false);
}

export function getRetainedDiffIndices(limit = getDiffTrackedMessageLimit()) {
    return getDiffWindow(limit, true);
}

function isPendingOrFailed(message) {
    const text = typeof message.mes === 'string' ? message.mes.trim() : '';
    return text === '' || text === '...';
}

export function isLatestPendingOrFailedDiffIndex(index) {
    const { chat } = getAppContext();
    return isLatestTrackableDiffMessage(chat, index) && isPendingOrFailed(chat[index]);
}

export function shouldShowDiffEntry(index, trackedSet = null) {
    const { extension_settings } = getAppContext();
    if (extension_settings?.[extensionName]?.enableVisualDiff === false) return false;
    const tracked = trackedSet || getLatestTrackableDiffIndices();
    const inWindow = typeof tracked.has === 'function' ? tracked.has(index) : tracked.includes(index);
    return inWindow && !isLatestPendingOrFailedDiffIndex(index);
}
