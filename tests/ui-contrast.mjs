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
