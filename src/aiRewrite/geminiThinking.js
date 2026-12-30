// Google maps the Chat Completions efforts to these token budgets on Gemini 2.5.
import { isRecord } from '../util/primitives.js';

const budgets = { none: 0, low: 1024, medium: 8192, high: 24576 };
const levels = ['low', 'medium', 'high'];

export function geminiThinkingBudget(model, mode) {
    return /^gemini-2\.5-/i.test(model) ? budgets[mode] : undefined;
}

export function geminiThinking(model, custom = false) {
    const id = String(model || '').trim().toLowerCase();
    const modes = ['default'];
    if (/^gemini-2\.5-(?:flash|pro)(?:-|$)/.test(id)) {
        if (id.startsWith('gemini-2.5-flash')) modes.push('none');
        modes.push(...levels);
        return { modes, help: '低、中、高对应 1024、8192、24576 个思考令牌。思考和正文共用输出上限，Pro 不能关闭思考。' };
    }
    if (/^gemini-3-pro(?:-|$)/.test(id)) modes.push('low', 'high');
    else if (/^gemini-3(?:\.[156])?-flash(?:-|$)/.test(id)) modes.push('minimal', ...levels);
    else if (/^gemini-(?:3\.(?:1-pro|[78]-flash)|(?:4-)?(?:argon|carbon))(?:-|$)/.test(id)) modes.push(...levels);
    else if (/^gemini-(?:4-)?(?:helium|hydrogen|neon)(?:-|$)/.test(id)) {
        if (id.includes('helium')) modes.push('minimal');
        modes.push(...levels, 'xhigh');
    } else if (custom && !id.startsWith('gemini-')) modes.push(...levels);
    return { modes, help: modes.length === 1 ? '请选择支持思考的 Gemini 型号。未识别的型号沿用接口默认值。'
        : '此型号可调强度，无法关闭思考。「极低」仍可能消耗思考令牌。' };
}

export function applyGeminiThinking(api, excluded, mode, vertexChat) {
    if (mode === 'default') return;
    const extra = api.custom_include_body;
    for (const key of ['reasoning_effort', 'reasoning', 'enable_thinking', 'thinkingConfig', 'thinking_config', 'thinking_budget', 'thinking_level']) {
        delete extra[key];
    }
    if (api.source === 'makersuite' || api.source === 'vertexai') {
        const config = isRecord(extra.generationConfig) ? { ...extra.generationConfig } : {};
        delete config.thinkingConfig;
        delete config.thinking_config;
        delete extra.extra_body;
        const budget = geminiThinkingBudget(api.model, mode);
        const key = budget != null ? 'thinkingBudget' : 'thinkingLevel';
        if (!['generationConfig', 'thinkingConfig', 'generationConfig.thinkingConfig', key,
            'thinkingConfig.' + key, 'generationConfig.thinkingConfig.' + key].some(name => excluded.has(name))) {
            config.thinkingConfig = { [key]: budget ?? mode.toUpperCase() };
        }
        extra.generationConfig = config;
        return;
    }

    // Vertex documents low/medium/high for 2.5 and four levels for 3. Use its
    // Google extension for zero budget and XHIGH. Never send both controls.
    const body = isRecord(extra.extra_body) ? { ...extra.extra_body } : {};
    const google = isRecord(body.google) ? { ...body.google } : {};
    delete google.thinking_config;
    delete google.thinkingConfig;
    if (vertexChat && (mode === 'none' || mode === 'xhigh')) {
        const key = mode === 'none' ? 'thinking_budget' : 'thinking_level';
        if (!['extra_body', 'extra_body.google', 'extra_body.google.thinking_config',
            'extra_body.google.thinking_config.' + key].some(name => excluded.has(name))) {
            google.thinking_config = { [key]: mode === 'none' ? 0 : 'XHIGH' };
        }
    } else if (!excluded.has('reasoning_effort')) extra.reasoning_effort = mode;
    if (Object.keys(google).length) body.google = google;
    else delete body.google;
    if (Object.keys(body).length) extra.extra_body = body;
    else delete extra.extra_body;
}

export function readGeminiThinkingMode(extra) {
    const config = extra.generationConfig?.thinkingConfig ?? extra.extra_body?.google?.thinking_config;
    const level = config?.thinkingLevel ?? config?.thinking_level;
    if (typeof level === 'string') return level.toLowerCase();
    const budget = config?.thinkingBudget ?? config?.thinking_budget;
    if (budget === 0) return 'off';
    if (Number.isSafeInteger(budget) && budget > 0) return levels.find(mode => budgets[mode] === budget) || 'enabled';
    return undefined;
}
