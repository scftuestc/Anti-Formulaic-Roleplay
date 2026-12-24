/** Owns native Gemini and Anthropic response decoding. Only visible text and safe counts leave this module. */
import { collectAiResponseDiagnostics } from './responseDiagnostics.js';

function geminiFinish(reason) {
    if (!reason || reason === 'FINISH_REASON_UNSPECIFIED') return;
    if (reason === 'STOP') return 'stop';
    if (reason === 'MAX_TOKENS') return 'length';
    if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT'].includes(reason)) {
        return 'content_filter';
    }
    if (['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL'].includes(reason)) return 'tool_calls';
    return 'aborted';
}

function claudeFinish(reason) {
    if (!reason) return;
    if (reason === 'end_turn' || reason === 'stop_sequence') return 'stop';
    if (reason === 'max_tokens' || reason === 'model_context_window_exceeded') return 'length';
    if (reason === 'tool_use') return 'tool_calls';
    if (reason === 'refusal') return 'content_filter';
    return 'aborted';
}

// Convert each block separately so a later text block cannot hide a tool call or malformed value.
function readParts(parts, diagnostics, gemini) {
    if (!Array.isArray(parts)) return '';
    let text = '';
    for (const part of parts) {
        if (gemini ? part?.thought === true : ['thinking', 'redacted_thinking', 'thinking_delta'].includes(part?.type)) {
            collectAiResponseDiagnostics(diagnostics, null, { reasoning: true });
            continue;
        }
        if (!gemini && part?.type === 'signature_delta') continue;
        const visible = gemini ? !part?.functionCall && !part?.inlineData : ['text', 'text_delta'].includes(part?.type);
        if (!visible || typeof part?.text !== 'string') {
            collectAiResponseDiagnostics(diagnostics, null, { content: [] });
            continue;
        }
        collectAiResponseDiagnostics(diagnostics, null, { content: part.text });
        text += part.text;
    }
    return text;
}

export function readGeminiResponsePart(data, diagnostics) {
    const candidate = Array.isArray(data?.candidates) && data.candidates.find(item => item && (item.index ?? 0) === 0);
    const blocked = data?.promptFeedback?.blockReason;
    const finish = blocked && blocked !== 'BLOCK_REASON_UNSPECIFIED' ? 'content_filter' : geminiFinish(candidate?.finishReason);
    const usage = data?.usageMetadata;
    collectAiResponseDiagnostics(diagnostics, { finish_reason: finish }, null, {
        completion_tokens: usage?.candidatesTokenCount,
        completion_tokens_details: { reasoning_tokens: usage?.thoughtsTokenCount },
    });
    return readParts(candidate?.content?.parts, diagnostics, true);
}

export function readClaudeResponsePart(data, diagnostics) {
    const stop = data?.type === 'message_delta' ? data.delta?.stop_reason : data?.stop_reason;
    const usage = data?.type === 'message_start' ? data.message?.usage : data?.usage;
    collectAiResponseDiagnostics(diagnostics, { finish_reason: claudeFinish(stop) },
        { refusal: stop === 'refusal' }, { completion_tokens: usage?.output_tokens });
    if (!diagnostics.streaming) return readParts(data?.content, diagnostics, false);
    if (data?.type === 'content_block_start') return readParts([data.content_block], diagnostics, false);
    if (data?.type === 'content_block_delta') return readParts([data.delta], diagnostics, false);
    return '';
}
