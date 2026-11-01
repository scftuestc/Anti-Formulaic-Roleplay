import * as extensionsModule from "../../../extensions.js";
import * as scriptModule from "../../../../script.js";
import * as hostLibraries from "../../../../lib.js";
import { saveSettingsDebounced, eventSource, event_types, chat } from "../../../../script.js";
import { user_avatar } from "../../../personas.js";
import { world_info, worldInfoCache } from "../../../world-info.js";
import { applyStreamFadeIn } from "../../../util/stream-fadein.js";

import { aiRewritePromptProtocolVersion, defaultAiRewriteSettings, defaultSettings, extensionName, modifiedExtensionName, legacyExtensionName, normalizeAiSamplingSettings, normalizeDiffTrackedMessageLimit } from './src/settings/defaults.js';
import { initAppContext } from './src/host/appContext.js';
import { markRulesDataDirty } from './src/rules/state.js';
import { logger } from './src/log.js';
import { bindEvents } from './src/events.js';
import { initRealtimeInterceptor } from './src/host/lifecycleEvents.js';
import { setupUI } from './src/ui/shell.js';
import { bindUiFontScaleEvents } from './src/ui/fontScale.js';
import { updateToolbarUI } from './src/presets/view.js';
import { applyCharacterPresetBinding } from './src/presets/application.js';
import { showRiskConfirmModal, showToast } from './src/ui/notifications.js';
import { cleanupInvalidPresetBindings } from './src/presets/bindings.js';
import { performGlobalChatMaintenance } from './src/chat/cleanse.js';
import { buildPresetEntry, getCurrentPresetAiRewriteSettings, getPresetAiRewriteSettings, getPresetRules } from './src/presets/model.js';
import { normalizeRuleActivationSafety } from './src/rules/model.js';
import { mergeScopeTagsWithBuiltins, normalizeOptionalXmlTagNameInput, normalizeScopeTagBuiltinDismissedList, normalizeScopeTagCollapsedGroupList, normalizeScopeTagGroupList } from './src/scope/model.js';
import { isBaiBaiToolkitInstalled } from './src/integrations/baiBai.js';
import { isLoreFrameInstalled } from './src/integrations/loreFrame.js';
import { normalizeZhVariantSettings, restoreZhDictionaryPackageFromCache } from './src/zh/dictionary.js';
import { createDefaultSettings, ensureSettingsShape, maybeCopyLegacySettings, maybeImportModifiedSettingsIntoSharedNamespace, migrateOldData, needsCustomGlobalPromptMigrationConfirmation, resolveCustomGlobalPromptMigration } from './src/settings/migration.js';
import { syncComposerButtonScript } from './src/aiRewrite/composerButton.js';
import { readExtensionManifest } from './src/host/extensionManifest.js';
import { resolveExtensionIdentity } from './src/host/extensionIdentity.js';
import { collectInstalledEnabledExtensions, getEnabledExtensionExternalIds, sanitizeDiagnosticUrl } from './src/feedback/payload.js';
import { bindUpdateStatusEvents, initializeUpdateStatus } from './src/update/status.js';
import { createBootGuard } from './src/host/bootGuard.js';

const { extension_settings, getContext: getSillyTavernContext } = extensionsModule;
const { externalId: veridisExternalId, folderName: veridisExtensionFolderName, templateDirectory } = resolveExtensionIdentity(import.meta.url);
const bootGuard = createBootGuard();
let settingsInitialized = false;
let veridisCommit = '';

function getCoarsePlatform() {
    const platform = String(globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || '').toLowerCase();
    if (platform.includes('win')) return 'Windows';
    if (platform.includes('android')) return 'Android';
    if (platform.includes('iphone') || platform.includes('ipad') || platform.includes('ios')) return 'iOS';
    if (platform.includes('mac')) return 'macOS';
    if (platform.includes('linux')) return 'Linux';
    return 'Unknown';
}

async function captureVeridisCommit() {
    const context = getSillyTavernContext();
    const getRequestHeaders = context?.getRequestHeaders;
    if (typeof getRequestHeaders !== 'function') return null;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
        const response = await fetch('/api/extensions/version', {
            method: 'POST',
            signal: controller.signal,
            headers: getRequestHeaders(),
            body: JSON.stringify({
                extensionName: veridisExtensionFolderName,
                global: extensionsModule.extensionTypes[veridisExternalId] === 'global',
            }),
        });
        if (!response.ok) return null;

        const versionInfo = await response.json();
        const currentCommitHash = String(versionInfo?.currentCommitHash || '').trim();
        if (currentCommitHash.length >= 7) veridisCommit = currentCommitHash.slice(0, 7);
        return versionInfo;
    } catch {
        // Feedback reports an unavailable commit without affecting the running extension.
        return null;
    } finally {
        clearTimeout(timeout);
    }
}

const readHostExtensionManifest = (externalId) => readExtensionManifest(externalId, extensionsModule.getExtensionManifest);

initAppContext({
    extension_settings,
    saveSettingsDebounced,
    eventSource,
    event_types,
    getStreamingProcessor: () => scriptModule.streamingProcessor,
    saveChat: scriptModule.saveChat,
    chat,
    getSillyTavernContext,
    applyStreamFadeIn,
    createEventSourceStream: async () => {
        const { default: EventSourceStream } = await import('../../../sse-stream.js');
        return new EventSourceStream();
    },
    parseYaml: typeof hostLibraries.yaml?.parse === 'function'
        ? text => hostLibraries.yaml.parse(text, { maxAliasCount: 50 }) : null,
    getWorldInfoState: () => world_info,
    setWorldInfoCache: (name, data) => worldInfoCache.set(name, data),
    getCurrentPersonaIdentity: () => user_avatar,
    veridisExternalId,
    veridisExtensionFolderName,
    readExtensionManifest: readHostExtensionManifest,
    getVeridisCommit: () => veridisCommit,
    getSillyTavernVersion: () => scriptModule.CLIENT_VERSION,
    getAiRewriteDiagnosticConfig: () => {
        const aiRewrite = extension_settings[extensionName].aiRewrite;
        return {
            baseUrl: sanitizeDiagnosticUrl(aiRewrite.baseUrl),
            model: aiRewrite.model,
            temperature: aiRewrite.temperature,
            topP: aiRewrite.topP,
            topK: aiRewrite.topK,
            frequencyPenalty: aiRewrite.frequencyPenalty,
            presencePenalty: aiRewrite.presencePenalty,
            repetitionPenalty: aiRewrite.repetitionPenalty,
            maxTokens: aiRewrite.maxTokens,
            timeoutMs: aiRewrite.timeoutMs,
            maxRetries: aiRewrite.maxRetries,
            maxItemsPerRequest: aiRewrite.maxItemsPerRequest,
            maxContextChars: aiRewrite.maxContextChars,
        };
    },
    getCoarsePlatform,
    getInstalledEnabledExtensions: async () => {
        const externalIds = getEnabledExtensionExternalIds({
            extensionNames: extensionsModule.extensionNames,
            extensionTypes: extensionsModule.extensionTypes,
            disabledExtensions: extension_settings.disabledExtensions,
            veridisExternalId,
        });
        const manifestsByExternalId = Object.fromEntries(await Promise.all(externalIds.map(async (externalId) => [
            externalId,
            await readHostExtensionManifest(externalId),
        ])));
        return collectInstalledEnabledExtensions({ externalIds, manifestsByExternalId });
    },
});

jQuery(() => {
    if (settingsInitialized) return;
    settingsInitialized = true;
    extension_settings[extensionName] = extension_settings[extensionName] || createDefaultSettings();

    maybeImportModifiedSettingsIntoSharedNamespace();
    maybeCopyLegacySettings();
    migrateOldData();
    ensureSettingsShape();

    const boot = async () => {
        try {
            await bootGuard.run(async () => {
                logger.info('[屏蔽词净化助手] 启动初始化开始...');
                if (isBaiBaiToolkitInstalled()) logger.info('[屏蔽词净化助手] 已启用柏宝箱兼容层');
                if (isLoreFrameInstalled()) logger.info('[屏蔽词净化助手] 已启用 LoreFrame 兼容层');
                await setupUI(extensionsModule.renderExtensionTemplateAsync, templateDirectory);
                const aiRewrite = extension_settings[extensionName].aiRewrite;
                if (needsCustomGlobalPromptMigrationConfirmation(aiRewrite)) {
                    const accepted = await showRiskConfirmModal('【屏蔽词净化助手 AI 改写版】的全局提示词写法已经更新。检测到你当前使用的是自定义提示词，是否应用新版默认全局提示词？');
                    resolveCustomGlobalPromptMigration(aiRewrite, accepted);
                    saveSettingsDebounced();
                }
                bindEvents();
                bindUiFontScaleEvents();
                bindUpdateStatusEvents(async () => {
                    const versionInfo = await captureVeridisCommit();
                    await initializeUpdateStatus({
                        versionInfo,
                        isGlobal: extensionsModule.extensionTypes[veridisExternalId] === 'global',
                    });
                });
                syncComposerButtonScript(extension_settings[extensionName].showComposerAiRewriteButton);
                initRealtimeInterceptor();
                updateToolbarUI();
                applyCharacterPresetBinding(true);
                performGlobalChatMaintenance();
                logger.info('[屏蔽词净化助手] 启动初始化完成');
            });
        } catch (error) {
            logger.error('[屏蔽词净化助手] 启动初始化失败', error);
            try {
                showToast('屏蔽词净化助手启动失败', error?.message || '初始化未完成，请查看控制台后重试。');
            } catch {
                // The failed UI may not be able to render a toast.
            }
        }
    };

    if (typeof eventSource !== 'undefined' && event_types.APP_READY) {
        eventSource.on(event_types.APP_READY, () => {
            return boot();
        });
        if (document.getElementById('send_textarea')) boot();
    }
});
