// Shared HTTP/JSON primitives and write-boundary checks for Deep Clean Apply.
import { cloneJson, isRecord } from '../../util/primitives.js';
import { DeepCleanPartialWriteError, DeepCleanWriteStopped } from '../writeErrors.js';

export { cloneJson, isRecord, DeepCleanPartialWriteError, DeepCleanWriteStopped };

export function assertDeepCleanWriteAllowed(shouldStop) {
    if (shouldStop?.()) throw new DeepCleanWriteStopped('已停止后续写入。');
}

// Keep local mirror updates outside any request retry loop.
export function syncAfterConfirmedWrite(resource, sync) {
    try {
        sync();
    } catch (cause) {
        if (cause instanceof DeepCleanPartialWriteError) throw cause;
        throw new DeepCleanPartialWriteError(
            `${resource}已写入，但本地同步未完成。请保留当前编辑，重新加载并核对，不要重复应用。`, { cause },
        );
    }
}

export { stableStringify } from '../../util/primitives.js';

export function requestHeaders(context, options) {
    if (typeof context?.getRequestHeaders === 'function') return context.getRequestHeaders(options);
    return options === undefined ? { 'Content-Type': 'application/json' } : undefined;
}

export async function postResponse(fetchImpl, context, path, body, label) {
    const response = await fetchImpl(path, {
        method: 'POST',
        headers: requestHeaders(context),
        body: JSON.stringify(body),
        cache: 'no-cache',
    });
    const patchConflict = response?.status === 409 && path.endsWith('/patch');
    if (patchConflict || !response?.ok) {
        const error = new Error(patchConflict
            ? `${label}：条件冲突 (409)，请重新扫描。`
            : `${label}: ${response?.status ?? 'request failed'}`);
        error.status = response?.status;
        throw error;
    }
    return response;
}

export function escapePointerSegment(key) {
    return String(key).replaceAll('~', '~0').replaceAll('/', '~1');
}

export function conditionalReplace(path, original, replacement) {
    return [{ op: 'test', path, value: original }, { op: 'replace', path, value: replacement }];
}

// A missing route and a deleted character can both return 404. Never retry a patch as a full save.
export async function postLukerPatch(fetchImpl, context, resource, body, label, shouldStop) {
    assertDeepCleanWriteAllowed(shouldStop);
    const response = await postResponse(fetchImpl, context, `/api/${resource}/patch`, body, label);
    let receipt;
    try {
        receipt = await response.json();
    } catch (cause) {
        throw new DeepCleanPartialWriteError('条件写入请求已被接受，但无法读取回执。请核对资源，不要重复应用。', { cause });
    }
    const confirmed = resource === 'settings' ? receipt?.result === 'ok' : receipt?.ok === true;
    if (!confirmed || (resource !== 'characters' && receipt.applied !== body.operations.length)) {
        throw new DeepCleanPartialWriteError('条件写入请求已被接受，但回执不完整。请核对资源，不要重复应用。');
    }
}

export async function postJson(fetchImpl, context, path, body, label) {
    const response = await postResponse(fetchImpl, context, path, body, label);
    try {
        return await response.json();
    } catch {
        throw new Error(`${label}: invalid response body`);
    }
}
