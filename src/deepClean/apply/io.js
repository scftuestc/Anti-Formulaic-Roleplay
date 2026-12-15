// Owns only the local HTTP/JSON primitives shared by Deep Clean Apply writers.
import { cloneJson, isRecord } from '../../util/primitives.js';

export { cloneJson, isRecord };

// The server accepted a write. Retrying the whole unit could lose later edits.
export class DeepCleanPartialWriteError extends Error {}

// A cancelled write has no receipt. Already issued requests still finish verification.
export class DeepCleanWriteStopped extends Error {}

export function assertDeepCleanWriteAllowed(shouldStop) {
    if (shouldStop?.()) throw new DeepCleanWriteStopped('已停止后续写入。');
}

function normalizeStableValue(value) {
    if (Array.isArray(value)) return value.map(normalizeStableValue);
    if (isRecord(value)) {
        // Live generation timestamps are Dates, but saved chats contain ISO strings.
        if (value instanceof Date) return value.toJSON();
        return Object.fromEntries(
            Object.keys(value).sort().map((key) => [key, normalizeStableValue(value[key])]),
        );
    }
    return value;
}

export function stableStringify(value) {
    return JSON.stringify(normalizeStableValue(value));
}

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
    if (response?.status === 409 && path.endsWith('/patch')) {
        throw new Error(`${label}：条件冲突 (409)，请重新扫描。`);
    }
    if (!response?.ok) {
        const error = new Error(`${label}: ${response?.status ?? 'request failed'}`);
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
