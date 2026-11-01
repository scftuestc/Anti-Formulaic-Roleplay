/** Owns Luker host detection and its runtime label. */

export function isLukerHost() {
    try {
        return typeof globalThis?.Luker?.getContext === 'function';
    } catch {
        return false;
    }
}

export function getHostRuntimeLabel() {
    return isLukerHost() ? 'Luker' : 'SillyTavern Web';
}
