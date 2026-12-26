// Owns host-only World Info cache/editor synchronization. Resource writes stay in deepClean/apply/worldBook.js.

function currentEditor(name) {
    const selected = document.getElementById('world_editor_select')?.selectedOptions?.[0];
    if (!selected?.value || selected.text !== name) return null;
    // Luker exposes the rendered book separately while a selection is loading.
    const list = document.getElementById('world_popup_entries_list');
    const rendered = list && globalThis.jQuery?.(list);
    const renderedName = rendered?.data('worldEntryRenderName');
    if (renderedName != null && renderedName !== name) return null;
    return { entries: rendered?.data('worldEntryRenderData')?.entries };
}

function contentField(key, entry) {
    return document.getElementById(`world_entry_content_${entry.uid ?? key}`);
}

function hasDraft(entries, before, data) {
    if (!entries) return false;
    return Object.entries(entries).some(([key, entry]) => entry?.content !== before.entries[key]?.content
        && entry?.content !== data.entries[key]?.content);
}

export function createWorldInfoCacheSynchronizer({ worldInfoCache, showWorldEditor }) {
    return async function setWorldInfoCacheAndSyncEditor(name, data, { before, changes }) {
        const previous = Map.prototype.get.call(worldInfoCache, name);
        const editor = currentEditor(name);
        const cacheDraft = hasDraft(previous?.entries, before, data);
        let draft = cacheDraft || hasDraft(editor?.entries, before, data);
        // A full redraw would also replace unrelated, unsaved textareas.
        if (editor) {
            for (const [key, entry] of Object.entries(before.entries)) {
                if (!entry) continue;
                const field = contentField(key, entry);
                if (field && field.value !== entry.content && field.value !== data.entries[key]?.content) draft = true;
            }
        }
        if (!cacheDraft) worldInfoCache.set(name, data);
        const updates = [];
        for (const { locator: { entryKey: key }, originalText } of changes) {
            const entry = data.entries[key];
            if (entry.content === originalText) continue;
            for (const entries of [previous?.entries, editor?.entries]) {
                const live = entries?.[key];
                if (live && live.content === originalText) live.content = entry.content;
            }
            updates.push({ key, entry, originalText });
        }
        function projectFields() {
            for (const { key, entry, originalText } of updates) {
                const field = contentField(key, entry);
                if (field && field.value === originalText) field.value = entry.content;
            }
        }
        if (editor) projectFields();
        if (draft) throw new Error('世界书存在未同步的本地草稿');
        if (!editor || !updates.length) return;
        const popup = document.querySelector('#WorldInfo');
        if (popup && (popup.offsetWidth || popup.offsetHeight)) {
            await showWorldEditor(name);
            if (currentEditor(name)) projectFields();
        }
    };
}
