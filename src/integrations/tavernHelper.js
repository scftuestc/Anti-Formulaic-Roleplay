/** Owns SillyTavern-only TavernHelper discovery; Luker never reads the helper global. */
import { getGlobalObject } from '../host/context.js';
import { isLukerHost } from './luker.js';

export function getTavernHelperGlobalApi() {
    if (isLukerHost()) return null;
    const root = getGlobalObject();
    let api = null;
    try { api = root?.TavernHelper; }
    catch { return null; }
    if (api && typeof api === 'object') return api;
    try {
        const parentApi = root?.parent?.TavernHelper;
        if (parentApi && typeof parentApi === 'object') return parentApi;
    } catch {
        // Cross-window access can fail outside the SillyTavern host.
    }
    return null;
}

export function getTavernHelperGenerationApi() {
    const tavernHelper = getTavernHelperGlobalApi();
    try {
        return typeof tavernHelper?.generateRaw === 'function'
            && typeof tavernHelper.stopGenerationById === 'function' ? tavernHelper : null;
    } catch { return null; }
}

export function getTavernHelperRawGenerationApi() {
    const tavernHelper = getTavernHelperGlobalApi();
    try { return typeof tavernHelper?.generateRaw === 'function' ? tavernHelper : null; }
    catch { return null; }
}

export function getTavernHelperModelApi() {
    const tavernHelper = getTavernHelperGlobalApi();
    try { return typeof tavernHelper?.getModelList === 'function' ? tavernHelper : null; }
    catch { return null; }
}

export function getTavernHelperScriptApi() {
    const tavernHelper = getTavernHelperGlobalApi();
    try {
        return typeof tavernHelper?.getScriptTrees === 'function'
            && typeof tavernHelper.updateScriptTreesWith === 'function' ? tavernHelper : null;
    } catch { return null; }
}

async function waitForTavernHelperApi(discover, { timeoutMs = 2000, intervalMs = 50, signal } = {}) {
    const immediate = discover();
    if (immediate || isLukerHost()) return immediate;
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    while (Date.now() < deadline) {
        signal?.throwIfAborted();
        await new Promise(resolve => setTimeout(resolve, Math.max(1, Number(intervalMs) || 50)));
        const api = discover();
        if (api) return api;
    }
    return null;
}

export function waitForTavernHelperGenerationApi(options) {
    return waitForTavernHelperApi(getTavernHelperGenerationApi, options);
}

export function waitForTavernHelperRawGenerationApi(options) {
    return waitForTavernHelperApi(getTavernHelperRawGenerationApi, options);
}

export function waitForTavernHelperModelApi(options) {
    return waitForTavernHelperApi(getTavernHelperModelApi, options);
}

export function waitForTavernHelperScriptApi(options) {
    return waitForTavernHelperApi(getTavernHelperScriptApi, options);
}
