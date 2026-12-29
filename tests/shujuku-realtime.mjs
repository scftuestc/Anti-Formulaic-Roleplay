// Owns Shujuku live row lookup, grouping, locks and per-write validation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { getAiRewriteRuntimeLog } from '../src/aiRewrite/debug.js';
import { markLatestMessageShujukuRewritePending } from '../src/shujuku/realtime.js';
import { loadReplaySql, sheet, sheetKey } from './helpers/shujuku.mjs';
import {
    makeFrame, makeEntry, makeRowUpsert, makeMessage, makeTable,
    setupRealtimeRewrite, findCheckEvent, useHistoryContext,
} from './helpers/shujuku-realtime.mjs';

test('persisted SQL fill rewrites only changed visible cells verified against the live export', async t => {
    await loadReplaySql();
    const data = sheet('极其旧');
    data.content.push(['2', '极其不变', '极其旧'], ['3', '极其旧', '旧']);
    const frame = makeFrame('r0');
    frame.checkpoint = { kind: 'full', data: { [sheetKey]: data } };
    const message = makeMessage('', frame);
    const realtime = setupRealtimeRewrite(t, { rows: [], message });
    useHistoryContext();
    const live = structuredClone(data);
    realtime.table[sheetKey] = live;
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const sql = (statements, params) => ({ kind: 'sql_sheet_batch', sheetKey, tableName: 'log', statements, params });
    frame.logEntries.push({ seq: 1, changedSheetKeys: [sheetKey], ...makeEntry(0, 'r0', 'r1', [
        sql(['UPDATE notes SET memo = ? WHERE row_id IN (1, 2, 3)'], [['极其新']]),
        sql(["INSERT INTO notes VALUES (4, '极其新增', '极其隐藏')", 'DELETE FROM notes WHERE row_id = 3']),
    ]) });
    frame.headRevision = 'r1';
    message.TavernDB_ACU_IsolatedData = JSON.stringify(message.TavernDB_ACU_IsolatedData);
    live.content = [live.content[0], ['2', '极其不变', '极其新'], ['1', '极其旧', '外部改动'], ['4', '极其新增', '极其隐藏']];
    const history = message.TavernDB_ACU_IsolatedData;
    window.AutoCardUpdaterAPI.getTableLockState = () => ({ rows: [], cols: [], cells: ['2:1'] });
    realtime.notify(realtime.table, { persisted: true });
    await settle();
    assert.deepEqual(realtime.calls, [
        { tableName: 'Log', rowIndex: 1, data: { memo: '严肃新' }, skipNotify: true },
        { tableName: 'Log', rowIndex: 3, data: { label: '严肃新增' }, skipNotify: true },
    ]);
    assert.equal(message.TavernDB_ACU_IsolatedData, history);
});

test('row, column and cell locks use zero-based data positions, skip locked targets and stop on a new lock', async t => {
    const message = makeMessage('iso', null);
    const rows = ['a', 'b', 'c'].map(id => [id, '极其认真', '极其安静', '极其冷静']);
    const locks = { rows: [0], cols: [1], cells: ['1:2'] };
    const realtime = setupRealtimeRewrite(t, { rows, message, updateRow() { locks.cells.push('2:0'); return true; } });
    realtime.table.sheet1.content[0].push('level', 'note');
    window.AutoCardUpdaterAPI.getTableLockState = key => key === 'sheet1' ? locks : null;
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const entry = makeEntry(0, null, 'r1', rows.map(row => makeRowUpsert('sheet1', row[0], row)));
    message.TavernDB_ACU_IsolatedData.iso.storageFrame = makeFrame('r1', [entry]);
    realtime.notify();
    await settle();
    assert.deepEqual(realtime.calls, [{ tableName: 'Sheet One', rowIndex: 2, data: { content: '严肃认真' }, skipNotify: true }]);
    assert.equal(findCheckEvent('partial').details.changedCount, 1);
});

async function submitTableChanges(realtime, operations) {
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const entry = makeEntry(0, null, 'r1', operations);
    entry.changedSheetKeys = [...new Set(operations.map(operation => operation.sheetKey))];
    realtime.chat[0].TavernDB_ACU_IsolatedData.iso.storageFrame = makeFrame('r1', [entry]);
    realtime.notify();
    await settle();
}

function observeRowIds(rows, onRead) {
    for (const row of rows) {
        const id = row[0];
        Object.defineProperty(row, '0', { get() { onRead(); return id; } });
    }
}

for (const scenario of ['no matches', 'all matches', 'sheet_replace']) {
    test(`dense realtime collection reads row IDs linearly within one export (${scenario})`, async t => {
        const size = 256;
        const matches = scenario === 'all matches';
        const rows = Array.from({ length: size }, (_, i) => [String(i), matches ? '极其认真' : 'unchanged']);
        const realtime = setupRealtimeRewrite(t, { rows, message: makeMessage('iso', null) });
        let exports = 0, collectionReads = 0, replacementReads = 0, nameReads = 0;
        window.AutoCardUpdaterAPI.exportTableAsJson = () => { exports++; return realtime.table; };
        // Only the first export belongs to collection. Every dispatch needs a separate live check.
        observeRowIds(realtime.table.sheet1.content.slice(1), () => { if (exports === 1) collectionReads++; });
        const name = realtime.table.sheet1.name;
        Object.defineProperty(realtime.table.sheet1, 'name', { get() { if (exports === 1) nameReads++; return name; } });
        if (scenario === 'sheet_replace') {
            const sheet = makeTable(rows).sheet1;
            observeRowIds(sheet.content.slice(1), () => replacementReads++);
            await submitTableChanges(realtime, [{ kind: 'sheet_replace', sheetKey: 'sheet1', sheet }]);
            assert.ok(replacementReads > 0 && replacementReads <= 4 * size, 'replacement ID reads: ' + replacementReads);
        } else {
            await submitTableChanges(realtime, rows.map(row => makeRowUpsert('sheet1', row[0], row)));
        }
        const event = matches ? getAiRewriteRuntimeLog().find(event => event.stage === 'shujuku-program-commit')
            : findCheckEvent('no-changes');
        assert.equal(event.details.targetCount, size);
        assert.equal(realtime.calls.length, matches ? size : 0);
        assert.equal(exports, 1 + realtime.calls.length);
        assert.ok(collectionReads > 0 && collectionReads <= 2 * size, 'exported ID reads: ' + collectionReads);
        assert.ok(nameReads > 0 && nameReads <= 4, 'collection table name reads: ' + nameReads);
    });
}

for (const conflict of ['duplicate export ID', 'duplicate replacement ID', 'duplicate table name']) {
    test(`realtime collection rejects ambiguous targets (${conflict})`, async t => {
        const rows = [['a', '极其认真'], ['b', '极其安静']];
        const realtime = setupRealtimeRewrite(t, { rows, message: makeMessage('iso', null) });
        const sheet = makeTable(rows).sheet1;
        if (conflict === 'duplicate export ID') realtime.table.sheet1.content.push([...rows[0]], [...rows[0]]);
        if (conflict === 'duplicate replacement ID') sheet.content.push([...rows[0]]);
        if (conflict === 'duplicate table name') realtime.table.sheet2 = makeTable(rows).sheet1;
        await submitTableChanges(realtime, [{ kind: 'sheet_replace', sheetKey: 'sheet1', sheet }]);
        assert.deepEqual(realtime.calls.map(call => call.rowIndex), conflict === 'duplicate export ID' ? [2] : []);
    });
}

test('one write per sheet and row preserves first-seen order and batches all changed columns', async t => {
    const rows = [['a', '极其认真', '极其安静'], ['b', '极其冷静', 'unchanged']];
    const realtime = setupRealtimeRewrite(t, { rows, message: makeMessage('iso', null) });
    realtime.table.sheet1.content[0].push('note');
    realtime.table.sheet2 = { ...makeTable([['a', '极其专注']]).sheet1, name: 'Sheet Two' };
    await submitTableChanges(realtime, [
        makeRowUpsert('sheet1', 'b', rows[1]),
        makeRowUpsert('sheet2', 'a', ['a', '极其专注']),
        makeRowUpsert('sheet1', 'a', rows[0]),
    ]);
    assert.deepEqual(realtime.calls, [
        { tableName: 'Sheet One', rowIndex: 2, data: { content: '严肃冷静' }, skipNotify: true },
        { tableName: 'Sheet Two', rowIndex: 1, data: { content: '严肃专注' }, skipNotify: true },
        { tableName: 'Sheet One', rowIndex: 1, data: { content: '严肃认真', note: '严肃安静' }, skipNotify: true },
    ]);
    const { details } = getAiRewriteRuntimeLog().find(event => event.stage === 'shujuku-program-commit');
    assert.equal(details.batchCount, 3);
    assert.equal(details.changedCount, 4);
});

for (const change of ['row moved', 'duplicate ID', 'duplicate table name']) {
    test(`each dispatch rechecks an export mutated in place (${change})`, async t => {
        const rows = [['a', '极其认真'], ['b', '极其安静']];
        const realtime = setupRealtimeRewrite(t, {
            rows, message: makeMessage('iso', null),
            updateRow(_payload, count, table) {
                if (count === 1) {
                    if (change === 'row moved') table.sheet1.content.splice(2, 0, ['c', '极其安静']);
                    if (change === 'duplicate ID') table.sheet1.content.push([...rows[1]]);
                    if (change === 'duplicate table name') table.sheet2 = makeTable(rows).sheet1;
                }
                return true;
            },
        });
        await submitTableChanges(realtime, rows.map(row => makeRowUpsert('sheet1', row[0], row)));
        assert.deepEqual(realtime.calls.map(call => call.rowIndex), change === 'row moved' ? [1, 3] : [1]);
        if (change !== 'row moved') assert.equal(findCheckEvent('partial').details.changedCount, 1);
    });
}

for (const [when, expected] of [
    ['before dispatch', []], ['after first write', [1]], ['after string replacement', [1]],
    ['finalized', [1, 2]], ['other isolation', [1, 2]],
]) {
    test(`realtime checks catch-up on the earlier root before each write (${when})`, async t => {
        const root = makeMessage('iso', makeFrame('r1'));
        const slots = root.TavernDB_ACU_IsolatedData;
        slots.other = { storageFrame: makeFrame('other') };
        const serialized = when === 'after string replacement';
        if (serialized) root.TavernDB_ACU_IsolatedData = JSON.stringify(slots);
        const rows = [['a', '极其认真'], ['b', '极其安静']];
        function beginCatchUp() {
            const slot = when === 'other isolation' ? slots.other : slots.iso;
            slot.manualCatchUpProvisionalBridge = {
                version: 1, kind: 'manual_catch_up_provisional_bridge',
                phase: when === 'finalized' ? 'finalized' : 'provisional_active',
            };
            if (serialized) root.TavernDB_ACU_IsolatedData = JSON.stringify(slots);
        }
        const betweenRows = when === 'after first write' || serialized;
        const realtime = setupRealtimeRewrite(t, {
            rows, message: root,
            updateRow(_payload, count) {
                if (count === 1 && betweenRows) beginCatchUp();
                return true;
            },
        });
        useHistoryContext('iso');
        const frame = makeFrame('r1');
        realtime.chat.push(makeMessage('iso', frame));
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        frame.logEntries.push(makeEntry(1, 'r1', 'r2', rows.map(row => makeRowUpsert('sheet1', row[0], row))));
        frame.headRevision = 'r2';
        realtime.notify(realtime.table, { persisted: true });
        if (!betweenRows) beginCatchUp();
        await settle();
        assert.deepEqual(realtime.calls.map(call => call.rowIndex), expected);
        const partial = findCheckEvent('partial');
        if (betweenRows) {
            assert.equal(partial.details.changedCount, 1);
            assert.equal(partial.details.attemptedCount, 1);
            assert.equal(partial.details.stopped, true);
        } else {
            assert.equal(partial, undefined);
        }
        if (when === 'before dispatch') {
            const stopped = findCheckEvent('no-changes');
            assert.equal(stopped.details.attemptedCount, 0);
            assert.equal(stopped.details.stopped, true);
        }
        assert.equal(getAiRewriteRuntimeLog().some(event => event.stage === 'shujuku-program-commit'), expected.length === 2);
    });
}

for (const [hidden, ddl] of [
    [' CONTENT ', ''],
    ['MEMO', 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nmemo TEXT, -- content\ntag TEXT\n);'],
]) {
    test(`the hidden column ${hidden} is excluded without dropping visible siblings`, async t => {
        const message = makeMessage('iso-a', null);
        const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真', '极其安静']], message });
        realtime.table.sheet1.content[0].push('tag');
        realtime.table.sheet1.sourceData = { hiddenPhysicalColumns: [hidden], ddl };
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        const row = makeRowUpsert('sheet1', 'row1', ['row1', '极其认真', '极其安静']);
        message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = makeFrame('r1', [makeEntry(0, null, 'r1', [row])]);
        realtime.notify();
        await settle();
        assert.deepEqual(realtime.calls.map(call => call.data), [{ tag: '严肃安静' }]);
    });
}

test('reordered columns protect both the hidden physical slot and its display label', async t => {
    const message = makeMessage('iso-a', null);
    const row = ['row1', '极其认真', '极其安静', '极其冷静'];
    const realtime = setupRealtimeRewrite(t, { rows: [row], message });
    realtime.table.sheet1.content[0] = ['row_id', 'memo', 'Title', 'tag'];
    realtime.table.sheet1.sourceData = {
        hiddenPhysicalColumns: ['LABEL'],
        ddl: 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nlabel TEXT, -- Title\nmemo TEXT,\ntag TEXT\n);',
    };
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const entry = makeEntry(0, null, 'r1', [makeRowUpsert('sheet1', row[0], row)]);
    message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = makeFrame('r1', [entry]);
    realtime.notify();
    await settle();
    assert.deepEqual(realtime.calls.map(call => call.data), [{ tag: '严肃冷静' }]);
});

for (const reason of ['source isolation', 'hidden column']) {
    test(`a changed ${reason} on a prior message stops the next row after a successful write`, async t => {
        const message = makeMessage('iso-a', null);
        const rows = [['row1', '极其认真'], ['row2', '极其安静']];
        const realtime = setupRealtimeRewrite(t, { rows, message, updateRow: (_payload, _count, table) => {
            if (reason === 'source isolation') message.TavernDB_ACU_Identity = 'iso-b';
            else table.sheet1.sourceData.hiddenPhysicalColumns = ['CONTENT'];
            return true;
        } });
        realtime.chat.push(makeMessage('iso-a', null));
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        const operations = rows.map(row => makeRowUpsert('sheet1', row[0], row));
        message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = makeFrame('r1', [makeEntry(0, null, 'r1', operations)]);
        realtime.notify();
        await settle();
        assert.equal(realtime.calls.length, 1);
        assert.equal(findCheckEvent('partial').details.changedCount, 1);
    });
}
