// Owns the diagnostics-facing runtime log facade while the storage implementation remains in aiRewrite for compatibility.
export {
    recordAiRewriteDebug,
    recordAiRewriteRuntimeDebug,
    getAiRewriteRuntimeLog,
    clearAiRewriteDebugLog,
    getAiRewriteDebugLogText,
    getAiRewriteDebugDisplayText,
} from '../aiRewrite/debug.js';
