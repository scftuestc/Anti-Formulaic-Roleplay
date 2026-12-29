/**
 * Owns finalized Program cleansing of current chat messages, including message/Swipe
 * mutation and Diff metadata coordination; host DOM rendering is delegated to display.js.
 */
import { getAppContext, getCurrentChatMetadata } from '../host/appContext.js';
import { logger } from '../log.js';
import { isTrackableDiffMessage } from '../diff/tracking.js';
import { getDiffMessageByIndex, refreshDiffViewer } from '../diff/state.js';
import { ensureMessageDiffButton, injectDiffButtons } from '../diff/view.js';
import { getMessageDomNode } from '../dom/message.js';
import { commitCurrentMessageText } from './messageBranch.js';
import { getMessageDiffMeta, isMessageDiffReverted, migrateChatDiffMetadata, writeMessageDiffProgram } from '../diff/messageMeta.js';
import { maintainDiffRetention } from '../diff/retention.js';
import { applyScopedReplacements } from '../rules/engine.js';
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

function hasProtectedStage(msg) {
    return getMessageDiffMeta(msg) !== null || isMessageDiffReverted(msg);
}

/**
 * 清理指定索引消息，记录阶段并刷新已打开的差异视图。
 * @param {number} index 消息索引。
 * @returns {boolean} 是否发生数据变更。
 */
export function cleanseMessageDataAtIndex(index, options = {}) {
    const msg = getDiffMessageByIndex(index);
    if (!isTrackableDiffMessage(msg) || typeof msg.mes !== 'string') return false;
    const explicitRecleanse = options.explicitRecleanse === true;
    if (!explicitRecleanse && hasProtectedStage(msg)) {
        refreshDiffViewer(index);
        return false;
    }
    return commitProgramCleanse(index, msg, options.diffSourceMes, explicitRecleanse);
}

function commitProgramCleanse(index, msg, diffSourceMes, explicitRecleanse = false) {
    const currentMes = msg.mes;
    const sourceMes = typeof diffSourceMes === 'string' ? diffSourceMes : currentMes;
    const cleanedText = applyScopedReplacements(sourceMes);
    const textCommit = commitCurrentMessageText(msg, cleanedText);
    if (!textCommit.ok) return false;

    const metadataChanged = writeMessageDiffProgram(msg, textCommit.branchKey, sourceMes, msg.mes);
    const retentionChanged = maintainDiffRetention({ queueSave: false });
    refreshDiffViewer(index);

    markLatestMessageShujukuRewritePending(index);
    if (textCommit.changed) {
        recordAiRewriteDebug('program-commit', {
            source: explicitRecleanse ? 'manual-recleanse' : 'message-cleanse',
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
 * @param {{visualOnly?: boolean, diffSourceMes?: string}} [options={}] 控制选项。
 * @returns {{index:number, messageRef:object, beforeText:string, afterText:string, dataChanged:boolean, messageTextChanged:boolean, displayedContentChanged:boolean}|undefined}
 */
export function performIncrementalCleanse(payload, options = {}) {
    const index = getMessageIndexFromEvent(payload);
    logger.debug(`[performIncrementalCleanse] index=${index}, visualOnly=${options.visualOnly === true}`);
    const msg = getDiffMessageByIndex(index);
    if (!isTrackableDiffMessage(msg)) return;
    const hasText = typeof msg.mes === 'string';
    const beforeText = hasText ? msg.mes : '';
    if (hasProtectedStage(msg)) {
        refreshDiffViewer(index);
        injectDiffButtons([index]);
        return {
            index, messageRef: msg, beforeText, afterText: beforeText,
            dataChanged: false, messageTextChanged: false, displayedContentChanged: false,
        };
    }

    const beforeDisplayText = msg.extra?.display_text ?? msg.mes;
    const dataChanged = hasText && !options.visualOnly && commitProgramCleanse(index, msg, options.diffSourceMes);
    const afterText = hasText ? msg.mes : '';
    const displayedContentChanged = beforeDisplayText !== (msg.extra?.display_text ?? msg.mes);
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
        afterText,
        dataChanged,
        messageTextChanged: beforeText !== afterText,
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
