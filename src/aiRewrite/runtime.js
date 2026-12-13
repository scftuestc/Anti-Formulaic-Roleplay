import { getAppContext } from '../host/appContext.js';
import { streamingRuntimeState } from '../host/streamingState.js';
import { aiRewriteState } from './state.js';
import { logger } from '../log.js';
import { isAssistantMessage } from '../diff/tracking.js';
import { isMessageDiffReverted } from '../diff/messageMeta.js';
import { getMessageDiffBranchKey } from '../chat/messageBranch.js';
import { getCurrentChatIdentity } from '../host/context.js';
import { generationLifecycle } from '../host/generationLifecycle.js';
import { getAiRewriteTransport } from './generation.js';
import { cancelActiveAiRewriteRequest, executeAiRewriteRequests, getActiveAiRewriteRequestTask, getAiRetryCount } from './execution.js';
import { recordAiRewriteDebug } from './debug.js';
import {
    getAiSettings,
    getAiRewriteMessageKey,
    getAiRewriteMessageId,
    isSameAiRewriteTask,
    validateAiRewriteFinalization,
    getTaskFreshnessIssue,
    isTaskStillFresh,
    validateAutomaticAiRewriteContent,
} from './task.js';
import { applyAcceptedRewrites, applyProgramFallbackRewrites } from './apply.js';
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

// Owns normal-message scheduling, request orchestration and finalization.

const streamingXmlTailLookbackChars = 64;
const streamingXmlScanByMessageId = new Map();

function terminateAiRewriteTask(targetTask) {
    const rewriteState = aiRewriteState;
    const activeTask = getActiveAiRewriteRequestTask();
    if (isSameAiRewriteTask(rewriteState.pendingApply?.task, targetTask)) rewriteState.pendingApply = null;
    if (targetTask?.automatic === true) {
        generationLifecycle.markRequestTerminated(targetTask.generationId, 'cancelled', 'user-terminated');
    }
    recordAiRewriteDebug('terminate-requested', {
        generationId: targetTask?.generationId || '',
        index: Number.isInteger(targetTask?.index) ? targetTask.index : null,
        hasActiveController: !!activeTask,
    }, 'warn');
    if (isSameAiRewriteTask(activeTask, targetTask)) {
        cancelAiRewriteTask('user-terminated');
    }
}

function isLatestTrackableMessageIndex(index) {
    const { chat } = getAppContext();
    if (!Array.isArray(chat) || !Number.isInteger(index) || index < 0) return false;
    for (let i = chat.length - 1; i >= 0; i--) {
        if (!isAssistantMessage(chat[i])) continue;
        return i === index;
    }
    return false;
}

function notifyAiRewriteProgress(task, ...progress) {
    showAiRewriteProgress(task, terminateAiRewriteTask, ...progress);
}

function getTaskMessageKey(task) {
    return getAiRewriteMessageKey(task.index, task.branchKey);
}

function hasFinalCleanseAfterTaskStart(task) {
    if (task.waitForFinalCleanse !== true) return true;
    const rewriteState = aiRewriteState;
    const readySequence = Number(rewriteState.finalCleanseByMessageKey.get(getTaskMessageKey(task))) || 0;
    return readySequence > (Number(task.finalCleanseSequence) || 0);
}

function applyAiProgramFallback(taskLike, reason = '') {
    const { chat } = getAppContext();
    const index = Number(taskLike?.index);
    if (!Array.isArray(chat) || !Number.isInteger(index) || index < 0 || index >= chat.length) {
        return { applied: false, reason: 'invalid-index' };
    }
    if (!isLatestTrackableMessageIndex(index)) {
        recordAiRewriteDebug('fallback-skip', {
            reason: 'not-latest-trackable-message',
            index,
        }, 'warn');
        return { applied: false, reason: 'not-latest-trackable-message' };
    }

    const msg = chat[index];
    if (!isAssistantMessage(msg)) return { applied: false, reason: 'not-assistant-message' };
    if (isMessageDiffReverted(msg)) return { applied: false, reason: 'message-reverted' };
    if (taskLike?.messageRef && msg !== taskLike.messageRef) return { applied: false, reason: 'message-ref-changed' };
    if (taskLike?.automatic === true) {
        const validation = validateAutomaticAiRewriteContent(taskLike, { source: 'program-fallback' });
        if (!validation.ok || validation.session.messageId !== index) {
            return { applied: false, reason: validation.reason || 'generation-message-mismatch' };
        }
    }
    const applyResult = applyProgramFallbackRewrites({ ...taskLike, messageRef: msg });
    if (applyResult.committed !== true) return { applied: false, reason: applyResult.reason };

    recordAiRewriteDebug('program-commit', {
        source: 'ai-fallback',
        messageId: index,
        beforeLength: String(taskLike.snapshotText || '').length,
        afterLength: String(msg.mes || '').length,
    });

    recordAiRewriteDebug('fallback-applied', {
        index,
        branchKey: getMessageDiffBranchKey(msg),
        trigger: String(reason || ''),
        sentenceTargetCount: taskLike.items?.length || 0,
        matchedAiRuleCount: taskLike.matchedAiRuleCount || 0,
        rawAiMatchCount: taskLike.rawAiMatchCount || 0,
        beforeLength: String(taskLike.snapshotText || '').length,
        afterLength: String(msg.mes || '').length,
    }, 'warn');

    return {
        applied: true,
        reason: '',
        sentenceTargetCount: taskLike.items?.length || 0,
        matchedAiRuleCount: taskLike.matchedAiRuleCount || 0,
        rawAiMatchCount: taskLike.rawAiMatchCount || 0,
    };
}

function formatAiRewriteCompletionMessage(task, message) {
    const elapsedSeconds = Math.max(0, Date.now() - task.startedAtMs) / 1000;
    return `${message} · 用时 ${elapsedSeconds.toFixed(1)} 秒`;
}

function finishAiRewriteApply(task, accepted) {
    const rewriteState = aiRewriteState;
    if (isSameAiRewriteTask(rewriteState.pendingApply?.task, task)) rewriteState.pendingApply = null;

    if (!isTaskStillFresh(task)) {
        const freshnessIssue = getTaskFreshnessIssue(task) || 'stale';
        recordAiRewriteDebug('run-stale-before-apply', {
            generationId: task.generationId || '',
            reason: freshnessIssue,
        }, 'warn');
        notifyAiRewriteStatus('error', 'AI 改写失败', '消息状态已变化，未写回', { timeOut: 8000, extendedTimeOut: 16000 });
        if (task.automatic === true) generationLifecycle.clearStreamingProgram(task.generationId);
        return { status: 'stale' };
    }

    const applyResult = applyAcceptedRewrites(task, accepted);
    const appliedCount = applyResult.appliedCount || 0;
    if (applyResult.rejectedCount > 0) {
        notifyAiRewriteStatus('warning', '部分目标未完成清理', `已应用 ${appliedCount} 项；${applyResult.rejectedCount} 项仍有回抄风险，保留原文。`, { timeOut: 8000 });
        return { status: 'partial', applyResult };
    }
    if (applyResult.unchangedCount > 0) {
        recordAiRewriteDebug('run-unchanged-targets', {
            generationId: task.generationId || '',
            unchangedCount: applyResult.unchangedCount,
        }, 'warn');
        notifyAiRewriteStatus('warning', '部分目标未产生修改',
            `有 ${applyResult.unchangedCount} 项保持原文；请检查是否属于规则例外，不能据此确认清理完成。`, { timeOut: 8000 });
        return { status: 'unchanged-targets', applyResult };
    }
    if (appliedCount > 0) {
        recordAiRewriteDebug('run-success', {
            generationId: task.generationId || '',
            appliedCount,
        });
        notifyAiRewriteStatus('success', 'AI 改写成功', formatAiRewriteCompletionMessage(task, `已应用 ${appliedCount} 个句子改写`), { timeOut: 5000 });
        return { status: 'applied', applyResult };
    }
    if (applyResult.reason !== 'no-text-change') {
        recordAiRewriteDebug('run-apply-failed', {
            generationId: task.generationId || '',
            reason: applyResult.reason,
        }, 'warn');
        const fallbackResult = applyAiProgramFallback(task, applyResult.reason || 'apply-failed');
        if (fallbackResult.applied) return { status: 'fallback-applied', applyResult, fallbackResult };
        if (task.automatic === true) generationLifecycle.clearStreamingProgram(task.generationId);
        notifyAiRewriteStatus('error', 'AI 改写未写入', `改写结果未覆盖聊天数据：${applyResult.reason || fallbackResult.reason || 'apply-failed'}`, {
            timeOut: 8000,
            extendedTimeOut: 16000,
        });
        return { status: 'apply-failed', applyResult, fallbackResult };
    }

    recordAiRewriteDebug('run-no-change', {
        generationId: task.generationId || '',
        acceptedCount: accepted.size,
        reason: 'no-text-change',
    });
    notifyAiRewriteStatus('success', 'AI 改写成功', formatAiRewriteCompletionMessage(task, '没有新的文本变更需要写入'), { timeOut: 5000 });
    return { status: 'no-change', applyResult };
}

function deferAiRewriteApplyUntilFinalCleanse(task, accepted) {
    const rewriteState = aiRewriteState;
    rewriteState.pendingApply = {
        mode: 'accepted',
        task,
        accepted: new Map(accepted),
    };
    recordAiRewriteDebug('apply-deferred', {
        generationId: task.generationId || '',
        index: task.index,
        finalCleanseSequence: task.finalCleanseSequence,
        pendingApplyCount: 1,
    });
    recordAiRewriteDebug('response-deferred', {
        generationId: task.generationId || '',
        chatId: task.chatId || '',
        messageId: task.index,
        finalCleanseSequence: task.finalCleanseSequence,
    });
    return { status: 'deferred' };
}

function deferAiRewriteFallbackUntilFinalCleanse(task, reason) {
    aiRewriteState.pendingApply = {
        mode: 'fallback',
        task,
        reason: String(reason || ''),
    };
    recordAiRewriteDebug('apply-deferred', {
        generationId: task.generationId || '',
        index: task.index,
        finalCleanseSequence: task.finalCleanseSequence,
        mode: 'fallback',
    });
    return { status: 'deferred-fallback' };
}

function finishOrDeferAiRewriteApply(task, accepted) {
    if (!hasFinalCleanseAfterTaskStart(task)) {
        return deferAiRewriteApplyUntilFinalCleanse(task, accepted);
    }
    return finishAiRewriteApply(task, accepted);
}

function getPendingApplyCountForMessageKey(messageKey) {
    return aiRewriteState.pendingApply
        && getTaskMessageKey(aiRewriteState.pendingApply.task) === messageKey
        ? 1
        : 0;
}

function flushPendingAiRewriteApplyForMessageKey(messageKey) {
    const rewriteState = aiRewriteState;
    const entry = rewriteState.pendingApply;
    if (!entry || getTaskMessageKey(entry.task) !== messageKey) return 0;
    rewriteState.pendingApply = null;
    const freshnessIssue = getTaskFreshnessIssue(entry.task);
    if (freshnessIssue) {
        recordAiRewriteDebug('apply-flush-skip', {
            generationId: entry.task.generationId || '',
            index: entry.task.index,
            reason: freshnessIssue,
        }, 'warn');
        return 0;
    }
    recordAiRewriteDebug('apply-flush', {
        generationId: entry.task.generationId || '',
        index: entry.task.index,
        finalCleanseSequence: rewriteState.finalCleanseSequence,
    });
    const result = entry.mode === 'fallback'
        ? applyAiProgramFallback(entry.task, entry.reason)
        : finishAiRewriteApply(entry.task, entry.accepted);
    return entry.mode === 'fallback'
        ? Number(result?.applied === true)
        : Number(result.applyResult?.committed === true || result.fallbackResult?.applied === true);
}

export function markAiRewriteFinalCleanseReady(payload) {
    const { chat } = getAppContext();
    const index = getAiRewriteMessageId(payload);
    if (index < 0) {
        recordAiRewriteDebug('payload-rejected', { source: 'final', reason: 'invalid-message-id' }, 'warn');
        return false;
    }
    if (!Array.isArray(chat) || index < 0 || !isAssistantMessage(chat[index])) return false;
    const validation = validateAiRewriteFinalization(payload);
    if (!validation.ok || validation.session.messageId !== index) {
        recordAiRewriteDebug('run-skip', {
            generationId: String(payload?.generationId || ''),
            index,
            reason: validation.reason || 'generation-message-mismatch',
        }, 'warn');
        return false;
    }

    const msg = chat[index];
    const branchKey = getMessageDiffBranchKey(msg);
    const messageKey = getAiRewriteMessageKey(index, branchKey);
    const rewriteState = aiRewriteState;
    rewriteState.finalCleanseSequence = (Number(rewriteState.finalCleanseSequence) || 0) + 1;
    rewriteState.finalCleanseByMessageKey.set(messageKey, rewriteState.finalCleanseSequence);

    recordAiRewriteDebug('final-cleanse-ready', {
        index,
        branchKey,
        sequence: rewriteState.finalCleanseSequence,
        pendingApplyCount: getPendingApplyCountForMessageKey(messageKey),
        generationId: validation.session.generationId,
        chatId: validation.session.chatId,
    });
    const hadPendingApply = getPendingApplyCountForMessageKey(messageKey) > 0;
    const flushedApplyCount = flushPendingAiRewriteApplyForMessageKey(messageKey);
    if (hadPendingApply) return flushedApplyCount > 0;

    if (validation.session.requestState !== 'idle') {
        if (['scheduled', 'running', 'succeeded'].includes(validation.session.requestState)) {
            validation.session.finalCleanseDeferredToAi = true;
            recordAiRewriteDebug('final-cleanse-skip-request', {
                index,
                branchKey,
                reason: 'generation-request-already-owned',
                requestState: validation.session.requestState,
            });
            return true;
        }
        return false;
    }

    const taskCheck = buildAiRewriteTaskCheck(payload);
    if (taskCheck.fallbackTask) {
        const fallbackResult = applyAiProgramFallback(taskCheck.fallbackTask, taskCheck.fallbackCode || 'not-sent');
        if (!fallbackResult.applied) {
            clearAiRewriteStatusToast();
        }
        return fallbackResult.applied === true;
    }
    const readyTask = taskCheck.task;
    if (!readyTask) {
        recordAiRewriteDebug('final-cleanse-no-ai-task', {
            index,
            branchKey,
            reason: taskCheck.reason || 'not-ready',
        });
        return false;
    }
    const scheduled = scheduleAiRewriteForMessage(payload, { delayMs: 0, preparedTask: readyTask });
    if (scheduled) validation.session.finalCleanseDeferredToAi = true;
    return scheduled;
}

export function cancelAiRewriteTask(reason = 'cancelled') {
    const state = aiRewriteState;
    if (state?.scheduledRun) {
        const scheduled = state.scheduledRun;
        state.scheduledRun = null;
        try {
            clearTimeout(scheduled.timer);
        } catch (error) {
            logger.warn('取消待执行的 AI 改写任务失败', error);
        }
        if (scheduled.generationId) {
            generationLifecycle.markRequestTerminated(scheduled.generationId, 'cancelled', reason);
        }
    }
    cancelActiveAiRewriteRequest(reason);
}

function finishAutomaticTaskBeforeRun(payload, reason, state = 'stale') {
    const generationId = String(payload?.generationId || '');
    const session = generationLifecycle.getSession(generationId);
    if (aiRewriteState.scheduledRun?.generationId === generationId) {
        try {
            clearTimeout(aiRewriteState.scheduledRun.timer);
        } catch {
            // The timer may already have fired.
        }
        aiRewriteState.scheduledRun = null;
    }
    if (aiRewriteState.pendingApply?.task?.generationId === generationId) aiRewriteState.pendingApply = null;
    if (aiRewriteState.runningTask?.generationId === generationId) aiRewriteState.runningTask = null;
    if (getActiveAiRewriteRequestTask()?.generationId === generationId) cancelAiRewriteTask(reason);
    generationLifecycle.markRequestTerminated(generationId, state, reason);
    if (generationLifecycle.getSession(generationId) === session && session) {
        session.contentIdentity = null;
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
    state.pendingApply = null;
    state.runningTask = null;
}

export function resetAiRewriteRuntimeState(reason = 'reset') {
    cancelAiRewriteTask(reason);
    clearAiRewriteStatusToast();
    const state = aiRewriteState;
    resetAiRewriteDismissal();
    streamingXmlScanByMessageId.clear();
    state.runningTask = null;
    state.finalCleanseSequence = 0;
    state.finalCleanseByMessageKey.clear();
    state.editedMessageKeys.clear();
    state.pendingApply = null;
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
        finishAutomaticTaskBeforeRun(payload, 'generation-request-not-scheduled', 'failed');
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
        if (result?.cancelled) {
            if (task.automatic === true) generationLifecycle.markRequestFailed(task.generationId, 'request-cancelled');
            recordAiRewriteDebug('run-cancelled', {
                generationId: task.generationId || '',
                reason: result.cancelReason || 'request-cancelled',
            }, 'warn');
            const session = generationLifecycle.getSession(task.generationId);
            if (task.automatic === true
                && session?.phase === 'finalizing'
                && session.finalCleanseDeferredToAi === true) {
                session.finalCleanseDeferredToAi = false;
                const fallbackResult = applyAiProgramFallback(task, result.cancelReason || 'request-cancelled');
                if (fallbackResult.applied) {
                    notifyAiRewriteStatus('warning', 'AI 改写已取消', '已回退到 Program 规则完成终稿净化。', { timeOut: 6000 });
                } else {
                    recordAiRewriteDebug('fallback-skip', {
                        generationId: task.generationId || '',
                        index: task.index,
                        reason: fallbackResult.reason || 'fallback-not-applied',
                    }, 'warn');
                }
            }
            return;
        }
        if (result?.stale) {
            const freshnessIssue = getTaskFreshnessIssue(task) || 'stale';
            if (task.automatic === true) generationLifecycle.markRequestFailed(task.generationId, freshnessIssue);
            recordAiRewriteDebug('run-stale', { generationId: task.generationId || '', reason: freshnessIssue }, 'warn');
            notifyAiRewriteStatus('error', 'AI 改写失败', '消息已变化，未写回', { timeOut: 8000, extendedTimeOut: 16000 });
            return;
        }

        if (task.automatic === true) generationLifecycle.markRequestSucceeded(task.generationId);
        return finishOrDeferAiRewriteApply(task, result.accepted);
    } catch (err) {
        if (task.automatic === true) generationLifecycle.markRequestFailed(task.generationId, err?.message || 'request-failed');
        logger.warn('AI 改写失败', err);
        recordAiRewriteDebug('run-error', { generationId: task.generationId || '', reason: err?.message || '请求未完成' }, 'warn');
        if (isTaskStillFresh(task)) {
            if (!hasFinalCleanseAfterTaskStart(task)) {
                deferAiRewriteFallbackUntilFinalCleanse(task, 'ai-failed');
                return;
            }
            const fallbackResult = applyAiProgramFallback(task, 'ai-failed');
            if (fallbackResult.applied) return { status: 'fallback-applied', fallbackResult };
        }
        notifyAiRewriteStatus('error', 'AI 改写失败', err?.message || '请求未完成', { timeOut: 8000, extendedTimeOut: 16000 });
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
                finishAutomaticTaskBeforeRun(payload, `request-claim-${claim.reason}`, 'failed');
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
                    finishAutomaticTaskBeforeRun(payload, validation.reason, 'stale');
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
                finishAutomaticTaskBeforeRun(payload, error?.message || 'schedule-callback-failed', 'failed');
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

    if (isSameAiRewriteTask(rewriteState.pendingApply?.task, task)) rewriteState.pendingApply = null;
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
