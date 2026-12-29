// Owns Shujuku callback provenance, pinned isolation and revision continuity.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { getAppContext } from '../src/host/appContext.js';
import { markLatestMessageShujukuRewritePending } from '../src/shujuku/realtime.js';
import { loadReplaySql, sheet, sheetKey } from './helpers/shujuku.mjs';
import {
    makeFrame, makeEntry, makeMessage, makeTable, initialFrame, appendFrameEntry,
    setupRealtimeRewrite, useHistoryContext,
} from './helpers/shujuku-realtime.mjs';

function pinIsolation(key) {
    getAppContext().extension_settings.__userscripts = {
        shujuku_v120__userscript_settings_v1: {
            shujuku_v120_globalMeta_v1: JSON.stringify({ activeIsolationCode: key }),
        },
    };
}

test('2.2.2 uses the public default slot and ignores runtime-only notifications without consuming the pending reply', async t => {
    const message = makeMessage('', null);
    delete message.TavernDB_ACU_Identity;
    const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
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

test('a newer revision arriving during SQL replay cannot inherit the older write', async t => {
    await loadReplaySql();
    const frame = makeFrame('r0');
    frame.checkpoint = { kind: 'full', data: { [sheetKey]: sheet() } };
    const ctx = setupRealtimeRewrite(t, { rows: [], message: makeMessage('', frame) });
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
    const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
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
    const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const slot = message.TavernDB_ACU_IsolatedData.iso;
    slot.storageFrame = initialFrame(0, 'row1', '极其认真');
    ctx.callbacks[0]();
    slot.storageFrame = makeFrame('replacement');
    await settle();
    assert.deepEqual(ctx.calls, []);
});

test('an unavailable or invalid history API cannot fall back to a guessed isolation', t => {
    const ctx = setupRealtimeRewrite(t, { rows: [], message: makeMessage('iso', null) });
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
        const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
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

for (const hasHistory of [true, false]) {
    test(`a null revision can start a new log only when the registered frame was empty (history=${hasHistory})`, async t => {
        const frame = makeFrame(null, hasHistory ? [makeEntry(0, null, null, [])] : []);
        const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message: makeMessage('iso', frame) });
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
        const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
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
        const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message: prior });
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
        const ctx = setupRealtimeRewrite(t, { rows: [['a', '极其认真']], message: root });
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

test('a pinned isolation excludes new entries from a different isolation with identical row data', async t => {
    const message = makeMessage('iso-b', null);
    const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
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
    const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真'], ['row2', '极其安静']], message });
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
    const ctx = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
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

test('a stale pending rewrite is cleared without writing after a chat change', async t => {
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const ctx = setupRealtimeRewrite(t, {
        rows: [['row1', '极其认真']],
        message,
    });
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
});
