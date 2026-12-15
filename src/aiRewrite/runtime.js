import { getAppContext } from '../host/appContext.js';
import { streamingRuntimeState } from '../host/streamingState.js';
import { aiRewriteState } from './state.js';
import { logger } from '../log.js';
import { getMessageDiffBranchKey } from '../chat/messageBranch.js';
import { getCurrentChatIdentity } from '../host/context.js';
import { generationLifecycle } from '../host/generationLifecycle.js';
import { getAiRewriteTransport } from './generation.js';
import { cancelActiveAiRewriteRequest, executeAiRewriteRequests, getActiveAiRewriteRequestTask, getAiRetryCount } from './execution.js';
import { recordAiRewriteDebug } from './debug.js';
import {
    getAiSettings,
    getAiRewriteMessageId,
    isSameAiRewriteTask,
    validateAutomaticAiRewriteContent,
} from './task.js';
import {
    applyAiProgramFallback,
    clearPendingAiRewrite,
    failAiRewriteRequest,
    finishAiRewriteRequest,
    resetAiRewriteFinalization,
    resolveAiRewriteFinalCleanse,
} from './finalization.js';
import { groupRewriteItemsByPrompt, normalizeLimit } from './planning.js';
import { extractCurrentAiRewriteScope, escapeRegExp, getAiXmlScopeTag } from './matching.js';
import {
    clearAiRewriteStatusToast,
    hasAiRewriteStatusToast,
    notifyAiRewriteStatus,
    resetAiRewriteDismissal,
    showAiRewriteProgress,
} from './status.js';
import { buildAiRewriteTaskCheck } from './targets.js';

export { markAiRewriteTargetEdited } from './task.js';
export {
    buildAiRewriteTaskCheck,
    getActiveAiRewriteBranchKeyForMessage,
    hasInvalidAiRewriteTarget,
    isLiveAiRewriteTargetMessage,
    validateAiRewriteMessageTarget,
} from './targets.js';

// Owns normal-message scheduling, streaming readiness, deduplication and cancellation.

const streamingXmlTailLookbackChars = 64;
const streamingXmlScanByMessageId = new Map();

function terminateAiRewriteTask(targetTask) {
    const activeTask = getActiveAiRewriteRequestTask();
    clearPendingAiRewrite(targetTask);
    if (targetTask?.automatic === true) {
        if (aiRewriteState.scheduledRun?.generationId === targetTask.generationId) {
            cancelScheduledAiRewriteTask('user-terminated');
        } else {
            generationLifecycle.markRequestTerminated(targetTask.generationId, 'cancelled', 'user-terminated');
        }
    }
    recordAiRewriteDebug('terminate-requested', {
        generationId: targetTask?.generationId || '',
        index: Number.isInteger(targetTask?.index) ? targetTask.index : null,
        hasActiveController: !!activeTask,
    }, 'warn');
    if (isSameAiRewriteTask(activeTask, targetTask)) {
        cancelActiveAiRewriteRequest('user-terminated');
    }
}

function notifyAiRewriteProgress(task, ...progress) {
    showAiRewriteProgress(task, terminateAiRewriteTask, ...progress);
}

export function markAiRewriteFinalCleanseReady(payload) {
    return resolveAiRewriteFinalCleanse(payload, scheduleAiRewriteForMessage);
}

function clearScheduledRun() {
    const scheduled = aiRewriteState.scheduledRun;
    if (!scheduled) return null;
    aiRewriteState.scheduledRun = null;
    clearTimeout(scheduled.timer);
    return scheduled;
}

function cancelScheduledAiRewriteTask(reason) {
    const scheduled = clearScheduledRun();
    if (!scheduled?.generationId) return;
    generationLifecycle.markRequestTerminated(scheduled.generationId, 'cancelled', reason);
    if (scheduled.task && (reason === 'user-terminated' || reason === 'cancelled')) {
        finishAiRewriteRequest(scheduled.task, { cancelled: true, cancelReason: reason });
    }
}

export function cancelAiRewriteTask(reason = 'cancelled') {
    cancelScheduledAiRewriteTask(reason);
    cancelActiveAiRewriteRequest(reason);
}

export function discardAutomaticAiRewriteTask(payload, reason, state = 'stale') {
    const generationId = String(payload?.generationId || '');
    const session = generationLifecycle.getSession(generationId);
    if (aiRewriteState.scheduledRun?.generationId === generationId) clearScheduledRun();
    clearPendingAiRewrite({ automatic: true, generationId });
    if (aiRewriteState.runningTask?.generationId === generationId) aiRewriteState.runningTask = null;
    if (getActiveAiRewriteRequestTask()?.generationId === generationId) cancelActiveAiRewriteRequest(reason);
    generationLifecycle.markRequestTerminated(generationId, state, reason);
    if (generationLifecycle.getSession(generationId) === session && session) {
        session.contentIdentity = null;
        generationLifecycle.clearStreamingProgram(generationId);
    }
    clearAiRewriteStatusToast(reason, generationId);
    recordAiRewriteDebug('task-cancelled', {
        generationId,
        chatId: String(payload?.chatId || session?.chatId || ''),
        messageId: Number.isInteger(session?.messageId) ? session.messageId : null,
        requestState: generationLifecycle.getSession(generationId)?.requestState || state,
        reason: String(reason || state),
        source: String(payload?.source || ''),
    }, 'warn');
}

export function handleAiRewriteGenerationStarted(session = null) {
    streamingXmlScanByMessageId.clear();
    const state = aiRewriteState;
    const activeTask = getActiveAiRewriteRequestTask();
    if (activeTask) {
        recordAiRewriteDebug('generation-started-cancelled-active', {
            previousGenerationId: activeTask.generationId || '',
            reason: 'superseded-by-new-generation',
            generationId: session?.generationId || '',
        });
    }
    clearAiRewriteStatusToast('superseded-by-new-generation');
    resetAiRewriteDismissal();
    state.editedMessageKeys.clear();
    cancelAiRewriteTask('generation-started');
    clearPendingAiRewrite();
    state.runningTask = null;
}

export function resetAiRewriteRuntimeState(reason = 'reset') {
    cancelAiRewriteTask(reason);
    clearAiRewriteStatusToast();
    const state = aiRewriteState;
    resetAiRewriteDismissal();
    streamingXmlScanByMessageId.clear();
    state.runningTask = null;
    state.editedMessageKeys.clear();
    resetAiRewriteFinalization();
    const session = generationLifecycle.getActive();
    if (session) session.contentIdentity = null;
}

function notifyAiRewriteNotSent(taskCheckOrReason) {
    const taskCheck = taskCheckOrReason && typeof taskCheckOrReason === 'object'
        ? taskCheckOrReason
        : null;
    if (taskCheck?.fallbackTask) {
        const fallbackResult = applyAiProgramFallback(taskCheck.fallbackTask, taskCheck.fallbackCode || 'not-sent');
        if (fallbackResult.applied) return;
    }

    const message = String(taskCheck?.reason || taskCheckOrReason || '未满足发送条件');
    recordAiRewriteDebug('not-sent', { reason: message }, hasAiRewriteStatusToast() ? 'warn' : 'info');
    if (!hasAiRewriteStatusToast()) {
        logger.info(`AI 改写未发送：${message}`);
        return;
    }
    logger.warn(`AI 改写未发送：${message}`);
    clearAiRewriteStatusToast();
}

function notifyAiRewriteReadyForMessage(payload) {
    if (streamingRuntimeState.isStreamingGeneration !== true) return;
    const { task } = buildAiRewriteTaskCheck(payload);
    if (!task) return;

    const rewriteState = aiRewriteState;
    const requestState = generationLifecycle.getSession(task.generationId)?.requestState || '';
    if (isSameAiRewriteTask(rewriteState.runningTask, task) || requestState !== 'idle') return;

    recordAiRewriteDebug('task-built', {
        generationId: task.generationId,
        chatId: task.chatId,
        messageId: task.index,
        source: task.scheduleSource,
    });
    recordAiRewriteDebug('xml-ready-request', {
        generationId: task.generationId,
        index: task.index,
        matchedAiRuleCount: task.matchedAiRuleCount,
        rawAiMatchCount: task.rawAiMatchCount,
        sentenceTargetCount: task.items.length,
        itemLengths: task.items.map(item => item.text.length),
    });
    recordAiRewriteDebug('popup-preparing', {
        generationId: task.generationId,
        messageId: task.index,
    });
    const groupCount = Math.max(1, groupRewriteItemsByPrompt(task.items, task.aiSettings).length);
    notifyAiRewriteProgress(task, 1, groupCount);
    scheduleAiRewriteForMessage(payload, { delayMs: 0, preparedTask: task });
}

export function maybeNotifyAiRewriteReadyFromStreamingText(messageId, text, lifecycle = {}) {
    const index = Number(messageId);
    if (!Number.isInteger(index) || index < 0) return;
    const sourceText = typeof text === 'string' ? text : String(text ?? '');
    if (!sourceText) return;

    const { chat } = getAppContext();
    const resolution = generationLifecycle.bindMessage(index, {
        generationId: lifecycle.generationId,
        chatId: lifecycle.chatId || getCurrentChatIdentity(),
        chat,
        source: lifecycle.source || 'streaming',
    });
    if (!resolution.ok) {
        recordAiRewriteDebug('payload-rejected', {
            source: 'streaming',
            index,
            reason: resolution.reason,
        }, 'warn');
        return;
    }

    const aiSettings = getAiSettings();
    if (aiSettings.enabled !== true) return;
    const { wholeMessage, tagName } = getAiXmlScopeTag(aiSettings);
    if (wholeMessage) return;
    const scanKey = `${index}:${tagName}`;
    const scanState = streamingXmlScanByMessageId.get(scanKey) || {
        checkedLength: 0,
        closeObserved: false,
        closedSeen: false,
    };
    if (scanState.closedSeen === true) return;

    const previousLength = Number(scanState.checkedLength) || 0;
    const stablePreviousLength = sourceText.length < previousLength ? 0 : previousLength;
    const scanStart = Math.max(0, stablePreviousLength - streamingXmlTailLookbackChars);
    const scanText = sourceText.slice(scanStart);
    scanState.checkedLength = sourceText.length;

    const endTagRegex = new RegExp(`<\\s*/\\s*${escapeRegExp(tagName)}\\s*>`, 'iu');
    if (endTagRegex.test(scanText)) scanState.closeObserved = true;
    if (scanState.closeObserved !== true) {
        streamingXmlScanByMessageId.set(scanKey, scanState);
        return;
    }
    if (lifecycle.hostCommitted !== true) {
        streamingXmlScanByMessageId.set(scanKey, scanState);
        return;
    }

    const committedText = typeof resolution.message?.mes === 'string'
        ? resolution.message.mes
        : '';
    const committedScope = extractCurrentAiRewriteScope(committedText, aiSettings);
    if (!committedScope.ok) {
        streamingXmlScanByMessageId.set(scanKey, scanState);
        return;
    }

    scanState.closedSeen = true;
    streamingXmlScanByMessageId.set(scanKey, scanState);
    recordAiRewriteDebug('streaming-xml-end-detected', {
        index,
        xmlTag: tagName,
        sourceLength: sourceText.length,
        committedSourceLength: committedText.length,
        scanStart,
    });
    const frozenSnapshot = committedScope.text;
    notifyAiRewriteReadyForMessage({
        automatic: true,
        generationId: resolution.generationId,
        chatId: resolution.chatId,
        messageId: index,
        snapshotText: frozenSnapshot,
        streamingSnapshot: true,
        source: 'streaming',
    });
}

async function runAiRewriteForMessage(payload, options = {}) {
    if (payload?.automatic === true && options.claimRequest === true) {
        const claim = generationLifecycle.claimRequest(payload.generationId, payload.source || 'automatic');
        if (!claim.ok) {
            recordAiRewriteDebug('task-deduped', {
                generationId: String(payload.generationId || ''),
                chatId: String(payload.chatId || ''),
                index: getAiRewriteMessageId(payload),
                source: String(payload.source || ''),
                reason: claim.reason,
            });
            return { status: 'deduped', reason: claim.reason };
        }
    }
    const waitForFinalCleanse = typeof options.waitForFinalCleanse === 'boolean'
        ? options.waitForFinalCleanse
        : streamingRuntimeState.isStreamingGeneration === true || payload?.streamingSnapshot === true;
    if (waitForFinalCleanse === true) {
        logger.info('AI 改写在 XML 闭合后提前请求，返回后等待最终原文就绪再写回');
    }
    const taskCheck = options.preparedTask
        ? { task: options.preparedTask, reason: '' }
        : buildAiRewriteTaskCheck(payload, {
            logTask: true,
            manual: options.manual === true,
        });
    const readyTask = taskCheck.task;
    if (!readyTask) {
        if (payload?.automatic === true) generationLifecycle.markRequestFailed(payload.generationId, taskCheck.reason || 'task-not-ready');
        notifyAiRewriteNotSent(taskCheck);
        return;
    }
    const { aiSettings, index, messageRef: msg, items } = readyTask;
    const rewriteState = aiRewriteState;
    if (isSameAiRewriteTask(rewriteState.runningTask, readyTask)) {
        recordAiRewriteDebug('run-skip', {
            generationId: readyTask.generationId || '',
            reason: 'already-pending',
        });
        return;
    }

    if (readyTask.automatic === true && !generationLifecycle.markRequestRunning(readyTask.generationId)) {
        recordAiRewriteDebug('run-skip', {
            generationId: readyTask.generationId,
            index: readyTask.index,
            reason: 'generation-request-not-scheduled',
        }, 'warn');
        discardAutomaticAiRewriteTask(payload, 'generation-request-not-scheduled', 'failed');
        return;
    }

    const activeTask = getActiveAiRewriteRequestTask();
    if (activeTask && !isSameAiRewriteTask(activeTask, readyTask)) {
        cancelAiRewriteTask('superseded');
    }

    const startedAtMs = Date.now();
    const branchKey = getMessageDiffBranchKey(msg);
    recordAiRewriteDebug('run-start', {
        generationId: readyTask.generationId || '',
        index,
        branchKey,
        sentenceTargetCount: items.length,
        rawAiMatchCount: readyTask.rawAiMatchCount,
        matchedAiRuleCount: readyTask.matchedAiRuleCount,
        model: aiSettings.model,
        transport: getAiRewriteTransport(),
        maxRetries: getAiRetryCount(aiSettings),
        isStreaming: streamingRuntimeState.isStreamingGeneration === true,
        waitForFinalCleanse,
    });

    const task = {
        ...readyTask,
        branchKey,
        startedAtMs,
        waitForFinalCleanse,
        finalCleanseSequence: options.finalCleanseSequence ?? (Number(rewriteState.finalCleanseSequence) || 0),
    };
    rewriteState.runningTask = task;

    try {
        const result = await executeAiRewriteRequests(task, notifyAiRewriteProgress);
        return finishAiRewriteRequest(task, result);
    } catch (err) {
        return failAiRewriteRequest(task, err);
    } finally {
        if (rewriteState.runningTask === task) rewriteState.runningTask = null;
        resetAiRewriteDismissal(task);
    }
}

export function runAiRewriteForMessageNow(payload, options = {}) {
    return runAiRewriteForMessage(payload, {
        ...options,
        waitForFinalCleanse: false,
        claimRequest: payload?.automatic === true,
    });
}

export function scheduleAiRewriteForMessage(payload, options = {}) {
    const delay = normalizeLimit(options.delayMs, 0, 0, 10000);
    const finalCleanseSequence = Number(aiRewriteState.finalCleanseSequence) || 0;
    if (payload?.automatic === true) {
        const claim = generationLifecycle.claimRequest(payload.generationId, payload.source || (payload.streamingSnapshot ? 'streaming' : 'final'));
        if (!claim.ok) {
            recordAiRewriteDebug('task-deduped', {
                generationId: String(payload.generationId || ''),
                chatId: String(payload.chatId || ''),
                index: getAiRewriteMessageId(payload),
                source: String(payload.source || ''),
                reason: claim.reason,
            });
            if (!String(claim.reason || '').startsWith('request-')) {
                discardAutomaticAiRewriteTask(payload, `request-claim-${claim.reason}`, 'failed');
            }
            return false;
        }
        recordAiRewriteDebug('request-claimed', {
            generationId: String(payload.generationId || ''),
            chatId: String(payload.chatId || ''),
            messageId: getAiRewriteMessageId(payload),
            requestState: claim.session.requestState,
            source: String(payload.source || ''),
        });
    }
    const runScheduledTask = async () => {
        try {
            if (payload?.automatic === true) {
                const validation = validateAutomaticAiRewriteContent({
                    generationId: String(payload.generationId || ''),
                    chatId: String(payload.chatId || ''),
                    index: getAiRewriteMessageId(payload),
                    scheduleSource: String(payload.source || ''),
                }, { source: 'schedule-callback' });
                if (!validation.ok) {
                    recordAiRewriteDebug('run-skip', {
                        generationId: String(payload.generationId || ''),
                        reason: validation.reason,
                    }, 'warn');
                    discardAutomaticAiRewriteTask(payload, validation.reason, 'stale');
                    return;
                }
            }
            await runAiRewriteForMessage(payload, { ...options, finalCleanseSequence });
        } catch (error) {
            recordAiRewriteDebug('schedule-callback-failed', {
                generationId: String(payload?.generationId || ''),
                messageId: getAiRewriteMessageId(payload),
                reason: error?.message || 'schedule-callback-failed',
            }, 'error');
            if (payload?.automatic === true) {
                discardAutomaticAiRewriteTask(payload, error?.message || 'schedule-callback-failed', 'failed');
            } else {
                notifyAiRewriteStatus('error', 'AI 改写失败', error?.message || '请求未完成', { timeOut: 8000, extendedTimeOut: 16000 });
            }
        }
    };
    const timer = setTimeout(() => {
        if (aiRewriteState.scheduledRun?.timer === timer) aiRewriteState.scheduledRun = null;
        void runScheduledTask();
    }, delay);
    aiRewriteState.scheduledRun = {
        timer,
        task: options.preparedTask,
        generationId: payload?.automatic === true ? String(payload.generationId || '') : '',
    };
    return true;
}

export function requestManualAiRewriteForMessage(payload) {
    const taskCheck = buildAiRewriteTaskCheck(payload, { logTask: true, manual: true });
    const task = taskCheck.task;
    if (!task) {
        recordAiRewriteDebug('not-sent', { reason: taskCheck.reason || '未满足发送条件', manual: true }, 'warn');
        notifyAiRewriteStatus('error', 'AI 改写未发送', taskCheck.reason || '未满足发送条件');
        clearAiRewriteStatusToast();
        return false;
    }

    const rewriteState = aiRewriteState;
    if (isSameAiRewriteTask(rewriteState.runningTask, task)) {
        if (!hasAiRewriteStatusToast()) {
            notifyAiRewriteProgress(task, 1, Math.max(1, groupRewriteItemsByPrompt(task.items, task.aiSettings).length));
        }
        return false;
    }

    clearPendingAiRewrite(task);
    recordAiRewriteDebug('manual-request', {
        index: task.index,
        sentenceTargetCount: task.items.length,
        rawAiMatchCount: task.rawAiMatchCount,
        matchedAiRuleCount: task.matchedAiRuleCount,
    });
    runAiRewriteForMessage(payload, {
        waitForFinalCleanse: false,
        manual: true,
        preparedTask: task,
    }).catch((error) => {
        recordAiRewriteDebug('manual-run-failed', {
            index: task.index,
            reason: error?.message || 'request-failed',
        }, 'error');
        logger.error('手动 AI 改写失败', error);
        notifyAiRewriteStatus('error', 'AI 改写失败', error?.message || '请求未完成', { timeOut: 8000, extendedTimeOut: 16000 });
    });
    return true;
}
