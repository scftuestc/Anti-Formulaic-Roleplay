/** Owns AI rule matching, editable XML scopes and assembly of rewrite items. */
import { logger } from '../log.js';
import { compileSimpleTargetPattern, buildTargetLiteralPattern, pickReplacement, resolveProcessorReplacement } from '../rules/engine.js';
import { compileRegexTarget, iterateRuleMatches } from '../rules/regex.js';
import { collectMvuStatusPlaceholderRanges, normalizeOptionalXmlTagNameInput, resolveScopeRanges } from '../scope/model.js';
import { collectXmlCommentRanges, maskXmlCommentRanges } from './commentProtection.js';
import { collectVariableUpdateRanges, omitVariableUpdates } from '../text/variableUpdates.js';
import { escapeRegExp } from '../util/regex.js';
import { applyTextReplacements } from '../text/replacements.js';
import { collectRewriteTargets, containingRange, resolveTargetRanges } from './targetRanges.js';
export { materializeProjectedRewriteItems } from './targetRanges.js';

export { escapeRegExp };

export function getAiXmlScopeTag(aiSettings) {
    const tagName = normalizeOptionalXmlTagNameInput(aiSettings?.xmlScopeTag, 'content');
    return {
        wholeMessage: tagName === '',
        tagName,
        startTag: tagName ? `<${tagName}>` : '',
        endTag: tagName ? `</${tagName}>` : '',
    };
}

export function collectAiXmlScopeSegments(text, aiSettings, { includeEmpty = false } = {}) {
    const source = String(text || '');
    const commentRanges = [
        ...collectVariableUpdateRanges(source),
        ...(aiSettings?.protectXmlComments === true ? collectXmlCommentRanges(source) : []),
    ].sort((a, b) => a.start - b.start);
    const searchSource = commentRanges.length > 0 ? maskXmlCommentRanges(source, commentRanges) : source;
    const { wholeMessage, tagName } = getAiXmlScopeTag(aiSettings);
    if (wholeMessage) {
        return source.length > 0 ? [{
            index: 0,
            start: 0,
            end: source.length,
            outerStart: 0,
            outerEnd: source.length,
        }] : [];
    }
    const escapedTagName = escapeRegExp(tagName);
    const startRegex = new RegExp(`<\\s*${escapedTagName}(?:\\s+[^<>]*)?\\s*>`, 'giu');
    const endRegex = new RegExp(`<\\s*/\\s*${escapedTagName}\\s*>`, 'giu');
    const segments = [];
    let startMatch;

    while ((startMatch = startRegex.exec(searchSource)) !== null) {
        const bodyStart = startRegex.lastIndex;
        endRegex.lastIndex = bodyStart;

        const endMatch = endRegex.exec(searchSource);
        const endIndex = endMatch?.index ?? -1;
        if (endIndex < 0) break;

        if (includeEmpty || endIndex > bodyStart) {
            segments.push({
                index: segments.length,
                start: bodyStart,
                end: endIndex,
                outerStart: startMatch.index,
                outerEnd: endRegex.lastIndex,
            });
        }
        startRegex.lastIndex = endRegex.lastIndex;
    }

    return segments;
}

export function getAiXmlScopedRequestText(text, aiSettings) {
    const source = String(text || '');
    const segments = collectAiXmlScopeSegments(source, aiSettings);
    if (segments.length === 0) return omitVariableUpdates(source);
    return segments
        .map((segment) => omitVariableUpdates(source.slice(segment.outerStart, segment.outerEnd)))
        .join('\n');
}

function rangeOverlaps(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && bStart < aEnd;
}

function rangeOverlapsAny(start, end, ranges) {
    return ranges.some((range) => rangeOverlaps(start, end, range.start, range.end));
}

function intersectRanges(leftRanges, rightRanges) {
    const intersections = [];
    for (const left of leftRanges) {
        for (const right of rightRanges) {
            const start = Math.max(left.start, right.start);
            const end = Math.min(left.end, right.end);
            if (start < end) intersections.push({ start, end });
        }
    }
    return intersections.sort((left, right) => left.start - right.start || left.end - right.end);
}

function subtractRanges(sourceRanges, excludedRanges) {
    const excluded = [...excludedRanges]
        .filter((range) => Number.isInteger(range?.start) && Number.isInteger(range?.end) && range.start < range.end)
        .sort((left, right) => left.start - right.start || left.end - right.end);
    const remaining = [];

    for (const sourceRange of sourceRanges) {
        let cursor = sourceRange.start;
        for (const excludedRange of excluded) {
            if (excludedRange.end <= cursor) continue;
            if (excludedRange.start >= sourceRange.end) break;
            if (excludedRange.start > cursor) {
                remaining.push({ start: cursor, end: Math.min(excludedRange.start, sourceRange.end) });
            }
            cursor = Math.max(cursor, excludedRange.end);
            if (cursor >= sourceRange.end) break;
        }
        if (cursor < sourceRange.end) remaining.push({ start: cursor, end: sourceRange.end });
    }

    return remaining;
}

function collectCodeRanges(text) {
    const ranges = [];
    const fenceRegex = /```[\s\S]*?```/g;
    for (const fenceMatch of text.matchAll(fenceRegex)) {
        ranges.push({ start: fenceMatch.index, end: fenceMatch.index + fenceMatch[0].length });
    }

    for (let index = 0; index < text.length; index++) {
        if (text[index] !== '`' || rangeOverlapsAny(index, index + 1, ranges)) continue;
        const endIndex = text.indexOf('`', index + 1);
        if (endIndex < 0) break;
        if (!text.slice(index + 1, endIndex).includes('\n')) {
            ranges.push({ start: index, end: endIndex + 1 });
        }
        index = endIndex;
    }

    return ranges.sort((a, b) => a.start - b.start);
}

export function compileAiMatchers(settings) {
    const matchers = [];

    (settings.rules || []).forEach((rule, ruleIndex) => {
        if (!rule || rule.enabled === false) return;
        (rule.subRules || []).forEach((subRule, subRuleIndex) => {
            if (!subRule || subRule.enabled === false || subRule.rewriteMode !== 'ai') return;
            const mode = subRule.mode || 'text';
            const targets = Array.isArray(subRule.targets) ? subRule.targets : [];
            const replacements = Array.isArray(subRule.replacements) ? subRule.replacements : [];
            const ruleLabel = subRule.remark || rule.name || `合集 ${ruleIndex + 1}`;
            const base = {
                ruleIndex,
                subRuleIndex,
                ruleName: rule.name || '',
                ruleLabel,
                mode,
                replacements,
                aiPromptTemplate: String(subRule.aiPromptTemplate || ''),
            };

            targets.forEach((target) => {
                const normalizedTarget = String(target || '');
                if (!normalizedTarget) return;
                try {
                    if (mode === 'regex' || mode === 'simple') {
                        const compile = mode === 'regex' ? compileRegexTarget : compileSimpleTargetPattern;
                        const compiled = compile(normalizedTarget);
                        if (!compiled.ok) {
                            logger.warn(`AI 改写忽略非法规则: ${normalizedTarget} (${compiled.error.message})`);
                            return;
                        }
                        matchers.push({ ...base, target: normalizedTarget, regex: compiled.value.regex });
                        return;
                    }
                    const regex = new RegExp(buildTargetLiteralPattern(normalizedTarget), 'gmu');
                    matchers.push({ ...base, target: normalizedTarget, regex });
                } catch (err) {
                    logger.warn(`AI 改写规则解析失败: ${normalizedTarget}`, err);
                }
            });
        });
    });

    return matchers;
}

export function collectAiMatches(text, settings, aiSettings, options = {}) {
    const source = String(text || '');
    const messageScoped = options.messageScoped !== false;
    const segments = messageScoped
        ? collectAiXmlScopeSegments(source, aiSettings)
        : (source.length > 0 ? [{ index: 0, start: 0, end: source.length, outerStart: 0, outerEnd: source.length }] : []);
    options.onScopeSegments?.(segments, source);
    if (segments.length === 0) return [];
    const codeRanges = collectCodeRanges(source);
    const placeholderRanges = collectMvuStatusPlaceholderRanges(source);
    const commentRanges = [
        ...collectVariableUpdateRanges(source),
        ...(aiSettings.protectXmlComments === true ? collectXmlCommentRanges(source) : []),
    ].sort((a, b) => a.start - b.start);
    const scopeScanText = commentRanges.length > 0 ? maskXmlCommentRanges(source, commentRanges) : source;
    const { editable, hasUnclosedScope } = resolveScopeRanges(scopeScanText, settings);
    // A later closing tag can still put the entire body inside protected text.
    // Completed comments and variable updates have already been masked.
    if (options.streamingSnapshot && (hasUnclosedScope
        || /<UpdateVariable\b/iu.test(scopeScanText)
        || (aiSettings.protectXmlComments === true && scopeScanText.includes('<!--')))) return [];
    const matches = [];

    const matchers = Array.isArray(options.compiledMatchers)
        ? options.compiledMatchers
        : compileAiMatchers(settings);
    for (const matcher of matchers) {
        for (const segment of segments) {
            for (const match of iterateRuleMatches(source, matcher.regex, segment.start, segment.end)) {
                const matchedText = match[0];
                const start = match.index;
                const end = start + matchedText.length;
                if (containingRange(editable, start, end)
                    && !rangeOverlapsAny(start, end, placeholderRanges)
                    && !rangeOverlapsAny(start, end, codeRanges)
                    && !rangeOverlapsAny(start, end, commentRanges)) {
                    matches.push({
                        ...matcher,
                        matchedText,
                        captures: match.slice(1),
                        groups: match.groups && typeof match.groups === 'object' ? { ...match.groups } : null,
                        start,
                        end,
                    });
                }
            }
        }
    }

    return matches.sort((a, b) => a.start - b.start || a.end - b.end);
}

function getAiProgramFallbackReplacement(match, sourceText = '') {
    const replacements = Array.isArray(match?.replacements) ? match.replacements : [];
    if (replacements.length === 0) return '';

    if (match.mode === 'regex') {
        const args = [
            ...(Array.isArray(match.captures) ? match.captures : []),
            Number(match.start) || 0,
            String(sourceText || ''),
        ];
        if (match.groups && typeof match.groups === 'object') args.push(match.groups);
        return resolveProcessorReplacement({ kind: 'regex', replacements }, String(match.matchedText || ''), args);
    }

    return String(pickReplacement(replacements) ?? '');
}

export function getOccurrenceProgramFallbackText(occurrence, sourceText) {
    // Automatic tasks select only on fallback; retain even deletion for later finalization.
    if (occurrence.programFallbackText === undefined) {
        occurrence.programFallbackText = getAiProgramFallbackReplacement(occurrence, sourceText);
    }
    return occurrence.programFallbackText;
}

export function applyAiProgramFallbackMatches(text, matches = []) {
    const source = String(text || '');
    if (!source || !Array.isArray(matches) || !matches.length) return source;
    return applyTextReplacements(source, matches, match => {
        if (source.slice(match.start, match.end) !== String(match.matchedText || '')) return;
        return getAiProgramFallbackReplacement(match, source);
    });
}

export function collectEditableRanges(text, settings, aiSettings, xmlSegments = collectAiXmlScopeSegments(text, aiSettings)) {
    const source = String(text || '');
    if (xmlSegments.length === 0) return [];

    const commentRanges = [
        ...collectVariableUpdateRanges(source),
        ...(aiSettings?.protectXmlComments === true ? collectXmlCommentRanges(source) : []),
    ].sort((a, b) => a.start - b.start);
    const scopeScanText = commentRanges.length > 0 ? maskXmlCommentRanges(source, commentRanges) : source;
    const { editable } = resolveScopeRanges(scopeScanText, settings);
    const xmlBodies = xmlSegments.map((segment) => ({ start: segment.start, end: segment.end }));
    return subtractRanges(intersectRanges(xmlBodies, editable), [
        ...collectMvuStatusPlaceholderRanges(source),
        ...collectCodeRanges(source),
        ...commentRanges,
    ]);
}

function copyRawOccurrence(match, sentenceStart, sourceText, options) {
    return {
        ruleIndex: Number(match.ruleIndex),
        subRuleIndex: Number(match.subRuleIndex),
        aiPromptTemplate: String(match.aiPromptTemplate || ''),
        matchedText: String(match.matchedText || ''),
        relativeStart: match.start - sentenceStart,
        // Keep automatic fallback inputs without selecting a candidate on the AI path.
        ...(options.includeProgramFallback !== false
            ? { programFallbackText: getAiProgramFallbackReplacement(match, sourceText) }
            : {
                mode: match.mode,
                replacements: [...match.replacements],
                captures: match.captures,
                groups: match.groups,
                start: match.start,
            }),
    };
}

export function buildRewriteItems(text, matches, settings, aiSettings, options = {}) {
    const source = String(text || '');
    if (!Array.isArray(matches) || matches.length === 0) return [];
    const segments = collectAiXmlScopeSegments(source, aiSettings);
    const editableRanges = collectEditableRanges(source, settings, aiSettings, segments);
    return collectRewriteTargets(source, matches, editableRanges)
        .map((target, index) => {
            const segment = containingRange(segments, target.start, target.end);
            if (!segment) return null;
            return {
                id: typeof options.createId === 'function'
                    ? String(options.createId(index, target))
                    : `hit-${index + 1}`,
                segmentIndex: segment.index,
                start: target.start,
                end: target.end,
                relativeStart: target.start - segment.start,
                text: source.slice(target.start, target.end),
                matches: target.matches
                    .sort((left, right) => left.start - right.start || left.end - right.end)
                    .map((match) => copyRawOccurrence(match, target.start, source, options)),
            };
        })
        .filter(Boolean);
}

export function resolveRewriteTrackedRanges(sourceText, items, aiSettings, scopeSettings) {
    const source = String(sourceText || '');
    const segments = collectAiXmlScopeSegments(source, aiSettings);
    const editable = scopeSettings && collectEditableRanges(source, scopeSettings, aiSettings, segments);
    return resolveTargetRanges(source, items, segments, editable);
}

export function countMatchedAiRules(matches = []) {
    return new Set(matches.map(match => `${match.ruleIndex}:${match.subRuleIndex}`)).size;
}

// buildRewriteItems orders occurrences by position. Track the furthest end so
// nested and partially overlapping hits count, but adjacent hits stay distinct.
export function getMultiRuleTargets(items = []) {
    const multiple = [];
    items.forEach((item, index) => {
        if (!item?.matches || item.matches.length < 2) return;
        const groups = new Map();
        let furthest = -1, owner = '', overlap = false;
        for (const match of item.matches) {
            const { ruleIndex, subRuleIndex, relativeStart, matchedText } = match;
            const key = `${ruleIndex}:${subRuleIndex}`;
            if (!groups.has(ruleIndex)) groups.set(ruleIndex, new Set());
            groups.get(ruleIndex).add(subRuleIndex);
            if (relativeStart < furthest && key !== owner) overlap = true;
            const end = relativeStart + matchedText.length;
            if (end > furthest) {
                furthest = end;
                owner = key;
            }
        }
        if (groups.size > 1 || groups.get(item.matches[0].ruleIndex).size > 1) {
            multiple.push({ index, groups, overlap });
        }
    });
    return multiple;
}

export function extractCurrentAiRewriteScope(text, aiSettings) {
    const source = String(text || '');
    const segments = collectAiXmlScopeSegments(source, aiSettings);
    if (segments.length === 0) {
        return { ok: false, text: '', tailLength: source.length, reason: 'content-scope-missing' };
    }
    const scopedText = getAiXmlScopedRequestText(source, aiSettings);
    return {
        ok: true,
        text: scopedText,
        tailLength: Math.max(0, source.length - scopedText.length),
        reason: '',
    };
}
