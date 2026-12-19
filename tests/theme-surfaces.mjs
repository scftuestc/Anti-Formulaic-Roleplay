import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles/foundation.css', import.meta.url), 'utf8');

function readRuleBlock(marker) {
    const markerIndex = css.indexOf(marker);
    assert.notEqual(markerIndex, -1, `missing ${marker}`);
    const blockStart = css.indexOf('{', markerIndex);
    const blockEnd = css.indexOf('}', blockStart);
    assert.ok(blockStart !== -1 && blockEnd !== -1, `unterminated ${marker}`);
    return css.slice(blockStart + 1, blockEnd);
}

test('auto theme follows an opaque host panel tint', () => {
    assert.match(css, /--blai-host-panel-bg:\s*Canvas;/u);
    assert.match(css, /--blai-host-panel-text:\s*CanvasText;/u);
    assert.match(css, /@supports \(color: rgb\(from black r g b \/ 1\)\)/u);
    assert.match(css, /rgb\(from var\(--SmartThemeBlurTintColor, Canvas\) r g b \/ 1\)/u);
    assert.match(css, /var\(--SmartThemeBodyColor, CanvasText\)/u);

    const autoBlock = readRuleBlock('#blai-purifier-popup[data-theme="auto"]');
    assert.match(autoBlock, /--bg-base:\s*var\(--blai-host-panel-bg\)/u);
    assert.match(autoBlock, /--bg-surface:\s*var\(--bg-base\)/u);
    assert.match(autoBlock, /--text-main:\s*var\(--blai-host-panel-text\)/u);
    assert.doesNotMatch(autoBlock, /--bg-base:\s*var\(--SmartThemeBlurTintColor\)/u);
});

test('hidden controls override plugin display rules without affecting the host', () => {
    const hidden = readRuleBlock(':is(#blai-purifier-popup, .blai-modal-shell, #blai-rule-transfer-modal, #blai-diff-modal) [hidden]');
    assert.match(hidden, /display:\s*none\s*!important/u);
});

test('the external persona button uses host colors without panel theme tokens', () => {
    const selector = '.blai-persona-description-protect-toggle:not(.blai-clean-switch)';
    const button = readRuleBlock(selector);
    const active = readRuleBlock(selector + '.is-active');
    assert.match(button, /color:\s*var\(--SmartThemeBodyColor, CanvasText\)/u);
    assert.match(button, /var\(--SmartThemeBorderColor, currentColor\)/u);
    assert.match(active, /var\(--SmartThemeQuoteColor, currentColor\)/u);
    assert.doesNotMatch(button + active, /var\(--(?:text-main|border-color|accent-color)\)/u);
});

test('host dialog themes cannot make plugin modal cards transparent', () => {
    for (const id of [
        'blai-ai-generation-modal',
        'blai-risk-confirm-modal',
        'blai-risk-info-modal',
        'blai-scope-tag-editor-modal',
    ]) {
        assert.match(css, new RegExp(`#${id}`, 'u'), `missing modal override for ${id}`);
    }
    const override = readRuleBlock(':is(#blai-ai-generation-modal, #blai-risk-confirm-modal, #blai-risk-info-modal, #blai-scope-tag-editor-modal)');
    assert.match(override, /background:\s*var\(--bg-surface\) !important/u);
    assert.match(override, /color:\s*var\(--text-main\) !important/u);
    assert.match(override, /backdrop-filter:\s*none !important/u);
    assert.match(override, /-webkit-backdrop-filter:\s*none !important/u);
});
