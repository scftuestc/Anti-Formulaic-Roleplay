// A draft selection never owns a run. Only the active lifecycle can advance or release it.
export const deepCleanRuntimeState = {
    deepCleanPhase: null,
    initialSelection: null,
    activeRun: null,
    deepCleanInitialController: null,
    deepCleanAiController: null,
    deepCleanStopToken: null,
};

export function beginDeepCleanSelection(selection = null) {
    deepCleanRuntimeState.deepCleanInitialController?.abort();
    const controller = new AbortController();
    deepCleanRuntimeState.deepCleanInitialController = controller;
    deepCleanRuntimeState.activeRun = null;
    deepCleanRuntimeState.initialSelection = selection;
    deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
    return controller;
}

export function freezeDeepCleanValue(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    if (value instanceof RegExp) return value;
    Object.values(value).forEach((entry) => freezeDeepCleanValue(entry));
    return Object.freeze(value);
}

export function isCurrentDeepCleanRun(lifecycle) {
    return !!lifecycle && !lifecycle.stopRequested && deepCleanRuntimeState.activeRun === lifecycle;
}

export function setDeepCleanPhase(lifecycle, phase) {
    if (!isCurrentDeepCleanRun(lifecycle)) return false;
    deepCleanRuntimeState.deepCleanPhase = phase;
    return true;
}

export function releaseDeepCleanRun(lifecycle, phase) {
    if (!lifecycle || deepCleanRuntimeState.activeRun !== lifecycle) return;
    deepCleanRuntimeState.activeRun = null;
    deepCleanRuntimeState.deepCleanPhase = phase;
}
