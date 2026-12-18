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

// Index the innermost rule blocks, including those inside responsive media queries.
function collectLayers(css) {
    const layers = new Map();
    const rules = css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu);
    for (const [, selectors, declarations] of rules) {
        const value = declarations.match(/(?:^|;)\s*z-index\s*:\s*([^;!]+)/iu);
        if (!value) continue;
        for (const selector of selectors.split(',')) layers.set(selector.trim(), value[1].trim());
    }
    return layers;
}

const foundationLayers = collectLayers(sources.foundation);

function readZIndex(selector) {
    const value = Number(foundationLayers.get(selector));
    assert.ok(Number.isInteger(value), `missing numeric z-index for ${selector}`);
    return value;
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
    for (const root of roots) readZIndex(root);
    for (const [name, source] of Object.entries(sources)) {
        if (name === 'foundation') continue;
        for (const selector of collectLayers(source).keys()) {
            for (const root of roots) {
                assert.ok(!selector.includes(root), `${name} still overrides ${root} in ${selector}`);
            }
        }
    }
});

test('obsolete inline, tour and workspace layer overrides stay removed', () => {
    const subrule = markup.match(/<div id="blai-subrule-edit-modal"[^>]*>/u);
    assert.ok(subrule, 'missing subrule editor root');
    assert.doesNotMatch(subrule[0], /z-index|style=/u);
    assert.match(tourCss, /#blai-tour-layer\s*\{/u);
    assert.equal(collectLayers(tourCss).has('#blai-tour-layer'), false);
    assert.doesNotMatch(sources.clean, /#blai-deep-clean-workspace\.blai-is-open/u);
});
