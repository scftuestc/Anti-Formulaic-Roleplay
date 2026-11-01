// Shared regex literal escaping; no feature state.
export function escapeRegExp(value = '') {
    return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
