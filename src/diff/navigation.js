// Viewer-local navigation and search marks. Never retain DOM references between renders.
import { diffRuntimeState, refreshDiffViewer, resetDiffSourceFilter } from './state.js';
import { bindSearchInput } from '../ui/searchInput.js';
import { clearSearchState, findSearchHitMarks, syncSearchCount, filterSearchBlocks } from './search.js';
import { DIFF_SOURCE_SECTIONS } from './sourceFilter.js';

export function bindDiffNavigation() {
    let searchHitMarks = [];

    const syncDiffSourceFilterUi = () => {
        document.querySelectorAll('[data-blai-diff-filter-source]').forEach(chip => {
            const selected = diffRuntimeState.diffSelectedSources?.includes(chip.getAttribute('data-blai-diff-filter-source')) ?? false;
            $(chip).attr('aria-pressed', String(selected)).toggleClass('is-active', selected);
        });
    };

    const getDiffEntryTarget = (item) => item?.closest?.('.blai-diff-entry') || item;
    const getChangeKey = item => {
        const group = item.getAttribute('data-blai-diff-group');
        return group == null ? item : item.getAttribute('data-blai-diff-section') + ':' + group;
    };

    const getVisibleNavigableItems = () => {
        const content = document.getElementById('blai-diff-modal-content');
        const items = content?.querySelectorAll('del.blai-diff-change, ins.blai-diff-change, mark.blai-diff-ai-unchanged') || [];
        const seen = new Set();
        return Array.from(items).filter(item => {
            if (item.closest?.('.blai-diff-entry')?.hidden) return false;
            const key = getChangeKey(item);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    };

    const syncDiffCounts = (items = getVisibleNavigableItems()) => {
        syncDiffNavCount(items.length);
        const counts = { program: 0, ai: 0, manual: 0 };
        for (const item of items) {
            const section = item.getAttribute('data-blai-diff-section');
            if (Object.hasOwn(counts, section)) counts[section]++;
        }
        for (const section of DIFF_SOURCE_SECTIONS) {
            $('#blai-diff-stat-' + section).text(String(counts[section]));
        }
    };

    const highlightDiffItem = (items, index) => {
        if (index < 0) return;
        const content = document.getElementById('blai-diff-modal-content');
        const item = items[index];
        diffRuntimeState.diffNavIndex = index;
        content.querySelectorAll('.blai-diff-nav-current').forEach(node => node.classList.remove('blai-diff-nav-current'));
        getDiffEntryTarget(item).classList.add('blai-diff-nav-current');
        syncDiffNavCount(items.length);
        scrollToDiffItem(item);
    };

    const syncDiffSearchUi = (items) => {
        const enabled = diffRuntimeState.diffSearchMode === true;
        $('#blai-diff-search-row').prop('hidden', !enabled);
        $('#blai-diff-search-toggle').attr('aria-expanded', String(enabled)).toggleClass('is-active', enabled);
        $('#blai-diff-only-matches').prop('checked', diffRuntimeState.diffOnlyMatches !== false);
        syncDiffCounts(items);
        syncDiffSourceFilterUi();
        if (!enabled) $('#blai-diff-search-input').val('');
        syncSearchCount(searchHitMarks.length);
    };

    const syncDiffNavCount = (count) => {
        const current = diffRuntimeState.diffNavIndex < 0 ? 0 : Math.min(diffRuntimeState.diffNavIndex + 1, count);
        $('#blai-diff-nav-count').text(`${current} / ${count}`);
        $('#blai-diff-nav-prev, #blai-diff-nav-next').prop('disabled', count === 0);
        $('#blai-diff-nav-summary').text(`${count} 处改动 · ${diffRuntimeState.diffViewModeHint || ''}`);
    };

    const scrollToDiffItem = (item) => {
        if (!item?.isConnected) return;
        const target = getDiffEntryTarget(item);
        target.scrollIntoView?.({ block: 'center', behavior: 'instant' });
        if (target !== item) item.scrollIntoView?.({ block: 'center', behavior: 'instant' });
    };

    const navigateDiffItems = (delta) => {
        const items = getVisibleNavigableItems();
        if (!items.length) return;
        const current = diffRuntimeState.diffNavIndex;
        const next = current < 0 ? (delta > 0 ? 0 : items.length - 1) : (current + delta + items.length) % items.length;
        highlightDiffItem(items, next);
    };

    const navigateSearchHits = (delta) => {
        if (!searchHitMarks.length) return;
        const current = diffRuntimeState.diffSearchIndex;
        const next = current < 0 ? (delta > 0 ? 0 : searchHitMarks.length - 1)
            : (current + delta + searchHitMarks.length) % searchHitMarks.length;
        diffRuntimeState.diffSearchIndex = next;
        syncSearchCount(searchHitMarks.length);
        $('#blai-diff-modal-content .blai-diff-search-current').removeClass('blai-diff-search-current');
        searchHitMarks[next].classList.add('blai-diff-search-current');
        scrollToDiffItem(searchHitMarks[next]);
    };

    const runDiffSearch = (query) => {
        const content = document.getElementById('blai-diff-modal-content');
        if (!content) return;
        diffRuntimeState.diffSearchQuery = String(query || '');
        diffRuntimeState.diffSearchIndex = -1;
        diffRuntimeState.diffNavIndex = -1;
        searchHitMarks = findSearchHitMarks(content, query);
        filterSearchBlocks(content, diffRuntimeState.diffSearchQuery, searchHitMarks.length);
        syncDiffCounts();
        if (searchHitMarks.length) navigateSearchHits(1);
        else syncSearchCount(searchHitMarks.length);
    };

    const cancelSearch = bindSearchInput('#blai-diff-search-input', input => runDiffSearch(input.value));
    const clearDiffSearch = () => {
        cancelSearch();
        const content = document.getElementById('blai-diff-modal-content');
        clearSearchState(content);
        searchHitMarks = [];
    };

    const setDiffSearchMode = (enabled) => {
        if (enabled !== true) clearDiffSearch();
        diffRuntimeState.diffSearchMode = enabled === true;
        syncDiffSearchUi();
        if (diffRuntimeState.diffSearchMode) $('#blai-diff-search-input').trigger('focus');
    };

    const onContentRendered = (searchable) => {
        searchHitMarks = [];
        if (searchable && diffRuntimeState.diffSearchMode) runDiffSearch(diffRuntimeState.diffSearchQuery);
        else syncDiffSearchUi(searchable ? getVisibleNavigableItems() : []);
    };
    syncDiffSearchUi();

    $(document).off('click', '[data-blai-diff-filter-source]').on('click', '[data-blai-diff-filter-source]', function() {
        const source = this.getAttribute('data-blai-diff-filter-source');
        if (!DIFF_SOURCE_SECTIONS.includes(source)) return;
        const selected = new Set(diffRuntimeState.diffSelectedSources);
        if (selected.has(source)) selected.delete(source);
        else selected.add(source);
        diffRuntimeState.diffSelectedSources = [...selected];
        syncDiffSourceFilterUi();
        refreshDiffViewer();
    });
    $(document).off('click', '#blai-diff-filter-clear').on('click', '#blai-diff-filter-clear', () => {
        resetDiffSourceFilter();
        syncDiffSourceFilterUi();
        refreshDiffViewer();
    });

    $(document).off('click', '#blai-diff-nav-prev').on('click', '#blai-diff-nav-prev', () => navigateDiffItems(-1));
    $(document).off('click', '#blai-diff-nav-next').on('click', '#blai-diff-nav-next', () => navigateDiffItems(1));
    $(document).off('click', '#blai-diff-search-toggle').on('click', '#blai-diff-search-toggle', () => setDiffSearchMode(diffRuntimeState.diffSearchMode !== true));
    $(document).off('click', '#blai-diff-search-back').on('click', '#blai-diff-search-back', () => setDiffSearchMode(false));
    $(document).off('click', '[data-blai-diff-locate-entry]').on('click', '[data-blai-diff-locate-entry]', function() {
        const index = Number(this.getAttribute('data-blai-diff-locate-entry'));
        const entry = document.querySelector(`[data-blai-diff-entry-index="${index}"]`);
        const item = entry?.querySelector('del.blai-diff-change, ins.blai-diff-change, mark.blai-diff-ai-unchanged');
        if (!item) return;
        const items = getVisibleNavigableItems();
        const key = getChangeKey(item);
        highlightDiffItem(items, items.findIndex(candidate => getChangeKey(candidate) === key));
    });
    $(document).off('click', '#blai-diff-search-prev').on('click', '#blai-diff-search-prev', () => navigateSearchHits(-1));
    $(document).off('click', '#blai-diff-search-next').on('click', '#blai-diff-search-next', () => navigateSearchHits(1));
    $(document).off('change', '#blai-diff-only-matches').on('change', '#blai-diff-only-matches', function() {
        diffRuntimeState.diffOnlyMatches = this.checked;
        diffRuntimeState.diffNavIndex = -1;
        filterSearchBlocks(document.getElementById('blai-diff-modal-content'), diffRuntimeState.diffSearchQuery, searchHitMarks.length);
        syncDiffCounts();
    });

    return { onContentRendered, clearDiffSearch, cancelSearch };
}
