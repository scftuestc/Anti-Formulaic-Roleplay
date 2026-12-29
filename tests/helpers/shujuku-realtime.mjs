// Owns synthetic Shujuku frames, public API callbacks and the mutable live table export.
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog } from '../../src/aiRewrite/debug.js';
import { markProcessorsDirty } from '../../src/rules/state.js';
import { clearPendingShujukuRewrite } from '../../src/shujuku/realtime.js';
import { installGlobals, restoreAfter } from './globals.mjs';
import { installFakeHost, makeSettings } from './host.mjs';

export const programRule = {
    name: 'Fixture',
    enabled: true,
    subRules: [{
        enabled: true,
        mode: 'text',
        rewriteMode: 'program',
        targets: ['极其'],
        replacements: ['严肃'],
    }],
};

export function makeFrame(headRevision, entries = []) {
    return { version: 2, headRevision, logEntries: entries };
}

export function makeEntry(targetMessageIndex, parentRevision, commitRevision, operations) {
    return { targetMessageIndex, parentRevision, commitRevision, operations };
}

export function makeRowUpsert(sheetKey, rowId, cells) {
    return { kind: 'row_upsert', sheetKey, rowId, cells };
}

export function makeMessage(isolationKey, frame) {
    return {
        is_user: false,
        mes: 'reply',
        TavernDB_ACU_Identity: isolationKey,
        TavernDB_ACU_IsolatedData: { [isolationKey]: { storageFrame: frame } },
    };
}

export function makeTable(rows) {
    return {
        sheet1: {
            name: 'Sheet One',
            content: [['row_id', 'content'], ...rows.map((row) => [...row])],
            sourceData: { hiddenPhysicalColumns: [] },
        },
    };
}

export function initialFrame(targetIndex, rowId, value) {
    return makeFrame('r1', [
        makeEntry(targetIndex, null, 'r1', [makeRowUpsert('sheet1', rowId, [rowId, value])]),
    ]);
}

export function appendFrameEntry(frame, targetIndex, rowId, value, revision) {
    frame.logEntries.push(makeEntry(
        targetIndex,
        frame.headRevision,
        revision,
        [makeRowUpsert('sheet1', rowId, [rowId, value])],
    ));
    frame.headRevision = revision;
}

export function setupRealtimeRewrite(t, { rows, message, updateRow, rule = programRule }) {
    clearPendingShujukuRewrite();
    clearAiRewriteDebugLog();
    markProcessorsDirty();
    const settings = makeSettings({
        shujukuAutoProgramRewriteEnabled: true,
        rules: [rule],
    });
    const table = makeTable(rows);
    const chat = [message];
    const { host } = installFakeHost({ t, chat, settings });
    let onTableUpdate;
    const calls = [];
    const api = {
        exportTableAsJson: () => table,
        updateRow: async (payload) => {
            calls.push(payload);
            return updateRow ? updateRow(payload, calls.length, table) : true;
        },
        registerTableUpdateCallback(callback) {
            onTableUpdate = callback;
        },
    };
    restoreAfter(t, installGlobals({ window: { AutoCardUpdaterAPI: api } }));
    restoreAfter(t, () => {
        clearPendingShujukuRewrite();
        clearAiRewriteDebugLog();
        markProcessorsDirty();
    });
    return { chat, host, table, calls, notify: (...args) => onTableUpdate(...args) };
}

export function findCheckEvent(result) {
    return getAiRewriteRuntimeLog().find((event) => (
        event.stage === 'shujuku-program-check' && event.details.result === result
    ));
}

export function useHistoryContext(isolationKey = '') {
    const context = { version: 1, chatId: 'fixture-chat', characterId: 0, groupId: null, isolationKey };
    window.AutoCardUpdaterAPI.getTableHistoryContext = () => ({ ...context });
    return context;
}
