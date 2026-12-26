import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { bindEvents } from '../src/events.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { getMessageDiffMeta, writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { installDocumentStub, installFakeHost, installHostEvents } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';

const aiEvents = readFileSync(new URL('../src/aiRewrite/settingsEvents.js', import.meta.url), 'utf8');
const presetEvents = readFileSync(new URL('../src/presets/events.js', import.meta.url), 'utf8');
const scopeEvents = readFileSync(new URL('../src/scope/events.js', import.meta.url), 'utf8');
const scopeView = readFileSync(new URL('../src/scope/view.js', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../src/ui/shell.js', import.meta.url), 'utf8');
const diffEvents = readFileSync(new URL('../src/diff/events.js', import.meta.url), 'utf8');
const topLevelEvents = readFileSync(new URL('../src/events.js', import.meta.url), 'utf8');
const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');

test('rebinding top-level events toggles once per click and renumbers Swipe history once per deletion', async t => {
    const previous = { ...getAppContext() };
    t.after(() => initAppContext(previous));
    t.after(installDocumentStub());
    document.querySelectorAll = () => [];
    document.createElement = document.createDocumentFragment = () => ({ appendChild() {} });
    const msg = { is_user: false, mes: 'kept', swipe_id: 1, swipes: ['removed', 'kept'] };
    writeMessageDiffProgram(msg, 'swipe:1', 'original', 'kept');
    const saves = [];
    const { settings } = installFakeHost({ chat: [msg], context: { saveChat: async () => saves.push(structuredClone(msg)) } });
    t.after(resetIncrementalChatSaveState);
    const events = installHostEvents(t, ['MESSAGE_SWIPE_DELETED']);
    const save = t.mock.fn();
    initAppContext({ saveSettingsDebounced: save });
    const handlers = [];
    const selector = '#blai-skip-user-toggle';
    const controls = {
        off(type, target) {
            if (type === 'click' && target === selector) handlers.length = 0;
            return this;
        },
        on(type, target, callback) {
            if (type === 'click' && target === selector) handlers.push(callback);
            return this;
        },
        attr() { return this; },
        find() { return this; },
        text() { return this; },
        val() { return this; },
        prop() { return this; },
        toggleClass() { return this; },
        empty() { return this; },
        append() { return this; },
        remove() { return this; },
        is() { return false; },
    };
    t.after(installGlobals({ $: () => controls, Option: class {} }));
    bindEvents();
    bindEvents();
    const before = settings.skipUserMessages;
    for (const handler of handlers) handler({ preventDefault() {} });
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

function readHandler(source, selector, nextSelector) {
    const start = source.indexOf(selector);
    assert.notEqual(start, -1, `missing ${selector}`);
    const end = source.indexOf(nextSelector, start + selector.length);
    assert.notEqual(end, -1, `missing handler boundary ${nextSelector}`);
    return source.slice(start, end);
}

test('prompt and import keyboard handlers retain save actions without duplicate Escape branches', () => {
    const prompt = readHandler(
        aiEvents,
        "$(document).off('keydown', '#blai-ai-prompt-expanded')",
        "$(document).off('click', '#blai-ai-api-key-reveal')",
    );
    assert.match(prompt, /e\.ctrlKey \|\| e\.metaKey/u);
    assert.match(prompt, /applyAiPromptEditor\(\)/u);
    assert.doesNotMatch(prompt, /e\.key === 'Escape'/u);
    assert.doesNotMatch(aiEvents, /keydown\.blaiAiGenerationModal/u);

    const importName = readHandler(
        presetEvents,
        "$(document).off('keydown', '#blai-import-preset-name')",
        '\n}',
    );
    assert.match(importName, /e\.key === 'Enter'/u);
    assert.match(importName, /importPresetOnly\(\)/u);
    assert.doesNotMatch(importName, /e\.key === 'Escape'/u);
});

test('Scope bindings omit removed modal triggers but retain current mode and reset flows', () => {
    for (const selector of [
        '#blai-scope-tags-btn',
        '#blai-scope-tag-menu-open',
        '#blai-scope-tag-action-menu',
        '#blai-scope-tag-mode-toggle',
        '#blai-scope-tags-close',
        '#blai-scope-tags-modal',
    ]) {
        assert.doesNotMatch(markup, new RegExp(`id="${selector.slice(1)}"`, 'u'));
        for (const source of [scopeEvents, scopeView, shell]) {
            assert.ok(!source.includes(selector), selector);
        }
    }
    assert.match(scopeEvents, /#blai-scope-mode-protect, #blai-scope-mode-cleanse/u);
    assert.match(topLevelEvents, /closeScopeTagsModal\(\{ reset: true \}\)/u);
});

test('Difference limit input keeps its main-page Enter and Escape behavior', () => {
    const handler = readHandler(
        diffEvents,
        "$('#blai-diff-limit-input').off('keydown.blaiDiffLimit')",
        "$(document).off('click', '#blai-diff-revert-toggle')",
    );
    assert.match(handler, /e\.key === 'Enter'/u);
    assert.match(handler, /applyDiffLimitDraft\(\)/u);
    assert.match(handler, /e\.key === 'Escape'/u);
    assert.match(handler, /e\.stopPropagation\(\)/u);
    assert.match(handler, /syncDiffLimitControlState\(\)/u);
    assert.match(markup, /id="blai-diff-limit-input"[^>]*data-blai-local-escape/u);
});
