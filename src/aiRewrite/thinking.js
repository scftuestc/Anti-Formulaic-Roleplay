// Shared by the selector and the request builder. "default" preserves advanced fields.
import { isLukerHost } from '../integrations/luker.js';
import { isRecord } from '../util/primitives.js';
import { resolveCustomProfile } from './customProfile.js';
import { isQwenSite, qwenThinking } from './qwen.js';
import { geminiThinking } from './geminiThinking.js';
import { glmThinking } from './glm.js';
import { siliconFlowThinking } from './siliconFlow.js';
import { openRouterSupports } from './openRouter.js';
import { customThinkingOptions, normalizeCustomCapabilities } from './customCapabilities.js';

export const thinkingLabels = {
    default: '接口默认', off: '关闭', none: '关闭', enabled: '开启', minimal: '极低',
    low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高',
};
export const deepSeekThinkingModes = ['off', 'low', 'high', 'max'];
const levels = ['low', 'medium', 'high'];

function openAiThinking(model, custom = false) {
    const id = String(model || '').trim().toLowerCase();
    let efforts = [];
    if (!/-(?:chat|pro|codex)(?:-|$)/.test(id)) {
        if (/^(?:o1(?!-(?:preview|mini))|o3|o4)(?:-|$)/.test(id)) efforts = levels;
        else if (/^gpt-5(?:-|$)/.test(id)) efforts = ['minimal', ...levels];
        else if (/^gpt-5\.1(?:-|$)/.test(id)) efforts = ['none', ...levels];
        else if (/^gpt-5\.[2-5](?:-|$)/.test(id)) efforts = ['none', ...levels, 'xhigh'];
        else if (/^gpt-6(?:\.[1-3])?-(?:astra|sol)(?:-|$)/.test(id)) efforts = [...levels, 'xhigh'];
        else if (custom && !/^gpt-/.test(id)) efforts = ['none', 'minimal', ...levels, 'xhigh'];
    }
    return { modes: ['default', ...efforts], help: efforts.length
        ? '通过 reasoning_effort 设置强度。思考和正文共用输出上限。'
        : '请选择支持调整推理强度的 OpenAI 对话模型。未识别的型号沿用接口默认值。' };
}

function claudeThinking(model, native) {
    const later = /^claude-(?:(?:opus|sonnet|haiku|fable|mythos)-5|mythos-preview)/i.test(model);
    const recent = /^claude-(?:opus|sonnet)-4[.-][7-9](?:-|$)/i.test(model);
    const adaptive = recent || /^claude-(?:opus|sonnet)-4[.-]6(?:-|$)/i.test(model);
    if (native && (adaptive || later)) {
        const modes = ['default'];
        if (!later || /^claude-(?:opus-5$|sonnet-5$|haiku-5[.-]5)/i.test(model)) modes.push('none');
        modes.push(...levels);
        if ((recent || later) && !/mythos-preview/i.test(model)) modes.push('xhigh');
        modes.push('max');
        return { kind: later ? 'effort' : 'adaptive', modes, help: '自适应思考按强度分配令牌，思考和正文共用输出上限。' };
    }
    if (later) return { modes: ['default'], help: '此模型在兼容接口中默认思考，无法调整强度。' };
    if (recent) return { kind: 'budget', modes: ['default', 'enabled'], help: '兼容接口仅支持开启思考，预算不能调节强度。' };
    if (adaptive || /^claude-(?:3[.-]7-sonnet|(?:opus|sonnet|haiku)-4(?:[.-]|$))/i.test(model)) {
        return { kind: 'budget', modes: ['default', ...(native ? ['none'] : []), ...levels],
            help: '思考预算按输出上限的 25%、50%、75% 分配，至少 1024 个令牌。' };
    }
    return { modes: ['default'], help: '请选择支持思考的 Claude 模型。未识别的型号沿用接口默认值。' };
}

export function miniMaxThinking(model) {
    if (/^minimax-(?:m4(?:-|$)|m3\.1-flash)/i.test(model)) {
        return { modes: ['default', ...levels, 'xhigh', 'max'], defaultEffort: 'max', help: '此型号始终思考，强度默认为最高。思考和正文共用输出上限。' };
    }
    if (/^minimax-m3(?:-|$)/i.test(model)) {
        return { modes: ['default', 'none', 'enabled'], defaultEffort: 'enabled', help: 'M3 支持关闭或开启自适应思考。' };
    }
    return { modes: ['default'], help: '此型号沿用接口默认设置。' };
}

export function kimiThinking(model) {
    if (/^kimi-k3(?:[.-]|$)/i.test(model)) {
        const efforts = /^kimi-k3\.2-flash/i.test(model) ? [...levels, 'xhigh', 'max'] : ['low', 'high', 'max'];
        const totalLimit = /^kimi-k3(?:\.1-pro(?:-highspeed)?|\.2-flash)?$/i.test(model);
        return { modes: ['default', ...efforts], totalLimit, defaultEffort: totalLimit ? 'max' : undefined,
            help: 'K3 始终思考，可调节强度。思考和正文共用输出上限。' };
    }
    if (/^kimi-k2\.[56](?:-|$)/i.test(model)) {
        return { modes: ['default', 'none', 'enabled'], defaultEffort: /^kimi-k2\.6$/i.test(model) ? 'enabled' : undefined,
            help: 'K2.5 和 K2.6 支持切换思考，采样值由接口决定。' };
    }
    if (/^kimi-k2\.7-code(?:-|$)/i.test(model)) return { modes: ['default'], defaultEffort: 'enabled', help: 'K2.7 Code 始终思考。' };
    return { modes: ['default'], help: '此型号沿用接口默认设置。' };
}

export function grokThinking(model) {
    const modes = ['default'];
    if (/^grok-4\.[67](?:-|$)/i.test(model)) modes.push(...levels, 'xhigh');
    else if (/^grok-4\.5(?:-|$)/i.test(model)) modes.push(...levels);
    else if (/^grok-4\.3(?:-|$)/i.test(model)) modes.push('none', 'low', 'medium');
    else if (/^grok-3-mini(?:-|$)/i.test(model)) modes.push('low', 'high');
    return { modes, help: modes.length > 1 ? '按当前 Grok 型号选择推理强度。' : '此型号沿用接口默认思考设置。' };
}

// The endpoint ID remains the wire model. A saved family only selects the policy.
export const doubaoEndpointModels = {
    'doubao-seed-2-2-turbo': 'Seed 2.2 Turbo', 'doubao-seed-2-1-pro': 'Seed 2.1 Pro',
    'doubao-seed-2-0-pro': 'Seed 2.0 Pro', 'doubao-seed-2-0-lite': 'Seed 2.0 Lite',
    'doubao-seed-2-0-mini': 'Seed 2.0 Mini', 'doubao-seed-1-8': 'Seed 1.8',
    'doubao-seed-1-6-251015': 'Seed 1.6 (251015)', 'doubao-seed-evolving': 'Seed Evolving',
    'doubao-seed-character-251128': 'Seed Character (251128)',
};

export function isDoubaoEndpoint(settings) {
    return settings.providerId === 'volcengine' && /^ep-[\w-]+$/i.test(String(settings.model || '').trim());
}

export function doubaoEndpointModel(settings) {
    const value = settings.doubaoEndpointModel;
    return isDoubaoEndpoint(settings) && typeof value === 'string' && Object.hasOwn(doubaoEndpointModels, value) ? value : '';
}

export function doubaoThinking(model) {
    const modes = ['default', 'none', 'enabled'];
    if (/^ep-/i.test(model)) {
        return { modes, help: '接入点 ID 无法识别具体型号。请确认接入点支持开关思考，强度可在高级参数中填写。' };
    }
    if (/^doubao-seed-character-251128$/i.test(model)) {
        return { modes: ['default'], help: '此型号不支持深度思考。' };
    }
    if (/^doubao-seed-(?:evolving|2[.-]2-turbo)(?:-|$)/i.test(model)) modes.push('low', 'high', 'max');
    else if (/^doubao-seed-(?:2[.-][01]|character|1[.-]6-251015)(?:-|$)/i.test(model)) modes.push(...levels);
    else if (!/^doubao-seed-1[.-][68](?:-|$)/i.test(model)) {
        return { modes: ['default'], help: '请选择支持思考的豆包 Seed 型号。' };
    }
    return { modes, help: '关闭或开启使用思考开关，选择强度时由方舟按该档位推理。' };
}

export function getThinkingOptions(settings) {
    const field = normalizeCustomCapabilities(settings)?.thinking;
    if (field) return customThinkingOptions(field);
    const custom = settings.providerId === 'custom';
    const { id, model } = custom ? resolveCustomProfile(settings) : { id: settings.providerId, model: settings.model };
    if (id === 'siliconflow') return siliconFlowThinking(model);
    if (id === 'openrouter') {
        if (openRouterSupports(settings, 'reasoning') === false) {
            return { modes: ['default'], help: '模型列表未声明支持 reasoning，当前请求不发送思考参数。' };
        }
        return { modes: ['default', 'none', 'minimal', ...levels, 'xhigh', 'max'], help: '通过 reasoning.effort 设置强度。可用档位和能否关闭思考由所选模型决定。' };
    }
    if (id === 'volcengine') return doubaoThinking(doubaoEndpointModel(settings) || model);
    if (id === 'xai') return grokThinking(model);
    if (id === 'zai') return glmThinking(model);
    if (id === 'gemini' || id === 'vertexai') return geminiThinking(model, custom);
    if (id === 'openai') return openAiThinking(model, custom);
    if (isQwenSite(id) || (custom && id === 'qwen')) return qwenThinking(model);
    if (id === 'minimax') return miniMaxThinking(model);
    if (id === 'moonshot') return kimiThinking(model);
    if (id === 'anthropic') return claudeThinking(model, !custom && isLukerHost());
    if (custom) {
        if (id === 'deepseek') return { modes: ['default', 'none', 'low', 'high', 'max'], help: '通过 thinking 和 reasoning_effort 控制思考。' };
        return { modes: ['default', 'none', 'minimal', ...levels, 'xhigh'], help: '通过 reasoning_effort 设置强度。选「接口默认」保留手填参数。' };
    }
    if (id === 'deepseek') {
        return { modes: deepSeekThinkingModes, help: '开启思考可能增加耗时和输出令牌用量。' };
    }
    return { modes: [], help: '' };
}

export function applyClaudeThinking(api, excluded, mode, model) {
    const { kind, modes } = claudeThinking(model, api.source === 'claude');
    if (!modes.includes(mode) || mode === 'default') return;
    const extra = api.custom_include_body;
    const output = isRecord(extra.output_config) ? { ...extra.output_config } : {};
    delete output.effort;
    delete extra.output_config;
    delete extra.thinking;
    if (mode === 'none') {
        if (!excluded.has('thinking')) extra.thinking = { type: 'disabled' };
    } else if (kind === 'budget') {
        if (!excluded.has('thinking')) {
            const limit = extra.max_completion_tokens ?? api.max_tokens;
            if (!Number.isSafeInteger(limit) || limit <= 1024) throw new RangeError('开启 Claude 思考时 Max Tokens 必须大于 1024。');
            const ratio = { enabled: 0, low: 0.25, medium: 0.5, high: 0.75 }[mode];
            const budget = Math.max(1024, Math.floor(limit * ratio));
            extra.thinking = { type: 'enabled', budget_tokens: budget };
        }
    } else {
        if (kind === 'adaptive' && !excluded.has('thinking')) extra.thinking = { type: 'adaptive' };
        if (!excluded.has('output_config.effort')) output.effort = mode;
    }
    if (Object.keys(output).length && !excluded.has('output_config')) extra.output_config = output;
}
