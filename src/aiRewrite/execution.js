import { defaultAiRewriteSettings } from '../settings/defaults.js';
import { logger } from '../log.js';
import { recordAiRewriteDebug } from './debug.js';
import { getTaskFreshnessIssue, isTaskStillFresh } from './task.js';
import { groupRewriteItemsByPrompt, normalizeLimit, renderPrompt } from './planning.js';
import { AiRewriteRequestFormatError, isAiRewriteRequestFormatError, isBadRequestError, requestAiRewrite } from './generation.js';
import { getBoundaryRepairItems, repairBoundaryCopies } from './boundaryRepair.js';
import { isAiRewriteResponseFormatError, parseAiResponse } from './response.js';

// Owns normal-message request groups, retry budget, repair attempts and active cancellation.
// Reports progress to the scheduler and never applies a response.

let activeRequest = null;

export function getActiveAiRewriteRequestTask() {
    return activeRequest?.task || null;
}

export function cancelActiveAiRewriteRequest(reason) {
    if (!activeRequest) return;
    const { controller } = activeRequest;
    activeRequest = null;
    try {
        controller.abort(reason);
    } catch (err) {
        logger.warn('取消 AI 改写请求失败', err);
    }
}

export function getAiRetryCount(aiSettings) {
    return normalizeLimit(aiSettings?.maxRetries, 2, 0, 5);
}

function isNonRetryableAiRewriteError(error) {
    return isAiRewriteResponseFormatError(error) || isAiRewriteRequestFormatError(error);
}

export async function executeAiRewriteRequests(task, onProgress) {
    const maxAttempts = getAiRetryCount(task.aiSettings) + 1;
    const run = {
        groups: groupRewriteItemsByPrompt(task.items, task.aiSettings),
        accepted: new Map(),
        completedGroupKeys: new Set(),
        boundaryRepairGroups: new Set(),
        maxAttempts,
        onProgress,
    };
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await requestAcceptedRewritesOnce(task, run, attempt);
        } catch (err) {
            if (isNonRetryableAiRewriteError(err)) throw err;
            if (attempt >= maxAttempts || !isTaskStillFresh(task)) throw err;
            recordAiRewriteDebug('retry', {
                generationId: task.generationId || '',
                nextAttempt: attempt + 1,
                maxAttempts,
                reason: err?.message || '请求未完成',
            }, 'warn');
        }
    }
}

async function requestAcceptedRewritesOnce(task, run, attempt) {
    const timeoutMs = normalizeLimit(task.aiSettings.timeoutMs, defaultAiRewriteSettings.timeoutMs, 1000, 120000);
    const { groups, accepted, completedGroupKeys, boundaryRepairGroups, maxAttempts, onProgress } = run;
    for (const [groupOffset, group] of groups.entries()) {
        if (completedGroupKeys.has(group.key)) {
            recordAiRewriteDebug('request-group-skip', {
                generationId: task.generationId || '',
                attempt,
                group: group.key,
                reason: 'already-completed',
            });
            continue;
        }
        const freshnessIssueBeforeFetch = getTaskFreshnessIssue(task);
        if (freshnessIssueBeforeFetch) {
            recordAiRewriteDebug('request-stale-before-fetch', {
                generationId: task.generationId || '',
                reason: freshnessIssueBeforeFetch,
            }, 'warn');
            return { stale: true, accepted };
        }

        const startedAt = Date.now();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort('timeout'), timeoutMs);
        activeRequest = { task, controller };
        try {
            const prompt = renderPrompt(task, group.items, group.promptTemplate);
            const groupItemIds = group.items.map(item => item.id);
            logger.info(`发送 AI 改写请求：第 ${attempt}/${maxAttempts} 次，句子目标 ${group.items.length} 个`);
            recordAiRewriteDebug('request-group', {
                generationId: task.generationId || '',
                attempt,
                maxAttempts,
                group: group.key,
                groupItemCount: group.items.length,
                groupItemIds,
                timeoutMs,
            });
            onProgress(task, groupOffset + 1, groups.length, attempt, maxAttempts);
            const rawResponse = await requestAiRewrite(prompt, task.aiSettings, controller.signal, task, groupItemIds);
            const freshnessIssue = getTaskFreshnessIssue(task);
            if (freshnessIssue) {
                recordAiRewriteDebug('request-stale-after-fetch', { generationId: task.generationId || '', reason: freshnessIssue }, 'warn');
                return { stale: true, accepted };
            }
            const groupAccepted = parseAiResponse(rawResponse, new Map(group.items.map((item) => [item.id, item])));
            const repairItems = boundaryRepairGroups.has(group.key) ? [] : getBoundaryRepairItems(task, group.items, groupAccepted);
            if (repairItems.length) {
                boundaryRepairGroups.add(group.key);
                recordAiRewriteDebug('boundary-repair-start', { generationId: task.generationId || '', count: repairItems.length });
                try {
                    const repairedCount = await repairBoundaryCopies(task, group, groupAccepted, repairItems,
                        prompt => requestAiRewrite(prompt, task.aiSettings, controller.signal, task, repairItems.map(item => item.id)));
                    recordAiRewriteDebug('boundary-repair-result', { repairedCount, requestedCount: repairItems.length });
                } catch (error) {
                    if (controller.signal.aborted) throw error;
                    recordAiRewriteDebug('boundary-repair-failed', { reason: error?.message || 'request-failed' }, 'warn');
                }
                const issue = getTaskFreshnessIssue(task);
                if (issue) return { stale: true, accepted };
            }
            groupAccepted.forEach((value, key) => accepted.set(key, value));
            completedGroupKeys.add(group.key);
        } catch (err) {
            const abortReason = controller.signal.aborted ? String(controller.signal.reason || 'aborted') : '';
            if (abortReason && abortReason !== 'timeout') {
                logger.info(`AI 改写请求已取消: ${abortReason}`);
                recordAiRewriteDebug('request-aborted', {
                    generationId: task.generationId || '',
                    attempt,
                    group: group.key,
                    reason: abortReason,
                }, 'warn');
                return { cancelled: true, cancelReason: abortReason, accepted };
            }
            const reason = abortReason === 'timeout' ? '请求超时' : (err?.message || '请求未完成');
            recordAiRewriteDebug('request-error', {
                generationId: task.generationId || '',
                attempt,
                maxAttempts,
                group: group.key,
                groupItemCount: group.items.length,
                timeoutMs,
                elapsedMs: Math.max(0, Date.now() - startedAt),
                status: err?.status,
                reason: abortReason === 'timeout' ? reason : err?.diagnostic?.reason || reason,
            }, 'warn');
            if (isAiRewriteResponseFormatError(err)) throw err;
            if (isBadRequestError(err)) throw new AiRewriteRequestFormatError(reason, err);
            const wrapped = new Error(reason);
            wrapped.cause = err;
            wrapped.attempt = attempt;
            wrapped.maxAttempts = maxAttempts;
            throw wrapped;
        } finally {
            clearTimeout(timeoutId);
            if (activeRequest?.controller === controller) activeRequest = null;
        }
    }
    return { stale: false, accepted };
}
