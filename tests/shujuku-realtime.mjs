import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog, getShareableRuntimeEvents } from '../src/aiRewrite/debug.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { getAppContext } from '../src/host/appContext.js';
import { markProcessorsDirty } from '../src/rules/state.js';
import { clearPendingShujukuRewrite, markLatestMessageShujukuRewritePending } from '../src/shujuku/realtime.js';
import { installGlobals } from './helpers/globals.mjs';
import { deferred } from './helpers/async.mjs';
import { installChatChangeEvents, installFakeHost, makeSettings } from './helpers/host.mjs';
import { loadReplaySql, sheet, sheetKey } from './helpers/shujuku.mjs';

const programRule = {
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

function makeFrame(headRevision, entries = []) {
    return { version: 2, headRevision, logEntries: entries };
}

function makeEntry(targetMessageIndex, parentRevision, commitRevision, operations) {
    return { targetMessageIndex, parentRevision, commitRevision, operations };
}

function makeRowUpsert(sheetKey, rowId, cells) {
    return { kind: 'row_upsert', sheetKey, rowId, cells };
}

function makeMessage(isolationKey, frame) {
    return {
        is_user: false,
        mes: 'reply',
        TavernDB_ACU_Identity: isolationKey,
        TavernDB_ACU_IsolatedData: { [isolationKey]: { storageFrame: frame } },
    };
}

function makeTable(rows) {
    return {
        sheet1: {
            name: 'Sheet One',
            content: [['row_id', 'content'], ...rows.map((row) => [...row])],
            sourceData: { hiddenPhysicalColumns: [] },
        },
    };
}

function initialFrame(targetIndex, rowId, value) {
    return makeFrame('r1', [
        makeEntry(targetIndex, null, 'r1', [makeRowUpsert('sheet1', rowId, [rowId, value])]),
    ]);
}

function appendFrameEntry(frame, targetIndex, rowId, value, revision) {
    frame.logEntries.push(makeEntry(
        targetIndex,
        frame.headRevision,
        revision,
        [makeRowUpsert('sheet1', rowId, [rowId, value])],
    ));
    frame.headRevision = revision;
}

function setup({ rows, message, updateRow, rule = programRule }) {
    clearPendingShujukuRewrite();
    clearAiRewriteDebugLog();
    markProcessorsDirty();
    const settings = makeSettings({
        shujukuAutoProgramRewriteEnabled: true,
        rules: [rule],
    });
    const table = makeTable([...rows]);
    const chat = [message];
    const { host, restore: restoreHost } = installFakeHost({ chat, settings, chatId: 'fixture-chat' });
    const callbacks = [];
    const calls = [];
    const api = {
        exportTableAsJson: () => table,
        updateRow: async (payload) => {
            calls.push(payload);
            return updateRow ? updateRow(payload, calls.length, table) : true;
        },
        registerTableUpdateCallback(callback) {
            callbacks[0] = callback;
        },
    };
    const restoreWindow = installGlobals({ window: { AutoCardUpdaterAPI: api } });
    return {
        chat,
        host,
        table,
        callbacks,
        calls,
        restore() {
            clearPendingShujukuRewrite();
            markProcessorsDirty();
            restoreWindow();
            restoreHost();
        },
    };
}

function findCheckEvent(result) {
    return getAiRewriteRuntimeLog().find((event) => (
        event.stage === 'shujuku-program-check' && event.details.result === result
    ));
}

function pinIsolation(key) {
    getAppContext().extension_settings.__userscripts = {
        shujuku_v120__userscript_settings_v1: {
            shujuku_v120_globalMeta_v1: JSON.stringify({ activeIsolationCode: key }),
        },
    };
}

function useHistoryContext(isolationKey = '') {
    const context = { version: 1, chatId: 'fixture-chat', characterId: 0, groupId: null, isolationKey };
    window.AutoCardUpdaterAPI.getTableHistoryContext = () => ({ ...context });
    return context;
}

test('2.2.2 uses the public default slot and ignores runtime-only notifications without consuming the pending reply', async t => {
    const message = makeMessage('', null);
    delete message.TavernDB_ACU_Identity;
    const ctx = setup({ rows: [['row1', '极其认真']], message });
    t.after(ctx.restore);
    pinIsolation('stale');
    useHistoryContext();
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    message.TavernDB_ACU_IsolatedData[''].storageFrame = initialFrame(0, 'row1', '极其认真');
    ctx.callbacks[0](ctx.table, { persisted: false });
    await settle();
    assert.deepEqual(ctx.calls, []);
    ctx.callbacks[0](ctx.table, { persisted: true });
    await settle();
    assert.deepEqual(ctx.calls.map(call => call.data), [{ content: '严肃认真' }]);
});

test('persisted SQL fill rewrites only changed visible cells verified against the live export', async t => {
    await loadReplaySql();
    const data = sheet('极其旧');
    data.content.push(['2', '极其不变', '极其旧'], ['3', '极其旧', '旧']);
    const frame = makeFrame('r0');
    frame.checkpoint = { kind: 'full', data: { [sheetKey]: data } };
    const message = makeMessage('', frame);
    const ctx = setup({ rows: [], message });
    t.after(ctx.restore);
    useHistoryContext();
    const live = structuredClone(data);
    ctx.table[sheetKey] = live;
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
    ctx.callbacks[0](ctx.table, { persisted: true });
    await settle();
    assert.deepEqual(ctx.calls, [
        { tableName: 'Log', rowIndex: 1, data: { memo: '严肃新' }, skipNotify: true },
        { tableName: 'Log', rowIndex: 3, data: { label: '严肃新增' }, skipNotify: true },
    ]);
    assert.equal(message.TavernDB_ACU_IsolatedData, history);
});

test('a newer revision arriving during SQL replay cannot inherit the older write', async t => {
    await loadReplaySql();
    const frame = makeFrame('r0');
    frame.checkpoint = { kind: 'full', data: { [sheetKey]: sheet() } };
    const ctx = setup({ rows: [], message: makeMessage('', frame) });
    t.after(ctx.restore);
    ctx.table[sheetKey] = sheet('极其新');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    frame.logEntries.push({ seq: 1, changedSheetKeys: [sheetKey], ...makeEntry(0, 'r0', 'r1', [
        { kind: 'sql_sheet_batch', sheetKey, statements: ["UPDATE notes SET label = '极其新'"] },
    ]) });
    frame.headRevision = 'r1';
    ctx.callbacks[0]();
    frame.headRevision = 'newer';
    await settle();
    assert.deepEqual(ctx.calls, []);
});

test('zero-layer logical exports never feed ordinary table CRUD, including activation while waiting', async t => {
    const message = makeMessage('iso', null);
    const ctx = setup({ rows: [['row1', '极其认真']], message });
    t.after(ctx.restore);
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    message._acu_zero_layer_v1 = { schemaVersion: 1, enabled: true, activationMessageCount: 1 };
    message.TavernDB_ACU_IsolatedData.iso.storageFrame = initialFrame(0, 'row1', '极其认真');
    ctx.callbacks[0]();
    await settle();
    assert.deepEqual(ctx.calls, []);
    assert.equal(markLatestMessageShujukuRewritePending(0), false);
});

test('a replaced frame before dispatch cannot reuse an identical exported value', async t => {
    const message = makeMessage('iso', null);
    const ctx = setup({ rows: [['row1', '极其认真']], message });
    t.after(ctx.restore);
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const slot = message.TavernDB_ACU_IsolatedData.iso;
    slot.storageFrame = initialFrame(0, 'row1', '极其认真');
    ctx.callbacks[0]();
    slot.storageFrame = makeFrame('replacement');
    await settle();
    assert.deepEqual(ctx.calls, []);
});

test('an unavailable or invalid history API cannot fall back to a guessed isolation', t => {
    const ctx = setup({ rows: [], message: makeMessage('iso', null) });
    t.after(ctx.restore);
    for (const value of [null, {}, { version: 1, chatId: 'other', isolationKey: 'iso' }, { version: 2, chatId: 'fixture-chat', isolationKey: '' }]) {
        window.AutoCardUpdaterAPI.getTableHistoryContext = () => value;
        assert.equal(markLatestMessageShujukuRewritePending(0), false);
    }
    window.AutoCardUpdaterAPI.getTableHistoryContext = () => { throw new Error('loading'); };
    assert.equal(markLatestMessageShujukuRewritePending(0), false);
});

for (const changed of ['chatId', 'characterId', 'groupId', 'isolationKey', 'swipe_id']) {
    test(`a change to ${changed} invalidates the pending source even if the same message object is reused`, async t => {
        const message = { ...makeMessage('iso', null), swipe_id: 0 };
        const ctx = setup({ rows: [['row1', '极其认真']], message });
        t.after(ctx.restore);
        const context = useHistoryContext('iso');
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        if (changed === 'swipe_id') message.swipe_id = 1;
        else context[changed] = 'different';
        message.TavernDB_ACU_IsolatedData.iso.storageFrame = initialFrame(0, 'row1', '极其认真');
        ctx.callbacks[0](ctx.table, { persisted: true });
        await settle();
        assert.deepEqual(ctx.calls, []);
    });
}

test('row, column and cell locks use zero-based data positions, skip locked targets and stop on a new lock', async t => {
    const message = makeMessage('iso', null);
    const rows = ['a', 'b', 'c'].map(id => [id, '极其认真', '极其安静', '极其冷静']);
    const locks = { rows: [0], cols: [1], cells: ['1:2'] };
    const ctx = setup({ rows, message, updateRow() { locks.cells.push('2:0'); return true; } });
    t.after(ctx.restore);
    ctx.table.sheet1.content[0].push('level', 'note');
    window.AutoCardUpdaterAPI.getTableLockState = key => key === 'sheet1' ? locks : null;
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const entry = makeEntry(0, null, 'r1', rows.map(row => makeRowUpsert('sheet1', row[0], row)));
    message.TavernDB_ACU_IsolatedData.iso.storageFrame = makeFrame('r1', [entry]);
    ctx.callbacks[0]();
    await settle();
    assert.deepEqual(ctx.calls, [{ tableName: 'Sheet One', rowIndex: 2, data: { content: '严肃认真' }, skipNotify: true }]);
    assert.equal(findCheckEvent('partial').details.changedCount, 1);
});

async function submitTableChanges(ctx, operations) {
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const entry = makeEntry(0, null, 'r1', operations);
    entry.changedSheetKeys = [...new Set(operations.map(operation => operation.sheetKey))];
    ctx.chat[0].TavernDB_ACU_IsolatedData.iso.storageFrame = makeFrame('r1', [entry]);
    ctx.callbacks[0]();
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
        const ctx = setup({ rows, message: makeMessage('iso', null) });
        t.after(ctx.restore);
        let exports = 0, collectionReads = 0, replacementReads = 0, nameReads = 0;
        window.AutoCardUpdaterAPI.exportTableAsJson = () => { exports++; return ctx.table; };
        // Only the first export belongs to collection. Every dispatch needs a separate live check.
        observeRowIds(ctx.table.sheet1.content.slice(1), () => { if (exports === 1) collectionReads++; });
        const name = ctx.table.sheet1.name;
        Object.defineProperty(ctx.table.sheet1, 'name', { get() { if (exports === 1) nameReads++; return name; } });
        if (scenario === 'sheet_replace') {
            const sheet = makeTable(rows).sheet1;
            observeRowIds(sheet.content.slice(1), () => replacementReads++);
            await submitTableChanges(ctx, [{ kind: 'sheet_replace', sheetKey: 'sheet1', sheet }]);
            assert.ok(replacementReads > 0 && replacementReads <= 4 * size, 'replacement ID reads: ' + replacementReads);
        } else {
            await submitTableChanges(ctx, rows.map(row => makeRowUpsert('sheet1', row[0], row)));
        }
        const event = matches ? getAiRewriteRuntimeLog().find(event => event.stage === 'shujuku-program-commit')
            : findCheckEvent('no-changes');
        assert.equal(event.details.targetCount, size);
        assert.equal(ctx.calls.length, matches ? size : 0);
        assert.equal(exports, 1 + ctx.calls.length);
        assert.ok(collectionReads > 0 && collectionReads <= 2 * size, 'exported ID reads: ' + collectionReads);
        assert.ok(nameReads > 0 && nameReads <= 4, 'collection table name reads: ' + nameReads);
    });
}

for (const conflict of ['duplicate export ID', 'duplicate replacement ID', 'duplicate table name']) {
    test(`realtime collection rejects ambiguous targets (${conflict})`, async t => {
        const rows = [['a', '极其认真'], ['b', '极其安静']];
        const ctx = setup({ rows, message: makeMessage('iso', null) });
        t.after(ctx.restore);
        const sheet = makeTable(rows).sheet1;
        if (conflict === 'duplicate export ID') ctx.table.sheet1.content.push([...rows[0]], [...rows[0]]);
        if (conflict === 'duplicate replacement ID') sheet.content.push([...rows[0]]);
        if (conflict === 'duplicate table name') ctx.table.sheet2 = makeTable(rows).sheet1;
        await submitTableChanges(ctx, [{ kind: 'sheet_replace', sheetKey: 'sheet1', sheet }]);
        assert.deepEqual(ctx.calls.map(call => call.rowIndex), conflict === 'duplicate export ID' ? [2] : []);
    });
}

test('one write per sheet and row preserves first-seen order and batches all changed columns', async t => {
    const rows = [['a', '极其认真', '极其安静'], ['b', '极其冷静', 'unchanged']];
    const ctx = setup({ rows, message: makeMessage('iso', null) });
    t.after(ctx.restore);
    ctx.table.sheet1.content[0].push('note');
    ctx.table.sheet2 = { ...makeTable([['a', '极其专注']]).sheet1, name: 'Sheet Two' };
    await submitTableChanges(ctx, [
        makeRowUpsert('sheet1', 'b', rows[1]),
        makeRowUpsert('sheet2', 'a', ['a', '极其专注']),
        makeRowUpsert('sheet1', 'a', rows[0]),
    ]);
    assert.deepEqual(ctx.calls, [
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
        const ctx = setup({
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
        t.after(ctx.restore);
        await submitTableChanges(ctx, rows.map(row => makeRowUpsert('sheet1', row[0], row)));
        assert.deepEqual(ctx.calls.map(call => call.rowIndex), change === 'row moved' ? [1, 3] : [1]);
        if (change !== 'row moved') assert.equal(findCheckEvent('partial').details.changedCount, 1);
    });
}

for (const hasHistory of [true, false]) {
    test(`a null revision can start a new log only when the registered frame was empty (history=${hasHistory})`, async t => {
        const frame = makeFrame(null, hasHistory ? [makeEntry(0, null, null, [])] : []);
        const ctx = setup({ rows: [['row1', '极其认真']], message: makeMessage('iso', frame) });
        t.after(ctx.restore);
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(frame, 0, 'row1', '极其认真', 'r1');
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, hasHistory ? 0 : 1);
    });
}

for (const latest of [true, false]) {
    test(`a changed isolation cannot turn existing history into new work (latest=${latest})`, async t => {
        const message = makeMessage('iso-a', null);
        message.TavernDB_ACU_IsolatedData['iso-b'] = { storageFrame: initialFrame(0, 'row1', '极其认真') };
        const ctx = setup({ rows: [['row1', '极其认真']], message });
        t.after(ctx.restore);
        pinIsolation('iso-a');
        if (!latest) ctx.chat.push(makeMessage('iso-a', null));
        assert.equal(markLatestMessageShujukuRewritePending(ctx.chat.length - 1), true);
        message.TavernDB_ACU_Identity = 'iso-b';
        ctx.callbacks[0]();
        await settle();
        assert.deepEqual(ctx.calls, []);
        message.TavernDB_ACU_Identity = 'iso-a';
        message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = initialFrame(0, 'row1', '极其认真');
        ctx.callbacks[0]();
        await settle();
        assert.deepEqual(ctx.calls, []);
    });
}

for (const [state, parent] of [
    ['empty', 'r1'], ['empty', 'stale'], ['absent', 'r1'], ['absent', 'stale'], ['absent', null],
    ['unbound', 'stale'], ['unbound', 'r1'],
]) {
    test(`a reply with an ${state} frame checks the prior isolation head (parent=${parent})`, async t => {
        const prior = makeMessage('iso', initialFrame(0, 'other', 'prior'));
        const ctx = setup({ rows: [['row1', '极其认真']], message: prior });
        t.after(ctx.restore);
        useHistoryContext('iso');
        const frame = makeFrame(null);
        const reply = makeMessage('iso', state === 'empty' ? frame : null);
        if (state === 'unbound') {
            prior.TavernDB_ACU_Identity = 'other';
            delete reply.TavernDB_ACU_Identity;
        }
        ctx.chat.push(reply);
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        appendFrameEntry(frame, 1, 'row1', '极其认真', 'r2');
        frame.logEntries[0].parentRevision = parent;
        reply.TavernDB_ACU_Identity = 'iso';
        reply.TavernDB_ACU_IsolatedData.iso.storageFrame = frame;
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, parent === 'r1' ? 1 : 0);
    });
}

for (const [checkpoint, parent, writes] of [
    ['none', 'unknown', 0], ['same', 'checkpoint:init', 1],
    ['earlier', 'checkpoint:init', 1], ['earlier', 'stale', 0],
]) {
    test(`first fill checks a newly created checkpoint (root=${checkpoint}, parent=${parent})`, async t => {
        const root = makeMessage('iso', null);
        const ctx = setup({ rows: [['a', '极其认真']], message: root });
        t.after(ctx.restore);
        const reply = makeMessage('iso', null);
        ctx.chat.push(reply);
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        const frame = makeFrame('checkpoint:init');
        frame.checkpoint = { kind: 'full', data: makeTable([]) };
        if (checkpoint === 'earlier') root.TavernDB_ACU_IsolatedData.iso.storageFrame = frame;
        const fill = checkpoint === 'same' ? frame : makeFrame(parent);
        appendFrameEntry(fill, 1, 'a', '极其认真', 'r1');
        reply.TavernDB_ACU_IsolatedData.iso.storageFrame = fill;
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, writes);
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
        const ctx = setup({
            rows, message: root,
            updateRow(_payload, count) {
                if (count === 1 && betweenRows) beginCatchUp();
                return true;
            },
        });
        t.after(ctx.restore);
        useHistoryContext('iso');
        const frame = makeFrame('r1');
        ctx.chat.push(makeMessage('iso', frame));
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        frame.logEntries.push(makeEntry(1, 'r1', 'r2', rows.map(row => makeRowUpsert('sheet1', row[0], row))));
        frame.headRevision = 'r2';
        ctx.callbacks[0](ctx.table, { persisted: true });
        if (!betweenRows) beginCatchUp();
        await settle();
        assert.deepEqual(ctx.calls.map(call => call.rowIndex), expected);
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

test('a pinned isolation excludes new entries from a different isolation with identical row data', async t => {
    const message = makeMessage('iso-b', null);
    const ctx = setup({ rows: [['row1', '极其认真']], message });
    t.after(ctx.restore);
    pinIsolation('iso-a');
    ctx.chat.push(makeMessage('iso-a', null));
    assert.equal(markLatestMessageShujukuRewritePending(1), true);
    message.TavernDB_ACU_IsolatedData['iso-b'].storageFrame = initialFrame(0, 'row1', '极其认真');
    ctx.callbacks[0]();
    await settle();
    assert.deepEqual(ctx.calls, []);
    ctx.chat[1].TavernDB_ACU_IsolatedData['iso-a'].storageFrame = initialFrame(1, 'row1', '极其认真');
    ctx.callbacks[0]();
    await settle();
    assert.equal(ctx.calls.length, 1);
});

test('the first assignment to the pinned isolation uses its previous log boundary', async t => {
    const frame = initialFrame(0, 'row1', '极其认真');
    const message = makeMessage('iso-a', frame);
    delete message.TavernDB_ACU_Identity;
    const ctx = setup({ rows: [['row1', '极其认真'], ['row2', '极其安静']], message });
    t.after(ctx.restore);
    pinIsolation('iso-a');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    message.TavernDB_ACU_Identity = 'iso-a';
    appendFrameEntry(frame, 0, 'row2', '极其安静', 'r2');
    ctx.callbacks[0]();
    await settle();
    assert.deepEqual(ctx.calls.map(call => call.rowIndex), [2]);
});

test('a supported Late-V1 migration can replace messages and create a checkpoint in the pinned isolation', async t => {
    const message = makeMessage('iso-a', null);
    message.TavernDB_ACU_IsolatedData['iso-a'] = {
        _acu_storage_mode: 'checkpoint', _acu_storage_version: 1, independentData: { sheet_test: {} },
    };
    const ctx = setup({ rows: [['row1', '极其认真']], message });
    t.after(ctx.restore);
    pinIsolation('iso-a');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const migrated = makeFrame('checkpoint:migration');
    appendFrameEntry(migrated, 0, 'row1', '极其认真', 'r1');
    ctx.chat[0] = makeMessage('iso-a', migrated);
    ctx.callbacks[0]();
    await settle();
    assert.equal(ctx.calls.length, 1);
    assert.deepEqual(ctx.calls[0].data, { content: '严肃认真' });
});

for (const [hidden, ddl] of [
    [' CONTENT ', ''],
    ['MEMO', 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nmemo TEXT, -- content\ntag TEXT\n);'],
]) {
    test(`the hidden column ${hidden} is excluded without dropping visible siblings`, async t => {
        const message = makeMessage('iso-a', null);
        const ctx = setup({ rows: [['row1', '极其认真', '极其安静']], message });
        t.after(ctx.restore);
        ctx.table.sheet1.content[0].push('tag');
        ctx.table.sheet1.sourceData = { hiddenPhysicalColumns: [hidden], ddl };
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        const row = makeRowUpsert('sheet1', 'row1', ['row1', '极其认真', '极其安静']);
        message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = makeFrame('r1', [makeEntry(0, null, 'r1', [row])]);
        ctx.callbacks[0]();
        await settle();
        assert.deepEqual(ctx.calls.map(call => call.data), [{ tag: '严肃安静' }]);
    });
}

test('reordered columns protect both the hidden physical slot and its display label', async t => {
    const message = makeMessage('iso-a', null);
    const row = ['row1', '极其认真', '极其安静', '极其冷静'];
    const ctx = setup({ rows: [row], message });
    t.after(ctx.restore);
    ctx.table.sheet1.content[0] = ['row_id', 'memo', 'Title', 'tag'];
    ctx.table.sheet1.sourceData = {
        hiddenPhysicalColumns: ['LABEL'],
        ddl: 'CREATE TABLE notes (\nrow_id INTEGER PRIMARY KEY,\nlabel TEXT, -- Title\nmemo TEXT,\ntag TEXT\n);',
    };
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const entry = makeEntry(0, null, 'r1', [makeRowUpsert('sheet1', row[0], row)]);
    message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = makeFrame('r1', [entry]);
    ctx.callbacks[0]();
    await settle();
    assert.deepEqual(ctx.calls.map(call => call.data), [{ tag: '严肃冷静' }]);
});

for (const reason of ['source isolation', 'hidden column']) {
    test(`a changed ${reason} on a prior message stops the next row after a successful write`, async t => {
        const message = makeMessage('iso-a', null);
        const rows = [['row1', '极其认真'], ['row2', '极其安静']];
        const ctx = setup({ rows, message, updateRow: (_payload, _count, table) => {
            if (reason === 'source isolation') message.TavernDB_ACU_Identity = 'iso-b';
            else table.sheet1.sourceData.hiddenPhysicalColumns = ['CONTENT'];
            return true;
        } });
        t.after(ctx.restore);
        ctx.chat.push(makeMessage('iso-a', null));
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        const operations = rows.map(row => makeRowUpsert('sheet1', row[0], row));
        message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = makeFrame('r1', [makeEntry(0, null, 'r1', operations)]);
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);
        assert.equal(findCheckEvent('partial').details.changedCount, 1);
    });
}

async function checkPendingFollowUp(firstFails) {
    const firstGate = deferred();
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const ctx = setup({
        rows: [['row1', '极其认真'], ['row2', '极其认真2']],
        message,
        updateRow: async (payload, count) => {
            if (count === 1) await firstGate.promise;
            return count !== 1 || !firstFails;
        },
    });
    try {
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);

        const nextMessage = makeMessage('iso-b', initialFrame(1, 'row2', '极其认真2'));
        ctx.chat.push(nextMessage);
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        appendFrameEntry(nextMessage.TavernDB_ACU_IsolatedData['iso-b'].storageFrame, 1, 'row2', '极其认真2', 'r2');
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);
        firstGate.resolve();

        await settle();
        assert.equal(ctx.calls.length, 2);
        assert.deepEqual(ctx.calls[1].data, { content: '严肃认真2' });
    } finally {
        firstGate.resolve();
        ctx.restore();
    }
}

test('a callback during an active rewrite drains the pending follow-up', () => checkPendingFollowUp(false));
test('failure of an old rewrite does not drop a newly armed callback', () => checkPendingFollowUp(true));

test('a failed row update keeps the rewrite armed for the next callback', async () => {
    const commits = () => getAiRewriteRuntimeLog().filter(event => event.stage === 'shujuku-program-commit');
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const ctx = setup({
        rows: [['row1', '极其认真']],
        message,
        updateRow: async (_payload, count) => {
            if (count === 1) throw new Error('fixture update failure');
            return true;
        },
    });
    try {
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');

        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);
        assert.equal(commits().length, 0);

        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 2);
        assert.deepEqual(ctx.calls[1], ctx.calls[0]);
        assert.equal(commits().length, 1);
    } finally {
        ctx.restore();
    }
});

test('a retry skips successful native rows even when updateRow appends a matching manual_crud revision', async t => {
    const frame = makeFrame('r1');
    const message = makeMessage('iso', frame);
    const rows = [['a', 'X1'], ['b', 'X2'], ['c', 'X3']];
    const rule = { ...programRule, subRules: [{ ...programRule.subRules[0], targets: ['X'], replacements: ['XX'] }] };
    const ctx = setup({
        rows, message, rule,
        updateRow({ rowIndex, data }, count, table) {
            if (count === 2) return false;
            const row = table.sheet1.content[rowIndex];
            row[1] = data.content;
            // skipNotify still persists a row_upsert.
            appendFrameEntry(frame, 0, row[0], row[1], 'saved-' + count);
            frame.logEntries.at(-1).source = 'manual_crud';
            return true;
        },
    });
    t.after(ctx.restore);
    useHistoryContext('iso');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    frame.logEntries.push(makeEntry(0, 'r1', 'r2', rows.map(row => makeRowUpsert('sheet1', row[0], row))));
    frame.headRevision = 'r2';
    ctx.callbacks[0]();
    await settle();
    assert.equal(findCheckEvent('partial').details.changedCount, 1);
    assert.equal(frame.headRevision, 'saved-1');
    ctx.callbacks[0]();
    await settle();
    assert.deepEqual(ctx.calls.map(call => call.rowIndex), [1, 2, 2, 3]);
    assert.deepEqual(ctx.table.sheet1.content.slice(1), [['a', 'XX1'], ['b', 'XX2'], ['c', 'XX3']]);

    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    ctx.table.sheet1.content[1][1] = 'X4';
    appendFrameEntry(frame, 0, 'a', 'X4', 'new-fill');
    ctx.callbacks[0]();
    await settle();
    assert.equal(ctx.table.sheet1.content[1][1], 'XX4');
});

for (const failure of ['throws', 'returns false']) {
    test(`a second row that ${failure} reports partial and retries only unchanged targets`, async t => {
        const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
        const rows = [['row1', '极其认真'], ['row2', '极其认真2'], ['row3', '极其认真3']];
        const ctx = setup({
            rows, message,
            updateRow({ rowIndex, data }, count, table) {
                if (count === 2) {
                    if (failure === 'throws') throw new Error('private fixture failure');
                    return false;
                }
                table.sheet1.content[rowIndex][1] = data.content;
                return true;
            },
        });
        t.after(ctx.restore);
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        const frame = message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame;
        frame.logEntries.push(makeEntry(0, 'r1', 'r2', rows.map(row => makeRowUpsert('sheet1', row[0], row))));
        frame.headRevision = 'r2';
        ctx.callbacks[0]();
        await settle();
        assert.deepEqual(ctx.calls.map(call => call.rowIndex), [1, 2]);
        const partial = findCheckEvent('partial');
        assert.ok(partial);
        assert.equal(partial.details.reason, 'row-write-failed');
        assert.equal(partial.details.changedCount, 1);
        assert.equal(partial.details.attemptedCount, 2);
        assert.equal(partial.details.batchCount, 3);
        const shared = getShareableRuntimeEvents().find(event => event.details.result === 'partial');
        assert.equal(shared.details.reason, 'row-write-failed');
        assert.doesNotMatch(JSON.stringify(shared), /private fixture failure/);
        assert.equal(findCheckEvent('no-changes'), undefined);
        assert.ok(!getAiRewriteRuntimeLog().some(event => event.stage === 'shujuku-program-commit'));
        ctx.callbacks[0]();
        await settle();
        assert.deepEqual(ctx.calls.map(call => call.rowIndex), [1, 2, 2, 3]);
        assert.equal(getAiRewriteRuntimeLog().find(event => event.stage === 'shujuku-program-commit').details.changedCount, 2);
    });
}

function bindChatChanges(t) {
    const { AutoCardUpdaterAPI } = window;
    const events = installChatChangeEvents(t);
    window.AutoCardUpdaterAPI = AutoCardUpdaterAPI;
    bindHostLifecycleEvents();
    return events;
}

for (const [cause, reason] of [['external edit', 'row-validation-failed'], ['chat reopened', 'stale']]) {
    test(`partial row updates stop after the first write (${cause})`, async t => {
        const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
        const ctx = setup({
            rows: [['row1', '极其认真'], ['row2', '极其认真2']],
            message,
            updateRow: async (payload, count, table) => {
                if (count !== 1) return true;
                if (events) {
                    // Reopen the same chat and reuse the message before the first write resolves.
                    for (const chatId of ['other-chat', 'fixture-chat']) {
                        ctx.host.chatId = chatId;
                        await events.emit('CHAT_CHANGED', chatId);
                    }
                } else {
                    table.sheet1.content[2][1] = '外部修改';
                }
                return true;
            },
        });
        const events = cause === 'chat reopened' ? bindChatChanges(t) : null;
        t.after(ctx.restore);

        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        const frame = message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame;
        frame.logEntries.push(makeEntry(0, 'r1', 'r2', [
            makeRowUpsert('sheet1', 'row1', ['row1', '极其认真']),
            makeRowUpsert('sheet1', 'row2', ['row2', '极其认真2']),
        ]));
        frame.headRevision = 'r2';

        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);
        const event = findCheckEvent('partial');
        assert.ok(event);
        assert.equal(event.details.reason, reason);
        assert.equal(event.details.changedCount, 1);
        assert.equal(event.details.attemptedCount, 1);
        assert.equal(event.details.batchCount, 2);
        assert.equal(event.details.stopped, true);
    });
}

test('a stale pending rewrite is cleared without writing after a chat change', async () => {
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const ctx = setup({
        rows: [['row1', '极其认真']],
        message,
    });
    try {
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');
        ctx.host.chatId = 'other-chat';

        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 0);

        ctx.host.chatId = 'fixture-chat';
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 0);

        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r3');
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);
        assert.deepEqual(ctx.calls[0].data, { content: '严肃认真' });
    } finally {
        ctx.restore();
    }
});
