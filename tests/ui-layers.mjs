import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const sources = {
    foundation: readFileSync(new URL('../styles/foundation.css', import.meta.url), 'utf8'),
    home: readFileSync(new URL('../styles/home.css', import.meta.url), 'utf8'),
    diff: readFileSync(new URL('../styles/diff.css', import.meta.url), 'utf8'),
    ai: readFileSync(new URL('../styles/ai.css', import.meta.url), 'utf8'),
    clean: readFileSync(new URL('../styles/clean.css', import.meta.url), 'utf8'),
};
const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
const tourCss = readFileSync(new URL('../styles/tour.css', import.meta.url), 'utf8');

function findRuleBlock(source, selector) {
    const markerIndex = source.indexOf(selector);
    if (markerIndex === -1) return null;
    const blockStart = source.indexOf('{', markerIndex);
    const blockEnd = source.indexOf('}', blockStart);
    if (blockStart === -1 || blockEnd === -1) return null;
    return source.slice(blockStart + 1, blockEnd);
}

function readZIndex(selector) {
    for (const source of Object.values(sources)) {
        for (const rule of source.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
            const selectors = rule[1].split(',').map((value) => value.trim());
            if (!selectors.includes(selector)) continue;
            const value = rule[2].match(/\bz-index:\s*(\d+)/u);
            if (value) return Number(value[1]);
        }
    }
    assert.fail(`missing z-index for ${selector}`);
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

test('overlay stacking keeps child dialogs and shared risk confirmations above their sources', () => {
    assert.ok(readZIndex('#blai-rule-search-modal') < readZIndex('#blai-rule-edit-modal'));
    assert.ok(readZIndex('#blai-rule-edit-modal') < readZIndex('#blai-subrule-edit-modal'));
    assert.ok(readZIndex('#blai-diff-modal') < readZIndex('#blai-diff-related-modal'));

    const risk = readZIndex('#blai-risk-confirm-modal');
    assert.equal(readZIndex('#blai-risk-info-modal'), risk);
    for (const selector of [
        '#blai-rule-edit-modal',
        '#blai-subrule-edit-modal',
        '#blai-preset-import-choice-modal',
        '#blai-ai-prompt-modal',
        '#blai-diff-related-modal',
    ]) {
        assert.ok(risk > readZIndex(selector), `${selector} must stay below shared risk dialogs`);
    }
    assert.ok(readZIndex('.blai-toast') > risk);
});

test('feature styles defer overlay-root stacking to the shared foundation', () => {
    const roots = [
        '#blai-rule-edit-modal',
        '#blai-subrule-edit-modal',
        '#blai-rule-search-modal',
        '#blai-preset-import-choice-modal',
        '#blai-rule-transfer-modal',
        '#blai-diff-modal',
        '#blai-diff-related-modal',
        '#blai-ai-prompt-modal',
        '.blai-scope-tag-editor-modal',
    ];
    for (const [name, source] of Object.entries(sources)) {
        if (name === 'foundation') continue;
        for (const root of roots) {
            const declaration = new RegExp(`[^{}]*${escapeRegExp(root)}[^{}]*\\{[^{}]*\\bz-index:`, 'u');
            assert.doesNotMatch(source, declaration, `${name} still overrides ${root}`);
            assert.ok(findRuleBlock(sources.foundation, root), `foundation is missing ${root}`);
        }
    }
});

test('obsolete inline, tour and workspace layer overrides stay removed', () => {
    const subrule = markup.match(/<div id="blai-subrule-edit-modal"[^>]*>/u);
    assert.ok(subrule, 'missing subrule editor root');
    assert.doesNotMatch(subrule[0], /z-index|style=/u);
    assert.doesNotMatch(findRuleBlock(tourCss, '#blai-tour-layer'), /z-index/u);
    assert.doesNotMatch(sources.clean, /#blai-deep-clean-workspace\.blai-is-open/u);
});
