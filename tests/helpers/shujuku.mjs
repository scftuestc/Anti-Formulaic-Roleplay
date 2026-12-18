import { readFile } from 'node:fs/promises';
import initSqlJs from '../../vendor/sql.js/sql-wasm.mjs';

export async function loadReplaySql() {
    const wasmBinary = await readFile(new URL('../../vendor/sql.js/sql-wasm.wasm', import.meta.url));
    return initSqlJs({ wasmBinary });
}

export const sheetKey = 'sheet_notes';
export const ddl = 'CREATE TABLE notes (row_id INTEGER PRIMARY KEY, label TEXT, memo TEXT);';

export function sheet(label = 'A') {
    return {
        uid: sheetKey, name: 'Log', sourceData: { ddl },
        content: [['row_id', 'label', 'memo'], ['1', label, 'B']],
    };
}

export function frame(data, ...logEntries) {
    return {
        version: 2, logEntries, headRevision: 'prior',
        ...(data && { checkpoint: { kind: 'full', data: { [sheetKey]: data } } }),
    };
}

export function message(storageFrame, isolationKey = 'a') {
    return { is_user: false, TavernDB_ACU_IsolatedData: { [isolationKey]: { storageFrame } } };
}

// Saved chats keep metadata at index 0 and assistant messages from index 1.
export function archive(storageFrame) {
    return [{}, message(storageFrame)];
}

export function entry(seq, ...operations) {
    return { seq, operations };
}

export function cell(columnKey, originalText, isolationKey = 'a', rowId = '1') {
    return { isolationKey, sheetKey, rowId, columnKey, originalText };
}

export function change(columnKey, originalText, reviewedText, isolationKey) {
    const { originalText: source, ...locator } = cell(columnKey, originalText, isolationKey);
    return { locator, originalText: source, reviewedText };
}

export function timelineEvent(ordinal, kind, afterSeq, data = sheet()) {
    return {
        ordinal,
        checkpoint: {
            kind: 'sheet_full', sheetKey, data, reason: 'schema_change',
            timeline: { kind, afterSeq, activateAtMessageIndex: 0 },
        },
    };
}
