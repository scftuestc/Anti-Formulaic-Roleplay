// Planning only. Never raise the configured limit or change the requested effort.
import { snapshotAiRequestSettings } from '../diagnostics/fields.js';
import { buildAiRequestParameters } from './generation.js';
import { geminiThinkingBudget } from './geminiThinking.js';
import { getThinkingOptions } from './thinking.js';
import { normalizeAiModelId } from './providers.js';
import { isQwenSite } from './qwen.js';
import { normalizeCustomCapabilities } from './customCapabilities.js';

// Effort levels are not token counts. Use a conservative grouping estimate only
// when a shared ceiling and an effective or known default effort apply.
const shares = { minimal: 0.25, low: 0.25, enabled: 0.5, medium: 0.5, high: 0.75, xhigh: 0.75, max: 0.75 };
const sharedProviders = new Set(['openai', 'gemini', 'vertexai', 'anthropic', 'deepseek', 'moonshot', 'minimax']);

export function getAiOutputBudget(settings, request) {
    const { requestMaxTokens, requestMaxCompletionTokens, thinkingMode, thinkingBudget } = request;
    const limit = Math.min(...[requestMaxTokens, requestMaxCompletionTokens].filter(n => n > 0));
    const unchanged = { limit, body: limit };
    if (!Number.isFinite(limit) || thinkingMode === 'off') return unchanged;
    const id = settings.providerId;
    const model = normalizeAiModelId(id, settings.model);
    const customBudget = normalizeCustomCapabilities(settings)?.budget;
    const defaults = thinkingMode === 'default' && !thinkingBudget && ['moonshot', 'minimax'].includes(id)
        ? getThinkingOptions({ ...settings, model }).defaultEffort : undefined;
    const effort = defaults ?? thinkingMode;
    const active = thinkingBudget > 0 || Object.hasOwn(shares, effort);
    if (customBudget === 'separate' || id === 'siliconflow' || (id === 'volcengine' && !requestMaxCompletionTokens)) {
        return active ? { ...unchanged, separate: true } : unchanged;
    }
    // Legacy Qwen max_tokens and third-party gateways can vary by model.
    if (customBudget !== 'shared' && !sharedProviders.has(id) && !(requestMaxCompletionTokens && (isQwenSite(id) || id === 'volcengine'))) return unchanged;
    if (!active) {
        return { ...unchanged, automatic: getThinkingOptions({ ...settings, model }).modes.length > 1 };
    }
    const budget = thinkingBudget ?? (['gemini', 'vertexai'].includes(id) ? geminiThinkingBudget(model, thinkingMode) : undefined);
    const reserve = budget ?? Math.ceil(limit * shares[effort]);
    return { limit, body: Math.max(0, limit - reserve) };
}

export function describeAiOutputBudget(settings, request) {
    const { body, limit, separate, automatic } = getAiOutputBudget(settings, request);
    if (separate) return '思考与正文上限独立，正文上限仍为 ' + limit + ' 个令牌';
    if (automatic) return '模型可能自动分配思考令牌，若正文截断请减小单次请求规模';
    if (body === limit) return '';
    if (!body) return '预估思考预算达到或超过输出上限，已停止合批。单个目标仍可能截断，请检查思考设置';
    const known = ['moonshot', 'minimax'].includes(settings.providerId);
    const prefix = known && request.thinkingMode === 'default' && !request.thinkingBudget ? '按型号默认思考估算，' : '';
    const warning = known && body < 1024 ? '，正文可能截断，请提高输出上限或减少目标数' : '，可能增加请求次数';
    return prefix + '思考与正文共用输出上限，正文合批预算估计为 ' + body + ' 个令牌' + warning;
}

export function getAiBatchOutputLimit(settings = {}, { daily = false } = {}) {
    try {
        const request = snapshotAiRequestSettings(buildAiRequestParameters(settings), settings);
        const { limit, body } = getAiOutputBudget(settings, request);
        // Daily requests historically use only the target count outside shared thinking.
        return daily && body === limit ? Infinity : body;
    } catch {
        // Execution owns configuration failures, diagnostics and Program fallback.
        return Infinity;
    }
}

// Compact JSON echo at one UTF-16 unit per token. Include a trailing comma
// per target and charge one more unit for the whole object.
export function estimateTargetOutput({ id, text }) {
    return JSON.stringify({ [id]: text }).length - 1;
}
