// Owns V2 frame selection, checkpoint ordering and operation replay. Cell projection and appends stay in replay.js.
import { hasPendingShujukuCatchUp, hasShujukuV2TableEvidence, parseShujukuIsolatedData } from '../storageEvidence.js';
import { cloneJson, isRecord } from '../../util/primitives.js';
import { parseDdlColumnInfos } from './ddl.js';
import { applySchemaMigration } from './schemaMigration.js';
import { assertDistinctSheetIdentities, resolveReplaySheetKey, resolveSnapshotKeys, retainSheetAliases } from './sheetIdentity.js';
import { runSqlOperation } from './sqlMutations.js';
import {
    assertCanonicalSheet, assertCanonicalState, canonicalizeDisplayName, createSqlRuntime, indexCanonicalRows, materializeRuntime, snapshotSqlRows,
} from './sqlRuntime.js';

const SUPPORTED_OPERATION_KINDS = new Set([
    'sql_batch',
    'sql_sheet_batch',
    'row_upsert',
    'row_delete',
    'meta_update',
    'sheet_schema_migrate',
    'sheet_replace',
    'data_replace',
]);

export function collectIsolationFrames(chat) {
    const groups = new Map();
    // Private checkpoint cutoffs count runtime messages, excluding the persisted chat header.
    const offset = isRecord(chat[0]?.chat_metadata) ? 1 : 0;
    chat.forEach((message, messageIndex) => {
        if (messageIndex < offset || !isRecord(message) || message.is_user === true) return;
        const container = parseShujukuIsolatedData(message.TavernDB_ACU_IsolatedData);
        if (!container) return;
        for (const [isolationKey, slot] of Object.entries(container)) {
            if (!hasShujukuV2TableEvidence(slot)) continue;
            let group = groups.get(isolationKey);
            if (!group) {
                group = { frames: [], headRevision: null, transitionThrough: -1 };
                groups.set(isolationKey, group);
            }
            if (hasPendingShujukuCatchUp(slot)) group.pendingCatchUp = true;
            for (const root of [slot.compatTransitionCheckpoint, slot.spv79TransitionCheckpoint]) {
                const cutoff = root?.cutoff?.messageIndex;
                if (Number.isInteger(cutoff) && cutoff >= 0) {
                    group.transitionThrough = Math.max(group.transitionThrough, cutoff + offset);
                }
            }
            const frame = slot.storageFrame;
            // A full checkpoint replaces earlier replay inputs, but a frame without
            // its own revision still inherits the last head of this isolation.
            if (frame?.version === 2 && Array.isArray(frame.logEntries)) {
                group.headRevision = frame.headRevision ?? group.headRevision;
            }
            const full = frame?.checkpoint?.kind === 'full';
            if (full) group.frames.length = 0;
            if (full || group.frames.length) group.frames.push({ messageIndex, frame });
        }
    });
    return groups;
}

function assertCurrentWriterReplaySegment(frameRefs) {
    for (const { frame, messageIndex } of frameRefs) {
        if (!isRecord(frame) || frame.version !== 2 || !Array.isArray(frame.logEntries)) {
            throw new Error(`Deep Clean Shujuku V2 replay frame is unsupported: message ${messageIndex}`);
        }
        for (const entry of frame.logEntries) {
            if (!isRecord(entry)) throw new Error('Deep Clean Shujuku V2 log entry is invalid');
            const operations = entry.operations;
            if (!Array.isArray(operations)) {
                if (Array.isArray(entry.patches) && entry.patches.length > 0) {
                    throw new Error('Deep Clean Shujuku V2 patch replay is unsupported');
                }
                throw new Error('Deep Clean Shujuku V2 log entry has no operations array');
            }
            if (operations.length === 0 && Array.isArray(entry.patches) && entry.patches.length > 0) {
                throw new Error('Deep Clean Shujuku V2 patch replay is unsupported');
            }
            for (const operation of operations) {
                if (!isRecord(operation)) throw new Error('Deep Clean Shujuku V2 operation is invalid');
                if (operation.kind === 'table_edit_dsl') {
                    throw new Error('Deep Clean Shujuku V2 table_edit_dsl replay is unsupported');
                }
                if (!SUPPORTED_OPERATION_KINDS.has(operation.kind)) {
                    throw new Error(`Deep Clean Shujuku V2 operation is unsupported: ${String(operation.kind)}`);
                }
                if (operation.kind === 'sheet_schema_migrate'
                    && operation.contractVersion !== 1 && operation.contractVersion !== 2) {
                    throw new Error(`Deep Clean Shujuku schema migration contract is unsupported: ${String(operation.contractVersion)}`);
                }
            }
        }
    }
}

function getReplaySheet(state, key) {
    // Only these entries were validated by assertCanonicalState.
    if (typeof key !== 'string' || !key.startsWith('sheet_') || !Object.hasOwn(state, key)) {
        throw new Error(`Deep Clean Shujuku operation targets a missing sheet: ${key}`);
    }
    return state[key];
}

function applyRowOperation(state, operation, pendingRows) {
    const sheet = getReplaySheet(state, operation.sheetKey);
    // Map preserves update order and moves a deleted then reinserted ID to the end.
    if (!pendingRows.has(sheet)) pendingRows.set(sheet, indexCanonicalRows(sheet));
    const rows = pendingRows.get(sheet);
    const rowId = String(operation.rowId ?? '').trim();
    if (operation.kind === 'row_delete') {
        rows.delete(rowId);
        return;
    }
    if (!Array.isArray(operation.cells)) throw new Error(`Deep Clean Shujuku row_upsert has no cells: ${operation.sheetKey}`);
    const cells = cloneJson(operation.cells);
    if (!rowId || String(cells[0] ?? '').trim() !== rowId || cells.length !== sheet.content[0].length) {
        throw new Error(`Deep Clean Shujuku row_upsert identity mismatch: ${operation.sheetKey}`);
    }
    cells[0] = rowId;
    rows.set(rowId, cells);
}

async function applyStructuredOperation(state, operation, redirects) {
    if (operation.kind === 'data_replace') {
        if (!isRecord(operation.data)) throw new Error('Deep Clean Shujuku data_replace has no data');
        const data = cloneJson(operation.data);
        assertCanonicalState(data);
        return data;
    }
    if (operation.kind === 'sheet_schema_migrate') return applySchemaMigration(state, operation);
    if (operation.kind === 'sheet_replace') {
        if (!operation.sheetKey?.startsWith('sheet_') || !isRecord(operation.sheet)) {
            throw new Error('Deep Clean Shujuku sheet_replace is invalid');
        }
        const sheet = cloneJson(operation.sheet);
        const [key] = resolveSnapshotKeys(state, redirects, operation.sheetKey, sheet);
        retainSheetAliases(sheet, operation.sheetKey, key);
        assertCanonicalSheet(sheet, key);
        state[key] = sheet;
    } else if (operation.kind === 'meta_update') {
        const sheet = getReplaySheet(state, operation.sheetKey);
        if (!isRecord(operation.meta)) throw new Error('Deep Clean Shujuku meta_update is invalid');
        if (isRecord(operation.meta.sourceData) && Object.prototype.hasOwnProperty.call(operation.meta.sourceData, 'ddl')) {
            throw new Error('Deep Clean Shujuku meta_update cannot change DDL');
        }
        ['name', 'orderNo', 'updateConfig', 'exportConfig'].forEach((key) => {
            if (operation.meta[key] !== undefined) sheet[key] = cloneJson(operation.meta[key]);
        });
        if (operation.meta.sourceData !== undefined) {
            sheet.sourceData = { ...cloneJson(sheet.sourceData || {}), ...cloneJson(operation.meta.sourceData) };
        }
    }
    return state;
}

// Older writers could reserve the next log seq for a hide without writing a log.
// Only move that barrier when entry timestamps prove which logs preceded it.
function legacyAfterSeq(checkpoint, entries) {
    const { afterSeq } = checkpoint.timeline;
    const { createdAt } = checkpoint;
    if (!afterSeq || !Number.isFinite(createdAt)) return afterSeq;
    let lastCommitted;
    for (const entry of entries) {
        if (entry.seq > afterSeq) break;
        if (entry.seq === afterSeq) {
            if (!Number.isFinite(entry.createdAt) || entry.createdAt <= createdAt) return afterSeq;
        } else {
            if (!Number.isFinite(entry.createdAt)) return afterSeq;
            if (entry.createdAt <= createdAt) lastCommitted = entry.seq;
        }
    }
    return lastCommitted ?? afterSeq;
}

function validatedSheetCheckpoints(frame, entries) {
    const { perSheetCheckpoints = {}, sheetTimelineEvents = [] } = frame;
    if (!isRecord(perSheetCheckpoints)) throw new Error('Deep Clean Shujuku per-sheet checkpoints are invalid');
    if (!Array.isArray(sheetTimelineEvents)) throw new Error('Deep Clean Shujuku sheet timeline events are invalid');
    const records = Object.entries(perSheetCheckpoints).map(([sheetKey, checkpoint]) => ({ sheetKey, checkpoint }));
    const ordinals = new Set();
    for (const event of sheetTimelineEvents) {
        const { ordinal, checkpoint } = event ?? {};
        if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinals.has(ordinal) || !checkpoint?.timeline) {
            throw new Error('Deep Clean Shujuku sheet timeline event is invalid');
        }
        ordinals.add(ordinal);
        records.push({ sheetKey: checkpoint.sheetKey, checkpoint, ordinal });
    }
    return records.map(({ sheetKey, checkpoint, ordinal }) => {
        if (typeof sheetKey !== 'string' || !sheetKey.startsWith('sheet_') || !isRecord(checkpoint)
            || checkpoint.kind !== 'sheet_full' || checkpoint.sheetKey !== sheetKey || !isRecord(checkpoint.data)) {
            throw new Error(`Deep Clean Shujuku per-sheet checkpoint is invalid: ${sheetKey}`);
        }
        assertCanonicalSheet(checkpoint.data, sheetKey);
        const { timeline } = checkpoint;
        if (timeline === undefined) return { checkpoint, afterSeq: -1 };
        if (!isRecord(timeline)
            || !['sheet_introduction', 'sheet_rebase', 'sheet_reveal', 'sheet_hide'].includes(timeline.kind)
            || !Number.isInteger(timeline.afterSeq) || timeline.afterSeq < 0
            || (timeline.activateAtMessageIndex !== undefined
                && (!Number.isInteger(timeline.activateAtMessageIndex) || timeline.activateAtMessageIndex < 0))) {
            throw new Error(`Deep Clean Shujuku sheet timeline is invalid: ${sheetKey}`);
        }
        const afterSeq = ordinal === undefined ? legacyAfterSeq(checkpoint, entries) : timeline.afterSeq;
        return { checkpoint, afterSeq, ordinal };
    }).sort((a, b) => {
        if (a.afterSeq !== b.afterSeq) return a.afterSeq - b.afterSeq;
        if (a.afterSeq < 0) return 0;
        if (a.ordinal !== undefined || b.ordinal !== undefined) return (a.ordinal ?? -1) - (b.ordinal ?? -1);
        return a.checkpoint.createdAt - b.checkpoint.createdAt;
    });
}

function canonicalLogEntries(frame) {
    let previousSeq = -1;
    return frame.logEntries.map((entry) => {
        if (!isRecord(entry) || !Number.isInteger(entry.seq) || entry.seq < 0 || entry.seq <= previousSeq) {
            throw new Error('Deep Clean Shujuku V2 log ordering is invalid');
        }
        previousSeq = entry.seq;
        return entry;
    });
}

function columnIdentities(sheet) {
    const headers = sheet.content[0];
    const columns = parseDdlColumnInfos(sheet.sourceData?.ddl || '');
    const aliases = Object.entries(sheet.sourceData?.columnAliases || {});
    return headers.map((header, index) => {
        const physical = columns.length === headers.length ? columns[index].sqlName : String(header);
        const formerNames = aliases.filter(([name]) => name.toLowerCase() === physical.toLowerCase())
            .flatMap(([, names]) => Array.isArray(names) ? names : []);
        return { header, physical, name: canonicalizeDisplayName(header), formerNames };
    });
}

function matchSnapshotColumns(previous, sheet, key) {
    const source = columnIdentities(previous);
    const target = columnIdentities(sheet);
    const indexes = target.map(column => source.findIndex(old => old.name === column.name));
    // Reserve all exact matches first. A declared former name must uniquely identify a remaining column.
    const reserved = new Set(indexes);
    const aliases = {};
    for (const [index, column] of target.entries()) {
        if (indexes[index] < 0) {
            const oldNames = source.find(old => old.physical.toLowerCase() === column.physical.toLowerCase())?.formerNames ?? [];
            const names = [...column.formerNames, ...oldNames].map(canonicalizeDisplayName);
            const matches = source.flatMap((old, i) => !reserved.has(i) && (names.includes(old.name)
                || old.formerNames.map(canonicalizeDisplayName).includes(column.name)) ? [i] : []);
            if (matches.length === 1) indexes[index] = matches[0];
        }
        const old = source[indexes[index]];
        const names = new Set([...column.formerNames, ...(old?.formerNames ?? [])]);
        if (old && old.header !== column.header) names.add(old.header);
        if (old && old.physical !== column.physical) names.add(old.physical);
        if (names.size) aliases[column.physical] = [...names];
    }
    const reused = indexes.filter(index => index >= 0);
    if (new Set(target.map(column => column.name)).size !== target.length
        || reused.length !== source.length || new Set(reused).size !== source.length) {
        throw new Error(`Deep Clean Shujuku schema event requires unsupported column reuse: ${key}`);
    }
    if (Object.keys(aliases).length) sheet.sourceData = { ...sheet.sourceData, columnAliases: aliases };
    return indexes;
}

function replaySheetSnapshot(previous, checkpoint, key) {
    const sheet = cloneJson(checkpoint.data);
    const reuse = previous && (key !== checkpoint.sheetKey || (checkpoint.timeline && checkpoint.reason === 'schema_change'));
    retainSheetAliases(sheet, checkpoint.sheetKey, key, reuse ? previous : null);
    if (!reuse) return sheet;

    const indexes = matchSnapshotColumns(previous, sheet, checkpoint.sheetKey);
    const rows = new Map();
    for (const row of previous.content.slice(1)) {
        rows.set(String(row[0]).trim(), indexes.map(index => row[index] ?? null));
    }
    for (const row of sheet.content.slice(1)) rows.set(String(row[0]).trim(), row);
    sheet.content = [sheet.content[0], ...rows.values()];
    return sheet;
}

function applySheetCheckpoints(state, checkpoints, { lifecycle, redirects, appendBarrier }) {
    const candidate = cloneJson(state);
    checkpoints.forEach(({ checkpoint, afterSeq }) => {
        const hide = checkpoint.timeline?.kind === 'sheet_hide';
        const keys = resolveSnapshotKeys(candidate, redirects, checkpoint.sheetKey, checkpoint.data, hide);
        if (appendBarrier && afterSeq > appendBarrier.lastSeq && [...keys].some(key => appendBarrier.sheetKeys.has(key))) {
            throw new Error('Deep Clean Shujuku append would precede a pending sheet timeline event');
        }
        if (hide) {
            for (const key of keys) {
                delete candidate[key];
                lifecycle.set(key, 'hidden');
            }
        } else {
            const [key] = keys;
            candidate[key] = replaySheetSnapshot(candidate[key], checkpoint, key);
            lifecycle.set(key, 'active');
        }
    });
    assertCanonicalState(candidate);
    return candidate;
}

export async function replayIsolationSlot(group, appendSheetKeys, trackedSql) {
    if (group?.pendingCatchUp) throw new Error('Shujuku 追平尚未完成，请先在数据库中完成或恢复追平。');
    if (!group?.frames.length) return null;
    const { frames, headRevision, transitionThrough } = group;
    const targetMessageIndex = frames.at(-1).messageIndex;
    if (frames[0].messageIndex <= transitionThrough) {
        throw new Error('Deep Clean Shujuku active transition checkpoint is unsupported');
    }
    if (appendSheetKeys && headRevision !== null && typeof headRevision !== 'string') {
        throw new Error('Deep Clean Shujuku parent revision is invalid');
    }
    assertCurrentWriterReplaySegment(frames);
    const { checkpoint } = frames[0].frame;
    if (!isRecord(checkpoint.data)) throw new Error('Deep Clean Shujuku latest full checkpoint is invalid');
    // This replay owns the state. Each incoming sheet, row and metadata value
    // is cloned before use, so a failed replay can discard all pending edits.
    let state = cloneJson(checkpoint.data);
    assertCanonicalState(state);
    const lifecycle = new Map(Object.keys(state).filter((key) => key.startsWith('sheet_')).map((key) => [key, 'active']));
    const redirects = new Map();
    const pendingRows = new Map();
    const flushRows = () => {
        for (const [sheet, rows] of pendingRows) {
            sheet.content = [sheet.content[0], ...rows.values()];
        }
        pendingRows.clear();
    };
    let runtime = null;
    const flushSql = () => {
        if (!runtime) return;
        const pending = runtime;
        runtime = null;
        state = materializeRuntime(pending, state);
    };

    try {
        for (const { frame, messageIndex } of frames) {
            const entries = canonicalLogEntries(frame);
            const checkpoints = validatedSheetCheckpoints(frame, entries);
            const appendBarrier = appendSheetKeys && messageIndex === targetMessageIndex
                ? { sheetKeys: appendSheetKeys, lastSeq: entries.at(-1)?.seq ?? 0 } : null;
            let cursor = 0;
            const applyBefore = (seq) => {
                const start = cursor;
                while (cursor < checkpoints.length && checkpoints[cursor].afterSeq < seq) cursor += 1;
                if (cursor === start) return;
                flushRows();
                flushSql();
                state = applySheetCheckpoints(state, checkpoints.slice(start, cursor), { lifecycle, redirects, appendBarrier });
            };
            for (const entry of entries) {
                applyBefore(entry.seq);
                for (const source of entry.operations) {
                    const sheetKey = resolveReplaySheetKey(redirects, source.sheetKey);
                    const operation = sheetKey === source.sheetKey ? source : { ...source, sheetKey };
                    if (operation.kind === 'row_upsert' || operation.kind === 'row_delete') {
                        flushSql();
                        applyRowOperation(state, operation, pendingRows);
                        continue;
                    }
                    flushRows();
                    if (operation.kind === 'sql_batch' || operation.kind === 'sql_sheet_batch') {
                        if (!Array.isArray(operation.statements)) throw new Error(`Deep Clean Shujuku ${operation.kind} has no statements`);
                        if (!runtime) assertDistinctSheetIdentities(state, redirects);
                        runtime ??= await createSqlRuntime(state);
                        const changes = trackedSql?.get(source);
                        const before = changes && snapshotSqlRows(runtime, state, sheetKey);
                        runSqlOperation(runtime, state, operation);
                        if (changes) {
                            const after = snapshotSqlRows(runtime, state, sheetKey);
                            const headers = state[sheetKey].content[0];
                            for (const rowId of before.keys()) {
                                if (!after.has(rowId)) changes.push({ sheetKey, rowId });
                            }
                            for (const [rowId, cells] of after) {
                                const previous = before.get(rowId);
                                if (!previous || cells.some((cell, i) => cell !== previous[i])) {
                                    changes.push({ sheetKey, rowId, cells, headers, previous });
                                }
                            }
                        }
                    } else {
                        flushSql();
                        if (['data_replace', 'meta_update', 'sheet_schema_migrate'].includes(operation.kind)) {
                            assertDistinctSheetIdentities(state, redirects);
                        }
                        state = await applyStructuredOperation(state, operation, redirects);
                    }
                }
            }
            applyBefore(Infinity);
        }
        flushRows();
        flushSql();
    } finally {
        // Materialization closes its database. A failed operation may leave a batch pending.
        runtime?.db.close();
    }
    assertCanonicalState(state);
    assertDistinctSheetIdentities(state, redirects);
    return { state, lifecycle, headRevision, targetMessageIndex };
}
