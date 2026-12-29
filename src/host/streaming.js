// Owns processor hooks and visual Program previews. Final mutation belongs to cleanse/AI apply.
import { getAppContext } from './appContext.js';
import { streamingRuntimeState } from './streamingState.js';
import { renderStreamingProgram } from '../dom/streaming.js';
import { applyStreamingProgram } from '../rules/engine.js';
import { isTrackableDiffMessage } from '../diff/tracking.js';
import { injectDiffButtons } from '../diff/view.js';
import { generationLifecycle } from './generationLifecycle.js';
import { maybeNotifyAiRewriteReadyFromStreamingText, recordAiRewriteRuntimeDebug } from '../aiRewrite/index.js';

let streamingDiffInjectTimer = null;
let streamingPendingDiffIndices = [];
let streamProcessorInstallFailureLogged = false;

export function injectDiffButtonsStreamingSafe(indices = []) {
    if (streamingRuntimeState.isStreamingGeneration) {
        indices.forEach(i => { if (!streamingPendingDiffIndices.includes(i)) streamingPendingDiffIndices.push(i); });
        if (streamingDiffInjectTimer) return;
        streamingDiffInjectTimer = setTimeout(() => {
            streamingDiffInjectTimer = null;
            const pending = [...streamingPendingDiffIndices];
            streamingPendingDiffIndices = [];
            if (pending.length > 0) injectDiffButtons(pending);
        }, 100);
    } else {
        if (indices.length > 0) injectDiffButtons(indices);
    }
}

export function resetStreamingProcessorInstallFailureState() {
    streamProcessorInstallFailureLogged = false;
}

function getCurrentStreamingProcessor() {
    const getter = getAppContext().getStreamingProcessor;
    return typeof getter === 'function' ? getter() : null;
}

function projectStreamingDiffButton(messageId) {
    const { chat } = getAppContext();
    const index = Number.isInteger(messageId) && messageId >= 0 ? messageId : -1;
    if (!Number.isInteger(index) || index < 0 || !Array.isArray(chat) || !isTrackableDiffMessage(chat[index])) return;
    injectDiffButtonsStreamingSafe([index]);
}

function createStreamingPreview(processor, session) {
    let pending = null;

    function cancel() {
        if (!pending) return;
        globalThis.cancelAnimationFrame?.(pending.id);
        pending = null;
    }

    function render(messageId, text) {
        const programText = applyStreamingProgram(text, session.streamingChoices);
        if (programText === text) return;
        renderStreamingProgram(messageId, programText);
        projectStreamingDiffButton(messageId);
    }

    function update(messageId, text, swipeId, intermediate) {
        if (intermediate || typeof globalThis.requestAnimationFrame !== 'function') {
            render(messageId, text);
            return;
        }
        if (pending) {
            pending.text = text;
            pending.swipeId = swipeId;
            return;
        }
        const frame = { text, swipeId };
        pending = frame;
        frame.id = globalThis.requestAnimationFrame(() => {
            if (pending !== frame) return;
            pending = null;
            if (!streamingRuntimeState.isStreamingGeneration || session.phase !== 'active'
                || getCurrentStreamingProcessor() !== processor) return;
            const target = generationLifecycle.validate(session.generationId, { chat: getAppContext().chat });
            if (!target.ok || target.message.swipe_id !== frame.swipeId || target.message.mes !== frame.text) return;
            render(messageId, frame.text);
        });
    }

    return { update, cancel };
}

function installStreamingProcessorProgram(finalizeCommittedMessage) {
    const processor = getCurrentStreamingProcessor();
    if (!processor || typeof processor.onProgressStreaming !== 'function') return false;
    if (processor.__blai_streaming_program) return true;

    const originalOnProgress = processor.onProgressStreaming;
    const originalFinalizeIntermediaryMessage = processor.finalizeIntermediaryMessage;
    const originalOnError = processor.onErrorStreaming;
    const originalMarkUIGenStopped = processor.markUIGenStopped;
    const processorSession = generationLifecycle.getActive();
    const preview = createStreamingPreview(processor, processorSession);
    const processorGenerationId = processorSession?.generationId || '';
    const processorChatId = processorSession?.chatId || '';
    // Luker also sends isFinal for truncated rounds. Only suppressEmit marks
    // auto-continue, while deferEmit is shared with the actual final round.
    let suppressFinal = false;
    processor.__blai_streaming_program = true;
    processor.finalizeIntermediaryMessage = async function(...args) {
        const messageId = args[0];
        const previous = suppressFinal;
        suppressFinal = args[2]?.suppressEmit === true;
        try {
            return await originalFinalizeIntermediaryMessage.apply(this, args);
        } finally {
            suppressFinal = previous;
            generationLifecycle.discardStreamingHostReceipt(processorGenerationId, messageId);
        }
    };
    processor.onErrorStreaming = function(...args) {
        preview.cancel();
        if (this.type !== 'swipe' && this.type !== 'impersonate' && this.type !== 'continue') {
            const errorMessageId = this.messageId;
            const { chat } = getAppContext();
            const errorMessageRef = Number.isInteger(errorMessageId) && Array.isArray(chat)
                ? chat[errorMessageId]
                : null;
            generationLifecycle.recordStreamingHostReceipt(
                processorGenerationId,
                errorMessageId,
                errorMessageRef,
            );
        }
        return originalOnError.apply(this, args);
    };
    processor.markUIGenStopped = function(...args) {
        const activeGenerationId = generationLifecycle.getActive()?.generationId || '';
        if (activeGenerationId && activeGenerationId !== processorGenerationId) {
            recordAiRewriteRuntimeDebug('stale-streaming-ui-end-skipped', {
                processorGenerationId,
                activeGenerationId,
            });
            return;
        }
        return originalMarkUIGenStopped.apply(this, args);
    };
    processor.onProgressStreaming = async function(messageId, text, isFinal) {
        const intermediate = isFinal === true && suppressFinal;
        const rawText = typeof text === 'string' ? text : String(text ?? '');
        const numericMessageId = Number.isInteger(messageId) && messageId >= 0 ? messageId : -1;

        if (isFinal === true) preview.cancel();
        const result = await originalOnProgress.call(this, messageId, rawText, isFinal);
        if (this.type !== 'impersonate' && numericMessageId >= 0) {
            const { chat } = getAppContext();
            const committedMessage = Array.isArray(chat) ? chat[numericMessageId] : null;
            const committedText = typeof committedMessage?.mes === 'string'
                ? committedMessage.mes
                : '';
            const resolution = generationLifecycle.bindMessage(numericMessageId, {
                generationId: processorGenerationId, chatId: processorChatId, chat, source: 'streaming-committed',
            });
            if (!resolution.ok) return result;
            // Both hosts already rendered the final text. An unchanged commit won't repaint it.
            if (isFinal === true && !intermediate) {
                processorSession.streamingChoices.length = 0;
            } else {
                preview.update(numericMessageId, committedText, committedMessage.swipe_id, intermediate);
                if (intermediate) return result;
            }
            if (committedText) {
                maybeNotifyAiRewriteReadyFromStreamingText(numericMessageId, committedText, {
                    generationId: processorGenerationId,
                    chatId: processorChatId,
                    source: 'streaming-committed',
                    hostCommitted: true,
                });
            }
            if (isFinal === true && typeof finalizeCommittedMessage === 'function') {
                await finalizeCommittedMessage(numericMessageId, 'streaming-committed-final', processorGenerationId);
                generationLifecycle.recordStreamingHostReceipt(
                    processorGenerationId,
                    numericMessageId,
                    committedMessage,
                );
            }
        }
        return result;
    };
    return true;
}

export function handleStreamingToken(finalizeCommittedMessage) {
    try {
        installStreamingProcessorProgram(finalizeCommittedMessage);
    } catch (error) {
        if (!streamProcessorInstallFailureLogged) {
            streamProcessorInstallFailureLogged = true;
            recordAiRewriteRuntimeDebug('streaming-processor-install-failed', {
                reason: error?.message || String(error || 'unknown'),
            }, 'warn');
        }
    }
}
