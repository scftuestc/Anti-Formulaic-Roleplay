import * as extensionsModule from "../../../extensions.js";
import * as scriptModule from "../../../../script.js";
import * as hostLibraries from "../../../../lib.js";
import * as hostUtils from "../../../utils.js";
import { saveSettingsDebounced, eventSource, event_types, chat } from "../../../../script.js";
import { user_avatar } from "../../../personas.js";
import { world_info, worldInfoCache, showWorldEditor } from "../../../world-info.js";
import { applyStreamFadeIn } from "../../../util/stream-fadein.js";

import { extensionName } from './src/settings/defaults.js';
import { initAppContext } from './src/host/appContext.js';
import { logger } from './src/log.js';
import { bindEvents } from './src/events.js';
import { initRealtimeInterceptor } from './src/host/lifecycleEvents.js';
import { setupUI } from './src/ui/shell.js';
import { applyThemeMode } from './src/ui/theme.js';
import { bindUiFontScaleEvents } from './src/ui/fontScale.js';
import { updateToolbarUI } from './src/presets/view.js';
import { applyCharacterPresetBinding } from './src/presets/application.js';
import { showRiskConfirmModal, showToast } from './src/ui/notifications.js';
import { performGlobalChatMaintenance } from './src/chat/cleanse.js';
import { isBaiBaiToolkitInstalled } from './src/integrations/baiBai.js';
import { isLoreFrameInstalled } from './src/integrations/loreFrame.js';
import { createDefaultSettings, ensureSettingsShape, maybeCopyLegacySettings, maybeImportModifiedSettingsIntoSharedNamespace, migrateOldData, needsCustomGlobalPromptMigrationConfirmation, resolveCustomGlobalPromptMigration } from './src/settings/migration.js';
import { syncComposerButton } from './src/aiRewrite/composerButton.js';
import { resolveExtensionIdentity } from './src/host/extensionIdentity.js';
import { createBootGuard } from './src/host/bootGuard.js';
import { createWorldInfoCacheSynchronizer } from './src/host/worldInfoEditor.js';

const { extension_settings, getContext: getSillyTavernContext } = extensionsModule;
const { externalId, templateDirectory } = resolveExtensionIdentity(import.meta.url);
const bootGuard = createBootGuard();
let settingsInitialized = false;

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
    copyText: hostUtils.copyText,
    download: hostUtils.download,
    getExtensionVersion: () => extensionsModule.getExtensionManifest?.(externalId)?.version,
    createEventSourceStream: async () => {
        const { default: EventSourceStream } = await import('../../../sse-stream.js');
        return new EventSourceStream();
    },
    parseYaml: typeof hostLibraries.yaml?.parse === 'function'
        ? text => hostLibraries.yaml.parse(text, { maxAliasCount: 50 }) : null,
    getWorldInfoState: () => world_info,
    setWorldInfoCache: createWorldInfoCacheSynchronizer({ worldInfoCache, showWorldEditor }),
    getCurrentPersonaIdentity: () => user_avatar,
});

jQuery(() => {
    if (settingsInitialized) return;
    settingsInitialized = true;
    extension_settings[extensionName] = extension_settings[extensionName] || createDefaultSettings();

    maybeImportModifiedSettingsIntoSharedNamespace();
    maybeCopyLegacySettings();
    const presetMigration = migrateOldData();
    ensureSettingsShape();

    const boot = async () => {
        try {
            await bootGuard.run(async () => {
                await presetMigration;
                logger.info('[AI八股智能替换] 启动初始化开始...');
                if (isBaiBaiToolkitInstalled()) logger.info('[AI八股智能替换] 已启用柏宝箱兼容层');
                if (isLoreFrameInstalled()) logger.info('[AI八股智能替换] 已启用 LoreFrame 兼容层');
                await setupUI(extensionsModule.renderExtensionTemplateAsync, templateDirectory);
                applyThemeMode(extension_settings[extensionName].themeMode || 'auto');
                const aiRewrite = extension_settings[extensionName].aiRewrite;
                if (needsCustomGlobalPromptMigrationConfirmation(aiRewrite)) {
                    const accepted = await showRiskConfirmModal('【AI八股智能替换】的全局提示词写法已经更新。检测到你当前使用的是自定义提示词，是否应用新版默认全局提示词？');
                    resolveCustomGlobalPromptMigration(aiRewrite, accepted);
                    saveSettingsDebounced();
                }
                bindEvents();
                bindUiFontScaleEvents();
                try { syncComposerButton(extension_settings[extensionName].showComposerAiRewriteButton); }
                catch (error) {
                    logger.warn('初始化输入框 AI 改写按钮失败，可在「设置」重新切换开关重试', error);
                }
                initRealtimeInterceptor();
                updateToolbarUI();
                await applyCharacterPresetBinding(true);
                performGlobalChatMaintenance();
                logger.info('[AI八股智能替换] 启动初始化完成');
            });
        } catch (error) {
            logger.error('[AI八股智能替换] 启动初始化失败', error);
            try {
                showToast('AI八股智能替换启动失败', error?.message || '初始化未完成，请查看控制台后重试。');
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
