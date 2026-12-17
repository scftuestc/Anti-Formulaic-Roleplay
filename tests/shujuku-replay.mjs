import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import initSqlJs from '../vendor/sql.js/sql-wasm.mjs';
import { collectIsolationFrames, replayIsolationSlot } from '../src/shujuku/deepClean/logReplay.js';
import { applyCurrentShujukuV2CellChanges, projectLateV1ShujukuCells, readCurrentShujukuV2Cells } from '../src/shujuku/deepClean/replay.js';

await initSqlJs({ wasmBinary: await readFile(new URL('../vendor/sql.js/sql-wasm.wasm', import.meta.url)) });
const sheetKey = 'sheet_notes';
const ddl = 'CREATE TABLE notes (row_id INTEGER PRIMARY KEY, label TEXT, memo TEXT);';

function sheet(label = 'A') {
    return {
        uid: sheetKey, name: 'Log', sourceData: { ddl },
        content: [['row_id', 'label', 'memo'], ['1', label, 'B']],
    };
}

function frame(data, ...logEntries) {
    return {
        version: 2, logEntries, headRevision: 'prior',
        ...(data && { checkpoint: { kind: 'full', data: { [sheetKey]: data } } }),
    };
}

function message(storageFrame, isolationKey = 'a') {
    return { is_user: false, TavernDB_ACU_IsolatedData: { [isolationKey]: { storageFrame } } };
}

function entry(seq, ...operations) {
    return { seq, operations };
}

function cell(columnKey, originalText, isolationKey = 'a', rowId = '1') {
    return { isolationKey, sheetKey, rowId, columnKey, originalText };
}

function change(columnKey, originalText, reviewedText, isolationKey) {
    const { originalText: source, ...locator } = cell(columnKey, originalText, isolationKey);
    return { locator, originalText: source, reviewedText };
}

function upsert(rowId, label) {
    return { kind: 'row_upsert', sheetKey, rowId, cells: [rowId, label, 'B'] };
}

test('V2 batches rows across frames without cloning the database for each edit or mutating history', async t => {
    const inserts = Array.from({ length: 128 }, (_, i) => upsert(i + 1, 'initial'));
    const root = frame(sheet(), entry(1, ...inserts));
    root.checkpoint.data.sheet_other = { ...sheet('other'), uid: 'sheet_other', name: 'Other' };
    const remove = { kind: 'row_delete', sheetKey, rowId: ' 2 ' };
    const tail = frame(null, entry(1, upsert(' 3 ', 'updated'), remove, remove),
        entry(2, upsert(2, 'last'), { ...upsert('1', 'separate'), sheetKey: 'sheet_other' }));
    const chat = [message(root), message(tail)];
    const before = structuredClone(chat);
    const clone = structuredClone;
    let copies = 0;
    t.mock.method(globalThis, 'structuredClone', value => {
        if (value?.[sheetKey]?.content) copies++;
        return clone(value);
    });
    const { state } = await replayIsolationSlot(collectIsolationFrames(chat).get('a'));
    const rows = state[sheetKey].content;
    assert.equal(rows.length, 129);
    assert.deepEqual(rows[1], ['1', 'initial', 'B']);
    assert.deepEqual(rows[2], ['3', 'updated', 'B']);
    assert.deepEqual(rows.at(-1), ['2', 'last', 'B']);
    assert.equal(state.sheet_other.content[1][1], 'separate');
    rows[1][1] = 'local';
    assert.deepEqual(chat, before);
    assert.ok(copies <= 2, 'whole state clones: ' + copies);
});

test('V2 row batches respect SQL, schema checkpoints and replacement boundaries', async () => {
    const root = frame(sheet(),
        entry(1, upsert('2', 'before'), {
            kind: 'sql_batch', statements: ["UPDATE notes SET label = 'after' WHERE label = 'before'"],
        }, upsert('3', 'keep')),
        entry(2, { kind: 'row_delete', sheetKey, rowId: '1' }, upsert('4', 'last')));
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_rebase', 1, sheet('checkpoint'))];
    const chat = [message(root)];
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'after', 'a', '2'), cell('memo', 'B', 'a', '2'),
        cell('label', 'keep', 'a', '3'), cell('memo', 'B', 'a', '3'),
        cell('label', 'last', 'a', '4'), cell('memo', 'B', 'a', '4'),
    ]);
    root.logEntries.push(entry(3, { kind: 'sheet_replace', sheetKey, sheet: sheet('new') }, upsert('2', 'append')));
    const before = structuredClone(chat);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'new'), cell('memo', 'B'), cell('label', 'append', 'a', '2'), cell('memo', 'B', 'a', '2'),
    ]);
    assert.deepEqual(chat, before);
});

test('V2 rejects an invalid intermediate row even if it is overwritten later', async () => {
    const bad = { ...upsert('1', 'bad'), cells: ['1', 'short'] };
    const chat = [{}, message(frame(sheet(), entry(1, upsert('2', 'valid'), bad, upsert('1', 'valid'))))];
    const before = structuredClone(chat);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'valid', 'x')]), /identity mismatch/);
    assert.deepEqual(chat, before);
});

test('V2 never indexes unvalidated metadata as a canonical sheet', async () => {
    for (const operation of [upsert('1', 'edit'), { kind: 'row_delete', rowId: '1' }, { kind: 'meta_update', meta: { orderNo: 1 } }]) {
        const root = frame(sheet(), entry(1, { ...operation, sheetKey: 'metadata' }));
        root.checkpoint.data.metadata = { content: [['row_id', 'label', 'memo'], ['1', 'A', 'B'], ['1', 'C', 'D']] };
        await assert.rejects(readCurrentShujukuV2Cells([message(root)]), /missing sheet|meta_update is invalid/);
    }
});

test('V2 replays only the latest full root per isolation and excludes user frames and hidden fields', async () => {
    const snapshot = sheet();
    snapshot.sourceData.hiddenPhysicalColumns = ['MEMO'];
    const first = message(frame(snapshot, entry(1,
        { kind: 'row_upsert', sheetKey, rowId: '2', cells: ['2', 'C', 'D'] },
    )));
    first.TavernDB_ACU_IsolatedData = JSON.stringify(first.TavernDB_ACU_IsolatedData);
    const chat = [
        {}, message(frame(sheet(), entry(0, { kind: 'unsupported' }))),
        message(frame(sheet('X')), 'b'), first,
        { ...message(frame(sheet('ignore'))), is_user: true },
        message(frame(null, entry(2, { kind: 'row_delete', sheetKey, rowId: '1' }))),
    ];
    const original = structuredClone(chat);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'C', 'a', '2'), cell('label', 'X', 'b'), cell('memo', 'B', 'b'),
    ]);
    assert.deepEqual(chat, original);
});

test('V2 applies timed sheet checkpoints between log entries and hides inactive sheets', async () => {
    const checkpoint = { kind: 'sheet_full', sheetKey, data: sheet('rebased'), timeline: { afterSeq: 1, kind: 'sheet_rebase' } };
    const root = frame(sheet(), entry(1, { kind: 'sheet_replace', sheetKey, sheet: sheet('old') }),
        entry(2, { kind: 'meta_update', sheetKey, meta: { sourceData: { hiddenPhysicalColumns: ['memo'] } } }));
    root.perSheetCheckpoints = { [sheetKey]: checkpoint };
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), [cell('label', 'rebased')]);
    checkpoint.timeline = { afterSeq: 2, kind: 'sheet_hide' };
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), []);
});

test('V2 rejects unsupported replay segments, malformed rows and ambiguous projections', async () => {
    for (const [root, error] of [
        [frame(null), /full-checkpoint/],
        [frame(sheet(), entry(2), entry(2)), /ordering/],
        [frame(sheet(), { seq: 1, patches: [{}] }), /patch replay/],
        [frame(sheet(), entry(1, { kind: 'table_edit_dsl' })), /unsupported/],
        [frame(sheet(), entry(1, { kind: 'sheet_schema_migrate', contractVersion: 3 })), /contract/],
        [frame(sheet(), entry(1, { kind: 'row_upsert', sheetKey, rowId: '2', cells: ['1', 'C', 'D'] })), /identity mismatch/],
        [frame(sheet(), entry(1, { kind: 'meta_update', sheetKey, meta: { sourceData: { ddl } } })), /cannot change DDL/],
        [frame({ ...sheet(), sourceData: { ddl, hiddenPhysicalColumns: ['unknown'] } }), /ambiguous/],
    ]) {
        await assert.rejects(readCurrentShujukuV2Cells([message(root)]), error);
    }
});

test('V2 SQL replay resolves historical table and display names and preserves quoted values across batches', async () => {
    const snapshot = sheet();
    snapshot.sourceData.ddl = 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nlabel TEXT, -- Title\nmemo TEXT\n);';
    snapshot.content[0][1] = 'Title';
    const root = frame(snapshot, entry(1, {
        kind: 'sql_sheet_batch', sheetKey, tableName: 'historical',
        statements: ["UPDATE historical SET Title = 'Title; historical' WHERE row_id = 1;"],
    }), entry(2, {
        kind: 'sql_batch', statements: ['UPDATE notes SET memo = ? WHERE row_id = 1'], params: [['updated']],
    }), entry(3, { kind: 'meta_update', sheetKey, meta: { orderNo: 2 } }));
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), [
        cell('label', 'Title; historical'), cell('memo', 'updated'),
    ]);
});

test('V2 appends one ordered row per isolation, links revisions and round-trips all changes', async () => {
    const target = message(frame(null, entry(4)));
    target.TavernDB_ACU_IsolatedData.b = { storageFrame: frame(sheet('X')) };
    const chat = [{}, message(frame(sheet())), { is_user: true }, target];
    const prior = structuredClone(chat);
    assert.deepEqual(await applyCurrentShujukuV2CellChanges(chat, [
        change('memo', 'B', 'E'), change('label', 'X', 'Y', 'b'), change('label', 'A', 'D'),
    ]), [3]);
    assert.deepEqual(chat.slice(0, 3), prior.slice(0, 3));
    const { storageFrame } = target.TavernDB_ACU_IsolatedData.a;
    const last = storageFrame.logEntries.at(-1);
    assert.equal(last.seq, 5);
    assert.equal(last.parentRevision, 'prior');
    assert.equal(last.baseRevision, 'prior');
    assert.equal(last.commitRevision, '5:' + last.entryId);
    assert.equal(storageFrame.headRevision, last.commitRevision);
    assert.equal(last.aiFloor, 2);
    assert.equal(last.targetMessageIndex, 2);
    assert.deepEqual(last.operations, [{ kind: 'row_upsert', sheetKey, rowId: '1', cells: ['1', 'D', 'E'] }]);
    assert.deepEqual(last.writeSet.map(item => item.columnKey), ['label', 'memo']);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'D'), cell('memo', 'E'), cell('label', 'Y', 'b'), cell('memo', 'B', 'b'),
    ]);
});

test('V2 locates a batch without rescanning rows for each cell and writes each changed row once', async t => {
    const data = sheet();
    const changes = [];
    for (let i = 1; i <= 32; i++) {
        const rowId = String(i);
        data.content[i] = [rowId, 'A', 'B'];
        for (const [key, value] of [['memo', 'B'], ['label', 'A']]) {
            const update = change(key, value, value + rowId);
            update.locator.rowId = rowId;
            changes.push(update);
        }
    }
    const root = frame(data);
    const chat = [{}, message(root)];
    const clone = structuredClone;
    let reads = 0;
    t.mock.method(globalThis, 'structuredClone', value => {
        const copy = clone(value);
        if (value === root.checkpoint.data) {
            const row = copy[sheetKey].content[1];
            const id = row[0];
            Object.defineProperty(row, '0', { get() { reads++; return id; } });
        }
        return copy;
    });

    await applyCurrentShujukuV2CellChanges(chat, changes.reverse());
    const [result] = chat[1].TavernDB_ACU_IsolatedData.a.storageFrame.logEntries;
    assert.equal(result.writeSet.length, changes.length);
    assert.deepEqual(result.operations.map(op => op.cells),
        data.content.slice(1).map(([id]) => id).sort().map(id => [id, 'A' + id, 'B' + id]));
    assert.ok(reads > 0 && reads < 20, 'first row ID reads: ' + reads);
});

function constrainedSheet() {
    const data = sheet();
    data.sourceData.ddl = 'CREATE TABLE notes (row_id INTEGER PRIMARY KEY, label TEXT UNIQUE, memo TEXT CHECK(length(memo) < 5));';
    data.content.push(['2', 'C', 'D']);
    return data;
}

test('V2 rejects final constraint violations without publishing earlier isolation changes', async () => {
    const target = message(frame(sheet()));
    target.TavernDB_ACU_IsolatedData.b = { storageFrame: frame(constrainedSheet()) };
    const chat = [{}, target];
    const before = structuredClone(chat);
    for (const invalid of [change('label', 'A', 'C', 'b'), change('memo', 'B', 'too long', 'b')]) {
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'valid'), invalid]), /SQLite/);
        assert.deepEqual(chat, before);
    }
});

test('V2 refuses duplicate values even if the DDL would silently discard or replace a row', async () => {
    for (const policy of ['IGNORE', 'REPLACE']) {
        const data = constrainedSheet();
        data.sourceData.ddl = data.sourceData.ddl.replace('UNIQUE', `UNIQUE ON CONFLICT ${policy}`);
        const chat = [{}, message(frame(data))];
        const before = structuredClone(chat);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'C')]), /SQLite/);
        assert.deepEqual(chat, before);
    }
});

test('V2 validates unique values after the entire swap and replays both changed rows', async () => {
    const chat = [{}, message(frame(constrainedSheet()))];
    const second = change('label', 'C', 'A');
    second.locator.rowId = '2';
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'C'), second]);
    const { logEntries } = chat[1].TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.equal(logEntries.length, 1);
    assert.equal(logEntries[0].operations.length, 2);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'C'), cell('memo', 'B'), cell('label', 'A', 'a', '2'), cell('memo', 'D', 'a', '2'),
    ]);
});

test('V2 rejects a stale, duplicate or missing target before appending to its frame', async () => {
    const chat = [{}, message(frame(sheet()))];
    const before = structuredClone(chat);
    const valid = change('label', 'A', 'D');
    const missing = key => ({ ...valid, locator: { ...valid.locator, [key]: 'missing' } });
    for (const [invalid, error] of [
        [change('memo', 'stale', 'E'), /changed after Freeze/],
        [valid, /duplicated/],
        [missing('columnKey'), /column is missing/],
        [missing('rowId'), /row is missing/],
        [missing('sheetKey'), /locator is invalid/],
    ]) {
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [valid, invalid]), cause => {
            assert.match(cause.message, error);
            assert.equal(cause.reason, invalid.originalText === 'stale' ? 'conflict' : 'target_missing');
            return true;
        });
        assert.deepEqual(chat, before);
    }
});

function descriptor(descriptorVersion, withTag) {
    const headers = ['row_id', 'label', 'memo'];
    const definitions = ['row_id INTEGER PRIMARY KEY', 'label TEXT', 'memo TEXT'];
    const defaultExpression = descriptorVersion === 2 && withTag ? "'x,y'" : null;
    if (withTag) {
        headers.push('tag');
        definitions.push(defaultExpression ? 'tag TEXT DEFAULT ' + defaultExpression : 'tag TEXT');
    }
    const sql = 'CREATE TABLE notes (' + definitions.join(', ') + ');';
    return {
        descriptorVersion, uid: sheetKey, tableName: 'notes', headers, ddl: sql, normalizedSql: sql,
        columns: headers.map((physicalName, index) => ({
            index, physicalName, displayHeader: physicalName, normalizedDefinition: definitions[index],
            ...(descriptorVersion === 2 && { defaultExpression: physicalName === 'tag' ? defaultExpression : null }),
        })),
        tableConstraints: [], tableSuffix: '',
    };
}

function schemaDigest(schema) {
    const sortedJson = JSON.stringify(schema, (_, value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
    return 'sha256:' + createHash('sha256').update(sortedJson).digest('hex');
}

for (const contractVersion of [1, 2]) {
    test('V2 validates schema contract ' + contractVersion + ' before replaying added columns', async () => {
        const beforeSchema = descriptor(contractVersion, false);
        const targetSchema = descriptor(contractVersion, true);
        const operation = {
            kind: 'sheet_schema_migrate', contractVersion, sheetKey, beforeSchema, targetSchema,
            beforeSchemaDigest: schemaDigest(beforeSchema), targetSchemaDigest: schemaDigest(targetSchema),
            migrationPolicy: { destructiveChangeConfirmed: false },
            ...(contractVersion === 1 ? {
                columnChanges: [{ kind: 'add', physicalName: 'tag', header: 'tag', index: 3 }],
            } : {
                fills: { tag: { kind: 'ddl_literal_default', literal: { kind: 'string', sql: "'x,y'", value: 'x,y' } } },
                dryRun: { convertedRowCount: 0, failedRowCount: 0, lossyRowCount: 0 },
            }),
        };
        const replay = overrides => readCurrentShujukuV2Cells([message(frame(sheet(), entry(1, { ...operation, ...overrides })))]);
        const expected = [cell('label', 'A'), cell('memo', 'B')];
        if (contractVersion === 2) expected.push(cell('tag', 'x,y'));
        assert.deepEqual(await replay({}), expected);
        await assert.rejects(replay({ targetSchemaDigest: 'stale' }), /digest mismatch/);
        if (contractVersion === 1) {
            await assert.rejects(replay({ columnChanges: [] }), /columnChanges mismatch/);
        } else {
            await assert.rejects(replay({ fills: {} }), /one fill/);
            await assert.rejects(replay({ dryRun: {} }), /dry-run mismatch/);
        }
    });
}

test('V2 locates reordered columns by physical identity and records the display header in the CRUD write set', async () => {
    const snapshot = sheet();
    snapshot.sourceData = {
        ddl: 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nlabel TEXT, -- Title\nmemo TEXT\n);',
    };
    snapshot.content = [['row_id', 'memo', 'Title'], ['1', 'other', 'visible']];
    const chat = [{}, message(frame(snapshot))];
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('memo', 'other'), cell('label', 'visible')]);
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'visible', 'updated')]);
    const { storageFrame } = chat[1].TavernDB_ACU_IsolatedData.a;
    assert.deepEqual(storageFrame.logEntries[0].operations[0].cells, ['1', 'other', 'updated']);
    assert.deepEqual(storageFrame.logEntries[0].writeSet, [{ kind: 'cell', sheetKey, rowId: '1', columnKey: 'Title' }]);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('memo', 'other'), cell('label', 'updated')]);
});

test('V1 and V2 exclude both host-hidden slots and hidden SQL columns when headers move', async () => {
    const snapshot = sheet();
    snapshot.sourceData.ddl = 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nlabel TEXT, -- Title\nmemo TEXT,\ntag TEXT\n);';
    snapshot.content = [['row_id', 'memo', 'Title', 'tag'], ['1', 'A', 'B', 'visible']];
    const chat = [{}, message(frame(snapshot))];
    for (const hidden of ['MEMO', 'label']) {
        snapshot.sourceData.hiddenPhysicalColumns = [hidden];
        const before = structuredClone(chat);
        assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('tag', 'visible')]);
        assert.deepEqual(await projectLateV1ShujukuCells({ [sheetKey]: snapshot }, 'a'), [cell('tag', 'visible')]);
        for (const target of [change('memo', 'A', 'x'), change('label', 'B', 'x')]) {
            await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [target]), /column is missing/);
        }
        assert.deepEqual(chat, before);
    }
});

test('V2 retains physical column identity when the snapshot omits a nullable DDL column', async () => {
    const snapshot = sheet();
    snapshot.sourceData.ddl = 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nmemo TEXT,\nlabel TEXT -- Title\n);';
    snapshot.content = [['row_id', 'Title'], ['1', 'visible']];
    const chat = [{}, message(frame(snapshot))];
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'visible')]);
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'visible', 'updated')]);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'updated')]);
});

test('V2 accepts hidden display headers on short snapshots and respects the host DDL slot fallback', async () => {
    const snapshot = sheet();
    snapshot.sourceData.ddl = 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nmemo TEXT,\nlabel TEXT -- Title\n);';
    snapshot.content = [['row_id', 'Title'], ['1', 'A']];
    const chat = [{}, message(frame(snapshot))];
    for (const hidden of ['Title', 'memo', 'label']) {
        snapshot.sourceData.hiddenPhysicalColumns = [hidden];
        assert.deepEqual(await readCurrentShujukuV2Cells(chat), []);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /column is missing/);
    }
    assert.equal(chat[1].TavernDB_ACU_IsolatedData.a.storageFrame.logEntries.length, 0);
});

test('V2 closes the SQLite database when SQL or a later checkpoint fails', async t => {
    const SQL = await initSqlJs();
    const close = t.mock.method(SQL.Database.prototype, 'close');
    const sql = statement => ({ kind: 'sql_batch', statements: [statement] });
    const update = sql("UPDATE notes SET label = 'pending'");
    const invalidCheckpoint = { ...frame(null), perSheetCheckpoints: { [sheetKey]: {} } };
    const failures = [
        [[message(frame(sheet(), entry(1, update, sql('UPDATE notes SET absent = 1'))))], /no such column/],
        [[message(frame(sheet(), entry(1, update))), message(invalidCheckpoint)], /checkpoint is invalid/],
    ];
    for (const [chat, error] of failures) {
        const before = structuredClone(chat);
        const count = close.mock.callCount();
        await assert.rejects(readCurrentShujukuV2Cells(chat), error);
        assert.deepEqual(chat, before);
        assert.equal(close.mock.callCount(), count + 1);
    }
});

test('V2 flushes pending SQL before checkpoints and closes each database once', async t => {
    const SQL = await initSqlJs();
    const close = t.mock.method(SQL.Database.prototype, 'close');
    const update = value => ({ kind: 'sql_batch', statements: ['UPDATE notes SET memo = ?'], params: [[value]] });
    const root = frame(sheet(), entry(1, update('old')), entry(2, update('new')));
    root.perSheetCheckpoints = {
        [sheetKey]: {
            kind: 'sheet_full', sheetKey, data: sheet('rebased'),
            timeline: { kind: 'sheet_rebase', afterSeq: 1 },
        },
    };
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), [cell('label', 'rebased'), cell('memo', 'new')]);
    assert.equal(close.mock.callCount(), 3); // Two SQL batches and the final projection.
});

test('V2 requires an independent full root for each isolation on read and append', async () => {
    const target = message(frame(sheet()));
    target.TavernDB_ACU_IsolatedData.b = { storageFrame: frame(null, entry(1)) };
    const chat = [{}, target];
    const before = structuredClone(chat);
    await assert.rejects(readCurrentShujukuV2Cells(chat), /full-checkpoint replay root: b/);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'X', 'b')]), /unavailable: b/);
    assert.deepEqual(chat, before);
});

test('V2 collects all isolations from a serialized message in one pass', async () => {
    const slots = { a: { storageFrame: frame(sheet()) }, b: { storageFrame: frame(sheet('X')) } };
    let reads = 0;
    const chat = [{}, { is_user: false, get TavernDB_ACU_IsolatedData() {
        reads += 1;
        return JSON.stringify(slots);
    } }];
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'A'), cell('memo', 'B'), cell('label', 'X', 'b'), cell('memo', 'B', 'b'),
    ]);
    assert.equal(reads, 1);
});

test('Late-V1 validates seed rows without projecting them as stored cells', async () => {
    const snapshot = sheet();
    snapshot.seedRows = [['2', 'seed', 'row']];
    const state = { [sheetKey]: snapshot };
    assert.deepEqual(await projectLateV1ShujukuCells(state, 'a'), [cell('label', 'A'), cell('memo', 'B')]);
    snapshot.seedRows[0][0] = null;
    await assert.rejects(projectLateV1ShujukuCells(state, 'a'), /seedRows requires a business value/);
});

function timelineEvent(ordinal, kind, afterSeq, data = sheet()) {
    return {
        ordinal,
        checkpoint: {
            kind: 'sheet_full', sheetKey, data, reason: 'schema_change',
            timeline: { kind, afterSeq, activateAtMessageIndex: 0 },
        },
    };
}

function namedSheet(uid, name, tableAliases = []) {
    const data = sheet();
    data.uid = uid;
    data.name = name;
    data.sourceData.tableAliases = tableAliases;
    return data;
}

function keyedEvent(ordinal, kind, data, afterSeq = 0) {
    const event = timelineEvent(ordinal, kind, afterSeq, data);
    event.checkpoint.sheetKey = data.uid;
    return event;
}

for (const [kind, current] of [
    ['same name', namedSheet('sheet_current', '  ＬＯＧ ')],
    ['renamed table', namedSheet('sheet_current', 'Journal', [' log '])],
]) {
    test(`V2 hides both historical keys without affecting another sheet (${kind})`, async () => {
        const root = frame(sheet());
        root.checkpoint.data.sheet_current = current;
        root.checkpoint.data.sheet_other = namedSheet('sheet_other', 'Other');
        const hide = keyedEvent(0, 'sheet_hide', current);
        if (kind === 'same name') root.perSheetCheckpoints = { sheet_current: hide.checkpoint };
        else root.sheetTimelineEvents = [hide];
        const chat = [{}, message(root)];
        const before = structuredClone(chat);
        const cells = await readCurrentShujukuV2Cells(chat);
        assert.deepEqual(cells.map(item => item.sheetKey), ['sheet_other', 'sheet_other']);
        for (const key of [sheetKey, 'sheet_current']) {
            const stale = change('label', 'A', 'X');
            stale.locator.sheetKey = key;
            await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [stale]), /not active/);
        }
        assert.deepEqual(chat, before);
    });
}

test('V2 redirects an unambiguous hide and reveal to the existing key, including later log entries', async () => {
    const other = namedSheet('sheet_current', 'New name', ['Log']);
    const root = frame(sheet(), entry(1, { kind: 'row_upsert', sheetKey: other.uid, rowId: '1', cells: ['1', 'new', 'B'] }));
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', other), keyedEvent(1, 'sheet_reveal', other)];
    const chat = [{}, message(root)];
    const before = structuredClone(root);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'new'), cell('memo', 'B')]);
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'new', 'saved')]);
    const saved = chat[1].TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.deepEqual(saved.sheetTimelineEvents, before.sheetTimelineEvents);
    assert.deepEqual(saved.logEntries[0], before.logEntries[0]);
    assert.equal(saved.logEntries[1].operations[0].sheetKey, sheetKey);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'saved'), cell('memo', 'B')]);
});

test('V2 binds a replacement to the only matching table and checks pending events against that key', async () => {
    const other = namedSheet('sheet_current', 'Other', ['Log']);
    other.content[1][1] = 'replacement';
    const root = frame(sheet(), entry(1, { kind: 'sheet_replace', sheetKey: other.uid, sheet: other }));
    const chat = [{}, message(root)];
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'replacement'), cell('memo', 'B')]);
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_rebase', other, 2)];
    const before = structuredClone(chat);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'replacement', 'x')]), /timeline/);
    assert.deepEqual(chat, before);
});

test('V2 keeps prior names across schema changes and hides by the old name under another key', async () => {
    const root = frame(sheet());
    root.sheetTimelineEvents = [
        keyedEvent(0, 'sheet_rebase', namedSheet(sheetKey, 'New name')),
        keyedEvent(1, 'sheet_hide', namedSheet('sheet_other', 'Log')),
    ];
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), []);
});

test('a pending multi-key hide does not prevent an append to an unrelated table', async () => {
    const current = namedSheet('sheet_current', 'Journal', ['Log']);
    const root = frame(sheet());
    root.checkpoint.data.sheet_current = current;
    root.checkpoint.data.sheet_other = namedSheet('sheet_other', 'Other');
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', current, 1)];
    const chat = [{}, message(root)];
    const update = change('label', 'A', 'safe');
    update.locator.sheetKey = 'sheet_other';
    await applyCurrentShujukuV2CellChanges(chat, [update]);
    const cells = await readCurrentShujukuV2Cells(chat);
    assert.deepEqual(cells.map(item => [item.sheetKey, item.originalText]), [['sheet_other', 'safe'], ['sheet_other', 'B']]);
});

test('V2 rejects a bulk replacement that brings a redirected key back into the active state', async () => {
    const other = namedSheet('sheet_current', 'New name', ['Log']);
    const root = frame(sheet(), entry(1, { kind: 'data_replace', data: { [other.uid]: other } }));
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_rebase', other)];
    const chat = [{}, message(root)];
    const before = structuredClone(chat);
    await assert.rejects(readCurrentShujukuV2Cells(chat), /表身份/);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /表身份/);
    assert.deepEqual(chat, before);
});

test('V2 ignores sheet key and own UID aliases when matching a hide', async () => {
    const root = frame(namedSheet('shared', 'Log', ['shared', 'sheet_link']));
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', namedSheet('sheet_other', 'Other', ['shared', 'sheet_link']))];
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), [cell('label', 'A'), cell('memo', 'B')]);
});

test('ambiguous active identities never reach V1/V2 projection or a V2 append', async () => {
    const current = namedSheet('sheet_current', 'Other', ['Log']);
    const root = frame(sheet());
    root.checkpoint.data.sheet_current = current;
    const hidden = structuredClone(root);
    hidden.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', current), keyedEvent(1, 'sheet_reveal', current)];
    const transitive = structuredClone(root);
    transitive.checkpoint.data.sheet_third = namedSheet('sheet_third', 'Third', ['Other']);
    transitive.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', sheet())];
    const updated = frame(sheet(), entry(1, { kind: 'meta_update', sheetKey, meta: { sourceData: { tableAliases: ['Other'] } } }));
    updated.checkpoint.data.sheet_current = namedSheet('sheet_current', 'Other');
    await assert.rejects(projectLateV1ShujukuCells(root.checkpoint.data, 'a'), /表身份/);
    for (const data of [root, hidden, transitive, updated]) {
        const chat = [{}, message(data)];
        const before = structuredClone(chat);
        await assert.rejects(readCurrentShujukuV2Cells(chat), /表身份/);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'X')]), /表身份/);
        assert.deepEqual(chat, before);
    }
});

test('V2 orders repeated sheet events by afterSeq then ordinal across SQL, hide and reveal', async () => {
    const root = frame(sheet(), entry(1, { kind: 'sql_batch', statements: ["UPDATE notes SET label = 'old'"] }),
        entry(2, { kind: 'sql_batch', statements: ["UPDATE notes SET memo = 'latest'"] }));
    root.sheetTimelineEvents = [
        timelineEvent(2, 'sheet_reveal', 1, sheet('new')),
        timelineEvent(1, 'sheet_hide', 1),
    ];
    const chat = [{}, message(root)];
    const before = structuredClone(chat);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'new'), cell('memo', 'latest')]);
    assert.deepEqual(chat, before);
    root.sheetTimelineEvents.unshift(timelineEvent(0, 'sheet_hide', 2));
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), []);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'old', 'x')]), /not active/);
    assert.equal(root.logEntries.length, 2);
});

test('V2 normalizes legacy timeline barriers before same-seq events and appends without changing history', async () => {
    const root = frame(sheet(), { ...entry(1), createdAt: 2 });
    const hide = timelineEvent(0, 'sheet_hide', 2).checkpoint;
    root.perSheetCheckpoints = { [sheetKey]: { ...hide, createdAt: 3 } };
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_reveal', 1, sheet('revealed'))];
    const chat = [{}, message(root)];
    const before = structuredClone(root);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'revealed'), cell('memo', 'B')]);
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'revealed', 'updated')]);
    const saved = chat[1].TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.deepEqual(saved.perSheetCheckpoints, before.perSheetCheckpoints);
    assert.deepEqual(saved.sheetTimelineEvents, before.sheetTimelineEvents);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'updated'), cell('memo', 'B')]);
});

test('V2 schema timeline retains prior rows by header and merges checkpoint rows by row_id', async () => {
    const previous = sheet();
    previous.content.push(['2', 'keep', 'keep too']);
    const next = sheet();
    next.content = [['row_id', 'memo', 'label'], ['1', 'new memo', 'new label']];
    const root = frame(previous);
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_rebase', 0, next)];
    const chat = [{}, message(root)];
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('memo', 'new memo'), cell('label', 'new label'),
        cell('memo', 'keep too', 'a', '2'), cell('label', 'keep', 'a', '2'),
    ]);
    next.content.pop();
    assert.deepEqual((await readCurrentShujukuV2Cells(chat)).slice(0, 2), [cell('memo', 'B'), cell('label', 'A')]);
    next.content[0].pop();
    await assert.rejects(readCurrentShujukuV2Cells(chat), /column reuse/);
});

test('V2 rejects malformed frame events before scanning or appending to a stale snapshot', async () => {
    const valid = timelineEvent(0, 'sheet_hide', 0);
    for (const badEvents of [
        {}, [null], [valid, valid], [{ ...valid, ordinal: -1 }], [{ ...valid, ordinal: 0.2 }],
        [{ ordinal: 0 }], [{ ordinal: 0, checkpoint: { ...valid.checkpoint, timeline: undefined } }],
        [timelineEvent(0, 'invalid', 0)], [timelineEvent(1, 'sheet_reveal', -1)],
        [{ ordinal: 0, checkpoint: { ...valid.checkpoint, timeline: { ...valid.checkpoint.timeline, activateAtMessageIndex: -1 } } }],
    ]) {
        const chat = [{}, message({ ...frame(sheet()), sheetTimelineEvents: badEvents })];
        const before = structuredClone(chat);
        await assert.rejects(readCurrentShujukuV2Cells(chat), /timeline|checkpoint/i);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /timeline|checkpoint/i);
        assert.deepEqual(chat, before);
    }
});

test('V2 reads a late introduction but refuses an append that would precede it', async () => {
    const root = frame(sheet());
    root.checkpoint.data = {};
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_introduction', 1)];
    const chat = [{}, message(root)];
    const before = structuredClone(chat);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'A'), cell('memo', 'B')]);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /timeline/);
    assert.deepEqual(chat, before);
});

test('V2 does not skip malformed timeline-only evidence after a valid root', async () => {
    const chat = [{}, message(frame(sheet())), message({ sheetTimelineEvents: [timelineEvent(0, 'sheet_hide', 0)] })];
    await assert.rejects(readCurrentShujukuV2Cells(chat), /frame is unsupported/);
});

test('V2 appends to a headless frame using the last revision in the same isolation', async () => {
    const tail = frame(null);
    delete tail.headRevision;
    const chat = [
        { chat_metadata: {} }, message(frame(sheet())), message({ ...frame(null), headRevision: 'next' }),
        message({ ...frame(sheet()), headRevision: 'unrelated' }, 'b'), message(tail),
    ];
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]);
    const saved = chat.at(-1).TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.equal(saved.logEntries[0].parentRevision, 'next');
    assert.equal(saved.logEntries[0].baseRevision, 'next');
    assert.equal(saved.logEntries[0].seq, 1);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'x'), cell('memo', 'B'), cell('label', 'A', 'b'), cell('memo', 'B', 'b'),
    ]);
});

test('V2 refuses a broken latest full checkpoint instead of falling back to stale rows', async () => {
    const broken = frame(null);
    broken.checkpoint = { kind: 'full', data: null };
    const chat = [{ chat_metadata: {} }, message(frame(sheet())), message(broken)];
    const before = structuredClone(chat);
    await assert.rejects(readCurrentShujukuV2Cells(chat), /checkpoint/);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /checkpoint/);
    assert.deepEqual(chat, before);
    chat.push(message(frame(sheet('fresh'))));
    assert.equal((await readCurrentShujukuV2Cells(chat))[0].originalText, 'fresh');
});

test('V2 never edits a full snapshot superseded by a private transition cutoff', async () => {
    for (const [key, kind] of [
        ['compatTransitionCheckpoint', 'compat_replay_transition'],
        ['spv79TransitionCheckpoint', 'spv79_duplicate_row_id_transition'],
    ]) {
        const chat = [{ chat_metadata: {} }, message(frame(sheet())), message(frame(sheet()))];
        chat[1].TavernDB_ACU_IsolatedData.a[key] = {
            version: 1, kind, createdAt: 10, tolerances: [],
            cutoff: { messageIndex: 1, seq: 0, operationIndex: -1 },
            data: { [sheetKey]: sheet('private') },
        };
        const before = structuredClone(chat);
        await assert.rejects(readCurrentShujukuV2Cells(chat), /transition checkpoint/);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /transition checkpoint/);
        assert.deepEqual(chat, before);
        chat.push(message(frame(sheet('new full'))));
        assert.equal((await readCurrentShujukuV2Cells(chat))[0].originalText, 'new full');
    }
});

test('V2 retains the prior isolation head across a new full root with no revision', async () => {
    const chat = [
        { chat_metadata: {} }, message(frame(sheet(), entry(1, { kind: 'unsupported' }))),
        message({ ...frame(sheet('fresh')), headRevision: null }),
    ];
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'fresh', 'x')]);
    const saved = chat.at(-1).TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.equal(saved.logEntries[0].parentRevision, 'prior');
    assert.equal((await readCurrentShujukuV2Cells(chat))[0].originalText, 'x');
});

test('V2 does not use a non-string revision as the parent of an appended log', async () => {
    const chat = [{ chat_metadata: {} }, message({ ...frame(sheet()), headRevision: 123 })];
    const before = structuredClone(chat);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /revision/);
    assert.deepEqual(chat, before);
});
