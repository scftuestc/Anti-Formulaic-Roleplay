// Owns Deep Clean cell projection for Late-V1 and V2, and validated V2 appends. Chat saving remains with the caller.
import { parseShujukuIsolatedData } from '../storageEvidence.js';
import { cloneJson, isRecord } from '../../util/primitives.js';
import { normalizeSqlStructure, parseDdlColumnComments } from './ddl.js';
import { collectIsolationFrames, replayIsolationSlot } from './logReplay.js';
import { assertCanonicalSheet, assertCanonicalState, createInsertPlan, createSqlRuntime, describeStateSchemas } from './sqlRuntime.js';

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
    for (const [isolationKey, frames] of collectIsolationFrames(chat)) {
        const replay = await replayIsolationSlot(frames);
        if (!replay) {
            throw new Error(`Deep Clean Shujuku V2 has no usable full-checkpoint replay root: ${isolationKey}`);
        }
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

async function applyIsolationCellChanges(chat, isolationKey, changes, frames) {
    const replay = await replayIsolationSlot(frames);
    if (!replay) {
        throw new Error(`Deep Clean Shujuku current-v2 replay is unavailable: ${isolationKey}`);
    }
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

    const { targetMessageIndex } = replay;
    if (!Number.isInteger(targetMessageIndex) || targetMessageIndex <= 0 || !isRecord(chat[targetMessageIndex]) || chat[targetMessageIndex].is_user !== false) {
        throw new Error(`Deep Clean Shujuku append target is invalid: ${isolationKey}`);
    }
    const isolatedData = cloneJson(parseShujukuIsolatedData(chat[targetMessageIndex].TavernDB_ACU_IsolatedData));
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
    if (groups.size === 0) return [];
    const frames = collectIsolationFrames(chat);
    const changedMessageIndexes = new Set();
    for (const isolationKey of [...groups.keys()].sort(compareText)) {
        changedMessageIndexes.add(await applyIsolationCellChanges(chat, isolationKey, groups.get(isolationKey), frames.get(isolationKey)));
    }
    return [...changedMessageIndexes].sort((left, right) => left - right);
}
