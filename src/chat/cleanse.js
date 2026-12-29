/**
 * Owns finalized Program cleansing of current chat messages, including message/Swipe
 * mutation and Diff metadata coordination; host DOM rendering is delegated to display.js.
 */
import { extensionName } from '../settings/defaults.js';
import { getAppContext, getCurrentChatMetadata } from '../host/appContext.js';
import { logger } from '../log.js';
import { isAssistantMessage } from '../diff/tracking.js';
import { refreshDiffViewer } from '../diff/state.js';
import { ensureMessageDiffButton, injectDiffButtons } from '../diff/view.js';
import { getMessageDomNode } from '../dom/message.js';
import { commitCurrentMessageText, getMessageDiffBranchKey } from './messageBranch.js';
import { getMessageDiffMeta, isMessageDiffReverted, migrateChatDiffMetadata, writeMessageDiffProgram } from '../diff/messageMeta.js';
import { maintainDiffRetention } from '../diff/retention.js';
import { applyScopedReplacements, buildProcessors } from '../rules/engine.js';
import { queueIncrementalChatSave } from './persistence.js';
import { markLatestMessageShujukuRewritePending } from '../shujuku/realtime.js';
import { recordAiRewriteDebug } from '../diagnostics/runtimeLog.js';
import { refreshMessageDisplay } from './display.js';

/**
 * 从事件负载中解析消息索引。
 * @param {number|object} payload 事件载荷或直接索引。
 * @returns {number} 解析出的索引，失败返回 -1。
 */
export function getMessageIndexFromEvent(payload) {
    const direct = typeof payload === 'number'
        ? payload
        : (typeof payload === 'string' && payload.trim() !== '' ? Number(payload) : NaN);
    if (Number.isInteger(direct)) return direct;
    if (!payload || typeof payload !== 'object') return -1;
    const candidates = [payload.messageId, payload.message_id, payload.mesid, payload.index, payload.id];
    for (const value of candidates) {
        const n = Number(value);
        if (Number.isInteger(n) && n >= 0) return n;
    }
    return -1;
}

function isComposerRewriteTarget(message) {
    return isAssistantMessage(message) && message.is_system !== true
        && message.role !== 'system' && message.role !== 'user';
}

/**
 * 输入框手动改写只选择助手回复，系统提示不参与目标选择。
 * @param {number|object} payload 事件载荷或消息索引。
 * @returns {number} 可追踪消息索引，失败返回 -1。
 */
export function resolveLatestTrackableMessageIndex(payload) {
    const { chat } = getAppContext();
    if (!Array.isArray(chat)) return -1;

    const explicit = getMessageIndexFromEvent(payload);

    if (explicit >= 0 && explicit < chat.length) {
        if (isComposerRewriteTarget(chat[explicit])) return explicit;

        for (let i = explicit + 1; i < chat.length; i++) {
            if (isComposerRewriteTarget(chat[i])) return i;
        }
    }

    for (let i = chat.length - 1; i >= 0; i--) {
        if (isComposerRewriteTarget(chat[i])) return i;
    }

    return -1;
}

export function syncMessageDiffMetadata(msg, sourceMes, cleanedMes) {
    const normalizedCleanedMes = typeof cleanedMes === 'string' ? cleanedMes : '';
    const branchKey = getMessageDiffBranchKey(msg);
    const metadataChanged = writeMessageDiffProgram(msg, branchKey, sourceMes, normalizedCleanedMes);
    return { metadataChanged };
}

/**
 * 清理指定索引消息，记录阶段并刷新已打开的差异视图。
 * @param {number} index 消息索引。
 * @returns {boolean} 是否发生数据变更。
 */
export function cleanseMessageDataAtIndex(index, options = {}) {
    const { chat } = getAppContext();
    if (!Array.isArray(chat) || index < 0 || index >= chat.length) return false;
    const msg = chat[index];
    if (!msg || typeof msg.mes !== 'string') return false;
    if (!isAssistantMessage(msg)) return false;
    if (options.explicitRecleanse !== true && (getMessageDiffMeta(msg) || isMessageDiffReverted(msg))) {
        refreshDiffViewer(index);
        return false;
    }

    const currentMes = msg.mes;
    const sourceMes = typeof options.diffSourceMes === 'string' ? options.diffSourceMes : currentMes;
    const cleanedText = applyScopedReplacements(sourceMes);
    const textCommit = commitCurrentMessageText(msg, cleanedText);
    if (!textCommit.ok) return false;

    const { metadataChanged } = syncMessageDiffMetadata(msg, sourceMes, msg.mes);
    const retentionChanged = maintainDiffRetention({ queueSave: false });
    refreshDiffViewer(index);

    markLatestMessageShujukuRewritePending(index);
    if (textCommit.changed) {
        recordAiRewriteDebug('program-commit', {
            source: options.explicitRecleanse === true ? 'manual-recleanse' : 'message-cleanse',
            messageId: index,
            changedTargets: Number(currentMes !== cleanedText) + Number(textCommit.swipeChanged),
            changedSwipeCount: Number(textCommit.swipeChanged),
            beforeLength: currentMes.length,
            afterLength: msg.mes.length,
        });
    }
    return textCommit.changed || metadataChanged || retentionChanged;
}

/**
 * 执行增量净化：处理单条消息并刷新对应 DOM。
 * @param {number|object} payload 事件载荷或消息索引。
 * @param {{visualOnly?: boolean, skipPurifyDom?: boolean, diffSourceMes?: string}} [options={}] 控制选项。
 * @returns {{index:number, messageRef:object, beforeText:string, afterText:string, dataChanged:boolean, messageTextChanged:boolean, displayedContentChanged:boolean}|undefined}
 */
export function performIncrementalCleanse(payload, options = {}) {
    const { chat } = getAppContext();
    if (!options.skipPurifyDom) buildProcessors();
    const index = getMessageIndexFromEvent(payload);
    logger.debug(`[performIncrementalCleanse] index=${index}, visualOnly=${options.visualOnly === true}`);
    if (index < 0) return;

    const msg = Array.isArray(chat) ? chat[index] : null;
    const assistant = isAssistantMessage(msg);
    if (!assistant) return;
    const beforeText = typeof msg.mes === 'string' ? msg.mes : '';
    const beforeDisplayText = msg?.extra?.display_text ?? msg?.mes;
    if (getMessageDiffMeta(msg) || isMessageDiffReverted(msg)) {
        refreshDiffViewer(index);
        injectDiffButtons([index]);
        return {
            index, messageRef: msg, beforeText, afterText: beforeText,
            dataChanged: false, messageTextChanged: false, displayedContentChanged: false,
        };
    }

    const dataChanged = options.visualOnly ? false : cleanseMessageDataAtIndex(index, {
        diffSourceMes: options.diffSourceMes,
    });
    const afterCleanseText = typeof msg.mes === 'string' ? msg.mes : '';
    const displayedContentChanged = beforeDisplayText !== (msg?.extra?.display_text ?? msg?.mes);
    const messageNode = getMessageDomNode(index);
    if (messageNode) {
        ensureMessageDiffButton(index, messageNode);
    }

    if (displayedContentChanged) {
        refreshMessageDisplay(index, { emitRenderedEvent: 'auto' });
    }
    if (dataChanged) queueIncrementalChatSave();
    return {
        index,
        messageRef: msg,
        beforeText,
        afterText: afterCleanseText,
        dataChanged,
        messageTextChanged: beforeText !== afterCleanseText,
        displayedContentChanged,
    };
}

/**
 * 迁移当前聊天的旧差异元数据，并投影最近消息的差异控件。
 * 此路径不执行 Program Rules，也不重新处理历史消息。
 * @returns {void}
 */
export function performGlobalChatMaintenance() {
    logger.info(`[performGlobalChatMaintenance] 当前聊天维护开始`);
    const { chat } = getAppContext();
    const migrated = migrateChatDiffMetadata(chat, getCurrentChatMetadata());
    const pruned = maintainDiffRetention({ queueSave: false });
    if (migrated || pruned) queueIncrementalChatSave();
    injectDiffButtons();
}
