// Owns Difference source selection only. No message, metadata or DOM mutation.
import { diffRuntimeState } from './state.js';

export const DIFF_SOURCE_SECTIONS = ['program', 'ai', 'manual'];

export function getVisibleDiffSections() {
    const { diffFilterEnabled, diffSelectedSources } = diffRuntimeState;
    if (diffFilterEnabled !== true) return null;
    return DIFF_SOURCE_SECTIONS.filter(section => diffSelectedSources.includes(section));
}

export function sameVisibleSections(left, right) {
    if (left === null || right === null) return left === right;
    return left.length === right.length && left.every((section, index) => section === right[index]);
}

export function filterDiffPairs(pairs, visibleSections) {
    return Array.isArray(visibleSections) ? pairs.filter(pair => visibleSections.includes(pair.section)) : pairs;
}

export function resetDiffSourceFilter() {
    diffRuntimeState.diffFilterEnabled = false;
    diffRuntimeState.diffFilterPanelOpen = false;
    diffRuntimeState.diffSelectedSources = [];
}

export function setDiffSourceFilterEnabled(enabled) {
    diffRuntimeState.diffFilterEnabled = enabled === true;
}
