// Owns V2 frame selection, checkpoint ordering and operation replay. Cell projection and appends stay in replay.js.
import { hasShujukuV2TableEvidence, parseShujukuIsolatedData } from '../storageEvidence.js';
import { cloneJson, isRecord } from '../../util/primitives.js';
import { applySchemaMigration } from './schemaMigration.js';
import { runSqlOperation } from './sqlMutations.js';
import { assertCanonicalSheet, assertCanonicalState, canonicalizeDisplayName, createSqlRuntime, materializeRuntime } from './sqlRuntime.js';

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
    chat.forEach((message, messageIndex) => {
        if (!isRecord(message) || message.is_user === true) return;
        const container = parseShujukuIsolatedData(message.TavernDB_ACU_IsolatedData);
        if (!container) return;
        for (const [isolationKey, slot] of Object.entries(container)) {
            if (!hasShujukuV2TableEvidence(slot)) continue;
            if (!groups.has(isolationKey)) groups.set(isolationKey, []);
            groups.get(isolationKey).push({ messageIndex, frame: slot.storageFrame });
        }
    });
    return groups;
}

function latestFullCheckpointIndex(frameRefs) {
    for (let index = frameRefs.length - 1; index >= 0; index -= 1) {
        const checkpoint = frameRefs[index].frame?.checkpoint;
        if (isRecord(checkpoint) && checkpoint.kind === 'full' && isRecord(checkpoint.data)) return index;
    }
    return -1;
}

function assertCurrentWriterReplaySegment(frameRefs, baseIndex) {
    for (let frameIndex = baseIndex; frameIndex < frameRefs.length; frameIndex += 1) {
        const { frame, messageIndex } = frameRefs[frameIndex];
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

function applyRowOperation(state, operation) {
    const sheet = state[operation.sheetKey];
    if (!isRecord(sheet) || !Array.isArray(sheet.content)) {
        throw new Error(`Deep Clean Shujuku operation targets a missing sheet: ${operation.sheetKey}`);
    }
    if (operation.kind === 'row_delete') {
        const rowId = String(operation.rowId ?? '').trim();
        sheet.content = sheet.content.filter((row, index) => index === 0 || String(row?.[0] ?? '').trim() !== rowId);
        return;
    }
    if (!Array.isArray(operation.cells)) throw new Error(`Deep Clean Shujuku row_upsert has no cells: ${operation.sheetKey}`);
    const rowId = String(operation.rowId ?? '').trim();
    const cells = cloneJson(operation.cells);
    if (!rowId || String(cells[0] ?? '').trim() !== rowId || cells.length !== sheet.content[0].length) {
        throw new Error(`Deep Clean Shujuku row_upsert identity mismatch: ${operation.sheetKey}`);
    }
    const matches = [];
    sheet.content.forEach((row, index) => {
        if (index > 0 && String(row?.[0] ?? '').trim() === rowId) matches.push(index);
    });
    if (matches.length > 1) throw new Error(`Deep Clean Shujuku row_upsert found duplicate row_id: ${operation.sheetKey}/${rowId}`);
    cells[0] = rowId;
    if (matches.length === 1) sheet.content[matches[0]] = cells;
    else sheet.content.push(cells);
}

async function applyStructuredOperation(state, operation) {
    if (operation.kind === 'data_replace') {
        if (!isRecord(operation.data)) throw new Error('Deep Clean Shujuku data_replace has no data');
        const data = cloneJson(operation.data);
        assertCanonicalState(data);
        return data;
    }
    if (operation.kind === 'sheet_schema_migrate') return applySchemaMigration(state, operation);
    const nextState = cloneJson(state);
    if (operation.kind === 'sheet_replace') {
        if (!operation.sheetKey?.startsWith('sheet_') || !isRecord(operation.sheet)) {
            throw new Error('Deep Clean Shujuku sheet_replace is invalid');
        }
        nextState[operation.sheetKey] = cloneJson(operation.sheet);
    } else if (operation.kind === 'row_upsert' || operation.kind === 'row_delete') {
        applyRowOperation(nextState, operation);
    } else if (operation.kind === 'meta_update') {
        const sheet = nextState[operation.sheetKey];
        if (!isRecord(sheet) || !isRecord(operation.meta)) throw new Error('Deep Clean Shujuku meta_update is invalid');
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
    assertCanonicalState(nextState);
    return nextState;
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

function replaySheetSnapshot(previous, checkpoint) {
    const sheet = cloneJson(checkpoint.data);
    if (!previous || !checkpoint.timeline || checkpoint.reason !== 'schema_change') return sheet;

    // A schema event can contain only headers or a subset of rows. Do not
    // guess how to retain dropped columns or match renamed columns by alias.
    const oldHeaders = previous.content[0].map(canonicalizeDisplayName);
    const newHeaders = sheet.content[0].map(canonicalizeDisplayName);
    const indexes = newHeaders.map(header => oldHeaders.indexOf(header));
    if (new Set(newHeaders).size !== newHeaders.length || oldHeaders.some((_, i) => !indexes.includes(i))) {
        throw new Error(`Deep Clean Shujuku schema event requires unsupported column reuse: ${checkpoint.sheetKey}`);
    }
    const rows = new Map();
    for (const row of previous.content.slice(1)) {
        rows.set(String(row[0]).trim(), indexes.map(index => row[index] ?? null));
    }
    for (const row of sheet.content.slice(1)) rows.set(String(row[0]).trim(), row);
    sheet.content = [sheet.content[0], ...rows.values()];
    return sheet;
}

function applySheetCheckpoints(state, checkpoints, lifecycle) {
    const candidate = cloneJson(state);
    checkpoints.forEach(({ checkpoint }) => {
        if (checkpoint.timeline?.kind === 'sheet_hide') {
            delete candidate[checkpoint.sheetKey];
            lifecycle.set(checkpoint.sheetKey, 'hidden');
        } else {
            candidate[checkpoint.sheetKey] = replaySheetSnapshot(candidate[checkpoint.sheetKey], checkpoint);
            lifecycle.set(checkpoint.sheetKey, 'active');
        }
    });
    assertCanonicalState(candidate);
    return candidate;
}

export async function replayIsolationSlot(frameRefs = [], appendSheetKeys) {
    const baseIndex = latestFullCheckpointIndex(frameRefs);
    if (baseIndex < 0) return null;
    assertCurrentWriterReplaySegment(frameRefs, baseIndex);

    const checkpoint = frameRefs[baseIndex].frame.checkpoint;
    let state = cloneJson(checkpoint.data);
    assertCanonicalState(state);
    const lifecycle = new Map(Object.keys(state).filter((key) => key.startsWith('sheet_')).map((key) => [key, 'active']));
    let runtime = null;
    const flushSql = () => {
        if (!runtime) return;
        const pending = runtime;
        runtime = null;
        state = materializeRuntime(pending, state);
    };

    try {
        for (let frameIndex = baseIndex; frameIndex < frameRefs.length; frameIndex += 1) {
            const frame = frameRefs[frameIndex].frame;
            const entries = canonicalLogEntries(frame);
            const checkpoints = validatedSheetCheckpoints(frame, entries);
            if (appendSheetKeys && frameIndex === frameRefs.length - 1) {
                const lastSeq = entries.at(-1)?.seq ?? 0;
                if (checkpoints.some(({ afterSeq, checkpoint }) => afterSeq > lastSeq && appendSheetKeys.has(checkpoint.sheetKey))) {
                    throw new Error('Deep Clean Shujuku append would precede a pending sheet timeline event');
                }
            }
            let cursor = 0;
            const applyBefore = (seq) => {
                const start = cursor;
                while (cursor < checkpoints.length && checkpoints[cursor].afterSeq < seq) cursor += 1;
                if (cursor === start) return;
                flushSql();
                state = applySheetCheckpoints(state, checkpoints.slice(start, cursor), lifecycle);
            };
            for (const entry of entries) {
                applyBefore(entry.seq);
                for (const operation of entry.operations) {
                    if (operation.kind === 'sql_batch' || operation.kind === 'sql_sheet_batch') {
                        if (!Array.isArray(operation.statements)) throw new Error(`Deep Clean Shujuku ${operation.kind} has no statements`);
                        runtime ??= await createSqlRuntime(state);
                        runSqlOperation(runtime, state, operation);
                    } else {
                        flushSql();
                        state = await applyStructuredOperation(state, operation);
                    }
                }
            }
            applyBefore(Infinity);
        }
        flushSql();
    } finally {
        // Materialization closes its database. A failed operation may leave a batch pending.
        runtime?.db.close();
    }
    assertCanonicalState(state);
    return { state, lifecycle, targetMessageIndex: frameRefs[frameRefs.length - 1].messageIndex };
}
