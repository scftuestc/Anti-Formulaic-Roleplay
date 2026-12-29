// Shared pure primitives; no host, DOM, or feature state.
export function isRecord(value) {
    return !!(value && typeof value === 'object' && !Array.isArray(value));
}

// Requires nondecreasing ends. Returns the first index with end > position, or length.
export function upperBoundByEnd(ranges, position) {
    let low = 0, high = ranges.length;
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (ranges[mid].end <= position) low = mid + 1;
        else high = mid;
    }
    return low;
}

function normalizeStableValue(value) {
    if (Array.isArray(value)) return value.map(normalizeStableValue);
    if (isRecord(value)) {
        // Live generation timestamps are Dates, but saved chats contain ISO strings.
        if (value instanceof Date) return value.toJSON();
        return Object.fromEntries(
            Object.keys(value).sort().map((key) => [key, normalizeStableValue(value[key])]),
        );
    }
    return value;
}

export function stableStringify(value) {
    return JSON.stringify(normalizeStableValue(value));
}

export function cloneJson(value) {
    try {
        return structuredClone(value);
    } catch {
        return JSON.parse(JSON.stringify(value));
    }
}

export function createId(prefix = 'id') {
    const normalizedPrefix = String(prefix || 'id').trim() || 'id';
    try {
        const uuid = globalThis.crypto?.randomUUID?.();
        if (uuid) return `${normalizedPrefix}-${uuid}`;
    } catch {
        // Fall through to the legacy timestamp form.
    }
    return `${normalizedPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
