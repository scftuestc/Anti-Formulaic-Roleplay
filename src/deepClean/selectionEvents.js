import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { bindSearchInput } from '../ui/searchInput.js';
import {
    getDeepCleanInitialSelection,
    setDeepCleanFinalSelection,
    setDeepCleanResourceChecked,
    setDeepCleanLocalOption,
} from './lifecycle.js';
import {
    formatDeepCleanBatchHint,
    getDeepCleanResourceResults,
    updateDeepCleanMessageScope,
    updateDeepCleanSelectionProjection,
} from './view.js';

export function bindDeepCleanSelectionEvents(renderDeepCleanSelection) {
    $(document).off('click', '[data-deep-clean-resource-tab]').on('click', '[data-deep-clean-resource-tab]', function() {
        const activeTab = String($(this).attr('data-deep-clean-resource-tab') || 'character');
        $('#blai-deep-clean-workspace').attr('data-deep-clean-active-resource', activeTab);
        renderDeepCleanSelection();
        $('[data-deep-clean-resource-tab][aria-selected="true"]').trigger('focus');
    });

    $(document).off('change', '[data-deep-clean-resource]').on('change', '[data-deep-clean-resource]', function() {
        const kind = String($(this).attr('data-deep-clean-resource') || '');
        const value = decodeURIComponent(String($(this).attr('data-deep-clean-value') || ''));
        const index = Number(this.getAttribute('data-deep-clean-index'));
        const selection = setDeepCleanResourceChecked(kind, index, value, this.checked);
        updateDeepCleanSelectionProjection(selection, { kind, input: this });
    });

    const cancelResourceSearch = bindSearchInput('[data-deep-clean-search]', input => {
        if (!input.isConnected) return;
        const kind = $(input).closest('[data-deep-clean-resource-panel]').attr('data-deep-clean-resource-panel');
        updateDeepCleanSelectionProjection(getDeepCleanInitialSelection(), { kind, searchOnly: true });
    });

    $(document).off('click', '[data-deep-clean-search-selection]').on('click', '[data-deep-clean-search-selection]', function() {
        const kind = String($(this).attr('data-deep-clean-search-selection') || '');
        const action = String($(this).attr('data-deep-clean-search-selection-action') || '');
        const selection = getDeepCleanInitialSelection();
        if (!selection || (action !== 'select' && action !== 'deselect')) return;
        // The input can be newer than the rendered rows while a search is pending.
        const results = getDeepCleanResourceResults(selection, kind);
        if (!results.hasCurrentSearchSelectionActions || !results.query.trim() || !results.indexes.length) return;
        cancelResourceSearch();
        const next = new Set(selection[results.selected]);
        for (const index of results.indexes) {
            const key = results.items[index][results.keyName];
            if (action === 'select') next.add(key);
            else next.delete(key);
        }
        updateDeepCleanSelectionProjection(setDeepCleanFinalSelection(kind, [...next]), { kind, results });
    });

    $(document).off('change', '[data-deep-clean-option]').on('change', '[data-deep-clean-option]', function() {
        const option = String($(this).attr('data-deep-clean-option') || '');
        const selection = setDeepCleanLocalOption(option, $(this).val());
        if (!selection) return;
        if (option === 'aiBatchMode') {
            const settings = getAppContext().extension_settings[extensionName];
            $('#blai-deep-clean-batch-hint').text(formatDeepCleanBatchHint(selection, settings.aiRewrite));
        }
        if (option === 'processingMode' || option === 'programApplyPolicy') {
            renderDeepCleanSelection(selection);
            $(`[data-deep-clean-option="${option}"]:checked`).trigger('focus');
        }
    });

    $(document).off('click', '[data-deep-clean-option-choice]').on('click', '[data-deep-clean-option-choice]', function() {
        const selection = setDeepCleanLocalOption(
            String($(this).attr('data-deep-clean-option-choice') || ''),
            String($(this).attr('data-deep-clean-option-value') || ''),
        );
        if (!selection) return;
        updateDeepCleanMessageScope(selection, getAppContext().extension_settings[extensionName].aiRewrite);
    });
}
