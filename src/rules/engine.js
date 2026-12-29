import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { programRuntimeState } from './state.js';
import { logger } from '../log.js';
import { buildSimpleWildcardPattern, compileRegexTarget, iterateRuleMatches } from './regex.js';
import { escapeRegExp } from '../util/regex.js';
import { upperBoundByEnd } from '../util/primitives.js';
import { collectMvuStatusPlaceholderRanges, getEnabledScopeTags, resolveScopeRanges } from '../scope/model.js';

// Final Program and temporary streaming replacement owner; callers own mutation and persistence.

export function buildTargetLiteralPattern(value = '') {
    return escapeRegExp(value);
}

export function buildSimpleTargetPattern(target = '') {
    const source = String(target ?? '');
    let pattern = '';

    for (let index = 0; index < source.length; index++) {
        const char = source[index];
        if (char === '*') {
            pattern += buildSimpleWildcardPattern();
            continue;
        }

        if (char === '?') {
            pattern += '?';
            continue;
        }

        if (char === '{') {
            const closeIndex = source.indexOf('}', index + 1);
            if (closeIndex > index) {
                const alternatives = source
                    .slice(index + 1, closeIndex)
                    .split(/[,，]/)
                    .map((item) => item.trim())
                    .filter(Boolean)
                    .map((item) => buildTargetLiteralPattern(item));
                if (alternatives.length > 0) {
                    pattern += `(?:${alternatives.join('|')})`;
                    index = closeIndex;
                    continue;
                }
            }
        }

        pattern += buildTargetLiteralPattern(char);
    }

    return pattern;
}

export function compileSimpleTargetPattern(target) {
    try {
        const pattern = buildSimpleTargetPattern(target);
        const regex = new RegExp(pattern, 'gmu');
        if (regex.test('')) {
            return { ok: false, error: { message: '会匹配空字符串，存在风险，请改写规则。' } };
        }
        return { ok: true, value: { pattern, regex } };
    } catch (error) {
        return { ok: false, error: { message: error?.message || '简易规则语法错误。' } };
    }
}

export function validateSimpleTargetInputs(targets) {
    const list = Array.isArray(targets) ? targets : [];
    for (let index = 0; index < list.length; index++) {
        const target = String(list[index] ?? '').trim();
        if (!target) continue;
        const compiled = compileSimpleTargetPattern(target);
        if (!compiled.ok) {
            return {
                ok: false,
                error: { line: index + 1, input: target, message: compiled.error.message },
            };
        }
    }
    return { ok: true };
}

function createProcessorBucket() {
    return {
        textTargets: [],
        wordToReplacements: Object.create(null),
        processors: [],
    };
}

function addTextTargetToBucket(bucket, target, replacements) {
    bucket.textTargets.push(target);
    bucket.wordToReplacements[target] = replacements;
}

function finalizeProcessorBucket(bucket) {
    const processors = [...bucket.processors];
    if (bucket.textTargets.length > 0) {
        const textTargets = [...new Set(bucket.textTargets)].sort((a, b) => b.length - a.length);
        const textRegex = new RegExp(`(${textTargets.map((target) => escapeRegExp(target)).join('|')})`, 'gmu');
        processors.unshift({
            regex: textRegex,
            replacerMap: bucket.wordToReplacements,
            kind: 'text',
        });
    }
    return processors;
}

export function compileProcessors(rules = [], options = {}) {
    return compileReplacementProcessors(rules, options, false);
}

function compileReplacementProcessors(rules, options, includeAi) {
    const warn = typeof options.warn === 'function' ? options.warn : () => {};
    const dataBucket = createProcessorBucket();

    for (const rule of (Array.isArray(rules) ? rules : [])) {
        if (rule.enabled === false) continue;
        const subRulesToProcess = Array.isArray(rule.subRules) ? rule.subRules : [];

        for (const sub of subRulesToProcess) {
            if (!sub || typeof sub !== 'object' || sub.enabled === false) continue;
            const rewriteMode = sub.rewriteMode === 'ai' ? 'ai' : 'program';
            if (rewriteMode !== 'program' && !includeAi) continue;

            const mode = sub.mode || 'text';
            const targets = Array.isArray(sub.targets) ? [...sub.targets] : [];
            const replacements = Array.isArray(sub.replacements) ? [...sub.replacements] : [];

            if (mode === 'text') {
                for (const t of targets) {
                    if (t) {
                        addTextTargetToBucket(dataBucket, t, replacements);
                    }
                }
            } else if (mode === 'regex' || mode === 'simple') {
                const compile = mode === 'regex' ? compileRegexTarget : compileSimpleTargetPattern;
                for (const target of targets) {
                    if (!target) continue;
                    const compiled = compile(target);
                    if (!compiled.ok) {
                        const label = mode === 'regex' ? '忽略非法正则表达式' : '简易规则解析失败';
                        warn(`${label}: ${target} (${compiled.error.message})`);
                        continue;
                    }
                    dataBucket.processors.push({ regex: compiled.value.regex, replacements, kind: mode });
                }
            }
        }
    }

    return {
        dataProcessors: finalizeProcessorBucket(dataBucket),
        textTargetCount: dataBucket.textTargets.length,
    };
}

export function buildProcessors() {
    if (!programRuntimeState.processorsDirty) {
        return programRuntimeState.activeProcessors;
    }
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName] || {};
    const options = {
        warn: (message) => logger.warn(message),
    };
    const compiled = compileProcessors(settings.rules || [], options);

    programRuntimeState.activeProcessors = compiled.dataProcessors;
    programRuntimeState.streamingProcessors = compileReplacementProcessors(settings.rules || [], options, true).dataProcessors;
    programRuntimeState.processorsDirty = false;
    const regexProcessorCount = programRuntimeState.activeProcessors.filter((processor) => processor.kind === 'regex').length;
    const simpleProcessorCount = programRuntimeState.activeProcessors.filter((processor) => processor.kind === 'simple').length;
    logger.info(`规则处理器构建完成，共 ${programRuntimeState.activeProcessors.length} 个数据处理器（文本:${compiled.textTargetCount} | 正则:${regexProcessorCount} | 简易:${simpleProcessorCount}）`);
    return programRuntimeState.activeProcessors;
}

/**
 * 从替换词列表中选择一个替换值。
 * @param {string[]} replacements 候选替换词列表。
 * @returns {string} 最终替换词。
 */
export function pickReplacement(replacements) {
    if (!Array.isArray(replacements) || replacements.length === 0) return '';
    const randIndex = Math.floor(Math.random() * replacements.length);
    return replacements[randIndex];
}

function extractRegexCaptures(args) {
    const hasNamedGroups = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const trailingMetaCount = hasNamedGroups ? 3 : 2;
    const captureCount = Math.max(0, args.length - trailingMetaCount);
    return args.slice(0, captureCount);
}

function renderRegexReplacementTemplate(template, captures) {
    const source = String(template ?? '');
    let output = '';

    for (let index = 0; index < source.length; index++) {
        const char = source[index];

        if (char === '\\') {
            const nextChar = source[index + 1];
            if (nextChar === undefined) {
                output += '\\';
                continue;
            }
            if (nextChar === 'n') output += '\n';
            else if (nextChar === 'r') output += '\r';
            else if (nextChar === 't') output += '\t';
            else if (nextChar === '\\') output += '\\';
            else if (nextChar === '$') output += '$';
            else output += `\\${nextChar}`;
            index++;
            continue;
        }

        if (char === '$') {
            const firstDigit = source[index + 1];
            if (/[1-9]/.test(firstDigit || '')) {
                let captureDigits = firstDigit;
                const secondDigit = source[index + 2];
                if (/\d/.test(secondDigit || '')) captureDigits += secondDigit;
                const captureIndex = Number(captureDigits) - 1;
                output += captures[captureIndex] ?? '';
                index += captureDigits.length;
                continue;
            }
        }

        output += char;
    }

    return output;
}

// A position belongs to one processor's input within one scope segment.
function indexStreamingChoices(choices) {
    const byProcessor = new Map();
    for (const choice of choices) {
        const { processor, scopeStart, start } = choice;
        if (!byProcessor.has(processor)) byProcessor.set(processor, new Map());
        const scopes = byProcessor.get(processor);
        if (!scopes.has(scopeStart)) scopes.set(scopeStart, new Map());
        scopes.get(scopeStart).set(start, choice);
    }
    return byProcessor;
}

function pickProgramCandidate(replacements, processor, match, options = {}) {
    if (replacements.length <= 1) return replacements[0] ?? '';
    const choices = options.streamingChoices;
    if (!choices) return pickReplacement(replacements);
    const start = options.occurrenceStart;
    const scopeStart = options.scopeStart || 0;
    const matchedText = String(match);
    const existing = choices.previous.get(processor)?.get(scopeStart)?.get(start);
    const choice = existing?.matchedText === matchedText ? existing : {
        processor, scopeStart, start, matchedText, candidate: pickReplacement(replacements),
    };
    choices.next.push(choice);
    return choice.candidate;
}

export function applyStreamingProgram(originalText, choices) {
    buildProcessors();
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName] || {};
    const frameChoices = { previous: indexStreamingChoices(choices), next: [] };
    const programText = applyScopedCompiledReplacements(
        originalText,
        programRuntimeState.streamingProcessors,
        settings,
        { streamingChoices: frameChoices },
    );
    // Retain only actual occurrences in the latest frame, not historical choices.
    choices.length = 0;
    for (const choice of frameChoices.next) choices.push(choice);
    return programText;
}

export function resolveProcessorReplacement(proc, match, args = [], options = {}) {
    if (proc?.kind === 'regex') {
        const reps = proc.replacements;
        if (!reps || reps.length === 0) return '';
        const rep = pickProgramCandidate(reps, proc, match, options);
        return renderRegexReplacementTemplate(rep, extractRegexCaptures(args));
    }

    if (proc?.kind === 'simple') {
        const reps = proc.replacements;
        if (!reps || reps.length === 0) return '';
        const rep = pickProgramCandidate(reps, proc, match, options);
        return String(rep ?? '');
    }

    const reps = proc?.replacerMap?.[match];
    if (!reps || reps.length === 0) return '';
    const rep = pickProgramCandidate(reps, proc, match, options);
    return rep;
}

// Each processor reports disjoint matches in input order. Find the first edit
// ending after the boundary and apply the cumulative shift from earlier edits.
function projectBoundary(edits, position, isEnd) {
    const index = upperBoundByEnd(edits, position);
    const shift = index ? edits[index - 1].shift : 0;
    const edit = edits[index];
    if (!edit || position <= edit.start) return position + shift;
    return isEnd ? edit.end + edit.shift : edit.start + shift;
}

function projectRanges(ranges, edits) {
    for (const range of ranges) {
        const { start, end } = range;
        range.start = projectBoundary(edits, start, false);
        // A later edit spanning a deletion must not revive the deleted match.
        range.end = start === end ? range.start : projectBoundary(edits, end, true);
    }
}

function getReplaceCallbackOffset(args = []) {
    const hasNamedGroups = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const offset = args[args.length - (hasNamedGroups ? 3 : 2)];
    return Number.isInteger(offset) ? offset : -1;
}

export function applyCompiledReplacementsWithTrackedRanges(originalText, processors = [], ranges = [], options = {}) {
    const source = String(originalText ?? '');
    if (!source) return { text: source, ranges: [...ranges], valid: true };

    let text = source;
    const trackedRanges = (Array.isArray(ranges) ? ranges : []).map((range) => ({ ...range }));
    const protectedRanges = [
        ...collectMvuStatusPlaceholderRanges(source),
        ...(options.protectedRanges || []).map((range) => ({ ...range })),
    ].sort((a, b) => a.start - b.start);
    const trackOffsets = trackedRanges.length > 0 || protectedRanges.length > 0;
    let valid = trackedRanges.every((range) => Number.isInteger(range.start)
        && Number.isInteger(range.end)
        && range.start >= 0
        && range.end >= range.start
        && range.end <= source.length);
    if (!valid) return { text: source, ranges: trackedRanges, valid: false };

    (Array.isArray(processors) ? processors : []).forEach((proc) => {
        if (!proc?.regex) return;
        const edits = [];
        let shift = 0;
        let protectedIndex = 0;
        text = text.replace(proc.regex, (match, ...args) => {
            if (!match) {
                valid = false;
                return match;
            }
            const sourceStart = getReplaceCallbackOffset(args);
            if (sourceStart < 0) {
                valid = false;
                return String(resolveProcessorReplacement(proc, match, args) ?? '');
            }
            const end = sourceStart + match.length;
            // Both matches and protection are still in this processor's input coordinates.
            while (protectedIndex < protectedRanges.length && protectedRanges[protectedIndex].end <= sourceStart) {
                protectedIndex++;
            }
            if (protectedIndex < protectedRanges.length && protectedRanges[protectedIndex].start < end) return match;
            const replacement = String(resolveProcessorReplacement(proc, match, args, {
                ...options,
                occurrenceStart: sourceStart,
            }) ?? '');
            if (trackOffsets && replacement.length !== match.length) {
                shift += replacement.length - match.length;
                edits.push({ start: sourceStart, end, shift });
            }
            return replacement;
        });
        if (edits.length) {
            projectRanges(trackedRanges, edits);
            projectRanges(protectedRanges, edits);
        }
    });
    return { text, ranges: trackedRanges, valid };
}

export function applyCompiledReplacements(originalText, processors = [], options = {}) {
    return applyCompiledReplacementsWithTrackedRanges(originalText, processors, [], options).text;
}

export function countProcessorMatches(originalText, processors = []) {
    if (typeof originalText !== 'string' || !originalText) return 0;
    let hitCount = 0;
    const protectedRanges = collectMvuStatusPlaceholderRanges(originalText);

    (Array.isArray(processors) ? processors : []).forEach((processor) => {
        if (!processor?.regex) return;
        for (const match of iterateRuleMatches(originalText, processor.regex)) {
            if (!protectedRanges.some((range) => match.index < range.end && range.start < match.index + match[0].length)) hitCount++;
        }
    });

    return hitCount;
}

export function countScopedProcessorMatches(originalText, processors = [], settings = {}) {
    if (typeof originalText !== 'string' || !originalText) return 0;

    let hitCount = 0;
    for (const { start, end } of resolveScopeRanges(originalText, settings).editable) {
        hitCount += countProcessorMatches(originalText.slice(start, end), processors);
    }
    return hitCount;
}

/**
 * 对消息文本应用“范围标签模式 + 规则替换”。
 * protect 模式保留标签内文本，cleanse-inside 模式仅净化标签内文本。
 * @param {string} originalText 原始文本。
 * @param {object} [options={}] 替换选项。
 * @returns {string} 替换后的文本。
 */
export function applyScopedReplacements(originalText, options = {}) {
    return applyScopedReplacementsWithTrackedRanges(originalText, [], options).text;
}

export function applyScopedReplacementsWithTrackedRanges(originalText, ranges = [], options = {}) {
    if (typeof originalText !== 'string' || !originalText) {
        return { text: String(originalText ?? ''), ranges: [...ranges], valid: true };
    }

    const { extension_settings } = getAppContext();
    const scopeSettings = options.scopeSettings ?? (extension_settings?.[extensionName] || {});
    if (scopeSettings.scopeTagMode === 'cleanse-inside' && !getEnabledScopeTags(scopeSettings).length) {
        return { text: originalText, ranges: [...ranges], valid: true };
    }
    const processors = buildProcessors();
    return applyScopedCompiledReplacementsWithTrackedRanges(
        originalText,
        processors,
        scopeSettings,
        ranges,
        options,
    );
}

export function applyScopedCompiledReplacements(originalText, processors = [], scopeSettings = {}, options = {}) {
    return applyScopedCompiledReplacementsWithTrackedRanges(
        originalText,
        processors,
        scopeSettings,
        [],
        options,
    ).text;
}

export function applyScopedCompiledReplacementsWithTrackedRanges(originalText, processors = [], scopeSettings = {}, ranges = [], options = {}) {
    const source = String(originalText ?? '');
    let valid = Array.isArray(ranges) && ranges.every((range) => Number.isInteger(range?.start)
        && Number.isInteger(range?.end)
        && range.start >= 0
        && range.end >= range.start
        && range.end <= source.length);
    if (!source || !valid) return { text: source, ranges: [...ranges], valid };

    const transformRange = (start, end, shouldTransform) => {
        const localRanges = [];
        for (const range of ranges) {
            if (range.end <= start || range.start >= end) continue;
            if (range.start < start || range.end > end) {
                valid = false;
                continue;
            }
            localRanges.push({ ...range, start: range.start - start, end: range.end - start });
        }
        const segment = source.slice(start, end);
        // Keep normal full-message scope parsing; only replacement matches are protected.
        const localOptions = options.protectedRanges ? {
            ...options,
            scopeStart: start,
            protectedRanges: options.protectedRanges
                .filter((range) => range.start < end && start < range.end)
                .map((range) => ({
                    start: Math.max(range.start, start) - start,
                    end: Math.min(range.end, end) - start,
                })),
        } : {
            ...options,
            scopeStart: start,
        };
        const result = shouldTransform
            ? applyCompiledReplacementsWithTrackedRanges(segment, processors, localRanges, localOptions)
            : { text: segment, ranges: localRanges, valid: true };
        valid = valid && result.valid;
        return result;
    };

    let output = '';
    let cursor = 0;
    const trackedRanges = [];
    const appendRange = (start, end, shouldTransform) => {
        const result = transformRange(start, end, shouldTransform);
        const outputStart = output.length;
        output += result.text;
        // Segment ranges are private copies. Avoid spreading a whole segment into one call.
        for (const range of result.ranges) {
            range.start += outputStart;
            range.end += outputStart;
            trackedRanges.push(range);
        }
    };

    for (const { start, end } of resolveScopeRanges(source, scopeSettings).editable) {
        if (cursor < start) appendRange(cursor, start, false);
        appendRange(start, end, true);
        cursor = end;
    }
    if (cursor < source.length) appendRange(cursor, source.length, false);

    if (trackedRanges.length !== ranges.length) valid = false;
    return { text: output, ranges: trackedRanges, valid };
}
