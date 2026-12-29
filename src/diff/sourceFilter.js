// Pure source selection shared by the viewer and the comparison worker.

export const DIFF_SOURCE_SECTIONS = ['program', 'ai', 'manual'];

export function getVisibleDiffSections(selectedSources) {
    if (selectedSources === null) return null;
    return DIFF_SOURCE_SECTIONS.filter(section => selectedSources.includes(section));
}

export function sameVisibleSections(left, right) {
    if (left === null || right === null) return left === right;
    return left.length === right.length && left.every((section, index) => section === right[index]);
}

export function isDiffSectionVisible(section, visibleSections) {
    return !Array.isArray(visibleSections) || visibleSections.includes(section);
}
