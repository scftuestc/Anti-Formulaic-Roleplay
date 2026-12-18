// Node 20 does not provide Promise.withResolvers.
export function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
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
