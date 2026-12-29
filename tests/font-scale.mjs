import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { installGlobals } from './helpers/globals.mjs';
import { installAppContext } from './helpers/host.mjs';
import { extensionName } from '../src/settings/defaults.js';
import { normalizeUiFontScale, bindUiFontScaleEvents } from '../src/ui/fontScale.js';

test('font scale defaults, rounds and clamps unsupported stored values', () => {
    for (const [value, expected] of [[undefined, 1], [NaN, 1], ['bad', 1], [Infinity, 1], [0, 1], [0.5, 1], [1, 1], ['1.2', 1.2], [1.35, 1.4], [1.6, 1.6], [9, 1.6]]) {
        assert.equal(normalizeUiFontScale(value), expected);
    }
});

test('UI and diff sizes save independently and missing diff preference starts at standard', t => {
    let saves = 0;
    const style = new Map();
    const select = { value: '1' }, diffSelect = { value: '1' };
    t.after(installGlobals({ document: {
        documentElement: { style: { setProperty: (key, value) => style.set(key, value) } },
        getElementById: id => id === 'blai-ui-font-scale' ? select : diffSelect,
    } }));
    const settings = { rules: [{ enabled: true }], aiRewrite: { temperature: 0.95, promptTemplate: 'Keep' }, presets: { mine: { rules: [] } }, uiFontScale: 1.3 };
    installAppContext(t, { extension_settings: { [extensionName]: settings }, saveSettingsDebounced: () => saves++ });
    const before = structuredClone(settings);
    bindUiFontScaleEvents();
    assert.equal(select.value, '1.3');
    assert.equal(style.get('--blai-ui-font-scale'), '1.3');
    assert.equal(saves, 0);
    assert.equal(diffSelect.value, '1');
    assert.equal(style.get('--blai-diff-font-scale'), '1');
    assert.deepEqual(settings, before);

    bindUiFontScaleEvents(); select.value = '1.6'; select.onchange();
    assert.equal(saves, 1); assert.equal(settings.uiFontScale, 1.6);
    diffSelect.value = '1.2'; diffSelect.onchange();
    assert.equal(saves, 2); assert.equal(style.get('--blai-diff-font-scale'), '1.2');
    assert.deepEqual(settings, { ...before, uiFontScale: 1.6, diffFontScale: 1.2 });
});

test('missing controls still initialize both CSS preferences safely', t => {
    const style = new Map();
    t.after(installGlobals({ document: {
        documentElement: { style: { setProperty: (key, value) => style.set(key, value) } },
        getElementById: () => null,
    } }));
    installAppContext(t, { extension_settings: { [extensionName]: { uiFontScale: 'invalid', diffFontScale: Infinity } }, saveSettingsDebounced() {} });
    bindUiFontScaleEvents();
    assert.equal(style.get('--blai-ui-font-scale'), '1');
    assert.equal(style.get('--blai-diff-font-scale'), '1');
});

test('Difference text uses one independent scale instead of multiplying the parent font', () => {
    const source = readFileSync(new URL('../styles/diff.css', import.meta.url), 'utf8');
    const content = source.match(/\.blai-diff-modal-content\s*\{(?<body>[^}]*)\}/u)?.groups.body || '';
    const snippet = source.match(/\.blai-diff-entry-body\s*\{(?<body>[^}]*)\}/u)?.groups.body || '';
    assert.match(source, /#blai-diff-modal\s*\{[^}]*--blai-ui-font-scale:\s*var\(--blai-diff-font-scale, 1\)/u);
    assert.doesNotMatch(content, /font-size:\s*calc\(\s*1em\s*\*\s*var\(--blai-diff-font-scale/u);
    assert.match(snippet, /font-size:\s*calc\(14px \* var\(--blai-ui-font-scale, 1\)\)/u);
    assert.doesNotMatch(source, /font-size:[^;]*calc\([^;]*var\(--blai-(?:ui|diff)-font-scale[^;]*var\(--blai-(?:ui|diff)-font-scale/u);
});

test('inline template and rule-view font sizes use the UI scale variable', () => {
    for (const path of ['../templates/purifier.html', '../src/rules/view.js', '../src/rules/editorView.js', '../src/rules/replacementEditor.js', '../src/rules/search.js', '../src/rules/batch.js']) {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /font-size:\s*\d+(?:\.\d+)?px/u, path);
        assert.doesNotMatch(source, /font(?:-size)?:[^;}"]*\b1[01]px\b/u, path);
    }
});

test('UI text styles reject 10px and 11px bases before user scaling', () => {
    const stylesUrl = new URL('../styles/', import.meta.url);
    const css = readdirSync(stylesUrl).filter(name => name.endsWith('.css'))
        .map(file => readFileSync(new URL(file, stylesUrl), 'utf8')).join('\n');
    const fontProperties = new Set(['font-size', 'font']);
    for (const [, name] of css.matchAll(/font(?:-size)?:\s*(?:\d+\s+)?var\((--[\w-]+)/gu)) fontProperties.add(name);
    for (const [declaration, name] of css.matchAll(/(font(?:-size)?|--[\w-]+):[^;}]*\b1[01]px\b/gu)) {
        assert.ok(!fontProperties.has(name), declaration);
    }
});
