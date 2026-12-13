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
    try { return typeof tavernHelper?.generateRaw === 'function' ? tavernHelper : null; }
    catch { return null; }
}
