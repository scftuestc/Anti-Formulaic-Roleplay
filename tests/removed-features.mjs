import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';

const template = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');

test('Tools exposes one diagnostics entry without version checks or feedback submission', () => {
    assert.match(template, /id="blai-tools-diagnostics-open"/u);
    assert.match(template, /id="blai-diagnostics-workspace"/u);
    assert.doesNotMatch(template, /blai-tools-version|blai-feedback|提交反馈|检查版本|版本信息/u);
    assert.doesNotMatch(template, /data-feedback-view/u);
});

test('removed update, feedback submission and manifest helper modules stay deleted', () => {
    for (const path of [
        '../src/update/status.js',
        '../src/update/version.js',
        '../src/feedback/client.js',
        '../src/feedback/payload.js',
        '../src/host/extensionManifest.js',
    ]) {
        assert.equal(existsSync(new URL(path, import.meta.url)), false, path);
    }
});
