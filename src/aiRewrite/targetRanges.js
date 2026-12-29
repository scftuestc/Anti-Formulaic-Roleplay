/** Owns sentence expansion, original target coordinates and projection onto Program text. */
import { splitTextRangeIntoSentences as splitEditableRangeIntoSentences } from '../text/sentences.js';
import { upperBoundByEnd } from '../util/primitives.js';

// Editable spans, XML bodies and sentences are ordered and disjoint, with possible gaps.
export function containingRange(ranges, start, end = start + 1) {
    const range = ranges[upperBoundByEnd(ranges, start)];
    return range && range.start <= start && end <= range.end ? range : null;
}

function addDelimitedSentenceWrappers(text, range, open, close, wrappers) {
    let cursor = range.start;
    while (cursor < range.end) {
        const openStart = text.indexOf(open, cursor);
        if (openStart < 0 || openStart >= range.end) break;
        const closeStart = text.indexOf(close, openStart + open.length);
        if (closeStart < 0 || closeStart >= range.end) break;
        wrappers.push({
            start: openStart,
            end: closeStart + close.length,
            interiorStart: openStart + open.length,
            interiorEnd: closeStart,
        });
        cursor = closeStart + close.length;
    }
}

function addAsteriskSentenceWrappers(text, range, marker, wrappers) {
    const markers = [];
    for (let cursor = range.start; cursor < range.end;) {
        const token = text.startsWith('**', cursor) ? '**' : text[cursor] === '*' ? '*' : '';
        if (!token) {
            cursor += 1;
            continue;
        }
        if (token === marker) markers.push(cursor);
        cursor += token.length;
    }
    for (let index = 0; index + 1 < markers.length; index += 2) {
        const openStart = markers[index];
        const closeStart = markers[index + 1];
        wrappers.push({
            start: openStart,
            end: closeStart + marker.length,
            interiorStart: openStart + marker.length,
            interiorEnd: closeStart,
        });
    }
}

function collectSentenceWrappers(text, range) {
    const wrappers = [];
    addDelimitedSentenceWrappers(text, range, '“', '”', wrappers);
    addDelimitedSentenceWrappers(text, range, '‘', '’', wrappers);
    addDelimitedSentenceWrappers(text, range, '「', '」', wrappers);
    addDelimitedSentenceWrappers(text, range, '『', '』', wrappers);
    addDelimitedSentenceWrappers(text, range, '（', '）', wrappers);
    addDelimitedSentenceWrappers(text, range, '(', ')', wrappers);
    addAsteriskSentenceWrappers(text, range, '*', wrappers);
    addAsteriskSentenceWrappers(text, range, '**', wrappers);
    return wrappers;
}

function getSentenceSpan(text, match, range, wrappers = [], sentenceList = null) {
    const sentences = sentenceList || splitEditableRangeIntoSentences(text, range);
    const first = containingRange(sentences, match.start);
    const last = containingRange(sentences, match.end - 1);
    if (!first || !last) return { start: match.start, end: match.end };

    let start = first.start;
    let advanced = true;
    while (advanced) {
        const precedingClosers = wrappers.filter((wrapper) => wrapper.interiorEnd === start);
        const nextStart = precedingClosers.length > 0 ? Math.max(...precedingClosers.map((wrapper) => wrapper.end)) : start;
        advanced = nextStart > start && nextStart <= match.start;
        if (advanced) start = nextStart;
    }

    let end = last.end;
    let extended = true;
    while (extended) {
        const targetClosers = wrappers.filter((wrapper) => wrapper.start >= start
            && wrapper.start < end
            && wrapper.interiorEnd === end);
        const nextEnd = targetClosers.length > 0 ? Math.max(...targetClosers.map((wrapper) => wrapper.end)) : end;
        extended = nextEnd > end;
        if (extended) end = nextEnd;
    }
    while (start < match.start && /\s/u.test(text[start])) start += 1;
    while (end > match.end && /\s/u.test(text[end - 1])) end -= 1;
    return { start, end };
}

function getTextUnitSentences(text, range, sentenceList = null) {
    return (sentenceList || splitEditableRangeIntoSentences(text, range))
        .filter((sentence) => text.slice(sentence.start, sentence.end)
            .replace(/[“”‘’「」『』（）()*]/gu, '')
            .trim() !== '');
}

function getRewriteTargetRange(text, match, editableRange, cache = null) {
    const wrappers = cache?.getWrappers(editableRange) ?? collectSentenceWrappers(text, editableRange);
    const containing = wrappers
        .filter((wrapper) => match.start >= wrapper.interiorStart && match.end <= wrapper.interiorEnd)
        .map((wrapper) => ({
            wrapper,
            interiorRange: { start: wrapper.interiorStart, end: wrapper.interiorEnd },
        }));
    const multiSentenceWrapper = containing
        .map((entry) => ({
            ...entry,
            sentenceCount: getTextUnitSentences(
                text,
                entry.interiorRange,
                cache?.getSentences(entry.interiorRange),
            ).length,
        }))
        .filter((entry) => entry.sentenceCount > 1)
        .sort((left, right) => (left.wrapper.end - left.wrapper.start) - (right.wrapper.end - right.wrapper.start))[0];
    const targetRange = { ...(multiSentenceWrapper?.interiorRange || editableRange) };
    // Neighboring wrapped prose is a separate unit, even without a sentence terminator.
    for (const wrapper of wrappers) {
        if (wrapper.end <= match.start) targetRange.start = Math.max(targetRange.start, wrapper.end);
        if (wrapper.start >= match.end) targetRange.end = Math.min(targetRange.end, wrapper.start);
    }

    return getSentenceSpan(text, match, targetRange, wrappers, cache?.getSentences(targetRange));
}

function coalesceOverlappingRewriteTargets(targets) {
    const coalesced = [];
    for (const target of targets.sort((left, right) => left.start - right.start || left.end - right.end)) {
        const previous = coalesced.at(-1);
        if (previous && target.start < previous.end) {
            previous.end = Math.max(previous.end, target.end);
            for (const match of target.matches) previous.matches.push(match);
            continue;
        }
        coalesced.push(target);
    }
    return coalesced;
}

export function collectRewriteTargets(source, matches, editableRanges) {
    const sentenceCache = new Map();
    const wrapperCache = new Map();
    const rangeKey = (range) => `${range.start}:${range.end}`;
    const rangeCache = {
        getWrappers(range) {
            const key = rangeKey(range);
            if (!wrapperCache.has(key)) wrapperCache.set(key, collectSentenceWrappers(source, range));
            return wrapperCache.get(key);
        },
        getSentences(range) {
            const key = rangeKey(range);
            if (!sentenceCache.has(key)) sentenceCache.set(key, splitEditableRangeIntoSentences(source, range));
            return sentenceCache.get(key);
        },
    };
    const targets = [];

    for (const match of matches) {
        const editableRange = containingRange(editableRanges, match.start, match.end);
        if (!editableRange) continue;
        const target = getRewriteTargetRange(source, match, editableRange, rangeCache);
        if (target.start > match.start || target.end < match.end || target.start >= target.end) continue;
        targets.push({ ...target, matches: [match] });
    }

    return coalesceOverlappingRewriteTargets(targets);
}

function isValidTrackedRange(range, sourceLength) {
    return Number.isInteger(range?.start)
        && Number.isInteger(range?.end)
        && range.start >= 0
        && range.end >= range.start
        && range.end <= sourceLength;
}

export function resolveTargetRanges(source, items, segments, editable) {
    const ranges = [];

    for (const item of Array.isArray(items) ? items : []) {
        const itemId = String(item?.id || '');
        const segment = Number.isInteger(item?.segmentIndex) ? segments[item.segmentIndex] : null;
        const relativeStart = Number(item?.relativeStart);
        const itemText = String(item?.text || '');
        const start = segment && Number.isInteger(relativeStart) ? segment.start + relativeStart : -1;
        const end = start + itemText.length;
        if (!segment
            || start < segment.start
            || end > segment.end
            || (editable && !editable.some(range => range.start <= start && end <= range.end))
            || source.slice(start, end) !== itemText) {
            return { valid: false, ranges: [], failedItemId: itemId };
        }

        ranges.push({
            itemId,
            rangeType: 'sentence',
            start,
            end,
        });
        for (const [occurrenceIndex, occurrence] of (item.matches || []).entries()) {
            const occurrenceStart = start + Number(occurrence?.relativeStart);
            const matchedText = String(occurrence?.matchedText || '');
            const occurrenceEnd = occurrenceStart + matchedText.length;
            if (!Number.isInteger(occurrenceStart)
                || !Number.isInteger(occurrenceEnd)
                || occurrenceStart < start
                || occurrenceEnd > end
                || occurrenceEnd <= occurrenceStart
                || source.slice(occurrenceStart, occurrenceEnd) !== matchedText) {
                return { valid: false, ranges: [], failedItemId: itemId };
            }
            ranges.push({
                itemId,
                occurrenceIndex,
                rangeType: 'occurrence',
                start: occurrenceStart,
                end: occurrenceEnd,
            });
        }
    }

    return { valid: true, ranges, failedItemId: '' };
}

function indexProjectedRanges(ranges) {
    const byItem = new Map();
    for (const range of ranges) {
        if (range?.rangeType !== 'sentence' && range?.rangeType !== 'occurrence') continue;
        const { itemId, occurrenceIndex } = range;
        if (!byItem.has(itemId)) byItem.set(itemId, { occurrences: new Map() });
        const entry = byItem.get(itemId);
        // Preserve the first range for each identity even if a later duplicate is valid.
        if (range.rangeType === 'sentence') entry.sentence ??= range;
        else if (!entry.occurrences.has(occurrenceIndex)) entry.occurrences.set(occurrenceIndex, range);
    }
    return byItem;
}

export function materializeProjectedRewriteItems(programText, items, projectedRanges) {
    const source = String(programText || '');
    const byItem = indexProjectedRanges(Array.isArray(projectedRanges) ? projectedRanges : []);
    const materialized = [];

    for (const item of Array.isArray(items) ? items : []) {
        const itemId = String(item?.id || '');
        const entry = byItem.get(itemId);
        const sentenceRange = entry?.sentence;
        if (!isValidTrackedRange(sentenceRange, source.length)) {
            return { valid: false, items: [], failedItemId: itemId };
        }
        const projectedMatches = [];
        for (const [occurrenceIndex, occurrence] of (item.matches || []).entries()) {
            const occurrenceRange = entry.occurrences.get(occurrenceIndex);
            if (!isValidTrackedRange(occurrenceRange, source.length)
                || occurrenceRange.start < sentenceRange.start
                || occurrenceRange.end > sentenceRange.end) {
                return { valid: false, items: [], failedItemId: itemId };
            }
            if (occurrenceRange.start === occurrenceRange.end) continue;
            projectedMatches.push({
                ...occurrence,
                matchedText: source.slice(occurrenceRange.start, occurrenceRange.end),
                projectedStart: occurrenceRange.start,
                projectedEnd: occurrenceRange.end,
            });
        }
        if (!projectedMatches.length) continue;
        materialized.push({
            ...item,
            start: sentenceRange.start,
            end: sentenceRange.end,
            matches: projectedMatches,
        });
    }

    // Program edits can join distinct targets. Rebase on the merged sentence
    // while keeping each match's full-source coordinates for fallback.
    const merged = coalesceOverlappingRewriteTargets(materialized);
    for (const item of merged) {
        item.text = source.slice(item.start, item.end);
        for (const match of item.matches) match.relativeStart = match.projectedStart - item.start;
    }
    return { valid: true, items: merged, failedItemId: '' };
}
