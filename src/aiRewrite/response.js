import { recordAiRewriteDebug } from './debug.js';

export class AiRewriteResponseFormatError extends Error {
    constructor(message, cause = null, diagnostic = null) {
        super(message);
        this.name = 'AiRewriteResponseFormatError';
        if (cause) this.cause = cause;
        if (diagnostic) this.diagnostic = diagnostic;
    }
}

export function isAiRewriteResponseFormatError(error) {
    return error instanceof AiRewriteResponseFormatError
        || error?.name === 'AiRewriteResponseFormatError';
}

export function isHostApiErrorResponse(text) {
    return text.trimStart().startsWith('[API 错误]');
}

export function parseAiRewriteResponseObject(rawText) {
    const candidate = String(rawText || '').trim();
    if (isHostApiErrorResponse(candidate)) {
        throw new AiRewriteResponseFormatError('API 服务返回错误，请检查接口配置', null, {
            reason: 'host-api-error',
            rawLength: String(rawText || '').length,
        });
    }
    if (!/^\{[\s\S]*\}$/.test(candidate)) {
        throw new AiRewriteResponseFormatError('API 返回不是单个 JSON 对象', null, {
            reason: 'not-json-object',
            rawLength: String(rawText || '').length,
        });
    }

    let parsed;
    try {
        parsed = JSON.parse(candidate);
    } catch {
        // SyntaxError.message can include a fragment of the provider response.
        throw new AiRewriteResponseFormatError('API 返回的 JSON 无法解析', null, {
            reason: 'json-parse-error',
            rawLength: String(rawText || '').length,
        });
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new AiRewriteResponseFormatError('API 返回不是 id 到改写文本的 JSON 对象', null, {
            reason: 'invalid-rewrite-map',
        });
    }
    return parsed;
}

export function validateAiRewriteTargetValue(id, rawValue) {
    if (typeof rawValue !== 'string') {
        throw new AiRewriteResponseFormatError(`API 返回 ${id} 的改写结果不是字符串`, null, { reason: 'invalid-rewrite-value' });
    }
    return rawValue;
}

export function validateAiRewriteEntries(returnedEntries, itemById) {
    if (returnedEntries.length !== itemById.size) {
        throw new AiRewriteResponseFormatError(
            `API 返回改写数量不一致：需要 ${itemById.size} 项，实际 ${returnedEntries.length} 项`,
            null,
            {
                reason: 'rewrite-count-mismatch',
                expectedCount: itemById.size,
                returnedCount: returnedEntries.length,
            },
        );
    }

    const accepted = new Map();
    for (const [rawId, rawValue] of returnedEntries) {
        const id = String(rawId || '');
        if (!itemById.has(id)) throw new AiRewriteResponseFormatError('API 返回未知改写 id');
        accepted.set(id, validateAiRewriteTargetValue(id, rawValue));
    }
    return accepted;
}

export function validateAiRewriteResponse(rawText, itemById) {
    const parsed = parseAiRewriteResponseObject(rawText);
    return validateAiRewriteEntries(Object.entries(parsed), itemById);
}

export function parseAiResponse(rawText, itemById) {
    try {
        const accepted = validateAiRewriteResponse(rawText, itemById);
        recordAiRewriteDebug('parse-result', {
            returnedCount: itemById.size,
            acceptedCount: accepted.size,
            rejectedCount: 0,
        });
        return accepted;
    } catch (error) {
        if (error?.diagnostic) recordAiRewriteDebug('parse-failed', error.diagnostic, 'warn');
        throw error;
    }
}
