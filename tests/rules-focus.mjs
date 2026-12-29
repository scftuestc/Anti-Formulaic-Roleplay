import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { installGlobals } from './helpers/globals.mjs';
import { focusLatestRuleCard } from '../src/rules/view.js';

const foundationCss = readFileSync(new URL('../styles/foundation.css', import.meta.url), 'utf8');
const homeCss = readFileSync(new URL('../styles/home.css', import.meta.url), 'utf8');
const editorCss = readFileSync(new URL('../styles/ruleEditor.css', import.meta.url), 'utf8');

function makeCard({ top, bottom, height }) {
    const added = [];
    const removed = [];
    return {
        added,
        removed,
        offsetWidth: 100,
        classList: {
            add(name) { added.push(name); },
            remove(name) { removed.push(name); },
        },
        getBoundingClientRect() { return { top, bottom, height }; },
    };
}

function installFocusFixture(card, pageOverrides = {}) {
    const scrolls = [];
    const page = pageOverrides.missing ? null : {
        clientHeight: pageOverrides.clientHeight ?? 400,
        getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
        scrollBy(options) { scrolls.push(options); },
    };
    const container = {
        querySelectorAll(selector) { return selector === '.blai-home-card' ? [card] : []; },
        closest(selector) { return selector === '.page-panel.active' ? page : null; },
    };
    const restore = installGlobals({
        document: { getElementById: id => id === 'blai-home-rule-grid' ? container : null },
        window: { setTimeout: () => 0 },
    });
    return { scrolls, restore };
}

test('rule focus scrolls up when the latest card is above the page viewport', () => {
    const card = makeCard({ top: 50, bottom: 120, height: 70 });
    const fixture = installFocusFixture(card);
    try {
        focusLatestRuleCard();
        assert.deepEqual(fixture.scrolls, [{ top: -50, behavior: 'smooth' }]);
        assert.deepEqual(card.added, ['blai-highlight-flash']);
    } finally {
        fixture.restore();
    }
});

test('rule focus scrolls down when the latest card is below the page viewport', () => {
    const card = makeCard({ top: 450, bottom: 520, height: 70 });
    const fixture = installFocusFixture(card);
    try {
        focusLatestRuleCard();
        assert.deepEqual(fixture.scrolls, [{ top: 20, behavior: 'smooth' }]);
        assert.deepEqual(card.added, ['blai-highlight-flash']);
    } finally {
        fixture.restore();
    }
});

test('rule focus aligns a card taller than the page viewport', () => {
    const card = makeCard({ top: 150, bottom: 650, height: 500 });
    const fixture = installFocusFixture(card);
    try {
        focusLatestRuleCard();
        assert.deepEqual(fixture.scrolls, [{ top: 50, behavior: 'smooth' }]);
    } finally {
        fixture.restore();
    }
});

test('rule focus leaves a visible card in place but still flashes it', () => {
    const card = makeCard({ top: 200, bottom: 300, height: 100 });
    const fixture = installFocusFixture(card);
    try {
        focusLatestRuleCard();
        assert.deepEqual(fixture.scrolls, []);
        assert.deepEqual(card.added, ['blai-highlight-flash']);
    } finally {
        fixture.restore();
    }
});

test('rule focus does nothing without an active page panel', () => {
    const card = makeCard({ top: 450, bottom: 520, height: 70 });
    const fixture = installFocusFixture(card, { missing: true });
    try {
        focusLatestRuleCard();
        assert.deepEqual(fixture.scrolls, []);
        assert.deepEqual(card.added, []);
    } finally {
        fixture.restore();
    }
});

test('long group names can wrap next to the search editor action on narrow screens', () => {
    assert.match(editorCss, /\.blai-rule-search-result-group\s*\{[^}]*overflow-wrap:\s*anywhere/u);
    assert.match(editorCss, /button\.blai-rule-search-result-head\s*\{[^}]*min-height:\s*44px/u);
});

test('rule mapping list exposes its own scrollbar instead of hiding it', () => {
    assert.doesNotMatch(
        foundationCss,
        /#blai-edit-subrules-container::-webkit-scrollbar\s*\{[^}]*display:\s*none/u,
    );
    assert.match(editorCss, /#blai-edit-subrules-container\s*\{[\s\S]*?scrollbar-width:\s*thin/u);
    assert.match(editorCss, /#blai-edit-subrules-container::-webkit-scrollbar\s*\{[\s\S]*?display:\s*block/u);
});

test('rule labels contain their absolutely positioned checkboxes in scrolling lists', () => {
    const blocks = [...foundationCss.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)];
    for (const label of [
        '#blai-purifier-popup .blai-home-enabled-control',
        '#blai-purifier-popup .blai-home-selection-control',
        '.blai-subrule-enable-label',
    ]) {
        assert.ok(blocks.some(([, selectors, declarations]) =>
            selectors.split(',').some(selector => selector.trim() === label)
            && /position:\s*relative\b/u.test(declarations)), label);
    }
});

test('rule checkboxes stay focusable with a visible focus ring and selection only appears in batch mode', () => {
    const css = foundationCss + homeCss + editorCss;
    const styles = selector => css.split(selector)[1]?.match(/^[^{]*\{([^}]*)\}/u)?.[1] ?? '';
    assert.doesNotMatch(css, /\.blai-(?:batch-)?checkbox-label input[^{]*\{[^}]*display:\s*none/u);
    assert.match(homeCss, /\.blai-home-selection-control\s*\{[^}]*display:\s*none/u);
    assert.match(homeCss, /\.blai-is-batch-mode \.blai-home-selection-control\s*\{[^}]*display:\s*inline-flex/u);
    for (const [control, focus] of [
        ['.blai-home-selection-control', '.blai-home-selection-control:focus-within'],
        ['.blai-home-enabled-control', '.blai-home-enabled-control:focus-within'],
        ['.blai-subrule-enable-label', '.blai-checkbox-label input:focus-visible + .blai-custom-checkbox'],
    ]) {
        const input = styles(control + ' input');
        assert.match(input, /opacity:\s*0\s*;/u, control);
        assert.doesNotMatch(input, /display:\s*none|visibility:\s*hidden/u, control);
        assert.match(styles(focus), /outline:\s*[1-9]\d*px solid/u, control);
    }
});
