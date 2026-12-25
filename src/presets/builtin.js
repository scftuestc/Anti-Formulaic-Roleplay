/**
 * Owns the built-in default Preset identity, construction, seeding and mutation guard.
 * Rule data is generated from rule set/Default rule set.json.
 */
import { defaultAiRewriteSettings } from '../settings/defaults.js';
import { cloneJson, stableStringify } from '../util/primitives.js';
import { applyPresetAiSettings, buildPresetEntry, getPresetAiRewriteSettings, hasPresetContentChanges } from './model.js';
import { builtinDefaultAiRewrite, builtinDefaultRules } from './builtinRules.js';
import { withBuiltinPresetConstraints } from './builtinPrompt.js';

export const builtinPresetName = '默认规则集';
export const builtinRulesVersion = 2;
// SHA-256 of stableStringify(rules). Never trust a version number alone as proof of factory content.
const previousRulesDigests = new Set([
    'f35ecc7303b956a89b73cc871847a8933ee81d04d2d9f73be32c25dee776c514', // v3.11.0
]);

export function buildBuiltinPresetPrompt() {
    return withBuiltinPresetConstraints(defaultAiRewriteSettings.promptTemplate);
}

export function isBuiltinPreset(name) {
    return String(name || '') === builtinPresetName;
}

export function isBundledPresetPayload(payload) {
    return payload?.type === 'veridis-rewrite-preset' && payload.version === 2
        && payload.name === builtinPresetName
        && stableStringify(payload.aiRewrite) === stableStringify(builtinDefaultAiRewrite)
        && stableStringify(payload.rules) === stableStringify(builtinDefaultRules);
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

export function installBuiltinPreset(settings) {
    settings.presets[builtinPresetName] = buildBuiltinPresetEntry();
    settings.builtinRulesVersion = builtinRulesVersion;
}

export async function upgradeBuiltinPreset(settings) {
    const saved = settings.presets[builtinPresetName];
    const version = settings.builtinRulesVersion;
    const active = settings.activePreset;
    const prompt = buildBuiltinPresetPrompt();
    const canUpgrade = () => settings.presets[builtinPresetName] === saved
        && settings.builtinRulesVersion === version && settings.activePreset === active
        && saved?.aiRewrite?.promptTemplate === prompt
        && (!isBuiltinPreset(active) || !hasPresetContentChanges(settings.rules, saved, settings.aiRewrite));
    if ((version !== undefined && (!Number.isInteger(version) || version < 0 || version >= builtinRulesVersion))
        || !canUpgrade()) return false;

    const snapshot = stableStringify(saved.rules);
    if (snapshot === stableStringify(builtinDefaultRules)) {
        settings.builtinRulesVersion = builtinRulesVersion;
        return true;
    }
    // Web Crypto can be unavailable on an HTTP host. Leave unknown or edited data for manual review.
    let digest;
    try {
        if (!globalThis.crypto?.subtle) return false;
        const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
        digest = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch {
        return false;
    }
    if (!previousRulesDigests.has(digest) || !canUpgrade() || stableStringify(saved.rules) !== snapshot) return false;
    installBuiltinPreset(settings);
    if (isBuiltinPreset(active)) settings.rules = cloneJson(builtinDefaultRules);
    return true;
}

export function ensureBuiltinPreset(settings, options = {}) {
    if (!settings || typeof settings !== 'object') return null;
    if (!settings.presets || typeof settings.presets !== 'object' || Array.isArray(settings.presets)) {
        settings.presets = {};
    }

    const created = !settings.presets[builtinPresetName];
    if (created) {
        installBuiltinPreset(settings);
    }

    const shouldApply = created && (options.activate === true || settings.activePreset === builtinPresetName);
    if (shouldApply) {
        const presetEntry = settings.presets[builtinPresetName];
        settings.activePreset = builtinPresetName;
        settings.rules = cloneJson(presetEntry.rules || []);
        if (!settings.defaultPreset) settings.defaultPreset = builtinPresetName;
        const presetAiRewrite = getPresetAiRewriteSettings(presetEntry);
        if (presetAiRewrite) applyPresetAiSettings(settings, presetAiRewrite);
    }

    return settings.presets[builtinPresetName];
}
