/** Owns isolated-request config and single-request transport; runtime owns orchestration, timeouts, retries, and task cancellation. */
import { normalizeAiSamplingSettings } from '../settings/defaults.js';
import { logger } from '../log.js';
import { recordAiRewriteDebug, safeAiRequestError } from './debug.js';
import { getAiRequestSampling, parseAiRequestOptions } from './requestOptions.js';
import { getAiConnectionIssue, getAiProvider, normalizeAiModelId, resolveAiEndpoint } from './providers.js';
import { vertexEndpoint } from './vertex.js';
import { applyProviderOptions } from './providerOptions.js';
import { applyTargetSchema } from './structuredOutput.js';
import { AiProxyResponseError, aiRewriteProxyEndpoint, buildAiRewriteProxyBody, hasRuleRouter, requestAiRewriteViaProxy } from './isolatedRequest.js';
import { isLukerHost } from '../integrations/luker.js';
import { getTavernHelperGenerationApi, getTavernHelperRawGenerationApi, waitForTavernHelperGenerationApi, waitForTavernHelperRawGenerationApi } from '../integrations/tavernHelper.js';
export { getTavernHelperGenerationApi } from '../integrations/tavernHelper.js';
import { beginAiCommunication, snapshotAiCommunicationRequest } from './communicationMonitor.js';
import { collectAiResponseDiagnostics } from './responseDiagnostics.js';
import { snapshotAiRequestSettings } from '../diagnostics/fields.js';

let requestSequence = 0;

export function getAiRewriteTransport() {
    return isLukerHost() || hasRuleRouter() ? 'sillytavern-chat-completions-proxy' : 'tavern-helper-custom-api';
}

// Preview and generation share provider policy without passing credentials into the preview.
export function buildAiRequestParameters(aiSettings = {}, options = parseAiRequestOptions(aiSettings)) {
    const sampling = normalizeAiSamplingSettings(aiSettings);
    const customIncludeBody = {
        response_format: { type: 'json_object' },
    };
    const customApi = {
        model: normalizeAiModelId(aiSettings.providerId, aiSettings.model),
        source: 'custom',
        temperature: sampling.temperature,
        top_p: sampling.topP,
        top_k: sampling.topK,
        frequency_penalty: sampling.frequencyPenalty,
        presence_penalty: sampling.presencePenalty,
        max_tokens: sampling.maxTokens > 0 ? sampling.maxTokens : 'unset',
        custom_include_body: customIncludeBody,
    };

    if (sampling.repetitionPenalty !== 1) customIncludeBody.repetition_penalty = sampling.repetitionPenalty;
    const { additional, excluded } = options;
    Object.assign(customIncludeBody, additional);
    for (const field of excluded) delete customIncludeBody[field];
    if (excluded.length) customApi.custom_exclude_body = excluded;
    applyProviderOptions(customApi, aiSettings, isLukerHost());
    return customApi;
}

export function buildAiRewriteGenerateRawConfig(prompt, aiSettings = {}, generationId = '', targetIds) {
    const { providerId, baseUrl, apiKey } = resolveAiEndpoint(aiSettings);
    const providerIssue = getAiConnectionIssue(aiSettings);
    if (providerIssue) throw new Error(providerIssue);
    if (providerId !== 'custom' && !apiKey) throw new Error('请为当前供应商填写 API Key。');
    const options = parseAiRequestOptions(aiSettings);
    const parameters = buildAiRequestParameters(aiSettings, options);
    applyTargetSchema(parameters, aiSettings, options, targetIds);
    const apiurl = providerId === 'vertexai' ? vertexEndpoint(aiSettings)
        : parameters.source === 'custom' ? getAiProvider(providerId).compatibleUrl || baseUrl : baseUrl;
    // TavernHelper otherwise merges this key into the main chat's custom headers.
    if (providerId !== 'custom' && parameters.source === 'custom') {
        parameters.custom_include_headers = { Authorization: `Bearer ${apiKey}` };
    }
    return {
        generation_id: String(generationId || ''),
        ordered_prompts: [{ role: 'user', content: String(prompt ?? '') }],
        should_stream: aiSettings.streamingEnabled === true,
        should_silence: true,
        custom_api: { apiurl, key: apiKey, ...parameters },
    };
}

export async function callAiRewriteGenerateRaw(requestConfig, signal, transport = getAiRewriteTransport(), resolvedHelper = null, diagnostics) {
    signal?.throwIfAborted();
    if (transport === 'sillytavern-chat-completions-proxy') return requestAiRewriteViaProxy(requestConfig, signal, diagnostics);
    if (transport !== 'tavern-helper-custom-api') throw new Error('未知 AI 改写传输方式');
    const generationId = String(requestConfig?.generation_id || '');
    const tavernHelper = resolvedHelper || (generationId
        ? getTavernHelperGenerationApi() || await waitForTavernHelperGenerationApi({ signal })
        : getTavernHelperRawGenerationApi() || await waitForTavernHelperRawGenerationApi({ signal }));
    if (!tavernHelper) throw new Error('TavernHelper.generateRaw 或 stopGenerationById 不可用，请启用或更新酒馆助手');
    signal?.throwIfAborted();
    let onAbort;
    try {
        const response = await new Promise((resolve, reject) => {
            // Neither helper call is guaranteed to settle after cancellation.
            onAbort = async () => {
                reject(signal.reason);
                if (!generationId) return;
                try { await tavernHelper.stopGenerationById?.(generationId); }
                catch (error) { logger.warn('停止酒馆助手自定义 API 改写请求失败', safeAiRequestError(error).message); }
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            Promise.resolve(tavernHelper.generateRaw(requestConfig)).then(resolve, reject);
        });
        signal?.throwIfAborted();
        if (diagnostics) collectAiResponseDiagnostics(diagnostics, null, { content: response });
        return response;
    } finally {
        signal?.removeEventListener('abort', onAbort);
    }
}

export class AiRewriteRequestFormatError extends Error {
    constructor(message, cause = null) {
        super(message);
        this.name = 'AiRewriteRequestFormatError';
        if (cause) this.cause = cause;
    }
}

export function isAiRewriteRequestFormatError(error) {
    return error instanceof AiRewriteRequestFormatError
        || error?.name === 'AiRewriteRequestFormatError';
}

export function isBadRequestError(error) {
    const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
    if (status === 400) return true;
    return /(?:bad request|http\s*400)/i.test(String(error?.message || ''));
}

export async function requestAiRewrite(prompt, aiSettings, signal, task = null, targetIds) {
    const transport = getAiRewriteTransport();
    const isolated = transport === 'sillytavern-chat-completions-proxy';
    const endpoint = isolated ? aiRewriteProxyEndpoint : 'TavernHelper.generateRaw';
    const tavernHelper = isolated ? null : await waitForTavernHelperGenerationApi({ signal });
    if (!isolated && !tavernHelper) throw new Error('TavernHelper.generateRaw 或 stopGenerationById 不可用，请启用或更新酒馆助手');
    const startedAt = Date.now();
    const requestId = `${startedAt}-${++requestSequence}`;
    const helperGenerationId = task?.automatic === true
        ? `veridis-ai-rewrite-${task.generationId}-${requestId}`
        : `veridis-ai-rewrite-manual-${Number.isInteger(task?.index) ? task.index : 'message'}-${requestId}`;
    const requestConfig = buildAiRewriteGenerateRawConfig(prompt, aiSettings, helperGenerationId, targetIds);
    const diagnostics = snapshotAiRequestSettings(requestConfig.custom_api, aiSettings);
    const base = isolated ? buildAiRewriteProxyBody(requestConfig) : requestConfig.custom_api;
    const sampling = {
        ...getAiRequestSampling(requestConfig.custom_api, base),
        max_tokens: diagnostics.requestMaxTokens,
        max_completion_tokens: diagnostics.requestMaxCompletionTokens,
    };
    recordAiRewriteDebug('fetch-start', {
        endpoint,
        transport,
        helperGenerationId,
        model: aiSettings.model,
        apiSource: requestConfig.custom_api.source,
        responseFormat: diagnostics.jsonMode,
        thinkingMode: diagnostics.thinkingMode,
        sampling,
        promptLength: String(prompt || '').length,
        timeoutMs: aiSettings.timeoutMs,
        generationId: task?.generationId || '',
        chatId: task?.chatId || '',
        index: Number.isInteger(task?.index) ? task.index : null,
        source: task?.scheduleSource || '',
    });
    // Never merge advanced fields into the live request or retain their raw payload.
    const snapshot = { ...base, ...sampling };
    const requestJson = snapshotAiCommunicationRequest(isolated ? snapshot : { ...requestConfig, custom_api: snapshot });
    const finishCommunication = beginAiCommunication(requestJson, endpoint);
    let response;
    try {
        response = await callAiRewriteGenerateRaw(requestConfig, signal, transport, tavernHelper, diagnostics);
    } catch (cause) {
        const error = safeAiRequestError(isBadRequestError(cause) ? { status: 400 } : cause);
        if (cause instanceof AiProxyResponseError) error.diagnostic = { reason: cause.reason };
        const reason = signal?.aborted && signal.reason === 'timeout' ? 'timeout' : error.diagnostic?.reason;
        const cancelled = signal?.aborted && signal.reason !== 'timeout';
        finishCommunication({
            error: cancelled ? new DOMException('请求已取消', 'AbortError') : error,
            diagnostics: { ...diagnostics, reason },
        });
        throw error;
    }
    finishCommunication({ response, diagnostics });
    if (signal?.aborted) {
        const abortError = new Error('请求已取消');
        abortError.name = 'AbortError';
        throw abortError;
    }
    const content = typeof response === 'string' ? response : String(response ?? '');
    if (!content) {
        const error = new Error(isolated ? 'AI 改写接口返回空响应' : '酒馆助手自定义 API 返回空响应');
        error.diagnostic = { reason: 'empty_response' };
        throw error;
    }
    recordAiRewriteDebug('fetch-response', {
        endpoint,
        transport,
        ok: true,
        elapsedMs: Date.now() - startedAt,
        responseLength: content.length,
        generationId: task?.generationId || '',
        chatId: task?.chatId || '',
        index: Number.isInteger(task?.index) ? task.index : null,
    });
    recordAiRewriteDebug('response-content', {
        contentLength: content.length,
        transport,
    });
    return content;
}
