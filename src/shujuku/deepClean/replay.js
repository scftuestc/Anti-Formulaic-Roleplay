// Owns Deep Clean cell projection for Late-V1 and V2, and validated V2 appends. Chat saving remains with the caller.
import { parseShujukuIsolatedData } from '../storageEvidence.js';
import { DeepCleanWriteError } from '../../deepClean/writeErrors.js';
import { cloneJson, isRecord } from '../../util/primitives.js';
import { normalizeSqlStructure, parseDdlColumnComments } from './ddl.js';
import { collectIsolationFrames, replayIsolationSlot } from './logReplay.js';
import { assertDistinctSheetIdentities } from './sheetIdentity.js';
import { assertCanonicalState, createInsertPlan, describeStateSchemas, indexCanonicalRows } from './sqlRuntime.js';

function projectBusinessColumns(sheet, metadata) {
    if (!metadata) return null;
    const headers = sheet.content[0].map((value) => String(value ?? ''));
    const rawHidden = sheet.sourceData?.hiddenPhysicalColumns;
    if (rawHidden !== undefined && !Array.isArray(rawHidden)) return null;
    const hidden = (rawHidden || []).map((value) => String(value ?? '').trim()).filter(Boolean);
    const hiddenCanonical = hidden.map((value) => value.toLowerCase());
    if (new Set(hiddenCanonical).size !== hiddenCanonical.length || hiddenCanonical.includes('row_id')) return null;
    const ddlNames = metadata.schema.map(column => column.name.toLowerCase());
    const headerNames = headers.map(header => header.toLowerCase());
    const knownNames = new Set(ddlNames.length === headers.length ? ddlNames : ddlNames.concat(headerNames));
    if (hiddenCanonical.some(name => !knownNames.has(name))) return null;
    const hiddenSet = new Set(hiddenCanonical);
    // Shujuku visibility checks the source slot and header. Also exclude the SQL
    // identity when reordered headers make it differ from that slot.
    const columns = metadata.insertPlan
        .filter(({ column, sourceIndex }) => sourceIndex > 0 && column.name !== 'row_id'
            && !hiddenSet.has(ddlNames[sourceIndex]) && !hiddenSet.has(headerNames[sourceIndex])
            && !hiddenSet.has(column.name.toLowerCase()))
        .map(({ column, sourceIndex }) => ({ sourceIndex, physicalName: column.name, header: headers[sourceIndex] }))
        .sort((left, right) => left.sourceIndex - right.sourceIndex);
    const keys = columns.map((column) => column.physicalName.trim());
    if (keys.some((key) => !key) || new Set(keys).size !== keys.length) return null;
    return columns;
}

function cellsFromReplay(replay, isolationKey, schemas) {
    const cells = [];
    for (const [sheetKey, sheet] of Object.entries(replay.state)) {
        if (!sheetKey.startsWith('sheet_') || replay.lifecycle.get(sheetKey) !== 'active') continue;
        const columns = projectBusinessColumns(sheet, schemas.get(sheetKey));
        if (!columns) throw new Error(`Deep Clean Shujuku physical column projection is ambiguous: ${sheetKey}`);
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
    assertDistinctSheetIdentities(state);
    const schemas = await describeStateSchemas(state);
    for (const [sheetKey, metadata] of schemas) {
        const sheet = state[sheetKey];
        const seedRows = sheet?.seedRows;
        if (seedRows === undefined) continue;
        if (!Array.isArray(seedRows)) {
            throw new Error(`Deep Clean Shujuku V1 seedRows is invalid: ${sheetKey}`);
        }
        const comments = parseDdlColumnComments(normalizeSqlStructure(String(sheet?.sourceData?.ddl || '')));
        const projectionInput = {
            ...sheet,
            content: [...sheet.content, ...seedRows],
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
    const lifecycle = new Map(
        Object.keys(state).filter((key) => key.startsWith('sheet_')).map((key) => [key, 'active']),
    );
    return cellsFromReplay({ state, lifecycle }, isolationKey, schemas);
}

export async function readCurrentShujukuV2Cells(chat) {
    if (!Array.isArray(chat)) return [];
    const cells = [];
    for (const [isolationKey, group] of collectIsolationFrames(chat)) {
        const replay = await replayIsolationSlot(group);
        if (!replay) {
            throw new Error(`Deep Clean Shujuku V2 has no usable full-checkpoint replay root: ${isolationKey}`);
        }
        const schemas = await describeStateSchemas(replay.state);
        cells.push(...cellsFromReplay(replay, isolationKey, schemas));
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

function indexTargetSheet(replay, schemas, sheetKey) {
    const sheet = replay.state[sheetKey];
    if (replay.lifecycle.get(sheetKey) !== 'active' || !isRecord(sheet)) {
        throw new DeepCleanWriteError('target_missing', `Deep Clean Shujuku target sheet is not active: ${sheetKey}`);
    }
    const columns = projectBusinessColumns(sheet, schemas.get(sheetKey)) || [];
    return { rows: indexCanonicalRows(sheet), columns: new Map(columns.map(column => [column.physicalName, column])) };
}

async function prepareIsolationCellChanges(chat, isolationKey, changes, group, pending) {
    const replay = await replayIsolationSlot(group, new Set(changes.map(change => change.locator.sheetKey)));
    if (!replay) {
        throw new Error(`Deep Clean Shujuku current-v2 replay is unavailable: ${isolationKey}`);
    }
    const schemas = await describeStateSchemas(replay.state);
    const targets = [];
    const cellKeys = new Set();
    const sheets = new Map();

    for (const change of changes) {
        const locator = change.locator || {};
        const sheetKey = String(locator.sheetKey || '');
        const rowId = String(locator.rowId || '').trim();
        const columnKey = String(locator.columnKey || '');
        const cellKey = `${sheetKey}\u0000${rowId}\u0000${columnKey}`;
        if (!sheetKey.startsWith('sheet_') || !rowId || !columnKey || cellKeys.has(cellKey)) {
            throw new DeepCleanWriteError('target_missing', `Deep Clean Shujuku Cell locator is invalid or duplicated: ${sheetKey}/${rowId}/${columnKey}`);
        }
        cellKeys.add(cellKey);

        if (!sheets.has(sheetKey)) sheets.set(sheetKey, indexTargetSheet(replay, schemas, sheetKey));
        const { rows, columns } = sheets.get(sheetKey);
        const column = columns.get(columnKey);
        if (!column) throw new DeepCleanWriteError('target_missing', `Deep Clean Shujuku physical column is missing: ${sheetKey}/${columnKey}`);

        const row = rows.get(rowId);
        if (!row) {
            throw new DeepCleanWriteError('target_missing', `Deep Clean Shujuku canonical row is missing or duplicated: ${sheetKey}/${rowId}`);
        }
        if (typeof row[column.sourceIndex] !== 'string' || row[column.sourceIndex] !== change.originalText) {
            throw new DeepCleanWriteError('conflict', `Deep Clean Shujuku Cell changed after Freeze: ${sheetKey}/${rowId}/${columnKey}`);
        }
        // Shujuku manual CRUD conflict keys use the display header, not our physical locator.
        targets.push({ change, sheetKey, rowId, columnKey: column.header, row, columnIndex: column.sourceIndex });
    }

    targets.forEach((target) => {
        target.row[target.columnIndex] = target.change.reviewedText;
    });
    // Rehydrate only the final values. A valid swap can temporarily violate UNIQUE.
    try {
        await describeStateSchemas(replay.state);
    } catch (cause) {
        throw new DeepCleanWriteError('shujuku_validation', 'Deep Clean Shujuku 修改后的数据未通过 SQLite 校验，已取消本次聊天写入。', { cause });
    }

    const changedRows = new Map();
    targets.forEach((target) => {
        changedRows.set(`${target.sheetKey}\u0000${target.rowId}`, target);
    });
    const operations = [...changedRows.values()].map(({ sheetKey, rowId, row }) => ({
        kind: 'row_upsert', sheetKey, rowId, cells: cloneJson(row),
    })).sort((left, right) => (
        compareText(left.sheetKey, right.sheetKey) || compareText(left.rowId, right.rowId)
    ));
    const writeSet = targets
        .map((target) => ({ kind: 'cell', sheetKey: target.sheetKey, rowId: target.rowId, columnKey: target.columnKey }))
        .sort(compareCellIdentity);
    const changedSheetKeys = [...new Set(operations.map((operation) => operation.sheetKey))].sort(compareText);

    const { targetMessageIndex } = replay;
    if (!Number.isInteger(targetMessageIndex) || targetMessageIndex <= 0 || !isRecord(chat[targetMessageIndex]) || chat[targetMessageIndex].is_user !== false) {
        throw new DeepCleanWriteError('target_missing', `Deep Clean Shujuku append target is invalid: ${isolationKey}`);
    }
    const isolatedData = pending.get(targetMessageIndex)?.isolatedData
        ?? cloneJson(parseShujukuIsolatedData(chat[targetMessageIndex].TavernDB_ACU_IsolatedData));
    const frame = isolatedData?.[isolationKey]?.storageFrame;
    if (!isRecord(frame) || frame.version !== 2 || !Array.isArray(frame.logEntries)) {
        throw new Error(`Deep Clean Shujuku append frame is invalid: ${isolationKey}`);
    }

    const seq = Math.max(0, ...frame.logEntries.map((entry) => Number(entry?.seq) || 0)) + 1;
    const entryId = generateCurrentV2EntryId();
    const parentRevision = replay.headRevision || null;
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
    pending.set(targetMessageIndex, { isolatedData, isolationKey });
}

export async function applyCurrentShujukuV2CellChanges(chat, changes) {
    if (!Array.isArray(chat)) throw new Error('Deep Clean Shujuku Apply requires a fresh Chat Branch');
    const groups = new Map();
    for (const change of Array.isArray(changes) ? changes : []) {
        const isolationKey = change?.locator?.isolationKey;
        if (typeof isolationKey !== 'string') throw new DeepCleanWriteError('target_missing', 'Deep Clean Shujuku Cell has no isolation key');
        if (!groups.has(isolationKey)) groups.set(isolationKey, []);
        groups.get(isolationKey).push(change);
    }
    if (groups.size === 0) return [];
    const frames = collectIsolationFrames(chat);
    const pending = new Map();
    for (const isolationKey of [...groups.keys()].sort(compareText)) {
        await prepareIsolationCellChanges(chat, isolationKey, groups.get(isolationKey), frames.get(isolationKey), pending);
    }
    for (const [index, { isolatedData, isolationKey }] of pending) {
        chat[index].TavernDB_ACU_IsolatedData = isolatedData;
        if (isolationKey) chat[index].TavernDB_ACU_Identity = isolationKey;
        else delete chat[index].TavernDB_ACU_Identity;
    }
    return [...pending.keys()].sort((left, right) => left - right);
}
