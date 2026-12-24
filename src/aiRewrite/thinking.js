// Shared by the selector and the request builder. "default" preserves advanced fields.
import { isLukerHost } from '../integrations/luker.js';
import { isRecord } from '../util/primitives.js';

export const thinkingLabels = {
    default: '接口默认', off: '关闭', none: '关闭', enabled: '开启', minimal: '极低',
    low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高',
};
export const deepSeekThinkingModes = ['off', 'low', 'high', 'max'];
const levels = ['low', 'medium', 'high'];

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

export function getThinkingOptions(settings) {
    if (settings.providerId === 'deepseek') {
        return { modes: deepSeekThinkingModes, help: '开启思考可能增加耗时和输出令牌用量。' };
    }
    if (settings.providerId === 'anthropic') return claudeThinking(settings.model, isLukerHost());
    return { modes: [], help: '' };
}

export function applyClaudeThinking(api, excluded, mode) {
    const { kind, modes } = claudeThinking(api.model, api.source === 'claude');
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
            if (api.max_tokens <= 1024) throw new RangeError('开启 Claude 思考时 Max Tokens 必须大于 1024。');
            const ratio = { enabled: 0, low: 0.25, medium: 0.5, high: 0.75 }[mode];
            const budget = Math.max(1024, Math.floor(api.max_tokens * ratio));
            extra.thinking = { type: 'enabled', budget_tokens: budget };
        }
    } else {
        if (kind === 'adaptive' && !excluded.has('thinking')) extra.thinking = { type: 'adaptive' };
        if (!excluded.has('output_config.effort')) output.effort = mode;
    }
    if (Object.keys(output).length && !excluded.has('output_config')) extra.output_config = output;
}
