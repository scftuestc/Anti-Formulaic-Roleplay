// Owns bounded, message-weak Difference render caching. Stage persistence stays in messageMeta.js.
const MAX_ENTRIES_PER_MESSAGE = 24;
const cacheByMessage = new WeakMap();

function variantKey(branchKey, mode, visibleSections) {
    const sources = Array.isArray(visibleSections) ? visibleSections.join(',') : '*';
    return `${branchKey || 'message'}|${mode}|${sources}`;
}

function inputSignature(pairs) {
    return JSON.stringify(pairs);
}

export function getCachedDiffRender(msg, { branchKey, mode, visibleSections = null, pairs }) {
    if (!msg || !Array.isArray(pairs)) return null;
    const variants = cacheByMessage.get(msg);
    if (!variants) return null;
    const entry = variants.get(variantKey(branchKey, mode, visibleSections));
    return entry?.signature === inputSignature(pairs) ? entry.rendered : null;
}

export function setCachedDiffRender(msg, { branchKey, mode, visibleSections = null, pairs }, rendered) {
    if (!msg || !Array.isArray(pairs) || !Array.isArray(rendered)) return;
    let variants = cacheByMessage.get(msg);
    if (!variants) {
        variants = new Map();
        cacheByMessage.set(msg, variants);
    }
    const key = variantKey(branchKey, mode, visibleSections);
    variants.delete(key);
    variants.set(key, { signature: inputSignature(pairs), rendered });
    while (variants.size > MAX_ENTRIES_PER_MESSAGE) {
        const oldest = variants.keys().next().value;
        if (oldest === undefined) break;
        variants.delete(oldest);
    }
}

export function clearDiffRenderCache(msg) {
    if (msg) cacheByMessage.delete(msg);
}
