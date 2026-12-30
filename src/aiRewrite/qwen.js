// Qwen Chat Completions capabilities shared by direct sites and opt-in custom profiles.
const regions = {
    'ap-southeast-1': '新加坡', 'cn-beijing': '北京', 'cn-hongkong': '中国香港',
    'us-east-1': '美国弗吉尼亚', 'ap-northeast-1': '日本东京', 'eu-central-1': '德国法兰克福',
};

export const qwenCloudSites = Object.fromEntries(Object.entries(regions).map(([id, label]) =>
    ['https://' + id + '.maas.qwencloudapi.com/compatible-mode/v1', label]));

// Accept a copied API Host or Base URL. Never interpolate arbitrary subdomains or paths.
export function bailianWorkspaceUrl(input) {
    const match = String(input || '').trim().match(/^(?:https:\/\/)?(llm-[a-z0-9]{1,59})\.([a-z0-9-]+)\.maas\.aliyuncs\.com(?:\/compatible-mode\/v1)?\/?$/u);
    if (!match || !Object.hasOwn(regions, match[2])) return '';
    return 'https://' + match[1] + '.' + match[2] + '.maas.aliyuncs.com/compatible-mode/v1';
}

export function isQwenSite(id) {
    return id === 'bailian' || id === 'qwencloud';
}

export function qwenThinking(model) {
    const id = String(model || '').toLowerCase();
    const always = /-thinking(?:-|$)|^qwen3\.(?:8-2\.4t-a95b|7-max-(?:preview|2026-05-17))/.test(id);
    const fixed = /-(?:coder|instruct)(?:-|$)|^qwen(?:2|-max|-long)/.test(id);
    const efforts = /^qwen4-(?:max|35b-a3b)/.test(id) ? ['low', 'high', 'xhigh']
        : /^qwen3\.(?:8-(?:max|flash|omni-flash|27b|2\.4t-a95b)|6-flash)/.test(id) ? ['low', 'medium', 'xhigh'] : [];
    const modes = ['default'];
    if (!fixed && !always) modes.push('none', 'enabled');
    modes.push(...efforts);
    const promptWhenThinking = !/^qwen(?:4-|3\.[78]-)/.test(id);
    const help = always ? '此型号始终思考。' : fixed ? '此型号没有思考开关。' : '开启思考会增加耗时。';
    return {
        modes, always, promptWhenThinking,
        defaultThinking: always || !fixed && /^qwen[34]/.test(id),
        help: help + (efforts.length ? '选择强度会覆盖手填思考预算。' : '')
            + (promptWhenThinking && !fixed ? '思考时改用提示词约束 JSON。' : ''),
    };
}

export function applyQwenOptions(api, excluded, { thinkingMode, providerId, gatewayThinking }, model) {
    const extra = api.custom_include_body;
    const unsupported = ['thinking', 'reasoning'];
    if (!isQwenSite(providerId)) unsupported.push('frequency_penalty');
    const { modes, defaultThinking, promptWhenThinking } = qwenThinking(model);
    const toggle = modes.includes('none');
    const effort = modes.includes('low');
    if (!toggle) delete extra.enable_thinking;
    if (thinkingMode !== 'default') {
        delete extra.reasoning_effort;
        delete extra.thinking_budget;
        if (toggle && !excluded.has('enable_thinking')) extra.enable_thinking = thinkingMode !== 'none';
        if (effort && !['none', 'enabled'].includes(thinkingMode) && !excluded.has('reasoning_effort')) {
            extra.reasoning_effort = thinkingMode;
        }
    }
    if (!effort || !modes.includes(extra.reasoning_effort) || ['enabled', 'default'].includes(extra.reasoning_effort)) {
        delete extra.reasoning_effort;
    }
    if (extra.enable_thinking === false) delete extra.reasoning_effort;
    if (extra.reasoning_effort != null || extra.enable_thinking === false) delete extra.thinking_budget;
    const thinking = gatewayThinking?.enabled ?? extra.enable_thinking
        ?? (extra.reasoning_effort != null ? extra.reasoning_effort !== 'none' : defaultThinking);
    if (thinking && promptWhenThinking) unsupported.push('response_format');
    const floor = providerId === 'bailian' && thinking && /^qwen3\.8-(?:max|flash)(?:-|$)/i.test(model) ? 0.6 : 0;
    for (const field of ['temperature', 'top_p', 'top_k', 'presence_penalty', 'frequency_penalty', 'repetition_penalty']) {
        const target = Object.hasOwn(extra, field) ? extra : api;
        const value = target[field];
        if (value === undefined || (field === 'top_k' && value === null)) continue;
        if (!Number.isFinite(value)) unsupported.push(field);
        else if (field === 'temperature') target[field] = value >= 2 ? 1.99 : Math.max(floor, value);
        else if (field === 'presence_penalty' || field === 'frequency_penalty') target[field] = Math.max(-2, Math.min(2, value));
        else if (field === 'top_k') {
            // Above 100 explicitly disables Top K. Omitting the field restores the model default.
            if (!Number.isSafeInteger(value) || value < 0) unsupported.push(field);
        } else if (value <= 0) unsupported.push(field);
        else if (field === 'top_p') target[field] = Math.min(value, 1);
    }
    return unsupported;
}
