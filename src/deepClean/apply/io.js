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
    if (!response?.ok) throw new Error(`${label}: ${response?.status ?? 'request failed'}`);
    return response;
}

export async function postJson(fetchImpl, context, path, body, label) {
    const response = await postResponse(fetchImpl, context, path, body, label);
    try {
        return await response.json();
    } catch {
        throw new Error(`${label}: invalid response body`);
    }
}
