// Owns Shujuku log replay and cell projection/append for Deep Clean. Chat saving remains with the caller.
import { hasShujukuV2TableEvidence } from '../storageEvidence.js';
import { cloneJson, isRecord } from '../../util/primitives.js';
import { normalizeSqlStructure, parseDdlColumnComments } from './ddl.js';
import { applySchemaMigration } from './schemaMigration.js';
import { runSqlOperation } from './sqlMutations.js';
import {
    assertCanonicalSheet, assertCanonicalState, createInsertPlan, createSqlRuntime, describeStateSchemas, materializeRuntime,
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

function readShujukuIsolatedData(message) {
    const raw = message?.TavernDB_ACU_IsolatedData;
    if (isRecord(raw)) return raw;
    if (typeof raw !== 'string') return null;
    try {
        const parsed = JSON.parse(raw);
        return isRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function readV2Slot(message, isolationKey) {
    if (!isRecord(message) || message.is_user === true) return null;
    return readShujukuIsolatedData(message)?.[isolationKey] ?? null;
}

function collectIsolationKeys(chat) {
    const keys = new Set();
    chat.forEach((message) => {
        if (!isRecord(message) || message.is_user === true) return;
        const container = readShujukuIsolatedData(message);
        if (!container) return;
        Object.entries(container).forEach(([isolationKey, slot]) => {
            if (hasShujukuV2TableEvidence(slot)) keys.add(isolationKey);
        });
    });
    return [...keys];
}

function collectFrameRefs(chat, isolationKey) {
    const refs = [];
    chat.forEach((message, messageIndex) => {
        const slot = readV2Slot(message, isolationKey);
        if (hasShujukuV2TableEvidence(slot)) refs.push({ messageIndex, frame: slot.storageFrame });
    });
    return refs;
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

function validatedSheetCheckpoints(frame) {
    if (frame.perSheetCheckpoints === undefined) return [];
    if (!isRecord(frame.perSheetCheckpoints)) throw new Error('Deep Clean Shujuku per-sheet checkpoints are invalid');
    return Object.entries(frame.perSheetCheckpoints).map(([sheetKey, checkpoint]) => {
        if (!sheetKey.startsWith('sheet_') || !isRecord(checkpoint) || checkpoint.kind !== 'sheet_full'
            || checkpoint.sheetKey !== sheetKey || !isRecord(checkpoint.data)) {
            throw new Error(`Deep Clean Shujuku per-sheet checkpoint is invalid: ${sheetKey}`);
        }
        if (checkpoint.timeline !== undefined) {
            const timeline = checkpoint.timeline;
            if (!isRecord(timeline)
                || !['sheet_introduction', 'sheet_rebase', 'sheet_reveal', 'sheet_hide'].includes(timeline.kind)
                || !Number.isInteger(timeline.afterSeq) || timeline.afterSeq < 0) {
                throw new Error(`Deep Clean Shujuku sheet timeline is invalid: ${sheetKey}`);
            }
        }
        assertCanonicalSheet(checkpoint.data, sheetKey);
        return cloneJson(checkpoint);
    }).sort((left, right) => left.sheetKey.localeCompare(right.sheetKey));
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

function applySheetCheckpoints(state, checkpoints, lifecycle) {
    const candidate = cloneJson(state);
    checkpoints.forEach((checkpoint) => {
        if (checkpoint.timeline?.kind === 'sheet_hide') {
            delete candidate[checkpoint.sheetKey];
            lifecycle.set(checkpoint.sheetKey, 'hidden');
        } else {
            candidate[checkpoint.sheetKey] = cloneJson(checkpoint.data);
            lifecycle.set(checkpoint.sheetKey, 'active');
        }
    });
    assertCanonicalState(candidate);
    return candidate;
}

async function replayIsolationSlot(frameRefs, baseIndex) {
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
            const checkpoints = validatedSheetCheckpoints(frame);
            const pending = checkpoints.filter(item => item.timeline !== undefined);
            const applyCheckpoints = (due) => {
                if (due.length === 0) return;
                flushSql();
                state = applySheetCheckpoints(state, due, lifecycle);
            };
            applyCheckpoints(checkpoints.filter(item => item.timeline === undefined));
            for (const entry of canonicalLogEntries(frame)) {
                const due = pending.filter(item => item.timeline.afterSeq < entry.seq);
                applyCheckpoints(due);
                due.forEach(item => pending.splice(pending.indexOf(item), 1));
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
            applyCheckpoints(pending);
        }
        flushSql();
    } finally {
        // Materialization closes its database. A failed operation may leave a batch pending.
        runtime?.db.close();
    }
    assertCanonicalState(state);
    return { state, lifecycle };
}

function projectBusinessColumns(sheet, metadata) {
    if (!metadata) return null;
    const headers = sheet.content[0].map((value) => String(value ?? ''));
    const rawHidden = sheet.sourceData?.hiddenPhysicalColumns;
    if (rawHidden !== undefined && !Array.isArray(rawHidden)) return null;
    const hidden = (rawHidden || []).map((value) => String(value ?? '').trim()).filter(Boolean);
    const hiddenCanonical = hidden.map((value) => value.toLowerCase());
    if (new Set(hiddenCanonical).size !== hiddenCanonical.length || hiddenCanonical.includes('row_id')) return null;
    const knownPhysical = new Set(metadata.schema.map(column => column.name.toLowerCase()));
    if (hidden.some((value) => !knownPhysical.has(value.toLowerCase()))) return null;
    const hiddenSet = new Set(hiddenCanonical);
    // Hydration already matched display headers to DDL columns, including gaps and reordering.
    const columns = metadata.insertPlan
        .filter(({ column, sourceIndex }) => sourceIndex > 0 && column.name !== 'row_id'
            && !hiddenSet.has(column.name.toLowerCase()) && !hiddenSet.has(headers[sourceIndex].toLowerCase()))
        .map(({ column, sourceIndex }) => ({ sourceIndex, physicalName: column.name }))
        .sort((left, right) => left.sourceIndex - right.sourceIndex);
    const keys = columns.map((column) => column.physicalName.trim());
    if (keys.some((key) => !key) || new Set(keys).size !== keys.length) return null;
    return columns;
}

async function cellsFromReplay(replay, isolationKey, options = {}) {
    const schemas = await describeStateSchemas(replay.state);
    const cells = [];
    for (const [sheetKey, sheet] of Object.entries(replay.state)) {
        if (!sheetKey.startsWith('sheet_') || replay.lifecycle.get(sheetKey) !== 'active') continue;
        try {
            assertCanonicalSheet(sheet, sheetKey);
        } catch (error) {
            if (options.strict === true) throw error;
            continue;
        }
        const columns = projectBusinessColumns(sheet, schemas.get(sheetKey));
        if (!columns) {
            if (options.strict === true) {
                throw new Error(`Deep Clean Shujuku physical column projection is ambiguous: ${sheetKey}`);
            }
            continue;
        }
        sheet.content.slice(1).forEach((row) => {
            const rowId = String(row[0]).trim();
            columns.forEach((column) => {
                const value = row[column.sourceIndex];
                if (typeof value !== 'string') return;
                cells.push({
                    isolationKey,
                    sheetKey,
                    rowId,
                    columnKey: column.physicalName,
                    originalText: value,
                });
            });
        });
    }
    return cells;
}

export async function projectLateV1ShujukuCells(state, isolationKey) {
    assertCanonicalState(state);
    const runtime = await createSqlRuntime(state);
    try {
        for (const [sheetKey, metadata] of runtime.sheets) {
            const sheet = state[sheetKey];
            const seedRows = sheet?.seedRows;
            if (seedRows === undefined) continue;
            if (!Array.isArray(seedRows)) {
                throw new Error(`Deep Clean Shujuku V1 seedRows is invalid: ${sheetKey}`);
            }
            const comments = parseDdlColumnComments(normalizeSqlStructure(String(sheet?.sourceData?.ddl || '')));
            const projectionInput = {
                ...sheet,
                content: [sheet.content[0], ...sheet.content.slice(1), ...seedRows],
            };
            const insertPlan = createInsertPlan(projectionInput, metadata.schema, comments);
            for (const row of seedRows) {
                for (const { column, sourceIndex } of insertPlan) {
                    if ((column.primaryKey || (column.notNull && column.defaultValue === null))
                        && (row[sourceIndex] === null || row[sourceIndex] === undefined)) {
                        throw new Error(`Deep Clean Shujuku V1 seedRows requires a business value: ${sheetKey}/${column.name}`);
                    }
                }
            }
        }
    } finally {
        runtime.db.close();
    }
    const lifecycle = new Map(
        Object.keys(state).filter((key) => key.startsWith('sheet_')).map((key) => [key, 'active']),
    );
    return cellsFromReplay({ state, lifecycle }, isolationKey, { strict: true });
}

export async function readCurrentShujukuV2Cells(chat) {
    if (!Array.isArray(chat)) return [];
    const cells = [];
    for (const isolationKey of collectIsolationKeys(chat)) {
        const frameRefs = collectFrameRefs(chat, isolationKey);
        const baseIndex = latestFullCheckpointIndex(frameRefs);
        if (baseIndex < 0) {
            throw new Error(`Deep Clean Shujuku V2 has no usable full-checkpoint replay root: ${isolationKey}`);
        }
        assertCurrentWriterReplaySegment(frameRefs, baseIndex);
        const replay = await replayIsolationSlot(frameRefs, baseIndex);
        cells.push(...await cellsFromReplay(replay, isolationKey, { strict: true }));
    }
    return cells;
}

function compareText(left, right) {
    const a = String(left);
    const b = String(right);
    return a < b ? -1 : a > b ? 1 : 0;
}

function compareCellIdentity(left, right) {
    return compareText(left.sheetKey, right.sheetKey)
        || compareText(left.rowId, right.rowId)
        || compareText(left.columnKey, right.columnKey);
}

function generateCurrentV2EntryId() {
    return `v2_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function countPersistedAiFloor(chat, targetMessageIndex) {
    let count = 0;
    for (let index = 1; index <= targetMessageIndex && index < chat.length; index += 1) {
        if (chat[index] && !chat[index].is_user) count += 1;
    }
    return count;
}

async function applyIsolationCellChanges(chat, isolationKey, changes) {
    const frameRefs = collectFrameRefs(chat, isolationKey);
    const baseIndex = latestFullCheckpointIndex(frameRefs);
    if (baseIndex < 0) {
        throw new Error(`Deep Clean Shujuku current-v2 replay is unavailable: ${isolationKey}`);
    }
    assertCurrentWriterReplaySegment(frameRefs, baseIndex);

    const replay = await replayIsolationSlot(frameRefs, baseIndex);
    const schemas = await describeStateSchemas(replay.state);
    const targets = [];
    const cellKeys = new Set();

    for (const change of changes) {
        const locator = change.locator || {};
        const sheetKey = String(locator.sheetKey || '');
        const rowId = String(locator.rowId || '').trim();
        const columnKey = String(locator.columnKey || '');
        const cellKey = `${sheetKey}\u0000${rowId}\u0000${columnKey}`;
        if (!sheetKey.startsWith('sheet_') || !rowId || !columnKey || cellKeys.has(cellKey)) {
            throw new Error(`Deep Clean Shujuku Cell locator is invalid or duplicated: ${sheetKey}/${rowId}/${columnKey}`);
        }
        cellKeys.add(cellKey);

        const sheet = replay.state[sheetKey];
        if (replay.lifecycle.get(sheetKey) !== 'active' || !isRecord(sheet)) {
            throw new Error(`Deep Clean Shujuku target sheet is not active: ${sheetKey}`);
        }
        assertCanonicalSheet(sheet, sheetKey);
        const columns = projectBusinessColumns(sheet, schemas.get(sheetKey));
        const column = columns?.find((candidate) => candidate.physicalName === columnKey);
        if (!column) throw new Error(`Deep Clean Shujuku physical column is missing: ${sheetKey}/${columnKey}`);

        const rows = sheet.content.slice(1).filter((row) => String(row?.[0] ?? '').trim() === rowId);
        if (rows.length !== 1) {
            throw new Error(`Deep Clean Shujuku canonical row is missing or duplicated: ${sheetKey}/${rowId}`);
        }
        const row = rows[0];
        if (typeof row[column.sourceIndex] !== 'string' || row[column.sourceIndex] !== change.originalText) {
            throw new Error(`Deep Clean Shujuku Cell changed after Freeze: ${sheetKey}/${rowId}/${columnKey}`);
        }
        targets.push({ change, sheetKey, rowId, columnKey, row, columnIndex: column.sourceIndex });
    }

    targets.forEach((target) => {
        target.row[target.columnIndex] = target.change.reviewedText;
    });

    const changedRows = new Map();
    targets.forEach((target) => {
        changedRows.set(`${target.sheetKey}\u0000${target.rowId}`, {
            kind: 'row_upsert',
            sheetKey: target.sheetKey,
            rowId: target.rowId,
            cells: cloneJson(target.row),
        });
    });
    const operations = [...changedRows.values()].sort((left, right) => (
        compareText(left.sheetKey, right.sheetKey) || compareText(left.rowId, right.rowId)
    ));
    const writeSet = targets
        .map((target) => ({ kind: 'cell', sheetKey: target.sheetKey, rowId: target.rowId, columnKey: target.columnKey }))
        .sort(compareCellIdentity);
    const changedSheetKeys = [...new Set(operations.map((operation) => operation.sheetKey))].sort(compareText);

    const targetRef = frameRefs[frameRefs.length - 1];
    const targetMessageIndex = targetRef?.messageIndex;
    if (!Number.isInteger(targetMessageIndex) || targetMessageIndex <= 0 || !isRecord(chat[targetMessageIndex]) || chat[targetMessageIndex].is_user !== false) {
        throw new Error(`Deep Clean Shujuku append target is invalid: ${isolationKey}`);
    }
    const isolatedData = cloneJson(readShujukuIsolatedData(chat[targetMessageIndex]));
    const frame = isolatedData?.[isolationKey]?.storageFrame;
    if (!isRecord(frame) || frame.version !== 2 || !Array.isArray(frame.logEntries)) {
        throw new Error(`Deep Clean Shujuku append frame is invalid: ${isolationKey}`);
    }

    const seq = Math.max(0, ...frame.logEntries.map((entry) => Number(entry?.seq) || 0)) + 1;
    const entryId = generateCurrentV2EntryId();
    const parentRevision = frame.headRevision ?? null;
    const commitRevision = `${seq}:${entryId}`;
    const runtimeMessageIndex = targetMessageIndex - 1;
    frame.logEntries.push({
        seq,
        entryId,
        createdAt: Date.now(),
        source: 'manual_crud',
        targetMessageIndex: runtimeMessageIndex,
        aiFloor: countPersistedAiFloor(chat, targetMessageIndex),
        filledSheetKeys: [],
        changedSheetKeys,
        groupKeys: [],
        operations,
        baseRevision: parentRevision,
        parentRevision,
        commitRevision,
        writeSet,
    });
    frame.headRevision = commitRevision;
    chat[targetMessageIndex].TavernDB_ACU_IsolatedData = isolatedData;
    if (isolationKey) chat[targetMessageIndex].TavernDB_ACU_Identity = isolationKey;
    else delete chat[targetMessageIndex].TavernDB_ACU_Identity;
    return targetMessageIndex;
}

export async function applyCurrentShujukuV2CellChanges(chat, changes) {
    if (!Array.isArray(chat)) throw new Error('Deep Clean Shujuku Apply requires a fresh Chat Branch');
    const groups = new Map();
    for (const change of Array.isArray(changes) ? changes : []) {
        const isolationKey = change?.locator?.isolationKey;
        if (typeof isolationKey !== 'string') throw new Error('Deep Clean Shujuku Cell has no isolation key');
        if (!groups.has(isolationKey)) groups.set(isolationKey, []);
        groups.get(isolationKey).push(change);
    }
    const changedMessageIndexes = new Set();
    for (const isolationKey of [...groups.keys()].sort(compareText)) {
        changedMessageIndexes.add(await applyIsolationCellChanges(chat, isolationKey, groups.get(isolationKey)));
    }
    return [...changedMessageIndexes].sort((left, right) => left - right);
}
