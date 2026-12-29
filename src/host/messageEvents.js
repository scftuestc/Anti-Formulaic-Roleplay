/** Owns host message receipts, finalization decisions and edit invalidation. */
import { getAppContext } from './appContext.js';
import { streamingRuntimeState } from './streamingState.js';
import { generationLifecycle } from './generationLifecycle.js';
import { getCurrentChatIdentity } from './context.js';
import { injectDiffButtonsStreamingSafe } from './streaming.js';
import { performIncrementalCleanse, getMessageIndexFromEvent } from '../chat/cleanse.js';
import { clearMessageDisplayText, getMessageDiffBranchKey, setCurrentSwipeText, syncCurrentSwipeExtra } from '../chat/messageBranch.js';
import { refreshMessageDisplay } from '../chat/display.js';
import { refreshDiffViewer } from '../diff/state.js';
import { isTrackableDiffMessage } from '../diff/tracking.js';
import { clearMessageDiffMeta, isMessageDiffReverted } from '../diff/messageMeta.js';
import {
    discardAutomaticAiRewriteTask, markAiRewriteFinalCleanseReady, markAiRewriteTargetEdited,
    recordAiRewriteRuntimeDebug, validateAiRewriteMessageTarget,
} from '../aiRewrite/index.js';
import { markLatestMessageShujukuRewritePending } from '../shujuku/realtime.js';

export function projectDiffButtonFromPayload(payload) {
    const { chat } = getAppContext();
    const index = getMessageIndexFromEvent(payload);
    if (index < 0 || !Array.isArray(chat) || !isTrackableDiffMessage(chat[index])) return;
    injectDiffButtonsStreamingSafe([index]);
}

function runFinalProgramCleanse(payload) {
    const { chatId, generationId, messageId } = payload;
    const result = performIncrementalCleanse(payload, {
        diffSourceMes: getAppContext().chat?.[messageId]?.mes,
    });
    if (result?.dataChanged && result.messageTextChanged) {
        const acknowledgement = generationLifecycle.acknowledgeInternalMessageMutation(generationId, {
            chatId,
            chat: getAppContext().chat,
            messageId: result.index,
            messageRef: result.messageRef,
            beforeText: result.beforeText,
            afterText: result.afterText,
            source: 'direct-final-cleanse',
        });
        if (!acknowledgement.ok) {
            recordAiRewriteRuntimeDebug('internal-message-mutation-rejected', {
                generationId, chatId, index: result.index, reason: acknowledgement.reason,
            }, 'warn');
        }
    }
    generationLifecycle.clearStreamingProgram(generationId);
}

export function finalizeGenerationMessage(messageId, source, generationId = '') {
    const { chat } = getAppContext();
    const resolution = generationLifecycle.bindMessage(messageId, {
        generationId,
        chatId: getCurrentChatIdentity(),
        chat,
        source,
    });
    if (!resolution.ok) {
        recordAiRewriteRuntimeDebug('payload-rejected', {
            source,
            reason: resolution.reason,
            generationId: generationLifecycle.getActive()?.generationId || '',
        }, 'warn');
        return;
    }
    streamingRuntimeState.isStreamingGeneration = false;

    // MESSAGE_RECEIVED can turn main or an empty slot into a logical Swipe branch.
    const editBranch = getMessageDiffBranchKey(resolution.message);
    if (!generationLifecycle.markFinalSource(resolution.generationId, source)) {
        recordAiRewriteRuntimeDebug('finalization-deduped', {
            generationId: resolution.generationId,
            index: resolution.messageIndex,
            source,
            phase: generationLifecycle.getSession(resolution.generationId)?.phase || '',
        });
        return;
    }
    const stablePayload = {
        automatic: true,
        generationId: resolution.generationId,
        chatId: resolution.chatId,
        messageId: resolution.messageIndex,
        source,
    };
    const target = validateAiRewriteMessageTarget(stablePayload, editBranch);
    if (!target.ok) {
        recordAiRewriteRuntimeDebug('message-target-rejected', {
            generationId: resolution.generationId,
            chatId: resolution.chatId,
            reason: target.reason,
        }, 'warn');
        discardAutomaticAiRewriteTask(stablePayload, target.reason);
        return;
    }
    // Host continuation may reuse a branch; its new Original supersedes prior stages.
    if (!isMessageDiffReverted(resolution.message)) clearMessageDiffMeta(resolution.message);
    refreshDiffViewer(resolution.messageIndex);
    projectDiffButtonFromPayload(stablePayload);
    const aiOwnsFinalCommit = markAiRewriteFinalCleanseReady(stablePayload);
    if (!aiOwnsFinalCommit) {
        runFinalProgramCleanse(stablePayload);
        return;
    }

    markLatestMessageShujukuRewritePending(resolution.messageIndex, 'ai-finalization');
    recordAiRewriteRuntimeDebug('final-cleanse-deferred-to-ai', {
        generationId: resolution.generationId,
        index: resolution.messageIndex,
        phase: 'direct',
    });
}

export function onMessageReceived(messageId, hostGenerationType) {
    const { chat } = getAppContext();
    const messageRef = Number.isInteger(messageId) && Array.isArray(chat) ? chat[messageId] : null;
    const streamingReceipt = generationLifecycle.consumeStreamingHostReceipt(messageId, messageRef);
    const activeSession = generationLifecycle.getActive();
    recordAiRewriteRuntimeDebug('message-received-observed', {
        messageId: Number.isInteger(messageId) ? messageId : null,
        hostGenerationType: String(hostGenerationType || ''),
        generationId: activeSession?.generationId || '',
        mode: activeSession?.mode || '',
        chatLength: Array.isArray(chat) ? chat.length : null,
    });
    finalizeGenerationMessage(messageId, 'message-received', streamingReceipt?.generationId || '');
}

export function onMessageEdited(payload) {
    const { chat } = getAppContext();
    const index = getMessageIndexFromEvent(payload);
    const msg = Number.isInteger(index) && index >= 0 && Array.isArray(chat) ? chat[index] : null;
    if (!isTrackableDiffMessage(msg) || typeof msg.mes !== 'string') return;

    markAiRewriteTargetEdited(index, getMessageDiffBranchKey(msg));
    const displayTextRemoved = clearMessageDisplayText(msg);
    setCurrentSwipeText(msg, msg.mes);
    if (displayTextRemoved) {
        syncCurrentSwipeExtra(msg);
        refreshMessageDisplay(index);
    }

    const session = generationLifecycle.getActive();
    if (session?.messageId === index) generationLifecycle.clearStreamingProgram(session.generationId);

    refreshDiffViewer(index);
    injectDiffButtonsStreamingSafe([index]);
}
