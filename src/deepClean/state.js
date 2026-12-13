// Owns the current in-memory Deep Clean phase and frozen/session selection reference.
export const deepCleanRuntimeState = {
    deepCleanPhase: null,
    deepCleanSelection: null,
    deepCleanInitialController: null,
    deepCleanAiController: null,
};

export function freezeDeepCleanValue(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    if (value instanceof RegExp) return value;
    Object.values(value).forEach((entry) => freezeDeepCleanValue(entry));
    return Object.freeze(value);
}
