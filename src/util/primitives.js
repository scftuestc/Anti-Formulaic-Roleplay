// Shared pure primitives; no host, DOM, or feature state.
export function isRecord(value) {
    return !!(value && typeof value === 'object' && !Array.isArray(value));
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
