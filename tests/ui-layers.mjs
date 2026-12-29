import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { markup, readStyle } from './helpers/markup.mjs';

const entry = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const imports = [...entry.matchAll(/@import\s+url\(['"]\.\/styles\/([\w-]+)\.css['"]\)/gu)].map(match => match[1]);
const sources = Object.fromEntries(imports.map(name => [name, readStyle(name)]));
const tourCss = sources.tour;

test('the extension loads every feature stylesheet once after the shared controls', () => {
    const files = readdirSync(new URL('../styles/', import.meta.url)).filter(name => name.endsWith('.css'));
    assert.deepEqual(imports.map(name => name + '.css').sort(), files.sort());
    assert.equal(imports[0], 'foundation');
    assert.match(sources.ruleEditor, /#blai-edit-subrules-container\s*\{/u);
    assert.match(sources.deepClean, /#blai-deep-clean-workspace\s*\{/u);
    assert.doesNotMatch(sources.home, /#blai-(?:subrule-edit-modal|rule-search-modal|edit-subrules-container)\b/u);
    assert.doesNotMatch(sources.clean, /#blai-deep-clean-workspace\b/u);
});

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
    assert.doesNotMatch(sources.deepClean, /#blai-deep-clean-workspace\.blai-is-open/u);
});
