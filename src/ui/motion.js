// Owns motion preference queries so animations can be skipped without branching per call site.
export function prefersReducedMotion() {
    try {
        return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    } catch (_err) {
        return false;
    }
}

export function motionMs(ms) {
    return prefersReducedMotion() ? 0 : ms;
}
