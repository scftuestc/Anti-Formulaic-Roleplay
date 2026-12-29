/** Owns SillyTavern generation/message/chat lifecycle routing and composition of host lifecycle side effects. Actual Program, AI, Diff, DOM, and persistence semantics remain in their subsystem owners. */
import { getAppContext } from './appContext.js';
import { streamingRuntimeState } from './streamingState.js';
import { applyCharacterPresetBinding } from '../presets/application.js';
import { performGlobalChatMaintenance } from '../chat/cleanse.js';
import { diffRuntimeState, refreshDiffViewer, resetDiffRuntimeState } from '../diff/state.js';
import { deleteMessageDiffSwipe } from '../diff/messageMeta.js';
import { queueIncrementalChatSave, flushIncrementalChatSave, resetIncrementalChatSaveState } from '../chat/persistence.js';
import { getCurrentCharacterContext, getCurrentChatIdentity } from './context.js';
import { getMvuIntegrationSignal } from '../integrations/mvu.js';
import {
    getActiveAiRewriteBranchKeyForMessage, handleAiRewriteGenerationStarted, hasInvalidAiRewriteTarget,
    isLiveAiRewriteTargetMessage, recordAiRewriteRuntimeDebug, resetAiRewriteRuntimeState,
} from '../aiRewrite/index.js';
import { finalizeGenerationMessage, onMessageEdited, onMessageReceived, projectDiffButtonFromPayload } from './messageEvents.js';
import { classifyHostGenerationStart, generationLifecycle } from './generationLifecycle.js';
import { handleStreamingToken, injectDiffButtonsStreamingSafe, resetStreamingProcessorInstallFailureState } from './streaming.js';
import { initDomObserver } from '../dom/observer.js';
import { scheduleDiffReinjectionAfterGeneration } from '../diff/bottomEntryPlacement.js';
import { injectDiffButtons } from '../diff/view.js';
import { clearPendingShujukuRewrite } from '../shujuku/realtime.js';
import { logger } from '../log.js';

export function initRealtimeInterceptor() {
    generationLifecycle.configure({
        getCurrentChatId: getCurrentChatIdentity,
        getCurrentChat: () => getAppContext().chat,
        onLog: (stage, details) => recordAiRewriteRuntimeDebug(stage, details),
    });
    initDomObserver({
        injectDiffButtons: injectDiffButtonsStreamingSafe,
    });
}

// A second Swipe deletion listener would shift the same branch history twice.
const boundEventSources = new WeakSet();

function cancelAutomaticGeneration(reason) {
    generationLifecycle.cancelActive(reason);
    resetAiRewriteRuntimeState(reason);
}

function scheduleTrackedDiffReinjection() {
    if (generationLifecycle.getActive()?.generationId) scheduleDiffReinjectionAfterGeneration(injectDiffButtons);
}

function onGenerationStarted(type, options, dryRun, updateMessageReceivedOrder) {
    const generationStart = classifyHostGenerationStart(type, options, dryRun);
    const { chat } = getAppContext();
    const tail = Array.isArray(chat) && chat.length > 0 ? chat[chat.length - 1] : null;
    const diagnostic = {
        mode: generationStart.mode,
        dryRun: dryRun === true,
        chatId: getCurrentChatIdentity(),
        chatLength: Array.isArray(chat) ? chat.length : null,
        tailRole: tail?.is_user === true ? 'user' : (tail ? 'assistant' : 'empty'),
        tailSwipeId: Number.isInteger(tail?.swipe_id) ? tail.swipe_id : null,
        tailSwipeCount: Array.isArray(tail?.swipes) ? tail.swipes.length : null,
        automaticTrigger: options?.automatic_trigger === true,
    };
    if (!generationStart.track) {
        recordAiRewriteRuntimeDebug('generation-start-ignored', {
            ...diagnostic,
            reason: generationStart.reason,
        });
        return;
    }
    // Character scripts may activate reactively; move the listener only on a priority transition.
    updateMessageReceivedOrder();
    recordAiRewriteRuntimeDebug('generation-start-observed', diagnostic);
    const session = generationLifecycle.startGeneration({
        chatId: getCurrentChatIdentity(),
        chat,
        mode: generationStart.mode,
    });
    streamingRuntimeState.isStreamingGeneration = true;
    resetStreamingProcessorInstallFailureState();
    scheduleTrackedDiffReinjection();
    handleAiRewriteGenerationStarted(session);
}

function onGenerationEnded(postOperationChatLength) {
    streamingRuntimeState.isStreamingGeneration = false;
    recordAiRewriteRuntimeDebug('generation-ended-observed', {
        postOperationChatLength: Number.isInteger(postOperationChatLength) ? postOperationChatLength : null,
        generationId: generationLifecycle.getActive()?.generationId || '',
    });
    scheduleTrackedDiffReinjection();
}

function onGenerationStopped(stoppedGenerationId) {
    const isPluginBackgroundRequest = /^veridis-(?:ai-rewrite|deep-clean)-/u.test(String(stoppedGenerationId || ''));
    if (isPluginBackgroundRequest) {
        recordAiRewriteRuntimeDebug('plugin-background-generation-stopped', {
            stoppedGenerationId: String(stoppedGenerationId),
            generationId: generationLifecycle.getActive()?.generationId || '',
        });
        return;
    }
    streamingRuntimeState.isStreamingGeneration = false;
    recordAiRewriteRuntimeDebug('generation-stopped-observed', {
        generationId: generationLifecycle.getActive()?.generationId || '',
    });
    scheduleTrackedDiffReinjection();
}

function onMessageSwiped(messageId) {
    const index = Number.isInteger(messageId) && messageId >= 0 ? messageId : -1;
    if (index < 0) return;
    const { chat } = getAppContext();
    const msg = Array.isArray(chat) ? chat[index] : null;
    const activeSession = generationLifecycle.getActive();
    const isGenerationTarget = activeSession?.messageRef === msg;
    if (isGenerationTarget || isLiveAiRewriteTargetMessage(msg)) {
        cancelAutomaticGeneration('target-message-swiped');
    } else if (activeSession) {
        recordAiRewriteRuntimeDebug('message-swipe-ignored', {
            generationId: activeSession.generationId,
            index,
            reason: activeSession.messageRef ? 'other-message-swiped' : 'generation-target-not-bound',
        });
    }

    // Swipe navigation precedes any new generation; receipt/streaming owns finalization.
    projectDiffButtonFromPayload(index);
    refreshDiffViewer(index);
}

function onSwipeDeleted(payload) {
    const messageId = Number.isInteger(payload?.messageId) && payload.messageId >= 0 ? payload.messageId : -1;
    const deletedSwipeIndex = Number.isInteger(payload?.swipeId) && payload.swipeId >= 0 ? payload.swipeId : -1;
    const { chat } = getAppContext();
    const msg = Number.isInteger(messageId) && messageId >= 0 && Array.isArray(chat) ? chat[messageId] : null;
    if (!msg || !Number.isInteger(deletedSwipeIndex) || deletedSwipeIndex < 0) return;

    const activeBranchKey = getActiveAiRewriteBranchKeyForMessage(msg);
    const branchMatch = /^swipe:(\d+)$/.exec(activeBranchKey);
    const activeBranchIndex = branchMatch ? Number(branchMatch[1]) : -1;
    const invalidatesActiveBranch = activeBranchIndex >= 0 && deletedSwipeIndex <= activeBranchIndex;
    if (invalidatesActiveBranch) cancelAutomaticGeneration('target-swipe-structure-changed');
    if (deleteMessageDiffSwipe(msg, deletedSwipeIndex)) queueIncrementalChatSave();
    if (diffRuntimeState.currentMessage === msg) resetDiffRuntimeState();
}

function onMessageDeleted(postDeleteChatLength) {
    const { chat } = getAppContext();
    const activeSession = generationLifecycle.getActive();
    const boundMessageRef = activeSession?.messageRef || null;
    const reconciliation = generationLifecycle.reconcileMessageDeletion({
        chatId: getCurrentChatIdentity(),
        chat,
    });

    const invalidAiRewriteTarget = hasInvalidAiRewriteTarget(chat);
    recordAiRewriteRuntimeDebug('message-deleted-observed', {
        postDeleteChatLength: Number.isInteger(postDeleteChatLength) ? postDeleteChatLength : null,
        chatId: getCurrentChatIdentity(),
        chatLength: Array.isArray(chat) ? chat.length : null,
        generationId: activeSession?.generationId || '',
        mode: activeSession?.mode || '',
        targetBound: Boolean(boundMessageRef),
        messageId: reconciliation.messageId,
        outcome: reconciliation.cancel || invalidAiRewriteTarget
            ? 'target-invalidated'
            : reconciliation.reason,
    });
    if (reconciliation.cancel || invalidAiRewriteTarget) {
        cancelAutomaticGeneration(reconciliation.cancel ? reconciliation.reason : 'target-message-structure-changed');
    }
    refreshDiffViewer();
}

export function bindHostLifecycleEvents() {
    const { eventSource, event_types } = getAppContext();
    if (boundEventSources.has(eventSource)) return;
    let messageReceivedHasMvuPriority = false;
    let currentCharacter = getCurrentCharacterContext();
    const updateMessageReceivedOrder = () => {
        if (!event_types.MESSAGE_RECEIVED) return;
        const needsMvuPriority = getMvuIntegrationSignal() === 'detected';
        if (needsMvuPriority === messageReceivedHasMvuPriority) return;
        if (needsMvuPriority) eventSource.makeFirst(event_types.MESSAGE_RECEIVED, onMessageReceived);
        else eventSource.makeLast(event_types.MESSAGE_RECEIVED, onMessageReceived);
        messageReceivedHasMvuPriority = needsMvuPriority;
    };

    // The host may render/rebuild the toolbar after MESSAGE_RECEIVED. This is
    // display-only: never re-run finalization or emit another message event.
    if (event_types.CHARACTER_MESSAGE_RENDERED) {
        eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, projectDiffButtonFromPayload);
    }
    if (event_types.MESSAGE_EDITED) eventSource.on(event_types.MESSAGE_EDITED, onMessageEdited);
    if (event_types.GENERATION_STARTED) {
        eventSource.on(event_types.GENERATION_STARTED, (type, options, dryRun) => {
            onGenerationStarted(type, options, dryRun, updateMessageReceivedOrder);
        });
    }
    if (event_types.STREAM_TOKEN_RECEIVED) {
        const onStreamTokenReceived = () => {
            // A start excluded from automatic tracking can still produce host stream tokens.
            streamingRuntimeState.isStreamingGeneration = true;
            handleStreamingToken(finalizeGenerationMessage);
        };
        if (typeof eventSource.makeFirst === 'function') eventSource.makeFirst(event_types.STREAM_TOKEN_RECEIVED, onStreamTokenReceived);
        else eventSource.on(event_types.STREAM_TOKEN_RECEIVED, onStreamTokenReceived);
    }
    if (event_types.GENERATION_ENDED) eventSource.on(event_types.GENERATION_ENDED, onGenerationEnded);
    if (event_types.GENERATION_STOPPED) eventSource.on(event_types.GENERATION_STOPPED, onGenerationStopped);
    if (event_types.MESSAGE_RECEIVED) eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);
    if (event_types.MESSAGE_SWIPED) eventSource.on(event_types.MESSAGE_SWIPED, onMessageSwiped);
    if (event_types.MESSAGE_SWIPE_DELETED) eventSource.on(event_types.MESSAGE_SWIPE_DELETED, onSwipeDeleted);
    if (event_types.MESSAGE_DELETED) eventSource.on(event_types.MESSAGE_DELETED, onMessageDeleted);
    if (event_types.PRESET_CHANGED) {
        eventSource.on(event_types.PRESET_CHANGED, (payload) => {
            if (payload && payload.apiId && payload.apiId !== 'openai') return;
            void applyCharacterPresetBinding(true)
                .catch((error) => logger.warn('自动应用预设绑定失败', error));
        });
    }
    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => {
            const nextCharacter = getCurrentCharacterContext();
            if (nextCharacter.key !== currentCharacter.key || nextCharacter.name !== currentCharacter.name) {
                currentCharacter = nextCharacter;
                updateMessageReceivedOrder();
            }
            cancelAutomaticGeneration('chat-changed');
            clearPendingShujukuRewrite();
            resetDiffRuntimeState();
            resetStreamingProcessorInstallFailureState();
            resetIncrementalChatSaveState();
            void applyCharacterPresetBinding(true)
                .catch((error) => logger.warn('切换聊天后应用预设绑定失败', error))
                .then(() => {
                    try {
                        performGlobalChatMaintenance();
                    } catch (error) {
                        logger.warn('切换聊天后维护失败', error);
                    }
                });
        });
    }

    window.addEventListener('pagehide', () => {
        void flushIncrementalChatSave();
    });

    window.addEventListener('beforeunload', () => {
        cancelAutomaticGeneration('page-unload');
        void flushIncrementalChatSave();
    }, { once: true });

    boundEventSources.add(eventSource);
}
