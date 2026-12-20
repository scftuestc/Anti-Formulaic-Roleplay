import { getTavernHelperGlobalApi, getTavernHelperScriptApi, waitForTavernHelperScriptApi } from '../integrations/tavernHelper.js';
import { showToast } from '../ui/notifications.js';
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { logger } from '../log.js';
import { resolveLatestTrackableMessageIndex } from '../chat/cleanse.js';
import { requestManualAiRewriteForMessage } from './runtime.js';
import { isLukerHost } from '../integrations/luker.js';
import { isRecord } from '../util/primitives.js';

export const composerButtonScriptId = 'veridis-rewrite-composer-button';
export const composerButtonName = 'AI 改写';
export const composerButtonAiRewriteEvent = 'veridis-rewrite:manual-ai-rewrite-latest';

const composerButtonScriptName = '[AI八股智能替换] 手动 AI 改写按钮';
const composerButtonScriptInfo = '由 AI八股智能替换管理，请在插件的「设置」中启用或停用。';
const legacyComposerButtonScriptInfo = '由 AI八股智能替换管理；请通过插件工具页设置启用或停用。';
const composerButtonScriptContent = `eventOn(getButtonEvent('${composerButtonName}'), () => {
    eventEmit('${composerButtonAiRewriteEvent}');
});`;

function createManagedComposerButtonScript() {
    return {
        type: 'script',
        enabled: true,
        name: composerButtonScriptName,
        id: composerButtonScriptId,
        content: composerButtonScriptContent,
        info: composerButtonScriptInfo,
        button: {
            enabled: true,
            buttons: [{ name: composerButtonName, visible: true }],
        },
        data: {},
        export_with: {
            data: true,
            button: true,
        },
    };
}

function matchesManagedValue(value, expected) {
    if (Array.isArray(expected)) {
        if (!Array.isArray(value)) return false;
    } else if (isRecord(expected)) {
        if (!isRecord(value)) return false;
        // A plain record from a parent window has its own Object.prototype.
        const prototype = Object.getPrototypeOf(value);
        if (prototype && Object.getPrototypeOf(prototype) !== null) return false;
    } else {
        return value === expected;
    }
    const keys = Reflect.ownKeys(expected);
    return Reflect.ownKeys(value).length === keys.length
        && keys.every(key => Object.hasOwn(value, key) && matchesManagedValue(value[key], expected[key]));
}

function isCanonicalManagedScript(script) {
    const expected = createManagedComposerButtonScript();
    if (script.info === legacyComposerButtonScriptInfo) expected.info = legacyComposerButtonScriptInfo;
    return matchesManagedValue(script, expected);
}

function updateManagedComposerButtonTree(scriptTrees, enabled) {
    const trees = Array.isArray(scriptTrees) ? scriptTrees : [];
    let hasManagedScript = false;
    let hasCustomizedScript = false;
    let changed = false;
    const stripCanonicalDuplicates = (entries) => {
        const next = [];
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (entry?.id === composerButtonScriptId) {
                if (!isCanonicalManagedScript(entry)) {
                    hasCustomizedScript = true;
                    next.push(entry);
                } else if (!hasManagedScript) {
                    hasManagedScript = true;
                    if (enabled === true) next.push(entry);
                    else changed = true;
                } else {
                    changed = true;
                }
                continue;
            }
            if (entry?.type === 'folder' && Array.isArray(entry.scripts)) {
                const scripts = stripCanonicalDuplicates(entry.scripts);
                next.push(scripts.length === entry.scripts.length ? entry : { ...entry, scripts });
                continue;
            }
            next.push(entry);
        }
        return next;
    };
    const nextTrees = stripCanonicalDuplicates(trees);
    if (enabled !== true) return changed ? nextTrees : trees;
    if (hasCustomizedScript) {
        throw new Error('酒馆助手中存在同 ID 的用户自定义脚本，已保留原脚本；请先手动处理该冲突');
    }
    if (!hasManagedScript) nextTrees.push(createManagedComposerButtonScript());
    return changed || !hasManagedScript ? nextTrees : trees;
}

export async function syncComposerButtonScript(enabled, tavernHelper) {
    if (enabled !== true && !getTavernHelperScriptApi()) return true;
    tavernHelper ||= await waitForTavernHelperScriptApi();
    if (!tavernHelper) throw new Error('TavernHelper.updateScriptTreesWith 不可用，请启用或更新酒馆助手');
    return tavernHelper.updateScriptTreesWith(
        (scriptTrees) => updateManagedComposerButtonTree(scriptTrees, enabled === true),
        { type: 'global' },
    );
}

export const nativeComposerButtonBarId = 'blai-composer-button-bar';
export const nativeComposerButtonId = 'blai-composer-ai-rewrite';
let composerButtonEnabled = false;
let composerObserver = null;
let observedComposerForm = null;
let composerPagehideBound = false;

export function requestLatestMessageRewrite(requestManualAiRewrite = requestManualAiRewriteForMessage) {
    const index = resolveLatestTrackableMessageIndex();
    if (index < 0) return false;
    return requestManualAiRewrite(index);
}

function removeNativeComposerButton(documentRef = globalThis.document) {
    documentRef?.querySelectorAll?.(`#${nativeComposerButtonBarId}`)?.forEach(bar => bar.remove());
}

function observeComposerForm(form, documentRef) {
    if (observedComposerForm === form || typeof globalThis.MutationObserver !== 'function') return;
    composerObserver?.disconnect();
    observedComposerForm = form;
    composerObserver = new globalThis.MutationObserver(() => {
        if (!composerButtonEnabled || observedComposerForm !== form) return;
        syncNativeComposerButton(documentRef);
        if (observedComposerForm === form) composerObserver?.takeRecords();
    });
    composerObserver.observe(form, { childList: true, subtree: true });
    // Replacing send_form mutates its parent, outside the observed form subtree.
    if (form.parentElement) composerObserver.observe(form.parentElement, { childList: true });
    if (composerPagehideBound) return;
    composerPagehideBound = true;
    globalThis.addEventListener?.('pagehide', () => {
        composerObserver?.disconnect();
        composerObserver = null;
        observedComposerForm = null;
        composerPagehideBound = false;
    }, { once: true });
}

export function syncNativeComposerButton(documentRef = globalThis.document) {
    const form = documentRef?.getElementById?.('send_form');
    const existingBar = documentRef?.getElementById?.(nativeComposerButtonBarId);
    if (composerButtonEnabled && existingBar?.parentElement === form && form?.firstChild === existingBar
        && existingBar.querySelectorAll?.('button').length === 1) {
        observeComposerForm(form, documentRef);
        return true;
    }
    removeNativeComposerButton(documentRef);
    if (!composerButtonEnabled || !form) return false;
    observeComposerForm(form, documentRef);
    if (documentRef.getElementById('send_form') !== form) return syncNativeComposerButton(documentRef);
    const bar = documentRef.createElement('div');
    bar.id = nativeComposerButtonBarId;
    bar.className = 'flex-container flexGap5';
    const buttons = documentRef.createElement('div');
    buttons.className = 'qr--buttons';
    const button = documentRef.createElement('button');
    button.id = nativeComposerButtonId;
    button.type = 'button';
    button.className = 'qr--button menu_button interactable';
    button.title = '对最新一条助手消息执行手动 AI 改写';
    button.setAttribute('aria-label', button.title);
    button.textContent = composerButtonName;
    button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        getAppContext().eventSource?.emit(composerButtonAiRewriteEvent);
    });
    buttons.appendChild(button);
    bar.appendChild(buttons);
    form.insertBefore(bar, form.firstChild);
    return true;
}

function removeManagedComposerScript(tavernHelper) {
    if (typeof tavernHelper?.updateScriptTreesWith !== 'function'
        || typeof tavernHelper?.getScriptTrees !== 'function') return null;
    const stripManagedScripts = (scriptTrees) => {
        let removed = 0;
        const trees = (Array.isArray(scriptTrees) ? scriptTrees : []).filter((tree) => {
            if (tree?.id === composerButtonScriptId && isCanonicalManagedScript(tree)) {
                removed++;
                return false;
            }
            return true;
        }).map((tree) => {
            if (tree?.type !== 'folder' || !Array.isArray(tree.scripts)) return tree;
            const scripts = tree.scripts.filter((script) => {
                if (script?.id !== composerButtonScriptId || !isCanonicalManagedScript(script)) return true;
                removed++;
                return false;
            });
            return scripts.length === tree.scripts.length ? tree : { ...tree, scripts };
        });
        return { trees, removed };
    };
    if (stripManagedScripts(tavernHelper.getScriptTrees({ type: 'global' })).removed === 0) return 0;
    let removed = 0;
    return Promise.resolve(tavernHelper.updateScriptTreesWith((scriptTrees) => {
        const next = stripManagedScripts(scriptTrees);
        removed = next.removed;
        return next.removed > 0 ? next.trees : scriptTrees;
    }, { type: 'global' })).then(() => removed);
}

export async function cleanupLegacyComposerButtonScript(tavernHelper) {
    tavernHelper ||= getTavernHelperGlobalApi() || await waitForTavernHelperScriptApi();
    if (!tavernHelper) return null;
    return removeManagedComposerScript(tavernHelper);
}

export function syncComposerButton(enabled, tavernHelper) {
    composerButtonEnabled = enabled === true;
    if (!isLukerHost()) {
        removeNativeComposerButton();
        return syncComposerButtonScript(composerButtonEnabled, tavernHelper);
    }
    return syncNativeComposerButton();
}

let composerButtonSyncSequence = 0;

function reportComposerButtonSyncFailure(error) {
    logger.warn('同步输入框手动 AI 改写按钮失败', error);
    showToast('输入框 AI 改写按钮同步失败', error?.message || '请启用或更新酒馆助手后重试。');
}

export async function updateComposerButtonSetting(enabled) {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const previous = settings.showComposerAiRewriteButton === true;
    settings.showComposerAiRewriteButton = enabled === true;
    saveSettingsDebounced();
    const sequence = ++composerButtonSyncSequence;
    let synchronization;
    try { synchronization = syncComposerButton(settings.showComposerAiRewriteButton); }
    catch (error) {
        settings.showComposerAiRewriteButton = previous;
        saveSettingsDebounced();
        reportComposerButtonSyncFailure(error);
        return false;
    }
    try {
        await synchronization;
        return true;
    } catch (error) {
        if (sequence !== composerButtonSyncSequence) return false;
        settings.showComposerAiRewriteButton = previous;
        saveSettingsDebounced();
        reportComposerButtonSyncFailure(error);
        return false;
    }
}

export function bindComposerButtonAiRewriteEvent(
    eventSource,
    requestManualAiRewrite = requestManualAiRewriteForMessage,
) {
    eventSource.on(composerButtonAiRewriteEvent, () => requestLatestMessageRewrite(requestManualAiRewrite));
}
