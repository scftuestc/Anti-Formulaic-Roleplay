// Owns the current in-memory Deep Clean phase and frozen/session selection reference.
export const deepCleanRuntimeState = {
    deepCleanPhase: null,
    deepCleanSelection: null,
    deepCleanInitialController: null,
    deepCleanAiController: null,
    deepCleanStopToken: null,
};

export function freezeDeepCleanValue(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    if (value instanceof RegExp) return value;
    Object.values(value).forEach((entry) => freezeDeepCleanValue(entry));
    return Object.freeze(value);
}

export function isCurrentDeepCleanRun(lifecycle) {
    return !!lifecycle && !lifecycle.stopRequested && deepCleanRuntimeState.deepCleanSelection === lifecycle;
}

export function setDeepCleanPhase(lifecycle, phase) {
    if (!isCurrentDeepCleanRun(lifecycle)) return false;
    deepCleanRuntimeState.deepCleanPhase = phase;
    return true;
}

export function releaseDeepCleanRun(lifecycle, phase) {
    if (deepCleanRuntimeState.deepCleanSelection !== lifecycle) return;
    deepCleanRuntimeState.deepCleanSelection = null;
    deepCleanRuntimeState.deepCleanPhase = phase;
}
