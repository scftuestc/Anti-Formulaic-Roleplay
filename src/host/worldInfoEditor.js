// Owns host-only World Info cache/editor synchronization. Resource writes stay in deepClean/apply/worldBook.js.

function isWorldEditorVisible() {
    const popup = document.querySelector('#WorldInfo');
    return Boolean(popup && (popup.offsetWidth || popup.offsetHeight));
}

export function createWorldInfoCacheSynchronizer({ worldInfoCache, showWorldEditor }) {
    return async function setWorldInfoCacheAndSyncEditor(name, data) {
        const previous = Map.prototype.get.call(worldInfoCache, name);
        worldInfoCache.set(name, data);
        if (!previous || previous === data || !previous.entries || !data?.entries) return;

        let changed = false;
        for (const [entryKey, entry] of Object.entries(data.entries)) {
            const live = previous.entries[entryKey];
            if (!live || live.content === entry?.content) continue;
            changed = true;
            const before = live.content;
            live.content = entry.content;
            const textarea = document.querySelector(`#world_entry_content_${entryKey}`);
            if (textarea && textarea.value === before) textarea.value = entry.content;
        }
        if (changed && isWorldEditorVisible()) {
            await showWorldEditor(name);
            for (const [entryKey, entry] of Object.entries(data.entries)) {
                const live = previous.entries[entryKey];
                if (!live || live.content !== entry?.content) continue;
                const textarea = document.querySelector(`#world_entry_content_${entryKey}`);
                if (textarea && textarea.value !== entry.content && textarea.value === live.content) {
                    textarea.value = entry.content;
                }
            }
        }
    };
}
