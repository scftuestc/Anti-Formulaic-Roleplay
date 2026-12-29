import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog, getShareableRuntimeEvents } from '../src/aiRewrite/debug.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { getAppContext } from '../src/host/appContext.js';
import { clearPendingShujukuRewrite, markLatestMessageShujukuRewritePending } from '../src/shujuku/realtime.js';
import { installGlobals } from './helpers/globals.mjs';
import { deferred } from './helpers/async.mjs';
import { installChatChangeEvents, installFakeHost, makeSettings } from './helpers/host.mjs';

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

function setup({ rows, message, updateRow }) {
    clearPendingShujukuRewrite();
    clearAiRewriteDebugLog();
    const settings = makeSettings({
        shujukuAutoProgramRewriteEnabled: true,
        rules: [programRule],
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

test('a supported Late-V1 migration can still replace messages in the pinned isolation', async t => {
    const message = makeMessage('iso-a', null);
    message.TavernDB_ACU_IsolatedData['iso-a'] = {
        _acu_storage_mode: 'checkpoint', _acu_storage_version: 1, independentData: { sheet_test: {} },
    };
    const ctx = setup({ rows: [['row1', '极其认真']], message });
    t.after(ctx.restore);
    pinIsolation('iso-a');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    ctx.chat[0] = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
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
            updateRow: (payload, count, table) => {
                if (count !== 1) return true;
                if (events) {
                    // Reopen the same chat and reuse the message before the first write resolves.
                    for (const chatId of ['other-chat', 'fixture-chat']) {
                        ctx.host.chatId = chatId;
                        events.emit('CHAT_CHANGED', chatId);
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
