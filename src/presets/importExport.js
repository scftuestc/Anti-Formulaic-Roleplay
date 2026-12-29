import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { markRulesDataDirty } from '../rules/state.js';
import { presetsRuntimeState, markPresetsUiDirty } from './state.js';
import { normalizeAiApiPresetEntry } from '../aiRewrite/apiPresets.js';
import {
    deepClone,
    applyPresetAiSettings,
    buildImportedPresetEntry,
    buildPresetEntry,
    getCurrentPresetAiRewriteSettings,
    normalizeImportedRulesPayload,
    normalizePresetAiRewriteSettings,
} from './model.js';
import { normalizeRuleActivationSafety } from '../rules/model.js';
import { buildBuiltinPresetPrompt, isBundledPresetPayload } from './builtin.js';
import { refreshPresetUi } from './application.js';
import { syncPresetPromptUi, updateToolbarUi } from './view.js';
import { showRiskConfirmModal, showToast } from '../ui/notifications.js';
import { closeModal, openModal } from '../ui/modal.js';
import { makeUniquePresetName, guardDraft, needsProtection, protectDraft } from './draft.js';

export function extractPresetImportAiRewriteSettings(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const direct = normalizePresetAiRewriteSettings(payload.aiRewrite);
    if (direct && isBundledPresetPayload(payload)) return { ...direct, promptTemplate: buildBuiltinPresetPrompt() };
    if (direct) return direct;
    if ('__content__' in payload) return extractPresetImportAiRewriteSettings(payload.__content__);
    if ('content' in payload) return extractPresetImportAiRewriteSettings(payload.content);
    return null;
}

function normalizeImportedRuleList(rules) {
    return (Array.isArray(rules) ? rules : []).map((rule, idx) => {
        const next = normalizeRuleActivationSafety(deepClone(rule || {}), { resetRiskyEnabled: true });
        stripAiConnectionFields(next);
        if (!next.name) next.name = next.targets?.[0] || `未命名规则组 ${idx + 1}`;
        if (next.targets) {
            next.subRules = [{
                targets: next.targets,
                replacements: next.replacements || [],
                mode: 'text',
                enabled: true,
            }];
            delete next.targets;
            delete next.replacements;
        }
        if (!Array.isArray(next.subRules)) next.subRules = [];
        next.subRules = next.subRules.map((sub) => {
            const normalizedSub = deepClone(sub || {});
            if (!normalizedSub.mode) normalizedSub.mode = 'text';
            if (!['program', 'ai'].includes(normalizedSub.rewriteMode)) normalizedSub.rewriteMode = 'program';
            if (normalizedSub.enabled === undefined) normalizedSub.enabled = true;
            if (!Array.isArray(normalizedSub.targets)) normalizedSub.targets = [];
            if (!Array.isArray(normalizedSub.replacements)) normalizedSub.replacements = [];
            normalizedSub.aiPromptTemplate = String(normalizedSub.aiPromptTemplate || '');
            return normalizedSub;
        });
        return next;
    });
}

// Legacy rules can carry API settings even inside subrules. Follow the API profile schema.
const apiFields = new Set([
    'apiPresets', 'activeApiPreset', 'xmlScopeTag', 'legacyXmlScopes', ...Object.keys(normalizeAiApiPresetEntry({})),
    // Upstream and older rule files may also contain request overrides outside our API schema.
    'provider', 'providerThinking', 'manualModels', 'independentApiPreset', 'beforeIndependent',
    'customIncludeHeaders', 'customIncludeBody', 'customExcludeBody',
    'custom_include_headers', 'custom_include_body', 'custom_exclude_body',
    'custom_api', 'custom_url', 'proxy_password', 'reverse_proxy', 'base_url',
]);

function stripAiConnectionFields(value) {
    if (!value || typeof value !== 'object') return value;
    for (const key of Object.keys(value)) {
        if (apiFields.has(key)) delete value[key];
        else stripAiConnectionFields(value[key]);
    }
    return value;
}

function buildPresetExportRules(rules) {
    return stripAiConnectionFields(deepClone(Array.isArray(rules) ? rules : []));
}

function buildPresetExportPayload(settings) {
    return {
        type: 'veridis-rewrite-preset',
        version: 2,
        ...buildPresetEntry(buildPresetExportRules(settings.rules), getCurrentPresetAiRewriteSettings(settings.aiRewrite)),
    };
}

function getImportPresetName() {
    return String($('#blai-import-preset-name').val() || '').trim();
}

function closeImportChoiceModal() {
    presetsRuntimeState.importPresetDraft = null;
    closeModal('#blai-preset-import-choice-modal');
}

function openImportChoiceModal(rules, defaultName, aiRewriteSettings = null) {
    const normalizedRules = normalizeImportedRuleList(rules);
    if (normalizedRules.length === 0) {
        showToast('导入失败：未发现有效规则。');
        return;
    }
    const presetName = makeUniquePresetName(defaultName);
    presetsRuntimeState.importPresetDraft = {
        rules: normalizedRules,
        defaultName: presetName,
        aiRewrite: normalizePresetAiRewriteSettings(aiRewriteSettings),
    };
    $('#blai-import-preset-name').val(presetName);
    const all = normalizedRules.flatMap(group => group.subRules || []);
    const ai = all.filter(rule => rule.rewriteMode === 'ai').length;
    const risk = all.filter(rule => !rule.replacements?.length || rule.replacements.includes('')).length;
    const prompt = presetsRuntimeState.importPresetDraft.aiRewrite ? '含改写提示词' : '沿用当前提示词';
    $('#blai-import-choice-summary').text([
        `${normalizedRules.length} 组 · 程序 ${all.length - ai} 条 · AI ${ai} 条 · ${prompt}`,
        risk && `${risk} 条含删除或空回退候选（含停用项）`,
        normalizedRules.some(group => group.activationWarningEnabled) && '含高风险规则组',
        '临时使用会立即替换当前工作配置，不创建规则集',
    ].filter(Boolean).join('\n'));
    const $modal = $('#blai-preset-import-choice-modal');
    $modal.detach().appendTo(document.body);
    // iOS browsers sometimes need a layout pass after the file picker returns.
    $modal[0]?.getBoundingClientRect();
    openModal($modal, {
        focusSelector: '#blai-import-preset-name',
        onClose: () => closeImportChoiceModal(),
    });
    window.setTimeout(() => $('#blai-import-preset-name').trigger('select'), 50);
}

function validateImportPresetName() {
    const { extension_settings } = getAppContext();
    const settings = extension_settings[extensionName];
    const name = getImportPresetName();
    if (!name) {
        showToast('请填写规则集名称。');
        $('#blai-import-preset-name').trigger('focus');
        return '';
    }
    if (settings.presets?.[name]) {
        showToast('规则集名称已存在，请换一个名称。');
        $('#blai-import-preset-name').trigger('focus').trigger('select');
        return '';
    }
    return name;
}

function getImportDraftRules() {
    const draft = presetsRuntimeState.importPresetDraft;
    return Array.isArray(draft?.rules) ? deepClone(draft.rules) : null;
}

function getImportDraftAiRewriteSettings() {
    return normalizePresetAiRewriteSettings(presetsRuntimeState.importPresetDraft?.aiRewrite);
}

function applyImportDraftAiRewriteSettings() {
    const aiRewriteSettings = getImportDraftAiRewriteSettings();
    if (!aiRewriteSettings) return false;
    const { extension_settings } = getAppContext();
    const currentSettings = extension_settings[extensionName];
    applyPresetAiSettings(currentSettings, aiRewriteSettings);
    syncPresetPromptUi(currentSettings);
    return true;
}

function importPresetOnly() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const rules = getImportDraftRules();
    if (!rules) return;
    const name = validateImportPresetName();
    if (!name) return;

    settings.presets[name] = buildImportedPresetEntry(rules, getImportDraftAiRewriteSettings(), settings.aiRewrite);
    markPresetsUiDirty(true);
    saveSettingsDebounced();
    updateToolbarUi();
    closeImportChoiceModal();
    showToast(`已导入规则集：${name}`);
}

async function importPresetAndSwitch() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const rules = getImportDraftRules();
    if (!rules) return;
    const name = validateImportPresetName();
    if (!name) return;
    const draft = presetsRuntimeState.importPresetDraft;
    if (needsProtection(settings) && !await protectDraft(settings, name, name)) return;
    if (draft !== presetsRuntimeState.importPresetDraft || getImportPresetName() !== name || settings.presets[name]) return;

    settings.presets[name] = buildImportedPresetEntry(rules, getImportDraftAiRewriteSettings(), settings.aiRewrite);
    settings.activePreset = name;
    settings.rules = deepClone(rules);
    applyImportDraftAiRewriteSettings();
    markRulesDataDirty({ presetsUi: true });
    saveSettingsDebounced();
    refreshPresetUi();
    closeImportChoiceModal();
    showToast(`已导入并切换：${name}`);
}

async function importPresetAsTemporaryPreview() {
    const { extension_settings, saveSettingsDebounced } = getAppContext();
    const settings = extension_settings[extensionName];
    const rules = getImportDraftRules();
    if (!rules) return;
    const draft = presetsRuntimeState.importPresetDraft;
    if (needsProtection(settings)) {
        if (!await protectDraft(settings, '导入的临时规则')) return;
    } else {
        const valid = guardDraft(settings);
        if (!await showRiskConfirmModal('将立即使用导入内容，替换当前配置，不会创建规则集', { confirmLabel: '临时使用' }) || !valid()) return;
    }
    if (draft !== presetsRuntimeState.importPresetDraft || getAppContext().extension_settings[extensionName] !== settings) return;

    settings.rules = rules;
    settings.activePreset = '';
    applyImportDraftAiRewriteSettings();
    markRulesDataDirty();
    saveSettingsDebounced();
    refreshPresetUi();
    closeImportChoiceModal();
}

export function bindPresetFileEvents() {
    const { extension_settings } = getAppContext();

    $(document).off('click', '#blai-preset-export').on('click', '#blai-preset-export', function() {
        const settings = extension_settings[extensionName];
        const data = JSON.stringify(buildPresetExportPayload(settings), null, 2);
        const blob = new Blob([data], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = (settings.activePreset || '临时规则') + '.json';
        a.click();
        URL.revokeObjectURL(url);
    });

    $(document).off('click', '#blai-preset-import').on('click', '#blai-preset-import', function() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.style.position = 'fixed';
        input.style.left = '-1000px';
        input.style.top = '0';
        input.style.width = '1px';
        input.style.height = '1px';
        input.style.opacity = '0';
        input.style.pointerEvents = 'none';
        document.body.appendChild(input);
        const cleanupInput = () => {
            window.setTimeout(() => {
                if (input.parentNode) input.parentNode.removeChild(input);
            }, 0);
        };
        input.onchange = (e) => {
            const file = e.target.files[0];
            if (!file) {
                cleanupInput();
                return;
            }
            const reader = new FileReader();
            reader.onload = (event) => {
                try {
                    const importedPayload = JSON.parse(event.target.result);
                    const importedRules = normalizeImportedRulesPayload(importedPayload);
                    if (!Array.isArray(importedRules)) throw new Error('格式非数组');
                    const importedAiRewriteSettings = extractPresetImportAiRewriteSettings(importedPayload);

                    const defaultName = file.name.replace(/\.json$/i, '');
                    openImportChoiceModal(importedRules, defaultName, importedAiRewriteSettings);
                } catch (err) {
                    showToast('导入失败：检查文件是否为合法规则数组。');
                } finally {
                    cleanupInput();
                }
            };
            reader.onerror = cleanupInput;
            reader.readAsText(file);
        };
        input.click();
        window.setTimeout(cleanupInput, 120000);
    });

    $(document).off('click', '#blai-import-only').on('click', '#blai-import-only', () => importPresetOnly());
    $(document).off('click', '#blai-import-switch').on('click', '#blai-import-switch', () => importPresetAndSwitch());
    $(document).off('click', '#blai-import-preview').on('click', '#blai-import-preview', () => importPresetAsTemporaryPreview());
    $(document).off('click', '#blai-import-choice-close').on('click', '#blai-import-choice-close', () => closeImportChoiceModal());
    $(document).off('keydown', '#blai-import-preset-name').on('keydown', '#blai-import-preset-name', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            importPresetOnly();
        }
    });
}
