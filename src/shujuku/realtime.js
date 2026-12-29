/** Owns realtime Shujuku integration, not historical Deep Clean replay. */
import { isLatestTrackableDiffMessage, isTrackableDiffMessage } from '../diff/tracking.js';
import { logger } from '../log.js';
import { applyScopedReplacements } from '../rules/engine.js';
import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';
import { recordAiRewriteDebug } from '../diagnostics/runtimeLog.js';
import { getCurrentChatIdentity, getSillyTavernContextSnapshot } from '../host/context.js';
import { cloneJson, isRecord } from '../util/primitives.js';
import { resolveHiddenColumnIndexes } from './columnVisibility.js';
import { collectIsolationFrames, replayIsolationSlot } from './deepClean/logReplay.js';
import {
    hasPendingShujukuCatchUp,
    hasShujukuTopLevelLegacyTableEvidence,
    hasShujukuV1TableEvidence,
    hasShujukuV2TableEvidence,
    isSupportedLateShujukuV1Slot,
    parseShujukuIsolatedData,
    protectedShujukuPrefix,
    shujukuLegacyMessageMatchesIsolation,
} from './storageEvidence.js';

let pendingShujukuRewrite = null;
let activeShujukuRewritePromise = null;
let shujukuRewriteDrainRequested = false;
let shujukuRewriteEpoch = 0;

function readMessageIsolationKey(message) {
    return typeof message?.TavernDB_ACU_Identity === 'string'
        ? message.TavernDB_ACU_Identity
        : null;
}

function readV2FrameFromIsolation(message, isolationKey) {
    const isolatedData = readIsolatedData(message);
    if (!isolatedData) return null;
    const frame = isolatedData[isolationKey]?.storageFrame;
    return frame?.version === 2 && Array.isArray(frame.logEntries) ? frame : null;
}

const SHUJUKU_SETTINGS_NAMESPACE = 'shujuku_v120__userscript_settings_v1';
const SHUJUKU_GLOBAL_META_KEY = 'shujuku_v120_globalMeta_v1';

function readIsolatedData(message) {
    return parseShujukuIsolatedData(message?.TavernDB_ACU_IsolatedData);
}

function readLegacyIsolationKey() {
    const userscripts = getAppContext().extension_settings?.__userscripts;
    const namespace = userscripts?.[SHUJUKU_SETTINGS_NAMESPACE];
    if (!isRecord(namespace)) return null;

    const raw = namespace[SHUJUKU_GLOBAL_META_KEY];
    if (typeof raw !== 'string' || !raw) return '';
    try {
        const parsed = JSON.parse(raw);
        return isRecord(parsed) && typeof parsed.activeIsolationCode === 'string'
            ? parsed.activeIsolationCode.trim()
            : '';
    } catch {
        return '';
    }
}

function readHistoryContext() {
    const api = globalThis.window?.AutoCardUpdaterAPI;
    if (typeof api?.getTableHistoryContext !== 'function') {
        return { isolationKey: readLegacyIsolationKey(), identity: null };
    }
    try {
        const source = api.getTableHistoryContext();
        if (source?.version !== 1 || typeof source.isolationKey !== 'string'
            || !['string', 'number'].includes(typeof source.chatId) || !String(source.chatId).trim()) return null;
        const host = getSillyTavernContextSnapshot();
        for (const key of ['chatId', 'characterId', 'groupId']) {
            if (host[key] != null && String(host[key]) !== String(source[key] ?? '')) return null;
        }
        return {
            isolationKey: source.isolationKey,
            identity: JSON.stringify([source.chatId, source.characterId, source.groupId]),
        };
    } catch {
        return null;
    }
}

function matchesHistoryContext(expected) {
    const current = readHistoryContext();
    return current && current.isolationKey === expected.isolationKey && current.identity === expected.identity;
}

function hasMatchingTopLevelLegacy(chat, isolationKey) {
    return chat.some((message) => (
        isTrackableDiffMessage(message)
        && shujukuLegacyMessageMatchesIsolation(message, isolationKey)
        && hasShujukuTopLevelLegacyTableEvidence(message)
    ));
}

function isSupportedLateV1Isolation(chat, isolationKey) {
    if (hasMatchingTopLevelLegacy(chat, isolationKey)) return false;
    let hasV1Evidence = false;
    for (let messageIndex = 0; messageIndex < chat.length; messageIndex++) {
        const message = chat[messageIndex];
        if (!isTrackableDiffMessage(message)) continue;
        const rawIsolatedData = message?.TavernDB_ACU_IsolatedData;
        if (rawIsolatedData === undefined || rawIsolatedData === null || rawIsolatedData === '') continue;
        const isolatedData = readIsolatedData(message);
        if (!isolatedData) return false;
        const slot = isolatedData?.[isolationKey];
        if (slot === undefined) continue;
        if (!isRecord(slot)) return false;
        if (hasShujukuV2TableEvidence(slot)) return false;
        if (!hasShujukuV1TableEvidence(slot)) continue;
        if (!isSupportedLateShujukuV1Slot(slot)) return false;
        hasV1Evidence = true;
    }
    return hasV1Evidence;
}

function ownedRowKey({ sheetKey, rowId }) {
    return `${sheetKey}\u0000${rowId}`;
}

function deleteOwnedRowsForSheet(rows, sheetKey) {
    const prefix = `${sheetKey}\u0000`;
    for (const key of rows.keys()) {
        if (key.startsWith(prefix)) rows.delete(key);
    }
}

function readSheetReplaceOwnedRows(operation) {
    if (typeof operation?.sheetKey !== 'string'
        || !operation.sheet
        || typeof operation.sheet !== 'object'
        || Array.isArray(operation.sheet)
        || !Array.isArray(operation.sheet.content)
        || !Array.isArray(operation.sheet.content[0])) return null;

    const headers = operation.sheet.content[0];
    if (headers[0] !== 'row_id') return null;

    const ownedRows = [];
    const seen = new Set();
    for (let index = 1; index < operation.sheet.content.length; index++) {
        const cells = operation.sheet.content[index];
        if (!Array.isArray(cells) || cells.length !== headers.length) return null;
        const rowId = cells[0];
        if (typeof rowId !== 'string' || !rowId || seen.has(rowId)) return null;
        seen.add(rowId);
        ownedRows.push({ sheetKey: operation.sheetKey, rowId, cells, headers });
    }
    return ownedRows;
}

function reduceFinalOwnedRowsFromEntries(entries, messageIndex, rows, trackedSql) {
    for (const entry of entries) {
        if (!entry || entry.targetMessageIndex !== messageIndex || !Array.isArray(entry.operations)) {
            rows.clear();
            continue;
        }

        for (const operation of entry.operations) {
            if (trackedSql?.has(operation)) {
                for (const change of trackedSql.get(operation)) {
                    const key = ownedRowKey(change);
                    if (!change.cells) {
                        rows.delete(key);
                        continue;
                    }
                    const prior = rows.get(key);
                    const cells = change.cells.map((value, index) =>
                        value !== change.previous?.[index] || prior?.cells[index] === value ? value : null);
                    rows.set(key, { ...change, cells });
                }
                continue;
            }
            if (operation?.kind === 'row_upsert'
                && typeof operation.sheetKey === 'string'
                && typeof operation.rowId === 'string'
                && Array.isArray(operation.cells)
                && operation.cells[0] === operation.rowId) {
                rows.set(ownedRowKey(operation), operation);
                continue;
            }

            if (operation?.kind === 'sheet_replace') {
                const replacementRows = readSheetReplaceOwnedRows(operation);
                if (!replacementRows) {
                    rows.clear();
                    continue;
                }
                deleteOwnedRowsForSheet(rows, operation.sheetKey);
                if (Array.isArray(entry.changedSheetKeys)
                    && entry.changedSheetKeys.includes(operation.sheetKey)) {
                    for (const row of replacementRows) {
                        rows.set(ownedRowKey(row), row);
                    }
                }
                continue;
            }

            if (operation?.kind === 'row_delete'
                && typeof operation.sheetKey === 'string'
                && typeof operation.rowId === 'string') {
                rows.delete(ownedRowKey(operation));
                continue;
            }

            rows.clear();
        }
    }
}

function indexRowsById(content) {
    const indexes = new Map();
    for (let index = 1; index < content.length; index++) {
        const row = content[index];
        if (!Array.isArray(row)) continue;
        const id = row[0];
        if (typeof id === 'string') indexes.set(id, indexes.has(id) ? -1 : index);
    }
    return indexes;
}

// A fresh export is required for each write. Scan for just that ID without rebuilding a full index.
function findUniqueRowIndex(content, rowId) {
    let match = -1;
    for (let index = 1; index < content.length; index++) {
        const row = content[index];
        if (!Array.isArray(row) || row[0] !== rowId) continue;
        if (match >= 0) return -1;
        match = index;
    }
    return match;
}

function indexTableNames(tableData) {
    const keys = new Map();
    for (const [sheetKey, sheet] of Object.entries(tableData)) {
        if (sheetKey === 'mate' || !sheet || typeof sheet !== 'object') continue;
        const name = sheet.name;
        keys.set(name, keys.has(name) ? null : sheetKey);
    }
    return keys;
}

function indexExportedSheet(sheet, sheetKey, tableNames) {
    const tableName = sheet?.name;
    if (typeof tableName !== 'string' || !tableName || tableNames.get(tableName) !== sheetKey) return null;
    if (!Array.isArray(sheet.content) || !Array.isArray(sheet.content[0])) return null;
    return { sheet, tableName, rowIndexes: indexRowsById(sheet.content) };
}

function readTableLocks(api, sheetKey) {
    if (typeof api.getTableLockState !== 'function') return () => false;
    const locks = api.getTableLockState(sheetKey);
    if (!Array.isArray(locks?.rows) || !Array.isArray(locks.cols) || !Array.isArray(locks.cells)) return null;
    const rows = new Set(locks.rows);
    const cols = new Set(locks.cols);
    const cells = new Set(locks.cells);
    // The public lock view omits both the header row and row_id column.
    return (row, column) => rows.has(row - 1) || cols.has(column - 1) || cells.has(`${row - 1}:${column - 1}`);
}

function collectShujukuCellTargetsFromOperations(operations, tableData, api) {
    if (!operations.length || !tableData || typeof tableData !== 'object' || Array.isArray(tableData)) return [];

    const targets = [];
    // Index only this collection export, even if the host later reuses its objects in place.
    const tableNames = indexTableNames(tableData);
    const sheets = new Map();
    for (const operation of operations) {
        const { sheetKey, rowId } = operation;
        if (!sheets.has(sheetKey)) sheets.set(sheetKey, indexExportedSheet(tableData[sheetKey], sheetKey, tableNames));
        const indexed = sheets.get(sheetKey);
        if (!indexed) continue;
        const { sheet, tableName, rowIndexes } = indexed;
        const rowIndex = rowIndexes.get(rowId) ?? -1;
        if (rowIndex < 1) continue;
        const row = sheet.content[rowIndex];
        const headers = sheet.content[0];
        if (row.length !== headers.length || operation.cells.length !== row.length) continue;
        if (operation.headers !== undefined
            && (!Array.isArray(operation.headers)
                || operation.headers.length !== headers.length)) continue;

        indexed.visibility ??= {
            hiddenColumns: resolveHiddenColumnIndexes(sheet),
            locked: readTableLocks(api, sheetKey),
        };
        const { hiddenColumns, locked } = indexed.visibility;
        if (!hiddenColumns || !locked) continue;
        for (let columnIndex = 1; columnIndex < row.length; columnIndex++) {
            const header = headers[columnIndex];
            const currentValue = row[columnIndex];
            if (typeof header !== 'string' || !header || header === 'isImportMode' || header === '__proto__'
                || header === 'row_id' || hiddenColumns.has(columnIndex) || locked(rowIndex, columnIndex)) continue;
            if (operation.headers !== undefined && operation.headers[columnIndex] !== header) continue;
            if (typeof currentValue !== 'string' || operation.cells[columnIndex] !== currentValue) continue;
            targets.push({
                sheetKey,
                rowId,
                tableName,
                columnIndex,
                canonicalHeader: header,
                value: currentValue,
            });
        }
    }
    return targets;
}

function readFrameHeadRevision(frame) {
    const revision = frame?.headRevision;
    return typeof revision === 'string' && revision ? revision : null;
}

function hasValidFrameHistory(frame) {
    if (frame.checkpoint?.kind === 'full' && !isRecord(frame.checkpoint.data)) return false;
    const head = readFrameHeadRevision(frame);
    return !frame.logEntries.length || (head !== null && frame.logEntries.at(-1)?.commitRevision === head);
}

function captureShujukuFrameBoundaries(chat, isolationKey, lateV1MigrationExpected) {
    const boundaries = [];
    let latestHead = { messageIndex: -1, revision: null };
    for (let messageIndex = 0; messageIndex < chat.length; messageIndex++) {
        const message = chat[messageIndex];
        // The pinned slot can carry the isolation head even on a message owned by another slot.
        const frame = readV2FrameFromIsolation(message, isolationKey);
        if (frame && !hasValidFrameHistory(frame)) return null;
        const headRevision = readFrameHeadRevision(frame);
        if (headRevision) latestHead = { messageIndex, revision: headRevision };
        if (!isTrackableDiffMessage(message)) continue;
        // Read the same slot on both sides of the callback, even if it has no frame yet.
        const messageIsolationKey = readMessageIsolationKey(message);
        if (!lateV1MigrationExpected && messageIsolationKey !== null && messageIsolationKey !== isolationKey) continue;
        boundaries.push({
            messageRef: message,
            messageIndex,
            swipeId: message.swipe_id ?? 0,
            messageIsolationKey,
            hadV2Frame: Boolean(frame),
            headRevision,
            logEntryCount: frame?.logEntries.length || 0,
        });
    }
    return { boundaries, latestHead };
}

function resolveInheritedRevision(boundary, latestHead, parentRevision, writtenRows) {
    const { messageIndex, revision, entries } = latestHead;
    const link = boundary.inheritedLink;
    if (link) {
        // A retry must find the original parent in the revalidated suffix of the same frame.
        if (messageIndex !== link.messageIndex || entries?.[link.index]?.commitRevision !== link.revision) {
            throw new Error(`Shujuku Program Rewrite 无法建立精确 revision 边界：message ${boundary.messageIndex} 的父版本已变化`);
        }
        return link.revision;
    }
    if (!entries?.length) return revision;

    // A fill can arrive inside updateRow, just before our confirmed native write appends its log.
    // Only those writes may follow the parent. Never walk back to the pre-registration head.
    let index = entries.length - 1;
    while (index > 0 && entries[index].commitRevision !== parentRevision) {
        const { source, operations } = entries[index];
        if (source !== 'manual_crud' || !operations?.length || !operations.every(operation =>
            operation?.kind === 'row_upsert' && writtenRows.has(ownedRowKey(operation)))) break;
        index--;
    }
    boundary.inheritedLink = { messageIndex, index, revision: entries[index].commitRevision };
    return boundary.inheritedLink.revision;
}

function readPostArmShujukuEntries(boundary, frame, latestHead, pending) {
    const currentHeadRevision = readFrameHeadRevision(frame);
    const entries = frame.logEntries;
    const startIndex = boundary.logEntryCount;
    if (!hasValidFrameHistory(frame) || (startIndex && entries[startIndex - 1]?.commitRevision !== boundary.headRevision)) {
        throw new Error(`Shujuku Program Rewrite 无法建立精确 revision 边界：message ${boundary.messageIndex} 的历史版本无效`);
    }
    if (boundary.hadV2Frame && currentHeadRevision === boundary.headRevision) {
        if (entries.length !== startIndex) {
            throw new Error(`Shujuku Program Rewrite 无法建立精确 revision 边界：message ${boundary.messageIndex} 的新增日志未推进版本`);
        }
        return null;
    }

    const postArmEntries = entries.slice(startIndex);
    if (postArmEntries.length === 0) return [];

    let expectedParentRevision = boundary.headRevision
        ?? resolveInheritedRevision(boundary, latestHead, postArmEntries[0]?.parentRevision, pending.writtenRows);
    // Only a new checkpoint or a confirmed Late-V1 source can introduce a previously unknown parent.
    if (!boundary.hadV2Frame && expectedParentRevision === null
        && (frame.checkpoint?.kind === 'full' || pending.lateV1MigrationExpected)) {
        expectedParentRevision = postArmEntries[0]?.parentRevision;
        if (expectedParentRevision !== null && (typeof expectedParentRevision !== 'string' || !expectedParentRevision)) {
            throw new Error(`Shujuku Program Rewrite 无法建立精确 revision 边界：message ${boundary.messageIndex} 的新增日志 parentRevision 无效`);
        }
    }

    for (const entry of postArmEntries) {
        if (entry?.parentRevision !== expectedParentRevision
            || typeof entry.commitRevision !== 'string'
            || !entry.commitRevision) {
            throw new Error(`Shujuku Program Rewrite 无法建立精确 revision 边界：message ${boundary.messageIndex} 的新增日志不连续`);
        }
        expectedParentRevision = entry.commitRevision;
    }
    return postArmEntries;
}

async function replayNewSqlChanges(chat, isolationKey, sources) {
    const group = collectIsolationFrames(chat).get(isolationKey);
    const tracked = new Map();
    if (!group?.frames.length) return tracked;
    // Snapshot the selected replay segment before loading SQLite. String-backed slots
    // are parsed anew, so bind operations to the copy by their verified log suffix.
    const snapshot = cloneJson(group);
    const byIndex = new Map(snapshot.frames.map(({ messageIndex, frame }) => [messageIndex, frame]));
    for (const source of sources) {
        const frame = byIndex.get(source.index);
        if (!frame) continue;
        const entries = frame.logEntries.slice(-source.entries.length);
        if (entries.length !== source.entries.length || entries.some((entry, i) =>
            entry.commitRevision !== source.entries[i].commitRevision)) throw new Error('Shujuku SQL revision changed');
        source.entries = entries;
        for (const entry of entries) {
            if (entry.targetMessageIndex !== source.index) continue;
            for (const operation of entry.operations) {
                if (operation.kind === 'sql_sheet_batch') tracked.set(operation, []);
            }
        }
    }
    if (tracked.size) await replayIsolationSlot(snapshot, undefined, tracked);
    return tracked;
}

async function collectPostArmShujukuCellTargets(pending, chat, api) {
    const sources = [];
    const revisions = new Map();
    let latestHead = pending.latestHead;
    const diagnostics = {
        persistenceTargetCount: 0,
        newEntryCount: 0,
        operationKindCounts: {},
        rowUpsertCount: 0,
        candidateCellCount: 0,
    };

    for (const boundary of pending.boundaries) {
        const message = chat[boundary.messageIndex];
        if (!isTrackableDiffMessage(message)
            || (message !== boundary.messageRef && !pending.lateV1MigrationExpected)) continue;
        if ((message.swipe_id ?? 0) !== boundary.swipeId) return null;
        const messageIsolationKey = readMessageIsolationKey(message);
        // A new reply may receive its first identity after registration. Only
        // the already captured slot is eligible, never a newly selected one.
        const firstBinding = boundary.messageIsolationKey === null && messageIsolationKey === pending.isolationKey;
        if (!pending.lateV1MigrationExpected && !firstBinding && messageIsolationKey !== boundary.messageIsolationKey) return null;
        const slot = readIsolatedData(message)?.[pending.isolationKey];
        if (hasPendingShujukuCatchUp(slot)) return null;
        const frame = slot?.storageFrame;
        if (frame?.version !== 2 || !Array.isArray(frame.logEntries)) {
            if (boundary.hadV2Frame) return null;
            continue;
        }
        const newEntries = readPostArmShujukuEntries(boundary, frame, latestHead, pending);
        if (!newEntries) continue;
        const revision = readFrameHeadRevision(frame);
        if (newEntries.length) {
            // The parent can be an unchanged frame or a checkpoint with no operations of its own.
            if (!boundary.headRevision && latestHead.revision) revisions.set(latestHead.messageIndex, latestHead.revision);
            revisions.set(boundary.messageIndex, revision);
            sources.push({
                message, index: boundary.messageIndex, messageIsolationKey, swipeId: boundary.swipeId,
                entries: newEntries,
            });
        }
        // Shujuku takes the last versioned slot in chat order when the destination has no head.
        if (boundary.messageIndex >= latestHead.messageIndex && revision
            && (newEntries.length || (!boundary.hadV2Frame && frame.checkpoint?.kind === 'full'))) {
            latestHead = { messageIndex: boundary.messageIndex, revision, entries: newEntries };
        }
        diagnostics.persistenceTargetCount++;
        diagnostics.newEntryCount += newEntries.length;
        for (const entry of newEntries) {
            if (!Array.isArray(entry?.operations)) continue;
            for (const operation of entry.operations) {
                if (typeof operation?.kind !== 'string') continue;
                diagnostics.operationKindCounts[operation.kind]
                    = (diagnostics.operationKindCounts[operation.kind] || 0) + 1;
                if (operation.kind === 'row_upsert') diagnostics.rowUpsertCount++;
            }
        }
    }

    const rows = new Map();
    const trackedSql = diagnostics.operationKindCounts.sql_sheet_batch
        ? await replayNewSqlChanges(chat, pending.isolationKey, sources) : null;
    if (trackedSql && (pendingShujukuRewrite !== pending || getAppContext().chat !== chat
        || !matchesHistoryContext(pending.historyContext) || getShujukuApi() !== api)) return null;
    for (const source of sources) {
        reduceFinalOwnedRowsFromEntries(source.entries, source.index, rows, trackedSql);
    }
    // skipNotify still appends native row_upsert records. Do not feed confirmed rows back into rules.
    for (const key of pending.writtenRows) rows.delete(key);
    const operations = [...rows.values()];
    // Structural cells after final-operation reduction, before exported table/row/column/value validation.
    for (const operation of operations) {
        diagnostics.candidateCellCount += Math.max(0, operation.cells.length - 1);
    }
    const targets = collectShujukuCellTargetsFromOperations(operations, api.exportTableAsJson(), api);

    return { targets, sources, revisions, diagnostics, hasPostArmEntries: diagnostics.newEntryCount > 0 };
}

function getLatestShujukuTarget(messageIndex, messageRef, chatIdentity, allowMigrationMessageReplacement = false) {
    const { chat } = getAppContext();
    if (chatIdentity !== undefined && getCurrentChatIdentity() !== chatIdentity) return null;
    if (!isLatestTrackableDiffMessage(chat, messageIndex)) return null;
    const message = chat[messageIndex];
    return message === messageRef || allowMigrationMessageReplacement ? message : null;
}

function getShujukuApi() {
    const api = globalThis.window?.AutoCardUpdaterAPI;
    if (typeof api?.exportTableAsJson !== 'function' || typeof api?.updateRow !== 'function') return null;
    return api;
}

export function isShujukuRealtimeAvailable() {
    try {
        return typeof getShujukuApi()?.registerTableUpdateCallback === 'function';
    } catch {
        return false;
    }
}

function isAutomaticShujukuRewriteEnabled() {
    return getAppContext().extension_settings?.[extensionName]?.shujukuAutoProgramRewriteEnabled === true;
}

async function rewriteEligibleShujukuCells(api, { targets, sources }, pending, messageRef, progress) {
    const chatRef = getAppContext().chat;
    const { messageIndex, chatIdentity, historyContext } = pending;
    const messageIsolationKey = readMessageIsolationKey(messageRef);
    const epoch = shujukuRewriteEpoch;
    const isCurrent = () => epoch === shujukuRewriteEpoch
        && getAppContext().chat === chatRef
        && getShujukuApi() === api && isAutomaticShujukuRewriteEnabled()
        && messageIndex >= protectedShujukuPrefix(chatRef)
        && matchesHistoryContext(historyContext)
        && (messageRef.swipe_id ?? 0) === pending.swipeId
        && readMessageIsolationKey(messageRef) === messageIsolationKey
        && sources.every(source => chatRef[source.index] === source.message
            && (source.message.swipe_id ?? 0) === source.swipeId
            && readMessageIsolationKey(source.message) === source.messageIsolationKey)
        && getLatestShujukuTarget(messageIndex, messageRef, chatIdentity) === messageRef;
    const rowBatches = new Map();
    for (const target of targets) {
        const rewritten = applyScopedReplacements(target.value);
        if (rewritten === target.value) continue;

        const key = ownedRowKey(target);
        let batch = rowBatches.get(key);
        if (!batch) {
            batch = {
                sheetKey: target.sheetKey,
                rowId: target.rowId,
                tableName: target.tableName,
                data: {},
                targets: [],
            };
            rowBatches.set(key, batch);
        }
        batch.data[target.canonicalHeader] = rewritten;
        batch.targets.push(target);
    }

    // Recheck mutable slots on every dispatch. Reuse only identical serialized history within this run.
    const checkedHistory = new WeakMap();
    const hasCatchUp = message => {
        const raw = message?.TavernDB_ACU_IsolatedData;
        if (!raw || checkedHistory.get(message) === raw) return false;
        if (hasPendingShujukuCatchUp(parseShujukuIsolatedData(raw)?.[pending.isolationKey])) return true;
        if (typeof raw === 'string') checkedHistory.set(message, raw);
        return false;
    };
    progress.batchCount = rowBatches.size;
    let stoppedReason = '';
    for (const [key, batch] of rowBatches) {
        if (!isCurrent()) {
            stoppedReason = 'stale';
            break;
        }
        const tableData = api.exportTableAsJson();
        const sheet = tableData?.[batch.sheetKey];
        if (!sheet || sheet.name !== batch.tableName || indexTableNames(tableData).get(batch.tableName) !== batch.sheetKey
            || !Array.isArray(sheet.content) || !Array.isArray(sheet.content[0])) {
            stoppedReason = 'table-shape-changed';
            break;
        }
        const rowIndex = findUniqueRowIndex(sheet.content, batch.rowId);
        const row = sheet.content[rowIndex];
        const hiddenColumns = resolveHiddenColumnIndexes(sheet);
        const locked = readTableLocks(api, batch.sheetKey);
        if (!hiddenColumns || !locked || rowIndex < 1 || batch.targets.some(target => (
            sheet.content[0][target.columnIndex] !== target.canonicalHeader
            || sheet.content[0].indexOf(target.canonicalHeader) !== target.columnIndex
            || sheet.content[0].lastIndexOf(target.canonicalHeader) !== target.columnIndex
            || locked(rowIndex, target.columnIndex)
            || hiddenColumns.has(target.columnIndex)
            || row[target.columnIndex] !== target.value
        ))) {
            stoppedReason = 'row-validation-failed';
            break;
        }
        // Catch-up can start on an earlier root during collection or the preceding updateRow.
        if (chatRef.some(hasCatchUp)) {
            stoppedReason = 'stale';
            break;
        }
        // No await separates live identity/value validation from dispatch. Upstream owns the call thereafter.
        progress.attemptedCount++;
        const saved = await api.updateRow({
            tableName: batch.tableName,
            rowIndex,
            data: batch.data,
            skipNotify: true,
        });
        if (saved !== true) throw new Error('shujuku updateRow 未能保存改写后的行');
        pending.writtenRows.add(key);
        progress.changedCount += batch.targets.length;
    }
    return stoppedReason;
}

export function markLatestMessageShujukuRewritePending(messageIndex, source = 'message-cleanse') {
    if (!isAutomaticShujukuRewriteEnabled()) return false;
    const { chat } = getAppContext();
    if (!isLatestTrackableDiffMessage(chat, messageIndex)) return false;
    const message = chat[messageIndex];
    clearPendingShujukuRewrite();
    if (messageIndex < protectedShujukuPrefix(chat)) return false;
    const historyContext = readHistoryContext();
    if (!historyContext) return false;
    const pinnedIsolationKey = historyContext.isolationKey;
    const messageIsolationKey = readMessageIsolationKey(message);
    const isolationKey = pinnedIsolationKey ?? messageIsolationKey ?? '';
    const lateV1MigrationExpected = pinnedIsolationKey !== null && isSupportedLateV1Isolation(chat, isolationKey);
    registerShujukuTableUpdateCallback();
    if (!lateV1MigrationExpected && messageIsolationKey !== null && messageIsolationKey !== isolationKey) return false;
    const history = captureShujukuFrameBoundaries(chat, isolationKey, lateV1MigrationExpected);
    if (!history) return false;
    pendingShujukuRewrite = {
        messageRef: message,
        messageIndex,
        chatIdentity: getCurrentChatIdentity(),
        swipeId: message.swipe_id ?? 0,
        historyContext,
        isolationKey,
        lateV1MigrationExpected,
        writtenRows: new Set(),
        ...history,
    };
    recordAiRewriteDebug('shujuku-pending-armed', { source, messageId: messageIndex });
    return true;
}

async function processPendingShujukuRewrite() {
    const pending = pendingShujukuRewrite;
    if (!pending) return null;

    const message = getLatestShujukuTarget(
        pending.messageIndex,
        pending.messageRef,
        pending.chatIdentity,
        pending.lateV1MigrationExpected,
    );
    if (!message || pending.messageIndex < protectedShujukuPrefix(getAppContext().chat)
        || !matchesHistoryContext(pending.historyContext)) {
        if (pendingShujukuRewrite === pending) pendingShujukuRewrite = null;
        return null;
    }

    const api = getShujukuApi();
    if (!api) return { pending, keepArmed: true };

    const { chat } = getAppContext();
    let collection;
    try {
        collection = await collectPostArmShujukuCellTargets(pending, chat, api);
    } catch (error) {
        if (pendingShujukuRewrite === pending) pendingShujukuRewrite = null;
        throw error;
    }
    if (!collection || pendingShujukuRewrite !== pending || getAppContext().chat !== chat) {
        if (pendingShujukuRewrite === pending) pendingShujukuRewrite = null;
        return null;
    }
    // Collection yields before dispatch. A queued notification can also add a new frame
    // without changing any collected source. Collect both before our own writes advance the heads.
    if (shujukuRewriteDrainRequested) return { pending, keepArmed: true };
    for (const [index, revision] of collection.revisions) {
        const frame = readV2FrameFromIsolation(chat[index], pending.isolationKey);
        if (!frame || !hasValidFrameHistory(frame) || readFrameHeadRevision(frame) !== revision) {
            return { pending, keepArmed: false };
        }
    }
    const { targets, diagnostics, hasPostArmEntries } = collection;
    if (targets.length === 0) {
        recordAiRewriteDebug('shujuku-program-check', {
            source: 'shujuku-auto',
            messageId: pending.messageIndex,
            ...diagnostics,
            targetCount: 0,
            changedCount: 0,
            result: 'no-targets',
        });
        return { pending, keepArmed: !hasPostArmEntries };
    }

    const details = {
        source: 'shujuku-auto',
        messageId: pending.messageIndex,
        ...diagnostics,
        targetCount: targets.length,
        changedCount: 0,
        attemptedCount: 0,
        batchCount: 0,
    };
    try {
        details.reason = await rewriteEligibleShujukuCells(api, collection, pending, message, details);
    } catch (error) {
        if (details.changedCount > 0) {
            recordAiRewriteDebug('shujuku-program-check', {
                ...details, stopped: true, result: 'partial', reason: 'row-write-failed',
            }, 'warn');
        }
        throw error;
    }
    details.stopped = Boolean(details.reason);
    if (details.stopped) {
        const result = details.changedCount ? 'partial' : 'no-changes';
        recordAiRewriteDebug('shujuku-program-check', { ...details, result }, 'warn');
    } else if (details.changedCount > 0) {
        recordAiRewriteDebug('shujuku-program-commit', details);
    } else {
        recordAiRewriteDebug('shujuku-program-check', { ...details, result: 'no-changes' });
    }
    return { pending, keepArmed: false };
}

function startShujukuRewriteDrain() {
    if (activeShujukuRewritePromise || !pendingShujukuRewrite) return;
    const started = pendingShujukuRewrite;
    let processed = null;
    let failed = false;
    activeShujukuRewritePromise = processPendingShujukuRewrite()
        .then((result) => {
            processed = result;
        })
        .catch(() => {
            failed = true;
            logger.warn('Shujuku 实时清理中断，未确认的写入请复核');
        })
        .finally(() => {
            activeShujukuRewritePromise = null;
            const drainRequested = shujukuRewriteDrainRequested;
            shujukuRewriteDrainRequested = false;
            // A failed task waits for another callback. A newly armed task can already have one.
            if (failed && pendingShujukuRewrite === started) return;
            if (drainRequested) {
                if (pendingShujukuRewrite) startShujukuRewriteDrain();
                return;
            }
            if (!processed || processed.keepArmed) return;
            if (pendingShujukuRewrite === processed.pending) pendingShujukuRewrite = null;
        });
}

function onShujukuTableUpdate(_tableData, meta) {
    if (meta?.persisted === false || !isAutomaticShujukuRewriteEnabled()) return;
    const callbackDetails = {
        hasPending: Boolean(pendingShujukuRewrite),
        active: Boolean(activeShujukuRewritePromise),
    };
    if (pendingShujukuRewrite) callbackDetails.messageId = pendingShujukuRewrite.messageIndex;
    recordAiRewriteDebug('shujuku-callback-received', callbackDetails);
    if (!pendingShujukuRewrite) {
        shujukuRewriteDrainRequested = false;
        return;
    }
    if (activeShujukuRewritePromise) {
        shujukuRewriteDrainRequested = true;
        return;
    }
    startShujukuRewriteDrain();
}

export function registerShujukuTableUpdateCallback() {
    if (!isAutomaticShujukuRewriteEnabled()) return;
    const api = globalThis.window?.AutoCardUpdaterAPI;
    if (typeof api?.registerTableUpdateCallback === 'function') {
        api.registerTableUpdateCallback(onShujukuTableUpdate);
    }
}

export function clearPendingShujukuRewrite() {
    pendingShujukuRewrite = null;
    shujukuRewriteDrainRequested = false;
    shujukuRewriteEpoch++;
}
