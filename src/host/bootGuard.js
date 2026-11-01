// Owns the retryable extension boot state; no host or feature behavior.
export function createBootGuard() {
    let state = 'idle';
    return {
        getState() {
            return state;
        },
        async run(task) {
            if (state !== 'idle') return false;
            state = 'booting';
            try {
                await task();
                state = 'ready';
                return true;
            } catch (error) {
                state = 'idle';
                throw error;
            }
        },
    };
}
