/**
 * Owns the built-in default Preset identity, construction, seeding and mutation guard.
 * Rule data is generated from rule set/Default rule set.json; this module keeps the
 * runtime-only prompt extension and migration behavior in one place.
 */
import { defaultAiRewriteSettings } from '../settings/defaults.js';
import { cloneJson } from '../util/primitives.js';
import { buildPresetEntry, getPresetAiRewriteSettings } from './model.js';
import { builtinDefaultAiRewrite, builtinDefaultRules } from './builtinRules.js';

export const builtinPresetName = '默认规则集';

const builtinPromptConstraints = `【内置规则集附加约束】
* 引号（“”‘’「」『』）内的角色台词是人物原话：除规则明确针对台词内容（如模板台词、俗套称呼、身体比嘴诚实）外，不得按旁白清理规则删改台词；台词中的词只作为人物用词保留，不因旁白规则替换。
* 不把「这意味着」「首先/其次/总之」「精确数字」「名词化」「设问」「明喻」等通用书面特征当作必须删除的 AI 味；只有对应规则明确命中时才处理。`;

export function buildBuiltinPresetPrompt() {
    const prompt = String(defaultAiRewriteSettings.promptTemplate || '');
    const marker = '\n\n【输出格式】';
    if (prompt.includes(marker)) {
        return prompt.replace(marker, `\n\n${builtinPromptConstraints}${marker}`);
    }
    return `${prompt}\n\n${builtinPromptConstraints}`;
}

export function isBuiltinPreset(name) {
    return String(name || '') === builtinPresetName;
}

export function getPresetMutationBlockReason(name) {
    return isBuiltinPreset(name)
        ? `“${builtinPresetName}”是插件内置规则集，不能删除或重命名。`
        : '';
}

export function buildBuiltinPresetEntry() {
    return buildPresetEntry(builtinDefaultRules, {
        ...builtinDefaultAiRewrite,
        promptTemplate: buildBuiltinPresetPrompt(),
    });
}

export function ensureBuiltinPreset(settings, options = {}) {
    if (!settings || typeof settings !== 'object') return null;
    if (!settings.presets || typeof settings.presets !== 'object' || Array.isArray(settings.presets)) {
        settings.presets = {};
    }

    const created = !settings.presets[builtinPresetName];
    if (created) {
        settings.presets[builtinPresetName] = buildBuiltinPresetEntry();
    }

    const shouldApply = created && (options.activate === true || settings.activePreset === builtinPresetName);
    if (shouldApply) {
        const presetEntry = settings.presets[builtinPresetName];
        settings.activePreset = builtinPresetName;
        settings.rules = cloneJson(presetEntry.rules || []);
        if (!settings.defaultPreset) settings.defaultPreset = builtinPresetName;
        const presetAiRewrite = getPresetAiRewriteSettings(presetEntry);
        if (presetAiRewrite) {
            settings.aiRewrite = {
                ...defaultAiRewriteSettings,
                ...(settings.aiRewrite && typeof settings.aiRewrite === 'object' ? settings.aiRewrite : {}),
                ...presetAiRewrite,
            };
            settings.aiRewrite.globalPromptMigrationDecisionMade = true;
        }
    }

    return settings.presets[builtinPresetName];
}
