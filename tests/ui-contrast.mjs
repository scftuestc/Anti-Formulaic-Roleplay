import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles/foundation.css', import.meta.url), 'utf8');

function readThemeTokens(theme) {
    const marker = `#blai-purifier-popup[data-theme="${theme}"]`;
    const markerIndex = css.indexOf(marker);
    assert.notEqual(markerIndex, -1, `missing ${theme} theme block`);
    const blockStart = css.indexOf('{', markerIndex);
    const blockEnd = css.indexOf('}', blockStart);
    assert.ok(blockStart !== -1 && blockEnd !== -1, `unterminated ${theme} theme block`);

    const tokens = {};
    for (const line of css.slice(blockStart + 1, blockEnd).split(';')) {
        const match = line.match(/^\s*(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*$/u);
        if (match) tokens[match[1]] = match[2];
    }
    return tokens;
}

function channelLuminance(value) {
    const normalized = value / 255;
    return normalized <= 0.04045
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
    const red = channelLuminance(parseInt(hex.slice(1, 3), 16));
    const green = channelLuminance(parseInt(hex.slice(3, 5), 16));
    const blue = channelLuminance(parseInt(hex.slice(5, 7), 16));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground, background) {
    const foregroundLuminance = relativeLuminance(foreground);
    const backgroundLuminance = relativeLuminance(background);
    const lighter = Math.max(foregroundLuminance, backgroundLuminance);
    const darker = Math.min(foregroundLuminance, backgroundLuminance);
    return (lighter + 0.05) / (darker + 0.05);
}

function mixColors(first, second, firstWeight) {
    const channels = [1, 3, 5].map((offset) => Math.round(
        parseInt(first.slice(offset, offset + 2), 16) * firstWeight
        + parseInt(second.slice(offset, offset + 2), 16) * (1 - firstWeight)
    ));
    return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

for (const theme of ['light', 'dark']) {
    test(`${theme} status colors keep WCAG AA contrast on the surface`, () => {
        const tokens = readThemeTokens(theme);
        for (const name of ['--bg-surface', '--status-danger', '--status-success', '--status-warning']) {
            assert.ok(tokens[name], `${theme} is missing ${name}`);
        }

        for (const name of ['--status-danger', '--status-success', '--status-warning']) {
            const ratio = contrastRatio(tokens[name], tokens['--bg-surface']);
            assert.ok(
                ratio >= 4.5,
                `${theme} ${name} ${tokens[name]} on ${tokens['--bg-surface']} is ${ratio.toFixed(2)}:1`,
            );
        }
    });

    test(`${theme} solid danger button keeps WCAG AA text contrast`, () => {
        const tokens = readThemeTokens(theme);
        for (const name of ['--status-danger-solid', '--status-danger-solid-text']) {
            assert.ok(tokens[name], `${theme} is missing ${name}`);
        }
        const ratio = contrastRatio(tokens['--status-danger-solid-text'], tokens['--status-danger-solid']);
        assert.ok(
            ratio >= 4.5,
            `${theme} solid danger text is ${ratio.toFixed(2)}:1`,
        );
    });
}

test('auto theme keeps accent, secondary and status text readable on representative host palettes', () => {
    const marker = '#blai-purifier-popup[data-theme="auto"]';
    const markerIndex = css.indexOf(marker);
    assert.notEqual(markerIndex, -1, 'missing auto theme block');
    const blockStart = css.indexOf('{', markerIndex);
    const blockEnd = css.indexOf('}', blockStart);
    const autoBlock = css.slice(blockStart + 1, blockEnd);

    assert.match(autoBlock, /--accent-color:\s*color-mix\(\s*in srgb,\s*var\(--SmartThemeQuoteColor\)\s+35%,\s*var\(--text-main\)\s*\)/u);
    assert.match(autoBlock, /--text-secondary:\s*color-mix\(\s*in srgb,\s*var\(--text-main\)\s+82%,\s*var\(--bg-surface\)\s*\)/u);
    for (const name of ['--status-danger', '--status-success', '--status-warning']) {
        assert.match(autoBlock, new RegExp(`${name}:\\s*color-mix\\(\\s*in srgb,\\s*#[0-9a-fA-F]{6}\\s+45%,\\s*var\\(--text-main\\)\\s*\\)`, 'u'));
    }

    const palettes = [
        { name: 'light host with a pale accent', background: '#FFFFFF', text: '#3A403C', accent: '#D4B872' },
        { name: 'dark host with a muted accent', background: '#252622', text: '#E0E3DD', accent: '#5C7662' },
    ];
    for (const palette of palettes) {
        const accent = mixColors(palette.accent, palette.text, 0.35);
        const secondary = mixColors(palette.text, palette.background, 0.82);
        assert.ok(contrastRatio(accent, palette.background) >= 4.5, `${palette.name} accent contrast`);
        assert.ok(contrastRatio(secondary, palette.background) >= 4.5, `${palette.name} secondary contrast`);
        for (const status of ['#B6494B', '#5D8A68', '#8A6A2F']) {
            const projected = mixColors(status, palette.text, 0.45);
            assert.ok(contrastRatio(projected, palette.background) >= 4.5, `${palette.name} ${status} contrast`);
        }
    }
});
