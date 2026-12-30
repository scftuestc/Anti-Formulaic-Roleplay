// Only safe response metadata may leave the transport. Never store raw provider fields or reasoning.
const finishReasons = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'function_call',
    'insufficient_system_resource', 'aborted', 'unknown']);
// A later empty delta must not hide text, and text must not override a refusal or non-string part.
const contentTypes = ['missing', 'empty', 'reasoning_only', 'whitespace', 'text', 'non_string', 'refusal'];
const badRequestCodes = new Map([
    ['context_length_exceeded', 'context_limit'],
    ['unsupported_parameter', 'parameter'],
    ['invalid_parameter', 'parameter'],
    ['unknown_parameter', 'parameter'],
    ['missing_required_parameter', 'parameter'],
    ['content_filter', 'content_policy'],
    ['content_policy_violation', 'content_policy'],
]);
const badRequestKinds = new Set(badRequestCodes.values());

export function classifyAiBadRequestCode(code) {
    return badRequestCodes.get(code);
}

function isCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

export function projectAiResponseDiagnostics(value) {
    const fields = {};
    if (typeof value?.streaming === 'boolean') fields.streaming = value.streaming;
    if (finishReasons.has(value?.finishReason)) fields.finishReason = value.finishReason;
    if (contentTypes.includes(value?.contentType)) fields.contentType = value.contentType;
    if (value?.reason === 'http_400' && badRequestKinds.has(value.badRequestKind)) fields.badRequestKind = value.badRequestKind;
    for (const key of ['contentLength', 'completionTokens', 'reasoningTokenCount']) {
        if (isCount(value?.[key])) fields[key] = value[key];
    }
    return fields;
}

function classifyContent(message) {
    if (message?.refusal) return 'refusal';
    const content = message?.content;
    if (content != null && typeof content !== 'string') return 'non_string';
    if (content) return content.trim() ? 'text' : 'whitespace';
    if (message?.reasoning_content || message?.reasoning
        || (Array.isArray(message?.reasoning_details) && message.reasoning_details.length)) return 'reasoning_only';
    return content === undefined ? 'missing' : 'empty';
}

export function collectAiResponseDiagnostics(fields, choice, message, usage) {
    // Compatibility endpoints can use native stop names even in a choices envelope.
    let finish = choice?.finish_reason;
    if (finish === 'max_tokens') finish = 'length';
    if (finish === 'tool_use') finish = 'tool_calls';
    if (finish === 'refusal') {
        finish = 'content_filter';
        fields.contentType = 'refusal';
    }
    if (finish != null && (!fields.finishReason || fields.finishReason === 'stop' || fields.finishReason === 'unknown')) {
        fields.finishReason = finishReasons.has(finish) ? finish : 'unknown';
    }
    const type = classifyContent(message);
    if (contentTypes.indexOf(type) > contentTypes.indexOf(fields.contentType)) fields.contentType = type;
    if (typeof message?.content === 'string') fields.contentLength = (fields.contentLength ?? 0) + message.content.length;
    if (isCount(usage?.completion_tokens)) fields.completionTokens = usage.completion_tokens;
    const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
    if (isCount(reasoning)) fields.reasoningTokenCount = reasoning;
}
