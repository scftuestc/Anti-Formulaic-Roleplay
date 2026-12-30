// Only trust metadata delivered with this connection's exact model ID.
// Keep provider routing, prices, descriptions and arbitrary fields out of settings.
import { isRecord } from '../util/primitives.js';

const optionalFields = ['temperature', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty', 'repetition_penalty',
    'seed', 'stop', 'min_p', 'top_a', 'reasoning', 'include_reasoning', 'reasoning_effort'];
const knownParameters = [...optionalFields, 'response_format', 'structured_outputs', 'max_tokens', 'max_completion_tokens'];

function positive(value) {
    return Number.isSafeInteger(value) && value > 0;
}

function projectCapabilities(entry) {
    if (!isRecord(entry)) return null;
    const result = {};
    const parameters = entry.supported_parameters;
    if (Array.isArray(parameters) && parameters.every(key => typeof key === 'string')) {
        const supported = knownParameters.filter(key => parameters.includes(key));
        if (supported.length) result.supported_parameters = supported;
    }
    if (positive(entry.context_length)) result.context_length = entry.context_length;
    const max = entry.top_provider?.max_completion_tokens;
    if (positive(max)) result.top_provider = { max_completion_tokens: max };
    return Object.keys(result).length ? result : null;
}

function excludesText(modalities) {
    return Array.isArray(modalities) && modalities.length > 0 && !modalities.includes('text');
}

export function readOpenRouterCatalog(options) {
    const ids = [], models = new Map();
    for (const entry of Array.isArray(options) ? options : []) {
        const value = typeof entry === 'string' ? entry : entry?.id ?? entry?.name;
        if (typeof value !== 'string' || !value.trim()) continue;
        const architecture = entry?.architecture;
        if (excludesText(architecture?.input_modalities) || excludesText(architecture?.output_modalities)) continue;
        const id = value.trim();
        ids.push(id);
        if (!models.has(id)) models.set(id, projectCapabilities(entry));
    }
    return { ids, models: Object.fromEntries(models) };
}

// A preset owns the list. In-flight tasks and Deep Clean need only the selected row.
export function snapshotOpenRouterModels(settings, ids) {
    if (settings.providerId !== 'openrouter' || !isRecord(settings.openRouterModels)) return null;
    const rows = [];
    for (const id of ids) {
        if (!Object.hasOwn(settings.openRouterModels, id)) continue;
        const record = projectCapabilities(settings.openRouterModels[id]);
        if (record) rows.push([id, record]);
    }
    return rows.length ? Object.fromEntries(rows) : null;
}

function selected(settings) {
    if (settings.providerId !== 'openrouter') return null;
    const id = String(settings.model ?? '').trim();
    return projectCapabilities(settings.openRouterModels?.[id]);
}

export function openRouterSupports(settings, field) {
    return selected(settings)?.supported_parameters?.includes(field);
}

export function unsupportedOpenRouterFields(settings) {
    const parameters = selected(settings)?.supported_parameters;
    // Never remove an explicit output ceiling or change upstream provider routing.
    return parameters ? optionalFields.filter(field => !parameters.includes(field)) : [];
}

export function describeOpenRouterModel(settings, request) {
    const row = selected(settings);
    const notes = [row?.supported_parameters ? '已按模型列表匹配参数' : '列表未提供可用参数信息，沿用 OpenRouter 通用设置'];
    if (row?.context_length) notes.push('上下文 ' + row.context_length);
    const max = row?.top_provider?.max_completion_tokens;
    if (max) {
        notes.push('参考输出上限 ' + max);
        if ((request.requestMaxCompletionTokens ?? request.requestMaxTokens) > max) notes.push('设置超过该上限，请核对路由与输出长度');
    }
    return notes.join(' · ');
}
