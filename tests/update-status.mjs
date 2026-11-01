import assert from 'node:assert/strict';
import { test } from 'node:test';

test('semantic version comparison handles cores, prereleases and prefixes', async () => {
    const version = await import('../src/update/version.js');
    assert.equal(version.compareVersions('1.2.0', '1.1.9'), 1);
    assert.equal(version.compareVersions('1.2.0', '1.2.0'), 0);
    assert.equal(version.compareVersions('v1.2.1', '1.2'), 1);
    assert.equal(version.compareVersions('v1.2.0', '1.2'), 0);
    assert.equal(version.compareVersions('1.2.0-beta.1', '1.2.0'), -1);
    assert.equal(version.compareVersions('1.2.0-beta.2', '1.2.0-beta.1'), 1);
    assert.equal(version.compareVersions('not-a-version', '1.2.0'), null);
});

test('remote versions only prompt when they are newer', async () => {
    const version = await import('../src/update/version.js');
    assert.equal(version.isRemoteVersionNewer('1.2.0', '1.1.9'), true);
    assert.equal(version.isRemoteVersionNewer('1.1.9', '1.2.0'), false);
    assert.equal(version.isRemoteVersionNewer('1.2.0', '1.2.0'), false);
    assert.equal(version.isRemoteVersionNewer('bad', '1.2.0'), null);
});
