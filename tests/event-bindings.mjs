import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { bindEvents } from '../src/events.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { getMessageDiffMeta, writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { initAppContext } from '../src/host/appContext.js';
import { presetsRuntimeState } from '../src/presets/state.js';
import { installDocumentStub, installFakeHost, installHostEvents } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { attribute, markup, tagById } from './helpers/markup.mjs';

function bindControls(t, options = {}) {
    t.after(installDocumentStub());
    document.querySelectorAll = () => [];
    document.createElement = document.createDocumentFragment = () => ({ appendChild() {} });
    const { settings } = installFakeHost({ t, ...options });
    const events = installHostEvents(t, ['MESSAGE_SWIPE_DELETED']);
    window.setTimeout = () => {};
    const save = t.mock.fn();
    initAppContext({ saveSettingsDebounced: save });

    const handlers = new Map();
    const controls = new Map();
    function listeners(type, selector) {
        const key = type.split('.')[0] + ':' + selector;
        if (!handlers.has(key)) handlers.set(key, []);
        return handlers.get(key);
    }
    function $(selector) {
        if (controls.has(selector)) return controls.get(selector);
        const data = new Map();
        const node = {
            off(type, target = selector) {
                for (const id of String(target).split(/,\s*/u)) listeners(type, id).length = 0;
                return this;
            },
            on(type, target, callback) {
                if (typeof target === 'function') listeners(type, selector).push(target);
                else for (const id of target.split(/,\s*/u)) listeners(type, id).push(callback);
                return this;
            },
            val(value) { if (!arguments.length) return this.value; this.value = value; return this; },
            data(key, value) { if (arguments.length === 1) return data.get(key); data.set(key, value); return this; },
            is() { return false; },
        };
        for (const method of ['attr', 'find', 'text', 'prop', 'toggleClass', 'empty', 'append', 'remove', 'removeClass', 'removeAttr', 'closest']) {
            node[method] = () => node;
        }
        controls.set(selector, node);
        return node;
    }
    t.after(installGlobals({ $, Option: class {} }));
    bindEvents();
    function fire(type, selector, fields = {}) {
        const event = {
            preventDefault() { this.prevented = true; },
            stopPropagation() { this.stopped = true; },
            ...fields,
        };
        const callbacks = listeners(type, selector);
        assert.equal(callbacks.length, 1, type + ' ' + selector);
        callbacks[0].call(selector, event);
        return event;
    }
    return { settings, save, events, fire };
}

test('rebinding top-level events toggles once per click and renumbers Swipe history once per deletion', async t => {
    const msg = { is_user: false, mes: 'kept', swipe_id: 1, swipes: ['removed', 'kept'] };
    writeMessageDiffProgram(msg, 'swipe:1', 'original', 'kept');
    const saves = [];
    const { settings, save, events, fire } = bindControls(t, {
        chat: [msg], context: { saveChat: async () => saves.push(structuredClone(msg)) },
    });
    t.after(resetIncrementalChatSaveState);
    bindEvents();
    const before = settings.skipUserMessages;
    fire('click', '#blai-skip-user-toggle');
    assert.equal(settings.skipUserMessages, !before);
    assert.equal(save.mock.callCount(), 1);
    msg.swipes.shift();
    msg.swipe_id = 0;
    events.emit('MESSAGE_SWIPE_DELETED', { messageId: 0, swipeId: 0 });
    await flushIncrementalChatSave();
    assert.equal(getMessageDiffMeta(msg)?.originalMes, 'original');
    assert.equal(getMessageDiffMeta(msg, 'swipe:1'), null);
    assert.deepEqual(saves, [msg]);
});

test('Ctrl+S and Command+S apply the prompt once while plain keys and Escape leave the draft alone', t => {
    const { fire, settings, save } = bindControls(t);
    const field = '#blai-ai-prompt-expanded';
    const original = settings.aiRewrite.promptTemplate;
    $(field).val('draft');
    for (const key of ['s', 'Escape']) {
        const event = fire('keydown', field, { key });
        assert.ok(!event.prevented && !event.stopped);
    }
    assert.equal(settings.aiRewrite.promptTemplate, original);
    assert.equal(save.mock.callCount(), 0);
    for (const [index, keys] of [{ key: 's', ctrlKey: true }, { key: 'S', metaKey: true }].entries()) {
        const draft = 'draft ' + index;
        $(field).val(draft);
        assert.equal(fire('keydown', field, keys).prevented, true);
        assert.equal(settings.aiRewrite.promptTemplate, draft);
        assert.equal($('#blai-ai-prompt').val(), draft);
        assert.equal(save.mock.callCount(), index + 1);
    }
});

test('Enter imports a named preset once without switching, Escape keeps the import draft', t => {
    const { fire, settings, save } = bindControls(t);
    const original = { ...presetsRuntimeState };
    t.after(() => Object.assign(presetsRuntimeState, original));
    const active = settings.activePreset;
    const draft = { rules: [{ name: 'Imported', enabled: true, subRules: [] }] };
    presetsRuntimeState.importPresetDraft = draft;
    const field = '#blai-import-preset-name';
    $(field).val('  Added  ');
    const escape = fire('keydown', field, { key: 'Escape' });
    assert.ok(!escape.prevented && !escape.stopped);
    assert.equal(presetsRuntimeState.importPresetDraft, draft);
    assert.equal(save.mock.callCount(), 0);
    assert.equal(fire('keydown', field, { key: 'Enter' }).prevented, true);
    assert.deepEqual(settings.presets.Added.rules, draft.rules);
    assert.equal(settings.activePreset, active);
    assert.equal(presetsRuntimeState.importPresetDraft, null);
    assert.equal(save.mock.callCount(), 1);
});

test('Scope mode buttons save changes and closing the main window clears the tag draft', t => {
    const { settings, save, fire } = bindControls(t);
    for (const [id, mode] of [['blai-scope-mode-cleanse', 'cleanse-inside'], ['blai-scope-mode-protect', 'protect']]) {
        $('#' + id).data('mode', attribute(tagById(id), 'data-mode'));
        fire('click', '#' + id);
        assert.equal(settings.scopeTagMode, mode);
    }
    assert.equal(save.mock.callCount(), 2);
    const input = $('#blai-scope-tag-input').val('draft').data('scope-edit-id', 'editing');
    fire('click', '#blai-close-btn');
    assert.equal(input.val(), '');
    assert.equal(input.data('scope-edit-id'), '');
    assert.equal(save.mock.callCount(), 2);
});

test('removed scope modal controls and legacy keyboard hooks stay absent', () => {
    const source = ['scope/events', 'scope/view', 'ui/shell'].map(path =>
        readFileSync(new URL('../src/' + path + '.js', import.meta.url), 'utf8')).join('\n');
    for (const id of [
        'blai-scope-tags-btn', 'blai-scope-tag-menu-open', 'blai-scope-tag-action-menu',
        'blai-scope-tag-mode-toggle', 'blai-scope-tags-close', 'blai-scope-tags-modal',
    ]) {
        assert.ok(!markup.includes(id) && !source.includes('#' + id), id);
    }
    const aiEvents = readFileSync(new URL('../src/aiRewrite/settingsEvents.js', import.meta.url), 'utf8');
    assert.doesNotMatch(aiEvents, /keydown\.blaiAiGenerationModal/u);
});

test('Difference limit input keeps its main-page Enter and Escape behavior', t => {
    const { fire, settings, save } = bindControls(t);
    const field = '#blai-diff-limit-input';
    assert.equal(attribute(tagById(field.slice(1)), 'data-blai-local-escape'), '');
    const original = settings.diffTrackedMessageLimit;
    $(field).val('7');
    const escape = fire('keydown', field, { key: 'Escape' });
    assert.ok(escape.prevented && escape.stopped);
    assert.equal($(field).val(), original);
    assert.equal(settings.diffTrackedMessageLimit, original);
    assert.equal(save.mock.callCount(), 0);
    $(field).val('7');
    assert.equal(fire('keydown', field, { key: 'Enter' }).prevented, true);
    assert.equal(settings.diffTrackedMessageLimit, 7);
    fire('keydown', field, { key: 'Enter' });
    assert.equal(save.mock.callCount(), 1);
});
