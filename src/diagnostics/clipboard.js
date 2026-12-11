import { getAppContext } from '../host/appContext.js';

export async function copyDiagnosticText(text) {
    const copyText = getAppContext().copyText;
    if (typeof copyText === 'function') return copyText(text);
    let tavernHelper;
    try { tavernHelper = globalThis.TavernHelper || globalThis.parent?.TavernHelper; }
    catch { tavernHelper = null; }
    if (typeof tavernHelper?.builtin?.copyText !== 'function') throw new Error('宿主剪贴板不可用');
    return tavernHelper.builtin.copyText(text);
}
