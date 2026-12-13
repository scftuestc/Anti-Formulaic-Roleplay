import { getAppContext } from '../host/appContext.js';
import { getTavernHelperGlobalApi } from '../integrations/tavernHelper.js';

export async function copyDiagnosticText(text) {
    const copyText = getAppContext().copyText;
    if (typeof copyText === 'function') return copyText(text);
    const tavernHelper = getTavernHelperGlobalApi();
    let legacyCopyText;
    try { legacyCopyText = tavernHelper?.builtin?.copyText; }
    catch { legacyCopyText = null; }
    if (typeof legacyCopyText !== 'function') throw new Error('宿主剪贴板不可用');
    return legacyCopyText.call(tavernHelper.builtin, text);
}
