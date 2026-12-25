// Owns the diagnostics-facing runtime log facade while the storage implementation remains in aiRewrite for compatibility.
export {
    recordAiRewriteDebug,
    recordAiRewriteRuntimeDebug,
    getAiRewriteRuntimeLog,
    getShareableRuntimeEvents,
    clearAiRewriteDebugLog,
    getAiRewriteDebugLogText,
    getAiRewriteDebugDisplayText,
    renderRuntimeLog,
} from '../aiRewrite/debug.js';
