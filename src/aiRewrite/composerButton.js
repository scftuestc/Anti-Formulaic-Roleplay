// Owns the native composer control on both hosts. Manual rewrite owns the request and message changes.
import { showToast } from '../ui/notifications.js';
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { logger } from '../log.js';
import { isTrackableDiffMessage } from '../diff/tracking.js';
import { requestManualAiRewriteForMessage } from './runtime.js';

export const nativeComposerButtonBarId = 'blai-composer-button-bar';
export const nativeComposerButtonId = 'blai-composer-ai-rewrite';
let composerObserver = null;
let mountedButton = null;

function isRewriteEligibleMessage(message) {
    return isTrackableDiffMessage(message) && message.is_system !== true
        && message.role !== 'system' && message.role !== 'user';
}

export function requestLatestMessageRewrite(requestManualAiRewrite = requestManualAiRewriteForMessage) {
    const { chat } = getAppContext();
    const index = Array.isArray(chat) ? chat.findLastIndex(isRewriteEligibleMessage) : -1;
    if (index < 0) return false;
    return requestManualAiRewrite(index);
}

function stopObservingComposer() {
    composerObserver?.disconnect();
    composerObserver = null;
    globalThis.removeEventListener?.('pagehide', stopObservingComposer);
}

function removeNativeComposerButton(documentRef) {
    mountedButton = null;
    documentRef?.querySelectorAll?.(`#${nativeComposerButtonBarId}`)?.forEach(bar => bar.remove());
}

function mountComposerButton(documentRef, form, requestManualAiRewrite) {
    const existingBar = mountedButton?.parentElement;
    // A cloned bar looks identical but has no click handler. Do not compete with Quick Reply for first place.
    if (existingBar?.parentElement === form && existingBar.id === nativeComposerButtonBarId
        && existingBar.querySelectorAll('button').length === 1) {
        for (const bar of documentRef.querySelectorAll(`#${nativeComposerButtonBarId}`)) {
            if (bar !== existingBar) bar.remove();
        }
        return;
    }

    removeNativeComposerButton(documentRef);
    const bar = documentRef.createElement('div');
    bar.id = nativeComposerButtonBarId;
    const button = documentRef.createElement('button');
    button.id = nativeComposerButtonId;
    button.type = 'button';
    button.className = 'menu_button interactable';
    button.title = '对最新一条助手消息执行手动 AI 改写';
    button.setAttribute('aria-label', button.title);
    button.textContent = 'AI 改写';
    button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (button === mountedButton) requestLatestMessageRewrite(requestManualAiRewrite);
    });
    bar.appendChild(button);
    form.insertBefore(bar, form.firstChild);
    mountedButton = button;
}

export function syncComposerButton(enabled, requestManualAiRewrite = requestManualAiRewriteForMessage) {
    const documentRef = globalThis.document;
    stopObservingComposer();
    if (enabled !== true || !documentRef) {
        removeNativeComposerButton(documentRef);
        return false;
    }

    let observedTarget = null;
    let observedParent = null;
    const refresh = () => {
        const form = documentRef.getElementById('send_form');
        // Watch the whole document only while waiting for a missing or replaced form.
        const target = form || documentRef.documentElement;
        const parent = form?.parentElement;
        if (observer && target && (target !== observedTarget || parent !== observedParent)) {
            observer.disconnect();
            observer.observe(target, { childList: true, subtree: true });
            // An outer wrapper may be replaced together with the form. Avoid watching chat subtrees.
            for (let node = parent; node; node = node.parentElement) {
                observer.observe(node, { childList: true });
            }
            observedTarget = target;
            observedParent = parent;
        }
        if (!form) {
            mountedButton = null;
            return false;
        }
        mountComposerButton(documentRef, form, requestManualAiRewrite);
        observer?.takeRecords();
        return true;
    };
    const observer = typeof globalThis.MutationObserver === 'function'
        ? new globalThis.MutationObserver(() => {
            if (composerObserver === observer) refresh();
        }) : null;
    composerObserver = observer;
    if (observer) globalThis.addEventListener?.('pagehide', stopObservingComposer, { once: true });
    try {
        return refresh();
    } catch (error) {
        stopObservingComposer();
        throw error;
    }
}

export function updateComposerButtonSetting(enabled) {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    try {
        syncComposerButton(enabled);
    } catch (error) {
        logger.warn('更新输入框 AI 改写按钮失败', error);
        showToast('无法更新输入框 AI 改写按钮', '请在输入框加载完成后重试。');
        return false;
    }
    settings.showComposerAiRewriteButton = enabled === true;
    saveSettingsDebounced();
    return true;
}
