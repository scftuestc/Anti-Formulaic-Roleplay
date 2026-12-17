/**
 * Owns the built-in default Preset identity, construction, seeding and mutation guard.
 * Rule data is generated from rule set/Default rule set.json.
 */
import { defaultAiRewriteSettings } from '../settings/defaults.js';
import { cloneJson } from '../util/primitives.js';
import { buildPresetEntry, getPresetAiRewriteSettings } from './model.js';
import { builtinDefaultAiRewrite, builtinDefaultRules } from './builtinRules.js';
import { withBuiltinPresetConstraints } from './builtinPrompt.js';

export const builtinPresetName = '默认规则集';

export function buildBuiltinPresetPrompt() {
    return withBuiltinPresetConstraints(defaultAiRewriteSettings.promptTemplate);
}

export function isBuiltinPreset(name) {
    return String(name || '') === builtinPresetName;
}

export function usesBuiltinAiBatchSize(name, preset) {
    return isBuiltinPreset(name) && preset?.aiRewrite?.maxItemsPerRequest === builtinDefaultAiRewrite.maxItemsPerRequest;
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
