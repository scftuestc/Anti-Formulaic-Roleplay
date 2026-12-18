// Preserve accessors without reading them. An undefined override hides the global.
export function installGlobals(values) {
    const previous = new Map();
    function restore() {
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
    try {
        for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(values))) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            if ('value' in descriptor && descriptor.value === undefined) delete globalThis[key];
            else Object.defineProperty(globalThis, key, descriptor);
        }
    } catch (error) {
        restore();
        throw error;
    }
    return restore;
}

export async function withGlobals(values, run) {
    const restore = installGlobals(values);
    try { return await run(); }
    finally { restore(); }
}
