// Node 20 does not provide Promise.withResolvers.
export function deferred() {
    let resolve, reject;
    const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
}

export function waitForAbort(signal) {
    return new Promise((_, reject) => {
        signal.throwIfAborted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
}

export async function waitFor(predicate, timeoutMs = 500) {
    const startedAt = Date.now();
    while (!predicate()) {
        if (Date.now() - startedAt > timeoutMs) {
            const stages = (globalThis.__veridisAiRewriteLog || [])
                .slice(-10)
                .map((event) => `${event.stage}: ${JSON.stringify(event.details)}`)
                .join('\n');
            throw new Error(`waitFor timeout\n${stages}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}
