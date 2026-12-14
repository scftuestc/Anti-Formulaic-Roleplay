// Owns external World Book entry persistence and World Info cache synchronization.

import { getAppContext } from '../../host/appContext.js';
import { assertDeepCleanWriteAllowed, cloneJson, isRecord, postJson, stableStringify } from './io.js';

async function readWorldBook(fetchImpl, context, worldBookKey) {
    const worldBook = await postJson(
        fetchImpl,
        context,
        '/api/worldinfo/get',
        { name: worldBookKey },
        `Deep Clean 世界书读取失败： ${worldBookKey}`,
    );
    if (!isRecord(worldBook) || !isRecord(worldBook.entries)) {
        throw new Error(`Deep Clean 世界书响应无效： ${worldBookKey}`);
    }
    return worldBook;
}

export async function applyWorldBookUnit(fetchImpl, context, worldBookKey, changes, shouldStop) {
    const setWorldInfoCache = getAppContext().setWorldInfoCache;
    if (typeof setWorldInfoCache !== 'function') throw new Error('Deep Clean 世界书缓存不可用');
    const initialWorldBook = await readWorldBook(fetchImpl, context, worldBookKey);
    const initialFingerprint = stableStringify(initialWorldBook);
    const worldBook = cloneJson(initialWorldBook);
    for (const change of changes) {
        const entry = worldBook.entries[change.locator.entryKey];
        if (!isRecord(entry) || entry.content !== change.originalText) {
            throw new Error(`Deep Clean 世界书条目在冻结后已变更: ${worldBookKey}/${change.locator.entryKey}`);
        }
        entry.content = change.reviewedText;
    }

    const latestWorldBook = await readWorldBook(fetchImpl, context, worldBookKey);
    if (stableStringify(latestWorldBook) !== initialFingerprint) {
        throw new Error(`Deep Clean 世界书在冻结期间已变更: ${worldBookKey}`);
    }

    assertDeepCleanWriteAllowed(shouldStop);
    const saved = await postJson(
        fetchImpl,
        context,
        '/api/worldinfo/edit',
        { name: worldBookKey, data: worldBook },
        `Deep Clean 世界书保存失败： ${worldBookKey}`,
    );
    if (saved?.ok !== true) throw new Error(`Deep Clean 世界书保存未确认: ${worldBookKey}`);
    setWorldInfoCache(worldBookKey, worldBook);
}
