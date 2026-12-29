// Owns Shujuku's native Swipe bindings on private Deep Clean copies.
import { DeepCleanWriteError } from '../../deepClean/writeErrors.js';
import { cloneJson, isRecord } from '../../util/primitives.js';
import { parseShujukuIsolatedData, shujukuFingerprint } from '../storageEvidence.js';

function conflict() {
    throw new DeepCleanWriteError('conflict', '无法核对 Shujuku 的 Swipe 归档，已取消该聊天写入。');
}

function selectedBody(message) {
    const { swipes, swipe_id: slot } = message;
    if (!Array.isArray(swipes) || !Number.isInteger(slot) || slot < 0 || slot >= swipes.length || swipes[slot] !== message.mes
        || swipes.some(body => typeof body !== 'string' || !body.trim())
        || new Set(swipes).size !== swipes.length) conflict();
    return swipes[slot];
}

function readTag(message, key) {
    return parseShujukuIsolatedData(message.TavernDB_ACU_IsolatedData)?.[key] ?? null;
}

function checkBinding(message, key, binding) {
    if (binding?.version !== 2) conflict();
    const body = selectedBody(message);
    if (binding.entries === undefined) {
        if (binding.slot !== message.swipe_id || shujukuFingerprint(body) !== binding.bodyFingerprint
            || typeof binding.head !== 'string' || binding.head !== readTag(message, key)?.storageFrame?.headRevision) conflict();
    } else if (!Array.isArray(binding.entries) || binding.activeBody !== body
        || binding.entries.some(entry => typeof entry?.body !== 'string' || !isRecord(entry.frames))
        || new Set(binding.entries.map(entry => entry.body)).size !== binding.entries.length
        || !binding.entries.some(entry => entry.body === body)) conflict();
}

function verifiedArchiveTags(chat, index, key, binding) {
    if (!isRecord(binding.base) || !Object.hasOwn(binding.base, index - 1)
        || binding.entries.some(entry => Object.keys(entry.frames).some(i => !Object.hasOwn(binding.base, i)))) conflict();
    const tags = chat.slice(1, index + 1).map(item => readTag(item, key));
    if (binding.activeFingerprint !== fingerprintFrames(tags)) conflict();
    return tags;
}

// Stage all body renames together. A duplicate body would make restoration ambiguous.
export function planSwipeBodyChanges(branch, changes) {
    const plans = new Map();
    for (const { locator, reviewedText } of changes) {
        const message = branch[locator.messageIndex];
        if (!message?.TavernDB_ACU_NativeSwipeState) continue;
        if (!Number.isInteger(locator.swipeIndex) || !Array.isArray(message.swipes)) conflict();
        if (!plans.has(locator.messageIndex)) plans.set(locator.messageIndex, [...message.swipes]);
        plans.get(locator.messageIndex)[locator.swipeIndex] = reviewedText;
    }
    const actions = [];
    for (const [index, swipes] of plans) {
        const message = branch[index];
        const state = message.TavernDB_ACU_NativeSwipeState;
        if (!isRecord(state) || new Set(swipes).size !== swipes.length
            || swipes.some(body => typeof body !== 'string' || !body.trim())) conflict();
        const names = new Map(message.swipes.map((body, index) => [body, swipes[index]]));
        const next = { ...state };
        for (const [key, binding] of Object.entries(state)) {
            checkBinding(message, key, binding);
            const activeBody = swipes[message.swipe_id];
            if (binding.entries === undefined) {
                next[key] = { ...binding, bodyFingerprint: shujukuFingerprint(activeBody) };
            } else {
                verifiedArchiveTags(branch, index, key, binding);
                const entries = binding.entries.map(entry => ({ ...entry, body: names.get(entry.body) ?? entry.body }));
                if (new Set(entries.map(entry => entry.body)).size !== entries.length) conflict();
                next[key] = { ...binding, activeBody, entries };
            }
        }
        actions.push(() => { message.TavernDB_ACU_NativeSwipeState = next; });
    }
    return actions;
}

function fingerprintFrames(tags) {
    // The host excludes the derived vector mirror and the persisted chat header.
    return shujukuFingerprint(tags.map(tag => {
        if (!tag?.storageFrame?.summaryVectorIndexFrame) return tag;
        const { summaryVectorIndexFrame, ...storageFrame } = tag.storageFrame;
        return { ...tag, storageFrame };
    }));
}

export function prepareSwipeFrameChange(chat, index, key, nextTag, pendingState) {
    const message = chat[index];
    const state = pendingState ?? message.TavernDB_ACU_NativeSwipeState;
    // A later archive would depend on a different prefix. Never discard its other candidates.
    for (let i = index + 1; i < chat.length; i++) {
        if (chat[i]?.TavernDB_ACU_NativeSwipeState?.[key]?.entries !== undefined) conflict();
    }
    if (!state || !Object.hasOwn(state, key)) return pendingState;
    const binding = state[key];
    checkBinding(message, key, binding);
    if (binding.entries === undefined) {
        return { ...state, [key]: { ...binding, head: nextTag.storageFrame.headRevision } };
    }
    const slot = index - 1;
    if (index !== chat.length - 1) conflict();
    const tags = verifiedArchiveTags(chat, index, key, binding);
    const entries = binding.entries.map(entry => {
        if (entry.body !== binding.activeBody) return entry;
        return { ...entry, frames: { ...entry.frames, [slot]: cloneJson(nextTag) } };
    });
    tags[slot] = nextTag;
    return { ...state, [key]: { ...binding, entries, activeFingerprint: fingerprintFrames(tags) } };
}
