// Pure semantic version comparison for the read-only update status surface.
function parseVersion(value) {
    const source = String(value ?? '').trim().replace(/^v/iu, '');
    if (!source) return null;
    const match = source.match(/^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/u);
    if (!match) return null;
    return {
        core: match[1].split('.').map(Number),
        prerelease: match[2] ? match[2].split('.') : [],
    };
}

function comparePrerelease(left, right) {
    if (left.length === 0 && right.length === 0) return 0;
    if (left.length === 0) return 1;
    if (right.length === 0) return -1;
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index++) {
        const leftPart = left[index];
        const rightPart = right[index];
        if (leftPart === undefined) return -1;
        if (rightPart === undefined) return 1;
        const leftNumeric = /^\d+$/u.test(leftPart);
        const rightNumeric = /^\d+$/u.test(rightPart);
        if (leftNumeric && rightNumeric) {
            const difference = Number(leftPart) - Number(rightPart);
            if (difference !== 0) return difference > 0 ? 1 : -1;
            continue;
        }
        if (leftNumeric) return -1;
        if (rightNumeric) return 1;
        const comparison = leftPart.localeCompare(rightPart);
        if (comparison !== 0) return comparison > 0 ? 1 : -1;
    }
    return 0;
}

export function compareVersions(left, right) {
    const leftVersion = parseVersion(left);
    const rightVersion = parseVersion(right);
    if (!leftVersion || !rightVersion) return null;
    const length = Math.max(leftVersion.core.length, rightVersion.core.length);
    for (let index = 0; index < length; index++) {
        const leftPart = leftVersion.core[index] ?? 0;
        const rightPart = rightVersion.core[index] ?? 0;
        if (leftPart !== rightPart) return leftPart > rightPart ? 1 : -1;
    }
    return comparePrerelease(leftVersion.prerelease, rightVersion.prerelease);
}

export function isRemoteVersionNewer(remoteVersion, localVersion) {
    const comparison = compareVersions(remoteVersion, localVersion);
    return comparison === null ? null : comparison > 0;
}
