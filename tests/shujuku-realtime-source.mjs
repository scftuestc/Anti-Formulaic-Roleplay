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
    const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
    pinIsolation('stale');
    useHistoryContext();
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    message.TavernDB_ACU_IsolatedData[''].storageFrame = initialFrame(0, 'row1', '极其认真');
    realtime.notify(realtime.table, { persisted: false });
    await settle();
    assert.deepEqual(realtime.calls, []);
    realtime.notify(realtime.table, { persisted: true });
    await settle();
    assert.deepEqual(realtime.calls.map(call => call.data), [{ content: '严肃认真' }]);
});

test('a newer revision arriving during SQL replay cannot inherit the older write', async t => {
    await loadReplaySql();
    const frame = makeFrame('r0');
    frame.checkpoint = { kind: 'full', data: { [sheetKey]: sheet() } };
    const realtime = setupRealtimeRewrite(t, { rows: [], message: makeMessage('', frame) });
    realtime.table[sheetKey] = sheet('极其新');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    frame.logEntries.push({ seq: 1, changedSheetKeys: [sheetKey], ...makeEntry(0, 'r0', 'r1', [
        { kind: 'sql_sheet_batch', sheetKey, statements: ["UPDATE notes SET label = '极其新'"] },
    ]) });
    frame.headRevision = 'r1';
    realtime.notify();
    frame.headRevision = 'newer';
    await settle();
    assert.deepEqual(realtime.calls, []);
});

test('zero-layer logical exports never feed ordinary table CRUD, including activation while waiting', async t => {
    const message = makeMessage('iso', null);
    const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    message._acu_zero_layer_v1 = { schemaVersion: 1, enabled: true, activationMessageCount: 1 };
    message.TavernDB_ACU_IsolatedData.iso.storageFrame = initialFrame(0, 'row1', '极其认真');
    realtime.notify();
    await settle();
    assert.deepEqual(realtime.calls, []);
    assert.equal(markLatestMessageShujukuRewritePending(0), false);
});

test('a replaced frame before dispatch cannot reuse an identical exported value', async t => {
    const message = makeMessage('iso', null);
    const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const slot = message.TavernDB_ACU_IsolatedData.iso;
    slot.storageFrame = initialFrame(0, 'row1', '极其认真');
    realtime.notify();
    slot.storageFrame = makeFrame('replacement');
    await settle();
    assert.deepEqual(realtime.calls, []);
});

test('an unavailable or invalid history API cannot fall back to a guessed isolation', t => {
    const realtime = setupRealtimeRewrite(t, { rows: [], message: makeMessage('iso', null) });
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
        const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
        const context = useHistoryContext('iso');
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        if (changed === 'swipe_id') message.swipe_id = 1;
        else context[changed] = 'different';
        message.TavernDB_ACU_IsolatedData.iso.storageFrame = initialFrame(0, 'row1', '极其认真');
        realtime.notify(realtime.table, { persisted: true });
        await settle();
        assert.deepEqual(realtime.calls, []);
    });
}

for (const hasHistory of [true, false]) {
    test(`a null revision can start a new log only when the registered frame was empty (history=${hasHistory})`, async t => {
        const frame = makeFrame(null, hasHistory ? [makeEntry(0, null, null, [])] : []);
        const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message: makeMessage('iso', frame) });
        assert.equal(markLatestMessageShujukuRewritePending(0), !hasHistory);
        appendFrameEntry(frame, 0, 'row1', '极其认真', 'r1');
        realtime.notify();
        await settle();
        assert.equal(realtime.calls.length, hasHistory ? 0 : 1);
    });
}

for (const latest of [true, false]) {
    test(`a changed isolation cannot turn existing history into new work (latest=${latest})`, async t => {
        const message = makeMessage('iso-a', null);
        message.TavernDB_ACU_IsolatedData['iso-b'] = { storageFrame: initialFrame(0, 'row1', '极其认真') };
        const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
        pinIsolation('iso-a');
        if (!latest) realtime.chat.push(makeMessage('iso-a', null));
        assert.equal(markLatestMessageShujukuRewritePending(realtime.chat.length - 1), true);
        message.TavernDB_ACU_Identity = 'iso-b';
        realtime.notify();
        await settle();
        assert.deepEqual(realtime.calls, []);
        message.TavernDB_ACU_Identity = 'iso-a';
        message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame = initialFrame(0, 'row1', '极其认真');
        realtime.notify();
        await settle();
        assert.deepEqual(realtime.calls, []);
    });
}

for (const [state, parent] of [
    ['empty', 'r1'], ['empty', 'stale'], ['absent', 'r1'], ['absent', 'stale'], ['absent', null],
    ['unbound', 'stale'], ['unbound', 'r1'],
]) {
    test(`a reply with an ${state} frame checks the prior isolation head (parent=${parent})`, async t => {
        const prior = makeMessage('iso', initialFrame(0, 'other', 'prior'));
        const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message: prior });
        useHistoryContext('iso');
        const frame = makeFrame(null);
        const reply = makeMessage('iso', state === 'empty' ? frame : null);
        if (state === 'unbound') {
            prior.TavernDB_ACU_Identity = 'other';
            delete reply.TavernDB_ACU_Identity;
        }
        realtime.chat.push(reply);
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        appendFrameEntry(frame, 1, 'row1', '极其认真', 'r2');
        frame.logEntries[0].parentRevision = parent;
        reply.TavernDB_ACU_Identity = 'iso';
        reply.TavernDB_ACU_IsolatedData.iso.storageFrame = frame;
        realtime.notify();
        await settle();
        assert.equal(realtime.calls.length, parent === 'r1' ? 1 : 0);
    });
}

for (const [state, parent, expected] of [
    ['absent', 'r2', [1, 2]], ['empty', 'r2', [1, 2]],
    ['absent', 'r1', []], ['empty', 'stale', []],
]) {
    test(`a single notification checks the ${state} frame against the preceding advance (parent=${parent})`, async t => {
        const prior = initialFrame(0, 'old', 'prior');
        const reply = makeMessage('iso', state === 'empty' ? makeFrame(null) : null);
        const realtime = setupRealtimeRewrite(t, {
            message: makeMessage('iso', prior), rows: [['a', '极其认真'], ['b', '极其安静']],
        });
        realtime.chat.push(reply);
        useHistoryContext('iso');
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        appendFrameEntry(prior, 0, 'a', '极其认真', 'r2');
        const fill = makeFrame(parent);
        appendFrameEntry(fill, 1, 'b', '极其安静', 'r3');
        reply.TavernDB_ACU_IsolatedData.iso.storageFrame = fill;
        realtime.notify();
        await settle();
        assert.deepEqual(realtime.calls.map(call => call.rowIndex), expected);
    });
}

for (const [defect, canArm] of [
    ['missing head', false], ['mismatched tail', false], ['tail replaced after registration', true],
    ['removed history', true], ['reused revision', true], ['tail replaced before dispatch', true],
    ['parent replaced before dispatch', true],
]) {
    test(`a new frame cannot inherit a broken history (${defect})`, async t => {
        const prior = initialFrame(0, 'old', 'prior');
        if (defect === 'missing head') delete prior.headRevision;
        if (defect === 'mismatched tail') prior.logEntries[0].commitRevision = 'wrong';
        const reply = makeMessage('iso', null);
        const realtime = setupRealtimeRewrite(t, { message: makeMessage('iso', prior), rows: [['b', '极其安静']] });
        realtime.chat.push(reply);
        useHistoryContext('iso');
        assert.equal(markLatestMessageShujukuRewritePending(1), canArm);
        if (defect === 'tail replaced after registration') prior.logEntries[0].commitRevision = 'wrong';
        if (defect === 'removed history') delete realtime.chat[0].TavernDB_ACU_IsolatedData.iso.storageFrame;
        if (defect === 'reused revision') appendFrameEntry(prior, 0, 'b', '极其安静', 'r1');
        const fill = makeFrame(prior.headRevision ?? null);
        appendFrameEntry(fill, 1, 'b', '极其安静', 'r2');
        reply.TavernDB_ACU_IsolatedData.iso.storageFrame = fill;
        realtime.notify();
        if (defect === 'tail replaced before dispatch') fill.logEntries[0].commitRevision = 'wrong';
        if (defect === 'parent replaced before dispatch') prior.logEntries[0].commitRevision = 'wrong';
        await settle();
        assert.deepEqual(realtime.calls, []);
    });
}

for (const [checkpoint, parent, writes, broken = false] of [
    ['none', 'unknown', 0], ['same', 'checkpoint:init', 1],
    ['earlier', 'checkpoint:init', 1], ['earlier', 'stale', 0],
    ['same', 'checkpoint:init', 0, true], ['earlier', 'checkpoint:init', 0, true],
]) {
    test(`first fill checks a newly created checkpoint (root=${checkpoint}, parent=${parent}${broken ? ', broken' : ''})`, async t => {
        const root = makeMessage('iso', null);
        const realtime = setupRealtimeRewrite(t, { rows: [['a', '极其认真']], message: root });
        const reply = makeMessage('iso', null);
        realtime.chat.push(reply);
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        const frame = makeFrame('checkpoint:init');
        frame.checkpoint = { kind: 'full', data: broken ? null : makeTable([]) };
        if (checkpoint === 'earlier') root.TavernDB_ACU_IsolatedData.iso.storageFrame = frame;
        const fill = checkpoint === 'same' ? frame : makeFrame(parent);
        appendFrameEntry(fill, 1, 'a', '极其认真', 'r1');
        reply.TavernDB_ACU_IsolatedData.iso.storageFrame = fill;
        realtime.notify();
        await settle();
        assert.equal(realtime.calls.length, writes);
    });
}

test('a pinned isolation excludes new entries from a different isolation with identical row data', async t => {
    const message = makeMessage('iso-b', null);
    const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
    pinIsolation('iso-a');
    realtime.chat.push(makeMessage('iso-a', null));
    assert.equal(markLatestMessageShujukuRewritePending(1), true);
    message.TavernDB_ACU_IsolatedData['iso-b'].storageFrame = initialFrame(0, 'row1', '极其认真');
    realtime.notify();
    await settle();
    assert.deepEqual(realtime.calls, []);
    realtime.chat[1].TavernDB_ACU_IsolatedData['iso-a'].storageFrame = initialFrame(1, 'row1', '极其认真');
    realtime.notify();
    await settle();
    assert.equal(realtime.calls.length, 1);
});

test('the first assignment to the pinned isolation uses its previous log boundary', async t => {
    const frame = initialFrame(0, 'row1', '极其认真');
    const message = makeMessage('iso-a', frame);
    delete message.TavernDB_ACU_Identity;
    const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真'], ['row2', '极其安静']], message });
    pinIsolation('iso-a');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    message.TavernDB_ACU_Identity = 'iso-a';
    appendFrameEntry(frame, 0, 'row2', '极其安静', 'r2');
    realtime.notify();
    await settle();
    assert.deepEqual(realtime.calls.map(call => call.rowIndex), [2]);
});

test('a supported Late-V1 migration can replace messages and create a checkpoint in the pinned isolation', async t => {
    const message = makeMessage('iso-a', null);
    message.TavernDB_ACU_IsolatedData['iso-a'] = {
        _acu_storage_mode: 'checkpoint', _acu_storage_version: 1, independentData: { sheet_test: {} },
    };
    const realtime = setupRealtimeRewrite(t, { rows: [['row1', '极其认真']], message });
    pinIsolation('iso-a');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    const migrated = makeFrame('checkpoint:migration');
    appendFrameEntry(migrated, 0, 'row1', '极其认真', 'r1');
    realtime.chat[0] = makeMessage('iso-a', migrated);
    realtime.notify();
    await settle();
    assert.equal(realtime.calls.length, 1);
    assert.deepEqual(realtime.calls[0].data, { content: '严肃认真' });
});

test('a stale pending rewrite is cleared without writing after a chat change', async t => {
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const realtime = setupRealtimeRewrite(t, {
        rows: [['row1', '极其认真']],
        message,
    });
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');
    realtime.host.chatId = 'other-chat';

    realtime.notify();
    await settle();
    assert.equal(realtime.calls.length, 0);

    realtime.host.chatId = 'fixture-chat';
    realtime.notify();
    await settle();
    assert.equal(realtime.calls.length, 0);

    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r3');
    realtime.notify();
    await settle();
    assert.equal(realtime.calls.length, 1);
    assert.deepEqual(realtime.calls[0].data, { content: '严肃认真' });
});
