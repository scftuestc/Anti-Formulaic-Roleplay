// Owns Scope tag and group actions and their settings-save boundary.
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { confirmAction, showToast } from '../ui/notifications.js';
import {
    openScopeTagEditor, renderScopeTagGroupOptions, renderScopeTagsModal,
    resetScopeTagEditor, setScopeTagError,
} from './view.js';
import {
    DEFAULT_SCOPE_TAG_GROUP_ID, createScopeTagGroupId, createScopeTagId, getBuiltinScopeTagKeyForStartTag,
    getCotScopeTagBuiltinKeys, isCotScopeTagEntry, mergeScopeTagsWithBuiltins,
    normalizeScopeTagBuiltinDismissedList, normalizeScopeTagCollapsedGroupList,
    normalizeScopeTagGroupList, parseScopeTagInput,
} from './model.js';

function parseScopeTagDraft(rawInput, label = '') {
    const text = String(rawInput || '').trim();
    if (!text) return parseScopeTagInput('');
    const [source, ...inlineLabel] = text.split('//');
    const start = `<${source.trim().replace(/[<>]/g, '')}>`;
    const note = label.trim() || inlineLabel.join('//').trim();
    return parseScopeTagInput(note ? `${start}//${note}` : start);
}

function assignKnownGroups(tags, groups) {
    const ids = new Set(groups.map(group => group.id));
    return tags.map(tag => ids.has(tag.groupId) ? tag : { ...tag, groupId: DEFAULT_SCOPE_TAG_GROUP_ID });
}

export function bindScopeEvents() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const getGroups = () => normalizeScopeTagGroupList(settings.scopeTagGroups);
    const getTags = () => mergeScopeTagsWithBuiltins(settings.scopeTags, settings.scopeTagBuiltinDismissed);
    const getEditId = () => $('#blai-scope-tag-input').data('scope-edit-id') || '';

    function saveAndRender(closeEditor = false) {
        saveSettingsDebounced();
        if (closeEditor) resetScopeTagEditor();
        else renderScopeTagsModal();
    }

    function persistScopeTags(tags, { dismissed = settings.scopeTagBuiltinDismissed, closeEditor = false } = {}) {
        settings.scopeTagGroups = getGroups();
        const merged = mergeScopeTagsWithBuiltins(tags, dismissed);
        const represented = new Set(merged.map(tag => tag.builtinKey));
        settings.scopeTagBuiltinDismissed = normalizeScopeTagBuiltinDismissedList(dismissed)
            .filter(key => !represented.has(key));
        settings.scopeTags = assignKnownGroups(merged, settings.scopeTagGroups);
        saveAndRender(closeEditor);
    }

    function saveScopeTag(rawInput, { editId = '', label = '', groupId = DEFAULT_SCOPE_TAG_GROUP_ID } = {}) {
        const parsed = parseScopeTagDraft(rawInput, label);
        if (!parsed.ok) return parsed.error.message;
        const { startTag, endTag, label: note } = parsed.value;
        const tags = getTags();
        if (tags.some(tag => tag.startTag === startTag && tag.id !== editId)) {
            return '该范围标签已存在，无需重复添加。';
        }

        const index = editId ? tags.findIndex(tag => tag.id === editId) : tags.length;
        if (index < 0) return '该范围标签已不存在。';
        const current = tags[index];
        const builtinKey = getBuiltinScopeTagKeyForStartTag(startTag) || current?.builtinKey;
        const dismissed = normalizeScopeTagBuiltinDismissedList(settings.scopeTagBuiltinDismissed);
        // A renamed built-in retains its identity unless the new name belongs to another built-in.
        if (current?.builtinKey && current.builtinKey !== builtinKey) dismissed.push(current.builtinKey);
        tags[index] = {
            id: editId || createScopeTagId(), startTag, endTag, label: note,
            groupId, enabled: current?.enabled !== false, builtinKey,
        };
        persistScopeTags(tags, { dismissed, closeEditor: !!editId });
        showToast(editId ? '范围标签已更新' : '范围标签已添加');
        return '';
    }

    function saveEditor() {
        const error = saveScopeTag($('#blai-scope-tag-input').val(), {
            editId: getEditId(),
            label: $('#blai-scope-tag-label-input').val(),
            groupId: $('#blai-scope-tag-group-select').val(),
        });
        if (error) setScopeTagError(error);
        return !error;
    }

    function saveQuickTag(event) {
        if (event.type === 'keydown' && event.key !== 'Enter') return;
        event.preventDefault();
        const $input = $('#blai-scope-quick-input');
        const text = String($input.val() || '').trim();
        const error = text ? saveScopeTag(text) : '先输入范围标签';
        if (error) {
            showToast(error);
            $input.trigger('focus');
            return;
        }
        $input.val('');
    }

    function editTag(event) {
        event.preventDefault();
        const id = $(this).attr('data-id');
        const tag = getTags().find(tag => tag.id === id);
        if (tag) openScopeTagEditor(tag, getGroups());
    }

    function toggleTag() {
        const id = $(this).attr('data-id');
        const enabled = $(this).prop('checked');
        const tags = getTags();
        const cot = isCotScopeTagEntry(tags.find(tag => tag.id === id));
        for (const tag of tags) {
            if (tag.id === id || (cot && isCotScopeTagEntry(tag))) tag.enabled = enabled;
        }
        persistScopeTags(tags);
    }

    async function deleteTag(event) {
        event.preventDefault();
        const id = $(this).attr('data-id');
        const tag = getTags().find(tag => tag.id === id);
        if (!tag) return;
        const cot = isCotScopeTagEntry(tag);
        const displayName = cot ? '<thinking> OR <think>' : tag.startTag;
        if (!await confirmAction(`确定删除范围标签 ${displayName} 吗？`)) return;

        const dismissed = normalizeScopeTagBuiltinDismissedList(settings.scopeTagBuiltinDismissed);
        if (cot) dismissed.push(...getCotScopeTagBuiltinKeys());
        else if (tag.builtinKey) dismissed.push(tag.builtinKey);
        const remaining = getTags().filter(item => cot ? !isCotScopeTagEntry(item) : item.id !== id);
        persistScopeTags(remaining, { dismissed, closeEditor: getEditId() === id });
        showToast('范围标签已删除');
    }

    function persistGroups(groups) {
        settings.scopeTagGroups = normalizeScopeTagGroupList(groups);
        settings.scopeTagCollapsedGroups = normalizeScopeTagCollapsedGroupList(
            settings.scopeTagCollapsedGroups, settings.scopeTagGroups,
        );
        settings.scopeTags = assignKnownGroups(getTags(), settings.scopeTagGroups);
        saveAndRender();
        renderScopeTagGroupOptions(settings.scopeTagGroups);
    }

    function addGroup() {
        const group = { id: createScopeTagGroupId(), name: '未命名分组' };
        $('#blai-scope-tags-list').addClass('blai-is-group-manage-mode');
        persistGroups([...getGroups(), group]);
        window.setTimeout(() => {
            $(`#blai-scope-tags-list .blai-clean-group-name-input[data-group-id="${group.id}"]`)
                .trigger('focus').trigger('select');
        }, 20);
    }

    function toggleGroupCollapsed(event) {
        if ($(this).hasClass('is-managing') || $(event.target).closest('.blai-clean-group-switch').length) return;
        event.preventDefault();
        const id = $(this).closest('.blai-clean-tag-group').attr('data-group-id');
        if (!id) return;
        const groups = getGroups();
        const collapsed = new Set(normalizeScopeTagCollapsedGroupList(settings.scopeTagCollapsedGroups, groups));
        if (collapsed.has(id)) collapsed.delete(id);
        else collapsed.add(id);
        settings.scopeTagCollapsedGroups = normalizeScopeTagCollapsedGroupList([...collapsed], groups);
        saveAndRender();
    }

    function toggleGroupTags(event) {
        event.preventDefault();
        event.stopPropagation();
        const id = $(this).attr('data-group-id');
        if (!id || $(this).prop('disabled')) return;
        const enabled = $(this).attr('aria-pressed') === 'false';
        const tags = assignKnownGroups(getTags(), getGroups());
        const changes = tags.filter(tag => tag.groupId === id && tag.enabled !== enabled);
        if (!changes.length) return;
        for (const tag of changes) tag.enabled = enabled;
        persistScopeTags(tags);
    }

    function renameGroup() {
        const id = $(this).attr('data-group-id');
        const name = $(this).val().trim();
        const groups = getGroups();
        const group = groups.find(item => item.id === id);
        if (!group || !name) return;
        group.name = name;
        settings.scopeTagGroups = normalizeScopeTagGroupList(groups);
        saveSettingsDebounced();
        renderScopeTagGroupOptions(settings.scopeTagGroups);
    }

    function restoreEmptyGroupName() {
        if ($(this).val().trim()) return;
        const id = $(this).attr('data-group-id');
        const group = getGroups().find(item => item.id === id);
        if (group) $(this).val(group.name);
    }

    function moveGroup(id, offset) {
        const groups = getGroups();
        const index = groups.findIndex(group => group.id === id);
        const target = index + offset;
        if (index < 0 || target < 0 || target >= groups.length) return;
        [groups[index], groups[target]] = [groups[target], groups[index]];
        persistGroups(groups);
    }

    async function deleteGroup() {
        const id = $(this).attr('data-group-id');
        if (!id || id === DEFAULT_SCOPE_TAG_GROUP_ID) return;
        const group = getGroups().find(item => item.id === id);
        if (!group || !await confirmAction(`确定删除分组 "${group.name}" 吗？\n该分组内的标签会移至默认分组。`)) return;
        persistGroups(getGroups().filter(item => item.id !== id));
    }

    function setScopeTagMode() {
        const mode = $(this).data('mode') === 'cleanse-inside' ? 'cleanse-inside' : 'protect';
        if (settings.scopeTagMode === mode) return renderScopeTagsModal();
        settings.scopeTagMode = mode;
        saveAndRender();
    }

    function bind(type, selector, handler) {
        $(document).off(type, selector).on(type, selector, handler);
    }

    bind('click', '#blai-scope-group-add', addGroup);
    bind('click', '#blai-scope-group-manage-open', () => {
        $('#blai-scope-tags-list').toggleClass('blai-is-group-manage-mode');
        renderScopeTagsModal();
    });
    bind('click', '.blai-clean-tag-group-header', toggleGroupCollapsed);
    bind('click', '.blai-clean-group-switch', toggleGroupTags);
    bind('input', '.blai-clean-group-name-input', renameGroup);
    bind('blur', '.blai-clean-group-name-input', restoreEmptyGroupName);
    bind('keydown', '.blai-clean-group-name-input', function(event) {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        $(this).trigger('blur');
    });
    bind('click', '.blai-clean-group-move-up', function() { moveGroup($(this).attr('data-group-id'), -1); });
    bind('click', '.blai-clean-group-move-down', function() { moveGroup($(this).attr('data-group-id'), 1); });
    bind('click', '.blai-clean-group-delete', deleteGroup);
    bind('click', '#blai-scope-mode-protect, #blai-scope-mode-cleanse', setScopeTagMode);
    bind('click', '#blai-scope-tag-add-quick', saveQuickTag);
    bind('keydown', '#blai-scope-quick-input', saveQuickTag);
    bind('click', '#blai-scope-tag-reset', resetScopeTagEditor);
    bind('click', '#blai-scope-tag-save', saveEditor);
    bind('keydown', '#blai-scope-tag-input, #blai-scope-tag-label-input', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        saveEditor();
    });
    bind('click', '.blai-clean-tag-copy, .blai-clean-tag-edit', editTag);
    bind('change', '.blai-clean-tag-toggle-input', toggleTag);
    bind('click', '.blai-clean-tag-delete', deleteTag);
}
