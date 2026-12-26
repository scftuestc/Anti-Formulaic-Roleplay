/** Transient viewer interaction only. Comparisons are derived from the selected branch. */
import { getAppContext } from '../host/appContext.js';
import { getMessageDiffMeta } from './messageMeta.js';
import { resetDiffSourceFilter } from './sourceFilter.js';

export const diffRuntimeState = {
    currentMessage: null,
    diffModalRefresh: null,
    diffModalClose: null,
    diffRelatedRuleMode: false,
    diffFilterEnabled: false,
    diffFilterPanelOpen: false,
    diffSelectedSources: [],
    diffNavIndex: -1,
    diffSearchMode: false,
    diffSearchQuery: '',
    diffSearchIndexes: [],
    diffSearchIndex: -1,
    diffOnlyMatches: true,
};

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

export function resetDiffRuntimeState() {
    diffRuntimeState.diffModalClose?.();
    diffRuntimeState.currentMessage = null;
    resetDiffSourceFilter();
    diffRuntimeState.diffRelatedRuleMode = false;
    diffRuntimeState.diffFilterEnabled = false;
    diffRuntimeState.diffFilterPanelOpen = false;
    diffRuntimeState.diffSelectedSources = [];
    diffRuntimeState.diffNavIndex = -1;
    diffRuntimeState.diffSearchMode = false;
    diffRuntimeState.diffSearchQuery = '';
    diffRuntimeState.diffSearchIndexes = [];
    diffRuntimeState.diffSearchIndex = -1;
    diffRuntimeState.diffOnlyMatches = true;
}

export function getDiffComparisonForMessage(index, section) {
    const msg = getAppContext().chat?.[index];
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
