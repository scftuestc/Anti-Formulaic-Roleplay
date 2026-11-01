// Owns external World Book entry persistence and World Info cache synchronization.

import { getAppContext } from '../../host/appContext.js';
import { cloneJson, isRecord, postJson, stableStringify } from './io.js';

async function readWorldBook(fetchImpl, context, worldBookKey) {
    const worldBook = await postJson(
        fetchImpl,
        context,
        '/api/worldinfo/get',
        { name: worldBookKey },
        `Deep Clean World Book read failed for ${worldBookKey}`,
    );
    if (!isRecord(worldBook) || !isRecord(worldBook.entries)) {
        throw new Error(`Deep Clean World Book response is invalid for ${worldBookKey}`);
    }
    return worldBook;
}

export async function applyWorldBookUnit(fetchImpl, context, worldBookKey, changes) {
    const setWorldInfoCache = getAppContext().setWorldInfoCache;
    if (typeof setWorldInfoCache !== 'function') throw new Error('Deep Clean World Book cache owner is unavailable');
    const initialWorldBook = await readWorldBook(fetchImpl, context, worldBookKey);
    const initialFingerprint = stableStringify(initialWorldBook);
    const worldBook = cloneJson(initialWorldBook);
    for (const change of changes) {
        const entry = worldBook.entries[change.locator.entryKey];
        if (!isRecord(entry) || entry.content !== change.originalText) {
            throw new Error(`Deep Clean World Book entry changed after Freeze: ${worldBookKey}/${change.locator.entryKey}`);
        }
        entry.content = change.reviewedText;
    }

    const latestWorldBook = await readWorldBook(fetchImpl, context, worldBookKey);
    if (stableStringify(latestWorldBook) !== initialFingerprint) {
        throw new Error(`Deep Clean World Book document changed during Freeze: ${worldBookKey}`);
    }

    const saved = await postJson(
        fetchImpl,
        context,
        '/api/worldinfo/edit',
        { name: worldBookKey, data: worldBook },
        `Deep Clean World Book save failed for ${worldBookKey}`,
    );
    if (saved?.ok !== true) throw new Error(`Deep Clean World Book save was not confirmed: ${worldBookKey}`);
    setWorldInfoCache(worldBookKey, worldBook);
}
