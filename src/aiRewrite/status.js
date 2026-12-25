import { logger } from '../log.js';
import { recordAiRewriteDebug } from './debug.js';
import { isSameAiRewriteTask } from './task.js';
import { getMultiRuleTargets } from './matching.js';

// Owns progress and completion toasts. Only the scheduler can terminate a task.

let statusToast = null;
let statusTask = null;
let statusDismissedTask = null;

export function hasAiRewriteStatusToast() {
    return Boolean(statusToast);
}

export function resetAiRewriteDismissal(task = null) {
    if (!task || isSameAiRewriteTask(statusDismissedTask, task)) statusDismissedTask = null;
}

function getToastApi() {
    return globalThis?.toastr || (typeof window !== 'undefined' ? window.toastr : null);
}

function getToastElement(toast) {
    if (!toast) return null;
    if (typeof Element !== 'undefined' && toast instanceof Element) return toast;
    if (toast?.jquery) return toast[0] || null;
    if (typeof toast?.get === 'function') return toast.get(0);
    return null;
}

function removeToastElement(toastElement) {
    if (!toastElement) return;
    try {
        if (typeof toastElement.remove === 'function') {
            toastElement.remove();
            return;
        }
    } catch {
        // Fall through to parent removal.
    }
    if (toastElement.parentNode) {
        toastElement.parentNode.removeChild(toastElement);
    }
}

export function clearAiRewriteStatusToast(reason = '', generationId = null) {
    if (generationId !== null && statusTask && statusTask.generationId !== generationId) return;
    const clearedTask = statusTask;
    const toast = statusToast;
    statusToast = null;
    statusTask = null;
    const toastApi = getToastApi();
    const toastElement = getToastElement(toast);
    if (toast && toastApi && typeof toastApi.clear === 'function') {
        try {
            toastApi.clear(toast);
        } catch (err) {
            logger.warn('清理 AI 改写状态弹窗失败', err);
        }
    }
    if (toast && toastApi && typeof toastApi.remove === 'function') {
        try {
            toastApi.remove(toast);
        } catch {
            // Fall through to DOM removal.
        }
    }
    removeToastElement(toastElement);
    if ((toast || clearedTask) && reason) {
        recordAiRewriteDebug('popup-cleared', {
            generationId: clearedTask?.generationId || '',
            index: Number.isInteger(clearedTask?.index) ? clearedTask.index : null,
            reason: String(reason),
        });
    }
}

function dismissAiRewriteStatusToast(dismissedTask) {
    clearAiRewriteStatusToast('user-dismissed');
    statusDismissedTask = dismissedTask;
    recordAiRewriteDebug('popup-dismissed', {
        generationId: dismissedTask?.generationId || '',
        index: Number.isInteger(dismissedTask?.index) ? dismissedTask.index : null,
        requestContinues: true,
    });
}

function attachAiRewriteDismissAction(toast) {
    const toastElement = getToastElement(toast);
    const closeButton = toastElement?.querySelector?.('.toast-close-button');
    if (!toastElement || !closeButton || closeButton.dataset?.blaiDismissBound === 'true') return;
    if (closeButton.dataset) closeButton.dataset.blaiDismissBound = 'true';
    closeButton.setAttribute('aria-label', '关闭提示');
    closeButton.setAttribute('title', '关闭提示（后台改写会继续）');
    closeButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        if (toast === statusToast) dismissAiRewriteStatusToast(statusTask);
    }, { capture: true });
}

function attachAiRewriteTerminateAction(toast, onTerminate, surface) {
    if (typeof document === 'undefined') return;
    const toastElement = getToastElement(toast);
    if (!toastElement || toastElement.querySelector('.blai-ai-toast-actions')) return;

    const actions = document.createElement('div');
    actions.className = 'blai-ai-toast-actions';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = surface ? 'menu_button menu_button_small luker-toast-stop-button' : 'blai-ai-toast-stop';
    button.textContent = '终止';
    button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (toast !== statusToast || !statusTask) return;
        const task = statusTask;
        button.disabled = true;
        button.textContent = '终止中';
        clearAiRewriteStatusToast();
        onTerminate(task);
    });
    actions.appendChild(button);
    // Luker hides the full surface, not the root, when it shows the capsule.
    const body = surface?.querySelector('.luker-toast-body') || surface || toastElement;
    body.appendChild(actions);
}

function updateLukerProgress(title, message) {
    const root = getToastElement(statusToast);
    if (!root?.isConnected) return false;
    const surface = root.querySelector('.luker-toast-surface');
    const heading = surface?.querySelector('.toast-title');
    const content = surface?.querySelector('.toast-message');
    if (!heading || !content) return false;
    // Luker observes the body to refresh its capsule. Keep drag position and minimized state.
    heading.textContent = title;
    content.textContent = message;
    return true;
}

export function notifyAiRewriteStatus(type, title, message, options = {}) {
    const method = ['success', 'error', 'warning', 'info'].includes(type) ? type : 'info';
    const safeTitle = String(title || 'AI 改写');
    const safeMessage = String(message || '');
    const toastApi = getToastApi();
    if (toastApi && typeof toastApi[method] === 'function') {
        const sticky = options.sticky === true;
        const task = sticky ? options.task || null : null;
        if (sticky && task && isSameAiRewriteTask(statusDismissedTask, task)) return;
        if (task && isSameAiRewriteTask(statusTask, task) && updateLukerProgress(safeTitle, safeMessage)) {
            statusTask = task;
            return;
        }
        if (options.replaceCurrent !== false) clearAiRewriteStatusToast(`status-${method}`);
        const toast = toastApi[method](safeMessage, safeTitle, {
            timeOut: sticky ? 0 : (options.timeOut ?? 5000),
            extendedTimeOut: sticky ? 0 : (options.extendedTimeOut ?? 10000),
            tapToDismiss: sticky ? false : (options.tapToDismiss ?? true),
            closeButton: options.closeButton ?? !sticky,
            preventDuplicates: false,
            escapeHtml: true,
        });
        const toastElement = getToastElement(toast);
        const surface = toastElement?.querySelector?.('.luker-toast-surface');
        if (!surface) {
            toastElement?.classList?.add('blai-ai-rewrite-toast');
            if (sticky) toastElement?.classList?.add('blai-ai-rewrite-progress-toast');
        }
        statusToast = sticky ? toast : null;
        statusTask = task;
        if (sticky) attachAiRewriteDismissAction(toast);
        if (task && options.onTerminate) {
            attachAiRewriteTerminateAction(toast, options.onTerminate, surface);
        }
        return;
    }
}

function formatAiRewriteProgress(task, current, total, attempt = 1, maxAttempts = 1) {
    const items = Array.isArray(task?.items) ? task.items : [];
    const sentenceTargetCount = items.length;
    const multiple = getMultiRuleTargets(items);
    const hits = multiple.length ? ` · 多规则命中 ${multiple.length} 处，其中重叠 ${multiple.filter(hit => hit.overlap).length} 处` : '';
    const safeTotal = Math.max(1, Number(total) || 1);
    const safeCurrent = Math.min(safeTotal, Math.max(1, Number(current) || 1));
    const safeMaxAttempts = Math.max(1, Number(maxAttempts) || 1);
    const safeAttempt = Math.min(safeMaxAttempts, Math.max(1, Number(attempt) || 1));
    if (safeAttempt > 1) {
        return `句子目标 ${sentenceTargetCount} 处${hits} · 正在重试 ${safeAttempt - 1}/${safeMaxAttempts - 1} · 处理 ${safeCurrent}/${safeTotal}…`;
    }
    return `句子目标 ${sentenceTargetCount} 处${hits} · 正在处理 ${safeCurrent}/${safeTotal}…`;
}

export function showAiRewriteProgress(task, onTerminate, current, total, attempt = 1, maxAttempts = 1) {
    const retrying = Number(attempt) > 1;
    notifyAiRewriteStatus('info', retrying ? 'AI 改写重试中' : 'AI 改写中', formatAiRewriteProgress(task, current, total, attempt, maxAttempts), {
        sticky: true,
        closeButton: true,
        onTerminate,
        task,
    });
}
