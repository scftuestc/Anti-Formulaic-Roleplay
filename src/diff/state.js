/** Transient viewer interaction only. Comparisons are derived from the selected branch. */
import { getAppContext } from '../host/appContext.js';
import { getMessageDiffMeta } from './messageMeta.js';

export const diffRuntimeState = {
    currentMessage: null,
    diffModalRefresh: null,
    diffModalClose: null,
    diffRelatedRuleMode: false,
    // null shows all sources. An empty selection deliberately shows none.
    diffSelectedSources: null,
    diffNavIndex: -1,
    diffViewModeHint: '',
    diffSearchMode: false,
    diffSearchQuery: '',
    diffSearchIndex: -1,
    diffOnlyMatches: true,
};

export function getDiffMessageByIndex(index) {
    const { chat } = getAppContext();
    return Array.isArray(chat) && Number.isInteger(index) && index >= 0 && index < chat.length ? chat[index] : null;
}

export function getCurrentDiffIndex() {
    if (!diffRuntimeState.currentMessage) return -1;
    const chat = getAppContext().chat;
    return Array.isArray(chat) ? chat.indexOf(diffRuntimeState.currentMessage) : -1;
}

export function refreshDiffViewer(index) {
    const selectedIndex = getCurrentDiffIndex();
    if (selectedIndex < 0) {
        if (diffRuntimeState.currentMessage) resetDiffRuntimeState();
        return;
    }
    if (index === undefined || index === selectedIndex) diffRuntimeState.diffModalRefresh?.(selectedIndex);
}

export function resetDiffSourceFilter() {
    diffRuntimeState.diffSelectedSources = null;
}

export function resetDiffSearchState() {
    diffRuntimeState.diffSearchMode = false;
    diffRuntimeState.diffSearchQuery = '';
    diffRuntimeState.diffSearchIndex = -1;
}

export function closeDiffViewer() {
    diffRuntimeState.currentMessage = null;
    resetDiffSourceFilter();
    diffRuntimeState.diffRelatedRuleMode = false;
    diffRuntimeState.diffNavIndex = -1;
    diffRuntimeState.diffViewModeHint = '';
    if (diffRuntimeState.diffModalClose) diffRuntimeState.diffModalClose();
    else resetDiffSearchState();
}

export function resetDiffRuntimeState() {
    closeDiffViewer();
    diffRuntimeState.diffOnlyMatches = true;
}

export function getDiffComparisonForMessage(index, section) {
    const msg = getDiffMessageByIndex(index);
    const meta = getMessageDiffMeta(msg);
    if (!meta) return null;
    if (section === 'ai') {
        return meta.aiMes === null ? null : { oldText: meta.originalMes, newText: meta.aiMes, ...(meta.aiUnchanged?.length ? { aiUnchanged: meta.aiUnchanged } : {}) };
    }
    return section === 'program'
        ? { oldText: meta.aiMes ?? meta.originalMes, newText: meta.programMes }
        : section === 'manual'
            ? { oldText: meta.programMes, newText: String(msg?.mes ?? '') }
            : null;
}
