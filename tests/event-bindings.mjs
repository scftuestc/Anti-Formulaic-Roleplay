import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const aiEvents = readFileSync(new URL('../src/aiRewrite/settingsEvents.js', import.meta.url), 'utf8');
const presetEvents = readFileSync(new URL('../src/presets/events.js', import.meta.url), 'utf8');
const scopeEvents = readFileSync(new URL('../src/scope/events.js', import.meta.url), 'utf8');
const scopeView = readFileSync(new URL('../src/scope/view.js', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../src/ui/shell.js', import.meta.url), 'utf8');
const diffEvents = readFileSync(new URL('../src/diff/events.js', import.meta.url), 'utf8');
const topLevelEvents = readFileSync(new URL('../src/events.js', import.meta.url), 'utf8');
const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');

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
