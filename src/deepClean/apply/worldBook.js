// Owns external World Book entry persistence and World Info cache synchronization.

import { getAppContext } from '../../host/appContext.js';
import { isLukerHost } from '../../integrations/luker.js';
import { DeepCleanWriteError } from '../writeErrors.js';
import { assertDeepCleanWriteAllowed, DeepCleanPartialWriteError, escapePointerSegment, isRecord, postJson, postLukerPatch, stableStringify } from './io.js';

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
    const worldBook = await readWorldBook(fetchImpl, context, worldBookKey);
    const initialFingerprint = stableStringify(worldBook);
    const operations = isLukerHost() ? [] : null;
    for (const change of changes) {
        const entry = worldBook.entries[change.locator.entryKey];
        if (!isRecord(entry) || entry.content !== change.originalText) {
            throw new DeepCleanWriteError(isRecord(entry) ? 'conflict' : 'target_missing', `Deep Clean 世界书条目在冻结后已变更: ${worldBookKey}/${change.locator.entryKey}`);
        }
        if (operations) {
            const path = `/entries/${escapePointerSegment(change.locator.entryKey)}`;
            operations.push({ op: 'test', path, value: entry }, { op: 'replace', path: `${path}/content`, value: change.reviewedText });
        } else {
            entry.content = change.reviewedText;
        }
    }

    const latestWorldBook = await readWorldBook(fetchImpl, context, worldBookKey);
    if (stableStringify(latestWorldBook) !== initialFingerprint) {
        throw new DeepCleanWriteError('conflict', `Deep Clean 世界书在冻结期间已变更: ${worldBookKey}`);
    }

    if (operations) {
        await postLukerPatch(fetchImpl, context, 'worldinfo', { name: worldBookKey, operations }, 'Deep Clean 世界书保存失败', shouldStop);
        // Other entries may have changed between the last read and the field patch.
        try {
            const verified = await readWorldBook(fetchImpl, context, worldBookKey);
            if (changes.some(change => verified.entries[change.locator.entryKey]?.content !== change.reviewedText)) {
                throw new Error('世界书条目写后校验失败');
            }
            await setWorldInfoCache(worldBookKey, verified, { before: latestWorldBook, changes });
        } catch (cause) {
            throw new DeepCleanPartialWriteError('世界书已写入，但校验、编辑器或缓存同步失败。请核对世界书，不要重复应用。', { cause });
        }
        return;
    }
    assertDeepCleanWriteAllowed(shouldStop);
    const saved = await postJson(
        fetchImpl,
        context,
        '/api/worldinfo/edit',
        { name: worldBookKey, data: worldBook },
        `Deep Clean 世界书保存失败： ${worldBookKey}`,
    );
    if (saved?.ok !== true) throw new DeepCleanWriteError('unconfirmed', `Deep Clean 世界书保存未确认: ${worldBookKey}`);
    try {
        await setWorldInfoCache(worldBookKey, worldBook, { before: latestWorldBook, changes });
    } catch (cause) {
        throw new DeepCleanPartialWriteError('世界书已写入，但编辑器或缓存同步失败。请核对世界书，不要重复应用。', { cause });
    }
}
