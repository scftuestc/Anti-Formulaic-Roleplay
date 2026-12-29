/** Owns composition of nonempty UTF-16 source ranges, without changing the input. */
export function isValidTextRange(range, length) {
    return Number.isInteger(range?.start) && Number.isInteger(range.end)
        && range.start >= 0 && range.start < range.end && range.end <= length;
}

// Prefer the rightmost match, then the longest at the same start. Resolve only
// winners so skipped matches never consume a random fallback. Empty text deletes.
export function applyTextReplacements(source, ranges, resolve = range => range.rewritten) {
    const ordered = ranges.filter(range => isValidTextRange(range, source.length))
        .sort((a, b) => b.start - a.start || b.end - a.end);
    const parts = [];
    let cursor = source.length;
    for (const range of ordered) {
        if (range.end > cursor) continue;
        const text = resolve(range);
        if (text === undefined) continue;
        parts.push(source.slice(range.end, cursor), text);
        cursor = range.start;
    }
    parts.push(source.slice(0, cursor));
    return parts.reverse().join('');
}
