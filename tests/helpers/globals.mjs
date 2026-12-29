// node:test runs t.after hooks in registration order. Nested fixtures must unwind in reverse.
const restores = new WeakMap();

export function restoreAfter(t, restore) {
    let stack = restores.get(t);
    if (!stack) {
        stack = [];
        restores.set(t, stack);
        t.after(() => {
            const errors = [];
            for (const undo of stack.reverse()) {
                try { undo(); }
                catch (error) { errors.push(error); }
            }
            if (errors.length) throw new AggregateError(errors, 'Fixture cleanup failed');
        });
    }
    stack.push(restore);
}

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
