/** Owns Luker host detection, runtime label and native back-button integration. */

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

// Android and HarmonyOS check the return value synchronously. Without a
// visible host dialog the original handler can close the chat instead of emitting Escape.
export function bindLukerBackHandler(handleBack) {
    if (!isLukerHost()) return;
    const host = globalThis.window;
    const previous = host?.__lukerHandleBack;
    if (typeof previous !== 'function') return;
    function back(...args) {
        return handleBack?.() ? 'consumed' : previous.apply(this, args);
    }
    if (!Reflect.set(host, '__lukerHandleBack', back)) return;
    return () => {
        // A later extension may still hold this wrapper in its own call chain.
        handleBack = null;
        if (host.__lukerHandleBack === back) Reflect.set(host, '__lukerHandleBack', previous);
    };
}
